/**
 * Who asked for a queued turn, read again as a runner claims it. What a member may do can change while their turn
 * waits: the owner may take it back, or remove them.
 */
import { and, eq } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { dispatches } from '../db/schema/index';
import { standingCaps, standingIn, standingWakes } from '../domain/people-on-whombat';
import { thePerson } from '../domain/the-person';
import type { DispatchRow } from './context';

/**
 * `dispatches.error` of a turn cancelled at its claim because the person who asked for it can't any more: removed from
 * the Whombat, or allowed only to talk now. Nothing is posted about it.
 */
export const ASKER_GONE = 'asker_gone';

/**
 * Whether the turn runs capped, or null when it doesn't run at all: someone removed since, or who may now only talk,
 * gets nothing (cancelled quietly, nothing in the chat); one who may now only ask gets a capped turn. A capped turn
 * stays capped, and a turn nobody in particular asked for runs as it was queued.
 */
export async function cappedAtClaim(
  tx: Tx,
  d: Pick<DispatchRow, 'id' | 'burrowId' | 'askedById' | 'capped'>,
  now: Date,
  cancelled: (row: DispatchRow) => void,
): Promise<boolean | null> {
  if (!d.askedById) return d.capped;
  const standing = await standingIn(tx, d.burrowId, d.askedById);
  if (standingWakes(standing)) return d.capped || standingCaps(standing);
  const [row] = await tx
    .update(dispatches)
    .set({ state: 'cancelled', finishedAt: now, error: ASKER_GONE })
    .where(and(eq(dispatches.id, d.id), eq(dispatches.state, 'queued')))
    .returning();
  if (row) cancelled(row);
  return null;
}

/**
 * Whether a turn was asked for by a member rather than the owner: a capped turn always is, and a channel turn names
 * who asked. The owner's turns (none named, or the owner) aren't. What only the owner may tell the assistant, such as
 * changing an automation or carrying a run on, checks this.
 */
export async function askedByMember(
  db: Db | Tx,
  d: Pick<DispatchRow, 'burrowId' | 'askedById' | 'capped'>,
): Promise<boolean> {
  if (d.capped) return true;
  if (!d.askedById) return false;
  return (await thePerson(db, d.burrowId))?.id !== d.askedById;
}
