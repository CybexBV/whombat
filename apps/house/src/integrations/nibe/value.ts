// Pure integer sizing, sign extension, Modbus word packing and factor scaling for Nibe registers.
import type { NibeValueSize, NibeWordOrder } from './schema.js';

export const SIZE_BOUNDS: Readonly<Record<NibeValueSize, { min: number; max: number }>> = {
  s8: { min: -128, max: 127 },
  u8: { min: 0, max: 255 },
  s16: { min: -32_768, max: 32_767 },
  u16: { min: 0, max: 65_535 },
  s32: { min: -2_147_483_648, max: 2_147_483_647 },
  u32: { min: 0, max: 4_294_967_295 },
};

/** True when `raw` is an integer that fits in Nibe's declared `size`. */
export function fitsSize(raw: number, size: NibeValueSize): boolean {
  if (!Number.isInteger(raw)) return false;
  const bounds = SIZE_BOUNDS[size];
  return raw >= bounds.min && raw <= bounds.max;
}

/** Number of 16-bit Modbus registers occupied by `size`. */
export function wordsForSize(size: NibeValueSize): 1 | 2 {
  return size === 's32' || size === 'u32' ? 2 : 1;
}

/** Interprets the low bits of an unsigned 32-bit integer according to `size`. */
export function decodeRawUnsigned32(rawUnsigned: number, size: NibeValueSize): number {
  const u32 = rawUnsigned >>> 0;
  switch (size) {
    case 'u8':
      return u32 & 0xff;
    case 's8': {
      const b = u32 & 0xff;
      return b >= 0x80 ? b - 0x100 : b;
    }
    case 'u16':
      return u32 & 0xffff;
    case 's16': {
      const w = u32 & 0xffff;
      return w >= 0x8000 ? w - 0x10000 : w;
    }
    case 'u32':
      return u32;
    case 's32':
      return u32 | 0;
  }
}

/**
 * Decodes a 32-bit unsigned payload from a NibeGW 0x6A direct read reply.
 * F-series register 48852 = 1 (factory default) or unreadable -> `low_first` (no swap);
 * register 48852 = 0 -> `high_first` (swap the two 16-bit words).
 */
export function decodeNibeGwRaw32(
  rawUnsigned: number,
  size: NibeValueSize,
  readWordOrder: NibeWordOrder = 'low_first',
): number {
  const u32 = rawUnsigned >>> 0;
  if (readWordOrder === 'high_first' && (size === 's32' || size === 'u32')) {
    const swapped = (((u32 & 0xffff) << 16) | ((u32 >>> 16) & 0xffff)) >>> 0;
    return decodeRawUnsigned32(swapped, size);
  }
  return decodeRawUnsigned32(u32, size);
}

/** Encodes a signed/unsigned raw register value as an unsigned 32-bit two's-complement bit pattern. */
export function encodeRawToUnsigned32(raw: number, size: NibeValueSize): number {
  if (!fitsSize(raw, size)) {
    throw new RangeError(`Value ${raw} does not fit in ${size}.`);
  }
  return raw >>> 0;
}

/** Decodes 1 or 2 big-endian 16-bit Modbus register words into a signed/unsigned raw integer. */
export function decodeModbusWords(
  words: readonly number[],
  size: NibeValueSize,
  wordOrder: NibeWordOrder = 'low_first',
): number {
  const needed = wordsForSize(size);
  if (words.length < needed) {
    throw new RangeError(`Expected ${needed} Modbus word(s) for ${size}, got ${words.length}.`);
  }
  if (needed === 1) {
    return decodeRawUnsigned32((words[0] ?? 0) & 0xffff, size);
  }
  const w0 = (words[0] ?? 0) & 0xffff;
  const w1 = (words[1] ?? 0) & 0xffff;
  const combined = wordOrder === 'high_first' ? ((w0 << 16) | w1) >>> 0 : ((w1 << 16) | w0) >>> 0;
  return decodeRawUnsigned32(combined, size);
}

/** Packs a raw integer into 1 or 2 16-bit Modbus register words. */
export function encodeModbusWords(
  raw: number,
  size: NibeValueSize,
  wordOrder: NibeWordOrder = 'high_first',
): number[] {
  const u32 = encodeRawToUnsigned32(raw, size);
  if (wordsForSize(size) === 1) {
    return [u32 & 0xffff];
  }
  const high = (u32 >>> 16) & 0xffff;
  const low = u32 & 0xffff;
  return wordOrder === 'high_first' ? [high, low] : [low, high];
}

function isPowerOfTen(n: number): boolean {
  if (n < 1) return false;
  const exp = Math.round(Math.log10(n));
  return Math.abs(10 ** exp - n) < 1e-9;
}

/** Divides a raw register integer by Nibe's scaling factor without floating-point representation noise. */
export function scaleValue(raw: number, factor: number): number {
  if (factor === 1) return Object.is(raw, -0) ? 0 : raw;
  const divided = raw / factor;
  const decimals = isPowerOfTen(factor) ? Math.min(6, Math.round(Math.log10(factor))) : 6;
  const multiplier = 10 ** decimals;
  const rounded = Math.round(divided * multiplier) / multiplier;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Converts an engineering value back to a raw register integer using Nibe's scaling factor. */
export function unscaleValue(scaled: number, factor: number): number {
  const raw = Math.round(scaled * factor);
  return Object.is(raw, -0) ? 0 : raw;
}

/**
 * Documented Nibe "sensor not connected / unavailable" sentinel values by integer type:
 * s8 -> -128 (0x80), u8 -> 255 (0xFF), s16 -> -32768 (0x8000), u16 -> 65535 (0xFFFF),
 * s32 -> -2147483648 (0x80000000), u32 -> 4294967295 (0xFFFFFFFF).
 */
export function isDisconnectedSentinel(raw: number, size: NibeValueSize): boolean {
  switch (size) {
    case 's8':
      return raw === -128;
    case 'u8':
      return raw === 0xff;
    case 's16':
      return raw === -32_768;
    case 's32':
      return raw === -2_147_483_648;
    case 'u16':
      return raw === 0xffff;
    case 'u32':
      return raw === 0xffff_ffff;
  }
}
