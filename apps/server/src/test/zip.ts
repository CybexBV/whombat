/**
 * A strict reader of the ZIP files Whombat streams (`finance/reports/zip-stream.ts`), for tests: it checks what a
 * streaming reader relies on, not just what a central-directory reader needs.
 */
import { crc32, inflateRawSync } from 'node:zlib';
import { expect } from 'vitest';

export const EOCD_SIG = 0x06054b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
const DESCRIPTOR_SIG = 0x08074b50;

export interface ReadEntry {
  bytes: Buffer;
  method: number;
  crc32: number;
  /** Whether the local header carried the ZIP64 extra field (and so an 8-byte-size data descriptor). */
  zip64Local: boolean;
}

function zip64Values(extra: Buffer): bigint[] {
  for (let at = 0; at + 4 <= extra.length; ) {
    const id = extra.readUInt16LE(at);
    const len = extra.readUInt16LE(at + 2);
    if (id === 0x0001) {
      const values: bigint[] = [];
      for (let i = 0; i + 8 <= len; i += 8) values.push(extra.readBigUInt64LE(at + 4 + i));
      return values;
    }
    at += 4 + len;
  }
  return [];
}

/**
 * A strict reader of what `streamZip` writes: the central directory (with its ZIP64 records), each local header and
 * data descriptor checked against it, every entry inflated and its CRC-32 and size checked. Refuses a STORE entry with
 * a data descriptor, which streaming readers can't read.
 */
export function readZipEntries(zip: Buffer): Map<string, ReadEntry> {
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 0xffff); i--) {
    if (zip.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('EOCD not found');
  let totalEntries = BigInt(zip.readUInt16LE(eocd + 10));
  let cdOffset = BigInt(zip.readUInt32LE(eocd + 16));
  if (totalEntries === 0xffffn || cdOffset === 0xffffffffn) {
    const locator = eocd - 20;
    expect(zip.readUInt32LE(locator)).toBe(ZIP64_LOCATOR_SIG);
    const z64 = Number(zip.readBigUInt64LE(locator + 8));
    expect(zip.readUInt32LE(z64)).toBe(ZIP64_EOCD_SIG);
    totalEntries = zip.readBigUInt64LE(z64 + 32);
    cdOffset = zip.readBigUInt64LE(z64 + 48);
  }
  const out = new Map<string, ReadEntry>();
  let at = Number(cdOffset);
  for (let i = 0n; i < totalEntries; i++) {
    expect(zip.readUInt32LE(at)).toBe(CENTRAL_SIG);
    const flags = zip.readUInt16LE(at + 8);
    const method = zip.readUInt16LE(at + 10);
    const entryCrc = zip.readUInt32LE(at + 16);
    let compSize = BigInt(zip.readUInt32LE(at + 20));
    let uncompSize = BigInt(zip.readUInt32LE(at + 24));
    const nameLen = zip.readUInt16LE(at + 28);
    const extraLen = zip.readUInt16LE(at + 30);
    const commentLen = zip.readUInt16LE(at + 32);
    let localOff = BigInt(zip.readUInt32LE(at + 42));
    const name = zip.toString('utf8', at + 46, at + 46 + nameLen);
    const wide = zip64Values(zip.subarray(at + 46 + nameLen, at + 46 + nameLen + extraLen));
    if (uncompSize === 0xffffffffn) uncompSize = wide.shift() ?? uncompSize;
    if (compSize === 0xffffffffn) compSize = wide.shift() ?? compSize;
    if (localOff === 0xffffffffn) localOff = wide.shift() ?? localOff;
    at += 46 + nameLen + extraLen + commentLen;

    if (flags & 0x08) expect(method, `${name}: STORE with a data descriptor`).toBe(8);
    const lo = Number(localOff);
    expect(zip.readUInt32LE(lo)).toBe(LOCAL_SIG);
    const localNameLen = zip.readUInt16LE(lo + 26);
    const localExtraLen = zip.readUInt16LE(lo + 28);
    const localExtra = zip.subarray(lo + 30 + localNameLen, lo + 30 + localNameLen + localExtraLen);
    const zip64Local = zip64Values(localExtra).length > 0;
    if (zip64Local) expect(zip.readUInt16LE(lo + 4)).toBe(45);
    const dataStart = lo + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + Number(compSize);
    const compressed = zip.subarray(dataStart, dataEnd);
    const bytes = method === 0 ? Buffer.from(compressed) : inflateRawSync(compressed);
    expect(BigInt(bytes.length), name).toBe(uncompSize);
    expect(crc32(bytes) >>> 0, name).toBe(entryCrc);

    if (flags & 0x08) {
      expect(zip.readUInt32LE(dataEnd), `${name}: descriptor`).toBe(DESCRIPTOR_SIG);
      expect(zip.readUInt32LE(dataEnd + 4)).toBe(entryCrc);
      if (zip64Local) {
        expect(zip.readBigUInt64LE(dataEnd + 8)).toBe(compSize);
        expect(zip.readBigUInt64LE(dataEnd + 16)).toBe(uncompSize);
      } else {
        expect(BigInt(zip.readUInt32LE(dataEnd + 8))).toBe(compSize);
        expect(BigInt(zip.readUInt32LE(dataEnd + 12))).toBe(uncompSize);
      }
    }
    out.set(name, { bytes, method, crc32: entryCrc, zip64Local });
  }
  return out;
}
