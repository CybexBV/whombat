/**
 * Ratcheting JSX/TSX hardcoded-text check (docs/decisions/i18n.md).
 *
 * Finds literal English copy of two words or more in TS and TSX files under UI surfaces (JSX text, text attributes
 * such as `label`, `hint` and `aria-label`, and object-literal copy properties such as `label` and `title`) and compares
 * per-file counts against `scripts/i18n/lint-baseline.json`. Files can improve (fewer
 * hardcoded strings), never regress. Run with `--update-baseline` after translating screens.
 *
 * Text that only looks like copy (test data, a font's or a product's name, a dev-only harness) is marked so it isn't
 * counted: `i18n-ignore` in a comment leaves out that line and the next, `i18n-ignore-file` the whole file. Say why
 * after a colon (`// i18n-ignore: font names`).
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
export const BASELINE_FILE = resolve(HERE, 'lint-baseline.json');

const SCAN_DIRS = ['apps/web/src', 'apps/mobile/src', 'apps/widget/src', 'appliance/console/ui/src'];

const IGNORE_RE =
  /(\.test\.tsx?$|\.stories\.tsx?$|\.d\.ts$|\/i18n\/|\/locales\/|\/fixtures\/|\/mocks\/|\/vendor\/)/;
/** Visible JSX text of two words or more (“Send keys”), starting with a capital letter; code and symbols don't match. */
const JSX_TEXT_RE = />\s*([A-Z][A-Za-z’']*\s+[A-Za-z’'“][^<>{}\n]*?)\s*</g;
/** Props a person reads: the visible ones (`label`, `hint`, `description`, `meta`…) and the ones a screen reader says. */
const ATTR_TEXT_RE =
  /\b(?:placeholder|aria-label|title|alt|accessibilityLabel|accessibilityHint|label|hint|description|meta|kicker|note|empty|message|text|copied|confirm|confirmLabel)="([A-Z][A-Za-z’']*\s+[A-Za-z’'“][^"\n{}]*)"/g;
/**
 * UI copy kept in object literals (`label: 'Send keys'`, `title: "Moving faces"`): a quoted string of two words or
 * more starting with a capital letter. Identifiers (`'send_keys'`, `'API'`) and template strings don't match.
 */
const PROP_TEXT_RE =
  /\b(?:label|title|description|placeholder|heading|hint|subtitle|empty|[a-z]\w*(?:Title|Label|Text))\s*:\s*(['"])([A-Z][A-Za-z’']*\s+[A-Za-z’'“][^'"\n]*)\1/g;
/** The same copy kept under a prop named for it (`emptyTitle="Nothing here yet"`, `doneLabel="Got it"`). */
const NAMED_ATTR_TEXT_RE =
  /\b(?!confirmLabel=|accessibilityLabel=)[a-z]\w*(?:Title|Label|Text)="([A-Z][A-Za-z’']+(?:\s+[A-Za-z’'-]+){1,}[.!?…]?)"/g;
/**
 * Copy chosen in a condition (`open ? 'Hide details' : 'Show details'`, `name ?? 'No name yet'`). A ternary's `?` and
 * `:` stand between spaces once formatted, which an object key's colon (`key: 'x'`) and optional chaining (`a?.b`)
 * don't, so those aren't counted here.
 */
const TERNARY_TEXT_RE = /(?:\?|\s:)\s+(['"])([A-Z][A-Za-z’']*\s+[A-Za-z’'“][^'"\n]*)\1/g;
/** Copy kept in a constant at the top of a screen's file (`const MESSAGE_DELETED = 'Message deleted.'`). */
const CONST_TEXT_RE =
  /^(?:export\s+)?const\s+\w+(?:\s*:\s*string)?\s*=\s*(['"])([A-Z][A-Za-z’']*\s+[A-Za-z’'“][^'"\n]*)\1/gm;

function walk(root: string, dir: string, out: string[]): void {
  if (!existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(root, full, out);
    else if (/\.tsx?$/.test(name) && !IGNORE_RE.test(`/${relative(root, full)}`)) out.push(full);
  }
}

const IGNORE_FILE_RE = /\bi18n-ignore-file\b/;
const IGNORE_LINE_RE = /\bi18n-ignore\b(?!-)/;

/** Line numbers (0-based) whose matches aren't counted: a line marked `i18n-ignore` and the one after it. */
function ignoredLines(src: string): Set<number> {
  const out = new Set<number>();
  src.split('\n').forEach((line, i) => {
    if (IGNORE_LINE_RE.test(line)) {
      out.add(i);
      out.add(i + 1);
    }
  });
  return out;
}

/** The hardcoded UI strings one file's source holds, each with its line (1-based). */
export function findLiterals(src: string, tsx: boolean): { line: number; text: string }[] {
  if (IGNORE_FILE_RE.test(src)) return [];
  const ignored = ignoredLines(src);
  const lineOf = (index: number) => src.slice(0, index).split('\n').length - 1;
  const found: { line: number; text: string }[] = [];
  const collect = (re: RegExp) => {
    for (const m of src.matchAll(re)) {
      const line = lineOf(m.index);
      if (!ignored.has(line)) found.push({ line: line + 1, text: m[0].trim() });
    }
  };
  if (tsx) {
    collect(JSX_TEXT_RE);
    collect(ATTR_TEXT_RE);
    collect(NAMED_ATTR_TEXT_RE);
    collect(TERNARY_TEXT_RE);
    collect(CONST_TEXT_RE);
  }
  collect(PROP_TEXT_RE);
  return found.sort((a, b) => a.line - b.line);
}

/** How many hardcoded UI strings one file's source holds. */
export function countLiterals(src: string, tsx: boolean): number {
  return findLiterals(src, tsx).length;
}

export function scanLiteralCounts(
  root = ROOT,
  scanDirs: readonly string[] = SCAN_DIRS,
): Record<string, number> {
  const files: string[] = [];
  for (const d of scanDirs) walk(root, join(root, d), files);
  const counts: Record<string, number> = {};
  for (const file of files.sort()) {
    const n = countLiterals(readFileSync(file, 'utf8'), file.endsWith('.tsx'));
    if (n > 0) counts[relative(root, file)] = n;
  }
  return counts;
}

export function lintLiterals({
  root = ROOT,
  scanDirs = SCAN_DIRS,
  baselinePath = BASELINE_FILE,
  updateBaseline = false,
}: {
  root?: string;
  scanDirs?: readonly string[];
  baselinePath?: string;
  updateBaseline?: boolean;
} = {}): {
  current: Record<string, number>;
  errors: string[];
} {
  if (!updateBaseline && !existsSync(baselinePath)) {
    return {
      current: {},
      errors: [
        `Missing i18n literal baseline at ${baselinePath}. Run pnpm exec tsx scripts/i18n/lint-literals.ts --update-baseline.`,
      ],
    };
  }
  const current = scanLiteralCounts(root, scanDirs);
  if (updateBaseline) {
    writeFileSync(baselinePath, `${JSON.stringify(current, null, 2)}\n`, 'utf8');
    return { current, errors: [] };
  }
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8')) as Record<string, number>;
  const errors: string[] = [];
  for (const [file, count] of Object.entries(current)) {
    const allowed = baseline[file] ?? 0;
    if (count > allowed) errors.push(`${file}: ${count} hardcoded string(s) (baseline ${allowed})`);
  }
  return { current, errors };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const updateBaseline = process.argv.includes('--update-baseline');
  const { current, errors } = lintLiterals({ updateBaseline });
  if (errors.length > 0) {
    console.error('i18n literal check failed:');
    for (const error of errors) console.error(`  - ${error}`);
    process.exit(1);
  }
  const files = Object.keys(current).length;
  if (updateBaseline) {
    console.log(`Updated i18n literal baseline: ${files} file(s).`);
  } else {
    const total = Object.values(current).reduce((a, b) => a + b, 0);
    console.log(`i18n literal check ok (${total} tracked across ${files} file(s), 0 regressions).`);
  }
}
