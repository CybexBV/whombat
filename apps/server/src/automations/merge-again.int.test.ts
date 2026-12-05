/**
 * A merge that doesn't get through, on a real database with the in-memory FakeGitHub, its poller and FAKE AGENTS
 * (testing/merge.ts): failed checks or a clash with the base branch send the fix round again by itself (the open pull
 * request is used again, and a later try's head may reach the mirror after its review), and failed GitHub Actions jobs
 * run once more (AR-57), only for an infrastructure fault where the repository says so. Which reason ends a merge, and
 * when, is merge.test.ts's and merge-rerun.test.ts's; merge.int.test.ts has the merge itself.
 */
import { and, asc, eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { events, prChecks, pullRequests } from '../db/schema/index';
import { GitHubError } from '../github/adapter';
import { useAutomationWorld } from '../test/automations';
import { mergeKit, REPO } from './testing/merge';
import { settleUntilQuiet } from './testing/settle';

const w = useAutomationWorld();
settleUntilQuiet(w);
const { fake, poll, recipe, step, agentStep, fixed, checks, threadLines, merged, done, tries } = mergeKit(w);

describe('a fix whose merge didn’t get through goes round again by itself', () => {
  it('failed checks: the fix is worked on again, the open pull request is used again and merged once the mirror and checks catch up', async () => {
    const id = await recipe();
    const { n, runId, pr } = await fixed(id, 'Red CI, then green');
    const branch = `feat/issue-${n}`;
    await checks(pr.headSha, { conclusion: 'failure' });
    let run = await w.run(runId);
    // Not ended: from the fix again, each step a new attempt; the fix turn hears which try and why.
    expect(run.status).toBe('waiting');
    expect(step(run, 'fix')).toMatchObject({ state: 'waiting', attempt: 1, output: { again: { tries: 2 } } });
    for (const later of ['review', 'pr', 'merge'])
      expect(step(run, later)).toMatchObject({ state: 'pending', attempt: 1 });
    const told = String(step(run, 'fix').output.instructions);
    expect(told).toContain('try 2 of 10');
    expect(told).toContain('checks failed');
    // An own checkout: it commits on the branch it has, no T3 Code thread.
    expect(told).not.toContain('t3_thread_send');
    // The engine's count isn't something the step's templates read.
    expect(told).not.toContain('"tries"');
    // Said once in the thread, with why and which try.
    expect(
      (await threadLines(runId, id)).filter((t) => t.includes('checks failed') && t.includes('try 2 of 10')),
    ).toHaveLength(1);
    // This run's own: other tests in this file go round again too.
    const [again] = (
      await w.services.db
        .select()
        .from(events)
        .where(and(eq(events.type, 'automation.run.again')))
        .orderBy(asc(events.seq))
    ).filter((e) => (e.payload as { runId?: unknown }).runId === runId);
    expect(again?.payload).toMatchObject({ runId, fromStepId: 'fix', cause: 'checks_failed', tries: 2 });

    // The fix pushes a new commit; the review approves it; the pull request already open is the one.
    w.advance(60_000);
    run = await agentStep(runId, 'fix', 'Fixed what the checks found.', branch);
    // No poll: the mirror still has the earlier head when the review approves the new one. The merge waits for the
    // mirror instead of calling the pull request changed.
    run = await agentStep(runId, 'review', 'Approve: the checks pass now.');
    expect(step(run, 'pr')).toMatchObject({
      state: 'succeeded',
      output: { prNumber: pr.number, alreadyOpen: true },
    });
    const [stale] = await w.services.db.select().from(pullRequests).where(eq(pullRequests.id, pr.id));
    expect(stale?.headSha).toBe(pr.headSha);
    expect(step(run, 'merge')).toMatchObject({ state: 'waiting', attempt: 1 });
    await poll();
    const [now] = await w.services.db.select().from(pullRequests).where(eq(pullRequests.id, pr.id));
    expect(now?.headSha).toBe(step(run, 'fix').output.head);
    expect(now?.headSha).not.toBe(pr.headSha);
    await checks(now?.headSha as string, { conclusion: 'success' });
    run = await w.run(runId);
    expect(run.status).toBe('succeeded');
    expect(step(run, 'merge')).toMatchObject({ state: 'succeeded', attempt: 1 });
    expect(merged(pr.number)).toHaveLength(1);
    // Only one pull request for the branch.
    expect(
      await w.services.db.select().from(pullRequests).where(eq(pullRequests.branch, branch)),
    ).toHaveLength(1);
    // What was said and sent once isn't repeated: the issue heard of the fix once, the thread where the pull request
    // is once; the open pull request got the new try's words.
    expect(step(run, 'linked')).toMatchObject({ state: 'succeeded', attempt: 0 });
    const toIssue = fake().comments.filter((c) => c.repo === REPO && c.number === n);
    expect(toIssue.filter((c) => c.body.startsWith('A fix is ready for review'))).toHaveLength(1);
    const lines = await threadLines(runId, id);
    expect(lines.filter((t) => /already open/.test(t))).toEqual([]);
    expect(lines.filter((t) => t.startsWith('Opened ') && t.includes(`PR #${pr.number}`))).toHaveLength(1);
    expect(
      fake().comments.some((c) => c.number === pr.number && c.body.includes('Fixed what the checks found.')),
    ).toBe(true);
    await done(id);
  });

  it('a pull request that clashes with its base branch: the fix merges the base branch in, and it merges', async () => {
    const id = await recipe();
    const { n, runId, pr } = await fixed(id, 'Main moved on');
    fake().simulateConflict(REPO, pr.number);
    await checks(pr.headSha, { conclusion: 'success' });
    let run = await w.run(runId);
    expect(step(run, 'fix')).toMatchObject({ state: 'waiting', attempt: 1 });
    expect(step(run, 'fix').output.again).toMatchObject({ tries: 2, cause: 'conflict' });
    const told = String(step(run, 'fix').output.instructions);
    expect(told).toContain('merge the base branch');
    expect(told).toContain('never rebase');
    expect(
      (await threadLines(runId, id)).some((t) => t.includes('base branch') && t.includes('try 2 of 10')),
    ).toBe(true);
    expect(merged(pr.number)).toEqual([]);

    // The fix merges main in and pushes; reviewed again, it merges.
    fake().simulateConflict(REPO, pr.number, false);
    w.advance(60_000);
    await agentStep(runId, 'fix', 'Merged main in; the totals test still passes.', `feat/issue-${n}`);
    await poll();
    run = await agentStep(runId, 'review', 'Approve: main merged in cleanly.');
    await checks(step(run, 'fix').output.head as string, { conclusion: 'success' });
    run = await w.run(runId);
    expect(run.status).toBe('succeeded');
    expect(merged(pr.number)).toHaveLength(1);
    await done(id);
  });
});

describe('failed checks run once more (AR-57)', () => {
  /** Each test's own workflow run, and the re-runs GitHub was asked for since the test began (one FakeGitHub). */
  let workflowRun = 70;
  let rerunsBefore = 0;
  const reruns = () => fake().reruns.slice(rerunsBefore);
  beforeEach(async () => {
    workflowRun++;
    rerunsBefore = fake().reruns.length;
    // How the merge step's one re-run ends: the fix doesn't go round again here.
    tries(1);
    // The checks a repository runs on every merge are learnt from its last merges, which here are other tests' (the
    // ones above and each other): each test starts from a repository whose merges ran none, so a pull request waits
    // only for its own jobs.
    await w.services.db.delete(prChecks);
  });

  /** A GitHub Actions job of the test's workflow run reports on `sha` (or a check at `url`): its page names the run. */
  async function job(
    sha: string,
    name: string,
    o: { status?: 'in_progress' | 'completed'; conclusion?: 'success' | 'failure' },
    url?: string | null,
  ) {
    await fake().simulateCheckRun({
      repo: REPO,
      sha,
      name,
      url: url ?? `https://github.com/${REPO}/actions/runs/${workflowRun}/job/${name.length}`,
      ...o,
    });
  }
  /** The page of the job behind `name` now: another one once GitHub ran it again. */
  const jobUrl = (sha: string, name: string) =>
    fake()
      .repos.get(REPO)
      ?.checks.get(sha)
      ?.find((c) => c.name === name)?.url ?? null;

  it('runs a failed job again once its workflow run is done, and merges when it passes', async () => {
    const id = await recipe();
    const { runId, pr } = await fixed(id, 'Flaky on macOS');
    const sha = pr.headSha;
    await job(sha, 'test (ubuntu)', { conclusion: 'success' });
    await job(sha, 'test (macos)', { conclusion: 'failure' });
    await job(sha, 'test (windows)', { status: 'in_progress' });
    await poll();
    // GitHub re-runs only a finished workflow run: it waits for windows.
    expect(step(await w.run(runId), 'merge').state).toBe('waiting');
    expect(reruns()).toEqual([]);

    await job(sha, 'test (windows)', { conclusion: 'success' });
    await poll();
    let run = await w.run(runId);
    expect(reruns()).toEqual([{ repo: REPO, runId: workflowRun }]);
    expect(step(run, 'merge')).toMatchObject({
      state: 'waiting',
      inputSummary: `Running the failed checks on PR #${pr.number} once more`,
    });
    const again = jobUrl(sha, 'test (macos)');
    expect(again).not.toBe(`https://github.com/${REPO}/actions/runs/${workflowRun}/job/12`);

    // The mirror sees it queued, then passing.
    await poll();
    expect(step(await w.run(runId), 'merge').state).toBe('waiting');
    expect(merged(pr.number)).toEqual([]);
    await job(sha, 'test (macos)', { conclusion: 'success' }, again);
    await poll();
    run = await w.run(runId);
    expect(run.status).toBe('succeeded');
    expect(step(run, 'merge')).toMatchObject({
      state: 'succeeded',
      inputSummary: `Checks passed on PR #${pr.number}`,
      output: { merged: true, text: `Merged PR #${pr.number} into main.` },
    });
    expect(merged(pr.number)).toHaveLength(1);
    expect(reruns()).toHaveLength(1);
    expect((await threadLines(runId, id)).at(-1)).toBe(`Merged PR #${pr.number} into main.`);
    await done(id);
  });

  it('leaves it for a person at once when GitHub won’t run it again', async () => {
    const id = await recipe();
    const refused = await fixed(id, 'No right to re-run');
    fake().failNextRerun = new GitHubError('Resource not accessible by integration', 403);
    await job(refused.pr.headSha, 'test', { conclusion: 'failure' });
    await poll();
    expect(step(await w.run(refused.runId), 'merge')).toMatchObject({
      state: 'failed',
      output: { cause: 'checks_failed' },
    });
    expect(merged(refused.pr.number)).toEqual([]);
    await done(id);
  });

  describe('in a repository that re-runs only infrastructure faults', () => {
    const config = () => w.services.config as { WHOMBAT_MERGE_RERUN?: string };
    let saved: string | undefined;
    /** Job ids unique across the file, as GitHub's are. */
    let nextJob = 9_000;
    beforeEach(() => {
      saved = config().WHOMBAT_MERGE_RERUN;
      config().WHOMBAT_MERGE_RERUN = `${REPO}=infrastructure,*=once`;
    });
    afterEach(() => {
      config().WHOMBAT_MERGE_RERUN = saved;
    });

    /** A finished job of the test's workflow run, with what GitHub says of its steps and annotations. */
    async function failedJob(
      sha: string,
      name: string,
      o: {
        conclusion: 'failure' | 'timed_out' | 'cancelled' | 'success';
        failedStep?: string;
        annotations?: string[];
      },
    ) {
      const url = `https://github.com/${REPO}/actions/runs/${workflowRun}/job/${nextJob++}`;
      await fake().simulateCheckRun({
        repo: REPO,
        sha,
        name,
        url,
        status: 'completed',
        conclusion: o.conclusion,
        steps: [
          {
            name: 'Set up job',
            status: 'completed',
            conclusion: o.failedStep === 'Set up job' ? 'failure' : 'success',
          },
          ...(o.failedStep && o.failedStep !== 'Set up job'
            ? [{ name: o.failedStep, status: 'completed', conclusion: 'failure' }]
            : []),
        ],
        annotations: o.annotations ?? [],
      });
      return url;
    }
    const line = (n: number) => `Checks failed on PR #${n}, so I left it for you.`;

    it('runs a timed-out job and one whose runner was lost once more, and merges when they pass', async () => {
      const id = await recipe();
      const { runId, pr } = await fixed(id, 'The runner went away');
      const sha = pr.headSha;
      await failedJob(sha, 'build', { conclusion: 'success' });
      await failedJob(sha, 'test (linux)', { conclusion: 'timed_out' });
      await failedJob(sha, 'test (windows)', {
        conclusion: 'failure',
        annotations: ['The self-hosted runner: falcon-ci-2 lost communication with the server.'],
      });
      await poll();
      expect(reruns()).toEqual([{ repo: REPO, runId: workflowRun }]);
      expect(step(await w.run(runId), 'merge')).toMatchObject({
        state: 'waiting',
        inputSummary: `Running the failed checks on PR #${pr.number} once more`,
      });
      for (const name of ['test (linux)', 'test (windows)'])
        await job(sha, name, { conclusion: 'success' }, jobUrl(sha, name));
      await poll();
      const run = await w.run(runId);
      expect(run.status).toBe('succeeded');
      expect(merged(pr.number)).toHaveLength(1);
      expect(reruns()).toHaveLength(1);
      await done(id);
    });

    it('leaves a failed test step for a person at once, saying why on the step', async () => {
      const id = await recipe();
      const { runId, pr } = await fixed(id, 'A real failure');
      await failedJob(pr.headSha, 'test', { conclusion: 'failure', failedStep: 'Run cargo test' });
      await poll();
      const run = await w.run(runId);
      expect(run.status).toBe('failed');
      expect(step(run, 'merge')).toMatchObject({
        state: 'failed',
        error: line(pr.number),
        inputSummary: `Checks failed on PR #${pr.number}`,
        output: { noRerun: expect.stringContaining('Run cargo test') },
      });
      expect(reruns()).toEqual([]);
      expect(merged(pr.number)).toEqual([]);
      expect((await threadLines(runId, id)).at(-1)).toContain(line(pr.number));
      await done(id);
    });
  });
});
