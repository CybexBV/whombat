// Running DoorBird instance: favorite-based HTTP push callbacks (reused across restarts and
// cleaned up on removal), monitor.cgi fallback stream, periodic health polling with backoff,
// camera stills, single-shot door relay pulses (never retried), and IR light control.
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
  hasAlwaysHttpOutput,
  isWhombatFavorite,
  MonitorStreamParser,
  mergeHttpScheduleOutput,
  openDoor,
  openMonitorStream,
  removeHttpFavorite,
  removeHttpScheduleOutputs,
  saveHttpFavorite,
  saveSchedule,
  turnLightOn,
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
  DOORBIRD_FAV_MOTION_TITLE,
  type DoorBirdCallbackEvent,
  type DoorBirdConfig,
  type DoorBirdFavorite,
  type DoorBirdScheduleEntry,
  type DoorBirdTarget,
  HEALTH_BACKOFF_INITIAL_MS,
  HEALTH_BACKOFF_MAX_MS,
  HEALTH_POLL_INTERVAL_MS,
  IR_LIGHT_AUTO_OFF_MS,
  MONITOR_BACKOFF_INITIAL_MS,
  MONITOR_BACKOFF_MAX_MS,
  MONITOR_BUSY_BACKOFF_MS,
  MOTION_CALLBACK_CLEAR_MS,
} from './types.js';

export interface DoorBirdRuntimeDeps {
  startCallbackServer?: CallbackServerFactory;
  resolveLocalAddress?: (ctx: IntegrationContext, deviceHost: string) => string | null;
}

function targetFromConfig(config: DoorBirdConfig): DoorBirdTarget {
  return {
    host: config.host,
    port: config.port,
    scheme: config.scheme,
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

function findMatchingFavorite(
  favorites: readonly DoorBirdFavorite[],
  title: string,
  urlPathSuffix: string,
  callbackToken: string,
): DoorBirdFavorite | null {
  const byTitle = favorites.find((f) => f.title === title);
  if (byTitle) return byTitle;
  const needle = `/doorbird/${callbackToken}/${urlPathSuffix}`;
  return favorites.find((f) => f.value.includes(needle)) ?? null;
}

/** Starts a running DoorBird instance with HTTP callback push and automatic `monitor.cgi` fallback. */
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
  let callbacksActive = false;
  let callbacksUnsupported = false;
  let monitorActive = false;
  let monitorAbort: AbortController | null = null;
  let healthBackoffMs = HEALTH_BACKOFF_INITIAL_MS;
  let monitorBackoffMs = MONITOR_BACKOFF_INITIAL_MS;
  const monitorHigh = new Map<string, boolean>();

  let pollTimer: { cancel(): void } | null = null;
  let monitorReconnectTimer: { cancel(): void } | null = null;
  let motionClearTimer: { cancel(): void } | null = null;
  let irLightOffTimer: { cancel(): void } | null = null;

  const nowIso = () => new Date(ctx.now()).toISOString();

  const setHealth = (next: boolean) => {
    if (answering === next) return;
    answering = next;
    events.health(next);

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

  /**
   * Starts the callback HTTP server and ensures Whombat's favorites and schedules exist on the
   * DoorBird without creating duplicates or altering Home Assistant's favorites.
   */
  const ensureCallbacksRegistered = async (
    preloadedSchedules?: DoorBirdScheduleEntry[],
  ): Promise<boolean> => {
    if (stopped || callbacksUnsupported) return false;
    const allocatedPort = ctx.listenerPorts?.[0];
    if (allocatedPort === undefined) return false;
    const localAddress = pickLocalAddress(ctx, config.host);
    if (!localAddress) return false;

    let server = callbackServer;
    if (!server) {
      try {
        server = await serverFactory({
          port: allocatedPort,
          localAddress,
          token: config.callbackToken,
          onEvent: handleCallbackEvent,
          log: ctx.log,
        });
        if (stopped) {
          await server.close();
          return false;
        }
        callbackServer = server;
      } catch (err) {
        ctx.log.warn('doorbird: unable to start callback server, falling back to monitor.cgi', {
          port: allocatedPort,
          error: err instanceof Error ? err.message : String(err),
        });
        return false;
      }
    }

    const abortCallbackServer = async () => {
      if (callbackServer) {
        const s = callbackServer;
        callbackServer = null;
        await s.close();
      }
      callbacksActive = false;
    };

    const favsRes = await fetchHttpFavorites(ctx, target, instanceAbort.signal);
    if (!favsRes.ok) {
      if (favsRes.kind === 'not_allowed' || favsRes.kind === 'not_found') {
        callbacksUnsupported = true;
      }
      ctx.log.warn('doorbird: favorites.cgi failed, falling back to monitor.cgi', {
        kind: favsRes.kind,
        status: favsRes.status,
      });
      await abortCallbackServer();
      return false;
    }

    let favorites = favsRes.value;
    const desired: {
      input: string;
      param: string;
      title: string;
      url: string;
      suffix: string;
    }[] = [
      ...doorbellParams.map((param) => ({
        input: 'doorbell',
        param,
        title: doorbellFavoriteTitle(param),
        url: server.urlForDoorbell(param),
        suffix: `doorbell/${encodeURIComponent(param)}`,
      })),
      {
        input: 'motion',
        param: '',
        title: DOORBIRD_FAV_MOTION_TITLE,
        url: server.urlForMotion(),
        suffix: 'motion',
      },
    ];

    const favIdByTitle = new Map<string, string>();
    let createdNew = false;

    for (const item of desired) {
      const existing = findMatchingFavorite(favorites, item.title, item.suffix, config.callbackToken);
      if (existing) {
        if (existing.value !== item.url || existing.title !== item.title) {
          const saveRes = await saveHttpFavorite(
            ctx,
            target,
            { id: existing.id, title: item.title, value: item.url },
            instanceAbort.signal,
          );
          if (!saveRes.ok) {
            if (saveRes.kind === 'not_allowed' || saveRes.kind === 'not_found') {
              callbacksUnsupported = true;
            }
            await abortCallbackServer();
            return false;
          }
        }
        favIdByTitle.set(item.title, existing.id);
      } else {
        const saveRes = await saveHttpFavorite(
          ctx,
          target,
          { title: item.title, value: item.url },
          instanceAbort.signal,
        );
        if (!saveRes.ok) {
          if (saveRes.kind === 'not_allowed' || saveRes.kind === 'not_found') {
            callbacksUnsupported = true;
          }
          await abortCallbackServer();
          return false;
        }
        createdNew = true;
      }
    }

    // Re-read favorites once to discover DoorBird-assigned IDs for newly created entries.
    if (createdNew) {
      const reloadRes = await fetchHttpFavorites(ctx, target, instanceAbort.signal);
      if (!reloadRes.ok) {
        await abortCallbackServer();
        return false;
      }
      favorites = reloadRes.value;
      for (const item of desired) {
        if (favIdByTitle.has(item.title)) continue;
        const found = findMatchingFavorite(favorites, item.title, item.suffix, config.callbackToken);
        if (!found) {
          await abortCallbackServer();
          return false;
        }
        favIdByTitle.set(item.title, found.id);
      }
    }

    let schedules = preloadedSchedules;
    if (!schedules) {
      const schedRes = await fetchSchedules(ctx, target, instanceAbort.signal);
      if (!schedRes.ok) {
        if (schedRes.kind === 'not_allowed' || schedRes.kind === 'not_found') {
          callbacksUnsupported = true;
        }
        await abortCallbackServer();
        return false;
      }
      schedules = schedRes.value;
    }

    for (const item of desired) {
      const favId = favIdByTitle.get(item.title);
      if (!favId) continue;
      const existingEntry = schedules.find((e) => e.input === item.input && (e.param ?? '') === item.param);
      if (existingEntry && hasAlwaysHttpOutput(existingEntry, favId)) {
        continue;
      }
      const merged = mergeHttpScheduleOutput(existingEntry, item.input, item.param, favId);
      const postRes = await saveSchedule(ctx, target, merged, instanceAbort.signal);
      if (!postRes.ok) {
        if (postRes.kind === 'not_allowed' || postRes.kind === 'not_found') {
          callbacksUnsupported = true;
        }
        await abortCallbackServer();
        return false;
      }
    }

    callbacksActive = true;
    monitorReconnectTimer?.cancel();
    monitorReconnectTimer = null;
    monitorAbort?.abort();
    monitorAbort = null;
    return true;
  };

  const scheduleMonitorReconnect = (delayMs: number) => {
    if (stopped || callbacksActive) return;
    monitorReconnectTimer?.cancel();
    monitorReconnectTimer = ctx.setTimeout(() => {
      monitorReconnectTimer = null;
      void runMonitorOnce();
    }, delayMs);
  };

  const runMonitorOnce = async (): Promise<void> => {
    if (stopped || callbacksActive || monitorActive) return;
    monitorReconnectTimer?.cancel();
    monitorReconnectTimer = null;
    monitorActive = true;
    const streamAbort = new AbortController();
    monitorAbort = streamAbort;
    const signal = AbortSignal.any([instanceAbort.signal, streamAbort.signal]);
    try {
      const streamRes = await openMonitorStream(ctx, target, signal);
      if (stopped) return;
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
            const key = `doorbell:${ev.param}`;
            const wasHigh = monitorHigh.get(key) === true;
            monitorHigh.set(key, ev.active);
            if (ev.active && !wasHigh) {
              emitDoorbellRing(ev.param);
            }
          } else {
            const wasHigh = monitorHigh.get('motion') === true;
            monitorHigh.set('motion', ev.active);
            if (ev.active !== wasHigh || !states.has(MOTION_CAPABILITY_KEY)) {
              emitMotion(ev.active, false);
            }
          }
        }
      };

      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (stopped) break;
          if (done) {
            processParsed(parser.flush());
            break;
          }
          if (value) {
            processParsed(parser.push(decoder.decode(value, { stream: true })));
          }
        }
      } finally {
        try {
          await reader.cancel();
        } catch {
          // stream already closed
        }
      }

      if (!stopped && !callbacksActive) {
        scheduleMonitorReconnect(MONITOR_BACKOFF_INITIAL_MS);
      }
    } catch (err) {
      if (!stopped) {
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

      if (wasDown || (!callbacksActive && !monitorActive)) {
        const registered = await ensureCallbacksRegistered();
        if (!registered && !stopped && !monitorActive) {
          void runMonitorOnce();
        }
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
    monitorReconnectTimer?.cancel();
    monitorReconnectTimer = null;
    motionClearTimer?.cancel();
    motionClearTimer = null;
    irLightOffTimer?.cancel();
    irLightOffTimer = null;
    monitorAbort?.abort();
    monitorAbort = null;
    instanceAbort.abort();
    const server = callbackServer;
    callbackServer = null;
    callbacksActive = false;
    if (server) {
      await server.close();
    }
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

    const registered = await ensureCallbacksRegistered(initialSchedules);
    if (!registered && !stopped) {
      void runMonitorOnce();
    }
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

        // Door relay pulse: single HTTP request, zero retries, `not_confirmed` on timeout/transport failure.
        const relayId = relayIdFromCapabilityKey(req.capabilityKey);
        if (relayId !== null) {
          const isOpenCommand =
            (req.action.kind === 'door' && req.action.command === 'open') ||
            req.action.kind === 'turn_on' ||
            req.action.kind === 'press';
          if (!isOpenCommand) {
            return { outcome: 'failed', errorCode: 'unsupported', detail: null };
          }
          const res = await openDoor(ctx, target, relayId, instanceAbort.signal);
          if (!res.ok) return mapActionFailure(res.kind, res.detail);
          return { outcome: 'done', errorCode: null, detail: null };
        }

        // IR illuminator: LAN API supports only light-on.cgi (hardware turns it off after ~3 minutes).
        if (req.capabilityKey === IR_LIGHT_CAPABILITY_KEY) {
          const currentlyOn = states.get(IR_LIGHT_CAPABILITY_KEY)?.on === true;
          const wantsOn =
            req.action.kind === 'turn_on' ||
            req.action.kind === 'press' ||
            (req.action.kind === 'toggle' && !currentlyOn);
          if (!wantsOn) {
            return { outcome: 'failed', errorCode: 'unsupported', detail: null };
          }
          const res = await turnLightOn(ctx, target, instanceAbort.signal);
          if (!res.ok) return mapActionFailure(res.kind, res.detail);

          irLightOffTimer?.cancel();
          const onState: HouseCapabilityState = {
            available: true,
            stale: false,
            lastChanged: nowIso(),
            on: true,
          };
          states.set(IR_LIGHT_CAPABILITY_KEY, onState);
          events.state(device.key, IR_LIGHT_CAPABILITY_KEY, onState);

          irLightOffTimer = ctx.setTimeout(() => {
            irLightOffTimer = null;
            if (stopped) return;
            const offState: HouseCapabilityState = {
              available: answering !== false,
              stale: answering === false,
              lastChanged: nowIso(),
              on: false,
            };
            states.set(IR_LIGHT_CAPABILITY_KEY, offState);
            events.state(device.key, IR_LIGHT_CAPABILITY_KEY, offState);
          }, IR_LIGHT_AUTO_OFF_MS);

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
 * Cleans up only Whombat's schedule outputs and HTTP favorites when the owner removes an instance.
 * Preserves Home Assistant's favorites, SIP entries, and user schedules untouched.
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

  const whombatFavs = favsRes.value.filter((f) => isWhombatFavorite(f, config.callbackToken));
  if (whombatFavs.length === 0) return;

  const whombatIds = new Set(whombatFavs.map((f) => f.id));

  const schedRes = await fetchSchedules(ctx, target);
  if (schedRes.ok) {
    for (const entry of schedRes.value) {
      const updated = removeHttpScheduleOutputs(entry, whombatIds);
      if (!updated.changed) continue;
      const saveRes = await saveSchedule(ctx, target, updated.entry);
      if (!saveRes.ok) {
        ctx.log.warn('doorbird: unable to clean schedule entry while removing instance', {
          input: entry.input,
          param: entry.param ?? '',
          kind: saveRes.kind,
        });
      }
    }
  } else {
    ctx.log.warn('doorbird: unable to read schedules while removing instance', {
      kind: schedRes.kind,
      status: schedRes.status,
    });
  }

  for (const fav of whombatFavs) {
    const delRes = await removeHttpFavorite(ctx, target, fav.id);
    if (!delRes.ok) {
      ctx.log.warn('doorbird: unable to remove HTTP favorite while removing instance', {
        id: fav.id,
        kind: delRes.kind,
      });
    }
  }
}
