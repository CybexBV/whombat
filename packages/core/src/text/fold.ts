/**
 * Folding a long reply in chat (Whombat reply-fold.md): the apps show its lead and “Show more” under it, and open the
 * whole text in place. Nothing is cut from the message; this only says how much of it shows first. The lead is always
 * the text's own beginning, cut at a block's edge or a sentence's end, never inside code, a link or a bold run, so the
 * renderer draws it exactly as it draws that part of the whole. Pure; web and phone share it.
 */
import { type BlockSpan, isFenceLine, listItemIndent, messageBlockSpans } from './markdown.js';

/** A reply longer than this folds, in characters. */
export const FOLD_TEXT_MIN = 600;
/** A first paragraph longer than this is cut at a sentence's end. */
export const LEAD_LONG = 400;
/** Where that cut aims: the last sentence end before about here. */
export const LEAD_TARGET = 300;
/** A reply folds only when at least this much of it is hidden, in characters. */
export const FOLD_HIDDEN_MIN = 150;

const CUT_MIN = 120;
const CUT_NEAR = LEAD_TARGET + 60;
const CUT_MAX = 500;
/** The lead shows at most this share of the whole, or folding would hide too little to help. */
const LEAD_SHARE_MAX = 0.75;

/** Abbreviations whose period is not a sentence's end (English and Dutch). */
const ABBREVIATION =
  /(?:^|[\s(])(?:e\.g|i\.e|etc|vs|incl|approx|ca|bijv|o\.a|d\.w\.z|m\.a\.w|nr|zgn|ong)\.$/i;

/**
 * Inline runs a cut must not split: code, links and images, bold, strike, emphasis, bare links. Each run is the end of
 * its match (`run` when a character before it is matched too); no lookbehind, which older phone engines lack.
 */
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

/** A message's lines, its top-level blocks and where each line starts in the text the lines make. */
interface Parsed {
  lines: string[];
  spans: BlockSpan[];
  all: string;
  starts: number[];
}

function parsed(text: string): Parsed {
  const { lines, spans } = messageBlockSpans(text);
  const starts: number[] = new Array(lines.length);
  for (let i = 0, at = 0; i < lines.length; i++) {
    starts[i] = at;
    at += (lines[i] as string).length + 1;
  }
  return { lines, spans, all: lines.join('\n'), starts };
}

/** The offset just past line `k - 1`, its newline left out. */
function endBefore(p: Parsed, k: number): number {
  return (p.starts[k] ?? p.all.length + 1) - 1;
}

/** A code block a client draws (a page, a drawing, a diagram): a chart or a mockup the reply is about. */
function isVisual(span: BlockSpan): boolean {
  return span.type === 'code' && span.preview !== undefined;
}

/** How many characters a block's lines take. */
function spanChars(p: Parsed, span: BlockSpan): number {
  return endBefore(p, span.to) - (p.starts[span.from] as number);
}

/** A paragraph that only leads into the block after it: it ends with a colon, bold or not. */
const INTRODUCES = /:[*_]*\s*$/;

/**
 * Where the lead ends (an offset in `p.all`), or null when the text has no shorter lead: it starts with a table, code
 * or a quote, or is one short block.
 */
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
    // “Here is what changed:” says nothing without what it introduces, so that shows too.
    const next = spans[k + 1];
    if (cut === null && next && next.type !== 'heading' && INTRODUCES.test(paragraph))
      end = endBefore(p, next.to);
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
      // Never cut inside a code block, and a lead never ends in one.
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

/**
 * The lead of a message's text: its first paragraph (up to the first blank line, heading, list, table or code), with
 * any headings above it, or the first items of a list it starts with. A first paragraph that ends with a colon takes the
 * whole block it introduces along; a first paragraph longer than `LEAD_LONG` is cut
 * at a sentence's end near `LEAD_TARGET`. The whole text (trimmed) when it has no shorter lead: it starts with a table,
 * code or a quote, or is one short block.
 */
export function leadOf(text: string): string {
  const p = parsed(text);
  const end = leadEnd(p);
  return (end === null ? p.all : p.all.slice(0, end)).trim();
}

/**
 * The lead to show folded under “Show more”, or null when the text shows whole: it is short (at most `FOLD_TEXT_MIN`
 * characters) and has no table or heading, it is only code, it has no shorter lead, or the lead would hide too little
 * (less than `FOLD_HIDDEN_MIN` characters, or the lead is most of it).
 *
 * A chart or a mockup (a previewable `html`, `svg` or `mermaid` block) is what such a reply is about, sent with a
 * caption: the reply folds only when its words outside the drawings are long on their own, and then the lead runs at
 * least to the end of the last drawing, so every one of them shows.
 */
export function foldLead(text: string): string | null {
  const p = parsed(text);
  const { spans } = p;
  const whole = p.all.trim();
  if (!whole || spans.length === 0) return null;
  if (spans.every((s) => s.type === 'code')) return null;
  const visuals = spans.filter(isVisual);
  if (!visuals.length) {
    const shaped = spans.some((s) => s.type === 'heading' || s.type === 'table');
    if (whole.length <= FOLD_TEXT_MIN && !shaped) return null;
    const end = leadEnd(p);
    const lead = (end === null ? p.all : p.all.slice(0, end)).trim();
    if (!lead || whole.length - lead.length < FOLD_HIDDEN_MIN || lead.length > whole.length * LEAD_SHARE_MAX)
      return null;
    return lead;
  }
  const drawn = visuals.reduce((n, s) => n + spanChars(p, s), 0);
  const words = whole.length - drawn;
  if (words <= FOLD_TEXT_MIN) return null;
  const own = leadEnd(p);
  const drawnTo = endBefore(p, (visuals[visuals.length - 1] as BlockSpan).to);
  // A reply that opens with a drawing shows it first: the lead is the text up to the last one.
  const opening = spans.find((s) => s.type !== 'heading');
  const opensWithDrawing = opening !== undefined && isVisual(opening);
  const end = own !== null ? Math.max(own, drawnTo) : opensWithDrawing ? drawnTo : null;
  if (end === null) return null;
  const lead = p.all.slice(0, end).trim();
  const leadWords = lead.length - drawn;
  if (whole.length - lead.length < FOLD_HIDDEN_MIN || leadWords > words * LEAD_SHARE_MAX) return null;
  return lead;
}

const SENTENCE_END = /[.!?…][)"'”’»\]*_~]*(?=\s)|\n/g;

/**
 * Where to cut a long paragraph: just after the last sentence end (or line break) between `CUT_MIN` and `CUT_NEAR`
 * characters, else the first one up to `CUT_MAX`; null when there is none. Never inside a protected inline run, never
 * after an abbreviation or before a lower-case word (a period that doesn't end a sentence).
 */
function sentenceCut(paragraph: string): number | null {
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
  SENTENCE_END.lastIndex = 0;
  for (let m = SENTENCE_END.exec(paragraph); m !== null; m = SENTENCE_END.exec(paragraph)) {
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
