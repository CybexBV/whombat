/**
 * HEIC and AVIF photos (HEIF, ISO/IEC 23008-12, on the ISO base media file format) for the period package: their Exif
 * and XMP are items of the `meta` box, whose bytes `iloc` places in the file (usually in `mdat`, sometimes in `idat`).
 * The package's copy keeps every byte where it was and writes zeros over those items' bytes, so nothing has to be
 * re-encoded or moved, and a photo's rotation (`irot`, `imir`) stays as it was.
 *
 * A first pass reads the box headers (skipping their payloads) and the `meta` box (at most 4 MiB) and works out which
 * byte ranges to clear; anything it can't follow (an image sequence, an item placed by reference, a box cut short)
 * throws `CannotClean`, so the file is left out rather than sent with its metadata. The second pass streams the file
 * with those ranges cleared.
 */
import { type ByteSource, CannotClean, ChunkReader } from './chunk-reader';
import type { ExifStripResult } from './exif-strip';

/** The brands of a still HEIF image (HEIC, AVIF and their common relatives). */
const HEIF_BRANDS = new Set([
  'heic',
  'heix',
  'heim',
  'heis',
  'hevc',
  'hevx',
  'mif1',
  'mif2',
  'miaf',
  'msf1',
  'heif',
  'avif',
  'avis',
  'avci',
]);

const META_MAX_BYTES = 4 * 1024 * 1024;

/** Top-level boxes allowed in a still HEIF file; anything else (udta, moov, unknown) fails closed. */
const TOP_LEVEL_KEEP = new Set(['ftyp', 'meta', 'mdat', 'free', 'skip', 'pdin', 'uuid']);

/** Child boxes allowed inside `meta`; anything that can hold metadata (xml , bxml, uuid, udta, unknown) fails closed. */
const META_KEEP = new Set([
  'hdlr',
  'pitm',
  'dinf',
  'iloc',
  'iinf',
  'iref',
  'iprp',
  'idat',
  'grpl',
  'free',
  'skip',
]);

/** Known image/derived item types in `iinf`; Exif and XMP are cleared, unknown item types fail closed. */
const HEIF_ITEM_KEEP = new Set(['hvc1', 'av01', 'avc1', 'vvc1', 'grid', 'iden', 'iovl', 'tmap']);

/** Box types that can smuggle metadata if nested inside `iprp` / `ipco`. */
const FORBIDDEN_NESTED = new Set(['xml ', 'bxml', 'uuid', 'udta']);

/** Byte ranges `[start, end)` of the file to clear, and the file's length when planned. */
export interface HeifPlan {
  ranges: [number, number][];
  size: number;
}

/** Whether the file's first bytes are a HEIF `ftyp` box (HEIC, AVIF). */
export function isHeif(head: Buffer): boolean {
  if (head.length < 12 || head.toString('latin1', 4, 8) !== 'ftyp') return false;
  const size = head.readUInt32BE(0);
  if (size < 12) return false;
  if (HEIF_BRANDS.has(head.toString('latin1', 8, 12))) return true;
  const end = Math.min(head.length, size);
  for (let at = 16; at + 4 <= end; at += 4) {
    if (HEIF_BRANDS.has(head.toString('latin1', at, at + 4))) return true;
  }
  return false;
}

/** Big-endian reads that refuse to run past the box they read. */
class BoxBytes {
  constructor(
    private readonly b: Buffer,
    public at: number,
    private readonly end: number,
  ) {}

  private need(n: number): void {
    if (this.at + n > this.end) throw new CannotClean('A HEIF box ends early.');
  }

  u8(): number {
    this.need(1);
    return this.b.readUInt8(this.at++);
  }

  u16(): number {
    this.need(2);
    const v = this.b.readUInt16BE(this.at);
    this.at += 2;
    return v;
  }

  u32(): number {
    this.need(4);
    const v = this.b.readUInt32BE(this.at);
    this.at += 4;
    return v;
  }

  /** An unsigned number of 0, 4 or 8 bytes (iloc's sizes). */
  sized(bytes: number): number {
    if (bytes === 0) return 0;
    if (bytes === 4) return this.u32();
    if (bytes === 8) {
      this.need(8);
      const v = this.b.readBigUInt64BE(this.at);
      this.at += 8;
      if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new CannotClean('A HEIF offset is too large.');
      return Number(v);
    }
    throw new CannotClean('A HEIF field has an unknown size.');
  }

  fourcc(): string {
    this.need(4);
    const v = this.b.toString('latin1', this.at, this.at + 4);
    this.at += 4;
    return v;
  }

  /** A string ending in a zero byte (or at the box's end). */
  cstring(): string {
    const zero = this.b.indexOf(0, this.at);
    const stop = zero === -1 || zero >= this.end ? this.end : zero;
    const v = this.b.toString('utf8', this.at, stop);
    this.at = Math.min(this.end, stop + 1);
    return v;
  }

  skipTo(at: number): void {
    this.at = at;
  }
}

interface ChildBox {
  type: string;
  /** Payload start and end inside the parent's buffer. */
  start: number;
  end: number;
}

function childBoxes(b: Buffer, from: number, to: number): ChildBox[] {
  const out: ChildBox[] = [];
  let at = from;
  while (at < to) {
    if (at + 8 > to) throw new CannotClean('A HEIF box header ends early.');
    let size = b.readUInt32BE(at);
    const type = b.toString('latin1', at + 4, at + 8);
    let header = 8;
    if (size === 1) {
      if (at + 16 > to) throw new CannotClean('A HEIF box header ends early.');
      const big = b.readBigUInt64BE(at + 8);
      if (big > BigInt(to - at)) throw new CannotClean('A HEIF box runs past its parent.');
      size = Number(big);
      header = 16;
    } else if (size === 0) {
      size = to - at;
    }
    if (size < header || at + size > to) throw new CannotClean('A HEIF box runs past its parent.');
    out.push({ type, start: at + header, end: at + size });
    at += size;
  }
  return out;
}

/** The ids of the `meta` box's Exif and XMP items; rejects unknown versions, `uri `, non-image `mime`, and unknown types. */
function metadataItems(b: Buffer, iinf: ChildBox): Set<number> {
  const r = new BoxBytes(b, iinf.start, iinf.end);
  const version = r.u8();
  r.u8();
  r.u16(); // flags
  if (version > 1) throw new CannotClean('An unknown iinf version.');
  const entryCount = version === 0 ? r.u16() : r.u32();
  const boxes = childBoxes(b, r.at, iinf.end);
  if (boxes.length !== entryCount) throw new CannotClean('An iinf entry count does not match its boxes.');
  const ids = new Set<number>();
  for (const infe of boxes) {
    if (infe.type !== 'infe') throw new CannotClean('An unknown box inside iinf.');
    const e = new BoxBytes(b, infe.start, infe.end);
    const v = e.u8();
    e.u8();
    e.u16();
    if (v > 3) throw new CannotClean('An unknown infe version.');
    let id: number;
    let protectionIndex: number;
    let type: string;
    let contentType = '';
    if (v >= 2) {
      id = v === 2 ? e.u16() : e.u32();
      protectionIndex = e.u16();
      type = e.fourcc();
      e.cstring(); // item name
      if (type === 'mime') contentType = e.cstring();
    } else {
      id = e.u16();
      protectionIndex = e.u16();
      e.cstring();
      contentType = e.cstring();
      type = 'mime';
    }
    if (protectionIndex !== 0) throw new CannotClean('A protected HEIF item.');
    if (type === 'Exif') {
      ids.add(id);
    } else if (type === 'mime') {
      const media = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
      if (media === 'application/rdf+xml') ids.add(id);
      else if (!media.startsWith('image/'))
        throw new CannotClean('A HEIF mime item Whombat doesn’t follow.');
    } else if (type === 'uri ') {
      throw new CannotClean('A HEIF uri item Whombat doesn’t follow.');
    } else if (!HEIF_ITEM_KEEP.has(type)) {
      throw new CannotClean('An unknown HEIF item type.');
    }
  }
  return ids;
}

/** The file ranges `iloc` gives the items in `ids`. `idatStart` is where the `idat` box's data starts in the file. */
function itemRanges(
  b: Buffer,
  iloc: ChildBox,
  ids: ReadonlySet<number>,
  idatStart: number | null,
): [number, number][] {
  const r = new BoxBytes(b, iloc.start, iloc.end);
  const version = r.u8();
  r.u8();
  r.u16();
  if (version > 2) throw new CannotClean('An unknown iloc version.');
  const sizes = r.u8();
  const offsetSize = sizes >> 4;
  const lengthSize = sizes & 0x0f;
  const more = r.u8();
  const baseOffsetSize = more >> 4;
  const indexSize = version === 1 || version === 2 ? more & 0x0f : 0;
  const count = version < 2 ? r.u16() : r.u32();
  const ranges: [number, number][] = [];
  const found = new Set<number>();
  for (let i = 0; i < count; i++) {
    const id = version < 2 ? r.u16() : r.u32();
    const method = version === 1 || version === 2 ? r.u16() & 0x0f : 0;
    const dataReference = r.u16();
    if (dataReference !== 0) throw new CannotClean('A HEIF item with a data reference.');
    const base = r.sized(baseOffsetSize);
    const extents = r.u16();
    if (ids.has(id)) {
      found.add(id);
      if (extents === 0) throw new CannotClean('A metadata item without extents.');
    }
    for (let x = 0; x < extents; x++) {
      if (indexSize > 0) r.sized(indexSize);
      const offset = r.sized(offsetSize);
      const length = r.sized(lengthSize);
      if (!ids.has(id)) continue;
      if (length === 0) throw new CannotClean('A metadata item without a length.');
      if (method === 0) ranges.push([base + offset, base + offset + length]);
      else if (method === 1 && idatStart !== null)
        ranges.push([idatStart + base + offset, idatStart + base + offset + length]);
      else throw new CannotClean('A metadata item placed in a way Whombat doesn’t follow.');
    }
  }
  for (const id of ids) {
    if (!found.has(id)) throw new CannotClean('A metadata item missing from iloc.');
  }
  return ranges;
}

/** Verifies `iprp` carries only item property containers/associations, with no nested metadata boxes. */
function checkIprp(b: Buffer, iprp: ChildBox): void {
  for (const child of childBoxes(b, iprp.start, iprp.end)) {
    if (child.type === 'ipco') {
      for (const prop of childBoxes(b, child.start, child.end)) {
        if (FORBIDDEN_NESTED.has(prop.type)) throw new CannotClean('A metadata box inside ipco.');
      }
    } else if (child.type !== 'ipma' && child.type !== 'free' && child.type !== 'skip') {
      throw new CannotClean('An unknown box inside iprp.');
    }
  }
}

/** The ranges of the `meta` box's Exif and XMP items, from its payload read whole (`start` = its offset in the file). */
function metaRanges(payload: Buffer, start: number): [number, number][] {
  // `meta` is a full box: version (0) and flags come first.
  if (payload.length < 4) throw new CannotClean('A HEIF meta box ends early.');
  if (payload[0] !== 0) throw new CannotClean('An unknown HEIF meta version.');
  const children = childBoxes(payload, 4, payload.length);
  let iinf: ChildBox | null = null;
  let iloc: ChildBox | null = null;
  let idat: ChildBox | null = null;
  for (const c of children) {
    if (!META_KEEP.has(c.type)) throw new CannotClean(`A HEIF meta child box Whombat doesn’t follow: ${c.type}.`);
    if (c.type === 'hdlr' && (c.end - c.start < 4 || payload[c.start] !== 0))
      throw new CannotClean('An unknown hdlr version.');
    if (c.type === 'pitm' && (c.end - c.start < 4 || (payload[c.start] ?? 0) > 1))
      throw new CannotClean('An unknown pitm version.');
    if (c.type === 'iref' && (c.end - c.start < 4 || (payload[c.start] ?? 0) > 1))
      throw new CannotClean('An unknown iref version.');
    if (c.type === 'iprp') checkIprp(payload, c);
    if (c.type === 'iinf') {
      if (iinf) throw new CannotClean('More than one iinf box.');
      iinf = c;
    } else if (c.type === 'iloc') {
      if (iloc) throw new CannotClean('More than one iloc box.');
      iloc = c;
    } else if (c.type === 'idat') {
      if (idat) throw new CannotClean('More than one idat box.');
      idat = c;
    }
  }
  const ids = iinf ? metadataItems(payload, iinf) : new Set<number>();
  if (ids.size > 0 && !iloc) throw new CannotClean('Metadata items without their places.');
  if (!iloc) return [];
  // Always parse `iloc` so an item with `dataReference !== 0` or an unknown version fails closed even without Exif/XMP.
  return itemRanges(payload, iloc, ids, idat ? start + idat.start : null);
}

/** Pass one: the ranges to clear (see the header). */
export async function planHeif(source: ByteSource): Promise<HeifPlan> {
  const reader = new ChunkReader(source);
  try {
    const ranges: [number, number][] = [];
    let meta: [number, number][] | null = null;
    let sawFtyp = false;
    for (;;) {
      const at = reader.position;
      const head = await reader.readUpTo(8);
      if (head.length === 0) break;
      if (head.length < 8) throw new CannotClean('A HEIF box header ends early.');
      let size = head.readUInt32BE(0);
      const type = head.toString('latin1', 4, 8);
      let header = 8;
      if (size === 1) {
        const large = await reader.readExact(8);
        if (!large) throw new CannotClean('A HEIF box header ends early.');
        const big = large.readBigUInt64BE(0);
        if (big > BigInt(Number.MAX_SAFE_INTEGER)) throw new CannotClean('A HEIF box is too large.');
        size = Number(big);
        header = 16;
      }
      const toEnd = size === 0;
      if (!toEnd && size < header) throw new CannotClean('A HEIF box is shorter than its header.');
      const payload = toEnd ? Number.MAX_SAFE_INTEGER : size - header;
      if (!TOP_LEVEL_KEEP.has(type))
        throw new CannotClean(`A HEIF top-level box Whombat doesn’t follow: ${type}.`);
      if (type === 'ftyp') {
        if (toEnd) throw new CannotClean('A HEIF ftyp box without a length.');
        sawFtyp = true;
      }
      if (type === 'pdin' && toEnd) throw new CannotClean('A HEIF pdin box without a length.');
      if (type === 'meta') {
        if (meta || toEnd || payload > META_MAX_BYTES)
          throw new CannotClean('A HEIF meta box Whombat doesn’t follow.');
        const bytes = await reader.readExact(payload);
        if (!bytes) throw new CannotClean('The HEIF meta box ends early.');
        meta = metaRanges(bytes, at + header);
        continue;
      }
      if (type === 'uuid') {
        // A final EOF-sized vendor box or malformed uuid fails closed; a fixed-size uuid clears its payload past the 16-byte id.
        if (toEnd || payload < 16) throw new CannotClean('A HEIF uuid box Whombat doesn’t follow.');
        if (payload > 16) ranges.push([at + header + 16, at + size]);
      }
      const skipped = await reader.skipBytes(payload);
      if (toEnd) break;
      if (skipped < payload) throw new CannotClean('A HEIF box ends early.');
    }
    if (!sawFtyp || meta === null) throw new CannotClean('A HEIF file without ftyp or meta.');
    const size = reader.position;
    for (const r of meta) ranges.push(r);
    ranges.sort((a, b) => a[0] - b[0]);
    for (const [s, e] of ranges) {
      if (s < 0 || e > size || s >= e) throw new CannotClean('A metadata item lies outside the file.');
    }
    return { ranges, size };
  } finally {
    await reader.close();
  }
}

/** Pass two: the file as it is, with the planned ranges cleared. */
export async function* writeHeif(
  source: ByteSource,
  plan: HeifPlan,
  result: ExifStripResult,
): AsyncGenerator<Uint8Array> {
  const { ranges } = plan;
  let at = 0;
  let r = 0;
  for await (const chunk of source) {
    const start = at;
    const end = at + chunk.byteLength;
    at = end;
    while (r < ranges.length && (ranges[r]?.[1] ?? 0) <= start) r++;
    if (r >= ranges.length || (ranges[r]?.[0] ?? end) >= end) {
      yield chunk;
      continue;
    }
    const copy = Buffer.from(chunk);
    for (let i = r; i < ranges.length; i++) {
      const [s, e] = ranges[i] as [number, number];
      if (s >= end) break;
      copy.fill(0, Math.max(s, start) - start, Math.min(e, end) - start);
    }
    yield copy;
  }
  if (at !== plan.size) throw new Error('The original changed while it was packaged.');
  if (ranges.length > 0) result.stripped = true;
}
