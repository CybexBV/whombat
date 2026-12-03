/**
 * Photos added to Finance: what kind of file a receipt is, and a photo's metadata taken out before its bytes leave the
 * device (docs/decisions/finance.md, receipts). The box keeps every original byte for byte, so where and with what a
 * photo was taken must never reach it. Lossless: only metadata segments and chunks go, the pixels stay as they are.
 */

import type { ChunkSource } from '../session/types';
import { blobChunkSource } from '../uploads';

/** The kinds of picture Finance tells apart: the two it keeps, and the iPhone's own format it can't show. */
export type FinancePhotoType = 'jpeg' | 'png' | 'heic';

/** A file's picture kind by its type, else by its name's ending; null when it isn't a picture Finance knows. */
export function financePhotoType(name: string, type?: string | null): FinancePhotoType | null {
  const t = (type ?? '').toLowerCase();
  if (t === 'image/jpeg' || t === 'image/jpg' || /\.jpe?g$/i.test(name)) return 'jpeg';
  if (t === 'image/png' || /\.png$/i.test(name)) return 'png';
  if (t === 'image/heic' || t === 'image/heif' || /\.hei[cf]$/i.test(name)) return 'heic';
  return null;
}

/** Whether a file may be added as a receipt: a JPEG or PNG photo, or a PDF. */
export function receiptFileAllowed(name: string, type?: string | null): boolean {
  const photo = financePhotoType(name, type);
  if (photo) return photo !== 'heic';
  return (type ?? '').toLowerCase() === 'application/pdf' || /\.pdf$/i.test(name);
}

/** What *Add receipt*'s file picker offers. */
export const RECEIPT_FILE_ACCEPT = 'image/jpeg,image/png,application/pdf,.jpg,.jpeg,.png,.pdf';

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

function startsWith(bytes: Uint8Array, text: string): boolean {
  if (bytes.length < text.length) return false;
  for (let i = 0; i < text.length; i++) if (bytes[i] !== text.charCodeAt(i)) return false;
  return true;
}

/** The orientation tag (1–8) of an Exif block's first image, or null. */
function exifOrientation(tiff: Uint8Array): number | null {
  if (tiff.length < 8) return null;
  const little = tiff[0] === 0x49 && tiff[1] === 0x49;
  if (!little && !(tiff[0] === 0x4d && tiff[1] === 0x4d)) return null;
  const at = (o: number) => tiff[o] ?? 0;
  const u16 = (o: number) => (little ? at(o) | (at(o + 1) << 8) : (at(o) << 8) | at(o + 1));
  const u32 = (o: number) =>
    (little
      ? at(o) | (at(o + 1) << 8) | (at(o + 2) << 16) | (at(o + 3) << 24)
      : (at(o) << 24) | (at(o + 1) << 16) | (at(o + 2) << 8) | at(o + 3)) >>> 0;
  const ifd = u32(4);
  if (ifd + 2 > tiff.length) return null;
  const count = u16(ifd);
  for (let k = 0; k < count; k++) {
    const entry = ifd + 2 + k * 12;
    if (entry + 12 > tiff.length) return null;
    if (u16(entry) === 0x0112) {
      const value = u16(entry + 8);
      return value >= 1 && value <= 8 ? value : null;
    }
  }
  return null;
}

/** An Exif segment holding nothing but the orientation, so a photo taken sideways still shows upright. */
function orientationSegment(orientation: number): Uint8Array {
  const payload = [
    ...'Exif\0\0'.split('').map((c) => c.charCodeAt(0)),
    // TIFF header (big-endian), one IFD with one entry: tag 0x0112, SHORT, count 1, the value; no next IFD.
    0x4d,
    0x4d,
    0x00,
    0x2a,
    0x00,
    0x00,
    0x00,
    0x08,
    0x00,
    0x01,
    0x01,
    0x12,
    0x00,
    0x03,
    0x00,
    0x00,
    0x00,
    0x01,
    0x00,
    orientation,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
    0x00,
  ];
  const length = payload.length + 2;
  return Uint8Array.from([0xff, 0xe1, length >> 8, length & 0xff, ...payload]);
}

const isRestart = (m: number) => m >= 0xd0 && m <= 0xd7;

/**
 * A JPEG without its Exif and XMP (APP1), IPTC (APP13), comments and multi-picture index (APP2 `MPF`), ending at its
 * end-of-image marker (a second picture appended after it goes, with its own Exif). An orientation other than upright
 * stays as a minimal Exif segment. Null when the bytes don't read as a JPEG.
 */
function stripJpeg(bytes: Uint8Array): Uint8Array | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const out: Uint8Array[] = [bytes.subarray(0, 2)];
  let orientation: { value: number; at: number } | null = null;
  let i = 2;
  while (i < bytes.length) {
    if (bytes[i] !== 0xff) return null;
    while (bytes[i + 1] === 0xff && i + 2 < bytes.length) i++;
    const marker = bytes[i + 1] ?? -1;
    if (marker === 0xd9) {
      out.push(bytes.subarray(i, i + 2));
      if (orientation && orientation.value !== 1)
        out.splice(orientation.at, 0, orientationSegment(orientation.value));
      return concat(out);
    }
    if (marker === 0x01 || isRestart(marker)) {
      out.push(bytes.subarray(i, i + 2));
      i += 2;
      continue;
    }
    if (i + 4 > bytes.length) return null;
    const length = ((bytes[i + 2] ?? 0) << 8) | (bytes[i + 3] ?? 0);
    const end = i + 2 + length;
    if (length < 2 || end > bytes.length) return null;
    const payload = bytes.subarray(i + 4, end);
    if (marker === 0xda) {
      // A scan: its coded data runs until a marker other than a stuffed byte or a restart.
      let j = end;
      while (j + 1 < bytes.length) {
        const next = bytes[j + 1] ?? 0;
        if (bytes[j] === 0xff && next !== 0x00 && !isRestart(next)) break;
        j++;
      }
      if (j + 1 >= bytes.length) j = bytes.length;
      out.push(bytes.subarray(i, j));
      i = j;
      continue;
    }
    const drop =
      marker === 0xe1 ||
      marker === 0xed ||
      marker === 0xfe ||
      (marker === 0xe2 && startsWith(payload, 'MPF\0'));
    if (marker === 0xe1 && !orientation && startsWith(payload, 'Exif\0\0')) {
      const value = exifOrientation(payload.subarray(6));
      if (value) orientation = { value, at: out.length };
    }
    if (!drop) out.push(bytes.subarray(i, end));
    i = end;
  }
  return null;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_DROPPED = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);

/** A PNG without its Exif, text and time chunks, ending at its end chunk. Null when the bytes don't read as a PNG. */
function stripPng(bytes: Uint8Array): Uint8Array | null {
  if (bytes.length < 8 || PNG_SIGNATURE.some((b, i) => bytes[i] !== b)) return null;
  const out: Uint8Array[] = [bytes.subarray(0, 8)];
  let i = 8;
  while (i + 12 <= bytes.length) {
    const length =
      (((bytes[i] ?? 0) << 24) |
        ((bytes[i + 1] ?? 0) << 16) |
        ((bytes[i + 2] ?? 0) << 8) |
        (bytes[i + 3] ?? 0)) >>>
      0;
    const end = i + 12 + length;
    if (end > bytes.length) return null;
    const type = String.fromCharCode(...bytes.subarray(i + 4, i + 8));
    if (!PNG_DROPPED.has(type)) out.push(bytes.subarray(i, end));
    i = end;
    if (type === 'IEND') return concat(out);
  }
  return null;
}

/**
 * A photo's bytes without the metadata that says where, when and with what it was taken (JPEG and PNG); any other
 * file, or one that doesn't read as its kind, comes back as it is.
 */
export function stripPhotoMetadata(bytes: Uint8Array): Uint8Array {
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return stripJpeg(bytes) ?? bytes;
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return stripPng(bytes) ?? bytes;
  return bytes;
}

/**
 * The upload source for a file added to Finance on the web: a JPEG or PNG is read and sent without its metadata, any
 * other file as it is.
 */
export async function financeFileSource(file: Blob & { name?: string }): Promise<ChunkSource> {
  const name = file.name ?? 'file';
  const kind = financePhotoType(name, file.type);
  if (kind !== 'jpeg' && kind !== 'png') return blobChunkSource(file);
  const bytes = stripPhotoMetadata(new Uint8Array(await file.arrayBuffer()));
  const clean = Object.assign(new Blob([bytes as BlobPart], { type: file.type }), { name });
  return blobChunkSource(clean);
}
