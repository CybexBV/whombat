/**
 * TLS termination for own-address `web` door streams (`RelayDuplex` or any raw TLS `Duplex`):
 *
 * - Peeks the TLS ClientHello record before creating `TLSSocket` so each served host gets its own rotating TLS
 *   session-ticket keys (forward secrecy + per-host isolation) and resumed TLS 1.2/1.3 sessions preserve the arrived
 *   host even when OpenSSL skips `SNICallback`.
 * - Enforces handshake deadlines, per-address socket budgets (`DirectGuard`), and live host checks (`door.hosts()`).
 * - Hands verified `TLSSocket`s (carrying `remoteAddress = src` and `localAddress = arrived`) to the box's HTTP/2 or
 *   HTTPS server.
 */
import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { createSecureContext, type SecureContext, TLSSocket } from 'node:tls';
import type { DirectGuard } from './limits';

/** The own address's side of a listener made for the relay's door. */
export interface DirectDoor {
  /**
   * The hosts a browser can open now (`<name>.whombat.app`): the box's current host and, for a while after a rename or
   * a move, the one it is leaving; each only while its certificate is served. Empty: every TLS handshake fails.
   */
  hosts(): readonly string[];
  /** The certificate for one of those hosts, or null while none is served. */
  context(host: string): SecureContext | null;
  /** Answers some paths before the page (the well-known files); true when it answered. */
  routes?(req: IncomingMessage, res: ServerResponse, path: string): boolean;
  /** The page's Content-Security-Policy as a header, in place of the listener's own. */
  policy: string;
  /**
   * Whether the owner closed this address (absent: open). Closed, the door still ends TLS for its hosts so plain HTTP
   * requests get a temporary redirect to `redirectTo` (default `CLOSED_DOOR_REDIRECT_URL`), while `/v1/direct` and
   * WebSocket upgrades are refused. Open streams are unaffected.
   */
  closed?(): boolean;
  /** Where a closed address redirects browsers (default `CLOSED_DOOR_REDIRECT_URL`). */
  redirectTo?: string;
}

/** The own address's HTTP/2 limits. */
export const DOOR_HTTP2 = {
  maxConcurrentStreams: 100,
  maxHeaderListSize: 16 * 1024,
  /** Megabytes per session (Node's unit). */
  maxSessionMemory: 10,
  /** A TLS handshake and then the request's headers each within this. */
  handshakeTimeoutMs: 10_000,
  idleMs: 5 * 60_000,
} as const;

/** Maximum TLS plaintext record length peeked for ClientHello SNI before handing straight to TLSSocket. */
const MAX_CLIENT_HELLO_RECORD = 16_384;
/** How often the own-address door rotates its TLS session ticket keys (keeps forward secrecy bounded). */
export const DOOR_TICKET_KEY_ROTATE_MS = 12 * 3_600_000;

/**
 * Extracts the normalized SNI hostname from a complete TLS ClientHello record, or null if absent, malformed or split
 * across multiple TLS records. Used only to select the host's own session-ticket context; TLS verification still runs
 * inside OpenSSL.
 */
export function parseClientHelloSni(buf: Buffer): string | null {
  if (buf.length < 5 || buf[0] !== 0x16) return null;
  const recLen = buf.readUInt16BE(3);
  if (recLen === 0 || recLen > MAX_CLIENT_HELLO_RECORD || buf.length < 5 + recLen) return null;
  let off = 5;
  const end = 5 + recLen;
  if (off + 4 > end || buf[off] !== 0x01) return null;
  const hsLen = ((buf[off + 1] ?? 0) << 16) | ((buf[off + 2] ?? 0) << 8) | (buf[off + 3] ?? 0);
  off += 4;
  const hsEnd = Math.min(end, off + hsLen);
  if (off + 34 > hsEnd) return null;
  off += 34;
  if (off + 1 > hsEnd) return null;
  off += 1 + (buf[off] ?? 0);
  if (off + 2 > hsEnd) return null;
  off += 2 + buf.readUInt16BE(off);
  if (off + 1 > hsEnd) return null;
  off += 1 + (buf[off] ?? 0);
  if (off + 2 > hsEnd) return null;
  const extLen = buf.readUInt16BE(off);
  off += 2;
  const extEnd = Math.min(hsEnd, off + extLen);
  while (off + 4 <= extEnd) {
    const type = buf.readUInt16BE(off);
    const len = buf.readUInt16BE(off + 2);
    off += 4;
    if (off + len > extEnd) return null;
    if (type === 0x0000) {
      if (len < 2) return null;
      const listLen = buf.readUInt16BE(off);
      let p = off + 2;
      const listEnd = Math.min(off + len, p + listLen);
      while (p + 3 <= listEnd) {
        const nameType = buf[p] ?? -1;
        const nameLen = buf.readUInt16BE(p + 1);
        p += 3;
        if (p + nameLen > listEnd) return null;
        if (nameType === 0 && nameLen > 0) {
          for (let i = p; i < p + nameLen; i += 1) {
            const b = buf[i] ?? 0;
            if (b < 0x21 || b > 0x7e) return null;
          }
          return (
            buf
              .subarray(p, p + nameLen)
              .toString('latin1')
              .toLowerCase()
              .replace(/\.$/, '') || null
          );
        }
        p += nameLen;
      }
      return null;
    }
    off += len;
  }
  return null;
}

export interface DoorTlsTerminatorOptions {
  door: Pick<DirectDoor, 'hosts' | 'context'>;
  guard: DirectGuard | (() => DirectGuard);
  /** The HTTP/2 or HTTPS server passed to `TLSSocket` (optional when not terminating into a Node server). */
  server?: object;
  /** Called once TLS completes for a served host; e.g. `(tls) => h2.emit('secureConnection', tls)`. */
  onSecureConnection(tls: TLSSocket, arrivedHost: string, src: string): void;
  /** ALPN protocols advertised during TLS handshake (default: `['h2', 'http/1.1']`). */
  alpnProtocols?: readonly string[];
  handshakeTimeoutMs?: number;
  ticketKeyRotateMs?: number;
}

export class DoorTlsTerminator {
  /** Per-host base SecureContexts (each with its own ticket keys), cleared on rotation or host/cert changes. */
  private readonly baseContexts = new Map<string, { ctx: SecureContext; certCtx: SecureContext }>();
  private ticketTimer: NodeJS.Timeout | null = null;
  private readonly peeks = new Set<Duplex>();
  private readonly sockets = new Set<TLSSocket>();

  constructor(private readonly options: DoorTlsTerminatorOptions) {
    const rotateMs = options.ticketKeyRotateMs ?? DOOR_TICKET_KEY_ROTATE_MS;
    if (rotateMs > 0) {
      this.ticketTimer = setInterval(() => {
        this.baseContexts.clear();
      }, rotateMs);
      this.ticketTimer.unref?.();
    }
  }

  /** Per-host session-ticket context: isolated per served host and refreshed if its certificate changes or leaves. */
  private baseContextFor(host: string): SecureContext | null {
    const hosts = this.options.door.hosts();
    for (const key of this.baseContexts.keys()) {
      if (!hosts.includes(key)) this.baseContexts.delete(key);
    }
    if (!hosts.includes(host)) return null;
    const certCtx = this.options.door.context(host);
    if (!certCtx) {
      this.baseContexts.delete(host);
      return null;
    }
    const existing = this.baseContexts.get(host);
    if (existing && existing.certCtx === certCtx) return existing.ctx;
    const ctx = createSecureContext({ minVersion: 'TLSv1.2', ticketKeys: randomBytes(48) });
    this.baseContexts.set(host, { ctx, certCtx });
    return ctx;
  }

  /**
   * Accepts one raw TLS `web` door stream from visitor address `src`, terminates TLS with the certificate of the host
   * named in SNI (or resumed via its isolated ticket context), and hands the `TLSSocket` to `onSecureConnection`.
   */
  accept(stream: Duplex, src: string): void {
    const { door } = this.options;
    const guard = typeof this.options.guard === 'function' ? this.options.guard() : this.options.guard;
    if (!door.hosts().length || !guard.openSocket(src)) {
      stream.destroy();
      return;
    }
    const timeoutMs = this.options.handshakeTimeoutMs ?? DOOR_HTTP2.handshakeTimeoutMs;
    const deadline = Date.now() + timeoutMs;
    let open = true;
    const closed = () => {
      if (!open) return;
      open = false;
      this.peeks.delete(stream);
      guard.closeSocket(src);
    };
    let handshake: NodeJS.Timeout | null = setTimeout(() => stream.destroy(), timeoutMs);
    handshake.unref?.();
    const clearHandshake = () => {
      if (handshake) clearTimeout(handshake);
      handshake = null;
    };

    const startTls = (peeked: string | null) => {
      this.peeks.delete(stream);
      if (!open || stream.destroyed) {
        stream.on('error', () => {});
        clearHandshake();
        closed();
        return;
      }
      const baseCtx = peeked ? this.baseContextFor(peeked) : null;
      let arrived: string | undefined;
      const tls = new TLSSocket(stream, {
        isServer: true,
        ...(this.options.server ? { server: this.options.server as never } : {}),
        ...(baseCtx ? { secureContext: baseCtx } : {}),
        minVersion: 'TLSv1.2',
        ALPNProtocols: [...(this.options.alpnProtocols ?? ['h2', 'http/1.1'])],
        SNICallback: (name, cb) => {
          const host = name.toLowerCase().replace(/\.$/, '');
          const context =
            (!baseCtx || host === peeked) && door.hosts().includes(host) ? door.context(host) : null;
          if (!context) {
            cb(new Error('no certificate for that name'));
            return;
          }
          arrived = host;
          cb(null, context);
        },
      } as ConstructorParameters<typeof TLSSocket>[1]);
      Object.defineProperty(tls, 'remoteAddress', { value: src });
      Object.defineProperty(tls, 'localAddress', { get: () => arrived });
      const closeTls = () => {
        clearHandshake();
        this.sockets.delete(tls);
        closed();
      };
      this.sockets.add(tls);
      tls.once('close', closeTls);
      stream.once('close', () => tls.destroy());
      tls.on('error', () => tls.destroy());
      clearHandshake();
      handshake = setTimeout(() => tls.destroy(), Math.max(1, deadline - Date.now()));
      handshake.unref?.();
      tls.once('secure', () => {
        clearHandshake();
        if (tls.destroyed) return;
        // On TLS session resumption OpenSSL skips SNICallback; restore the host from the peeked ClientHello SNI
        // (verified against the per-host ticket context and, on TLS 1.3, against `tls.servername`) and re-check that
        // the host is still served before handing the socket on.
        if (!arrived && tls.isSessionReused() && baseCtx && peeked) {
          const sni =
            typeof tls.servername === 'string' && tls.servername.length > 0
              ? tls.servername.toLowerCase().replace(/\.$/, '')
              : null;
          if (sni && sni !== peeked) {
            tls.destroy();
            return;
          }
          arrived = peeked;
        }
        if (!arrived || !door.hosts().includes(arrived)) {
          tls.destroy();
          return;
        }
        // What Node's TLS server does before it hands a socket on: the HTTP/2 session waits for this flag to clear.
        (tls as unknown as { _releaseControl?: () => boolean })._releaseControl?.();
        (tls as unknown as { secureConnecting: boolean }).secureConnecting = false;
        this.options.onSecureConnection(tls, arrived, src);
      });
    };

    // Peek the ClientHello record before creating TLSSocket so each served host keeps isolated ticket keys and
    // resumed connections (TLS 1.3 and TLS 1.2) preserve `arrived`.
    const chunks: Buffer[] = [];
    let total = 0;
    let expectedLen = 0;
    let handedOff = false;
    const finishPeek = (peeked: string | null, assembled?: Buffer) => {
      if (handedOff) return;
      handedOff = true;
      stream.off('data', onData);
      stream.off('end', onEnd);
      stream.off('error', onError);
      stream.off('close', onClose);
      stream.pause();
      if (total > 0)
        stream.unshift(
          assembled ?? (chunks.length === 1 ? (chunks[0] as Buffer) : Buffer.concat(chunks, total)),
        );
      startTls(peeked);
    };
    const onData = (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (buf.length === 0) return;
      chunks.push(buf);
      total += buf.length;
      if ((chunks[0] as Buffer)[0] !== 0x16) {
        finishPeek(null);
        return;
      }
      if (total < 5) return;
      if (expectedLen === 0) {
        let recLen: number;
        if ((chunks[0] as Buffer).length >= 5) {
          recLen = (chunks[0] as Buffer).readUInt16BE(3);
        } else {
          const header = Buffer.allocUnsafe(5);
          let copied = 0;
          for (const part of chunks) {
            const take = Math.min(5 - copied, part.length);
            part.copy(header, copied, 0, take);
            copied += take;
            if (copied === 5) break;
          }
          recLen = header.readUInt16BE(3);
        }
        if (recLen === 0 || recLen > MAX_CLIENT_HELLO_RECORD) {
          finishPeek(null);
          return;
        }
        expectedLen = 5 + recLen;
      }
      if (total < expectedLen) return;
      const full = chunks.length === 1 ? (chunks[0] as Buffer) : Buffer.concat(chunks, total);
      finishPeek(parseClientHelloSni(full), full);
    };
    const onEnd = () => {
      clearHandshake();
      stream.destroy();
      closed();
    };
    const onError = () => {
      clearHandshake();
      stream.destroy();
      closed();
    };
    const onClose = () => {
      clearHandshake();
      closed();
    };
    this.peeks.add(stream);
    stream.on('data', onData);
    stream.once('end', onEnd);
    stream.once('error', onError);
    stream.once('close', onClose);
  }

  /** Tears down every in-flight peek, open TLS socket, and the ticket-key rotation timer. */
  close(): void {
    if (this.ticketTimer) clearInterval(this.ticketTimer);
    this.ticketTimer = null;
    this.baseContexts.clear();
    for (const stream of this.peeks) stream.destroy();
    this.peeks.clear();
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
  }
}
