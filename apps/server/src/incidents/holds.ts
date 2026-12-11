import { and, eq, gt, gte, inArray, isNull, lte, or } from 'drizzle-orm';
import type { Db } from '../db/client';
import { quietWindows, thingCauses } from '../db/schema/index';
import { CAUSE_FRESH_MS } from '../things/quiet/windows';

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
  const unique = [...new Set(thingIds)];
  if (!unique.length) return new Set();
  const [windows, causes] = await Promise.all([
    db
      .selectDistinct({ thingId: quietWindows.thingId })
      .from(quietWindows)
      .where(
        and(
          eq(quietWindows.ownerId, burrowId),
          inArray(quietWindows.thingId, unique),
          isNull(quietWindows.guestId),
          lte(quietWindows.startsAt, at),
          gt(quietWindows.endsAt, since),
          or(isNull(quietWindows.endedAt), gt(quietWindows.endedAt, since)),
        ),
      ),
    db
      .selectDistinct({ thingId: thingCauses.thingId })
      .from(thingCauses)
      .where(
        and(
          eq(thingCauses.ownerId, burrowId),
          inArray(thingCauses.thingId, unique),
          gte(thingCauses.checkedAt, new Date(at.getTime() - CAUSE_FRESH_MS)),
        ),
      ),
  ]);
  const out = new Set<string>();
  for (const w of windows) out.add(w.thingId);
  for (const c of causes) out.add(c.thingId);
  return out;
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
  const [window] = await db
    .select({ id: quietWindows.id })
    .from(quietWindows)
    .where(
      and(
        eq(quietWindows.ownerId, burrowId),
        eq(quietWindows.thingId, thing),
        isNull(quietWindows.guestId),
        lte(quietWindows.startsAt, at),
        gt(quietWindows.endsAt, since),
        or(isNull(quietWindows.endedAt), gt(quietWindows.endedAt, since)),
      ),
    )
    .limit(1);
  if (window) return true;
  const [cause] = await db
    .select({ id: thingCauses.thingId })
    .from(thingCauses)
    .where(
      and(
        eq(thingCauses.ownerId, burrowId),
        eq(thingCauses.thingId, thing),
        gte(thingCauses.checkedAt, new Date(at.getTime() - CAUSE_FRESH_MS)),
      ),
    )
    .limit(1);
  return !!cause;
}
