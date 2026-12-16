/**
 * Today's numbers of the Projects place, the pure part (Whombat docs/decisions/archive/projects-place.md): the words a merge adds
 * to a change's title, the signals that say whether a change is a fix or a new feature, the What's new line a change
 * added, the walk down a default branch's first parents, and the sums for today and this week. Also what the quiet turn
 * that reads a change's kind is told and answers (trigger `code_kinds`).
 */
import { z } from 'zod';
import { CodeChangeKind, type CodeKindSource } from './code-projects.js';
import { Count, RepoFullName } from './common.js';

/* Titles ---------------------------------------------------------------------------------------------------------- */

const MERGE_BRANCH = /^Merge (?:remote-tracking )?branch '([^']+)'(?: of \S+)?(?: into \S+)?\s*:?\s*/i;
const MERGE_PULL = /^Merge pull request #(\d+) from (\S+)\s*/i;

/**
 * A change's title without the words a merge adds (“Merge branch 't3/x': ”, “Merge pull request #12 from o/x”), so the
 * words after them say what it is. Empty when the merge's line says nothing more.
 */
export function stripMergeWords(title: string): string {
  const line = title.split('\n')[0]?.trim() ?? '';
  return line.replace(MERGE_BRANCH, '').replace(MERGE_PULL, '').trim();
}

/** The branch a merge's first line names (`Merge branch 't3/x'`, `Merge pull request #12 from owner/t3/x`), or null. */
export function mergedBranchOf(title: string): string | null {
  const line = title.split('\n')[0]?.trim() ?? '';
  const branch = MERGE_BRANCH.exec(line)?.[1];
  if (branch) return branch;
  const from = MERGE_PULL.exec(line)?.[2];
  if (!from) return null;
  // `owner/branch`: the branch is everything after the owner, slashes and all.
  const at = from.indexOf('/');
  return at > 0 ? from.slice(at + 1) || null : null;
}

/** A conventional title's type (`feat:`, `fix(web):`, `chore!:`): the list shows the kind apart. */
const CONVENTIONAL_TYPE =
  /^(?:feat|feature|fix|bugfix|hotfix|chore|docs|refactor|test|tests|perf|build|ci|style|revert)(?:\([^)]*\))?!?:\s*/i;

/**
 * A change's title as a list shows it: the merge's words and a conventional type gone, its first letter capitalised;
 * the line itself when nothing is left.
 */
export function changeTitle(prTitle: string | null | undefined, commitTitle: string): string {
  const plain = (t: string) => stripMergeWords(t).replace(CONVENTIONAL_TYPE, '').trim();
  const pick = plain(prTitle ?? '') || plain(commitTitle) || commitTitle.trim();
  const text = pick || 'Change';
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

/* Kinds ----------------------------------------------------------------------------------------------------------- */

const FIX_LABEL = /(?:^|[\s:/_-])(bug|bugs|fix|fixes|bugfix|hotfix|regression|defect)(?:$|[\s:/_-])/i;
const FEATURE_LABEL = /(?:^|[\s:/_-])(enhancement|feature|features|feat|new feature)(?:$|[\s:/_-])/i;

/** What a pull request's labels say: a bug or fix label → fix, an enhancement or feature label → feature, else null. */
export function kindOfLabels(labels: readonly string[]): CodeChangeKind | null {
  if (labels.some((l) => FIX_LABEL.test(l.trim()))) return 'fix';
  if (labels.some((l) => FEATURE_LABEL.test(l.trim()))) return 'feature';
  return null;
}

/** What a title says in the conventional way (`fix:`, `fix(web):`, `feat!:`), after the merge's words; else null. */
export function kindOfTitle(title: string): CodeChangeKind | null {
  const words = stripMergeWords(title);
  if (/^(?:fix|bugfix|hotfix)(?:\([^)]*\))?!?:/i.test(words)) return 'fix';
  if (/^feat(?:ure)?(?:\([^)]*\))?!?:/i.test(words)) return 'feature';
  return null;
}

export interface KindSignals {
  /** The Whombat work that made it was a bug fix (other kinds of work don't decide). */
  bugfixWork: boolean;
  labels: readonly string[];
  /** Its pull request's title and its commit's first line, in that order. */
  titles: readonly (string | null | undefined)[];
}

/** The first signal that says what a change is; null when none does and Dusty reads it. */
export function kindOfSignals(s: KindSignals): { kind: CodeChangeKind; from: CodeKindSource } | null {
  if (s.bugfixWork) return { kind: 'fix', from: 'work' };
  const byLabels = kindOfLabels(s.labels);
  if (byLabels) return { kind: byLabels, from: 'labels' };
  for (const title of s.titles) {
    const byTitle = title ? kindOfTitle(title) : null;
    if (byTitle) return { kind: byTitle, from: 'title' };
  }
  return null;
}

/* What's new ------------------------------------------------------------------------------------------------------ */

/** The longest What's new line Dusty reads. */
export const WHATS_NEW_MAX = 600;

/** A file a repository keeps its What's new in: `docs/changelog.md`, a file of `docs/changelog.d/`, a `CHANGELOG.md`. */
export function isChangelogPath(path: string): boolean {
  if (/(?:^|\/)README\.md$/i.test(path)) return false;
  return /^(?:docs\/)?changelog(?:\.md|\.d\/[^/]+\.md)$/i.test(path);
}

/**
 * The What's new line a change added, from its changelog files' patches: the first added list item (`- …`) with the
 * lines that carry it on, as one line. Null when it added none.
 */
export function whatsNewOf(
  files: readonly { path: string; patch: string | null | undefined }[],
): string | null {
  for (const f of files) {
    if (!isChangelogPath(f.path) || !f.patch) continue;
    const parts: string[] = [];
    for (const raw of f.patch.split('\n')) {
      if (!raw.startsWith('+') || raw.startsWith('+++')) {
        if (parts.length) break;
        continue;
      }
      const line = raw.slice(1);
      const item = /^\s{0,3}[-*+]\s+(.*)$/.exec(line);
      if (!parts.length) {
        if (item?.[1]?.trim()) parts.push(item[1].trim());
        continue;
      }
      // A line that carries the item on is indented and isn't an item of its own.
      if (item || !/^\s+\S/.test(line)) break;
      parts.push(line.trim());
    }
    if (parts.length) return [...parts.join(' ')].slice(0, WHATS_NEW_MAX).join('');
  }
  return null;
}

/* The default branch ---------------------------------------------------------------------------------------------- */

export interface WalkCommit {
  parents: readonly string[];
  /** When it landed on the branch (the committer's date). */
  at: string;
}

/**
 * Walks a default branch's first parents from `from`, newest first, over the commits read so far: the changes that
 * landed on it. It stops at a change already kept (`known`) or one older than `since`. `next` is the commit it got to
 * that isn't read yet (read the next page and walk on from it); null when the walk is over.
 */
export function walkFirstParents(
  from: string,
  commits: ReadonlyMap<string, WalkCommit>,
  stop: { known: (sha: string) => boolean; since: number },
): { chain: string[]; next: string | null } {
  const chain: string[] = [];
  const seen = new Set<string>();
  let sha: string | null = from;
  while (sha && !seen.has(sha)) {
    seen.add(sha);
    if (stop.known(sha)) return { chain, next: null };
    const c = commits.get(sha);
    if (!c) return { chain, next: sha };
    const at = Date.parse(c.at);
    if (!Number.isFinite(at) || at < stop.since) return { chain, next: null };
    chain.push(sha);
    sha = c.parents[0] ?? null;
  }
  return { chain, next: null };
}

/* Sums ------------------------------------------------------------------------------------------------------------ */

/** Today and this week (the six days before plus today) of a day window (`dayWindowOf`). */
export interface CountWindow {
  todayStart: Date;
  tomorrowStart: Date;
  weekStart: Date;
}

/** How many of these times fall today, and this week. */
export function tileCount(
  times: readonly (Date | string | null | undefined)[],
  w: CountWindow,
): { today: number; week: number } {
  let today = 0;
  let week = 0;
  const from = w.weekStart.getTime();
  const todayFrom = w.todayStart.getTime();
  const to = w.tomorrowStart.getTime();
  for (const t of times) {
    if (!t) continue;
    const ms = typeof t === 'string' ? Date.parse(t) : t.getTime();
    if (!Number.isFinite(ms) || ms < from || ms >= to) continue;
    week++;
    if (ms >= todayFrom) today++;
  }
  return { today, week };
}

/* Dusty's reading ------------------------------------------------------------------------------------------------- */

/** At most this many changes one reading turn is given. */
export const CODE_KINDS_BATCH = 20;
/** Readings a change may go through without a kind before it counts as neither a fix nor a feature. */
export const CODE_KINDS_TRIES = 3;
/** The paths of a change a reading turn sees. */
export const CODE_KINDS_PATHS_MAX = 40;

const Sha = z.string().regex(/^[0-9a-f]{7,40}$/);

/** One change as the reading turn sees it: its titles, the What's new line it added, and the files it changed. */
export const CodeKindsChange = z.object({
  sha: Sha,
  repo: RepoFullName,
  title: z.string().max(300),
  /** Its pull request's title, when it came through one. */
  pullRequest: z.string().max(300).nullable(),
  whatsNew: z.string().max(WHATS_NEW_MAX).nullable(),
  paths: z.array(z.string().max(300)).max(CODE_KINDS_PATHS_MAX),
  /** How many more files it changed than `paths` lists. */
  morePaths: Count,
});
export type CodeKindsChange = z.infer<typeof CodeKindsChange>;

/** What a reading turn is told (`DispatchContext.codeKinds`): the changes it reads, as data. */
export const CodeKindsContext = z.object({
  changes: z.array(CodeKindsChange).max(CODE_KINDS_BATCH),
});
export type CodeKindsContext = z.infer<typeof CodeKindsContext>;

/** `code_change_kinds`' input: each change's kind. */
export const CodeKindsInput = z.object({
  kinds: z
    .array(z.object({ sha: z.string().trim().min(7).max(40), kind: CodeChangeKind }))
    .min(1)
    .max(CODE_KINDS_BATCH),
});
export type CodeKindsInput = z.infer<typeof CodeKindsInput>;

/** The one tool a reading turn is served. */
export const CODE_KINDS_TOOL_NAMES = ['code_change_kinds'] as const;
