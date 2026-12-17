/**
 * The PDF reader's worker (`pdf-read.ts` starts one per PDF): PDF.js reads the text of a PDF someone mailed, in a
 * `worker_threads` worker with its own heap limit, so a costly or hostile file can neither block the server's event loop
 * nor grow its heap. In a release it is `app/pdf-worker.mjs`, its own esbuild entry (scripts/package).
 *
 * It imports nothing of Whombat's, so Node runs this file as it is (types stripped) in tests and in development.
 */
import { isMainThread, parentPort, workerData } from 'node:worker_threads';

/** What `workerData.role` says, so loading this module anywhere else does nothing. */
export const PDF_WORKER_ROLE = 'whombat-pdf-reader';

export interface PdfJob {
  role: typeof PDF_WORKER_ROLE;
  bytes: Uint8Array;
  maxPages: number;
  maxChars: number;
}

export type PdfReply =
  | {
      ok: true;
      /** How many pages the PDF has. */
      pages: number;
      text: string;
      /** The text of each page read (page 1 first, empty for a page without text), within the same `maxChars`. */
      pageTexts: string[];
      /**
       * Each page's text again, line by line as it looks on the page: what stands on one height, left to right
       * (`pageRows`). Some invoices draw a column of values apart from their labels, so the text above has them apart.
       */
      pageRows?: string[];
      truncated: boolean;
    }
  | { ok: false; why: 'password' | 'broken' };

/**
 * A 2D `DOMMatrix`, enough for PDF.js to load in Node: it makes one as it loads, and Node has none. PDF.js takes the
 * native canvas package's when that is installed (in development); a release ships no canvas, and reading text draws
 * nothing.
 */
class Matrix2D {
  a = 1;
  b = 0;
  c = 0;
  d = 1;
  e = 0;
  f = 0;
  readonly is2D = true;
  constructor(init?: ArrayLike<number>) {
    if (!init || init.length < 6) return;
    // A 4×4 matrix's 2D part sits at 0, 1, 4, 5, 12 and 13.
    const at = init.length === 16 ? [0, 1, 4, 5, 12, 13] : [0, 1, 2, 3, 4, 5];
    const v = (i: number) => Number(init[at[i] ?? 0]);
    this.#set(v(0), v(1), v(2), v(3), v(4), v(5));
  }
  get isIdentity(): boolean {
    return this.a === 1 && this.b === 0 && this.c === 0 && this.d === 1 && this.e === 0 && this.f === 0;
  }
  #set(a: number, b: number, c: number, d: number, e: number, f: number): this {
    Object.assign(this, { a, b, c, d, e, f });
    return this;
  }
  multiplySelf(m: Matrix2D): this {
    const { a, b, c, d, e, f } = this;
    return this.#set(
      a * m.a + c * m.b,
      b * m.a + d * m.b,
      a * m.c + c * m.d,
      b * m.c + d * m.d,
      a * m.e + c * m.f + e,
      b * m.e + d * m.f + f,
    );
  }
  preMultiplySelf(m: Matrix2D): this {
    const { a, b, c, d, e, f } = this;
    return this.#set(
      m.a * a + m.c * b,
      m.b * a + m.d * b,
      m.a * c + m.c * d,
      m.b * c + m.d * d,
      m.a * e + m.c * f + m.e,
      m.b * e + m.d * f + m.f,
    );
  }
  translateSelf(x = 0, y = 0): this {
    return this.multiplySelf(new Matrix2D([1, 0, 0, 1, x, y]));
  }
  scaleSelf(x = 1, y = x): this {
    return this.multiplySelf(new Matrix2D([x, 0, 0, y, 0, 0]));
  }
  invertSelf(): this {
    const { a, b, c, d, e, f } = this;
    const det = a * d - b * c;
    if (!det) return this.#set(Number.NaN, Number.NaN, Number.NaN, Number.NaN, Number.NaN, Number.NaN);
    return this.#set(d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det);
  }
  #copy(): Matrix2D {
    return new Matrix2D([this.a, this.b, this.c, this.d, this.e, this.f]);
  }
  multiply(m: Matrix2D): Matrix2D {
    return this.#copy().multiplySelf(m);
  }
  translate(x?: number, y?: number): Matrix2D {
    return this.#copy().translateSelf(x, y);
  }
  scale(x?: number, y?: number): Matrix2D {
    return this.#copy().scaleSelf(x, y);
  }
  inverse(): Matrix2D {
    return this.#copy().invertSelf();
  }
}

export interface PdfPoolWorkerData {
  role: typeof PDF_WORKER_ROLE;
  pool: true;
}

export interface PdfPoolRequest {
  id: number;
  bytes: Uint8Array;
  maxPages: number;
  maxChars: number;
}

export type PdfPoolResponse = { ready: true } | { id: number; reply: PdfReply };

type PdfJs = typeof import('pdfjs-dist/legacy/build/pdf.mjs');
let pdfjsReady: Promise<PdfJs> | null = null;

function loadPdfJs(): Promise<PdfJs> {
  if (!pdfjsReady) {
    const dom = globalThis as { DOMMatrix?: unknown };
    dom.DOMMatrix ??= Matrix2D;
    pdfjsReady = (async () => {
      const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
      // The parser runs here, in this thread: PDF.js looks for it on `globalThis` before it would start a worker of its own.
      const g = globalThis as { pdfjsWorker?: unknown };
      // @ts-expect-error The worker build ships without types; only its module object is handed over.
      g.pdfjsWorker ??= await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
      return pdfjs;
    })();
  }
  return pdfjsReady;
}

/**
 * The text of a PDF: its pages in order, a blank line between them, cut at `maxChars` or after `maxPages`; and the
 * same text page by page, for readers that say on which page they found something.
 */
export async function pdfText(bytes: Uint8Array, maxPages: number, maxChars: number): Promise<PdfReply> {
  const pdfjs = await loadPdfJs();
  const task = pdfjs.getDocument({
    data: bytes,
    // Nothing from outside the file (fonts, forms' scripts), and no drawing: only its text is read.
    disableFontFace: true,
    useSystemFonts: false,
    enableXfa: false,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    stopAtErrors: false,
    verbosity: 0,
  });
  let doc: Awaited<typeof task.promise>;
  try {
    doc = await task.promise;
  } catch (err) {
    await task.destroy().catch(() => {});
    return {
      ok: false,
      why: (err as { name?: string }).name === 'PasswordException' ? 'password' : 'broken',
    };
  }
  try {
    const pages: string[] = [];
    const pageTexts: string[] = [];
    const pageRows: string[] = [];
    let used = 0;
    let length = 0;
    let truncated = doc.numPages > maxPages;
    for (let n = 1; n <= Math.min(doc.numPages, maxPages); n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      let text = '';
      for (const item of content.items) if ('str' in item) text += item.str + (item.hasEOL ? '\n' : '');
      page.cleanup();
      text = tidy(text);
      pageTexts.push(text.slice(0, Math.max(0, maxChars - used)));
      pageRows.push(rowsOf(content.items).slice(0, Math.max(0, maxChars - used)));
      used += text.length;
      if (!text) continue;
      pages.push(text);
      length += text.length + 2;
      if (length >= maxChars) {
        truncated = truncated || length > maxChars || n < doc.numPages;
        break;
      }
    }
    const text = pages.join('\n\n');
    return {
      ok: true,
      pages: doc.numPages,
      text: text.length > maxChars ? text.slice(0, maxChars) : text,
      pageTexts,
      pageRows,
      truncated: truncated || text.length > maxChars,
    };
  } finally {
    await doc.destroy().catch(() => {});
  }
}

/** A piece of text where it stands: its left edge, its baseline (up is more), its width and its height. */
interface Placed {
  x: number;
  y: number;
  width: number;
  height: number;
  text: string;
}

/**
 * A page's text as it looks: pieces on one baseline make one line, left to right, lines top to bottom. Pieces count as
 * one line when their baselines are within a third of the smaller one's height (a total drawn a little higher than its
 * label). Pieces that touch join as one word (a file may set each letter apart); a gap is a space. Dotted leaders
 * between a label and its value are left out. Text set at an angle keeps its own line.
 */
function rowsOf(items: readonly unknown[]): string {
  const placed: Placed[] = [];
  for (const item of items) {
    const it = item as { str?: unknown; transform?: unknown; width?: unknown; height?: unknown };
    if (typeof it.str !== 'string' || !it.str.trim() || !Array.isArray(it.transform)) continue;
    const [a, b, , d, x, y] = it.transform as number[];
    if (![a, b, d, x, y].every((n) => typeof n === 'number' && Number.isFinite(n))) continue;
    const height = typeof it.height === 'number' && it.height > 0 ? it.height : Math.abs(d as number) || 1;
    const width = typeof it.width === 'number' && it.width > 0 ? it.width : 0;
    placed.push({ x: x as number, y: b ? Number.NaN : (y as number), width, height, text: it.str });
  }
  const rows: Placed[][] = [];
  // Top to bottom, angled text last; the sort keeps the file's order within one height.
  const level = [...placed].sort((m, n) => {
    if (Number.isNaN(m.y) || Number.isNaN(n.y)) return Number(Number.isNaN(m.y)) - Number(Number.isNaN(n.y));
    return n.y - m.y;
  });
  for (const p of level) {
    const row = rows.at(-1);
    const first = row?.[0];
    if (row && first && Math.abs(first.y - p.y) <= Math.min(first.height, p.height) / 3) row.push(p);
    else rows.push([p]);
  }
  const line = (row: readonly Placed[]) => {
    let text = '';
    let end = Number.NaN;
    for (const p of [...row].sort((m, n) => m.x - n.x)) {
      const gap = p.x - end;
      text +=
        (gap >= -0.5 && gap < p.height * 0.1 ? '' : ' ') + p.text.replace(/(?:\.\s?){4,}|…{2,}|_{4,}/g, ' ');
      end = p.x + p.width;
    }
    return text;
  };
  return tidy(rows.map(line).join('\n'));
}

/** Spaces run together, lines trimmed, at most one blank line in a row. */
function tidy(text: string): string {
  return text
    .split('\n')
    .map((line) => line.replace(/[ \t\f\v ]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

if (!isMainThread && parentPort && (workerData as Partial<PdfJob> | null)?.role === PDF_WORKER_ROLE) {
  const port = parentPort;
  // PDF.js says what it can't do (fonts, a canvas it has no use for here) on the console: nothing a person needs.
  console.log = () => {};
  console.warn = () => {};
  const data = workerData as Partial<PdfJob & PdfPoolWorkerData>;
  if (data.pool) {
    port.on('message', (req: PdfPoolRequest) => {
      pdfText(req.bytes, req.maxPages, req.maxChars).then(
        (reply) => port.postMessage({ id: req.id, reply } satisfies PdfPoolResponse),
        () => port.postMessage({ id: req.id, reply: { ok: false, why: 'broken' } } satisfies PdfPoolResponse),
      );
    });
    port.postMessage({ ready: true } satisfies PdfPoolResponse);
  } else {
    const job = workerData as PdfJob;
    pdfText(job.bytes, job.maxPages, job.maxChars).then(
      (reply) => port.postMessage(reply),
      () => port.postMessage({ ok: false, why: 'broken' } satisfies PdfReply),
    );
  }
}
