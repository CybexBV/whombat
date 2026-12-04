// Home-network fetch helper for native integrations: supports arbitrary HTTP methods (e.g. UPnP
// SUBSCRIBE / UNSUBSCRIBE), per-call timeouts, stop-time cleanup timeouts (only aborting on the
// instance signal when passed in `init.signal`), and self-signed LAN certificates (`insecureTls: true`).
import { request as httpsRequest } from 'node:https';
import type { IntegrationContext } from '../integrations/integration.js';

const DEFAULT_TIMEOUT_MS = 15_000;
const STOP_TIME_TIMEOUT_MS = 2_000;
const STOP_TIME_MAX_TIMEOUT_MS = 3_000;

export function combineSignals(
  signals: readonly (AbortSignal | null | undefined)[],
): AbortSignal | undefined {
  const active = signals.filter((s): s is AbortSignal => Boolean(s));
  if (active.length === 0) return undefined;
  if (active.length === 1) return active[0];
  return AbortSignal.any(active);
}

async function bodyToBuffer(body: RequestInit['body']): Promise<Buffer | undefined> {
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body instanceof ArrayBuffer) return Buffer.from(body);
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), 'utf8');
  // Fallback for Blob/ReadableStream via Response.
  const ab = await new Response(body).arrayBuffer();
  return Buffer.from(ab);
}

function headersToRecord(headers: RequestInit['headers']): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers) return out;
  const h = new Headers(headers);
  h.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

async function fetchInsecureHttps(
  url: URL,
  init: RequestInit,
  signal: AbortSignal | undefined,
): Promise<Response> {
  const payload = await bodyToBuffer(init.body);
  const headers = headersToRecord(init.headers);
  if (payload !== undefined && !('content-length' in headers)) {
    headers['content-length'] = String(payload.length);
  }

  return new Promise<Response>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
      return;
    }

    const req = httpsRequest(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port ? Number(url.port) : 443,
        path: `${url.pathname}${url.search}`,
        method: init.method ?? 'GET',
        headers,
        rejectUnauthorized: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('error', (err) => {
          cleanup();
          reject(err);
        });
        res.on('end', () => {
          cleanup();
          const resHeaders = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (Array.isArray(v)) {
              for (const item of v) resHeaders.append(k, item);
            } else if (v !== undefined) {
              resHeaders.set(k, v);
            }
          }
          const status = res.statusCode ?? 500;
          const bodyBytes = status === 204 || status === 304 ? null : Buffer.concat(chunks);
          resolve(
            new Response(bodyBytes, { status, statusText: res.statusMessage ?? '', headers: resHeaders }),
          );
        });
      },
    );

    const onAbort = () => {
      const reason = signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError');
      req.destroy(reason instanceof Error ? reason : new Error(String(reason)));
    };
    const cleanup = () => {
      signal?.removeEventListener('abort', onAbort);
    };

    signal?.addEventListener('abort', onAbort, { once: true });
    req.on('error', (err) => {
      cleanup();
      reject(err);
    });

    if (payload) req.write(payload);
    req.end();
  });
}

/**
 * A signal that aborts `graceMs` after `parent` does: every request still running then ends, whatever timeout it
 * asked for (`timeoutMs: 0` for a long poll included). One listener per context, not one per request.
 */
function stopDeadline(parent: AbortSignal, graceMs: number): AbortSignal {
  const controller = new AbortController();
  const arm = () => {
    const timer = setTimeout(
      () => controller.abort(new DOMException('The instance stopped.', 'AbortError')),
      graceMs,
    );
    timer.unref?.();
  };
  if (parent.aborted) arm();
  else parent.addEventListener('abort', arm, { once: true });
  return controller.signal;
}

/**
 * Creates an `IntegrationContext['fetch']` helper.
 *
 * Requests are NOT aborted the moment `parentSignal` aborts unless the caller passes it in `init.signal`, so
 * stop-time cleanup calls (such as Sonos UPnP `UNSUBSCRIBE`) still complete; every request ends at the latest a few
 * seconds after the stop.
 */
export function createHouseFetch(
  parentSignal: AbortSignal,
  options: { stopGraceMs?: number } = {},
): IntegrationContext['fetch'] {
  const stopped = stopDeadline(parentSignal, options.stopGraceMs ?? STOP_TIME_MAX_TIMEOUT_MS);
  return async (url, init) => {
    const stopping = parentSignal.aborted;
    const requestedTimeout = init?.timeoutMs;
    const timeoutMs = stopping
      ? Math.min(requestedTimeout || STOP_TIME_TIMEOUT_MS, STOP_TIME_MAX_TIMEOUT_MS)
      : (requestedTimeout ?? DEFAULT_TIMEOUT_MS);
    const timeoutSignal = timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : undefined;
    const signal = combineSignals([init?.signal, timeoutSignal, stopped]);
    const parsed = new URL(url);
    if (init?.insecureTls && parsed.protocol === 'https:') {
      return fetchInsecureHttps(parsed, init, signal);
    }
    const { timeoutMs: _t, insecureTls: _i, ...rest } = init ?? {};
    return fetch(url, { ...rest, signal });
  };
}
