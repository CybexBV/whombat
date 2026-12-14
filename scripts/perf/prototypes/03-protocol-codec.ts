import { Inflate } from 'fflate';
import { z } from 'zod';
import type { JsonValue } from '../../../packages/core/src/domain/common.ts';
import { utf8Decode, utf8Encode } from '../../../packages/protocol/src/bytes.ts';
import { DeflateError } from '../../../packages/protocol/src/deflate.ts';
import { SESSION_MAX_CONTROL_BYTES } from '../../../packages/protocol/src/limits.ts';
import {
  type DecodeResult,
  decodeApplianceMessage,
  decodeClientMessage,
  encodeSessionMessage,
  SessionEncodeError,
} from '../../../packages/protocol/src/session/codec.ts';
import {
  type ApplianceMessage,
  type ClientMessage,
  ErrorMessage,
  Outcome,
  RequestMessage,
  ResultMessage,
  type SessionMessage,
  StreamDone,
} from '../../../packages/protocol/src/session/messages.ts';

// Some mobile implementations ignore decoder options. Probe both behaviours.
function decoder() {
  try {
    const d = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    if (d.decode(Uint8Array.of(239, 187, 191)) !== '\ufeff') return;
    try {
      d.decode(Uint8Array.of(255));
    } catch {
      return d;
    }
  } catch {
    /* No native decoder. */
  }
}
const native = decoder();
export function fastUtf8(bytes: Uint8Array) {
  try {
    if (native) return native.decode(bytes);
  } catch {
    /* Recover the precise offset. */
  }
  return utf8Decode(bytes);
}

function json(x: unknown, strip: boolean): boolean {
  if (x === null || typeof x === 'string' || typeof x === 'boolean') return true;
  if (typeof x === 'number') return Number.isFinite(x);
  if (typeof x !== 'object') return false;
  if (Array.isArray(x)) {
    for (let i = 0; i < x.length; i++) if (!json(x[i], strip)) return false;
    return true;
  }
  const proto = Object.getPrototypeOf(x);
  if (proto !== null && proto !== Object.prototype) return false;
  const obj = x as Record<string, unknown>;
  // The encoder can receive JavaScript objects with non-JSON symbol keys.
  // JSON.parse cannot produce one, so decoding needs no symbol scan.
  if (
    !strip &&
    Object.getOwnPropertySymbols(obj).some((k) => Object.prototype.propertyIsEnumerable.call(obj, k))
  )
    return false;
  for (const k of Object.keys(obj)) {
    if (k === '__proto__') {
      if (strip) delete obj[k];
      continue;
    }
    if (!json(obj[k], strip)) return false;
  }
  return true;
}

// Keep the protocol schemas for all fields except the recursive JSON union.
// Only an object we just parsed is ours to modify.
function schemas(strip: boolean) {
  const value = z.custom<JsonValue>((x) => json(x, strip));
  return {
    request: RequestMessage.extend({ input: value }),
    result: ResultMessage.extend({ output: value }),
    error: ErrorMessage.extend({ details: value.optional() }),
    outcome: Outcome.extend({ result: Outcome.shape.result.unwrap().extend({ output: value }).optional() }),
    stream_done: StreamDone.extend({ output: value.optional() }),
  };
}
const encode = schemas(false),
  decode = schemas(true);
function selected(t: unknown, table: typeof encode) {
  if (typeof t === 'string' && Object.hasOwn(table, t)) return table[t as keyof typeof table];
}

export function fastEncode(message: SessionMessage, max = SESSION_MAX_CONTROL_BYTES) {
  if (!selected(message.t, encode)?.safeParse(message).success) return encodeSessionMessage(message, max);
  const bytes = utf8Encode(JSON.stringify(message));
  if (bytes.length > max)
    throw new SessionEncodeError(`control message of ${bytes.length} bytes exceeds ${max}`);
  return bytes;
}
function read<T extends SessionMessage>(
  bytes: Uint8Array,
  max: number,
  client: boolean,
  stock: (bytes: Uint8Array, max: number) => DecodeResult<T>,
): DecodeResult<T> {
  if (bytes.length > max) return stock(bytes, max);
  let raw: unknown;
  try {
    raw = JSON.parse(fastUtf8(bytes));
  } catch {
    return { ok: false, kind: 'invalid', error: 'not UTF-8 JSON' };
  }
  if (raw && typeof raw === 'object' && 't' in raw && client === (raw.t === 'request')) {
    const result = selected(raw.t, decode)?.safeParse(raw);
    if (result?.success) return { ok: true, message: result.data as T };
  }
  // Delegate uncommon messages and errors to retain the protocol diagnostics.
  return stock(bytes, max);
}
export const fastClient = (b: Uint8Array, m = SESSION_MAX_CONTROL_BYTES) =>
  read<ClientMessage>(b, m, true, decodeClientMessage);
export const fastAppliance = (b: Uint8Array, m = SESSION_MAX_CONTROL_BYTES) =>
  read<ApplianceMessage>(b, m, false, decodeApplianceMessage);

function bounds(buf: Uint8Array, max: number) {
  if (!buf.length) throw new DeflateError('corrupt', 'empty deflate payload');
  if (!Number.isInteger(max) || max < 1) throw new DeflateError('too_large', 'invalid output limit');
}

export function adaptiveInflate(buf: Uint8Array, max: number): Uint8Array {
  bounds(buf, max);
  const chunks: Uint8Array[] = [];
  let total = 0;
  const decoder = new Inflate((chunk) => {
    total += chunk.length;
    if (total > max) throw new DeflateError('too_large', 'inflated data exceeds limit');
    if (chunk.length) chunks.push(chunk);
  });
  try {
    for (let offset = 0; offset < buf.length; ) {
      const slice = Math.min(4096, Math.max(128, Math.floor((max - total) / 1032)));
      const end = Math.min(offset + slice, buf.length);
      decoder.push(buf.subarray(offset, end), end === buf.length);
      offset = end;
    }
  } catch (err) {
    if (err instanceof DeflateError) throw err;
    throw new DeflateError('corrupt', String(err));
  }
  if (chunks.length === 1) return chunks[0] as Uint8Array;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

// Inject zlib to leave the portable candidate free of Node dependencies.
export function nodeInflater(
  inflate: (data: Uint8Array, options: { maxOutputLength: number }) => Uint8Array,
) {
  return (buf: Uint8Array, max: number) => {
    bounds(buf, max);
    try {
      return inflate(buf, { maxOutputLength: max });
    } catch (e) {
      if ((e as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE')
        throw new DeflateError('too_large', 'inflated data exceeds limit');
      throw new DeflateError('corrupt', String(e));
    }
  };
}
