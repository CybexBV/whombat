/**
 * A relay data connection after `ready` as a Node `Duplex` of raw bytes: a door stream carries a browser's or a
 * certificate authority's TLS connection, byte for byte, in binary messages of at most `RELAY_MAX_MESSAGE_BYTES` each
 * way. The own-address server takes it as a socket and the ACME socket pipe as a stream. WebSocket has no half-close:
 * the end of writing closes the data connection (the relay then closes the TCP connection), and the relay's close ends
 * reading.
 */
import { Duplex } from 'node:stream';
import { RELAY_MAX_MESSAGE_BYTES } from '@whombat/protocol';
import WebSocket from 'ws';

/** The relay's largest binary message (relay protocol v1), kept here for the relay's own importers. */
export { RELAY_MAX_MESSAGE_BYTES };

/** Writing waits for the socket only while more than this is queued in it. */
const HIGH_WATER_BYTES = 1 << 20;

export class RelayDuplex extends Duplex {
  /** The visitor's address as the door saw it (`incoming.src`): fair sharing only, never trust. */
  readonly remoteAddress: string;
  readonly remotePort = 0;
  readonly localAddress: string;
  readonly localPort = 443;
  /** Read by the TLS layer and the HTTP servers: a door stream is never Nagle-delayed (there is no TCP here). */
  setNoDelay(): this {
    return this;
  }
  setKeepAlive(): this {
    return this;
  }
  setTimeout(ms: number, callback?: () => void): this {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    if (callback) this.once('timeout', callback);
    if (ms > 0) {
      const arm = () => {
        if (this.idle) clearTimeout(this.idle);
        this.idle = setTimeout(() => this.emit('timeout'), ms);
        this.idle.unref?.();
      };
      this.timeoutMs = ms;
      arm();
    } else this.timeoutMs = 0;
    return this;
  }
  private idle: NodeJS.Timeout | null = null;
  private timeoutMs = 0;

  constructor(
    private readonly ws: WebSocket,
    where: { remote: string; local: string },
  ) {
    super({ allowHalfOpen: false });
    this.remoteAddress = where.remote;
    this.localAddress = where.local;
    ws.on('message', (data, isBinary) => {
      if (!isBinary) {
        ws.close(4400, 'text after ready');
        return;
      }
      this.touch();
      const chunk = Buffer.isBuffer(data)
        ? data
        : Array.isArray(data)
          ? Buffer.concat(data)
          : Buffer.from(data as ArrayBuffer);
      if (!this.push(chunk)) ws.pause();
    });
    // What was read still drains; with `allowHalfOpen` off, the end of reading ends writing too.
    ws.on('close', () => this.push(null));
    ws.on('error', (err) => this.destroy(err));
  }

  private touch(): void {
    if (this.timeoutMs > 0 && this.idle) this.idle.refresh();
  }

  override _read(): void {
    this.ws.resume();
  }

  override _write(chunk: Buffer, _encoding: BufferEncoding, callback: (err?: Error | null) => void): void {
    if (this.ws.readyState !== WebSocket.OPEN) {
      callback(new Error('the relay data connection is closed'));
      return;
    }
    this.touch();
    for (let i = 0; i < chunk.length; i += RELAY_MAX_MESSAGE_BYTES) {
      const part = chunk.subarray(i, i + RELAY_MAX_MESSAGE_BYTES);
      const last = i + RELAY_MAX_MESSAGE_BYTES >= chunk.length;
      if (last && this.ws.bufferedAmount + part.length > HIGH_WATER_BYTES) {
        this.ws.send(part, { binary: true }, (err) => callback(err ?? null));
        return;
      }
      this.ws.send(part, { binary: true });
    }
    callback();
  }

  override _writev(
    chunks: Array<{ chunk: Buffer; encoding: BufferEncoding }>,
    callback: (err?: Error | null) => void,
  ): void {
    if (this.ws.readyState !== WebSocket.OPEN) {
      callback(new Error('the relay data connection is closed'));
      return;
    }
    if (chunks.length === 0) {
      callback();
      return;
    }
    if (chunks.length === 1) {
      const only = chunks[0] as { chunk: Buffer; encoding: BufferEncoding };
      this._write(only.chunk, only.encoding, callback);
      return;
    }
    this.touch();
    // Coalesce buffered TLS/HTTP2 chunks into binary frames up to RELAY_MAX_MESSAGE_BYTES so a
    // handshake flight or response doesn't split into many tiny WebSocket messages.
    const frames: Buffer[] = [];
    let batch: Buffer[] = [];
    let batchBytes = 0;
    const flushBatch = () => {
      if (batch.length === 0) return;
      frames.push(batch.length === 1 ? (batch[0] as Buffer) : Buffer.concat(batch, batchBytes));
      batch = [];
      batchBytes = 0;
    };
    for (const item of chunks) {
      const buf = item.chunk;
      if (buf.length === 0) continue;
      if (buf.length >= RELAY_MAX_MESSAGE_BYTES) {
        flushBatch();
        for (let i = 0; i < buf.length; i += RELAY_MAX_MESSAGE_BYTES)
          frames.push(buf.subarray(i, i + RELAY_MAX_MESSAGE_BYTES));
        continue;
      }
      if (batchBytes + buf.length > RELAY_MAX_MESSAGE_BYTES) flushBatch();
      batch.push(buf);
      batchBytes += buf.length;
    }
    flushBatch();
    for (let i = 0; i < frames.length; i += 1) {
      const part = frames[i] as Buffer;
      const last = i === frames.length - 1;
      if (last && this.ws.bufferedAmount + part.length > HIGH_WATER_BYTES) {
        this.ws.send(part, { binary: true }, (err) => callback(err ?? null));
        return;
      }
      this.ws.send(part, { binary: true });
    }
    callback();
  }

  override _final(callback: (err?: Error | null) => void): void {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.close(1000);
    callback();
  }

  override _destroy(err: Error | null, callback: (err?: Error | null) => void): void {
    if (this.idle) clearTimeout(this.idle);
    this.idle = null;
    if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
      this.ws.terminate();
    callback(err);
  }
}

/**
 * Ensures `release` runs at most once when either `stream` or `ws` closes (or immediately if `ws` is already closed).
 * Returns the idempotent releaser so callers can invoke it on synchronous handler errors.
 */
export function bindStreamRelease(ws: WebSocket, release: () => void, stream?: RelayDuplex): () => void {
  let done = false;
  const once = () => {
    if (done) return;
    done = true;
    release();
  };
  stream?.once('close', once);
  if (ws.readyState === WebSocket.CLOSED) once();
  else ws.once('close', once);
  return once;
}
