// Live HomeWizard Energy integration instance:
// - API v2: verified WebSocket push (`/api/ws`) with reconnect backoff, periodic `/api/batteries` polling on
//   battery controllers, periodic `/api/system` polling on sockets for on/off state, a pinned keep-alive HTTPS
//   agent, and automatic HTTPS polling fallback when a device does not yet support WebSocket.
// - API v1: HTTP polling every few seconds with exponential backoff when the device stops answering.
// - Both versions: mDNS rediscovery by serial after repeated failures when a device gets a new DHCP address.

import type { HouseCapabilityState } from '@whombat/core';
import { notSent, tooLate } from '../deadline.js';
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
  v1GetInfo,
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
import { findHomeWizardBySerial } from './discovery.js';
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
import { normalizeSerial } from './tls.js';
import {
  type HomeWizardHttpsSession,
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
export const WS_SYSTEM_POLL_INTERVAL_MS = 30_000;
export const REDISCOVER_AFTER_FAILURES = 3;
export const REDISCOVER_COOLDOWN_MS = 60_000;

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
  let rediscovering = false;
  let lastRediscoverAtMs = -Infinity;
  let activeWs: HomeWizardWebSocket | null = null;
  let wsFallbackToPolling = false;
  let hasSocketExport = false;

  let currentConfig: HomeWizardConfig = { ...config };
  let productName = currentConfig.productName;
  let apiSemver: ApiSemver | null =
    currentConfig.apiVersion === 'v2' ? parseV2ApiSemver(currentConfig.apiSemver) : null;
  let measurement: NormalizedMeasurement | null = null;
  let control: NormalizedControlState | null = null;
  let batteries: NormalizedBatteries | null = null;
  let lastIdentifyAt: string | null = null;

  let currentDevices: NativeDevice[] = [];
  let currentSignature = '';
  let currentStates = new Map<string, Map<string, HouseCapabilityState>>();

  const primaryKey = currentConfig.serial.toLowerCase();
  const timers = new Set<TimerHandle>();

  const createSessionForConfig = (cfg: HomeWizardConfig): HomeWizardHttpsSession | null =>
    cfg.apiVersion === 'v2' && transport.createPinnedSession
      ? transport.createPinnedSession({ expectedCertId: cfg.certId })
      : null;

  let pinnedSession: HomeWizardHttpsSession | null = createSessionForConfig(currentConfig);
  const httpsTransport = (): HomeWizardTransport => pinnedSession?.transport ?? transport;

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
      serial: currentConfig.serial,
      productType: currentConfig.productType,
      productName,
      apiSemver,
      measurement,
      control,
      batteries,
      hasSocketExport,
      nowMs: ctx.now(),
      stale,
      previousDevices: currentDevices,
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
  const shouldTryRediscover = () =>
    !stopped &&
    !rediscovering &&
    failureCount >= REDISCOVER_AFTER_FAILURES &&
    ctx.now() - lastRediscoverAtMs >= REDISCOVER_COOLDOWN_MS;

  const readV2Auxiliary = async (target: V2ClientTarget) => {
    try {
      const sys = await v2GetSystem(ctx, httpsTransport(), target);
      control = normalizeV2System(sys);
    } catch (sysErr) {
      if (sysErr instanceof HomeWizardApiError && sysErr.isUnauthorized) throw sysErr;
      if (!(sysErr instanceof HomeWizardApiError && sysErr.isNotSupported)) {
        ctx.log.warn('homewizard: v2 /api/system read skipped', {
          serial: currentConfig.serial,
          error: sysErr instanceof Error ? sysErr.message : String(sysErr),
        });
      }
    }

    if (isBatteryControllerProduct(currentConfig.productType) && semverAtLeast(apiSemver, 2, 1, 0)) {
      try {
        const bat = await v2GetBatteries(ctx, httpsTransport(), target);
        batteries = normalizeV2Batteries(bat);
      } catch (batErr) {
        if (batErr instanceof HomeWizardApiError && batErr.isUnauthorized) throw batErr;
        if (batErr instanceof HomeWizardApiError && batErr.isNotSupported) {
          batteries = null;
        } else {
          ctx.log.warn('homewizard: v2 /api/batteries read skipped', {
            serial: currentConfig.serial,
            error: batErr instanceof Error ? batErr.message : String(batErr),
          });
        }
      }
    }
  };

  /**
   * Looks the device's serial up again through mDNS (both service types) after repeated failures.
   * On v2, verification against the pinned certificate + token makes switching addresses safe;
   * on v1, `/api` serial verification prevents jumping to a different device.
   */
  const tryRediscoverHost = async (): Promise<boolean> => {
    if (!shouldTryRediscover()) return false;
    rediscovering = true;
    lastRediscoverAtMs = ctx.now();
    try {
      const found = await findHomeWizardBySerial(
        ctx,
        currentConfig.serial,
        currentConfig.apiVersion,
        currentConfig.port,
      );
      if (stopped || !found) return false;
      if (found.host === currentConfig.host && found.port === currentConfig.port) return false;

      if (currentConfig.apiVersion === 'v1') {
        const info = await v1GetInfo(ctx, found.host, found.port);
        if (stopped || normalizeSerial(info.serial) !== currentConfig.serial) return false;
        currentConfig = { ...currentConfig, host: found.host, port: found.port };
        ctx.log.info('homewizard: updated device address via mDNS', {
          serial: currentConfig.serial,
          host: found.host,
          port: found.port,
        });
        events.config?.({ ...currentConfig });
        return await pollV1Once(false);
      }

      const candidateConfig: HomeWizardV2Config = {
        ...currentConfig,
        host: found.host,
        port: found.port,
      };
      const candidateTarget = v2Target(candidateConfig);
      const meas = await v2GetMeasurement(ctx, httpsTransport(), candidateTarget);
      if (stopped) return false;

      currentConfig = candidateConfig;
      pinnedSession?.close();
      pinnedSession = createSessionForConfig(currentConfig);
      ctx.log.info('homewizard: updated device address via mDNS', {
        serial: currentConfig.serial,
        host: found.host,
        port: found.port,
      });
      events.config?.({ ...currentConfig });

      recordMeasurement(normalizeV2Measurement(meas));
      await readV2Auxiliary(v2Target(currentConfig));
      if (stopped) return false;

      const firstGood = !hasGoodRead;
      hasGoodRead = true;
      failureCount = 0;
      setHealth(true);
      emitSnapshot(firstGood);
      return true;
    } catch (err) {
      if (!stopped) {
        ctx.log.warn('homewizard: mDNS rediscovery failed', {
          serial: currentConfig.serial,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return false;
    } finally {
      rediscovering = false;
    }
  };

  const pollV1Once = async (allowRediscover = true): Promise<boolean> => {
    if (stopped || currentConfig.apiVersion !== 'v1') return false;
    try {
      const data = await v1GetData(ctx, currentConfig.host, currentConfig.port);
      recordMeasurement(normalizeV1Measurement(data, currentConfig.serial));
      if (isSocketProduct(currentConfig.productType)) {
        const state = await v1GetState(ctx, currentConfig.host, currentConfig.port);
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
        serial: currentConfig.serial,
        error: err instanceof Error ? err.message : String(err),
      });
      setHealth(false);
      if (allowRediscover && shouldTryRediscover()) {
        return tryRediscoverHost();
      }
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
    if (stopped || currentConfig.apiVersion !== 'v2') return;
    if (!isBatteryControllerProduct(currentConfig.productType) || !semverAtLeast(apiSemver, 2, 1, 0)) return;
    try {
      const bat = await v2GetBatteries(ctx, httpsTransport(), v2Target(currentConfig));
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
        serial: currentConfig.serial,
        error: batErr instanceof Error ? batErr.message : String(batErr),
      });
    }
  };

  const pollV2SystemOnce = async (): Promise<void> => {
    if (stopped || currentConfig.apiVersion !== 'v2') return;
    if (!isSocketProduct(currentConfig.productType)) return;
    try {
      const sys = await v2GetSystem(ctx, httpsTransport(), v2Target(currentConfig));
      if (stopped) return;
      control = { ...control, ...normalizeV2System(sys) };
      if (hasGoodRead) emitSnapshot(false);
    } catch (sysErr) {
      if (stopped) return;
      if (sysErr instanceof HomeWizardApiError && sysErr.isNotSupported) return;
      ctx.log.warn('homewizard: v2 /api/system poll failed', {
        serial: currentConfig.serial,
        error: sysErr instanceof Error ? sysErr.message : String(sysErr),
      });
    }
  };

  const pollV2Once = async (allowRediscover = true): Promise<boolean> => {
    if (stopped || currentConfig.apiVersion !== 'v2') return false;
    const target = v2Target(currentConfig);
    try {
      const meas = await v2GetMeasurement(ctx, httpsTransport(), target);
      recordMeasurement(normalizeV2Measurement(meas));
      await readV2Auxiliary(target);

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
        serial: currentConfig.serial,
        error: err instanceof Error ? err.message : String(err),
      });
      setHealth(false);
      if (allowRediscover && shouldTryRediscover()) {
        return tryRediscoverHost();
      }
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
    if (stopped || currentConfig.apiVersion !== 'v2' || wsFallbackToPolling) return;

    const wsConfig = currentConfig;
    const ws = transport.openWebSocket(ctx, {
      host: wsConfig.host,
      port: wsConfig.port,
      path: '/api/ws',
      expectedCertId: wsConfig.certId,
    });
    activeWs = ws;

    let authorized = false;
    let closed = false;
    let authTimer: TimerHandle | null = null;
    let silenceTimer: TimerHandle | null = null;
    let probeTimer: TimerHandle | null = null;
    let batteriesPollTimer: TimerHandle | null = null;
    let systemPollTimer: TimerHandle | null = null;

    const clearWsTimers = () => {
      authTimer?.cancel();
      authTimer = null;
      silenceTimer?.cancel();
      silenceTimer = null;
      probeTimer?.cancel();
      probeTimer = null;
      batteriesPollTimer?.cancel();
      batteriesPollTimer = null;
      systemPollTimer?.cancel();
      systemPollTimer = null;
    };

    const scheduleBatteriesPoll = () => {
      batteriesPollTimer?.cancel();
      batteriesPollTimer = null;
      if (stopped || closed || !authorized) return;
      if (!isBatteryControllerProduct(currentConfig.productType) || !semverAtLeast(apiSemver, 2, 1, 0))
        return;
      batteriesPollTimer = schedule(() => {
        if (stopped || closed || !authorized) return;
        void pollV2BatteriesOnce().finally(() => {
          if (!stopped && !closed && authorized) scheduleBatteriesPoll();
        });
      }, WS_BATTERIES_POLL_INTERVAL_MS);
    };

    const scheduleSystemPoll = () => {
      systemPollTimer?.cancel();
      systemPollTimer = null;
      if (stopped || closed || !authorized) return;
      if (!isSocketProduct(currentConfig.productType)) return;
      systemPollTimer = schedule(() => {
        if (stopped || closed || !authorized) return;
        void pollV2SystemOnce().finally(() => {
          if (!stopped && !closed && authorized) scheduleSystemPoll();
        });
      }, WS_SYSTEM_POLL_INTERVAL_MS);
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
            ctx.log.warn('homewizard: WebSocket keepalive timed out', { serial: currentConfig.serial });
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
      ctx.log.warn('homewizard: WebSocket disconnected', { serial: currentConfig.serial, reason });
      setHealth(false);

      if (shouldTryRediscover()) {
        void tryRediscoverHost().then((moved) => {
          if (stopped || wsFallbackToPolling) return;
          if (moved) {
            connectV2WebSocket();
            return;
          }
          const delay = backoffDelay(failureCount - 1);
          schedule(() => {
            if (!stopped && !wsFallbackToPolling) connectV2WebSocket();
          }, delay);
        });
        return;
      }

      const delay = backoffDelay(failureCount - 1);
      schedule(() => {
        if (!stopped && !wsFallbackToPolling) connectV2WebSocket();
      }, delay);
    };

    authTimer = schedule(() => {
      if (!authorized && !closed) {
        ctx.log.warn('homewizard: WebSocket authorization timed out', { serial: currentConfig.serial });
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
          serial: currentConfig.serial,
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
        ctx.log.warn('homewizard: ignoring malformed WebSocket JSON', { serial: currentConfig.serial });
        return;
      }

      const frame = HomeWizardWsFrameSchema.safeParse(raw);
      if (!frame.success) {
        ctx.log.warn('homewizard: ignoring invalid WebSocket frame', { serial: currentConfig.serial });
        return;
      }

      const { type, data } = frame.data;

      if (type === 'authorization_requested') {
        ws.send(JSON.stringify({ type: 'authorization', data: wsConfig.token }));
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
        scheduleSystemPoll();
        return;
      }

      if (authorized) resetSilenceWatch();

      if (type === 'measurement') {
        const parsed = HomeWizardV2MeasurementSchema.safeParse(data);
        if (!parsed.success) {
          ctx.log.warn('homewizard: ignoring invalid measurement frame', { serial: currentConfig.serial });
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
          ctx.log.warn('homewizard: ignoring invalid system frame', { serial: currentConfig.serial });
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
          ctx.log.warn('homewizard: ignoring invalid batteries frame', { serial: currentConfig.serial });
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
        ctx.log.warn('homewizard: WebSocket error frame', { serial: currentConfig.serial, data });
      }
    });

    ws.onError((err) => {
      if (stopped || closed || wsFallbackToPolling) return;
      ctx.log.warn('homewizard: WebSocket error', { serial: currentConfig.serial, error: err.message });
    });

    ws.onClose((code, reason) => {
      handleDisconnect(reason || `code_${code}`);
    });
  };

  // ---------------------------------------------------------------------------
  // Actions
  // ---------------------------------------------------------------------------
  const sendSocketPower = async (powerOn: boolean, signal: AbortSignal): Promise<NativeActionResult> => {
    if (!powerOn && control?.switchLock === true) {
      return { outcome: 'failed', errorCode: 'refused', detail: 'Switch lock is enabled' };
    }
    try {
      if (currentConfig.apiVersion === 'v1') {
        const res = await v1SetState(
          ctx,
          currentConfig.host,
          currentConfig.port,
          { power_on: powerOn },
          signal,
        );
        control = { ...control, ...normalizeV1State(res), powerOn };
      } else {
        const res = await v2SetSystem(
          ctx,
          httpsTransport(),
          v2Target(currentConfig),
          { power_on: powerOn },
          signal,
        );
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

  const sendSwitchLock = async (locked: boolean, signal: AbortSignal): Promise<NativeActionResult> => {
    try {
      if (currentConfig.apiVersion === 'v1') {
        const res = await v1SetState(
          ctx,
          currentConfig.host,
          currentConfig.port,
          { switch_lock: locked },
          signal,
        );
        control = {
          ...control,
          ...normalizeV1State(res),
          switchLock: locked,
          ...(locked ? { powerOn: true } : {}),
        };
      } else {
        const res = await v2SetSystem(
          ctx,
          httpsTransport(),
          v2Target(currentConfig),
          { switch_lock: locked },
          signal,
        );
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

  const sendLedBrightness = async (pct: number, signal: AbortSignal): Promise<NativeActionResult> => {
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) {
      return { outcome: 'failed', errorCode: 'out_of_range', detail: null };
    }
    const clampedPct = Math.round(pct);
    try {
      if (currentConfig.apiVersion === 'v1') {
        const raw255 = Math.round((clampedPct / 100) * 255);
        const res = await v1SetState(
          ctx,
          currentConfig.host,
          currentConfig.port,
          { brightness: raw255 },
          signal,
        );
        control = { ...control, ...normalizeV1State(res) };
      } else {
        const res = await v2SetSystem(
          ctx,
          httpsTransport(),
          v2Target(currentConfig),
          { status_led_brightness_pct: clampedPct },
          signal,
        );
        control = { ...control, ...normalizeV2System(res) };
      }
      emitSnapshot(false);
      return { outcome: 'done', errorCode: null, detail: null };
    } catch (err) {
      return mapActionError(err);
    }
  };

  const sendBatteryMode = async (mode: string, signal: AbortSignal): Promise<NativeActionResult> => {
    if (currentConfig.apiVersion !== 'v2' || !batteries) {
      return { outcome: 'failed', errorCode: 'unsupported', detail: null };
    }
    const allowed = batteryModeOptions(apiSemver);
    if (!allowed.includes(mode)) {
      return { outcome: 'failed', errorCode: 'out_of_range', detail: null };
    }
    try {
      const patch = buildBatteryModePatch(mode, apiSemver, batteries);
      const res = await v2SetBatteries(ctx, httpsTransport(), v2Target(currentConfig), patch, signal);
      batteries = normalizeV2Batteries(res) ?? { ...batteries, mode };
      emitSnapshot(false);
      return { outcome: 'done', errorCode: null, detail: null };
    } catch (err) {
      return mapActionError(err);
    }
  };

  const sendIdentify = async (signal: AbortSignal): Promise<NativeActionResult> => {
    try {
      if (currentConfig.apiVersion === 'v1') {
        await v1Identify(ctx, currentConfig.host, currentConfig.port, signal);
      } else {
        await v2Identify(ctx, httpsTransport(), v2Target(currentConfig), signal);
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
    // Each send below starts at once: this is the last point before the request leaves. A request still waiting for
    // a free connection when the host gives up ends with the action's signal, unsent.
    if (tooLate(req, ctx.now())) return notSent();
    const signal = req.signal;

    if (req.capabilityKey === 'switch') {
      if (req.action.kind === 'turn_on') return sendSocketPower(true, signal);
      if (req.action.kind === 'turn_off') return sendSocketPower(false, signal);
      if (req.action.kind === 'toggle') {
        if (control?.powerOn === undefined) {
          return { outcome: 'failed', errorCode: 'unknown_state', detail: null };
        }
        return sendSocketPower(!control.powerOn, signal);
      }
      return { outcome: 'failed', errorCode: 'unsupported', detail: null };
    }

    if (req.capabilityKey === 'keep_on') {
      if (req.action.kind === 'turn_on') return sendSwitchLock(true, signal);
      if (req.action.kind === 'turn_off') return sendSwitchLock(false, signal);
      if (req.action.kind === 'toggle') {
        if (control?.switchLock === undefined) {
          return { outcome: 'failed', errorCode: 'unknown_state', detail: null };
        }
        return sendSwitchLock(!control.switchLock, signal);
      }
      return { outcome: 'failed', errorCode: 'unsupported', detail: null };
    }

    if (req.capabilityKey === 'led_brightness') {
      if (req.action.kind === 'set_value' && typeof req.action.value === 'number') {
        return sendLedBrightness(req.action.value, signal);
      }
      if (req.action.kind === 'set_brightness') {
        return sendLedBrightness(req.action.brightness, signal);
      }
      return { outcome: 'failed', errorCode: 'unsupported', detail: null };
    }

    if (req.capabilityKey === 'battery_mode') {
      if (req.action.kind === 'set_value' && typeof req.action.value === 'string') {
        return sendBatteryMode(req.action.value, signal);
      }
      return { outcome: 'failed', errorCode: 'unsupported', detail: null };
    }

    if (req.capabilityKey === 'identify') {
      if (req.action.kind === 'press') return sendIdentify(signal);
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
    pinnedSession?.close();
    pinnedSession = null;
  };

  const onAbort = () => shutdown();
  if (ctx.signal.aborted) {
    shutdown();
  } else {
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    if (currentConfig.apiVersion === 'v1') {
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
