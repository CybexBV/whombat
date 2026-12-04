/**
 * Photos added to Finance: what kind of file a receipt is, and a photo's metadata taken out before its bytes leave the
 * device (docs/decisions/finance.md, receipts). The box keeps every original byte for byte, so where and with what a
 * photo was taken must never reach it. A file is told by its contents, whatever its name or type says: a JPEG, PNG or
 * WebP loses its metadata losslessly (only metadata segments and chunks go); any other picture is drawn again as a
 * JPEG by the browser, which keeps nothing but its pixels; a picture that can neither be cleaned nor drawn is refused.
 */

import { ApiError } from '../http/errors';
import type { ChunkSource } from '../session/types';
import { blobChunkSource } from '../uploads';

/** The kinds of picture Finance tells apart: the three it cleans, and those it draws again as JPEG. */
export type FinancePhotoType = 'jpeg' | 'png' | 'webp' | 'heic' | 'avif' | 'gif' | 'bmp' | 'tiff';

/** A file's picture kind by its type, else by its name's ending; null when neither says it is a picture. */
export function financePhotoType(name: string, type?: string | null): FinancePhotoType | null {
  const t = (type ?? '').toLowerCase();
  if (t === 'image/jpeg' || t === 'image/jpg' || /\.jpe?g$/i.test(name)) return 'jpeg';
  if (t === 'image/png' || /\.png$/i.test(name)) return 'png';
  if (t === 'image/webp' || /\.webp$/i.test(name)) return 'webp';
  if (t === 'image/heic' || t === 'image/heif' || /\.hei[cf]$/i.test(name)) return 'heic';
  if (t === 'image/avif' || /\.avif$/i.test(name)) return 'avif';
  if (t === 'image/gif' || /\.gif$/i.test(name)) return 'gif';
  if (t === 'image/bmp' || /\.bmp$/i.test(name)) return 'bmp';
  if (t === 'image/tiff' || /\.tiff?$/i.test(name)) return 'tiff';
  return null;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const HEIF_BRANDS = new Set(['heic', 'heix', 'hevc', 'heim', 'heis', 'hevm', 'hevs', 'heif', 'mif1', 'msf1']);
const AVIF_BRANDS = new Set(['avif', 'avis']);

/** A file's picture kind by its first bytes (at least 32), whatever its name says; null when it isn't a picture. */
export function sniffPhoto(head: Uint8Array): FinancePhotoType | null {
  const at = (i: number) => head[i] ?? -1;
  const text = (from: number, length = 4) => String.fromCharCode(...head.subarray(from, from + length));
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'jpeg';
  if (PNG_SIGNATURE.every((b, i) => at(i) === b)) return 'png';
  if (text(0) === 'RIFF' && text(8) === 'WEBP') return 'webp';
  if (text(0) === 'GIF8') return 'gif';
  if (text(0, 2) === 'BM' && head.length >= 26) return 'bmp';
  if ((text(0) === 'II*\0' || text(0) === 'MM\0*') && head.length >= 8) return 'tiff';
  if (text(4) === 'ftyp') {
    // Unsigned: a size with its top bit set would read as negative.
    const size = ((at(0) << 24) | (at(1) << 16) | (at(2) << 8) | at(3)) >>> 0;
    const end = Math.min(head.length, size > 0 ? size : head.length);
    const brands = [text(8)];
    for (let i = 16; i + 4 <= end; i += 4) brands.push(text(i));
    if (brands.some((b) => AVIF_BRANDS.has(b))) return 'avif';
    if (brands.some((b) => HEIF_BRANDS.has(b))) return 'heic';
  }
  return null;
}

/**
 * Whether a file may be added as a receipt: a photo (sent cleaned, or drawn again as JPEG) or a PDF. A file whose name
 * and type say nothing is told by its contents when it is sent.
 */
export function receiptFileAllowed(name: string, type?: string | null): boolean {
  if (financePhotoType(name, type)) return true;
  const t = (type ?? '').toLowerCase();
  if (t === 'application/pdf' || /\.pdf$/i.test(name) || t.startsWith('image/')) return true;
  return (t === '' || t === 'application/octet-stream') && !/\.[a-z0-9]{1,5}$/i.test(name);
}

/** What *Add receipt*'s file picker offers. */
export const RECEIPT_FILE_ACCEPT = 'image/*,application/pdf,.jpg,.jpeg,.png,.webp,.heic,.heif,.pdf';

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
 * The application segments a JPEG keeps: JFIF (APP0), its colour profile (APP2 `ICC_PROFILE`) and Adobe's colour
 * transform (APP14), which the pixels need to show right. Every other application segment and every comment goes, so
 * metadata in a segment nobody listed can't slip through; so does a JFXX thumbnail (APP0), a picture of its own that can
 * carry its own Exif.
 */
function keepsSegment(marker: number, payload: Uint8Array): boolean {
  if (marker === 0xfe) return false;
  if (marker < 0xe0 || marker > 0xef) return true;
  if (marker === 0xe0) return startsWith(payload, 'JFIF\0');
  if (marker === 0xe2) return startsWith(payload, 'ICC_PROFILE\0');
  if (marker === 0xee) return startsWith(payload, 'Adobe');
  return false;
}

/**
 * A JPEG with only the segments its pixels need (`keepsSegment`), ending at its end-of-image marker (a second picture
 * appended after it goes, with its own Exif). An orientation other than upright stays as a minimal Exif segment. Null
 * when the bytes don't read as a JPEG.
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
    if (marker === 0xe1 && !orientation && startsWith(payload, 'Exif\0\0')) {
      const value = exifOrientation(payload.subarray(6));
      if (value) orientation = { value, at: out.length };
    }
    if (keepsSegment(marker, payload)) out.push(bytes.subarray(i, end));
    i = end;
  }
  return null;
}

/**
 * The PNG chunks a cleaned PNG keeps: its image, colour and animation; everything else goes (Exif, text, time, and any
 * chunk nobody listed, such as content credentials that can carry an Exif record), as for JPEG's segments.
 */
const PNG_KEPT = new Set([
  'IHDR',
  'PLTE',
  'IDAT',
  'IEND',
  'tRNS',
  'gAMA',
  'cHRM',
  'sRGB',
  'iCCP',
  'sBIT',
  'bKGD',
  'pHYs',
  'cICP',
  'acTL',
  'fcTL',
  'fdAT',
]);

/** A PNG with only the chunks it keeps, ending at its end chunk. Null when the bytes don't read as a PNG. */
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
    if (PNG_KEPT.has(type)) out.push(bytes.subarray(i, end));
    i = end;
    if (type === 'IEND') return concat(out);
  }
  return null;
}

/** The WebP chunks a cleaned WebP keeps: its image, alpha, animation and colour profile; everything else goes. */
const WEBP_KEPT = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);
/** VP8X's flags for an Exif and an XMP chunk, cleared once those chunks are gone. */
const VP8X_METADATA_FLAGS = 0x08 | 0x04;

/** A WebP with only the chunks it keeps (no Exif, XMP or other). Null when the bytes don't read as a WebP. */
function stripWebp(bytes: Uint8Array): Uint8Array | null {
  const text = (from: number) => String.fromCharCode(...bytes.subarray(from, from + 4));
  if (bytes.length < 12 || text(0) !== 'RIFF' || text(8) !== 'WEBP') return null;
  const out: Uint8Array[] = [];
  let i = 12;
  while (i + 8 <= bytes.length) {
    const length =
      ((bytes[i + 4] ?? 0) |
        ((bytes[i + 5] ?? 0) << 8) |
        ((bytes[i + 6] ?? 0) << 16) |
        ((bytes[i + 7] ?? 0) << 24)) >>>
      0;
    const end = i + 8 + length + (length % 2);
    if (i + 8 + length > bytes.length) return null;
    const type = text(i);
    if (type === 'VP8X') {
      const chunk = bytes.slice(i, Math.min(end, bytes.length));
      chunk[8] = (chunk[8] ?? 0) & ~VP8X_METADATA_FLAGS;
      out.push(chunk);
    } else if (WEBP_KEPT.has(type)) out.push(bytes.subarray(i, Math.min(end, bytes.length)));
    i = end;
  }
  const body = concat(out);
  const size = body.byteLength + 4;
  return concat([
    Uint8Array.from([
      0x52,
      0x49,
      0x46,
      0x46,
      size & 0xff,
      (size >> 8) & 0xff,
      (size >> 16) & 0xff,
      size >>> 24,
    ]),
    bytes.subarray(8, 12),
    body,
  ]);
}

/** A cleaned picture's bytes by kind; null when the bytes don't read as that kind. */
function strip(kind: FinancePhotoType, bytes: Uint8Array): Uint8Array | null {
  if (kind === 'jpeg') return stripJpeg(bytes);
  if (kind === 'png') return stripPng(bytes);
  if (kind === 'webp') return stripWebp(bytes);
  return null;
}

/**
 * A photo's bytes without the metadata that says where, when and with what it was taken (JPEG, PNG and WebP, told by
 * their contents); any other file, or one that doesn't read as its kind, comes back as it is.
 */
export function stripPhotoMetadata(bytes: Uint8Array): Uint8Array {
  const kind = sniffPhoto(bytes.subarray(0, 64));
  return (kind && strip(kind, bytes)) ?? bytes;
}

/** Draws a picture again as JPEG: nothing but its pixels stays. Null when it can't be drawn. */
export type RedrawPhoto = (file: Blob) => Promise<Blob | null>;

/** The browser's own decoder, upright as the photo's orientation says, drawn on a canvas and saved as JPEG. */
export const browserJpeg: RedrawPhoto = async (file) => {
  if (typeof createImageBitmap !== 'function') return null;
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const { width, height } = bitmap;
    if (typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(width, height);
      canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
      return await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
    }
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
    return await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.9));
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
};

const MEDIA_TYPE: Record<'jpeg' | 'png' | 'webp', string> = {
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

/** `name` with the ending of its kind (a file without one, or one drawn again as JPEG). */
function namedAs(name: string, kind: 'jpeg' | 'png' | 'webp'): string {
  const ending = kind === 'jpeg' ? 'jpg' : kind;
  const base = name.replace(/\.[a-z0-9]{1,5}$/i, '') || 'photo';
  return new RegExp(`\\.${kind === 'jpeg' ? 'jpe?g' : kind}$`, 'i').test(name) ? name : `${base}.${ending}`;
}

/** A photo's longest side once scaled on the web, as the phone app scales Finance photos. */
export const FINANCE_PHOTO_MAX_EDGE = 2048;
const FINANCE_PHOTO_QUALITY = 0.8;
/** The largest photo an AI model is given (the runtime's own image limit): a larger one is scaled before it goes up. */
export const FINANCE_PHOTO_MAX_BYTES = 3_750_000;

/** A picture made into a JPEG: from its blob, at most `maxEdge` on its longest side. Null when it can't be. */
export type PhotoToJpeg = (file: Blob, maxEdge: number, quality: number) => Promise<Blob | null>;

/** The browser's own decoding and canvas: upright (the photo's orientation applied), on white, as a JPEG. */
export const browserPhotoToJpeg: PhotoToJpeg = async (file, maxEdge, quality) => {
  if (typeof createImageBitmap !== 'function') return null;
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  try {
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const draw = (ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null) => {
      if (!ctx) return false;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(bitmap, 0, 0, width, height);
      return true;
    };
    if (typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(width, height);
      if (!draw(canvas.getContext('2d'))) return null;
      return await canvas.convertToBlob({ type: 'image/jpeg', quality });
    }
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    if (!draw(canvas.getContext('2d'))) return null;
    return await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', quality));
  } finally {
    bitmap.close();
  }
};

/** A picture that can neither be cleaned nor drawn again: refused as the box would refuse it. */
function refusedPhoto(): ApiError {
  const message = 'This photo is in a format Whombat can’t show. Save it as JPEG and add it again.';
  return new ApiError(
    400,
    'validation_failed',
    message,
    null,
    'finance.upload',
    {},
    { code: 'unsupported_photo' },
  );
}

/**
 * The upload source for a file added to Finance on the web, told by its contents: a JPEG, PNG or WebP is sent without
 * its metadata; any other picture (HEIC, AVIF, GIF, …) drawn again as JPEG; anything else as it is. Rejects with an
 * `unsupported_photo` refusal when a picture can neither be cleaned nor drawn. `redraw` is the browser's own unless a
 * test gives one.
 */
export async function financeFileSource(
  file: Blob & { name?: string },
  redraw: RedrawPhoto = browserJpeg,
  toJpeg: PhotoToJpeg = browserPhotoToJpeg,
): Promise<ChunkSource> {
  const name = file.name ?? 'file';
  const kind = sniffPhoto(new Uint8Array(await file.slice(0, 64).arrayBuffer()));
  if (!kind) {
    // A file named or typed as a picture whose contents aren't one isn't sent: it may be one this side can't read.
    if (financePhotoType(name, file.type) || file.type.toLowerCase().startsWith('image/'))
      throw refusedPhoto();
    return blobChunkSource(file);
  }
  // A photo larger than an AI model is given goes up scaled, so a business that reads photos with AI can have it read.
  if ((kind === 'jpeg' || kind === 'png') && file.size > FINANCE_PHOTO_MAX_BYTES) {
    const scaled = await toJpeg(file, FINANCE_PHOTO_MAX_EDGE, FINANCE_PHOTO_QUALITY).catch(() => null);
    if (scaled)
      return blobChunkSource(
        Object.assign(new Blob([scaled], { type: 'image/jpeg' }), { name: namedAs(name, 'jpeg') }),
      );
  }
  if (kind === 'jpeg' || kind === 'png' || kind === 'webp') {
    const clean = strip(kind, new Uint8Array(await file.arrayBuffer()));
    if (clean)
      return blobChunkSource(
        Object.assign(new Blob([clean as BlobPart], { type: MEDIA_TYPE[kind] }), {
          name: namedAs(name, kind),
        }),
      );
  }
  const drawn = await redraw(file);
  if (!drawn) throw refusedPhoto();
  return blobChunkSource(
    Object.assign(new Blob([drawn], { type: 'image/jpeg' }), { name: namedAs(name, 'jpeg') }),
  );
}
