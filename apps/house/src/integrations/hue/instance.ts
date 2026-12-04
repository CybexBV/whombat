// Running Philips Hue bridge instance:
// - Opens `/eventstream/clip/v2` FIRST, buffers events arriving while `GET /clip/v2/resource` runs, applies the full
//   read, then replays buffered events in order so no state change during sync is lost.
// - An SSE `update` for an unknown tracked resource triggers a serialized full re-read instead of being dropped.
// - Periodic lightweight bridge probe during quiet periods catches silently dropped TCP sockets.
// - Exponential backoff reconnect with full re-read; after repeated failures, browses mDNS `_hue._tcp` for the same
//   bridge ID (verified by Signify CA + CN) and emits `events.config` if its IP address changed.
// - HTTP 401/403 (revoked application key) marks the bridge unhealthy and logs a pair-again error instead of looping.
// - Rate-limited command queue (`HueCommandQueue`) for light (10/s) and group/scene (1/s) commands.
import { ActionTooLateError, actionSignal, notSent } from '../deadline.js';
import type {
  InstanceEvents,
  InstanceHealthReason,
  IntegrationContext,
  IntegrationInstance,
  NativeActionRequest,
  NativeActionResult,
} from '../integration.js';
import { HueResourceStore, planHueAction } from './mapper.js';
import { HueCommandQueue, type HueCommandQueueOptions, HueQueueError } from './queue.js';
import { discoverHueBridges } from './setup.js';
import { HueTlsError } from './tls.js';
import {
  type HueEventStreamHandle,
  HueStreamHttpError,
  type HueTransport,
  type HueTransportFactory,
  type SseMessage,
} from './transport.js';
import { HUE_DEFAULT_PORT, type HueClipResponse, type HueConfig, type HueSseEnvelope } from './types.js';

export const HUE_INITIAL_BACKOFF_MS = 1_000;
export const HUE_MAX_BACKOFF_MS = 60_000;
export const HUE_KEEPALIVE_INTERVAL_MS = 60_000;
export const HUE_REQUEST_TIMEOUT_MS = 10_000;
export const HUE_REDISCOVER_AFTER_FAILURES = 3;
const MAX_BUFFERED_SSE_EVENTS = 1_000;

export interface HueInstanceOptions {
  initialBackoffMs?: number;
  maxBackoffMs?: number;
  keepaliveIntervalMs?: number;
  requestTimeoutMs?: number;
  rediscoverAfterFailures?: number;
  queue?: HueCommandQueueOptions;
}

class HueAuthError extends Error {
  readonly status: number;
  readonly detail: string | null;
  constructor(status: number, detail: string | null) {
    super(detail ? `HTTP ${status}: ${detail}` : `HTTP ${status}`);
    this.name = 'HueAuthError';
    this.status = status;
    this.detail = detail;
  }
}

function clipDetail(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  return trimmed ? trimmed.slice(0, 300) : null;
}

function parseClipErrors(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as HueClipResponse;
    if (Array.isArray(parsed.errors) && parsed.errors.length > 0) {
      const desc = parsed.errors
        .map((e) => (typeof e?.description === 'string' ? e.description.trim() : ''))
        .filter(Boolean)
        .join('; ');
      return desc || null;
    }
  } catch {
    // Non-JSON body.
  }
  return null;
}

function isAuthStatus(status: number): boolean {
  return status === 401 || status === 403;
}

/** Starts a live Hue bridge instance: opens SSE, syncs resources, and handles actions. */
export async function startHueInstance(
  ctx: IntegrationContext,
  config: HueConfig,
  events: InstanceEvents,
  transportFactory: HueTransportFactory,
  options: HueInstanceOptions = {},
): Promise<IntegrationInstance> {
  const initialBackoffMs = options.initialBackoffMs ?? HUE_INITIAL_BACKOFF_MS;
  const maxBackoffMs = options.maxBackoffMs ?? HUE_MAX_BACKOFF_MS;
  const keepaliveIntervalMs = options.keepaliveIntervalMs ?? HUE_KEEPALIVE_INTERVAL_MS;
  const requestTimeoutMs = options.requestTimeoutMs ?? HUE_REQUEST_TIMEOUT_MS;
  const rediscoverAfterFailures = options.rediscoverAfterFailures ?? HUE_REDISCOVER_AFTER_FAILURES;

  let currentConfig: HueConfig = { ...config };
  let transport: HueTransport = transportFactory.createTransport({
    host: currentConfig.host,
    port: currentConfig.port,
    bridgeId: currentConfig.bridgeId,
  });

  const store = new HueResourceStore();
  const queue = new HueCommandQueue(ctx, options.queue);
  const abortController = new AbortController();

  let stopped = false;
  let authRevoked = false;
  let authRevokedDetail: string | null = null;
  let answering = false;
  let hasReportedHealth = false;
  let lastHealthReason: InstanceHealthReason | undefined;
  let hasEmittedDevices = false;
  let backoffMs = initialBackoffMs;
  let consecutiveFailures = 0;
  let lastActivityAt = ctx.now();
  let streamHandle: HueEventStreamHandle | null = null;
  let reconnectTimer: { cancel(): void } | null = null;
  let keepaliveTimer: { cancel(): void } | null = null;

  let buffering = false;
  let bufferedMessages: SseMessage[] = [];
  let bufferOverflowed = false;
  let resyncInFlight = false;
  let resyncPending = false;

  const authHeaders = { 'hue-application-key': currentConfig.appKey };

  const setHealth = (next: boolean, reason?: InstanceHealthReason) => {
    if (stopped) return;
    if (!next) {
      for (const ch of store.markStale(true)) {
        events.state(ch.deviceKey, ch.capabilityKey, ch.state);
      }
    }
    if (hasReportedHealth && answering === next && lastHealthReason === reason) return;
    hasReportedHealth = true;
    answering = next;
    lastHealthReason = reason;
    if (reason !== undefined) {
      events.health(next, reason);
    } else {
      events.health(next);
    }
  };

  const clearKeepalive = () => {
    keepaliveTimer?.cancel();
    keepaliveTimer = null;
  };

  const closeCurrentStream = () => {
    const current = streamHandle;
    streamHandle = null;
    current?.close();
  };

  const handleAuthRevoked = (status: number, detail: string | null) => {
    if (stopped) return;
    const firstTime = !authRevoked;
    authRevoked = true;
    authRevokedDetail = clipDetail(detail);
    reconnectTimer?.cancel();
    reconnectTimer = null;
    clearKeepalive();
    closeCurrentStream();
    if (firstTime) {
      ctx.log.error('Hue bridge rejected application key; pair the bridge again', {
        bridgeId: currentConfig.bridgeId,
        host: currentConfig.host,
        status,
        reason: 'auth_revoked',
        ...(authRevokedDetail ? { detail: authRevokedDetail } : {}),
      });
    }
    setHealth(false, 'auth_revoked');
  };

  const scheduleKeepalive = () => {
    clearKeepalive();
    if (stopped || authRevoked || !streamHandle) return;
    keepaliveTimer = ctx.setTimeout(() => {
      keepaliveTimer = null;
      void runKeepalive();
    }, keepaliveIntervalMs);
  };

  const runKeepalive = async () => {
    if (stopped || authRevoked || !streamHandle) return;
    const idleFor = ctx.now() - lastActivityAt;
    if (idleFor < keepaliveIntervalMs) {
      keepaliveTimer = ctx.setTimeout(() => {
        keepaliveTimer = null;
        void runKeepalive();
      }, keepaliveIntervalMs - idleFor);
      return;
    }

    try {
      const res = await transport.request({
        method: 'GET',
        path: '/clip/v2/resource/bridge',
        headers: authHeaders,
        timeoutMs: requestTimeoutMs,
        signal: abortController.signal,
      });
      if (stopped || authRevoked) return;
      if (isAuthStatus(res.status)) {
        handleAuthRevoked(res.status, parseClipErrors(res.body));
        return;
      }
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`HTTP ${res.status}`);
      }
      lastActivityAt = ctx.now();
      scheduleKeepalive();
    } catch (err) {
      if (stopped || authRevoked) return;
      ctx.log.warn('Hue bridge keepalive failed; reconnecting', {
        bridgeId: currentConfig.bridgeId,
        error: err instanceof Error ? err.message : String(err),
      });
      closeCurrentStream();
      clearKeepalive();
      setHealth(false);
      scheduleReconnect();
    }
  };

  const processSseMessage = (msg: SseMessage): boolean => {
    if (stopped || authRevoked) return false;
    const text = msg.data.trim();
    if (!text) return false;

    let envelopes: unknown;
    try {
      envelopes = JSON.parse(text);
    } catch (err) {
      ctx.log.warn('Ignoring malformed Hue SSE payload', {
        bridgeId: currentConfig.bridgeId,
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }

    if (!Array.isArray(envelopes)) {
      ctx.log.warn('Ignoring non-array Hue SSE payload', { bridgeId: currentConfig.bridgeId });
      return false;
    }

    let shouldResync = false;
    for (const raw of envelopes) {
      if (!raw || typeof raw !== 'object') continue;
      const env = raw as HueSseEnvelope;
      if (env.type === 'error') {
        ctx.log.warn('Hue event stream error event', { bridgeId: currentConfig.bridgeId });
        continue;
      }
      try {
        const delta = store.applySseEnvelope(env, ctx.now());
        if (delta.devicesChanged) {
          hasEmittedDevices = true;
          events.devices(delta.devices);
        }
        for (const ch of delta.stateChanges) {
          events.state(ch.deviceKey, ch.capabilityKey, ch.state);
        }
        for (const ev of delta.buttonEvents) {
          events.event?.(ev.deviceKey, ev.capabilityKey, { kind: ev.kind, at: ev.at });
        }
        if (delta.needsResync) shouldResync = true;
      } catch (err) {
        ctx.log.warn('Failed to apply Hue SSE event', {
          bridgeId: currentConfig.bridgeId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return shouldResync;
  };

  const handleIncomingSseMessage = (msg: SseMessage) => {
    if (stopped || authRevoked) return;
    lastActivityAt = ctx.now();
    scheduleKeepalive();
    if (buffering) {
      if (bufferedMessages.length < MAX_BUFFERED_SSE_EVENTS) {
        bufferedMessages.push(msg);
      } else {
        bufferOverflowed = true;
      }
      return;
    }
    if (processSseMessage(msg)) {
      void triggerResync();
    }
  };

  /** Replays held SSE messages and reports whether a follow-up full read is needed (unknown resource or buffer overflow). */
  const drainBufferedMessages = (allowResync: boolean): boolean => {
    const queued = bufferedMessages;
    const overflowed = bufferOverflowed;
    bufferedMessages = [];
    bufferOverflowed = false;
    buffering = false;
    let needsResync = false;
    for (const msg of queued) {
      if (stopped || authRevoked) break;
      if (processSseMessage(msg)) needsResync = true;
    }
    if (overflowed && !stopped && !authRevoked) {
      ctx.log.warn('Hue SSE buffer reached cap during full read; running a follow-up full read', {
        bridgeId: currentConfig.bridgeId,
        cap: MAX_BUFFERED_SSE_EVENTS,
      });
    }
    return !stopped && !authRevoked && (overflowed || (needsResync && allowResync));
  };

  const fullRead = async (targetTransport: HueTransport): Promise<void> => {
    const res = await targetTransport.request({
      method: 'GET',
      path: '/clip/v2/resource',
      headers: authHeaders,
      timeoutMs: requestTimeoutMs,
      signal: abortController.signal,
    });
    if (isAuthStatus(res.status)) {
      throw new HueAuthError(res.status, parseClipErrors(res.body));
    }
    if (res.status < 200 || res.status >= 300) {
      const desc = parseClipErrors(res.body);
      throw new Error(desc ? `HTTP ${res.status}: ${desc}` : `HTTP ${res.status}`);
    }
    let parsed: HueClipResponse;
    try {
      parsed = JSON.parse(res.body) as HueClipResponse;
    } catch {
      throw new Error('Hue bridge returned invalid JSON for /clip/v2/resource');
    }
    if (!Array.isArray(parsed.data)) {
      throw new Error('Hue bridge response missing resource data array');
    }

    lastActivityAt = ctx.now();
    const delta = store.replaceAll(parsed.data);
    if (delta.devicesChanged || !hasEmittedDevices) {
      hasEmittedDevices = true;
      events.devices(delta.devices);
    }
    for (const ch of delta.stateChanges) {
      events.state(ch.deviceKey, ch.capabilityKey, ch.state);
    }
  };

  /**
   * Opens the SSE event stream first and buffers arriving events while running a full read, then replays the
   * held events in order once the snapshot has been applied.
   */
  const connectAndSync = async (targetTransport: HueTransport): Promise<void> => {
    buffering = true;
    bufferedMessages = [];
    bufferOverflowed = false;

    let handle: HueEventStreamHandle;
    try {
      handle = await targetTransport.openEventStream({
        path: '/eventstream/clip/v2',
        headers: authHeaders,
        timeoutMs: requestTimeoutMs,
        signal: abortController.signal,
        onEvent: handleIncomingSseMessage,
      });
    } catch (err) {
      buffering = false;
      bufferedMessages = [];
      bufferOverflowed = false;
      if (err instanceof HueStreamHttpError && isAuthStatus(err.status)) {
        throw new HueAuthError(err.status, parseClipErrors(err.body));
      }
      throw err;
    }

    if (stopped || authRevoked) {
      buffering = false;
      bufferedMessages = [];
      bufferOverflowed = false;
      handle.close();
      return;
    }

    let endedDuringSync = false;
    streamHandle = handle;

    void handle.done
      .catch((err) => {
        if (!stopped && !authRevoked) {
          ctx.log.warn('Hue event stream closed with error', {
            bridgeId: currentConfig.bridgeId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })
      .finally(() => {
        endedDuringSync = true;
        if (stopped || authRevoked || streamHandle !== handle) return;
        streamHandle = null;
        clearKeepalive();
        setHealth(false);
        scheduleReconnect();
      });

    try {
      await fullRead(targetTransport);
    } catch (err) {
      buffering = false;
      bufferedMessages = [];
      bufferOverflowed = false;
      if (streamHandle === handle) {
        streamHandle = null;
      }
      handle.close();
      throw err;
    }

    if (stopped || authRevoked) {
      buffering = false;
      bufferedMessages = [];
      bufferOverflowed = false;
      closeCurrentStream();
      return;
    }

    if (endedDuringSync || streamHandle !== handle) {
      buffering = false;
      bufferedMessages = [];
      bufferOverflowed = false;
      throw new Error('Hue event stream closed during full read');
    }

    const shouldResync = drainBufferedMessages(true);
    lastActivityAt = ctx.now();
    scheduleKeepalive();
    if (shouldResync) {
      void triggerResync();
    }
  };

  /** Runs a serialized full re-read when an SSE `update` arrives for an unknown resource ID or the buffer overflows. */
  const triggerResync = async (): Promise<void> => {
    if (stopped || authRevoked || !streamHandle) return;
    if (resyncInFlight) {
      resyncPending = true;
      return;
    }
    resyncInFlight = true;
    let overflowRetries = 0;
    try {
      do {
        resyncPending = false;
        if (stopped || authRevoked || !streamHandle) break;
        buffering = true;
        bufferedMessages = [];
        bufferOverflowed = false;
        try {
          await fullRead(transport);
        } catch (err) {
          buffering = false;
          bufferedMessages = [];
          bufferOverflowed = false;
          if (stopped) break;
          if (err instanceof HueAuthError) {
            handleAuthRevoked(err.status, err.detail);
            break;
          }
          ctx.log.warn('Hue resync after unknown resource failed; reconnecting', {
            bridgeId: currentConfig.bridgeId,
            error: err instanceof Error ? err.message : String(err),
          });
          closeCurrentStream();
          clearKeepalive();
          setHealth(false);
          scheduleReconnect();
          break;
        }
        // Replay events that arrived during the resync; re-read if the buffer overflowed, capped to avoid loops.
        const overflowed = drainBufferedMessages(false);
        if (overflowed && overflowRetries < 2) {
          overflowRetries += 1;
          resyncPending = true;
        }
      } while (resyncPending && !stopped && !authRevoked && streamHandle);
    } finally {
      resyncInFlight = false;
    }
  };

  const scheduleReconnect = () => {
    if (stopped || authRevoked || reconnectTimer) return;
    const delay = backoffMs;
    backoffMs = Math.min(maxBackoffMs, backoffMs * 2);
    reconnectTimer = ctx.setTimeout(() => {
      reconnectTimer = null;
      void reconnect();
    }, delay);
  };

  const tryRediscoverNewAddress = async (): Promise<boolean> => {
    let discovered: Awaited<ReturnType<typeof discoverHueBridges>>;
    try {
      discovered = await discoverHueBridges(ctx);
    } catch {
      return false;
    }
    if (stopped || authRevoked) return false;

    const match = discovered.find(
      (f) => f.key === currentConfig.bridgeId && f.host && f.host !== currentConfig.host,
    );
    if (!match?.host) return false;

    const candidateTransport = transportFactory.createTransport({
      host: match.host,
      port: HUE_DEFAULT_PORT,
      bridgeId: currentConfig.bridgeId,
    });
    try {
      await connectAndSync(candidateTransport);
      if (stopped || authRevoked) {
        candidateTransport.close();
        return false;
      }
      const oldTransport = transport;
      transport = candidateTransport;
      oldTransport.close();

      currentConfig = {
        ...currentConfig,
        host: match.host,
        port: HUE_DEFAULT_PORT,
      };
      consecutiveFailures = 0;
      backoffMs = initialBackoffMs;
      ctx.log.info('Hue bridge moved to a new address', {
        bridgeId: currentConfig.bridgeId,
        host: currentConfig.host,
      });
      events.config?.({ ...currentConfig });
      setHealth(true);
      return true;
    } catch (err) {
      candidateTransport.close();
      if (err instanceof HueAuthError) {
        handleAuthRevoked(err.status, err.detail);
        return true;
      }
      return false;
    }
  };

  const reconnect = async (): Promise<void> => {
    if (stopped || authRevoked) return;
    try {
      await connectAndSync(transport);
      if (stopped || authRevoked) return;
      consecutiveFailures = 0;
      backoffMs = initialBackoffMs;
      setHealth(true);
    } catch (err) {
      if (stopped || authRevoked) return;
      closeCurrentStream();
      clearKeepalive();
      if (err instanceof HueAuthError) {
        handleAuthRevoked(err.status, err.detail);
        return;
      }
      consecutiveFailures += 1;
      ctx.log.warn('Hue bridge reconnect attempt failed', {
        bridgeId: currentConfig.bridgeId,
        host: currentConfig.host,
        attempt: consecutiveFailures,
        error: err instanceof Error ? err.message : String(err),
      });

      if (consecutiveFailures % rediscoverAfterFailures === 0) {
        const recovered = await tryRediscoverNewAddress();
        if (recovered || stopped || authRevoked) return;
      }

      setHealth(false);
      scheduleReconnect();
    }
  };

  const stop = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    ctx.signal.removeEventListener('abort', onContextAbort);
    reconnectTimer?.cancel();
    reconnectTimer = null;
    clearKeepalive();
    buffering = false;
    bufferedMessages = [];
    bufferOverflowed = false;
    closeCurrentStream();
    queue.close();
    abortController.abort();
    transport.close();
  };

  const onContextAbort = () => {
    void stop();
  };
  ctx.signal.addEventListener('abort', onContextAbort, { once: true });

  // Initial sync: open SSE first, run full read, replay held events.
  if (!ctx.signal.aborted) {
    try {
      await connectAndSync(transport);
      if (!stopped && !authRevoked) {
        consecutiveFailures = 0;
        backoffMs = initialBackoffMs;
        setHealth(true);
      }
    } catch (err) {
      if (!stopped) {
        closeCurrentStream();
        clearKeepalive();
        if (err instanceof HueAuthError) {
          handleAuthRevoked(err.status, err.detail);
        } else {
          ctx.log.warn('Hue bridge initial connection failed; will retry with backoff', {
            bridgeId: currentConfig.bridgeId,
            error: err instanceof Error ? err.message : String(err),
          });
          setHealth(false);
          scheduleReconnect();
        }
      }
    }
  } else {
    await stop();
  }

  return {
    devices: () => store.devices(),
    stateOf: (deviceKey, capabilityKey) => store.stateOf(deviceKey, capabilityKey),

    async act(req: NativeActionRequest): Promise<NativeActionResult> {
      if (stopped || ctx.signal.aborted) {
        return { outcome: 'failed', errorCode: 'not_answering', detail: null };
      }
      if (authRevoked) {
        return { outcome: 'failed', errorCode: 'not_allowed', detail: authRevokedDetail };
      }

      const plan = planHueAction(
        req,
        store.bindingOf(req.deviceKey, req.capabilityKey),
        store.stateOf(req.deviceKey, req.capabilityKey),
        answering,
      );
      if (!plan.ok) {
        return { outcome: 'failed', errorCode: plan.errorCode, detail: null };
      }

      try {
        // The command waits its turn in the bridge's queue; it goes only before the action's deadline.
        const res = await queue.enqueue(
          plan.lane,
          () =>
            transport.request({
              method: 'PUT',
              path: plan.path,
              headers: {
                ...authHeaders,
                'content-type': 'application/json',
              },
              body: JSON.stringify(plan.body),
              timeoutMs: requestTimeoutMs,
              signal: actionSignal(req, abortController.signal),
            }),
          req,
        );

        if (isAuthStatus(res.status)) {
          const detail = parseClipErrors(res.body) ?? `HTTP ${res.status}`;
          handleAuthRevoked(res.status, detail);
          return {
            outcome: 'failed',
            errorCode: 'not_allowed',
            detail: clipDetail(detail),
          };
        }
        if (res.status === 404) {
          return {
            outcome: 'failed',
            errorCode: 'no_entity',
            detail: clipDetail(parseClipErrors(res.body) ?? 'HTTP 404'),
          };
        }
        if (res.status === 429 || res.status === 503) {
          return {
            outcome: 'failed',
            errorCode: 'not_answering',
            detail: clipDetail(parseClipErrors(res.body) ?? `HTTP ${res.status}`),
          };
        }
        if (res.status < 200 || res.status >= 300) {
          return {
            outcome: 'failed',
            errorCode: 'refused',
            detail: clipDetail(parseClipErrors(res.body) ?? `HTTP ${res.status}`),
          };
        }

        const errDesc = parseClipErrors(res.body);
        if (errDesc) {
          if (/communication issues/i.test(errDesc)) {
            return {
              outcome: 'not_confirmed',
              errorCode: 'not_confirmed',
              detail: clipDetail(errDesc),
            };
          }
          return {
            outcome: 'failed',
            errorCode: 'refused',
            detail: clipDetail(errDesc),
          };
        }

        return { outcome: 'done', errorCode: null, detail: null };
      } catch (err) {
        if (err instanceof ActionTooLateError) return notSent();
        if (err instanceof HueQueueError) {
          return { outcome: 'failed', errorCode: 'not_answering', detail: null };
        }
        if (err instanceof HueTlsError) {
          return { outcome: 'failed', errorCode: 'refused', detail: clipDetail(err.message) };
        }
        return {
          outcome: 'not_confirmed',
          errorCode: 'not_confirmed',
          detail: clipDetail(err instanceof Error ? err.message : String(err)),
        };
      }
    },

    stop,
  };
}
