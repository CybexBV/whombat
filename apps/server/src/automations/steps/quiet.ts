/**
 * A quiet agent step (docs/decisions/quiet-runs.md): its request is posted without telling anyone and marked as no news
 * (`messages.quiet`), so it is never unread and a thread made only of such requests is in no list of Chat. When the
 * agent's turn ended without saying anything (it answered `NO_REPLY`), the request is removed again, so a check that
 * found nothing leaves nothing behind. The run keeps the step, its output and its turn: the automation's run list shows
 * it like any other run.
 */
import { and, desc, eq, gt, inArray, isNull, ne, or, type SQL, sql } from 'drizzle-orm';
import { removeLoneMessage } from '../../commands/message-edits';
import type { ApplyContext } from '../../commit/types';
import {
  automationRunSteps,
  automationRuns,
  dispatches,
  messageColumns,
  messages,
  principals,
} from '../../db/schema/index';
import type { MessageRow } from '../../read/messages';
import { type AutomationRunRow, type AutomationStepRow, publishRun } from '../store';

const AT_WORK = ['queued', 'claimed', 'running'] as const;

/**
 * Removes the step's request once its turn ended and nothing was said after it. True when it went. In the step's
 * settling commit (or a retry's), signed by the automation.
 *
 * - A request in a thread that has more (a reply) goes when no agent or Whombat said something after it and no turn
 *   works on it (a person's reply there is no answer to it); then its thread goes too when that is only quiet requests
 *   now.
 * - A request that starts its thread goes with the whole thread once nothing in it says anything and no turn works in
 *   it: other runs' quiet requests there go along, whichever run ends last.
 * - A request with copies of the files that started the run stays while the run may still use them (in no list): a
 *   later step, or this step tried again (`retry`), which keeps their ids. They go with the request, or with the thread
 *   it started, when the run's last step ends; the email or the message keeps the originals.
 */
export async function removeQuietRequest(
  ctx: ApplyContext,
  run: AutomationRunRow,
  row: Pick<AutomationStepRow, 'idx' | 'promptMessageId'>,
  /** `retry`: this step asks again and keeps the files; `runEnded`: the run is done with them. */
  o: { retry?: boolean; runEnded?: boolean } = {},
): Promise<boolean> {
  const id = row.promptMessageId;
  if (!id) return false;
  const tx = ctx.tx;
  const [request] = await tx.select(messageColumns).from(messages).where(eq(messages.id, id)).for('update');
  if (!request || request.deletedAt || !request.quiet || request.burrowId !== run.burrowId) return false;
  const filesDone = o.runEnded === true || (!o.retry && row.idx === run.definition.steps.length - 1);
  if (request.attachmentIds.length > 0 && !filesDone) return false;
  if (!request.threadRootId) return sweepQuietThread(ctx, run, request.id, request.id);
  // What answers the request is said by an agent or Whombat after it; a person's own reply there meanwhile isn't an answer
  // to a request they never saw, and stays without it.
  const [said] = await tx
    .select({ id: messages.id })
    .from(messages)
    .innerJoin(principals, eq(principals.id, messages.authorId))
    .where(
      and(
        eq(messages.threadRootId, request.threadRootId),
        gt(messages.ord, request.ord),
        isNull(messages.deletedAt),
        eq(messages.quiet, false),
        ne(principals.kind, 'person'),
      ),
    )
    .limit(1);
  if (said) return false;
  if (await turnAhead(ctx, run, eq(dispatches.messageId, request.id))) return false;
  await removeQuietly(ctx, run, request);
  // The thread's first message may be this run's earlier try, kept for its files until now.
  const ownRoot = filesDone && run.threadRootId === request.threadRootId ? request.threadRootId : null;
  await sweepQuietThread(ctx, run, request.threadRootId, ownRoot);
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
  const [root] = await tx.select(messageColumns).from(messages).where(eq(messages.id, rootId)).for('update');
  if (!root || root.deletedAt || !root.quiet || root.burrowId !== run.burrowId) return false;
  const replies = await tx
    .select(messageColumns)
    .from(messages)
    .where(and(eq(messages.threadRootId, rootId), isNull(messages.deletedAt)))
    .orderBy(desc(messages.ord))
    .for('update');
  const all = [...replies, root];
  if (all.some((m) => !m.quiet || (m.attachmentIds.length > 0 && m.id !== mayDropFiles))) return false;
  const inThread = or(
    eq(dispatches.threadRootId, rootId),
    inArray(
      dispatches.messageId,
      all.map((m) => m.id),
    ),
  );
  if (inThread && (await turnAhead(ctx, run, inThread))) return false;
  for (const m of all) await removeQuietly(ctx, run, m);
  // Runs whose thread it was (this one, or another about the same item that goes on in it): a later step or notice of
  // theirs starts a new one, and their pages lose the link now (this run's goes out with its step).
  const freed = await tx
    .update(automationRuns)
    .set({ threadRootId: null })
    .where(and(eq(automationRuns.burrowId, run.burrowId), eq(automationRuns.threadRootId, rootId)))
    .returning({ id: automationRuns.id });
  if (run.threadRootId === rootId) run.threadRootId = null;
  for (const other of freed) if (other.id !== run.id) await publishRun(ctx, other.id);
  return true;
}

/**
 * Whether a turn works there (`where` names the turns), or will again: one at work, or another run's agent step that
 * still waits on its turn there. A turn that handed its T3 Code wait to Whombat has ended, yet its step goes on in a new
 * turn in the same thread (docs/decisions/outsiders-turns.md). This run's own step is the one ending or asking again.
 */
async function turnAhead(ctx: ApplyContext, run: AutomationRunRow, where: SQL): Promise<boolean> {
  const [busy] = await ctx.tx
    .select({ id: dispatches.id })
    .from(dispatches)
    .leftJoin(automationRunSteps, eq(automationRunSteps.dispatchId, dispatches.id))
    .where(
      and(
        where,
        or(
          inArray(dispatches.state, AT_WORK),
          and(eq(automationRunSteps.state, 'waiting'), ne(automationRunSteps.runId, run.id)),
        ),
      ),
    )
    .limit(1);
  return !!busy;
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

/**
 * When a run ended done: its quiet steps' requests still there (kept for the files a later step might use) go the same
 * way, now that nothing of the run needs them.
 */
export async function removeQuietRequestsAtEnd(ctx: ApplyContext, run: AutomationRunRow): Promise<void> {
  const quiet = new Set(
    run.definition.steps.flatMap((s, idx) => (s.kind === 'dispatch_agent' && s.quiet ? [idx] : [])),
  );
  if (!quiet.size) return;
  const rows = await ctx.tx
    .select({ idx: automationRunSteps.idx, promptMessageId: automationRunSteps.promptMessageId })
    .from(automationRunSteps)
    .where(and(eq(automationRunSteps.runId, run.id), eq(automationRunSteps.state, 'succeeded')));
  for (const row of rows) {
    if (!quiet.has(row.idx) || !row.promptMessageId) continue;
    if (!(await removeQuietRequest(ctx, run, row, { runEnded: true }))) continue;
    await ctx.tx
      .update(automationRunSteps)
      .set({ output: sql`${automationRunSteps.output} || '{"quietRemoved": true}'::jsonb` })
      .where(and(eq(automationRunSteps.runId, run.id), eq(automationRunSteps.idx, row.idx)));
  }
}
