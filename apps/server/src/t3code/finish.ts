/**
 * Jobs with a finish line (docs/decisions/factory.md): once a thread's run ended with its work, Whombat checks for
 * itself, never on the thread's word alone, that its pull request is open, that its merge is on the main branch, and that
 * this Whombat runs a build with it, and wakes the agent when that moves.
 */
import type { UpdateFacts } from '@whombat/control-contracts/local';
import type { T3FinishLine, T3FinishState, T3FinishUpdate, T3ThreadUpdate } from '@whombat/core';
import { and, asc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import {
  catalogConnections,
  type T3WatchFinish,
  type T3WatchRow,
  t3WatchColumns,
  t3Watches,
} from '../db/schema/index';
import { dbWrite } from '../db/writes';
import { type CompareStatus, type GhCommit, type GhPullRequest, GitHubError } from '../github/adapter';
import { githubScope } from '../managed/providers/github-adapter';
import { updateChannelOf } from '../managed/update-channel';
import { currentUpdateFacts } from '../managed/update-inbox';
import type { Services } from '../services';
import { buildInfo } from '../version';
import { t3ThreadMoved } from './follow';
import { progressOf, type T3Progress } from './progress';
import { finishKey } from './threads';

/**
 * This Whombat's own repository. A Whombat can only confirm that work reached Beta by checking whether its own running
 * build commit contains the merge, which only holds for changes in this repository; any other repository ends at
 * `landed_only` on a `beta` finish line.
 */
export const OWN_REPOSITORY = 'CybexBV/whombat';

/** Each job's finish line is checked on GitHub at most this often. */
export const FINISH_CHECK_EVERY_MS = 3 * 60_000;
/** At most this many jobs' finish lines are checked in one watcher pass. */
export const FINISH_PER_PASS = 5;
/** Stop checking a job that still hasn't landed this long after its run ended, and tell the agent once. */
export const NOT_LANDED_STOP_MS = 24 * 3_600_000;
/** Flag a Beta release as late when this box still doesn't run the merge this long after it landed. */
export const RELEASE_LATE_MS = 3 * 3_600_000;
/** Stop checking a landed `beta` job quietly this long after it landed. */
export const BETA_STOP_MS = 7 * 86_400_000;
/** Bound for the quick check at the run's end so it never delays the `finished` wake. */
export const FINISH_AT_END_TIMEOUT_MS = 10_000;

/** Optional seams used by tests to control build commit, update facts, channel, boot time and timeout. */
export interface FinishCheckOptions {
  buildSha?: () => string | null;
  updateFacts?: () => UpdateFacts | null;
  channel?: () => Promise<'development' | 'production' | null>;
  bootAt?: number;
  timeoutMs?: number;
}

const overrides = new WeakMap<Services, FinishCheckOptions>();
/** First pass time per server instance: jobs checked before a restart are re-checked on the first pass after start. */
const bootTimes = new WeakMap<Services, number>();

/** Tests: register per-services overrides for finish-line checks (pass null to clear). */
export function useFinishOverridesForTests(services: Services, opts: FinishCheckOptions | null): void {
  if (opts) overrides.set(services, opts);
  else overrides.delete(services);
}

/** The commit this box runs and its update channel, through the tests' seams when set (projects read them too). */
export function buildFacts(services: Services): {
  buildSha: string | null;
  channel: () => Promise<'development' | 'production' | null>;
} {
  const opts = overrides.get(services) ?? {};
  return {
    buildSha: opts.buildSha ? opts.buildSha() : buildInfo().gitSha,
    channel: () => (opts.channel ? opts.channel() : updateChannelOf(services)),
  };
}

/** Tests: reset the remembered start time for `services` to simulate a process restart. */
export function resetFinishBootForTests(services: Services, at?: number): void {
  if (at === undefined) bootTimes.delete(services);
  else bootTimes.set(services, at);
}

/* Runtime path rule (derived from appliance/nix/lib/sources.nix) ----------------------------------------------------- */

/** Exact files copied into `sources.runtime` or `sources.web`. */
const RUNTIME_EXACT_FILES = new Set([
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'LICENSE',
  'THIRD_PARTY_NOTICES.md',
  'scripts/scan-artifacts.sh',
  'scripts/guards.sh',
  'docs/changelog.md',
  'contracts/conformance/package.json',
  'scripts/package/package.json',
]);

/** Root files known not to be part of `sources.runtime` or `sources.web`. */
const NON_RUNTIME_ROOT_FILES = new Set([
  'README.md',
  'CLAUDE.md',
  'AGENTS.md',
  'ARCHITECTURE.md',
  'DECISIONS.md',
  'CONTRIBUTING.md',
  'CODE_OF_CONDUCT.md',
  'SECURITY.md',
  'TRADEMARKS.md',
  'biome.json',
  'docker-compose.yml',
  'vitest.config.ts',
  'vitest.coverage.config.ts',
  '.gitignore',
  '.gitleaks.toml',
  '.trufflehog-exclude.txt',
  '.fast-test.json',
  '.env.example',
]);

/** Known directories whose contents (bar exact manifest exceptions above) are never part of the box's runtime. */
const NON_RUNTIME_PREFIXES = [
  'appliance/',
  'hosts/',
  'docs/',
  'apps/mobile/',
  'apps/widget/',
  'apps/web/visual/',
  'contracts/',
  'ci/',
  '.github/',
  'examples/',
];

/** Trees copied into `sources.runtime` or `sources.web` with `sources.nix`'s `skipped` filter. */
const FILTERED_RUNTIME_PREFIXES = [
  'apps/server/',
  'apps/runner/',
  'apps/agent-net/',
  'apps/cli/',
  'apps/web/',
  'packages/',
  'scripts/package/',
  'tools/visual/',
];

/** Directory names `sources.nix` skips in runtime and web copies. */
const SKIPPED_SEGMENTS = new Set(['node_modules', 'dist', 'dist-hosted', 'test', '__tests__']);
/** File suffixes `sources.nix` skips in runtime and web copies. */
const SKIPPED_FILE = /\.(test|spec|stories)\.tsx?$/;

function isSkippedInRuntimeTree(path: string): boolean {
  const segments = path.split('/');
  const base = segments.at(-1) ?? '';
  if (SKIPPED_FILE.test(base)) return true;
  return segments.some((seg) => SKIPPED_SEGMENTS.has(seg) || seg.startsWith('e2e-'));
}

/**
 * Whether changing `rawPath` changes the box's `whombat-runtime` bundle (which carries `buildInfo().gitSha`), derived
 * from `appliance/nix/lib/sources.nix`. Conservative: any path not recognised as non-runtime counts as runtime so a
 * new runtime directory isn't silently marked `landed_only`.
 */
export function isRuntimePath(rawPath: string): boolean {
  const p = rawPath.replace(/^(?:\.\/+|\/+)/, '');
  if (!p) return false;
  if (RUNTIME_EXACT_FILES.has(p)) return true;
  if (/^tsconfig[^/]*\.json$/.test(p)) return true;
  if (/^(?:apps|packages|tools)\/[^/]+\/package\.json$/.test(p)) return true;
  // Patches and the Hermes plugin are copied whole into the runtime (nothing skipped).
  if (p.startsWith('patches/') || p.startsWith('packages/hermes-whombat/')) return true;
  if (NON_RUNTIME_PREFIXES.some((prefix) => p.startsWith(prefix))) return false;
  if (p.startsWith('scripts/') && !p.startsWith('scripts/package/')) return false;
  if (p.startsWith('tools/') && !p.startsWith('tools/visual/')) return false;
  if (!p.includes('/') && NON_RUNTIME_ROOT_FILES.has(p)) return false;
  if (FILTERED_RUNTIME_PREFIXES.some((prefix) => p.startsWith(prefix))) return !isSkippedInRuntimeTree(p);
  // Unknown top-level path or file: conservative default counts as runtime.
  return true;
}

/**
 * Whether a merge's changed files affect the box's runtime build. Conservative: an unknown or truncated file list
 * counts as affecting the runtime.
 */
export function affectsRuntime(files: readonly string[] | null, truncated = false): boolean {
  if (files === null || truncated) return true;
  return files.some(isRuntimePath);
}

/* Pure helpers and decision function --------------------------------------------------------------------------------- */

export const isOwnRepository = (repo: string | null | undefined): boolean =>
  typeof repo === 'string' && repo.toLowerCase() === OWN_REPOSITORY.toLowerCase();

const sanitizeCommit = (sha: string | null | undefined): string | null =>
  typeof sha === 'string' && sha.length >= 7 && sha.length <= 64 ? sha : null;

function isoOrNull(v: string | null | undefined): string | null {
  if (!v) return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * Finds the newest commit on the default branch made at or after `armedAt` whose subject starts with
 * `Merge branch '<branch>'`, which is how `land` merges a thread's branch into main.
 */
export function findBranchMerge(
  commits: readonly GhCommit[],
  branch: string,
  armedAt: Date,
): GhCommit | null {
  const name = branch.trim();
  if (!name) return null;
  const prefix = `Merge branch '${name}'`;
  const minMs = armedAt.getTime();
  for (const commit of commits) {
    if (!commit.message.startsWith(prefix)) continue;
    const at = Date.parse(commit.committedAt ?? commit.at);
    if (!Number.isFinite(at) || at < minMs) continue;
    return commit;
  }
  return null;
}

export interface FinishDecisionInput {
  line: T3FinishLine;
  repo: string | null;
  github: {
    pr: 'open' | 'merged' | 'closed' | 'none';
    mergeCommit: string | null;
    /** Paths changed by the merge; omit when a prior check already confirmed it affects the runtime. */
    changedFiles?: readonly string[] | null;
    changedFilesTruncated?: boolean;
    /** `compareStatus(repo, mergeCommit, buildSha)`. */
    buildCompare?: CompareStatus | null;
  };
  buildSha: string | null;
  channel: 'development' | 'production' | null;
  updateFacts: UpdateFacts | null;
  prev: T3WatchFinish | null;
  runEndedAt: Date | null;
  now: Date;
}

export interface FinishDecision {
  state: T3FinishState;
  commit: string | null;
  landedAt: string | null;
  until: string | null;
  /** Whether the agent should be woken for this state (given `prev?.told` and the 24-hour rule). */
  tell: boolean;
  /** True once no further periodic checks are needed (after any wake is sent). */
  terminal: boolean;
  /** True when a `beta` job hit the 7-day cap after landing and stops without waking the agent. */
  quietStop: boolean;
}

function notLandedDecision(input: FinishDecisionInput): FinishDecision {
  const atStop =
    input.runEndedAt !== null && input.now.getTime() - input.runEndedAt.getTime() >= NOT_LANDED_STOP_MS;
  return {
    state: 'not_landed',
    commit: null,
    landedAt: null,
    until: null,
    tell: atStop && input.prev?.told !== 'not_landed',
    terminal: atStop,
    quietStop: false,
  };
}

/**
 * Decides where a job's finish line stands from GitHub's answers, this Whombat's build commit, the manager's update
 * facts and the times. Pure: never throws and never regresses a landed `beta` job back to an earlier waiting state.
 */
export function decideFinish(input: FinishDecisionInput): FinishDecision {
  const commit = sanitizeCommit(input.github.mergeCommit) ?? sanitizeCommit(input.prev?.commit);
  const merged = commit !== null || input.github.pr === 'merged';
  const landedAt = merged ? (input.prev?.landedAt ?? input.now.toISOString()) : null;
  const told = input.prev?.told;

  if (input.line === 'pr') {
    if (merged)
      return {
        state: 'landed',
        commit,
        landedAt,
        until: null,
        tell: told !== 'landed',
        terminal: true,
        quietStop: false,
      };
    if (input.github.pr === 'open')
      return {
        state: 'pr_ready',
        commit: null,
        landedAt: null,
        until: null,
        tell: told !== 'pr_ready',
        terminal: true,
        quietStop: false,
      };
    return notLandedDecision(input);
  }

  if (input.line === 'landed') {
    if (merged)
      return {
        state: 'landed',
        commit,
        landedAt,
        until: null,
        tell: told !== 'landed',
        terminal: true,
        quietStop: false,
      };
    return notLandedDecision(input);
  }

  // `beta` line.
  if (!merged) return notLandedDecision(input);

  const landedOnly = (): FinishDecision => ({
    state: 'landed_only',
    commit,
    landedAt,
    until: null,
    tell: told !== 'landed_only',
    terminal: true,
    quietStop: false,
  });

  if (!isOwnRepository(input.repo)) return landedOnly();
  if (input.channel === 'production') return landedOnly();
  if (
    input.github.changedFiles !== undefined &&
    !affectsRuntime(input.github.changedFiles, input.github.changedFilesTruncated)
  )
    return landedOnly();

  const sameBuild =
    commit !== null && input.buildSha !== null && commit.toLowerCase() === input.buildSha.toLowerCase();
  if (sameBuild || input.github.buildCompare === 'ahead' || input.github.buildCompare === 'identical')
    return {
      state: 'in_beta',
      commit,
      landedAt,
      until: null,
      tell: told !== 'in_beta',
      terminal: true,
      quietStop: false,
    };

  const landedMs = landedAt ? Date.parse(landedAt) : input.now.getTime();
  const sinceLanded = Number.isFinite(landedMs) ? input.now.getTime() - landedMs : 0;
  if (sinceLanded >= BETA_STOP_MS)
    return {
      state: input.prev?.state ?? 'release_late',
      commit,
      landedAt,
      until: null,
      tell: false,
      terminal: true,
      quietStop: true,
    };

  if (input.updateFacts?.waiting?.reason === 'window') {
    // Do not step back from `release_late` to `release_waits` so no state is ever told twice.
    if (input.prev?.state === 'release_late')
      return {
        state: 'release_late',
        commit,
        landedAt,
        until: null,
        tell: told !== 'release_late',
        terminal: false,
        quietStop: false,
      };
    return {
      state: 'release_waits',
      commit,
      landedAt,
      until: isoOrNull(input.updateFacts.waiting.until),
      tell: told !== 'release_waits',
      terminal: false,
      quietStop: false,
    };
  }

  if (sinceLanded >= RELEASE_LATE_MS)
    return {
      state: 'release_late',
      commit,
      landedAt,
      until: null,
      tell: told !== 'release_late',
      terminal: false,
      quietStop: false,
    };

  // While a window wait clears briefly during install, keep `release_waits` instead of re-telling `landed`.
  if (input.prev?.state === 'release_waits')
    return {
      state: 'release_waits',
      commit,
      landedAt,
      until: input.prev.until ?? null,
      tell: told !== 'release_waits',
      terminal: false,
      quietStop: false,
    };
  if (input.prev?.state === 'release_late')
    return {
      state: 'release_late',
      commit,
      landedAt,
      until: null,
      tell: told !== 'release_late',
      terminal: false,
      quietStop: false,
    };

  return {
    state: 'landed',
    commit,
    landedAt,
    until: null,
    tell: told !== 'landed',
    terminal: false,
    quietStop: false,
  };
}

/* GitHub inspection -------------------------------------------------------------------------------------------------- */

function parsePrFromUrls(
  urls: readonly string[] | null | undefined,
): { repo: string; number: number } | null {
  for (const url of urls ?? []) {
    const m = /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/i.exec(url);
    if (m?.[1] && m[2]) return { repo: m[1], number: Number(m[2]) };
  }
  return null;
}

/** Pull request for `branch` that belongs to this job: one merged after `armedAt`, else an open one. */
function pickBranchPr(prs: readonly GhPullRequest[], armedAt: Date): GhPullRequest | null {
  const minMs = armedAt.getTime() - 60_000;
  for (const pr of prs) {
    if (!pr.merged) continue;
    const at = Date.parse(pr.mergedAt ?? pr.updatedAt ?? '');
    if (Number.isFinite(at) && at >= minMs) return pr;
  }
  return prs.find((pr) => pr.state === 'open') ?? null;
}

function sameFinish(finish: T3WatchFinish | null | undefined) {
  return finish === null || finish === undefined
    ? isNull(t3Watches.finish)
    : sql`${t3Watches.finish} = ${JSON.stringify(finish)}::jsonb`;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('finish check timed out')), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function inspectFinish(
  services: Services,
  watch: T3WatchRow,
  progress: T3Progress,
  prev: T3WatchFinish | null,
  now: Date,
  opts: FinishCheckOptions,
): Promise<FinishDecision> {
  const line = watch.finishLine as T3FinishLine;
  const adapter = services.github.adapter;
  const prRef = progress.pullRequest
    ? { repo: progress.pullRequest.repo, number: progress.pullRequest.number }
    : parsePrFromUrls(watch.prs);
  const repo = (prRef?.repo || watch.repo || '').trim();
  const hasRepo = repo.includes('/');
  const branch = progress.branch?.trim() || null;
  const buildSha = opts.buildSha ? opts.buildSha() : buildInfo().gitSha;
  const updateFacts = opts.updateFacts ? opts.updateFacts() : currentUpdateFacts();
  const readChannel = () => (opts.channel ? opts.channel() : updateChannelOf(services));

  // Already confirmed landed on a prior check: skip re-searching PRs/commits and only re-check the build.
  if (
    prev?.commit &&
    (prev.state === 'landed' || prev.state === 'release_waits' || prev.state === 'release_late')
  ) {
    if (line !== 'beta' || !isOwnRepository(repo))
      return decideFinish({
        line,
        repo: hasRepo ? repo : null,
        github: { pr: 'none', mergeCommit: prev.commit },
        buildSha,
        channel: null,
        updateFacts,
        prev,
        runEndedAt: watch.runEndedAt,
        now,
      });
    const channel = await readChannel();
    if (channel === 'production')
      return decideFinish({
        line,
        repo,
        github: { pr: 'none', mergeCommit: prev.commit },
        buildSha,
        channel,
        updateFacts,
        prev,
        runEndedAt: watch.runEndedAt,
        now,
      });
    let buildCompare: CompareStatus | null = null;
    if (buildSha) {
      if (buildSha.toLowerCase() === prev.commit.toLowerCase()) buildCompare = 'identical';
      else if (adapter && hasRepo)
        buildCompare = await githubScope.run({ burrowId: watch.burrowId }, () =>
          adapter.compareStatus(repo, prev.commit as string, buildSha),
        );
    }
    return decideFinish({
      line,
      repo,
      github: { pr: 'none', mergeCommit: prev.commit, buildCompare },
      buildSha,
      channel,
      updateFacts,
      prev,
      runEndedAt: watch.runEndedAt,
      now,
    });
  }

  if (!adapter || !hasRepo)
    return decideFinish({
      line,
      repo: hasRepo ? repo : null,
      github: { pr: 'none', mergeCommit: null },
      buildSha,
      channel: null,
      updateFacts,
      prev,
      runEndedAt: watch.runEndedAt,
      now,
    });

  return githubScope.run({ burrowId: watch.burrowId }, async () => {
    let prState: 'open' | 'merged' | 'closed' | 'none' = 'none';
    let mergeCommit: string | null = null;
    let mergedPr: GhPullRequest | null = null;

    if (prRef) {
      const prRepo = prRef.repo || repo;
      const ghPr = await adapter.getPullRequest(prRepo, prRef.number).catch((err: unknown) => {
        if (err instanceof GitHubError && err.status === 404) return null;
        throw err;
      });
      // A thread keeps its linked pull request for life: one merged before this job was handed over is an earlier
      // job's, never proof that this one landed.
      const mergedBefore =
        ghPr?.merged === true && Date.parse(ghPr.mergedAt ?? '') < watch.armedAt.getTime() - 60_000;
      if (ghPr && !mergedBefore) {
        if (ghPr.merged) {
          prState = 'merged';
          mergeCommit = ghPr.mergeCommitSha;
          mergedPr = ghPr;
        } else if (ghPr.state === 'open') prState = 'open';
        else prState = 'closed';
      }
      if (line !== 'pr' && !mergeCommit && branch) {
        const commits = await adapter.listCommits(repo, { since: watch.armedAt.toISOString(), limit: 100 });
        mergeCommit = findBranchMerge(commits, branch, watch.armedAt)?.sha ?? null;
      }
    } else if (branch) {
      const [prs, commits] = await Promise.all([
        adapter.pullRequestsForBranch(repo, branch),
        line !== 'pr'
          ? adapter.listCommits(repo, { since: watch.armedAt.toISOString(), limit: 100 })
          : Promise.resolve([]),
      ]);
      const picked = pickBranchPr(prs, watch.armedAt);
      if (picked) {
        if (picked.merged) {
          prState = 'merged';
          mergedPr = picked;
          mergeCommit =
            picked.mergeCommitSha ??
            (await adapter.getPullRequest(repo, picked.number).catch(() => null))?.mergeCommitSha ??
            null;
        } else if (picked.state === 'open') prState = 'open';
      }
      if (line !== 'pr' && !mergeCommit)
        mergeCommit = findBranchMerge(commits, branch, watch.armedAt)?.sha ?? null;
    }

    let channel: 'development' | 'production' | null = null;
    let changedFiles: readonly string[] | null | undefined;
    let changedFilesTruncated = false;
    let buildCompare: CompareStatus | null = null;

    if (line === 'beta' && (mergeCommit || prState === 'merged') && isOwnRepository(repo)) {
      channel = await readChannel();
      if (channel !== 'production') {
        const readFiles = async (): Promise<{ files: string[] | null; truncated: boolean }> => {
          try {
            if (mergedPr) {
              const files = await adapter.listPullRequestFiles(repo, mergedPr.number);
              const truncated = mergedPr.changedFiles !== null && files.length < mergedPr.changedFiles;
              if (files.length || truncated || !mergeCommit)
                return { files: files.map((f) => f.path), truncated };
            }
            if (mergeCommit) {
              const res = await adapter.commitFiles(repo, mergeCommit);
              return res ? { files: res.files, truncated: res.truncated } : { files: null, truncated: false };
            }
            return { files: null, truncated: false };
          } catch {
            // Unreadable files: stay conservative and treat as runtime.
            return { files: null, truncated: false };
          }
        };
        const readCompare = async (): Promise<CompareStatus | null> => {
          if (!mergeCommit || !buildSha) return null;
          if (mergeCommit.toLowerCase() === buildSha.toLowerCase()) return 'identical';
          return adapter.compareStatus(repo, mergeCommit, buildSha);
        };
        const [filesRes, compared] = await Promise.all([readFiles(), readCompare()]);
        changedFiles = filesRes.files;
        changedFilesTruncated = filesRes.truncated;
        buildCompare = compared;
      }
    }

    return decideFinish({
      line,
      repo,
      github: {
        pr: prState,
        mergeCommit,
        ...(changedFiles !== undefined ? { changedFiles, changedFilesTruncated } : {}),
        buildCompare,
      },
      buildSha,
      channel,
      updateFacts,
      prev,
      runEndedAt: watch.runEndedAt,
      now,
    });
  });
}

/* Entry points ------------------------------------------------------------------------------------------------------- */

/**
 * Quick bounded check when a thread's run ends (`watch.ts` `#check`): returns the initial `T3FinishUpdate` for the
 * `finished` wake and records `t3_watches.finish` so the follower does not wake again for the same state. On any error
 * or timeout returns null (the wake says nothing of the finish) and lets the follower check at its next pass.
 */
export async function finishAtEnd(
  services: Services,
  watch: T3WatchRow,
  progress: T3Progress,
  options?: FinishCheckOptions,
): Promise<T3FinishUpdate | null> {
  if (!watch.finishLine || watch.goAheadSince) return null;
  const line = watch.finishLine;
  const now = services.clock();
  const opts = { ...overrides.get(services), ...options };
  const timeoutMs = opts.timeoutMs ?? FINISH_AT_END_TIMEOUT_MS;
  let decision: FinishDecision;
  try {
    decision = await withTimeout(inspectFinish(services, watch, progress, null, now, opts), timeoutMs);
  } catch (err) {
    // Unknown is not “not landed”: the wake says nothing of the finish, and the follower looks at its next pass.
    services.log.debug(
      { err: err instanceof Error ? err.message : String(err), threadId: watch.threadId },
      't3 watch: finish check at run end failed',
    );
    return null;
  }
  const stored: T3WatchFinish = {
    state: decision.state,
    ...(decision.commit ? { commit: decision.commit } : {}),
    ...(decision.landedAt ? { landedAt: decision.landedAt } : {}),
    ...(decision.until ? { until: decision.until } : {}),
    checkedAt: now.toISOString(),
    // The finished wake tells this state, `not_landed` too: nothing is told twice.
    told: decision.state,
  };
  await dbWrite(services.db, (w) =>
    w
      .update(t3Watches)
      .set({ finish: stored })
      .where(
        and(
          eq(t3Watches.connectionId, watch.connectionId),
          eq(t3Watches.threadId, watch.threadId),
          eq(t3Watches.armedAt, watch.armedAt),
        ),
      ),
  );
  return {
    line,
    state: decision.state,
    commit: decision.commit,
    until: decision.until,
  };
}

async function wakeFinish(
  services: Services,
  watch: T3WatchRow,
  handle: string,
  line: T3FinishLine,
  finish: T3WatchFinish,
  now: Date,
): Promise<void> {
  const update: T3ThreadUpdate = {
    connection: handle,
    threadId: watch.threadId,
    title: watch.title.slice(0, 160),
    event: 'finish',
    status: watch.status ?? 'completed',
    answer: null,
    requestId: null,
    questions: [],
    approval: null,
    url: watch.url ?? null,
    watching: [],
    reported: false,
    personSaid: [],
    card: false,
    plan: false,
    goOn: watch.goOn,
    finish: {
      line,
      state: finish.state,
      commit: sanitizeCommit(finish.commit),
      until: isoOrNull(finish.until),
    },
    at: now.toISOString(),
  };
  await services.pipeline.commit(
    t3ThreadMoved,
    {
      connectionId: watch.connectionId,
      threadId: watch.threadId,
      key: finishKey(finish.state),
      ends: false,
      update,
      result: null,
    },
    { burrowId: watch.burrowId, actorId: watch.agentId },
  );
}

/**
 * Each watcher pass: checks jobs with a finish line whose run ended and isn't at an end yet (at most `FINISH_PER_PASS`
 * per pass, each at most every `FINISH_CHECK_EVERY_MS`, except immediately on the first pass after a restart or to
 * deliver a wake that was held by a busy turn).
 */
export async function followFinishLines(services: Services, options?: FinishCheckOptions): Promise<void> {
  if (!services.github.adapter) return;
  const { db } = services;
  const now = services.clock();
  const opts = { ...overrides.get(services), ...options };
  let bootAt = opts.bootAt;
  if (bootAt === undefined) {
    const known = bootTimes.get(services);
    if (known !== undefined) bootAt = known;
    else {
      bootAt = now.getTime();
      bootTimes.set(services, bootAt);
    }
  }
  const checkBeforeIso = new Date(now.getTime() - FINISH_CHECK_EVERY_MS).toISOString();
  const bootAtIso = new Date(bootAt).toISOString();
  const notLandedCutoffIso = new Date(now.getTime() - NOT_LANDED_STOP_MS).toISOString();
  const betaCutoffIso = new Date(now.getTime() - BETA_STOP_MS).toISOString();

  const f = t3Watches.finish;
  const runTold = sql`(
    (${t3Watches.wakes} = true and (
      (case when ${t3Watches.told}->>'event' in ('finished', 'finish') and ${t3Watches.told}->>'at' is not null
        then (${t3Watches.told}->>'at')::timestamptz >= ${t3Watches.armedAt} else false end)
      or (${t3Watches.seenKey} like 'done:%' and ${t3Watches.state} = 'idle')
    ))
    or (${t3Watches.wakes} = false and ${t3Watches.state} = 'idle')
  )`;
  const stillWatching = sql`(
    ${f} is null
    or (${f}->>'state' = 'not_landed' and ${t3Watches.runEndedAt} > ${notLandedCutoffIso}::timestamptz)
    or (${t3Watches.finishLine} = 'beta' and ${f}->>'state' in ('landed', 'release_waits', 'release_late')
      and (${f}->>'landedAt' is null or ${f}->>'landedAt' > ${betaCutoffIso}))
  )`;
  const pendingWake = sql`(
    ${t3Watches.wakes} = true
    and ${f} is not null
    and ${f}->>'told' is distinct from ${f}->>'state'
    and (
      ${f}->>'state' in ('pr_ready', 'in_beta', 'landed_only')
      or (${f}->>'state' = 'landed' and ${t3Watches.finishLine} <> 'beta')
      or (${f}->>'state' = 'not_landed' and ${t3Watches.runEndedAt} <= ${notLandedCutoffIso}::timestamptz)
      or (${t3Watches.finishLine} = 'beta' and ${f}->>'state' in ('landed', 'release_waits', 'release_late')
        and (${f}->>'landedAt' is null or ${f}->>'landedAt' > ${betaCutoffIso}))
    )
  )`;
  const dueForCheck = sql`(
    ${f} is null
    or ${f}->>'checkedAt' is null
    or ${f}->>'checkedAt' <= ${checkBeforeIso}
    or ${f}->>'checkedAt' < ${bootAtIso}
  )`;

  const rows = await db
    .select({ watch: t3WatchColumns, handle: catalogConnections.handle })
    .from(t3Watches)
    .innerJoin(catalogConnections, eq(catalogConnections.id, t3Watches.connectionId))
    .where(
      and(
        isNotNull(t3Watches.finishLine),
        isNull(t3Watches.goAheadSince),
        isNotNull(t3Watches.runEndedAt),
        sql`${t3Watches.progress}->>'held' is null`,
        runTold,
        sql`((${stillWatching} and ${dueForCheck}) or ${pendingWake})`,
      ),
    )
    .orderBy(sql`${t3Watches.finish}->>'checkedAt' asc nulls first`, asc(t3Watches.armedAt))
    .limit(FINISH_PER_PASS);

  for (const row of rows) {
    try {
      await followOne(services, row.watch, row.handle, now, bootAt, opts);
    } catch (err) {
      services.log.warn(
        { err: err instanceof Error ? err.message : String(err), threadId: row.watch.threadId },
        't3 watch: finish line check failed',
      );
    }
  }
}

async function followOne(
  services: Services,
  watch: T3WatchRow,
  handle: string,
  now: Date,
  bootAt: number,
  opts: FinishCheckOptions,
): Promise<void> {
  const line = watch.finishLine;
  if (!line) return;
  const prev = watch.finish;
  const runEndedAt = watch.runEndedAt;
  const atNotLandedStop = runEndedAt !== null && now.getTime() - runEndedAt.getTime() >= NOT_LANDED_STOP_MS;
  const checkedMs = prev?.checkedAt ? Date.parse(prev.checkedAt) : Number.NaN;
  const dueForCheck =
    !prev ||
    !Number.isFinite(checkedMs) ||
    now.getTime() - checkedMs >= FINISH_CHECK_EVERY_MS ||
    checkedMs < bootAt;
  const alreadyTerminal =
    prev !== null &&
    (prev.state === 'pr_ready' ||
      prev.state === 'in_beta' ||
      prev.state === 'landed_only' ||
      (prev.state === 'landed' && line !== 'beta') ||
      (prev.state === 'not_landed' &&
        atNotLandedStop &&
        runEndedAt !== null &&
        Number.isFinite(checkedMs) &&
        checkedMs >= runEndedAt.getTime() + NOT_LANDED_STOP_MS));

  // Pending wake only (either already at a terminal state, or checked recently and waiting on a busy turn).
  if (alreadyTerminal || (!dueForCheck && !(prev?.state === 'not_landed' && atNotLandedStop))) {
    if (prev && watch.wakes && prev.told !== prev.state)
      await wakeFinish(services, watch, handle, line, prev, now);
    return;
  }

  const pk = and(eq(t3Watches.connectionId, watch.connectionId), eq(t3Watches.threadId, watch.threadId));
  let decision: FinishDecision;
  try {
    decision = await inspectFinish(services, watch, progressOf(watch.progress), prev, now, opts);
  } catch (err) {
    services.log.debug(
      { err: err instanceof Error ? err.message : String(err), threadId: watch.threadId },
      't3 watch: finish line GitHub check failed',
    );
    const bumped: T3WatchFinish = {
      ...(prev ?? { state: 'not_landed' }),
      checkedAt: now.toISOString(),
    };
    await dbWrite(services.db, (w) =>
      w
        .update(t3Watches)
        .set({ finish: bumped })
        .where(and(pk, eq(t3Watches.armedAt, watch.armedAt), sameFinish(prev))),
    );
    return;
  }

  const nextFinish: T3WatchFinish = {
    state: decision.state,
    ...(decision.commit ? { commit: decision.commit } : {}),
    ...(decision.landedAt ? { landedAt: decision.landedAt } : {}),
    ...(decision.until ? { until: decision.until } : {}),
    checkedAt: now.toISOString(),
    ...(prev?.told ? { told: prev.told } : {}),
  };
  const kept = await dbWrite(services.db, (w) =>
    w
      .update(t3Watches)
      .set({ finish: nextFinish })
      .where(and(pk, eq(t3Watches.armedAt, watch.armedAt), sameFinish(prev)))
      .returning({ threadId: t3Watches.threadId }),
  );
  if (!kept.length) return;
  if (watch.wakes && decision.tell && !decision.quietStop)
    await wakeFinish(services, watch, handle, line, nextFinish, now);
}
