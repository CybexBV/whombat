/**
 * Extracts embedded scan images from a PDF without native canvas dependencies so scanned PDFs work across every
 * model engine and provider (Hermes, Digger, Claude, ChatGPT, Local vision models):
 * - Direct JPEG image XObjects (`/Filter /DCTDecode`): extracts the raw JPEG bytes verbatim.
 * - Deflated raster image XObjects (`/Filter /FlateDecode` with RGB or Grayscale 8-bit pixels): inflates with bounded
 *   output size and encodes as PNG via `pngjs`.
 * Bounded by page count and output size so hostile or oversized PDFs stay fast and safe.
 */
import { inflateSync } from 'node:zlib';
import { PNG } from 'pngjs';

/** At most this many embedded page images are sent to the model for one scanned PDF. */
export const PDF_AI_MAX_IMAGES = 4;
/** Largest single image sent to the model (3.5 MiB, comfortably inside provider image limits). */
export const PDF_AI_MAX_IMAGE_BYTES = 3_500_000;
/** Largest decoded raster pixel buffer accepted for FlateDecode image XObjects (~24 MiB RGB). */
const MAX_DECODED_PIXELS_BYTES = 24 * 1024 * 1024;
/** Minimum pixel dimension for a scan image (skips tiny 1px spacers and micro icons). */
const MIN_SCAN_DIM = 8;

export interface ExtractedPdfImage {
  /** 1-based sequence number of the extracted image. */
  index: number;
  mediaType: 'image/jpeg' | 'image/png';
  ext: 'jpg' | 'png';
  bytes: Buffer;
}

/** Finds the byte offset of `needle` inside `buf` starting at `from`. */
function indexOfBytes(buf: Buffer, needle: Buffer, from: number): number {
  return buf.indexOf(needle, from);
}

const STREAM_MARKER = Buffer.from('stream');
const ENDSTREAM_MARKER = Buffer.from('endstream');

/** Extracts a numeric value for `/Key <int>` from a PDF dictionary string. */
function pdfInt(dict: string, key: string): number | null {
  const m = new RegExp(`/${key}\\s+(\\d+)`).exec(dict);
  if (!m?.[1]) return null;
  const n = Number(m[1]);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** Extracts raw JPEG or FlateDecode bitmap image XObjects embedded in a PDF buffer. */
export function extractPdfImages(
  pdfBytes: Uint8Array,
  maxImages: number = PDF_AI_MAX_IMAGES,
): ExtractedPdfImage[] {
  const buf = Buffer.isBuffer(pdfBytes) ? pdfBytes : Buffer.from(pdfBytes);
  if (buf.byteLength < 32) return [];
  const out: ExtractedPdfImage[] = [];
  let pos = 0;

  while (pos < buf.byteLength && out.length < maxImages) {
    const streamIdx = indexOfBytes(buf, STREAM_MARKER, pos);
    if (streamIdx < 0) break;
    // Skip `endstream` hits and ensure `stream` is followed by CR/LF or LF.
    const prevByte = streamIdx > 0 ? buf[streamIdx - 1] : 0;
    const afterIdx = streamIdx + STREAM_MARKER.length;
    const nextByte = buf[afterIdx];
    const nextNextByte = buf[afterIdx + 1];
    let dataStart = -1;
    if (prevByte !== 0x64) {
      // 'd' from 'endstream'
      if (nextByte === 0x0d && nextNextByte === 0x0a) dataStart = afterIdx + 2;
      else if (nextByte === 0x0a) dataStart = afterIdx + 1;
    }
    if (dataStart < 0) {
      pos = afterIdx;
      continue;
    }

    const endIdx = indexOfBytes(buf, ENDSTREAM_MARKER, dataStart);
    if (endIdx < 0) break;
    pos = endIdx + ENDSTREAM_MARKER.length;

    // Read the dictionary immediately preceding `stream` (bounded window of 2 KiB).
    const dictStart = Math.max(0, streamIdx - 2048);
    const dictRegion = buf.subarray(dictStart, streamIdx).toString('latin1');
    const lastOpen = dictRegion.lastIndexOf('<<');
    if (lastOpen < 0) continue;
    const dict = dictRegion.slice(lastOpen);
    if (!/\/Subtype\s*\/Image\b/.test(dict)) continue;

    // Trim trailing CR/LF before `endstream`.
    let dataEnd = endIdx;
    while (dataEnd > dataStart && (buf[dataEnd - 1] === 0x0a || buf[dataEnd - 1] === 0x0d)) dataEnd--;
    const declaredLen = pdfInt(dict, 'Length');
    const rawEnd =
      declaredLen !== null && dataStart + declaredLen <= endIdx ? dataStart + declaredLen : dataEnd;
    if (rawEnd <= dataStart) continue;
    const raw = buf.subarray(dataStart, rawEnd);

    const width = pdfInt(dict, 'Width');
    const height = pdfInt(dict, 'Height');
    if (width !== null && height !== null && (width < MIN_SCAN_DIM || height < MIN_SCAN_DIM)) continue;

    // Case 1: JPEG (`/DCTDecode`) — pass raw JPEG bytes directly.
    if (/\/DCTDecode\b/.test(dict) && !/\/FlateDecode\b/.test(dict)) {
      if (raw.byteLength > PDF_AI_MAX_IMAGE_BYTES) continue;
      // Validate JPEG SOI marker (`FF D8`).
      if (raw[0] === 0xff && raw[1] === 0xd8) {
        out.push({
          index: out.length + 1,
          mediaType: 'image/jpeg',
          ext: 'jpg',
          bytes: Buffer.from(raw),
        });
      }
      continue;
    }

    // Case 2: FlateDecode 8-bit RGB or Grayscale raster image — decode and write PNG.
    if (/\/FlateDecode\b/.test(dict) && !/\/DCTDecode\b/.test(dict) && width && height) {
      const bpc = pdfInt(dict, 'BitsPerComponent') ?? 8;
      if (bpc !== 8) continue;
      const isRgb = /\/DeviceRGB\b/.test(dict);
      const isGray = /\/DeviceGray\b/.test(dict);
      if (!isRgb && !isGray) continue;
      const channels = isRgb ? 3 : 1;
      const expected = width * height * channels;
      if (expected <= 0 || expected > MAX_DECODED_PIXELS_BYTES) continue;
      let pixels: Buffer;
      try {
        pixels = inflateSync(raw, { maxOutputLength: MAX_DECODED_PIXELS_BYTES });
      } catch {
        continue;
      }
      if (pixels.byteLength < expected) continue;
      const png = new PNG({ width, height });
      for (let i = 0; i < width * height; i++) {
        const dst = i * 4;
        if (isRgb) {
          const src = i * 3;
          png.data[dst] = pixels[src] ?? 0;
          png.data[dst + 1] = pixels[src + 1] ?? 0;
          png.data[dst + 2] = pixels[src + 2] ?? 0;
          png.data[dst + 3] = 255;
        } else {
          const g = pixels[i] ?? 0;
          png.data[dst] = g;
          png.data[dst + 1] = g;
          png.data[dst + 2] = g;
          png.data[dst + 3] = 255;
        }
      }
      const encoded = PNG.sync.write(png);
      if (encoded.byteLength > PDF_AI_MAX_IMAGE_BYTES) continue;
      out.push({
        index: out.length + 1,
        mediaType: 'image/png',
        ext: 'png',
        bytes: encoded,
      });
    }
  }

  return out;
}
