/** Framing and transport variants for the isolated lab. */
import { createCipheriv, createDecipheriv } from 'node:crypto';
import {
  FRAME_TYPE,
  type Frame,
  FrameError,
  type FrameTypeName,
  MAX_STREAM_ID,
} from '../../../packages/protocol/src/frame.ts';
import {
  FRAME_HEADER_BYTES,
  SESSION_MAX_CONTROL_BYTES,
  SESSION_MAX_DATA_BYTES,
  SESSION_MAX_FRAME_BODY_BYTES,
  SESSION_MAX_STREAM_CREDIT,
} from '../../../packages/protocol/src/limits.ts';
import type { ByteStream } from '../../../packages/secure-channel/src/byte-stream.ts';
import { MAX_MESSAGE_BYTES, type SecureConnection } from '../../../packages/secure-channel/src/channel.ts';
import { ClosedError } from '../../../packages/secure-channel/src/errors.ts';
import { nodeNoiseCrypto } from '../../../packages/secure-channel/src/node/crypto.ts';
import type { SecureByteStreamOptions } from '../../../packages/secure-channel/src/secure-byte-stream.ts';

const names = new Map<number, FrameTypeName>();
for (const [key, code] of Object.entries(FRAME_TYPE)) names.set(code, key as FrameTypeName);

function put(out: Uint8Array, offset: number, n: number) {
  out[offset] = n >>> 24;
  out[offset + 1] = n >>> 16;
  out[offset + 2] = n >>> 8;
  out[offset + 3] = n;
}
function u32(bytes: Uint8Array, offset: number): number {
  return (
    (((bytes[offset] as number) << 24) |
      ((bytes[offset + 1] as number) << 16) |
      ((bytes[offset + 2] as number) << 8) |
      (bytes[offset + 3] as number)) >>>
    0
  );
}
function stream(type: FrameTypeName, id: number) {
  if (!Number.isInteger(id) || id < 0 || id > MAX_STREAM_ID)
    throw new FrameError('bad_stream', `stream id ${id} out of range`);
  if ((type === 'control' || type === 'controlDeflate') !== (id === 0))
    throw new FrameError('bad_stream', `${type} frame on stream ${id}`);
}

function size(type: FrameTypeName, n: number) {
  switch (type) {
    case 'end':
      if (n !== 0) throw new FrameError('bad_payload', 'end: must be empty');
      break;
    case 'credit':
      if (n !== 4) throw new FrameError('bad_payload', 'credit: must be 4 bytes');
      break;
    case 'reset':
      if (n !== 2) throw new FrameError('bad_payload', 'reset: must be 2 bytes');
      break;
    default:
      if (!n) throw new FrameError('bad_payload', `${type}: empty`);
      if (n > (type === 'data' ? SESSION_MAX_DATA_BYTES : SESSION_MAX_CONTROL_BYTES))
        throw new FrameError(
          'frame_too_large',
          type === 'data' ? 'data payload too large' : 'control payload too large',
        );
  }
}
function checkCredit(credit: number) {
  if (!Number.isInteger(credit) || credit < 1 || credit > SESSION_MAX_STREAM_CREDIT)
    throw new FrameError('bad_payload', `credit ${credit} out of range`);
}

export function encodeFrameFast(frame: Frame): Uint8Array {
  stream(frame.type, frame.streamId);
  const payload =
    frame.type === 'control' || frame.type === 'controlDeflate' || frame.type === 'data'
      ? frame.payload
      : undefined;
  const n = payload ? payload.length : frame.type === 'credit' ? 4 : frame.type === 'reset' ? 2 : 0;
  size(frame.type, n);
  const out = new Uint8Array(FRAME_HEADER_BYTES + n);
  put(out, 0, 5 + n);
  out[4] = FRAME_TYPE[frame.type];
  put(out, 5, frame.streamId);
  if (payload) out.set(payload, FRAME_HEADER_BYTES);
  else if (frame.type === 'credit') {
    checkCredit(frame.credit);
    put(out, 9, frame.credit);
  } else if (frame.type === 'reset') {
    if (!Number.isInteger(frame.code) || frame.code < 0 || frame.code > 65535)
      throw new FrameError('bad_payload', `reset code ${frame.code} out of range`);
    out[9] = frame.code >>> 8;
    out[10] = frame.code;
  }
  return out;
}

function readBody(bytes: Uint8Array, start: number, length: number): Frame {
  const code = bytes[start] as number;
  const type = names.get(code);
  if (!type) throw new FrameError('unknown_type', `unknown frame type 0x${code.toString(16)}`);
  const streamId = u32(bytes, start + 1);
  stream(type, streamId);
  const n = length - 5;
  size(type, n);
  const offset = start + 5;
  switch (type) {
    case 'credit': {
      const credit = u32(bytes, offset);
      checkCredit(credit);
      return { type, streamId, credit };
    }
    case 'end':
      return { type, streamId };
    case 'reset':
      return { type, streamId, code: ((bytes[offset] as number) << 8) | (bytes[offset + 1] as number) };
    default: {
      const view = bytes.subarray(offset, offset + n);
      const payload = n <= 1024 && bytes.buffer.byteLength > 2 * n ? new Uint8Array(view) : view;
      if (type === 'data') return { type, streamId, payload };
      return { type, streamId: 0, payload };
    }
  }
}

export class FrameDecoderFast {
  private length = 0;
  private headerFill = 0;
  private body?: Uint8Array;
  private fill = 0;
  private failed = false;
  get pending(): number {
    return this.headerFill + this.fill;
  }

  push(chunk: Uint8Array): Frame[] {
    if (this.failed) throw new FrameError('buffer_overflow', 'decoder failed earlier');
    const frames: Frame[] = [];
    let i = 0;
    try {
      while (i < chunk.length) {
        if (this.headerFill < 4) {
          if (this.headerFill === 0 && chunk.length - i >= 4) {
            this.length = u32(chunk, i);
            this.headerFill = 4;
            i += 4;
          } else {
            while (this.headerFill < 4 && i < chunk.length) {
              this.length = ((this.length << 8) | (chunk[i++] as number)) >>> 0;
              this.headerFill++;
            }
            if (this.headerFill < 4) break;
          }
          if (this.length < 5) throw new FrameError('frame_too_short', `frame length ${this.length}`);
          if (this.length > SESSION_MAX_FRAME_BODY_BYTES)
            throw new FrameError('frame_too_large', `frame length ${this.length}`);
        }
        if (!this.body && chunk.length - i >= this.length) {
          frames.push(readBody(chunk, i, this.length));
          i += this.length;
        } else {
          this.body ??= new Uint8Array(this.length);
          const body = this.body;
          const take = Math.min(chunk.length - i, this.length - this.fill);
          body.set(chunk.subarray(i, i + take), this.fill);
          this.fill += take;
          i += take;
          if (this.fill < this.length) break;
          frames.push(readBody(body, 0, this.length));
          this.body = undefined;
          this.fill = 0;
        }
        this.length = this.headerFill = 0;
      }
    } catch (error) {
      this.failed = true;
      this.body = undefined;
      this.headerFill = this.fill = 0;
      throw error;
    }
    return frames;
  }
}

export const nodeNoiseCryptoFast: typeof nodeNoiseCrypto = {
  ...nodeNoiseCrypto,
  chaCha20Poly1305Encrypt(plaintext, nonce, ad, k) {
    const cipher = createCipheriv('chacha20-poly1305', k, nonce, { authTagLength: 16 });
    if (ad.byteLength) cipher.setAAD(ad, { plaintextLength: plaintext.byteLength });
    const bytes = plaintext instanceof Uint8Array ? plaintext : plaintext.subarray();
    const body = cipher.update(bytes);
    const final = cipher.final();
    const out = new Uint8Array(body.length + final.length + 16);
    out.set(body);
    if (final.length) out.set(final, body.length);
    out.set(cipher.getAuthTag(), out.length - 16);
    return out;
  },
  chaCha20Poly1305Decrypt(ciphertext, nonce, ad, k) {
    const n = ciphertext.byteLength - 16;
    if (n < 0) throw new Error('truncated authentication tag');
    const decipher = createDecipheriv('chacha20-poly1305', k, nonce, { authTagLength: 16 });
    if (ad.byteLength) decipher.setAAD(ad, { plaintextLength: n });
    decipher.setAuthTag(ciphertext.subarray(n));
    const body = decipher.update(ciphertext.subarray(0, n));
    // Keep speculative plaintext private, even if a destination was supplied.
    const final = decipher.final();
    return final.length ? Buffer.concat([body, final]) : body;
  },
};

type Waiter = { resolve: () => void; reject: (reason: unknown) => void };
type Piece = { data: Uint8Array; used: number };

export function secureByteStreamFast(
  connection: SecureConnection,
  options: SecureByteStreamOptions = {},
): ByteStream {
  const high = options.highWaterBytes ?? 1024 * 1024;
  const cap = connection.maxMessageBytes ?? MAX_MESSAGE_BYTES;
  if (!Number.isSafeInteger(cap) || cap < 1) throw new RangeError('invalid maxMessageBytes');
  const drain: Waiter[] = [],
    idle: Waiter[] = [];
  let queue: (Piece | undefined)[] = new Array(8);
  let head = 0,
    count = 0,
    queued = 0;
  let running = false;
  let failure: unknown;
  let closing: Promise<void> | undefined;
  function settle() {
    if (failure !== undefined) {
      for (const w of drain) w.reject(failure);
      for (const w of idle) w.reject(failure);
      drain.length = idle.length = 0;
      return;
    }
    if (queued <= high / 2 && drain.length) {
      for (const w of drain) w.resolve();
      drain.length = 0;
    }
    if (!queued && idle.length) {
      for (const w of idle) w.resolve();
      idle.length = 0;
    }
  }
  function fail(error: unknown) {
    if (failure !== undefined) return;
    failure = error ?? new Error('send failed');
    queue.length = count = queued = 0;
    settle();
    connection.abort(failure instanceof Error ? failure : new Error(String(failure)));
  }
  void connection.closed.then((error) => {
    if (error) fail(error);
  }, fail);

  function tail(): Piece {
    if (count) {
      const last = queue[(head + count - 1) % queue.length];
      if (last && last.used < cap) return last;
    }
    if (count === queue.length) {
      const more: (Piece | undefined)[] = new Array(count * 2);
      for (let i = 0; i < count; i++) more[i] = queue[(head + i) % count];
      queue = more;
      head = 0;
    }
    const next = { data: new Uint8Array(cap), used: 0 };
    queue[(head + count++) % queue.length] = next;
    return next;
  }
  async function pump() {
    try {
      while (count && failure === undefined) {
        const piece = queue[head];
        if (!piece) throw new Error('missing record');
        // Detach before yielding so later writes cannot mutate a record in flight.
        queue[head] = undefined;
        head = (head + 1) % queue.length;
        count--;
        await connection.send(piece.used === cap ? piece.data : piece.data.subarray(0, piece.used));
        if (failure !== undefined) return;
        queued -= piece.used;
        settle();
      }
    } catch (error) {
      fail(error);
    } finally {
      running = false;
    }
  }
  async function close() {
    if (queued) await new Promise<void>((resolve, reject) => idle.push({ resolve, reject }));
    if (failure !== undefined) throw failure;
    await connection.close();
  }
  return {
    read: () => connection.receive(),
    write(chunk) {
      if (failure !== undefined) throw failure;
      if (closing) throw new ClosedError('write after close');
      for (let i = 0; i < chunk.length; ) {
        const piece = tail();
        const n = Math.min(chunk.length - i, cap - piece.used);
        piece.data.set(chunk.subarray(i, i + n), piece.used);
        i += n;
        piece.used += n;
        queued += n;
      }
      if (!running && count) {
        running = true;
        queueMicrotask(() => void pump());
      }
      return queued < high;
    },
    drained() {
      if (failure !== undefined) return Promise.reject(failure);
      if (queued <= high / 2) return Promise.resolve();
      return new Promise<void>((resolve, reject) => drain.push({ resolve, reject }));
    },
    close() {
      if (failure !== undefined) return Promise.reject(failure);
      closing ??= close();
      return closing;
    },
    abort: fail,
  };
}
