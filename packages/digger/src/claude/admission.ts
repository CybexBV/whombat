/**
 * Request-scoped local HTTP admission relay between Claude Code and its upstream endpoint.
 * Enforces one upstream Messages call per model request (plus one OAuth-refresh retry on 401
 * authentication_error), stabilizes prompt-cache prefixes, captures the authoritative SSE turn,
 * and aborts sockets immediately on cancellation.
 */
import { randomBytes, randomInt } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import type net from 'node:net';
import type { AddressInfo } from 'node:net';
import tls from 'node:tls';
import { gzipSync } from 'node:zlib';
import {
  type ConnectProxyConfig,
  dropMessageBreakpoints,
  type GzipRejectionKind,
  gzipEligible,
  isLoopbackHost,
  pinMessageBreakpoint,
  QueriedTurnMismatch,
  rejectedWindowReset,
  rejectionKind,
  restoreQueriedTurn,
  SseCapture,
  stableRequestContext,
  streamToolInput,
  upstreamProxy,
} from './admission-transforms.js';

export const UPSTREAM_IDLE_MS = 180_000;
const ERROR_BODY_LIMIT = 65_536;
const KEEPALIVE_INITIAL_DELAY_MS = 15_000;

const STRIP_REQUEST_HEADERS = new Set([
  'host',
  'connection',
  'content-length',
  'transfer-encoding',
  'proxy-authorization',
  'proxy-connection',
  'accept-encoding',
]);

const STRIP_RESPONSE_HEADERS = new Set(['connection', 'transfer-encoding', 'server', 'date']);

let gzipLatchedReason: GzipRejectionKind | null = null;

/** Resets process-wide gzip rejection latch (tests only). */
export function resetGzipLatch(): void {
  gzipLatchedReason = null;
}

export function currentGzipLatch(): GzipRejectionKind | null {
  return gzipLatchedReason;
}

export interface AdmissionRelayOptions {
  /** Upstream Anthropic or loopback gateway URL (e.g. `https://api.anthropic.com` or `http://127.0.0.1:47104/ai-gateway/claude`). */
  upstreamUrl: string;
  /** Request timeout in milliseconds. */
  timeoutMs: number;
  /** Queried user frame content blocks (for cache-breakpoint pinning and tool-result restoration). */
  queried?: readonly Record<string, unknown>[] | null;
  /** Explicit HTTP CONNECT proxy override; omit to resolve from environment variables. */
  proxy?: ConnectProxyConfig | null;
  /** Additional PEM CA certificate buffer trusted when connecting to an HTTPS upstream. */
  ca?: string | Buffer;
  /** Auxiliary one-shot call: drops message cache breakpoints while keeping system/tools marks. */
  oneShot?: boolean;
  /** Whether to inject `eager_input_streaming: true` on tool definitions (default true). */
  eager?: boolean;
  /** Override `UPSTREAM_IDLE_MS` (tests only). */
  idleTimeoutMs?: number;
  /** Optional environment used for proxy/gzip lookup (default `process.env`). */
  env?: NodeJS.ProcessEnv;
  /** Called once when the relay accepts the first `/v1/messages` POST (for latency metrics). */
  onFirstRequest?: () => void;
  /**
   * Optional authorization bearer token substituted by the relay at send time.
   * Used by prewarmed spares so an idle process holds no turn token while waiting.
   */
  overrideAuthToken?: () => string | null;
  /**
   * Start unbound for a prewarmed spare: refuses any `/v1/messages` POST without forwarding
   * upstream until `bind()` attaches the live call's request settings and credential.
   */
  unbound?: boolean;
}

export interface AdmissionRelayBindOptions {
  /** Request timeout in milliseconds for the live call. */
  timeoutMs: number;
  /** Queried user frame content blocks (for cache-breakpoint pinning and tool-result restoration). */
  queried?: readonly Record<string, unknown>[] | null;
  /** Explicit HTTP CONNECT proxy override; omit to keep the proxy resolved at start. */
  proxy?: ConnectProxyConfig | null;
  /** Additional PEM CA certificate buffer; omit to keep the CA configured at start. */
  ca?: string | Buffer;
  /** Auxiliary one-shot call: drops message cache breakpoints while keeping system/tools marks. */
  oneShot?: boolean;
  /** Whether to inject `eager_input_streaming: true` on tool definitions (default true). */
  eager?: boolean;
  /** Called once when the relay accepts the first `/v1/messages` POST. */
  onFirstRequest?: () => void;
  /** Authorization bearer token substituted by the relay at send time (gateway route). */
  overrideAuthToken?: () => string | null;
}

function buildGzipWire(payload: Buffer): Buffer {
  const padLen = randomInt(257);
  const pad = Buffer.allocUnsafe(1 + padLen);
  pad[0] = 0x0a; // '\n'
  for (let i = 0; i < padLen; i++) {
    pad[1 + i] = randomInt(2) === 0 ? 0x20 : 0x09; // ' ' or '\t'
  }
  const combined = Buffer.concat([payload, pad]);
  const compressed = gzipSync(combined, { level: 3 });
  // Zero out gzip header mtime bytes (offsets 4..7) for deterministic framing.
  if (compressed.length >= 8) {
    compressed[4] = 0;
    compressed[5] = 0;
    compressed[6] = 0;
    compressed[7] = 0;
  }
  return compressed;
}

function readStreamWithLimit(stream: http.IncomingMessage, maxBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    stream.on('data', (chunk: Buffer) => {
      if (total < maxBytes) {
        const slice = total + chunk.length > maxBytes ? chunk.subarray(0, maxBytes - total) : chunk;
        chunks.push(slice);
        total += slice.length;
      }
    });
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
  });
}

function readRequestBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function openConnectTunnel(
  proxy: ConnectProxyConfig,
  targetHost: string,
  targetPort: number,
  timeoutMs: number,
  ca: string | Buffer | undefined,
  sockets: Set<net.Socket>,
): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const connectReq = http.request({
      host: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: `${targetHost}:${targetPort}`,
      headers: {
        Host: `${targetHost}:${targetPort}`,
        ...(proxy.tunnelHeaders ?? {}),
      },
      timeout: timeoutMs,
    });
    connectReq.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`CONNECT proxy refused tunnel (status ${res.statusCode ?? 'unknown'})`));
        return;
      }
      socket.setKeepAlive(true, KEEPALIVE_INITIAL_DELAY_MS);
      const tlsSocket = tls.connect({
        socket,
        servername: targetHost,
        ...(ca ? { ca } : {}),
      });
      sockets.add(tlsSocket);
      tlsSocket.once('close', () => sockets.delete(tlsSocket));
      tlsSocket.once('secureConnect', () => resolve(tlsSocket));
      tlsSocket.once('error', (err) => {
        tlsSocket.destroy();
        reject(err);
      });
    });
    connectReq.on('timeout', () => {
      connectReq.destroy(new Error('TimeoutError'));
    });
    connectReq.on('error', reject);
    connectReq.end();
  });
}

export class AdmissionRelay {
  readonly upstream: URL;
  timeoutMs: number;
  queried: readonly Record<string, unknown>[] | null;
  proxy: ConnectProxyConfig | null;
  ca: string | Buffer | undefined;
  readonly prefix: string;
  oneShot: boolean;
  eager: boolean;
  readonly #idleTimeoutMs: number;
  readonly #env: NodeJS.ProcessEnv;
  #onFirstRequest?: () => void;
  #overrideAuthToken?: () => string | null;
  #bound: boolean;

  readonly #server: http.Server;
  readonly #sockets = new Set<net.Socket>();
  readonly #activeRequests = new Set<http.ClientRequest>();
  #url = '';
  #port = 0;
  #closed = false;

  cancelled = false;
  used = false;
  denied = 0;
  authRetryUsed = false;
  requestId: string | null = null;
  status: number | null = null;
  resetAt: number | null = null;
  retryAfterMs: number | null = null;
  failure: string | null = null;
  unrestored: string | null = null;
  errorBody: Buffer = Buffer.alloc(0);
  capture = new SseCapture();

  private constructor(options: AdmissionRelayOptions) {
    let parsed: URL;
    try {
      parsed = new URL(options.upstreamUrl);
    } catch {
      throw new Error('Native upstream must be HTTPS or a loopback HTTP fixture');
    }
    const host = parsed.hostname;
    const isLocal = isLoopbackHost(host);
    if (
      (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocal)) ||
      !host ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    ) {
      throw new Error('Native upstream must be HTTPS or a loopback HTTP fixture');
    }

    this.upstream = parsed;
    this.timeoutMs = options.timeoutMs;
    this.queried = options.queried ?? null;
    this.#env = options.env ?? process.env;
    this.proxy = options.proxy !== undefined ? options.proxy : upstreamProxy(parsed, this.#env);
    this.ca = options.ca;
    this.oneShot = options.oneShot ?? false;
    this.eager = options.eager ?? true;
    this.#idleTimeoutMs = options.idleTimeoutMs ?? UPSTREAM_IDLE_MS;
    this.#onFirstRequest = options.onFirstRequest;
    this.#overrideAuthToken = options.overrideAuthToken;
    this.#bound = !options.unbound;
    this.prefix = `/admit/${randomBytes(24).toString('base64url')}`;

    this.#server = http.createServer((req, res) => {
      void this.#handle(req, res);
    });
    this.#server.on('connection', (socket) => {
      if (this.cancelled || this.#closed) {
        socket.destroy();
        return;
      }
      socket.setTimeout(this.timeoutMs);
      socket.on('error', () => {
        // Ignore broken-pipe / reset from native's throwaway warm-up probe.
      });
      this.#sockets.add(socket);
      socket.once('close', () => this.#sockets.delete(socket));
    });
  }

  /** Creates and starts listening on `127.0.0.1:0`. */
  static async start(options: AdmissionRelayOptions): Promise<AdmissionRelay> {
    const relay = new AdmissionRelay(options);
    await new Promise<void>((resolve, reject) => {
      relay.#server.once('error', reject);
      relay.#server.listen(0, '127.0.0.1', () => {
        relay.#server.off('error', reject);
        const addr = relay.#server.address() as AddressInfo;
        relay.#port = addr.port;
        relay.#url = `http://127.0.0.1:${addr.port}${relay.prefix}`;
        resolve();
      });
    });
    return relay;
  }

  get url(): string {
    return this.#url;
  }

  get port(): number {
    return this.#port;
  }

  /** Whether this relay has been bound to a live call (always true unless started `unbound: true`). */
  get bound(): boolean {
    return this.#bound;
  }

  /** Allows an idle unbound spare relay to avoid holding the Node event loop open. */
  unref(): void {
    this.#server.unref();
  }

  /** Keeps the Node event loop alive while serving an active call. */
  ref(): void {
    this.#server.ref();
  }

  /**
   * Binds an unbound spare relay to a live call right before writing the call's prompt to stdin.
   * Refuses if the relay is already bound, cancelled, or closed.
   */
  bind(options: AdmissionRelayBindOptions): void {
    if (this.cancelled || this.#closed) {
      throw new Error('Cannot bind a closed or cancelled AdmissionRelay');
    }
    if (this.#bound) {
      throw new Error('AdmissionRelay is already bound');
    }
    this.timeoutMs = options.timeoutMs;
    this.queried = options.queried ?? null;
    if (options.proxy !== undefined) this.proxy = options.proxy;
    if (options.ca !== undefined) this.ca = options.ca;
    this.oneShot = options.oneShot ?? false;
    this.eager = options.eager ?? true;
    this.#onFirstRequest = options.onFirstRequest;
    this.#overrideAuthToken = options.overrideAuthToken;
    this.#bound = true;
    this.#server.ref();
    for (const sock of this.#sockets) {
      try {
        sock.setTimeout(this.timeoutMs);
      } catch {
        // ignore
      }
    }
  }

  /** Extracts upstream's own error message for a non-200 answer, or `''` when none was captured. */
  errorText(): string {
    if (this.errorBody.length === 0) return '';
    const text = this.errorBody.toString('utf8');
    try {
      const parsed = JSON.parse(text) as { error?: { message?: unknown } };
      if (typeof parsed?.error?.message === 'string') return parsed.error.message;
    } catch {
      // Plain text error body.
    }
    return text;
  }

  /** Aborts all active client and upstream sockets immediately. */
  abort(): void {
    this.cancelled = true;
    for (const req of this.#activeRequests) {
      try {
        req.destroy();
      } catch {
        // ignore
      }
    }
    this.#activeRequests.clear();
    for (const sock of this.#sockets) {
      try {
        sock.destroy();
      } catch {
        // ignore
      }
    }
    this.#sockets.clear();
  }

  /** Closes the local HTTP listener and aborts all active sockets cleanly. Idempotent. */
  async close(): Promise<void> {
    this.abort();
    if (this.#closed) return;
    this.#closed = true;
    await new Promise<void>((resolve) => {
      this.#server.close(() => resolve());
    });
  }

  #allowsAuthRetry(): boolean {
    if (this.authRetryUsed || this.status !== 401) return false;
    try {
      const parsed = JSON.parse(this.errorBody.toString('utf8').trim()) as { error?: { type?: unknown } };
      if (parsed?.error?.type !== 'authentication_error') return false;
    } catch {
      return false;
    }
    this.authRetryUsed = true;
    // The retry starts clean: if it fails before an answer (a reset, a timeout), the first 401 must not be read as
    // its outcome, or a network blip after a token refresh shows the person as signed out.
    this.errorBody = Buffer.alloc(0);
    this.status = null;
    this.requestId = null;
    this.resetAt = null;
    this.retryAfterMs = null;
    return true;
  }

  async #handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    res.on('error', () => {
      // Ignore client disconnects (e.g. Bun's warm-up probe).
    });

    if (req.method !== 'POST') {
      res.writeHead(501, { Connection: 'close' });
      res.end();
      return;
    }

    let reqUrl: URL;
    try {
      reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      res.writeHead(404, { Connection: 'close' });
      res.end();
      return;
    }

    if (reqUrl.pathname !== `${this.prefix}/v1/messages` || req.headers.origin !== undefined) {
      res.writeHead(404, { Connection: 'close' });
      res.end();
      return;
    }

    if (!this.#bound) {
      const body = Buffer.from(
        '{"type":"error","error":{"type":"invalid_request_error","message":"DIGGER_SPARE_UNBOUND"}}',
        'utf8',
      );
      res.writeHead(503, {
        'Content-Type': 'application/json',
        'Content-Length': String(body.length),
        Connection: 'close',
      });
      res.end(body);
      return;
    }

    if (this.cancelled || (this.used && !this.#allowsAuthRetry())) {
      this.denied += 1;
      const body = Buffer.from(
        '{"type":"error","error":{"type":"invalid_request_error","message":"DIGGER_MODEL_ADMISSION_CONSUMED"}}',
        'utf8',
      );
      res.writeHead(400, {
        'Content-Type': 'application/json',
        'Content-Length': String(body.length),
        Connection: 'close',
      });
      res.end(body);
      return;
    }
    const first = !this.used;
    this.used = true;
    if (first) this.#onFirstRequest?.();

    try {
      let payload = await readRequestBody(req);
      if (this.cancelled) return;

      if (this.oneShot) payload = dropMessageBreakpoints(payload);
      try {
        payload = restoreQueriedTurn(payload, this.queried);
      } catch (err) {
        if (err instanceof QueriedTurnMismatch) {
          this.unrestored = err.message;
        } else {
          throw err;
        }
      }
      payload = stableRequestContext(payload, this.queried);
      payload = pinMessageBreakpoint(payload, this.queried);
      if (this.eager) payload = streamToolInput(payload);

      const forwardHeaders: Record<string, string> = {};
      for (const [key, val] of Object.entries(req.headers)) {
        if (val === undefined || STRIP_REQUEST_HEADERS.has(key.toLowerCase())) continue;
        forwardHeaders[key] = Array.isArray(val) ? val.join(', ') : val;
      }
      forwardHeaders['Accept-Encoding'] = 'identity';

      if (this.#overrideAuthToken) {
        const boundToken = this.#overrideAuthToken();
        if (!boundToken) {
          const body = Buffer.from(
            '{"type":"error","error":{"type":"authentication_error","message":"DIGGER_SPARE_NO_TOKEN"}}',
            'utf8',
          );
          res.writeHead(401, {
            'Content-Type': 'application/json',
            'Content-Length': String(body.length),
            Connection: 'close',
          });
          res.end(body);
          return;
        }
        forwardHeaders.authorization = `Bearer ${boundToken}`;
      }

      const basePath = this.upstream.pathname.replace(/\/+$/, '');
      const route = `${basePath}/v1/messages${reqUrl.search}`;

      const compressed = gzipEligible({
        upstream: this.upstream,
        hasProxy: this.proxy !== null,
        payloadLength: payload.length,
        requestHeaders: req.headers,
        latchedReason: gzipLatchedReason,
        env: this.#env,
      });
      const wire = compressed ? buildGzipWire(payload) : payload;
      const sendHeaders = compressed ? { ...forwardHeaders, 'Content-Encoding': 'gzip' } : forwardHeaders;

      let upstreamRes = await this.#sendUpstream(route, wire, sendHeaders);
      if (this.cancelled) {
        upstreamRes.destroy();
        return;
      }

      let prefix: Buffer = Buffer.alloc(0);
      let consumedUpstream = false;
      const initialStatus = upstreamRes.statusCode ?? 0;
      if (compressed && (initialStatus === 400 || initialStatus === 403 || initialStatus === 415)) {
        this.requestId = this.#readRequestId(upstreamRes.headers);
        this.status = initialStatus;
        prefix = await readStreamWithLimit(upstreamRes, ERROR_BODY_LIMIT);
        consumedUpstream = true;
        const reason = rejectionKind(initialStatus, upstreamRes.headers, prefix);
        if (reason) {
          this.requestId = null;
          this.status = null;
          if (gzipLatchedReason === null) gzipLatchedReason = reason;
          upstreamRes.destroy();
          if (this.cancelled) return;
          upstreamRes = await this.#sendUpstream(route, payload, forwardHeaders);
          if (this.cancelled) {
            upstreamRes.destroy();
            return;
          }
          prefix = Buffer.alloc(0);
          consumedUpstream = false;
        }
      }

      const finalStatus = upstreamRes.statusCode ?? 0;
      this.requestId = this.#readRequestId(upstreamRes.headers);
      this.status = finalStatus;
      this.resetAt = rejectedWindowReset(finalStatus, upstreamRes.headers);
      this.retryAfterMs = parseRetryAfterMs(finalStatus, upstreamRes.headers);

      const outHeaders: Record<string, string | string[]> = { Connection: 'close' };
      for (const [key, val] of Object.entries(upstreamRes.headers)) {
        if (val === undefined || STRIP_RESPONSE_HEADERS.has(key.toLowerCase())) continue;
        outHeaders[key] = val;
      }
      res.writeHead(finalStatus, outHeaders);

      const idleMs = Math.min(this.timeoutMs, this.#idleTimeoutMs);
      const handleChunk = (chunk: Buffer) => {
        if (finalStatus === 200) {
          this.capture.feed(chunk);
        } else if (this.errorBody.length < ERROR_BODY_LIMIT) {
          const room = ERROR_BODY_LIMIT - this.errorBody.length;
          this.errorBody = Buffer.concat([this.errorBody, chunk.subarray(0, room)]);
        }
        if (!res.destroyed) res.write(chunk);
      };

      if (prefix.length > 0) handleChunk(prefix);

      if (!consumedUpstream && !upstreamRes.readableEnded) {
        await new Promise<void>((resolve, reject) => {
          let idleTimer: NodeJS.Timeout | null = null;
          const armIdle = () => {
            if (idleTimer) clearTimeout(idleTimer);
            idleTimer = setTimeout(() => {
              const err = new Error(`no upstream bytes for ${idleMs / 1000} s`);
              err.name = 'UpstreamIdle';
              upstreamRes.destroy(err);
            }, idleMs);
            idleTimer.unref?.();
          };
          armIdle();

          upstreamRes.on('data', (chunk: Buffer) => {
            armIdle();
            try {
              handleChunk(chunk);
            } catch (err) {
              if (idleTimer) clearTimeout(idleTimer);
              upstreamRes.destroy(err instanceof Error ? err : new Error(String(err)));
            }
          });
          upstreamRes.once('end', () => {
            if (idleTimer) clearTimeout(idleTimer);
            resolve();
          });
          upstreamRes.once('error', (err) => {
            if (idleTimer) clearTimeout(idleTimer);
            reject(err);
          });
          upstreamRes.once('close', () => {
            if (idleTimer) clearTimeout(idleTimer);
            if (!upstreamRes.complete && !this.cancelled) {
              const err = new Error('upstream closed before response completed');
              err.name = 'IncompleteRead';
              reject(err);
            } else {
              resolve();
            }
          });
        });
      }

      if (!res.destroyed) res.end();
    } catch (err) {
      if (!this.cancelled) {
        this.failure = classifyRelayExceptionName(err);
      }
      if (!res.destroyed) {
        res.destroy();
      }
    }
  }

  #readRequestId(headers: http.IncomingHttpHeaders): string | null {
    const val = headers['request-id'] ?? headers['x-request-id'];
    if (typeof val === 'string' && val) return val;
    if (Array.isArray(val) && val[0]) return val[0];
    return null;
  }

  async #sendUpstream(
    route: string,
    body: Buffer,
    headers: Record<string, string>,
  ): Promise<http.IncomingMessage> {
    const target = this.upstream;
    const isHttps = target.protocol === 'https:';
    const port = target.port ? Number(target.port) : isHttps ? 443 : 80;
    const host = target.hostname.replace(/^\[|\]$/g, '');

    let tunnelSocket: tls.TLSSocket | undefined;
    if (isHttps && this.proxy) {
      tunnelSocket = await openConnectTunnel(this.proxy, host, port, this.timeoutMs, this.ca, this.#sockets);
      if (this.cancelled) {
        tunnelSocket.destroy();
        throw new Error('Cancelled');
      }
    }

    const reqHeaders: Record<string, string> = {
      ...headers,
      'Content-Length': String(body.length),
      Connection: 'close',
    };

    return await new Promise<http.IncomingMessage>((resolve, reject) => {
      const commonOpts = {
        hostname: host,
        port,
        path: route,
        method: 'POST',
        headers: reqHeaders,
        timeout: this.timeoutMs,
      };
      const upstreamReq = isHttps
        ? https.request({
            ...commonOpts,
            ...(this.ca ? { ca: this.ca } : {}),
            ...(tunnelSocket ? { createConnection: () => tunnelSocket } : {}),
          })
        : http.request(commonOpts);

      this.#activeRequests.add(upstreamReq);
      upstreamReq.once('close', () => this.#activeRequests.delete(upstreamReq));

      upstreamReq.on('socket', (sock) => {
        sock.setKeepAlive(true, KEEPALIVE_INITIAL_DELAY_MS);
        this.#sockets.add(sock);
        sock.once('close', () => this.#sockets.delete(sock));
      });
      upstreamReq.once('response', (upstreamRes) => resolve(upstreamRes));
      upstreamReq.once('timeout', () => {
        const err = new Error('upstream request timed out');
        err.name = 'TimeoutError';
        upstreamReq.destroy(err);
      });
      upstreamReq.once('error', reject);
      upstreamReq.end(body);
    });
  }
}

function parseRetryAfterMs(status: number, headers: http.IncomingHttpHeaders): number | null {
  if (status !== 429 && status !== 529 && status !== 503) return null;
  const firstHeader = (val: string | string[] | undefined): string | undefined => {
    if (typeof val === 'string') return val.trim();
    if (Array.isArray(val) && typeof val[0] === 'string') return val[0].trim();
    return undefined;
  };
  const msStr = firstHeader(headers['retry-after-ms']);
  if (msStr) {
    const val = Number(msStr);
    if (Number.isFinite(val) && val > 0) return Math.round(val);
  }
  const str = firstHeader(headers['retry-after']);
  if (!str) return null;
  if (/^\d+(?:\.\d+)?$/.test(str)) {
    const secs = Number(str);
    return Number.isFinite(secs) && secs > 0 ? Math.round(secs * 1000) : null;
  }
  const atMs = Date.parse(str);
  if (!Number.isNaN(atMs)) {
    const delta = atMs - Date.now();
    return delta > 0 ? Math.round(delta) : null;
  }
  return null;
}

function classifyRelayExceptionName(err: unknown): string {
  if (err instanceof Error) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ECONNRESET') return 'ConnectionResetError';
    if (code === 'ECONNABORTED') return 'ConnectionAbortedError';
    if (code === 'EPIPE') return 'BrokenPipeError';
    if (code === 'ECONNREFUSED') return 'ConnectionRefusedError';
    if (code === 'ETIMEDOUT') return 'TimeoutError';
    if (err.name && err.name !== 'Error') return err.name;
    return code || err.name;
  }
  return 'Error';
}
