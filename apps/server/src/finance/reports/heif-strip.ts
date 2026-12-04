/**
 * HEIC and AVIF photos (HEIF, ISO/IEC 23008-12, on the ISO base media file format) for the period package: their Exif
 * and XMP are items of the `meta` box, whose bytes `iloc` places in the file (usually in `mdat`, sometimes in `idat`).
 * The package's copy keeps every byte where it was and writes zeros over those items' bytes, so nothing has to be
 * re-encoded or moved, and a photo's rotation (`irot`, `imir`) stays as it was. Zeros also go over what can hold old
 * metadata without being one of those items: the contents of padding boxes (`free`, `skip`) and of a vendor's `uuid`
 * box, every byte of `mdat` and `idat` that no kept image item reads (an item taken out of the index but left in
 * place, say), and the free text of the boxes that stay: each item's name (an app can write the file's name there) and
 * the handler's name, each at the same length, so every offset still holds.
 *
 * Only what Whombat knows passes: listed boxes, item types, item properties and versions, and item references and
 * groups that hold nothing but ids. A first pass reads the box headers (skipping their payloads) and the `meta` box (at
 * most 4 MiB) and works out which bytes to clear; anything it can't follow (an image sequence, an item placed by
 * reference, an unknown property, an embedded image of another format such as a PNG or JPEG item, a reference or group
 * with more than ids, a box cut short) throws `CannotClean`, so the file is left out rather than sent with its
 * metadata. The second pass streams the file with those bytes cleared.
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

/** Padding boxes: they stay where they are with their contents cleared, as an editor can leave old metadata in them. */
const PADDING = new Set(['free', 'skip']);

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

/**
 * Image and derived image item types in `iinf`. Exif and XMP items are cleared; any other item (an embedded PNG or
 * JPEG, an unknown type) fails closed.
 */
const HEIF_ITEM_KEEP = new Set(['hvc1', 'av01', 'avc1', 'vvc1', 'grid', 'iden', 'iovl', 'tmap']);

/**
 * Item properties in `ipco` that say how to decode and show an image: its size, pixels, colour, codec set-up, layers,
 * rotation, mirroring, crop, aspect ratio, auxiliary role and light levels; and padding (cleared). Anything else, such
 * as a user description (`udes`), a timestamp (`itai`, `crtt`, `mdft`) or a property Whombat doesn't know, fails
 * closed.
 */
const IPCO_KEEP = new Set([
  'ispe',
  'pixi',
  'colr',
  'hvcC',
  'lhvC',
  'av1C',
  'vvcC',
  'avcC',
  'oinf',
  'tols',
  'lsel',
  'a1op',
  'a1lx',
  'irot',
  'imir',
  'clap',
  'pasp',
  'rloc',
  'iscl',
  'ccst',
  'auxC',
  'clli',
  'mdcv',
  'cclv',
  'amve',
  'free',
  'skip',
]);

/** A few bytes the copy writes over the original's at `at` (an XMP item's content type, once its name is cleared). */
interface HeifWrite {
  at: number;
  bytes: Buffer;
}

/** Byte ranges `[start, end)` of the file to clear, what to write after clearing them, and the file's length. */
export interface HeifPlan {
  ranges: [number, number][];
  writes: HeifWrite[];
  size: number;
}

/** The content type an XMP item keeps (written back after its name and other text are cleared). */
const XMP_TYPE = Buffer.from('application/rdf+xml', 'latin1');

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

/** The `meta` box's items Whombat clears (Exif, XMP) and the image items it keeps, and where their text is. */
interface ItemKinds {
  metadata: Set<number>;
  images: Set<number>;
  /** Each item's name and anything after it in its `infe` box, to clear (offsets in the `meta` payload). */
  names: [number, number][];
  /** Where each XMP item's content type goes back once its text is cleared (offsets in the `meta` payload). */
  xmpTypes: number[];
}

/** The kinds of the `meta` box's items; rejects unknown versions, `uri `, `mime` other than XMP, and unknown types. */
function itemKinds(b: Buffer, iinf: ChildBox): ItemKinds {
  const r = new BoxBytes(b, iinf.start, iinf.end);
  const version = r.u8();
  r.u8();
  r.u16(); // flags
  if (version > 1) throw new CannotClean('An unknown iinf version.');
  const entryCount = version === 0 ? r.u16() : r.u32();
  const boxes = childBoxes(b, r.at, iinf.end);
  if (boxes.length !== entryCount) throw new CannotClean('An iinf entry count does not match its boxes.');
  const kinds: ItemKinds = { metadata: new Set(), images: new Set(), names: [], xmpTypes: [] };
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
    let nameAt: number;
    if (v >= 2) {
      id = v === 2 ? e.u16() : e.u32();
      protectionIndex = e.u16();
      type = e.fourcc();
      nameAt = e.at;
      e.cstring(); // item name
      if (type === 'mime') contentType = e.cstring();
    } else {
      id = e.u16();
      protectionIndex = e.u16();
      nameAt = e.at;
      e.cstring();
      contentType = e.cstring();
      type = 'mime';
    }
    if (protectionIndex !== 0) throw new CannotClean('A protected HEIF item.');
    if (type === 'Exif') {
      kinds.metadata.add(id);
    } else if (type === 'mime') {
      // XMP is cleared. An image of another format inside (a PNG, a JPEG) would need its own cleaning: left out.
      const media = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
      if (media !== 'application/rdf+xml') throw new CannotClean('A HEIF mime item Whombat doesn’t clean.');
      // Its name and content type came first, so its type fits back right after an empty name.
      if (nameAt + 1 + XMP_TYPE.length > infe.end) throw new CannotClean('A HEIF XMP item ends early.');
      kinds.metadata.add(id);
      kinds.xmpTypes.push(nameAt + 1);
    } else if (type === 'uri ') {
      throw new CannotClean('A HEIF uri item Whombat doesn’t follow.');
    } else if (HEIF_ITEM_KEEP.has(type)) {
      kinds.images.add(id);
    } else {
      throw new CannotClean('An unknown HEIF item type.');
    }
    // The name is free text, and so is what can follow it (a content encoding, an older version's extension).
    kinds.names.push([nameAt, infe.end]);
  }
  return kinds;
}

/** Where `iloc` places the items: the metadata items' bytes to clear, and the bytes the kept image items read. */
function itemRanges(
  b: Buffer,
  iloc: ChildBox,
  kinds: ItemKinds,
  idat: [number, number] | null,
): { clear: [number, number][]; used: [number, number][] } {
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
  const clear: [number, number][] = [];
  const used: [number, number][] = [];
  const found = new Set<number>();
  for (let i = 0; i < count; i++) {
    const id = version < 2 ? r.u16() : r.u32();
    const method = version === 1 || version === 2 ? r.u16() & 0x0f : 0;
    const dataReference = r.u16();
    if (dataReference !== 0) throw new CannotClean('A HEIF item with a data reference.');
    const base = r.sized(baseOffsetSize);
    const extents = r.u16();
    const metadata = kinds.metadata.has(id);
    const image = kinds.images.has(id);
    if (metadata) {
      found.add(id);
      if (extents === 0) throw new CannotClean('A metadata item without extents.');
    }
    for (let x = 0; x < extents; x++) {
      if (indexSize > 0) r.sized(indexSize);
      const offset = r.sized(offsetSize);
      const length = r.sized(lengthSize);
      if (metadata) {
        if (length === 0) throw new CannotClean('A metadata item without a length.');
        if (method === 0) clear.push([base + offset, base + offset + length]);
        else if (method === 1 && idat)
          clear.push([idat[0] + base + offset, idat[0] + base + offset + length]);
        else throw new CannotClean('A metadata item placed in a way Whombat doesn’t follow.');
      } else if (image) {
        // A length of 0 reads to the end of the file (or of `idat`); an item built from other items (method 2) reads
        // their bytes, which count with those items.
        if (method === 0) used.push([base + offset, length === 0 ? Infinity : base + offset + length]);
        else if (method === 1) {
          if (!idat) throw new CannotClean('An image item in an idat box that isn’t there.');
          used.push([idat[0] + base + offset, length === 0 ? idat[1] : idat[0] + base + offset + length]);
        }
      }
    }
  }
  for (const id of kinds.metadata) {
    if (!found.has(id)) throw new CannotClean('A metadata item missing from iloc.');
  }
  return { clear, used };
}

/**
 * `iprp` holds item properties (`ipco`) and their associations (`ipma`) only, each property one Whombat knows.
 * Returns the padding to clear, as file ranges (`start` is the `meta` payload's offset in the file).
 */
function checkIprp(b: Buffer, iprp: ChildBox, start: number): [number, number][] {
  const clear: [number, number][] = [];
  for (const child of childBoxes(b, iprp.start, iprp.end)) {
    if (child.type === 'ipco') {
      for (const prop of childBoxes(b, child.start, child.end)) {
        if (!IPCO_KEEP.has(prop.type))
          throw new CannotClean(`A HEIF item property Whombat doesn’t follow: ${prop.type}.`);
        if (PADDING.has(prop.type)) clear.push([start + prop.start, start + prop.end]);
      }
    } else if (PADDING.has(child.type)) {
      clear.push([start + child.start, start + child.end]);
    } else if (child.type !== 'ipma') {
      throw new CannotClean('An unknown box inside iprp.');
    }
  }
  return clear;
}

/** `iref` may only say which items refer to which: per reference, the item's id, a count and the ids it refers to. */
function checkIref(b: Buffer, iref: ChildBox): void {
  const r = new BoxBytes(b, iref.start, iref.end);
  const version = r.u8();
  r.u8();
  r.u16();
  if (version > 1) throw new CannotClean('An unknown iref version.');
  for (const ref of childBoxes(b, r.at, iref.end)) {
    const e = new BoxBytes(b, ref.start, ref.end);
    const id = () => (version === 0 ? e.u16() : e.u32());
    id();
    const count = e.u16();
    for (let i = 0; i < count; i++) id();
    if (e.at !== ref.end) throw new CannotClean('An item reference with more than ids.');
  }
}

/** `grpl` may only group items (an HDR gain map with its image, say): per group, its id, a count and the ids in it. */
function checkGrpl(b: Buffer, grpl: ChildBox): void {
  for (const group of childBoxes(b, grpl.start, grpl.end)) {
    const e = new BoxBytes(b, group.start, group.end);
    if (e.u8() !== 0) throw new CannotClean('An unknown entity group version.');
    e.u8();
    e.u16();
    e.u32(); // the group's id
    const count = e.u32();
    for (let i = 0; i < count; i++) e.u32();
    if (e.at !== group.end) throw new CannotClean('An entity group with more than ids.');
  }
}

/** `dinf` may only say that the items are in this file: `dref` entries of `url ` without a location. */
function checkDinf(b: Buffer, dinf: ChildBox): void {
  for (const dref of childBoxes(b, dinf.start, dinf.end)) {
    if (dref.type !== 'dref') throw new CannotClean('An unknown box inside dinf.');
    const r = new BoxBytes(b, dref.start, dref.end);
    if (r.u8() !== 0) throw new CannotClean('An unknown dref version.');
    r.u8();
    r.u16();
    const count = r.u32();
    const entries = childBoxes(b, r.at, dref.end);
    if (entries.length !== count) throw new CannotClean('A dref entry count does not match its boxes.');
    for (const entry of entries) {
      // A location (a URL) is text Whombat would pass on; a self-contained entry has none.
      const empty = b.subarray(entry.start + 4, entry.end).every((x) => x === 0);
      if (entry.type !== 'url ' || entry.end - entry.start < 4 || b[entry.start] !== 0 || !empty)
        throw new CannotClean('A HEIF data reference Whombat doesn’t follow.');
    }
  }
}

/** What the `meta` box says to clear and keep, as file ranges. */
interface MetaPlan {
  /** The Exif and XMP items, the padding inside `meta`, and the items' and handler's names. */
  clear: [number, number][];
  /** The XMP items' content types, written back over their cleared text. */
  writes: HeifWrite[];
  /** The bytes the kept image items read (`Infinity`: to the end of the file). */
  used: [number, number][];
  /** Where `idat`'s data is, when there is one. */
  idat: [number, number] | null;
}

/** The `meta` box's plan, from its payload read whole (`start` = its offset in the file). */
function metaPlan(payload: Buffer, start: number): MetaPlan {
  // `meta` is a full box: version (0) and flags come first.
  if (payload.length < 4) throw new CannotClean('A HEIF meta box ends early.');
  if (payload[0] !== 0) throw new CannotClean('An unknown HEIF meta version.');
  const children = childBoxes(payload, 4, payload.length);
  const clear: [number, number][] = [];
  let iinf: ChildBox | null = null;
  let iloc: ChildBox | null = null;
  let idat: ChildBox | null = null;
  for (const c of children) {
    if (!META_KEEP.has(c.type))
      throw new CannotClean(`A HEIF meta child box Whombat doesn’t follow: ${c.type}.`);
    if (c.type === 'hdlr') {
      // Version and flags, a reserved field, the handler type, 12 reserved bytes, then a name.
      if (c.end - c.start < 24 || payload[c.start] !== 0) throw new CannotClean('An unknown hdlr version.');
      // Only the handler type says how to read the file: the reserved fields and the name (free text) are cleared.
      clear.push([start + c.start + 4, start + c.start + 8], [start + c.start + 12, start + c.end]);
    }
    if (c.type === 'pitm' && (c.end - c.start < 4 || (payload[c.start] ?? 0) > 1))
      throw new CannotClean('An unknown pitm version.');
    if (c.type === 'iref') checkIref(payload, c);
    if (c.type === 'grpl') checkGrpl(payload, c);
    if (PADDING.has(c.type)) clear.push([start + c.start, start + c.end]);
    if (c.type === 'dinf') checkDinf(payload, c);
    if (c.type === 'iprp') clear.push(...checkIprp(payload, c, start));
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
  const kinds: ItemKinds = iinf
    ? itemKinds(payload, iinf)
    : { metadata: new Set(), images: new Set(), names: [], xmpTypes: [] };
  if (kinds.metadata.size > 0 && !iloc) throw new CannotClean('Metadata items without their places.');
  for (const [s, e] of kinds.names) clear.push([start + s, start + e]);
  const writes = kinds.xmpTypes.map((at) => ({ at: start + at, bytes: XMP_TYPE }));
  const idatRange: [number, number] | null = idat ? [start + idat.start, start + idat.end] : null;
  if (!iloc) return { clear, writes, used: [], idat: idatRange };
  // Always parse `iloc` so an item with `dataReference !== 0` or an unknown version fails closed even without Exif/XMP.
  const placed = itemRanges(payload, iloc, kinds, idatRange);
  return { clear: [...clear, ...placed.clear], writes, used: placed.used, idat: idatRange };
}

/** `ranges` sorted, without empty ones, and joined where they touch or overlap. */
function joined(ranges: readonly [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const [s, e] of ranges.filter(([s, e]) => e > s).sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

/** Whether two joined lists of ranges share a byte. */
function overlap(a: readonly [number, number][], b: readonly [number, number][]): boolean {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const [as, ae] = a[i] as [number, number];
    const [bs, be] = b[j] as [number, number];
    if (as < be && bs < ae) return true;
    if (ae <= be) i++;
    else j++;
  }
  return false;
}

/** The parts of the joined ranges `areas` that the joined ranges `used` don't cover. */
function uncovered(
  areas: readonly [number, number][],
  used: readonly [number, number][],
): [number, number][] {
  const out: [number, number][] = [];
  let j = 0;
  for (const [s, e] of areas) {
    let at = s;
    while (j < used.length && (used[j]?.[1] ?? 0) <= at) j++;
    for (let k = j; k < used.length && at < e; k++) {
      const [us, ue] = used[k] as [number, number];
      if (us >= e) break;
      if (us > at) out.push([at, us]);
      at = Math.max(at, ue);
    }
    if (at < e) out.push([at, e]);
  }
  return out;
}

/** Pass one: the ranges to clear (see the header). */
export async function planHeif(source: ByteSource): Promise<HeifPlan> {
  const reader = new ChunkReader(source);
  try {
    // Ranges whose end is `Infinity` run to the end of the file, known once it has been read.
    const clear: [number, number][] = [];
    const data: [number, number][] = [];
    let meta: MetaPlan | null = null;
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
      const end = toEnd ? Infinity : at + size;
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
        meta = metaPlan(bytes, at + header);
        continue;
      }
      if (type === 'uuid') {
        // A final EOF-sized vendor box or malformed uuid fails closed; a fixed-size uuid clears its payload past the 16-byte id.
        if (toEnd || payload < 16) throw new CannotClean('A HEIF uuid box Whombat doesn’t follow.');
        clear.push([at + header + 16, end]);
      }
      if (PADDING.has(type)) clear.push([at + header, end]);
      if (type === 'mdat') data.push([at + header, end]);
      const skipped = await reader.skipBytes(payload);
      if (toEnd) break;
      if (skipped < payload) throw new CannotClean('A HEIF box ends early.');
    }
    if (!sawFtyp || meta === null) throw new CannotClean('A HEIF file without ftyp or meta.');
    const size = reader.position;
    // An empty range (an empty padding box, an empty name) is fine: there is nothing to clear.
    for (const [s, e] of meta.clear) {
      if (s < 0 || e > size || s > e) throw new CannotClean('A metadata item lies outside the file.');
    }
    const inFile = (ranges: readonly [number, number][]) =>
      ranges.map(([s, e]): [number, number] => [s, Math.min(e, size)]);
    const cleared = joined(inFile([...clear, ...meta.clear]));
    const used = joined(inFile(meta.used));
    if (overlap(cleared, used)) throw new CannotClean('An image item shares bytes with metadata or padding.');
    // What `mdat` and `idat` hold that no kept image reads: an item left out of the index, or anything else.
    const unused = uncovered(joined(inFile([...data, ...(meta.idat ? [meta.idat] : [])])), used);
    return { ranges: joined([...cleared, ...unused]), writes: meta.writes, size };
  } finally {
    await reader.close();
  }
}

/** Pass two: the file as it is, with the planned ranges cleared and the planned bytes written over them. */
export async function* writeHeif(
  source: ByteSource,
  plan: HeifPlan,
  result: ExifStripResult,
): AsyncGenerator<Uint8Array> {
  const { ranges, writes } = plan;
  let at = 0;
  let r = 0;
  let w = 0;
  let changed = false;
  for await (const chunk of source) {
    const start = at;
    const end = at + chunk.byteLength;
    at = end;
    while (r < ranges.length && (ranges[r]?.[1] ?? 0) <= start) r++;
    while (w < writes.length && (writes[w]?.at ?? 0) + (writes[w]?.bytes.length ?? 0) <= start) w++;
    const touched =
      (r < ranges.length && (ranges[r]?.[0] ?? end) < end) ||
      (w < writes.length && (writes[w]?.at ?? end) < end);
    if (!touched) {
      yield chunk;
      continue;
    }
    const copy = Buffer.from(chunk);
    for (let i = r; i < ranges.length; i++) {
      const [s, e] = ranges[i] as [number, number];
      if (s >= end) break;
      copy.fill(0, Math.max(s, start) - start, Math.min(e, end) - start);
    }
    for (let i = w; i < writes.length; i++) {
      const { at: from, bytes } = writes[i] as HeifWrite;
      if (from >= end) break;
      const s = Math.max(from, start);
      const e = Math.min(from + bytes.length, end);
      if (s < e) bytes.copy(copy, s - start, s - from, e - from);
    }
    // Only bytes that read differently now count as metadata taken out (padding and names are often empty already).
    if (!changed && !copy.equals(chunk)) changed = true;
    yield copy;
  }
  if (at !== plan.size) throw new Error('The original changed while it was packaged.');
  if (changed) result.stripped = true;
}
