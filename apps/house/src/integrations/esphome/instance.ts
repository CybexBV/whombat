// Live ESPHome integration instance: pushes state updates over SubscribeStates, reconnects
// with exponential backoff, handles deep-sleep wake windows, executes confirmed commands, and
// captures camera stills on demand.
import type { HouseCapabilityState } from '@whombat/core';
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
  mapEsphomeDevice,
  mapEsphomeState,
  planEsphomeAction,
} from './mapping.js';
import type { EsphomeEntity, EsphomeStateMessage } from './messages.js';
import type { EsphomeConfig } from './setup.js';
import { type EsphomeDialer, nodeNetDialer } from './transport.js';

const INITIAL_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;
const MAX_SLEEP_POLL_MS = 5_000;
const DEFAULT_DEEP_SLEEP_GRACE_MS = 60 * 60 * 1_000;
const MIN_LEARNED_SLEEP_MS = 5_000;
const MAX_LEARNED_SLEEP_MS = 24 * 60 * 60 * 1_000;
const MIN_DEEP_SLEEP_MARGIN_MS = 30_000;
const DEEP_SLEEP_MARGIN_RATIO = 0.25;

export async function startEsphomeInstance(
  ctx: IntegrationContext,
  config: EsphomeConfig,
  events: InstanceEvents,
  dialer: EsphomeDialer = nodeNetDialer,
): Promise<IntegrationInstance> {
  let stopped = false;
  let session: EsphomeSession | null = null;
  let connecting = false;
  let currentDevice: NativeDevice | null = null;
  let lastDeviceSignature = '';
  let apiMinor = 14;
  let hasDeepSleep = false;
  let hasConnectedOnce = false;
  let lastAnswering: boolean | null = null;
  let isSleeping = false;
  let lastWakeAt: number | null = null;
  let learnedSleepIntervalMs: number | null = null;
  let backoffMs = INITIAL_BACKOFF_MS;
  let reconnectTimer: { cancel(): void } | null = null;
  let deepSleepTimer: { cancel(): void } | null = null;

  const entitiesByCapKey = new Map<string, EsphomeEntity>();
  const statesByCapKey = new Map<string, HouseCapabilityState>();

  const emitHealth = (answering: boolean) => {
    if (lastAnswering === answering) return;
    lastAnswering = answering;
    events.health(answering);
  };

  const cancelTimers = () => {
    reconnectTimer?.cancel();
    reconnectTimer = null;
    deepSleepTimer?.cancel();
    deepSleepTimer = null;
  };

  const markAllUnavailable = () => {
    if (!currentDevice) return;
    for (const cap of currentDevice.capabilities) {
      const prev = statesByCapKey.get(cap.key);
      const next: HouseCapabilityState = prev
        ? { ...prev, available: false, stale: true }
        : { available: false, stale: true, lastChanged: null };
      statesByCapKey.set(cap.key, next);
      events.state(currentDevice.key, cap.key, next);
    }
  };

  const computeDeepSleepGraceMs = (): number => {
    const baseMs =
      config.deepSleepIntervalSec !== null && config.deepSleepIntervalSec !== undefined
        ? config.deepSleepIntervalSec * 1_000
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

  const handleStateMessage = (msg: EsphomeStateMessage) => {
    if (stopped || !currentDevice) return;
    const capKey = capabilityKeyFor(msg);
    const entity = entitiesByCapKey.get(capKey);
    if (!entity) return;

    const nowMs = ctx.now();
    const nowIso = new Date(nowMs).toISOString();

    if (msg.type === 'event' && entity.type === 'event') {
      events.event?.(currentDevice.key, capKey, {
        kind: msg.eventType || 'press',
        at: nowMs,
      });
    }

    const mapped = mapEsphomeState(entity, msg, nowIso);
    if (!mapped) return;
    statesByCapKey.set(capKey, mapped);
    events.state(currentDevice.key, capKey, mapped);
  };

  const handleSessionClosed = (info: { expected: boolean; error: Error | null }) => {
    session = null;
    if (stopped || ctx.signal.aborted) return;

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
        host: config.host,
        port: config.port,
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
          host: config.host,
          port: config.port,
          encryptionKey: config.encryptionKey,
          password: config.password,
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
      const entities = await active.listEntities();

      if (stopped || ctx.signal.aborted) {
        await active.disconnect();
        return;
      }

      const nowMs = ctx.now();
      apiMinor = active.apiVersionMinor;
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
      backoffMs = INITIAL_BACKOFF_MS;
      session = active;
      connecting = false;

      entitiesByCapKey.clear();
      for (const e of entities) {
        entitiesByCapKey.set(capabilityKeyFor(e), e);
      }

      const device = mapEsphomeDevice(info, entities, config.friendlyName ?? config.nodeName, apiMinor);
      currentDevice = device;

      // Seed stateless capabilities (button, camera, event) as available on connect.
      const nowIso = new Date(nowMs).toISOString();
      for (const entity of entities) {
        if (entity.type === 'button' || entity.type === 'camera' || entity.type === 'event') {
          const capKey = capabilityKeyFor(entity);
          const prev = statesByCapKey.get(capKey);
          const next: HouseCapabilityState = {
            ...(prev ?? { lastChanged: nowIso }),
            available: true,
            stale: false,
          };
          statesByCapKey.set(capKey, next);
        }
      }

      const signature = JSON.stringify(device);
      if (signature !== lastDeviceSignature) {
        lastDeviceSignature = signature;
        events.devices([device]);
      }

      emitHealth(true);
      await active.subscribeStates();
    } catch (err) {
      connecting = false;
      if (active) {
        await active.disconnect().catch(() => {});
      }
      if (stopped || ctx.signal.aborted) return;

      // While a deep-sleep node is within its expected sleep window, failed reconnect probes are normal.
      if (!(hasDeepSleep && isSleeping && deepSleepTimer !== null)) {
        ctx.log.warn('esphome: connect attempt failed', {
          host: config.host,
          port: config.port,
          error: err instanceof Error ? err.message : String(err),
        });
        emitHealth(false);
        markAllUnavailable();
      }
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
      return currentDevice ? [currentDevice] : [];
    },

    stateOf(deviceKey: string, capabilityKey: string): HouseCapabilityState | null {
      if (!currentDevice || currentDevice.key !== deviceKey) return null;
      return statesByCapKey.get(capabilityKey) ?? null;
    },

    async act(req: NativeActionRequest): Promise<NativeActionResult> {
      if (stopped || !currentDevice || currentDevice.key !== req.deviceKey) {
        return { outcome: 'failed', errorCode: 'no_entity', detail: null };
      }
      const entity = entitiesByCapKey.get(req.capabilityKey);
      if (!entity) {
        return { outcome: 'failed', errorCode: 'no_entity', detail: null };
      }

      const currentState = statesByCapKey.get(req.capabilityKey) ?? null;
      const planned = planEsphomeAction(entity, currentState, req.action, apiMinor);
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
        events.state(currentDevice.key, req.capabilityKey, next);
      }

      return { outcome: 'done', errorCode: null, detail: null };
    },

    async still(
      deviceKey: string,
      capabilityKey: string,
    ): Promise<{ contentType: string; bytes: Uint8Array } | null> {
      if (stopped || !currentDevice || currentDevice.key !== deviceKey) return null;
      const entity = entitiesByCapKey.get(capabilityKey);
      if (entity?.type !== 'camera') return null;
      const active = session;
      if (!active?.isOpen) return null;

      const bytes = await active.requestCameraStill(entity.key, entity.deviceId);
      if (!bytes || bytes.length === 0) return null;
      return { contentType: detectImageContentType(bytes), bytes };
    },

    stop,
  };
}
