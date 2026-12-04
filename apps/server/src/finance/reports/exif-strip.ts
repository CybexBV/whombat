/**
 * The period package's copies of originals: photos lose their metadata (EXIF, XMP, comments, GPS) on the way out, while
 * the originals in the archive stay byte for byte as they are (FIN-20). Only the copy streamed into the ZIP passes
 * through these read-only transforms, each without holding the file in memory:
 *
 * - JPEG: drops APP1 (EXIF, XMP), every APP0 but the JFIF header (a JFXX thumbnail can be a JPEG with its own EXIF),
 *   non-ICC APP2, APP3..APP13, APP15 and comments, keeping JFIF, the ICC profile, Adobe's APP14 and every image byte. A photo turned by its EXIF Orientation keeps it, in a new APP1 that holds only
 *   that tag, so it still shows upright.
 * - PNG: keeps the chunks that make up the image and its colours, and drops every other ancillary chunk (`eXIf`, text,
 *   time, private chunks); an `eXIf` Orientation is kept the same way.
 * - WebP: keeps the image, animation, alpha and ICC chunks inside the RIFF size, drops EXIF, XMP, unknown chunks and
 *   bytes after the RIFF container, fixes the RIFF size and `VP8X` flags; an EXIF Orientation is kept the same way.
 * - HEIC and AVIF: `heif-strip.ts`.
 *
 * What a file is comes from its first bytes (a HEIC is often stored as `application/octet-stream`), not only from its
 * stored type. A photo is read through its cleaner once before its entry starts (`preparePackageCopy`), so one that
 * can't be cleaned (an image format Whombat can't clean, or a broken file) is left out of the package with a reason in
 * the manifest instead of going out with its metadata. Every other file passes through byte for byte.
 */
import { crc32 } from 'node:zlib';
import {
  abortError,
  type ByteSource,
  CannotClean,
  ChunkReader,
  destroySource,
  withSignal,
} from './chunk-reader';
import { type HeifPlan, isHeif, planHeif, writeHeif } from './heif-strip';

export { CannotClean } from './chunk-reader';

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** PNG's image chunks and the ancillary chunks about colour, transparency, size and animation: nothing about who or where. */
const PNG_KEEP = new Set([
  'IHDR',
  'PLTE',
  'IDAT',
  'IEND',
  'tRNS',
  'cHRM',
  'gAMA',
  'iCCP',
  'sBIT',
  'sRGB',
  'cICP',
  'mDCV',
  'mDCv',
  'cLLI',
  'cLLi',
  'bKGD',
  'hIST',
  'pHYs',
  'sPLT',
  'acTL',
  'fcTL',
  'fdAT',
]);
/** WebP's image, alpha, animation and colour profile chunks. */
const WEBP_KEEP = new Set(['VP8 ', 'VP8L', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);
const ICC_PROFILE_PREFIX = Buffer.from('ICC_PROFILE\0', 'ascii');
const JFIF_PREFIX = Buffer.from('JFIF\0', 'ascii');
/** An EXIF block larger than this is dropped without looking for its Orientation. */
const EXIF_READ_MAX = 1024 * 1024;
/** How much of a file is read to tell what it is. */
const HEAD_BYTES = 64;

export interface ExifStripResult {
  stripped: boolean;
}

/** What a file is, for its copy in the package. */
export type FileKind = 'jpeg' | 'png' | 'webp' | 'heif' | 'uncleanable' | 'plain';

const startsWith = (head: Buffer, bytes: readonly number[]) => bytes.every((b, i) => head[i] === b);

/**
 * What the file is, from its first bytes and its stored type: a photo Whombat cleans, an image format that can carry
 * metadata Whombat can't take out (TIFF and the camera raw files built on it, GIF, JPEG 2000, JPEG XL, an image of an
 * unknown kind), or a file that isn't a photo.
 */
export function fileKindOf(head: Buffer, mediaType: string): FileKind {
  if (startsWith(head, [0xff, 0xd8, 0xff])) return 'jpeg';
  if (startsWith(head, [...PNG_SIG])) return 'png';
  if (head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (isHeif(head)) return 'heif';
  const base = mediaType.split(';')[0]?.trim().toLowerCase() ?? '';
  // Any other ISO-BMFF `ftyp` container (e.g. an unlisted HEIF brand or Canon CR3 raw) fails closed unless it is video/audio.
  if (head.length >= 12 && head.toString('latin1', 4, 8) === 'ftyp') {
    if (!base.startsWith('video/') && !base.startsWith('audio/')) return 'uncleanable';
  }
  const ascii = head.toString('latin1', 0, 12);
  if (
    ascii.startsWith('II*\0') ||
    ascii.startsWith('MM\0*') ||
    ascii.startsWith('II+\0') ||
    ascii.startsWith('MM\0+') ||
    ascii.startsWith('IIRO') ||
    ascii.startsWith('IIRS') ||
    ascii.startsWith('MMOR') ||
    ascii.startsWith('IIU\0') ||
    head.toString('latin1', 0, 16) === 'FUJIFILMCCD-RAW ' ||
    ascii.startsWith('GIF8') ||
    startsWith(head, [0x00, 0x00, 0x00, 0x0c, 0x6a, 0x50, 0x20, 0x20]) ||
    startsWith(head, [0xff, 0x4f, 0xff, 0x51]) ||
    startsWith(head, [0xff, 0x0a]) ||
    ascii.startsWith('\0\0\0\x0cJXL ')
  )
    return 'uncleanable';
  // A bitmap, an icon or a drawing carries no camera metadata.
  if (base === 'image/bmp' || base === 'image/x-icon' || base === 'image/svg+xml') return 'plain';
  if (base.startsWith('image/')) return 'uncleanable';
  return 'plain';
}

/* Orientation ------------------------------------------------------------------------------------------------------- */

/** The Orientation (IFD0 tag 0x0112) of an EXIF TIFF block, and its byte order; null without one. */
export function exifOrientation(tiff: Buffer): { orientation: number; littleEndian: boolean } | null {
  if (tiff.length < 8) return null;
  const order = tiff.toString('latin1', 0, 2);
  const le = order === 'II';
  if (!le && order !== 'MM') return null;
  const u16 = (o: number) => (le ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
  const u32 = (o: number) => (le ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o));
  if (u16(2) !== 42) return null;
  const ifd = u32(4);
  if (ifd < 8 || ifd + 2 > tiff.length) return null;
  const count = u16(ifd);
  for (let i = 0; i < count; i++) {
    const e = ifd + 2 + i * 12;
    if (e + 12 > tiff.length) return null;
    if (u16(e) !== 0x0112) continue;
    if (u16(e + 2) !== 3 || u32(e + 4) < 1) return null;
    const v = u16(e + 8);
    return v >= 1 && v <= 8 ? { orientation: v, littleEndian: le } : null;
  }
  return null;
}

/** An EXIF TIFF block holding only an Orientation tag, in the byte order the original used. */
export function orientationTiff(orientation: number, littleEndian: boolean): Buffer {
  const b = Buffer.alloc(26);
  b.write(littleEndian ? 'II' : 'MM', 0, 'latin1');
  const w16 = (v: number, o: number) => (littleEndian ? b.writeUInt16LE(v, o) : b.writeUInt16BE(v, o));
  const w32 = (v: number, o: number) => (littleEndian ? b.writeUInt32LE(v, o) : b.writeUInt32BE(v, o));
  w16(42, 2);
  w32(8, 4); // IFD0 right after the header
  w16(1, 8); // one entry
  w16(0x0112, 10); // Orientation
  w16(3, 12); // SHORT
  w32(1, 14); // one value
  w16(orientation, 18); // the value, left in its 4-byte field
  w32(0, 22); // no next IFD
  return b;
}

const EXIF_HEADER = Buffer.from('Exif\0\0', 'latin1');

/** The Orientation to keep from an EXIF block (with or without its `Exif\0\0` header); null when it is upright. */
function orientationToKeep(exif: Buffer): Buffer | null {
  const tiff = exif.subarray(0, 4).equals(EXIF_HEADER.subarray(0, 4)) ? exif.subarray(6) : exif;
  const found = exifOrientation(tiff);
  if (!found || found.orientation === 1) return null;
  return orientationTiff(found.orientation, found.littleEndian);
}

/* JPEG ---------------------------------------------------------------------------------------------------------------- */

/**
 * Entropy-coded scan data, copied in bulk up to the next marker that isn't a stuffed byte (`FF 00`) or a restart
 * (`FF D0`..`FF D7`). Returns true positioned at that marker's `FF`, false at the end of the file.
 */
async function* scanData(reader: ChunkReader): AsyncGenerator<Uint8Array, boolean> {
  for (;;) {
    const avail = reader.peekAvailable();
    if (avail.length < 2) {
      if (await reader.pullMore()) continue;
      if (avail.length > 0) {
        reader.advance(avail.length);
        yield avail;
      }
      return false;
    }
    let from = 0;
    let end = avail.length;
    let atMarker = false;
    for (;;) {
      const ff = avail.indexOf(0xff, from);
      if (ff === -1) break;
      if (ff === avail.length - 1) {
        end = ff; // the byte after it decides: read more first
        break;
      }
      const next = avail[ff + 1] as number;
      if (next === 0x00 || (next >= 0xd0 && next <= 0xd7)) {
        from = ff + 2;
        continue;
      }
      if (next === 0xff) {
        from = ff + 1; // fill bytes before a marker
        continue;
      }
      end = ff;
      atMarker = true;
      break;
    }
    if (end > 0) {
      const out = avail.subarray(0, end);
      reader.advance(end);
      yield out;
    }
    if (atMarker) return true;
  }
}

/** A JPEG without its metadata (see the header). Throws `CannotClean` on a layout it can't follow. */
export async function* stripJpegMetadata(
  source: ByteSource,
  result: ExifStripResult,
): AsyncGenerator<Uint8Array> {
  const reader = new ChunkReader(source);
  try {
    const soi = await reader.readExact(2);
    if (soi?.[0] !== 0xff || soi[1] !== 0xd8) throw new CannotClean('Not a JPEG.');
    yield soi;
    let orientationKept = false;

    for (;;) {
      // A marker: 0xFF, any fill bytes, then its code. A file that stops here was cut short: what came is all of it.
      const prefix = await reader.readExact(1);
      if (!prefix) return;
      if (prefix[0] !== 0xff) throw new CannotClean('Bytes outside any JPEG segment.');
      let next = await reader.readExact(1);
      while (next && next[0] === 0xff) next = await reader.readExact(1);
      if (!next) return;
      const marker = next[0] as number;

      if (marker === 0xd9) {
        yield Buffer.from([0xff, 0xd9]);
        // Whatever follows the image (a second picture, trailing metadata) stays out.
        if ((await reader.skipBytes(Number.MAX_SAFE_INTEGER)) > 0) result.stripped = true;
        return;
      }
      // Markers without a length (TEM, RST0..RST7, SOI).
      if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
        yield Buffer.from([0xff, marker]);
        continue;
      }

      const lenBuf = await reader.readExact(2);
      if (!lenBuf) return;
      const segLen = lenBuf.readUInt16BE(0);
      if (segLen < 2) throw new CannotClean('A JPEG segment shorter than its length field.');
      const payloadLen = segLen - 2;

      if (marker === 0xe1) {
        // EXIF or XMP: dropped. The first EXIF block's Orientation comes back alone, so the photo shows upright.
        const payload = await reader.readExact(payloadLen);
        result.stripped = true;
        if (!payload) return;
        if (!orientationKept && payload.subarray(0, 4).equals(EXIF_HEADER.subarray(0, 4))) {
          const tiff = orientationToKeep(payload);
          if (tiff) {
            orientationKept = true;
            const seg = Buffer.alloc(4 + EXIF_HEADER.length + tiff.length);
            seg.writeUInt16BE(0xffe1, 0);
            seg.writeUInt16BE(2 + EXIF_HEADER.length + tiff.length, 2);
            EXIF_HEADER.copy(seg, 4);
            tiff.copy(seg, 4 + EXIF_HEADER.length);
            yield seg;
          }
        }
        continue;
      }

      // APP3..APP13 (IPTC, Photoshop and others), APP15 and comments: dropped.
      if (marker === 0xfe || (marker >= 0xe3 && marker <= 0xed) || marker === 0xef) {
        await reader.skipBytes(payloadLen);
        result.stripped = true;
        continue;
      }

      // APP0: only the JFIF header stays. A JFXX extension holds a thumbnail, which can be a whole JPEG with its own
      // EXIF and GPS; it and any other APP0 (a camera's own block) go.
      // APP2: only an ICC colour profile stays; FlashPix, MPF and others go.
      if (marker === 0xe0 || marker === 0xe2) {
        const prefix = marker === 0xe0 ? JFIF_PREFIX : ICC_PROFILE_PREFIX;
        const head = await reader.readUpTo(Math.min(prefix.length, payloadLen));
        if (!(head.length === prefix.length && head.equals(prefix))) {
          await reader.skipBytes(payloadLen - head.length);
          result.stripped = true;
          continue;
        }
        yield Buffer.from([0xff, marker, lenBuf[0] as number, lenBuf[1] as number]);
        yield head;
        yield* reader.forwardBytes(payloadLen - head.length);
        continue;
      }

      yield Buffer.from([0xff, marker, lenBuf[0] as number, lenBuf[1] as number]);
      yield* reader.forwardBytes(payloadLen);
      // Start of Scan: its entropy-coded data follows the header.
      if (marker === 0xda && !(yield* scanData(reader))) return;
    }
  } finally {
    await reader.close();
  }
}

/* PNG ----------------------------------------------------------------------------------------------------------------- */

function pngChunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** A PNG without its metadata (see the header). Throws `CannotClean` on a layout it can't follow. */
export async function* stripPngMetadata(
  source: ByteSource,
  result: ExifStripResult,
): AsyncGenerator<Uint8Array> {
  const reader = new ChunkReader(source);
  try {
    const sig = await reader.readExact(8);
    if (!sig?.equals(PNG_SIG)) throw new CannotClean('Not a PNG.');
    yield sig;
    let orientationKept = false;

    for (;;) {
      const header = await reader.readUpTo(8);
      if (header.length < 8) return; // cut short
      const length = header.readUInt32BE(0);
      if (length > 0x7fffffff) throw new CannotClean('A PNG chunk longer than PNG allows.');
      const type = header.toString('latin1', 4, 8);
      const critical = (type.charCodeAt(0) & 0x20) === 0;
      if (type === 'eXIf') {
        result.stripped = true;
        if (!orientationKept && length <= EXIF_READ_MAX) {
          const data = await reader.readExact(length);
          await reader.skipBytes(4);
          const tiff = data ? orientationToKeep(data) : null;
          if (tiff) {
            orientationKept = true;
            yield pngChunk('eXIf', tiff);
          }
        } else {
          await reader.skipBytes(length + 4);
        }
        continue;
      }
      if (!PNG_KEEP.has(type) && !critical) {
        await reader.skipBytes(length + 4);
        result.stripped = true;
        continue;
      }
      yield header;
      yield* reader.forwardBytes(length + 4);
      if (type === 'IEND') {
        if ((await reader.skipBytes(Number.MAX_SAFE_INTEGER)) > 0) result.stripped = true;
        return;
      }
    }
  } finally {
    await reader.close();
  }
}

/* WebP ---------------------------------------------------------------------------------------------------------------- */

export interface WebpPlan {
  /** The RIFF size the copy gets. */
  riffSize: number;
  /** The Orientation-only EXIF chunk's data, written where the EXIF chunk was; null to drop EXIF whole. */
  orientation: Buffer | null;
}

interface WebpChunk {
  fourcc: string;
  size: number;
  padded: number;
}

/** Walks the chunks inside the RIFF size, refusing any that runs past it or past the file. */
async function* webpChunks(reader: ChunkReader): AsyncGenerator<WebpChunk, void> {
  const riff = await reader.readExact(12);
  if (riff?.toString('latin1', 0, 4) !== 'RIFF' || riff.toString('latin1', 8, 12) !== 'WEBP')
    throw new CannotClean('Not a WebP.');
  const riffSize = riff.readUInt32LE(4);
  if (riffSize < 4) throw new CannotClean('A WebP header shorter than WEBP.');
  const end = 8 + riffSize;
  while (reader.position < end) {
    if (reader.position + 8 > end) throw new CannotClean('A WebP chunk header runs past the RIFF size.');
    const ch = await reader.readExact(8);
    if (!ch) throw new CannotClean('A WebP file cut short.');
    const size = ch.readUInt32LE(4);
    const padded = size + (size & 1);
    if (reader.position + padded > end) throw new CannotClean('A WebP chunk runs past the RIFF size.');
    const at = reader.position;
    yield { fourcc: ch.toString('latin1', 0, 4), size, padded };
    // A caller that didn't read the chunk's data has it skipped here.
    if (reader.position < at + padded) {
      const left = at + padded - reader.position;
      if ((await reader.skipBytes(left)) < left) throw new CannotClean('A WebP file cut short.');
    }
  }
}

/** Pass one: the copy's RIFF size and the Orientation to keep. Throws `CannotClean` on a broken file. */
export async function planWebp(source: ByteSource): Promise<WebpPlan> {
  const reader = new ChunkReader(source);
  try {
    let riffSize = 4; // 'WEBP'
    let extended = false;
    let hasImage = false;
    let orientation: Buffer | null = null;
    for await (const ch of webpChunks(reader)) {
      if (ch.fourcc === 'VP8X') {
        if (ch.size < 1) throw new CannotClean('A VP8X chunk without its flags.');
        extended = true;
        riffSize += 8 + ch.padded;
      } else if (ch.fourcc === 'EXIF') {
        if (!orientation && extended && ch.size <= EXIF_READ_MAX) {
          const data = await reader.readExact(ch.size);
          orientation = data ? orientationToKeep(data) : null;
          if (orientation) riffSize += 8 + orientation.length;
        }
      } else if (WEBP_KEEP.has(ch.fourcc)) {
        if (ch.fourcc === 'VP8 ' || ch.fourcc === 'VP8L' || ch.fourcc === 'ANMF') hasImage = true;
        riffSize += 8 + ch.padded;
      }
    }
    if (!hasImage) throw new CannotClean('A WebP without image data.');
    // Consume trailing bytes after the RIFF container so pass one verifies the full file length too.
    await reader.skipBytes(Number.MAX_SAFE_INTEGER);
    return { riffSize, orientation };
  } finally {
    await reader.close();
  }
}

/** Pass two: the WebP with the plan applied (see the header). */
export async function* writeWebp(
  source: ByteSource,
  plan: WebpPlan,
  result: ExifStripResult,
): AsyncGenerator<Uint8Array> {
  const reader = new ChunkReader(source);
  try {
    const header = Buffer.alloc(12);
    header.write('RIFF', 0, 'latin1');
    header.writeUInt32LE(plan.riffSize, 4);
    header.write('WEBP', 8, 'latin1');
    yield header;
    let orientationWritten = false;
    for await (const ch of webpChunks(reader)) {
      const head = Buffer.alloc(8);
      head.write(ch.fourcc, 0, 'latin1');
      head.writeUInt32LE(ch.size, 4);
      if (ch.fourcc === 'VP8X') {
        const flags = await reader.readExact(1);
        if (!flags) throw new CannotClean('A WebP file cut short.');
        // EXIF (0x08) stays set only for the Orientation; XMP (0x04) goes.
        const kept = ((flags[0] as number) & ~(0x08 | 0x04)) | (plan.orientation ? 0x08 : 0);
        if (kept !== flags[0]) result.stripped = true;
        yield head;
        yield Buffer.from([kept]);
        yield* reader.forwardBytes(ch.padded - 1);
      } else if (ch.fourcc === 'EXIF' && plan.orientation && !orientationWritten) {
        orientationWritten = true;
        result.stripped = true;
        head.writeUInt32LE(plan.orientation.length, 4);
        yield head;
        yield plan.orientation; // 26 bytes: even, so no padding
      } else if (WEBP_KEEP.has(ch.fourcc)) {
        yield head;
        yield* reader.forwardBytes(ch.padded);
      } else {
        result.stripped = true;
      }
    }
    // Bytes after the RIFF container aren't part of the image.
    if ((await reader.skipBytes(Number.MAX_SAFE_INTEGER)) > 0) result.stripped = true;
  } finally {
    await reader.close();
  }
}

/* The package's copy ------------------------------------------------------------------------------------------------ */

type PhotoPlan =
  | { kind: 'jpeg' }
  | { kind: 'png' }
  | { kind: 'webp'; plan: WebpPlan }
  | { kind: 'heif'; plan: HeifPlan };

/** Reads a cleaner's output through, only to see that the photo can be cleaned. */
async function drain(source: AsyncIterable<Uint8Array>): Promise<number> {
  let bytes = 0;
  for await (const chunk of source) bytes += chunk.byteLength;
  return bytes;
}

async function planPhoto(kind: 'jpeg' | 'png' | 'webp' | 'heif', source: ByteSource): Promise<PhotoPlan> {
  if (kind === 'jpeg') {
    await drain(stripJpegMetadata(source, { stripped: false }));
    return { kind };
  }
  if (kind === 'png') {
    await drain(stripPngMetadata(source, { stripped: false }));
    return { kind };
  }
  if (kind === 'webp') return { kind, plan: await planWebp(source) };
  return { kind, plan: await planHeif(source) };
}

function writePhoto(
  plan: PhotoPlan,
  source: ByteSource,
  result: ExifStripResult,
): AsyncGenerator<Uint8Array> {
  if (plan.kind === 'jpeg') return stripJpegMetadata(source, result);
  if (plan.kind === 'png') return stripPngMetadata(source, result);
  if (plan.kind === 'webp') return writeWebp(source, plan.plan, result);
  return writeHeif(source, plan.plan, result);
}

export type OpenOriginal = (signal?: AbortSignal) => Promise<ByteSource | null>;

export interface PreparePackageCopyOptions {
  /** The file's archived length in bytes; a short or changed read is rejected. */
  expectedSize?: number;
  /** Checks the file's length on disk before opening, when available. */
  statSize?: () => Promise<number | null>;
  /** Stops both the check pass and the copy pass immediately when aborted. */
  signal?: AbortSignal;
}

/** An original ready to stream into the package, or why it is left out. */
export type PackageCopy =
  | {
      ok: true;
      kind: FileKind;
      /** The copy's bytes; `result.stripped` says whether metadata came out. Use once. */
      data: (result: ExifStripResult) => AsyncGenerator<Uint8Array>;
      /** Lets go of the file when the copy is never read. */
      close: () => Promise<void>;
    }
  | { ok: false; reason: 'missing_file' | 'unreadable' | 'photo_metadata' };

/**
 * Opens an original for the package before its entry starts: a file that isn't there is missing, one that can't be
 * opened or read or doesn't match its archived length is unreadable, and a photo is read through its cleaner once
 * (see the header). Anything that fails or ends short while the copy streams later throws, which ends the package
 * rather than leaving a short file in it.
 */
export async function preparePackageCopy(
  mediaType: string,
  open: OpenOriginal,
  options: PreparePackageCopyOptions = {},
): Promise<PackageCopy> {
  const { expectedSize, statSize, signal } = options;
  if (signal?.aborted) throw abortError(signal);
  if (statSize) {
    let diskSize: number | null;
    try {
      diskSize = await statSize();
    } catch {
      if (signal?.aborted) throw abortError(signal);
      return { ok: false, reason: 'unreadable' };
    }
    if (signal?.aborted) throw abortError(signal);
    if (diskSize === null) return { ok: false, reason: 'missing_file' };
    if (expectedSize !== undefined && diskSize !== expectedSize) {
      return { ok: false, reason: 'unreadable' };
    }
  }
  let first: ByteSource | null;
  try {
    first = await open(signal);
  } catch {
    if (signal?.aborted) throw abortError(signal);
    return { ok: false, reason: 'unreadable' };
  }
  if (signal?.aborted) {
    destroySource(first);
    throw abortError(signal);
  }
  if (!first) return { ok: false, reason: 'missing_file' };
  const reader = new ChunkReader(withSignal(first, signal));
  let handedOver = false;
  try {
    let avail: number;
    try {
      avail = await reader.ensure(HEAD_BYTES);
    } catch {
      if (signal?.aborted) throw abortError(signal);
      return { ok: false, reason: 'unreadable' };
    }
    if (signal?.aborted) throw abortError(signal);
    if (expectedSize !== undefined && avail < Math.min(HEAD_BYTES, expectedSize)) {
      return { ok: false, reason: 'unreadable' };
    }
    const kind = fileKindOf(Buffer.from(reader.peekAvailable().subarray(0, HEAD_BYTES)), mediaType);
    if (kind === 'uncleanable') return { ok: false, reason: 'photo_metadata' };
    if (kind === 'plain') {
      handedOver = true;
      return {
        ok: true,
        kind,
        data: async function* () {
          try {
            yield* reader.forwardRest();
            if (signal?.aborted) throw abortError(signal);
            if (expectedSize !== undefined && reader.position !== expectedSize) {
              throw new Error(
                `The original ended after ${reader.position} bytes (expected ${expectedSize}).`,
              );
            }
          } finally {
            await reader.close();
          }
        },
        close: () => reader.close(),
      };
    }
    let plan: PhotoPlan;
    try {
      let pass1Read = 0;
      const pass1 = (async function* () {
        for await (const chunk of reader.forwardRest()) {
          pass1Read += chunk.byteLength;
          yield chunk;
        }
      })();
      plan = await planPhoto(kind, pass1);
      if (signal?.aborted) throw abortError(signal);
      if (expectedSize !== undefined && pass1Read !== expectedSize) {
        return { ok: false, reason: 'unreadable' };
      }
    } catch (err) {
      if (signal?.aborted) throw abortError(signal);
      return { ok: false, reason: err instanceof CannotClean ? 'photo_metadata' : 'unreadable' };
    }
    return {
      ok: true,
      kind,
      data: async function* (result) {
        if (signal?.aborted) throw abortError(signal);
        const again = await open(signal);
        if (signal?.aborted) {
          destroySource(again);
          throw abortError(signal);
        }
        if (!again) throw new Error('The original could not be read again.');
        let pass2Read = 0;
        const counted = withSignal(again, signal, (n) => {
          pass2Read += n;
        });
        yield* writePhoto(plan, counted, result);
        if (signal?.aborted) throw abortError(signal);
        if (expectedSize !== undefined && pass2Read !== expectedSize) {
          throw new Error(`The original ended after ${pass2Read} bytes (expected ${expectedSize}).`);
        }
      },
      close: async () => {},
    };
  } finally {
    if (!handedOver) await reader.close();
  }
}

/** The package's copy of a file as one stream; throws when it would be left out (for tests and one-off use). */
export async function* streamForPackage(
  mediaType: string,
  open: OpenOriginal,
  result: ExifStripResult,
  options?: PreparePackageCopyOptions,
): AsyncGenerator<Uint8Array> {
  const copy = await preparePackageCopy(mediaType, open, options);
  if (!copy.ok)
    throw copy.reason === 'photo_metadata' ? new CannotClean('Left out.') : new Error(copy.reason);
  yield* copy.data(result);
}
