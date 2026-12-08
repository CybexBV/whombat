/**
 * A quiet agent step (docs/decisions/quiet-runs.md): its request is posted without telling anyone and marked as no news
 * (`messages.quiet`), so it is never unread and a thread made only of such requests is in no list of Chat. When the
 * agent's turn ended without saying anything (it answered `NO_REPLY`), the request is removed again, so a check that
 * found nothing leaves nothing behind. The run keeps the step, its output and its turn: the automation's run list shows
 * it like any other run.
 */
import { and, desc, eq, gt, inArray, isNull, or } from 'drizzle-orm';
import { removeLoneMessage } from '../../commands/message-edits';
import type { ApplyContext } from '../../commit/types';
import { automationRuns, dispatches, messages } from '../../db/schema/index';
import type { MessageRow } from '../../read/messages';
import type { AutomationRunRow, AutomationStepRow } from '../store';

const AT_WORK = ['queued', 'claimed', 'running'] as const;

/**
 * Removes the step's request once its turn ended and nothing was said after it. True when it went. In the step's
 * settling commit (or a retry's), signed by the automation.
 *
 * - A request in a thread that has more (a reply) goes when no message after it says something and no turn works on
 *   it; then its thread goes too when that is only quiet requests now.
 * - A request that starts its thread goes with the whole thread once nothing in it says anything and no turn works in
 *   it: other runs' quiet requests there go along, whichever run ends last.
 * - A request with copies of the files that started the run stays while a later step of the run may use them (it is in
 *   no list); the email or the message keeps the originals.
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
  if (!request || request.deletedAt || !request.quiet || request.burrowId !== run.burrowId) return false;
  const filesStay = request.attachmentIds.length > 0 && row.idx < run.definition.steps.length - 1;
  if (filesStay) return false;
  if (!request.threadRootId) return sweepQuietThread(ctx, run, request.id, request.id);
  const [said] = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.threadRootId, request.threadRootId),
        gt(messages.ord, request.ord),
        isNull(messages.deletedAt),
        eq(messages.quiet, false),
      ),
    )
    .limit(1);
  if (said) return false;
  const [busy] = await tx
    .select({ id: dispatches.id })
    .from(dispatches)
    .where(and(inArray(dispatches.state, AT_WORK), eq(dispatches.messageId, request.id)))
    .limit(1);
  if (busy) return false;
  await removeQuietly(ctx, run, request);
  await sweepQuietThread(ctx, run, request.threadRootId, null);
  return true;
}

/**
 * Removes a thread whose first message is a quiet request and that holds nothing else than quiet requests, once no turn
 * works in it, replies first. `mayDropFiles` names the one request whose files may go; another with files keeps the
 * thread (in no list). True when the thread went.
 */
async function sweepQuietThread(
  ctx: ApplyContext,
  run: AutomationRunRow,
  rootId: string,
  mayDropFiles: string | null,
): Promise<boolean> {
  const tx = ctx.tx;
  const [root] = await tx.select().from(messages).where(eq(messages.id, rootId)).for('update');
  if (!root || root.deletedAt || !root.quiet || root.burrowId !== run.burrowId) return false;
  const replies = await tx
    .select()
    .from(messages)
    .where(and(eq(messages.threadRootId, rootId), isNull(messages.deletedAt)))
    .orderBy(desc(messages.ord))
    .for('update');
  const all = [...replies, root];
  if (all.some((m) => !m.quiet || (m.attachmentIds.length > 0 && m.id !== mayDropFiles))) return false;
  const [busy] = await tx
    .select({ id: dispatches.id })
    .from(dispatches)
    .where(
      and(
        inArray(dispatches.state, AT_WORK),
        or(
          eq(dispatches.threadRootId, rootId),
          inArray(
            dispatches.messageId,
            all.map((m) => m.id),
          ),
        ),
      ),
    )
    .limit(1);
  if (busy) return false;
  for (const m of all) await removeQuietly(ctx, run, m);
  // Runs whose thread it was (this one, or another about the same item that goes on in it): a later step or notice of
  // theirs starts a new one.
  await tx
    .update(automationRuns)
    .set({ threadRootId: null })
    .where(and(eq(automationRuns.burrowId, run.burrowId), eq(automationRuns.threadRootId, rootId)));
  if (run.threadRootId === rootId) run.threadRootId = null;
  return true;
}

/** One quiet request removed as `delete_message` removes a message, signed (`message.deleted` with `quiet: true`). */
async function removeQuietly(ctx: ApplyContext, run: AutomationRunRow, m: MessageRow): Promise<void> {
  const event = await ctx.emit({
    type: 'message.deleted',
    kind: 'Messages',
    text: null,
    where: null,
    aboutId: m.authorId,
    payload: {
      messageId: m.id,
      conversationId: m.conversationId,
      threadRootId: m.threadRootId,
      removed: true,
      replies: 0,
      moderation: false,
      quiet: true,
      runId: run.id,
    },
  });
  await removeLoneMessage(ctx, m, event.id);
}
