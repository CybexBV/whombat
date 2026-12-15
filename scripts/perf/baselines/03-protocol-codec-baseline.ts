/**
 * Frozen pre-optimization baseline for Path 03 (protocol codecs and bounded wire inflation).
 *
 * Mirrors `packages/protocol/src/bytes.ts`, `packages/protocol/src/deflate.ts`, and
 * `packages/protocol/src/session/codec.ts` immediately before integrating the Path 03 speedups
 * so before/after benchmarks and equivalence suites compare directly against the prior production code.
 */
import { Inflate } from 'fflate';
import { decodeUtf8 } from '../../../packages/core/src/text/utf8.ts';
import { Utf8Error } from '../../../packages/protocol/src/bytes.ts';
import { DeflateError } from '../../../packages/protocol/src/deflate.ts';
import { SESSION_MAX_CONTROL_BYTES } from '../../../packages/protocol/src/limits.ts';
import { type DecodeResult, SessionEncodeError } from '../../../packages/protocol/src/session/codec.ts';
import {
  APPLIANCE_MESSAGE_TYPES,
  ApplianceMessage,
  CLIENT_MESSAGE_TYPES,
  ClientMessage,
  type SessionMessage,
} from '../../../packages/protocol/src/session/messages.ts';

export function utf8EncodeBaseline(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export function utf8DecodeBaseline(bytes: Uint8Array): string {
  const text = decodeUtf8(bytes);
  if (typeof text !== 'string') throw new Utf8Error(text.offset);
  return text;
}

const BASELINE_INFLATE_INPUT_SLICE_BYTES = 128;

export function inflateRawLimitedBaseline(compressed: Uint8Array, maxOutputBytes: number): Uint8Array {
  if (compressed.length === 0) throw new DeflateError('corrupt', 'empty deflate payload');
  if (!Number.isInteger(maxOutputBytes) || maxOutputBytes < 1)
    throw new DeflateError('too_large', 'invalid output limit');

  const chunks: Uint8Array[] = [];
  let total = 0;
  let overflow = false;

  const inflater = new Inflate((chunk) => {
    total += chunk.length;
    if (total > maxOutputBytes) {
      overflow = true;
      throw new DeflateError('too_large', `decompressed payload exceeds ${maxOutputBytes} bytes`);
    }
    if (chunk.length > 0) chunks.push(chunk);
  });

  try {
    for (let offset = 0; offset < compressed.length; offset += BASELINE_INFLATE_INPUT_SLICE_BYTES) {
      const end = Math.min(offset + BASELINE_INFLATE_INPUT_SLICE_BYTES, compressed.length);
      inflater.push(compressed.subarray(offset, end), end === compressed.length);
    }
  } catch (err) {
    if (err instanceof DeflateError) throw err;
    if (overflow) throw new DeflateError('too_large', `decompressed payload exceeds ${maxOutputBytes} bytes`);
    throw new DeflateError('corrupt', err instanceof Error ? err.message : 'corrupt deflate stream');
  }

  if (chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1) return chunks[0] as Uint8Array;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}

export function encodeSessionMessageBaseline(
  message: SessionMessage,
  maxBytes: number = SESSION_MAX_CONTROL_BYTES,
): Uint8Array {
  const asClient = CLIENT_MESSAGE_TYPES.has(message.t) ? ClientMessage.safeParse(message) : null;
  const asAppliance =
    asClient?.success || !APPLIANCE_MESSAGE_TYPES.has(message.t) ? null : ApplianceMessage.safeParse(message);
  if (!asClient?.success && !asAppliance?.success) {
    const issue = (asAppliance ?? asClient)?.error?.issues[0];
    throw new SessionEncodeError(
      `invalid ${message.t}: ${issue ? `${issue.path.join('.')} ${issue.message}` : 'unknown type'}`,
    );
  }
  const bytes = utf8EncodeBaseline(JSON.stringify(message));
  if (bytes.length > maxBytes)
    throw new SessionEncodeError(`control message of ${bytes.length} bytes exceeds ${maxBytes}`);
  return bytes;
}

function decodeWithBaseline<T>(
  payload: Uint8Array,
  known: ReadonlySet<string>,
  parse: (
    raw: unknown,
  ) => { success: true; data: T } | { success: false; error: { issues: { message: string }[] } },
  maxBytes: number = SESSION_MAX_CONTROL_BYTES,
): DecodeResult<T> {
  if (payload.length > maxBytes) return { ok: false, kind: 'invalid', error: 'too large' };
  let raw: unknown;
  try {
    raw = JSON.parse(utf8DecodeBaseline(payload));
  } catch {
    return { ok: false, kind: 'invalid', error: 'not UTF-8 JSON' };
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw))
    return { ok: false, kind: 'invalid', error: 'not an object' };
  const t = (raw as { t?: unknown }).t;
  if (typeof t !== 'string' || !/^[a-z_]{1,32}$/.test(t))
    return { ok: false, kind: 'invalid', error: 'bad t' };
  if (!known.has(t)) return { ok: false, kind: 'unknown_type', t };
  const parsed = parse(raw);
  if (!parsed.success)
    return { ok: false, kind: 'invalid', error: `${t}: ${parsed.error.issues[0]?.message}` };
  return { ok: true, message: parsed.data };
}

export function decodeClientMessageBaseline(
  payload: Uint8Array,
  maxBytes: number = SESSION_MAX_CONTROL_BYTES,
): DecodeResult<ClientMessage> {
  return decodeWithBaseline(payload, CLIENT_MESSAGE_TYPES, (raw) => ClientMessage.safeParse(raw), maxBytes);
}

export function decodeApplianceMessageBaseline(
  payload: Uint8Array,
  maxBytes: number = SESSION_MAX_CONTROL_BYTES,
): DecodeResult<ApplianceMessage> {
  return decodeWithBaseline(
    payload,
    APPLIANCE_MESSAGE_TYPES,
    (raw) => ApplianceMessage.safeParse(raw),
    maxBytes,
  );
}
