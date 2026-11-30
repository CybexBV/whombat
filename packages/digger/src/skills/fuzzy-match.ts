/**
 * Fuzzy find-and-replace matching for `skill_manage(action='patch')`, mirroring Hermes's ordered strategy chain:
 * exact -> line-trimmed -> whitespace-normalized -> indentation-flexible -> escape-normalized ->
 * trimmed-boundary -> unicode-normalized -> block-anchor similarity.
 */

export type MatchSpan = readonly [start: number, end: number];

export type FuzzyMatchStrategy =
  | 'exact'
  | 'line_trimmed'
  | 'whitespace_normalized'
  | 'indentation_flexible'
  | 'escape_normalized'
  | 'trimmed_boundary'
  | 'unicode_normalized'
  | 'block_anchor';

export interface FuzzyReplaceResult {
  content: string;
  matchCount: number;
  strategy: FuzzyMatchStrategy | null;
  error: string | null;
  correctionNotes: string[];
}

export const IDENTICAL_STRINGS_ERROR =
  'No edit was applied because old_string and new_string are identical. ' +
  'Provide the existing text to replace in old_string and the changed replacement text in new_string.';

const UNICODE_MAP: Readonly<Record<string, string>> = {
  '\u201c': '"',
  '\u201d': '"',
  '\u2018': "'",
  '\u2019': "'",
  '\u2014': '--',
  '\u2013': '-',
  '\u2026': '...',
  '\u00a0': ' ',
  '\u2212': '-',
  '\u2000': ' ',
  '\u2001': ' ',
  '\u2002': ' ',
  '\u2003': ' ',
  '\u2004': ' ',
  '\u2005': ' ',
  '\u2006': ' ',
  '\u2007': ' ',
  '\u2008': ' ',
  '\u2009': ' ',
  '\u200a': ' ',
  '\u202f': ' ',
  '\u205f': ' ',
  '\u3000': ' ',
};

function unicodeNormalize(text: string): string {
  let out = '';
  for (const ch of text) {
    out += UNICODE_MAP[ch] ?? ch;
  }
  return out;
}

function lineOffsets(lines: readonly string[]): number[] {
  const offsets: number[] = new Array(lines.length + 1);
  let pos = 0;
  for (let i = 0; i < lines.length; i += 1) {
    offsets[i] = pos;
    pos += (lines[i] as string).length + 1;
  }
  offsets[lines.length] = pos;
  return offsets;
}

function spanForLines(
  offsets: readonly number[],
  startLine: number,
  endLine: number,
  contentLength: number,
): MatchSpan {
  const start = offsets[startLine] ?? 0;
  const rawEnd = (offsets[endLine] ?? contentLength + 1) - 1;
  return [start, Math.min(contentLength, Math.max(start, rawEnd))];
}

function matchTransformedLines(
  content: string,
  pattern: string,
  transform: (lines: readonly string[]) => string[],
): MatchSpan[] {
  const contentLines = content.split('\n');
  const patternNorm = transform(pattern.split('\n'));
  const n = patternNorm.length;
  if (n === 0 || n > contentLines.length) return [];
  const offsets = lineOffsets(contentLines);
  const matches: MatchSpan[] = [];

  for (let i = 0; i <= contentLines.length - n; i += 1) {
    const windowNorm = transform(contentLines.slice(i, i + n));
    let equal = true;
    for (let j = 0; j < n; j += 1) {
      if (windowNorm[j] !== patternNorm[j]) {
        equal = false;
        break;
      }
    }
    if (equal) matches.push(spanForLines(offsets, i, i + n, content.length));
  }
  return matches;
}

function stripBoundary(lines: readonly string[]): string[] {
  if (lines.length === 0) return [];
  const copy = [...lines];
  copy[0] = (copy[0] as string).trim();
  if (copy.length > 1) {
    copy[copy.length - 1] = (copy[copy.length - 1] as string).trim();
  }
  return copy;
}

function strategyExact(content: string, pattern: string): MatchSpan[] {
  if (!pattern) return [];
  const spans: MatchSpan[] = [];
  let cursor = 0;
  while (cursor <= content.length) {
    const idx = content.indexOf(pattern, cursor);
    if (idx === -1) break;
    spans.push([idx, idx + pattern.length]);
    cursor = idx + pattern.length;
  }
  return spans;
}

function strategyLineTrimmed(content: string, pattern: string): MatchSpan[] {
  return matchTransformedLines(content, pattern, (lines) => lines.map((l) => l.trim()));
}

function mapWhitespaceNormalizedPositions(
  original: string,
  normalized: string,
  normalizedMatches: readonly MatchSpan[],
): MatchSpan[] {
  const origToNorm: number[] = [];
  let origIdx = 0;
  let normIdx = 0;

  while (origIdx < original.length && normIdx < normalized.length) {
    const origCh = original[origIdx] as string;
    const normCh = normalized[normIdx] as string;
    if (origCh === normCh) {
      origToNorm.push(normIdx);
      origIdx += 1;
      normIdx += 1;
    } else if ((origCh === ' ' || origCh === '\t') && normCh === ' ') {
      origToNorm.push(normIdx);
      origIdx += 1;
      const nextOrig = original[origIdx];
      if (origIdx < original.length && nextOrig !== ' ' && nextOrig !== '\t') {
        normIdx += 1;
      }
    } else {
      origToNorm.push(normIdx);
      origIdx += 1;
    }
  }
  while (origToNorm.length < original.length) {
    origToNorm.push(normalized.length);
  }

  const normToOrigStart = new Map<number, number>();
  const normToOrigEnd = new Map<number, number>();
  for (let i = 0; i < origToNorm.length; i += 1) {
    const np = origToNorm[i] as number;
    if (!normToOrigStart.has(np)) normToOrigStart.set(np, i);
    normToOrigEnd.set(np, i);
  }

  const out: MatchSpan[] = [];
  for (const [normStart, normEnd] of normalizedMatches) {
    let origStart = normToOrigStart.get(normStart);
    if (origStart === undefined) {
      origStart = origToNorm.findIndex((n) => n >= normStart);
      if (origStart === -1) origStart = original.length;
    }
    const endIdx = normToOrigEnd.get(normEnd - 1);
    let origEnd = endIdx !== undefined ? endIdx + 1 : origStart + (normEnd - normStart);

    if (normEnd < normalized.length && normalized[normEnd - 1] === ' ') {
      while (origEnd < original.length && (original[origEnd] === ' ' || original[origEnd] === '\t')) {
        origEnd += 1;
      }
    }
    out.push([origStart, Math.min(origEnd, original.length)]);
  }
  return out;
}

function strategyWhitespaceNormalized(content: string, pattern: string): MatchSpan[] {
  const collapse = (s: string) => s.replace(/[ \t]+/g, ' ');
  const contentNorm = collapse(content);
  const patternNorm = collapse(pattern);
  const matches = strategyExact(contentNorm, patternNorm);
  if (matches.length === 0) return [];
  return mapWhitespaceNormalizedPositions(content, contentNorm, matches);
}

function strategyIndentationFlexible(content: string, pattern: string): MatchSpan[] {
  return matchTransformedLines(content, pattern, (lines) => lines.map((l) => l.trimStart()));
}

function strategyEscapeNormalized(content: string, pattern: string): MatchSpan[] {
  const unescaped = pattern.replaceAll('\\n', '\n').replaceAll('\\t', '\t').replaceAll('\\r', '\r');
  if (unescaped === pattern) return [];
  return strategyExact(content, unescaped);
}

function strategyTrimmedBoundary(content: string, pattern: string): MatchSpan[] {
  return matchTransformedLines(content, pattern, stripBoundary);
}

function buildOrigToNormMap(original: string): number[] {
  const map: number[] = [];
  let normPos = 0;
  for (let i = 0; i < original.length; i += 1) {
    map.push(normPos);
    const repl = UNICODE_MAP[original[i] as string];
    normPos += repl !== undefined ? repl.length : 1;
  }
  map.push(normPos);
  return map;
}

function mapUnicodeNormalizedSpans(
  origToNorm: readonly number[],
  normMatches: readonly MatchSpan[],
): MatchSpan[] {
  const normToOrigStart = new Map<number, number>();
  const origLen = origToNorm.length - 1;
  for (let i = 0; i < origLen; i += 1) {
    const np = origToNorm[i] as number;
    if (!normToOrigStart.has(np)) normToOrigStart.set(np, i);
  }
  const results: MatchSpan[] = [];
  for (const [normStart, normEnd] of normMatches) {
    const origStart = normToOrigStart.get(normStart);
    if (origStart === undefined) continue;
    let origEnd = origStart;
    while (origEnd < origLen && (origToNorm[origEnd] as number) < normEnd) {
      origEnd += 1;
    }
    results.push([origStart, origEnd]);
  }
  return results;
}

function strategyUnicodeNormalized(content: string, pattern: string): MatchSpan[] {
  const normPattern = unicodeNormalize(pattern);
  const normContent = unicodeNormalize(content);
  if (normContent === content && normPattern === pattern) return [];
  const normMatches =
    strategyExact(normContent, normPattern).length > 0
      ? strategyExact(normContent, normPattern)
      : strategyLineTrimmed(normContent, normPattern);
  if (normMatches.length === 0) return [];
  return mapUnicodeNormalizedSpans(buildOrigToNormMap(content), normMatches);
}

/** Bigram Dice similarity in `[0, 1]`, matching SequenceMatcher's middle-block comparison without quadratic DP. */
function similarityRatio(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length === 0 || b.length === 0) return 0;
  if (a.length < 2 || b.length < 2) return a === b ? 1 : 0;

  const bigramsA = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i += 1) {
    const bg = a.slice(i, i + 2);
    bigramsA.set(bg, (bigramsA.get(bg) ?? 0) + 1);
  }
  let shared = 0;
  for (let i = 0; i < b.length - 1; i += 1) {
    const bg = b.slice(i, i + 2);
    const count = bigramsA.get(bg) ?? 0;
    if (count > 0) {
      shared += 1;
      bigramsA.set(bg, count - 1);
    }
  }
  return (2 * shared) / (a.length - 1 + (b.length - 1));
}

function strategyBlockAnchor(content: string, pattern: string): MatchSpan[] {
  const patternLines = unicodeNormalize(pattern).split('\n');
  if (patternLines.length < 2) return [];
  const firstLine = (patternLines[0] as string).trim();
  const lastLine = (patternLines[patternLines.length - 1] as string).trim();
  const n = patternLines.length;

  const contentLines = content.split('\n');
  const normContentLines = unicodeNormalize(content).split('\n');
  if (n > normContentLines.length) return [];

  const candidates: number[] = [];
  for (let i = 0; i <= normContentLines.length - n; i += 1) {
    if (
      (normContentLines[i] as string).trim() === firstLine &&
      (normContentLines[i + n - 1] as string).trim() === lastLine
    ) {
      candidates.push(i);
    }
  }
  if (candidates.length === 0) return [];

  const threshold = candidates.length === 1 ? 0.5 : 0.7;
  const patternMiddle = patternLines.slice(1, -1).join('\n');
  const offsets = lineOffsets(contentLines);
  const matched: MatchSpan[] = [];

  for (const idx of candidates) {
    if (n === 2) {
      matched.push(spanForLines(offsets, idx, idx + n, content.length));
      continue;
    }
    const candidateMiddle = normContentLines.slice(idx + 1, idx + n - 1).join('\n');
    if (similarityRatio(patternMiddle, candidateMiddle) >= threshold) {
      matched.push(spanForLines(offsets, idx, idx + n, content.length));
    }
  }
  return matched;
}

const STRATEGIES: ReadonlyArray<
  readonly [name: FuzzyMatchStrategy, fn: (content: string, pattern: string) => MatchSpan[]]
> = [
  ['exact', strategyExact],
  ['line_trimmed', strategyLineTrimmed],
  ['whitespace_normalized', strategyWhitespaceNormalized],
  ['indentation_flexible', strategyIndentationFlexible],
  ['escape_normalized', strategyEscapeNormalized],
  ['trimmed_boundary', strategyTrimmedBoundary],
  ['unicode_normalized', strategyUnicodeNormalized],
  ['block_anchor', strategyBlockAnchor],
];

function dedupeNonOverlapping(spans: readonly MatchSpan[]): MatchSpan[] {
  const sorted = [...spans].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: MatchSpan[] = [];
  let lastEnd = -1;
  for (const span of sorted) {
    if (span[0] >= lastEnd) {
      out.push(span);
      lastEnd = span[1];
    }
  }
  return out;
}

function lineNumberAt(content: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index && i < content.length; i += 1) {
    if (content[i] === '\n') line += 1;
  }
  return line;
}

function closestLineHint(content: string, oldString: string): string {
  const firstNeedle =
    oldString
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.length > 0) ?? '';
  if (!firstNeedle) return '';
  const lines = content.split('\n');
  let bestLine = -1;
  let bestScore = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const score = similarityRatio(firstNeedle, (lines[i] as string).trim());
    if (score > bestScore) {
      bestScore = score;
      bestLine = i;
    }
  }
  if (bestLine === -1 || bestScore < 0.45) return '';
  const preview = (lines[bestLine] as string).trim().slice(0, 120);
  return ` Closest line (${bestLine + 1}): "${preview}"`;
}

/**
 * Applies Hermes's fuzzy find-and-replace chain to `content`.
 * When `replaceAll` is false, requires a unique match so edits never hit the wrong section.
 */
export function fuzzyFindAndReplace(
  content: string,
  oldString: string,
  newString: string,
  replaceAll = false,
): FuzzyReplaceResult {
  if (!oldString) {
    return {
      content,
      matchCount: 0,
      strategy: null,
      error: 'old_string cannot be empty.',
      correctionNotes: [],
    };
  }
  if (oldString === newString) {
    return {
      content,
      matchCount: 0,
      strategy: null,
      error: IDENTICAL_STRINGS_ERROR,
      correctionNotes: [],
    };
  }

  for (const [strategyName, finder] of STRATEGIES) {
    const rawMatches = finder(content, oldString);
    if (rawMatches.length === 0) continue;
    const matches = dedupeNonOverlapping(rawMatches);

    if (matches.length > 1 && !replaceAll) {
      const lineList = matches.map(([start]) => lineNumberAt(content, start)).join(', ');
      return {
        content,
        matchCount: matches.length,
        strategy: strategyName,
        error:
          `Found ${matches.length} matches for old_string (lines ${lineList}). ` +
          'Include more surrounding context to make the match unique, or pass replace_all: true.',
        correctionNotes: [],
      };
    }

    const targets = replaceAll ? matches : [matches[0] as MatchSpan];
    let updated = '';
    let lastEnd = 0;
    for (const [start, end] of targets) {
      updated += content.slice(lastEnd, start) + newString;
      lastEnd = end;
    }
    updated += content.slice(lastEnd);

    const correctionNotes =
      strategyName === 'exact'
        ? []
        : [
            `Matched using fuzzy strategy '${strategyName}' (${targets.length} replacement${targets.length > 1 ? 's' : ''}).`,
          ];

    return {
      content: updated,
      matchCount: targets.length,
      strategy: strategyName,
      error: null,
      correctionNotes,
    };
  }

  return {
    content,
    matchCount: 0,
    strategy: null,
    error: `Could not find old_string in file.${closestLineHint(content, oldString)}`,
    correctionNotes: [],
  };
}
