/**
 * Small bounded reader for Outlook `.msg` (OLE Compound File Binary, MS-CFB v3/v4): reads only the root storage's
 * subject and plain-text body property streams (falling back to stripped HTML body) as one page, never unpacking
 * attachments. On any doubt or malformed compound file, returns `kind: 'correspondence'`, `pages: null`, no error.
 */
import type { AccountantDocKind } from '@whombat/core';
import { classifyAccountantText, extractAccountantIdentifiersFromText } from '@whombat/core/finance';
import { emptyIdentifiers, emptyRead, personalByWords } from './common';
import { decodeHtmlBytes, extractHtmlText } from './html';
import type { AccountantRead } from './types';

const CFB_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1] as const;
const MAXREGSECT = 0xfffffffa;
const ENDOFCHAIN = 0xfffffffe;
const FREESECT = 0xffffffff;
const NOSTREAM = 0xffffffff;

const MAX_DIR_ENTRIES = 2048;
const MAX_DIFAT_SECTORS = 256;
const MAX_STREAM_BYTES = 256 * 1024;
const MSG_TEXT_MAX_CHARS = 200_000;

export function isCfbMagic(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  for (let i = 0; i < CFB_MAGIC.length; i++) {
    if (bytes[i] !== CFB_MAGIC[i]) return false;
  }
  return true;
}

interface DirEntry {
  name: string;
  objectType: number;
  leftSid: number;
  rightSid: number;
  childSid: number;
  startSector: number;
  size: number;
}

interface CfbStreams {
  /** Direct stream children of the root storage, lower-cased name → bytes (only MAPI properties we care about). */
  wanted: Map<string, Buffer>;
  hasMapiStreams: boolean;
}

const WANTED_STREAMS = new Set([
  '__substg1.0_0037001f', // Subject (UTF-16LE)
  '__substg1.0_0037001e', // Subject (ANSI / Windows-1252)
  '__substg1.0_1000001f', // Plain body (UTF-16LE)
  '__substg1.0_1000001e', // Plain body (ANSI / Windows-1252)
  '__substg1.0_1013001f', // HTML body (UTF-16LE)
  '__substg1.0_1013001e', // HTML body (ANSI / Windows-1252)
  '__substg1.0_10130102', // HTML body (binary bytes)
]);

function parseCfb(bytes: Buffer): CfbStreams | null {
  if (bytes.length < 512 || !isCfbMagic(bytes)) return null;

  const majorVersion = bytes.readUInt16LE(26);
  const byteOrder = bytes.readUInt16LE(28);
  const sectorShift = bytes.readUInt16LE(30);
  const miniSectorShift = bytes.readUInt16LE(32);

  if (byteOrder !== 0xfffe) return null;
  if (majorVersion === 3 && sectorShift !== 9) return null;
  if (majorVersion === 4 && sectorShift !== 12) return null;
  if (majorVersion !== 3 && majorVersion !== 4) return null;
  if (miniSectorShift !== 6) return null;

  const sectorSize = 1 << sectorShift;
  const miniSectorSize = 1 << miniSectorShift;
  if (bytes.length < sectorSize) return null;

  const totalSectors = Math.floor((bytes.length - sectorSize) / sectorSize);
  if (totalSectors <= 0) return null;

  const numFatSectors = bytes.readUInt32LE(44);
  const dirStartSector = bytes.readUInt32LE(48);
  const miniStreamCutoff = bytes.readUInt32LE(56);
  const miniFatStartSector = bytes.readUInt32LE(60);
  const numMiniFatSectors = bytes.readUInt32LE(64);
  const difatStartSector = bytes.readUInt32LE(68);
  const numDifatSectors = bytes.readUInt32LE(72);

  if (numFatSectors === 0 || numFatSectors > totalSectors || numDifatSectors > MAX_DIFAT_SECTORS) {
    return null;
  }

  const sectorOffset = (sec: number): number | null => {
    if (sec < 0 || sec >= totalSectors) return null;
    const off = (sec + 1) * sectorSize;
    return off + sectorSize <= bytes.length ? off : null;
  };

  // 1. Collect FAT sector indices from header DIFAT (109 entries) + DIFAT chain.
  const fatSectorIds: number[] = [];
  for (let i = 0; i < 109 && fatSectorIds.length < numFatSectors; i++) {
    const sid = bytes.readUInt32LE(76 + i * 4);
    if (sid === FREESECT || sid === ENDOFCHAIN) break;
    if (sid > MAXREGSECT) return null;
    fatSectorIds.push(sid);
  }

  let difatSec = difatStartSector;
  const seenDifat = new Set<number>();
  const difatEntriesPerSector = sectorSize / 4 - 1;
  while (
    difatSec !== ENDOFCHAIN &&
    difatSec !== FREESECT &&
    fatSectorIds.length < numFatSectors &&
    seenDifat.size < numDifatSectors
  ) {
    if (seenDifat.has(difatSec)) return null;
    seenDifat.add(difatSec);
    const off = sectorOffset(difatSec);
    if (off === null) return null;
    for (let i = 0; i < difatEntriesPerSector && fatSectorIds.length < numFatSectors; i++) {
      const sid = bytes.readUInt32LE(off + i * 4);
      if (sid === FREESECT || sid === ENDOFCHAIN) break;
      if (sid > MAXREGSECT) return null;
      fatSectorIds.push(sid);
    }
    difatSec = bytes.readUInt32LE(off + difatEntriesPerSector * 4);
  }

  // 2. Build FAT array.
  const entriesPerFat = sectorSize / 4;
  const fat = new Uint32Array(fatSectorIds.length * entriesPerFat);
  for (let i = 0; i < fatSectorIds.length; i++) {
    const off = sectorOffset(fatSectorIds[i] as number);
    if (off === null) return null;
    for (let j = 0; j < entriesPerFat; j++) {
      fat[i * entriesPerFat + j] = bytes.readUInt32LE(off + j * 4);
    }
  }

  const readFatChain = (start: number, maxBytes: number): Buffer | null => {
    if (start === ENDOFCHAIN || start === FREESECT) return Buffer.alloc(0);
    const chunks: Buffer[] = [];
    const seen = new Set<number>();
    let sec = start;
    let total = 0;
    while (sec !== ENDOFCHAIN && sec !== FREESECT) {
      if (sec > MAXREGSECT || sec >= fat.length || seen.has(sec)) return null;
      seen.add(sec);
      const off = sectorOffset(sec);
      if (off === null) return null;
      const take = Math.min(sectorSize, maxBytes - total);
      if (take <= 0) break;
      chunks.push(bytes.subarray(off, off + take));
      total += take;
      if (total >= maxBytes) break;
      sec = fat[sec] as number;
    }
    return Buffer.concat(chunks);
  };

  // 3. Read directory stream (bounded).
  const dirBytes = readFatChain(dirStartSector, MAX_DIR_ENTRIES * 128);
  if (!dirBytes || dirBytes.length < 128) return null;
  const dirCount = Math.floor(dirBytes.length / 128);
  const dirs: DirEntry[] = [];
  for (let i = 0; i < dirCount; i++) {
    const base = i * 128;
    const nameByteLen = dirBytes.readUInt16LE(base + 64);
    const objectType = dirBytes.readUInt8(base + 66);
    const leftSid = dirBytes.readUInt32LE(base + 68);
    const rightSid = dirBytes.readUInt32LE(base + 72);
    const childSid = dirBytes.readUInt32LE(base + 76);
    const startSector = dirBytes.readUInt32LE(base + 116);
    let size: number;
    if (majorVersion === 3) {
      size = dirBytes.readUInt32LE(base + 120);
    } else {
      const big = dirBytes.readBigUInt64LE(base + 120);
      size = big > BigInt(bytes.length) ? bytes.length + 1 : Number(big);
    }
    let name = '';
    if (objectType !== 0 && nameByteLen >= 2 && nameByteLen <= 64 && nameByteLen % 2 === 0) {
      name = dirBytes.subarray(base, base + nameByteLen - 2).toString('utf16le');
    }
    dirs.push({ name, objectType, leftSid, rightSid, childSid, startSector, size });
  }

  const root = dirs[0];
  if (root?.objectType !== 5 || root.childSid === NOSTREAM || root.childSid >= dirs.length) {
    return null;
  }

  // 4. Walk ONLY direct children of Root Entry (a red-black BST linked via leftSid/rightSid); skip sub-storages.
  const directStreams: DirEntry[] = [];
  let hasMapiStreams = false;
  const stack: number[] = [root.childSid];
  const visited = new Set<number>();
  while (stack.length > 0 && visited.size < MAX_DIR_ENTRIES) {
    const sid = stack.pop() as number;
    if (sid === NOSTREAM || sid >= dirs.length || visited.has(sid)) continue;
    visited.add(sid);
    const entry = dirs[sid] as DirEntry;
    if (entry.leftSid !== NOSTREAM) stack.push(entry.leftSid);
    if (entry.rightSid !== NOSTREAM) stack.push(entry.rightSid);
    if (entry.objectType === 2) {
      const lower = entry.name.toLowerCase();
      if (lower.startsWith('__substg1.0_') || lower.startsWith('__properties_version1.0')) {
        hasMapiStreams = true;
      }
      if (WANTED_STREAMS.has(lower)) directStreams.push(entry);
    }
  }

  // 5. Lazily load Mini FAT and root mini-stream only if a wanted stream needs it.
  let miniFat: Uint32Array | null = null;
  let miniStream: Buffer | null = null;
  const ensureMini = (): boolean => {
    if (miniFat && miniStream) return true;
    if (numMiniFatSectors === 0 || miniFatStartSector === ENDOFCHAIN || miniFatStartSector === FREESECT) {
      return false;
    }
    const mfBytes = readFatChain(miniFatStartSector, Math.min(numMiniFatSectors * sectorSize, bytes.length));
    if (!mfBytes) return false;
    miniFat = new Uint32Array(Math.floor(mfBytes.length / 4));
    for (let i = 0; i < miniFat.length; i++) miniFat[i] = mfBytes.readUInt32LE(i * 4);
    const rootMiniSize = Math.min(root.size, bytes.length);
    const ms = readFatChain(root.startSector, rootMiniSize);
    if (!ms) return false;
    miniStream = ms.subarray(0, rootMiniSize);
    return true;
  };

  const readMiniChain = (start: number, size: number): Buffer | null => {
    if (!ensureMini() || !miniFat || !miniStream) return null;
    const chunks: Buffer[] = [];
    const seen = new Set<number>();
    let sec = start;
    let total = 0;
    while (sec !== ENDOFCHAIN && sec !== FREESECT && total < size) {
      if (sec > MAXREGSECT || sec >= miniFat.length || seen.has(sec)) return null;
      seen.add(sec);
      const off = sec * miniSectorSize;
      if (off >= miniStream.length) return null;
      const take = Math.min(miniSectorSize, miniStream.length - off, size - total);
      if (take <= 0) break;
      chunks.push(miniStream.subarray(off, off + take));
      total += take;
      sec = miniFat[sec] as number;
    }
    return Buffer.concat(chunks);
  };

  const wanted = new Map<string, Buffer>();
  for (const entry of directStreams) {
    if (entry.size === 0 || entry.size > bytes.length) continue;
    const capped = Math.min(entry.size, MAX_STREAM_BYTES);
    const data =
      entry.size < miniStreamCutoff
        ? readMiniChain(entry.startSector, capped)
        : readFatChain(entry.startSector, capped);
    if (!data) return null;
    wanted.set(entry.name.toLowerCase(), data.subarray(0, Math.min(data.length, capped)));
  }

  return { wanted, hasMapiStreams };
}

function decodeMapiString(streams: Map<string, Buffer>, propHex: string): string | null {
  const unicode = streams.get(`__substg1.0_${propHex}001f`);
  if (unicode && unicode.length > 0) {
    return unicode.toString('utf16le').replace(/\0+$/g, '').replace(/\r\n?/g, '\n').trim();
  }
  const ansi = streams.get(`__substg1.0_${propHex}001e`);
  if (ansi && ansi.length > 0) {
    return new TextDecoder('windows-1252').decode(ansi).replace(/\0+$/g, '').replace(/\r\n?/g, '\n').trim();
  }
  return null;
}

function decodeHtmlBody(streams: Map<string, Buffer>): string | null {
  const str = decodeMapiString(streams, '1013');
  if (str) return extractHtmlText(str, MSG_TEXT_MAX_CHARS);
  const bin = streams.get('__substg1.0_10130102');
  if (bin && bin.length > 0) {
    return extractHtmlText(decodeHtmlBytes(bin), MSG_TEXT_MAX_CHARS);
  }
  return null;
}

/** Whether a CFB binary holds Outlook MAPI streams (as opposed to an old Word/Excel OLE file). */
export function isOutlookMsgBuffer(bytes: Buffer): boolean {
  const parsed = parseCfb(bytes);
  return parsed?.hasMapiStreams === true;
}

/** Reads an Outlook `.msg` file as `correspondence`. On any doubt returns `pages: null` with no error. */
export function readAccountantMsg(
  bytes: Buffer,
  name: string,
  describedAs?: AccountantDocKind,
): AccountantRead {
  const fallback = () =>
    emptyRead({
      kind: 'correspondence',
      topic: 'other',
      role: 'attachment',
      readSource: 'text',
      sure: false,
      pages: null,
    });

  let parsed: CfbStreams | null;
  try {
    parsed = parseCfb(bytes);
  } catch {
    return fallback();
  }
  if (!parsed) return fallback();

  const subject = decodeMapiString(parsed.wanted, '0037');
  const body = decodeMapiString(parsed.wanted, '1000') ?? decodeHtmlBody(parsed.wanted);
  const combined = [subject, body].filter((s): s is string => !!s && s.length > 0).join('\n\n');
  if (!combined) return fallback();

  const page = combined.length > MSG_TEXT_MAX_CHARS ? combined.slice(0, MSG_TEXT_MAX_CHARS) : combined;
  const pages = [page];
  const identifiers = extractAccountantIdentifiersFromText(pages);
  const classified = classifyAccountantText(pages, name);

  if (personalByWords(identifiers, classified.kind, describedAs)) {
    return emptyRead({
      kind: 'correspondence',
      topic: classified.topic,
      role: 'attachment',
      readSource: 'text',
      sure: false,
      period: classified.period,
      fiscalYear: classified.fiscalYear,
      identifiers: { ...emptyIdentifiers(), privatePerson: identifiers.privatePerson },
      problems: [{ code: 'private_person', at: null }],
      pages: null,
    });
  }

  return emptyRead({
    kind: 'correspondence',
    topic: classified.topic,
    role: 'attachment',
    readSource: 'text',
    sure: false,
    period: classified.period,
    fiscalYear: classified.fiscalYear,
    identifiers,
    pages,
  });
}
