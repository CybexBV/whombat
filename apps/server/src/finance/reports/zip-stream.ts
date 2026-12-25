/**
 * Streaming ZIP writer (PKWARE APPNOTE 6.3.x, no external dependencies) for Finance's period package.
 *
 * Every entry is DEFLATE (method 8) with a data descriptor after its data (general-purpose bit 3, UTF-8 names bit 11):
 * text is compressed, and a file that is already compressed (PDF, photos, archives) is written as DEFLATE's
 * uncompressed blocks (level 0). Streaming readers (Java's `ZipInputStream`, Apache Commons Compress) refuse STORE
 * entries whose sizes only follow the data, because nothing marks where such data ends; DEFLATE marks its own end.
 *
 * Nothing is held whole in memory: each entry's bytes pass through once, with their CRC-32, exact size and SHA-256
 * counted on the way, so `manifest.json` can be written last with verified sizes and hashes. Output leaves in pieces of
 * a fixed size (64 KiB by default) rather than as the many small writes a photo's scan data makes. An entry that may
 * reach 4 GiB says so (`zip64`): its local header then carries the ZIP64 extra field, and its data descriptor holds
 * 8-byte sizes, so a reader going through the file from the start reads it right. The central directory and its end
 * record switch to ZIP64 when the count of entries or an offset needs it.
 */
import { createHash } from 'node:crypto';
import { createDeflateRaw, crc32 as zlibCrc32 } from 'node:zlib';
import { inPieces } from '../../lib/pieces';

const LOCAL_FILE_HEADER_SIG = 0x04034b50;
const DATA_DESCRIPTOR_SIG = 0x08074b50;
const CENTRAL_DIR_HEADER_SIG = 0x02014b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const EOCD_SIG = 0x06054b50;

const METHOD_DEFLATE = 8;

/** Bit 3 (data descriptor follows data) | Bit 11 (UTF-8 filename). */
const FLAG_DATA_DESC_UTF8 = 0x0808;

const MAX_U16 = 0xffff;
const MAX_U32 = 0xffffffffn;
const ZIP64_EXTRA_ID = 0x0001;
const VERSION_DEFLATE = 20;
const VERSION_ZIP64 = 45;

/** The size output pieces have unless the caller asks for another. */
export const ZIP_PIECE_BYTES = 64 * 1024;

const ALREADY_COMPRESSED_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/heic',
  'image/heif',
  'application/zip',
  'application/gzip',
]);

/** Whether a file of `mediaType` is compressed already, so compressing it again only costs time. */
export function alreadyCompressed(mediaType: string): boolean {
  const base = mediaType.split(';')[0]?.trim().toLowerCase() ?? '';
  return ALREADY_COMPRESSED_TYPES.has(base);
}

/**
 * Whether an entry of up to `bytes` may pass 4 GiB once written: DEFLATE's uncompressed blocks add 5 bytes per block,
 * and compressing random bytes adds about as little, so a margin of 1% is far more than either needs.
 */
export function mayNeedZip64(bytes: number): boolean {
  return bytes + Math.ceil(bytes / 100) + 1024 >= Number(MAX_U32);
}

/** One entry to stream into the ZIP archive. */
export interface ZipStreamEntry {
  /** Archive-relative path using `/` separators (no leading `/` or `..`). */
  name: string;
  /** Async or sync source of raw (uncompressed) bytes. */
  data: AsyncIterable<Uint8Array> | Iterable<Uint8Array>;
  /** False writes DEFLATE's uncompressed blocks (for files compressed already); true (default) compresses. */
  compress?: boolean;
  /** True when the entry may reach 4 GiB (see `mayNeedZip64`); an entry that passes it without saying so fails. */
  zip64?: boolean;
  /** Entry modification time. Defaults to the writer's `now`. */
  mtime?: Date;
  /** Called immediately after the entry finishes streaming with its exact uncompressed size and SHA-256. */
  onWritten?: (stats: ZipWrittenStats) => void;
}

export interface ZipWrittenStats {
  name: string;
  size: number;
  compressedSize: number;
  crc32: number;
  sha256: string;
}

interface CentralEntry {
  nameBytes: Buffer;
  dosTime: number;
  dosDate: number;
  crc32: number;
  compressedSize: bigint;
  uncompressedSize: bigint;
  localHeaderOffset: bigint;
  zip64: boolean;
}

const partsFormats = new Map<string, Intl.DateTimeFormat>();

function wallClock(date: Date, timeZone: string | undefined): number[] {
  if (!timeZone) {
    return [
      date.getUTCFullYear(),
      date.getUTCMonth() + 1,
      date.getUTCDate(),
      date.getUTCHours(),
      date.getUTCMinutes(),
      date.getUTCSeconds(),
    ];
  }
  let format = partsFormats.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    partsFormats.set(timeZone, format);
  }
  const parts = new Map(format.formatToParts(date).map((p) => [p.type, Number(p.value)]));
  return (['year', 'month', 'day', 'hour', 'minute', 'second'] as const).map((k) => parts.get(k) ?? 0);
}

/**
 * MS-DOS packed date and time (clamped to 1980..2107). ZIP keeps no time zone, and unpacking tools show the time as
 * the local time where they run, so it is written in the box's time zone when one is given.
 */
export function toDosDateTime(date: Date, timeZone?: string): { dosTime: number; dosDate: number } {
  const [y = 1980, month = 1, day = 1, hours = 0, minutes = 0, seconds = 0] = wallClock(date, timeZone);
  const year = Math.min(2107, Math.max(1980, y));
  const dosTime = ((hours & 0x1f) << 11) | ((minutes & 0x3f) << 5) | ((seconds >> 1) & 0x1f);
  const dosDate = (((year - 1980) & 0x7f) << 9) | ((month & 0x0f) << 5) | (day & 0x1f);
  return { dosTime, dosDate };
}

function validateEntryName(name: string): string {
  const normalized = name.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.endsWith('/')) {
    throw new Error(`Invalid ZIP entry name: "${name}"`);
  }
  for (const part of normalized.split('/')) {
    if (!part || part === '.' || part === '..') {
      throw new Error(`Unsafe ZIP entry name: "${name}"`);
    }
  }
  return normalized;
}

/**
 * Feeds `source` through `createDeflateRaw` with strict backpressure so neither input nor compressed output
 * accumulates unboundedly in memory. Calls `onInput` for every raw chunk fed in.
 */
async function* deflateWithBackpressure(
  source: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  level: number,
  onInput: (chunk: Uint8Array) => void,
  signal?: AbortSignal,
): AsyncGenerator<Uint8Array> {
  if (signal?.aborted) throw new Error('ZIP stream aborted');
  const deflater = createDeflateRaw({ level, chunkSize: ZIP_PIECE_BYTES });
  let aborted = false;
  let writerError: unknown = null;

  const onAbort = () => {
    aborted = true;
    if (!deflater.destroyed) deflater.destroy();
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  const writer = (async () => {
    try {
      for await (const chunk of source) {
        if (aborted || signal?.aborted) break;
        const buf = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
        if (buf.byteLength === 0) continue;
        onInput(buf);
        if (!deflater.write(buf)) {
          await new Promise<void>((resolve, reject) => {
            const onDrain = () => {
              cleanup();
              resolve();
            };
            const onClose = () => {
              cleanup();
              resolve();
            };
            const onError = (err: Error) => {
              cleanup();
              reject(err);
            };
            const cleanup = () => {
              deflater.off('drain', onDrain);
              deflater.off('close', onClose);
              deflater.off('error', onError);
            };
            deflater.once('drain', onDrain);
            deflater.once('close', onClose);
            deflater.once('error', onError);
          });
        }
      }
      if (aborted || signal?.aborted) {
        if (!deflater.destroyed) deflater.destroy();
      } else if (!deflater.destroyed) {
        deflater.end();
      }
    } catch (err) {
      writerError = err;
      if (!deflater.destroyed) deflater.destroy(err instanceof Error ? err : new Error(String(err)));
    }
  })();

  try {
    for await (const out of deflater) {
      if (signal?.aborted) throw new Error('ZIP stream aborted');
      yield out instanceof Uint8Array ? out : new Uint8Array(out as ArrayBuffer);
    }
  } catch (err) {
    if (signal?.aborted) throw new Error('ZIP stream aborted');
    throw err;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    aborted = true;
    if (!deflater.destroyed) deflater.destroy();
    await writer.catch(() => {});
  }
  if (signal?.aborted) throw new Error('ZIP stream aborted');
  if (writerError) throw writerError;
}

/** The ZIP64 extended information extra field: the 8-byte values whose 32-bit fields hold 0xFFFFFFFF. */
function zip64Extra(values: readonly bigint[]): Buffer {
  const extra = Buffer.alloc(4 + values.length * 8);
  extra.writeUInt16LE(ZIP64_EXTRA_ID, 0);
  extra.writeUInt16LE(values.length * 8, 2);
  values.forEach((v, i) => {
    extra.writeBigUInt64LE(v, 4 + i * 8);
  });
  return extra;
}

/**
 * Streams a complete ZIP archive from an async or sync sequence of entries, in pieces of `pieceBytes`.
 *
 * Each entry is streamed on demand as the consumer pulls chunks. Callers may yield `manifest.json` as the final
 * entry after inspecting the `onWritten` callbacks of every preceding entry.
 */
export async function* streamZip(
  entries: AsyncIterable<ZipStreamEntry> | Iterable<ZipStreamEntry>,
  options: {
    now?: Date;
    signal?: AbortSignal;
    timeZone?: string;
    pieceBytes?: number;
    zip64At?: number;
  } = {},
): AsyncGenerator<Uint8Array> {
  yield* inPieces(zipParts(entries, options), options.pieceBytes ?? ZIP_PIECE_BYTES);
}

async function* zipParts(
  entries: AsyncIterable<ZipStreamEntry> | Iterable<ZipStreamEntry>,
  options: { now?: Date; signal?: AbortSignal; timeZone?: string; zip64At?: number },
): AsyncGenerator<Uint8Array> {
  const defaultNow = options.now ?? new Date();
  const signal = options.signal;
  const central: CentralEntry[] = [];
  const seenNames = new Set<string>();
  let offset = 0n;

  const emit = (chunk: Uint8Array): Uint8Array => {
    offset += BigInt(chunk.byteLength);
    return chunk;
  };

  for await (const entry of entries) {
    if (signal?.aborted) throw new Error('ZIP stream aborted');
    const cleanName = validateEntryName(entry.name);
    if (seenNames.has(cleanName)) throw new Error(`Duplicate ZIP entry: "${cleanName}"`);
    seenNames.add(cleanName);

    const nameBytes = Buffer.from(cleanName, 'utf8');
    if (nameBytes.byteLength > MAX_U16) throw new Error(`ZIP entry name too long: "${cleanName}"`);

    const zip64 = entry.zip64 === true;
    const { dosTime, dosDate } = toDosDateTime(entry.mtime ?? defaultNow, options.timeZone);
    const localHeaderOffset = offset;

    // Local File Header (30 bytes + name + extra). CRC and sizes follow the data in the data descriptor; a ZIP64
    // entry's extra field holds zeros for its sizes, which tells a reader the descriptor's sizes are 8 bytes each.
    const extra = zip64 ? zip64Extra([0n, 0n]) : Buffer.alloc(0);
    const localHeader = Buffer.allocUnsafe(30 + nameBytes.byteLength + extra.byteLength);
    localHeader.writeUInt32LE(LOCAL_FILE_HEADER_SIG, 0);
    localHeader.writeUInt16LE(zip64 ? VERSION_ZIP64 : VERSION_DEFLATE, 4); // version needed to extract
    localHeader.writeUInt16LE(FLAG_DATA_DESC_UTF8, 6);
    localHeader.writeUInt16LE(METHOD_DEFLATE, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(0, 14); // crc32 (in data descriptor)
    localHeader.writeUInt32LE(0, 18); // compressed size (in data descriptor)
    localHeader.writeUInt32LE(0, 22); // uncompressed size (in data descriptor)
    localHeader.writeUInt16LE(nameBytes.byteLength, 26);
    localHeader.writeUInt16LE(extra.byteLength, 28);
    nameBytes.copy(localHeader, 30);
    extra.copy(localHeader, 30 + nameBytes.byteLength);
    yield emit(localHeader);

    let crc = 0;
    let uncompressedSize = 0n;
    let compressedSize = 0n;
    const hash = createHash('sha256');

    const observeInput = (chunk: Uint8Array) => {
      crc = zlibCrc32(chunk, crc);
      uncompressedSize += BigInt(chunk.byteLength);
      hash.update(chunk);
    };

    const level = entry.compress === false ? 0 : 6;
    for await (const out of deflateWithBackpressure(entry.data, level, observeInput, signal)) {
      if (out.byteLength === 0) continue;
      compressedSize += BigInt(out.byteLength);
      yield emit(out);
    }

    if (!zip64 && (compressedSize >= MAX_U32 || uncompressedSize >= MAX_U32)) {
      throw new Error(`ZIP entry "${cleanName}" passed 4 GiB without being declared ZIP64`);
    }
    const desc = Buffer.allocUnsafe(zip64 ? 24 : 16);
    desc.writeUInt32LE(DATA_DESCRIPTOR_SIG, 0);
    desc.writeUInt32LE(crc >>> 0, 4);
    if (zip64) {
      desc.writeBigUInt64LE(compressedSize, 8);
      desc.writeBigUInt64LE(uncompressedSize, 16);
    } else {
      desc.writeUInt32LE(Number(compressedSize), 8);
      desc.writeUInt32LE(Number(uncompressedSize), 12);
    }
    yield emit(desc);

    central.push({
      nameBytes,
      dosTime,
      dosDate,
      crc32: crc >>> 0,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      zip64,
    });

    entry.onWritten?.({
      name: cleanName,
      size: Number(uncompressedSize),
      compressedSize: Number(compressedSize),
      crc32: crc >>> 0,
      sha256: hash.digest('hex'),
    });
  }

  // Central Directory.
  if (signal?.aborted) throw new Error('ZIP stream aborted');
  const centralDirOffset = offset;
  for (const c of central) {
    if (signal?.aborted) throw new Error('ZIP stream aborted');
    const needUncomp64 = c.uncompressedSize >= MAX_U32;
    const needComp64 = c.compressedSize >= MAX_U32;
    const needOff64 = c.localHeaderOffset >= MAX_U32;
    const extraFields: bigint[] = [];
    if (needUncomp64) extraFields.push(c.uncompressedSize);
    if (needComp64) extraFields.push(c.compressedSize);
    if (needOff64) extraFields.push(c.localHeaderOffset);
    const extra = extraFields.length > 0 ? zip64Extra(extraFields) : Buffer.alloc(0);
    const version = extra.byteLength > 0 || c.zip64 ? VERSION_ZIP64 : VERSION_DEFLATE;

    const header = Buffer.allocUnsafe(46 + c.nameBytes.byteLength + extra.byteLength);
    header.writeUInt32LE(CENTRAL_DIR_HEADER_SIG, 0);
    header.writeUInt16LE(version, 4); // version made by
    header.writeUInt16LE(version, 6); // version needed
    header.writeUInt16LE(FLAG_DATA_DESC_UTF8, 8);
    header.writeUInt16LE(METHOD_DEFLATE, 10);
    header.writeUInt16LE(c.dosTime, 12);
    header.writeUInt16LE(c.dosDate, 14);
    header.writeUInt32LE(c.crc32, 16);
    header.writeUInt32LE(needComp64 ? 0xffffffff : Number(c.compressedSize), 20);
    header.writeUInt32LE(needUncomp64 ? 0xffffffff : Number(c.uncompressedSize), 24);
    header.writeUInt16LE(c.nameBytes.byteLength, 28);
    header.writeUInt16LE(extra.byteLength, 30);
    header.writeUInt16LE(0, 32); // comment length
    header.writeUInt16LE(0, 34); // disk number start
    header.writeUInt16LE(0, 36); // internal attrs
    header.writeUInt32LE(0, 38); // external attrs
    header.writeUInt32LE(needOff64 ? 0xffffffff : Number(c.localHeaderOffset), 42);
    c.nameBytes.copy(header, 46);
    extra.copy(header, 46 + c.nameBytes.byteLength);
    yield emit(header);
  }

  yield* zipEndRecords(central.length, offset - centralDirOffset, centralDirOffset, options.zip64At);
}

/** A lower entry limit lets a small archive exercise the same ZIP64 path through independent readers. */
export function* zipEndRecords(
  count: number,
  centralDirSize: bigint,
  centralDirOffset: bigint,
  zip64At = MAX_U16,
): Generator<Buffer> {
  const entryCount = BigInt(count);
  const legacyCount = count >= MAX_U16 || count >= zip64At ? MAX_U16 : count;
  if (legacyCount === MAX_U16 || centralDirSize >= MAX_U32 || centralDirOffset >= MAX_U32) {
    const zip64EocdOffset = centralDirOffset + centralDirSize;
    const z64 = Buffer.allocUnsafe(56);
    z64.writeUInt32LE(ZIP64_EOCD_SIG, 0);
    z64.writeBigUInt64LE(44n, 4); // size of remaining zip64 EOCD record
    z64.writeUInt16LE(VERSION_ZIP64, 12); // version made by
    z64.writeUInt16LE(VERSION_ZIP64, 14); // version needed
    z64.writeUInt32LE(0, 16); // disk number
    z64.writeUInt32LE(0, 20); // disk with central dir
    z64.writeBigUInt64LE(entryCount, 24);
    z64.writeBigUInt64LE(entryCount, 32);
    z64.writeBigUInt64LE(centralDirSize, 40);
    z64.writeBigUInt64LE(centralDirOffset, 48);
    yield z64;

    const loc = Buffer.allocUnsafe(20);
    loc.writeUInt32LE(ZIP64_LOCATOR_SIG, 0);
    loc.writeUInt32LE(0, 4); // disk with zip64 EOCD
    loc.writeBigUInt64LE(zip64EocdOffset, 8);
    loc.writeUInt32LE(1, 16); // total disks
    yield loc;
  }

  const eocd = Buffer.allocUnsafe(22);
  eocd.writeUInt32LE(EOCD_SIG, 0);
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // disk with central dir
  eocd.writeUInt16LE(legacyCount, 8);
  eocd.writeUInt16LE(legacyCount, 10);
  eocd.writeUInt32LE(centralDirSize >= MAX_U32 ? 0xffffffff : Number(centralDirSize), 12);
  eocd.writeUInt32LE(centralDirOffset >= MAX_U32 ? 0xffffffff : Number(centralDirOffset), 16);
  eocd.writeUInt16LE(0, 20); // comment length
  yield eocd;
}

/** Convenience helper to wrap a UTF-8 string as a single-chunk iterable for `streamZip`. */
export function utf8Source(text: string): Iterable<Uint8Array> {
  return [Buffer.from(text, 'utf8')];
}
