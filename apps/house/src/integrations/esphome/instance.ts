// Live ESPHome integration instance: pushes state updates over SubscribeStates, verifies
// node MAC identity, re-looks up DHCP address changes by MAC over mDNS, reconnects with
// exponential backoff, handles deep-sleep wake windows, executes confirmed commands, and
// captures camera stills on demand.

import type { HouseCapabilityState, HouseRgb } from '@whombat/core';
import { notSent, tooLate } from '../deadline.js';
import type {
  InstanceEvents,
  IntegrationContext,
  IntegrationInstance,
  NativeActionRequest,
  NativeActionResult,
  NativeDevice,
} from '../integration.js';
import { EsphomeSession } from './client.js';
import {
  capabilityKeyFor,
  detectImageContentType,
  type EsphomeApiVersion,
  isNormalizedMac,
  mapEsphomeDevices,
  mapEsphomeState,
  normalizeMac,
  planEsphomeAction,
} from './mapping.js';
import type { EsphomeEntity, EsphomeStateMessage } from './messages.js';
import { discoverEsphome, ESPHOME_DEFAULT_PORT, type EsphomeConfig } from './setup.js';
import { type EsphomeDialer, EsphomeError, nodeNetDialer } from './transport.js';

const INITIAL_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;
const MAX_SLEEP_POLL_MS = 5_000;
const DEFAULT_DEEP_SLEEP_GRACE_MS = 60 * 60 * 1_000;
const MIN_LEARNED_SLEEP_MS = 5_000;
const MAX_LEARNED_SLEEP_MS = 24 * 60 * 60 * 1_000;
const MIN_DEEP_SLEEP_MARGIN_MS = 30_000;
const DEEP_SLEEP_MARGIN_RATIO = 0.25;
const MDNS_RELOOKUP_THRESHOLD = 3;

function rgbEqual(a: HouseRgb | null | undefined, b: HouseRgb | null | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

function stateValuesEqual(a: HouseCapabilityState, b: HouseCapabilityState): boolean {
  return (
    a.on === b.on &&
    a.brightness === b.brightness &&
    a.colorTempK === b.colorTempK &&
    rgbEqual(a.rgb, b.rgb) &&
    a.coverState === b.coverState &&
    a.position === b.position &&
    a.tilt === b.tilt &&
    a.temperature === b.temperature &&
    a.targetTemp === b.targetTemp &&
    a.hvacMode === b.hvacMode &&
    a.hvacAction === b.hvacAction &&
    a.lockState === b.lockState &&
    a.alarmState === b.alarmState &&
    a.contactOpen === b.contactOpen &&
    a.value === b.value &&
    a.unit === b.unit &&
    a.powerW === b.powerW &&
    a.energyKwh === b.energyKwh &&
    a.direction === b.direction &&
    a.mediaTitle === b.mediaTitle &&
    a.mediaState === b.mediaState &&
    a.lastPressedAt === b.lastPressedAt
  );
}

interface EntityRecord {
  deviceKey: string;
  entity: EsphomeEntity;
}

export async function startEsphomeInstance(
  ctx: IntegrationContext,
  config: EsphomeConfig,
  events: InstanceEvents,
  dialer: EsphomeDialer = nodeNetDialer,
): Promise<IntegrationInstance> {
  let currentConfig: EsphomeConfig = { ...config, port: ESPHOME_DEFAULT_PORT };
  const expectedMac = isNormalizedMac(currentConfig.mac) ? normalizeMac(currentConfig.mac) : null;

  let stopped = false;
  let session: EsphomeSession | null = null;
  let connecting = false;
  let currentDevices: NativeDevice[] = [];
  let lastDeviceSignature = '';
  let apiVersion: EsphomeApiVersion = { major: 1, minor: 14 };
  let hasDeepSleep = false;
  let hasConnectedOnce = false;
  let lastAnswering: boolean | null = null;
  let lastHealthReason: 'unreachable' | 'auth_revoked' | undefined;
  let isSleeping = false;
  let lastWakeAt: number | null = null;
  let learnedSleepIntervalMs: number | null = null;
  let consecutiveFailures = 0;
  let backoffMs = INITIAL_BACKOFF_MS;
  let reconnectTimer: { cancel(): void } | null = null;
  let deepSleepTimer: { cancel(): void } | null = null;

  const entitiesByCapKey = new Map<string, EntityRecord>();
  const statesByCapKey = new Map<string, HouseCapabilityState>();

  const emitHealth = (answering: boolean, reason?: 'unreachable' | 'auth_revoked') => {
    const effectiveReason = answering ? undefined : reason;
    if (lastAnswering === answering && lastHealthReason === effectiveReason) return;
    lastAnswering = answering;
    lastHealthReason = effectiveReason;
    if (answering) {
      events.health(true);
    } else if (effectiveReason !== undefined) {
      events.health(false, effectiveReason);
    } else {
      events.health(false);
    }
  };

  const cancelTimers = () => {
    reconnectTimer?.cancel();
    reconnectTimer = null;
    deepSleepTimer?.cancel();
    deepSleepTimer = null;
  };

  const markAllUnavailable = () => {
    for (const dev of currentDevices) {
      for (const cap of dev.capabilities) {
        const prev = statesByCapKey.get(cap.key);
        if (prev && prev.available === false && prev.stale === true) continue;
        const next: HouseCapabilityState = prev
          ? { ...prev, available: false, stale: true }
          : { available: false, stale: true, lastChanged: null };
        statesByCapKey.set(cap.key, next);
        events.state(dev.key, cap.key, next);
      }
    }
  };

  const computeDeepSleepGraceMs = (): number => {
    const baseMs =
      currentConfig.deepSleepIntervalSec !== null && currentConfig.deepSleepIntervalSec !== undefined
        ? currentConfig.deepSleepIntervalSec * 1_000
        : (learnedSleepIntervalMs ?? DEFAULT_DEEP_SLEEP_GRACE_MS);
    const margin = Math.max(MIN_DEEP_SLEEP_MARGIN_MS, Math.round(baseMs * DEEP_SLEEP_MARGIN_RATIO));
    return baseMs + margin;
  };

  const scheduleReconnect = () => {
    if (stopped || ctx.signal.aborted || reconnectTimer || session || connecting) return;
    const cap = hasDeepSleep && isSleeping ? MAX_SLEEP_POLL_MS : MAX_BACKOFF_MS;
    const delay = Math.min(backoffMs, cap);
    backoffMs = Math.min(cap, backoffMs * 2);
    reconnectTimer = ctx.setTimeout(() => {
      reconnectTimer = null;
      void connectOnce();
    }, delay);
  };

  const rediscoverAddressByMac = async (): Promise<void> => {
    if (!expectedMac || stopped || ctx.signal.aborted) return;
    try {
      const found = await discoverEsphome(ctx);
      if (stopped || ctx.signal.aborted) return;
      const match = found.find(
        (entry) =>
          normalizeMac(entry.key) === expectedMac &&
          entry.host !== null &&
          entry.host.length > 0 &&
          entry.port === ESPHOME_DEFAULT_PORT,
      );
      if (match?.host && match.host !== currentConfig.host) {
        const previousHost = currentConfig.host;
        currentConfig = { ...currentConfig, host: match.host, port: ESPHOME_DEFAULT_PORT };
        backoffMs = INITIAL_BACKOFF_MS;
        ctx.log.info('esphome: updated node address from mDNS', {
          mac: expectedMac,
          previousHost,
          host: match.host,
        });
        events.config?.(currentConfig);
      }
    } catch {
      // mDNS lookup is best-effort; reconnect keeps retrying on backoff.
    }
  };

  const handleStateMessage = (msg: EsphomeStateMessage) => {
    if (stopped || currentDevices.length === 0) return;
    const capKey = capabilityKeyFor(msg);
    const entry = entitiesByCapKey.get(capKey);
    if (!entry) return;

    const nowMs = ctx.now();
    const nowIso = new Date(nowMs).toISOString();

    if (msg.type === 'event' && entry.entity.type === 'event') {
      events.event?.(entry.deviceKey, capKey, {
        kind: msg.eventType || 'press',
        at: nowMs,
      });
      const mapped = mapEsphomeState(entry.entity, msg, nowIso, apiVersion);
      if (!mapped) return;
      statesByCapKey.set(capKey, mapped);
      events.state(entry.deviceKey, capKey, mapped);
      return;
    }

    const mapped = mapEsphomeState(entry.entity, msg, nowIso, apiVersion);
    if (!mapped) return;

    const prev = statesByCapKey.get(capKey);
    if (prev) {
      const valuesSame = stateValuesEqual(prev, mapped);
      const next: HouseCapabilityState = valuesSame ? { ...mapped, lastChanged: prev.lastChanged } : mapped;
      if (valuesSame && prev.available === next.available && prev.stale === next.stale) {
        return;
      }
      statesByCapKey.set(capKey, next);
      events.state(entry.deviceKey, capKey, next);
      return;
    }

    statesByCapKey.set(capKey, mapped);
    events.state(entry.deviceKey, capKey, mapped);
  };

  const handleSessionClosed = (info: { expected: boolean; error: Error | null }) => {
    session = null;
    if (stopped || ctx.signal.aborted) return;

    const errCode = info.error instanceof EsphomeError ? info.error.code : null;
    if (errCode === 'wrong_key' || errCode === 'wrong_password') {
      ctx.log.warn('esphome: saved encryption key or password was rejected', {
        host: currentConfig.host,
        port: currentConfig.port,
        error: info.error?.message,
      });
      emitHealth(false, 'auth_revoked');
      markAllUnavailable();
      scheduleReconnect();
      return;
    }

    if (errCode === 'refused') {
      ctx.log.warn('esphome: device refused connection', {
        host: currentConfig.host,
        port: currentConfig.port,
        error: info.error?.message,
        detail: info.error instanceof EsphomeError ? info.error.detail : null,
      });
      emitHealth(false);
      markAllUnavailable();
      scheduleReconnect();
      return;
    }

    if (hasDeepSleep && hasConnectedOnce) {
      // A deep-sleep node stays available while asleep until it misses its own wake interval.
      isSleeping = true;
      if (!deepSleepTimer) {
        const graceMs = computeDeepSleepGraceMs();
        deepSleepTimer = ctx.setTimeout(() => {
          deepSleepTimer = null;
          if (stopped || session) return;
          isSleeping = false;
          emitHealth(false);
          markAllUnavailable();
        }, graceMs);
      }
      // Keep polling gently for the next wake without reporting an outage while within the grace window.
      backoffMs = INITIAL_BACKOFF_MS;
      scheduleReconnect();
      return;
    }

    if (!info.expected) {
      ctx.log.warn('esphome: connection lost, reconnecting', {
        host: currentConfig.host,
        port: currentConfig.port,
        error: info.error?.message,
      });
    }
    emitHealth(false);
    markAllUnavailable();
    scheduleReconnect();
  };

  const connectOnce = async (): Promise<void> => {
    if (stopped || ctx.signal.aborted || connecting || session) return;
    connecting = true;
    let active: EsphomeSession | null = null;
    try {
      active = await EsphomeSession.connect(
        {
          host: currentConfig.host,
          port: currentConfig.port,
          encryptionKey: currentConfig.encryptionKey,
          password: currentConfig.password,
          expectedMac,
          ctx,
          dialer,
        },
        {
          onState: handleStateMessage,
          onClose: (info) => {
            // Only notify disconnect after this session became the active live session.
            if (session === active) {
              handleSessionClosed(info);
            }
          },
        },
      );

      if (stopped || ctx.signal.aborted) {
        await active.disconnect();
        return;
      }

      const info = await active.deviceInfo();
      const actualMac = normalizeMac(info.macAddress);
      if (expectedMac && actualMac && actualMac !== expectedMac) {
        throw new EsphomeError(
          'server_mismatch',
          `Expected node MAC ${expectedMac} but reached ${actualMac}`,
        );
      }

      const entities = await active.listEntities();

      if (stopped || ctx.signal.aborted) {
        await active.disconnect();
        return;
      }

      const nowMs = ctx.now();
      apiVersion = { major: active.apiVersionMajor, minor: active.apiVersionMinor };
      hasDeepSleep = info.hasDeepSleep;

      if (hasDeepSleep) {
        if (lastWakeAt !== null) {
          const observed = nowMs - lastWakeAt;
          if (observed >= MIN_LEARNED_SLEEP_MS && observed <= MAX_LEARNED_SLEEP_MS) {
            learnedSleepIntervalMs =
              learnedSleepIntervalMs === null
                ? observed
                : Math.round((learnedSleepIntervalMs + observed) / 2);
          }
        }
        lastWakeAt = nowMs;
      }

      deepSleepTimer?.cancel();
      deepSleepTimer = null;
      isSleeping = false;
      hasConnectedOnce = true;
      consecutiveFailures = 0;
      backoffMs = INITIAL_BACKOFF_MS;
      session = active;
      connecting = false;

      const devices = mapEsphomeDevices(
        info,
        entities,
        currentConfig.friendlyName ?? currentConfig.nodeName,
        apiVersion,
      );
      currentDevices = devices;

      const deviceKeyByCapKey = new Map<string, string>();
      for (const dev of devices) {
        for (const cap of dev.capabilities) {
          deviceKeyByCapKey.set(cap.key, dev.key);
        }
      }

      entitiesByCapKey.clear();
      for (const entity of entities) {
        const capKey = capabilityKeyFor(entity);
        const deviceKey = deviceKeyByCapKey.get(capKey);
        if (deviceKey) {
          entitiesByCapKey.set(capKey, { deviceKey, entity });
        }
      }

      const signature = JSON.stringify(devices);
      if (signature !== lastDeviceSignature) {
        lastDeviceSignature = signature;
        events.devices(devices);
      }

      emitHealth(true);

      // Mark stateless capabilities (button, camera, event) available and emit state on connect/reconnect.
      const nowIso = new Date(nowMs).toISOString();
      for (const entity of entities) {
        if (entity.type === 'button' || entity.type === 'camera' || entity.type === 'event') {
          const capKey = capabilityKeyFor(entity);
          const entry = entitiesByCapKey.get(capKey);
          if (!entry) continue;
          const prev = statesByCapKey.get(capKey);
          const next: HouseCapabilityState = prev
            ? { ...prev, available: true, stale: false }
            : { available: true, stale: false, lastChanged: nowIso };
          if (!prev || prev.available !== next.available || prev.stale !== next.stale) {
            statesByCapKey.set(capKey, next);
            events.state(entry.deviceKey, capKey, next);
          }
        }
      }

      await active.subscribeStates();
    } catch (err) {
      if (session === active) {
        session = null;
      }
      if (active) {
        await active.disconnect().catch(() => {});
      }
      if (stopped || ctx.signal.aborted) return;

      const errCode = err instanceof EsphomeError ? err.code : null;
      const isMismatch = errCode === 'server_mismatch';
      const isAuthRevoked = errCode === 'wrong_key' || errCode === 'wrong_password';
      const isRefused = errCode === 'refused';
      const inSleepGrace = hasDeepSleep && isSleeping && deepSleepTimer !== null;

      // While a deep-sleep node is within its expected sleep window, failed reconnect probes are normal.
      if (!inSleepGrace || isMismatch || isAuthRevoked || isRefused) {
        consecutiveFailures += 1;
        if (isAuthRevoked) {
          ctx.log.warn('esphome: saved encryption key or password was rejected', {
            host: currentConfig.host,
            port: currentConfig.port,
            error: err instanceof Error ? err.message : String(err),
          });
        } else if (isRefused) {
          ctx.log.warn('esphome: device refused connection', {
            host: currentConfig.host,
            port: currentConfig.port,
            error: err instanceof Error ? err.message : String(err),
            detail: err instanceof EsphomeError ? err.detail : null,
          });
        } else {
          ctx.log.warn('esphome: connect attempt failed', {
            host: currentConfig.host,
            port: currentConfig.port,
            error: err instanceof Error ? err.message : String(err),
          });
        }
        emitHealth(false, isAuthRevoked ? 'auth_revoked' : undefined);
        markAllUnavailable();

        if (
          expectedMac &&
          !isAuthRevoked &&
          !isRefused &&
          (isMismatch || consecutiveFailures % MDNS_RELOOKUP_THRESHOLD === 0)
        ) {
          await rediscoverAddressByMac();
          if (stopped || ctx.signal.aborted) return;
        }
      }

      connecting = false;
      scheduleReconnect();
    } finally {
      connecting = false;
    }
  };

  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    ctx.signal.removeEventListener('abort', onAbort);
    cancelTimers();
    const active = session;
    session = null;
    if (active) {
      await active.disconnect().catch(() => {});
    }
  };

  const onAbort = () => {
    void stop();
  };
  ctx.signal.addEventListener('abort', onAbort, { once: true });

  await connectOnce();

  return {
    devices(): NativeDevice[] {
      return [...currentDevices];
    },

    stateOf(deviceKey: string, capabilityKey: string): HouseCapabilityState | null {
      const entry = entitiesByCapKey.get(capabilityKey);
      if (!entry || entry.deviceKey !== deviceKey) return null;
      return statesByCapKey.get(capabilityKey) ?? null;
    },

    async act(req: NativeActionRequest): Promise<NativeActionResult> {
      if (stopped || currentDevices.length === 0) {
        return { outcome: 'failed', errorCode: 'no_entity', detail: null };
      }
      const entry = entitiesByCapKey.get(req.capabilityKey);
      if (!entry || entry.deviceKey !== req.deviceKey) {
        return { outcome: 'failed', errorCode: 'no_entity', detail: null };
      }

      const currentState = statesByCapKey.get(req.capabilityKey) ?? null;
      const planned = planEsphomeAction(entry.entity, currentState, req.action, apiVersion);
      if (!planned.ok) {
        return { outcome: 'failed', errorCode: planned.errorCode, detail: planned.detail };
      }

      const active = session;
      if (!active?.isOpen) {
        return {
          outcome: 'failed',
          errorCode: isSleeping ? 'unavailable' : 'not_answering',
          detail: null,
        };
      }

      // Checked right before the write: nothing goes to the node once the person was told it wasn't confirmed.
      if (tooLate(req, ctx.now())) return notSent();
      // Never retry a command after writing it to the wire: report `not_confirmed` if unanswered.
      const result = await active.sendCommand(planned.messageId, planned.payload);
      if (result.status === 'write_failed') {
        return { outcome: 'failed', errorCode: 'not_reached', detail: result.detail };
      }
      if (result.status === 'not_confirmed') {
        return { outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: result.detail };
      }

      if (planned.recordPress) {
        const at = new Date(ctx.now()).toISOString();
        const next: HouseCapabilityState = {
          available: true,
          stale: false,
          lastChanged: at,
          lastPressedAt: at,
        };
        statesByCapKey.set(req.capabilityKey, next);
        events.state(entry.deviceKey, req.capabilityKey, next);
      }

      return { outcome: 'done', errorCode: null, detail: null };
    },

    async still(
      deviceKey: string,
      capabilityKey: string,
    ): Promise<{ contentType: string; bytes: Uint8Array } | null> {
      if (stopped || currentDevices.length === 0) return null;
      const entry = entitiesByCapKey.get(capabilityKey);
      if (!entry || entry.deviceKey !== deviceKey || entry.entity.type !== 'camera') return null;
      const active = session;
      if (!active?.isOpen) return null;

      const bytes = await active.requestCameraStill(entry.entity.key, entry.entity.deviceId);
      if (!bytes || bytes.length === 0) return null;
      return { contentType: detectImageContentType(bytes), bytes };
    },

    stop,
  };
}
