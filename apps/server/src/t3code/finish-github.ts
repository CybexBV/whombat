/** The live GitHub evidence used both to report a job's progress and to decide whether to merge it. */
import { type Check, checksState } from '@whombat/core';
import type { T3WatchRow } from '../db/schema/index';
import type { GhPullRequest, GitHubAdapter } from '../github/adapter';
import { checkFromRun } from '../github/mirror';
import type { T3Progress } from './progress';

export type JobPull =
  | { state: 'unverified' | 'wrong_target' }
  | { state: 'changed'; earlierJob?: true }
  | {
      state: 'pr_closed' | 'pr_draft' | 'pr_open' | 'pr_waiting' | 'pr_failed' | 'pr_ready' | 'landed';
      repo: string;
      pr: GhPullRequest;
      checks: Check[];
      required: string[];
    };

export const fullCommit = (sha: string | null | undefined): sha is string =>
  typeof sha === 'string' && /^[a-f0-9]{40}$/i.test(sha);

/** Threads keep old links. GitHub reports the merge to the nearest second. */
export function earlierJob(pr: GhPullRequest, armedAt: Date): boolean {
  return pr.merged && Date.parse(pr.mergedAt ?? '') < Math.floor(armedAt.getTime() / 1000) * 1000;
}

export function jobPullRef(adapter: GitHubAdapter, url: string) {
  const match =
    /^https:\/\/(github\.com|github\.fake\.whombat\.local)\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)\/?(?:[?#].*)?$/i.exec(
      url,
    );
  if (!match?.[2] || (adapter.kind !== 'fake' && match[1]?.toLowerCase() !== 'github.com')) return null;
  const number = Number(match[3]);
  return Number.isSafeInteger(number) && number > 0 ? { repo: match[2], number, url } : null;
}

export async function jobDefaultBranch(adapter: GitHubAdapter, repo: string): Promise<string | null> {
  const project = await adapter.getRepo(repo);
  return project.fullName.toLowerCase() === repo.toLowerCase() && project.defaultBranch?.trim()
    ? project.defaultBranch
    : null;
}

/**
 * Read the full results for the current head. Unlike the card's preview, keep both a status and a run of the
 * same name, and every check beyond the preview limit. GitHub returns the latest runs and statuses for the SHA.
 */
async function openPull(adapter: GitHubAdapter, repo: string, pr: GhPullRequest): Promise<JobPull> {
  const [runs, statuses, required] = await Promise.all([
    adapter.checkRuns(repo, pr.headSha, null),
    adapter.commitStatuses(repo, pr.headSha),
    adapter.requiredStatusChecks(repo, pr.baseRef),
  ]);
  if (!runs.modified) return { state: 'unverified' };
  const checks: Check[] = [];
  for (const run of runs.data) {
    if (
      run.headSha !== pr.headSha ||
      !Number.isInteger(run.id) ||
      !run.name?.trim() ||
      !run.status ||
      (run.status === 'completed' && !run.conclusion)
    )
      return { state: 'unverified' };
    const check = checkFromRun({
      name: run.name,
      status: run.status,
      conclusion: run.conclusion,
      html_url: run.url,
    });
    // The mirror shortens long names for display. Required checks must match the full name.
    checks.push({ ...check, name: run.name });
  }
  for (const status of statuses) {
    if (!status.context?.trim() || !['pending', 'success', 'failure', 'error'].includes(status.state))
      return { state: 'unverified' };
    const state = status.state === 'success' ? 'passed' : status.state === 'pending' ? 'running' : 'failed';
    checks.push({ name: status.context, state, note: state, durationMs: null, tests: null, url: status.url });
  }

  // A push, a draft change or a retarget during the reads invalidates their results.
  const [current, base] = await Promise.all([
    adapter.getPullRequest(repo, pr.number),
    jobDefaultBranch(adapter, repo),
  ]);
  if (!base || current.url !== pr.url) return { state: 'unverified' };
  if (current.baseRef !== pr.baseRef || base !== pr.baseRef) return { state: 'wrong_target' };
  if (
    current.number !== pr.number ||
    current.headRef !== pr.headRef ||
    current.fork !== pr.fork ||
    current.headSha !== pr.headSha ||
    current.state !== 'open' ||
    current.merged ||
    current.draft !== false
  )
    return { state: 'changed' };

  const result = { repo, pr: current, checks, required };
  const status = checksState(checks);
  if (status === 'failed') return { ...result, state: 'pr_failed' };
  if (
    status === 'running' ||
    required.some((name) => !checks.some((c) => c.name === name && c.state === 'passed'))
  )
    return { ...result, state: 'pr_waiting' };
  if (!checks.some((c) => c.state === 'passed')) return { ...result, state: 'pr_open' };
  return { ...result, state: 'pr_ready' };
}

/** The caller supplies the job's GitHub scope. A link can locate a pull request but cannot choose the repository. */
export async function inspectJobPull(
  adapter: GitHubAdapter,
  watch: Pick<T3WatchRow, 'repo' | 'armedAt'>,
  progress: T3Progress,
): Promise<JobPull> {
  const link = progress.pullRequest;
  const repo = watch.repo?.trim();
  if (!link || !repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return { state: 'unverified' };
  const ref = jobPullRef(adapter, link.url);
  if (!ref || ref.number !== link.number || !link.repo) return { state: 'unverified' };
  if ([ref.repo, link.repo].some((name) => name.toLowerCase() !== repo.toLowerCase()))
    return { state: 'wrong_target' };

  const [base, pr] = await Promise.all([
    jobDefaultBranch(adapter, repo),
    adapter.getPullRequest(repo, link.number),
  ]);
  const actual = jobPullRef(adapter, pr.url);
  if (
    !base ||
    !pr.baseRef ||
    !pr.headRef ||
    !fullCommit(pr.headSha) ||
    !actual ||
    actual.number !== link.number ||
    pr.number !== link.number
  )
    return { state: 'unverified' };
  if (actual.repo.toLowerCase() !== repo.toLowerCase() || pr.fork !== null) return { state: 'wrong_target' };
  // Only recheck the same pull. Keep the original branch and revision checks even after a fresh GitHub read.
  const prior = progress.verifying?.url === link.url ? progress.verifying : null;
  if (earlierJob(pr, prior ? new Date(prior.since) : watch.armedAt))
    return { state: 'changed', earlierJob: true };
  if (pr.baseRef !== base) return { state: 'wrong_target' };
  if (
    (prior?.branch && pr.headRef !== prior.branch) ||
    (prior?.head && pr.headSha !== prior.head) ||
    (progress.branch && pr.headRef !== progress.branch) ||
    (progress.github?.head && progress.github.head !== pr.headSha)
  )
    return { state: 'changed' };

  const result = { repo, pr, checks: [], required: [] };
  if (pr.merged) {
    if (
      pr.state !== 'closed' ||
      !Number.isFinite(Date.parse(pr.mergedAt ?? '')) ||
      !fullCommit(pr.mergeCommitSha)
    )
      return { state: 'unverified' };
    const head = await adapter.branchHead(repo, base, null);
    if (!head.modified || !fullCommit(head.data)) return { state: 'unverified' };
    if (head.data !== pr.mergeCommitSha) {
      const relation = await adapter.compareStatus(repo, pr.mergeCommitSha, head.data);
      if (relation !== 'identical' && relation !== 'ahead') return { state: 'unverified' };
    }
    if ((await jobDefaultBranch(adapter, repo)) !== base) return { state: 'unverified' };
    return { ...result, state: 'landed' };
  }
  if (pr.state === 'closed') return { ...result, state: 'pr_closed' };
  if (pr.state !== 'open' || typeof pr.draft !== 'boolean') return { state: 'unverified' };
  if (pr.draft) return { ...result, state: 'pr_draft' };
  return openPull(adapter, repo, pr);
}
