/**
 * Build-time pure-TS transform that wraps top-level exported Zod v4 schema declarations in
 * `/* @__PURE__ *\/ __wbLazy(() => (...))`.
 *
 * Used by both `scripts/package` (esbuild runtime bundle) and `apps/web` (Vite/Rolldown web build) so unused schemas
 * tree-shake cleanly and retained schemas defer V8 allocation until first use without adding boilerplate across
 * contract modules.
 */

const TARGET_FILE_RE =
  /[\\/](?:packages[\\/](?:core|protocol|home-api|control-contracts|release)|apps[\\/]server)[\\/]src[\\/].+\.(?:ts|tsx|mts|js|mjs)$/;
const EXCLUDED_FILE_RE =
  /(?:[\\/]lazy-zod\.ts$|\.(?:test|spec|int\.test|d)\.[a-z]+$|[\\/](?:test|tests|__tests__|testing)[\\/])/;

const ZOD_IMPORT_RE =
  /(?:^|\n)\s*import\s+(?!type\b)(?:\{[^}]*\bz\b[^}]*\}|\*\s+as\s+z\b)\s+from\s+['"]zod['"]/;

const ZOD_BUILDER_RE =
  /^z\.(?:object|strictObject|looseObject|union|discriminatedUnion|enum|array|record|string|number|boolean|literal|tuple|intersection|nullable|optional|unknown|any|custom|instanceof|bigint|date|int|iso|url|email|uuid|regex|coerce)\b/;

const ZOD_DERIVED_RE =
  /^[A-Z][A-Za-z0-9_]*\.(?:extend|omit|pick|partial|required|merge|refine|superRefine|transform|pipe|optional|nullable|nullish|default|catch|describe|brand|readonly|array|exclude|extract)\s*\(/;

const UNSAFE_EXPR_RE = /\bz\.lazy\s*\(|\.meta\s*\(|\bglobalRegistry\b|\btoJSONSchema\s*\(|\bawait\b/;

const REGEX_PREV_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'in',
  'of',
  'typeof',
  'void',
  'delete',
  'new',
  'else',
  'do',
  'yield',
  'await',
]);

/** Whether `filePath` is eligible for the build-time lazy-Zod schema transform. */
export function isLazyZodTarget(filePath: string): boolean {
  const clean = filePath.split('?')[0] ?? filePath;
  return TARGET_FILE_RE.test(clean) && !EXCLUDED_FILE_RE.test(clean);
}

function isIdentStart(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 36;
}

function isIdentPart(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return isIdentStart(ch) || (c >= 48 && c <= 57);
}

/** Skips whitespace and line/block comments starting at `pos`. */
function skipTrivia(src: string, pos: number): number {
  const n = src.length;
  let i = pos;
  while (i < n) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '/') {
      i += 2;
      while (i < n && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i = Math.min(n, i + 2);
      continue;
    }
    break;
  }
  return i;
}

function canPrecedeRegex(prevToken: string): boolean {
  if (!prevToken) return true;
  if (REGEX_PREV_KEYWORDS.has(prevToken)) return true;
  const last = prevToken[prevToken.length - 1] ?? '';
  return '=([{,:;!&|?~^+-*%<>'.includes(last);
}

interface ScanState {
  src: string;
  i: number;
  depth: number;
  /** Tracks nested brace counts inside template literal `${...}` interpolations. */
  templateBraces: number[];
  prevToken: string;
}

/** Advances past one token (string, template, regex, comment, identifier, or punctuation), updating `depth`. */
function stepToken(st: ScanState): string {
  const { src } = st;
  const n = src.length;
  const i = skipTrivia(src, st.i);
  st.i = i;
  if (i >= n) return '';

  const ch = src[i] as string;

  // String literal
  if (ch === "'" || ch === '"') {
    const quote = ch;
    let j = i + 1;
    while (j < n) {
      if (src[j] === '\\') {
        j += 2;
        continue;
      }
      if (src[j] === quote) {
        j++;
        break;
      }
      j++;
    }
    st.i = j;
    st.prevToken = quote;
    return quote;
  }

  // Template literal start
  if (ch === '`') {
    return scanTemplateSegment(st, i + 1);
  }

  // Closing brace of a template `${...}` interpolation resumes template scanning
  if (
    ch === '}' &&
    st.templateBraces.length > 0 &&
    st.depth === st.templateBraces[st.templateBraces.length - 1]
  ) {
    st.templateBraces.pop();
    st.depth--;
    return scanTemplateSegment(st, i + 1);
  }

  // RegExp literal vs division
  if (ch === '/' && canPrecedeRegex(st.prevToken)) {
    let j = i + 1;
    let inClass = false;
    while (j < n) {
      const c = src[j];
      if (c === '\\') {
        j += 2;
        continue;
      }
      if (c === '[') inClass = true;
      else if (c === ']') inClass = false;
      else if (c === '/' && !inClass) {
        j++;
        while (j < n && isIdentStart(src[j] as string)) j++;
        break;
      } else if (c === '\n') {
        break;
      }
      j++;
    }
    st.i = j;
    st.prevToken = '/re/';
    return '/re/';
  }

  if (isIdentStart(ch)) {
    let j = i + 1;
    while (j < n && isIdentPart(src[j] as string)) j++;
    const tok = src.slice(i, j);
    st.i = j;
    st.prevToken = tok;
    return tok;
  }

  if (ch === '(' || ch === '[' || ch === '{') st.depth++;
  else if (ch === ')' || ch === ']' || ch === '}') st.depth = Math.max(0, st.depth - 1);

  st.i = i + 1;
  st.prevToken = ch;
  return ch;
}

function scanTemplateSegment(st: ScanState, start: number): string {
  const { src } = st;
  const n = src.length;
  let j = start;
  while (j < n) {
    const c = src[j];
    if (c === '\\') {
      j += 2;
      continue;
    }
    if (c === '$' && src[j + 1] === '{') {
      st.depth++;
      st.templateBraces.push(st.depth);
      st.i = j + 2;
      st.prevToken = '${';
      return '${';
    }
    if (c === '`') {
      st.i = j + 1;
      st.prevToken = '`';
      return '`';
    }
    j++;
  }
  st.i = n;
  st.prevToken = '`';
  return '`';
}

/**
 * Rewrites eligible top-level `export const X = z.<builder>(...);` statements in `code` to
 * `export const X = /* @__PURE__ *\/ __wbLazy(() => (...));`.
 */
export function transformLazyZod(
  code: string,
  importSpec = '@whombat/core/lazy-zod',
): { code: string; count: number } {
  if (!ZOD_IMPORT_RE.test(code) || !code.includes('export const')) {
    return { code, count: 0 };
  }

  const edits: { start: number; end: number; replacement: string }[] = [];
  const st: ScanState = { src: code, i: 0, depth: 0, templateBraces: [], prevToken: '' };

  while (st.i < code.length) {
    const prevWasBoundary =
      st.prevToken === '' || st.prevToken === ';' || st.prevToken === '}' || st.depth === 0;
    const tokStart = skipTrivia(code, st.i);
    if (tokStart >= code.length) break;

    if (st.depth === 0 && prevWasBoundary && code.startsWith('export', tokStart)) {
      const afterExport = tokStart + 6;
      if (!isIdentPart(code[afterExport] ?? ' ')) {
        const constStart = skipTrivia(code, afterExport);
        if (code.startsWith('const', constStart) && !isIdentPart(code[constStart + 5] ?? ' ')) {
          const identStart = skipTrivia(code, constStart + 5);
          if (identStart < code.length && isIdentStart(code[identStart] as string)) {
            let identEnd = identStart + 1;
            while (identEnd < code.length && isIdentPart(code[identEnd] as string)) identEnd++;

            // Advance across optional TypeScript type annotation `: ...` until top-level `=`.
            const probe: ScanState = {
              src: code,
              i: identEnd,
              depth: 0,
              templateBraces: [],
              prevToken: code.slice(identStart, identEnd),
            };
            let angleDepth = 0;
            let eqPos = -1;
            const nextTok = stepToken(probe);
            if (nextTok === ':') {
              while (probe.i < code.length) {
                const tStart = skipTrivia(code, probe.i);
                const t = stepToken(probe);
                if (!t) break;
                if (probe.depth === 0) {
                  if (t === '<') angleDepth++;
                  else if (t === '>' && angleDepth > 0) angleDepth--;
                  else if (
                    t === '=' &&
                    angleDepth === 0 &&
                    code[tStart + 1] !== '>' &&
                    code[tStart + 1] !== '='
                  ) {
                    eqPos = tStart;
                    break;
                  } else if (t === ';') {
                    break;
                  }
                }
              }
            } else if (nextTok === '=' && code[probe.i] !== '=' && code[probe.i] !== '>') {
              eqPos = probe.i - 1;
            }

            if (eqPos >= 0) {
              const exprStart = skipTrivia(code, eqPos + 1);
              // Scan expression until top-level `;` (skip multi-declarator commas at depth 0).
              const exprScan: ScanState = {
                src: code,
                i: exprStart,
                depth: 0,
                templateBraces: [],
                prevToken: '=',
              };
              let exprEnd = -1;
              let multiDecl = false;
              while (exprScan.i < code.length) {
                const posBefore = skipTrivia(code, exprScan.i);
                const t = stepToken(exprScan);
                if (!t) break;
                if (exprScan.depth === 0) {
                  if (t === ';') {
                    exprEnd = posBefore;
                    break;
                  }
                  if (t === ',') {
                    multiDecl = true;
                    break;
                  }
                }
              }

              if (exprEnd > exprStart && !multiDecl) {
                const expr = code.slice(exprStart, exprEnd).trimEnd();
                const isEligible =
                  (ZOD_BUILDER_RE.test(expr) || ZOD_DERIVED_RE.test(expr)) && !UNSAFE_EXPR_RE.test(expr);
                if (isEligible) {
                  edits.push({
                    start: exprStart,
                    end: exprEnd,
                    replacement: `/* @__PURE__ */ __wbLazy(() => (${expr}))`,
                  });
                }
                st.i = exprScan.i;
                st.depth = 0;
                st.templateBraces = [];
                st.prevToken = ';';
                continue;
              }
            }
          }
        }
      }
    }

    stepToken(st);
  }

  if (edits.length === 0) return { code, count: 0 };

  let out = `import { lazyZodSchema as __wbLazy } from ${JSON.stringify(importSpec)};\n`;
  let cursor = 0;
  for (const e of edits) {
    out += code.slice(cursor, e.start) + e.replacement;
    cursor = e.end;
  }
  out += code.slice(cursor);
  return { code: out, count: edits.length };
}
