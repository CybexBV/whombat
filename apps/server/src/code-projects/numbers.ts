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
import { buildFacts } from '../t3code/finish';
import { refreshRepoNumbers, repoNumbersAttempted, webOf } from './numbers-read';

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

/** How long a view waits for a repository's first GitHub read before answering from what is kept. */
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

/** Raw week change rows read from Postgres, before cross-repo deduplication. */
async function rawWeekChanges(
  services: Services,
  burrowId: string,
  repos: readonly RepoRef[],
  window: DayWindow,
) {
  if (!repos.length) return [];
  const inWeek = (col: typeof repoChanges.landedAt | typeof repoChanges.betaAt) =>
    and(gte(col, window.weekStart), lt(col, window.tomorrowStart));
  return services.db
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
}

type ChangeRow = Awaited<ReturnType<typeof rawWeekChanges>>[number];

/** Raw week day rows read from Postgres. */
async function rawWeekDays(
  services: Services,
  burrowId: string,
  repos: readonly RepoRef[],
  window: DayWindow,
) {
  if (!repos.length) return [];
  return services.db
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
}

type DayRow = Awaited<ReturnType<typeof rawWeekDays>>[number];

/** A loaded batch of numbers rows, shared across the summary and every project card on the same view. */
export interface NumbersSnapshot {
  github: boolean;
  changeRows: ChangeRow[];
  dayRows: DayRow[];
  changesByRepo: Map<number, ChangeRow[]>;
  daysByRepo: Map<number, DayRow[]>;
}

function groupByRepo<T extends { githubRepoId: number }>(rows: readonly T[]): Map<number, T[]> {
  const out = new Map<number, T[]>();
  for (const r of rows) {
    const bucket = out.get(r.githubRepoId);
    if (bucket) bucket.push(r);
    else out.set(r.githubRepoId, [r]);
  }
  return out;
}

function snapshotOf(github: boolean, changeRows: ChangeRow[], dayRows: DayRow[]): NumbersSnapshot {
  return {
    github,
    changeRows,
    dayRows,
    changesByRepo: groupByRepo(changeRows),
    daysByRepo: groupByRepo(dayRows),
  };
}

/**
 * Loads the week's stored changes and closed issues once for `repos`, and triggers due GitHub refreshes. Repositories
 * that already have stored rows (or were already tried in this process) refresh in the background so views never stall
 * on GitHub; repositories never read yet are waited for up to `WAIT_FOR_READ_MS`.
 */
export async function loadNumbersSnapshot(
  services: Services,
  burrowId: string,
  repos: readonly RepoRef[],
  window: DayWindow,
  betaBox: boolean,
): Promise<NumbersSnapshot> {
  const unique = uniqueRepos(repos);
  if (!unique.length) return snapshotOf(false, [], []);
  // On the appliance GitHub's adapter is always there; the burrow may still not be connected to it.
  let [github, changeRows, dayRows] = await Promise.all([
    services.github.isConnected(burrowId),
    rawWeekChanges(services, burrowId, unique, window),
    rawWeekDays(services, burrowId, unique, window),
  ]);
  if (!github) return snapshotOf(false, changeRows, dayRows);
  const seen = new Set<number>();
  for (const r of changeRows) seen.add(r.githubRepoId);
  for (const r of dayRows) seen.add(r.githubRepoId);
  for (const r of unique)
    if (repoNumbersAttempted(services, burrowId, r.githubRepoId)) seen.add(r.githubRepoId);
  const unseen: RepoRef[] = [];
  for (const ref of unique) {
    if (seen.has(ref.githubRepoId)) {
      void refreshRepoNumbers(services, burrowId, ref, { window, betaBox }).catch(() => false);
    } else {
      unseen.push(ref);
    }
  }
  if (unseen.length) {
    const reads = Promise.all(
      unseen.map((ref) =>
        refreshRepoNumbers(services, burrowId, ref, { window, betaBox }).catch(() => false),
      ),
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), WAIT_FOR_READ_MS);
      timer.unref?.();
    });
    let results: boolean[] | null;
    try {
      results = await Promise.race([reads, late]);
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (results === null || results.some(Boolean)) {
      [changeRows, dayRows] = await Promise.all([
        rawWeekChanges(services, burrowId, unique, window),
        rawWeekDays(services, burrowId, unique, window),
      ]);
    }
  }
  return snapshotOf(github, changeRows, dayRows);
}

/** Each change once by commit sha (a fork and its upstream share commits). */
function dedupeChanges(rows: readonly ChangeRow[]): ChangeRow[] {
  const seen = new Set<string>();
  return rows.filter((r) => !seen.has(r.sha) && seen.add(r.sha));
}

/** The week's kept changes for `repos` from a loaded snapshot, each once. */
function selectChanges(repos: readonly RepoRef[], snapshot: NumbersSnapshot): ChangeRow[] {
  if (!repos.length) return [];
  if (repos.length === 1)
    return dedupeChanges(snapshot.changesByRepo.get((repos[0] as RepoRef).githubRepoId) ?? []);
  const ids = new Set(repos.map((r) => r.githubRepoId));
  return dedupeChanges(snapshot.changeRows.filter((r) => ids.has(r.githubRepoId)));
}

/** The week's issues closed as completed, each once, the newest first; and when GitHub was last read for today. */
function selectIssues(repos: readonly RepoRef[], rows: readonly DayRow[], window: DayWindow) {
  if (!repos.length || !rows.length) return { issues: [], asOf: null as Date | null };
  const repoOf = new Map(repos.map((r) => [r.githubRepoId, r.repo]));
  const seen = new Set<string>();
  const issues: { repo: string; number: number; title: string; closedAt: Date }[] = [];
  let asOf: Date | null = null;
  for (const row of rows) {
    if (!repoOf.has(row.githubRepoId)) continue;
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

/** The kept changes of the week (landed, or reached Beta, in it), each once. */
async function weekChanges(
  services: Services,
  burrowId: string,
  repos: readonly RepoRef[],
  window: DayWindow,
) {
  return dedupeChanges(await rawWeekChanges(services, burrowId, repos, window));
}

/** The week's issues closed as completed, each once, the newest first; and when GitHub was last read for today. */
async function weekIssues(
  services: Services,
  burrowId: string,
  repos: readonly RepoRef[],
  window: DayWindow,
) {
  if (!repos.length) return { issues: [], asOf: null };
  return selectIssues(repos, await rawWeekDays(services, burrowId, repos, window), window);
}

/** Whether Reached Beta shows: Whombat's own repository on a Whombat that follows Beta. */
const betaShown = (repos: readonly RepoRef[], betaBox: boolean) => betaBox && repos.some((r) => r.whombat);

/** Summarises today's numbers for `repos` from an already-loaded snapshot, with no database or network calls. */
export function summarizeToday(
  repos: readonly RepoRef[],
  snapshot: NumbersSnapshot,
  window: DayWindow,
  betaBox: boolean,
  settled: CodeTileCount,
): CodeToday {
  const unique = uniqueRepos(repos);
  const changes = selectChanges(unique, snapshot);
  const dayRows =
    unique.length === 1
      ? (snapshot.daysByRepo.get((unique[0] as RepoRef).githubRepoId) ?? [])
      : snapshot.dayRows;
  const { issues, asOf } = selectIssues(unique, dayRows, window);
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
    beta: betaShown(unique, betaBox)
      ? tileCount(
          changes.flatMap((c) => (c.betaAt && whombatIds.has(c.githubRepoId) ? [c.betaAt] : [])),
          window,
        )
      : null,
    settled,
    github: unique.length > 0 && snapshot.github,
    asOf: asOf?.toISOString() ?? null,
  };
}

/** Today's landed and Beta change lists from an already-loaded snapshot, reusing the view's query. */
export function changesFromSnapshot(
  services: Services,
  tile: 'landed' | 'beta',
  repos: readonly RepoRef[],
  snapshot: NumbersSnapshot,
  window: DayWindow,
  betaBox: boolean,
): CodeTileResponse {
  return formatChangesTile(
    tile,
    uniqueRepos(repos),
    selectChanges(uniqueRepos(repos), snapshot),
    window,
    'today',
    betaBox,
    webOf(services.github.adapter),
  );
}

function formatChangesTile(
  tile: 'landed' | 'fixes' | 'features' | 'beta',
  unique: readonly RepoRef[],
  changes: readonly ChangeRow[],
  window: DayWindow,
  range: 'today' | 'week',
  betaBox: boolean,
  web: string,
): CodeTileResponse {
  const from = range === 'today' ? window.todayStart : window.weekStart;
  const inRange = (at: Date) => at >= from && at < window.tomorrowStart;
  if (tile === 'beta') {
    if (!betaShown(unique, betaBox)) return { tile, range, beta: [] };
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
    return { tile, range, beta: list };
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
  return { tile, range, changes: list };
}

/** Today's numbers over the given repositories (each counted once); every tile 0 without one. */
export async function todayOf(
  services: Services,
  burrowId: string,
  repos: readonly RepoRef[],
  opts: NumbersOptions,
): Promise<CodeToday> {
  const window = dayWindowOf(opts.now, opts.timeZone);
  const snapshot = await loadNumbersSnapshot(services, burrowId, repos, window, opts.betaBox);
  return summarizeToday(repos, snapshot, window, opts.betaBox, opts.settled);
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
  return formatChangesTile(tile, unique, changes, window, opts.range, opts.betaBox, web);
}

/** This Whombat follows Beta: Whombat's own repository then shows Beta. */
export async function betaBoxOf(services: Services): Promise<boolean> {
  return (await buildFacts(services).channel()) !== 'production';
}
