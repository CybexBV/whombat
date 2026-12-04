/**
 * Receipt photos the box refuses: HEIC and HEIF, which browsers can't show (the phone converts every photo to JPEG
 * first, and the web refuses one before uploading). Recognised by the ISO media file's `ftyp` box, not by name.
 */
import { open } from 'node:fs/promises';

export const UNSUPPORTED_PHOTO =
  'This photo is in a format Whombat can’t show (HEIC). Save it as JPEG and add it again.';

/** The brands a HEIC or HEIF image names in its `ftyp` box. */
const HEIF_BRANDS = new Set(['heic', 'heix', 'hevc', 'heim', 'heis', 'hevm', 'hevs', 'heif', 'mif1', 'msf1']);
/** AVIF shares HEIF's container brands (`mif1`, `msf1`) but browsers show it: never taken for HEIC. */
const AVIF_BRANDS = new Set(['avif', 'avis']);

/** The first bytes of a file (enough for its `ftyp` box). */
export async function fileHead(path: string, size = 64): Promise<Uint8Array> {
  const handle = await open(path, 'r');
  try {
    const buffer = new Uint8Array(size);
    const { bytesRead } = await handle.read(buffer, 0, size, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** Whether these first bytes start a HEIC or HEIF image: an `ftyp` box whose major or compatible brands say so. */
export function isHeifPhoto(head: Uint8Array): boolean {
  if (head.length < 12) return false;
  const text = (from: number) => String.fromCharCode(...head.subarray(from, from + 4));
  if (text(4) !== 'ftyp') return false;
  // Unsigned: a size with its top bit set would read as negative.
  const boxSize =
    (((head[0] ?? 0) << 24) | ((head[1] ?? 0) << 16) | ((head[2] ?? 0) << 8) | (head[3] ?? 0)) >>> 0;
  const end = Math.min(head.length, boxSize > 0 ? boxSize : head.length);
  const brands = [text(8)];
  for (let at = 16; at + 4 <= end; at += 4) brands.push(text(at));
  if (brands.some((b) => AVIF_BRANDS.has(b))) return false;
  return brands.some((b) => HEIF_BRANDS.has(b));
}
