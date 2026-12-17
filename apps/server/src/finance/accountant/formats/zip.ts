/**
 * Bounded, streaming ZIP reader for accountant exports (`reviewAccountantZip`, `accountantZipFiles`) and in-memory
 * KvK Inline XBRL report packages (`readNestedIxbrlPackage`).
 *
 * Never unpacks to disk: reads the central directory from the staged file handle, validates every entry's limits and
 * safety before inflating anything (file count, per-file size, total unpacked size, compression ratio, encryption,
 * symlinks, path traversal, backslashes, drive letters, NUL bytes, duplicate names), then inflates one entry at a
 * time with `maxOutputLength`, exact size check and CRC-32 check. Allows one level of nested ZIP only for a valid
 * KvK Inline XBRL report package read from memory.
 */
import { createHash } from 'node:crypto';
import { type FileHandle, open } from 'node:fs/promises';
import { crc32, inflateRawSync } from 'node:zlib';
import {
  type AccountantBatchProblemCode,
  type AccountantFileProblem,
  FINANCE_ACCOUNTANT_ZIP_MAX_BYTES,
  FINANCE_ACCOUNTANT_ZIP_MAX_ENTRIES,
  FINANCE_ACCOUNTANT_ZIP_MAX_RATIO,
  FINANCE_ACCOUNTANT_ZIP_MAX_UNPACKED,
  FINANCE_DOCUMENT_MAX_BYTES,
} from '@whombat/core';
import { hasControlChars, safePlace, sniffAccountantMediaType } from './common';
import { looksLikeIxbrl, readIxbrlBytes } from './ixbrl';
import type { AccountantFileInput, AccountantRead, AccountantZipEntry, AccountantZipReview } from './types';

const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const SIG_ZIP64_EOCD = 0x06064b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

const MAX_CENTRAL_DIR_BYTES = 64 * 1024 * 1024;
const MAX_PATH_LENGTH = 500;
const MAX_REPORT_PACKAGE_ENTRIES = 200;

/** Office container extensions that use ZIP framing internally and are left unread (never unpacked). */
export const OFFICE_ZIP_EXTENSIONS = new Set(['docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp']);

const UTF8_FATAL_DECODER = new TextDecoder('utf-8', { fatal: true });
const WIN1252_DECODER = new TextDecoder('windows-1252');
const LATIN1_DECODER = new TextDecoder('latin1');
/** Scratch cap for reusing one compressed-payload buffer across disk ZIP entries (`method === 8`). */
const SCRATCH_RAW_MAX = 2 * 1024 * 1024;

interface ZipSource {
  size: number;
  read(offset: number, length: number): Promise<Buffer>;
  /** Reads into a caller-owned buffer slice to avoid per-entry allocations for headers and deflate inputs. */
  readInto?(offset: number, length: number, target: Buffer): Promise<Buffer>;
}

interface ZipLimits {
  maxZipBytes: number;
  maxEntries: number;
  maxUnpacked: number;
  maxFileBytes: number;
  maxRatio: number;
  /**
   * A file over `maxFileBytes` is skipped as that file's problem, never unpacked, instead of refusing the whole ZIP:
   * for a portal's export, where it is one file among many. A report package is one document: it is refused.
   */
  skipLargeFiles: boolean;
}

interface ZipDirEntry {
  path: string;
  method: number;
  crc32: number;
  packed: number;
  unpacked: number;
  localOffset: number;
}

type ZipDirResult =
  | {
      ok: true;
      cdOffset: number;
      entries: ZipDirEntry[];
      skipped: { path: string; problem: AccountantFileProblem }[];
    }
  | { ok: false; problem: { code: AccountantBatchProblemCode; at: string | null } };

const OUTER_LIMITS: ZipLimits = {
  maxZipBytes: FINANCE_ACCOUNTANT_ZIP_MAX_BYTES,
  maxEntries: FINANCE_ACCOUNTANT_ZIP_MAX_ENTRIES,
  maxUnpacked: FINANCE_ACCOUNTANT_ZIP_MAX_UNPACKED,
  maxFileBytes: FINANCE_DOCUMENT_MAX_BYTES,
  maxRatio: FINANCE_ACCOUNTANT_ZIP_MAX_RATIO,
  skipLargeFiles: true,
};

const PACKAGE_LIMITS: ZipLimits = {
  maxZipBytes: FINANCE_DOCUMENT_MAX_BYTES,
  maxEntries: MAX_REPORT_PACKAGE_ENTRIES,
  maxUnpacked: FINANCE_DOCUMENT_MAX_BYTES,
  maxFileBytes: FINANCE_DOCUMENT_MAX_BYTES,
  maxRatio: FINANCE_ACCOUNTANT_ZIP_MAX_RATIO,
  skipLargeFiles: false,
};

function fileZipSource(fh: FileHandle, size: number): ZipSource {
  const fill = async (offset: number, length: number, buf: Buffer): Promise<Buffer> => {
    let pos = 0;
    while (pos < length) {
      const res = await fh.read(buf, pos, length - pos, offset + pos);
      if (res.bytesRead === 0) throw new RangeError('unexpected EOF');
      pos += res.bytesRead;
    }
    return buf.subarray(0, length);
  };
  return {
    size,
    async read(offset: number, length: number): Promise<Buffer> {
      return fill(offset, length, Buffer.allocUnsafe(length));
    },
    readInto(offset: number, length: number, target: Buffer): Promise<Buffer> {
      return fill(offset, length, target);
    },
  };
}

function bufferZipSource(bytes: Buffer): ZipSource {
  return {
    size: bytes.length,
    async read(offset: number, length: number): Promise<Buffer> {
      if (offset < 0 || length < 0 || offset + length > bytes.length) {
        throw new RangeError('out of bounds');
      }
      return bytes.subarray(offset, offset + length);
    },
  };
}

export function isZipMagic(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  return (
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) || (bytes[2] === 0x05 && bytes[3] === 0x06))
  );
}

export function extensionOf(name: string): string {
  const base = name.slice(name.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

function fail(code: AccountantBatchProblemCode, at: string | null = null): ZipDirResult {
  return { ok: false, problem: { code, at: safePlace(at) } };
}

function toSafeInt(big: bigint): number | null {
  if (big < 0n || big > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(big);
}

/** Validates and cleans a ZIP entry path; refuses traversal, absolute paths, backslashes, drive letters and NULs. */
function validateEntryPath(raw: string): { ok: true; path: string; isDir: boolean } | { ok: false } {
  if (!raw || raw.length > MAX_PATH_LENGTH) return { ok: false };
  if (hasControlChars(raw)) return { ok: false };
  if (raw.includes('\\')) return { ok: false };
  if (raw.startsWith('/')) return { ok: false };
  if (/^[A-Za-z]:/.test(raw)) return { ok: false };

  const isDir = raw.endsWith('/');
  const trimmed = isDir ? raw.slice(0, -1) : raw;
  const parts = trimmed.split('/');
  const cleaned: string[] = [];

  for (const part of parts) {
    if (part === '..') return { ok: false };
    if (part === '' || part === '.') {
      // Allow a bare "." directory entry to be ignored; refuse empty interior segments (`a//b`) or `.` segments.
      if (isDir && parts.length === 1) continue;
      return { ok: false };
    }
    cleaned.push(part);
  }

  if (cleaned.length === 0 && !isDir) return { ok: false };
  return { ok: true, path: cleaned.join('/'), isDir };
}

function isJunkPath(cleanedPath: string): boolean {
  const parts = cleanedPath.split('/');
  if (parts[0] === '__MACOSX') return true;
  const base = (parts[parts.length - 1] ?? '').toLowerCase();
  return base === '.ds_store' || base === 'thumbs.db' || base === 'desktop.ini' || base.startsWith('._');
}

function decodeEntryName(rawBytes: Buffer, utf8Flag: boolean, extra: Buffer): string {
  // Info-ZIP Unicode Path Extra Field (0x7075) overrides legacy encodings when its CRC matches.
  let pos = 0;
  while (pos + 4 <= extra.length) {
    const id = extra.readUInt16LE(pos);
    const len = extra.readUInt16LE(pos + 2);
    if (pos + 4 + len > extra.length) break;
    if (id === 0x7075 && len >= 5) {
      const version = extra.readUInt8(pos + 4);
      const nameCrc = extra.readUInt32LE(pos + 5);
      if (version === 1 && crc32(rawBytes) === nameCrc) {
        return extra.subarray(pos + 9, pos + 4 + len).toString('utf8');
      }
    }
    pos += 4 + len;
  }
  if (utf8Flag) return rawBytes.toString('utf8');
  try {
    return UTF8_FATAL_DECODER.decode(rawBytes);
  } catch {
    return WIN1252_DECODER.decode(rawBytes);
  }
}

function parseZip64Extra(
  extra: Buffer,
  needUnpacked: boolean,
  needPacked: boolean,
  needLocal: boolean,
): { unpacked?: number; packed?: number; localOffset?: number } | null {
  let pos = 0;
  while (pos + 4 <= extra.length) {
    const id = extra.readUInt16LE(pos);
    const len = extra.readUInt16LE(pos + 2);
    if (pos + 4 + len > extra.length) return null;
    if (id === 0x0001) {
      let cur = pos + 4;
      const end = pos + 4 + len;
      const out: { unpacked?: number; packed?: number; localOffset?: number } = {};
      if (needUnpacked) {
        if (cur + 8 > end) return null;
        const v = toSafeInt(extra.readBigUInt64LE(cur));
        if (v === null) return null;
        out.unpacked = v;
        cur += 8;
      }
      if (needPacked) {
        if (cur + 8 > end) return null;
        const v = toSafeInt(extra.readBigUInt64LE(cur));
        if (v === null) return null;
        out.packed = v;
        cur += 8;
      }
      if (needLocal) {
        if (cur + 8 > end) return null;
        const v = toSafeInt(extra.readBigUInt64LE(cur));
        if (v === null) return null;
        out.localOffset = v;
      }
      return out;
    }
    pos += 4 + len;
  }
  return null;
}

/** Reads and validates the entire central directory before any entry is inflated. */
async function parseZipDirectory(source: ZipSource, limits: ZipLimits): Promise<ZipDirResult> {
  if (source.size > limits.maxZipBytes) return fail('too_large');
  if (source.size < 22) return fail('not_zip');

  const tailLen = Math.min(source.size, 22 + 0xffff);
  const tailOffset = source.size - tailLen;
  const tail = await source.read(tailOffset, tailLen);

  let eocdPos = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === SIG_EOCD) {
      const commentLen = tail.readUInt16LE(i + 20);
      if (i + 22 + commentLen === tail.length) {
        eocdPos = i;
        break;
      }
    }
  }
  if (eocdPos < 0) return fail('not_zip');

  const eocdAbsOffset = tailOffset + eocdPos;
  const diskNum = tail.readUInt16LE(eocdPos + 4);
  const cdStartDisk = tail.readUInt16LE(eocdPos + 6);
  const entriesOnDisk16 = tail.readUInt16LE(eocdPos + 8);
  let entriesTotal = tail.readUInt16LE(eocdPos + 10);
  let cdSize = tail.readUInt32LE(eocdPos + 12);
  let cdOffset = tail.readUInt32LE(eocdPos + 16);

  const needsZip64 =
    entriesTotal === 0xffff ||
    entriesOnDisk16 === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff ||
    diskNum === 0xffff ||
    cdStartDisk === 0xffff;

  let upperBound = eocdAbsOffset;

  if (needsZip64) {
    if (eocdAbsOffset < 20) return fail('unreadable', 'zip64');
    const loc = await source.read(eocdAbsOffset - 20, 20);
    if (loc.readUInt32LE(0) !== SIG_ZIP64_LOCATOR) return fail('unreadable', 'zip64');
    const z64Disk = loc.readUInt32LE(4);
    const z64OffsetBig = loc.readBigUInt64LE(8);
    const totalDisks = loc.readUInt32LE(16);
    const z64Offset = toSafeInt(z64OffsetBig);
    if (z64Disk !== 0 || totalDisks > 1 || z64Offset === null || z64Offset + 56 > eocdAbsOffset - 20) {
      return fail('unreadable', 'zip64');
    }
    const z64 = await source.read(z64Offset, 56);
    if (z64.readUInt32LE(0) !== SIG_ZIP64_EOCD) return fail('unreadable', 'zip64');
    const diskNo = z64.readUInt32LE(16);
    const cdDisk = z64.readUInt32LE(20);
    const onDisk64 = toSafeInt(z64.readBigUInt64LE(24));
    const total64 = toSafeInt(z64.readBigUInt64LE(32));
    const size64 = toSafeInt(z64.readBigUInt64LE(40));
    const off64 = toSafeInt(z64.readBigUInt64LE(48));
    if (
      diskNo !== 0 ||
      cdDisk !== 0 ||
      onDisk64 === null ||
      total64 === null ||
      size64 === null ||
      off64 === null ||
      onDisk64 !== total64
    ) {
      return fail('unreadable', 'zip64');
    }
    entriesTotal = total64;
    cdSize = size64;
    cdOffset = off64;
    upperBound = z64Offset;
  } else if (diskNum !== 0 || cdStartDisk !== 0 || entriesOnDisk16 !== entriesTotal) {
    return fail('unreadable', 'multi_disk');
  }

  // Anti-DoS cap on total central-directory records (including directories/junk) before reading them.
  if (entriesTotal > limits.maxEntries * 3) return fail('too_many_files');
  if (cdSize > MAX_CENTRAL_DIR_BYTES) return fail('too_large');
  if (cdOffset + cdSize > upperBound) return fail('unreadable');

  const cd = cdSize === 0 ? Buffer.alloc(0) : await source.read(cdOffset, cdSize);

  const entries: ZipDirEntry[] = [];
  const skipped: { path: string; problem: AccountantFileProblem }[] = [];
  const seenPaths = new Set<string>();
  let totalUnpacked = 0;
  let tooLarge = 0;
  let at = 0;

  for (let n = 0; n < entriesTotal; n++) {
    if (at + 46 > cd.length || cd.readUInt32LE(at) !== SIG_CENTRAL) return fail('unreadable');

    const flags = cd.readUInt16LE(at + 8);
    const method = cd.readUInt16LE(at + 10);
    const entryCrc = cd.readUInt32LE(at + 16);
    let packed = cd.readUInt32LE(at + 20);
    let unpacked = cd.readUInt32LE(at + 24);
    const nameLen = cd.readUInt16LE(at + 28);
    const extraLen = cd.readUInt16LE(at + 30);
    const commentLen = cd.readUInt16LE(at + 32);
    const externalAttrs = cd.readUInt32LE(at + 38);
    let localOffset = cd.readUInt32LE(at + 42);

    const next = at + 46 + nameLen + extraLen + commentLen;
    if (next > cd.length) return fail('unreadable');

    const rawNameBytes = cd.subarray(at + 46, at + 46 + nameLen);
    const extra = cd.subarray(at + 46 + nameLen, at + 46 + nameLen + extraLen);
    const rawName = decodeEntryName(rawNameBytes, (flags & 0x0800) !== 0, extra);
    at = next;

    // 1. Refuse encrypted entries (standard encryption bit 0, strong encryption bit 6, WinZip AES method 99).
    if ((flags & 0x0001) !== 0 || (flags & 0x0040) !== 0 || method === 99) {
      return fail('encrypted', rawName);
    }

    // 2. Refuse symlinks and Unix special files (FIFO, char/block device, socket).
    const unixFileType = (externalAttrs >>> 16) & 0xf000;
    if (
      unixFileType === 0xa000 ||
      unixFileType === 0x1000 ||
      unixFileType === 0x2000 ||
      unixFileType === 0x6000 ||
      unixFileType === 0xc000
    ) {
      return fail('unsafe', rawName);
    }

    // 3. Validate path before any skipping or inflating.
    const checkedPath = validateEntryPath(rawName);
    if (!checkedPath.ok) return fail('unsafe', rawName);

    // Resolve ZIP64 entry fields if needed.
    const needUnpacked = unpacked === 0xffffffff;
    const needPacked = packed === 0xffffffff;
    const needLocal = localOffset === 0xffffffff;
    if (needUnpacked || needPacked || needLocal) {
      const z64 = parseZip64Extra(extra, needUnpacked, needPacked, needLocal);
      if (!z64) return fail('unreadable', checkedPath.path);
      if (z64.unpacked !== undefined) unpacked = z64.unpacked;
      if (z64.packed !== undefined) packed = z64.packed;
      if (z64.localOffset !== undefined) localOffset = z64.localOffset;
    }

    // 4. Directories go to `skipped` (refuse a directory claiming non-zero unpacked bytes).
    if (checkedPath.isDir || (unixFileType === 0x4000 && unpacked === 0 && packed === 0)) {
      if (unpacked > 0) return fail('unsafe', checkedPath.path);
      if (checkedPath.path && skipped.length < limits.maxEntries) {
        skipped.push({ path: checkedPath.path, problem: { code: 'unreadable', at: 'directory' } });
      }
      continue;
    }

    // 5. OS metadata junk (`__MACOSX/`, `.DS_Store`, `._*`, `Thumbs.db`) goes to `skipped`.
    if (isJunkPath(checkedPath.path)) {
      if (skipped.length < limits.maxEntries) {
        skipped.push({ path: checkedPath.path, problem: { code: 'unreadable', at: 'junk' } });
      }
      continue;
    }

    // 6. Refuse duplicate cleaned paths.
    if (seenPaths.has(checkedPath.path)) return fail('unsafe', checkedPath.path);
    seenPaths.add(checkedPath.path);

    // 7. Enforce file count limit (a file skipped as too large was sent all the same).
    if (entries.length + tooLarge >= limits.maxEntries) return fail('too_many_files');

    // 8. Compression method, sizes and bomb ratio.
    if (method !== 0 && method !== 8) return fail('unreadable', checkedPath.path);
    if (method === 0 && packed !== unpacked) return fail('unsafe', checkedPath.path);
    if (unpacked > limits.maxFileBytes) {
      if (!limits.skipLargeFiles) return fail('too_large', checkedPath.path);
      // Larger than a document may be: the review lists it with its problem; it is never unpacked or added.
      tooLarge++;
      skipped.push({ path: checkedPath.path, problem: { code: 'too_large', at: null } });
      continue;
    }
    totalUnpacked += unpacked;
    if (totalUnpacked > limits.maxUnpacked) return fail('too_large', checkedPath.path);
    if (unpacked > 0 && (packed === 0 || unpacked > packed * limits.maxRatio)) {
      return fail('unsafe', checkedPath.path);
    }
    if (localOffset + 30 > cdOffset) return fail('unsafe', checkedPath.path);

    entries.push({
      path: checkedPath.path,
      method,
      crc32: entryCrc,
      packed,
      unpacked,
      localOffset,
    });
  }

  // Refuse overlapping local payload ranges (defeats overlap ZIP bombs that reuse one compressed stream).
  if (entries.length > 1) {
    const byOffset = [...entries].sort((a, b) => a.localOffset - b.localOffset);
    for (let i = 1; i < byOffset.length; i++) {
      const prev = byOffset[i - 1] as ZipDirEntry;
      const cur = byOffset[i] as ZipDirEntry;
      if (prev.localOffset + 30 + prev.packed > cur.localOffset) {
        return fail('unsafe', cur.path);
      }
    }
  }

  return { ok: true, cdOffset, entries, skipped };
}

interface ZipScratch {
  localHeader: Buffer;
  raw: Buffer;
}

function makeZipScratch(): ZipScratch {
  return { localHeader: Buffer.allocUnsafe(30), raw: Buffer.alloc(0) };
}

/** Reads and inflates one validated ZIP entry, checking local header, exact output length and CRC-32. */
async function readZipEntryBytes(
  source: ZipSource,
  entry: ZipDirEntry,
  cdOffset: number,
  limits: ZipLimits,
  scratch?: ZipScratch,
): Promise<{ ok: true; bytes: Buffer } | { ok: false; code: AccountantBatchProblemCode }> {
  if (entry.localOffset + 30 > cdOffset) return { ok: false, code: 'unsafe' };
  const local =
    scratch && source.readInto
      ? await source.readInto(entry.localOffset, 30, scratch.localHeader)
      : await source.read(entry.localOffset, 30);
  if (local.readUInt32LE(0) !== SIG_LOCAL) return { ok: false, code: 'unreadable' };

  const localFlags = local.readUInt16LE(6);
  const localMethod = local.readUInt16LE(8);
  if ((localFlags & 0x0001) !== 0 || (localFlags & 0x0040) !== 0) return { ok: false, code: 'encrypted' };
  if (localMethod !== entry.method) return { ok: false, code: 'unsafe' };

  const nameLen = local.readUInt16LE(26);
  const extraLen = local.readUInt16LE(28);
  const dataStart = entry.localOffset + 30 + nameLen + extraLen;
  if (dataStart + entry.packed > cdOffset) return { ok: false, code: 'unsafe' };

  let raw: Buffer;
  if (entry.packed === 0) {
    raw = Buffer.alloc(0);
  } else if (entry.method === 8 && scratch && source.readInto && entry.packed <= SCRATCH_RAW_MAX) {
    // Deflate allocates its own output buffer and never retains `raw`, so reusing one scratch buffer avoids
    // ~ZIP-size short-lived external Buffer allocations while keeping `method === 0` returns caller-owned.
    if (scratch.raw.length < entry.packed) {
      scratch.raw = Buffer.allocUnsafe(
        Math.min(SCRATCH_RAW_MAX, Math.max(entry.packed, scratch.raw.length * 2)),
      );
    }
    raw = await source.readInto(dataStart, entry.packed, scratch.raw);
  } else {
    raw = await source.read(dataStart, entry.packed);
  }
  let bytes: Buffer;
  if (entry.method === 0) {
    bytes = raw;
  } else {
    try {
      // `maxOutputLength` stops a lying header whose deflate stream expands past its declared size.
      bytes = inflateRawSync(raw, { maxOutputLength: Math.max(1, entry.unpacked) });
    } catch {
      return { ok: false, code: 'unsafe' };
    }
  }

  if (bytes.length !== entry.unpacked) return { ok: false, code: 'unsafe' };
  if (bytes.length > 0 && (entry.packed === 0 || bytes.length > entry.packed * limits.maxRatio)) {
    return { ok: false, code: 'unsafe' };
  }
  if (crc32(bytes) !== entry.crc32) return { ok: false, code: 'unreadable' };

  return { ok: true, bytes };
}

function hasMetaInf(entries: readonly ZipDirEntry[], skipped: readonly { path: string }[]): boolean {
  const matches = (p: string) => {
    const parts = p.split('/');
    return parts[0] === 'META-INF' || parts[1] === 'META-INF';
  };
  return entries.some((e) => matches(e.path)) || skipped.some((s) => matches(s.path));
}

export type NestedPackageResult =
  | { status: 'ok'; read: AccountantRead }
  | { status: 'not_package' }
  | { status: 'unsafe'; code: AccountantBatchProblemCode; at: string | null };

/**
 * Reads an in-memory ZIP as a KvK Inline XBRL report package (must contain `META-INF/` and an inline-XBRL XHTML
 * document, with no further nested ZIPs). Returns `not_package` or `unsafe` for anything else.
 */
export async function readNestedIxbrlPackage(zipBytes: Buffer): Promise<NestedPackageResult> {
  const source = bufferZipSource(zipBytes);
  const dir = await parseZipDirectory(source, PACKAGE_LIMITS);
  if (!dir.ok) {
    return { status: 'unsafe', code: dir.problem.code, at: dir.problem.at };
  }
  if (!hasMetaInf(dir.entries, dir.skipped)) {
    return { status: 'not_package' };
  }

  let primaryRead: AccountantRead | null = null;
  for (const entry of dir.entries) {
    const ext = extensionOf(entry.path);
    if (ext === 'zip' || ext === 'xbri') {
      return { status: 'unsafe', code: 'unsafe', at: safePlace(entry.path) };
    }

    const inflated = await readZipEntryBytes(source, entry, dir.cdOffset, PACKAGE_LIMITS);
    if (!inflated.ok) {
      return { status: 'unsafe', code: inflated.code, at: safePlace(entry.path) };
    }
    if (isZipMagic(inflated.bytes)) {
      return { status: 'unsafe', code: 'unsafe', at: safePlace(entry.path) };
    }

    if (ext === 'xhtml' || ext === 'html' || ext === 'htm') {
      const head = LATIN1_DECODER.decode(inflated.bytes.subarray(0, 32_768));
      if (!looksLikeIxbrl(head)) continue;
      const read = readIxbrlBytes(inflated.bytes);
      // If any inline-XBRL document in the package is unsafe, return that unsafe read immediately.
      if (read.problems.some((p) => p.code === 'unsafe')) {
        return { status: 'ok', read };
      }
      if (read.readSource === 'ixbrl' && !primaryRead) {
        primaryRead = read;
      }
    }
  }

  return primaryRead ? { status: 'ok', read: primaryRead } : { status: 'not_package' };
}

/**
 * Reviews a staged ZIP on disk: validates the entire central directory first, refuses the whole ZIP on any structural
 * or safety violation, then reads each file once (SHA-256 + `readFile`) keeping at most one entry's bytes in memory.
 */
export async function reviewZipOnDisk(
  path: string,
  readFile: (input: AccountantFileInput) => Promise<AccountantRead>,
): Promise<AccountantZipReview> {
  let fh: FileHandle;
  try {
    fh = await open(path, 'r');
  } catch {
    return { ok: false, problem: { code: 'unreadable', at: null } };
  }

  try {
    const { size } = await fh.stat();
    const source = fileZipSource(fh, size);
    const dir = await parseZipDirectory(source, OUTER_LIMITS);
    if (!dir.ok) return dir;

    const entries: AccountantZipEntry[] = [];
    const scratch = makeZipScratch();
    for (const entry of dir.entries) {
      const inflated = await readZipEntryBytes(source, entry, dir.cdOffset, OUTER_LIMITS, scratch);
      if (!inflated.ok) {
        return { ok: false, problem: { code: inflated.code, at: safePlace(entry.path) } };
      }
      const bytes = inflated.bytes;
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const name = entry.path.slice(entry.path.lastIndexOf('/') + 1);
      const ext = extensionOf(name);

      let read: AccountantRead;
      if ((isZipMagic(bytes) || ext === 'zip' || ext === 'xbri') && !OFFICE_ZIP_EXTENSIONS.has(ext)) {
        const nested = await readNestedIxbrlPackage(bytes);
        if (nested.status !== 'ok') {
          const code = nested.status === 'unsafe' ? nested.code : 'unsafe';
          return { ok: false, problem: { code, at: safePlace(entry.path) } };
        }
        read = nested.read;
      } else {
        const mediaType = sniffAccountantMediaType(bytes, name);
        read = await readFile({ name, bytes, mediaType });
      }

      entries.push({ path: entry.path, size: entry.unpacked, read, sha256 });
    }

    return { ok: true, entries, skipped: dir.skipped };
  } catch {
    return { ok: false, problem: { code: 'unreadable', at: null } };
  } finally {
    await fh.close().catch(() => {});
  }
}

/** Streams the bytes of the chosen files from a staged ZIP, one entry at a time, re-validating every entry. */
export async function* streamZipFilesOnDisk(
  path: string,
  wanted: ReadonlySet<string>,
): AsyncGenerator<{ path: string; bytes: Buffer }> {
  if (wanted.size === 0) return;
  const fh = await open(path, 'r');
  try {
    const { size } = await fh.stat();
    const source = fileZipSource(fh, size);
    const dir = await parseZipDirectory(source, OUTER_LIMITS);
    if (!dir.ok) {
      throw new Error(`accountant zip refused: ${dir.problem.code}`);
    }
    const scratch = makeZipScratch();
    for (const entry of dir.entries) {
      if (!wanted.has(entry.path)) continue;
      const inflated = await readZipEntryBytes(source, entry, dir.cdOffset, OUTER_LIMITS, scratch);
      if (!inflated.ok) {
        throw new Error(`accountant zip entry refused (${entry.path}): ${inflated.code}`);
      }
      yield { path: entry.path, bytes: inflated.bytes };
    }
  } finally {
    await fh.close().catch(() => {});
  }
}
