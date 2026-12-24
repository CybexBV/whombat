/**
 * Published `look_researches` reads and transactional writes owned by `looks` for other server domains
 * (care, chats, home done-today, incidents and thing pages).
 */
import { and, desc, eq, gte, inArray, isNotNull, isNull, like, ne } from 'drizzle-orm';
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

/** Whether one of these researches' plans was carried out since `since` (an update plan's next comparison follows it). */
export async function plansDoneSince(
  db: Db | Tx,
  researchIds: readonly string[],
  since: Date,
): Promise<boolean> {
  if (!researchIds.length) return false;
  const [row] = await db
    .select({ id: lookResearches.id })
    .from(lookResearches)
    .where(
      and(
        inArray(lookResearches.id, [...researchIds]),
        eq(lookResearches.state, 'fixed'),
        gte(lookResearches.stateAt, since),
      ),
    )
    .limit(1);
  return !!row;
}

/** The plans of security updates that wait for the person's yes (security-watch.md), by research id. */
export async function waitingSecurityPlans(db: Db | Tx, burrowId: string): Promise<string[]> {
  const rows = await db
    .select({ id: lookResearches.id })
    .from(lookResearches)
    .where(
      and(
        eq(lookResearches.burrowId, burrowId),
        like(lookResearches.lookKey, 'security:%'),
        eq(lookResearches.state, 'found'),
        isNull(lookResearches.goneAt),
      ),
    );
  return rows.map((r) => r.id);
}

/** The security plans that are being carried out now, by research id. */
export async function runningSecurityPlans(db: Db | Tx, burrowId: string): Promise<Set<string>> {
  const rows = await db
    .select({ id: lookResearches.id })
    .from(lookResearches)
    .where(
      and(
        eq(lookResearches.burrowId, burrowId),
        like(lookResearches.lookKey, 'security:%'),
        eq(lookResearches.state, 'fixing'),
        isNull(lookResearches.goneAt),
      ),
    );
  return new Set(rows.map((r) => r.id));
}

/** The plans posted with these messages: the one still in force first, else the latest there was. */
export async function plansOnMessages(db: Db | Tx, messageIds: readonly string[]) {
  if (!messageIds.length) return [];
  const rows = await db
    .select()
    .from(lookResearches)
    .where(inArray(lookResearches.planMessageId, [...messageIds]))
    .orderBy(desc(lookResearches.startedAt));
  return rows.sort((a, b) => Number(a.goneAt !== null) - Number(b.goneAt !== null));
}

/** The security plan this turn carries out, by the person's Go ahead; null for any other turn. */
export async function securityPlanOfTurn(db: Db | Tx, dispatchId: string): Promise<string | null> {
  const [row] = await db
    .select({ id: lookResearches.id })
    .from(lookResearches)
    .where(
      and(
        eq(lookResearches.dispatchId, dispatchId),
        like(lookResearches.lookKey, 'security:%'),
        eq(lookResearches.state, 'fixing'),
        isNull(lookResearches.goneAt),
      ),
    );
  return row?.id ?? null;
}

/** Ends the plan a message had, for the one that takes its place there; one being carried out goes on. */
export async function endPlanOnMessage(tx: Tx, messageId: string, now: Date): Promise<void> {
  await tx
    .update(lookResearches)
    .set({ goneAt: now })
    .where(
      and(
        eq(lookResearches.planMessageId, messageId),
        ne(lookResearches.state, 'fixing'),
        isNull(lookResearches.goneAt),
      ),
    );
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
