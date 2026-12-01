/**
 * Waking the agent for a delegation's news (docs/decisions/delegate.md): in its thread, for its person, as whoever
 * asked for it.
 */
import { inArray } from 'drizzle-orm';
import { readsRoom } from '../chats/rooms';
import type { ApplyContext } from '../commit/types';
import { type DelegationRow, delegationTasks } from '../db/schema/index';
import { askedFrom, wakeQuietly } from '../domain/wake';
import { loadConversationRow } from '../read/conversations';
import { loadPrincipalRow } from '../read/principals';

/**
 * The agent woken for tasks that ended, in the delegation's thread, for its person, as whoever asked for it: a queued
 * `delegation` turn there takes them (`wakeQuietly`), else a new one; once all are over, a council's checklist wakes
 * the council's turn (trigger `council`), whose check comes next. Null when it can't be woken there.
 */
export async function wakeFor(
  ctx: ApplyContext,
  d: DelegationRow,
  taskIds: readonly string[],
  over = false,
): Promise<string | null> {
  const personRow = d.personId ? await loadPrincipalRow(ctx.tx, d.personId) : null;
  const person = personRow?.accountId ?? null;
  const room = await loadConversationRow(ctx.tx, d.conversationId);
  if (!person || !room || !readsRoom(room, personRow ?? null)) return null;
  const woken = await wakeQuietly(ctx, {
    agentId: d.agentId,
    conversationId: d.conversationId,
    threadRootId: d.threadRootId,
    person,
    trigger: over && d.councilId ? 'council' : 'delegation',
    coalesce: false,
    asked: await askedFrom(ctx.tx, { messageId: d.messageId, councilId: d.councilId }),
  });
  const dispatchId = woken?.dispatchId ?? null;
  if (dispatchId && taskIds.length)
    await ctx.tx
      .update(delegationTasks)
      .set({ dispatchId })
      .where(inArray(delegationTasks.id, [...taskIds]));
  return dispatchId;
}
