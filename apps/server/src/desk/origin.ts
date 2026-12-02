/**
 * Whether a turn came from the desk screen (`dispatches.from_desk`, docs/decisions/finance.md). The screen stands in a
 * room and says its answers aloud, so a turn it started never gets Finance. That is decided once, when the dispatch is
 * made, and stored on it: a question deleted from Chat while its turn runs, a retry, a run the turn started or a card
 * it asked all keep what the turn was, and nothing reads the question again to decide it.
 *
 * A turn came from the desk when the person acted at the desk (asked there, or said yes or no there), when its request
 * is a question asked there (its client id), or when it carries on a turn that came from the desk: the turn it is
 * queued in, the turn it tries again, the turn that started its run, asked for its card or posted the card its request
 * is (a Vault or connect card the person answered, which its caller names). A card answered at the desk keeps that on
 * the approval (`approvals.decided_at_desk`), so what its answer wakes is a turn from the desk whenever and in whichever
 * process the answer is carried out. A request that is only a message a turn wrote carries on nothing of that turn: More
 * detail asked for on the phone under an answer the desk got is a phone turn.
 *
 * When that can't be told (a turn it carries on was made before this was stored and its question is gone), the new turn
 * is stored as from the desk: it gets no Finance, and it never reads like such an older turn, whose stored null its
 * question decides while it is there.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { eq, inArray } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { approvals, dispatches, messages, runs } from '../db/schema/index';
import { currentDispatchScope } from '../runtime/dispatch-scope';
import { isDeskQuestion } from './talk-mark';

type Queryable = Db | Tx;

/** Whether a turn came from the desk: yes, no, or can't be told. */
export type DeskOrigin = boolean | null;

const deskActs = new AsyncLocalStorage<true>();

/**
 * Runs what the person does at the desk screen (asking, deciding a card), or what carries out an answer that came from
 * the desk (an approved action): every turn it wakes came from the desk, also one that would carry on a turn from the
 * phone.
 */
export function atTheDesk<T>(fn: () => Promise<T>): Promise<T> {
  return deskActs.run(true, fn);
}

/** Whether the person acts at the desk screen now (`atTheDesk`). */
export function actingAtDesk(): boolean {
  return deskActs.getStore() === true;
}

/** What of a turn tells where it came from. */
export interface OriginRow {
  fromDesk?: boolean | null;
  messageId: string | null;
}

/**
 * Where a turn came from: what was stored when it was made, or for one made before that was stored, its question while
 * it is there. `said` is its question's row when the caller read it already (undefined: read here; null: gone).
 */
export async function turnFromDesk(
  db: Queryable,
  turn: OriginRow,
  said?: { clientId: string | null } | null,
): Promise<DeskOrigin> {
  if (turn.fromDesk === true || turn.fromDesk === false) return turn.fromDesk;
  if (!turn.messageId) return null;
  const question = said === undefined ? await questionOf(db, turn.messageId) : said;
  return question ? isDeskQuestion(question) : null;
}

async function questionOf(db: Queryable, messageId: string): Promise<{ clientId: string | null } | null> {
  const [row] = await db
    .select({ clientId: messages.clientId })
    .from(messages)
    .where(eq(messages.id, messageId));
  return row ?? null;
}

/** What a new turn carries on, for `newTurnFromDesk`. */
export interface OriginSources {
  /**
   * The message the new turn answers (its request): a question asked at the desk makes it a turn from the desk. Who
   * posted it counts only when the caller says the turn carries that one on (`dispatchIds`: the turn that posted a
   * Vault or connect card the person answered), never by itself: More detail under a desk answer, asked for on the
   * phone, is a phone turn.
   */
  messageId?: string | null;
  /**
   * That message's client id, when the caller has its row (it was just posted, by the person or in the turn the agent
   * acts in now): not read again.
   */
  request?: { clientId: string | null };
  /**
   * Turns it carries on: the one it tries again, a run's or a card's turn the caller read already, the turn that posted
   * the card its request answers.
   */
  dispatchIds?: readonly (string | null | undefined)[];
  /** The card it carries on after (a yes or a no to it): the turn that asked for it, and where it was answered. */
  approvalId?: string | null;
  /** The run it carries on: the turn that started it. */
  runId?: string | null;
}

/**
 * Where a new turn comes from (see the file comment): from the desk when the person acts there now, when its request is
 * a desk question, when the card it carries on after was answered at the desk, or when anything it carries on came
 * from the desk (including the turn the agent acts in now); null when one of those can't be told; otherwise not. A new
 * turn stores it as `storedOrigin` says.
 */
export async function newTurnFromDesk(db: Queryable, from: OriginSources): Promise<DeskOrigin> {
  if (actingAtDesk()) return true;
  const ids = new Set<string>();
  for (const id of from.dispatchIds ?? []) if (id) ids.add(id);
  const scope = currentDispatchScope();
  if (scope?.dispatchId) ids.add(scope.dispatchId);
  if (from.approvalId) {
    const [row] = await db
      .select({ id: approvals.createdByDispatchId, atDesk: approvals.decidedAtDesk })
      .from(approvals)
      .where(eq(approvals.id, from.approvalId));
    // Answered at the desk: what the answer wakes is the desk's, also when it is carried out later or elsewhere.
    if (row?.atDesk === true) return true;
    if (row?.id) ids.add(row.id);
  }
  if (from.runId) {
    const [row] = await db.select({ id: runs.dispatchId }).from(runs).where(eq(runs.id, from.runId));
    if (row?.id) ids.add(row.id);
  }
  let unknown = false;
  if (from.messageId) {
    const question = from.request ?? (await questionOf(db, from.messageId));
    if (question && isDeskQuestion(question)) return true;
    // The request is gone before its turn is made: nothing tells where it came from.
    if (!question) unknown = true;
  }
  if (ids.size) {
    const turns = await db
      .select({ fromDesk: dispatches.fromDesk, messageId: dispatches.messageId })
      .from(dispatches)
      .where(inArray(dispatches.id, [...ids]));
    for (const turn of turns) {
      const origin = await turnFromDesk(db, turn);
      if (origin === true) return true;
      if (origin === null) unknown = true;
    }
  }
  return unknown ? null : false;
}

/**
 * What a new turn stores of where it came from (`dispatches.from_desk`): an origin that can't be told is stored as the
 * desk's, so the turn gets no Finance for good. Stored as null it would read like a turn made before origins were kept,
 * which its question decides while it is there: a message that survives would then give it Finance.
 */
export function storedOrigin(origin: DeskOrigin): boolean {
  return origin !== false;
}
