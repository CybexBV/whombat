/**
 * An uploaded zip of Home Assistant's configuration, as `HaConfigFiles`, read from disk by its central directory. Only
 * allowed entries are ever decompressed, so a zip that also holds the database (often gigabytes) or the login files
 * is fine: those bytes are never read. Names that could point outside the zip (`..`, absolute paths, drive letters),
 * folders and symbolic links are left out; entry counts, sizes and compression ratios are capped.
 */
import { open } from 'node:fs/promises';
import { crc32, inflateRawSync } from 'node:zlib';
import { bringInError } from './errors';
import {
  filesUnder,
  findConfigRoot,
  type HaConfigFiles,
  isAllowedConfigPath,
  isSafeRelativePath,
  maxBytesFor,
} from './files';

export const ZIP_MAX_ENTRIES = 20_000;
/** A config file compresses well, but not a thousandfold; more is a zip bomb. */
const ZIP_MAX_RATIO = 1000;
/** The central directory of 20 000 entries fits easily in this. */
const CENTRAL_DIRECTORY_MAX_BYTES = 16 * 1024 * 1024;

const EOCD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_EOCD = 0x06064b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const U32_MAX = 0xffffffff;

interface ZipEntry {
  name: string;
  method: number;
  flags: number;
  crc: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

export interface ZipConfigFiles extends HaConfigFiles {
  /** The entries decompressed so far, by their name in the zip. */
  readonly opened: readonly string[];
  close(): Promise<void>;
}

class NotAZip extends Error {}

const unreadable = () => bringInError('upload', 'unreadable');

/** A name as a safe relative path, or null for one to leave out. */
function entryName(raw: Buffer, utf8: boolean): string | null {
  const name = raw.toString(utf8 ? 'utf8' : 'latin1').replaceAll('\\', '/');
  if (name.endsWith('/')) return null;
  return isSafeRelativePath(name) ? name : null;
}

function isLink(madeBy: number, externalAttrs: number): boolean {
  const unixMode = (externalAttrs >>> 16) & 0o170000;
  return madeBy >> 8 === 3 && unixMode === 0o120000;
}

function isFolder(madeBy: number, externalAttrs: number): boolean {
  if ((externalAttrs & 0x10) !== 0) return true;
  return madeBy >> 8 === 3 && ((externalAttrs >>> 16) & 0o170000) === 0o040000;
}

/** Sizes and offset from the zip64 extra field, for the fields the header left at their maximum. */
function zip64Values(extra: Buffer, entry: { size: number; compressedSize: number; localOffset: number }) {
  let at = 0;
  while (at + 4 <= extra.length) {
    const tag = extra.readUInt16LE(at);
    const len = extra.readUInt16LE(at + 2);
    if (tag === 0x0001) {
      let p = at + 4;
      const end = p + len;
      const take = () => {
        if (p + 8 > end) throw new NotAZip();
        const v = Number(extra.readBigUInt64LE(p));
        p += 8;
        return v;
      };
      if (entry.size === U32_MAX) entry.size = take();
      if (entry.compressedSize === U32_MAX) entry.compressedSize = take();
      if (entry.localOffset === U32_MAX) entry.localOffset = take();
      return;
    }
    at += 4 + len;
  }
}

async function readAt(
  handle: Awaited<ReturnType<typeof open>>,
  position: number,
  length: number,
): Promise<Buffer> {
  const buf = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buf, 0, length, position);
  if (bytesRead !== length) throw new NotAZip();
  return buf;
}

async function centralDirectory(handle: Awaited<ReturnType<typeof open>>, fileSize: number) {
  const tailLength = Math.min(fileSize, 22 + 0xffff);
  if (tailLength < 22) throw new NotAZip();
  const tail = await readAt(handle, fileSize - tailLength, tailLength);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new NotAZip();
  let count = tail.readUInt16LE(eocd + 10);
  let size = tail.readUInt32LE(eocd + 12);
  let offset = tail.readUInt32LE(eocd + 16);
  if (count === 0xffff || size === U32_MAX || offset === U32_MAX) {
    const locatorAt = eocd - 20;
    if (locatorAt < 0 || tail.readUInt32LE(locatorAt) !== ZIP64_LOCATOR) throw new NotAZip();
    const recordAt = Number(tail.readBigUInt64LE(locatorAt + 8));
    if (recordAt + 56 > fileSize) throw new NotAZip();
    const record = await readAt(handle, recordAt, 56);
    if (record.readUInt32LE(0) !== ZIP64_EOCD) throw new NotAZip();
    count = Number(record.readBigUInt64LE(32));
    size = Number(record.readBigUInt64LE(40));
    offset = Number(record.readBigUInt64LE(48));
  }
  return { count, size, offset };
}

async function readEntries(handle: Awaited<ReturnType<typeof open>>, fileSize: number): Promise<ZipEntry[]> {
  const cd = await centralDirectory(handle, fileSize);
  if (cd.count > ZIP_MAX_ENTRIES || cd.size > CENTRAL_DIRECTORY_MAX_BYTES)
    throw bringInError('upload', 'too_big');
  if (cd.offset + cd.size > fileSize) throw new NotAZip();
  const dir = await readAt(handle, cd.offset, cd.size);
  const entries: ZipEntry[] = [];
  let at = 0;
  for (let n = 0; n < cd.count; n++) {
    if (at + 46 > dir.length || dir.readUInt32LE(at) !== CENTRAL) throw new NotAZip();
    const madeBy = dir.readUInt16LE(at + 4);
    const flags = dir.readUInt16LE(at + 8);
    const method = dir.readUInt16LE(at + 10);
    const crc = dir.readUInt32LE(at + 16);
    const nameLength = dir.readUInt16LE(at + 28);
    const extraLength = dir.readUInt16LE(at + 30);
    const commentLength = dir.readUInt16LE(at + 32);
    const externalAttrs = dir.readUInt32LE(at + 38);
    const nameStart = at + 46;
    const extraStart = nameStart + nameLength;
    const next = extraStart + extraLength + commentLength;
    if (next > dir.length) throw new NotAZip();
    const sizes = {
      compressedSize: dir.readUInt32LE(at + 20),
      size: dir.readUInt32LE(at + 24),
      localOffset: dir.readUInt32LE(at + 42),
    };
    zip64Values(dir.subarray(extraStart, extraStart + extraLength), sizes);
    const name = entryName(dir.subarray(nameStart, extraStart), (flags & 0x800) !== 0);
    if (name && !isLink(madeBy, externalAttrs) && !isFolder(madeBy, externalAttrs))
      entries.push({ name, method, flags, crc, ...sizes });
    at = next;
  }
  return entries;
}

export async function openZipConfig(filePath: string): Promise<ZipConfigFiles> {
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(filePath, 'r');
  } catch {
    throw unreadable();
  }
  let entries: ZipEntry[];
  try {
    const { size } = await handle.stat();
    entries = await readEntries(handle, size);
  } catch (err) {
    await handle.close();
    if (err instanceof NotAZip || err instanceof RangeError) throw unreadable();
    throw err;
  }

  const root = findConfigRoot(entries.map((e) => e.name));
  if (root === null) {
    await handle.close();
    throw bringInError('upload', 'no_config');
  }
  // The first entry of a name wins, as most unzip tools do.
  const byPath = new Map<string, ZipEntry>();
  for (const entry of entries) {
    if (!entry.name.startsWith(root)) continue;
    const path = entry.name.slice(root.length);
    if (!byPath.has(path)) byPath.set(path, entry);
  }
  const opened: string[] = [];

  const extract = async (entry: ZipEntry, max: number): Promise<Uint8Array> => {
    // Bit 0: encrypted; bit 6: strong encryption.
    if ((entry.flags & 0x41) !== 0) throw unreadable();
    if (entry.size > max) throw bringInError('upload', 'too_big');
    if (entry.compressedSize > 0 && entry.size / entry.compressedSize > ZIP_MAX_RATIO)
      throw bringInError('upload', 'too_big');
    const local = await readAt(handle, entry.localOffset, 30);
    if (local.readUInt32LE(0) !== LOCAL) throw unreadable();
    const dataAt = entry.localOffset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
    const compressed = await readAt(handle, dataAt, entry.compressedSize);
    opened.push(entry.name);
    let bytes: Buffer;
    if (entry.method === 0) bytes = compressed;
    else if (entry.method === 8) {
      try {
        bytes = inflateRawSync(compressed, { maxOutputLength: Math.max(1, entry.size) });
      } catch {
        throw unreadable();
      }
    } else throw unreadable();
    if (bytes.length !== entry.size || crc32(bytes) !== entry.crc) throw unreadable();
    return bytes;
  };

  return {
    opened,
    async read(path) {
      if (!isAllowedConfigPath(path)) return { kind: 'missing' };
      const entry = byPath.get(path);
      if (!entry) return { kind: 'missing' };
      const max = maxBytesFor(path);
      if (entry.size > max) return { kind: 'too_big' };
      try {
        return { kind: 'file', bytes: await extract(entry, max) };
      } catch (err) {
        if (err instanceof NotAZip || err instanceof RangeError) throw unreadable();
        throw err;
      }
    },
    async list(dir) {
      return filesUnder([...byPath.keys()].filter(isAllowedConfigPath), dir);
    },
    close: () => handle.close(),
  };
}
