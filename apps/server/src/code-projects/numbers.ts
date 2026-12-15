/**
 * Today's numbers of the Projects place (docs/decisions/projects-place.md): changes landed on a repository's default
 * branch, fixes and new features among them, issues closed as completed, changes that reached Beta. Kept per
 * repository (`repo_changes`, `repo_days`), so two code projects on one repository count it once.
 *
 * A view reads Postgres. It also asks for the repositories' reads that are due (`numbers-read.ts`: GitHub at most every
 * few minutes) and waits a moment for them, so the first view after a quiet spell shows fresh numbers and a slow
 * GitHub never holds a view up.
 */
import {
  type CodeBetaChange,
  type CodeChange,
  type CodeIssue,
  type CodeTileCount,
  type CodeTileResponse,
  type CodeToday,
  changeTitle,
  type DayWindow,
  dayWindowOf,
  tileCount,
} from '@whombat/core';
import { and, desc, eq, gte, inArray, isNotNull, lt, or } from 'drizzle-orm';
import { repoChanges, repoDays } from '../db/schema/index';
import type { Services } from '../services';
import { refreshRepoNumbers, webOf } from './numbers-read';

/** A repository whose numbers are counted. */
export interface RepoRef {
  githubRepoId: number;
  /** `owner/name`. */
  repo: string;
  /** Whombat's own repository: Reached Beta counts on a Whombat that follows Beta. */
  whombat: boolean;
}

export interface NumbersOptions {
  now: Date;
  timeZone: string;
  /** This Whombat follows Beta: Reached Beta shows for Whombat's own repository. */
  betaBox: boolean;
  /** Threads settled, from the settle records. */
  settled: CodeTileCount;
}

/** How long a view waits for GitHub's reads that are due before it answers from what is kept. */
const WAIT_FOR_READ_MS = 2_500;
/** The most items a tile's list holds (the contract's limit). */
const LIST_MAX = 500;

/** Each repository once (two code projects can share one). */
function uniqueRepos(repos: readonly RepoRef[]): RepoRef[] {
  const out = new Map<number, RepoRef>();
  for (const r of repos) {
    const had = out.get(r.githubRepoId);
    out.set(r.githubRepoId, had ? { ...had, whombat: had.whombat || r.whombat } : r);
  }
  return [...out.values()];
}

/** Reads the repositories that are due from GitHub, waiting at most a moment; the reads go on after it. */
async function readDue(
  services: Services,
  burrowId: string,
  repos: readonly RepoRef[],
  window: DayWindow,
  betaBox: boolean,
): Promise<void> {
  if (!repos.length) return;
  const reads = Promise.all(
    repos.map((ref) => refreshRepoNumbers(services, burrowId, ref, { window, betaBox }).catch(() => false)),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, WAIT_FOR_READ_MS);
    timer.unref?.();
  });
  try {
    await Promise.race([reads, late]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The kept changes of the week (landed, or reached Beta, in it), each once. */
async function weekChanges(
  services: Services,
  burrowId: string,
  repos: readonly RepoRef[],
  window: DayWindow,
) {
  if (!repos.length) return [];
  const inWeek = (col: typeof repoChanges.landedAt | typeof repoChanges.betaAt) =>
    and(gte(col, window.weekStart), lt(col, window.tomorrowStart));
  const rows = await services.db
    .select({
      sha: repoChanges.sha,
      githubRepoId: repoChanges.githubRepoId,
      repo: repoChanges.repo,
      landedAt: repoChanges.landedAt,
      title: repoChanges.title,
      prNumber: repoChanges.prNumber,
      prTitle: repoChanges.prTitle,
      kind: repoChanges.kind,
      kindFrom: repoChanges.kindFrom,
      betaAt: repoChanges.betaAt,
      betaVersion: repoChanges.betaVersion,
    })
    .from(repoChanges)
    .where(
      and(
        eq(repoChanges.burrowId, burrowId),
        inArray(
          repoChanges.githubRepoId,
          repos.map((r) => r.githubRepoId),
        ),
        or(inWeek(repoChanges.landedAt), and(isNotNull(repoChanges.betaAt), inWeek(repoChanges.betaAt))),
      ),
    )
    .orderBy(desc(repoChanges.landedAt));
  // A fork and its upstream share commits: each change once.
  const seen = new Set<string>();
  return rows.filter((r) => !seen.has(r.sha) && seen.add(r.sha));
}

/** The week's issues closed as completed, each once, the newest first; and when GitHub was last read for today. */
async function weekIssues(
  services: Services,
  burrowId: string,
  repos: readonly RepoRef[],
  window: DayWindow,
) {
  if (!repos.length) return { issues: [], asOf: null };
  const rows = await services.db
    .select({
      githubRepoId: repoDays.githubRepoId,
      day: repoDays.day,
      timeZone: repoDays.timeZone,
      issues: repoDays.issues,
      readAt: repoDays.readAt,
    })
    .from(repoDays)
    .where(
      and(
        eq(repoDays.burrowId, burrowId),
        inArray(
          repoDays.githubRepoId,
          repos.map((r) => r.githubRepoId),
        ),
        inArray(repoDays.day, window.days),
      ),
    );
  const repoOf = new Map(repos.map((r) => [r.githubRepoId, r.repo]));
  const seen = new Set<string>();
  const issues: { repo: string; number: number; title: string; closedAt: Date }[] = [];
  let asOf: Date | null = null;
  for (const row of rows) {
    if (row.day === window.day && (!asOf || row.readAt < asOf)) asOf = row.readAt;
    // Days read in another time zone are read again in this one.
    if (row.timeZone !== window.timeZone) continue;
    const repo = repoOf.get(row.githubRepoId) ?? '';
    for (const issue of row.issues) {
      const key = `${repo.toLowerCase()}#${issue.number}`;
      if (seen.has(key)) continue;
      seen.add(key);
      issues.push({ repo, number: issue.number, title: issue.title, closedAt: new Date(issue.closedAt) });
    }
  }
  issues.sort((a, b) => b.closedAt.getTime() - a.closedAt.getTime());
  return { issues, asOf };
}

/** Whether Reached Beta shows: Whombat's own repository on a Whombat that follows Beta. */
const betaShown = (repos: readonly RepoRef[], betaBox: boolean) => betaBox && repos.some((r) => r.whombat);

/** Today's numbers over the given repositories (each counted once); every tile 0 without one. */
export async function todayOf(
  services: Services,
  burrowId: string,
  repos: readonly RepoRef[],
  opts: NumbersOptions,
): Promise<CodeToday> {
  const window = dayWindowOf(opts.now, opts.timeZone);
  const unique = uniqueRepos(repos);
  // On the appliance GitHub's adapter is always there; the burrow may still not be connected to it.
  const github = unique.length > 0 && (await services.github.isConnected(burrowId));
  if (github) await readDue(services, burrowId, unique, window, opts.betaBox);
  const [changes, { issues, asOf }] = await Promise.all([
    weekChanges(services, burrowId, unique, window),
    weekIssues(services, burrowId, unique, window),
  ]);
  const landed = changes.filter((c) => c.landedAt >= window.weekStart);
  const count = (list: readonly { landedAt: Date }[]) =>
    tileCount(
      list.map((c) => c.landedAt),
      window,
    );
  const whombatIds = new Set(unique.filter((r) => r.whombat).map((r) => r.githubRepoId));
  return {
    day: window.day,
    timeZone: window.timeZone,
    landed: {
      ...count(landed),
      byPr: landed.filter((c) => c.prNumber !== null && c.landedAt >= window.todayStart).length,
    },
    fixes: count(landed.filter((c) => c.kind === 'fix')),
    features: count(landed.filter((c) => c.kind === 'feature')),
    pending: landed.filter((c) => c.kind === null).length,
    issues: tileCount(
      issues.map((i) => i.closedAt),
      window,
    ),
    beta: betaShown(unique, opts.betaBox)
      ? tileCount(
          changes.flatMap((c) => (c.betaAt && whombatIds.has(c.githubRepoId) ? [c.betaAt] : [])),
          window,
        )
      : null,
    settled: opts.settled,
    github,
    asOf: asOf?.toISOString() ?? null,
  };
}

/** The list behind the landed, fixes, features, issues or beta tile. */
export async function tileOf(
  services: Services,
  burrowId: string,
  tile: 'landed' | 'fixes' | 'features' | 'issues' | 'beta',
  repos: readonly RepoRef[],
  opts: { now: Date; timeZone: string; range: 'today' | 'week'; betaBox: boolean },
): Promise<CodeTileResponse> {
  const window = dayWindowOf(opts.now, opts.timeZone);
  const unique = uniqueRepos(repos);
  const from = opts.range === 'today' ? window.todayStart : window.weekStart;
  const inRange = (at: Date) => at >= from && at < window.tomorrowStart;
  const web = webOf(services.github.adapter);
  if (tile === 'issues') {
    const { issues } = await weekIssues(services, burrowId, unique, window);
    const list: CodeIssue[] = issues
      .filter((i) => inRange(i.closedAt))
      .slice(0, LIST_MAX)
      .map((i) => ({
        number: i.number,
        repo: i.repo,
        title: i.title || `#${i.number}`,
        closedAt: i.closedAt.toISOString(),
        url: `${web}/${i.repo}/issues/${i.number}`,
      }));
    return { tile, range: opts.range, issues: list };
  }
  const changes = await weekChanges(services, burrowId, unique, window);
  if (tile === 'beta') {
    if (!betaShown(unique, opts.betaBox)) return { tile, range: opts.range, beta: [] };
    const whombatIds = new Set(unique.filter((r) => r.whombat).map((r) => r.githubRepoId));
    const list: CodeBetaChange[] = changes
      .flatMap((c) =>
        c.betaAt && whombatIds.has(c.githubRepoId) && inRange(c.betaAt) ? [{ ...c, betaAt: c.betaAt }] : [],
      )
      .sort((a, b) => b.betaAt.getTime() - a.betaAt.getTime())
      .slice(0, LIST_MAX)
      .map((c) => ({
        sha: c.sha,
        title: changeTitle(c.prTitle, c.title),
        landedAt: c.landedAt.toISOString(),
        betaAt: c.betaAt.toISOString(),
        version: c.betaVersion,
        url: `${web}/${c.repo}/commit/${c.sha}`,
      }));
    return { tile, range: opts.range, beta: list };
  }
  const want = tile === 'fixes' ? 'fix' : tile === 'features' ? 'feature' : null;
  const list: CodeChange[] = changes
    .filter((c) => inRange(c.landedAt) && (!want || c.kind === want))
    .slice(0, LIST_MAX)
    .map((c) => ({
      sha: c.sha,
      repo: c.repo,
      title: changeTitle(c.prTitle, c.title),
      at: c.landedAt.toISOString(),
      pullRequest: c.prNumber ? { number: c.prNumber, url: `${web}/${c.repo}/pull/${c.prNumber}` } : null,
      kind: c.kind,
      kindFrom: c.kindFrom,
      url: `${web}/${c.repo}/commit/${c.sha}`,
    }));
  return { tile, range: opts.range, changes: list };
}
