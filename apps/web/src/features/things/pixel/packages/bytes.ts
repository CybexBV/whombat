/** Bounds-checked little-endian reads and digest helpers. Every read that would leave the buffer fails closed. */

import { fail, type PixelApkErrorCode } from './errors';

export function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export function u16(bytes: Uint8Array, offset: number, code: PixelApkErrorCode = 'apk_malformed'): number {
  if (!Number.isInteger(offset) || offset < 0 || offset + 2 > bytes.length) fail(code);
  return view(bytes).getUint16(offset, true);
}

export function u32(bytes: Uint8Array, offset: number, code: PixelApkErrorCode = 'apk_malformed'): number {
  if (!Number.isInteger(offset) || offset < 0 || offset + 4 > bytes.length) fail(code);
  return view(bytes).getUint32(offset, true);
}

export function u64(bytes: Uint8Array, offset: number, code: PixelApkErrorCode = 'apk_malformed'): number {
  if (!Number.isInteger(offset) || offset < 0 || offset + 8 > bytes.length) fail(code);
  const value = view(bytes).getBigUint64(offset, true);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) fail(code);
  return Number(value);
}

export function slice(
  bytes: Uint8Array,
  start: number,
  end: number,
  code: PixelApkErrorCode = 'apk_malformed',
): Uint8Array {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end > bytes.length) {
    fail(code);
  }
  return bytes.subarray(start, end);
}

/** A uint32 length-prefixed slice, as used throughout the APK Signing Block. */
export function lengthPrefixed(
  bytes: Uint8Array,
  offset: number,
  code: PixelApkErrorCode = 'apk_malformed',
): { value: Uint8Array; next: number } {
  const length = u32(bytes, offset, code);
  const start = offset + 4;
  return { value: slice(bytes, start, start + length, code), next: start + length };
}

/** Splits a buffer made only of uint32 length-prefixed items; any trailing byte fails. */
export function lengthPrefixedItems(
  bytes: Uint8Array,
  maxItems: number,
  code: PixelApkErrorCode = 'apk_malformed',
): Uint8Array[] {
  const items: Uint8Array[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    if (items.length >= maxItems) fail(code);
    const { value, next } = lengthPrefixed(bytes, offset, code);
    items.push(value);
    offset = next;
  }
  return items;
}

export function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

export function toHex(bytes: Uint8Array): string {
  let out = '';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out;
}

export function subtleOrFail(subtle: SubtleCrypto | undefined): SubtleCrypto {
  const resolved = subtle ?? globalThis.crypto?.subtle;
  if (!resolved) fail('apk_unreadable');
  return resolved;
}

export async function sha256(subtle: SubtleCrypto, bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
}

export async function sha256Hex(subtle: SubtleCrypto, bytes: Uint8Array): Promise<string> {
  return toHex(await sha256(subtle, bytes));
}

export function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) fail('aborted');
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
