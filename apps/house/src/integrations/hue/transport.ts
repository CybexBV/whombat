// HTTPS and Server-Sent Events transport for Philips Hue bridges:
// - `createNodeHueTransportFactory` speaks HTTPS directly over `node:https` using `tls.ts` (Signify root CAs + bridge
//   ID common name check).
// - `createFetchHueTransportFactory` adapts `IntegrationContext.fetch` for deterministic recorded-reply tests.
import type { ClientRequest, IncomingMessage } from 'node:http';
import https from 'node:https';
import type { IntegrationContext } from '../integration.js';
import {
  createHueHttpsAgent,
  type HueCertProbeResult,
  probeHueBridgeCertificate,
  SIGNIFY_HUE_ROOT_CAS,
} from './tls.js';
import { formatHueOrigin } from './types.js';

const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_SSE_BUFFER_CHARS = 4 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 10_000;

export interface SseMessage {
  id: string | null;
  event: string;
  data: string;
}

/** Incremental Server-Sent Events parser (pure): push UTF-8 text chunks, receive completed events. */
export class SseParser {
  #buffer = '';
  #event = '';
  #data: string[] = [];
  #id: string | null = null;
  #pendingCr = false;
  retryMs: number | null = null;

  push(chunk: string): SseMessage[] {
    if (chunk.length === 0) return [];

    let input = chunk;
    if (this.#pendingCr) {
      this.#pendingCr = false;
      if (input.startsWith('\n')) {
        input = input.slice(1);
      }
    }
    this.#buffer += input;

    const out: SseMessage[] = [];
    for (;;) {
      const nl = this.#buffer.search(/\r\n|\r|\n/);
      if (nl < 0) break;
      const line = this.#buffer.slice(0, nl);
      const isCrLf = this.#buffer.startsWith('\r\n', nl);
      const isTrailingCr = !isCrLf && this.#buffer[nl] === '\r' && nl === this.#buffer.length - 1;
      const width = isCrLf ? 2 : 1;
      this.#buffer = this.#buffer.slice(nl + width);
      if (isTrailingCr) this.#pendingCr = true;

      if (line === '') {
        if (this.#data.length > 0 || this.#event) {
          out.push({
            id: this.#id,
            event: this.#event || 'message',
            data: this.#data.join('\n'),
          });
        }
        this.#event = '';
        this.#data = [];
        continue;
      }
      if (line.startsWith(':')) continue;

      const colon = line.indexOf(':');
      const field = colon < 0 ? line : line.slice(0, colon);
      let value = colon < 0 ? '' : line.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);

      if (field === 'event') this.#event = value;
      else if (field === 'data') this.#data.push(value);
      else if (field === 'id') {
        if (!value.includes('\u0000')) this.#id = value;
      } else if (field === 'retry' && /^\d+$/.test(value)) {
        this.retryMs = Number(value);
      }
    }
    if (this.#buffer.length > MAX_SSE_BUFFER_CHARS) {
      this.#buffer = '';
      this.#event = '';
      this.#data = [];
    }
    return out;
  }
}

export interface HueHttpRequest {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface HueHttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export class HueStreamHttpError extends Error {
  readonly status: number;
  readonly body: string;
  constructor(status: number, body: string) {
    super(`Hue event stream rejected with HTTP ${status}`);
    this.name = 'HueStreamHttpError';
    this.status = status;
    this.body = body;
  }
}

export interface HueEventStreamHandle {
  close(): void;
  readonly done: Promise<void>;
}

export interface HueTransport {
  request(req: HueHttpRequest): Promise<HueHttpResponse>;
  openEventStream(options: {
    path: string;
    headers?: Record<string, string>;
    timeoutMs?: number;
    signal?: AbortSignal;
    onEvent(msg: SseMessage): void;
  }): Promise<HueEventStreamHandle>;
  close(): void;
}

export interface HueTransportFactory {
  probeCertificate(
    host: string,
    port: number,
    options: { expectedBridgeId?: string | null; timeoutMs?: number; signal?: AbortSignal },
  ): Promise<HueCertProbeResult>;
  createTransport(options: { host: string; port: number; bridgeId: string }): HueTransport;
}

function normalizeHeaders(raw: IncomingMessage['headers']): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string') out[k.toLowerCase()] = v;
    else if (Array.isArray(v)) out[k.toLowerCase()] = v.join(', ');
  }
  return out;
}

/** Real Node `https`/`tls` transport enforcing Signify root CAs + bridge ID CN. */
export function createNodeHueTransportFactory(
  options: { trustedCaPems?: readonly string[] } = {},
): HueTransportFactory {
  const trustedCaPems = options.trustedCaPems ?? SIGNIFY_HUE_ROOT_CAS;

  return {
    probeCertificate(host, port, probeOpts) {
      return probeHueBridgeCertificate(host, port, {
        expectedBridgeId: probeOpts.expectedBridgeId,
        trustedCaPems,
        timeoutMs: probeOpts.timeoutMs,
        signal: probeOpts.signal,
      });
    },

    createTransport({ host, port, bridgeId }) {
      const origin = formatHueOrigin(host, port);
      const reqAgent = createHueHttpsAgent({
        bridgeId,
        trustedCaPems,
        maxSockets: 2,
        keepAlive: true,
      });
      const streamAgent = createHueHttpsAgent({
        bridgeId,
        trustedCaPems,
        maxSockets: 1,
        keepAlive: true,
      });
      const activeRequests = new Set<ClientRequest>();
      const activeResponses = new Set<IncomingMessage>();
      let closed = false;

      return {
        request(req) {
          return new Promise<HueHttpResponse>((resolve, reject) => {
            if (closed || req.signal?.aborted) {
              reject(new Error('Aborted'));
              return;
            }
            const url = new URL(req.path, origin);
            const headers: Record<string, string> = { ...req.headers };
            const bodyBuf = req.body !== undefined ? Buffer.from(req.body, 'utf8') : null;
            if (bodyBuf) {
              headers['content-length'] = String(bodyBuf.byteLength);
            }

            let settled = false;
            const finish = (err: Error | null, res?: HueHttpResponse) => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              req.signal?.removeEventListener('abort', onAbort);
              activeRequests.delete(clientReq);
              if (err) reject(err);
              else resolve(res as HueHttpResponse);
            };

            const clientReq = https.request(
              url,
              {
                method: req.method,
                headers,
                agent: reqAgent,
              },
              (res) => {
                activeResponses.add(res);
                const chunks: Buffer[] = [];
                let total = 0;
                res.on('data', (chunk: Buffer) => {
                  total += chunk.byteLength;
                  if (total > MAX_RESPONSE_BYTES) {
                    res.destroy();
                    finish(new Error('Hue bridge response exceeded size limit'));
                    return;
                  }
                  chunks.push(chunk);
                });
                res.once('end', () => {
                  activeResponses.delete(res);
                  finish(null, {
                    status: res.statusCode ?? 0,
                    headers: normalizeHeaders(res.headers),
                    body: Buffer.concat(chunks).toString('utf8'),
                  });
                });
                res.once('error', (err) => {
                  activeResponses.delete(res);
                  finish(err);
                });
                res.once('close', () => {
                  activeResponses.delete(res);
                  if (!settled) finish(new Error('Hue bridge closed the connection before finishing'));
                });
              },
            );
            activeRequests.add(clientReq);

            const onAbort = () => {
              clientReq.destroy();
              finish(new Error('Aborted'));
            };
            req.signal?.addEventListener('abort', onAbort, { once: true });

            const timer = setTimeout(() => {
              clientReq.destroy();
              finish(new Error(`Hue request ${req.method} ${req.path} timed out`));
            }, req.timeoutMs ?? DEFAULT_TIMEOUT_MS);
            timer.unref?.();

            clientReq.once('error', (err) => finish(err));
            if (bodyBuf) clientReq.write(bodyBuf);
            clientReq.end();
          });
        },

        openEventStream(streamOpts) {
          return new Promise<HueEventStreamHandle>((resolve, reject) => {
            if (closed || streamOpts.signal?.aborted) {
              reject(new Error('Aborted'));
              return;
            }
            const url = new URL(streamOpts.path, origin);
            const headers: Record<string, string> = {
              accept: 'text/event-stream',
              'cache-control': 'no-cache',
              ...streamOpts.headers,
            };

            let opened = false;
            const parser = new SseParser();

            const clientReq = https.request(
              url,
              {
                method: 'GET',
                headers,
                agent: streamAgent,
              },
              (res) => {
                clearTimeout(connectTimer);
                activeRequests.delete(clientReq);
                const status = res.statusCode ?? 0;

                if (status !== 200) {
                  const errChunks: Buffer[] = [];
                  res.on('data', (c: Buffer) => {
                    if (errChunks.length < 32) errChunks.push(c);
                  });
                  res.once('end', () => {
                    streamOpts.signal?.removeEventListener('abort', onAbortBeforeOpen);
                    reject(new HueStreamHttpError(status, Buffer.concat(errChunks).toString('utf8')));
                  });
                  res.once('error', (err) => {
                    streamOpts.signal?.removeEventListener('abort', onAbortBeforeOpen);
                    reject(err);
                  });
                  return;
                }

                opened = true;
                streamOpts.signal?.removeEventListener('abort', onAbortBeforeOpen);
                activeResponses.add(res);
                res.socket?.setKeepAlive(true, 30_000);
                res.setEncoding('utf8');

                let streamDone = false;
                let resolveDone!: () => void;
                let rejectDone!: (err: Error) => void;
                const done = new Promise<void>((resDone, rejDone) => {
                  resolveDone = resDone;
                  rejectDone = rejDone;
                });

                const finishStream = (err?: Error) => {
                  if (streamDone) return;
                  streamDone = true;
                  activeResponses.delete(res);
                  streamOpts.signal?.removeEventListener('abort', closeStream);
                  if (err) rejectDone(err);
                  else resolveDone();
                };

                const closeStream = () => {
                  res.destroy();
                  clientReq.destroy();
                  finishStream();
                };

                streamOpts.signal?.addEventListener('abort', closeStream, { once: true });

                res.once('end', () => finishStream());
                res.once('close', () => finishStream());
                res.once('error', (err) => finishStream(err));

                resolve({ close: closeStream, done });
                // Attach the data listener on the next microtask so callers always receive the handle before
                // the first buffered SSE chunk invokes `onEvent`.
                queueMicrotask(() => {
                  if (streamDone) return;
                  res.on('data', (chunk: string) => {
                    for (const msg of parser.push(chunk)) {
                      try {
                        streamOpts.onEvent(msg);
                      } catch {
                        // A listener error never tears down the event stream.
                      }
                    }
                  });
                });
              },
            );
            activeRequests.add(clientReq);

            const onAbortBeforeOpen = () => {
              clearTimeout(connectTimer);
              activeRequests.delete(clientReq);
              clientReq.destroy();
              if (!opened) reject(new Error('Aborted'));
            };
            streamOpts.signal?.addEventListener('abort', onAbortBeforeOpen, { once: true });

            const connectTimer = setTimeout(() => {
              activeRequests.delete(clientReq);
              clientReq.destroy();
              if (!opened) reject(new Error('Hue event stream connect timed out'));
            }, streamOpts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
            connectTimer.unref?.();

            clientReq.once('error', (err) => {
              clearTimeout(connectTimer);
              activeRequests.delete(clientReq);
              streamOpts.signal?.removeEventListener('abort', onAbortBeforeOpen);
              if (!opened) reject(err);
            });
            clientReq.end();
          });
        },

        close() {
          closed = true;
          for (const r of activeRequests) r.destroy();
          activeRequests.clear();
          for (const res of activeResponses) res.destroy();
          activeResponses.clear();
          reqAgent.destroy();
          streamAgent.destroy();
        },
      };
    },
  };
}

/**
 * Adapts `IntegrationContext.fetch` into a `HueTransportFactory` for recorded-reply tests (`fakeContext`).
 * Supports streaming `Response.body` chunks for SSE tests and injectable certificate probe results.
 */
export function createFetchHueTransportFactory(
  ctx: IntegrationContext,
  options: {
    probeCertificate?: (
      host: string,
      port: number,
      opts: { expectedBridgeId?: string | null; timeoutMs?: number; signal?: AbortSignal },
    ) => Promise<HueCertProbeResult>;
  } = {},
): HueTransportFactory {
  return {
    async probeCertificate(host, port, probeOpts) {
      if (options.probeCertificate) {
        return options.probeCertificate(host, port, probeOpts);
      }
      return {
        certBridgeId: probeOpts.expectedBridgeId ?? '001788fffe000001',
      };
    },

    createTransport({ host, port }) {
      const origin = formatHueOrigin(host, port);
      const closers = new Set<() => void>();
      let closed = false;

      return {
        async request(req) {
          if (closed || req.signal?.aborted) throw new Error('Aborted');
          const res = await ctx.fetch(`${origin}${req.path}`, {
            method: req.method,
            headers: req.headers,
            body: req.body,
            timeoutMs: req.timeoutMs,
            signal: req.signal,
          });
          const headers: Record<string, string> = {};
          res.headers.forEach((v, k) => {
            headers[k.toLowerCase()] = v;
          });
          const body = await res.text();
          return { status: res.status, headers, body };
        },

        async openEventStream(streamOpts) {
          if (closed || streamOpts.signal?.aborted) throw new Error('Aborted');
          const res = await ctx.fetch(`${origin}${streamOpts.path}`, {
            method: 'GET',
            headers: {
              accept: 'text/event-stream',
              'cache-control': 'no-cache',
              ...streamOpts.headers,
            },
            timeoutMs: streamOpts.timeoutMs,
            signal: streamOpts.signal,
          });
          if (res.status !== 200) {
            throw new HueStreamHttpError(res.status, await res.text());
          }

          const parser = new SseParser();
          const decoder = new TextDecoder();
          const reader = res.body?.getReader() ?? null;
          let streamClosed = false;

          const closeStream = () => {
            if (streamClosed) return;
            streamClosed = true;
            closers.delete(closeStream);
            streamOpts.signal?.removeEventListener('abort', closeStream);
            void reader?.cancel().catch(() => {});
          };
          closers.add(closeStream);
          streamOpts.signal?.addEventListener('abort', closeStream, { once: true });

          const done = (async () => {
            if (!reader) return;
            try {
              for (;;) {
                if (streamClosed) break;
                const { done: eof, value } = await reader.read();
                if (eof) break;
                if (value) {
                  const text = decoder.decode(value, { stream: true });
                  for (const msg of parser.push(text)) {
                    try {
                      streamOpts.onEvent(msg);
                    } catch {
                      // A listener error never stops the stream.
                    }
                  }
                }
              }
              const tail = decoder.decode();
              if (tail) {
                for (const msg of parser.push(tail)) {
                  try {
                    streamOpts.onEvent(msg);
                  } catch {
                    // Ignore listener errors.
                  }
                }
              }
            } catch (err) {
              if (!streamClosed) throw err;
            } finally {
              closeStream();
            }
          })();

          return { close: closeStream, done };
        },

        close() {
          closed = true;
          for (const close of [...closers]) close();
          closers.clear();
        },
      };
    },
  };
}
