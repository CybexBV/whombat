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
 *
 * Only a turn that may read Finance at all has it in view (`financeReader`: for the owner, in their private Chat, not
 * asked at the desk): a desk question in a thread where the owner's phone got a Finance answer reads that answer as the
 * fixed line and gets none of its files, wherever it reads them.
 */
import { and, desc, eq, gte, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { activities, approvals, dispatches, messages } from '../db/schema/index';
import { financeExisted, financeReader } from '../finance/module';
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
  | 'id'
  | 'agentId'
  | 'burrowId'
  | 'conversationId'
  | 'threadRootId'
  | 'messageId'
  | 'approvalId'
  | 'createdAt'
  | 'trigger'
  | 'capped'
  | 'onBehalfOfAccountId'
  | 'askedById'
  | 'retryOfId'
  | 'mode'
  | 'runId'
  | 'search'
  | 'fromDesk'
> & { finance?: boolean; alsoApprovalIds?: string[] };

/**
 * Whether the turn has what Finance gave back in view, in full (see the file comment): it holds it, and it may read it.
 * `session` is the engine session it continues, if any. A box that never had Finance is asked nothing more.
 */
export async function financeInView(
  db: Queryable,
  turn: FinanceViewTurn,
  session: string | null,
): Promise<boolean> {
  if (!(await financeExisted(db, turn.burrowId))) return false;
  return (await financeHeld(db, turn, session)) && (await financeReader(db, turn));
}

/** Whether the turn holds what Finance gave back: marked, ran a Finance tool, carries on a session or a card, or reads one. */
async function financeHeld(db: Queryable, turn: FinanceViewTurn, session: string | null): Promise<boolean> {
  if (turn.finance) return true;
  const [ran] = await db
    .select({ id: activities.id })
    .from(activities)
    .where(and(eq(activities.dispatchId, turn.id), inArray(activities.tool, FINANCE_ACTIVITY_TOOLS)))
    .limit(1);
  if (ran) return true;
  if (session && (await financeHeldIn(db, turn, session))) return true;
  const carried = [turn.approvalId, ...(turn.alsoApprovalIds ?? [])].filter((id): id is string => !!id);
  if (carried.length && (await financeApproval(db, carried))) return true;
  return financeMessagesInView(db, turn);
}

/**
 * Whether what the turn posts now is a Finance answer: it is a Finance turn already, or has what Finance gave back in
 * view now.
 */
export async function postedWithFinance(db: Queryable, dispatchId: string): Promise<boolean> {
  const [turn] = await db.select().from(dispatches).where(eq(dispatches.id, dispatchId));
  return !!turn && (turn.finance || (await financeInView(db, turn, turn.providerSessionId)));
}

/**
 * Whether the turn may be shown what Finance gave back in full now, without marking it (a context being built marks it
 * itself, with what it decided).
 */
export async function financeShownTo(db: Queryable, dispatchId: string): Promise<boolean> {
  const [turn] = await db.select().from(dispatches).where(eq(dispatches.id, dispatchId));
  return !!turn && (await financeInView(db, turn, turn.providerSessionId));
}

/**
 * Whether the turn may be shown what Finance gave back in full now; if so it is a Finance turn from here, marked so it
 * stays one to its end and its session carries the mark. `turn` (the call's own row) is marked too, so the call's answer
 * says so to the engine (`FINANCE_TURN_META`). Asked even of a turn marked already: a mark never lets a turn read what
 * it may not (a desk question that called a Finance tool by name). A box that never had Finance is asked one read.
 */
export async function financeTurnNow(
  services: Pick<Services, 'db' | 'pipeline'>,
  turn: FinanceViewTurn & Pick<typeof dispatches.$inferSelect, 'providerSessionId'>,
): Promise<boolean> {
  if (!(await financeInView(services.db, turn, turn.providerSessionId))) return false;
  if (!turn.finance) {
    await services.pipeline.transactAccount((tx) => markFinanceTurn(tx, turn.id));
    turn.finance = true;
  }
  return true;
}

/** Whether any of the approvals a turn carries on after is a Finance card. */
async function financeApproval(db: Queryable, approvalIds: string[]): Promise<boolean> {
  const [row] = await db
    .select({ id: approvals.id })
    .from(approvals)
    .where(
      and(
        inArray(approvals.id, approvalIds),
        sql`${approvals.action}->>'type' = 'custom'`,
        sql`jsonb_typeof(${approvals.action}->'params'->'data'->'finance') = 'string'`,
      ),
    )
    .limit(1);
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
