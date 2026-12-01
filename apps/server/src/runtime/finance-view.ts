/**
 * What Finance gave back stays in the owner's private Chat (docs/decisions/finance.md, docs/architecture/finance.md).
 *
 * A turn has it in view when a Finance tool ran in it, when the session it continues held it (`financeHeldIn`), when
 * it carries on after a yes to a Finance card, or when what it reads (its request, its thread, the room's recent
 * messages) holds a Finance answer or a Finance card. Such a turn is a Finance turn, marked for good
 * (`dispatches.finance`) so the session it runs in carries the mark: it writes nothing to memory or skills
 * (`DispatchContext.memoryWrites`), runs only Finance's short list of tools (`mcp/finance-turn.ts`,
 * `DispatchContext.financeTurn`), and what it posts is a Finance answer (`messages.finance`): search leaves it out, a
 * read from elsewhere and a notification show one fixed line, and the next turn that reads it has it in view in turn.
 *
 * What a turn reads is told by its place, not its session, so an engine that shortens a session under a new id keeps
 * the rule, and so does a fresh session started where Finance answers are. In a room without threads it is the room as
 * of the turn's start and everything since, so what was in view when its context was built stays in view until it ends.
 */
import { and, desc, eq, gte, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { activities, approvals, dispatches, messages } from '../db/schema/index';
import { financeExisted } from '../finance/module';
import type { Services } from '../services';
import { financeMessage, markFinanceTurn } from './finance-mark';
import { FINANCE_ACTIVITY_TOOLS, financeHeldIn } from './sessions';

type Queryable = Db | Tx;

/**
 * As many of a room's latest messages as a turn's window reads there (`WINDOW_SIZE` in `context.ts`; a test holds them
 * equal).
 */
export const FINANCE_VIEW_ROOM = 30;

/** What of a turn tells what it has in view; `finance` is its mark, when it has one already. */
export type FinanceViewTurn = Pick<
  typeof dispatches.$inferSelect,
  'id' | 'agentId' | 'burrowId' | 'conversationId' | 'threadRootId' | 'messageId' | 'approvalId' | 'createdAt'
> & { finance?: boolean };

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
  if (turn.finance) return true;
  const [ran] = await db
    .select({ id: activities.id })
    .from(activities)
    .where(and(eq(activities.dispatchId, turn.id), inArray(activities.tool, FINANCE_ACTIVITY_TOOLS)))
    .limit(1);
  if (ran) return true;
  if (session && (await financeHeldIn(db, turn, session))) return true;
  if (turn.approvalId && (await financeApproval(db, turn.approvalId))) return true;
  return financeMessagesInView(db, turn);
}

/**
 * Whether the turn has what Finance gave back in view now: a post it makes is a Finance answer, and a conversation read
 * shows it Finance's answers in full in its own place.
 */
export async function postedWithFinance(db: Queryable, dispatchId: string): Promise<boolean> {
  const [turn] = await db.select().from(dispatches).where(eq(dispatches.id, dispatchId));
  return !!turn && (await financeInView(db, turn, turn.providerSessionId));
}

/**
 * Whether the turn is a Finance turn now: marked already, or with what Finance gave back in view now, and then marked,
 * so it stays one to its end and its session carries the mark. A box that never had Finance is asked one read.
 */
export async function financeTurnNow(
  services: Pick<Services, 'db' | 'pipeline'>,
  turn: FinanceViewTurn & Pick<typeof dispatches.$inferSelect, 'providerSessionId'>,
): Promise<boolean> {
  if (turn.finance) return true;
  if (!(await financeInView(services.db, turn, turn.providerSessionId))) return false;
  await services.pipeline.transactAccount((tx) => markFinanceTurn(tx, turn.id));
  return true;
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
 * window shows, so nothing older in the thread slips by), or without a thread the room's latest messages as of the
 * turn's start and every one since. The window its context showed is always among them, so a message that arrives
 * before the reply can't push an answer out of view and leave the reply unmarked.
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
  const room = and(eq(messages.conversationId, turn.conversationId), isNull(messages.threadRootId));
  const before = db
    .select({ id: messages.id })
    .from(messages)
    .where(and(room, lt(messages.createdAt, turn.createdAt)))
    .orderBy(desc(messages.createdAt), desc(messages.ord))
    .limit(FINANCE_VIEW_ROOM);
  const [found] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(room, or(inArray(messages.id, before), gte(messages.createdAt, turn.createdAt)), financeMessage),
    )
    .limit(1);
  return !!found;
}
