// Running Motion Blinds gateway instance: reads paired blinds via GetDeviceList + ReadDevice, follows state live
// through multicast Report packets (238.0.0.18:32101), confirms state with a ReadDevice after each command, runs a
// slow safety-net poll, tracks gateway health from Heartbeats and probes, and reconnects with exponential backoff.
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
  DEFAULT_READ_RETRY_DELAY_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  MotionAbortError,
  MotionBlindsClient,
  MotionSendError,
  MotionTimeoutError,
} from './client.js';
import {
  applyBlindData,
  type BlindRecord,
  CAP_COVER_BOTTOM,
  CAP_COVER_TOP,
  CAP_SWITCH,
  capabilityStatesOf,
  createBlindRecord,
  isGateBlind,
  planBlindAction,
  toNativeDevice,
} from './mapping.js';
import {
  computeAccessToken,
  isAccessTokenError,
  isActionRefusal,
  isBridgeDeviceType,
  MOTIONBLINDS_MULTICAST_GROUP,
  MOTIONBLINDS_MULTICAST_PORT,
  normalizeMac,
  parseMotionMessage,
} from './protocol.js';
import type { MotionBlindsConfig } from './setup.js';
import type { UdpSocketHandle, UdpTransport } from './transport.js';

export const DEFAULT_POST_COMMAND_READ_DELAY_MS = 2_000;
export const DEFAULT_HEALTH_CHECK_INTERVAL_MS = 30_000;
export const DEFAULT_HEARTBEAT_TIMEOUT_MS = 180_000;
export const DEFAULT_SLOW_POLL_INTERVAL_MS = 10 * 60 * 1000;
export const DEFAULT_RECONNECT_BASE_MS = 5_000;
export const DEFAULT_RECONNECT_MAX_MS = 60_000;

export interface MotionInstanceOptions {
  requestTimeoutMs?: number;
  readRetryDelayMs?: number;
  postCommandReadDelayMs?: number;
  healthCheckIntervalMs?: number;
  heartbeatTimeoutMs?: number;
  slowPollIntervalMs?: number;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
}

function sanitizeDetail(text: string | null | undefined): string | null {
  if (!text) return null;
  const trimmed = text.trim();
  return trimmed ? trimmed.slice(0, 300) : null;
}

export async function startMotionBlindsInstance(
  ctx: IntegrationContext,
  config: MotionBlindsConfig,
  events: InstanceEvents,
  transport: UdpTransport,
  opts: MotionInstanceOptions = {},
): Promise<IntegrationInstance> {
  const gatewayMac = normalizeMac(config.mac);
  const requestTimeoutMs = opts.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const readRetryDelayMs = opts.readRetryDelayMs ?? DEFAULT_READ_RETRY_DELAY_MS;
  const postCommandReadDelayMs = opts.postCommandReadDelayMs ?? DEFAULT_POST_COMMAND_READ_DELAY_MS;
  const healthCheckIntervalMs = opts.healthCheckIntervalMs ?? DEFAULT_HEALTH_CHECK_INTERVAL_MS;
  const heartbeatTimeoutMs = opts.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS;
  const slowPollIntervalMs = opts.slowPollIntervalMs ?? DEFAULT_SLOW_POLL_INTERVAL_MS;
  const reconnectBaseMs = opts.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS;
  const reconnectMaxMs = opts.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS;

  const client = new MotionBlindsClient(ctx, transport, {
    host: config.host,
    port: config.port,
    requestTimeoutMs,
    readRetryDelayMs,
  });

  const blinds = new Map<string, BlindRecord>();
  let currentToken: string | null = null;
  let lastHeartbeatDeviceCount: number | null = null;
  let answering: boolean | null = null;
  let lastHeardAt = 0;
  let stopped = false;
  let syncInFlight: Promise<boolean> | null = null;
  let hasSyncedOnce = false;

  let multicastSocket: UdpSocketHandle | null = null;
  let multicastReconnectTimer: { cancel(): void } | null = null;
  let multicastBackoffMs = reconnectBaseMs;

  let reconnectTimer: { cancel(): void } | null = null;
  let reconnectBackoffMs = reconnectBaseMs;

  const postCommandTimers = new Map<string, { cancel(): void }>();

  const nowIso = () => new Date(ctx.now()).toISOString();

  const snapshotDevices = (): NativeDevice[] =>
    [...blinds.values()].sort((a, b) => a.mac.localeCompare(b.mac)).map((b) => toNativeDevice(b));

  const emitAllStates = (stale: boolean) => {
    for (const blind of blinds.values()) {
      for (const [capKey, state] of capabilityStatesOf(blind, stale)) {
        events.state(blind.mac, capKey, state);
      }
    }
  };

  const setHealth = (nextAnswering: boolean) => {
    if (stopped) return;
    if (answering === nextAnswering) return;
    const prev = answering;
    answering = nextAnswering;
    events.health(nextAnswering);
    if (nextAnswering) {
      reconnectBackoffMs = reconnectBaseMs;
      reconnectTimer?.cancel();
      reconnectTimer = null;
      if (prev === false && blinds.size > 0) emitAllStates(false);
    } else {
      if (blinds.size > 0) emitAllStates(true);
      scheduleReconnect();
    }
  };

  const scheduleReconnect = () => {
    if (stopped || ctx.signal.aborted || answering === true || reconnectTimer) return;
    const delay = reconnectBackoffMs;
    reconnectBackoffMs = Math.min(reconnectMaxMs, reconnectBackoffMs * 2);
    reconnectTimer = ctx.setTimeout(() => {
      reconnectTimer = null;
      if (stopped || ctx.signal.aborted) return;
      void runSync().then((ok) => {
        if (!ok && !stopped && !ctx.signal.aborted) scheduleReconnect();
      });
    }, delay);
  };

  const scheduleMulticastReconnect = () => {
    if (stopped || ctx.signal.aborted || multicastReconnectTimer) return;
    const delay = multicastBackoffMs;
    multicastBackoffMs = Math.min(reconnectMaxMs, multicastBackoffMs * 2);
    multicastReconnectTimer = ctx.setTimeout(() => {
      multicastReconnectTimer = null;
      void openMulticastListener();
    }, delay);
  };

  const handleMulticastPacket = (payload: string) => {
    if (stopped) return;
    const msg = parseMotionMessage(payload);
    if (!msg) return;

    if (msg.msgType === 'Heartbeat') {
      if (normalizeMac(msg.mac) !== gatewayMac) return;
      lastHeardAt = ctx.now();
      if (msg.token && Buffer.byteLength(msg.token, 'utf8') === 16) {
        currentToken = msg.token;
      }
      const wasDown = answering === false;
      setHealth(true);
      const reportedCount =
        typeof msg.data?.numberOfDevices === 'number' ? Math.round(msg.data.numberOfDevices) : null;
      const countChanged =
        reportedCount !== null &&
        lastHeartbeatDeviceCount !== null &&
        reportedCount !== lastHeartbeatDeviceCount;
      if (reportedCount !== null) lastHeartbeatDeviceCount = reportedCount;
      if (!hasSyncedOnce || wasDown || countChanged) {
        void runSync();
      }
      return;
    }

    if (msg.msgType === 'Report') {
      const mac = normalizeMac(msg.mac);
      const blind = blinds.get(mac);
      if (!blind) return;
      lastHeardAt = ctx.now();
      setHealth(true);
      if (!msg.data) return;
      const diff = applyBlindData(blind, msg.data, nowIso());
      if (diff.structureChanged) events.devices(snapshotDevices());
      const states = capabilityStatesOf(blind, false);
      for (const capKey of diff.changedCapabilities) {
        const st = states.get(capKey);
        if (st) events.state(blind.mac, capKey, st);
      }
    }
  };

  const openMulticastListener = async (): Promise<void> => {
    if (stopped || ctx.signal.aborted || multicastSocket) return;
    try {
      const sock = await transport.openMulticast(MOTIONBLINDS_MULTICAST_GROUP, MOTIONBLINDS_MULTICAST_PORT);
      if (stopped || ctx.signal.aborted) {
        await sock.close();
        return;
      }
      multicastBackoffMs = reconnectBaseMs;
      multicastSocket = sock;
      sock.onMessage((packet) => {
        try {
          handleMulticastPacket(packet.payload);
        } catch (err) {
          ctx.log.warn('motionblinds multicast message error', {
            mac: gatewayMac,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });
      sock.onError((err) => {
        ctx.log.warn('motionblinds multicast socket error', { mac: gatewayMac, error: err.message });
        if (multicastSocket === sock) multicastSocket = null;
        void sock.close();
        scheduleMulticastReconnect();
      });
    } catch (err) {
      ctx.log.warn('motionblinds multicast open failed', {
        mac: gatewayMac,
        error: err instanceof Error ? err.message : String(err),
      });
      scheduleMulticastReconnect();
    }
  };

  const readOneBlind = async (blind: BlindRecord): Promise<void> => {
    if (stopped || ctx.signal.aborted) return;
    try {
      const ack = await client.readDevice(blind.rawMac, blind.deviceType, { attempts: 2 });
      if (stopped) return;
      lastHeardAt = ctx.now();
      setHealth(true);
      if (!ack.data) return;
      const diff = applyBlindData(blind, ack.data, nowIso());
      if (diff.structureChanged) events.devices(snapshotDevices());
      const states = capabilityStatesOf(blind, false);
      for (const capKey of diff.changedCapabilities) {
        const st = states.get(capKey);
        if (st) events.state(blind.mac, capKey, st);
      }
    } catch (err) {
      if (err instanceof MotionAbortError || stopped) return;
      ctx.log.warn('motionblinds ReadDevice failed', {
        mac: blind.mac,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  };

  const schedulePostCommandRead = (blind: BlindRecord) => {
    const existing = postCommandTimers.get(blind.mac);
    existing?.cancel();
    if (stopped || ctx.signal.aborted) return;
    const timer = ctx.setTimeout(() => {
      postCommandTimers.delete(blind.mac);
      void readOneBlind(blind);
    }, postCommandReadDelayMs);
    postCommandTimers.set(blind.mac, timer);
  };

  const runSync = (): Promise<boolean> => {
    if (stopped || ctx.signal.aborted) return Promise.resolve(false);
    if (syncInFlight) return syncInFlight;
    syncInFlight = (async () => {
      try {
        const listAck = await client.getDeviceList({ attempts: 2 });
        if (stopped) return false;
        if (Buffer.byteLength(listAck.token, 'utf8') === 16) {
          currentToken = listAck.token;
        }
        lastHeardAt = ctx.now();
        hasSyncedOnce = true;
        setHealth(true);

        const childEntries = listAck.data.filter((entry) => !isBridgeDeviceType(entry.deviceType));
        if (childEntries.length === 0 && !isBridgeDeviceType(listAck.deviceType)) {
          childEntries.push({ mac: listAck.mac, deviceType: listAck.deviceType });
        }

        const nextMacs = new Set<string>();
        let listStructureChanged = false;

        for (const entry of childEntries) {
          const mac = normalizeMac(entry.mac);
          if (!mac) continue;
          nextMacs.add(mac);
          const existing = blinds.get(mac);
          if (!existing) {
            blinds.set(mac, createBlindRecord(entry.mac, entry.deviceType));
            listStructureChanged = true;
          } else {
            existing.rawMac = entry.mac;
            if (existing.deviceType !== entry.deviceType) {
              existing.deviceType = entry.deviceType;
              listStructureChanged = true;
            }
          }
        }

        for (const mac of [...blinds.keys()]) {
          if (!nextMacs.has(mac)) {
            blinds.delete(mac);
            postCommandTimers.get(mac)?.cancel();
            postCommandTimers.delete(mac);
            listStructureChanged = true;
          }
        }

        const pendingStateEmits: { mac: string; capKeys: string[] }[] = [];

        for (const blind of blinds.values()) {
          if (stopped || ctx.signal.aborted) return false;
          try {
            const readAck = await client.readDevice(blind.rawMac, blind.deviceType, { attempts: 2 });
            if (stopped) return false;
            lastHeardAt = ctx.now();
            if (readAck.data) {
              const diff = applyBlindData(blind, readAck.data, nowIso());
              if (diff.structureChanged) listStructureChanged = true;
              if (diff.changedCapabilities.length > 0) {
                pendingStateEmits.push({ mac: blind.mac, capKeys: diff.changedCapabilities });
              }
            }
          } catch (readErr) {
            if (readErr instanceof MotionAbortError || stopped) return false;
            // Never let one unresponsive blind abort syncing the rest of the gateway.
            ctx.log.warn('motionblinds ReadDevice failed during sync', {
              mac: blind.mac,
              error: readErr instanceof Error ? readErr.message : String(readErr),
            });
          }
        }

        if (listStructureChanged) {
          events.devices(snapshotDevices());
        }
        for (const { mac, capKeys } of pendingStateEmits) {
          const blind = blinds.get(mac);
          if (!blind) continue;
          const states = capabilityStatesOf(blind, false);
          for (const capKey of capKeys) {
            const st = states.get(capKey);
            if (st) events.state(mac, capKey, st);
          }
        }
        return true;
      } catch (err) {
        if (err instanceof MotionAbortError || stopped) return false;
        ctx.log.warn('motionblinds sync failed', {
          host: config.host,
          mac: gatewayMac,
          error: err instanceof Error ? err.message : String(err),
        });
        setHealth(false);
        return false;
      } finally {
        syncInFlight = null;
      }
    })();
    return syncInFlight;
  };

  // Start multicast listener and perform the initial sync.
  await openMulticastListener();
  await runSync();
  if (answering === null && !stopped) {
    setHealth(false);
  }

  // Heartbeat watchdog: when no Heartbeat, Report or unicast ack arrived within the timeout, probe before marking down.
  const healthTimer = ctx.setInterval(() => {
    if (stopped || ctx.signal.aborted || answering !== true) return;
    if (ctx.now() - lastHeardAt < heartbeatTimeoutMs) return;
    void runSync();
  }, healthCheckIntervalMs);

  // Slow safety-net poll: catches missed multicast reports, battery changes and added/removed blinds.
  const slowPollTimer = ctx.setInterval(() => {
    if (stopped || ctx.signal.aborted || answering !== true) return;
    void runSync();
  }, slowPollIntervalMs);

  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    ctx.signal.removeEventListener('abort', onAbort);
    healthTimer.cancel();
    slowPollTimer.cancel();
    reconnectTimer?.cancel();
    reconnectTimer = null;
    multicastReconnectTimer?.cancel();
    multicastReconnectTimer = null;
    for (const timer of postCommandTimers.values()) timer.cancel();
    postCommandTimers.clear();

    const mSock = multicastSocket;
    multicastSocket = null;
    await Promise.all([client.close(), mSock ? mSock.close() : Promise.resolve()]);
  };

  const onAbort = () => {
    void stop();
  };
  ctx.signal.addEventListener('abort', onAbort, { once: true });

  const sendActionOnce = async (
    blind: BlindRecord,
    token: string,
    data: Parameters<MotionBlindsClient['writeDevice']>[3],
  ) => {
    const accessToken = computeAccessToken(token, config.key);
    return client.writeDevice(blind.rawMac, blind.deviceType, accessToken, data, { attempts: 1 });
  };

  const applyAcceptedWrite = (
    blind: BlindRecord,
    capabilityKey: string,
    ackData: Parameters<typeof applyBlindData>[1] | undefined,
    plan: Extract<ReturnType<typeof planBlindAction>, { ok: true }>,
  ) => {
    const iso = nowIso();
    if (ackData) {
      const diff = applyBlindData(blind, ackData, iso);
      if (diff.structureChanged) events.devices(snapshotDevices());
      const states = capabilityStatesOf(blind, false);
      for (const capKey of diff.changedCapabilities) {
        const st = states.get(capKey);
        if (st) events.state(blind.mac, capKey, st);
      }
    }

    const latestPos =
      capabilityKey === CAP_COVER_TOP
        ? blind.positionTop
        : capabilityKey === CAP_COVER_BOTTOM
          ? blind.positionBottom
          : blind.position;
    const alreadyAtTarget =
      ackData !== undefined && plan.targetPosition !== undefined && latestPos === plan.targetPosition;

    if (plan.optimisticCoverState && !alreadyAtTarget) {
      const changed =
        capabilityKey === CAP_COVER_TOP
          ? blind.coverStateTop !== plan.optimisticCoverState
          : capabilityKey === CAP_COVER_BOTTOM
            ? blind.coverStateBottom !== plan.optimisticCoverState
            : blind.coverState !== plan.optimisticCoverState;
      if (changed) {
        if (capabilityKey === CAP_COVER_TOP) blind.coverStateTop = plan.optimisticCoverState;
        else if (capabilityKey === CAP_COVER_BOTTOM) blind.coverStateBottom = plan.optimisticCoverState;
        else blind.coverState = plan.optimisticCoverState;
        blind.lastChanged = iso;
        const st = capabilityStatesOf(blind, false).get(capabilityKey);
        if (st) events.state(blind.mac, capabilityKey, st);
      }
    } else if (plan.optimisticSwitchOn !== undefined && capabilityKey === CAP_SWITCH) {
      if (blind.switchOn !== plan.optimisticSwitchOn) {
        blind.switchOn = plan.optimisticSwitchOn;
        blind.lastChanged = iso;
        const st = capabilityStatesOf(blind, false).get(CAP_SWITCH);
        if (st) events.state(blind.mac, CAP_SWITCH, st);
      }
    }
  };

  const act = async (req: NativeActionRequest): Promise<NativeActionResult> => {
    if (stopped || ctx.signal.aborted) {
      return { outcome: 'failed', errorCode: 'unavailable', detail: null };
    }
    const blind = blinds.get(normalizeMac(req.deviceKey));
    if (!blind) {
      return { outcome: 'failed', errorCode: 'no_entity', detail: null };
    }
    const plan = planBlindAction(blind, req.capabilityKey, req.action);
    if (!plan.ok) {
      return { outcome: 'failed', errorCode: plan.errorCode, detail: null };
    }
    if (answering === false) {
      return { outcome: 'failed', errorCode: 'not_answering', detail: null };
    }

    // Never auto-retry a door action or a RollerGate command even if the gateway rotated its token.
    const forbidRetry = req.action.kind === 'door' || isGateBlind(blind);

    if (!currentToken) {
      try {
        const listAck = await client.getDeviceList({ attempts: 1 });
        if (Buffer.byteLength(listAck.token, 'utf8') === 16) {
          currentToken = listAck.token;
          lastHeardAt = ctx.now();
        }
      } catch (err) {
        if (err instanceof MotionSendError) {
          return { outcome: 'failed', errorCode: 'not_reached', detail: sanitizeDetail(err.message) };
        }
        return { outcome: 'failed', errorCode: 'not_answering', detail: null };
      }
    }
    if (!currentToken) {
      return { outcome: 'failed', errorCode: 'not_answering', detail: null };
    }

    const usedToken = currentToken;
    try {
      let ack = await sendActionOnce(blind, usedToken, plan.data);
      lastHeardAt = ctx.now();
      setHealth(true);

      if (ack.token && Buffer.byteLength(ack.token, 'utf8') === 16) {
        currentToken = ack.token;
      }

      if (isAccessTokenError(ack.actionResult)) {
        // Refresh token if the ack didn't already carry a newer one.
        let freshToken = currentToken !== usedToken ? currentToken : null;
        if (!freshToken) {
          try {
            const refreshed = await client.getDeviceList({ attempts: 1 });
            if (Buffer.byteLength(refreshed.token, 'utf8') === 16) {
              currentToken = refreshed.token;
              if (refreshed.token !== usedToken) freshToken = refreshed.token;
            }
          } catch {
            // Keep original AccessToken refusal below.
          }
        }

        if (forbidRetry || !freshToken) {
          return {
            outcome: 'failed',
            errorCode: 'refused',
            detail: sanitizeDetail(ack.actionResult),
          };
        }

        // Gateway rotated its token after a restart and refused the first packet before moving the blind: retry once.
        ack = await sendActionOnce(blind, freshToken, plan.data);
        lastHeardAt = ctx.now();
        if (ack.token && Buffer.byteLength(ack.token, 'utf8') === 16) {
          currentToken = ack.token;
        }
      }

      if (isActionRefusal(ack.actionResult)) {
        return {
          outcome: 'failed',
          errorCode: 'refused',
          detail: sanitizeDetail(ack.actionResult),
        };
      }

      applyAcceptedWrite(blind, req.capabilityKey, ack.data, plan);
      schedulePostCommandRead(blind);
      return { outcome: 'done', errorCode: null, detail: null };
    } catch (err) {
      if (err instanceof MotionTimeoutError) {
        return { outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: null };
      }
      if (err instanceof MotionSendError) {
        return { outcome: 'failed', errorCode: 'not_reached', detail: sanitizeDetail(err.message) };
      }
      if (err instanceof MotionAbortError) {
        return { outcome: 'failed', errorCode: 'unavailable', detail: null };
      }
      return {
        outcome: 'failed',
        errorCode: 'failed',
        detail: sanitizeDetail(err instanceof Error ? err.message : String(err)),
      };
    }
  };

  return {
    devices: () => snapshotDevices(),
    stateOf(deviceKey: string, capabilityKey: string): HouseCapabilityState | null {
      const blind = blinds.get(normalizeMac(deviceKey));
      if (!blind) return null;
      return capabilityStatesOf(blind, answering === false).get(capabilityKey) ?? null;
    },
    act,
    stop,
  };
}
