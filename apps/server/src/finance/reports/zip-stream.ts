/**
 * Streaming ZIP writer (PKWARE APPNOTE 6.3.x, zero external dependencies) for Finance's period package.
 *
 * Streams each entry directly into bounded chunks using data descriptors (general-purpose bit 3 + UTF-8 bit 11),
 * native `zlib.crc32` and `zlib.createDeflateRaw` (DEFLATE for text/CSV/JSON/XML, STORE for already-compressed
 * formats such as PDF, JPEG, PNG, WebP, GIF, ZIP). Never buffers the whole archive or any individual file in memory,
 * and computes each entry's exact uncompressed byte count and SHA-256 in the same single pass so `manifest.json`
 * can be written last with verified sizes and hashes. Automatically upgrades central-directory offsets and EOCD
 * records to ZIP64 when counts or offsets exceed 32-bit limits.
 */
import { createHash } from 'node:crypto';
import { createDeflateRaw, crc32 as zlibCrc32 } from 'node:zlib';

const LOCAL_FILE_HEADER_SIG = 0x04034b50;
const DATA_DESCRIPTOR_SIG = 0x08074b50;
const CENTRAL_DIR_HEADER_SIG = 0x02014b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const EOCD_SIG = 0x06054b50;

const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;

/** Bit 3 (data descriptor follows data) | Bit 11 (UTF-8 filename). */
const FLAG_DATA_DESC_UTF8 = 0x0808;

const MAX_U16 = 0xffff;
const MAX_U32 = 0xffffffffn;

const ALREADY_COMPRESSED_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'application/zip',
  'application/gzip',
]);

/** Whether an entry of `mediaType` should be stored uncompressed rather than deflated. */
export function shouldStoreEntry(mediaType: string): boolean {
  const base = mediaType.split(';')[0]?.trim().toLowerCase() ?? '';
  return ALREADY_COMPRESSED_TYPES.has(base);
}

/** One entry to stream into the ZIP archive. */
export interface ZipStreamEntry {
  /** Archive-relative path using `/` separators (no leading `/` or `..`). */
  name: string;
  /** Async or sync source of raw (uncompressed) bytes. */
  data: AsyncIterable<Uint8Array> | Iterable<Uint8Array>;
  /** `'store'` (method 0) or `'deflate'` (method 8, default). */
  method?: 'store' | 'deflate';
  /** Entry modification timestamp (UTC). Defaults to the writer's timestamp. */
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
  method: number;
  dosTime: number;
  dosDate: number;
  crc32: number;
  compressedSize: bigint;
  uncompressedSize: bigint;
  localHeaderOffset: bigint;
  zip64DataDescriptor: boolean;
}

/** MS-DOS packed date and time in UTC (clamped to 1980..2107). */
export function toDosDateTime(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.min(2107, Math.max(1980, date.getUTCFullYear()));
  const month = date.getUTCMonth() + 1;
  const day = date.getUTCDate();
  const hours = date.getUTCHours();
  const minutes = date.getUTCMinutes();
  const seconds = date.getUTCSeconds();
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
  onInput: (chunk: Uint8Array) => void,
  signal?: AbortSignal,
): AsyncGenerator<Uint8Array> {
  const deflater = createDeflateRaw({ level: 6 });
  let aborted = false;
  let writerError: unknown = null;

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
      if (!aborted && !deflater.destroyed) deflater.end();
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
  } finally {
    aborted = true;
    if (!deflater.destroyed) deflater.destroy();
    await writer.catch(() => {});
  }
  if (writerError) throw writerError;
}

/**
 * Streams a complete ZIP archive from an async or sync sequence of entries.
 *
 * Each entry is streamed on demand as the consumer pulls chunks. Callers may yield `manifest.json` as the final
 * entry after inspecting the `onWritten` callbacks of every preceding entry.
 */
export async function* streamZip(
  entries: AsyncIterable<ZipStreamEntry> | Iterable<ZipStreamEntry>,
  options: { now?: Date; signal?: AbortSignal } = {},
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

    const method = entry.method === 'store' ? METHOD_STORE : METHOD_DEFLATE;
    const { dosTime, dosDate } = toDosDateTime(entry.mtime ?? defaultNow);
    const localHeaderOffset = offset;

    // Local File Header (30 bytes + filename). Sizes and CRC are 0 here and written in the Data Descriptor.
    const localHeader = Buffer.allocUnsafe(30 + nameBytes.byteLength);
    localHeader.writeUInt32LE(LOCAL_FILE_HEADER_SIG, 0);
    localHeader.writeUInt16LE(20, 4); // version needed to extract (2.0)
    localHeader.writeUInt16LE(FLAG_DATA_DESC_UTF8, 6);
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(0, 14); // crc32 (in data descriptor)
    localHeader.writeUInt32LE(0, 18); // compressed size (in data descriptor)
    localHeader.writeUInt32LE(0, 22); // uncompressed size (in data descriptor)
    localHeader.writeUInt16LE(nameBytes.byteLength, 26);
    localHeader.writeUInt16LE(0, 28); // extra field length
    nameBytes.copy(localHeader, 30);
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

    if (method === METHOD_STORE) {
      for await (const chunk of entry.data) {
        if (signal?.aborted) throw new Error('ZIP stream aborted');
        const buf = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
        if (buf.byteLength === 0) continue;
        observeInput(buf);
        compressedSize += BigInt(buf.byteLength);
        yield emit(buf);
      }
    } else {
      for await (const out of deflateWithBackpressure(entry.data, observeInput, signal)) {
        if (out.byteLength === 0) continue;
        compressedSize += BigInt(out.byteLength);
        yield emit(out);
      }
    }

    const zip64DataDescriptor = compressedSize >= MAX_U32 || uncompressedSize >= MAX_U32;
    const desc = Buffer.allocUnsafe(zip64DataDescriptor ? 24 : 16);
    desc.writeUInt32LE(DATA_DESCRIPTOR_SIG, 0);
    desc.writeUInt32LE(crc >>> 0, 4);
    if (zip64DataDescriptor) {
      desc.writeBigUInt64LE(compressedSize, 8);
      desc.writeBigUInt64LE(uncompressedSize, 16);
    } else {
      desc.writeUInt32LE(Number(compressedSize), 8);
      desc.writeUInt32LE(Number(uncompressedSize), 12);
    }
    yield emit(desc);

    central.push({
      nameBytes,
      method,
      dosTime,
      dosDate,
      crc32: crc >>> 0,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
      zip64DataDescriptor,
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
    const extraLen = extraFields.length > 0 ? 4 + extraFields.length * 8 : 0;

    const header = Buffer.allocUnsafe(46 + c.nameBytes.byteLength + extraLen);
    header.writeUInt32LE(CENTRAL_DIR_HEADER_SIG, 0);
    header.writeUInt16LE(extraLen > 0 || c.zip64DataDescriptor ? 45 : 20, 4); // version made by
    header.writeUInt16LE(extraLen > 0 || c.zip64DataDescriptor ? 45 : 20, 6); // version needed
    header.writeUInt16LE(FLAG_DATA_DESC_UTF8, 8);
    header.writeUInt16LE(c.method, 10);
    header.writeUInt16LE(c.dosTime, 12);
    header.writeUInt16LE(c.dosDate, 14);
    header.writeUInt32LE(c.crc32, 16);
    header.writeUInt32LE(needComp64 ? 0xffffffff : Number(c.compressedSize), 20);
    header.writeUInt32LE(needUncomp64 ? 0xffffffff : Number(c.uncompressedSize), 24);
    header.writeUInt16LE(c.nameBytes.byteLength, 28);
    header.writeUInt16LE(extraLen, 30);
    header.writeUInt16LE(0, 32); // comment length
    header.writeUInt16LE(0, 34); // disk number start
    header.writeUInt16LE(0, 36); // internal attrs
    header.writeUInt32LE(0, 38); // external attrs
    header.writeUInt32LE(needOff64 ? 0xffffffff : Number(c.localHeaderOffset), 42);
    c.nameBytes.copy(header, 46);
    if (extraLen > 0) {
      let at = 46 + c.nameBytes.byteLength;
      header.writeUInt16LE(0x0001, at);
      header.writeUInt16LE(extraFields.length * 8, at + 2);
      at += 4;
      for (const val of extraFields) {
        header.writeBigUInt64LE(val, at);
        at += 8;
      }
    }
    yield emit(header);
  }

  const centralDirSize = offset - centralDirOffset;
  const entryCount = BigInt(central.length);
  const needZip64Eocd = central.length >= MAX_U16 || centralDirSize >= MAX_U32 || centralDirOffset >= MAX_U32;

  if (needZip64Eocd) {
    const zip64EocdOffset = offset;
    const z64 = Buffer.allocUnsafe(56);
    z64.writeUInt32LE(ZIP64_EOCD_SIG, 0);
    z64.writeBigUInt64LE(44n, 4); // size of remaining zip64 EOCD record
    z64.writeUInt16LE(45, 12); // version made by
    z64.writeUInt16LE(45, 14); // version needed
    z64.writeUInt32LE(0, 16); // disk number
    z64.writeUInt32LE(0, 20); // disk with central dir
    z64.writeBigUInt64LE(entryCount, 24);
    z64.writeBigUInt64LE(entryCount, 32);
    z64.writeBigUInt64LE(centralDirSize, 40);
    z64.writeBigUInt64LE(centralDirOffset, 48);
    yield emit(z64);

    const loc = Buffer.allocUnsafe(20);
    loc.writeUInt32LE(ZIP64_LOCATOR_SIG, 0);
    loc.writeUInt32LE(0, 4); // disk with zip64 EOCD
    loc.writeBigUInt64LE(zip64EocdOffset, 8);
    loc.writeUInt32LE(1, 16); // total disks
    yield emit(loc);
  }

  const eocd = Buffer.allocUnsafe(22);
  eocd.writeUInt32LE(EOCD_SIG, 0);
  eocd.writeUInt16LE(0, 4); // disk number
  eocd.writeUInt16LE(0, 6); // disk with central dir
  eocd.writeUInt16LE(central.length >= MAX_U16 ? MAX_U16 : central.length, 8);
  eocd.writeUInt16LE(central.length >= MAX_U16 ? MAX_U16 : central.length, 10);
  eocd.writeUInt32LE(centralDirSize >= MAX_U32 ? 0xffffffff : Number(centralDirSize), 12);
  eocd.writeUInt32LE(centralDirOffset >= MAX_U32 ? 0xffffffff : Number(centralDirOffset), 16);
  eocd.writeUInt16LE(0, 20); // comment length
  yield emit(eocd);
}

/** Convenience helper to wrap a UTF-8 string as a single-chunk iterable for `streamZip`. */
export function utf8Source(text: string): Iterable<Uint8Array> {
  return [Buffer.from(text, 'utf8')];
}
