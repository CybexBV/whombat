import type { Db } from '../db/client';
import { heldThingIds, isThingHeld } from '../things/quiet/store';

/**
 * Which of `thingIds` have incident activity ignored at `at`: kept quiet, or another thing is the reason.
 * Batched replacement for calling `holdsIncident` inside a loop.
 */
export async function heldThings(
  db: Db,
  burrowId: string,
  thingIds: readonly string[],
  at: Date,
  since = at,
): Promise<Set<string>> {
  return heldThingIds(db, burrowId, thingIds, at, since);
}

/**
 * Whether incident activity of a thing is ignored at `at`: it is kept quiet, or another thing is the reason. `since`: a
 * window that held at any moment from then until `at` counts too.
 */
export async function holdsIncident(
  db: Db,
  burrowId: string,
  thing: string,
  at: Date,
  since = at,
): Promise<boolean> {
  return isThingHeld(db, burrowId, thing, at, since);
}
