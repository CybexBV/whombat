/**
 * A quiet agent step (docs/decisions/quiet-runs.md): its request is posted without telling anyone, and when the agent's
 * turn ended without posting anything after it in the run's thread (it answered `NO_REPLY`), the request is removed
 * from Chat again, so a check that found nothing leaves no thread. The run keeps the step, its output and its turn:
 * the automation's run list shows it like any other run.
 */
import { and, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import { removeLoneMessage } from '../../commands/message-edits';
import type { ApplyContext } from '../../commit/types';
import { automationRunSteps, automationRuns, dispatches, messages } from '../../db/schema/index';
import { type AutomationRunRow, type AutomationStepRow, loadRunRow } from '../store';

/**
 * Removes the step's request when nothing came after it in its thread and no turn still works on it. True when it was
 * removed. In the step's settling commit, signed by the automation. A request that carries the files of what started
 * the run (copies: the email or the message keeps its own) goes with them only when no later step of the run may use
 * them. A request that was a reply takes its thread's first message along when that is another quiet request whose
 * step is done and only kept for this one (two runs about the same item).
 */
export async function removeQuietRequest(
  ctx: ApplyContext,
  run: AutomationRunRow,
  row: Pick<AutomationStepRow, 'idx' | 'promptMessageId'>,
): Promise<boolean> {
  const id = row.promptMessageId;
  if (!id) return false;
  const tx = ctx.tx;
  const [request] = await tx.select().from(messages).where(eq(messages.id, id)).for('update');
  if (!request || request.deletedAt || request.burrowId !== run.burrowId) return false;
  if (request.attachmentIds.length && row.idx < run.definition.steps.length - 1) return false;
  const root = request.threadRootId ?? request.id;
  // Anything after it in its thread — the agent's answer, a card, the person's own words — keeps it.
  const [later] = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.threadRootId, root), gt(messages.ord, request.ord), isNull(messages.deletedAt)))
    .limit(1);
  if (later) return false;
  // A turn still at work on it — anywhere in the thread it starts, or on the request itself — keeps it.
  const [busy] = await tx
    .select({ id: dispatches.id })
    .from(dispatches)
    .where(
      and(
        inArray(dispatches.state, ['queued', 'claimed', 'running']),
        request.threadRootId
          ? eq(dispatches.messageId, request.id)
          : or(eq(dispatches.threadRootId, root), eq(dispatches.messageId, request.id)),
      ),
    )
    .limit(1);
  if (busy) return false;
  const event = await ctx.emit({
    type: 'message.deleted',
    kind: 'Messages',
    text: null,
    where: null,
    aboutId: request.authorId,
    payload: {
      messageId: request.id,
      conversationId: request.conversationId,
      threadRootId: request.threadRootId,
      removed: true,
      replies: 0,
      moderation: false,
      quiet: true,
      runId: run.id,
    },
  });
  await removeLoneMessage(ctx, request, event.id);
  // Runs whose thread was this request (this one, or a later run about the same item that goes on in it): a later step
  // or notice of theirs starts a new one.
  await tx
    .update(automationRuns)
    .set({ threadRootId: null })
    .where(and(eq(automationRuns.burrowId, run.burrowId), eq(automationRuns.threadRootId, request.id)));
  if (run.threadRootId === request.id) run.threadRootId = null;
  if (request.threadRootId) await removeKeptRoot(ctx, run.burrowId, request.threadRootId);
  return true;
}

/** The thread's first message, when it is a quiet step's request whose turn ended done: it goes now if it may. */
async function removeKeptRoot(ctx: ApplyContext, burrowId: string, rootId: string): Promise<void> {
  const owners = await ctx.tx
    .select({ runId: automationRunSteps.runId, idx: automationRunSteps.idx })
    .from(automationRunSteps)
    .innerJoin(automationRuns, eq(automationRuns.id, automationRunSteps.runId))
    .where(
      and(
        eq(automationRuns.burrowId, burrowId),
        eq(automationRuns.threadRootId, rootId),
        eq(automationRunSteps.promptMessageId, rootId),
        eq(automationRunSteps.state, 'succeeded'),
      ),
    );
  for (const owner of owners) {
    const run = await loadRunRow(ctx.tx, owner.runId);
    const step = run.definition.steps[owner.idx];
    if (step?.kind !== 'dispatch_agent' || !step.quiet) continue;
    if (!(await removeQuietRequest(ctx, run, { idx: owner.idx, promptMessageId: rootId }))) continue;
    await ctx.tx
      .update(automationRunSteps)
      .set({ output: sql`${automationRunSteps.output} || '{"quietRemoved": true}'::jsonb` })
      .where(and(eq(automationRunSteps.runId, owner.runId), eq(automationRunSteps.idx, owner.idx)));
    return;
  }
}
