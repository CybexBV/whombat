// Running Philips Hue bridge instance:
// - Initial full read (`GET /clip/v2/resource`), then push state over `/eventstream/clip/v2` (SSE).
// - Periodic lightweight bridge probe during quiet periods to catch silently dropped sockets.
// - Exponential backoff reconnect with a fresh full read after every reconnect.
// - Rate-limited command queue (`HueCommandQueue`) for light (10/s) and group/scene (1/s) commands.
// - Clean teardown on `stop()` and `ctx.signal`.
import type {
  InstanceEvents,
  IntegrationContext,
  IntegrationInstance,
  NativeActionRequest,
  NativeActionResult,
} from '../integration.js';
import { HueResourceStore, planHueAction } from './mapper.js';
import { HueCommandQueue, type HueCommandQueueOptions, HueQueueError } from './queue.js';
import { HueTlsError } from './tls.js';
import type { HueEventStreamHandle, HueTransportFactory, SseMessage } from './transport.js';
import type { HueClipResponse, HueConfig, HueSseEnvelope } from './types.js';

export const HUE_INITIAL_BACKOFF_MS = 1_000;
export const HUE_MAX_BACKOFF_MS = 60_000;
export const HUE_KEEPALIVE_INTERVAL_MS = 60_000;
export const HUE_REQUEST_TIMEOUT_MS = 10_000;

export interface HueInstanceOptions {
  initialBackoffMs?: number;
  maxBackoffMs?: number;
  keepaliveIntervalMs?: number;
  requestTimeoutMs?: number;
  queue?: HueCommandQueueOptions;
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

/** Starts a live Hue bridge instance: reads resources, opens the SSE event stream, and handles actions. */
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

  const store = new HueResourceStore();
  const transport = transportFactory.createTransport({
    host: config.host,
    port: config.port,
    bridgeId: config.bridgeId,
    tls: config.tls,
  });
  const queue = new HueCommandQueue(ctx, options.queue);
  const abortController = new AbortController();

  let stopped = false;
  let answering = false;
  let hasReportedHealth = false;
  let hasEmittedDevices = false;
  let backoffMs = initialBackoffMs;
  let lastActivityAt = ctx.now();
  let streamHandle: HueEventStreamHandle | null = null;
  let reconnectTimer: { cancel(): void } | null = null;
  let keepaliveTimer: { cancel(): void } | null = null;

  const authHeaders = { 'hue-application-key': config.appKey };

  const setHealth = (next: boolean) => {
    if (stopped) return;
    if (!next) {
      for (const ch of store.markStale(true)) {
        events.state(ch.deviceKey, ch.capabilityKey, ch.state);
      }
    }
    if (hasReportedHealth && answering === next) return;
    hasReportedHealth = true;
    answering = next;
    events.health(next);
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

  const scheduleKeepalive = () => {
    clearKeepalive();
    if (stopped || !streamHandle) return;
    keepaliveTimer = ctx.setTimeout(() => {
      keepaliveTimer = null;
      void runKeepalive();
    }, keepaliveIntervalMs);
  };

  const runKeepalive = async () => {
    if (stopped || !streamHandle) return;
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
      if (stopped) return;
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`HTTP ${res.status}`);
      }
      lastActivityAt = ctx.now();
      scheduleKeepalive();
    } catch (err) {
      if (stopped) return;
      ctx.log.warn('Hue bridge keepalive failed; reconnecting', {
        bridgeId: config.bridgeId,
        error: err instanceof Error ? err.message : String(err),
      });
      closeCurrentStream();
      clearKeepalive();
      setHealth(false);
      scheduleReconnect();
    }
  };

  const handleSseMessage = (msg: SseMessage) => {
    if (stopped) return;
    lastActivityAt = ctx.now();
    scheduleKeepalive();

    const text = msg.data.trim();
    if (!text) return;

    let envelopes: unknown;
    try {
      envelopes = JSON.parse(text);
    } catch (err) {
      ctx.log.warn('Ignoring malformed Hue SSE payload', {
        bridgeId: config.bridgeId,
        error: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    if (!Array.isArray(envelopes)) {
      ctx.log.warn('Ignoring non-array Hue SSE payload', { bridgeId: config.bridgeId });
      return;
    }

    for (const raw of envelopes) {
      if (!raw || typeof raw !== 'object') continue;
      const env = raw as HueSseEnvelope;
      if (env.type === 'error') {
        ctx.log.warn('Hue event stream error event', { bridgeId: config.bridgeId });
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
      } catch (err) {
        ctx.log.warn('Failed to apply Hue SSE event', {
          bridgeId: config.bridgeId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  };

  const fullRead = async (): Promise<void> => {
    const res = await transport.request({
      method: 'GET',
      path: '/clip/v2/resource',
      headers: authHeaders,
      timeoutMs: requestTimeoutMs,
      signal: abortController.signal,
    });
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

  const openStream = async (): Promise<void> => {
    const handle = await transport.openEventStream({
      path: '/eventstream/clip/v2',
      headers: authHeaders,
      timeoutMs: requestTimeoutMs,
      signal: abortController.signal,
      onEvent: handleSseMessage,
    });
    if (stopped) {
      handle.close();
      return;
    }
    streamHandle = handle;
    lastActivityAt = ctx.now();
    scheduleKeepalive();

    void handle.done
      .catch((err) => {
        if (!stopped) {
          ctx.log.warn('Hue event stream closed with error', {
            bridgeId: config.bridgeId,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      })
      .finally(() => {
        if (stopped || streamHandle !== handle) return;
        streamHandle = null;
        clearKeepalive();
        setHealth(false);
        scheduleReconnect();
      });
  };

  const scheduleReconnect = () => {
    if (stopped || reconnectTimer) return;
    const delay = backoffMs;
    backoffMs = Math.min(maxBackoffMs, backoffMs * 2);
    reconnectTimer = ctx.setTimeout(() => {
      reconnectTimer = null;
      void reconnect();
    }, delay);
  };

  const reconnect = async (): Promise<void> => {
    if (stopped) return;
    try {
      // Always perform a full read after each reconnect so no changes missed while offline stay stale.
      await fullRead();
      if (stopped) return;
      await openStream();
      if (stopped) return;
      backoffMs = initialBackoffMs;
      setHealth(true);
    } catch (err) {
      if (stopped) return;
      closeCurrentStream();
      clearKeepalive();
      ctx.log.warn('Hue bridge reconnect attempt failed', {
        bridgeId: config.bridgeId,
        error: err instanceof Error ? err.message : String(err),
      });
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
    closeCurrentStream();
    queue.close();
    abortController.abort();
    transport.close();
  };

  const onContextAbort = () => {
    void stop();
  };
  ctx.signal.addEventListener('abort', onContextAbort, { once: true });

  // Initial sync + open SSE stream. If the bridge is temporarily unreachable at startup, report unhealthy
  // and keep retrying with backoff rather than failing startup permanently.
  if (!ctx.signal.aborted) {
    try {
      await fullRead();
      if (!stopped) {
        await openStream();
        if (!stopped) {
          backoffMs = initialBackoffMs;
          setHealth(true);
        }
      }
    } catch (err) {
      if (!stopped) {
        closeCurrentStream();
        clearKeepalive();
        ctx.log.warn('Hue bridge initial connection failed; will retry with backoff', {
          bridgeId: config.bridgeId,
          error: err instanceof Error ? err.message : String(err),
        });
        setHealth(false);
        scheduleReconnect();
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
        const res = await queue.enqueue(plan.lane, () =>
          transport.request({
            method: 'PUT',
            path: plan.path,
            headers: {
              ...authHeaders,
              'content-type': 'application/json',
            },
            body: JSON.stringify(plan.body),
            timeoutMs: requestTimeoutMs,
            signal: abortController.signal,
          }),
        );

        if (res.status === 401 || res.status === 403) {
          return {
            outcome: 'failed',
            errorCode: 'not_allowed',
            detail: clipDetail(parseClipErrors(res.body) ?? `HTTP ${res.status}`),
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
