/**
 * Read just one installation and its project information. The page-set reader accepts stored entries
 * only. ETS also uses DEFLATE, so share its ZIP footer, paths and checksum and the session's capped inflater.
 * Never extract to disk, open a nested archive or return a file name in an error.
 */
import { cleanPagePath, crc32, zipEnd } from '@whombat/core/text';
import { decodeUtf8OrNull } from '@whombat/core/text/utf8';
import { DeflateError, inflateRawLimited } from '@whombat/protocol/frame';
import { rejectEts } from './etsProjectProblem';

const MIB = 1024 * 1024;
export const ETS_PROJECT_MAX_BYTES = 16 * MIB;
const MAX_ENTRIES = 4096;
const MAX_DIRECTORY = 2 * MIB;
const MAX_TOTAL = 128 * MIB;
const MAX_INFORMATION = MIB;
const MAX_INSTALLATION = 8 * MIB;
const MAX_COMPRESSED_XML = MIB;
const MAX_RATIO = 200;

interface Entry {
  path: string;
  method: number;
  size: number;
  crc: number;
  data: Uint8Array;
}

function checkMethod(flags: number, method: number) {
  // Encryption, strong encryption, masked local headers or WinZip AES.
  if (flags & 0x2041 || method === 99) rejectEts('protected');
  // UTF-8, trailing data descriptor and DEFLATE compression options.
  if ((method !== 0 && method !== 8) || flags & ~(method === 8 ? 0x80e : 0x808)) rejectEts('unsupported');
}

function checkExtras(view: DataView, at: number, end: number) {
  if (end - at > 4096) rejectEts('too_big');
  while (at < end) {
    if (at + 4 > end) rejectEts();
    const id = view.getUint16(at, true);
    if (id === 0x9901 || id === 0x0017) rejectEts('protected');
    // ZIP64 and names that override the path in the directory are outside this format.
    if (id === 1 || id === 0x7075) rejectEts('unsupported');
    at += 4 + view.getUint16(at + 2, true);
  }
  if (at !== end) rejectEts();
}

function directory(bytes: Uint8Array): Entry[] {
  if (bytes.length > ETS_PROJECT_MAX_BYTES) rejectEts('too_big');
  const end = zipEnd(bytes, bytes.length);
  if (!end || end.count === 0) rejectEts('not_project');
  const { directoryOffset, directorySize, count } = end;
  if (count > MAX_ENTRIES || directorySize > MAX_DIRECTORY) rejectEts('too_big');

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const finish = directoryOffset + directorySize;
  if (u32(finish) !== 0x06054b50 || finish + 22 + u16(finish + 20) !== bytes.length) rejectEts();
  const entries: Entry[] = [];
  const paths = new Set<string>();
  const spans: { start: number; end: number }[] = [];
  let total = 0;
  let at = directoryOffset;
  for (let i = 0; i < count; i++) {
    if (at + 46 > finish || u32(at) !== 0x02014b50 || u16(at + 34) !== 0) rejectEts();
    const flags = u16(at + 8);
    const method = u16(at + 10);
    checkMethod(flags, method);
    const crc = u32(at + 16);
    const packed = u32(at + 20);
    const size = u32(at + 24);
    const nameSize = u16(at + 28);
    const local = u32(at + 42);
    const nameEnd = at + 46 + nameSize;
    const extraEnd = nameEnd + u16(at + 30);
    const next = extraEnd + u16(at + 32);
    if (!nameSize || nameSize > 1024 || next > finish || local + 30 > directoryOffset) rejectEts();
    const path = decodeUtf8OrNull(bytes.subarray(at + 46, nameEnd));
    if (!path) rejectEts();
    const key = path.replace(/\/$/, '');
    if (cleanPagePath(key) !== key || key.includes(':') || paths.has(key.toLowerCase())) rejectEts();
    paths.add(key.toLowerCase());
    if (/^P-.*\.zip$/i.test(path)) rejectEts('protected');
    const kind = u32(at + 38) >>> 28;
    if (kind && kind !== 8 && kind !== 4) rejectEts('unsupported');
    if ((kind === 4 && !path.endsWith('/')) || (path.endsWith('/') && size)) rejectEts();
    checkExtras(view, nameEnd, extraEnd);
    total += size;
    if (total > MAX_TOTAL || size > packed * MAX_RATIO) rejectEts('too_big');
    if (method === 0 && packed !== size) rejectEts();

    if (u32(local) !== 0x04034b50) rejectEts();
    checkMethod(u16(local + 6), u16(local + 8));
    if (u16(local + 6) !== flags || u16(local + 8) !== method || u16(local + 26) !== nameSize) rejectEts();
    const localNameEnd = local + 30 + nameSize;
    const dataAt = localNameEnd + u16(local + 28);
    const dataEnd = dataAt + packed;
    if (dataEnd > directoryOffset || decodeUtf8OrNull(bytes.subarray(local + 30, localNameEnd)) !== path)
      rejectEts();
    checkExtras(view, localNameEnd, dataAt);
    const descriptor = (flags & 8) !== 0;
    const matches = (pos: number, expected: number) =>
      u32(pos) === expected || (descriptor && u32(pos) === 0);
    if (!matches(local + 14, crc) || !matches(local + 18, packed) || !matches(local + 22, size)) rejectEts();
    let after = dataEnd;
    if (descriptor) {
      if (u32(after) === 0x08074b50) after += 4;
      if (
        after + 12 > directoryOffset ||
        u32(after) !== crc ||
        u32(after + 4) !== packed ||
        u32(after + 8) !== size
      )
        rejectEts();
      after += 12;
    }
    spans.push({ start: local, end: after });
    entries.push({ path, method, size, crc, data: bytes.subarray(dataAt, dataEnd) });
    at = next;
  }
  if (at !== finish) rejectEts();
  // No hidden local files or overlapping entries, even if the directory is in another order.
  let cursor = 0;
  for (const span of spans.sort((a, b) => a.start - b.start)) {
    if (span.start !== cursor) rejectEts();
    cursor = span.end;
  }
  if (cursor !== directoryOffset) rejectEts();
  return entries;
}

function readXml(entry: Entry, limit: number): string {
  if (!entry.size) rejectEts();
  if (entry.size > limit) rejectEts('too_big');
  let bytes = entry.data;
  if (entry.method === 8) {
    // Bound the input to the streaming inflater separately, even for an entry claiming tiny output.
    if (bytes.length > MAX_COMPRESSED_XML) rejectEts('too_big');
    try {
      bytes = inflateRawLimited(bytes, entry.size);
    } catch (error) {
      rejectEts(error instanceof DeflateError && error.code === 'too_large' ? 'too_big' : 'invalid');
    }
  }
  if (bytes.length !== entry.size || crc32(bytes) !== entry.crc) rejectEts();
  return decodeUtf8OrNull(bytes) ?? rejectEts('unsupported');
}

export function openEtsProject(bytes: Uint8Array) {
  const entries = directory(bytes);
  const projects = new Set<string>();
  for (const { path } of entries) {
    if (!/^P-/i.test(path)) continue;
    // ETS puts these files beside the folder. Check their project ID but never read them or infer trust.
    const match = /^(P-[0-9A-Fa-f]{4})(?:\/|\.(?:signature|certificate)$)/.exec(path);
    if (!match?.[1]) rejectEts('unsupported');
    projects.add(match[1]);
    if (/^P-[^/]+\/\d+\.xml$/i.test(path) && !path.endsWith('/0.xml')) rejectEts('unsupported');
  }
  if (!projects.size) rejectEts('not_project');
  if (projects.size !== 1) rejectEts('unsupported');
  const id = [...projects][0] as string;
  // ETS4 capitalizes Project.xml. The directory check rejects archives containing both spellings.
  const info = entries.find((e) => e.path === `${id}/project.xml` || e.path === `${id}/Project.xml`);
  const data = entries.find((e) => e.path === `${id}/0.xml`);
  if (!info || !data) rejectEts('unsupported');
  return {
    id,
    information: () => readXml(info, MAX_INFORMATION),
    installation: () => readXml(data, MAX_INSTALLATION),
  };
}
