/**
 * Which turns may start a project's interview, and which may draft its roadmap besides the person's own.
 *
 * Starting: the person's own turn always may. So may the wrap-up of a council the person asked for themselves, in that
 * council's thread, once the council finished: people say “one round, then start the interview”, and the wrap-up is
 * the turn where the agent gets to it. Starting only opens the interview; it changes no code and builds nothing, and
 * the roadmap's Go ahead stays the only approval. Any other turn may not: a member's ask, a capped turn, an
 * automation's step, a project's own wake, a council's wake before its end, or a council that one of those started.
 *
 * Drafting: the roadmap is grounded in a read-only look at the repository, a T3 Code hand-over whose answer comes back
 * in a `t3_thread` wake, not in the person's turn. That wake may draft it when it reports the look's run ending with its
 * answer (not a question or permission the look asks, nor another hand-over's end), the person's own interview turn
 * handed the look over, the project is still in its interview with a complete brief, and the wake is in the project's
 * thread. A draft is only offered: Go ahead on its plan card is the approval.
 */

import { T3ThreadUpdate } from '@whombat/core';
import { and, eq, isNotNull } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import {
  councilMembers,
  councils,
  dispatches,
  messages,
  type ProjectRow,
  t3Watches,
} from '../db/schema/index';
import { PERSONS_TURN } from '../t3code/brief';
import { missingOf } from './roadmap';

/** What the gate reads of a turn. */
export interface StartTurn {
  trigger: string;
  /** A member who asked in a channel; null: the person themselves, or nobody. */
  askedById: string | null;
  onBehalfOfAccountId: string | null;
  /** A turn limited to what a member who may only ask is allowed. */
  capped: boolean;
}

/** The turn that started a wake's council, and whether that council has finished (its wrap-up was written). */
export interface CouncilOrigin extends StartTurn {
  finished: boolean;
}

/** A turn of the person's own, for them, that nobody else asked for. */
function ownTurnOf(turn: StartTurn): boolean {
  return PERSONS_TURN.has(turn.trigger) && !turn.askedById && !turn.capped;
}

/**
 * Whether `turn` may start a project: the person's own turn, or the wake of a council that finished, whose council came
 * from the person's own turn for the same person (`council`; null: none found).
 */
export function mayStartProject(turn: StartTurn, council: CouncilOrigin | null): boolean {
  if (turn.askedById || turn.capped) return false;
  if (PERSONS_TURN.has(turn.trigger)) return true;
  if (turn.trigger !== 'council' || !council?.finished || !turn.onBehalfOfAccountId) return false;
  return ownTurnOf(council) && council.onBehalfOfAccountId === turn.onBehalfOfAccountId;
}

/**
 * The turn that started the council this wake is for, and whether it finished: a council's wake is linked from the
 * member whose end woke it, and the council's card was posted by the turn that started it (a moved card keeps that
 * turn). Null when the wake belongs to no council here.
 */
export async function councilOriginOf(
  db: Db | Tx,
  wake: { id: string; burrowId: string; conversationId: string },
): Promise<CouncilOrigin | null> {
  const [row] = await db
    .select({
      trigger: dispatches.trigger,
      askedById: dispatches.askedById,
      onBehalfOfAccountId: dispatches.onBehalfOfAccountId,
      capped: dispatches.capped,
      state: councils.state,
    })
    .from(councilMembers)
    .innerJoin(councils, eq(councils.id, councilMembers.councilId))
    .innerJoin(messages, eq(messages.id, councils.liveMessageId))
    .innerJoin(dispatches, eq(dispatches.id, messages.dispatchId))
    .where(
      and(
        eq(councilMembers.dispatchId, wake.id),
        eq(councils.burrowId, wake.burrowId),
        eq(councils.conversationId, wake.conversationId),
      ),
    )
    .limit(1);
  if (!row) return null;
  const { state, ...turn } = row;
  return { ...turn, finished: state === 'done' };
}

/** A turn that handed a T3 Code thread work, as the look's gate reads it. */
export interface LookOrigin extends StartTurn {
  conversationId: string;
  threadRootId: string | null;
  /** The message the turn answers: the thread's root when that message opened it. */
  messageId: string | null;
  /** When it handed the thread that work. */
  handedAt: Date;
  /**
   * What the wake tells of the thread (null: nothing readable). A look is a question to T3 Code: it ends with an answer
   * and has no finish line, and it is neither a council's nor a checklist's thread (`job`: one of those, or a finish
   * line).
   */
  told: Pick<T3ThreadUpdate, 'event' | 'answer' | 'plan' | 'at'> | null;
  job: boolean;
  /** The T3 Code connection of the thread, and the repository of the T3 Code project it works in (null: not known). */
  connectionId: string;
  repo: string | null;
}

/** Whether `look`'s wake tells the end of the run it was handed, with an answer: the look is back. */
function lookIsBack(look: LookOrigin): boolean {
  const told = look.told;
  if (look.job || !told || told.event !== 'finished' || told.plan || !told.answer?.trim()) return false;
  // An end from before this hand-over is an earlier run's.
  return Date.parse(told.at) >= look.handedAt.getTime();
}

/** What the look's gate reads of the wake. */
export interface LookWake extends StartTurn {
  conversationId: string;
  threadRootId: string | null;
}

/**
 * Whether a `t3_thread` wake may draft `project`'s roadmap: the wake is for the person, nobody else asked for it, the
 * project is in its interview with nothing missing, and one of the threads it tells of was handed its work by the
 * person's own turn in the project's thread after the project started, in the project's own repository, and ended that
 * work with its answer (`looks`).
 */
export function mayDraftFromLook(
  wake: LookWake,
  project: Pick<
    ProjectRow,
    | 'state'
    | 'brief'
    | 't3ProjectId'
    | 'repo'
    | 'connectionId'
    | 'conversationId'
    | 'threadRootId'
    | 'createdAt'
  >,
  looks: readonly LookOrigin[],
): boolean {
  if (wake.trigger !== 't3_thread' || wake.askedById || wake.capped || !wake.onBehalfOfAccountId)
    return false;
  if (project.state !== 'interview' || missingOf(project).length) return false;
  if (wake.conversationId !== project.conversationId) return false;
  return looks.some((look) => {
    const thread = look.threadRootId ?? look.messageId;
    return (
      lookIsBack(look) &&
      ownTurnOf(look) &&
      look.onBehalfOfAccountId === wake.onBehalfOfAccountId &&
      look.conversationId === project.conversationId &&
      thread === project.threadRootId &&
      // The wake lands where the hand-over was made.
      wake.threadRootId === look.threadRootId &&
      look.handedAt.getTime() >= project.createdAt.getTime() &&
      // A look at the project's own code: a question about another repository doesn't draft its roadmap. The watch
      // knows the repository of the T3 Code project the thread works in, not that project's id.
      look.connectionId === project.connectionId &&
      !!look.repo &&
      look.repo.toLowerCase() === project.repo?.toLowerCase()
    );
  });
}

/** The turns that handed work to the threads a `t3_thread` wake tells of, with what the wake tells of each. */
export async function lookOriginsOf(db: Db | Tx, wakeId: string): Promise<LookOrigin[]> {
  const rows = await db
    .select({
      trigger: dispatches.trigger,
      askedById: dispatches.askedById,
      onBehalfOfAccountId: dispatches.onBehalfOfAccountId,
      capped: dispatches.capped,
      conversationId: dispatches.conversationId,
      threadRootId: dispatches.threadRootId,
      messageId: dispatches.messageId,
      handedAt: t3Watches.armedAt,
      connectionId: t3Watches.connectionId,
      repo: t3Watches.repo,
      told: t3Watches.told,
      finishLine: t3Watches.finishLine,
      councilId: t3Watches.councilId,
      delegationTaskId: t3Watches.delegationTaskId,
    })
    .from(t3Watches)
    .innerJoin(dispatches, eq(dispatches.id, t3Watches.originDispatchId))
    .where(and(eq(t3Watches.dispatchId, wakeId), isNotNull(t3Watches.originDispatchId)));
  return rows.map(({ told, finishLine, councilId, delegationTaskId, ...look }) => {
    const update = T3ThreadUpdate.safeParse(told);
    return {
      ...look,
      told: update.success ? update.data : null,
      job: finishLine !== null || councilId !== null || delegationTaskId !== null,
    };
  });
}
