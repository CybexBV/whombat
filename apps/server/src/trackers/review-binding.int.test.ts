/**
 * A tracker fix made in T3 Code, through the real automation engine (docs/decisions/report-trackers.md), in the world of
 * `testing/review-world.ts`: the review step's approval holds only when the reviewer's own last answer — read in the
 * stand-in T3 Code, the newest `subagent` child of the fix thread the run's turn started — is another model's and names
 * a commit on the branch on the in-memory FakeGitHub, the head or one the fixes of what it found came after. Then the
 * pull request opens at the head and merges once its checks pass; a review of a commit that isn't on the branch, a relay
 * that says changes are needed, or a reviewer that can't be read (asked once more first) open nothing, and the person
 * hears once. Postgres because the run and its steps, the watch the review is found by, the pull request's mirror and
 * the Inbox's notifications are all commits.
 */
import { type AutomationRecipeInput, recipeInstructions } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createAutomation, deleteAutomation } from '../automations/commands';
import { MERGE_CHECKS_GRACE_MS } from '../automations/merge';
import { automationStep } from '../automations/steps';
import { loadRunRow } from '../automations/store';
import { decideApproval } from '../commands/approvals';
import { approvals, automationRuns, dispatches, t3Watches, trackerFixes } from '../db/schema/index';
import { GitHubError } from '../github/adapter';
import { bug, FIXER, IDS, REPO, REVIEWER, short, step, useReviewWorld } from './testing/review-world';

const rv = useReviewWorld();
const { w, fake, pollGitHub, toFix, headOf, fixed, relay, unlanded, automationLines, prsOn, reviewLookups } =
  rv;

describe('the review of a T3 Code fix binds the reviewer’s own answer to the branch it read', () => {
  it('the reviewer approves the branch’s head: the pull request opens and merges once its checks pass', async () => {
    const { report, runId, fixThread, branch, reviewTitle } = await toFix('Blueprint won’t save');
    const head = await fixed(runId, branch, 'Handle the failed save');
    const reviewId = rv.t3.delegate(fixThread, {
      title: reviewTitle,
      model: REVIEWER,
      answer: `Approve — reviewed ${short(head)}. The new test fails on main and passes on the branch.`,
    });
    let run = await relay(
      runId,
      `Approve — reviewed ${short(head)}\n\nThe reviewer ran the new test on both branches.`,
    );
    expect(step(run, 'review')).toMatchObject({
      state: 'succeeded',
      output: { verdict: 'approve', reviewer: 'read', head },
    });
    // The server read the reviewer's own last answer: found by the review's title, among the fix thread's children.
    expect(reviewLookups(report.number).length).toBeGreaterThanOrEqual(1);
    expect(rv.t3.calls.some((c) => c.name === 't3_thread_read' && c.args.threadId === reviewId)).toBe(true);
    expect(step(run, 'pr')).toMatchObject({ state: 'succeeded', output: { opened: true } });
    const [pr] = await prsOn(branch);
    if (!pr) throw new Error('no pull request');
    expect(pr.headSha).toBe(head);
    expect(step(run, 'merge').state).toBe('waiting');

    // Its checks pass; a report's fix gives late checks a grace before it merges.
    await pollGitHub();
    await fake().simulateCheckRun({ repo: REPO, sha: head, name: 'ci', conclusion: 'success' });
    await pollGitHub();
    w.advance(MERGE_CHECKS_GRACE_MS + 60_000);
    await w.settle();
    run = await w.run(runId);
    expect(run.status).toBe('succeeded');
    expect(step(run, 'merge')).toMatchObject({ state: 'succeeded', output: { merged: true } });
    expect(fake().merges.filter((m) => m.repo === REPO && m.number === pr.number)).toHaveLength(1);
    // It landed: nothing for the person.
    expect(await unlanded(runId)).toEqual([]);
    // Its fix is followed from the merge on; the merge step's own line said it, so the thread hears it once.
    w.advance(61_000);
    await w.services.tracker.followFixesNow();
    await w.settle();
    const [followed] = await w.services.db.select().from(trackerFixes).where(eq(trackerFixes.runId, runId));
    expect(followed?.state).toBe('merged');
    const lines = (await w.runThread(runId)).map((m) => m.text);
    expect(lines.filter((t) => t.includes(`PR #${pr.number}`) && /merged/i.test(t))).toHaveLength(1);
  });

  it('a branch whose commits name the organization: the pull request is left for the person, who hears why', async () => {
    const { runId, fixThread, branch, reviewTitle } = await toFix('Kiosk mode exits by itself');
    // The name only in the commit's body, below its first line.
    const head = await fixed(
      runId,
      branch,
      'Keep kiosk mode on\n\nReported by Acme Fleet for their lobby devices.',
    );
    rv.t3.delegate(fixThread, {
      title: reviewTitle,
      model: REVIEWER,
      answer: `Approve — reviewed ${short(head)}. The new test fails on main and passes on the branch.`,
    });
    const run = await relay(runId, `Approve — reviewed ${short(head)}`);
    expect(step(run, 'pr')).toMatchObject({ state: 'succeeded', output: { opened: false } });
    expect(await prsOn(branch)).toEqual([]);
    const notes = await unlanded(runId);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.text).toContain('organization');
    expect(notes[0]?.text).not.toContain('Acme Fleet');
  });

  it('GitHub not showing the branch’s commits: read again twice, then the pull request is left for the person', async () => {
    const { runId, fixThread, branch, reviewTitle } = await toFix('Screen saver ignores its timeout');
    const head = await fixed(runId, branch, 'Respect the screen saver timeout');
    rv.t3.delegate(fixThread, {
      title: reviewTitle,
      model: REVIEWER,
      answer: `Approve — reviewed ${short(head)}. The new test fails on main and passes on the branch.`,
    });
    const github = fake();
    const real = github.compare.bind(github);
    let reads = 0;
    github.compare = async () => {
      reads++;
      throw new GitHubError('GitHub answered 503', 503);
    };
    try {
      let run = await relay(runId, `Approve — reviewed ${short(head)}`);
      for (let i = 0; i < 5 && step(run, 'pr').state !== 'succeeded'; i++) {
        w.advance(10 * 60_000);
        await w.settle();
        await w.services.background.settle();
        run = await w.run(runId);
      }
      // Three tries of the pull request step (the review read the branch once before it).
      expect(reads).toBeGreaterThanOrEqual(3);
      expect(step(run, 'pr')).toMatchObject({ state: 'succeeded', attempt: 2, output: { opened: false } });
    } finally {
      github.compare = real;
    }
    expect(await prsOn(branch)).toEqual([]);
    const notes = await unlanded(runId);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.text).toContain('commits');
  });

  it('one review asked for changes and the fix thread fixed them: the pull request opens at the new head', async () => {
    const { runId, fixThread, branch, reviewTitle } = await toFix('Exports drop the last row');
    const reviewed = await fixed(runId, branch, 'Keep the last row');
    rv.t3.delegate(fixThread, {
      title: reviewTitle,
      model: REVIEWER,
      answer: `Changes needed — reviewed ${short(reviewed)}. An empty export still drops its header.`,
    });
    // The fixes of what it found come after the review, with no second one.
    w.advance(1000);
    await w.fakePush(REPO, branch, 'Keep the header of an empty export');
    const head = await headOf(branch);
    expect(head).not.toBe(reviewed);

    const run = await relay(
      runId,
      `Approve — reviewed ${short(reviewed)}\n\nThe review found the empty export; the fix thread fixed it.`,
    );
    expect(step(run, 'review')).toMatchObject({
      state: 'succeeded',
      output: { verdict: 'approve', reviewer: 'read', head },
    });
    expect(step(run, 'pr')).toMatchObject({ state: 'succeeded', output: { opened: true } });
    expect((await prsOn(branch)).map((p) => p.headSha)).toEqual([head]);
    expect(await unlanded(runId)).toEqual([]);
  });

  it('a review of a commit that isn’t on the branch: no pull request, and the person hears once', async () => {
    const { report, runId, fixThread, branch, reviewTitle } = await toFix('Exports drop the first row');
    await fixed(runId, branch, 'Keep the first row');
    rv.t3.delegate(fixThread, {
      title: reviewTitle,
      model: REVIEWER,
      answer: 'Approve — reviewed deadbee. The new test covers the first row.',
    });
    const before = (await automationLines(runId)).length;

    const run = await relay(runId, 'Approve — reviewed deadbee\n\nThe review checked the export.');
    expect(step(run, 'review')).toMatchObject({
      state: 'succeeded',
      output: { verdict: 'changes_needed', reviewer: 'read', unbound: expect.stringContaining('commit') },
    });
    expect(step(run, 'review').output.head).toBeUndefined();
    // The run stops at “Did the review approve it?”: nothing opens.
    expect(run.status).toBe('succeeded');
    expect(step(run, 'pr').state).toBe('skipped');
    expect(await prsOn(branch)).toEqual([]);

    // One line from the automation in the run's thread, and one Inbox item pointing at it.
    const lines = await automationLines(runId);
    expect(lines.length - before).toBe(1);
    const notes = await unlanded(runId);
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ kind: 'needs_you', where: 'Acme dev', messageId: lines.at(-1)?.id });
    expect(notes[0]?.text).toContain(`#${report.number}`);
  });

  it('what the review found was left without a reason: no pull request; ended again, still one Inbox item', async () => {
    const { runId, fixThread, branch, reviewTitle } = await toFix('Device names won’t save');
    const head = await fixed(runId, branch, 'Save device names');
    rv.t3.delegate(fixThread, {
      title: reviewTitle,
      model: REVIEWER,
      answer: `Changes needed — reviewed ${short(head)}. The new test passes on main too, so it doesn’t reproduce the bug.`,
    });
    const run = await relay(
      runId,
      `Changes needed — reviewed ${short(head)}\n\nThe test doesn’t reproduce the bug, and the fix turn left it.`,
    );
    expect(step(run, 'review')).toMatchObject({ state: 'succeeded', output: { verdict: 'changes_needed' } });
    expect(run.status).toBe('succeeded');
    expect(step(run, 'pr').state).toBe('skipped');
    expect(await prsOn(branch)).toEqual([]);
    expect(await unlanded(runId)).toHaveLength(1);

    // The same run finished once more (an engine re-taking it): the Inbox keeps the one item.
    const [row] = await w.services.db.select().from(automationRuns).where(eq(automationRuns.id, runId));
    if (!row) throw new Error('no run');
    await w.services.db
      .update(automationRuns)
      .set({ leaseOwner: 'test-engine', leaseExpiresAt: new Date(w.now().getTime() + 60_000) })
      .where(eq(automationRuns.id, runId));
    const again = await w.commit(
      rv.automationPrincipal,
      automationStep,
      { runId, fence: row.fence, owner: 'test-engine', op: 'finish', status: 'succeeded', error: null },
      {},
    );
    expect(again.status).toBe('ok');
    expect(await unlanded(runId)).toHaveLength(1);
  });

  it('the reviewer can’t be read: the step is asked once more, then it is no approval', async () => {
    const { report, runId, branch } = await toFix('Blueprint names vanish');
    const head = await fixed(runId, branch, 'Keep blueprint names');
    // No review was handed out: T3 Code lists none for this report.
    let run = await relay(runId, `Approve — reviewed ${short(head)}\n\nThe review approved it.`);
    const first = step(run, 'review');
    expect(first).toMatchObject({ state: 'pending', attempt: 1 });
    expect(first.error).toContain('read again');
    expect(reviewLookups(report.number)).toHaveLength(1);
    const firstTurn = (
      await w.services.db
        .select({ id: dispatches.id })
        .from(dispatches)
        .where(and(eq(dispatches.runId, runId), eq(dispatches.trigger, 'automation')))
    ).map((d) => d.id);

    // A fresh turn after the backoff.
    w.advance(31_000);
    await w.settle();
    run = await w.run(runId);
    const second = step(run, 'review');
    expect(second).toMatchObject({ state: 'waiting', attempt: 1 });
    expect(firstTurn).not.toContain(second.dispatchId);

    run = await relay(runId, `Approve — reviewed ${short(head)}\n\nThe review approved it.`);
    expect(step(run, 'review')).toMatchObject({
      state: 'succeeded',
      attempt: 1,
      output: { verdict: 'changes_needed', reviewer: 'unread' },
    });
    expect(reviewLookups(report.number)).toHaveLength(2);
    expect(await prsOn(branch)).toEqual([]);
    expect(await unlanded(runId)).toHaveLength(1);
  });

  it('the reviewer read on the second attempt approves the head: the pull request opens', async () => {
    const { runId, fixThread, branch, reviewTitle } = await toFix('Saving a policy fails');
    const head = await fixed(runId, branch, 'Save policies');
    let run = await relay(runId, `Approve — reviewed ${short(head)}`);
    expect(step(run, 'review')).toMatchObject({ state: 'pending', attempt: 1 });
    // The review shows up by the time the step asks again.
    rv.t3.delegate(fixThread, {
      title: reviewTitle,
      model: REVIEWER,
      answer: `Approve — reviewed ${short(head)}. The test reproduces it.`,
    });
    w.advance(31_000);
    await w.settle();
    run = await relay(runId, `Approve — reviewed ${short(head)}`);
    expect(step(run, 'review')).toMatchObject({
      state: 'succeeded',
      output: { verdict: 'approve', reviewer: 'read', head },
    });
    expect(step(run, 'pr')).toMatchObject({ state: 'succeeded', output: { opened: true } });
    expect((await prsOn(branch)).map((p) => p.headSha)).toEqual([head]);
  });

  it('a reviewer naming no commit holds only for a head committed before the review began', async () => {
    // Committed before the review began: the head it read.
    const before = await toFix('Saving a printer fails');
    const head = await fixed(before.runId, before.branch, 'Save printers');
    rv.t3.delegate(before.fixThread, {
      title: before.reviewTitle,
      model: REVIEWER,
      answer: 'Approve. The new test reproduces it and passes with the fix.',
      createdAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const approved = await relay(before.runId, 'Approve: the review approved it.');
    expect(step(approved, 'review')).toMatchObject({
      state: 'succeeded',
      output: { verdict: 'approve', reviewer: 'read', head },
    });
    expect((await prsOn(before.branch)).map((p) => p.headSha)).toEqual([head]);

    // Committed after the review began: not what it read.
    const after = await toFix('Saving a scanner fails');
    await fixed(after.runId, after.branch, 'Save scanners');
    rv.t3.delegate(after.fixThread, {
      title: after.reviewTitle,
      model: REVIEWER,
      answer: 'Approve. Looks right.',
      createdAt: new Date(Date.now() - 60 * 60_000).toISOString(),
    });
    const moved = await relay(after.runId, 'Approve: the review approved it.');
    expect(step(moved, 'review')).toMatchObject({
      state: 'succeeded',
      output: { verdict: 'changes_needed', unbound: expect.stringContaining('which commit') },
    });
    expect(await prsOn(after.branch)).toEqual([]);
  });

  it('a review by the fix’s own model is no approval', async () => {
    const { runId, fixThread, branch, reviewTitle } = await toFix('Saving a schedule fails');
    const head = await fixed(runId, branch, 'Save schedules');
    rv.t3.delegate(fixThread, {
      title: reviewTitle,
      model: FIXER,
      answer: `Approve — reviewed ${short(head)}. Looks right.`,
    });
    const run = await relay(runId, `Approve — reviewed ${short(head)}`);
    expect(step(run, 'review')).toMatchObject({
      state: 'succeeded',
      output: { verdict: 'changes_needed', reviewer: 'read', unbound: expect.stringContaining('same model') },
    });
    expect(await prsOn(branch)).toEqual([]);
    expect(await unlanded(runId)).toHaveLength(1);
  });

  it('a monitoring finding’s T3 Code fix reads its review by the finding title and opens its pull request', async () => {
    const when = {
      kind: 'tracker' as const,
      connectionId: rv.externalId,
      itemKinds: ['finding' as const],
    };
    const recipe: AutomationRecipeInput = {
      when,
      job: 'assess',
      instructions: recipeInstructions('assess', when),
      conversationId: IDS.billing,
      repo: REPO,
      t3: 't3',
      fix: { mode: 'ask' },
    };
    const { automationId } = await w.ok(IDS.mara, createAutomation, {
      name: 'Watch Acme Desk findings in T3 Code',
      source: { kind: 'recipe', recipe },
      publish: true,
    });
    try {
      await rv.poll();
      const finding = rv.tracker.addFinding({ title: 'Sync worker stalls' });
      await rv.poll();
      const started = (await w.runs(automationId)).at(-1);
      if (!started) throw new Error('no finding run');

      // Assess as a bug to fix, then choose "Fix it" on the approval card.
      let run = await rv.assess(started.id, bug({ reply: '', summary: 'Sync worker deadlocks.' }));
      const approvalId = step(run, 'approve').approvalId as string;
      const [card] = await w.services.db.select().from(approvals).where(eq(approvals.id, approvalId));
      if (!card) throw new Error('no Fix it card');
      await w.ok(IDS.mara, decideApproval, { number: card.number, decision: 'approve' });
      await w.settle();
      run = await w.run(started.id);
      expect(step(run, 'fix').state).toBe('waiting');

      const row = await loadRunRow(w.services.db, started.id);
      const branch = `feat/${row.scope.ref as string}`;
      const prTitle = (step(run, 'ask').output as { assessment?: { prTitle?: string } }).assessment?.prTitle;
      const findingReviewPrefix = `Review Acme dev finding #${finding.number}:`;
      const fixThread = `mcp:fix-finding-${finding.number}`;
      rv.t3.addThread(fixThread, `Dusty - Fix Acme dev finding #${finding.number}`, FIXER);
      await w.services.db.insert(t3Watches).values({
        burrowId: w.burrowId,
        connectionId: rv.t3Id,
        threadId: fixThread,
        title: `Dusty - Fix Acme dev finding #${finding.number}`,
        conversationId: row.conversationId,
        threadRootId: row.threadRootId,
        agentId: IDS.dusty,
        wakes: false,
        armedAt: w.now(),
      });

      const head = await fixed(started.id, branch, 'Stop sync worker deadlock');
      const reviewId = rv.t3.delegate(fixThread, {
        title: `${findingReviewPrefix} ${prTitle}`,
        model: REVIEWER,
        answer: `Approve — reviewed ${short(head)}. The new test fails on main and passes on the branch.`,
      });

      run = await relay(started.id, `Approve — reviewed ${short(head)}\n\nVerified on both branches.`);
      expect(step(run, 'review')).toMatchObject({
        state: 'succeeded',
        output: { verdict: 'approve', reviewer: 'read', head },
      });
      expect(
        rv.t3.calls.some((c) => c.name === 't3_thread_list' && c.args.titleContains === findingReviewPrefix),
      ).toBe(true);
      expect(rv.t3.calls.some((c) => c.name === 't3_thread_read' && c.args.threadId === reviewId)).toBe(true);
      expect(step(run, 'pr')).toMatchObject({ state: 'succeeded', output: { opened: true } });
      const [pr] = await prsOn(branch);
      expect(pr?.headSha).toBe(head);
      const prBody =
        fake()
          .repos.get(REPO)
          ?.prs.get(pr?.number as number)?.body ?? '';
      expect(prBody).toContain(`whombat-tracker-finding:${rv.externalId}:${finding.number}`);
    } finally {
      await w.ok(IDS.mara, deleteAutomation, { automationId }).catch(() => {});
    }
  });
});
