import { describe, expect, it, vi } from 'vitest';
import { FakeGitHub } from '../github/fake';
import { inspectJobPull } from './finish-github';
import { EMPTY_PROGRESS, type T3Progress } from './progress';

const repo = 'example/shop';
const branch = 'task';
const watch = { repo, armedAt: new Date('2026-09-24T08:00:00Z') };

async function fixture(options: { draft?: boolean; base?: string; fork?: string } = {}) {
  const gh = new FakeGitHub();
  const project = await gh.addRepo({ fullName: repo, defaultBranch: 'trunk' });
  const number = await gh.simulateOpenPullRequest({
    repo,
    head: branch,
    login: 'mara',
    title: 'Change',
    ...options,
  });
  const pr = await gh.getPullRequest(repo, number);
  const progress: T3Progress = {
    ...EMPTY_PROGRESS,
    branch,
    pullRequest: { number, repo, url: `https://github.com/${repo}/pull/${number}`, state: 'open' },
  };
  const verify = () => inspectJobPull(gh, watch, progress);
  return { gh, project, progress, pr, verify, number, sha: pr.headSha };
}

describe('the evidence for a job’s pull request', () => {
  it('distinguishes draft, open, missing, pending, failing and passing checks on the latest changes', async () => {
    const { gh, verify, number, sha } = await fixture({ draft: true });
    expect((await verify()).state).toBe('pr_draft');
    await gh.simulateReadyForReview({ repo, number });
    expect((await verify()).state).toBe('pr_open');
    await gh.simulateCheckRun({ repo, sha, name: 'unused', conclusion: 'skipped' });
    expect((await verify()).state).toBe('pr_open');
    gh.simulateRequiredChecks({ repo, branch: 'trunk', checks: ['ci'] });
    expect((await verify()).state).toBe('pr_waiting');
    await gh.simulateCheckRun({ repo, sha, name: 'ci', status: 'queued' });
    expect((await verify()).state).toBe('pr_waiting');
    await gh.simulateCheckRun({ repo, sha, name: 'ci', conclusion: 'failure' });
    expect((await verify()).state).toBe('pr_failed');
    await gh.simulateCheckRun({ repo, sha, name: 'ci', conclusion: 'success' });
    expect(await verify()).toMatchObject({
      state: 'pr_ready',
      repo,
      pr: { headSha: sha, baseRef: 'trunk' },
      required: ['ci'],
    });
    gh.simulateRequiredChecks({ repo, branch: 'trunk', checks: ['ci', 'unused'] });
    expect((await verify()).state).toBe('pr_waiting');
    gh.simulateRequiredChecks({ repo, branch: 'trunk', checks: ['ci'] });
    // The card can show only one check of a given name, but a status with the same name can still fail.
    await gh.simulateCommitStatus({ repo, sha, context: 'ci', state: 'failure' });
    expect((await verify()).state).toBe('pr_failed');
    await gh.simulateCommitStatus({ repo, sha, context: 'ci', state: 'pending' });
    expect((await verify()).state).toBe('pr_waiting');
    await gh.simulateCommitStatus({ repo, sha, context: 'ci', state: 'success' });
    expect((await verify()).state).toBe('pr_ready');
  });

  it('does not trust stale checks, a mismatched link or a head changed during verification', async () => {
    const { gh, verify, progress, pr, sha } = await fixture();
    await gh.simulateCheckRun({ repo, sha, name: 'ci', conclusion: 'success' });
    expect((await inspectJobPull(gh, { ...watch, repo: null }, progress)).state).toBe('unverified');
    expect((await inspectJobPull(gh, { ...watch, repo: 'other/shop' }, progress)).state).toBe('wrong_target');
    expect((await inspectJobPull(gh, watch, { ...progress, branch: 'another' })).state).toBe('changed');
    const changed = 'b'.repeat(40);
    progress.github = { head: changed, at: watch.armedAt.toISOString(), checks: [], changes: null };
    expect((await verify()).state).toBe('changed');
    progress.github = null;
    vi.spyOn(gh, 'getPullRequest')
      .mockResolvedValueOnce(pr)
      .mockResolvedValueOnce({ ...pr, headSha: changed });
    expect((await verify()).state).toBe('changed');
    vi.spyOn(gh, 'checkRuns').mockResolvedValueOnce({ modified: false });
    expect((await verify()).state).toBe('unverified');
    const runs = await gh.checkRuns(repo, sha, null);
    if (!runs.modified) throw new Error('expected runs');
    vi.spyOn(gh, 'checkRuns').mockResolvedValueOnce({
      ...runs,
      data: runs.data.map((run) => ({ ...run, headSha: changed })),
    });
    expect((await verify()).state).toBe('unverified');
  });

  it('does not use a previous time window for another pull or a changed revision', async () => {
    const { gh, verify, number, progress, pr } = await fixture();
    await gh.simulateClose({ repo, number, login: 'mara', merged: true, at: '2026-09-24T07:59:00Z' });
    const prior = {
      url: progress.pullRequest?.url ?? '',
      since: '2026-09-24T07:00:00Z',
      head: pr.headSha,
      branch,
    };
    progress.verifying = { ...prior, url: prior.url + '1' };
    expect(await verify()).toMatchObject({ state: 'changed', earlierJob: true });
    progress.verifying = { ...prior, head: 'c'.repeat(40) };
    expect((await verify()).state).toBe('changed');
    progress.verifying = { ...prior, branch: 'other' };
    expect((await verify()).state).toBe('changed');
    progress.verifying = prior;
    expect((await verify()).state).toBe('landed');
  });

  it('requires the project’s default branch on both reads, even with a passing check', async () => {
    const { gh, verify, pr, sha } = await fixture();
    await gh.simulateCheckRun({ repo, sha, name: 'ci', conclusion: 'success' });
    vi.spyOn(gh, 'getPullRequest')
      .mockResolvedValueOnce(pr)
      .mockResolvedValueOnce({ ...pr, baseRef: 'staging' });
    expect((await verify()).state).toBe('wrong_target');
    const info = await gh.getRepo(repo);
    vi.spyOn(gh, 'getRepo')
      .mockResolvedValueOnce(info)
      .mockResolvedValueOnce({ ...info, defaultBranch: 'staging' });
    expect((await verify()).state).toBe('wrong_target');
    const fork = await fixture({ fork: 'other/shop' });
    expect((await fork.verify()).state).toBe('wrong_target');
  });

  it('does not count a merge into another branch as landed', async () => {
    const { gh, verify, number } = await fixture({ base: 'staging' });
    await gh.simulateClose({ repo, number, login: 'mara', merged: true });
    expect((await verify()).state).toBe('wrong_target');
  });

  it('requires a merge commit still reachable from the default branch', async () => {
    const { gh, verify, number, project } = await fixture();
    const before = project.branches.get('trunk') as string;
    await gh.simulateClose({ repo, number, login: 'mara', merged: true });
    const merged = await gh.getPullRequest(repo, number);
    vi.spyOn(gh, 'getPullRequest').mockResolvedValueOnce({ ...merged, mergeCommitSha: null });
    expect((await verify()).state).toBe('unverified');
    expect((await verify()).state).toBe('landed');
    await gh.simulateCommitOn({ repo, branch: 'trunk' });
    expect((await verify()).state).toBe('landed');
    project.branches.set('trunk', before);
    expect((await verify()).state).toBe('unverified');
  });
});
