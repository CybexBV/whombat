// Live HomeWizard Energy integration instance:
// - API v2: verified WebSocket push (`/api/ws`) with reconnect backoff, periodic `/api/batteries` polling for
//   non-pushed `power_w`, and automatic HTTPS polling fallback when a device does not yet support WebSocket.
// - API v1: HTTP polling every few seconds with exponential backoff when the device stops answering.
import type { HouseCapabilityState } from '@whombat/core';
import type {
  InstanceEvents,
  IntegrationContext,
  IntegrationInstance,
  NativeActionRequest,
  NativeActionResult,
  NativeDevice,
} from '../integration.js';
import {
  HomeWizardApiError,
  type V2ClientTarget,
  v1GetData,
  v1GetState,
  v1Identify,
  v1SetState,
  v2GetBatteries,
  v2GetMeasurement,
  v2GetSystem,
  v2Identify,
  v2SetBatteries,
  v2SetSystem,
} from './client.js';
import { batteryModeOptions, buildBatteryModePatch, buildHomeWizardSnapshot } from './mapper.js';
import {
  type ApiSemver,
  HomeWizardDeviceInfoSchema,
  HomeWizardV2BatteriesSchema,
  HomeWizardV2MeasurementSchema,
  HomeWizardV2SystemSchema,
  HomeWizardWsFrameSchema,
  isBatteryControllerProduct,
  isSocketProduct,
  type NormalizedBatteries,
  type NormalizedControlState,
  type NormalizedMeasurement,
  normalizeV1Measurement,
  normalizeV1State,
  normalizeV2Batteries,
  normalizeV2Measurement,
  normalizeV2System,
  parseV2ApiSemver,
  semverAtLeast,
} from './protocol.js';
import type { HomeWizardConfig, HomeWizardV2Config } from './setup.js';
import {
  HomeWizardNetworkError,
  HomeWizardTimeoutError,
  type HomeWizardTransport,
  type HomeWizardWebSocket,
} from './transport.js';

export const V1_POLL_INTERVAL_MS = 5_000;
export const V2_POLL_INTERVAL_MS = 5_000;
export const BACKOFF_BASE_MS = 2_000;
export const BACKOFF_MAX_MS = 60_000;
export const WS_AUTH_TIMEOUT_MS = 15_000;
export const WS_SILENCE_PROBE_MS = 60_000;
export const WS_PROBE_TIMEOUT_MS = 10_000;
export const WS_BATTERIES_POLL_INTERVAL_MS = 45_000;

interface TimerHandle {
  cancel(): void;
}

function backoffDelay(attempt: number, baseMs = BACKOFF_BASE_MS): number {
  const exp = Math.min(6, Math.max(0, attempt));
  return Math.min(BACKOFF_MAX_MS, baseMs * 2 ** exp);
}

function mapActionError(err: unknown): NativeActionResult {
  if (err instanceof HomeWizardApiError) {
    if (err.isSwitchLock) return { outcome: 'failed', errorCode: 'refused', detail: err.detail };
    if (err.isUnauthorized || err.isApiDisabled) {
      return { outcome: 'failed', errorCode: 'not_allowed', detail: err.detail };
    }
    if (err.isInvalidParam) return { outcome: 'failed', errorCode: 'out_of_range', detail: err.detail };
    if (err.status >= 500)
      return { outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: err.detail };
    return { outcome: 'failed', errorCode: 'refused', detail: err.detail };
  }
  if (err instanceof HomeWizardTimeoutError) {
    return { outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: null };
  }
  if (err instanceof HomeWizardNetworkError) {
    return err.beforeSend
      ? { outcome: 'failed', errorCode: 'not_reached', detail: null }
      : { outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: null };
  }
  return { outcome: 'failed', errorCode: 'failed', detail: null };
}

export async function startHomeWizardInstance(
  ctx: IntegrationContext,
  config: HomeWizardConfig,
  events: InstanceEvents,
  transport: HomeWizardTransport,
): Promise<IntegrationInstance> {
  let stopped = false;
  let answering: boolean | null = null;
  let hasGoodRead = false;
  let failureCount = 0;
  let activeWs: HomeWizardWebSocket | null = null;
  let wsFallbackToPolling = false;
  let hasSocketExport = false;

  let productName = config.productName;
  let apiSemver: ApiSemver | null = config.apiVersion === 'v2' ? parseV2ApiSemver(config.apiSemver) : null;
  let measurement: NormalizedMeasurement | null = null;
  let control: NormalizedControlState | null = null;
  let batteries: NormalizedBatteries | null = null;
  let lastIdentifyAt: string | null = null;

  let currentDevices: NativeDevice[] = [];
  let currentSignature = '';
  let currentStates = new Map<string, Map<string, HouseCapabilityState>>();

  const primaryKey = config.serial.toLowerCase();
  const timers = new Set<TimerHandle>();

  const schedule = (fn: () => void, ms: number): TimerHandle => {
    const handle = ctx.setTimeout(() => {
      timers.delete(handle);
      if (!stopped) fn();
    }, ms);
    timers.add(handle);
    return {
      cancel() {
        timers.delete(handle);
        handle.cancel();
      },
    };
  };

  const cancelAllTimers = () => {
    for (const t of timers) t.cancel();
    timers.clear();
  };

  const recordMeasurement = (next: NormalizedMeasurement) => {
    measurement = next;
    if (next.energyExportKwh !== undefined && next.energyExportKwh > 0) {
      hasSocketExport = true;
    }
  };

  const emitSnapshot = (forceDevices = false) => {
    if (stopped || !hasGoodRead) return;
    const stale = answering === false;
    const built = buildHomeWizardSnapshot({
      serial: config.serial,
      productType: config.productType,
      productName,
      apiSemver,
      measurement,
      control,
      batteries,
      hasSocketExport,
      nowMs: ctx.now(),
      stale,
      previousStates: currentStates,
      lastIdentifyAt,
    });

    const prevStates = currentStates;
    const deviceChanged = forceDevices || built.signature !== currentSignature;
    currentDevices = built.devices;
    currentSignature = built.signature;
    currentStates = built.states;

    if (deviceChanged) {
      events.devices([...built.devices]);
    }
    for (const [devKey, devStates] of built.states) {
      const prevDev = prevStates.get(devKey);
      for (const [capKey, nextState] of devStates) {
        if (prevDev?.get(capKey) !== nextState) {
          events.state(devKey, capKey, nextState);
        }
      }
    }
  };

  const setHealth = (next: boolean) => {
    if (stopped) return;
    const changed = answering !== next;
    answering = next;
    if (changed) {
      events.health(next);
      // Mark already-known devices stale immediately when the device stops answering.
      if (!next && hasGoodRead) emitSnapshot(false);
    }
  };

  const v2Target = (cfg: HomeWizardV2Config): V2ClientTarget => ({
    host: cfg.host,
    port: cfg.port,
    certId: cfg.certId,
    token: cfg.token,
  });

  // ---------------------------------------------------------------------------
  // API v1 polling
  // ---------------------------------------------------------------------------
  const pollV1Once = async (): Promise<boolean> => {
    if (stopped || config.apiVersion !== 'v1') return false;
    try {
      const data = await v1GetData(ctx, config.host, config.port);
      recordMeasurement(normalizeV1Measurement(data, config.serial));
      if (isSocketProduct(config.productType)) {
        const state = await v1GetState(ctx, config.host, config.port);
        control = normalizeV1State(state);
      }
      if (stopped) return false;
      const firstGood = !hasGoodRead;
      hasGoodRead = true;
      failureCount = 0;
      setHealth(true);
      emitSnapshot(firstGood);
      return true;
    } catch (err) {
      if (stopped) return false;
      failureCount += 1;
      ctx.log.warn('homewizard: v1 poll failed', {
        serial: config.serial,
        error: err instanceof Error ? err.message : String(err),
      });
      setHealth(false);
      return false;
    }
  };

  const scheduleV1Poll = () => {
    if (stopped) return;
    const delay =
      failureCount === 0 ? V1_POLL_INTERVAL_MS : backoffDelay(failureCount - 1, V1_POLL_INTERVAL_MS);
    schedule(() => {
      void pollV1Once().finally(() => {
        if (!stopped) scheduleV1Poll();
      });
    }, delay);
  };

  // ---------------------------------------------------------------------------
  // API v2 HTTPS read + WebSocket push (with automatic polling fallback)
  // ---------------------------------------------------------------------------
  const pollV2BatteriesOnce = async (): Promise<void> => {
    if (stopped || config.apiVersion !== 'v2') return;
    if (!isBatteryControllerProduct(config.productType) || !semverAtLeast(apiSemver, 2, 1, 0)) return;
    try {
      const bat = await v2GetBatteries(ctx, transport, v2Target(config));
      if (stopped) return;
      batteries = normalizeV2Batteries(bat);
      if (hasGoodRead) emitSnapshot(false);
    } catch (batErr) {
      if (stopped) return;
      if (batErr instanceof HomeWizardApiError && batErr.isNotSupported) {
        if (batteries !== null) {
          batteries = null;
          if (hasGoodRead) emitSnapshot(false);
        }
        return;
      }
      ctx.log.warn('homewizard: v2 /api/batteries poll failed', {
        serial: config.serial,
        error: batErr instanceof Error ? batErr.message : String(batErr),
      });
    }
  };

  const pollV2Once = async (): Promise<boolean> => {
    if (stopped || config.apiVersion !== 'v2') return false;
    const target = v2Target(config);
    try {
      const meas = await v2GetMeasurement(ctx, transport, target);
      recordMeasurement(normalizeV2Measurement(meas));

      try {
        const sys = await v2GetSystem(ctx, transport, target);
        control = normalizeV2System(sys);
      } catch (sysErr) {
        if (sysErr instanceof HomeWizardApiError && sysErr.isUnauthorized) throw sysErr;
        if (!(sysErr instanceof HomeWizardApiError && sysErr.isNotSupported)) {
          ctx.log.warn('homewizard: v2 /api/system read skipped', {
            serial: config.serial,
            error: sysErr instanceof Error ? sysErr.message : String(sysErr),
          });
        }
      }

      if (isBatteryControllerProduct(config.productType) && semverAtLeast(apiSemver, 2, 1, 0)) {
        try {
          const bat = await v2GetBatteries(ctx, transport, target);
          batteries = normalizeV2Batteries(bat);
        } catch (batErr) {
          if (batErr instanceof HomeWizardApiError && batErr.isUnauthorized) throw batErr;
          if (batErr instanceof HomeWizardApiError && batErr.isNotSupported) {
            batteries = null;
          } else {
            ctx.log.warn('homewizard: v2 /api/batteries read skipped', {
              serial: config.serial,
              error: batErr instanceof Error ? batErr.message : String(batErr),
            });
          }
        }
      }

      if (stopped) return false;
      const firstGood = !hasGoodRead;
      hasGoodRead = true;
      failureCount = 0;
      setHealth(true);
      emitSnapshot(firstGood);
      return true;
    } catch (err) {
      if (stopped) return false;
      failureCount += 1;
      ctx.log.warn('homewizard: v2 read failed', {
        serial: config.serial,
        error: err instanceof Error ? err.message : String(err),
      });
      setHealth(false);
      return false;
    }
  };

  const scheduleV2Poll = () => {
    if (stopped) return;
    const delay =
      failureCount === 0 ? V2_POLL_INTERVAL_MS : backoffDelay(failureCount - 1, V2_POLL_INTERVAL_MS);
    schedule(() => {
      void pollV2Once().finally(() => {
        if (!stopped) scheduleV2Poll();
      });
    }, delay);
  };

  const connectV2WebSocket = () => {
    if (stopped || config.apiVersion !== 'v2' || wsFallbackToPolling) return;

    const ws = transport.openWebSocket(ctx, {
      host: config.host,
      port: config.port,
      path: '/api/ws',
      expectedCertId: config.certId,
    });
    activeWs = ws;

    let authorized = false;
    let closed = false;
    let authTimer: TimerHandle | null = null;
    let silenceTimer: TimerHandle | null = null;
    let probeTimer: TimerHandle | null = null;
    let batteriesPollTimer: TimerHandle | null = null;

    const clearWsTimers = () => {
      authTimer?.cancel();
      authTimer = null;
      silenceTimer?.cancel();
      silenceTimer = null;
      probeTimer?.cancel();
      probeTimer = null;
      batteriesPollTimer?.cancel();
      batteriesPollTimer = null;
    };

    const scheduleBatteriesPoll = () => {
      batteriesPollTimer?.cancel();
      batteriesPollTimer = null;
      if (stopped || closed || !authorized) return;
      if (!isBatteryControllerProduct(config.productType) || !semverAtLeast(apiSemver, 2, 1, 0)) return;
      batteriesPollTimer = schedule(() => {
        if (stopped || closed || !authorized) return;
        void pollV2BatteriesOnce().finally(() => {
          if (!stopped && !closed && authorized) scheduleBatteriesPoll();
        });
      }, WS_BATTERIES_POLL_INTERVAL_MS);
    };

    const resetSilenceWatch = () => {
      silenceTimer?.cancel();
      probeTimer?.cancel();
      probeTimer = null;
      if (stopped || closed || !authorized) return;
      silenceTimer = schedule(() => {
        if (stopped || closed || !authorized) return;
        ws.send(JSON.stringify({ type: 'device' }));
        probeTimer = schedule(() => {
          if (!stopped && !closed) {
            ctx.log.warn('homewizard: WebSocket keepalive timed out', { serial: config.serial });
            handleDisconnect('keepalive_timeout');
            ws.terminate();
          }
        }, WS_PROBE_TIMEOUT_MS);
      }, WS_SILENCE_PROBE_MS);
    };

    const handleDisconnect = (reason: string) => {
      if (closed) return;
      closed = true;
      clearWsTimers();
      if (activeWs === ws) activeWs = null;
      if (stopped || wsFallbackToPolling) return;

      failureCount += 1;
      ctx.log.warn('homewizard: WebSocket disconnected', { serial: config.serial, reason });
      setHealth(false);
      const delay = backoffDelay(failureCount - 1);
      schedule(() => {
        if (!stopped && !wsFallbackToPolling) connectV2WebSocket();
      }, delay);
    };

    authTimer = schedule(() => {
      if (!authorized && !closed) {
        ctx.log.warn('homewizard: WebSocket authorization timed out', { serial: config.serial });
        handleDisconnect('auth_timeout');
        ws.terminate();
      }
    }, WS_AUTH_TIMEOUT_MS);

    ws.onUnexpectedResponse((status) => {
      if (stopped || closed) return;
      if (status === 400 || status === 404 || status === 405 || status === 501) {
        // Firmware (e.g. Energy Socket beta) supports v2 HTTPS but not WebSocket yet: switch cleanly to v2 polling.
        wsFallbackToPolling = true;
        closed = true;
        clearWsTimers();
        if (activeWs === ws) activeWs = null;
        ws.terminate();
        ctx.log.info('homewizard: WebSocket not supported, switching to v2 HTTPS polling', {
          serial: config.serial,
          status,
        });
        scheduleV2Poll();
        return;
      }
      handleDisconnect(`unexpected_http_${status}`);
      ws.terminate();
    });

    ws.onMessage((text) => {
      if (stopped || closed) return;
      let raw: unknown;
      try {
        raw = JSON.parse(text) as unknown;
      } catch {
        ctx.log.warn('homewizard: ignoring malformed WebSocket JSON', { serial: config.serial });
        return;
      }

      const frame = HomeWizardWsFrameSchema.safeParse(raw);
      if (!frame.success) {
        ctx.log.warn('homewizard: ignoring invalid WebSocket frame', { serial: config.serial });
        return;
      }

      const { type, data } = frame.data;

      if (type === 'authorization_requested') {
        ws.send(JSON.stringify({ type: 'authorization', data: config.token }));
        return;
      }

      if (type === 'authorized') {
        const wasDown = answering === false;
        authorized = true;
        authTimer?.cancel();
        authTimer = null;
        failureCount = 0;
        setHealth(true);
        if (wasDown && hasGoodRead) emitSnapshot(false);
        ws.send(JSON.stringify({ type: 'subscribe', data: '*' }));
        resetSilenceWatch();
        scheduleBatteriesPoll();
        return;
      }

      if (authorized) resetSilenceWatch();

      if (type === 'measurement') {
        const parsed = HomeWizardV2MeasurementSchema.safeParse(data);
        if (!parsed.success) {
          ctx.log.warn('homewizard: ignoring invalid measurement frame', { serial: config.serial });
          return;
        }
        recordMeasurement(normalizeV2Measurement(parsed.data));
        const firstGood = !hasGoodRead;
        hasGoodRead = true;
        setHealth(true);
        emitSnapshot(firstGood);
        return;
      }

      if (type === 'system') {
        const parsed = HomeWizardV2SystemSchema.safeParse(data);
        if (!parsed.success) {
          ctx.log.warn('homewizard: ignoring invalid system frame', { serial: config.serial });
          return;
        }
        control = { ...control, ...normalizeV2System(parsed.data) };
        if (hasGoodRead) {
          setHealth(true);
          emitSnapshot(false);
        }
        return;
      }

      if (type === 'batteries') {
        const parsed = HomeWizardV2BatteriesSchema.safeParse(data);
        if (!parsed.success) {
          ctx.log.warn('homewizard: ignoring invalid batteries frame', { serial: config.serial });
          return;
        }
        batteries = normalizeV2Batteries(parsed.data);
        if (hasGoodRead) {
          setHealth(true);
          emitSnapshot(false);
        }
        return;
      }

      if (type === 'device') {
        const parsed = HomeWizardDeviceInfoSchema.safeParse(data);
        if (parsed.success) {
          productName = parsed.data.product_name;
          apiSemver = parseV2ApiSemver(parsed.data.api_version) ?? apiSemver;
          if (hasGoodRead) emitSnapshot(false);
        }
        return;
      }

      if (type === 'error') {
        ctx.log.warn('homewizard: WebSocket error frame', { serial: config.serial, data });
      }
    });

    ws.onError((err) => {
      if (stopped || closed || wsFallbackToPolling) return;
      ctx.log.warn('homewizard: WebSocket error', { serial: config.serial, error: err.message });
    });

    ws.onClose((code, reason) => {
      handleDisconnect(reason || `code_${code}`);
    });
  };

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------
  const sendSocketPower = async (powerOn: boolean): Promise<NativeActionResult> => {
    if (!powerOn && control?.switchLock === true) {
      return { outcome: 'failed', errorCode: 'refused', detail: 'Switch lock is enabled' };
    }
    try {
      if (config.apiVersion === 'v1') {
        const res = await v1SetState(ctx, config.host, config.port, { power_on: powerOn });
        control = { ...control, ...normalizeV1State(res), powerOn };
      } else {
        const res = await v2SetSystem(ctx, transport, v2Target(config), { power_on: powerOn });
        control = { ...control, ...normalizeV2System(res), powerOn };
      }
      emitSnapshot(false);
      return { outcome: 'done', errorCode: null, detail: null };
    } catch (err) {
      if (err instanceof HomeWizardApiError && err.isSwitchLock) {
        control = { ...control, switchLock: true, powerOn: true };
        emitSnapshot(false);
      }
      return mapActionError(err);
    }
  };

  const sendSwitchLock = async (locked: boolean): Promise<NativeActionResult> => {
    try {
      if (config.apiVersion === 'v1') {
        const res = await v1SetState(ctx, config.host, config.port, { switch_lock: locked });
        control = {
          ...control,
          ...normalizeV1State(res),
          switchLock: locked,
          ...(locked ? { powerOn: true } : {}),
        };
      } else {
        const res = await v2SetSystem(ctx, transport, v2Target(config), { switch_lock: locked });
        control = {
          ...control,
          ...normalizeV2System(res),
          switchLock: locked,
          ...(locked ? { powerOn: true } : {}),
        };
      }
      emitSnapshot(false);
      return { outcome: 'done', errorCode: null, detail: null };
    } catch (err) {
      return mapActionError(err);
    }
  };

  const sendLedBrightness = async (pct: number): Promise<NativeActionResult> => {
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      return { outcome: 'failed', errorCode: 'out_of_range', detail: null };
    }
    const clampedPct = Math.round(pct);
    try {
      if (config.apiVersion === 'v1') {
        const raw255 = Math.round((clampedPct / 100) * 255);
        const res = await v1SetState(ctx, config.host, config.port, { brightness: raw255 });
        control = { ...control, ...normalizeV1State(res) };
      } else {
        const res = await v2SetSystem(ctx, transport, v2Target(config), {
          status_led_brightness_pct: clampedPct,
        });
        control = { ...control, ...normalizeV2System(res) };
      }
      emitSnapshot(false);
      return { outcome: 'done', errorCode: null, detail: null };
    } catch (err) {
      return mapActionError(err);
    }
  };

  const sendBatteryMode = async (mode: string): Promise<NativeActionResult> => {
    if (config.apiVersion !== 'v2' || !batteries) {
      return { outcome: 'failed', errorCode: 'unsupported', detail: null };
    }
    const allowed = batteryModeOptions(apiSemver);
    if (!allowed.includes(mode)) {
      return { outcome: 'failed', errorCode: 'out_of_range', detail: null };
    }
    try {
      const patch = buildBatteryModePatch(mode, apiSemver, batteries);
      const res = await v2SetBatteries(ctx, transport, v2Target(config), patch);
      batteries = normalizeV2Batteries(res) ?? { ...batteries, mode };
      emitSnapshot(false);
      return { outcome: 'done', errorCode: null, detail: null };
    } catch (err) {
      return mapActionError(err);
    }
  };

  const sendIdentify = async (): Promise<NativeActionResult> => {
    try {
      if (config.apiVersion === 'v1') {
        await v1Identify(ctx, config.host, config.port);
      } else {
        await v2Identify(ctx, transport, v2Target(config));
      }
      lastIdentifyAt = new Date(ctx.now()).toISOString();
      emitSnapshot(false);
      return { outcome: 'done', errorCode: null, detail: null };
    } catch (err) {
      return mapActionError(err);
    }
  };

  const act = async (req: NativeActionRequest): Promise<NativeActionResult> => {
    if (stopped) return { outcome: 'failed', errorCode: 'not_answering', detail: null };
    const targetDevice = currentDevices.find((d) => d.key === req.deviceKey);
    if (!targetDevice) return { outcome: 'failed', errorCode: 'no_entity', detail: null };

    const cap = targetDevice.capabilities.find((c) => c.key === req.capabilityKey);
    if (!cap) return { outcome: 'failed', errorCode: 'no_entity', detail: null };
    if (cap.readOnly) return { outcome: 'failed', errorCode: 'read_only', detail: null };
    if (req.deviceKey !== primaryKey) return { outcome: 'failed', errorCode: 'read_only', detail: null };

    if (req.capabilityKey === 'switch') {
      if (req.action.kind === 'turn_on') return sendSocketPower(true);
      if (req.action.kind === 'turn_off') return sendSocketPower(false);
      if (req.action.kind === 'toggle') {
        if (control?.powerOn === undefined) {
          return { outcome: 'failed', errorCode: 'unknown_state', detail: null };
        }
        return sendSocketPower(!control.powerOn);
      }
      return { outcome: 'failed', errorCode: 'unsupported', detail: null };
    }

    if (req.capabilityKey === 'keep_on') {
      if (req.action.kind === 'set_value' && typeof req.action.value === 'string') {
        if (req.action.value === 'on') return sendSwitchLock(true);
        if (req.action.value === 'off') return sendSwitchLock(false);
        return { outcome: 'failed', errorCode: 'out_of_range', detail: null };
      }
      return { outcome: 'failed', errorCode: 'unsupported', detail: null };
    }

    if (req.capabilityKey === 'led_brightness') {
      if (req.action.kind === 'set_value' && typeof req.action.value === 'number') {
        return sendLedBrightness(req.action.value);
      }
      if (req.action.kind === 'set_brightness') {
        return sendLedBrightness(req.action.brightness);
      }
      return { outcome: 'failed', errorCode: 'unsupported', detail: null };
    }

    if (req.capabilityKey === 'battery_mode') {
      if (req.action.kind === 'set_value' && typeof req.action.value === 'string') {
        return sendBatteryMode(req.action.value);
      }
      return { outcome: 'failed', errorCode: 'unsupported', detail: null };
    }

    if (req.capabilityKey === 'identify') {
      if (req.action.kind === 'press') return sendIdentify();
      return { outcome: 'failed', errorCode: 'unsupported', detail: null };
    }

    return { outcome: 'failed', errorCode: 'unsupported', detail: null };
  };

  // ---------------------------------------------------------------------------
  // Lifecycle: shutdown on `stop()` and on `ctx.signal`
  // ---------------------------------------------------------------------------
  const shutdown = () => {
    if (stopped) return;
    stopped = true;
    ctx.signal.removeEventListener('abort', onAbort);
    cancelAllTimers();
    const ws = activeWs;
    activeWs = null;
    if (ws) {
      try {
        ws.terminate();
      } catch {
        // Ignore close errors during shutdown.
      }
    }
  };

  const onAbort = () => shutdown();
  if (ctx.signal.aborted) {
    shutdown();
  } else {
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    if (config.apiVersion === 'v1') {
      await pollV1Once();
      if (!stopped) scheduleV1Poll();
    } else {
      await pollV2Once();
      if (!stopped) connectV2WebSocket();
    }
  }

  return {
    devices: () => [...currentDevices],
    stateOf: (deviceKey, capabilityKey) => currentStates.get(deviceKey)?.get(capabilityKey) ?? null,
    act,
    stop: async () => shutdown(),
  };
}
