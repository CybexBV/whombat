/**
 * Bounded synchronous raw DEFLATE (RFC 1951) helpers for compressed session CONTROL frames (`0x06`)
 * and JSON export streams.
 *
 * Uses `fflate`'s synchronous streaming `Inflate` fed in small input slices so that even a worst-case
 * ~1032:1 DEFLATE bomb cannot expand far beyond `maxOutputBytes` before aborting. Works identically
 * on Node, browsers, and React Native Hermes without async frame reordering.
 */
import { deflateSync, Inflate } from 'fflate';

export type DeflateErrorCode = 'too_large' | 'corrupt';

export class DeflateError extends Error {
  constructor(
    readonly code: DeflateErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'DeflateError';
  }
}

/** Minimum and maximum input slice sizes when streaming into `Inflate`. */
const INFLATE_MIN_SLICE_BYTES = 128;
const INFLATE_MAX_SLICE_BYTES = 4096;
/** RFC 1951 theoretical maximum DEFLATE expansion ratio (~1032:1). */
const DEFLATE_MAX_EXPANSION_RATIO = 1032;

/**
 * Inflates an RFC 1951 raw DEFLATE buffer synchronously while enforcing a hard `maxOutputBytes` cap.
 * Throws `DeflateError('too_large' | 'corrupt')` if the output exceeds the cap or the stream is malformed.
 */
export function inflateRawLimited(compressed: Uint8Array, maxOutputBytes: number): Uint8Array {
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
    for (let offset = 0; offset < compressed.length; ) {
      const remaining = maxOutputBytes - total;
      const slice = Math.min(
        INFLATE_MAX_SLICE_BYTES,
        Math.max(INFLATE_MIN_SLICE_BYTES, Math.floor(remaining / DEFLATE_MAX_EXPANSION_RATIO)),
      );
      const end = Math.min(offset + slice, compressed.length);
      inflater.push(compressed.subarray(offset, end), end === compressed.length);
      offset = end;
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

/** Compresses a buffer with RFC 1951 raw DEFLATE (default fast level 1). */
export function deflateRaw(input: Uint8Array, level: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 = 1): Uint8Array {
  return deflateSync(input, { level });
}
