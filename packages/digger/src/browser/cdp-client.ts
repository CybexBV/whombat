/**
 * Zero-dependency Chrome DevTools Protocol (CDP) WebSocket client over Node's `http` and `net`.
 * Connects directly to the pod's loopback DevTools relay without going through `HTTP_PROXY` and
 * cancels in-flight handshakes or RPC commands immediately when an `AbortSignal` fires.
 */
import { randomBytes } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { connect as netConnect, type Socket } from 'node:net';

export const CDP_CONNECT_TIMEOUT_MS = 45_000;

/* Linear-time WebSocket frame buffer ------------------------------------------------------------------------------ */

const EMPTY_BUF = Buffer.alloc(0);

class FrameBuffer {
  #buffer: Buffer = EMPTY_BUF;
  #start = 0;
  #end = 0;
  #owned = false;

  get bytes(): Buffer {
    return this.#buffer.subarray(this.#start, this.#end);
  }

  append(chunk: Buffer): void {
    if (chunk.length === 0) return;
    if (this.#start === this.#end) {
      this.#buffer = chunk;
      this.#start = 0;
      this.#end = chunk.length;
      this.#owned = false;
      return;
    }
    const len = this.#end - this.#start;
    const total = len + chunk.length;
    if (this.#owned && this.#end + chunk.length <= this.#buffer.length) {
      chunk.copy(this.#buffer, this.#end);
      this.#end += chunk.length;
      return;
    }
    if (this.#owned && this.#start >= this.#buffer.length / 2 && total <= this.#buffer.length) {
      this.#buffer.copy(this.#buffer, 0, this.#start, this.#end);
    } else {
      const next = Buffer.allocUnsafe(Math.max(total, (this.#owned ? this.#buffer.length : len) * 2));
      this.#buffer.copy(next, 0, this.#start, this.#end);
      this.#buffer = next;
      this.#owned = true;
    }
    chunk.copy(this.#buffer, len);
    this.#start = 0;
    this.#end = total;
  }

  consume(length: number): void {
    this.#start += length;
    if (this.#start === this.#end) {
      this.#buffer = EMPTY_BUF;
      this.#start = 0;
      this.#end = 0;
      this.#owned = false;
    }
  }
}

function clientFrame(opcode: number, payload: Buffer): Buffer {
  const n = payload.length;
  const head = n < 126 ? Buffer.alloc(2) : n < 65536 ? Buffer.alloc(4) : Buffer.alloc(10);
  head[0] = 0x80 | opcode;
  if (n < 126) {
    head[1] = 0x80 | n;
  } else if (n < 65536) {
    head[1] = 0x80 | 126;
    head.writeUInt16BE(n, 2);
  } else {
    head[1] = 0x80 | 127;
    head.writeBigUInt64BE(BigInt(n), 2);
  }
  const mask = randomBytes(4);
  const body = Buffer.alloc(n);
  for (let i = 0; i < n; i++) {
    body[i] = (payload[i] as number) ^ (mask[i % 4] as number);
  }
  return Buffer.concat([head, mask, body]);
}

/* CDP WebSocket client -------------------------------------------------------------------------------------------- */

export interface CdpEvent {
  readonly method: string;
  readonly params: Record<string, unknown>;
  readonly sessionId?: string;
}

export class CdpCancelledError extends Error {
  constructor(message = 'Cancelled.') {
    super(message);
    this.name = 'CdpCancelledError';
  }
}

interface ParsedCdpEndpoint {
  readonly host: string;
  readonly port: number;
  readonly path: string;
}

function resolveWsEndpoint(
  cdpUrl: string,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<ParsedCdpEndpoint> {
  if (signal.aborted) return Promise.reject(new CdpCancelledError());
  let url: URL;
  try {
    url = new URL(cdpUrl);
  } catch {
    return Promise.reject(new Error('Invalid browser CDP address.'));
  }
  const defaultPort = url.protocol === 'https:' || url.protocol === 'wss:' ? 443 : 80;
  const port = url.port ? Number(url.port) : defaultPort;
  const host = url.hostname.replace(/^\[|\]$/g, '');

  if (url.protocol === 'ws:' || url.protocol === 'wss:') {
    return Promise.resolve({ host, port, path: `${url.pathname}${url.search}` || '/' });
  }
  if (url.protocol !== 'http:') {
    return Promise.reject(new Error(`Unsupported browser CDP protocol: ${url.protocol}`));
  }

  return new Promise<ParsedCdpEndpoint>((resolve, reject) => {
    let done = false;
    const finish = (err: Error | null, result?: ParsedCdpEndpoint) => {
      if (done) return;
      done = true;
      signal.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(result as ParsedCdpEndpoint);
    };
    const req = httpRequest(
      {
        host,
        port,
        path: '/json/version',
        method: 'GET',
        headers: { Host: url.host },
        timeout: timeoutMs,
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          body += chunk;
        });
        res.on('end', () => {
          if (res.statusCode !== 200) {
            finish(new Error(body.trim().slice(0, 300) || `Browser answered ${res.statusCode}`));
            return;
          }
          try {
            const parsed = JSON.parse(body) as { webSocketDebuggerUrl?: unknown };
            const wsRaw = typeof parsed.webSocketDebuggerUrl === 'string' ? parsed.webSocketDebuggerUrl : '';
            const wsUrl = new URL(wsRaw);
            const wsPath = `${wsUrl.pathname}${wsUrl.search}`;
            if (!/^\/devtools\/(browser|page)\/[\w.-]+/.test(wsPath)) {
              throw new Error('Browser gave an invalid DevTools WebSocket path.');
            }
            finish(null, { host, port, path: wsPath });
          } catch (err) {
            finish(err instanceof Error ? err : new Error(String(err)));
          }
        });
      },
    );
    const onAbort = () => {
      req.destroy();
      finish(new CdpCancelledError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    req.on('timeout', () => {
      req.destroy();
      finish(new Error('The browser didn’t answer in time.'));
    });
    req.on('error', (err) => finish(err));
    req.end();
  });
}

export class CdpClient {
  readonly #socket: Socket;
  readonly #buf = new FrameBuffer();
  #fragments: Buffer[] = [];
  #nextId = 0;
  readonly #pending = new Map<number, { resolve: (value: unknown) => void; reject: (err: Error) => void }>();
  readonly #listeners = new Set<(event: CdpEvent) => void>();
  #closed: Error | null = null;

  private constructor(socket: Socket) {
    this.#socket = socket;
  }

  get closed(): boolean {
    return this.#closed !== null;
  }

  /** Connects to Chromium's browser-level DevTools WebSocket at `cdpUrl`. */
  static async open(
    cdpUrl: string,
    signal: AbortSignal,
    timeoutMs = CDP_CONNECT_TIMEOUT_MS,
  ): Promise<CdpClient> {
    const endpoint = await resolveWsEndpoint(cdpUrl, signal, timeoutMs);
    if (signal.aborted) throw new CdpCancelledError();

    const socket = netConnect({ host: endpoint.host, port: endpoint.port });
    const client = new CdpClient(socket);
    const hostHeader = endpoint.host.includes(':')
      ? `[${endpoint.host}]:${endpoint.port}`
      : `${endpoint.host}:${endpoint.port}`;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let head = Buffer.alloc(0);

      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        socket.off('data', onData);
        socket.off('error', onError);
        socket.off('close', onClose);
      };

      const fail = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        socket.destroy();
        reject(err);
      };

      const onAbort = () => fail(new CdpCancelledError());
      const onError = (err: Error) => fail(err);
      const onClose = () => fail(new Error('The browser connection closed.'));

      const onData = (chunk: Buffer) => {
        head = Buffer.concat([head, chunk]);
        const end = head.indexOf('\r\n\r\n');
        if (end < 0) return;
        const headerText = head.subarray(0, end).toString('latin1');
        if (!/^HTTP\/1\.1 101 /i.test(headerText)) {
          fail(new Error('The browser refused the DevTools WebSocket upgrade.'));
          return;
        }
        settled = true;
        cleanup();
        socket.on('data', (c: Buffer) => client.#push(c));
        client.#push(head.subarray(end + 4));
        resolve();
      };

      const timer = setTimeout(() => fail(new Error('The browser didn’t answer in time.')), timeoutMs);
      timer.unref?.();

      signal.addEventListener('abort', onAbort, { once: true });
      socket.on('data', onData);
      socket.once('error', onError);
      socket.once('close', onClose);
      socket.write(
        `GET ${endpoint.path} HTTP/1.1\r\n` +
          `Host: ${hostHeader}\r\n` +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\n` +
          'Sec-WebSocket-Version: 13\r\n\r\n',
      );
    });

    socket.on('close', () => client.#end(new Error('The browser connection closed.')));
    socket.on('error', (err) => client.#end(err));
    return client;
  }

  /** Sends one CDP JSON-RPC command with optional session id, timeout, and AbortSignal. */
  send<T = Record<string, unknown>>(
    method: string,
    params: Record<string, unknown> = {},
    sessionId?: string,
    options: { signal?: AbortSignal; timeoutMs?: number } = {},
  ): Promise<T> {
    if (options.signal?.aborted) return Promise.reject(new CdpCancelledError());
    if (this.#closed) return Promise.reject(this.#closed);
    const id = ++this.#nextId;

    return new Promise<T>((resolve, reject) => {
      let timer: NodeJS.Timeout | null = null;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        timer = null;
        options.signal?.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        if (this.#pending.delete(id)) {
          cleanup();
          reject(new CdpCancelledError());
        }
      };
      if (options.signal) {
        options.signal.addEventListener('abort', onAbort, { once: true });
      }
      if (options.timeoutMs !== undefined && options.timeoutMs > 0) {
        timer = setTimeout(() => {
          if (this.#pending.delete(id)) {
            cleanup();
            reject(new Error(`Browser command ${method} timed out.`));
          }
        }, options.timeoutMs);
        timer.unref?.();
      }
      this.#pending.set(id, {
        resolve: (value) => {
          cleanup();
          resolve(value as T);
        },
        reject: (err) => {
          cleanup();
          reject(err);
        },
      });
      const payload = JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) });
      this.#socket.write(clientFrame(0x1, Buffer.from(payload, 'utf8')));
    });
  }

  on(listener: (event: CdpEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  close(): void {
    this.#end(new Error('Browser session closed.'));
    if (!this.#socket.destroyed) this.#socket.destroy();
  }

  #end(err: Error): void {
    if (this.#closed) return;
    this.#closed = err;
    for (const pending of this.#pending.values()) pending.reject(err);
    this.#pending.clear();
  }

  #push(chunk: Buffer): void {
    this.#buf.append(chunk);
    for (;;) {
      const b = this.#buf.bytes;
      if (b.length < 2) return;
      const fin = ((b[0] as number) & 0x80) !== 0;
      const opcode = (b[0] as number) & 0x0f;
      let len = (b[1] as number) & 0x7f;
      let at = 2;
      if (len === 126) {
        if (b.length < 4) return;
        len = b.readUInt16BE(2);
        at = 4;
      } else if (len === 127) {
        if (b.length < 10) return;
        len = Number(b.readBigUInt64BE(2));
        at = 10;
      }
      if (b.length < at + len) return;
      const payload = b.subarray(at, at + len);
      this.#buf.consume(at + len);
      if (opcode === 0x9) {
        if (!this.#socket.destroyed) this.#socket.write(clientFrame(0xa, Buffer.from(payload)));
      } else if (opcode === 0x8) {
        this.close();
        return;
      } else if (opcode === 0x1 || opcode === 0x0) {
        this.#fragments.push(Buffer.from(payload));
        if (fin) {
          const text = Buffer.concat(this.#fragments).toString('utf8');
          this.#fragments = [];
          this.#onMessage(text);
        }
      }
    }
  }

  #onMessage(text: string): void {
    let msg: {
      id?: unknown;
      result?: unknown;
      error?: { message?: unknown };
      method?: unknown;
      params?: unknown;
      sessionId?: unknown;
    };
    try {
      msg = JSON.parse(text) as typeof msg;
    } catch {
      return;
    }
    if (typeof msg.id === 'number') {
      const pending = this.#pending.get(msg.id);
      if (!pending) return;
      this.#pending.delete(msg.id);
      if (msg.error) {
        const errMsg = typeof msg.error.message === 'string' ? msg.error.message : 'CDP error';
        pending.reject(new Error(errMsg));
      } else {
        pending.resolve(msg.result ?? {});
      }
    } else if (typeof msg.method === 'string') {
      const event: CdpEvent = {
        method: msg.method,
        params: msg.params && typeof msg.params === 'object' ? (msg.params as Record<string, unknown>) : {},
        ...(typeof msg.sessionId === 'string' ? { sessionId: msg.sessionId } : {}),
      };
      for (const listener of [...this.#listeners]) listener(event);
    }
  }
}
