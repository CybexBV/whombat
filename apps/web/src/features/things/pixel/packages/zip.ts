/**
 * The parts of an APK's ZIP structure the checks need: the End of Central Directory, the Central Directory and
 * one entry, AndroidManifest.xml. Only that entry is ever inflated, with a hard output cap, so a crafted archive
 * cannot exhaust memory. Layout rules follow Android's own APK signature verifier: no ZIP64, the Central
 * Directory ends exactly where the End of Central Directory starts, and every name appears once.
 */

import { crc32, slice, throwIfAborted, u16, u32 } from './bytes';
import { fail } from './errors';

const EOCD_SIGNATURE = 0x06054b50;
const EOCD_SIZE = 22;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const CD_SIGNATURE = 0x02014b50;
const CD_HEADER_SIZE = 46;
const LOCAL_SIGNATURE = 0x04034b50;
const LOCAL_HEADER_SIZE = 30;
const MAX_COMMENT = 0xffff;

export const MAX_CENTRAL_DIRECTORY_BYTES = 32 * 1024 * 1024;
export const MAX_MANIFEST_COMPRESSED_BYTES = 4 * 1024 * 1024;
export const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const MANIFEST_NAME = 'AndroidManifest.xml';

export interface ZipEnd {
  /** Absolute file offset of `bytes[0]`: zero for a whole file, more for a file's tail. */
  readonly base: number;
  /** Absolute offset of the End of Central Directory record. */
  readonly eocdOffset: number;
  readonly cdOffset: number;
  readonly cdSize: number;
  readonly entryCount: number;
}

export interface CentralEntry {
  readonly name: string;
  readonly flags: number;
  readonly method: number;
  readonly crc: number;
  readonly compressedSize: number;
  readonly size: number;
  readonly localOffset: number;
}

/**
 * Finds the End of Central Directory the way Android does: the last record whose comment runs exactly to the
 * end of the data. A whole file has `base` 0. For a file's tail, `'derive'` works out where the tail starts from
 * the rule that the Central Directory ends exactly where the end record starts.
 */
export function findZipEnd(bytes: Uint8Array, base: number | 'derive' = 0): ZipEnd {
  if (bytes.length < EOCD_SIZE) fail('apk_malformed');
  const lowest = Math.max(0, bytes.length - EOCD_SIZE - MAX_COMMENT);
  for (let offset = bytes.length - EOCD_SIZE; offset >= lowest; offset -= 1) {
    if (u32(bytes, offset) !== EOCD_SIGNATURE) continue;
    if (u16(bytes, offset + 20) !== bytes.length - offset - EOCD_SIZE) continue;
    if (offset >= 20 && u32(bytes, offset - 20) === ZIP64_LOCATOR_SIGNATURE) fail('apk_zip64_unsupported');
    const disk = u16(bytes, offset + 4);
    const cdDisk = u16(bytes, offset + 6);
    const onDisk = u16(bytes, offset + 8);
    const entryCount = u16(bytes, offset + 10);
    const cdSize = u32(bytes, offset + 12);
    const cdOffset = u32(bytes, offset + 16);
    if (entryCount === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff)
      fail('apk_zip64_unsupported');
    if (disk !== 0 || cdDisk !== 0 || onDisk !== entryCount) fail('apk_malformed');
    if (cdSize > MAX_CENTRAL_DIRECTORY_BYTES) fail('apk_malformed');
    // Android's verifier requires the Central Directory to end right where this record starts.
    const start = cdOffset + cdSize - offset;
    if (start < 0 || (base !== 'derive' && start !== base)) fail('apk_malformed');
    return { base: start, eocdOffset: start + offset, cdOffset, cdSize, entryCount };
  }
  return fail('apk_malformed');
}

const latin1 = new TextDecoder('latin1');

/** Reads every Central Directory entry. Names are compared byte for byte; a repeated name is ambiguous. */
export function readCentralDirectory(bytes: Uint8Array, end: ZipEnd): CentralEntry[] {
  const cd = slice(bytes, end.cdOffset - end.base, end.cdOffset - end.base + end.cdSize);
  const entries: CentralEntry[] = [];
  const seen = new Set<string>();
  let offset = 0;
  for (let i = 0; i < end.entryCount; i += 1) {
    if (u32(cd, offset) !== CD_SIGNATURE) fail('apk_malformed');
    const flags = u16(cd, offset + 8);
    const method = u16(cd, offset + 10);
    const crc = u32(cd, offset + 16);
    const compressedSize = u32(cd, offset + 20);
    const size = u32(cd, offset + 24);
    const nameLength = u16(cd, offset + 28);
    const extraLength = u16(cd, offset + 30);
    const commentLength = u16(cd, offset + 32);
    const localOffset = u32(cd, offset + 42);
    if (compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff) {
      fail('apk_zip64_unsupported');
    }
    const nameStart = offset + CD_HEADER_SIZE;
    const name = latin1.decode(slice(cd, nameStart, nameStart + nameLength));
    if (seen.has(name)) fail('apk_malformed');
    seen.add(name);
    entries.push({ name, flags, method, crc, compressedSize, size, localOffset });
    offset = nameStart + nameLength + extraLength + commentLength;
  }
  if (offset !== cd.length) fail('apk_malformed');
  return entries;
}

async function inflateRaw(
  data: Uint8Array,
  limit: number,
  signal: AbortSignal | undefined,
): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'function') fail('apk_unreadable');
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(data.slice());
      controller.close();
    },
  });
  const reader = source
    .pipeThrough(new DecompressionStream('deflate-raw') as unknown as TransformStream<Uint8Array, Uint8Array>)
    .getReader();
  const out = new Uint8Array(limit);
  let length = 0;
  try {
    for (;;) {
      throwIfAborted(signal);
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch {
        return fail('apk_malformed');
      }
      if (chunk.done) break;
      if (length + chunk.value.length > limit) fail('apk_malformed');
      out.set(chunk.value, length);
      length += chunk.value.length;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  return out.subarray(0, length);
}

/**
 * Inflates AndroidManifest.xml. The entry must sit wholly before `contentEnd` (the start of the APK Signing
 * Block, so the bytes are covered by the signed content digest) and match its CRC and declared size.
 */
export async function readManifestEntry(
  bytes: Uint8Array,
  entries: readonly CentralEntry[],
  contentEnd: number,
  signal: AbortSignal | undefined,
): Promise<Uint8Array> {
  const entry = entries.find((e) => e.name === MANIFEST_NAME);
  if (!entry) fail('apk_manifest_missing');
  if (entry.flags & 0x0001) fail('apk_manifest_unsupported');
  if (entry.method !== 0 && entry.method !== 8) fail('apk_manifest_unsupported');
  if (entry.compressedSize > MAX_MANIFEST_COMPRESSED_BYTES || entry.size > MAX_MANIFEST_BYTES) {
    fail('apk_manifest_invalid');
  }
  const local = entry.localOffset;
  if (u32(bytes, local) !== LOCAL_SIGNATURE) fail('apk_malformed');
  const localMethod = u16(bytes, local + 8);
  const localNameLength = u16(bytes, local + 26);
  const localExtraLength = u16(bytes, local + 28);
  const localName = latin1.decode(
    slice(bytes, local + LOCAL_HEADER_SIZE, local + LOCAL_HEADER_SIZE + localNameLength),
  );
  if (localName !== entry.name || localMethod !== entry.method) fail('apk_malformed');
  const dataStart = local + LOCAL_HEADER_SIZE + localNameLength + localExtraLength;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > contentEnd) fail('apk_malformed');
  const data = slice(bytes, dataStart, dataEnd);
  let manifest: Uint8Array;
  if (entry.method === 0) {
    if (entry.compressedSize !== entry.size) fail('apk_malformed');
    manifest = data.slice();
  } else {
    manifest = await inflateRaw(data, entry.size, signal);
  }
  if (manifest.length !== entry.size || crc32(manifest) !== entry.crc) fail('apk_malformed');
  return manifest;
}
