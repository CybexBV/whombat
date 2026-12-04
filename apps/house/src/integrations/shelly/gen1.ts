// Shelly Gen1 HTTP client, action execution, polling, CoIoT push integration, mDNS MAC rediscovery,
// and sleepy-device lifecycle.

import {
  type HouseActionErrorCode,
  type HouseCapabilityKind,
  type HouseCapabilityState,
  mixRgbWhite,
} from '@whombat/core';
import { actionSignal, notSent, tooLate } from '../deadline.js';
import type {
  InstanceEvents,
  IntegrationContext,
  IntegrationInstance,
  NativeActionRequest,
  NativeActionResult,
  NativeDevice,
} from '../integration.js';
import { basicAuthHeader } from './auth.js';
import { getSharedCoIotHub, parseCoIotValiditySec } from './coiot.js';
import { rediscoverHostByMac } from './discovery.js';
import {
  applyCoIotValues,
  GEN1_EVENT_NAMES,
  type Gen1ChannelInfo,
  type Gen1LightEndpoint,
  type Gen1Mapped,
  gen1LightState,
  mapGen1Device,
  mapGen1RollerState,
  sleepyGen1Skeleton,
} from './gen1-map.js';
import { defaultWakeIntervalSec, isGen1AmbientTempModel, SLEEP_EXPIRY_MARGIN } from './models.js';
import type { ShellyConfig, ShellyTransports } from './types.js';

const DEFAULT_GEN1_POLL_MS = 15_000;
const DEFAULT_SLEEP_CHECK_MS = 30_000;
const DEFAULT_REDISCOVER_THROTTLE_MS = 60_000;
const HTTP_TIMEOUT_MS = 5_000;

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

export function formatHostUrl(host: string, port: number): string {
  const bare = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return port === 80 ? `http://${bare}` : `http://${bare}:${port}`;
}

function gen1Headers(
  config: Pick<ShellyConfig, 'authEnabled' | 'username' | 'password'>,
): Record<string, string> {
  if (config.authEnabled && config.password !== null) {
    return { Authorization: basicAuthHeader(config.username || 'admin', config.password) };
  }
  return {};
}

export function buildGen1ActionUrl(
  baseUrl: string,
  channel: Gen1ChannelInfo,
  req: NativeActionRequest,
): { ok: true; url: string } | { ok: false; errorCode: HouseActionErrorCode } {
  const { action } = req;

  if (channel.endpoint === 'relay') {
    if (action.kind === 'turn_on') return { ok: true, url: `${baseUrl}/relay/${channel.index}?turn=on` };
    if (action.kind === 'turn_off') return { ok: true, url: `${baseUrl}/relay/${channel.index}?turn=off` };
    if (action.kind === 'toggle') return { ok: true, url: `${baseUrl}/relay/${channel.index}?turn=toggle` };
    if (action.kind === 'door' && action.command === 'open') {
      return { ok: true, url: `${baseUrl}/relay/${channel.index}?turn=on` };
    }
    return { ok: false, errorCode: 'unsupported' };
  }

  if (channel.endpoint === 'roller') {
    if (action.kind === 'door') {
      if (action.command === 'open' || action.command === 'close' || action.command === 'stop') {
        return { ok: true, url: `${baseUrl}/roller/${channel.index}?go=${action.command}` };
      }
      return { ok: false, errorCode: 'unsupported' };
    }
    if (action.kind === 'set_cover') {
      if (action.tilt !== undefined) return { ok: false, errorCode: 'unsupported' };
      if (action.command) {
        return { ok: true, url: `${baseUrl}/roller/${channel.index}?go=${action.command}` };
      }
      if (action.position !== undefined) {
        if (!channel.supportsPosition) return { ok: false, errorCode: 'unsupported' };
        if (action.position < 0 || action.position > 100) return { ok: false, errorCode: 'out_of_range' };
        const pos = Math.round(action.position);
        return { ok: true, url: `${baseUrl}/roller/${channel.index}?go=to_pos&roller_pos=${pos}` };
      }
      return { ok: false, errorCode: 'unsupported' };
    }
    return { ok: false, errorCode: 'unsupported' };
  }

  // Light / Color / White endpoints.
  const ep = channel.endpoint;
  const inWhiteMode = ep === 'color' && channel.currentMode === 'white';
  const params = new URLSearchParams();
  if (action.kind === 'turn_off') {
    params.set('turn', 'off');
  } else if (action.kind === 'toggle') {
    params.set('turn', 'toggle');
  } else if (action.kind === 'turn_on') {
    params.set('turn', 'on');
    if (action.rgb !== undefined) {
      if (!channel.supportsColor) return { ok: false, errorCode: 'unsupported' };
      if (ep === 'color' && channel.supportsColorTemp) params.set('mode', 'color');
      const rgb =
        action.white !== undefined && !channel.supportsWhite
          ? mixRgbWhite(action.rgb, action.white)
          : action.rgb;
      params.set('red', String(Math.round(clamp(rgb[0], 0, 255))));
      params.set('green', String(Math.round(clamp(rgb[1], 0, 255))));
      params.set('blue', String(Math.round(clamp(rgb[2], 0, 255))));
      if (action.white !== undefined && channel.supportsWhite) {
        params.set('white', String(Math.round(clamp(action.white, 0, 255))));
      }
    }
    if (action.colorTempK !== undefined) {
      if (!channel.supportsColorTemp) return { ok: false, errorCode: 'unsupported' };
      if (
        (channel.minColorTempK && action.colorTempK < channel.minColorTempK) ||
        (channel.maxColorTempK && action.colorTempK > channel.maxColorTempK)
      ) {
        return { ok: false, errorCode: 'out_of_range' };
      }
      if (ep === 'color') params.set('mode', 'white');
      params.set('temp', String(Math.round(action.colorTempK)));
    }
    if (action.brightness !== undefined) {
      if (action.brightness < 0 || action.brightness > 100) return { ok: false, errorCode: 'out_of_range' };
      const br = String(Math.round(action.brightness));
      // Gen1 Bulb in white mode (or switching to color temp) uses `brightness`; color mode uses `gain`.
      const useGain =
        ep === 'color' && action.colorTempK === undefined && (action.rgb !== undefined || !inWhiteMode);
      params.set(useGain ? 'gain' : 'brightness', br);
    }
  } else if (action.kind === 'set_brightness') {
    if (action.brightness < 0 || action.brightness > 100) return { ok: false, errorCode: 'out_of_range' };
    const br = Math.round(action.brightness);
    if (br === 0) {
      params.set('turn', 'off');
    } else {
      params.set('turn', 'on');
      const useGain = ep === 'color' && !inWhiteMode;
      params.set(useGain ? 'gain' : 'brightness', String(br));
    }
  } else if (action.kind === 'set_color') {
    if (!channel.supportsColor) return { ok: false, errorCode: 'unsupported' };
    params.set('turn', 'on');
    if (ep === 'color' && channel.supportsColorTemp) params.set('mode', 'color');
    const rgb =
      action.white !== undefined && !channel.supportsWhite
        ? mixRgbWhite(action.rgb, action.white)
        : action.rgb;
    params.set('red', String(Math.round(clamp(rgb[0], 0, 255))));
    params.set('green', String(Math.round(clamp(rgb[1], 0, 255))));
    params.set('blue', String(Math.round(clamp(rgb[2], 0, 255))));
    if (action.white !== undefined && channel.supportsWhite) {
      params.set('white', String(Math.round(clamp(action.white, 0, 255))));
    }
  } else if (action.kind === 'set_color_temp') {
    if (!channel.supportsColorTemp) return { ok: false, errorCode: 'unsupported' };
    if (
      (channel.minColorTempK && action.colorTempK < channel.minColorTempK) ||
      (channel.maxColorTempK && action.colorTempK > channel.maxColorTempK)
    ) {
      return { ok: false, errorCode: 'out_of_range' };
    }
    params.set('turn', 'on');
    if (ep === 'color') params.set('mode', 'white');
    params.set('temp', String(Math.round(action.colorTempK)));
  } else {
    return { ok: false, errorCode: 'unsupported' };
  }

  return { ok: true, url: `${baseUrl}/${ep}/${channel.index}?${params.toString()}` };
}

/** Starts a live Shelly Gen1 instance (HTTP polling + safe CoIoT multicast push + MAC rediscovery). */
export async function startGen1Instance(
  ctx: IntegrationContext,
  config: ShellyConfig,
  events: InstanceEvents,
  transports?: ShellyTransports,
): Promise<IntegrationInstance> {
  let activeHost = config.host;
  let activePort = config.port;
  let baseUrl = formatHostUrl(activeHost, activePort);
  const headers = gen1Headers(config);
  const pollMs = transports?.gen1PollIntervalMs ?? DEFAULT_GEN1_POLL_MS;
  const sleepCheckMs = transports?.sleepCheckIntervalMs ?? DEFAULT_SLEEP_CHECK_MS;
  const rediscoverThrottleMs = transports?.rediscoverThrottleMs ?? DEFAULT_REDISCOVER_THROTTLE_MS;
  const isAmbientTemp = isGen1AmbientTempModel(config.model);

  let stopped = false;
  let device: NativeDevice | null = null;
  const states = new Map<string, HouseCapabilityState>();
  let channels = new Map<string, Gen1ChannelInfo>();
  let settingsCache: Record<string, unknown> | null = null;
  let lastCfgChangedCnt: number | null = null;
  let settingsDirty = false;
  const inputEventCounts = new Map<number, number>();
  let lastCoIotSerial: number | null = null;
  let answering = true;
  let sleepy = config.sleepy;
  let wakeIntervalMs = (config.wakeIntervalSec ?? defaultWakeIntervalSec(config.model, config.app)) * 1000;
  let lastReportAt = ctx.now();
  let pollInFlight = false;
  let consecutiveFailures = 0;
  let lastRediscoverAt = Number.NEGATIVE_INFINITY;

  async function fetchJson(
    path: string,
  ): Promise<{ ok: true; data: unknown } | { ok: false; status: number; detail: string }> {
    try {
      const res = await ctx.fetch(`${baseUrl}${path}`, {
        method: 'GET',
        headers,
        signal: ctx.signal,
        timeoutMs: HTTP_TIMEOUT_MS,
      });
      if (!res.ok) {
        const detail = (await res.text().catch(() => '')).trim().slice(0, 300);
        return { ok: false, status: res.status, detail };
      }
      const data = await res.json();
      return { ok: true, data };
    } catch (err) {
      return {
        ok: false,
        status: 0,
        detail: (err instanceof Error ? err.message : String(err)).slice(0, 300),
      };
    }
  }

  function setHealth(next: boolean): void {
    if (answering === next) return;
    answering = next;
    events.health(next);
    if (!next && device) {
      for (const [capKey, st] of states) {
        const updated: HouseCapabilityState = sleepy
          ? { ...st, available: false, stale: true }
          : { ...st, stale: true };
        states.set(capKey, updated);
        events.state(device.key, capKey, updated);
      }
    }
  }

  function applyMapped(mapped: Gen1Mapped, emitDevices: boolean): void {
    const prevCaps = device
      ? `${device.name}|${device.capabilities
          .map(
            (c) => `${c.key}:${c.kind}:${c.name}:${c.meta.nameKey ?? ''}:${Boolean(c.meta.supportsPosition)}`,
          )
          .join(',')}`
      : undefined;
    const nextCaps = `${mapped.device.name}|${mapped.device.capabilities
      .map((c) => `${c.key}:${c.kind}:${c.name}:${c.meta.nameKey ?? ''}:${Boolean(c.meta.supportsPosition)}`)
      .join(',')}`;
    device = mapped.device;
    channels = mapped.channels;
    if (mapped.wakeIntervalSec !== null) {
      sleepy = true;
      wakeIntervalMs = mapped.wakeIntervalSec * 1000;
    }

    for (const [idx, nextEv] of mapped.inputEvents) {
      const prevCnt = inputEventCounts.get(idx);
      inputEventCounts.set(idx, nextEv.count);
      if (prevCnt !== undefined && nextEv.count > prevCnt) {
        const capKey = `input:${idx}`;
        // Emit press events and `lastPressedAt` only for button inputs, never binary switch inputs.
        const cap = device.capabilities.find((c) => c.key === capKey);
        if (cap?.kind !== 'button') continue;
        const nowIso = new Date(ctx.now()).toISOString();
        const kind = GEN1_EVENT_NAMES[nextEv.event] ?? 'single_push';
        const st = mapped.states.get(capKey);
        if (st) mapped.states.set(capKey, { ...st, lastPressedAt: nowIso });
        events.event?.(device.key, capKey, { kind, at: ctx.now() });
      }
    }

    if (emitDevices || prevCaps !== nextCaps) {
      events.devices([device]);
    }
    for (const [capKey, nextState] of mapped.states) {
      const prev = states.get(capKey);
      states.set(capKey, nextState);
      if (!prev || JSON.stringify(prev) !== JSON.stringify(nextState)) {
        events.state(device.key, capKey, nextState);
      }
    }
  }

  function checkSleepExpiry(): void {
    if (!sleepy || stopped) return;
    if (ctx.now() - lastReportAt > wakeIntervalMs * SLEEP_EXPIRY_MARGIN) {
      setHealth(false);
    }
  }

  async function maybeRediscoverByMac(): Promise<boolean> {
    if (stopped || ctx.signal.aborted || sleepy) return false;
    if (ctx.now() - lastRediscoverAt < rediscoverThrottleMs) return false;
    lastRediscoverAt = ctx.now();
    const relocated = await rediscoverHostByMac(ctx, config.mac, 1);
    if (stopped || ctx.signal.aborted || !relocated) return false;
    if (relocated.host === activeHost && relocated.port === activePort) return false;
    activeHost = relocated.host;
    activePort = relocated.port;
    baseUrl = formatHostUrl(activeHost, activePort);
    ctx.log.info('Shelly Gen1 device relocated via mDNS', {
      mac: config.mac,
      host: activeHost,
      port: activePort,
    });
    return true;
  }

  async function pollOnce(initial: boolean): Promise<void> {
    if (stopped || ctx.signal.aborted || pollInFlight) return;
    pollInFlight = true;
    try {
      if (!settingsCache || settingsDirty) {
        const setRes = await fetchJson('/settings');
        if (stopped || ctx.signal.aborted) return;
        if (setRes.ok) {
          settingsCache = asObj(setRes.data);
          settingsDirty = false;
        }
      }
      const stRes = await fetchJson('/status');
      if (stopped || ctx.signal.aborted) return;

      if (!stRes.ok) {
        if (sleepy) {
          if (initial && !device) {
            device = sleepyGen1Skeleton(config);
            for (const cap of device.capabilities) {
              const initState: HouseCapabilityState = { available: true, stale: false, lastChanged: null };
              states.set(cap.key, initState);
            }
            events.devices([device]);
          }
          checkSleepExpiry();
          return;
        }
        consecutiveFailures += 1;
        setHealth(false);
        if (consecutiveFailures >= 2 && stRes.status !== 401 && stRes.status !== 403) {
          const moved = await maybeRediscoverByMac();
          if (moved) {
            pollInFlight = false;
            await pollOnce(false);
          }
        }
        return;
      }

      const stObj = asObj(stRes.data);
      const cfgCnt =
        typeof stObj?.cfg_changed_cnt === 'number' && Number.isFinite(stObj.cfg_changed_cnt)
          ? stObj.cfg_changed_cnt
          : null;
      if (cfgCnt !== null) {
        if (lastCfgChangedCnt !== null && cfgCnt !== lastCfgChangedCnt) {
          const freshSet = await fetchJson('/settings');
          if (stopped || ctx.signal.aborted) return;
          if (freshSet.ok) {
            settingsCache = asObj(freshSet.data);
            settingsDirty = false;
          } else {
            settingsDirty = true;
          }
        }
        lastCfgChangedCnt = cfgCnt;
      }

      consecutiveFailures = 0;
      lastReportAt = ctx.now();
      const mapped = mapGen1Device(config, settingsCache, stRes.data, ctx.now());
      if (!answering) {
        answering = true;
        events.health(true);
      }
      applyMapped(mapped, initial);
    } catch (err) {
      ctx.log.warn('Shelly Gen1 poll failed', {
        mac: config.mac,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      pollInFlight = false;
    }
  }

  await pollOnce(true);
  if (!device) {
    device = sleepyGen1Skeleton(config);
    events.devices([device]);
  }

  const hub = transports?.coiotHub === undefined ? getSharedCoIotHub(ctx.log) : transports.coiotHub;
  const unsubCoIot = hub
    ? hub.subscribe(
        config.mac,
        (packet) => {
          try {
            if (stopped || ctx.signal.aborted) return;
            // Refresh liveness before skipping unchanged serials so CoIoT heartbeats keep sleeping devices alive.
            lastReportAt = ctx.now();
            if (sleepy && !config.wakeIntervalSec) {
              const validSec = parseCoIotValiditySec(packet.validity);
              if (validSec !== null && validSec >= 60) wakeIntervalMs = validSec * 1000;
            }
            if (!answering) {
              answering = true;
              events.health(true);
              if (device) {
                for (const [capKey, st] of states) {
                  if (!st.available || st.stale) {
                    const recovered: HouseCapabilityState = { ...st, available: true, stale: false };
                    states.set(capKey, recovered);
                    events.state(device.key, capKey, recovered);
                  }
                }
              }
            }
            if (packet.serial !== null && packet.serial === lastCoIotSerial) return;
            lastCoIotSerial = packet.serial;

            const capKinds = new Map<string, HouseCapabilityKind>(
              (device?.capabilities ?? []).map((c) => [c.key, c.kind]),
            );
            const result = applyCoIotValues(
              packet,
              states,
              inputEventCounts,
              ctx.now(),
              (capKey, kind, at) => {
                if (device) events.event?.(device.key, capKey, { kind, at });
              },
              { isAmbientTempModel: isAmbientTemp, capabilities: capKinds },
            );
            if (device) {
              for (const capKey of result.changed) {
                const st = states.get(capKey);
                if (st) events.state(device.key, capKey, st);
              }
            }
            let triggerPoll = result.needsHttpRefresh;
            if (result.cfgChangedCnt !== null) {
              if (lastCfgChangedCnt !== null && result.cfgChangedCnt !== lastCfgChangedCnt) {
                settingsDirty = true;
                lastCfgChangedCnt = result.cfgChangedCnt;
                triggerPoll = true;
              } else if (lastCfgChangedCnt === null) {
                lastCfgChangedCnt = result.cfgChangedCnt;
              }
            }
            if (triggerPoll && !sleepy) {
              void pollOnce(false);
            }
          } catch (err) {
            ctx.log.warn('Shelly Gen1 CoIoT update failed', {
              mac: config.mac,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        },
        { getHost: () => activeHost },
      )
    : () => {};

  const pollTimer = sleepy
    ? ctx.setInterval(() => {
        try {
          checkSleepExpiry();
          void pollOnce(false);
        } catch (err) {
          ctx.log.warn('Shelly Gen1 sleep check failed', {
            mac: config.mac,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }, sleepCheckMs)
    : ctx.setInterval(() => {
        void pollOnce(false);
      }, pollMs);

  const onAbort = () => {
    stopped = true;
    pollTimer.cancel();
    unsubCoIot();
  };
  ctx.signal.addEventListener('abort', onAbort, { once: true });

  return {
    devices() {
      return device ? [device] : [];
    },
    stateOf(deviceKey, capabilityKey) {
      if (!device || device.key !== deviceKey) return null;
      return states.get(capabilityKey) ?? null;
    },
    async act(req: NativeActionRequest): Promise<NativeActionResult> {
      if (!device || device.key !== req.deviceKey) {
        return { outcome: 'failed', errorCode: 'no_entity', detail: null };
      }
      const cap = device.capabilities.find((c) => c.key === req.capabilityKey);
      if (!cap) {
        return { outcome: 'failed', errorCode: 'no_entity', detail: null };
      }
      if (cap.readOnly) {
        return { outcome: 'failed', errorCode: 'read_only', detail: null };
      }
      const channel = channels.get(req.capabilityKey);
      if (!channel) {
        return { outcome: 'failed', errorCode: 'unsupported', detail: null };
      }
      const built = buildGen1ActionUrl(baseUrl, channel, req);
      if (!built.ok) {
        return { outcome: 'failed', errorCode: built.errorCode, detail: null };
      }

      if (tooLate(req, ctx.now())) return notSent();
      try {
        const res = await ctx.fetch(built.url, {
          method: 'GET',
          headers,
          signal: actionSignal(req, ctx.signal),
          timeoutMs: HTTP_TIMEOUT_MS,
        });
        if (res.status === 401 || res.status === 403) {
          const detail = (await res.text().catch(() => '')).trim().slice(0, 300) || null;
          return { outcome: 'failed', errorCode: 'not_allowed', detail };
        }
        if (!res.ok) {
          const detail = (await res.text().catch(() => '')).trim().slice(0, 300) || null;
          return { outcome: 'failed', errorCode: res.status === 400 ? 'refused' : 'failed', detail };
        }

        const body = asObj(await res.json().catch(() => null));
        if (body) {
          const nowIso = new Date(ctx.now()).toISOString();
          const prev = states.get(req.capabilityKey);
          if (channel.endpoint === 'relay' && typeof body.ison === 'boolean') {
            const next: HouseCapabilityState = {
              ...prev,
              available: true,
              stale: false,
              lastChanged: nowIso,
              on: body.ison,
            };
            states.set(req.capabilityKey, next);
            events.state(device.key, req.capabilityKey, next);
          } else if (channel.endpoint === 'roller') {
            const mapped = mapGen1RollerState(body);
            const next: HouseCapabilityState = {
              ...prev,
              available: true,
              stale: false,
              lastChanged: nowIso,
              coverState: mapped.coverState,
              ...(mapped.position !== null ? { position: mapped.position } : {}),
            };
            states.set(req.capabilityKey, next);
            events.state(device.key, req.capabilityKey, next);
          } else if (typeof body.ison === 'boolean') {
            if (body.mode === 'white' || body.mode === 'color') {
              channel.currentMode = body.mode;
            }
            const spec = {
              endpoint: channel.endpoint as Gen1LightEndpoint,
              supportsColor: Boolean(channel.supportsColor),
              supportsWhite: Boolean(channel.supportsWhite),
              supportsColorTemp: Boolean(channel.supportsColorTemp),
              minColorTempK: channel.minColorTempK,
              maxColorTempK: channel.maxColorTempK,
              currentMode: channel.currentMode,
            };
            const next = gen1LightState(body, spec, nowIso);
            states.set(req.capabilityKey, next);
            events.state(device.key, req.capabilityKey, next);
          }
        }
        return { outcome: 'done', errorCode: null, detail: null };
      } catch (err) {
        const detail = err instanceof Error ? err.message.slice(0, 300) : null;
        return { outcome: 'not_confirmed', errorCode: 'not_confirmed', detail };
      }
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      pollTimer.cancel();
      unsubCoIot();
      ctx.signal.removeEventListener('abort', onAbort);
    },
  };
}
