// Running DoorBird instance:
// - Keeps `monitor.cgi` (read-only, up to 8 streams on the station) open AT ALL TIMES so no ring is
//   ever lost, even when HTTP callbacks cover every input; deduplicates rings/motion seen on both
//   paths within a few seconds while keeping the callback's button number.
// - Stays hands-off on schedules while any HTTP favorite starts with "Home Assistant".
// - Reads `schedule.cgi` fresh right before every write, verifies every write on read-back, removes
//   Whombat's output and marks the slot hands-off for the rest of the run if read-back fails, and
//   removes Whombat's output (read fresh, write, read back) if a foreign HTTP output appears beside it.
// - Aborts dead `monitor.cgi` streams immediately on health loss and restarts them on recovery.
// - Never retries a door relay pulse (`open-door.cgi`), and during `remove()` reads `schedule.cgi`
//   again after cleaning and deletes ONLY favorites no schedule entry uses.

import type { HouseCapabilityState } from '@whombat/core';
import { actionSignal, notSent, tooLate } from '../deadline.js';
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
  type DoorBirdCallbackHub,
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
  hasHomeAssistantFavorite,
  hasOwnHttpOutput,
  isOwnFavorite,
  MonitorStreamParser,
  mergeHttpScheduleOutput,
  motionFavoriteTitle,
  openDoor,
  openMonitorStream,
  referencedHttpFavoriteIds,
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
  type DoorBirdTarget,
  DUAL_PATH_DEDUP_WINDOW_MS,
  HEALTH_BACKOFF_INITIAL_MS,
  HEALTH_BACKOFF_MAX_MS,
  HEALTH_POLL_INTERVAL_MS,
  MONITOR_BACKOFF_INITIAL_MS,
  MONITOR_BACKOFF_MAX_MS,
  MONITOR_BUSY_BACKOFF_MS,
  MONITOR_RING_COALESCE_MS,
  MOTION_CALLBACK_CLEAR_MS,
} from './types.js';

export interface DoorBirdRuntimeDeps {
  startCallbackServer?: CallbackServerFactory;
  callbackHub?: DoorBirdCallbackHub;
  resolveLocalAddress?: (ctx: IntegrationContext) => string | null;
}

function targetFromConfig(config: DoorBirdConfig): DoorBirdTarget {
  return {
    host: config.host,
    username: config.username,
    password: config.password,
  };
}

function mapActionFailure(kind: DoorBirdErrorKind, detail: string | null): NativeActionResult {
  switch (kind) {
    case 'timed_out':
    case 'unreachable':
    case 'unconfirmed':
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

/** Starts a running DoorBird instance with always-on `monitor.cgi` and slot-safe HTTP callbacks. */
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
  /** Slots whose read-back failed: stay hands-off for the rest of this run and never count as covered. */
  const handsOffSlots = new Set<string>();
  let callbacksUnsupported = false;
  let lastCallbackCheckAt: number | null = null;
  let monitorActive = false;
  let monitorAbort: AbortController | null = null;
  let healthBackoffMs = HEALTH_BACKOFF_INITIAL_MS;
  let monitorBackoffMs = MONITOR_BACKOFF_INITIAL_MS;
  const monitorHigh = new Map<string, boolean>();

  // Dual-path 1-to-1 deduplication state (monitor.cgi + HTTP callbacks both stay active).
  let lastCallbackRingAt: number | null = null;
  let lastMonitorRingAt: number | null = null;
  let pendingMonitorRingTimer: { cancel(): void } | null = null;
  let unpairedCallbackMotionAt: number | null = null;
  let unpairedMonitorMotionAt: number | null = null;

  let pollTimer: { cancel(): void } | null = null;
  let monitorReconnectTimer: { cancel(): void } | null = null;
  let motionClearTimer: { cancel(): void } | null = null;

  const nowIso = () => new Date(ctx.now()).toISOString();
  const isOffline = () => answering === false;
  const isMultiButton = () =>
    doorbellParams.length > 1 || (doorbellParams.length === 1 && doorbellParams[0] !== '1');
  const hasActiveDoorbellCallback = () =>
    [...callbackCoveredInputs].some((key) => key.startsWith('doorbell:'));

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

  const emitDoorbellRing = (param: string | null) => {
    if (stopped) return;
    const cleanParam = param === null ? null : param.trim() || null;
    if (cleanParam !== null && !doorbellParams.includes(cleanParam)) {
      doorbellParams = [...doorbellParams, cleanParam].sort((a, b) =>
        a.localeCompare(b, undefined, { numeric: true }),
      );
      applyDevice(
        buildDoorBirdDevice(
          config,
          { deviceType: device.model, relays: relaysFromDevice(device) },
          doorbellParams,
        ),
        true,
      );
    }
    const capKey = doorbellCapabilityKey(cleanParam, isMultiButton());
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

  const recordMotion = (active: boolean, source: 'callback' | 'monitor', autoClear: boolean) => {
    if (stopped) return;
    motionClearTimer?.cancel();
    motionClearTimer = null;

    const now = ctx.now();
    const iso = new Date(now).toISOString();
    const prev = states.get(MOTION_CAPABILITY_KEY);
    const wasActive = prev?.value === true;

    if (active !== wasActive || !prev || prev.stale) {
      const next: HouseCapabilityState = {
        available: true,
        stale: false,
        lastChanged: iso,
        value: active,
      };
      states.set(MOTION_CAPABILITY_KEY, next);
      events.state(device.key, MOTION_CAPABILITY_KEY, next);
    }

    if (active) {
      if (source === 'callback') {
        if (unpairedMonitorMotionAt !== null && now - unpairedMonitorMotionAt < DUAL_PATH_DEDUP_WINDOW_MS) {
          unpairedMonitorMotionAt = null;
        } else {
          unpairedCallbackMotionAt = now;
          events.event?.(device.key, MOTION_CAPABILITY_KEY, { kind: 'motion', at: now });
        }
      } else if (
        unpairedCallbackMotionAt !== null &&
        now - unpairedCallbackMotionAt < DUAL_PATH_DEDUP_WINDOW_MS
      ) {
        unpairedCallbackMotionAt = null;
      } else {
        unpairedMonitorMotionAt = now;
        events.event?.(device.key, MOTION_CAPABILITY_KEY, { kind: 'motion', at: now });
      }
      if (autoClear) {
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
    }
  };

  const handleCallbackEvent = (event: DoorBirdCallbackEvent) => {
    if (stopped) return;
    if (answering === false) {
      healthBackoffMs = HEALTH_BACKOFF_INITIAL_MS;
      setHealth(true);
    }
    if (event.kind === 'doorbell') {
      const now = ctx.now();
      // Callback carries the button number: pair 1-to-1 with a queued unnumbered monitor ring.
      if (pendingMonitorRingTimer) {
        pendingMonitorRingTimer.cancel();
        pendingMonitorRingTimer = null;
        lastCallbackRingAt = null;
        lastMonitorRingAt = null;
        emitDoorbellRing(event.param);
        return;
      }
      if (lastMonitorRingAt !== null && now - lastMonitorRingAt < DUAL_PATH_DEDUP_WINDOW_MS) {
        // Monitor already emitted this ring after the coalescing window: pair 1-to-1 and drop duplicate.
        lastMonitorRingAt = null;
        return;
      }
      lastCallbackRingAt = now;
      emitDoorbellRing(event.param);
    } else {
      recordMotion(true, 'callback', true);
    }
  };

  const handleMonitorDoorbellRise = (param: string | null) => {
    const now = ctx.now();
    // Callback already emitted this ring with its button number within the dedup window: pair 1-to-1.
    if (lastCallbackRingAt !== null && now - lastCallbackRingAt < DUAL_PATH_DEDUP_WINDOW_MS) {
      lastCallbackRingAt = null;
      return;
    }
    // When callbacks are active on doorbell and monitor gave no button number, wait briefly so a
    // closely following callback can provide the exact button number; emit buttonless if none arrives.
    if (param === null && hasActiveDoorbellCallback()) {
      if (pendingMonitorRingTimer) return;
      pendingMonitorRingTimer = ctx.setTimeout(() => {
        pendingMonitorRingTimer = null;
        if (stopped) return;
        const firedAt = ctx.now();
        if (lastCallbackRingAt !== null && firedAt - lastCallbackRingAt < DUAL_PATH_DEDUP_WINDOW_MS) {
          lastCallbackRingAt = null;
          return;
        }
        lastMonitorRingAt = firedAt;
        emitDoorbellRing(null);
      }, MONITOR_RING_COALESCE_MS);
      return;
    }
    lastMonitorRingAt = now;
    emitDoorbellRing(param);
  };

  const scheduleMonitorReconnect = (delayMs: number) => {
    if (stopped || isOffline()) return;
    monitorReconnectTimer?.cancel();
    monitorReconnectTimer = ctx.setTimeout(() => {
      monitorReconnectTimer = null;
      void runMonitorOnce();
    }, delayMs);
  };

  const runMonitorOnce = async (): Promise<void> => {
    if (stopped || isOffline() || monitorActive) return;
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
            const key = `doorbell:${ev.param ?? ''}`;
            const wasHigh = monitorHigh.get(key) === true;
            monitorHigh.set(key, ev.active);
            if (ev.active && !wasHigh) {
              handleMonitorDoorbellRise(ev.param);
            }
          } else {
            const wasHigh = monitorHigh.get('motion') === true;
            monitorHigh.set('motion', ev.active);
            if (ev.active !== wasHigh || !states.has(MOTION_CAPABILITY_KEY)) {
              recordMotion(ev.active, 'monitor', false);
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

      if (!stopped && !streamAbort.signal.aborted && !isOffline()) {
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
   * Removes ONLY this instance's HTTP output from one schedule entry:
   * reads `schedule.cgi` fresh, writes the entry with Whombat's output stripped, and reads back.
   */
  const removeOwnOutputFromSlot = async (
    input: string,
    param: string,
    ownIds: ReadonlySet<string>,
  ): Promise<boolean> => {
    const freshRes = await fetchSchedules(ctx, target, instanceAbort.signal);
    if (stopped || !freshRes.ok) return false;
    const freshEntry = freshRes.value.find((e) => e.input === input && (e.param ?? '') === param);
    if (!freshEntry) return true;
    const updated = removeHttpScheduleOutputs(freshEntry, ownIds);
    if (!updated.changed) return true;
    const postRes = await saveSchedule(ctx, target, updated.entry, instanceAbort.signal);
    if (stopped || !postRes.ok) return false;
    const readBack = await fetchSchedules(ctx, target, instanceAbort.signal);
    return !stopped && readBack.ok;
  };

  /**
   * Reconciles HTTP callbacks alongside always-on `monitor.cgi`:
   * - Always keeps `monitor.cgi` running so no ring is lost.
   * - If Home Assistant is present (any HTTP favorite whose title starts with "Home Assistant")
   *   or a foreign HTTP output appeared alongside Whombat's output, removes Whombat's output cleanly
   *   from every affected schedule entry (read fresh, write, read back) and leaves Home Assistant
   *   hands-off while keeping `monitor.cgi` running.
   * - Reads `schedule.cgi` fresh right before every write, merges only if the slot is free, and
   *   verifies on read-back; a failed read-back removes Whombat's output and marks that slot
   *   hands-off for the rest of the run.
   */
  const reconcileEvents = async (): Promise<void> => {
    if (stopped) return;
    lastCallbackCheckAt = ctx.now();

    // Always keep `monitor.cgi` open alongside callbacks.
    if (!isOffline() && !monitorActive) {
      void runMonitorOnce();
    }

    const allocatedPort = ctx.listenerPorts?.[0];
    const localAddress = pickLocalAddress(ctx);
    if (callbacksUnsupported || allocatedPort === undefined || !localAddress) {
      await closeCallbackServer();
      return;
    }

    const favsRes = await fetchHttpFavorites(ctx, target, instanceAbort.signal);
    if (stopped) return;
    if (!favsRes.ok) {
      if (favsRes.kind === 'not_allowed' || favsRes.kind === 'not_found') {
        callbacksUnsupported = true;
      }
      ctx.log.warn('doorbird: favorites.cgi failed, using monitor.cgi only', {
        kind: favsRes.kind,
        status: favsRes.status,
      });
      await closeCallbackServer();
      return;
    }

    let favorites = favsRes.value;
    const ownFavIds = new Set(
      favorites.filter((f) => isOwnFavorite(f, config.callbackToken)).map((f) => f.id),
    );

    const scanSchedRes = await fetchSchedules(ctx, target, instanceAbort.signal);
    if (stopped) return;
    if (!scanSchedRes.ok) {
      if (scanSchedRes.kind === 'not_allowed' || scanSchedRes.kind === 'not_found') {
        callbacksUnsupported = true;
      }
      ctx.log.warn('doorbird: schedule.cgi failed, using monitor.cgi only', {
        kind: scanSchedRes.kind,
        status: scanSchedRes.status,
      });
      await closeCallbackServer();
      return;
    }

    const haPresent = hasHomeAssistantFavorite(favorites);

    // If Home Assistant is present or a foreign HTTP output appeared in an entry holding
    // Whombat's output, yield every affected slot cleanly (read fresh, write, read back).
    if (ownFavIds.size > 0) {
      for (const entry of scanSchedRes.value) {
        if (hasOwnHttpOutput(entry, ownFavIds) && (haPresent || hasForeignHttpOutput(entry, ownFavIds))) {
          await removeOwnOutputFromSlot(entry.input, entry.param ?? '', ownFavIds);
          if (stopped) return;
          callbackCoveredInputs.delete(slotKeyFor(entry.input, entry.param ?? ''));
        }
      }
    }

    // Stay completely hands-off while Home Assistant is configured on this station.
    if (haPresent) {
      await closeCallbackServer();
      return;
    }

    const desired = desiredTriggers();
    const candidateTriggers: DesiredTrigger[] = [];
    for (const item of desired) {
      if (handsOffSlots.has(item.slotKey)) continue;
      const existingEntry = scanSchedRes.value.find(
        (e) => e.input === item.input && (e.param ?? '') === item.param,
      );
      if (hasForeignHttpOutput(existingEntry, ownFavIds)) {
        continue;
      }
      candidateTriggers.push(item);
    }

    if (candidateTriggers.length === 0) {
      await closeCallbackServer();
      return;
    }

    if (
      callbackServer &&
      (callbackServer.localAddress !== localAddress ||
        (allocatedPort !== 0 && callbackServer.port !== allocatedPort))
    ) {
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
          ...(deps.callbackHub ? { hub: deps.callbackHub } : {}),
        });
        if (stopped) {
          await server.close();
          return;
        }
        callbackServer = server;
      } catch (err) {
        ctx.log.warn('doorbird: unable to start callback server, using monitor.cgi only', {
          port: allocatedPort,
          error: err instanceof Error ? err.message : String(err),
        });
        return;
      }
    }

    const favIdBySlot = new Map<string, string>();
    let createdNew = false;

    for (const item of candidateTriggers) {
      const desiredUrl = item.input === 'motion' ? server.urlForMotion() : server.urlForDoorbell(item.param);
      const existing = findOwnFavorite(favorites, config.callbackToken, desiredUrl, item.suffix);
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
        for (const item of candidateTriggers) {
          if (favIdBySlot.has(item.slotKey)) continue;
          const desiredUrl =
            item.input === 'motion' ? server.urlForMotion() : server.urlForDoorbell(item.param);
          const found = findOwnFavorite(favorites, config.callbackToken, desiredUrl, item.suffix);
          if (found) favIdBySlot.set(item.slotKey, found.id);
        }
      }
    }

    const nextCovered = new Set<string>();
    for (const item of candidateTriggers) {
      if (handsOffSlots.has(item.slotKey)) continue;
      const favId = favIdBySlot.get(item.slotKey);
      if (!favId) continue;

      // Read schedule.cgi fresh right before each write and check/merge against that fresh copy.
      const freshSchedRes = await fetchSchedules(ctx, target, instanceAbort.signal);
      if (stopped) return;
      if (!freshSchedRes.ok) continue;

      const freshEntry = freshSchedRes.value.find(
        (e) => e.input === item.input && (e.param ?? '') === item.param,
      );
      const ownIdsWithNew = new Set([...ownFavIds, favId]);

      if (hasForeignHttpOutput(freshEntry, ownIdsWithNew)) {
        if (hasOwnHttpOutput(freshEntry, ownIdsWithNew)) {
          await removeOwnOutputFromSlot(item.input, item.param, ownIdsWithNew);
          if (stopped) return;
        }
        continue;
      }

      if (freshEntry && hasAlwaysHttpOutput(freshEntry, favId)) {
        nextCovered.add(item.slotKey);
        continue;
      }

      const merged = mergeHttpScheduleOutput(freshEntry, item.input, item.param, favId);
      const postRes = await saveSchedule(ctx, target, merged, instanceAbort.signal);
      if (stopped) return;
      if (!postRes.ok) {
        if (postRes.kind === 'not_allowed' || postRes.kind === 'not_found') {
          callbacksUnsupported = true;
        }
        continue;
      }

      // Read schedule.cgi back immediately; on failure, clean up Whombat's output and mark hands-off.
      const readBack = await fetchSchedules(ctx, target, instanceAbort.signal);
      if (stopped) return;
      if (!readBack.ok || !verifyScheduleWrite(freshEntry, readBack.value, item.input, item.param, favId)) {
        ctx.log.warn(
          'doorbird: schedule read-back failed; removing Whombat output and marking slot hands-off',
          { input: item.input, param: item.param },
        );
        handsOffSlots.add(item.slotKey);
        await removeOwnOutputFromSlot(item.input, item.param, ownIdsWithNew);
        if (stopped) return;
        continue;
      }

      nextCovered.add(item.slotKey);
    }

    callbackCoveredInputs = nextCovered;
    if (callbackCoveredInputs.size === 0) {
      await closeCallbackServer();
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
      } else if (!monitorActive) {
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
    pendingMonitorRingTimer?.cancel();
    pendingMonitorRingTimer = null;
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

  // Initial sync on start: guarded body reads guarantee start() never throws on a broken reply.
  const initialInfo = await fetchInfo(ctx, target, instanceAbort.signal);
  if (stopped) {
    return makeInstance();
  }

  if (initialInfo.ok) {
    const schedRes = await fetchSchedules(ctx, target, instanceAbort.signal);
    if (stopped) return makeInstance();
    if (schedRes.ok) {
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

    await reconcileEvents();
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

        // Door relay pulse button: single HTTP request, zero retries, `not_confirmed` on timeout/body failure.
        const relayId = relayIdFromCapabilityKey(req.capabilityKey);
        if (relayId !== null) {
          const isOpenCommand =
            (req.action.kind === 'door' && req.action.command === 'open') || req.action.kind === 'press';
          if (!isOpenCommand) {
            return { outcome: 'failed', errorCode: 'unsupported', detail: null };
          }
          if (tooLate(req, ctx.now())) return notSent();
          const res = await openDoor(ctx, target, relayId, actionSignal(req, instanceAbort.signal));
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
          if (tooLate(req, ctx.now())) return notSent();
          const res = await turnLightOn(ctx, target, actionSignal(req, instanceAbort.signal));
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
 * when the owner removes an instance. Reads `schedule.cgi` fresh before each write, then reads
 * `schedule.cgi` again after cleaning and deletes ONLY favorites referenced by zero schedule entries.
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

  const initialSchedRes = await fetchSchedules(ctx, target);
  if (!initialSchedRes.ok) {
    ctx.log.warn('doorbird: unable to read schedules while removing instance; leaving favorites intact', {
      kind: initialSchedRes.kind,
      status: initialSchedRes.status,
    });
    return;
  }

  const slotsToClean: { input: string; param: string }[] = [];
  for (const entry of initialSchedRes.value) {
    if (hasOwnHttpOutput(entry, ownIds)) {
      slotsToClean.push({ input: entry.input, param: entry.param ?? '' });
    }
  }

  // Read fresh right before each schedule write so concurrent edits are never lost.
  for (const slot of slotsToClean) {
    const freshRes = await fetchSchedules(ctx, target);
    if (!freshRes.ok) continue;
    const freshEntry = freshRes.value.find((e) => e.input === slot.input && (e.param ?? '') === slot.param);
    if (!freshEntry) continue;
    const updated = removeHttpScheduleOutputs(freshEntry, ownIds);
    if (!updated.changed) continue;
    const saveRes = await saveSchedule(ctx, target, updated.entry);
    if (!saveRes.ok) {
      ctx.log.warn('doorbird: schedule cleanup failed while removing instance', {
        input: slot.input,
        param: slot.param,
        kind: saveRes.kind,
      });
    }
  }

  // Always read schedule.cgi again after cleaning and delete ONLY favorites no schedule entry uses.
  const verifySchedRes = await fetchSchedules(ctx, target);
  if (!verifySchedRes.ok) {
    ctx.log.warn(
      'doorbird: unable to re-read schedules before deleting favorites; leaving favorites intact',
      { kind: verifySchedRes.kind, status: verifySchedRes.status },
    );
    return;
  }

  const stillUsedIds = referencedHttpFavoriteIds(verifySchedRes.value);
  for (const fav of ownFavs) {
    if (stillUsedIds.has(fav.id)) {
      ctx.log.warn('doorbird: keeping favorite still referenced by a schedule entry', {
        id: fav.id,
      });
      continue;
    }
    const delRes = await removeHttpFavorite(ctx, target, fav.id);
    if (!delRes.ok) {
      ctx.log.warn('doorbird: unable to remove HTTP favorite while removing instance', {
        id: fav.id,
        kind: delRes.kind,
      });
    }
  }
}
