/**
 * Chat Markdown, fold, and emoji pipeline prototypes (Variants 7a & 7b).
 * 7a: O(N) HTML/SVG comment-preamble scanners, lookahead reuse, single-parse foldLead,
 * precompiled emoji regex with sound whole-string pure-ASCII fast path, linear inline scanner.
 * 7b: Watermark-guarded incremental streaming parser.
 */

import { type EmojiPart, LARGE_EMOJI_MAX } from '@whombat/core/text/emoji';
import { FOLD_HIDDEN_MIN, FOLD_TEXT_MIN, LEAD_LONG, LEAD_TARGET } from '@whombat/core/text/fold';
import { HTML_PREVIEW_MAX } from '@whombat/core/text/html';
import { isSafeImageSrc, SVG_IMAGE_MAX } from '@whombat/core/text/images';
import {
  type Block,
  type BlockSpan,
  type CodeBlock,
  type CodePreview,
  type HeadingLevel,
  type Inline,
  isFenceLine,
  type ListBlock,
  MERMAID_PREVIEW_MAX,
  type TableAlign,
  type TableBlock,
} from '@whombat/core/text/markdown';

/* Linear O(N) HTML & SVG preamble scanners ------------------------------------------------------ */

const isJsSpaceCode = (src: string, idx: number): boolean => {
  const c = src.charCodeAt(idx);
  return c === 32 || (c >= 9 && c <= 13) || (c >= 0x80 && /\s/.test(src[idx] as string));
};
const skipWs = (src: string, pos: number): number => {
  while (pos < src.length && isJsSpaceCode(src, pos)) pos++;
  return pos;
};

export function svgHeadEndFast(doc: string): number {
  let pos = skipWs(doc, 0);
  if (doc.startsWith('<?xml', pos)) {
    const gt = doc.indexOf('>', pos + 5);
    if (gt > pos + 5 && doc.charCodeAt(gt - 1) === 63) pos = skipWs(doc, gt + 1);
  }
  while (pos < doc.length) {
    if (doc.startsWith('<!--', pos)) {
      const end = doc.indexOf('-->', pos + 4);
      if (end < 0) break;
      pos = skipWs(doc, end + 3);
    } else if (doc.startsWith('<!DOCTYPE', pos)) {
      const kw = skipWs(doc, pos + 9);
      let k = kw > pos + 9 && doc.startsWith('svg', kw) ? kw + 3 : doc.length;
      while (k < doc.length && doc.charCodeAt(k) !== 62 && doc.charCodeAt(k) !== 91) k++;
      if (k >= doc.length || doc.charCodeAt(k) !== 62) break;
      pos = skipWs(doc, k + 1);
    } else break;
  }
  if (!doc.startsWith('<svg', pos) || pos + 4 >= doc.length) return -1;
  const n = doc.charCodeAt(pos + 4);
  return n === 62 || n === 47 || isJsSpaceCode(doc, pos + 4) ? pos : -1;
}

export function isSvgDocumentFast(text: string): boolean {
  const doc = text.trim();
  return doc.length <= SVG_IMAGE_MAX && doc.endsWith('</svg>') && svgHeadEndFast(doc) >= 0;
}
const DOC_START_Y = /(?:<!doctype\s+html\b|<html(?:[\s>]|$))/iy;
const HTML_DOCTYPE_REST_Y = /<!doctype\s+html\b/iy;
const HTML_TAG_REST_Y = /<html(?:[\s>]|$)/iy;
const ANY_TAG = /<(?:[a-z][a-z0-9-]*(?:[\s/>]|$)|!doctype\b|!--)/i;
function skipHtmlLead(text: string, allowBom: boolean): number {
  let pos = skipWs(text, allowBom && text.charCodeAt(0) === 0xfeff ? 1 : 0);
  while (pos < text.length && text.startsWith('<!--', pos)) {
    const end = text.indexOf('-->', pos + 4);
    if (end < 0) break;
    // Line-mode regex `.*?` excludes line terminators (\u2028, \u2029).
    if (!allowBom) {
      let hasLineSep = false;
      for (let k = pos + 4; k < end; k++) {
        const c = text.charCodeAt(k);
        if (c === 0x2028 || c === 0x2029) {
          hasLineSep = true;
          break;
        }
      }
      if (hasLineSep) break;
    }
    pos = skipWs(text, end + 3);
  }
  return pos;
}
export const isHtmlDocumentFast = (text: string): boolean => {
  if (text.length > HTML_PREVIEW_MAX) return false;
  DOC_START_Y.lastIndex = skipHtmlLead(text, true);
  return DOC_START_Y.test(text);
};
export const isHtmlPreviewableFast = (text: string): boolean =>
  text.length <= HTML_PREVIEW_MAX &&
  text.trim() !== '' &&
  !isSvgDocumentFast(text) &&
  (isHtmlDocumentFast(text) || ANY_TAG.test(text));
export function matchHtmlLineStart(line: string): 'doctype' | 'tag' | null {
  const pos = skipHtmlLead(line, false);
  if (pos >= line.length || line.charCodeAt(pos) !== 60) return null;
  HTML_DOCTYPE_REST_Y.lastIndex = pos;
  if (HTML_DOCTYPE_REST_Y.test(line)) return 'doctype';
  HTML_TAG_REST_Y.lastIndex = pos;
  return HTML_TAG_REST_Y.test(line) ? 'tag' : null;
}

export function codePreviewFast(lang: string | null, text: string): CodePreview | null {
  const l = lang?.toLowerCase() ?? null;
  if (l === 'svg') return isSvgDocumentFast(text) ? 'svg' : null;
  if (l === 'html' || l === 'htm' || l === 'xhtml') return isHtmlPreviewableFast(text) ? 'html' : null;
  if (l === null) return isHtmlDocumentFast(text) ? 'html' : null;
  if (l === 'mermaid') return text.trim() !== '' && text.length <= MERMAID_PREVIEW_MAX ? 'mermaid' : null;
  return null;
}

function codeBlockFast(written: string | null, text: string): CodeBlock {
  const l = written?.toLowerCase() ?? null;
  let lang = written;
  if (l === 'svg') lang = 'svg';
  else if ((l === null || l === 'xml' || l === 'html' || l === 'htm') && isSvgDocumentFast(text))
    lang = 'svg';
  else if (l === null && isHtmlDocumentFast(text)) lang = 'html';
  const preview = codePreviewFast(lang, text);
  return preview ? { type: 'code', lang, text, preview } : { type: 'code', lang, text };
}

/* Block grammar & single-pass lookahead parser -------------------------------------------------- */

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w+#.-]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t#]*$/;
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const QUOTE = /^ {0,3}> ?(.*)$/;
const ITEM = /^( *)([-*+•]|\d{1,9}[.)])[ \t]+(.*)$/;
const TASK = /^\[([ xX])\](?:[ \t]+([\s\S]*))?$/;
const SVG_START = /^\s*(?:<\?xml\b|<svg[\s>/]|<svg$)/;
const SVG_TAG_SCAN = /<svg\b[^>]*\/>|<svg[\s>/]|<svg$|<\/svg\s*>/g;
const HTML_END = /<\/html\s*>\s*$/i;
const DELIM_CELL = /^:?-+:?$/;

type ItemLine = { indent: number; ordered: boolean; n: number; text: string };
const isItemChar = (c: number) => c === 45 || c === 42 || c === 43 || c === 0x2022 || (c >= 48 && c <= 57);

function leadingSpacesFast(line: string): number {
  let i = 0;
  while (i < line.length && line.charCodeAt(i) === 32) i++;
  return i;
}
function blankFast(line: string): boolean {
  for (let i = 0; i < line.length; i++) {
    const c = line.charCodeAt(i);
    if (c !== 32 && (c < 9 || c > 13)) return c >= 0x80 && line.trim() === '';
  }
  return true;
}
function itemLineFast(line: string): ItemLine | null {
  const sp = leadingSpacesFast(line);
  if (sp >= line.length || !isItemChar(line.charCodeAt(sp))) return null;
  const m = ITEM.exec(line);
  if (!m) return null;
  const digit = line.charCodeAt(sp) >= 48 && line.charCodeAt(sp) <= 57;
  return { indent: sp, ordered: digit, n: digit ? Number.parseInt(m[2] as string, 10) : 1, text: m[3] ?? '' };
}
function startsBlockFast(line: string): boolean {
  const sp = leadingSpacesFast(line);
  if (sp >= line.length) return false;
  const ch = line.charCodeAt(sp);
  if (sp <= 3) {
    if ((ch === 96 || ch === 126) && FENCE.test(line)) return true;
    if (ch === 35 && HEADING.test(line)) return true;
    if ((ch === 45 || ch === 42 || ch === 95) && RULE.test(line)) return true;
    if (ch === 62 && QUOTE.test(line)) return true;
  }
  return isItemChar(ch) && itemLineFast(line) !== null;
}

function svgBlockAtFast(lines: string[], start: number): number | null {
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
      return line.trimEnd().endsWith('</svg>') && isSvgDocumentFast(lines.slice(start, i + 1).join('\n'))
        ? i + 1
        : null;
    }
  }
  return null;
}

function htmlBlockAtFast(lines: string[], start: number): number | null {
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

function splitRowFast(line: string): string[] | null {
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

const alignOf = (c: string): TableAlign =>
  c.startsWith(':') && c.endsWith(':')
    ? 'center'
    : c.startsWith(':')
      ? 'left'
      : c.endsWith(':')
        ? 'right'
        : null;
type TableHeaderLookahead = { header: string[]; delimCompact: string[] };
function tableHeaderAt(lines: string[], start: number): TableHeaderLookahead | null {
  if (start + 1 >= lines.length) return null;
  const header = splitRowFast(lines[start] as string);
  const delim = splitRowFast(lines[start + 1] as string);
  if (!header || !delim || header.length === 0 || delim.length !== header.length) return null;
  const delimCompact = delim.map((c) => c.replace(/\s+/g, ''));
  return delimCompact.every((c) => DELIM_CELL.test(c)) ? { header, delimCompact } : null;
}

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
    if (blankFast(line)) break;
    const sp = leadingSpacesFast(line);
    const ch = sp <= 3 && sp < line.length ? line.charCodeAt(sp) : 0;
    if (((ch === 96 || ch === 126) && FENCE.test(line)) || (ch === 35 && HEADING.test(line))) break;
    if (ch === 62 && QUOTE.test(line)) break;
    const cells = splitRowFast(line);
    if (!cells) break;
    if (!skipInline) rows.push(Array.from({ length: width }, (_, c) => parseInlineFast(cells[c] ?? '')));
  }
  if (skipInline) return [{ type: 'table', align: [], header: [], rows: [] }, i];
  const align = lh.delimCompact.map(alignOf);
  return [{ type: 'table', align, header: lh.header.map(parseInlineFast), rows }, i];
}

function isClosingFence(line: string, chCode: number, minLen: number): boolean {
  const sp = leadingSpacesFast(line);
  if (sp > 3 || sp >= line.length) return false;
  let k = sp;
  while (k < line.length && line.charCodeAt(k) === chCode) k++;
  if (k - sp < minLen) return false;
  while (k < line.length) if (!isJsSpaceCode(line, k++)) return false;
  return true;
}

function parseListFast(lines: string[], start: number, skipInline: boolean): [ListBlock, number] {
  const first = itemLineFast(lines[start] as string) as ItemLine;
  const list: ListBlock = { type: 'list', ordered: first.ordered, start: first.n, items: [] };
  const checked: (boolean | null)[] = [];
  let i = start;
  while (i < lines.length) {
    const item = itemLineFast(lines[i] as string);
    if (!item || item.indent !== first.indent || item.ordered !== first.ordered) break;
    const task = skipInline ? null : TASK.exec(item.text);
    if (!skipInline) checked.push(task ? task[1] !== ' ' : null);
    const text: string[] = skipInline ? [] : [task ? (task[2] ?? '') : item.text];
    const nested: string[] = [];
    let hasNested = false;
    i++;
    while (i < lines.length) {
      const line = lines[i] as string;
      if (blankFast(line)) {
        let afterIdx = i + 1;
        while (afterIdx < lines.length && blankFast(lines[afterIdx] as string)) afterIdx++;
        const after = lines[afterIdx];
        const next = after === undefined ? null : itemLineFast(after);
        if (
          (next && next.indent >= first.indent) ||
          (after !== undefined && leadingSpacesFast(after) > first.indent)
        ) {
          i = afterIdx;
          continue;
        }
        break;
      }
      const sub = itemLineFast(line);
      if (sub && sub.indent <= first.indent) break;
      if (sub || hasNested) {
        hasNested = true;
        if (!skipInline) nested.push(line);
      } else if (leadingSpacesFast(line) > first.indent) {
        if (!skipInline) text.push(line.trim());
      } else break;
      i++;
    }
    if (!skipInline) {
      const blocks: Block[] = [{ type: 'paragraph', children: parseInlineFast(text.join('\n')) }];
      if (nested.length > 0) {
        let ind = Number.POSITIVE_INFINITY;
        for (const nl of nested) if (!blankFast(nl)) ind = Math.min(ind, leadingSpacesFast(nl));
        const dedented = nested.map((l) => l.slice(Math.min(ind, leadingSpacesFast(l))));
        blocks.push(...parseBlocksFast(dedented, undefined, false));
      }
      list.items.push(blocks);
    }
  }
  if (!skipInline && checked.some((c) => c !== null)) list.checked = checked;
  return [list, i];
}

type PendingLookahead = {
  index: number;
  svgEnd: number | null;
  htmlEnd: number | null;
  tableHeader: TableHeaderLookahead | null;
};

function parseBlocksFast(lines: string[], spans?: BlockSpan[], skipInline = false): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  let from = 0;
  let pending: PendingLookahead | null = null;
  const note = () => {
    if (spans && blocks.length > spans.length) {
      const b = blocks[blocks.length - 1] as Block;
      const preview = b.type === 'code' ? b.preview : undefined;
      spans.push({ type: b.type, from, to: i, ...(preview ? { preview } : {}) });
    }
    from = i;
  };

  while (i < lines.length) {
    note();
    const line = lines[i] as string;
    if (blankFast(line)) {
      i++;
      continue;
    }
    const sp = leadingSpacesFast(line);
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
        )
          body.push(lines[i] as string);
        i++;
        blocks.push(codeBlockFast(fence[2] || null, body.join('\n')));
        continue;
      }
    }
    if (sp <= 3 && ch === 35) {
      const heading = HEADING.exec(line);
      if (heading) {
        const level = (heading[1] as string).length as HeadingLevel;
        blocks.push({
          type: 'heading',
          level,
          children: skipInline ? [] : parseInlineFast(heading[2] ?? ''),
        });
        i++;
        continue;
      }
    }
    if (sp <= 3 && (ch === 45 || ch === 42 || ch === 95) && RULE.test(line) && !itemLineFast(line)) {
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
      blocks.push({ type: 'quote', children: skipInline ? [] : parseBlocksFast(body, undefined, false) });
      continue;
    }
    if (isItemChar(ch) && itemLineFast(line)) {
      const [list, next] = parseListFast(lines, i, skipInline);
      blocks.push(list);
      i = next;
      continue;
    }

    const reused = pending?.index === i ? pending : null;
    pending = null;
    const svg = reused ? reused.svgEnd : svgBlockAtFast(lines, i);
    if (svg !== null) {
      const text = skipInline ? '' : lines.slice(i, svg).join('\n').trim();
      blocks.push({ type: 'code', lang: 'svg', text, preview: 'svg' });
      i = svg;
      continue;
    }
    const html = reused ? reused.htmlEnd : htmlBlockAtFast(lines, i);
    if (html !== null) {
      const text = skipInline ? '' : lines.slice(i, html).join('\n').trim();
      blocks.push({ type: 'code', lang: 'html', text, preview: 'html' });
      i = html;
      continue;
    }
    const tHead = reused ? reused.tableHeader : tableHeaderAt(lines, i);
    if (tHead !== null) {
      const [tbl, next] = tableFromHeader(lines, i, tHead, skipInline);
      blocks.push(tbl);
      i = next;
      continue;
    }

    const body: string[] = skipInline ? [] : [line.trim()];
    for (i++; i < lines.length; i++) {
      const nl = lines[i] as string;
      if (blankFast(nl) || startsBlockFast(nl)) break;
      const pSvg = svgBlockAtFast(lines, i);
      const pHtml = pSvg === null ? htmlBlockAtFast(lines, i) : null;
      const pTable = pSvg === null && pHtml === null ? tableHeaderAt(lines, i) : null;
      if (pSvg !== null || pHtml !== null || pTable !== null) {
        pending = { index: i, svgEnd: pSvg, htmlEnd: pHtml, tableHeader: pTable };
        break;
      }
      if (!skipInline) body.push(nl.trim());
    }
    blocks.push({ type: 'paragraph', children: skipInline ? [] : parseInlineFast(body.join('\n')) });
  }
  note();
  return blocks;
}

export function parseMessageFast(text: string): Block[] {
  const s = text.includes('\r') ? String(text).replace(/\r\n?/g, '\n') : String(text);
  return parseBlocksFast(s.split('\n'), undefined, false);
}
export function messageBlockSpansFast(text: string): { lines: string[]; spans: BlockSpan[] } {
  const s = text.includes('\r') ? String(text).replace(/\r\n?/g, '\n') : String(text);
  const lines = s.split('\n');
  const spans: BlockSpan[] = [];
  parseBlocksFast(lines, spans, true);
  return { lines, spans };
}

/* Fast inline scanner --------------------------------------------------------------------------- */

const SAFE_HREF = /^(https?:\/\/|mailto:)/i;
const BARE_URL_Y = /https?:\/\/[^\s<>"'`]+/iy;
const MENTION_Y = /@\p{Lu}[\p{Ll}\p{M}]+/uy;
const WORD = /[\p{L}\p{N}]/u;
const ESCAPABLE_RE = /[\\`*_~[\]()#>+\-.!@]/;
const SMART_OPEN_RE = /[\s([{“‘—–-]/;

function isWordChar(src: string, idx: number): boolean {
  if (idx < 0 || idx >= src.length) return false;
  const c = src.charCodeAt(idx);
  return c < 0x80
    ? (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122)
    : WORD.test(src[idx] as string);
}

export function smartQuotesFast(text: string): string {
  if (!text.includes("'") && !text.includes('"')) return text;
  let out = '';
  let last = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code !== 39 && code !== 34) continue;
    if (i > last) out += text.slice(last, i);
    const prev = i > 0 ? (text[i - 1] as string) : '';
    const opening = prev === '' || SMART_OPEN_RE.test(prev);
    if (code === 34) out += opening ? '“' : '”';
    else {
      const nc = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      out += opening && !(nc >= 48 && nc <= 57) ? '‘' : '’';
    }
    last = i + 1;
  }
  return last < text.length ? out + text.slice(last) : out;
}

function linkLabelEndsFast(src: string): Map<number, number> {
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

function destinationEndFast(src: string, from: number): number | null {
  let parens = 1;
  for (let k = from; k < src.length; k++) {
    const ch = src.charCodeAt(k);
    if (ch === 10) return null;
    if (ch === 40) parens++;
    else if (ch === 41 && --parens === 0) return k;
  }
  return null;
}

function trimUrlFast(url: string): string {
  let end = url.length;
  let extra: number | undefined;
  while (end > 0) {
    const last = url[end - 1] as string;
    if (/[.,;:!?'"’”]/.test(last)) end--;
    else if (last === ')') {
      if (extra === undefined) {
        extra = 0;
        for (let i = 0; i < end; i++)
          extra += url.charCodeAt(i) === 41 ? 1 : url.charCodeAt(i) === 40 ? -1 : 0;
      }
      if (extra-- <= 0) break;
      end--;
    } else break;
  }
  return end === url.length ? url : url.slice(0, end);
}

function emphasisAtFast(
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
    if (double) while (src[k + 2] === c) k++;
    if (k >= limit) {
      if (!hasBacktick) deadBefore[delim] = limit;
      return null;
    }
    if (hasBacktick) while (btScan < k) if (src.charCodeAt(btScan++) === 96) btCount++;
    const closes =
      k > open &&
      !isJsSpaceCode(src, k - 1) &&
      (double || (src[k - 1] !== c && src[k + 1] !== c)) &&
      !(c === '_' && isWordChar(src, k + delim.length));
    if (closes && (!hasBacktick || (btCount & 1) === 0)) {
      return { type, body: src.slice(open, k), end: k + delim.length };
    }
    j = k + 1;
  }
  return null;
}

export const parseInlineFast = (text: string): Inline[] => inlineFast(text, 0);

function inlineFast(src: string, depth: number): Inline[] {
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
      out.push({ type: 'text', text: smartQuotesFast(buf) });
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
    if (code === 92 && i + 1 < len && ESCAPABLE_RE.test(src[i + 1] as string)) {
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
        const b = src.slice(runEnd, end);
        const text = b.length > 2 && b.startsWith(' ') && b.endsWith(' ') ? b.slice(1, -1) : b;
        i = emit(i, { type: 'code', text }, end + run.length);
        continue;
      }
      i = runEnd;
      continue;
    }
    if (code === 33 && src.charCodeAt(i + 1) === 91) {
      labels ??= linkLabelEndsFast(src);
      const j = labels.get(i + 1);
      const close = j !== undefined ? destinationEndFast(src, j + 2) : null;
      if (j !== undefined && close !== null) {
        const dest = src.slice(j + 2, close).trim();
        const ang = dest.startsWith('<') ? dest.indexOf('>') : -1;
        const url = ang > 0 ? dest.slice(1, ang) : (dest.split(/\s+/)[0] ?? '');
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
      labels ??= linkLabelEndsFast(src);
      const j = labels.get(i);
      const close = j !== undefined ? destinationEndFast(src, j + 2) : null;
      if (j !== undefined && close !== null) {
        const dest = src.slice(j + 2, close).trim();
        const href = dest.split(/\s+/)[0] ?? '';
        const label = src.slice(i + 1, j);
        if (label && SAFE_HREF.test(href)) {
          i = emit(i, { type: 'link', href, children: inlineFast(label, depth + 1) }, close + 1);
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
          const url = trimUrlFast(m[0]);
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
      const span = emphasisAtFast(src, i, hasBacktick, deadBefore);
      if (span) {
        i = emit(i, { type: span.type, children: inlineFast(span.body, depth + 1) } as Inline, span.end);
        continue;
      }
    }
    i++;
  }
  flush(len);
  return out;
}

/* Single-parse foldLead ------------------------------------------------------------------------- */

const CUT_MIN = 120;
const CUT_NEAR = LEAD_TARGET + 60;
const CUT_MAX = 500;
const LEAD_SHARE_MAX = 0.75;
const ABBREVIATION =
  /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|incl|approx|ca|bijv|o\.a|d\.w\.z|m\.a\.w|nr|zgn|ong)\.$/i;
const PROTECTED = [
  /(`+)[\s\S]*?\1/g,
  /!?\[[^\]\n]*\]\([^)\n]*\)/g,
  /\*\*[\s\S]+?\*\*/g,
  /__[\s\S]+?__/g,
  /~~[\s\S]+?~~/g,
  /(?:^|[^*\p{L}\p{N}])(?<run>\*(?![\s*])[^*\n]*?[^\s*]\*)(?!\*)/gu,
  /(?:^|[^\p{L}\p{N}_])(?<run>_(?![\s_])[^_\n]*?[^\s_]_)(?![\p{L}\p{N}_])/gu,
  /https?:\/\/\S+/g,
];

type ParsedSpans = { lines: string[]; spans: BlockSpan[]; all: string; starts: number[] };
const endBefore = (p: ParsedSpans, k: number) => (p.starts[k] ?? p.all.length + 1) - 1;

function sentenceCutFast(paragraph: string): number | null {
  const guarded: [number, number][] = [];
  for (const pattern of PROTECTED) {
    pattern.lastIndex = 0;
    for (let m = pattern.exec(paragraph); m !== null; m = pattern.exec(paragraph)) {
      const end = m.index + m[0].length;
      guarded.push([end - (m.groups?.run ?? m[0]).length, end]);
    }
  }
  const last = paragraph.trimEnd().length;
  const ends: number[] = [];
  const endRe = /[.!?…][)"'”’»\]*_~]*(?=\s)|\n/g;
  for (let m = endRe.exec(paragraph); m !== null; m = endRe.exec(paragraph)) {
    const c = m[0] === '\n' ? m.index : m.index + m[0].length;
    if (c < CUT_MIN || c >= last || guarded.some(([s, e]) => s < c && c < e)) continue;
    if (m[0] !== '\n') {
      if (ABBREVIATION.test(paragraph.slice(0, c))) continue;
      const next = /\S/u.exec(paragraph.slice(c));
      if (next && /\p{Ll}/u.test(next[0])) continue;
    }
    ends.push(c);
  }
  let nearLast = -1;
  for (const c of ends) if (c <= CUT_NEAR) nearLast = c;
  return nearLast >= 0 ? nearLast : (ends.find((c) => c <= CUT_MAX) ?? null);
}

function leadEndFast(p: ParsedSpans): number | null {
  const { lines, spans, all, starts } = p;
  let k = 0;
  while (spans[k]?.type === 'heading') k++;
  const first = spans[k];
  if (!first) return null;
  if (first.type === 'paragraph') {
    const from = starts[first.from] as number;
    const to = endBefore(p, first.to);
    const para = all.slice(from, to);
    const cut = para.trim().length > LEAD_LONG ? sentenceCutFast(para) : null;
    return cut === null ? to : from + cut;
  }
  if (first.type === 'list') {
    const indent = itemLineFast(lines[first.from] as string)?.indent as number;
    const items: number[] = [];
    for (let i = first.from; i < first.to; i++) {
      if (itemLineFast(lines[i] as string)?.indent === indent) items.push(i);
    }
    items.push(first.to);
    let taken = -1;
    for (let n = 0; n < items.length - 1; n++) {
      const s = items[n] as number;
      const e = items[n + 1] as number;
      if (lines.slice(s, e).some(isFenceLine)) break;
      if (n > 0 && endBefore(p, e) - (starts[first.from] as number) > LEAD_TARGET) break;
      taken = e;
    }
    return taken < 0 ? null : endBefore(p, taken);
  }
  return null;
}

export function foldLeadFast(text: string): string | null {
  const { lines, spans } = messageBlockSpansFast(text);
  const starts: number[] = new Array(lines.length);
  for (let i = 0, at = 0; i < lines.length; i++) {
    starts[i] = at;
    at += (lines[i] as string).length + 1;
  }
  const p: ParsedSpans = { lines, spans, all: lines.join('\n'), starts };
  const whole = p.all.trim();
  if (!whole || spans.length === 0 || spans.every((s) => s.type === 'code')) return null;
  const visuals = spans.filter((s) => s.type === 'code' && s.preview !== undefined);
  if (visuals.length === 0) {
    if (whole.length <= FOLD_TEXT_MIN && !spans.some((s) => s.type === 'heading' || s.type === 'table'))
      return null;
    const end = leadEndFast(p);
    const lead = (end === null ? p.all : p.all.slice(0, end)).trim();
    if (!lead || whole.length - lead.length < FOLD_HIDDEN_MIN || lead.length > whole.length * LEAD_SHARE_MAX)
      return null;
    return lead;
  }
  const drawn = visuals.reduce((n, s) => n + (endBefore(p, s.to) - (p.starts[s.from] as number)), 0);
  const words = whole.length - drawn;
  if (words <= FOLD_TEXT_MIN) return null;
  const own = leadEndFast(p);
  const drawnTo = endBefore(p, (visuals[visuals.length - 1] as BlockSpan).to);
  const opening = spans.find((s) => s.type !== 'heading');
  const opensWithDrawing = opening?.type === 'code' && opening.preview !== undefined;
  const end = own !== null ? Math.max(own, drawnTo) : opensWithDrawing ? drawnTo : null;
  if (end === null) return null;
  const lead = p.all.slice(0, end).trim();
  return whole.length - lead.length < FOLD_HIDDEN_MIN || lead.length - drawn > words * LEAD_SHARE_MAX
    ? null
    : lead;
}

/* Precompiled emoji scanner with sound whole-string pure-ASCII fast path ------------------------ */

const BMP_PICTURE =
  '\\u231A\\u231B\\u23E9-\\u23EC\\u23F0\\u23F3\\u25FD\\u25FE\\u2614\\u2615\\u2648-\\u2653\\u267F\\u2693\\u26A1' +
  '\\u26AA\\u26AB\\u26BD\\u26BE\\u26C4\\u26C5\\u26CE\\u26D4\\u26EA\\u26F2\\u26F3\\u26F5\\u26FA\\u26FD\\u2705' +
  '\\u270A\\u270B\\u2728\\u274C\\u274E\\u2753-\\u2755\\u2757\\u2795-\\u2797\\u27B0\\u27BF\\u2B1B\\u2B1C\\u2B50\\u2B55';
const BMP_TEXT =
  '\\u00A9\\u00AE\\u203C\\u2049\\u2122\\u2139\\u2194-\\u2199\\u21A9\\u21AA\\u2300-\\u23FF\\u24C2\\u25AA-\\u25FE' +
  '\\u2600-\\u27BF\\u2934\\u2935\\u2B05-\\u2B55\\u3030\\u303D\\u3297\\u3299';
const PICTURE = `(?:[\\u{1F000}-\\u{1FAFF}]|[${BMP_PICTURE}]|[${BMP_TEXT}]\\uFE0F)\\uFE0F?[\\u{1F3FB}-\\u{1F3FF}]?(?:[\\u{E0020}-\\u{E007E}]+\\u{E007F})?`;
const EMOJI_SEQUENCE_RE = new RegExp(
  `(?:[\\u{1F1E6}-\\u{1F1FF}]{2}|[#*0-9]\\uFE0F?\\u20E3|${PICTURE}(?:\\u200D${PICTURE})*)`,
  'gu',
);

function isPureAscii(text: string): boolean {
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) >= 0x80) return false;
  return true;
}
export function splitEmojiFast(text: string): EmojiPart[] {
  if (text.length === 0) return [];
  if (isPureAscii(text)) return [{ text, emoji: false }];
  const parts: EmojiPart[] = [];
  let at = 0;
  EMOJI_SEQUENCE_RE.lastIndex = 0;
  for (let m = EMOJI_SEQUENCE_RE.exec(text); m !== null; m = EMOJI_SEQUENCE_RE.exec(text)) {
    if (m.index > at) parts.push({ text: text.slice(at, m.index), emoji: false });
    parts.push({ text: m[0], emoji: true });
    at = m.index + m[0].length;
  }
  if (at < text.length) parts.push({ text: text.slice(at), emoji: false });
  return parts;
}
export function emojiOnlyCountFast(text: string, max = LARGE_EMOJI_MAX): number {
  const trimmed = text.trim();
  if (trimmed.length === 0 || isPureAscii(trimmed)) return 0;
  let count = 0;
  let at = 0;
  EMOJI_SEQUENCE_RE.lastIndex = 0;
  for (let m = EMOJI_SEQUENCE_RE.exec(trimmed); m !== null; m = EMOJI_SEQUENCE_RE.exec(trimmed)) {
    if (m.index > at && trimmed.slice(at, m.index).trim() !== '') return 0;
    if (++count > max) return 0;
    at = m.index + m[0].length;
  }
  return at < trimmed.length && trimmed.slice(at).trim() !== '' ? 0 : count;
}

/* Variant 7b: Watermark-guarded incremental streaming parser ------------------------------------ */

export class IncrementalMarkdownParser {
  #raw = '';
  #lines: string[] = [''];
  #lineOffsets: number[] = [0];
  #committedBlocks: Block[] = [];
  #committedLines = 0;
  reset(): void {
    this.#raw = '';
    this.#lines = [''];
    this.#lineOffsets = [0];
    this.#committedBlocks = [];
    this.#committedLines = 0;
  }
  append(chunk: string): Block[] {
    if (chunk.length === 0) return this.#parseFromWatermark();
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
    return this.#parseFromWatermark();
  }
  update(fullText: string): Block[] {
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
    const suffixBlocks = parseBlocksFast(suffixLines, spans, false);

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
