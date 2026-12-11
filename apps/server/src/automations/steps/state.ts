import { type JsonObject, trackerAccessAsked } from '@whombat/core';
import { and, eq, type SQL, sql } from 'drizzle-orm';
import { settleResolvedThreads } from '../../chats/settle';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import { automationRunSteps, automationRuns, automations, trackerItems } from '../../db/schema/index';
import { conflict, notFound } from '../../lib/errors';
import { revokeSettledGrants } from '../../trackers/access';
import { stopRunRequests } from '../../trackers/features';
import { settleResolvedSetupRuns } from '../../trackers/findings';
import { scopeReport } from '../../trackers/items';
import { noticeUnlandedFix } from '../../trackers/unlanded';
import { assessmentReported } from '../assessment';
import { cancelOpenSteps, cancelRunDispatches } from '../commands';
import { postRunNotice } from '../notice';
import { type AutomationRunRow, type AutomationStepRow, loadStepRows, publishAutomation } from '../store';
import { removeQuietRequestsAtEnd } from './quiet';

export async function lockRun(tx: Tx, input: { runId: string; fence: number; owner: string }) {
  const [run] = await tx
    .select()
    .from(automationRuns)
    .where(eq(automationRuns.id, input.runId))
    .for('update');
  if (!run) throw notFound('Automation run');
  if (run.fence !== input.fence || run.leaseOwner !== input.owner)
    throw conflict('Another engine holds this run now.');
  return run;
}

/**
 * `values` on step `idx`. Its `messageIds` are added to the step's, never put in their place: a step's messages are
 * every message it or its run posted about it, in every attempt (an earlier attempt's notice too), since what an
 * outsiders' turn reads of a `connection_actions` step's messages is only a line (`runtime/outsiders-view.ts`).
 */
export async function updateStep(
  tx: Tx,
  runId: string,
  idx: number,
  values: Partial<typeof automationRunSteps.$inferInsert>,
  now: Date,
) {
  const { messageIds, ...rest } = values;
  await tx
    .update(automationRunSteps)
    .set({
      ...rest,
      ...(messageIds?.length ? { messageIds: withStepMessages(messageIds) } : {}),
      updatedAt: now,
    })
    .where(and(eq(automationRunSteps.runId, runId), eq(automationRunSteps.idx, idx)));
}

/** A step's `message_ids` with `ids` added after those it has, each once (see `updateStep`). */
export function withStepMessages(ids: readonly string[]): SQL {
  return sql`array_cat(${automationRunSteps.messageIds}, array(select t.id from unnest(${sql.param([...ids])}::text[]) with ordinality as t(id, n) where t.id <> all(${automationRunSteps.messageIds}) order by t.n))`;
}

export async function stopRun(
  ctx: ApplyContext,
  run: AutomationRunRow,
  status: 'succeeded' | 'failed' | 'cancelled' | 'needs_review',
  error: string | null,
  /**
   * `noticeOn`: the step the run stopped at, whose messages the notice joins (a `connection_actions` step's: what an
   * outsiders' turn reads of them is only a summary, `runtime/outsiders-view.ts`).
   */
  o: { quiet?: boolean; noticeOn?: number } = {},
) {
  const finished = status !== 'needs_review';
  await ctx.tx
    .update(automationRuns)
    .set({
      status,
      error,
      updatedAt: ctx.now,
      ...(finished ? { finishedAt: ctx.now, leaseOwner: null, leaseExpiresAt: null } : {}),
    })
    .where(eq(automationRuns.id, run.id));
  if (finished) {
    await cancelRunDispatches(ctx.tx, run.id, ctx.now, ctx);
    // A step left waiting (a yes asked for, a turn, checks) waits for nothing any more: settled as Cancel settles it,
    // so the run's page doesn't offer to approve it. Steps it never reached stay as they are: what a report's thread
    // says about an unlanded fix reads them.
    if (status !== 'succeeded') await cancelOpenSteps(ctx.tx, run.id, ctx.now, ['waiting']);
    revokeTrackerAccessAfter(ctx, run);
    // A feature request it still waited on no longer waits (report-trackers.md TA-44).
    await stopRunRequests(ctx, run.id);
    // Quiet requests kept for the files a later step might use go now that the run is done with them.
    if (status === 'succeeded') await removeQuietRequestsAtEnd(ctx, run);
  }
  const [automation] = await ctx.tx.select().from(automations).where(eq(automations.id, run.automationId));
  const name = automation?.name ?? 'an automation';
  const text =
    status === 'succeeded'
      ? `Ran “${name}”`
      : status === 'needs_review'
        ? `“${name}” is waiting for a check of a step`
        : status === 'cancelled'
          ? `Stopped “${name}”`
          : `“${name}” didn’t finish`;
  await ctx.emit({
    type: `automation.run.${status}`,
    kind: 'System',
    text,
    where: null,
    payload: { automationId: run.automationId, runId: run.id, number: run.number, status },
  });
  if (status !== 'succeeded' && !o.quiet) {
    const notice = await postRunNotice(ctx, run, name, status, error);
    if (notice && o.noticeOn !== undefined)
      await ctx.tx
        .update(automationRunSteps)
        .set({ messageIds: withStepMessages([notice]), updatedAt: ctx.now })
        .where(and(eq(automationRunSteps.runId, run.id), eq(automationRunSteps.idx, o.noticeOn)));
  }
  // Once, when the run first ends: a run finished again says nothing more.
  if (finished && !run.finishedAt) {
    const steps = await loadStepRows(ctx.tx, run.id);
    // A customer's bug it set out to fix and didn't: its thread says why and the person's Inbox has it (TA-61).
    await noticeUnlandedFix(ctx, run, steps, status);
    if (status === 'succeeded') {
      await settleNothingToDo(ctx, run, steps);
      await settleResolvedSetupAfterAssessment(ctx, run, steps);
    }
  }
  await publishAutomation(ctx, ctx.burrow.id, run.automationId);
}

/**
 * Whether a finding run reported "nothing to do" (`closes: true`, not recommending a change): its thread
 * settles as soon as the run succeeds.
 */
export function isFindingNothingToDo(
  run: Pick<AutomationRunRow, 'threadRootId' | 'scope'>,
  steps: readonly { output: unknown }[],
): boolean {
  if (!run.threadRootId || scopeReport(run.scope)?.type !== 'finding') return false;
  return steps.some((s) => {
    const out = s.output as { closes?: unknown; assessment?: { recommends?: unknown } } | null;
    return out?.closes === true && out.assessment?.recommends !== 'change';
  });
}

type FindingStepGuardRow = Pick<
  AutomationStepRow,
  'idx' | 'stepId' | 'kind' | 'state' | 'startedAt' | 'approvalId' | 'prNumber' | 'output'
>;

/**
 * Whether a finding run carries anything that must keep its thread from auto-settling on resolve: a bug verdict,
 * a recommended code change, a fix/approval card, a started fix step, or an opened pull request.
 */
export function findingRunBlocksSetupSettle(
  run: Pick<AutomationRunRow, 'definition'>,
  steps: readonly FindingStepGuardRow[],
): boolean {
  for (const s of steps) {
    if (s.approvalId || s.prNumber !== null) return true;
    const started = s.startedAt !== null || (s.state !== 'pending' && s.state !== 'skipped');
    if (started) {
      if (s.kind === 'request_approval' || s.kind === 'open_pull_request' || s.stepId === 'fix') return true;
      const defStep = run.definition.steps[s.idx];
      if (defStep?.kind === 'dispatch_agent' && defStep.workspace?.access === 'write') return true;
    }
    const out = s.output as { assessment?: { kind?: unknown; recommends?: unknown } } | null;
    if (out?.assessment?.kind === 'bug' || out?.assessment?.recommends === 'change') return true;
  }
  return false;
}

/**
 * Whether a finished finding run ended with a setup verdict (reported an assessment that is not nothing-to-do,
 * not a bug or recommended change, no fix card, no fix started, no pull request): eligible to settle with
 * "It’s sorted now." once the finding resolves.
 */
export function isFindingSetupVerdict(
  run: Pick<AutomationRunRow, 'status' | 'threadRootId' | 'scope' | 'definition'>,
  steps: readonly FindingStepGuardRow[],
): boolean {
  if (run.status !== 'succeeded' || !run.threadRootId || scopeReport(run.scope)?.type !== 'finding')
    return false;
  if (isFindingNothingToDo(run, steps)) return false;
  if (findingRunBlocksSetupSettle(run, steps)) return false;
  return steps.some((s) => {
    const out = s.output as { closes?: unknown; assessment?: unknown } | null;
    return out?.closes !== true && assessmentReported(out?.assessment);
  });
}

/**
 * A tracker's finding the agent found nothing to do about (it reported `closes`, recommending no change) is put away:
 * the run's thread settles at once. One that needs someone, the organization's setup or a fix, stays open.
 */
async function settleNothingToDo(
  ctx: ApplyContext,
  run: AutomationRunRow,
  steps: readonly { output: unknown }[],
): Promise<void> {
  if (isFindingNothingToDo(run, steps))
    await settleResolvedThreads(ctx, run.conversationId, [run.threadRootId as string]);
}

/**
 * If a finding resolved while its assessment run was still running, the poller skipped settling the active thread.
 * Once the run succeeds with a setup verdict, recheck the mirrored finding and settle the thread if it is already
 * resolved (and not a checkup finding).
 */
async function settleResolvedSetupAfterAssessment(
  ctx: ApplyContext,
  run: AutomationRunRow,
  steps: readonly FindingStepGuardRow[],
): Promise<void> {
  const report = scopeReport(run.scope);
  if (report?.type !== 'finding') return;
  if (!isFindingSetupVerdict({ ...run, status: 'succeeded' }, steps)) return;
  const [item] = await ctx.tx
    .select({ findingState: trackerItems.findingState, findingSource: trackerItems.findingSource })
    .from(trackerItems)
    .where(
      and(eq(trackerItems.connectionId, report.connectionId), eq(trackerItems.externalId, report.reportId)),
    )
    .limit(1);
  if (item?.findingState !== 'resolved' || item.findingSource === 'checkup') return;
  await settleResolvedSetupRuns(ctx, report.connectionId, report.reportId);
}

/**
 * A step with organization access settled, or its run stopped (report-trackers.md TA-10, TA-23: every agent step of a
 * tracker run that neither writes code nor gives a verdict asks for it): its access is revoked after the commit, in the
 * background; what the tracker doesn't confirm the poller's sweep tries again.
 */
export function revokeTrackerAccessAfter(ctx: ApplyContext, run: AutomationRunRow): void {
  if (!scopeReport(run.scope) || !run.definition.steps.some(trackerAccessAsked)) return;
  const services = ctx.services;
  ctx.after(async () => services.tracker.background(() => revokeSettledGrants(services, { runId: run.id })));
}

/** A step that may not run: signed as Blocked by the automation, the run fails. */
export async function block(ctx: ApplyContext, run: AutomationRunRow, idx: number, reason: string) {
  await updateStep(ctx.tx, run.id, idx, { state: 'blocked', error: reason, finishedAt: ctx.now }, ctx.now);
  const [automation] = await ctx.tx
    .select({ name: automations.name })
    .from(automations)
    .where(eq(automations.id, run.automationId));
  await ctx.emit({
    type: 'automation.step.blocked',
    kind: 'Blocked',
    text: `“${automation?.name ?? 'An automation'}” stopped before a step: ${reason}`.slice(0, 500),
    where: null,
    payload: { runId: run.id, number: run.number, idx },
  });
  await stopRun(ctx, run, 'failed', reason, noticeOnStep(run, idx));
}

/** Where a run's notice is kept when it stops at step `idx`: on a `connection_actions` step, with its own messages. */
export function noticeOnStep(run: Pick<AutomationRunRow, 'definition'>, idx: number): { noticeOn?: number } {
  return run.definition.steps[idx]?.kind === 'connection_actions' ? { noticeOn: idx } : {};
}

/** A step that has nothing to do here: skipped, with why, and the run goes on. */
export async function skipStep(
  ctx: ApplyContext,
  run: AutomationRunRow,
  idx: number,
  base: Partial<typeof automationRunSteps.$inferInsert>,
  reason: string,
  output: JsonObject = { reason },
) {
  await updateStep(
    ctx.tx,
    run.id,
    idx,
    { ...base, state: 'skipped', finishedAt: ctx.now, inputSummary: reason, output },
    ctx.now,
  );
  await ctx.tx
    .update(automationRuns)
    .set({ status: 'running', updatedAt: ctx.now })
    .where(eq(automationRuns.id, run.id));
}
