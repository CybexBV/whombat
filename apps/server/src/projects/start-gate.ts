/**
 * Which turns may start a project's interview. The person's own turn always may. So may the wake of a council the
 * person asked for themselves, in that council's thread: people say “one round, then start the interview”, and the
 * council's wrap-up is the turn where the agent gets to it. Starting only opens the interview; it changes no code and
 * builds nothing, and the roadmap's Go ahead stays the only approval. Any other turn may not: a member's ask, an
 * automation's step, a project's own wake, or a council that one of those started.
 */
import { and, eq } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { councilMembers, councils, dispatches, messages } from '../db/schema/index';
import { PERSONS_TURN } from '../t3code/brief';

/** What the gate reads of a turn. */
export interface StartTurn {
  trigger: string;
  /** A member who asked in a channel; null: the person themselves, or nobody. */
  askedById: string | null;
  onBehalfOfAccountId: string | null;
}

/**
 * Whether `turn` may start a project: the person's own turn, or a council's wake whose council came from the person's
 * own turn for the same person (`councilOrigin`, the turn that started that council; null: none found).
 */
export function mayStartProject(turn: StartTurn, councilOrigin: StartTurn | null): boolean {
  if (turn.askedById) return false;
  if (PERSONS_TURN.has(turn.trigger)) return true;
  if (turn.trigger !== 'council' || !councilOrigin || !turn.onBehalfOfAccountId) return false;
  return (
    PERSONS_TURN.has(councilOrigin.trigger) &&
    !councilOrigin.askedById &&
    councilOrigin.onBehalfOfAccountId === turn.onBehalfOfAccountId
  );
}

/**
 * The turn that started the council this wake is for: a council's wake is linked from the member whose end woke it,
 * and the council's card was posted by the turn that started it (a moved card keeps that turn). Null when the wake
 * belongs to no council here.
 */
export async function councilOriginOf(
  db: Db | Tx,
  wake: { id: string; burrowId: string; conversationId: string },
): Promise<StartTurn | null> {
  const [row] = await db
    .select({
      trigger: dispatches.trigger,
      askedById: dispatches.askedById,
      onBehalfOfAccountId: dispatches.onBehalfOfAccountId,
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
  return row ?? null;
}
