/**
 * An automation merges its fix once its checks pass (docs/decisions/automation-recipes.md AR-44…AR-47), on a real
 * database with the in-memory FakeGitHub, its poller and FAKE AGENTS (testing/merge.ts): a recipe made and published
 * with merging gets “Merge into main”; its fix's pull request waits for the checks and merges — pending then passed,
 * none after the grace (a short one in a repository known to run none) —, and AR-42 then deletes the branch; a head
 * that moved after the review, no review bound to its commit and GitHub's refusal leave it for a person; merged by
 * someone meanwhile succeeds; the key at No and at Asks; and no pull request skips the step. Which reason ends a merge,
 * and when, is merge.test.ts's (a closed pull request and failed checks too): these tests prove each path reaches it
 * from GitHub and the database. A merge that doesn't get through is merge-again.int.test.ts's.
 */
import { recipeDefinition } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { automationRunSteps, events, messages, prChecks, pullRequests } from '../db/schema/index';
import { GitHubError } from '../github/adapter';
import { IDS, useAutomationWorld } from '../test/automations';
import { cleanUpMergedBranches } from './cleanup';
import { createAutomation, publishAutomationDraft, saveAutomationDraft, setAutomationKeys } from './commands';
import {
  MERGE_CHECKS_GRACE_MS,
  MERGE_NO_CHECKS_GRACE_MS,
  NOTHING_TO_MERGE,
  QUIET_MERGES_KNOWN,
} from './merge';
import { loadAutomationRow, loadRunRow, toAutomation } from './store';
import { mergeKit, REPO } from './testing/merge';
import { settleUntilQuiet } from './testing/settle';

const w = useAutomationWorld();
settleUntilQuiet(w);
const {
  fake,
  poll,
  plainRecipe,
  recipe,
  grantsOf,
  principalOf,
  step,
  approvalOf,
  decide,
  reviewed,
  fixed,
  checks,
  threadLines,
  merged,
  done,
  tries,
} = mergeKit(w);

describe('a recipe that merges its fix (AR-44)', () => {
  it('is made with “Merge into main”, its merge step last and its sentence saying so', async () => {
    const id = await recipe({ mode: 'ask' });
    expect(await grantsOf(id)).toEqual([
      { keyId: 'pr.comment', tier: 'can', repos: [REPO] },
      { keyId: 'pr.open', tier: 'can', repos: [REPO] },
      { keyId: 'merge.main', tier: 'can', repos: [REPO] },
    ]);
    const row = await loadAutomationRow(w.services.db, w.burrowId, id);
    const automation = await toAutomation(w.services.db, row);
    expect(automation.definition?.steps.map((s) => s.id).at(-1)).toBe('merge');
    expect(automation.description).toContain('merges the fix once its checks pass');
    await done(id);
  });

  it('published again with merging, gets “Merge into main” unless a person set that key', async () => {
    const edit = async (automationId: string) => {
      const merging = recipeDefinition(plainRecipe({ fix: { mode: 'ask', merge: 'checks' } }));
      await w.ok(IDS.mara, saveAutomationDraft, {
        automationId,
        definition: JSON.parse(JSON.stringify(merging)),
      });
      await w.ok(IDS.mara, publishAutomationDraft, {
        automationId,
        definitionHash: await w.draftHash(automationId),
      });
      return grantsOf(automationId);
    };
    const fixing = async () =>
      (
        await w.ok(IDS.mara, createAutomation, {
          source: { kind: 'recipe', recipe: plainRecipe({ fix: { mode: 'ask' } }) },
          publish: true,
        })
      ).automationId;
    const id = await fixing();
    expect((await grantsOf(id)).map((g) => g.keyId)).not.toContain('merge.main');
    expect(await edit(id)).toContainEqual({ keyId: 'merge.main', tier: 'can', repos: [REPO] });
    await done(id);

    const kept = await fixing();
    await w.ok(IDS.mara, setAutomationKeys, {
      automationId: kept,
      grants: [
        { keyId: 'pr.comment', tier: 'can', repos: [REPO] },
        { keyId: 'pr.open', tier: 'can', repos: [REPO] },
        { keyId: 'merge.main', tier: 'ask', repos: [REPO] },
      ],
    });
    expect(await edit(kept)).toContainEqual({ keyId: 'merge.main', tier: 'ask', repos: [REPO] });
    await done(kept);
  });
});

describe('merging once the checks pass (AR-45…AR-47)', () => {
  it('merges once a person said yes to the fix and the checks pass, says so, and AR-42 then deletes the branch', async () => {
    const id = await recipe({ mode: 'ask' });
    const { n, runId, run, pr } = await fixed(id, 'Totals are off by a cent');
    expect(step(run, 'approve').state).toBe('succeeded');
    expect(run.status).toBe('waiting');
    const waiting = step(run, 'merge');
    expect(waiting).toMatchObject({
      state: 'waiting',
      inputSummary: `Waiting for checks on PR #${pr.number}`,
      prNumber: pr.number,
    });
    // The apps show “until” when it gives up: a day after it began waiting.
    expect(Date.parse(waiting.wakeAt as string) - Date.parse(waiting.startedAt as string)).toBe(
      24 * 60 * 60_000,
    );
    expect(merged(pr.number)).toEqual([]);
    // A check that is still running keeps it waiting, past the grace too.
    await checks(pr.headSha, { status: 'in_progress' });
    w.advance(5 * 60_000);
    await w.settle();
    expect(step(await w.run(runId), 'merge').state).toBe('waiting');
    expect(merged(pr.number)).toEqual([]);

    await checks(pr.headSha, { conclusion: 'success' });
    const after = await w.run(runId);
    expect(after.status).toBe('succeeded');
    expect(step(after, 'merge')).toMatchObject({
      state: 'succeeded',
      inputSummary: `Checks passed on PR #${pr.number}`,
      output: { merged: true, text: `Merged PR #${pr.number} into main.` },
    });
    expect(merged(pr.number)).toEqual([{ repo: REPO, number: pr.number, method: 'squash' }]);
    const [mirror] = await w.services.db.select().from(pullRequests).where(eq(pullRequests.id, pr.id));
    expect(mirror).toMatchObject({ state: 'merged', mergedById: await principalOf(id) });
    // One plain line from the automation in the run's thread.
    expect((await threadLines(runId, id)).at(-1)).toBe(`Merged PR #${pr.number} into main.`);
    const [signed] = await w.services.db
      .select()
      .from(events)
      .where(and(eq(events.type, 'pr.merged'), eq(events.actorId, await principalOf(id))));
    expect(signed?.text).toBe(`Merged PR #${pr.number} into main`);

    // The branch goes (AR-42).
    expect(await cleanUpMergedBranches(w.services, w.now(), new Map())).toBeGreaterThanOrEqual(1);
    expect(fake().deletedBranches).toContainEqual({ repo: REPO, branch: `feat/issue-${n}` });
    await done(id);
  });

  it('waits for the checks a repository runs on every merge, and never merges without them (TA-58)', async () => {
    const id = await recipe();
    const { runId, pr } = await fixed(id, 'CI never reported');
    // Its last merges passed “ci”: this repository runs it. The pull request shows no checks: past the grace it still
    // waits, and past its wait it is left for a person.
    await w.services.db.delete(prChecks);
    const earlier = await earlierMerges(pr, 2);
    await w.services.db
      .insert(prChecks)
      .values(earlier.map((prId) => ({ prId, name: 'ci', state: 'passed' as const })));
    w.advance(MERGE_CHECKS_GRACE_MS + 60_000);
    await poll();
    expect(step(await w.run(runId), 'merge').state).toBe('waiting');
    w.advance(24 * 60 * 60_000);
    await w.settle();
    const run = await w.run(runId);
    expect(run.status).toBe('failed');
    expect(step(run, 'merge')).toMatchObject({ inputSummary: `No checks ran on PR #${pr.number}` });
    expect(merged(pr.number)).toEqual([]);
    await done(id);
  });

  it('merges without checks after the short grace only in a repository known to run none', async () => {
    await w.services.db.delete(prChecks);
    const id = await recipe();
    const { runId, pr } = await fixed(id, 'No CI here');
    // Enough merges without checks, but the newest skipped one: not known to run none, so the full grace holds.
    const [newest] = await earlierMerges(pr, QUIET_MERGES_KNOWN);
    await w.services.db.insert(prChecks).values({ prId: newest as string, name: 'docs', state: 'skipped' });
    w.advance(MERGE_NO_CHECKS_GRACE_MS + 60_000);
    await poll();
    expect(step(await w.run(runId), 'merge').state).toBe('waiting');
    // Without that check the repository is known to run none: past the short grace, it merges.
    await w.services.db.delete(prChecks);
    await w.settle();
    const run = await w.run(runId);
    expect(run.status).toBe('succeeded');
    expect(step(run, 'merge')).toMatchObject({
      inputSummary: `No checks on PR #${pr.number}`,
      output: { text: `Merged PR #${pr.number} into main.` },
    });
    expect(merged(pr.number)).toHaveLength(1);
    await done(id);
  });
});

/**
 * Merges of the repository into main the mirror knows, without checks, as the newest: Whombat-only rows, so the
 * poller leaves them as they are.
 */
async function earlierMerges(pr: typeof pullRequests.$inferSelect, count: number) {
  const ids = Array.from({ length: count }, (_, i) => `${pr.id}-merged-${i}`);
  await w.services.db.insert(pullRequests).values(
    ids.map((id, i) => ({
      id,
      burrowId: pr.burrowId,
      repoId: pr.repoId,
      number: 9000 + pr.number * 10 + i,
      branch: `old/${id}`,
      baseBranch: 'main',
      title: 'An earlier change',
      state: 'merged' as const,
      headSha: 'c'.repeat(40),
      conversationId: pr.conversationId,
      openedAt: w.now(),
      mergedAt: w.now(),
      localOnly: true,
    })),
  );
  return ids;
}

describe('leaving it for a person (AR-46)', () => {
  /** The run failed at its merge step for `cause`, at its first try, nothing merged, and the thread said why. */
  async function leftForYou(automationId: string, runId: string, number: number, cause: string) {
    const run = await w.run(runId);
    expect(run.status).toBe('failed');
    const merge = step(run, 'merge');
    expect(merge).toMatchObject({ state: 'failed', output: { cause } });
    // What it found replaces “Waiting for checks on PR #n”.
    expect(merge.inputSummary).toContain(`PR #${number}`);
    expect(merge.inputSummary).not.toContain('Waiting');
    expect(merge.error).toContain(`PR #${number}`);
    expect(step(run, 'fix').attempt).toBe(0);
    expect(merged(number)).toEqual([]);
    expect((await threadLines(runId, automationId)).at(-1)).toContain(merge.error as string);
    return merge;
  }

  it('fails when the pull request changed after the review', async () => {
    tries(1);
    const id = await recipe();
    const { n, runId, pr } = await fixed(id, 'Pushed to after the review');
    await w.fakePush(REPO, `feat/issue-${n}`, 'One more thing');
    await poll();
    await leftForYou(id, runId, pr.number, 'changed');
    await done(id);
  });

  it('without a review bound to its commit, needs an approving review on GitHub as merge_pr does', async () => {
    /** The run's review, as if GitHub hadn't said which commit the fix left (`output.head` unknown). */
    const unbound = async (runId: string) => {
      const [fix] = await w.services.db
        .select()
        .from(automationRunSteps)
        .where(and(eq(automationRunSteps.runId, runId), eq(automationRunSteps.stepId, 'fix')));
      const { head: _head, ...output } = (fix?.output ?? {}) as Record<string, unknown>;
      await w.services.db
        .update(automationRunSteps)
        .set({ output: output as never })
        .where(and(eq(automationRunSteps.runId, runId), eq(automationRunSteps.stepId, 'fix')));
    };
    const id = await recipe();
    const first = await fixed(id, 'Nobody reviewed this commit');
    await unbound(first.runId);
    await checks(first.pr.headSha, { conclusion: 'success' });
    await leftForYou(id, first.runId, first.pr.number, 'needs_review');
    // Someone's approving review on GitHub is one.
    const second = await fixed(id, 'Approved on GitHub');
    await unbound(second.runId);
    await fake().simulateReview({ repo: REPO, number: second.pr.number, login: 'jdoe', state: 'approved' });
    await checks(second.pr.headSha, { conclusion: 'success' });
    expect((await w.run(second.runId)).status).toBe('succeeded');
    expect(merged(second.pr.number)).toHaveLength(1);
    await done(id);
  });

  it('fails with GitHub’s reason when GitHub refuses, and asks a person to check when it doesn’t answer', async () => {
    // With tries to spare: a refusal that isn't a clash with the base branch is for a person.
    const id = await recipe();
    const refused = await fixed(id, 'Protected main');
    fake().failNextMerge = new GitHubError(
      'At least 1 approving review is required by reviewers with write access.',
      405,
    );
    await checks(refused.pr.headSha, { conclusion: 'success' });
    const left = await leftForYou(id, refused.runId, refused.pr.number, 'refused');
    // GitHub's own reason, for the person.
    expect(left.error).toContain('At least 1 approving review is required');
    const lost = await fixed(id, 'GitHub went quiet');
    fake().failNextMerge = new Error('socket hang up');
    await checks(lost.pr.headSha, { conclusion: 'success' });
    const run = await w.run(lost.runId);
    expect(run.status).toBe('needs_review');
    expect(step(run, 'merge').state).toBe('uncertain');
    expect(step(run, 'merge').error).toContain(`PR #${lost.pr.number} may or may not be merged`);
    await done(id);
  });

  it('succeeds when someone merged it meanwhile', async () => {
    const id = await recipe();
    const { runId, pr } = await fixed(id, 'Merged by hand');
    await fake().simulateClose({ repo: REPO, number: pr.number, login: 'jdoe', merged: true });
    await poll();
    const run = await w.run(runId);
    expect(run.status).toBe('succeeded');
    expect(step(run, 'merge')).toMatchObject({
      state: 'succeeded',
      inputSummary: `PR #${pr.number} was already merged`,
      output: { merged: true, alreadyMerged: true, text: `PR #${pr.number} was already merged.` },
    });
    expect(merged(pr.number)).toEqual([]);
    await done(id);
  });
});

describe('its key (AR-45)', () => {
  const keys = (merge: 'can' | 'ask' | 'cannot', open: 'can' | 'cannot' = 'can') => [
    { keyId: 'pr.comment' as const, tier: 'can' as const, repos: [REPO] },
    { keyId: 'pr.open' as const, tier: open, repos: [REPO] },
    { keyId: 'merge.main' as const, tier: merge, repos: [REPO] },
  ];

  it('at No, stops the run as Blocked before anything is merged', async () => {
    const id = await recipe();
    await w.ok(IDS.mara, setAutomationKeys, { automationId: id, grants: keys('cannot') });
    const { runId, pr } = await fixed(id, 'Not allowed to merge');
    const run = await w.run(runId);
    expect(run.status).toBe('failed');
    expect(run.error).toContain('“Merge into main”');
    expect(step(run, 'merge')).toMatchObject({ state: 'blocked', error: run.error });
    expect(merged(pr.number)).toEqual([]);
    await done(id);
  });

  it('at Asks, asks in the run’s thread, and the yes merges once the checks pass', async () => {
    // Earlier merges here ran other checks, which this one would wait for (TA-58): this repository runs only “ci”.
    await w.services.db.delete(prChecks);
    const id = await recipe();
    await w.ok(IDS.mara, setAutomationKeys, { automationId: id, grants: keys('ask') });
    const { runId, run, pr } = await fixed(id, 'Ask before merging');
    expect(step(run, 'merge').state).toBe('waiting');
    expect(step(run, 'merge').inputSummary).toMatch(
      new RegExp(`^Asked to merge PR #${pr.number} into main \\(request #\\d+\\)$`),
    );
    const asked = await approvalOf(run, 'merge');
    expect(asked.title).toBe(`Merge PR #${pr.number} into main`);
    const [card] = await w.services.db
      .select()
      .from(messages)
      .where(eq(messages.id, asked.messageId as string));
    expect(card?.threadRootId).toBe((await loadRunRow(w.services.db, runId)).threadRootId);

    const yes = await decide(run, 'merge', 'approve');
    expect(step(yes, 'merge')).toMatchObject({
      state: 'waiting',
      inputSummary: `Waiting for checks on PR #${pr.number}`,
    });
    expect(merged(pr.number)).toEqual([]);
    await checks(pr.headSha, { conclusion: 'success' });
    const after = await w.run(runId);
    expect(after.status).toBe('succeeded');
    expect(step(after, 'merge').output.text).toBe(`Merged PR #${pr.number} into main.`);
    expect(merged(pr.number)).toHaveLength(1);
    await done(id);
  });

  it('is skipped when no pull request was opened', async () => {
    // Without “Also answer on GitHub” nothing checks that the pull request opened; at No it is posted for a person.
    const id = await recipe({}, { replyOnGitHub: false });
    await w.ok(IDS.mara, setAutomationKeys, {
      automationId: id,
      grants: keys('can', 'cannot').filter((g) => g.keyId !== 'pr.comment'),
    });
    const { run } = await reviewed(id, 'Prepared for a person');
    expect(step(run, 'pr').output).toMatchObject({ opened: false });
    expect(step(run, 'merge')).toMatchObject({ state: 'skipped', inputSummary: NOTHING_TO_MERGE });
    expect(run.status).toBe('succeeded');
    await done(id);
  });
});
