/**
 * Big code files may only shrink (docs/decisions/tidy-split.md). A code file over `LIMIT` lines is hard to read and to
 * review, so none may pass it: the ones that already did are listed in `baseline.json` with their line counts, and may
 * stay that size or get smaller. Tests, fixtures and fakes, generated code, vendored copies, translation catalogs,
 * documents and data files are not checked (`exemption`).
 *
 * `pnpm lint` runs it. `pnpm file-sizes --write` lowers the counts of listed files that shrank and drops the ones now
 * under the limit; it never raises a count or adds a file, so it refuses while a file is too big.
 *
 * `--against <commit>` also refuses a list that allows more than it did where this change left `commit` (their merge
 * base): a change that grows a file and its count together would pass otherwise. Public CI runs it for every change,
 * with plain Node (it imports only Node's own modules), and `fast-test`'s lint step runs it against the commit the
 * branch left `main` at, since maintainers merge into `main` without a pull request.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The most lines a code file may have, unless it is listed with more. */
export const LIMIT = 1500;

/** Recorded line counts by path, for the files that were over the limit. */
export type Baseline = Record<string, number>;

/** The kinds of files the check reads: source code. Everything else is a document or data. */
const CODE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|go|py|sh|nix|css|kt|kts|swift|rs)$/;

/** Generated files say so in their first lines: Go's convention, the common `@generated`, or in words. */
const GENERATED_MARK = /DO NOT EDIT|@generated|don['’]t edit it by hand/;

/**
 * Why `path` is not checked, or null when it is. `head` is the file's first lines (for the generated mark). The rules
 * go by name so that a new test or fixture is left out without anyone listing it.
 */
export function exemption(path: string, head = ''): string | null {
  if (!CODE.test(path)) return 'not code';
  if (/^docs\//.test(path) || /(^|\/)docs\/(design|handoff|implementation)/.test(path)) return 'document';
  if (/(^|\/)(vendor|node_modules|third_party)\//.test(path)) return 'vendored';
  if (/^contracts\/(schema|vectors)\//.test(path)) return 'generated';
  if (/(_gen\.go|\.gen\.[a-z]+|\.generated\.[a-z]+)$/.test(path) || GENERATED_MARK.test(head))
    return 'generated';
  if (
    /\.(test|spec|int\.test|e2e)\.[a-z]+$/.test(path) ||
    /_test\.go$/.test(path) ||
    /(^|\/)test_[^/]*\.py$/.test(path) ||
    /(^|\/)(tests?|__tests__|e2e|testing|vm-tests|scenarios)\//.test(path)
  )
    return 'test';
  if (/fixture|(^|\/)fakes?(\/|\.[a-z]+$)|(^|\/)fake-/i.test(path)) return 'fixture or fake';
  if (/(^|\/)(i18n|locales)\/(en|nl|catalog)[^/]*$/.test(path)) return 'translation catalog';
  return null;
}

/** Lines as `wc -l` counts them, plus a last line without its newline. */
export function lineCount(text: string): number {
  let n = 0;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) n++;
  return text.length > 0 && !text.endsWith('\n') ? n + 1 : n;
}

export interface Problem {
  path: string;
  lines: number;
  /** The recorded count it grew past, or null for a file over the limit that isn't listed. */
  recorded: number | null;
}

export interface Findings {
  problems: Problem[];
  /** Listed files that are smaller now (or gone, `lines` 0): their counts can come down with `--write`. */
  shrunk: { path: string; lines: number; recorded: number }[];
}

/** Compares the checked files' line counts with `baseline`. */
export function check(sizes: ReadonlyMap<string, number>, baseline: Baseline): Findings {
  const problems: Problem[] = [];
  const shrunk: Findings['shrunk'] = [];
  for (const [path, lines] of sizes) {
    const recorded = baseline[path];
    if (recorded === undefined) {
      if (lines > LIMIT) problems.push({ path, lines, recorded: null });
    } else if (lines > recorded) problems.push({ path, lines, recorded });
  }
  for (const [path, recorded] of Object.entries(baseline)) {
    const lines = sizes.get(path) ?? 0;
    if (lines < recorded) shrunk.push({ path, lines, recorded });
  }
  return { problems, shrunk };
}

/** The list after files shrank: lower counts, files at or under the limit (or gone) dropped. Never higher. */
export function lowered(sizes: ReadonlyMap<string, number>, baseline: Baseline): Baseline {
  const next: Baseline = {};
  for (const path of Object.keys(baseline).sort()) {
    const lines = Math.min(sizes.get(path) ?? 0, baseline[path] as number);
    if (lines > LIMIT) next[path] = lines;
  }
  return next;
}

/** Entries of `now` that allow more than `before` did: a higher count, or a file `before` didn't list. */
export function raised(before: Baseline, now: Baseline): Problem[] {
  const out: Problem[] = [];
  for (const path of Object.keys(now).sort()) {
    const was = before[path];
    if (was === undefined || (now[path] as number) > was)
      out.push({ path, lines: now[path] as number, recorded: was ?? null });
  }
  return out;
}

/**
 * `text` read as a list, or an error naming `where`. Every count must be a whole number of lines: a count that isn't
 * one (a string, a fraction, null) would compare false with every size and so let its file grow without limit.
 */
export function parseBaseline(text: string, where: string): Baseline {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err) {
    throw new Error(`${where} is not JSON: ${(err as Error).message}`);
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error(`${where} must be an object of paths and line counts`);
  for (const [path, lines] of Object.entries(value))
    if (!Number.isSafeInteger(lines) || (lines as number) < 0)
      throw new Error(
        `${where} gives ${path} ${JSON.stringify(lines)}; a count must be a whole number of lines`,
      );
  return value as Baseline;
}

/**
 * The list as it was where HEAD left `commit`, or null when git can't say (no such commit, or no list there yet). A
 * list that is there but malformed throws: it can't be compared with.
 */
export function baselineAt(commit: string, root = ROOT): Baseline | null {
  const git = (args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' });
  let text: string;
  let base: string;
  try {
    base = git(['merge-base', commit, 'HEAD']).trim();
    text = git(['show', `${base}:scripts/file-size/baseline.json`]);
  } catch {
    return null;
  }
  return parseBaseline(text, `scripts/file-size/baseline.json at ${base.slice(0, 12)}`);
}

/** A starting list: every checked file over the limit, as it is now. */
export function snapshot(sizes: ReadonlyMap<string, number>): Baseline {
  const next: Baseline = {};
  for (const path of [...sizes.keys()].sort()) {
    const lines = sizes.get(path) as number;
    if (lines > LIMIT) next[path] = lines;
  }
  return next;
}

export const ROOT = resolve(import.meta.dirname, '../..');
export const BASELINE = join(import.meta.dirname, 'baseline.json');

/** The line counts of this checkout's checked files: tracked ones and new ones git doesn't ignore. */
export function checkoutSizes(root = ROOT): Map<string, number> {
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter(Boolean);
  const sizes = new Map<string, number>();
  for (const path of files) {
    if (!CODE.test(path)) continue;
    let text: string;
    try {
      text = readFileSync(join(root, path), 'utf8');
    } catch {
      continue; // deleted in the working tree, not yet in the index
    }
    if (exemption(path, text.slice(0, 600)) === null) sizes.set(path, lineCount(text));
  }
  return sizes;
}

function describe(p: Problem): string {
  return p.recorded === null
    ? `${p.path}: ${p.lines} lines, over the ${LIMIT}-line limit; split it into smaller files`
    : `${p.path}: ${p.lines} lines, more than the ${p.recorded} it is allowed; split it, or move code out of it`;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const sizes = checkoutSizes();
  if (process.argv.includes('--snapshot')) {
    // Only for starting the list: it records today's sizes as allowed.
    writeFileSync(BASELINE, `${JSON.stringify(snapshot(sizes), null, 2)}\n`);
    process.exit(0);
  }
  let baseline: Baseline;
  let before: Baseline | null = null;
  const against = process.argv[process.argv.indexOf('--against') + 1];
  const comparing = process.argv.includes('--against') && Boolean(against);
  try {
    baseline = parseBaseline(readFileSync(BASELINE, 'utf8'), 'scripts/file-size/baseline.json');
    if (comparing) before = baselineAt(against as string);
  } catch (err) {
    console.error(`file-sizes: ${(err as Error).message}`);
    process.exit(1);
  }
  const { problems, shrunk } = check(sizes, baseline);
  for (const p of problems) console.error(`file-sizes: ${describe(p)}`);
  if (comparing) {
    if (before === null)
      console.error(`file-sizes: no list to compare with at ${against}; only the sizes checked`);
    for (const r of before ? raised(before, baseline) : []) {
      console.error(
        r.recorded === null
          ? `file-sizes: baseline.json newly allows ${r.path} ${r.lines} lines; split the file instead`
          : `file-sizes: baseline.json raises ${r.path} from ${r.recorded} to ${r.lines} lines; split the file instead`,
      );
      problems.push(r);
    }
  }
  if (problems.length) {
    console.error(
      'file-sizes: big code files may only shrink (scripts/file-size/sizes.ts, docs/decisions/tidy-split.md)',
    );
    process.exit(1);
  }
  if (process.argv.includes('--write')) {
    writeFileSync(BASELINE, `${JSON.stringify(lowered(sizes, baseline), null, 2)}\n`);
    console.log(`file-sizes: ${shrunk.length} lowered or dropped`);
  } else if (process.argv.includes('--verbose'))
    for (const s of shrunk) console.log(`file-sizes: ${s.path} is down to ${s.lines} (listed ${s.recorded})`);
}
