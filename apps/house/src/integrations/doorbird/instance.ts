// Running DoorBird instance:
// - Uses `monitor.cgi` (up to 8 read-only streams on the station) whenever another app (such as Home
//   Assistant) holds an input's HTTP schedule slot, or when the host does not supply `localAddress`
//   and `listenerPorts`.
// - Registers a token-scoped favorite and schedule only when the slot is free, reads `schedule.cgi`
//   back after every write to confirm Whombat's output is present and no other output changed, and
//   rechecks the registered URL periodically.
// - Aborts dead `monitor.cgi` streams immediately on health loss and restarts them on recovery.
// - Never retries a door relay pulse (`open-door.cgi`) and never deletes a favorite during `remove`
//   if cleaning its schedule reference failed.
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
  type CallbackServer,
  type CallbackServerFactory,
  resolveLocalAddress,
  startCallbackServer,
} from './callback-server.js';
import {
  type DoorBirdErrorKind,
  doorbellFavoriteTitle,
  extractDoorbellParams,
  fetchHttpFavorites,
  fetchInfo,
  fetchSchedules,
  fetchStill,
  findOwnFavorite,
  hasAlwaysHttpOutput,
  hasForeignHttpOutput,
  isOwnFavorite,
  MonitorStreamParser,
  mergeHttpScheduleOutput,
  motionFavoriteTitle,
  openDoor,
  openMonitorStream,
  removeHttpFavorite,
  removeHttpScheduleOutputs,
  saveHttpFavorite,
  saveSchedule,
  turnLightOn,
  verifyScheduleWrite,
} from './client.js';
import {
  buildDoorBirdDevice,
  CAMERA_CAPABILITY_KEY,
  devicesEqual,
  doorbellCapabilityKey,
  IR_LIGHT_CAPABILITY_KEY,
  initialStateForCapability,
  initialStatesForDevice,
  MOTION_CAPABILITY_KEY,
  relayIdFromCapabilityKey,
} from './model.js';
import {
  CALLBACK_RECHECK_INTERVAL_MS,
  type DoorBirdCallbackEvent,
  type DoorBirdConfig,
  type DoorBirdScheduleEntry,
  type DoorBirdTarget,
  HEALTH_BACKOFF_INITIAL_MS,
  HEALTH_BACKOFF_MAX_MS,
  HEALTH_POLL_INTERVAL_MS,
  MONITOR_BACKOFF_INITIAL_MS,
  MONITOR_BACKOFF_MAX_MS,
  MONITOR_BUSY_BACKOFF_MS,
  MOTION_CALLBACK_CLEAR_MS,
} from './types.js';

export interface DoorBirdRuntimeDeps {
  startCallbackServer?: CallbackServerFactory;
  resolveLocalAddress?: (ctx: IntegrationContext) => string | null;
}

function targetFromConfig(config: DoorBirdConfig): DoorBirdTarget {
  return {
    host: config.host,
    port: config.port,
    username: config.username,
    password: config.password,
  };
}

function mapActionFailure(kind: DoorBirdErrorKind, detail: string | null): NativeActionResult {
  switch (kind) {
    case 'timed_out':
    case 'unreachable':
      return { outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: null };
    case 'unauthorized':
    case 'refused':
      return { outcome: 'failed', errorCode: 'refused', detail };
    case 'not_allowed':
      return { outcome: 'failed', errorCode: 'not_allowed', detail };
    case 'not_found':
      return { outcome: 'failed', errorCode: 'no_entity', detail };
    case 'busy':
    case 'bad_response':
      return { outcome: 'failed', errorCode: 'failed', detail };
  }
}

interface DesiredTrigger {
  input: string;
  param: string;
  slotKey: string;
  title: string;
  suffix: string;
}

function slotKeyFor(input: string, param: string): string {
  return input === 'motion' ? 'motion' : `doorbell:${param || '1'}`;
}

/** Races `reader.read()` with an AbortSignal so a stuck TCP stream exits immediately on abort. */
async function readChunkWithAbort(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Promise<{ aborted: true } | { aborted: false; done: boolean; value: Uint8Array | undefined }> {
  if (signal.aborted) return { aborted: true };
  return new Promise((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      resolve({ aborted: true });
    };
    signal.addEventListener('abort', onAbort, { once: true });
    reader.read().then(
      (res) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        resolve({ aborted: false, done: res.done, value: res.value });
      },
      (err) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

/** Starts a running DoorBird instance with slot-safe HTTP callbacks and `monitor.cgi` fallback. */
export async function startDoorBird(
  ctx: IntegrationContext,
  config: DoorBirdConfig,
  events: InstanceEvents,
  deps: DoorBirdRuntimeDeps = {},
): Promise<IntegrationInstance> {
  const target = targetFromConfig(config);
  const serverFactory = deps.startCallbackServer ?? startCallbackServer;
  const pickLocalAddress = deps.resolveLocalAddress ?? resolveLocalAddress;

  const instanceAbort = new AbortController();
  let stopped = false;
  let answering: boolean | null = null;
  let doorbellParams = [...config.doorbellParams];
  let device: NativeDevice = buildDoorBirdDevice(config, null, doorbellParams);
  let states: Map<string, HouseCapabilityState> = initialStatesForDevice(
    device,
    false,
    new Date(ctx.now()).toISOString(),
  );

  let callbackServer: CallbackServer | null = null;
  let callbackCoveredInputs = new Set<string>();
  let callbacksUnsupported = false;
  let lastCallbackCheckAt: number | null = null;
  let monitorActive = false;
  let monitorAbort: AbortController | null = null;
  let healthBackoffMs = HEALTH_BACKOFF_INITIAL_MS;
  let monitorBackoffMs = MONITOR_BACKOFF_INITIAL_MS;
  const monitorHigh = new Map<string, boolean>();

  let pollTimer: { cancel(): void } | null = null;
  let monitorReconnectTimer: { cancel(): void } | null = null;
  let motionClearTimer: { cancel(): void } | null = null;

  const nowIso = () => new Date(ctx.now()).toISOString();
  const isOffline = () => answering === false;

  const desiredTriggers = (): DesiredTrigger[] => [
    ...doorbellParams.map((param) => ({
      input: 'doorbell',
      param,
      slotKey: slotKeyFor('doorbell', param),
      title: doorbellFavoriteTitle(config.callbackToken, param),
      suffix: `doorbell/${encodeURIComponent(param)}`,
    })),
    {
      input: 'motion',
      param: '',
      slotKey: slotKeyFor('motion', ''),
      title: motionFavoriteTitle(config.callbackToken),
      suffix: 'motion',
    },
  ];

  const allTriggersCoveredByCallbacks = (): boolean =>
    desiredTriggers().every((item) => callbackCoveredInputs.has(item.slotKey));

  const closeCallbackServer = async () => {
    const server = callbackServer;
    callbackServer = null;
    callbackCoveredInputs = new Set<string>();
    if (server) {
      await server.close();
    }
  };

  const abortMonitorStream = () => {
    monitorReconnectTimer?.cancel();
    monitorReconnectTimer = null;
    monitorAbort?.abort();
    monitorAbort = null;
  };

  const setHealth = (next: boolean) => {
    if (answering === next) return;
    answering = next;
    events.health(next);

    // Abort any hung or half-open monitor stream on outage so recovery always starts a fresh stream.
    if (!next) {
      abortMonitorStream();
    }

    // Reflect station availability on every capability without erasing the last heard readings.
    for (const [capKey, prev] of states) {
      if (prev.available === next && prev.stale === !next) continue;
      const updated: HouseCapabilityState = { ...prev, available: next, stale: !next };
      states.set(capKey, updated);
      events.state(device.key, capKey, updated);
    }
  };

  const applyDevice = (nextDevice: NativeDevice, available: boolean) => {
    const changed = !devicesEqual(device, nextDevice);
    device = nextDevice;
    const nextStates = new Map<string, HouseCapabilityState>();
    const iso = nowIso();
    for (const cap of device.capabilities) {
      const existing = states.get(cap.key);
      if (existing) {
        nextStates.set(cap.key, { ...existing, available, stale: !available });
      } else {
        nextStates.set(cap.key, initialStateForCapability(cap, available, iso));
      }
    }
    states = nextStates;
    if (changed) {
      events.devices([device]);
    }
  };

  const emitDoorbellRing = (param: string) => {
    if (stopped) return;
    const cleanParam = param.trim() || '1';
    const capKey = doorbellCapabilityKey(cleanParam);
    if (!states.has(capKey)) {
      if (!doorbellParams.includes(cleanParam)) {
        doorbellParams = [...doorbellParams, cleanParam].sort((a, b) =>
          a.localeCompare(b, undefined, { numeric: true }),
        );
      }
      applyDevice(
        buildDoorBirdDevice(
          config,
          { deviceType: device.model, relays: relaysFromDevice(device) },
          doorbellParams,
        ),
        true,
      );
    }
    const at = ctx.now();
    const iso = new Date(at).toISOString();
    const next: HouseCapabilityState = {
      available: true,
      stale: false,
      lastChanged: iso,
      lastPressedAt: iso,
    };
    states.set(capKey, next);
    events.state(device.key, capKey, next);
    events.event?.(device.key, capKey, { kind: 'ring', at });
  };

  const emitMotion = (active: boolean, autoClear: boolean) => {
    if (stopped) return;
    motionClearTimer?.cancel();
    motionClearTimer = null;

    const prev = states.get(MOTION_CAPABILITY_KEY);
    const wasActive = prev?.value === true;
    const at = ctx.now();
    const iso = new Date(at).toISOString();

    if (active !== wasActive || !prev || prev.stale || autoClear) {
      const next: HouseCapabilityState = {
        available: true,
        stale: false,
        lastChanged: iso,
        value: active,
      };
      states.set(MOTION_CAPABILITY_KEY, next);
      events.state(device.key, MOTION_CAPABILITY_KEY, next);
    }

    if (active && (!wasActive || autoClear)) {
      events.event?.(device.key, MOTION_CAPABILITY_KEY, { kind: 'motion', at });
    }

    if (active && autoClear) {
      motionClearTimer = ctx.setTimeout(() => {
        motionClearTimer = null;
        if (stopped) return;
        const cleared: HouseCapabilityState = {
          available: true,
          stale: false,
          lastChanged: nowIso(),
          value: false,
        };
        states.set(MOTION_CAPABILITY_KEY, cleared);
        events.state(device.key, MOTION_CAPABILITY_KEY, cleared);
      }, MOTION_CALLBACK_CLEAR_MS);
    }
  };

  const handleCallbackEvent = (event: DoorBirdCallbackEvent) => {
    if (stopped) return;
    if (answering === false) {
      healthBackoffMs = HEALTH_BACKOFF_INITIAL_MS;
      setHealth(true);
    }
    if (event.kind === 'doorbell') {
      emitDoorbellRing(event.param);
    } else {
      emitMotion(true, true);
    }
  };

  const scheduleMonitorReconnect = (delayMs: number) => {
    if (stopped || answering === false || allTriggersCoveredByCallbacks()) return;
    monitorReconnectTimer?.cancel();
    monitorReconnectTimer = ctx.setTimeout(() => {
      monitorReconnectTimer = null;
      void runMonitorOnce();
    }, delayMs);
  };

  const runMonitorOnce = async (): Promise<void> => {
    if (stopped || answering === false || allTriggersCoveredByCallbacks() || monitorActive) return;
    monitorReconnectTimer?.cancel();
    monitorReconnectTimer = null;
    monitorActive = true;
    const streamAbort = new AbortController();
    monitorAbort = streamAbort;
    const signal = AbortSignal.any([instanceAbort.signal, streamAbort.signal]);
    try {
      const streamRes = await openMonitorStream(ctx, target, signal);
      if (stopped || streamAbort.signal.aborted) return;
      if (!streamRes.ok) {
        ctx.log.warn('doorbird: monitor.cgi connection failed', {
          kind: streamRes.kind,
          status: streamRes.status,
        });
        if (streamRes.kind === 'busy') {
          scheduleMonitorReconnect(MONITOR_BUSY_BACKOFF_MS);
          return;
        }
        if (streamRes.kind === 'unreachable' || streamRes.kind === 'timed_out') {
          setHealth(false);
          return;
        }
        const delay = monitorBackoffMs;
        monitorBackoffMs = Math.min(monitorBackoffMs * 2, MONITOR_BACKOFF_MAX_MS);
        scheduleMonitorReconnect(delay);
        return;
      }

      monitorBackoffMs = MONITOR_BACKOFF_INITIAL_MS;
      if (answering !== true) {
        healthBackoffMs = HEALTH_BACKOFF_INITIAL_MS;
        setHealth(true);
      }

      const body = streamRes.value.body;
      if (!body) {
        scheduleMonitorReconnect(MONITOR_BACKOFF_INITIAL_MS);
        return;
      }

      const reader = body.getReader();
      const decoder = new TextDecoder();
      const parser = new MonitorStreamParser();

      const processParsed = (parsedEvents: ReturnType<MonitorStreamParser['push']>) => {
        for (const ev of parsedEvents) {
          if (ev.kind === 'doorbell') {
            const key = slotKeyFor('doorbell', ev.param);
            const wasHigh = monitorHigh.get(key) === true;
            monitorHigh.set(key, ev.active);
            // Skip triggers already covered by a verified HTTP callback so events never double-fire.
            if (callbackCoveredInputs.has(key)) continue;
            if (ev.active && !wasHigh) {
              emitDoorbellRing(ev.param);
            }
          } else {
            const wasHigh = monitorHigh.get('motion') === true;
            monitorHigh.set('motion', ev.active);
            if (callbackCoveredInputs.has('motion')) continue;
            if (ev.active !== wasHigh || !states.has(MOTION_CAPABILITY_KEY)) {
              emitMotion(ev.active, false);
            }
          }
        }
      };

      try {
        for (;;) {
          const step = await readChunkWithAbort(reader, signal);
          if (stopped || step.aborted) break;
          if (step.done) {
            processParsed(parser.flush());
            break;
          }
          if (step.value) {
            processParsed(parser.push(decoder.decode(step.value, { stream: true })));
          }
        }
      } finally {
        void reader.cancel().catch(() => {});
      }

      if (!stopped && !streamAbort.signal.aborted && !isOffline() && !allTriggersCoveredByCallbacks()) {
        scheduleMonitorReconnect(MONITOR_BACKOFF_INITIAL_MS);
      }
    } catch (err) {
      if (!stopped && !streamAbort.signal.aborted && !isOffline()) {
        ctx.log.warn('doorbird: monitor.cgi stream interrupted', {
          error: err instanceof Error ? err.message : String(err),
        });
        const delay = monitorBackoffMs;
        monitorBackoffMs = Math.min(monitorBackoffMs * 2, MONITOR_BACKOFF_MAX_MS);
        scheduleMonitorReconnect(delay);
      }
    } finally {
      if (monitorAbort === streamAbort) monitorAbort = null;
      monitorActive = false;
    }
  };

  /**
   * Reconciles event delivery:
   * - Never touches an input's HTTP schedule slot when another app already occupies it (uses `monitor.cgi`).
   * - Uses HTTP callbacks only when the host supplies both `listenerPorts` and `localAddress`.
   * - Reads `schedule.cgi` back after every write and falls back to `monitor.cgi` if Whombat's output
   *   is missing or any pre-existing output changed.
   */
  const reconcileEvents = async (preloadedSchedules?: DoorBirdScheduleEntry[]): Promise<void> => {
    if (stopped) return;
    lastCallbackCheckAt = ctx.now();

    const allocatedPort = ctx.listenerPorts?.[0];
    const localAddress = pickLocalAddress(ctx);
    if (callbacksUnsupported || allocatedPort === undefined || !localAddress) {
      await closeCallbackServer();
      if (!stopped && answering !== false && !monitorActive) {
        void runMonitorOnce();
      }
      return;
    }

    const favsRes = await fetchHttpFavorites(ctx, target, instanceAbort.signal);
    if (stopped) return;
    if (!favsRes.ok) {
      if (favsRes.kind === 'not_allowed' || favsRes.kind === 'not_found') {
        callbacksUnsupported = true;
      }
      ctx.log.warn('doorbird: favorites.cgi failed, using monitor.cgi', {
        kind: favsRes.kind,
        status: favsRes.status,
      });
      await closeCallbackServer();
      if (!stopped && answering !== false && !monitorActive) {
        void runMonitorOnce();
      }
      return;
    }

    let currentSchedules = preloadedSchedules;
    if (!currentSchedules) {
      const schedRes = await fetchSchedules(ctx, target, instanceAbort.signal);
      if (stopped) return;
      if (!schedRes.ok) {
        if (schedRes.kind === 'not_allowed' || schedRes.kind === 'not_found') {
          callbacksUnsupported = true;
        }
        ctx.log.warn('doorbird: schedule.cgi failed, using monitor.cgi', {
          kind: schedRes.kind,
          status: schedRes.status,
        });
        await closeCallbackServer();
        if (!stopped && answering !== false && !monitorActive) {
          void runMonitorOnce();
        }
        return;
      }
      currentSchedules = schedRes.value;
    }

    let favorites = favsRes.value;
    const ownFavIds = new Set(
      favorites.filter((f) => isOwnFavorite(f, config.callbackToken)).map((f) => f.id),
    );

    const desired = desiredTriggers();
    const freeTriggers: DesiredTrigger[] = [];
    for (const item of desired) {
      const existingEntry = currentSchedules.find(
        (e) => e.input === item.input && (e.param ?? '') === item.param,
      );
      if (hasForeignHttpOutput(existingEntry, ownFavIds)) {
        // Another app (e.g. Home Assistant or another Whombat) already holds this HTTP slot.
        continue;
      }
      freeTriggers.push(item);
    }

    if (freeTriggers.length === 0) {
      await closeCallbackServer();
      if (!stopped && answering !== false && !monitorActive) {
        void runMonitorOnce();
      }
      return;
    }

    // If the host changed localAddress, restart the callback server with the new address.
    if (callbackServer && callbackServer.localAddress !== localAddress) {
      await closeCallbackServer();
    }

    let server = callbackServer;
    if (!server) {
      try {
        server = await serverFactory({
          port: allocatedPort,
          localAddress,
          allowedHost: config.host,
          token: config.callbackToken,
          onEvent: handleCallbackEvent,
          log: ctx.log,
        });
        if (stopped) {
          await server.close();
          return;
        }
        callbackServer = server;
      } catch (err) {
        ctx.log.warn('doorbird: unable to start callback server, using monitor.cgi', {
          port: allocatedPort,
          error: err instanceof Error ? err.message : String(err),
        });
        if (!stopped && answering !== false && !monitorActive) {
          void runMonitorOnce();
        }
        return;
      }
    }

    const favIdBySlot = new Map<string, string>();
    let createdNew = false;

    for (const item of freeTriggers) {
      const desiredUrl = item.input === 'motion' ? server.urlForMotion() : server.urlForDoorbell(item.param);
      const existing = findOwnFavorite(favorites, config.callbackToken, item.suffix);
      if (existing) {
        if (existing.value !== desiredUrl || existing.title !== item.title) {
          const saveRes = await saveHttpFavorite(
            ctx,
            target,
            { id: existing.id, title: item.title, value: desiredUrl },
            instanceAbort.signal,
          );
          if (stopped) return;
          if (!saveRes.ok) {
            if (saveRes.kind === 'not_allowed' || saveRes.kind === 'not_found') {
              callbacksUnsupported = true;
            }
            continue;
          }
        }
        favIdBySlot.set(item.slotKey, existing.id);
      } else {
        const saveRes = await saveHttpFavorite(
          ctx,
          target,
          { title: item.title, value: desiredUrl },
          instanceAbort.signal,
        );
        if (stopped) return;
        if (!saveRes.ok) {
          if (saveRes.kind === 'not_allowed' || saveRes.kind === 'not_found') {
            callbacksUnsupported = true;
          }
          continue;
        }
        createdNew = true;
      }
    }

    // Re-read favorites once to discover DoorBird-assigned IDs for newly created entries.
    if (createdNew) {
      const reloadRes = await fetchHttpFavorites(ctx, target, instanceAbort.signal);
      if (stopped) return;
      if (reloadRes.ok) {
        favorites = reloadRes.value;
        for (const item of freeTriggers) {
          if (favIdBySlot.has(item.slotKey)) continue;
          const found = findOwnFavorite(favorites, config.callbackToken, item.suffix);
          if (found) favIdBySlot.set(item.slotKey, found.id);
        }
      }
    }

    const nextCovered = new Set<string>();
    for (const item of freeTriggers) {
      const favId = favIdBySlot.get(item.slotKey);
      if (!favId) continue;

      const beforeEntry = currentSchedules.find(
        (e) => e.input === item.input && (e.param ?? '') === item.param,
      );
      // Re-verify no foreign HTTP output appeared while we saved favorites.
      const ownIdsWithNew = new Set([...ownFavIds, favId]);
      if (hasForeignHttpOutput(beforeEntry, ownIdsWithNew)) {
        continue;
      }

      if (beforeEntry && hasAlwaysHttpOutput(beforeEntry, favId)) {
        nextCovered.add(item.slotKey);
        continue;
      }

      const merged = mergeHttpScheduleOutput(beforeEntry, item.input, item.param, favId);
      const postRes = await saveSchedule(ctx, target, merged, instanceAbort.signal);
      if (stopped) return;
      if (!postRes.ok) {
        if (postRes.kind === 'not_allowed' || postRes.kind === 'not_found') {
          callbacksUnsupported = true;
        }
        continue;
      }

      // Read schedule.cgi back after writing to verify Whombat's output is there and nothing else changed.
      const readBack = await fetchSchedules(ctx, target, instanceAbort.signal);
      if (stopped) return;
      if (!readBack.ok || !verifyScheduleWrite(beforeEntry, readBack.value, item.input, item.param, favId)) {
        ctx.log.warn(
          'doorbird: schedule read-back did not confirm Whombat output cleanly; falling back to monitor.cgi',
          { input: item.input, param: item.param },
        );
        continue;
      }

      currentSchedules = readBack.value;
      nextCovered.add(item.slotKey);
    }

    callbackCoveredInputs = nextCovered;

    if (callbackCoveredInputs.size === 0) {
      await closeCallbackServer();
    }

    if (allTriggersCoveredByCallbacks()) {
      abortMonitorStream();
    } else if (!stopped && answering !== false && !monitorActive) {
      void runMonitorOnce();
    }
  };

  const scheduleHealthPoll = (delayMs: number) => {
    if (stopped) return;
    pollTimer?.cancel();
    pollTimer = ctx.setTimeout(() => {
      pollTimer = null;
      void pollHealth();
    }, delayMs);
  };

  const pollHealth = async (): Promise<void> => {
    if (stopped) return;
    try {
      const infoRes = await fetchInfo(ctx, target, instanceAbort.signal);
      if (stopped) return;
      if (!infoRes.ok) {
        ctx.log.warn('doorbird: health poll failed', {
          kind: infoRes.kind,
          status: infoRes.status,
        });
        setHealth(false);
        const delay = healthBackoffMs;
        healthBackoffMs = Math.min(healthBackoffMs * 2, HEALTH_BACKOFF_MAX_MS);
        scheduleHealthPoll(delay);
        return;
      }

      const wasDown = answering === false;
      healthBackoffMs = HEALTH_BACKOFF_INITIAL_MS;
      const nextDevice = buildDoorBirdDevice(config, infoRes.value, doorbellParams);
      applyDevice(nextDevice, true);
      setHealth(true);

      const recheckDue =
        lastCallbackCheckAt === null || ctx.now() - lastCallbackCheckAt >= CALLBACK_RECHECK_INTERVAL_MS;

      if (wasDown || recheckDue) {
        await reconcileEvents();
      } else if (!allTriggersCoveredByCallbacks() && !monitorActive) {
        void runMonitorOnce();
      }

      scheduleHealthPoll(HEALTH_POLL_INTERVAL_MS);
    } catch (err) {
      if (stopped) return;
      ctx.log.warn('doorbird: unexpected error during health poll', {
        error: err instanceof Error ? err.message : String(err),
      });
      setHealth(false);
      const delay = healthBackoffMs;
      healthBackoffMs = Math.min(healthBackoffMs * 2, HEALTH_BACKOFF_MAX_MS);
      scheduleHealthPoll(delay);
    }
  };

  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    ctx.signal.removeEventListener('abort', onContextAbort);
    pollTimer?.cancel();
    pollTimer = null;
    motionClearTimer?.cancel();
    motionClearTimer = null;
    abortMonitorStream();
    instanceAbort.abort();
    await closeCallbackServer();
  };

  const onContextAbort = () => {
    void stop();
  };
  ctx.signal.addEventListener('abort', onContextAbort, { once: true });
  if (ctx.signal.aborted) {
    await stop();
    return makeInstance();
  }

  // Initial sync on start: never throw if the DoorBird is temporarily offline at startup.
  const initialInfo = await fetchInfo(ctx, target, instanceAbort.signal);
  if (stopped) {
    return makeInstance();
  }

  if (initialInfo.ok) {
    let initialSchedules: DoorBirdScheduleEntry[] | undefined;
    const schedRes = await fetchSchedules(ctx, target, instanceAbort.signal);
    if (stopped) return makeInstance();
    if (schedRes.ok) {
      initialSchedules = schedRes.value;
      doorbellParams = extractDoorbellParams(schedRes.value);
    } else if (schedRes.kind === 'not_allowed' || schedRes.kind === 'not_found') {
      callbacksUnsupported = true;
    }

    device = buildDoorBirdDevice(config, initialInfo.value, doorbellParams);
    states = initialStatesForDevice(device, true, nowIso());
    events.devices([device]);
    for (const [capKey, st] of states) {
      events.state(device.key, capKey, st);
    }
    answering = true;
    events.health(true);

    await reconcileEvents(initialSchedules);
    scheduleHealthPoll(HEALTH_POLL_INTERVAL_MS);
  } else {
    device = buildDoorBirdDevice(config, null, doorbellParams);
    states = initialStatesForDevice(device, false, nowIso());
    events.devices([device]);
    for (const [capKey, st] of states) {
      events.state(device.key, capKey, st);
    }
    answering = false;
    events.health(false);
    scheduleHealthPoll(healthBackoffMs);
    healthBackoffMs = Math.min(healthBackoffMs * 2, HEALTH_BACKOFF_MAX_MS);
  }

  function makeInstance(): IntegrationInstance {
    return {
      devices: () => [device],
      stateOf(deviceKey: string, capabilityKey: string): HouseCapabilityState | null {
        if (deviceKey !== device.key) return null;
        return states.get(capabilityKey) ?? null;
      },
      async act(req: NativeActionRequest): Promise<NativeActionResult> {
        if (stopped) {
          return { outcome: 'failed', errorCode: 'unavailable', detail: null };
        }
        if (req.deviceKey !== device.key) {
          return { outcome: 'failed', errorCode: 'no_entity', detail: null };
        }
        const cap = device.capabilities.find((c) => c.key === req.capabilityKey);
        if (!cap) {
          return { outcome: 'failed', errorCode: 'no_entity', detail: null };
        }
        if (cap.readOnly) {
          return { outcome: 'failed', errorCode: 'read_only', detail: null };
        }

        // Door relay pulse button: single HTTP request, zero retries, `not_confirmed` on timeout/transport error.
        const relayId = relayIdFromCapabilityKey(req.capabilityKey);
        if (relayId !== null) {
          const isOpenCommand =
            (req.action.kind === 'door' && req.action.command === 'open') || req.action.kind === 'press';
          if (!isOpenCommand) {
            return { outcome: 'failed', errorCode: 'unsupported', detail: null };
          }
          const res = await openDoor(ctx, target, relayId, instanceAbort.signal);
          if (!res.ok) return mapActionFailure(res.kind, res.detail);
          const iso = nowIso();
          const pressedState: HouseCapabilityState = {
            available: true,
            stale: false,
            lastChanged: iso,
            lastPressedAt: iso,
          };
          states.set(req.capabilityKey, pressedState);
          events.state(device.key, req.capabilityKey, pressedState);
          return { outcome: 'done', errorCode: null, detail: null };
        }

        // IR illuminator momentary button (`light-on.cgi`): no synthetic on/off state.
        if (req.capabilityKey === IR_LIGHT_CAPABILITY_KEY) {
          if (req.action.kind !== 'press') {
            return { outcome: 'failed', errorCode: 'unsupported', detail: null };
          }
          const res = await turnLightOn(ctx, target, instanceAbort.signal);
          if (!res.ok) return mapActionFailure(res.kind, res.detail);
          const iso = nowIso();
          const pressedState: HouseCapabilityState = {
            available: true,
            stale: false,
            lastChanged: iso,
            lastPressedAt: iso,
          };
          states.set(IR_LIGHT_CAPABILITY_KEY, pressedState);
          events.state(device.key, IR_LIGHT_CAPABILITY_KEY, pressedState);
          return { outcome: 'done', errorCode: null, detail: null };
        }

        return { outcome: 'failed', errorCode: 'unsupported', detail: null };
      },
      async still(
        deviceKey: string,
        capabilityKey: string,
      ): Promise<{ contentType: string; bytes: Uint8Array } | null> {
        if (stopped || deviceKey !== device.key || capabilityKey !== CAMERA_CAPABILITY_KEY) {
          return null;
        }
        const res = await fetchStill(ctx, target, instanceAbort.signal);
        return res.ok ? res.value : null;
      },
      stop,
    };
  }

  return makeInstance();
}

function relaysFromDevice(device: NativeDevice): string[] {
  const relays: string[] = [];
  for (const cap of device.capabilities) {
    const id = relayIdFromCapabilityKey(cap.key);
    if (id !== null) relays.push(id);
  }
  return relays;
}

/**
 * Cleans up only this instance's schedule outputs and HTTP favorites (matched strictly by token)
 * when the owner removes an instance. Never deletes a favorite if reading or updating `schedule.cgi`
 * failed, because deleting a referenced favorite on DoorBird can remove the whole schedule entry.
 */
export async function removeDoorBird(ctx: IntegrationContext, config: DoorBirdConfig): Promise<void> {
  const target = targetFromConfig(config);
  const favsRes = await fetchHttpFavorites(ctx, target);
  if (!favsRes.ok) {
    ctx.log.warn('doorbird: unable to read favorites while removing instance', {
      kind: favsRes.kind,
      status: favsRes.status,
    });
    return;
  }

  const ownFavs = favsRes.value.filter((f) => isOwnFavorite(f, config.callbackToken));
  if (ownFavs.length === 0) return;

  const ownIds = new Set(ownFavs.map((f) => f.id));

  const schedRes = await fetchSchedules(ctx, target);
  if (!schedRes.ok) {
    // Refuse to delete any favorite without knowing whether a schedule entry still references it.
    ctx.log.warn('doorbird: unable to read schedules while removing instance; leaving favorites intact', {
      kind: schedRes.kind,
      status: schedRes.status,
    });
    return;
  }

  const blockedFavIds = new Set<string>();
  for (const entry of schedRes.value) {
    const referencedOwnIds = entry.output
      .filter((o) => o.event === 'http' && ownIds.has(String(o.param ?? '')))
      .map((o) => String(o.param ?? ''));
    if (referencedOwnIds.length === 0) continue;

    const updated = removeHttpScheduleOutputs(entry, ownIds);
    if (!updated.changed) continue;

    const saveRes = await saveSchedule(ctx, target, updated.entry);
    if (!saveRes.ok) {
      ctx.log.warn(
        'doorbird: schedule cleanup failed while removing instance; keeping referenced favorite(s)',
        { input: entry.input, param: entry.param ?? '', kind: saveRes.kind },
      );
      for (const id of referencedOwnIds) blockedFavIds.add(id);
    }
  }

  for (const fav of ownFavs) {
    if (blockedFavIds.has(fav.id)) continue;
    const delRes = await removeHttpFavorite(ctx, target, fav.id);
    if (!delRes.ok) {
      ctx.log.warn('doorbird: unable to remove HTTP favorite while removing instance', {
        id: fav.id,
        kind: delRes.kind,
      });
    }
  }
}
