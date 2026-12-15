/**
 * Message formatting: the light Markdown people and agents write in chat, parsed into a small tree that
 * web and mobile render the same way (docs/decisions/rich-messages.md, contracts CT-149). Pure and forgiving:
 * anything it does not understand stays text. Chat semantics, not CommonMark: a single newline is a line break, a
 * list may start right under a line of text, and so may a table.
 *
 * Supported: paragraphs, `#`…`######` headings (with their `level`), `-`/`*`/`+` and `1.` lists (nested by
 * indentation) with GitHub task items (`- [ ]`, `- [x]`), `>` quotes (nested with `> >` or `>>`), GitHub tables
 * (a header row, a `| --- | :-: |` delimiter row with alignment, then rows), fenced code blocks with their language,
 * `---` rules; inline `**bold**`, `*italic*` / `_italic_`, `~~strike~~`, `` `code` ``, `[text](https://…)`, bare
 * `https://…` links, `@Name` mentions and `![alt](src)` images (CT-90: `https://`, `http://` or a `data:` PNG, JPEG,
 * GIF, WebP, AVIF or SVG; any other source stays text).
 *
 * Code blocks a client may show as more than code carry `preview` (CT-149):
 * - `svg`: an SVG document, written as a paragraph of its own (`<svg …>…</svg>`, optionally after an `<?xml …?>`
 *   prolog) or fenced in `svg`, `xml`, `html` or no language (then `lang` is `svg`); shown through `<img>` with
 *   {@link svgImageSrc}, never as DOM (CT-90);
 * - `html`: a fenced `html`/`htm`/`xhtml` block holding a page or a fragment that is not just an SVG, a fence without a
 *   language holding a page, or a raw paragraph from `<!DOCTYPE html` or `<html` to the line ending in `</html>` (blank
 *   lines included; `lang` is `html`); shown as a preview card in a sandboxed frame (`html.ts`);
 * - `mermaid`: a fenced `mermaid` block; rendered as a diagram in the same kind of sandbox.
 * No other HTML. Straight quotes in text become curly (’ “ ”), never inside code or links. The output is plain data
 * in document order, the same for the same text, so clients may key rendered blocks by position.
 */

import { HTML_PREVIEW_MAX, htmlTitle, isHtmlDocument, isHtmlPreviewable } from './html.js';
import { isSafeImageSrc, isSvgDocument, SVG_IMAGE_MAX, svgImageSrc } from './images.js';

export type Inline =
  | { type: 'text'; text: string }
  | { type: 'mention'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; children: Inline[] }
  | { type: 'em'; children: Inline[] }
  | { type: 'strike'; children: Inline[] }
  | { type: 'link'; href: string; children: Inline[] }
  /** `![alt](src)`; `src` passed {@link isSafeImageSrc}. */
  | { type: 'image'; alt: string; src: string }
  | { type: 'break' };

export interface ListBlock {
  type: 'list';
  ordered: boolean;
  /** First number of an ordered list. */
  start: number;
  /** Each item: its text, then any nested lists. */
  items: Block[][];
  /**
   * Task items (CT-149), present only when at least one item is one: per item, `true` for `[x]`, `false` for `[ ]`,
   * null for an ordinary item. Clients show read-only checkboxes; the `[ ]` marker is not in the item's text.
   */
  checked?: (boolean | null)[];
}

/** A heading's level, 1 for `#` to 6 for `######`. */
export type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

/** A table column's alignment from its delimiter cell: `:--` left, `:-:` center, `--:` right, `---` none. */
export type TableAlign = 'left' | 'center' | 'right' | null;

/**
 * A GitHub table (CT-149). `align` and `header` have one entry per column; every row has exactly that many cells
 * (missing cells are empty, extra cells dropped). Each cell is an inline run.
 */
export interface TableBlock {
  type: 'table';
  align: TableAlign[];
  header: Inline[][];
  rows: Inline[][][];
}

/** How a client may show a code block besides its code (CT-149): see {@link codePreview}. */
export type CodePreview = 'svg' | 'html' | 'mermaid';

export interface CodeBlock {
  type: 'code';
  /** As written after the fence (`ts`, `HTML`), `svg` for an SVG document and `html` for a raw HTML page; or null. */
  lang: string | null;
  text: string;
  /** Present only when the block can be previewed (CT-149). */
  preview?: CodePreview;
}

export type Block =
  | { type: 'paragraph'; children: Inline[] }
  | { type: 'heading'; level: HeadingLevel; children: Inline[] }
  | ListBlock
  | { type: 'quote'; children: Block[] }
  | TableBlock
  | CodeBlock
  | { type: 'rule' };

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w+#.-]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t#]*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const ITEM = /^( *)([-*+•]|\d{1,9}[.)])[ \t]+(.*)$/;
const TASK = /^\[([ xX])\](?:[ \t]+([\s\S]*))?$/;

interface ItemLine {
  indent: number;
  ordered: boolean;
  n: number;
  text: string;
}

function isJsSpaceCode(src: string, idx: number): boolean {
  const c = src.charCodeAt(idx);
  return c === 32 || (c >= 9 && c <= 13) || (c >= 0x80 && /\s/.test(src[idx] as string));
}

function skipWs(src: string, pos: number): number {
  while (pos < src.length && isJsSpaceCode(src, pos)) pos++;
  return pos;
}

function isItemChar(c: number): boolean {
  return c === 45 || c === 42 || c === 43 || c === 0x2022 || (c >= 48 && c <= 57);
}

function leadingSpaces(line: string): number {
  let i = 0;
  while (i < line.length && line.charCodeAt(i) === 32) i++;
  return i;
}

function blank(line: string): boolean {
  for (let i = 0; i < line.length; i++) {
    const c = line.charCodeAt(i);
    if (c !== 32 && (c < 9 || c > 13)) return c >= 0x80 && line.trim() === '';
  }
  return true;
}

function itemLine(line: string): ItemLine | null {
  const sp = leadingSpaces(line);
  if (sp >= line.length || !isItemChar(line.charCodeAt(sp))) return null;
  const m = ITEM.exec(line);
  if (!m) return null;
  const digit = line.charCodeAt(sp) >= 48 && line.charCodeAt(sp) <= 57;
  return {
    indent: sp,
    ordered: digit,
    n: digit ? Number.parseInt(m[2] as string, 10) : 1,
    text: m[3] ?? '',
  };
}

/** The indentation of a list item's marker on this line, or null when the line doesn't start a list item. */
export function listItemIndent(line: string): number | null {
  return itemLine(line)?.indent ?? null;
}

/** Whether the line opens or closes a fenced code block. */
export function isFenceLine(line: string): boolean {
  const sp = leadingSpaces(line);
  if (sp > 3 || sp >= line.length) return false;
  const ch = line.charCodeAt(sp);
  return (ch === 96 || ch === 126) && FENCE.test(line);
}

function isClosingFence(line: string, chCode: number, minLen: number): boolean {
  const sp = leadingSpaces(line);
  if (sp > 3 || sp >= line.length) return false;
  let k = sp;
  while (k < line.length && line.charCodeAt(k) === chCode) k++;
  if (k - sp < minLen) return false;
  while (k < line.length) if (!isJsSpaceCode(line, k++)) return false;
  return true;
}

/** A line that starts a block of its own (so it ends a paragraph above it). */
function startsBlock(line: string): boolean {
  const sp = leadingSpaces(line);
  if (sp >= line.length) return false;
  const ch = line.charCodeAt(sp);
  if (sp <= 3) {
    if ((ch === 96 || ch === 126) && FENCE.test(line)) return true;
    if (ch === 35 && HEADING.test(line)) return true;
    if ((ch === 45 || ch === 42 || ch === 95) && RULE.test(line)) return true;
    if (ch === 62 && QUOTE.test(line)) return true;
  }
  return isItemChar(ch) && itemLine(line) !== null;
}

/** Parses message text into blocks. Empty text gives no blocks. */
export function parseMessage(text: string): Block[] {
  const s = text.includes('\r') ? String(text).replace(/\r\n?/g, '\n') : String(text);
  return parseBlocks(s.split('\n'), undefined, false);
}

/**
 * A top-level block's kind and the lines it takes: from `from` up to, not including, `to`; a code block a client
 * previews (a page, a drawing, a diagram) says how.
 */
export interface BlockSpan {
  type: Block['type'];
  from: number;
  to: number;
  preview?: CodePreview;
}

/**
 * The message's lines (line endings as `parseMessage` reads them) and where each top-level block sits in them, so a
 * client can show part of a message cut exactly at a block's edge (`foldLead`, fold.ts).
 */
export function messageBlockSpans(text: string): { lines: string[]; spans: BlockSpan[] } {
  const s = text.includes('\r') ? String(text).replace(/\r\n?/g, '\n') : String(text);
  const lines = s.split('\n');
  const spans: BlockSpan[] = [];
  parseBlocks(lines, spans, true);
  return { lines, spans };
}

interface PendingLookahead {
  index: number;
  svgEnd: number | null;
  htmlEnd: number | null;
  tableHeader: TableHeaderLookahead | null;
}

function parseBlocks(lines: string[], spans?: BlockSpan[], skipInline = false): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  let from = 0;
  // Reuses lookahead found while checking what interrupts a paragraph so tables, SVGs and HTML aren't scanned twice.
  let pending: PendingLookahead | null = null;
  // Each pass reads at most one block; the next pass (or the end) notes where the last one ended.
  const note = () => {
    if (spans && blocks.length > spans.length) {
      const block = blocks[blocks.length - 1] as Block;
      const preview = block.type === 'code' ? block.preview : undefined;
      spans.push({ type: block.type, from, to: i, ...(preview ? { preview } : {}) });
    }
    from = i;
  };
  while (i < lines.length) {
    note();
    const line = lines[i] as string;
    if (blank(line)) {
      i++;
      continue;
    }
    const sp = leadingSpaces(line);
    const ch = line.charCodeAt(sp);

    if (sp <= 3 && (ch === 96 || ch === 126)) {
      const fence = FENCE.exec(line);
      if (fence) {
        const close = fence[1] as string;
        const body: string[] = [];
        for (
          i++;
          i < lines.length && !isClosingFence(lines[i] as string, close.charCodeAt(0), close.length);
          i++
        ) {
          body.push(lines[i] as string);
        }
        i++; // the closing fence (or the end of the message)
        blocks.push(codeBlock(fence[2] || null, body.join('\n')));
        continue;
      }
    }
    if (sp <= 3 && ch === 35) {
      const heading = HEADING.exec(line);
      if (heading) {
        blocks.push({
          type: 'heading',
          level: (heading[1] as string).length as HeadingLevel,
          children: skipInline ? [] : parseInline(heading[2] ?? ''),
        });
        i++;
        continue;
      }
    }
    if (sp <= 3 && (ch === 45 || ch === 42 || ch === 95) && RULE.test(line) && !itemLine(line)) {
      blocks.push({ type: 'rule' });
      i++;
      continue;
    }
    if (sp <= 3 && ch === 62 && QUOTE.test(line)) {
      const body: string[] = [];
      for (; i < lines.length; i++) {
        const m = QUOTE.exec(lines[i] as string);
        if (!m) break;
        if (!skipInline) body.push(m[1] ?? '');
      }
      blocks.push({ type: 'quote', children: skipInline ? [] : parseBlocks(body, undefined, false) });
      continue;
    }
    if (isItemChar(ch) && itemLine(line)) {
      const [list, next] = parseList(lines, i, skipInline);
      blocks.push(list);
      i = next;
      continue;
    }

    const reused = pending?.index === i ? pending : null;
    pending = null;
    const svg = reused ? reused.svgEnd : svgBlockAt(lines, i);
    if (svg !== null) {
      const text = skipInline ? '' : lines.slice(i, svg).join('\n').trim();
      blocks.push({ type: 'code', lang: 'svg', text, preview: 'svg' });
      i = svg;
      continue;
    }
    const html = reused ? reused.htmlEnd : htmlBlockAt(lines, i);
    if (html !== null) {
      const text = skipInline ? '' : lines.slice(i, html).join('\n').trim();
      blocks.push({ type: 'code', lang: 'html', text, preview: 'html' });
      i = html;
      continue;
    }
    const tHead = reused ? reused.tableHeader : tableHeaderAt(lines, i);
    if (tHead !== null) {
      const [table, next] = tableFromHeader(lines, i, tHead, skipInline);
      blocks.push(table);
      i = next;
      continue;
    }

    const body: string[] = skipInline ? [] : [line.trim()];
    for (i++; i < lines.length; i++) {
      const nl = lines[i] as string;
      if (blank(nl) || startsBlock(nl)) break;
      const pSvg = svgBlockAt(lines, i);
      const pHtml = pSvg === null ? htmlBlockAt(lines, i) : null;
      const pTable = pSvg === null && pHtml === null ? tableHeaderAt(lines, i) : null;
      if (pSvg !== null || pHtml !== null || pTable !== null) {
        pending = { index: i, svgEnd: pSvg, htmlEnd: pHtml, tableHeader: pTable };
        break;
      }
      if (!skipInline) body.push(nl.trim());
    }
    blocks.push({ type: 'paragraph', children: skipInline ? [] : parseInline(body.join('\n')) });
  }
  note();
  return blocks;
}

/** The largest `mermaid` block shown as a diagram, in characters (mermaid's own default `maxTextSize`). */
export const MERMAID_PREVIEW_MAX = 50_000;

/**
 * How a client may show a code block with this language and text besides its code, or null:
 * - `svg`: the language is `svg` and the text is a standalone SVG document ({@link svgImageSrc} accepts it);
 * - `html`: the language is `html`, `htm` or `xhtml` and the text is a page or a fragment with a tag, not just an SVG
 *   document ({@link isHtmlPreviewable}); or no language and a page ({@link isHtmlDocument});
 * - `mermaid`: the language is `mermaid` and the text is not empty, at most {@link MERMAID_PREVIEW_MAX} characters.
 * Also for a client that shows a text attachment by its type.
 */
export function codePreview(lang: string | null, text: string): CodePreview | null {
  const l = lang?.toLowerCase() ?? null;
  if (l === 'svg') return isSvgDocument(text) ? 'svg' : null;
  if (l === 'html' || l === 'htm' || l === 'xhtml') return isHtmlPreviewable(text) ? 'html' : null;
  if (l === null) return isHtmlDocument(text) ? 'html' : null;
  if (l === 'mermaid') return text.trim() !== '' && text.length <= MERMAID_PREVIEW_MAX ? 'mermaid' : null;
  return null;
}

/**
 * A fenced block. Its language: `svg` for `xml`, `html` or no language around just an SVG document, `html`
 * for no language around an HTML page, else as written.
 */
function codeBlock(written: string | null, text: string): CodeBlock {
  const l = written?.toLowerCase() ?? null;
  let lang = written;
  if (l === 'svg') lang = 'svg';
  else if ((l === null || l === 'xml' || l === 'html' || l === 'htm') && isSvgDocument(text)) lang = 'svg';
  else if (l === null && isHtmlDocument(text)) lang = 'html';
  const preview = codePreview(lang, text);
  return preview ? { type: 'code', lang, text, preview } : { type: 'code', lang, text };
}

const SVG_START = /^\s*(?:<\?xml\b|<svg[\s>/]|<svg$)/;
const SVG_TAG_SCAN = /<svg\b[^>]*\/>|<svg[\s>/]|<svg$|<\/svg\s*>/g;

/**
 * An SVG document written as a paragraph of its own from line `start`: lines from one starting with `<svg`
 * (or an `<?xml` prolog) to the line whose `</svg>` closes the root element, which must end that line. Returns the
 * index after the document's last line, or null when there is none (then the lines are ordinary text).
 */
function svgBlockAt(lines: string[], start: number): number | null {
  const first = lines[start] as string;
  const ws = skipWs(first, 0);
  if (ws >= first.length || first.charCodeAt(ws) !== 60 || !SVG_START.test(first)) return null;
  let open = 0;
  let seen = false;
  for (let i = start, size = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    size += line.length + 1;
    if (size > SVG_IMAGE_MAX) return null;
    if (line.includes('<svg') || line.includes('</svg')) {
      // A self-closing <svg …/> opens nothing, so it is matched first.
      SVG_TAG_SCAN.lastIndex = 0;
      for (let m = SVG_TAG_SCAN.exec(line); m !== null; m = SVG_TAG_SCAN.exec(line)) {
        if (m[0].startsWith('</')) open--;
        else if (!m[0].endsWith('/>')) {
          open++;
          seen = true;
        }
      }
    }
    if (seen && open <= 0) {
      return line.trimEnd().endsWith('</svg>') && isSvgDocument(lines.slice(start, i + 1).join('\n'))
        ? i + 1
        : null;
    }
  }
  return null;
}

const HTML_DOCTYPE_REST_Y = /<!doctype\s+html\b/iy;
const HTML_TAG_REST_Y = /<html(?:[\s>]|$)/iy;
const HTML_END = /<\/html\s*>\s*$/i;

/**
 * Linear line-mode scanner matching leading whitespace and single-line `<!-- ... -->` comments (without
 * crossing Unicode line terminators `\u2028`/`\u2029`) before `<!doctype html` or `<html`.
 */
function matchHtmlLineStart(line: string): 'doctype' | 'tag' | null {
  let pos = skipWs(line, 0);
  while (pos < line.length && line.startsWith('<!--', pos)) {
    const end = line.indexOf('-->', pos + 4);
    if (end < 0) break;
    let hasLineSep = false;
    for (let k = pos + 4; k < end; k++) {
      const c = line.charCodeAt(k);
      if (c === 0x2028 || c === 0x2029) {
        hasLineSep = true;
        break;
      }
    }
    if (hasLineSep) break;
    pos = skipWs(line, end + 3);
  }
  if (pos >= line.length || line.charCodeAt(pos) !== 60) return null;
  HTML_DOCTYPE_REST_Y.lastIndex = pos;
  if (HTML_DOCTYPE_REST_Y.test(line)) return 'doctype';
  HTML_TAG_REST_Y.lastIndex = pos;
  return HTML_TAG_REST_Y.test(line) ? 'tag' : null;
}

/**
 * An HTML page written as a paragraph of its own from line `start`: from a line starting with `<!DOCTYPE
 * html` or `<html` (after comments) to the first line ending in `</html>`, blank lines included. A page from
 * `<!DOCTYPE html` without `</html>` runs to the end of the message (browsers render it); one from `<html` without it
 * is text. Returns the index after its last line, or null. At most {@link HTML_PREVIEW_MAX} characters.
 */
function htmlBlockAt(lines: string[], start: number): number | null {
  const kind = matchHtmlLineStart(lines[start] as string);
  if (kind === null) return null;
  for (let i = start, size = 0; i < lines.length; i++) {
    const line = lines[i] as string;
    size += line.length + 1;
    if (size > HTML_PREVIEW_MAX + 1) return null;
    if (HTML_END.test(line)) return i + 1;
  }
  return kind === 'doctype' ? lines.length : null;
}

/* Tables ---------------------------------------------------------------------------------------- */

const DELIM_CELL = /^:?-+:?$/;

/**
 * A table row's cells: the line split at `|` outside code spans and escapes, without the outer pipes. `\|` is a pipe
 * in the cell (in code spans too, as on GitHub). Null when the line has no unescaped pipe.
 */
function splitRow(line: string): string[] | null {
  if (!line.includes('|')) return null;
  const src = line.trim();
  const cells: string[] = [];
  let cell = '';
  let pipes = 0;
  for (let i = 0; i < src.length; ) {
    const c = src.charCodeAt(i);
    if (c === 92 && src.charCodeAt(i + 1) === 124) {
      cell += '|';
      i += 2;
    } else if (c === 96) {
      let r = i + 1;
      while (r < src.length && src.charCodeAt(r) === 96) r++;
      const run = src.slice(i, r);
      const end = src.indexOf(run, r);
      cell += end > 0 ? src.slice(i, end + run.length).replace(/\\\|/g, '|') : run;
      i = end > 0 ? end + run.length : r;
    } else if (c === 124) {
      pipes++;
      cells.push(cell);
      cell = '';
      i++;
    } else {
      let next = i + 1;
      for (; next < src.length; next++) {
        const nc = src.charCodeAt(next);
        if (nc === 92 || nc === 96 || nc === 124) break;
      }
      cell += src.slice(i, next);
      i = next;
    }
  }
  cells.push(cell);
  if (pipes === 0) return null;
  if (src.startsWith('|')) cells.shift();
  if (src.endsWith('|') && !src.endsWith('\\|') && cells.length > 0) cells.pop();
  return cells.map((c) => c.trim());
}

function alignOf(cell: string): TableAlign {
  const left = cell.startsWith(':');
  const right = cell.endsWith(':');
  return left && right ? 'center' : left ? 'left' : right ? 'right' : null;
}

interface TableHeaderLookahead {
  header: string[];
  delimCompact: string[];
}

function tableHeaderAt(lines: string[], start: number): TableHeaderLookahead | null {
  if (start + 1 >= lines.length) return null;
  const header = splitRow(lines[start] as string);
  const delim = splitRow(lines[start + 1] as string);
  if (!header || !delim || header.length === 0 || delim.length !== header.length) return null;
  const delimCompact = delim.map((c) => c.replace(/\s+/g, ''));
  return delimCompact.every((c) => DELIM_CELL.test(c)) ? { header, delimCompact } : null;
}

/**
 * A GitHub table starting from a verified header and delimiter: rows until a blank line, a line without a pipe
 * or another block. Returns the table and the index after it.
 */
function tableFromHeader(
  lines: string[],
  start: number,
  lh: TableHeaderLookahead,
  skipInline: boolean,
): [TableBlock, number] {
  const width = lh.header.length;
  const rows: Inline[][][] = [];
  let i = start + 2;
  for (; i < lines.length; i++) {
    const line = lines[i] as string;
    if (blank(line)) break;
    const sp = leadingSpaces(line);
    const ch = sp <= 3 && sp < line.length ? line.charCodeAt(sp) : 0;
    if (((ch === 96 || ch === 126) && FENCE.test(line)) || (ch === 35 && HEADING.test(line))) break;
    if (ch === 62 && QUOTE.test(line)) break;
    const cells = splitRow(line);
    if (!cells) break;
    if (!skipInline) rows.push(Array.from({ length: width }, (_, c) => parseInline(cells[c] ?? '')));
  }
  if (skipInline) return [{ type: 'table', align: [], header: [], rows: [] }, i];
  const align = lh.delimCompact.map(alignOf);
  return [{ type: 'table', align, header: lh.header.map(parseInline), rows }, i];
}

/* Lists ----------------------------------------------------------------------------------------- */

/**
 * A list from line `start`: items at the first item's indentation, deeper items (and lines indented under
 * an item) belong to that item. A blank line inside the list is allowed when the list goes on after it.
 */
function parseList(lines: string[], start: number, skipInline: boolean): [ListBlock, number] {
  const first = itemLine(lines[start] as string) as ItemLine;
  const list: ListBlock = { type: 'list', ordered: first.ordered, start: first.n, items: [] };
  const checked: (boolean | null)[] = [];
  let i = start;
  while (i < lines.length) {
    const item = itemLine(lines[i] as string);
    if (!item || item.indent !== first.indent || item.ordered !== first.ordered) break;
    const task = skipInline ? null : TASK.exec(item.text);
    if (!skipInline) checked.push(task ? task[1] !== ' ' : null);
    const text: string[] = skipInline ? [] : [task ? (task[2] ?? '') : item.text];
    const nested: string[] = [];
    let hasNested = false;
    i++;
    while (i < lines.length) {
      const line = lines[i] as string;
      if (blank(line)) {
        // Continue past a blank line only into more of this list.
        let afterIndex = i + 1;
        while (afterIndex < lines.length && blank(lines[afterIndex] as string)) afterIndex++;
        const after = lines[afterIndex];
        const next = after === undefined ? null : itemLine(after);
        if (
          (next && next.indent >= first.indent) ||
          (after !== undefined && leadingSpaces(after) > first.indent)
        ) {
          i = afterIndex;
          continue;
        }
        break;
      }
      const sub = itemLine(line);
      if (sub && sub.indent <= first.indent) break;
      if (sub || hasNested) {
        hasNested = true;
        if (!skipInline) nested.push(line);
      } else if (leadingSpaces(line) > first.indent) {
        // Indented lines continue the item; an unindented one is the text after the list.
        if (!skipInline) text.push(line.trim());
      } else break;
      i++;
    }
    if (!skipInline) {
      const blocks: Block[] = [{ type: 'paragraph', children: parseInline(text.join('\n')) }];
      if (nested.length > 0) {
        let indent = Number.POSITIVE_INFINITY;
        for (const nl of nested) if (!blank(nl)) indent = Math.min(indent, leadingSpaces(nl));
        blocks.push(
          ...parseBlocks(
            nested.map((l) => l.slice(Math.min(indent, leadingSpaces(l)))),
            undefined,
            false,
          ),
        );
      }
      list.items.push(blocks);
    }
  }
  if (!skipInline && checked.some((c) => c !== null)) list.checked = checked;
  return [list, i];
}

/* Incremental streaming parser ------------------------------------------------------------------ */

/**
 * Watermark-guarded incremental Markdown parser for streaming chat replies.
 *
 * Commits earlier top-level blocks once subsequent lines guarantee they can no longer change, preserving
 * object identity for committed blocks so React renderers can skip re-rendering them while new chunks arrive.
 * Holds back commits whenever an unclosed `<svg>` or `<html>` candidate within the size cap could still
 * retroactively collapse earlier blocks.
 */
export class IncrementalMarkdownParser {
  #raw = '';
  #lines: string[] = [''];
  #lineOffsets: number[] = [0];
  #committedBlocks: Block[] = [];
  #committedLines = 0;
  #lastResult: Block[] | null = null;

  reset(): void {
    this.#raw = '';
    this.#lines = [''];
    this.#lineOffsets = [0];
    this.#committedBlocks = [];
    this.#committedLines = 0;
    this.#lastResult = null;
  }

  append(chunk: string): Block[] {
    if (chunk.length === 0) {
      if (this.#lastResult !== null) return this.#lastResult;
      const res = this.#parseFromWatermark();
      this.#lastResult = res;
      return res;
    }
    const prevCr = this.#raw.endsWith('\r');
    const prevLen = this.#raw.length;
    this.#raw += chunk;
    const piece = prevCr && chunk.startsWith('\n') ? chunk.slice(1) : chunk;
    const norm = piece.includes('\r') ? piece.replace(/\r\n?/g, '\n') : piece;
    if (prevLen === 0) {
      this.#lines = norm.split('\n');
      this.#rebuildOffsets(0);
    } else if (norm.length > 0) {
      const parts = norm.split('\n');
      const last = this.#lines.length - 1;
      this.#lines[last] = (this.#lines[last] as string) + (parts[0] as string);
      for (let p = 1; p < parts.length; p++) this.#lines.push(parts[p] as string);
      this.#rebuildOffsets(last);
    }
    const res = this.#parseFromWatermark();
    this.#lastResult = res;
    return res;
  }

  update(fullText: string): Block[] {
    if (this.#lastResult !== null && fullText === this.#raw) return this.#lastResult;
    if (fullText.startsWith(this.#raw)) return this.append(fullText.slice(this.#raw.length));
    this.reset();
    return this.append(fullText);
  }

  #rebuildOffsets(fromIdx: number): void {
    let at = fromIdx === 0 ? 0 : (this.#lineOffsets[fromIdx] as number);
    for (let i = fromIdx; i < this.#lines.length; i++) {
      this.#lineOffsets[i] = at;
      at += (this.#lines[i] as string).length + 1;
    }
    this.#lineOffsets.length = this.#lines.length;
  }

  #parseFromWatermark(): Block[] {
    const totalLines = this.#lines.length;
    const lastLine = this.#lines[totalLines - 1] as string;
    const totalChars = (this.#lineOffsets[totalLines - 1] as number) + lastLine.length + 1;
    const base = this.#committedLines;
    const suffixLines = base === 0 ? this.#lines : this.#lines.slice(base);
    const spans: BlockSpan[] = [];
    const suffixBlocks = parseBlocks(suffixLines, spans, false);

    // Find the earliest line in the uncommitted suffix that could still start a multi-block SVG or HTML block.
    let guardLine = Number.POSITIVE_INFINITY;
    for (let bIdx = 0; bIdx < suffixBlocks.length && guardLine === Number.POSITIVE_INFINITY; bIdx++) {
      const span = spans[bIdx] as BlockSpan;
      if ((suffixBlocks[bIdx] as Block).type === 'code' && base + span.to < totalLines) continue;
      for (let rel = span.from; rel < Math.min(span.to, suffixLines.length); rel++) {
        const abs = base + rel;
        const line = this.#lines[abs] as string;
        const rem = totalChars - (this.#lineOffsets[abs] as number);
        const ws = skipWs(line, 0);
        const isSvg =
          rem <= SVG_IMAGE_MAX && ws < line.length && line.charCodeAt(ws) === 60 && SVG_START.test(line);
        if (isSvg || (rem <= HTML_PREVIEW_MAX + 1 && matchHtmlLineStart(line) !== null)) {
          guardLine = abs;
          break;
        }
      }
    }

    let committed = 0;
    let newLines = base;
    for (let bIdx = 0; bIdx < suffixBlocks.length - 1; bIdx++) {
      const span = spans[bIdx] as BlockSpan;
      const nextBlock = suffixBlocks[bIdx + 1] as Block;
      const nextSpan = spans[bIdx + 1] as BlockSpan;
      const absTo = base + span.to;
      const nextFrom = base + nextSpan.from;
      if (absTo >= totalLines || nextFrom >= totalLines - 1 || absTo > guardLine) break;
      if (nextBlock.type === 'table' && nextFrom + 1 >= totalLines - 1) break;
      if (nextBlock.type === 'code' && base + nextSpan.to >= totalLines) break;
      this.#committedBlocks.push(suffixBlocks[bIdx] as Block);
      committed++;
      newLines = absTo;
    }
    if (committed > 0) this.#committedLines = newLines;
    return this.#committedBlocks.length === 0
      ? suffixBlocks
      : [...this.#committedBlocks, ...suffixBlocks.slice(committed)];
  }
}

/* Inline ---------------------------------------------------------------------------------------- */

const SAFE_HREF = /^(https?:\/\/|mailto:)/i;
const BARE_URL_Y = /https?:\/\/[^\s<>"'`]+/iy;
/** `@Name`, as `MENTION_PATTERN` finds it. */
const MENTION_Y = /@\p{Lu}[\p{Ll}\p{M}]+/uy;
const WORD = /[\p{L}\p{N}]/u;
const ESCAPABLE = /[\\`*_~[\]()#>+\-.!@]/;
const SMART_OPEN = /[\s([{“‘—–-]/;

function isWordChar(src: string, idx: number): boolean {
  if (idx < 0 || idx >= src.length) return false;
  const c = src.charCodeAt(idx);
  return c < 0x80
    ? (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
    : WORD.test(src[idx] as string);
}

/** Parses one paragraph's text (newlines become breaks). */
export function parseInline(text: string): Inline[] {
  return inline(text, 0);
}

function inline(src: string, depth: number): Inline[] {
  const out: Inline[] = [];
  const len = src.length;
  if (len === 0) return out;
  const hasBacktick = src.includes('`');
  let labels: Map<number, number> | undefined;
  let deadBefore: Record<string, number> | undefined;
  let buf = '';
  let runStart = 0;
  const flush = (end: number) => {
    if (end > runStart) buf += src.slice(runStart, end);
    if (buf.length > 0) {
      out.push({ type: 'text', text: smartQuotes(buf) });
      buf = '';
    }
    runStart = end;
  };
  const emit = (at: number, node: Inline, next: number) => {
    flush(at);
    out.push(node);
    runStart = next;
    return next;
  };

  for (let i = 0; i < len; ) {
    const code = src.charCodeAt(i);
    if (code === 92 && i + 1 < len && ESCAPABLE.test(src[i + 1] as string)) {
      if (i > runStart) buf += src.slice(runStart, i);
      buf += src[i + 1] as string;
      i += 2;
      runStart = i;
      continue;
    }
    if (code === 10) {
      i = emit(i, { type: 'break' }, i + 1);
      continue;
    }
    if (code === 96) {
      let runEnd = i + 1;
      while (runEnd < len && src.charCodeAt(runEnd) === 96) runEnd++;
      const run = src.slice(i, runEnd);
      const end = src.indexOf(run, runEnd);
      const nl = end >= runEnd ? src.indexOf('\n', runEnd) : 0;
      if (end >= runEnd && (nl === -1 || nl >= end)) {
        const body = src.slice(runEnd, end);
        const text = body.length > 2 && body.startsWith(' ') && body.endsWith(' ') ? body.slice(1, -1) : body;
        i = emit(i, { type: 'code', text }, end + run.length);
        continue;
      }
      i = runEnd;
      continue;
    }
    if (code === 33 && src.charCodeAt(i + 1) === 91) {
      labels ??= linkLabelEnds(src);
      const j = labels.get(i + 1);
      const close = j !== undefined ? destinationEnd(src, j + 2) : null;
      if (j !== undefined && close !== null) {
        const dest = src.slice(j + 2, close).trim();
        const angle = dest.startsWith('<') ? dest.indexOf('>') : -1;
        const url = angle > 0 ? dest.slice(1, angle) : (dest.split(/\s+/)[0] ?? '');
        if (isSafeImageSrc(url)) {
          const alt = src
            .slice(i + 2, j)
            .replace(/\\([\\`*_~[\]()#>+\-.!@])/g, '$1')
            .trim();
          i = emit(i, { type: 'image', alt, src: url }, close + 1);
          continue;
        }
      }
    }
    if (code === 91 && depth < 3) {
      labels ??= linkLabelEnds(src);
      const j = labels.get(i);
      const close = j !== undefined ? destinationEnd(src, j + 2) : null;
      if (j !== undefined && close !== null) {
        const dest = src.slice(j + 2, close).trim();
        const href = dest.split(/\s+/)[0] ?? '';
        const label = src.slice(i + 1, j);
        if (label && SAFE_HREF.test(href)) {
          i = emit(i, { type: 'link', href, children: inline(label, depth + 1) }, close + 1);
          continue;
        }
      }
    }
    if ((code === 104 || code === 72) && !isWordChar(src, i - 1)) {
      const c1 = src.charCodeAt(i + 1);
      if (c1 === 116 || c1 === 84) {
        BARE_URL_Y.lastIndex = i;
        const m = BARE_URL_Y.exec(src);
        if (m) {
          const url = trimUrl(m[0]);
          const node: Inline = { type: 'link', href: url, children: [{ type: 'text', text: url }] };
          i = emit(i, node, i + url.length);
          continue;
        }
      }
    }
    if (code === 64 && !isWordChar(src, i - 1)) {
      MENTION_Y.lastIndex = i;
      const m = MENTION_Y.exec(src);
      if (m) {
        i = emit(i, { type: 'mention', text: m[0] }, i + m[0].length);
        continue;
      }
    }
    if ((code === 42 || code === 95 || code === 126) && depth < 6) {
      deadBefore ??= {};
      const span = emphasisAt(src, i, hasBacktick, deadBefore);
      if (span) {
        i = emit(i, { type: span.type, children: inline(span.body, depth + 1) } as Inline, span.end);
        continue;
      }
    }
    i++;
  }
  flush(len);
  return out;
}

/** Match labels once, so unmatched or nested brackets never rescan the rest of the paragraph. */
function linkLabelEnds(src: string): Map<number, number> {
  const ends = new Map<number, number>();
  const opens: number[] = [];
  for (let j = 0; j < src.length; j++) {
    const ch = src.charCodeAt(j);
    if (ch === 10) opens.length = 0;
    else if (ch === 91) opens.push(j);
    else if (ch === 93) {
      const open = opens.pop();
      if (open !== undefined && src.charCodeAt(j + 1) === 40) ends.set(open, j);
    }
  }
  return ends;
}

/**
 * The index of the `)` that closes a link or image destination starting at `from` (just after its `(`), with
 * parentheses inside balanced; null when the line ends first.
 */
function destinationEnd(src: string, from: number): number | null {
  let parens = 1;
  for (let k = from; k < src.length; k++) {
    const ch = src.charCodeAt(k);
    if (ch === 10) return null;
    if (ch === 40) parens++;
    else if (ch === 41 && --parens === 0) return k;
  }
  return null;
}

/** Trailing punctuation after a bare URL belongs to the sentence (and `)` unless the URL opened one). */
function trimUrl(url: string): string {
  let end = url.length;
  let extraClosing: number | undefined;
  while (end > 0) {
    const last = url[end - 1] as string;
    if (/[.,;:!?'"’”]/.test(last)) end--;
    else if (last === ')') {
      // Count once: removing a long run of sentence punctuation must not rescan the URL each time.
      if (extraClosing === undefined) {
        extraClosing = 0;
        for (let i = 0; i < end; i++) {
          const ch = url.charCodeAt(i);
          if (ch === 41) extraClosing++;
          else if (ch === 40) extraClosing--;
        }
      }
      if (extraClosing <= 0) break;
      extraClosing--;
      end--;
    } else break;
  }
  return end === url.length ? url : url.slice(0, end);
}

/**
 * `**bold**` / `__bold__`, `*em*` / `_em_`, `~~strike~~` at `i`. The opening delimiter must be followed by a
 * non-space and the closing one preceded by one; `_` only counts at word edges, so snake_case and
 * file_names_like_this stay text. Records failed ranges in `deadBefore` so repeated unmatched delimiters stay linear.
 */
function emphasisAt(
  src: string,
  i: number,
  hasBacktick: boolean,
  deadBefore: Record<string, number>,
): { type: 'strong' | 'em' | 'strike'; body: string; end: number } | null {
  const c = src[i] as string;
  const double = src[i + 1] === c;
  if (c === '~' && !double) return null;
  const delim = double ? c + c : c;
  if ((deadBefore[delim] ?? -1) > i) return null;
  const type = c === '~' ? 'strike' : double ? 'strong' : 'em';
  if (c === '_' && isWordChar(src, i - 1)) return null;
  const open = i + delim.length;
  if (open >= src.length || isJsSpaceCode(src, open)) return null;

  const nl2 = src.indexOf('\n\n', open);
  const limit = nl2 >= 0 ? nl2 + 2 : src.length;
  for (let j = open, btScan = open, btCount = 0, any = false; j < src.length; ) {
    let k = src.indexOf(delim, j);
    if (k < 0) {
      if (!any) deadBefore[delim] = src.length;
      else if (!hasBacktick) deadBefore[delim] = limit;
      return null;
    }
    any = true;
    // `***` closing `**`: the last two stars close it, the first one closes an inner `*em*`.
    if (double) while (src[k + 2] === c) k++;
    if (k >= limit) {
      if (!hasBacktick) deadBefore[delim] = limit;
      return null;
    }
    if (hasBacktick) while (btScan < k) if (src.charCodeAt(btScan++) === 96) btCount++;
    const closes =
      k > open &&
      !isJsSpaceCode(src, k - 1) &&
      // A single `*` that is half of `**` does not close `*em*`.
      (double || (src[k - 1] !== c && src[k + 1] !== c)) &&
      !(c === '_' && isWordChar(src, k + delim.length));
    if (closes && (!hasBacktick || (btCount & 1) === 0)) {
      return { type, body: src.slice(open, k), end: k + delim.length };
    }
    j = k + 1;
  }
  return null;
}

/**
 * Straight quotes → typographic ones (the product’s copy rule): apostrophes and closing single quotes ’,
 * opening ‘ after a space or bracket, “ opening and ” closing double quotes.
 */
export function smartQuotes(text: string): string {
  if (!text.includes("'") && !text.includes('"')) return text;
  let out = '';
  let last = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code !== 39 && code !== 34) continue;
    if (i > last) out += text.slice(last, i);
    const prev = i > 0 ? (text[i - 1] as string) : '';
    const opening = prev === '' || SMART_OPEN.test(prev);
    if (code === 34) out += opening ? '“' : '”';
    else {
      const nc = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      out += opening && !(nc >= 48 && nc <= 57) ? '‘' : '’';
    }
    last = i + 1;
  }
  return last < text.length ? out + text.slice(last) : out;
}

/* Plain text ------------------------------------------------------------------------------------ */

/** The words of an inline run, without formatting. */
export function inlineText(nodes: readonly Inline[]): string {
  return nodes
    .map((n) => {
      switch (n.type) {
        case 'text':
        case 'mention':
        case 'code':
          return n.text;
        case 'break':
          return '\n';
        case 'image':
          return n.alt || '[image]';
        default:
          return inlineText(n.children);
      }
    })
    .join('');
}

function blockText(block: Block, prefix = ''): string {
  switch (block.type) {
    case 'paragraph':
    case 'heading':
      return inlineText(block.children);
    case 'code':
      if (block.preview === 'svg' || (block.lang === 'svg' && svgImageSrc(block.text) !== null))
        return '[image]';
      if (block.preview === 'html') {
        const title = htmlTitle(block.text);
        return title ? `[page: ${title}]` : '[page]';
      }
      if (block.preview === 'mermaid') return '[diagram]';
      return block.text;
    case 'rule':
      return '';
    case 'quote':
      return block.children.map((b) => blockText(b)).join('\n');
    case 'table':
      return [block.header, ...block.rows]
        .map((row) => row.map((cell) => inlineText(cell).replace(/\n/g, ' ')).join(' | '))
        .join('\n');
    case 'list':
      return block.items
        .map((item, n) => {
          const task = block.checked?.[n];
          const box = task === true ? '☑ ' : task === false ? '☐ ' : '';
          return item
            .map((b, k) =>
              k === 0
                ? `${prefix}${block.ordered ? `${block.start + n}.` : '•'} ${box}${blockText(b)}`
                : blockText(b, `${prefix}  `),
            )
            .join('\n');
        })
        .join('\n');
  }
}

/**
 * Message text without Markdown, for places that show plain text (notifications, push, previews):
 * “**Worth a look**\n- `CI` failed” → “Worth a look\n• CI failed”. An SVG is `[image]`, an HTML page `[page: its
 * title]` (or `[page]`), a Mermaid diagram `[diagram]`, a table its rows with cells between ` | `, a task item
 * `☐`/`☑` after its bullet.
 */
export function plainMessageText(text: string): string {
  return parseMessage(text)
    .map((b) => blockText(b))
    .filter((t) => t !== '')
    .join('\n');
}
