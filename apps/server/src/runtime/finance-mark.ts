/**
 * Which messages carry what Finance gave back (`finance-view.ts`): the assistant's Finance answers and Finance cards,
 * and which files: those on such a message, and those that ever were (`attachments.finance`). Kept apart from the view
 * so a conversation read (`outsiders-view.ts`) can fold them without importing the view.
 */
import { and, eq, inArray, or, sql } from 'drizzle-orm';
import type { Tx } from '../db/client';
import { approvals, attachments, dispatches, messages } from '../db/schema/index';

/** A message carrying a Finance card: the card's words name the owner's books. */
export const financeCard = sql`(${messages.card}->>'kind' = 'approval' and exists (
  select 1 from ${approvals}
   where ${approvals.id} = ${messages.card}->>'approvalId'
     and ${approvals.action}->>'type' = 'custom'
     and jsonb_typeof(${approvals.action}->'params'->'data'->'finance') = 'string'))`;

/** A Finance answer or a Finance card. */
export const financeMessage = or(eq(messages.finance, true), financeCard);

/**
 * SQL: a Finance file, for a query of attachments with their message left-joined as `messages`: it carries the mark of
 * its own, or its message is a Finance answer or card. Its own mark is what keeps it the owner's once it has no message.
 */
export const financeFile = sql<boolean>`(${attachments.finance} or coalesce((${financeMessage}), false))`;

/**
 * Gives the files linked to these messages the Finance mark of their own where the message is a Finance answer or card.
 * Called wherever a file is linked to, saved from, moved off or taken off a message, before its link changes: the mark
 * then stays with the file whatever happens to the message.
 */
export async function markFinanceFiles(tx: Tx, messageIds: readonly string[]): Promise<void> {
  const ids = [...new Set(messageIds)];
  if (ids.length === 0) return;
  const marked = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(and(inArray(messages.id, ids), financeMessage));
  if (marked.length === 0) return;
  await tx
    .update(attachments)
    .set({ finance: true })
    .where(
      and(
        inArray(
          attachments.messageId,
          marked.map((m) => m.id),
        ),
        eq(attachments.finance, false),
      ),
    );
}

/**
 * Marks the turn a Finance turn for good (`dispatches.finance`): the session it runs in then carries the mark
 * (`financeHeldIn` in `sessions.ts`).
 */
export async function markFinanceTurn(tx: Tx, dispatchId: string): Promise<void> {
  await tx
    .update(dispatches)
    .set({ finance: true })
    .where(and(eq(dispatches.id, dispatchId), eq(dispatches.finance, false)));
}
