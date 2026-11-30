/**
 * Authoritative image sniffing, dimension validation, pure-Node PNG cropping/downscaling, and
 * model-payload budgeting shared by Digger's attachment loader and `vision_analyze` tool.
 *
 * Magic bytes always win over file extensions or declared media types. Oversized or corrupt
 * images are resized within budget when possible and refused otherwise so an invalid image block
 * can never be baked into session history and wedge later turns with HTTP 400.
 */
import { deflateSync, inflateSync } from 'node:zlib';

export type SupportedImageMediaType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

export const SUPPORTED_IMAGE_MEDIA_TYPES: ReadonlySet<string> = new Set<SupportedImageMediaType>([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
]);

/** Anthropic per-side dimension ceiling for inline image blocks. */
export const MAX_IMAGE_SIDE = 8000;
/** Decompression-bomb side ceiling checked before decoding pixels. */
export const MAX_DECODE_SIDE = 20_000;
/** Decompression-bomb pixel area ceiling checked before decoding pixels. */
export const MAX_IMAGE_PIXELS = 60_000_000;
/** Default per-image raw byte cap (keeps base64 payload under Anthropic's 5 MB limit). */
export const MAX_RAW_IMAGE_BYTES = 3_750_000;
/** Hard base64 ceiling for inline image payloads (5 MB). */
export const MAX_BASE64_IMAGE_BYTES = 5 * 1024 * 1024;
/** Proactive history-reuse dimension target for tool-embedded images (Anthropic downsamples above 1568 px). */
export const VISION_EMBED_MAX_DIMENSION = 1568;
/** Default history-reuse byte target for tool-embedded images (256 KiB). */
export const VISION_EMBED_TARGET_BYTES = 256 * 1024;

export interface ImageDimensions {
  width: number;
  height: number;
}

export type ImageSniffResult =
  | {
      ok: true;
      mediaType: SupportedImageMediaType;
      width: number;
      height: number;
    }
  | {
      ok: false;
      reason: 'empty' | 'not_image' | 'unsupported_format' | 'malformed' | 'too_large_dimensions';
      detectedMediaType?: string;
      width?: number;
      height?: number;
      message: string;
    };

export interface CropOffset {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ScaleInfo {
  origWidth: number;
  origHeight: number;
  newWidth: number;
  newHeight: number;
}

export interface ProcessedImageBytes {
  bytes: Buffer;
  mediaType: SupportedImageMediaType;
  width: number;
  height: number;
}

/** Optional external image processor hook (for resizing/cropping non-PNG formats such as JPEG or WebP). */
export interface ImageProcessor {
  crop?(
    bytes: Buffer,
    mediaType: SupportedImageMediaType,
    region: readonly [number, number, number, number],
  ): Promise<(ProcessedImageBytes & { offset: CropOffset }) | null>;
  resize?(
    bytes: Buffer,
    mediaType: SupportedImageMediaType,
    limits: { maxDimension: number; maxBase64Bytes: number; maxRawBytes: number },
  ): Promise<ProcessedImageBytes | null>;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SVG_START_RE = /^\uFEFF?\s*(?:(?:<\?xml[^>]*\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>]*>)\s*)*<svg[\s>/]/i;
const JPEG_SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

function startsWithBytes(buf: Buffer, sig: readonly number[], offset = 0): boolean {
  if (buf.length < offset + sig.length) return false;
  for (let i = 0; i < sig.length; i += 1) {
    if (buf[offset + i] !== sig[i]) return false;
  }
  return true;
}

function asciiAt(buf: Buffer, offset: number, expected: string): boolean {
  if (buf.length < offset + expected.length) return false;
  return buf.toString('latin1', offset, offset + expected.length) === expected;
}

function parsePngDimensions(buf: Buffer): ImageDimensions | null {
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  const ihdrLen = buf.readUInt32BE(8);
  if (ihdrLen !== 13 || !asciiAt(buf, 12, 'IHDR')) return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width < 1 || height < 1) return null;

  // Walk chunk headers structurally to reject obviously truncated PNG streams before embedding.
  let offset = 8;
  let sawIdat = false;
  let sawIend = false;
  while (offset + 12 <= buf.length) {
    const chunkLen = buf.readUInt32BE(offset);
    const chunkType = buf.toString('latin1', offset + 4, offset + 8);
    const next = offset + 12 + chunkLen;
    if (next > buf.length) return null;
    if (chunkType === 'IDAT') sawIdat = true;
    if (chunkType === 'IEND') {
      sawIend = true;
      break;
    }
    offset = next;
  }
  if (!sawIdat || !sawIend) return null;
  return { width, height };
}

function parseJpegDimensions(buf: Buffer): ImageDimensions | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) return null;
  let at = 2;
  while (at + 4 <= buf.length) {
    if (buf[at] !== 0xff) return null;
    let marker = buf[at + 1] as number;
    while (marker === 0xff && at + 2 < buf.length) {
      at += 1;
      marker = buf[at + 1] as number;
    }
    if (at + 4 > buf.length) return null;
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      at += 2;
      continue;
    }
    if (marker === 0xd9 || marker === 0xda) return null;
    const length = buf.readUInt16BE(at + 2);
    if (length < 2) return null;
    if (JPEG_SOF_MARKERS.has(marker)) {
      if (at + 9 > buf.length) return null;
      const height = buf.readUInt16BE(at + 5);
      const width = buf.readUInt16BE(at + 7);
      return width >= 1 && height >= 1 ? { width, height } : null;
    }
    at += 2 + length;
  }
  return null;
}

function parseGifDimensions(buf: Buffer): ImageDimensions | null {
  if (buf.length < 10) return null;
  if (!asciiAt(buf, 0, 'GIF87a') && !asciiAt(buf, 0, 'GIF89a')) return null;
  const width = buf.readUInt16LE(6);
  const height = buf.readUInt16LE(8);
  return width >= 1 && height >= 1 ? { width, height } : null;
}

function parseWebpDimensions(buf: Buffer): ImageDimensions | null {
  if (buf.length < 30 || !asciiAt(buf, 0, 'RIFF') || !asciiAt(buf, 8, 'WEBP')) return null;
  if (asciiAt(buf, 12, 'VP8 ')) {
    if (!startsWithBytes(buf, [0x9d, 0x01, 0x2a], 23)) return null;
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    return width >= 1 && height >= 1 ? { width, height } : null;
  }
  if (asciiAt(buf, 12, 'VP8L')) {
    if (buf[20] !== 0x2f) return null;
    const bits = buf.readUInt32LE(21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return width >= 1 && height >= 1 ? { width, height } : null;
  }
  if (asciiAt(buf, 12, 'VP8X')) {
    const width = buf.readUIntLE(24, 3) + 1;
    const height = buf.readUIntLE(27, 3) + 1;
    return width >= 1 && height >= 1 ? { width, height } : null;
  }
  return null;
}

function detectIsoBmffImage(buf: Buffer): 'image/avif' | 'image/heic' | null {
  if (buf.length < 12 || !asciiAt(buf, 4, 'ftyp')) return null;
  const boxSize = buf.readUInt32BE(0);
  // Fail closed on malformed box sizes rather than scanning past the ftyp box boundary.
  const limit = boxSize < 16 ? 16 : Math.min(boxSize, buf.length, 64);
  const brands = new Set<string>([buf.toString('latin1', 8, 12)]);
  for (let i = 16; i + 4 <= limit; i += 4) {
    brands.add(buf.toString('latin1', i, i + 4));
  }
  if (brands.has('avif') || brands.has('avis') || brands.has('av01')) return 'image/avif';
  for (const b of ['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1']) {
    if (brands.has(b)) return 'image/heic';
  }
  return null;
}

function validateDimensions(
  mediaType: SupportedImageMediaType,
  dims: ImageDimensions | null,
): ImageSniffResult {
  if (!dims || dims.width < 1 || dims.height < 1) {
    return {
      ok: false,
      reason: 'malformed',
      detectedMediaType: mediaType,
      message: `Image (${mediaType}) has a damaged or unreadable header.`,
    };
  }
  if (
    dims.width > MAX_DECODE_SIDE ||
    dims.height > MAX_DECODE_SIDE ||
    dims.width * dims.height > MAX_IMAGE_PIXELS
  ) {
    return {
      ok: false,
      reason: 'too_large_dimensions',
      detectedMediaType: mediaType,
      width: dims.width,
      height: dims.height,
      message: `Image dimensions ${dims.width}x${dims.height} exceed the maximum safe image size.`,
    };
  }
  return { ok: true, mediaType, width: dims.width, height: dims.height };
}

/**
 * Authoritatively sniffs an image buffer from its magic bytes and parses dimensions.
 * Rejects empty buffers, non-images, unsupported image formats (SVG, BMP, HEIC, AVIF),
 * malformed/truncated containers, and decompression-bomb dimensions.
 */
export function sniffImageBytes(bytes: Buffer): ImageSniffResult {
  if (bytes.length === 0) {
    return { ok: false, reason: 'empty', message: 'Image file is empty.' };
  }
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return validateDimensions('image/png', parsePngDimensions(bytes));
  }
  if (startsWithBytes(bytes, [0xff, 0xd8, 0xff])) {
    return validateDimensions('image/jpeg', parseJpegDimensions(bytes));
  }
  if (asciiAt(bytes, 0, 'GIF87a') || asciiAt(bytes, 0, 'GIF89a')) {
    return validateDimensions('image/gif', parseGifDimensions(bytes));
  }
  if (asciiAt(bytes, 0, 'RIFF') && asciiAt(bytes, 8, 'WEBP')) {
    return validateDimensions('image/webp', parseWebpDimensions(bytes));
  }
  if (asciiAt(bytes, 0, 'BM')) {
    return {
      ok: false,
      reason: 'unsupported_format',
      detectedMediaType: 'image/bmp',
      message: 'BMP images are not supported directly; convert the image to PNG or JPEG first.',
    };
  }
  const bmff = detectIsoBmffImage(bytes);
  if (bmff === 'image/heic') {
    return {
      ok: false,
      reason: 'unsupported_format',
      detectedMediaType: 'image/heic',
      message: 'HEIC/HEIF images are not supported directly; convert the image to PNG or JPEG first.',
    };
  }
  if (bmff === 'image/avif') {
    return {
      ok: false,
      reason: 'unsupported_format',
      detectedMediaType: 'image/avif',
      message: 'AVIF images are not supported directly; convert the image to PNG or JPEG first.',
    };
  }
  const headText = bytes.subarray(0, Math.min(bytes.length, 4096)).toString('utf8');
  if (!bytes.subarray(0, Math.min(bytes.length, 4096)).includes(0) && SVG_START_RE.test(headText)) {
    return {
      ok: false,
      reason: 'unsupported_format',
      detectedMediaType: 'image/svg+xml',
      message: 'SVG files cannot be sent directly as vision images; rasterize to PNG first.',
    };
  }
  return {
    ok: false,
    reason: 'not_image',
    message: 'File is not a supported image (expected PNG, JPEG, GIF, or WebP).',
  };
}

/* Pure-Node 8-bit PNG codec (decode, crop, downscale, encode) ------------------------------------------------------ */

export interface RawPngImage {
  width: number;
  height: number;
  /** 1 = grayscale, 2 = gray+alpha, 3 = RGB, 4 = RGBA (always 8 bits per channel). */
  channels: 1 | 2 | 3 | 4;
  /** Tightly packed row-major pixels (`width * height * channels` bytes). */
  data: Uint8Array;
}

const PNG_CHANNELS_BY_COLOR_TYPE: Readonly<Record<number, 1 | 2 | 3 | 4>> = {
  0: 1,
  2: 3,
  4: 2,
  6: 4,
};

const PNG_COLOR_TYPE_BY_CHANNELS: Readonly<Record<1 | 2 | 3 | 4, number>> = {
  1: 0,
  2: 4,
  3: 2,
  4: 6,
};

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(chunks: readonly Uint8Array[]): number {
  let c = 0xffffffff;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i += 1) {
      c = (CRC32_TABLE[(c ^ (chunk[i] as number)) & 0xff] as number) ^ (c >>> 8);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/**
 * Decodes an 8-bit non-interlaced PNG (color types 0, 2, 4, 6) into raw pixel bytes, guarding
 * against decompression bombs via `maxPixels` and `zlib.inflateSync`'s `maxOutputLength`.
 * Returns `null` when the PNG uses an unsupported color type, bit depth, or interlacing, or fails decode.
 */
export function decodePng(bytes: Buffer, maxPixels = MAX_IMAGE_PIXELS): RawPngImage | null {
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  if (bytes.readUInt32BE(8) !== 13 || !asciiAt(bytes, 12, 'IHDR')) return null;

  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const bitDepth = bytes[24] as number;
  const colorType = bytes[25] as number;
  const compression = bytes[26] as number;
  const filterMethod = bytes[27] as number;
  const interlace = bytes[28] as number;

  const channels = PNG_CHANNELS_BY_COLOR_TYPE[colorType];
  if (
    !channels ||
    bitDepth !== 8 ||
    compression !== 0 ||
    filterMethod !== 0 ||
    interlace !== 0 ||
    width < 1 ||
    height < 1 ||
    width > MAX_DECODE_SIDE ||
    height > MAX_DECODE_SIDE ||
    width * height > maxPixels
  ) {
    return null;
  }

  const idatParts: Buffer[] = [];
  let offset = 8;
  let sawIend = false;
  while (offset + 12 <= bytes.length) {
    const len = bytes.readUInt32BE(offset);
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > bytes.length) return null;
    if (type === 'IDAT') {
      idatParts.push(bytes.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      sawIend = true;
      break;
    }
    offset = dataEnd + 4;
  }
  if (!sawIend || idatParts.length === 0) return null;

  const stride = width * channels;
  const expectedRaw = height * (stride + 1);
  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(idatParts), { maxOutputLength: expectedRaw });
  } catch {
    return null;
  }
  if (raw.length !== expectedRaw) return null;

  const out = new Uint8Array(width * height * channels);
  for (let y = 0; y < height; y += 1) {
    const rowIn = y * (stride + 1);
    const filter = raw[rowIn] as number;
    const rowOut = y * stride;
    const prevOut = (y - 1) * stride;

    for (let x = 0; x < stride; x += 1) {
      const sample = raw[rowIn + 1 + x] as number;
      const a = x >= channels ? (out[rowOut + x - channels] as number) : 0;
      const b = y > 0 ? (out[prevOut + x] as number) : 0;
      const c = y > 0 && x >= channels ? (out[prevOut + x - channels] as number) : 0;

      let recon: number;
      if (filter === 0) recon = sample;
      else if (filter === 1) recon = (sample + a) & 0xff;
      else if (filter === 2) recon = (sample + b) & 0xff;
      else if (filter === 3) recon = (sample + ((a + b) >>> 1)) & 0xff;
      else if (filter === 4) recon = (sample + paethPredictor(a, b, c)) & 0xff;
      else return null;

      out[rowOut + x] = recon;
    }
  }

  return { width, height, channels, data: out };
}

function makePngChunk(type: string, data: Uint8Array): Buffer {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'latin1');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32([typeBuf, data]), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/** Encodes raw 8-bit pixels as a valid standard PNG buffer. */
export function encodePng(img: RawPngImage): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(img.width, 0);
  ihdr.writeUInt32BE(img.height, 4);
  ihdr[8] = 8; // 8-bit depth
  ihdr[9] = PNG_COLOR_TYPE_BY_CHANNELS[img.channels];
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // adaptive filtering
  ihdr[12] = 0; // non-interlaced

  const stride = img.width * img.channels;
  const raw = Buffer.alloc(img.height * (stride + 1));
  for (let y = 0; y < img.height; y += 1) {
    const dest = y * (stride + 1);
    raw[dest] = 0; // filter None
    const srcStart = y * stride;
    raw.set(img.data.subarray(srcStart, srcStart + stride), dest + 1);
  }
  const compressed = deflateSync(raw, { level: 6 });

  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Crops an image to `[x1, y1, x2, y2]` in original pixel coordinates (clamped to bounds). */
export function cropPng(
  img: RawPngImage,
  region: readonly [number, number, number, number],
): { ok: true; image: RawPngImage; offset: CropOffset } | { ok: false; message: string } {
  const [rx1, ry1, rx2, ry2] = region.map((v) => Math.trunc(v)) as [number, number, number, number];
  const cx1 = Math.max(0, Math.min(rx1, img.width));
  const cy1 = Math.max(0, Math.min(ry1, img.height));
  const cx2 = Math.max(0, Math.min(rx2, img.width));
  const cy2 = Math.max(0, Math.min(ry2, img.height));
  if (cx2 <= cx1 || cy2 <= cy1) {
    return {
      ok: false,
      message:
        `Invalid region [${rx1}, ${ry1}, ${rx2}, ${ry2}]: crops to zero area after clamping to the ` +
        `image bounds. The image is ${img.width}x${img.height} px — pick x1<x2 and y1<y2 inside ` +
        `[0, 0, ${img.width}, ${img.height}].`,
    };
  }
  const w = cx2 - cx1;
  const h = cy2 - cy1;
  const out = new Uint8Array(w * h * img.channels);
  const srcStride = img.width * img.channels;
  const dstStride = w * img.channels;
  for (let y = 0; y < h; y += 1) {
    const srcStart = (cy1 + y) * srcStride + cx1 * img.channels;
    out.set(img.data.subarray(srcStart, srcStart + dstStride), y * dstStride);
  }
  return {
    ok: true,
    image: { width: w, height: h, channels: img.channels, data: out },
    offset: { x: cx1, y: cy1, width: w, height: h },
  };
}

/** Downscales a decoded PNG using area averaging (sharp and clean for screenshots/text). */
export function resizePng(img: RawPngImage, targetWidth: number, targetHeight: number): RawPngImage {
  const newW = Math.max(1, Math.trunc(targetWidth));
  const newH = Math.max(1, Math.trunc(targetHeight));
  if (newW === img.width && newH === img.height) return img;

  const ch = img.channels;
  const out = new Uint8Array(newW * newH * ch);
  const scaleX = img.width / newW;
  const scaleY = img.height / newH;

  for (let dy = 0; dy < newH; dy += 1) {
    const sy0 = Math.floor(dy * scaleY);
    const sy1 = Math.min(img.height, Math.max(sy0 + 1, Math.ceil((dy + 1) * scaleY)));
    for (let dx = 0; dx < newW; dx += 1) {
      const sx0 = Math.floor(dx * scaleX);
      const sx1 = Math.min(img.width, Math.max(sx0 + 1, Math.ceil((dx + 1) * scaleX)));
      const count = (sy1 - sy0) * (sx1 - sx0);
      const dstIdx = (dy * newW + dx) * ch;
      for (let c = 0; c < ch; c += 1) {
        let sum = 0;
        for (let sy = sy0; sy < sy1; sy += 1) {
          const rowBase = sy * img.width * ch + c;
          for (let sx = sx0; sx < sx1; sx += 1) {
            sum += img.data[rowBase + sx * ch] as number;
          }
        }
        out[dstIdx + c] = Math.round(sum / count);
      }
    }
  }
  return { width: newW, height: newH, channels: ch, data: out };
}

/** Builds a coordinate-mapping disclosure when an image was downscaled and/or cropped. */
export function buildImageScaleNote(
  scaleInfo?: ScaleInfo | null,
  cropOffset?: CropOffset | null,
): string | null {
  const parts: string[] = [];
  if (scaleInfo) {
    const { origWidth: ow, origHeight: oh, newWidth: nw, newHeight: nh } = scaleInfo;
    const fx = nw ? ow / nw : 1;
    const fy = nh ? oh / nh : 1;
    const axes =
      fx.toFixed(2) === fy.toFixed(2)
        ? `any coordinates you report by ${fx.toFixed(2)}`
        : `any x coordinates you report by ${fx.toFixed(2)} and any y coordinates by ${fy.toFixed(2)}`;
    parts.push(
      `Image downscaled from ${ow}x${oh} to ${nw}x${nh} for vision; multiply ${axes} to map back to the original image.`,
    );
  }
  if (cropOffset) {
    parts.push(
      `Analysis was performed on a cropped region of the original image starting at offset (${cropOffset.x}, ${cropOffset.y}); ` +
        'coordinates are relative to that crop origin — add the offset to map back to the full image.',
    );
  }
  return parts.length ? parts.join(' ') : null;
}

export interface PrepareImageOptions {
  /** Desired raw byte ceiling; triggers downscale when exceeded (default `MAX_RAW_IMAGE_BYTES`). */
  targetRawBytes?: number;
  /** Desired base64 length ceiling; triggers downscale when exceeded (default `MAX_BASE64_IMAGE_BYTES`). */
  targetBase64Bytes?: number;
  /** Desired longest-edge dimension; triggers downscale when exceeded (default `MAX_IMAGE_SIDE`). */
  targetMaxDimension?: number;
  /** Hard refusal ceiling for raw bytes after any downscale attempt (default `MAX_RAW_IMAGE_BYTES`). */
  hardMaxRawBytes?: number;
  /** Hard refusal ceiling for base64 length after any downscale attempt (default `MAX_BASE64_IMAGE_BYTES`). */
  hardMaxBase64Bytes?: number;
  /** Hard refusal ceiling for longest side after any downscale attempt (default `MAX_IMAGE_SIDE`). */
  hardMaxDimension?: number;
  /** Optional `[x1, y1, x2, y2]` crop applied in original pixels BEFORE any downscale. */
  region?: readonly [number, number, number, number];
  /** Optional external image processor for resizing/cropping non-PNG formats. */
  processor?: ImageProcessor;
}

export type PrepareImageResult =
  | {
      ok: true;
      mediaType: SupportedImageMediaType;
      base64: string;
      rawBytes: number;
      width: number;
      height: number;
      origWidth: number;
      origHeight: number;
      scaleInfo: ScaleInfo | null;
      cropOffset: CropOffset | null;
      scaleNote: string | null;
    }
  | {
      ok: false;
      reason:
        | 'empty'
        | 'not_image'
        | 'unsupported_format'
        | 'malformed'
        | 'too_large'
        | 'invalid_region'
        | 'crop_unsupported';
      message: string;
    };

function base64LengthOf(rawBytes: number): number {
  return Math.ceil(rawBytes / 3) * 4;
}

/**
 * Validates, optionally crops, and if needed downscales an image so it fits the model's payload
 * and dimension limits. Fails closed rather than returning an oversized or corrupt image.
 */
export async function prepareImageForModel(
  inputBytes: Buffer,
  options: PrepareImageOptions = {},
): Promise<PrepareImageResult> {
  const sniffed = sniffImageBytes(inputBytes);
  if (!sniffed.ok) {
    return {
      ok: false,
      reason: sniffed.reason === 'too_large_dimensions' ? 'too_large' : sniffed.reason,
      message: sniffed.message,
    };
  }

  let bytes = inputBytes;
  let mediaType: SupportedImageMediaType = sniffed.mediaType;
  let width = sniffed.width;
  let height = sniffed.height;
  let cropOffset: CropOffset | null = null;
  let decodedPng: RawPngImage | null | undefined;

  const getDecodedPng = (): RawPngImage | null => {
    if (decodedPng !== undefined) return decodedPng;
    decodedPng = mediaType === 'image/png' ? decodePng(bytes) : null;
    return decodedPng;
  };

  // Apply crop BEFORE any downscale so zoomed regions keep full original resolution.
  if (options.region) {
    if (options.processor?.crop) {
      const cropped = await options.processor.crop(bytes, mediaType, options.region);
      if (!cropped) {
        return { ok: false, reason: 'invalid_region', message: 'Failed to crop requested image region.' };
      }
      bytes = cropped.bytes;
      mediaType = cropped.mediaType;
      width = cropped.width;
      height = cropped.height;
      cropOffset = cropped.offset;
      decodedPng = undefined;
    } else if (mediaType === 'image/png') {
      const decoded = getDecodedPng();
      if (!decoded) {
        return {
          ok: false,
          reason: 'crop_unsupported',
          message:
            'Region cropping is only available for standard 8-bit PNG images here; retry without the region parameter.',
        };
      }
      const cropped = cropPng(decoded, options.region);
      if (!cropped.ok) {
        return { ok: false, reason: 'invalid_region', message: cropped.message };
      }
      decodedPng = cropped.image;
      bytes = encodePng(cropped.image);
      width = cropped.image.width;
      height = cropped.image.height;
      cropOffset = cropped.offset;
    } else {
      return {
        ok: false,
        reason: 'crop_unsupported',
        message: `Region cropping is not available for ${mediaType} images without an image processor; retry without region.`,
      };
    }
  }

  const origWidth = width;
  const origHeight = height;

  const targetRawBytes = options.targetRawBytes ?? MAX_RAW_IMAGE_BYTES;
  const targetBase64Bytes = options.targetBase64Bytes ?? MAX_BASE64_IMAGE_BYTES;
  const targetMaxDimension = options.targetMaxDimension ?? MAX_IMAGE_SIDE;
  const hardMaxRawBytes = Math.max(targetRawBytes, options.hardMaxRawBytes ?? MAX_RAW_IMAGE_BYTES);
  const hardMaxBase64Bytes = Math.max(
    targetBase64Bytes,
    options.hardMaxBase64Bytes ?? MAX_BASE64_IMAGE_BYTES,
  );
  const hardMaxDimension = Math.max(targetMaxDimension, options.hardMaxDimension ?? MAX_IMAGE_SIDE);

  const needsResize = () =>
    bytes.length > targetRawBytes ||
    base64LengthOf(bytes.length) > targetBase64Bytes ||
    Math.max(width, height) > targetMaxDimension;

  let scaleInfo: ScaleInfo | null = null;

  if (needsResize()) {
    if (options.processor?.resize) {
      const resized = await options.processor.resize(bytes, mediaType, {
        maxDimension: targetMaxDimension,
        maxBase64Bytes: targetBase64Bytes,
        maxRawBytes: targetRawBytes,
      });
      if (resized) {
        bytes = resized.bytes;
        mediaType = resized.mediaType;
        width = resized.width;
        height = resized.height;
        if (width !== origWidth || height !== origHeight) {
          scaleInfo = { origWidth, origHeight, newWidth: width, newHeight: height };
        }
      }
    } else if (mediaType === 'image/png') {
      const decoded = getDecodedPng();
      if (decoded) {
        let current = decoded;
        // First fit inside targetMaxDimension if the long edge exceeds it.
        const longEdge = Math.max(current.width, current.height);
        if (longEdge > targetMaxDimension) {
          const ratio = targetMaxDimension / longEdge;
          current = resizePng(
            current,
            Math.max(1, Math.round(current.width * ratio)),
            Math.max(1, Math.round(current.height * ratio)),
          );
          bytes = encodePng(current);
          width = current.width;
          height = current.height;
        }
        // If still over byte budget, progressively halve (aspect-preserving, 64px floor) up to 4 times.
        for (let attempt = 0; attempt < 4 && needsResize(); attempt += 1) {
          let nextW = Math.max(Math.floor(current.width * 0.5), 64);
          let nextH = Math.max(Math.floor(current.height * 0.5), 64);
          if (nextW === 64 && current.width > 0) {
            nextH = Math.max(Math.floor(current.height * (64 / current.width)), 64);
          } else if (nextH === 64 && current.height > 0) {
            nextW = Math.max(Math.floor(current.width * (64 / current.height)), 64);
          }
          if (nextW >= current.width && nextH >= current.height) break;
          current = resizePng(current, nextW, nextH);
          bytes = encodePng(current);
          width = current.width;
          height = current.height;
        }
        if (width !== origWidth || height !== origHeight) {
          scaleInfo = { origWidth, origHeight, newWidth: width, newHeight: height };
        }
      }
    }
  }

  const base64 = bytes.toString('base64');
  if (
    bytes.length > hardMaxRawBytes ||
    base64.length > hardMaxBase64Bytes ||
    Math.max(width, height) > hardMaxDimension
  ) {
    return {
      ok: false,
      reason: 'too_large',
      message:
        `Image is too large (${width}x${height}, ${(bytes.length / (1024 * 1024)).toFixed(2)} MB; ` +
        `limit ${hardMaxDimension} px and ${(hardMaxRawBytes / (1024 * 1024)).toFixed(2)} MB).`,
    };
  }

  return {
    ok: true,
    mediaType,
    base64,
    rawBytes: bytes.length,
    width,
    height,
    origWidth,
    origHeight,
    scaleInfo,
    cropOffset,
    scaleNote: buildImageScaleNote(scaleInfo, cropOffset),
  };
}
