/**
 * A quiet agent step (docs/decisions/quiet-runs.md): its request is posted without telling anyone, and when the agent's
 * turn ended without posting anything after it in the run's thread (it answered `NO_REPLY`), the request is removed
 * from Chat again, so a check that found nothing leaves no thread. The run keeps the step, its output and its turn:
 * the automation's run list shows it like any other run.
 */
import { and, eq, gt, inArray, isNull, or } from 'drizzle-orm';
import { removeLoneMessage } from '../../commands/message-edits';
import type { ApplyContext } from '../../commit/types';
import { automationRuns, dispatches, messages } from '../../db/schema/index';
import type { AutomationRunRow, AutomationStepRow } from '../store';

/**
 * Removes the step's request when nothing came after it in its thread and no turn still works there. True when it was
 * removed. In the step's settling commit, signed by the automation; a request that carries the files of what started
 * the run stays, so the person can still find them.
 */
export async function removeQuietRequest(
  ctx: ApplyContext,
  run: AutomationRunRow,
  row: Pick<AutomationStepRow, 'promptMessageId'>,
): Promise<boolean> {
  const id = row.promptMessageId;
  if (!id) return false;
  const tx = ctx.tx;
  const [request] = await tx.select().from(messages).where(eq(messages.id, id)).for('update');
  if (!request || request.deletedAt || request.burrowId !== run.burrowId) return false;
  if (request.attachmentIds.length) return false;
  const root = request.threadRootId ?? request.id;
  // Anything after it in its thread — the agent's answer, a card, the person's own words — keeps it.
  const [later] = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.threadRootId, root), gt(messages.ord, request.ord), isNull(messages.deletedAt)))
    .limit(1);
  if (later) return false;
  const [busy] = await tx
    .select({ id: dispatches.id })
    .from(dispatches)
    .where(
      and(
        inArray(dispatches.state, ['queued', 'claimed', 'running']),
        or(eq(dispatches.threadRootId, root), eq(dispatches.messageId, request.id)),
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
  return true;
}
