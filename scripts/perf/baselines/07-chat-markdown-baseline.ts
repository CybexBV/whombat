/**
 * Frozen pre-optimization Path 07 baseline (exact snapshot of `@whombat/core/text/{images,html,markdown,fold,emoji}`
 * from `main` commit `01390ac164` prior to integrating Path 07 speedups into production).
 *
 * Kept strictly under `scripts/perf/baselines/` so benchmarks and differential equivalence tests can always
 * compare the actual integrated production pipeline against the original baseline.
 */

import { type EmojiPart, LARGE_EMOJI_MAX } from '@whombat/core/text/emoji';
import { FOLD_HIDDEN_MIN, FOLD_TEXT_MIN, LEAD_LONG, LEAD_TARGET } from '@whombat/core/text/fold';
import { HTML_PREVIEW_MAX, htmlTitle } from '@whombat/core/text/html';
import { isSafeImageSrc, SVG_IMAGE_MAX } from '@whombat/core/text/images';
import {
  type Block,
  type BlockSpan,
  type CodeBlock,
  type CodePreview,
  type HeadingLevel,
  type Inline,
  inlineText,
  type ListBlock,
  MERMAID_PREVIEW_MAX,
  type TableAlign,
  type TableBlock,
} from '@whombat/core/text/markdown';

/* Original images.ts SVG detection -------------------------------------------------------------- */

const SVG_HEAD = /^\s*(?:<\?xml[^>]*\?>\s*)?(?:(?:<!--[\s\S]*?-->|<!DOCTYPE\s+svg[^>[]*>)\s*)*(?=<svg[\s>/])/;
const SVG_TAG = /^<svg\b[^>]*>/;

export function isSvgDocumentBaseline(text: string): boolean {
  const doc = text.trim();
  return doc.length <= SVG_IMAGE_MAX && doc.endsWith('</svg>') && SVG_HEAD.test(doc);
}

export function svgImageDocumentBaseline(text: string): string | null {
  if (!isSvgDocumentBaseline(text)) return null;
  const doc = text.trim();
  const head = (SVG_HEAD.exec(doc) as RegExpExecArray)[0];
  const tag = SVG_TAG.exec(doc.slice(head.length));
  if (!tag) return null;
  let root = tag[0];
  const attrs: string[] = [];
  if (!/\sxmlns\s*=/.test(root)) attrs.push(' xmlns="http://www.w3.org/2000/svg"');
  if (/\bxlink:/.test(doc) && !/\sxmlns:xlink\s*=/.test(root))
    attrs.push(' xmlns:xlink="http://www.w3.org/1999/xlink"');
  if (attrs.length === 0) return doc;
  root = `<svg${attrs.join('')}${root.slice(4)}`;
  return head + root + doc.slice(head.length + tag[0].length);
}

export function svgImageSrcBaseline(text: string): string | null {
  const doc = svgImageDocumentBaseline(text);
  if (doc === null) return null;
  try {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(doc)}`;
  } catch {
    return null;
  }
}

/* Original html.ts document detection ----------------------------------------------------------- */

const LEAD = /^﻿?\s*(?:<!--[\s\S]*?-->\s*)*/;
const DOC_START = /^(?:<!doctype\s+html\b|<html(?:[\s>]|$))/i;
const ANY_TAG = /<(?:[a-z][a-z0-9-]*(?:[\s/>]|$)|!doctype\b|!--)/i;

export function isHtmlDocumentBaseline(text: string): boolean {
  if (text.length > HTML_PREVIEW_MAX) return false;
  return DOC_START.test(text.replace(LEAD, ''));
}

export function isHtmlPreviewableBaseline(text: string): boolean {
  if (text.length > HTML_PREVIEW_MAX || text.trim() === '' || isSvgDocumentBaseline(text)) return false;
  return isHtmlDocumentBaseline(text) || ANY_TAG.test(text);
}

/* Original markdown.ts block & inline parser ---------------------------------------------------- */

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

function itemLine(line: string): ItemLine | null {
  const m = ITEM.exec(line);
  if (!m) return null;
  const marker = m[2] as string;
  const ordered = /\d/.test(marker);
  return {
    indent: (m[1] as string).length,
    ordered,
    n: ordered ? Number.parseInt(marker, 10) : 1,
    text: m[3] ?? '',
  };
}

function listItemIndent(line: string): number | null {
  return itemLine(line)?.indent ?? null;
}

function isFenceLine(line: string): boolean {
  return FENCE.test(line);
}

function blank(line: string): boolean {
  return line.trim() === '';
}

function startsBlock(line: string): boolean {
  return (
    FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || itemLine(line) !== null
  );
}

function interrupts(lines: string[], i: number): boolean {
  const line = lines[i] as string;
  return (
    blank(line) ||
    startsBlock(line) ||
    svgBlockAt(lines, i) !== null ||
    htmlBlockAt(lines, i) !== null ||
    tableAt(lines, i) !== null
  );
}

export function parseMessageBaseline(text: string): Block[] {
  return parseBlocks(String(text).replace(/\r\n?/g, '\n').split('\n'));
}

export function messageBlockSpansBaseline(text: string): { lines: string[]; spans: BlockSpan[] } {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const spans: BlockSpan[] = [];
  parseBlocks(lines, spans);
  return { lines, spans };
}

function parseBlocks(lines: string[], spans?: BlockSpan[]): Block[] {
  const blocks: Block[] = [];
  let i = 0;
  let from = 0;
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
    const fence = FENCE.exec(line);
    if (fence) {
      const close = fence[1] as string;
      const closingFence = new RegExp(`^ {0,3}${close[0]}{${close.length},}\\s*$`);
      const body: string[] = [];
      i++;
      while (i < lines.length && !closingFence.test(lines[i] as string)) {
        body.push(lines[i] as string);
        i++;
      }
      i++;
      blocks.push(codeBlock(fence[2] || null, body.join('\n')));
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({
        type: 'heading',
        level: (heading[1] as string).length as HeadingLevel,
        children: parseInlineBaseline(heading[2] ?? ''),
      });
      i++;
      continue;
    }
    if (RULE.test(line) && !itemLine(line)) {
      blocks.push({ type: 'rule' });
      i++;
      continue;
    }
    if (QUOTE.test(line)) {
      const body: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i] as string)) {
        body.push((QUOTE.exec(lines[i] as string) as RegExpExecArray)[1] ?? '');
        i++;
      }
      blocks.push({ type: 'quote', children: parseBlocks(body) });
      continue;
    }
    if (itemLine(line)) {
      const [list, next] = parseList(lines, i);
      blocks.push(list);
      i = next;
      continue;
    }
    const svg = svgBlockAt(lines, i);
    if (svg !== null) {
      blocks.push({ type: 'code', lang: 'svg', text: lines.slice(i, svg).join('\n').trim(), preview: 'svg' });
      i = svg;
      continue;
    }
    const html = htmlBlockAt(lines, i);
    if (html !== null) {
      blocks.push({
        type: 'code',
        lang: 'html',
        text: lines.slice(i, html).join('\n').trim(),
        preview: 'html',
      });
      i = html;
      continue;
    }
    const table = tableAt(lines, i);
    if (table !== null) {
      blocks.push(table[0]);
      i = table[1];
      continue;
    }
    const body: string[] = [line];
    i++;
    while (i < lines.length && !interrupts(lines, i)) {
      body.push(lines[i] as string);
      i++;
    }
    blocks.push({ type: 'paragraph', children: parseInlineBaseline(body.map((l) => l.trim()).join('\n')) });
  }
  note();
  return blocks;
}

export function codePreviewBaseline(lang: string | null, text: string): CodePreview | null {
  const l = lang?.toLowerCase() ?? null;
  if (l === 'svg') return isSvgDocumentBaseline(text) ? 'svg' : null;
  if (l === 'html' || l === 'htm' || l === 'xhtml') return isHtmlPreviewableBaseline(text) ? 'html' : null;
  if (l === null) return isHtmlDocumentBaseline(text) ? 'html' : null;
  if (l === 'mermaid') return text.trim() !== '' && text.length <= MERMAID_PREVIEW_MAX ? 'mermaid' : null;
  return null;
}

function codeBlock(written: string | null, text: string): CodeBlock {
  const l = written?.toLowerCase() ?? null;
  let lang = written;
  if (l === 'svg') lang = 'svg';
  else if ((l === null || l === 'xml' || l === 'html' || l === 'htm') && isSvgDocumentBaseline(text))
    lang = 'svg';
  else if (l === null && isHtmlDocumentBaseline(text)) lang = 'html';
  const preview = codePreviewBaseline(lang, text);
  return preview ? { type: 'code', lang, text, preview } : { type: 'code', lang, text };
}

const SVG_START = /^\s*(?:<\?xml\b|<svg[\s>/]|<svg$)/;

function svgBlockAt(lines: string[], start: number): number | null {
  if (!SVG_START.test(lines[start] as string)) return null;
  let open = 0;
  let seen = false;
  let size = 0;
  for (let i = start; i < lines.length; i++) {
    const line = lines[i] as string;
    size += line.length + 1;
    if (size > SVG_IMAGE_MAX) return null;
    for (const m of line.matchAll(/<svg\b[^>]*\/>|<svg[\s>/]|<svg$|<\/svg\s*>/g)) {
      if (m[0].startsWith('</')) open--;
      else if (!m[0].endsWith('/>')) {
        open++;
        seen = true;
      }
    }
    if (seen && open <= 0) {
      return line.trimEnd().endsWith('</svg>') && isSvgDocumentBaseline(lines.slice(start, i + 1).join('\n'))
        ? i + 1
        : null;
    }
  }
  return null;
}

const HTML_DOCTYPE_START = /^\s*(?:<!--.*?-->\s*)*<!doctype\s+html\b/i;
const HTML_TAG_START = /^\s*(?:<!--.*?-->\s*)*<html(?:[\s>]|$)/i;
const HTML_END = /<\/html\s*>\s*$/i;

function htmlBlockAt(lines: string[], start: number): number | null {
  const first = lines[start] as string;
  const doctype = HTML_DOCTYPE_START.test(first);
  if (!doctype && !HTML_TAG_START.test(first)) return null;
  let size = 0;
  for (let i = start; i < lines.length; i++) {
    const line = lines[i] as string;
    size += line.length + 1;
    if (size > HTML_PREVIEW_MAX + 1) return null;
    if (HTML_END.test(line)) return i + 1;
  }
  return doctype ? lines.length : null;
}

const DELIM_CELL = /^:?-+:?$/;

function splitRow(line: string): string[] | null {
  const src = line.trim();
  const cells: string[] = [];
  let cell = '';
  let pipes = 0;
  let i = 0;
  while (i < src.length) {
    const c = src[i] as string;
    if (c === '\\' && src[i + 1] === '|') {
      cell += '|';
      i += 2;
      continue;
    }
    if (c === '`') {
      const run = (/^`+/.exec(src.slice(i)) as RegExpExecArray)[0];
      const end = src.indexOf(run, i + run.length);
      if (end > 0) {
        cell += src.slice(i, end + run.length).replace(/\\\|/g, '|');
        i = end + run.length;
        continue;
      }
      cell += run;
      i += run.length;
      continue;
    }
    if (c === '|') {
      pipes++;
      cells.push(cell);
      cell = '';
      i++;
      continue;
    }
    cell += c;
    i++;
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

function tableAt(lines: string[], start: number): [TableBlock, number] | null {
  if (start + 1 >= lines.length) return null;
  const headLine = lines[start] as string;
  const delimLine = lines[start + 1] as string;
  if (!delimLine.includes('|') && !headLine.includes('|')) return null;
  const header = splitRow(headLine);
  const delim = splitRow(delimLine);
  if (!header || !delim || header.length === 0 || delim.length !== header.length) return null;
  if (!delim.every((c) => DELIM_CELL.test(c.replace(/\s+/g, '')))) return null;
  const width = header.length;
  const rows: Inline[][][] = [];
  let i = start + 2;
  while (i < lines.length) {
    const line = lines[i] as string;
    if (blank(line) || FENCE.test(line) || HEADING.test(line) || QUOTE.test(line)) break;
    const cells = splitRow(line);
    if (!cells) break;
    const row: Inline[][] = [];
    for (let c = 0; c < width; c++) row.push(parseInlineBaseline(cells[c] ?? ''));
    rows.push(row);
    i++;
  }
  return [
    {
      type: 'table',
      align: delim.map((c) => alignOf(c.replace(/\s+/g, ''))),
      header: header.map((c) => parseInlineBaseline(c)),
      rows,
    },
    i,
  ];
}

function parseList(lines: string[], start: number): [ListBlock, number] {
  const first = itemLine(lines[start] as string) as ItemLine;
  const list: ListBlock = { type: 'list', ordered: first.ordered, start: first.n, items: [] };
  const checked: (boolean | null)[] = [];
  let i = start;
  while (i < lines.length) {
    const item = itemLine(lines[i] as string);
    if (!item || item.indent < first.indent || item.ordered !== first.ordered) break;
    if (item.indent > first.indent) break;
    const task = TASK.exec(item.text);
    checked.push(task ? task[1] !== ' ' : null);
    const text: string[] = [task ? (task[2] ?? '') : item.text];
    const nested: string[] = [];
    i++;
    while (i < lines.length) {
      const line = lines[i] as string;
      if (blank(line)) {
        let afterIndex = i + 1;
        while (afterIndex < lines.length && blank(lines[afterIndex] as string)) afterIndex++;
        const after = lines[afterIndex];
        const next = after === undefined ? null : itemLine(after);
        const indented = after !== undefined && leadingSpaces(after) > first.indent;
        if ((next && next.indent >= first.indent) || indented) {
          i = afterIndex;
          continue;
        }
        break;
      }
      const sub = itemLine(line);
      if (sub && sub.indent <= first.indent) break;
      if (sub || nested.length > 0) nested.push(line);
      else if (leadingSpaces(line) > first.indent) text.push(line.trim());
      else break;
      i++;
    }
    const blocks: Block[] = [{ type: 'paragraph', children: parseInlineBaseline(text.join('\n')) }];
    if (nested.length) {
      const indent = Math.min(...nested.filter((l) => !blank(l)).map(leadingSpaces));
      blocks.push(...parseBlocks(nested.map((l) => l.slice(Math.min(indent, leadingSpaces(l))))));
    }
    list.items.push(blocks);
  }
  if (checked.some((c) => c !== null)) list.checked = checked;
  return [list, i];
}

function leadingSpaces(line: string): number {
  return (/^ */.exec(line) as RegExpExecArray)[0].length;
}

const SAFE_HREF = /^(https?:\/\/|mailto:)/i;
const BARE_URL = /^https?:\/\/[^\s<>"'`]+/i;
const MENTION = /^@\p{Lu}[\p{Ll}\p{M}]+/u;
const WORD = /[\p{L}\p{N}]/u;

export function parseInlineBaseline(text: string): Inline[] {
  return inline(text, 0);
}

function inline(src: string, depth: number): Inline[] {
  const out: Inline[] = [];
  let labels: Map<number, number> | undefined;
  let buf = '';
  const flush = () => {
    if (buf) out.push({ type: 'text', text: smartQuotesBaseline(buf) });
    buf = '';
  };
  let i = 0;
  while (i < src.length) {
    const c = src[i] as string;
    const prev = i > 0 ? (src[i - 1] as string) : '';
    if (c === '\\' && i + 1 < src.length && /[\\`*_~[\]()#>+\-.!@]/.test(src[i + 1] as string)) {
      buf += src[i + 1];
      i += 2;
      continue;
    }
    if (c === '\n') {
      flush();
      out.push({ type: 'break' });
      i++;
      continue;
    }
    if (c === '`') {
      const run = (/^`+/.exec(src.slice(i)) as RegExpExecArray)[0];
      const end = src.indexOf(run, i + run.length);
      if (end > i + run.length - 1 && !src.slice(i + run.length, end).includes('\n')) {
        const body = src.slice(i + run.length, end);
        flush();
        out.push({
          type: 'code',
          text: body.length > 2 && body.startsWith(' ') && body.endsWith(' ') ? body.slice(1, -1) : body,
        });
        i = end + run.length;
        continue;
      }
      buf += run;
      i += run.length;
      continue;
    }
    if (c === '!' && src[i + 1] === '[') {
      labels ??= linkLabelEnds(src);
      const image = imageAt(src, i, labels.get(i + 1));
      if (image) {
        flush();
        out.push({ type: 'image', alt: image.alt, src: image.src });
        i = image.end;
        continue;
      }
    }
    if (c === '[' && depth < 3) {
      labels ??= linkLabelEnds(src);
      const link = linkAt(src, i, labels.get(i));
      if (link) {
        flush();
        out.push({ type: 'link', href: link.href, children: inline(link.label, depth + 1) });
        i = link.end;
        continue;
      }
    }
    if ((c === 'h' || c === 'H') && !WORD.test(prev)) {
      const m = BARE_URL.exec(src.slice(i));
      if (m) {
        const url = trimUrl(m[0]);
        flush();
        out.push({ type: 'link', href: url, children: [{ type: 'text', text: url }] });
        i += url.length;
        continue;
      }
    }
    if (c === '@' && !WORD.test(prev)) {
      const m = MENTION.exec(src.slice(i));
      if (m) {
        flush();
        out.push({ type: 'mention', text: m[0] });
        i += m[0].length;
        continue;
      }
    }
    if ((c === '*' || c === '_' || c === '~') && depth < 6) {
      const span = emphasisAt(src, i);
      if (span) {
        flush();
        out.push({ type: span.type, children: inline(span.body, depth + 1) } as Inline);
        i = span.end;
        continue;
      }
    }
    buf += c;
    i++;
  }
  flush();
  return out;
}

function linkLabelEnds(src: string): Map<number, number> {
  const ends = new Map<number, number>();
  const opens: number[] = [];
  for (let j = 0; j < src.length; j++) {
    const ch = src[j];
    if (ch === '\n') opens.length = 0;
    else if (ch === '[') opens.push(j);
    else if (ch === ']') {
      const open = opens.pop();
      if (open !== undefined && src[j + 1] === '(') ends.set(open, j);
    }
  }
  return ends;
}

function linkAt(
  src: string,
  i: number,
  j: number | undefined,
): { label: string; href: string; end: number } | null {
  if (j === undefined) return null;
  const close = destinationEnd(src, j + 2);
  if (close === null) return null;
  const href =
    src
      .slice(j + 2, close)
      .trim()
      .split(/\s+/)[0] ?? '';
  const label = src.slice(i + 1, j);
  if (!label || !SAFE_HREF.test(href)) return null;
  return { label, href, end: close + 1 };
}

function imageAt(
  src: string,
  i: number,
  j: number | undefined,
): { alt: string; src: string; end: number } | null {
  if (j === undefined) return null;
  const close = destinationEnd(src, j + 2);
  if (close === null) return null;
  const k = close + 1;
  const dest = src.slice(j + 2, close).trim();
  const angle = dest.startsWith('<') ? dest.indexOf('>') : -1;
  const url = angle > 0 ? dest.slice(1, angle) : (dest.split(/\s+/)[0] ?? '');
  if (!isSafeImageSrc(url)) return null;
  const alt = src
    .slice(i + 2, j)
    .replace(/\\([\\`*_~[\]()#>+\-.!@])/g, '$1')
    .trim();
  return { alt, src: url, end: k };
}

function destinationEnd(src: string, from: number): number | null {
  let parens = 1;
  for (let k = from; k < src.length; k++) {
    const ch = src[k];
    if (ch === '\n') return null;
    if (ch === '(') parens++;
    else if (ch === ')' && --parens === 0) return k;
  }
  return null;
}

function trimUrl(url: string): string {
  let end = url.length;
  let extraClosing: number | undefined;
  while (end > 0) {
    const last = url[end - 1] as string;
    if (/[.,;:!?'"’”]/.test(last)) end--;
    else if (last === ')') {
      if (extraClosing === undefined) {
        extraClosing = 0;
        for (let i = 0; i < end; i++) {
          if (url[i] === ')') extraClosing++;
          else if (url[i] === '(') extraClosing--;
        }
      }
      if (extraClosing <= 0) break;
      extraClosing--;
      end--;
    } else break;
  }
  return url.slice(0, end);
}

function emphasisAt(
  src: string,
  i: number,
): { type: 'strong' | 'em' | 'strike'; body: string; end: number } | null {
  const c = src[i] as string;
  const double = src[i + 1] === c;
  if (c === '~' && !double) return null;
  const delim = double ? c + c : c;
  const type = c === '~' ? 'strike' : double ? 'strong' : 'em';
  const prev = i > 0 ? (src[i - 1] as string) : '';
  if (c === '_' && WORD.test(prev)) return null;
  const open = i + delim.length;
  if (open >= src.length || /\s/.test(src[open] as string)) return null;
  let j = open;
  while (j < src.length) {
    let k = src.indexOf(delim, j);
    if (k < 0) return null;
    if (double) while (src[k + 2] === c) k++;
    const body = src.slice(open, k);
    const after = src[k + delim.length] ?? '';
    const closes =
      k > open &&
      !/\s/.test(src[k - 1] as string) &&
      (double || (src[k - 1] !== c && src[k + 1] !== c)) &&
      !(c === '_' && WORD.test(after)) &&
      !body.includes('\n\n');
    if (closes && balancedCode(body)) return { type, body, end: k + delim.length };
    j = k + 1;
  }
  return null;
}

function balancedCode(body: string): boolean {
  return (body.match(/`/g)?.length ?? 0) % 2 === 0;
}

export function smartQuotesBaseline(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (c !== "'" && c !== '"') {
      out += c;
      continue;
    }
    const prev = i > 0 ? (text[i - 1] as string) : '';
    const opening = prev === '' || /[\s([{“‘—–-]/.test(prev);
    if (c === '"') out += opening ? '“' : '”';
    else out += opening && !/\d/.test(text[i + 1] ?? '') ? '‘' : '’';
  }
  return out;
}

function blockTextBaseline(block: Block, prefix = ''): string {
  switch (block.type) {
    case 'paragraph':
    case 'heading':
      return inlineText(block.children);
    case 'code':
      if (block.preview === 'svg' || (block.lang === 'svg' && svgImageSrcBaseline(block.text) !== null))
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
      return block.children.map((b) => blockTextBaseline(b)).join('\n');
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
                ? `${prefix}${block.ordered ? `${block.start + n}.` : '•'} ${box}${blockTextBaseline(b)}`
                : blockTextBaseline(b, `${prefix}  `),
            )
            .join('\n');
        })
        .join('\n');
  }
}

export function plainMessageTextBaseline(text: string): string {
  return parseMessageBaseline(text)
    .map((b) => blockTextBaseline(b))
    .filter((t) => t !== '')
    .join('\n');
}

/* Original fold.ts ------------------------------------------------------------------------------ */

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

interface Parsed {
  lines: string[];
  spans: BlockSpan[];
  all: string;
  starts: number[];
}

function parsed(text: string): Parsed {
  const { lines, spans } = messageBlockSpansBaseline(text);
  const starts: number[] = [];
  let at = 0;
  for (const line of lines) {
    starts.push(at);
    at += line.length + 1;
  }
  return { lines, spans, all: lines.join('\n'), starts };
}

function endBefore(p: Parsed, k: number): number {
  return (p.starts[k] ?? p.all.length + 1) - 1;
}

function isVisual(span: BlockSpan): boolean {
  return span.type === 'code' && span.preview !== undefined;
}

function spanChars(p: Parsed, span: BlockSpan): number {
  return endBefore(p, span.to) - (p.starts[span.from] as number);
}

function leadEnd(p: Parsed): number | null {
  const { lines, spans, all, starts } = p;
  let k = 0;
  let end = -1;
  while (spans[k]?.type === 'heading') {
    end = endBefore(p, (spans[k] as { to: number }).to);
    k++;
  }
  const first = spans[k];
  if (!first) return null;
  if (first.type === 'paragraph') {
    const from = starts[first.from] as number;
    const to = endBefore(p, first.to);
    const paragraph = all.slice(from, to);
    const cut = paragraph.trim().length > LEAD_LONG ? sentenceCut(paragraph) : null;
    end = cut === null ? to : from + cut;
  } else if (first.type === 'list') {
    const indent = listItemIndent(lines[first.from] as string) as number;
    const items: number[] = [];
    for (let i = first.from; i < first.to; i++) {
      if (listItemIndent(lines[i] as string) === indent) items.push(i);
    }
    items.push(first.to);
    let taken = -1;
    for (let n = 0; n < items.length - 1; n++) {
      const [s, e] = [items[n] as number, items[n + 1] as number];
      if (lines.slice(s, e).some(isFenceLine)) break;
      if (n > 0 && endBefore(p, e) - (starts[first.from] as number) > LEAD_TARGET) break;
      taken = e;
    }
    if (taken < 0) return null;
    end = endBefore(p, taken);
  } else {
    return null;
  }
  return end;
}

export function leadOfBaseline(text: string): string {
  const p = parsed(text);
  const end = leadEnd(p);
  return (end === null ? p.all : p.all.slice(0, end)).trim();
}

export function foldLeadBaseline(text: string): string | null {
  const p = parsed(text);
  const { spans } = p;
  const whole = p.all.trim();
  if (!whole || spans.length === 0) return null;
  if (spans.every((s) => s.type === 'code')) return null;
  const visuals = spans.filter(isVisual);
  if (!visuals.length) {
    const shaped = spans.some((s) => s.type === 'heading' || s.type === 'table');
    if (whole.length <= FOLD_TEXT_MIN && !shaped) return null;
    const lead = leadOfBaseline(text);
    if (!lead || whole.length - lead.length < FOLD_HIDDEN_MIN || lead.length > whole.length * LEAD_SHARE_MAX)
      return null;
    return lead;
  }
  const drawn = visuals.reduce((n, s) => n + spanChars(p, s), 0);
  const words = whole.length - drawn;
  if (words <= FOLD_TEXT_MIN) return null;
  const own = leadEnd(p);
  const drawnTo = endBefore(p, (visuals[visuals.length - 1] as BlockSpan).to);
  const opening = spans.find((s) => s.type !== 'heading');
  const opensWithDrawing = opening !== undefined && isVisual(opening);
  const end = own !== null ? Math.max(own, drawnTo) : opensWithDrawing ? drawnTo : null;
  if (end === null) return null;
  const lead = p.all.slice(0, end).trim();
  const leadWords = lead.length - drawn;
  if (whole.length - lead.length < FOLD_HIDDEN_MIN || leadWords > words * LEAD_SHARE_MAX) return null;
  return lead;
}

function sentenceCut(paragraph: string): number | null {
  const guarded: [number, number][] = [];
  for (const pattern of PROTECTED) {
    for (const m of paragraph.matchAll(pattern)) {
      const end = m.index + m[0].length;
      guarded.push([end - (m.groups?.run ?? m[0]).length, end]);
    }
  }
  const inside = (c: number) => guarded.some(([s, e]) => s < c && c < e);
  const last = paragraph.trimEnd().length;
  const ends: number[] = [];
  for (const m of paragraph.matchAll(/[.!?…][)"'”’»\]*_~]*(?=\s)|\n/g)) {
    const c = m[0] === '\n' ? m.index : m.index + m[0].length;
    if (c < CUT_MIN || c >= last || inside(c)) continue;
    if (m[0] !== '\n') {
      if (ABBREVIATION.test(paragraph.slice(0, c))) continue;
      const next = /\S/u.exec(paragraph.slice(c));
      if (next && /\p{Ll}/u.test(next[0])) continue;
    }
    ends.push(c);
  }
  const near = ends.filter((c) => c <= CUT_NEAR);
  if (near.length) return near[near.length - 1] as number;
  return ends.find((c) => c <= CUT_MAX) ?? null;
}

/* Original emoji.ts ----------------------------------------------------------------------------- */

const BMP_PICTURE =
  '\\u231A\\u231B\\u23E9-\\u23EC\\u23F0\\u23F3\\u25FD\\u25FE\\u2614\\u2615\\u2648-\\u2653\\u267F\\u2693\\u26A1' +
  '\\u26AA\\u26AB\\u26BD\\u26BE\\u26C4\\u26C5\\u26CE\\u26D4\\u26EA\\u26F2\\u26F3\\u26F5\\u26FA\\u26FD\\u2705' +
  '\\u270A\\u270B\\u2728\\u274C\\u274E\\u2753-\\u2755\\u2757\\u2795-\\u2797\\u27B0\\u27BF\\u2B1B\\u2B1C\\u2B50\\u2B55';
const BMP_TEXT =
  '\\u00A9\\u00AE\\u203C\\u2049\\u2122\\u2139\\u2194-\\u2199\\u21A9\\u21AA\\u2300-\\u23FF\\u24C2\\u25AA-\\u25FE' +
  '\\u2600-\\u27BF\\u2934\\u2935\\u2B05-\\u2B55\\u3030\\u303D\\u3297\\u3299';
const PICTURE = `(?:[\\u{1F000}-\\u{1FAFF}]|[${BMP_PICTURE}]|[${BMP_TEXT}]\\uFE0F)\\uFE0F?[\\u{1F3FB}-\\u{1F3FF}]?(?:[\\u{E0020}-\\u{E007E}]+\\u{E007F})?`;
const EMOJI_SEQUENCE = `(?:[\\u{1F1E6}-\\u{1F1FF}]{2}|[#*0-9]\\uFE0F?\\u20E3|${PICTURE}(?:\\u200D${PICTURE})*)`;

export function splitEmojiBaseline(text: string): EmojiPart[] {
  const parts: EmojiPart[] = [];
  let at = 0;
  for (const match of text.matchAll(new RegExp(EMOJI_SEQUENCE, 'gu'))) {
    const start = match.index ?? 0;
    if (start > at) parts.push({ text: text.slice(at, start), emoji: false });
    parts.push({ text: match[0], emoji: true });
    at = start + match[0].length;
  }
  if (at < text.length) parts.push({ text: text.slice(at), emoji: false });
  return parts;
}

export function emojiOnlyCountBaseline(text: string, max = LARGE_EMOJI_MAX): number {
  let count = 0;
  for (const part of splitEmojiBaseline(text.trim())) {
    if (!part.emoji) {
      if (part.text.trim()) return 0;
      continue;
    }
    count += 1;
    if (count > max) return 0;
  }
  return count;
}
