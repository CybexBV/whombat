/**
 * Reading today's numbers from GitHub (docs/decisions/projects-place.md), kept in Postgres per Whombat and repository so
 * a view every 20 seconds reads Postgres and GitHub is read at most every few minutes:
 *
 * - **Landed**: the default branch's first parents, walked from its head back to the newest change kept (the first time,
 *   back to the start of the week). Each new change gets one read of its pull request (`commits/{sha}/pulls`: squashed
 *   and rebased merges included) and, when its kind is still open or it may reach Beta, one read of its files.
 * - **Kinds**: the first signal that says: the Whombat work behind it was a bug fix, its pull request's labels, a
 *   conventional title; else Dusty reads it (`kinds.ts`).
 * - **Issues solved**: issues closed as completed, read with their ETag at most every 15 minutes, from the first day of
 *   the week not read in full; a day read after it ended is kept for good.
 * - **Reached Beta** (Whombat's own repository, on a Whombat that follows Beta): the week's changes the running build
 *   contains, by the rule a project step's Beta check uses (a change that doesn't touch what a Whombat runs never
 *   reaches it), dated by the first start of the earliest build here that had them (`beta-builds.ts`).
 */
import {
  addDays,
  type CodeChangeKind,
  type CodeKindSource,
  type DayWindow,
  dayOf,
  isChangelogPath,
  kindOfSignals,
  mergedBranchOf,
  startOfDay,
  walkFirstParents,
  whatsNewOf,
} from '@whombat/core';
import { and, desc, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import { repoChanges, repoDays, runtimeReleases } from '../db/schema/index';
import { dbWrite } from '../db/writes';
import {
  type GhCommit,
  type GhPullRequest,
  type GitHubAdapter,
  GitHubNotConnectedError,
  GitHubRateLimitedError,
} from '../github/adapter';
import { githubScope } from '../managed/providers/github-adapter';
import type { Services } from '../services';
import { affectsRuntime, buildFacts } from '../t3code/finish';
import { buildInfo } from '../version';
import { type BuildRun, firstBuilds } from './beta-builds';
import { nudgeCodeKinds } from './kinds';
import { bugfixChanges } from './kinds-work';
import type { RepoRef } from './numbers';

/** A repository's default branch and Beta are read at most this often; its issues at most every `ISSUES_EVERY_MS`. */
export const READ_EVERY_MS = 3 * 60_000;
export const ISSUES_EVERY_MS = 15 * 60_000;
/** After a failed GitHub read, wait this long before trying again so views do not hammer a broken repository. */
const RETRY_MS = 60_000;
/** One read walks at most this many pages of commits (100 a page). */
const PAGES_MAX = 20;
/** One read keeps at most this many new changes (each costs a read of its pull request), the newest. */
const NEW_CHANGES_MAX = 200;
/** The paths of a change kept for Dusty's reading. */
const PATHS_KEPT = 40;
/** GitHub reads at once while keeping new changes. */
const READS_AT_ONCE = 4;
/** Below this many requests left in GitHub's window, the numbers wait for it to reset. */
const RATE_RESERVE = 300;
/** The most compares one Beta check makes (a binary search over the week's changes needs far fewer). */
const COMPARES_MAX = 10;

/** When this process started: a Beta change's date on a Whombat whose release didn't record its first start. */
const BOOT_AT = new Date();

/** What one process remembers of a repository's reads. */
interface RepoReads {
  /** When its default branch was last walked, and its Beta checked (epoch ms; 0: never). */
  landedAt: number;
  betaAt: number;
  repoEtag: string | null;
  defaultBranch: string | null;
  branchEtag: string | null;
  issues: { since: string; etag: string | null; at: number } | null;
  running: Promise<boolean> | null;
}

const memory = new WeakMap<Services, Map<string, RepoReads>>();

function readsOf(services: Services, burrowId: string, repoId: number): RepoReads {
  let all = memory.get(services);
  if (!all) {
    all = new Map();
    memory.set(services, all);
  }
  const key = `${burrowId}:${repoId}`;
  let st = all.get(key);
  if (!st) {
    st = {
      landedAt: 0,
      betaAt: 0,
      repoEtag: null,
      defaultBranch: null,
      branchEtag: null,
      issues: null,
      running: null,
    };
    all.set(key, st);
  }
  return st;
}

/** Whether this process has already attempted a GitHub numbers read for the repository (or one is running). */
export function repoNumbersAttempted(services: Services, burrowId: string, repoId: number): boolean {
  const st = memory.get(services)?.get(`${burrowId}:${repoId}`);
  return !!st && (st.landedAt > 0 || st.issues !== null);
}

/** Tests: forget what this process read, as after a restart. */
export function forgetNumbersReadsForTests(services: Services): void {
  memory.delete(services);
}

/** GitHub's web address for links: the fake's in development and tests. */
export function webOf(adapter: GitHubAdapter | null): string {
  return adapter?.kind === 'fake' ? 'https://github.fake.whombat.local' : 'https://github.com';
}

/** Runs `fn` over `items`, `limit` at a time, in their order. */
async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const sameSha = (a: string, b: string) => {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  return x.startsWith(y) || y.startsWith(x);
};

/** A commit's files: the first few paths, how many more, the What's new line it added, and whether it changes the box. */
interface FilesRead {
  paths: string[];
  pathsMore: number;
  whatsNew: string | null;
  runtime: boolean | null;
}

async function readFiles(adapter: GitHubAdapter, ref: RepoRef, sha: string): Promise<FilesRead | null> {
  const res = await adapter.commitFiles(ref.repo, sha, { patches: isChangelogPath }).catch(() => null);
  if (!res) return null;
  const paths = res.files.slice(0, PATHS_KEPT);
  return {
    paths,
    pathsMore: res.files.length - paths.length + (res.truncated ? 1 : 0),
    whatsNew: whatsNewOf(res.patches ?? []),
    runtime: ref.whombat ? affectsRuntime(res.files, res.truncated) : null,
  };
}

/** The pull request a change on the default branch landed through, or null. */
function landedThrough(prs: readonly GhPullRequest[], branch: string): GhPullRequest | null {
  return prs.find((p) => p.merged && p.baseRef === branch) ?? prs.find((p) => p.merged) ?? null;
}

/* Landed ---------------------------------------------------------------------------------------------------------- */

async function readLanded(
  services: Services,
  adapter: GitHubAdapter,
  burrowId: string,
  ref: RepoRef,
  st: RepoReads,
  opts: { window: DayWindow; betaBox: boolean },
): Promise<number> {
  const info = await adapter.repoInfo(ref.repo, st.repoEtag);
  if (info.modified) {
    st.repoEtag = info.etag;
    st.defaultBranch = info.data.defaultBranch;
  }
  const branch = st.defaultBranch ?? 'main';
  const head = await adapter.branchHead(ref.repo, branch, st.branchEtag);
  // The head didn't move: nothing landed since the last walk.
  if (!head.modified) return 0;
  if (!head.data) return 0;
  const since = opts.window.weekStart;
  const kept = await services.db
    .select({ sha: repoChanges.sha })
    .from(repoChanges)
    .where(
      and(
        eq(repoChanges.burrowId, burrowId),
        eq(repoChanges.githubRepoId, ref.githubRepoId),
        gte(repoChanges.landedAt, new Date(since.getTime() - 86_400_000)),
      ),
    );
  const known = new Set(kept.map((k) => k.sha));
  const commits = new Map<string, { parents: string[]; at: string; commit: GhCommit }>();
  const chain: string[] = [];
  let next: string | null = head.data;
  for (let page = 1; next && page <= PAGES_MAX && chain.length < NEW_CHANGES_MAX; page++) {
    const list = await adapter.listCommits(ref.repo, {
      sha: branch,
      since: since.toISOString(),
      limit: 100,
      page,
    });
    for (const c of list)
      commits.set(c.sha, { parents: c.parents ?? [], at: c.committedAt ?? c.at, commit: c });
    const walked = walkFirstParents(next, commits, { known: (s) => known.has(s), since: since.getTime() });
    chain.push(...walked.chain);
    next = walked.next;
    if (list.length < 100) break;
  }
  const fresh = chain.slice(0, NEW_CHANGES_MAX);
  if (fresh.length) await keepChanges(services, adapter, burrowId, ref, branch, fresh, commits, opts);
  // Only a walk that kept what it found moves on from this head.
  st.branchEtag = head.etag;
  return fresh.length;
}

async function keepChanges(
  services: Services,
  adapter: GitHubAdapter,
  burrowId: string,
  ref: RepoRef,
  branch: string,
  shas: readonly string[],
  commits: ReadonlyMap<string, { at: string; commit: GhCommit }>,
  opts: { window: DayWindow; betaBox: boolean },
): Promise<void> {
  const prs = await mapLimit(shas, READS_AT_ONCE, (sha) =>
    adapter
      .commitPulls(ref.repo, sha)
      .then((list) => landedThrough(list, branch))
      .catch(() => null),
  );
  const clues = shas.map((sha, i) => {
    const pr = prs[i] ?? null;
    const message = commits.get(sha)?.commit.message ?? '';
    return { sha, branch: pr?.headRef ?? mergedBranchOf(message), prNumber: pr?.number ?? null };
  });
  const bugfix = await bugfixChanges(services.db, burrowId, ref.repo, opts.window.weekStart, clues);
  const beta = ref.whombat && opts.betaBox;
  const now = services.clock();
  const rows = await mapLimit(shas, READS_AT_ONCE, async (sha, i) => {
    const c = commits.get(sha);
    const pr = prs[i] ?? null;
    const message = c?.commit.message ?? '';
    const signal = kindOfSignals({
      bugfixWork: bugfix.has(sha),
      labels: pr?.labels ?? [],
      titles: [pr?.title, message],
    });
    // Files only where they are needed: for Dusty's reading, or to know whether it reaches a Beta Whombat.
    const files = !signal || beta ? await readFiles(adapter, ref, sha) : null;
    const row: typeof repoChanges.$inferInsert = {
      burrowId,
      githubRepoId: ref.githubRepoId,
      sha,
      repo: ref.repo,
      landedAt: new Date(c?.at ?? now.toISOString()),
      title: (message || sha.slice(0, 7)).slice(0, 300),
      prNumber: pr?.number ?? null,
      prTitle: pr?.title?.slice(0, 300) ?? null,
      branch: clues[i]?.branch ?? null,
      labels: (pr?.labels ?? []).slice(0, 20),
      paths: files?.paths ?? null,
      pathsMore: files?.pathsMore ?? 0,
      whatsNew: files?.whatsNew ?? null,
      kind: (signal?.kind ?? null) as CodeChangeKind | null,
      kindFrom: (signal?.from ?? null) as CodeKindSource | null,
      runtime: files?.runtime ?? null,
      readAt: now,
    };
    return row;
  });
  for (let i = 0; i < rows.length; i += 100) {
    const part = rows.slice(i, i + 100);
    await dbWrite(services.db, (w) => w.insert(repoChanges).values(part).onConflictDoNothing());
  }
  if (rows.some((r) => !r.kind)) void nudgeCodeKinds(services, burrowId);
}

/* Issues ---------------------------------------------------------------------------------------------------------- */

async function readIssues(
  services: Services,
  adapter: GitHubAdapter,
  burrowId: string,
  ref: RepoRef,
  st: RepoReads,
  window: DayWindow,
): Promise<void> {
  const tz = window.timeZone;
  const kept = await services.db
    .select({ day: repoDays.day, timeZone: repoDays.timeZone, complete: repoDays.complete })
    .from(repoDays)
    .where(
      and(
        eq(repoDays.burrowId, burrowId),
        eq(repoDays.githubRepoId, ref.githubRepoId),
        inArray(repoDays.day, window.days),
      ),
    );
  const byDay = new Map(kept.filter((r) => r.timeZone === tz).map((r) => [r.day, r]));
  const firstOpen = window.days.find((d) => !byDay.get(d)?.complete) ?? window.day;
  const open = window.days.slice(window.days.indexOf(firstOpen));
  const since = startOfDay(firstOpen, tz).toISOString();
  const etag = st.issues?.since === since ? st.issues.etag : null;
  const startedAt = services.clock();
  const res = await adapter.closedIssues(ref.repo, since, etag);
  // A day read after it ended is read in full: it is never read again.
  const ended = (day: string) => startOfDay(addDays(day, 1), tz).getTime() <= startedAt.getTime();
  const grouped = new Map<string, { number: number; title: string; closedAt: string }[]>();
  if (res.modified)
    for (const issue of res.data) {
      if (issue.stateReason !== 'completed' || !issue.closedAt) continue;
      const at = new Date(issue.closedAt);
      if (!Number.isFinite(at.getTime()) || at.toISOString() < since) continue;
      const day = dayOf(at, tz);
      if (!open.includes(day)) continue;
      const list = grouped.get(day) ?? [];
      list.push({ number: issue.number, title: issue.title.slice(0, 300), closedAt: at.toISOString() });
      grouped.set(day, list);
    }
  await dbWrite(services.db, (w) =>
    w.transaction(async (tx) => {
      for (const day of open) {
        const values = {
          burrowId,
          githubRepoId: ref.githubRepoId,
          day,
          timeZone: tz,
          issues: grouped.get(day) ?? [],
          complete: ended(day),
          readAt: startedAt,
        };
        // Unchanged on GitHub: what was kept stands; only whether the day is over now moves.
        const keep = !res.modified && byDay.has(day);
        await tx
          .insert(repoDays)
          .values(values)
          .onConflictDoUpdate({
            target: [repoDays.burrowId, repoDays.githubRepoId, repoDays.day],
            set: keep
              ? { complete: values.complete, readAt: startedAt }
              : { issues: values.issues, complete: values.complete, timeZone: tz, readAt: startedAt },
          });
      }
    }),
  );
  st.issues = { since, etag: res.modified ? res.etag : etag, at: startedAt.getTime() };
}

/* Reached Beta ---------------------------------------------------------------------------------------------------- */

/** Earlier builds kept for Reached Beta: about a month of Beta releases. */
const BUILDS_MAX = 200;
/** The most compares one Beta check makes to tell which earlier build first had a change. */
const EARLIER_COMPARES_MAX = 20;

/**
 * The builds this Whombat ran, oldest first and the running one last: each release's first start here, and its commit
 * once releases kept it. The running build without a release record started when this process did.
 */
async function buildsRun(services: Services, buildSha: string): Promise<BuildRun[]> {
  const id = services.config.WHOMBAT_RELEASE_ID?.trim() || null;
  const [me] = id
    ? await services.db
        .select({ at: runtimeReleases.firstStartedAt })
        .from(runtimeReleases)
        .where(eq(runtimeReleases.releaseId, id))
    : [];
  const start = me?.at ?? BOOT_AT;
  // Only those that started before this one: one that started later and isn't running was gone back from.
  const earlier = await services.db
    .select({
      start: runtimeReleases.firstStartedAt,
      version: runtimeReleases.version,
      runs: runtimeReleases.runs,
    })
    .from(runtimeReleases)
    .where(lt(runtimeReleases.firstStartedAt, start))
    .orderBy(desc(runtimeReleases.firstStartedAt))
    .limit(BUILDS_MAX);
  return [
    ...earlier.reverse().map((r) => ({ start: r.start, commit: r.runs?.commit ?? null, version: r.version })),
    { start, commit: buildSha, version: buildInfo().version },
  ];
}

async function readBeta(
  services: Services,
  adapter: GitHubAdapter,
  burrowId: string,
  ref: RepoRef,
  window: DayWindow,
): Promise<void> {
  const { buildSha } = buildFacts(services);
  if (!buildSha) return;
  const rows = await services.db
    .select({
      sha: repoChanges.sha,
      landedAt: repoChanges.landedAt,
      runtime: repoChanges.runtime,
      paths: repoChanges.paths,
    })
    .from(repoChanges)
    .where(
      and(
        eq(repoChanges.burrowId, burrowId),
        eq(repoChanges.githubRepoId, ref.githubRepoId),
        gte(repoChanges.landedAt, window.weekStart),
        isNull(repoChanges.betaAt),
      ),
    )
    .orderBy(desc(repoChanges.landedAt))
    .limit(NEW_CHANGES_MAX);
  // Whether each changes what a Whombat runs, read once: one that doesn't never reaches Beta by itself.
  for (const row of rows) {
    if (row.runtime !== null) continue;
    const files = await readFiles(adapter, ref, row.sha);
    row.runtime = files?.runtime ?? null;
    if (!files) continue;
    await dbWrite(services.db, (w) =>
      w
        .update(repoChanges)
        .set({
          runtime: files.runtime,
          ...(row.paths === null
            ? { paths: files.paths, pathsMore: files.pathsMore, whatsNew: files.whatsNew }
            : {}),
        })
        .where(
          and(
            eq(repoChanges.burrowId, burrowId),
            eq(repoChanges.githubRepoId, ref.githubRepoId),
            eq(repoChanges.sha, row.sha),
          ),
        ),
    );
  }
  const waiting = rows.filter((r) => r.runtime === true);
  if (!waiting.length) return;
  // Newest first along the first parents: once a build contains one, it contains every older one, so the first one it
  // contains is found by halving.
  const has = async (sha: string, commit: string) => {
    if (sameSha(sha, commit)) return true;
    const status = await adapter.compareStatus(ref.repo, sha, commit).catch(() => null);
    return status === null || status === 'unknown' ? null : status === 'ahead' || status === 'identical';
  };
  let lo = 0;
  let hi = waiting.length;
  for (let asked = 0; lo < hi && asked < COMPARES_MAX; asked++) {
    const mid = Math.floor((lo + hi) / 2);
    if (await has((waiting[mid] as { sha: string }).sha, buildSha)) hi = mid;
    else lo = mid + 1;
  }
  if (lo !== hi || lo >= waiting.length) return;
  // Each is dated by the build that first brought it, which may be an earlier one than this: a week read for the
  // first time, or read again after builds nobody looked during.
  const builds = await buildsRun(services, buildSha);
  const first = await firstBuilds(waiting.slice(lo), builds, has, EARLIER_COMPARES_MAX);
  for (const [index, build] of builds.entries()) {
    const reached = [...first].filter(([, b]) => b === index).map(([sha]) => sha);
    if (!reached.length) continue;
    await dbWrite(services.db, (w) =>
      w
        .update(repoChanges)
        .set({
          // A build can't bring a change before it landed.
          betaAt: sql`greatest(${build.start.toISOString()}::timestamptz, ${repoChanges.landedAt})`,
          betaVersion: build.version.slice(0, 40),
        })
        .where(
          and(
            eq(repoChanges.burrowId, burrowId),
            eq(repoChanges.githubRepoId, ref.githubRepoId),
            inArray(repoChanges.sha, reached),
            isNull(repoChanges.betaAt),
          ),
        ),
    );
  }
}

/* One repository ---------------------------------------------------------------------------------------------------- */

/** Today's row says when GitHub was last read for the repository (`CodeToday.asOf`). */
async function readNow(services: Services, burrowId: string, ref: RepoRef, window: DayWindow, at: Date) {
  await dbWrite(services.db, (w) =>
    w
      .insert(repoDays)
      .values({
        burrowId,
        githubRepoId: ref.githubRepoId,
        day: window.day,
        timeZone: window.timeZone,
        issues: [],
        complete: false,
        readAt: at,
      })
      .onConflictDoUpdate({
        target: [repoDays.burrowId, repoDays.githubRepoId, repoDays.day],
        set: { readAt: at },
      }),
  );
}

export interface RefreshOptions {
  window: DayWindow;
  /** This Whombat follows Beta. */
  betaBox: boolean;
  /** Read now, however recently it was read (tests, a person's refresh). */
  force?: boolean;
}

/**
 * Reads a repository's numbers from GitHub when they are due (one read at a time per repository): its default branch
 * and Beta every few minutes, its issues every 15. Whether anything was read.
 */
export async function refreshRepoNumbers(
  services: Services,
  burrowId: string,
  ref: RepoRef,
  opts: RefreshOptions,
): Promise<boolean> {
  const adapter = services.github.adapter;
  if (!adapter || services.schemaAccess !== 'read-write' || services.maintenance.held) return false;
  const st = readsOf(services, burrowId, ref.githubRepoId);
  if (st.running) {
    const was = await st.running;
    if (!opts.force) return was;
  }
  const run = githubScope.run({ burrowId }, () => readRepo(services, adapter, burrowId, ref, st, opts));
  st.running = run;
  try {
    return await run;
  } finally {
    if (st.running === run) st.running = null;
  }
}

async function readRepo(
  services: Services,
  adapter: GitHubAdapter,
  burrowId: string,
  ref: RepoRef,
  st: RepoReads,
  opts: RefreshOptions,
): Promise<boolean> {
  const now = services.clock().getTime();
  const rate = adapter.rateLimit();
  if (rate.remaining !== null && rate.remaining < RATE_RESERVE && (rate.resetAt ?? 0) > Date.now())
    return false;
  const log = (what: string, err: unknown) => {
    if (err instanceof GitHubNotConnectedError || err instanceof GitHubRateLimitedError) return;
    services.log.info({ err: String(err).slice(0, 200), repo: ref.repo }, `code numbers: ${what} not read`);
  };
  let read = false;
  if (opts.force || now - st.landedAt >= READ_EVERY_MS) {
    try {
      await readLanded(services, adapter, burrowId, ref, st, opts);
      st.landedAt = now;
      read = true;
    } catch (err) {
      log('landed changes', err);
      if (err instanceof GitHubNotConnectedError) return false;
      st.landedAt = Math.max(1, now - READ_EVERY_MS + RETRY_MS);
    }
  }
  if (opts.force || !st.issues || now - st.issues.at >= ISSUES_EVERY_MS) {
    try {
      await readIssues(services, adapter, burrowId, ref, st, opts.window);
      read = true;
    } catch (err) {
      log('issues', err);
      st.issues = {
        since: st.issues?.since ?? '',
        etag: st.issues?.etag ?? null,
        at: Math.max(1, now - ISSUES_EVERY_MS + RETRY_MS),
      };
    }
  }
  if (ref.whombat && opts.betaBox && (opts.force || now - st.betaAt >= READ_EVERY_MS)) {
    try {
      await readBeta(services, adapter, burrowId, ref, opts.window);
      st.betaAt = now;
    } catch (err) {
      log('beta', err);
      st.betaAt = Math.max(1, now - READ_EVERY_MS + RETRY_MS);
    }
  }
  if (read) await readNow(services, burrowId, ref, opts.window, new Date(now));
  return read;
}
