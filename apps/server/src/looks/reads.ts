/**
 * Published `look_researches` reads and transactional writes owned by `looks` for other server domains
 * (care, chats, home done-today, incidents and thing pages).
 */
import { and, desc, eq, gte, inArray, isNotNull, isNull } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { type LookResearchRow, lookResearches } from '../db/schema/index';

export type LookResearchInsert = typeof lookResearches.$inferInsert;

/** Inserts a look research row (such as a server care plan's research) inside the caller's transaction. */
export async function insertLookResearch(tx: Tx, values: LookResearchInsert): Promise<void> {
  await tx.insert(lookResearches).values(values);
}

/** Reads who asked for the look research associated with `dispatchId`, or null if none. */
export async function lookResearchAskedBy(
  db: Db | Tx,
  dispatchId: string,
): Promise<{ askedById: string | null } | null> {
  const [row] = await db
    .select({ askedById: lookResearches.askedById })
    .from(lookResearches)
    .where(eq(lookResearches.dispatchId, dispatchId))
    .limit(1);
  return row ?? null;
}

/** Fixed look research thread coordinates in `conversationIds`, for Home's Done today. */
export async function fixedResearchThreads(
  db: Db | Tx,
  burrowId: string,
  conversationIds: readonly string[],
): Promise<{ conversationId: string | null; threadRootId: string | null }[]> {
  if (!conversationIds.length) return [];
  return db
    .select({ conversationId: lookResearches.conversationId, threadRootId: lookResearches.threadRootId })
    .from(lookResearches)
    .where(
      and(
        eq(lookResearches.burrowId, burrowId),
        eq(lookResearches.state, 'fixed'),
        inArray(lookResearches.conversationId, [...conversationIds]),
      ),
    );
}

/** Most recent look research thread for `thingId` (used to link an incident push notification). */
export async function latestResearchThreadForThing(
  db: Db | Tx,
  burrowId: string,
  thingId: string,
): Promise<{ conversationId: string | null; root: string | null } | null> {
  const [research] = await db
    .select({ conversationId: lookResearches.conversationId, root: lookResearches.threadRootId })
    .from(lookResearches)
    .where(
      and(
        eq(lookResearches.burrowId, burrowId),
        eq(lookResearches.lookKey, thingId),
        isNotNull(lookResearches.threadRootId),
      ),
    )
    .orderBy(desc(lookResearches.startedAt))
    .limit(1);
  return research ?? null;
}

/** When a research finding was last pushed about each thing (its look key) since `from`, in ms. */
export async function researchFindingsPushedSince(
  db: Db | Tx,
  burrowId: string,
  from: Date,
): Promise<Map<string, number>> {
  const rows = await db
    .select({ key: lookResearches.lookKey, at: lookResearches.pushedAt })
    .from(lookResearches)
    .where(and(eq(lookResearches.burrowId, burrowId), gte(lookResearches.pushedAt, from)));
  const out = new Map<string, number>();
  for (const r of rows) if (r.at) out.set(r.key, Math.max(out.get(r.key) ?? 0, r.at.getTime()));
  return out;
}

/** Latest live (`goneAt is null`) look research row for `thingId`, or null. */
export async function liveResearchRowForThing(
  db: Db | Tx,
  burrowId: string,
  thingId: string,
): Promise<LookResearchRow | null> {
  const rows = await db
    .select()
    .from(lookResearches)
    .where(
      and(
        eq(lookResearches.burrowId, burrowId),
        eq(lookResearches.lookKey, thingId),
        isNull(lookResearches.goneAt),
      ),
    );
  return rows.at(-1) ?? null;
}
