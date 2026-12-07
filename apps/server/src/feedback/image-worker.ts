/**
 * Decoding and re-encoding a feedback screenshot (docs/decisions/feedback.md FB-08, FB-F02), an attachment's preview or
 * the smaller copy of a Finance photo an AI model is given (`finance/ai-reading/photo-copy.ts`), and the worker thread
 * that does it off the server's event loop and heap (`image-pool.ts` starts it).
 *
 * This module is loaded two ways: imported by the server (the functions below, for tests), and as a worker's entry
 * (`new Worker(url, {workerData: {role: IMAGE_WORKER_ROLE}})`): from source by Node's own type stripping (or tsx), and
 * from a release as `app/image-worker.mjs`, its own esbuild entry (scripts/package). So it imports only Node
 * built-ins and plain JavaScript packages, never a workspace package or a relative module, and uses only erasable
 * TypeScript.
 */
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { inflateSync } from 'node:zlib';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';

/** `workerData.role` of the image worker: the module only listens for jobs in a worker started with it. */
export const IMAGE_WORKER_ROLE = 'whombat-feedback-images';

export type ScreenshotType = 'image/png' | 'image/jpeg';

export interface ImageHeader {
  contentType: ScreenshotType;
  width: number;
  height: number;
}

/** A job as posted to the worker. */
export interface ImageJobMessage extends ImageHeader {
  id: number;
  bytes: Uint8Array;
  /** `FEEDBACK_IMAGE_MAX_PIXELS` (the header check already refused anything larger). */
  maxPixels: number;
  /** An attachment preview (managed runtime, MR-14): scale down to fit this many pixels a side. */
  thumbnailMaxEdge?: number;
  /** A copy for an AI model instead (`modelCopy`): a JPEG on white within these bounds. */
  fit?: ModelFit;
  /** Composite onto an opaque pure-white padded square PNG (product cutouts like Picnic). */
  squareOnWhite?: boolean;
  /** What a JPEG decode may allocate, for a job allowed more pixels than a screenshot (`JPEG_MAX_MEMORY_MB`). */
  maxMemoryMb?: number;
}

/** The bounds of a picture a model is given: its longer side, its pixels and its bytes as a JPEG. */
export interface ModelFit {
  maxSide: number;
  maxPixels: number;
  maxBytes: number;
}

/** The worker's answers: `ready` once it listens, then one per job. */
export type ImageWorkerReply =
  | { ready: true }
  | { id: number; ok: true; bytes: Uint8Array; width: number; height: number }
  | { id: number; ok: false; error: string };

/**
 * What a JPEG decode may allocate (jpeg-js's own accounting, typed arrays outside the worker's V8 heap). A 16 MP
 * baseline JPEG with three full-resolution components needs about 340 MB, four components (CMYK) about 450 MB: 512
 * fits every JPEG the header check lets through (`FEEDBACK_IMAGE_MAX_PIXELS`) and nothing much larger.
 */
export const JPEG_MAX_MEMORY_MB = 512;
export const JPEG_QUALITY = 90;
/** Previews are for looking at, not keeping: a lower JPEG quality. */
export const PREVIEW_JPEG_QUALITY = 80;
/** A model's copy: sharp enough for small print. */
export const MODEL_JPEG_QUALITY = 85;
/** Tries at a smaller size when a model's copy comes out over its bytes. */
const MODEL_COPY_TRIES = 4;

/**
 * Scales RGBA pixels down to fit `maxEdge` a side (never up), averaging each output pixel's source box (area
 * filter, alpha-weighted so transparent pixels don't darken edges). Pure; runs in the worker.
 */
export function downscaleRgba(
  data: Uint8Array,
  width: number,
  height: number,
  maxEdge: number,
): { data: Uint8Array; width: number; height: number } {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  if (w === width && h === height) return { data, width, height };
  const out = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor((y * height) / h);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * height) / h));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor((x * width) / w);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * width) / w));
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let n = 0;
      for (let sy = y0; sy < y1; sy++) {
        let i = (sy * width + x0) * 4;
        for (let sx = x0; sx < x1; sx++, i += 4) {
          const alpha = data[i + 3] as number;
          r += (data[i] as number) * alpha;
          g += (data[i + 1] as number) * alpha;
          b += (data[i + 2] as number) * alpha;
          a += alpha;
          n++;
        }
      }
      const o = (y * w + x) * 4;
      if (a > 0) {
        out[o] = Math.round(r / a);
        out[o + 1] = Math.round(g / a);
        out[o + 2] = Math.round(b / a);
      }
      out[o + 3] = Math.round(a / n);
    }
  }
  return { data: out, width: w, height: h };
}

/**
 * A JPEG's Exif orientation (1 to 8; 1, upright, when it has none): a phone stores a portrait photo sideways and says
 * so here. Only the segments before the image data are read.
 */
export function jpegOrientation(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 2;
  while (at + 4 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1] as number;
    if (marker === 0xda || marker === 0xd9) break;
    const length = view.getUint16(at + 2);
    const start = at + 4;
    const end = at + 2 + length;
    if (length < 2 || end > bytes.length) break;
    const exif = String.fromCharCode(...bytes.subarray(start, Math.min(start + 6, end)));
    if (marker === 0xe1 && exif === 'Exif\0\0' && end - start >= 14) {
      const tiff = start + 6;
      const little = bytes[tiff] === 0x49;
      const ifd = tiff + view.getUint32(tiff + 4, little);
      if (ifd + 2 > end) return 1;
      const count = view.getUint16(ifd, little);
      for (let i = 0; i < count; i++) {
        const entry = ifd + 2 + i * 12;
        if (entry + 12 > end) break;
        if (view.getUint16(entry, little) !== 0x0112) continue;
        const value = view.getUint16(entry + 8, little);
        return value >= 1 && value <= 8 ? value : 1;
      }
      return 1;
    }
    at = end;
  }
  return 1;
}

/** RGBA pixels turned upright as an Exif orientation says (mirrored and/or turned in steps of 90°). */
export function orientRgba(
  data: Uint8Array,
  width: number,
  height: number,
  orientation: number,
): { data: Uint8Array; width: number; height: number } {
  if (orientation <= 1 || orientation > 8) return { data, width, height };
  const swaps = orientation >= 5;
  const w = swaps ? height : width;
  const h = swaps ? width : height;
  const out = new Uint8Array(data.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let dx = x;
      let dy = y;
      if (orientation === 2) dx = width - 1 - x;
      else if (orientation === 3) [dx, dy] = [width - 1 - x, height - 1 - y];
      else if (orientation === 4) dy = height - 1 - y;
      else if (orientation === 5) [dx, dy] = [y, x];
      else if (orientation === 6) [dx, dy] = [height - 1 - y, x];
      else if (orientation === 7) [dx, dy] = [height - 1 - y, width - 1 - x];
      else if (orientation === 8) [dx, dy] = [y, width - 1 - x];
      out.set(data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4), (dy * w + dx) * 4);
    }
  }
  return { data: out, width: w, height: h };
}

/**
 * Composites RGBA pixels centered onto an opaque pure-white (`#FFFFFF`) square with light breathing padding so
 * transparent product cutouts (like Picnic groceries) stay bright and uncropped in both light and dark themes.
 */
export function squareOnWhiteRgba(
  data: Uint8Array,
  width: number,
  height: number,
  maxEdge?: number,
): { data: Uint8Array; width: number; height: number } {
  const padRatio = 0.08;
  const innerLimit = maxEdge ? Math.max(1, Math.floor(maxEdge / (1 + padRatio * 2))) : undefined;
  const scaled = innerLimit ? downscaleRgba(data, width, height, innerLimit) : { data, width, height };
  const longest = Math.max(scaled.width, scaled.height);
  const pad = Math.max(2, Math.round(longest * padRatio));
  const side = maxEdge ? Math.min(maxEdge, longest + pad * 2) : longest + pad * 2;
  const out = new Uint8Array(side * side * 4);
  out.fill(255);
  const ox = Math.floor((side - scaled.width) / 2);
  const oy = Math.floor((side - scaled.height) / 2);
  for (let y = 0; y < scaled.height; y++) {
    const dy = oy + y;
    if (dy < 0 || dy >= side) continue;
    for (let x = 0; x < scaled.width; x++) {
      const dx = ox + x;
      if (dx < 0 || dx >= side) continue;
      const si = (y * scaled.width + x) * 4;
      const di = (dy * side + dx) * 4;
      const a = (scaled.data[si + 3] as number) / 255;
      out[di] = Math.round((scaled.data[si] as number) * a + 255 * (1 - a));
      out[di + 1] = Math.round((scaled.data[si + 1] as number) * a + 255 * (1 - a));
      out[di + 2] = Math.round((scaled.data[si + 2] as number) * a + 255 * (1 - a));
      out[di + 3] = 255;
    }
  }
  return { data: out, width: side, height: side };
}

/**
 * A copy of RGBA pixels a model can be given: scaled down (never up) to fit `fit`'s side and pixels, laid on white (a
 * screenshot's transparency would turn black in a JPEG), turned upright as `orientation` says, and saved as JPEG;
 * scaled down further while it is over `fit.maxBytes`. Throws when it can't be made to fit. Pure; runs in the worker.
 */
export function modelCopy(
  data: Uint8Array,
  width: number,
  height: number,
  fit: ModelFit,
  orientation = 1,
): { bytes: Buffer; width: number; height: number } {
  let pixels = Math.min(fit.maxPixels, width * height);
  for (let i = 0; i < MODEL_COPY_TRIES; i++) {
    const scale = Math.min(1, fit.maxSide / Math.max(width, height), Math.sqrt(pixels / (width * height)));
    const small = downscaleRgba(
      data,
      width,
      height,
      Math.max(1, Math.floor(Math.max(width, height) * scale)),
    );
    const rgba = small.data === data ? new Uint8Array(data) : small.data;
    for (let o = 0; o < rgba.length; o += 4) {
      const alpha = (rgba[o + 3] as number) / 255;
      for (let c = 0; c < 3; c++)
        rgba[o + c] = Math.round((rgba[o + c] as number) * alpha + 255 * (1 - alpha));
      rgba[o + 3] = 255;
    }
    const upright = orientRgba(rgba, small.width, small.height, orientation);
    const out = jpeg.encode(
      { width: upright.width, height: upright.height, data: upright.data as never },
      MODEL_JPEG_QUALITY,
    );
    if (out.data.length <= fit.maxBytes)
      return { bytes: Buffer.from(out.data), width: upright.width, height: upright.height };
    // Bytes grow about with pixels: aim a little under what fits.
    pixels = Math.floor(small.width * small.height * (fit.maxBytes / out.data.length) * 0.9);
  }
  throw new Error('too large for a model');
}

/**
 * A PNG up to the end of its IEND chunk: bytes appended after the image (a polyglot's payload) are dropped, not
 * decoded. Throws when the chunks don't walk to an IEND inside the buffer (truncated or malformed).
 */
export function pngThroughIend(bytes: Buffer): Buffer {
  let at = 8;
  while (at + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString('latin1', at + 4, at + 8);
    const end = at + 12 + length;
    if (end > bytes.length) break;
    if (type === 'IEND') return bytes.subarray(0, end);
    at = end;
  }
  throw new Error('png without IEND');
}

const PNG_CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

/**
 * pngjs bounds the inflated size of a non-interlaced PNG by its dimensions, but inflates an interlaced one without a
 * limit: a small interlaced file could expand to gigabytes. Its image data is inflated here first with an output cap
 * (twice the non-interlaced size covers Adam7's extra filter bytes), so a bomb fails before pngjs sees it.
 */
export function checkInterlacedPng(png: Buffer): void {
  if (png.length < 33 || png[28] !== 1) return;
  const width = png.readUInt32BE(16);
  const height = png.readUInt32BE(20);
  const depth = png[24] ?? 8;
  const channels = PNG_CHANNELS[png[25] ?? -1];
  if (!channels) throw new Error('png color type');
  const rowBytes = Math.ceil((width * channels * depth) / 8) + 1;
  const bound = 2 * rowBytes * height + 64 * 1024;
  const data: Buffer[] = [];
  let at = 8;
  while (at + 12 <= png.length) {
    const length = png.readUInt32BE(at);
    const type = png.toString('latin1', at + 4, at + 8);
    if (type === 'IDAT') data.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  inflateSync(Buffer.concat(data), { maxOutputLength: bound });
}

/** Decodes and re-encodes one image; throws on anything malformed. Synchronous CPU work: runs in the worker. */
export function reencode(
  bytes: Buffer,
  header: ImageHeader,
  maxPixels: number,
  thumbnailMaxEdge?: number,
  options: { fit?: ModelFit; squareOnWhite?: boolean; maxMemoryMb?: number } = {},
): { bytes: Buffer; width: number; height: number } {
  if (header.contentType === 'image/png') {
    const whole = pngThroughIend(bytes);
    checkInterlacedPng(whole);
    const png = PNG.sync.read(whole, { checkCRC: true });
    if (png.width !== header.width || png.height !== header.height) throw new Error('png size mismatch');
    if (options.fit) return modelCopy(png.data, png.width, png.height, options.fit);
    if (options.squareOnWhite) {
      const sq = squareOnWhiteRgba(png.data, png.width, png.height, thumbnailMaxEdge);
      const target = new PNG({ width: sq.width, height: sq.height });
      target.data = Buffer.from(sq.data.buffer, sq.data.byteOffset, sq.data.byteLength);
      const out = PNG.sync.write(target, {
        colorType: 2,
        inputColorType: 6,
        bitDepth: 8,
        inputHasAlpha: true,
      });
      return { bytes: out, width: sq.width, height: sq.height };
    }
    if (thumbnailMaxEdge) {
      const small = downscaleRgba(png.data, png.width, png.height, thumbnailMaxEdge);
      const target = new PNG({ width: small.width, height: small.height });
      target.data = Buffer.from(small.data.buffer, small.data.byteOffset, small.data.byteLength);
      const out = PNG.sync.write(target, {
        colorType: 6,
        inputColorType: 6,
        bitDepth: 8,
        inputHasAlpha: true,
      });
      return { bytes: out, width: small.width, height: small.height };
    }
    const out = PNG.sync.write(png, { colorType: 6, inputColorType: 6, bitDepth: 8, inputHasAlpha: true });
    return { bytes: out, width: png.width, height: png.height };
  }
  const raw = jpeg.decode(bytes, {
    useTArray: true,
    formatAsRGBA: true,
    tolerantDecoding: false,
    maxResolutionInMP: Math.ceil(maxPixels / 1_000_000),
    maxMemoryUsageInMB: options.maxMemoryMb ?? JPEG_MAX_MEMORY_MB,
  });
  if (raw.width !== header.width || raw.height !== header.height) throw new Error('jpeg size mismatch');
  if (raw.data.length !== raw.width * raw.height * 4) throw new Error('jpeg data truncated');
  if (options.fit) return modelCopy(raw.data, raw.width, raw.height, options.fit, jpegOrientation(bytes));
  if (options.squareOnWhite) {
    const upright = orientRgba(raw.data, raw.width, raw.height, jpegOrientation(bytes));
    const sq = squareOnWhiteRgba(upright.data, upright.width, upright.height, thumbnailMaxEdge);
    const target = new PNG({ width: sq.width, height: sq.height });
    target.data = Buffer.from(sq.data.buffer, sq.data.byteOffset, sq.data.byteLength);
    const out = PNG.sync.write(target, {
      colorType: 2,
      inputColorType: 6,
      bitDepth: 8,
      inputHasAlpha: true,
    });
    return { bytes: out, width: sq.width, height: sq.height };
  }
  if (thumbnailMaxEdge) {
    const small = downscaleRgba(raw.data, raw.width, raw.height, thumbnailMaxEdge);
    const out = jpeg.encode(
      { width: small.width, height: small.height, data: small.data as never },
      PREVIEW_JPEG_QUALITY,
    );
    return { bytes: Buffer.from(out.data), width: small.width, height: small.height };
  }
  const out = jpeg.encode({ width: raw.width, height: raw.height, data: raw.data }, JPEG_QUALITY);
  return { bytes: Buffer.from(out.data), width: raw.width, height: raw.height };
}

function serve(port: NonNullable<typeof parentPort>): void {
  port.on('message', (job: ImageJobMessage) => {
    let reply: ImageWorkerReply;
    const transfer: ArrayBuffer[] = [];
    try {
      const input = Buffer.from(job.bytes.buffer, job.bytes.byteOffset, job.bytes.byteLength);
      const out = reencode(input, job, job.maxPixels, job.thumbnailMaxEdge, {
        ...(job.fit ? { fit: job.fit } : {}),
        ...(job.squareOnWhite ? { squareOnWhite: true } : {}),
        ...(job.maxMemoryMb ? { maxMemoryMb: job.maxMemoryMb } : {}),
      });
      // A buffer of its own (never Node's shared pool), so it can be transferred rather than copied.
      const bytes = new Uint8Array(out.bytes);
      transfer.push(bytes.buffer);
      reply = { id: job.id, ok: true, bytes, width: out.width, height: out.height };
    } catch (err) {
      reply = { id: job.id, ok: false, error: err instanceof Error ? err.message.slice(0, 200) : 'failed' };
    }
    port.postMessage(reply, transfer);
  });
  port.postMessage({ ready: true } satisfies ImageWorkerReply);
}

if (!isMainThread && parentPort && (workerData as { role?: unknown } | null)?.role === IMAGE_WORKER_ROLE)
  serve(parentPort);
