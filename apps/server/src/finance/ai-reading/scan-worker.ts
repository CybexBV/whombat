/**
 * The page pictures of a scanned PDF for Finance's AI reading, and the worker thread that finds them (`scan-read.ts`
 * starts one per read). A scan is a PDF whose pages are pictures: a model that reads images reads them in the order of
 * the pages, so the pictures are found the way a PDF reader finds them: from the document's catalog through its page
 * tree, each page's resources (and the forms they draw) naming the images it shows, and its content drawing them
 * (`Do`): a picture a page's resources name but its content never draws is another page's (resources shared between
 * pages). Object streams, a `/Length` held in another object and nested dictionaries are followed. JPEG pictures go as
 * they are; deflated ones (with or without PNG predictors) become PNG files; any other kind is left out, and so is a
 * picture too small to be a page (a logo, a stamp). A page counts as shown only when a picture it is proven to draw
 * goes; one whose page-sized picture is left out (another encoding, over budget) is told apart, so the caller can say
 * how much of the document a model sees.
 *
 * Bounded: at most `maxPages` pages and `maxImages` pictures, each within `maxPixels` and `maxImageBytes`, all within
 * `maxTotalBytes`; the worker has its own heap limit and the caller a time limit.
 *
 * This module is loaded two ways: imported by tests (the functions below), and as a worker's entry. From source Node
 * strips its types; a release runs it as `app/scan-worker.mjs`, its own esbuild entry (scripts/package). So it imports
 * only Node built-ins, never a workspace package or a relative module, and uses only erasable TypeScript.
 */
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { crc32, deflateSync, inflateSync } from 'node:zlib';

/** `workerData.role` of the scan worker: the module only reads a job in a worker started with it. */
export const SCAN_WORKER_ROLE = 'whombat-finance-scan';

export interface ScanBudgets {
  /** Pages looked at, from the first. */
  maxPages: number;
  /** Pictures sent at most. */
  maxImages: number;
  /** Pixels of one picture at most. */
  maxPixels: number;
  /** The longer side of one picture at most. */
  maxSide: number;
  /** Bytes of one picture as sent at most. */
  maxImageBytes: number;
  /** Bytes of all pictures together at most. */
  maxTotalBytes: number;
  /** The shorter side a picture has at least to count as a page (a logo or a stamp is smaller). */
  minEdge: number;
}

export interface ScanImage {
  /** The page it is on, from 1. */
  page: number;
  mediaType: 'image/jpeg' | 'image/png';
  ext: 'jpg' | 'png';
  bytes: Uint8Array;
  width: number;
  height: number;
}

export type ScanResult =
  | {
      ok: true;
      /** How many pages the document has (0 when its page tree couldn't be read). */
      pages: number;
      /** The page pictures, in page order. */
      images: ScanImage[];
      /** The pages (from 1, of the first `maxPages`) a picture among `images` is proven to be drawn on. */
      shown: number[];
      /** The pages that draw a page-sized picture left out of `images` (another encoding, over budget). */
      unshown: number[];
    }
  | { ok: false; why: 'broken' | 'too_big' | 'too_slow' };

export interface ScanJob {
  role: typeof SCAN_WORKER_ROLE;
  bytes: Uint8Array;
  budgets: ScanBudgets;
}

/* Values ------------------------------------------------------------------------------------------------------------ */

type PdfValue = number | boolean | null | PdfName | PdfString | PdfRef | PdfDict | PdfValue[];
interface PdfName {
  n: string;
}
interface PdfString {
  s: string;
}
interface PdfRef {
  r: number;
}
interface PdfDict {
  d: Record<string, PdfValue>;
}

const isName = (v: PdfValue | undefined): v is PdfName => !!v && typeof v === 'object' && 'n' in v;
const isRef = (v: PdfValue | undefined): v is PdfRef => !!v && typeof v === 'object' && 'r' in v;
const isDict = (v: PdfValue | undefined): v is PdfDict => !!v && typeof v === 'object' && 'd' in v;
const isString = (v: PdfValue | undefined): v is PdfString => !!v && typeof v === 'object' && 's' in v;

/** The largest nesting a value may have (a hostile file's deep arrays never overflow the stack). */
const MAX_DEPTH = 64;

const WHITE = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([40, 41, 60, 62, 91, 93, 123, 125, 47, 37]);

class Lexer {
  readonly s: string;
  pos: number;
  constructor(s: string, pos: number) {
    this.s = s;
    this.pos = pos;
  }

  skip(): void {
    const s = this.s;
    while (this.pos < s.length) {
      const c = s.charCodeAt(this.pos);
      if (WHITE.has(c)) this.pos++;
      else if (c === 37) {
        while (this.pos < s.length && s[this.pos] !== '\n' && s[this.pos] !== '\r') this.pos++;
      } else break;
    }
  }

  /** A regular word (a number, `true`, `R`, `obj`, `stream` …) at the position, without moving past it. */
  word(): string {
    this.skip();
    let end = this.pos;
    while (end < this.s.length) {
      const c = this.s.charCodeAt(end);
      if (WHITE.has(c) || DELIM.has(c)) break;
      end++;
    }
    return this.s.slice(this.pos, end);
  }

  value(depth = 0): PdfValue {
    if (depth > MAX_DEPTH) throw new Error('too deep');
    this.skip();
    const s = this.s;
    const c = s[this.pos];
    if (c === undefined) throw new Error('end of file');
    if (c === '<' && s[this.pos + 1] === '<') {
      this.pos += 2;
      const d: Record<string, PdfValue> = {};
      for (;;) {
        this.skip();
        if (s[this.pos] === '>' && s[this.pos + 1] === '>') {
          this.pos += 2;
          return { d };
        }
        const key = this.value(depth + 1);
        if (!isName(key)) throw new Error('bad key');
        d[key.n] = this.value(depth + 1);
      }
    }
    if (c === '[') {
      this.pos++;
      const a: PdfValue[] = [];
      for (;;) {
        this.skip();
        if (s[this.pos] === ']') {
          this.pos++;
          return a;
        }
        if (this.pos >= s.length) throw new Error('end of file');
        a.push(this.value(depth + 1));
      }
    }
    if (c === '/') {
      this.pos++;
      let end = this.pos;
      while (end < s.length) {
        const k = s.charCodeAt(end);
        if (WHITE.has(k) || DELIM.has(k)) break;
        end++;
      }
      const raw = s.slice(this.pos, end);
      this.pos = end;
      return {
        n: raw.replace(/#([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(Number.parseInt(h, 16))),
      };
    }
    if (c === '(') return { s: this.literal() };
    if (c === '<') {
      const end = s.indexOf('>', this.pos);
      if (end < 0) throw new Error('end of file');
      const hex = s.slice(this.pos + 1, end).replace(/\s+/g, '');
      this.pos = end + 1;
      let out = '';
      for (let i = 0; i < hex.length; i += 2)
        out += String.fromCharCode(Number.parseInt(hex.slice(i, i + 2).padEnd(2, '0'), 16));
      return { s: out };
    }
    const w = this.word();
    if (w === '') throw new Error('unexpected');
    this.pos += w.length;
    if (w === 'true') return true;
    if (w === 'false') return false;
    if (w === 'null') return null;
    const n = Number(w);
    if (!Number.isFinite(n)) throw new Error('unexpected');
    // `12 0 R`: a reference.
    if (Number.isInteger(n) && n >= 0) {
      const save = this.pos;
      const gen = this.word();
      if (/^\d+$/.test(gen)) {
        this.pos += gen.length;
        if (this.word() === 'R') {
          this.pos += 1;
          return { r: n };
        }
      }
      this.pos = save;
    }
    return n;
  }

  literal(): string {
    const s = this.s;
    let depth = 0;
    let out = '';
    this.pos++;
    while (this.pos < s.length) {
      const c = s[this.pos++];
      if (c === '\\') {
        const e = s[this.pos++];
        if (e === 'n') out += '\n';
        else if (e === 'r') out += '\r';
        else if (e === 't') out += '\t';
        else if (e === 'b') out += '\b';
        else if (e === 'f') out += '\f';
        else if (e !== undefined && /[0-7]/.test(e)) {
          let oct = e;
          while (oct.length < 3 && /[0-7]/.test(s[this.pos] ?? '')) oct += s[this.pos++];
          out += String.fromCharCode(Number.parseInt(oct, 8) & 0xff);
        } else if (e === '\r') {
          if (s[this.pos] === '\n') this.pos++;
        } else if (e !== '\n' && e !== undefined) out += e;
      } else if (c === '(') {
        depth++;
        out += c;
      } else if (c === ')') {
        if (depth === 0) return out;
        depth--;
        out += c;
      } else out += c;
    }
    throw new Error('end of file');
  }
}

/* The document ------------------------------------------------------------------------------------------------------- */

interface PdfObject {
  value: PdfValue;
  /** The stream's bytes as stored (still encoded), for a stream object. */
  stream: Uint8Array | null;
}

/** A PDF's objects, found by number, each read once when first asked for. */
export class PdfDocument {
  readonly #s: string;
  readonly #bytes: Uint8Array;
  readonly #offsets = new Map<number, number>();
  readonly #objects = new Map<number, PdfObject | null>();
  /** Objects held in object streams: number → [stream object, index]. */
  #packed: Map<number, [number, number]> | null = null;
  readonly #resolving = new Set<number>();
  readonly maxDecoded: number;

  constructor(bytes: Uint8Array, maxDecoded: number) {
    this.#bytes = bytes;
    this.#s = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
    this.maxDecoded = maxDecoded;
    // Every `N G obj` in the file; a later one (an incremental update) replaces an earlier one.
    const re = /(?:^|[\s>\]])(\d{1,10})\s+(\d{1,5})\s+obj\b/g;
    for (let m = re.exec(this.#s); m; m = re.exec(this.#s)) {
      const num = Number(m[1]);
      this.#offsets.set(num, m.index + m[0].length);
    }
  }

  /** The value of object `num`, or undefined. */
  object(num: number): PdfObject | undefined {
    if (this.#objects.has(num)) return this.#objects.get(num) ?? undefined;
    if (this.#resolving.has(num)) return undefined;
    this.#resolving.add(num);
    try {
      const at = this.#offsets.get(num);
      const found = at !== undefined ? this.#direct(at) : this.#fromObjectStream(num);
      this.#objects.set(num, found ?? null);
      return found ?? undefined;
    } finally {
      this.#resolving.delete(num);
    }
  }

  /** `v` with a reference followed (once, and again while it points at another reference). */
  resolve(v: PdfValue | undefined): PdfValue | undefined {
    let cur = v;
    for (let i = 0; i < 8 && isRef(cur); i++) cur = this.object(cur.r)?.value;
    return cur;
  }

  dict(v: PdfValue | undefined): Record<string, PdfValue> | null {
    const r = this.resolve(v);
    return isDict(r) ? r.d : null;
  }

  #direct(at: number): PdfObject | null {
    const lex = new Lexer(this.#s, at);
    let value: PdfValue;
    try {
      value = lex.value();
    } catch {
      return null;
    }
    if (!isDict(value) || lex.word() !== 'stream') return { value, stream: null };
    lex.pos += 'stream'.length;
    if (this.#s[lex.pos] === '\r') lex.pos++;
    if (this.#s[lex.pos] === '\n') lex.pos++;
    const start = lex.pos;
    // The length as the dictionary says, directly or in another object; else up to `endstream`.
    const said = this.resolve(value.d.Length);
    let end = -1;
    if (typeof said === 'number' && Number.isInteger(said) && said >= 0 && start + said <= this.#s.length) {
      const after = new Lexer(this.#s, start + said);
      if (after.word() === 'endstream') end = start + said;
    }
    if (end < 0) {
      const found = this.#s.indexOf('endstream', start);
      if (found < 0) return { value, stream: null };
      end = found;
      if (this.#s[end - 1] === '\n') end--;
      if (this.#s[end - 1] === '\r') end--;
    }
    return { value, stream: this.#bytes.subarray(start, end) };
  }

  #fromObjectStream(num: number): PdfObject | null {
    if (!this.#packed) {
      this.#packed = new Map();
      for (const [streamNum, at] of this.#offsets) {
        // Only objects whose dictionary names `/ObjStm` before their stream begins.
        const head = this.#s.slice(at, at + 400);
        if (!/\/Type\s*\/ObjStm/.test(head.split('stream')[0] ?? '')) continue;
        const obj = this.object(streamNum);
        if (!obj?.stream || !isDict(obj.value)) continue;
        const n = obj.value.d.N;
        const first = obj.value.d.First;
        if (typeof n !== 'number' || typeof first !== 'number') continue;
        const data = decodeStream(this, obj);
        if (!data) continue;
        const text = Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('latin1');
        const header = text.slice(0, first).trim().split(/\s+/).map(Number);
        for (let i = 0; i < Math.min(n, 100_000) && 2 * i + 1 < header.length; i++) {
          const inner = header[2 * i];
          if (inner !== undefined && !this.#offsets.has(inner) && !this.#packed.has(inner))
            this.#packed.set(inner, [streamNum, i]);
        }
      }
    }
    const where = this.#packed.get(num);
    if (!where) return null;
    const holder = this.object(where[0]);
    if (!holder?.stream || !isDict(holder.value)) return null;
    const first = holder.value.d.First;
    if (typeof first !== 'number') return null;
    const data = decodeStream(this, holder);
    if (!data) return null;
    const text = Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('latin1');
    const header = text.slice(0, first).trim().split(/\s+/).map(Number);
    const offset = header[2 * where[1] + 1];
    if (offset === undefined || !Number.isFinite(offset)) return null;
    try {
      return { value: new Lexer(text, first + offset).value(), stream: null };
    } catch {
      return null;
    }
  }

  /** The document catalog: from the last trailer or cross-reference stream naming one, else any `/Catalog`. */
  catalog(): Record<string, PdfValue> | null {
    const s = this.#s;
    let root: PdfValue | undefined;
    for (
      let at = s.lastIndexOf('trailer');
      at >= 0 && root === undefined;
      at = s.lastIndexOf('trailer', at - 1)
    ) {
      try {
        const v = new Lexer(s, at + 'trailer'.length).value();
        if (isDict(v) && v.d.Root) root = v.d.Root;
      } catch {}
    }
    if (root === undefined) {
      for (const [num, at] of this.#offsets) {
        if (!/\/Type\s*\/XRef/.test(s.slice(at, at + 400))) continue;
        const v = this.object(num)?.value;
        if (isDict(v) && v.d.Root) root = v.d.Root;
      }
    }
    const found = this.dict(root);
    if (found) return found;
    for (const [num, at] of this.#offsets) {
      if (!/\/Type\s*\/Catalog/.test(s.slice(at, at + 400))) continue;
      const d = this.dict({ r: num });
      if (d) return d;
    }
    return null;
  }

  /** The pages in order, each with the resources it uses (its own, or those it inherits). */
  pages(limit: number): { count: number; pages: Record<string, PdfValue>[] } {
    const root = this.catalog();
    const out: Record<string, PdfValue>[] = [];
    let count = 0;
    const seen = new Set<PdfValue>();
    const walk = (node: PdfValue | undefined, inherited: PdfValue | undefined, depth: number): void => {
      if (depth > MAX_DEPTH || count > 10_000) return;
      const key = isRef(node) ? node.r : node;
      if (key !== undefined && seen.has(key as PdfValue)) return;
      if (key !== undefined) seen.add(key as PdfValue);
      const d = this.dict(node);
      if (!d) return;
      const resources = d.Resources ?? inherited;
      const kids = this.resolve(d.Kids);
      const type = this.resolve(d.Type);
      if (Array.isArray(kids) && !(isName(type) && type.n === 'Page')) {
        for (const kid of kids) walk(kid, resources, depth + 1);
        return;
      }
      count++;
      if (out.length < limit) out.push({ ...d, Resources: resources ?? null });
    };
    walk(root?.Pages, undefined, 0);
    return { count, pages: out };
  }
}

/* Streams ------------------------------------------------------------------------------------------------------------ */

const asList = (v: PdfValue | undefined): PdfValue[] =>
  v === undefined || v === null ? [] : Array.isArray(v) ? v : [v];

/** A stream's bytes with its filters undone, or null for a filter this reader doesn't undo or output over budget. */
function decodeStream(doc: PdfDocument, obj: PdfObject, keepLast: readonly string[] = []): Uint8Array | null {
  if (!obj.stream || !isDict(obj.value)) return null;
  const filters = asList(doc.resolve(obj.value.d.Filter)).map((f) =>
    isName(doc.resolve(f)) ? (doc.resolve(f) as PdfName).n : '',
  );
  const parms = asList(doc.resolve(obj.value.d.DecodeParms ?? obj.value.d.DP));
  let data: Uint8Array = obj.stream;
  for (let i = 0; i < filters.length; i++) {
    const f = filters[i];
    if (i === filters.length - 1 && f && keepLast.includes(f)) return data;
    if (f === 'FlateDecode' || f === 'Fl') {
      try {
        data = inflateSync(data, { maxOutputLength: doc.maxDecoded });
      } catch {
        return null;
      }
      const p = doc.dict(parms[i]);
      const predictor = p ? doc.resolve(p.Predictor) : undefined;
      // A predictor on anything but an image's pixels (an object stream's, a cross-reference stream's): undone here.
      if (typeof predictor === 'number' && predictor >= 10 && keepLast.length === 0) {
        const columns = doc.resolve(p?.Columns);
        const undone = unpredict(data, typeof columns === 'number' ? columns : 1, 1, 8);
        if (!undone) return null;
        data = undone;
      } else if (typeof predictor === 'number' && predictor > 1 && keepLast.length === 0) return null;
    } else return null;
  }
  return data;
}

/** PNG-predicted rows (`Predictor` 10–15) undone: each row starts with its filter byte. Null when they don't fit. */
export function unpredict(
  data: Uint8Array,
  columns: number,
  colors: number,
  bits: number,
): Uint8Array | null {
  const bpp = Math.max(1, Math.ceil((colors * bits) / 8));
  const rowBytes = Math.ceil((columns * colors * bits) / 8);
  if (rowBytes <= 0 || data.length % (rowBytes + 1) !== 0) return null;
  const rows = data.length / (rowBytes + 1);
  const out = new Uint8Array(rows * rowBytes);
  for (let y = 0; y < rows; y++) {
    const type = data[y * (rowBytes + 1)];
    const src = y * (rowBytes + 1) + 1;
    const at = y * rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const raw = data[src + x] ?? 0;
      const left = x >= bpp ? (out[at + x - bpp] ?? 0) : 0;
      const up = y > 0 ? (out[at - rowBytes + x] ?? 0) : 0;
      const upLeft = y > 0 && x >= bpp ? (out[at - rowBytes + x - bpp] ?? 0) : 0;
      let v: number;
      if (type === 0) v = raw;
      else if (type === 1) v = raw + left;
      else if (type === 2) v = raw + up;
      else if (type === 3) v = raw + ((left + up) >> 1);
      else if (type === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        v = raw + (pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft);
      } else return null;
      out[at + x] = v & 0xff;
    }
  }
  return out;
}

/* Pictures ----------------------------------------------------------------------------------------------------------- */

function pngChunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

/** A PNG file of `rows` (unfiltered pixel rows, packed as a PDF stores them). */
export function pngOf(
  rows: Uint8Array,
  width: number,
  height: number,
  colorType: 0 | 2 | 3,
  bits: number,
  palette: Uint8Array | null,
): Uint8Array {
  const channels = colorType === 2 ? 3 : 1;
  const rowBytes = Math.ceil((width * channels * bits) / 8);
  const filtered = new Uint8Array(height * (rowBytes + 1));
  for (let y = 0; y < height; y++)
    filtered.set(rows.subarray(y * rowBytes, (y + 1) * rowBytes), y * (rowBytes + 1) + 1);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = bits;
  ihdr[9] = colorType;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    ...(palette ? [pngChunk('PLTE', palette)] : []),
    pngChunk('IDAT', deflateSync(filtered)),
    pngChunk('IEND', new Uint8Array(0)),
  ]);
}

/** How an image's pixels map to a PNG: its colour type, channels and palette; null for a colour space not handled. */
function colorOf(
  doc: PdfDocument,
  space: PdfValue | undefined,
  bits: number,
): { type: 0 | 2 | 3; channels: number; palette: Uint8Array | null } | null {
  const cs = doc.resolve(space);
  const name = isName(cs)
    ? cs.n
    : Array.isArray(cs) && isName(doc.resolve(cs[0]))
      ? (doc.resolve(cs[0]) as PdfName).n
      : '';
  if (name === 'DeviceGray' || name === 'G' || name === 'CalGray')
    return bits === 8 || bits === 1 ? { type: 0, channels: 1, palette: null } : null;
  if (name === 'DeviceRGB' || name === 'RGB' || name === 'CalRGB')
    return bits === 8 ? { type: 2, channels: 3, palette: null } : null;
  if (name === 'ICCBased' && Array.isArray(cs)) {
    const icc = doc.dict(cs[1]);
    const n = doc.resolve(icc?.N);
    if (n === 1 && (bits === 8 || bits === 1)) return { type: 0, channels: 1, palette: null };
    if (n === 3 && bits === 8) return { type: 2, channels: 3, palette: null };
    return null;
  }
  if ((name === 'Indexed' || name === 'I') && Array.isArray(cs) && [1, 2, 4, 8].includes(bits)) {
    const base = colorOf(doc, cs[1], 8);
    const high = doc.resolve(cs[2]);
    if (base?.type !== 2 || typeof high !== 'number' || high < 0 || high > 255) return null;
    const lookupValue = cs[3];
    let lookup: Uint8Array | null = null;
    const direct = doc.resolve(lookupValue);
    if (isString(direct)) lookup = Buffer.from(direct.s, 'latin1');
    else if (isRef(lookupValue)) {
      const obj = doc.object(lookupValue.r);
      lookup = obj ? decodeStream(doc, obj) : null;
    }
    const size = (high + 1) * 3;
    if (!lookup || lookup.length < size) return null;
    return { type: 3, channels: 1, palette: lookup.subarray(0, size) };
  }
  return null;
}

/** An image XObject as a file a model reads, or null (another kind, too small, over budget, or it doesn't decode). */
function pictureOf(doc: PdfDocument, obj: PdfObject, budgets: ScanBudgets): Omit<ScanImage, 'page'> | null {
  if (!obj.stream || !isDict(obj.value)) return null;
  const d = obj.value.d;
  const width = doc.resolve(d.Width ?? d.W);
  const height = doc.resolve(d.Height ?? d.H);
  if (
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isInteger(width) ||
    !Number.isInteger(height)
  )
    return null;
  if (Math.min(width, height) < budgets.minEdge || Math.max(width, height) > budgets.maxSide) return null;
  if (width * height > budgets.maxPixels) return null;
  if (doc.resolve(d.ImageMask) === true) return null;
  const filters = asList(doc.resolve(d.Filter)).map((f) =>
    isName(doc.resolve(f)) ? (doc.resolve(f) as PdfName).n : '',
  );
  const last = filters.at(-1);
  if (last === 'DCTDecode' || last === 'DCT') {
    const jpeg = decodeStream(doc, obj, ['DCTDecode', 'DCT']);
    if (jpeg?.[0] !== 0xff || jpeg[1] !== 0xd8 || jpeg.length > budgets.maxImageBytes) return null;
    return { mediaType: 'image/jpeg', ext: 'jpg', bytes: jpeg, width, height };
  }
  if (filters.some((f) => f !== 'FlateDecode' && f !== 'Fl')) return null;
  const bits = doc.resolve(d.BitsPerComponent ?? d.BPC);
  if (typeof bits !== 'number') return null;
  const color = colorOf(doc, d.ColorSpace ?? d.CS, bits);
  if (!color) return null;
  const rowBytes = Math.ceil((width * color.channels * bits) / 8);
  const parms = doc.dict(asList(doc.resolve(d.DecodeParms ?? d.DP))[0]);
  const predictor = doc.resolve(parms?.Predictor);
  let data: Uint8Array | null = obj.stream;
  if (filters.length > 0) {
    try {
      data = inflateSync(obj.stream, { maxOutputLength: (rowBytes + 1) * height + 1 });
    } catch {
      return null;
    }
  }
  if (typeof predictor === 'number' && predictor >= 10) {
    const colors = doc.resolve(parms?.Colors) ?? 1;
    const bpc = doc.resolve(parms?.BitsPerComponent) ?? 8;
    const columns = doc.resolve(parms?.Columns) ?? 1;
    // The predictor's rows must be the picture's rows, or the pixels come out garbled: left out then.
    if (colors !== color.channels || bpc !== bits || columns !== width) return null;
    data = unpredict(data, width, color.channels, bits);
  } else if (typeof predictor === 'number' && predictor !== 1) return null;
  if (!data || data.length < rowBytes * height) return null;
  const png = pngOf(data.subarray(0, rowBytes * height), width, height, color.type, bits, color.palette);
  if (png.length > budgets.maxImageBytes) return null;
  return { mediaType: 'image/png', ext: 'png', bytes: png, width, height };
}

/** The XObject names a content stream (or the streams of a page's `/Contents`) draws with `Do`; null: not known. */
function drawnBy(doc: PdfDocument, contents: PdfValue | undefined): Set<string> | null {
  if (contents === undefined || contents === null) return null;
  const parts =
    isRef(contents) && doc.object(contents.r)?.stream ? [contents] : asList(doc.resolve(contents));
  if (parts.length === 0) return null;
  const names = new Set<string>();
  for (const part of parts) {
    const obj = isRef(part) ? doc.object(part.r) : undefined;
    const data = obj ? decodeStream(doc, obj) : null;
    if (!data) return null;
    const text = Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('latin1');
    for (const m of text.matchAll(DRAWS))
      names.add(
        (m[1] as string).replace(/#([0-9a-fA-F]{2})/g, (_, h: string) =>
          String.fromCharCode(Number.parseInt(h, 16)),
        ),
      );
  }
  return names;
}

/** `/Name Do`: a content stream drawing the XObject a page's resources call `Name`. */
const DRAWS = /\/([^\s/[\]()<>{}%]+)\s+Do(?![^\s/[\]()<>{}%])/g;

/**
 * The image objects a page's resources name, and those of the forms it draws, in the order they are named: only those
 * its content draws when that is known (`drawn`), each said to be proven drawn or not (`proven`).
 */
function imagesOn(
  doc: PdfDocument,
  resources: PdfValue | undefined,
  drawn: Set<string> | null,
  depth = 0,
  seen = new Set<number>(),
): { num: number; proven: boolean }[] {
  if (depth > 3) return [];
  const xobjects = doc.dict(doc.dict(resources)?.XObject);
  if (!xobjects) return [];
  const out: { num: number; proven: boolean }[] = [];
  for (const [name, ref] of Object.entries(xobjects)) {
    if (!isRef(ref) || seen.has(ref.r)) continue;
    // A name the content doesn't draw is another page's, in resources the pages share.
    if (drawn && !drawn.has(name)) continue;
    seen.add(ref.r);
    const obj = doc.object(ref.r);
    if (!obj || !isDict(obj.value)) continue;
    const subtype = doc.resolve(obj.value.d.Subtype);
    if (isName(subtype) && subtype.n === 'Image') out.push({ num: ref.r, proven: drawn !== null });
    else if (isName(subtype) && subtype.n === 'Form') {
      const inner = drawnBy(doc, ref);
      const within = imagesOn(doc, obj.value.d.Resources, inner, depth + 1, seen);
      out.push(...within.map((w) => ({ num: w.num, proven: w.proven && drawn !== null })));
    }
  }
  return out;
}

/** Whether an image is the size of a page (a logo or a stamp is smaller). */
function pageSized(doc: PdfDocument, obj: PdfObject, budgets: ScanBudgets): boolean {
  if (!isDict(obj.value)) return false;
  const width = doc.resolve(obj.value.d.Width ?? obj.value.d.W);
  const height = doc.resolve(obj.value.d.Height ?? obj.value.d.H);
  return (
    typeof width === 'number' && typeof height === 'number' && Math.min(width, height) >= budgets.minEdge
  );
}

/** The page pictures of a scanned PDF, in page order, within the budgets. */
export function scanPdf(bytes: Uint8Array, budgets: ScanBudgets): ScanResult {
  if (bytes.byteLength < 32) return { ok: false, why: 'broken' };
  const doc = new PdfDocument(bytes, Math.max(budgets.maxPixels * 4, 16 * 1024 * 1024));
  const { count, pages } = doc.pages(budgets.maxPages);
  const images: ScanImage[] = [];
  const shown: number[] = [];
  const unshown: number[] = [];
  let total = 0;
  for (const [i, page] of pages.entries()) {
    let proven = false;
    let missed = false;
    for (const { num, proven: drawn } of imagesOn(doc, page.Resources, drawnBy(doc, page.Contents))) {
      const obj = doc.object(num);
      if (!obj) continue;
      const pic = images.length < budgets.maxImages ? pictureOf(doc, obj, budgets) : null;
      if (!pic || total + pic.bytes.length > budgets.maxTotalBytes) {
        if (drawn && pageSized(doc, obj, budgets)) missed = true;
        continue;
      }
      total += pic.bytes.length;
      images.push({ ...pic, page: i + 1 });
      if (drawn) proven = true;
    }
    if (proven) shown.push(i + 1);
    if (missed) unshown.push(i + 1);
  }
  return { ok: true, pages: count, images, shown, unshown };
}

// As a worker: one job, one answer.
if (!isMainThread && (workerData as ScanJob | undefined)?.role === SCAN_WORKER_ROLE) {
  const job = workerData as ScanJob;
  let reply: ScanResult;
  try {
    reply = scanPdf(job.bytes, job.budgets);
  } catch {
    reply = { ok: false, why: 'broken' };
  }
  // A picture can share the PDF's own buffer (a JPEG as it is): copied, so each one moves on its own.
  if (reply.ok) for (const img of reply.images) img.bytes = new Uint8Array(img.bytes);
  parentPort?.postMessage(reply, reply.ok ? reply.images.map((i) => i.bytes.buffer as ArrayBuffer) : []);
}
