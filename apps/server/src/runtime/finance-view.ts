/**
 * What Finance gave back stays in the owner's private Chat (docs/decisions/finance.md, docs/architecture/finance.md).
 *
 * A turn has it in view when a Finance tool ran in it, when the session it continues had one run, when it carries on
 * after a yes to a Finance card, or when what it reads (its request, its thread, the room's recent messages) holds a
 * Finance answer or a Finance card. Such a turn writes nothing to memory or skills (`DispatchContext.memoryWrites`), and
 * what it posts is a Finance answer (`messages.finance`): search leaves it out, a read from elsewhere and a notification
 * show one fixed line, and the next turn that reads it has it in view in turn.
 *
 * What a turn reads is told by its place, not its session, so an engine that shortens a session under a new id keeps
 * the rule, and so does a fresh session started where Finance answers are.
 */
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { activities, approvals, dispatches, messages } from '../db/schema/index';
import { financeExisted } from '../finance/module';
import { FINANCE_ACTIVITY_TOOLS, financeCalledIn } from './sessions';

type Queryable = Db | Tx;

/**
 * As many of a room's latest messages as a turn's window reads there (`WINDOW_SIZE` in `context.ts`; a test holds them
 * equal).
 */
export const FINANCE_VIEW_ROOM = 30;

/** What of a turn tells what it has in view. */
export type FinanceViewTurn = Pick<
  typeof dispatches.$inferSelect,
  'id' | 'agentId' | 'burrowId' | 'conversationId' | 'threadRootId' | 'messageId' | 'approvalId'
>;

/** A message carrying a Finance card: the card's words name the owner's books. */
const financeCard = sql`(${messages.card}->>'kind' = 'approval' and exists (
  select 1 from ${approvals}
   where ${approvals.id} = ${messages.card}->>'approvalId'
     and ${approvals.action}->>'type' = 'custom'
     and jsonb_typeof(${approvals.action}->'params'->'data'->'finance') = 'string'))`;

/** A Finance answer or a Finance card. */
const financeMessage = or(eq(messages.finance, true), financeCard);

/**
 * Whether the turn has what Finance gave back in view (see the file comment). `session` is the engine session it
 * continues, if any. A box that never had Finance is asked nothing more.
 */
export async function financeInView(
  db: Queryable,
  turn: FinanceViewTurn,
  session: string | null,
): Promise<boolean> {
  if (!(await financeExisted(db, turn.burrowId))) return false;
  const [ran] = await db
    .select({ id: activities.id })
    .from(activities)
    .where(and(eq(activities.dispatchId, turn.id), inArray(activities.tool, FINANCE_ACTIVITY_TOOLS)))
    .limit(1);
  if (ran) return true;
  if (session && (await financeCalledIn(db, turn, session))) return true;
  if (turn.approvalId && (await financeApproval(db, turn.approvalId))) return true;
  return financeMessagesInView(db, turn);
}

/** Whether a post the agent makes in this turn is a Finance answer: what the turn has in view as it posts. */
export async function postedWithFinance(db: Queryable, dispatchId: string): Promise<boolean> {
  const [turn] = await db.select().from(dispatches).where(eq(dispatches.id, dispatchId));
  return !!turn && (await financeInView(db, turn, turn.providerSessionId));
}

async function financeApproval(db: Queryable, approvalId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: approvals.id })
    .from(approvals)
    .where(
      and(
        eq(approvals.id, approvalId),
        sql`${approvals.action}->>'type' = 'custom'`,
        sql`jsonb_typeof(${approvals.action}->'params'->'data'->'finance') = 'string'`,
      ),
    );
  return !!row;
}

/**
 * Whether what the turn reads holds a Finance answer or card: its request, the whole of its thread (more than the
 * window shows, so nothing older in the thread slips by), or without a thread the room's latest messages.
 */
async function financeMessagesInView(db: Queryable, turn: FinanceViewTurn): Promise<boolean> {
  if (turn.messageId) {
    const [request] = await db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.id, turn.messageId), financeMessage));
    if (request) return true;
  }
  if (turn.threadRootId) {
    const [found] = await db
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, turn.conversationId),
          or(eq(messages.id, turn.threadRootId), eq(messages.threadRootId, turn.threadRootId)),
          financeMessage,
        ),
      )
      .limit(1);
    return !!found;
  }
  const latest = db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.conversationId, turn.conversationId), isNull(messages.threadRootId)))
    .orderBy(desc(messages.createdAt), desc(messages.ord))
    .limit(FINANCE_VIEW_ROOM);
  const [found] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(and(inArray(messages.id, latest), financeMessage))
    .limit(1);
  return !!found;
}
