/**
 * What the merge tests share (merge.int.test.ts, merge-again.int.test.ts): a recipe on whombat/billing that assesses new
 * issues, fixes bugs and merges the fix, on the world's FakeGitHub and FAKE AGENTS, and the steps that take a run up to
 * its merge.
 */
import type { AutomationRecipeInput, AutomationRun, ReportAssessmentInput } from '@whombat/core';
import { recipeInstructions } from '@whombat/core';
import { and, asc, eq } from 'drizzle-orm';
import { afterEach, expect } from 'vitest';
import { decideApproval } from '../../commands/approvals';
import { approvals, automations, dispatches, messages, pullRequests } from '../../db/schema/index';
import type { FakeGitHub } from '../../github/fake';
import { callTool } from '../../mcp/server';
import { type AutomationWorld, IDS } from '../../test/automations';
import { FIX_TRIES_MAX } from '../again';
import { createAutomation, deleteAutomation } from '../commands';
import { loadAutomationRow, loadRunRow, toAutomation } from '../store';

export const REPO = 'whombat/billing';
const BILLING = IDS.billing;

type Fix = NonNullable<AutomationRecipeInput['fix']>;

export function mergeKit(w: AutomationWorld) {
  const fake = (): FakeGitHub => {
    const f = w.services.github.fake;
    if (!f) throw new Error('no FakeGitHub');
    return f;
  };

  /** One poll cycle of the burrow's repos, then the engine until nothing moves. */
  async function poll() {
    const report = await w.services.github.poller.pollNow({ burrowId: w.burrowId });
    if (report.errors.length) throw new Error(report.errors.join('; '));
    await w.settle();
  }

  const plainRecipe = (over: Partial<AutomationRecipeInput> = {}) => {
    const when = { kind: 'github' as const, repo: REPO, events: ['issue_opened' as const] };
    return {
      when,
      job: 'assess' as const,
      instructions: recipeInstructions('assess', when),
      conversationId: BILLING,
      replyOnGitHub: true,
      ...over,
    };
  };

  /**
   * A recipe that assesses new issues, fixes bugs and merges the fix, made and published. It fixes a sure, small bug on
   * its own unless `fix` says ask: these tests are about the merge, and a person's yes before the fix only costs time
   * (the first merge test still asks).
   */
  async function recipe(fix: Partial<Fix> = {}, over: Partial<AutomationRecipeInput> = {}): Promise<string> {
    const { automationId } = await w.ok(IDS.mara, createAutomation, {
      source: {
        kind: 'recipe',
        recipe: plainRecipe({ fix: { mode: 'auto', maxPerDay: 20, merge: 'checks', ...fix }, ...over }),
      },
      publish: true,
    });
    await poll();
    return automationId;
  }

  async function grantsOf(automationId: string) {
    const row = await loadAutomationRow(w.services.db, w.burrowId, automationId);
    return (await toAutomation(w.services.db, row)).grants;
  }

  async function principalOf(automationId: string) {
    const [a] = await w.services.db.select().from(automations).where(eq(automations.id, automationId));
    return a?.principalId as string;
  }

  const step = (run: AutomationRun, id: string) => {
    const s = run.steps.find((x) => x.stepId === id);
    if (!s) throw new Error(`no step ${id}`);
    return s;
  };

  const bug: ReportAssessmentInput = {
    kind: 'bug',
    importance: 'high',
    confidence: 'high',
    size: 'small',
    summary: 'Totals are rounded twice.',
    fixPlan: 'Round once, in totals.ts.',
    recommends: 'change',
  };

  async function approvalOf(run: AutomationRun, id: string) {
    const [a] = await w.services.db
      .select()
      .from(approvals)
      .where(eq(approvals.id, step(run, id).approvalId as string));
    if (!a) throw new Error(`no approval for ${id}`);
    return a;
  }

  async function decide(run: AutomationRun, id: string, decision: 'approve' | 'decline') {
    const a = await approvalOf(run, id);
    await w.ok(IDS.mara, decideApproval, { number: a.number, decision });
    await w.settle();
    return w.run(run.id);
  }

  /** The FAKE AGENT answers an agent step; `push` lands a commit on the branch first. */
  async function agentStep(runId: string, id: string, text: string, push?: string) {
    const dispatchId = step(await w.run(runId), id).dispatchId as string;
    expect(dispatchId).toBeTruthy();
    if (push) await w.fakePush(REPO, push, `Round once (${runId})`);
    await w.fakeAgentReply(dispatchId, text);
    await w.settle();
    return w.run(runId);
  }

  /**
   * A new issue, assessed as a bug, a person's yes when the recipe asks for one, the fix pushed, the review's “Approve”:
   * the run past its review.
   */
  async function reviewed(automationId: string, title: string) {
    // A member's issue: with nothing else in the way, an automatic fix needs no yes.
    const n = await fake().simulateOpenIssue({ repo: REPO, title, login: 'jdoe', association: 'MEMBER' });
    await poll();
    const runs = await w.runs(automationId);
    const runId = (runs.at(-1) as AutomationRun).id;
    expect((await loadRunRow(w.services.db, runId)).scope).toMatchObject({ number: n });
    const ask = step(await w.run(runId), 'ask').dispatchId as string;
    await w.services.db.update(dispatches).set({ state: 'running' }).where(eq(dispatches.id, ask));
    await callTool(
      w.services,
      { dispatchId: ask, agentId: IDS.dusty, burrowId: w.burrowId },
      'report_assessment',
      bug,
    );
    await w.fakeAgentReply(ask, 'A rounding bug in totals.ts.');
    await w.settle();
    let run = await w.run(runId);
    if (step(run, 'approve').state === 'waiting') run = await decide(run, 'approve', 'approve');
    else expect(step(run, 'approve').state).toBe('skipped');
    run = await agentStep(runId, 'fix', 'Added a failing test, then rounded once.', `feat/issue-${n}`);
    expect(step(run, 'fix').output.head).toEqual(expect.any(String));
    run = await agentStep(runId, 'review', 'Approve: the test fails without the fix and passes with it.');
    return { n, runId, run };
  }

  /** `reviewed`, and the fix's pull request as the mirror has it: the run up to its merge step. */
  async function fixed(automationId: string, title: string) {
    const { n, runId, run } = await reviewed(automationId, title);
    const [pr] = await w.services.db
      .select()
      .from(pullRequests)
      .where(eq(pullRequests.branch, `feat/issue-${n}`));
    if (!pr) throw new Error('no pull request');
    // The pull request is the reviewed commit.
    expect(pr.headSha).toBe(step(run, 'fix').output.head);
    // The poller sees it open, as it would long before anything happens to it.
    await poll();
    return { n, runId, run: await w.run(runId), pr };
  }

  async function checks(
    sha: string,
    o: { status?: 'in_progress' | 'completed'; conclusion?: 'success' | 'failure' },
  ) {
    await fake().simulateCheckRun({ repo: REPO, sha, name: 'ci', ...o });
    await poll();
  }

  /** The automation's lines in the run's thread. */
  async function threadLines(runId: string, automationId: string) {
    const run = await loadRunRow(w.services.db, runId);
    const rows = await w.services.db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.threadRootId, run.threadRootId as string),
          eq(messages.authorId, await principalOf(automationId)),
        ),
      )
      .orderBy(asc(messages.ord));
    return rows.map((m) => m.text);
  }

  const merged = (number: number) => fake().merges.filter((m) => m.repo === REPO && m.number === number);

  async function done(automationId: string) {
    await w.ok(IDS.mara, deleteAutomation, { automationId });
  }

  /**
   * The most tries the engine makes at a fix. Tests of how a merge leaves its pull request for a person make one, so the
   * run ends there; a fix that goes round again by itself has its own tests below.
   */
  const tries = (n: number) => {
    w.services.automations.options.fixTriesMax = n;
  };
  afterEach(() => tries(FIX_TRIES_MAX));

  return {
    fake,
    poll,
    plainRecipe,
    recipe,
    grantsOf,
    principalOf,
    step,
    bug,
    approvalOf,
    decide,
    agentStep,
    reviewed,
    fixed,
    checks,
    threadLines,
    merged,
    done,
    tries,
  };
}
