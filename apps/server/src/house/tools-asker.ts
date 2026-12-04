/**
 * Resolves who asked for a Dusty turn, their House viewer permissions, and whether the turn
 * originated directly from a person's chat message (`ownTurn`).
 *
 * Follow-up wakes (`approval_granted`, `approval_declined`), retries (`retry`), and schedules
 * (`schedule`) trace back to their originating turn so a card asked by a `look` or `notify` turn
 * never becomes an own turn when answered yes or no.
 */
import type { DispatchTrigger, HouseViewer } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import type { Db } from '../db/client';
import { agentSchedules, approvals, dispatches, houses, searchAnswers } from '../db/schema/index';
import { loadConversationRow } from '../read/conversations';
import { loadMessageRow } from '../read/messages';
import { loadPrincipalRow } from '../read/principals';
import type { DispatchRow } from '../runtime/context';
import { outsidersTurn } from '../runtime/person';
import { houseViewerForPrincipal } from './access';

export interface HouseAsker {
  principalId: string;
  viewer: HouseViewer;
  capped: boolean;
  /** True only in a person's own chat turn (or a chain originating from one); other turns ask on a card. */
  ownTurn: boolean;
}

export interface HouseToolsAccess {
  see: boolean;
  use: boolean;
  doors: boolean;
}

const NON_HOUSE_TRIGGERS = new Set(['automation', 'ahead', 'update_note', 'feedback']);

/**
 * Turn triggers started directly by a person in chat. Follow-up wakes (`approval_granted`,
 * `approval_declined`), retries (`retry`), and schedules (`schedule`) inherit `ownTurn` only by
 * tracing back to the turn that started them.
 */
const HOUSE_DIRECT_OWN_TURN_TRIGGERS: ReadonlySet<DispatchTrigger> = new Set<DispatchTrigger>([
  'dm',
  'mention',
  'expand',
]);

/** Maximum hops when tracing retry, approval, or schedule chains back to the originating turn. */
const ORIGIN_CHAIN_DEPTH = 8;

/** Follows a retry chain back to the originating turn; returns null if broken or deeper than `ORIGIN_CHAIN_DEPTH`. */
async function originTurnOf(db: Db, turn: DispatchRow): Promise<DispatchRow | null> {
  let current: DispatchRow = turn;
  for (let i = 0; i < ORIGIN_CHAIN_DEPTH && current.trigger === 'retry'; i++) {
    if (!current.retryOfId) return null;
    const [earlier] = await db.select().from(dispatches).where(eq(dispatches.id, current.retryOfId));
    if (
      !earlier ||
      earlier.burrowId !== turn.burrowId ||
      earlier.agentId !== turn.agentId ||
      earlier.conversationId !== turn.conversationId
    ) {
      return null;
    }
    current = earlier;
  }
  return current.trigger === 'retry' ? null : current;
}

/** Loads the turn that created an approval or schedule for `turn`, or null when missing or mismatched. */
async function parentOriginTurnOf(db: Db, burrowId: string, turn: DispatchRow): Promise<DispatchRow | null> {
  if (turn.trigger === 'retry') {
    if (!turn.retryOfId) return null;
    const [earlier] = await db
      .select()
      .from(dispatches)
      .where(
        and(
          eq(dispatches.id, turn.retryOfId),
          eq(dispatches.burrowId, burrowId),
          eq(dispatches.agentId, turn.agentId),
          eq(dispatches.conversationId, turn.conversationId),
        ),
      );
    return earlier ?? null;
  }

  if (turn.trigger === 'approval_granted' || turn.trigger === 'approval_declined') {
    let createdByDispatchId: string | null = null;
    if (turn.approvalId) {
      const [approval] = await db
        .select({ createdByDispatchId: approvals.createdByDispatchId })
        .from(approvals)
        .where(and(eq(approvals.id, turn.approvalId), eq(approvals.burrowId, burrowId)));
      createdByDispatchId = approval?.createdByDispatchId ?? null;
    } else if (turn.trigger === 'approval_declined' && turn.threadRootId) {
      // `approval_declined` wakes leave `dispatches.approvalId` null (reserved for `approval_granted`),
      // opening or replying under the approval card's message (`threadRootId`).
      const [approval] = await db
        .select({ createdByDispatchId: approvals.createdByDispatchId })
        .from(approvals)
        .where(
          and(
            eq(approvals.burrowId, burrowId),
            eq(approvals.requesterId, turn.agentId),
            eq(approvals.messageId, turn.threadRootId),
          ),
        );
      createdByDispatchId = approval?.createdByDispatchId ?? null;
    }
    if (!createdByDispatchId) return null;
    const [creator] = await db
      .select()
      .from(dispatches)
      .where(
        and(
          eq(dispatches.id, createdByDispatchId),
          eq(dispatches.burrowId, burrowId),
          eq(dispatches.agentId, turn.agentId),
        ),
      );
    return creator ?? null;
  }

  if (turn.trigger === 'schedule') {
    if (!turn.scheduleId) return null;
    const [sched] = await db
      .select({ createdByDispatchId: agentSchedules.createdByDispatchId })
      .from(agentSchedules)
      .where(and(eq(agentSchedules.id, turn.scheduleId), eq(agentSchedules.burrowId, burrowId)));
    if (!sched?.createdByDispatchId) return null;
    const [creator] = await db
      .select()
      .from(dispatches)
      .where(
        and(
          eq(dispatches.id, sched.createdByDispatchId),
          eq(dispatches.burrowId, burrowId),
          eq(dispatches.agentId, turn.agentId),
        ),
      );
    return creator ?? null;
  }

  return null;
}

/** Resolves a person principal id explicitly recorded on `turn` (or its DM conversation); never defaults to the owner. */
async function recordedAskerOfTurn(
  db: Db,
  turn: DispatchRow,
  origin: DispatchRow,
  accountId: string,
): Promise<string | null> {
  if (turn.askedById) return turn.askedById;
  if (origin.askedById) return origin.askedById;

  const search = turn.search ?? origin.search;
  if (search) {
    const [answer] = await db
      .select({ askedById: searchAnswers.askedById })
      .from(searchAnswers)
      .where(eq(searchAnswers.id, search.answerId));
    if (answer?.askedById) return answer.askedById;
  }

  for (const msgId of [turn.messageId, origin.messageId]) {
    if (!msgId) continue;
    const message = await loadMessageRow(db, msgId);
    if (message && message.authorId !== turn.agentId) {
      const author = await loadPrincipalRow(db, message.authorId);
      if (author?.kind === 'person') return author.id;
    }
  }

  // Only a private DM explicitly names its person (`dmPersonId`) and must match `onBehalfOfAccountId`.
  if (!turn.capped && !origin.capped) {
    const conv = await loadConversationRow(db, origin.conversationId);
    if (conv?.kind === 'dm' && conv.dmPersonId) {
      const dmPerson = await loadPrincipalRow(db, conv.dmPersonId);
      if (dmPerson?.kind === 'person' && dmPerson.memberAccess === null && dmPerson.accountId === accountId) {
        return dmPerson.id;
      }
    }
  }

  return null;
}

/**
 * True only when `turn` originates from a direct chat turn started by `askerPrincipalId`.
 * Follows `retry`, `schedule`, `approval_granted`, and `approval_declined` chains back to their
 * originating turn so a card asked by a `look` or `notify` turn never becomes an own turn when
 * answered yes or no (nor on retry).
 */
async function isOwnTurnChain(
  db: Db,
  burrowId: string,
  turn: DispatchRow,
  askerPrincipalId: string,
): Promise<boolean> {
  const visited = new Set<string>();
  let current: DispatchRow = turn;

  for (let hop = 0; hop <= ORIGIN_CHAIN_DEPTH; hop++) {
    if (visited.has(current.id)) return false;
    visited.add(current.id);

    if (current.mode !== 'reply' || current.runId || current.search) return false;

    if (HOUSE_DIRECT_OWN_TURN_TRIGGERS.has(current.trigger)) {
      if (current.trigger === 'mention' && current.messageId) {
        const message = await loadMessageRow(db, current.messageId);
        if (!message || message.authorId !== askerPrincipalId) return false;
      }
      return true;
    }

    if (
      current.trigger === 'retry' ||
      current.trigger === 'schedule' ||
      current.trigger === 'approval_granted' ||
      current.trigger === 'approval_declined'
    ) {
      const parent = await parentOriginTurnOf(db, burrowId, current);
      if (!parent) return false;
      current = parent;
      continue;
    }

    return false;
  }

  return false;
}

/**
 * Resolves the person asking for a turn and their House viewer permissions, or null when House tools
 * are unavailable in this turn (no house, outsiders' turn, automation step, Finance turn, no recorded asker,
 * or no House access).
 *
 * Sets `ownTurn: true` only for turns started directly by the person (or a schedule / approval follow-up
 * whose origin turn was started directly by the person); every other trigger (`look`, `notify`,
 * `task_finished`, `t3_thread`, `council`, `delegation`, `run_control`, `undo_requested`, etc.) gets
 * `ownTurn: false` so every write tool asks on an approval card.
 */
export async function resolveHouseAsker(
  db: Db,
  burrowId: string,
  dispatch: DispatchRow | undefined,
): Promise<HouseAsker | null> {
  if (!dispatch) return null;
  if (dispatch.finance || outsidersTurn(dispatch)) return null;
  if (NON_HOUSE_TRIGGERS.has(dispatch.trigger)) return null;
  if (dispatch.onBehalfOfAccountId === null) return null;

  const [house] = await db.select({ id: houses.id }).from(houses).where(eq(houses.burrowId, burrowId));
  if (!house) return null;

  const origin = await originTurnOf(db, dispatch);
  if (!origin) return null;

  let askerPrincipalId = await recordedAskerOfTurn(db, dispatch, origin, dispatch.onBehalfOfAccountId);

  if (
    !askerPrincipalId &&
    (origin.trigger === 'schedule' ||
      origin.trigger === 'approval_granted' ||
      origin.trigger === 'approval_declined')
  ) {
    const visited = new Set<string>([dispatch.id, origin.id]);
    let cursor: DispatchRow | null = origin;
    for (let hop = 0; hop < ORIGIN_CHAIN_DEPTH && cursor && !askerPrincipalId; hop++) {
      const parent = await parentOriginTurnOf(db, burrowId, cursor);
      if (!parent || visited.has(parent.id)) break;
      visited.add(parent.id);
      const parentOrigin = await originTurnOf(db, parent);
      if (!parentOrigin) break;
      askerPrincipalId = await recordedAskerOfTurn(db, parent, parentOrigin, dispatch.onBehalfOfAccountId);
      cursor = parentOrigin;
    }
  }

  // Never fall back to the owner when no asker is recorded on the turn.
  if (!askerPrincipalId) return null;

  const ownTurn = await isOwnTurnChain(db, burrowId, dispatch, askerPrincipalId);

  const viewer = await houseViewerForPrincipal(db, burrowId, askerPrincipalId);
  if (!viewer) return null;
  // A capped turn must never elevate to the owner's standing.
  if (dispatch.capped && viewer.role === 'owner') return null;

  return { principalId: askerPrincipalId, viewer, capped: dispatch.capped, ownTurn };
}

/** Computes which House tool tiers are served for a turn (`ServedSelection.house`). */
export async function houseToolsAccessForDispatch(
  db: Db,
  burrowId: string,
  dispatch: DispatchRow | undefined,
): Promise<HouseToolsAccess | undefined> {
  const asker = await resolveHouseAsker(db, burrowId, dispatch);
  if (!asker) return undefined;
  if (asker.viewer.role === 'owner') return { see: true, use: true, doors: true };
  return {
    see: asker.viewer.permissions.see,
    use: asker.viewer.permissions.use,
    doors: asker.viewer.permissions.doors,
  };
}
