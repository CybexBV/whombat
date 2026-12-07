/**
 * Which messages carry what Finance gave back (`finance-view.ts`): the assistant's Finance answers and Finance cards,
 * and which files: those on such a message, and those that ever were (`attachments.finance`). Kept apart from the view
 * so a conversation read (`outsiders-view.ts`) can fold them without importing the view.
 */
import { and, eq, inArray, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { approvals, attachments, dispatches, messages } from '../db/schema/index';

/**
 * A message carrying a Finance card: an approval whose words name the owner's books, or one of To do's questions, whose
 * key and documents can name who the books are about.
 */
export const financeCard = sql`(${messages.card}->>'kind' = 'finance_question' or (${messages.card}->>'kind' = 'approval' and exists (
  select 1 from ${approvals}
   where ${approvals.id} = ${messages.card}->>'approvalId'
     and ${approvals.action}->>'type' = 'custom'
     and jsonb_typeof(${approvals.action}->'params'->'data'->'finance') = 'string')))`;

/** A Finance answer or a Finance card. */
export const financeMessage = or(eq(messages.finance, true), financeCard);

/**
 * SQL, as a column: whether the message is a Finance answer or card. Whatever reads a message's words to use them
 * elsewhere reads this in the same query, so a delete between two reads can't leave the words without their mark.
 */
export const financeMarked = sql<boolean>`coalesce((${financeMessage}), false)`;

/**
 * Which of these messages count as Finance where their words came from elsewhere (a bus event, a shared loader): the
 * marked ones, and those gone, whose mark can't be read any more. Only a message found here unmarked reads as ordinary
 * words. A mark is written with its message and never taken off, so one found unmarked now was unmarked when read.
 */
export async function financeOrGone(db: Db, ids: readonly string[]): Promise<ReadonlySet<string>> {
  const asked = [...new Set(ids)];
  if (asked.length === 0) return new Set();
  const plain = await db
    .select({ id: messages.id })
    .from(messages)
    .where(and(inArray(messages.id, asked), sql`not ${financeMarked}`));
  const ordinary = new Set(plain.map((r) => r.id));
  return new Set(asked.filter((id) => !ordinary.has(id)));
}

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
