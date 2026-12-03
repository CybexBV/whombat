// Running Motion Blinds gateway instance: reads paired blinds via GetDeviceList + ReadDevice, follows state live
// through multicast Report packets (238.0.0.18:32101), confirms state with a ReadDevice after each command while
// preserving `opening`/`closing` until a Report or travel timeout, forwards port-32101 acks to the client, safely
// verifies gateway IP changes before switching, tracks health, and reconnects with backoff.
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
  DEFAULT_DEVICE_LIST_SPLIT_BYTES,
  DEFAULT_DEVICE_LIST_SPLIT_GAP_MS,
  DEFAULT_IDLESS_IGNORE_WINDOW_MS,
  DEFAULT_READ_RETRY_DELAY_MS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  MotionAbortError,
  MotionBlindsClient,
  MotionCancelledError,
  MotionSendError,
  MotionTimeoutError,
  type RequestPriority,
} from './client.js';
import {
  applyBlindData,
  type BlindRecord,
  CAP_COVER,
  CAP_COVER_BOTTOM,
  CAP_COVER_TOP,
  capabilityStatesOf,
  createBlindRecord,
  isGateBlind,
  type PendingTravel,
  planBlindAction,
  settleBlindTravel,
  toNativeDevice,
} from './mapping.js';
import {
  BLIND_TYPE,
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
import { parseIpv4, type UdpPacket, type UdpSocketHandle, type UdpTransport } from './transport.js';

export const DEFAULT_POST_COMMAND_READ_DELAY_MS = 2_000;
export const DEFAULT_TRAVEL_TIMEOUT_MS = 60_000;
export const DEFAULT_HEALTH_CHECK_INTERVAL_MS = 30_000;
export const DEFAULT_HEARTBEAT_TIMEOUT_MS = 180_000;
export const DEFAULT_SLOW_POLL_INTERVAL_MS = 10 * 60 * 1000;
export const DEFAULT_RECONNECT_BASE_MS = 5_000;
export const DEFAULT_RECONNECT_MAX_MS = 60_000;
export const DEFAULT_HOST_SWITCH_COOLDOWN_MS = 5 * 60 * 1000;

export interface MotionInstanceOptions {
  requestTimeoutMs?: number;
  readRetryDelayMs?: number;
  splitThresholdBytes?: number;
  splitGapMs?: number;
  idlessIgnoreWindowMs?: number;
  postCommandReadDelayMs?: number;
  travelTimeoutMs?: number;
  healthCheckIntervalMs?: number;
  heartbeatTimeoutMs?: number;
  slowPollIntervalMs?: number;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  hostSwitchCooldownMs?: number;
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
  const isHostnameConfig = parseIpv4(config.host) === null;
  const requestTimeoutMs = opts.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const readRetryDelayMs = opts.readRetryDelayMs ?? DEFAULT_READ_RETRY_DELAY_MS;
  const splitThresholdBytes = opts.splitThresholdBytes ?? DEFAULT_DEVICE_LIST_SPLIT_BYTES;
  const splitGapMs = opts.splitGapMs ?? DEFAULT_DEVICE_LIST_SPLIT_GAP_MS;
  const idlessIgnoreWindowMs = opts.idlessIgnoreWindowMs ?? DEFAULT_IDLESS_IGNORE_WINDOW_MS;
  const postCommandReadDelayMs = opts.postCommandReadDelayMs ?? DEFAULT_POST_COMMAND_READ_DELAY_MS;
  const travelTimeoutMs = opts.travelTimeoutMs ?? DEFAULT_TRAVEL_TIMEOUT_MS;
  const healthCheckIntervalMs = opts.healthCheckIntervalMs ?? DEFAULT_HEALTH_CHECK_INTERVAL_MS;
  const heartbeatTimeoutMs = opts.heartbeatTimeoutMs ?? DEFAULT_HEARTBEAT_TIMEOUT_MS;
  const slowPollIntervalMs = opts.slowPollIntervalMs ?? DEFAULT_SLOW_POLL_INTERVAL_MS;
  const reconnectBaseMs = opts.reconnectBaseMs ?? DEFAULT_RECONNECT_BASE_MS;
  const reconnectMaxMs = opts.reconnectMaxMs ?? DEFAULT_RECONNECT_MAX_MS;
  const hostSwitchCooldownMs = opts.hostSwitchCooldownMs ?? DEFAULT_HOST_SWITCH_COOLDOWN_MS;

  let activeHost = config.host;
  const client = new MotionBlindsClient(ctx, transport, {
    host: activeHost,
    port: config.port,
    requestTimeoutMs,
    readRetryDelayMs,
    splitThresholdBytes,
    splitGapMs,
    idlessIgnoreWindowMs,
  });

  const blinds = new Map<string, BlindRecord>();
  let currentToken: string | null = null;
  let lastHeartbeatDeviceCount: number | null = null;
  let answering: boolean | null = null;
  let lastHeardAt = 0;
  let stopped = false;
  let syncInFlight: Promise<boolean> | null = null;
  let hasSyncedOnce = false;

  let hostSwitchInFlight = false;
  let activeProbeClient: MotionBlindsClient | null = null;
  let lastHostSwitchAt: number | null = null;

  let multicastSocket: UdpSocketHandle | null = null;
  let multicastReconnectTimer: { cancel(): void } | null = null;
  let multicastBackoffMs = reconnectBaseMs;

  let reconnectTimer: { cancel(): void } | null = null;
  let reconnectBackoffMs = reconnectBaseMs;

  let healthTimer: { cancel(): void } | null = null;
  let slowPollTimer: { cancel(): void } | null = null;
  const postCommandTimers = new Map<string, { cancel(): void }>();
  const travelTimers = new Map<string, { cancel(): void }>();

  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    ctx.signal.removeEventListener('abort', onAbort);
    healthTimer?.cancel();
    healthTimer = null;
    slowPollTimer?.cancel();
    slowPollTimer = null;
    reconnectTimer?.cancel();
    reconnectTimer = null;
    multicastReconnectTimer?.cancel();
    multicastReconnectTimer = null;
    for (const timer of postCommandTimers.values()) timer.cancel();
    postCommandTimers.clear();
    for (const timer of travelTimers.values()) timer.cancel();
    travelTimers.clear();

    const mSock = multicastSocket;
    multicastSocket = null;
    await Promise.all([client.close(), mSock ? mSock.close() : Promise.resolve()]);
  };

  const onAbort = () => {
    void stop();
  };

  // Register the abort listener before opening any socket or timer so an abort during start() cleans up everything.
  ctx.signal.addEventListener('abort', onAbort, { once: true });

  const nowIso = () => new Date(ctx.now()).toISOString();

  /** Active IPv4 address we trust for multicast tokens and reports (or last confirmed unicast IP for hostnames). */
  const activeSourceIp = (): string | null => (isHostnameConfig ? client.getLastResponderIp() : activeHost);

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
    if (stopped || ctx.signal.aborted) return;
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

  const travelTimerKey = (mac: string, capabilityKey: string) => `${mac}:${capabilityKey}`;

  const clearTravelTimer = (mac: string, capabilityKey: string) => {
    const key = travelTimerKey(mac, capabilityKey);
    travelTimers.get(key)?.cancel();
    travelTimers.delete(key);
  };

  const clearBlindTravelTimers = (mac: string) => {
    clearTravelTimer(mac, CAP_COVER);
    clearTravelTimer(mac, CAP_COVER_TOP);
    clearTravelTimer(mac, CAP_COVER_BOTTOM);
  };

  const armTravelTimer = (blind: BlindRecord, capabilityKey: string) => {
    clearTravelTimer(blind.mac, capabilityKey);
    if (stopped || ctx.signal.aborted) return;
    const key = travelTimerKey(blind.mac, capabilityKey);
    const timer = ctx.setTimeout(() => {
      travelTimers.delete(key);
      if (stopped || ctx.signal.aborted) return;
      if (settleBlindTravel(blind, capabilityKey, nowIso())) {
        const st = capabilityStatesOf(blind, answering === false).get(capabilityKey);
        if (st) events.state(blind.mac, capabilityKey, st);
      }
    }, travelTimeoutMs);
    travelTimers.set(key, timer);
  };

  /**
   * Verifies a candidate DHCP address change reported by a multicast Heartbeat before switching:
   * 1. Never switches when configured with a hostname (a typed hostname stays a hostname).
   * 2. Rate-limited to at most one switch per `hostSwitchCooldownMs`.
   * 3. Probes the CURRENT address first; if it still answers, rejects the switch (spoofed Heartbeat).
   * 4. Probes the NEW address with `GetDeviceList` and switches only if it answers with the exact same gateway MAC.
   * 5. Takes the token only from that verified `GetDeviceListAck` and reports `events.config` only after confirmation.
   */
  const verifyAndSwitchHost = async (candidateIp: string): Promise<void> => {
    if (stopped || ctx.signal.aborted) return;
    if (isHostnameConfig || hostSwitchInFlight) return;
    if (parseIpv4(candidateIp) === null || candidateIp === activeHost) return;
    if (lastHostSwitchAt !== null && ctx.now() - lastHostSwitchAt < hostSwitchCooldownMs) return;

    hostSwitchInFlight = true;
    try {
      // Step 1: probe the current address — never leave a still-answering gateway.
      try {
        const currentAck = await client.getDeviceList({ attempts: 1, priority: 'normal' });
        if (stopped || ctx.signal.aborted) return;
        if (normalizeMac(currentAck.mac) === gatewayMac) {
          if (Buffer.byteLength(currentAck.token, 'utf8') === 16) currentToken = currentAck.token;
          lastHeardAt = ctx.now();
          setHealth(true);
          return;
        }
      } catch (err) {
        if (err instanceof MotionAbortError || stopped || ctx.signal.aborted) return;
        // Current address did not answer: proceed to verify the candidate address.
      }

      // Step 2: verify the candidate address answers GetDeviceList with the same gateway MAC.
      const probeClient = new MotionBlindsClient(ctx, transport, {
        host: candidateIp,
        port: config.port,
        requestTimeoutMs,
        readRetryDelayMs,
        splitThresholdBytes,
        splitGapMs,
      });
      activeProbeClient = probeClient;
      try {
        const candidateAck = await probeClient.getDeviceList({ attempts: 1, priority: 'normal' });
        if (stopped || ctx.signal.aborted) return;
        if (normalizeMac(candidateAck.mac) !== gatewayMac) return;
        if (probeClient.getLastResponderIp() !== candidateIp) return;

        // Step 3: confirmed by the gateway itself — switch active host and emit config for host validation/sealing.
        const previousHost = activeHost;
        activeHost = candidateIp;
        client.setHost(candidateIp);
        lastHostSwitchAt = ctx.now();
        lastHeardAt = ctx.now();
        if (Buffer.byteLength(candidateAck.token, 'utf8') === 16) {
          currentToken = candidateAck.token;
        }
        ctx.log.info('motionblinds gateway address changed', {
          mac: gatewayMac,
          from: previousHost,
          to: candidateIp,
        });
        events.config?.({ ...config, host: candidateIp });
        setHealth(true);
        void runSync();
      } catch {
        // Candidate did not confirm gateway identity: stay on activeHost.
      } finally {
        if (activeProbeClient === probeClient) activeProbeClient = null;
        await probeClient.close();
      }
    } finally {
      hostSwitchInFlight = false;
    }
  };

  const handleMulticastPacket = (packet: UdpPacket) => {
    if (stopped || ctx.signal.aborted) return;
    const msg = parseMotionMessage(packet.payload);
    if (!msg) return;

    // Gateways that reply to unicast requests on port 32101 deliver their acks here: forward to the client.
    if (
      msg.msgType === 'GetDeviceListAck' ||
      msg.msgType === 'ReadDeviceAck' ||
      msg.msgType === 'WriteDeviceAck'
    ) {
      client.handleIncomingPacket(packet, 'multicast');
      activeProbeClient?.handleIncomingPacket(packet, 'multicast');
      return;
    }

    const expectedIp = activeSourceIp();

    if (msg.msgType === 'Heartbeat') {
      if (normalizeMac(msg.mac) !== gatewayMac) return;

      // Only accept token and liveness from packets originating from the active address.
      if (!expectedIp || packet.address !== expectedIp) {
        if (
          !isHostnameConfig &&
          packet.address &&
          parseIpv4(packet.address) !== null &&
          packet.address !== activeHost
        ) {
          void verifyAndSwitchHost(packet.address);
        }
        return;
      }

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
      if (!expectedIp || packet.address !== expectedIp) return;
      const mac = normalizeMac(msg.mac);
      const blind = blinds.get(mac);
      if (!blind) return;
      lastHeardAt = ctx.now();
      setHealth(true);
      if (!msg.data) return;
      const diff = applyBlindData(blind, msg.data, nowIso(), { source: 'report', nowMs: ctx.now() });
      if (!blind.travel) clearTravelTimer(blind.mac, CAP_COVER);
      if (!blind.travelTop) clearTravelTimer(blind.mac, CAP_COVER_TOP);
      if (!blind.travelBottom) clearTravelTimer(blind.mac, CAP_COVER_BOTTOM);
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
      const sock = await transport.openMulticast(MOTIONBLINDS_MULTICAST_GROUP, MOTIONBLINDS_MULTICAST_PORT, {
        gatewayHost: activeHost,
      });
      if (stopped || ctx.signal.aborted) {
        await sock.close();
        return;
      }
      multicastBackoffMs = reconnectBaseMs;
      multicastSocket = sock;
      sock.onMessage((packet) => {
        try {
          handleMulticastPacket(packet);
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
      const ack = await client.readDevice(blind.rawMac, blind.deviceType, {
        attempts: 2,
        priority: 'normal',
      });
      if (stopped || ctx.signal.aborted) return;
      lastHeardAt = ctx.now();
      setHealth(true);
      if (!ack.data) return;
      const diff = applyBlindData(blind, ack.data, nowIso(), { source: 'read', nowMs: ctx.now() });
      if (!blind.travel) clearTravelTimer(blind.mac, CAP_COVER);
      if (!blind.travelTop) clearTravelTimer(blind.mac, CAP_COVER_TOP);
      if (!blind.travelBottom) clearTravelTimer(blind.mac, CAP_COVER_BOTTOM);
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
        const listAck = await client.getDeviceList({ attempts: 2, priority: 'normal' });
        if (stopped || ctx.signal.aborted) return false;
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
            clearBlindTravelTimers(mac);
            listStructureChanged = true;
          }
        }

        const pendingStateEmits: { mac: string; capKeys: string[] }[] = [];

        for (const blind of blinds.values()) {
          if (stopped || ctx.signal.aborted) return false;
          try {
            const readAck = await client.readDevice(blind.rawMac, blind.deviceType, {
              attempts: 2,
              priority: 'normal',
            });
            if (stopped || ctx.signal.aborted) return false;
            lastHeardAt = ctx.now();
            if (readAck.data) {
              const diff = applyBlindData(blind, readAck.data, nowIso(), {
                source: 'read',
                nowMs: ctx.now(),
              });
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
        if (err instanceof MotionAbortError || stopped || ctx.signal.aborted) return false;
        ctx.log.warn('motionblinds sync failed', {
          host: activeHost,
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

  const sendActionOnce = async (
    blind: BlindRecord,
    token: string,
    data: Parameters<MotionBlindsClient['writeDevice']>[3],
    priority: RequestPriority,
  ) => {
    const accessToken = computeAccessToken(token, config.key);
    return client.writeDevice(blind.rawMac, blind.deviceType, accessToken, data, { attempts: 1, priority });
  };

  const setChannelTravel = (blind: BlindRecord, capabilityKey: string, travel: PendingTravel | null) => {
    if (capabilityKey === CAP_COVER_TOP) blind.travelTop = travel;
    else if (capabilityKey === CAP_COVER_BOTTOM) blind.travelBottom = travel;
    else blind.travel = travel;
  };

  const channelPosition = (blind: BlindRecord, capabilityKey: string): number | null => {
    if (capabilityKey === CAP_COVER_TOP) return blind.positionTop;
    if (capabilityKey === CAP_COVER_BOTTOM) return blind.positionBottom;
    if (blind.position !== null) return blind.position;
    return blind.blindType === BLIND_TYPE.WoodShutter ? blind.tilt : null;
  };

  const applyAcceptedWrite = (
    blind: BlindRecord,
    capabilityKey: string,
    ackData: Parameters<typeof applyBlindData>[1] | undefined,
    plan: Extract<ReturnType<typeof planBlindAction>, { ok: true }>,
  ) => {
    const iso = nowIso();
    const nowMs = ctx.now();
    const startPos = channelPosition(blind, capabilityKey);

    if (plan.isStop) {
      setChannelTravel(blind, capabilityKey, null);
      clearTravelTimer(blind.mac, capabilityKey);
    }

    if (ackData) {
      const diff = applyBlindData(blind, ackData, iso, { source: 'write_ack', nowMs });
      if (diff.structureChanged) events.devices(snapshotDevices());
      const states = capabilityStatesOf(blind, false);
      for (const capKey of diff.changedCapabilities) {
        const st = states.get(capKey);
        if (st) events.state(blind.mac, capKey, st);
      }
    }

    const latestPos = channelPosition(blind, capabilityKey);
    const alreadyAtTarget =
      ackData !== undefined && plan.targetPosition !== undefined && latestPos === plan.targetPosition;

    if (plan.optimisticCoverState && !alreadyAtTarget) {
      if (
        (plan.optimisticCoverState === 'opening' || plan.optimisticCoverState === 'closing') &&
        plan.targetPosition !== undefined
      ) {
        setChannelTravel(blind, capabilityKey, {
          direction: plan.optimisticCoverState,
          startPosition: startPos,
          targetPosition: plan.targetPosition,
          untilMs: nowMs + travelTimeoutMs,
        });
        armTravelTimer(blind, capabilityKey);
      }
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
    } else if (alreadyAtTarget) {
      setChannelTravel(blind, capabilityKey, null);
      clearTravelTimer(blind.mac, capabilityKey);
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

    const priority: RequestPriority = plan.isStop ? 'urgent' : 'high';
    // Never auto-retry a door action, a RollerGate (type 7), a Wi-Fi garage gate (22000005), or an unread blind.
    const forbidRetry = req.action.kind === 'door' || isGateBlind(blind);

    if (!currentToken) {
      try {
        const listAck = await client.getDeviceList({ attempts: 1, priority });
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
      let ack = await sendActionOnce(blind, usedToken, plan.data, priority);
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
            const refreshed = await client.getDeviceList({ attempts: 1, priority });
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
        ack = await sendActionOnce(blind, freshToken, plan.data, priority);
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
      if (err instanceof MotionCancelledError) {
        return { outcome: 'failed', errorCode: 'failed', detail: null };
      }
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

  const instance: IntegrationInstance = {
    devices: () => snapshotDevices(),
    stateOf(deviceKey: string, capabilityKey: string): HouseCapabilityState | null {
      const blind = blinds.get(normalizeMac(deviceKey));
      if (!blind) return null;
      return capabilityStatesOf(blind, answering === false).get(capabilityKey) ?? null;
    },
    act,
    stop,
  };

  // Bail out before opening any socket or timer if already aborted.
  if (ctx.signal.aborted) {
    await stop();
    return instance;
  }

  // Start multicast listener and perform the initial sync.
  await openMulticastListener();
  if (stopped || ctx.signal.aborted) {
    await stop();
    return instance;
  }

  await runSync();
  if (stopped || ctx.signal.aborted) {
    await stop();
    return instance;
  }

  if (answering === null) {
    setHealth(false);
  }

  // Heartbeat watchdog: when no Heartbeat, Report or unicast ack arrived within the timeout, probe before marking down.
  healthTimer = ctx.setInterval(() => {
    if (stopped || ctx.signal.aborted || answering !== true) return;
    if (ctx.now() - lastHeardAt < heartbeatTimeoutMs) return;
    void runSync();
  }, healthCheckIntervalMs);

  // Slow safety-net poll: catches missed multicast reports, battery changes and added/removed blinds.
  slowPollTimer = ctx.setInterval(() => {
    if (stopped || ctx.signal.aborted || answering !== true) return;
    void runSync();
  }, slowPollIntervalMs);

  return instance;
}
