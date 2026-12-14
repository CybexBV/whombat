/** Server-only half of the session experiments. */

import { createHash, randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { computeContentEtagWithSize } from '../../../apps/server/src/managed/read-cache.ts';
import { WIRE_COMPRESS_MIN_BYTES } from '../../../apps/server/src/managed/wire-compression.ts';
import { DeflateError, inflateRawLimited } from '../../../packages/protocol/src/deflate.ts';
import {
  SESSION_MAX_CONTROL_BYTES,
  SESSION_MAX_DECOMPRESSED_CONTROL_BYTES,
} from '../../../packages/protocol/src/limits.ts';
import { SessionEncodeError } from '../../../packages/protocol/src/session/codec.ts';
import { ResultMessage } from '../../../packages/protocol/src/session/messages.ts';
import { encodeSessionMessageFast, validateJsonValue } from './protocol-wire-pure.ts';

type Content = { etag: string; bytes: number };
type JsonContent = Content & { json: Buffer };
const header = ResultMessage.omit({ output: true });

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasHook(value: unknown): boolean {
  return value !== null && (typeof value === 'object' || typeof value === 'function') && 'toJSON' in value;
}

function unusual(output: unknown): boolean {
  if (!record(output)) return typeof output === 'symbol' || typeof output === 'function';
  const up = output.uptime;
  return (
    hasHook(output) ||
    hasHook(up) ||
    (record(up) && 'from' in up && !Object.prototype.propertyIsEnumerable.call(output, 'uptime')) ||
    (Object.getPrototypeOf(output) !== Object.prototype &&
      Object.getPrototypeOf(output) !== null &&
      !('generatedAt' in output || 'asOf' in output || 'serverTime' in output))
  );
}

function member(key: string, value: unknown): string | undefined {
  // A hook receives its containing key. JSON.stringify(value) alone would pass it "".
  if (hasHook(value)) {
    const wrapped = JSON.stringify({ [key]: value });
    return wrapped.length === 2 ? undefined : wrapped.slice(1, -1);
  }
  const json = JSON.stringify(value);
  return json === undefined ? undefined : `${JSON.stringify(key)}:${json}`;
}

/** Assemble the two projections together. Each potentially large subtree is serialized once. */
function assemble(output: unknown, retain: boolean): Content & { json?: Buffer } {
  const hash = createHash('sha256');
  let bytes = 0;
  const chunks: Buffer[] = [];
  // The fused variant feeds the very same UTF-8 bytes to the hash and the wire.
  function emit(text: string, stable = true) {
    if (retain) {
      const buf = Buffer.from(text);
      bytes += buf.length;
      chunks.push(buf);
      if (stable) hash.update(buf);
    } else {
      bytes += Buffer.byteLength(text);
      if (stable) hash.update(text);
    }
  }
  function object(obj: Record<string, unknown>, uptime: boolean) {
    let count = 0;
    let stable = 0;
    emit('{');
    for (const key of Object.keys(obj)) {
      const value = obj[key];
      const nested = !uptime && key === 'uptime' && record(value) && 'from' in value;
      const part = nested ? '"uptime":' : member(key, value);
      if (part === undefined) continue;
      const keep = uptime ? key !== 'from' : key !== 'generatedAt' && key !== 'asOf' && key !== 'serverTime';
      // Raw and stable members can have different leading commas.
      if (count++) emit(',', keep && stable > 0);
      emit(part, keep);
      if (keep) stable++;
      if (nested) object(value, true);
    }
    emit('}');
  }
  const up = record(output) ? output.uptime : null;
  if (
    record(output) &&
    ('generatedAt' in output || 'asOf' in output || 'serverTime' in output || (record(up) && 'from' in up))
  ) {
    object(output, false);
  } else {
    emit(JSON.stringify(output ?? null));
  }
  const etag = `r1:${hash.digest('hex').slice(0, 16)}`;
  if (!retain) return { etag, bytes };
  const json = chunks.length === 1 && chunks[0] ? chunks[0] : Buffer.concat(chunks, bytes);
  return { etag, bytes, json };
}

export function computeContentEtagWithSizeFast(output: unknown): Content {
  try {
    if (!unusual(output)) return assemble(output, false);
  } catch {
    return { etag: `r1:${randomBytes(8).toString('hex')}`, bytes: 0 };
  }
  return computeContentEtagWithSize(output);
}

export function computeContentEtagAndJson(output: unknown): JsonContent | null {
  if (!validateJsonValue(output) || unusual(output)) return null;
  const result = assemble(output, true);
  if (!result.json) return null;
  return { etag: result.etag, bytes: result.bytes, json: result.json };
}

export function compressControlPayloadFast(utf8Payload: Uint8Array): Uint8Array | null {
  if (
    utf8Payload.length < WIRE_COMPRESS_MIN_BYTES ||
    utf8Payload.length > SESSION_MAX_DECOMPRESSED_CONTROL_BYTES
  )
    return null;
  const compressed = deflateRawSync(utf8Payload, { level: 1, memLevel: 9 });
  if (compressed.length > SESSION_MAX_CONTROL_BYTES || compressed.length >= utf8Payload.length - 16)
    return null;
  return new Uint8Array(compressed.buffer, compressed.byteOffset, compressed.byteLength);
}

export function rpcResponseE2eUnfused(
  output: unknown,
  baseMsg: ResultMessage,
  maxBytes: number,
): Uint8Array | null {
  const { etag } = computeContentEtagWithSizeFast(output);
  const bytes = encodeSessionMessageFast(
    { ...baseMsg, output: output as ResultMessage['output'], etag },
    maxBytes,
  );
  return compressControlPayloadFast(bytes);
}

export function rpcResponseE2eFused(
  output: unknown,
  baseMsg: ResultMessage,
  maxBytes: number,
): Uint8Array | null {
  if (
    Object.keys(baseMsg).join(',') !== 't,id,kind,output' ||
    !header.safeParse(baseMsg).success ||
    hasHook(baseMsg)
  )
    return rpcResponseE2eUnfused(output, baseMsg, maxBytes);
  const body = computeContentEtagAndJson(output);
  if (!body) return rpcResponseE2eUnfused(output, baseMsg, maxBytes);
  const prefix = Buffer.from(
    '{"t":"result","id":' +
      JSON.stringify(baseMsg.id) +
      ',"kind":' +
      JSON.stringify(baseMsg.kind) +
      ',"output":',
  );
  const suffix = Buffer.from(`,"etag":${JSON.stringify(body.etag)}}`);
  const length = prefix.length + body.bytes + suffix.length;
  if (length > maxBytes)
    throw new SessionEncodeError(`control message of ${length} bytes exceeds ${maxBytes}`);
  return compressControlPayloadFast(Buffer.concat([prefix, body.json, suffix], length));
}

// The protocol module exports only the fixed-slice wrapper. Resolve its own
// streaming implementation in its package scope (the worker runs from repo root).
type StreamingInflater = new (
  emit: (bytes: Uint8Array) => void,
) => { push: (chunk: Uint8Array, final: boolean) => void };
let protocolInflate: StreamingInflater | undefined;
function streamingInflater(): StreamingInflater {
  if (!protocolInflate) {
    const protocol = createRequire(resolve('packages/protocol/package.json'));
    const { Inflate }: { Inflate: StreamingInflater } = protocol('fflate');
    protocolInflate = Inflate;
  }
  return protocolInflate;
}

export function inflateRawLimitedCompetingAdaptive(
  compressed: Uint8Array,
  maxOutputBytes: number,
): Uint8Array {
  if (!compressed.length || !Number.isInteger(maxOutputBytes) || maxOutputBytes < 1)
    return inflateRawLimited(compressed, maxOutputBytes);
  const chunks: Uint8Array[] = [];
  let total = 0;
  const Inflate = streamingInflater();
  const inflater = new Inflate((chunk) => {
    total += chunk.length;
    if (total > maxOutputBytes)
      throw new DeflateError('too_large', `decompressed payload exceeds ${maxOutputBytes} bytes`);
    if (chunk.length) chunks.push(chunk);
  });
  try {
    let pos = 0;
    while (pos < compressed.length) {
      const remaining = maxOutputBytes - total;
      const end = Math.min(compressed.length, pos + Math.max(128, Math.floor(remaining / 1032)));
      inflater.push(compressed.subarray(pos, end), end === compressed.length);
      pos = end;
    }
  } catch (error) {
    if (error instanceof DeflateError) throw error;
    throw new DeflateError('corrupt', error instanceof Error ? error.message : 'corrupt deflate stream');
  }
  if (chunks.length === 1 && chunks[0]) return chunks[0];
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}
