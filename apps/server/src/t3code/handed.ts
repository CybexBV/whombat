/**
 * Watches of the person's own threads they handed to the agent (docs/decisions/projects-place.md). While a thread is
 * handed, Whombat watches it as it watches a hand-over, from the project's chat: what it does wakes the agent there. It
 * has no finish line and its end posts no result message, because the thread and its work stay the person's; the agent
 * tells them in the project chat what came of it. Taking it back deletes the watch. It is kept while the thread is
 * handed, however long that is: the watcher's week and thirty days don't end it (`watch.ts`), and the own-threads
 * sweep (`code-projects/switch.ts`) puts back one that is missing and drops one whose thread was settled or given back.
 * A handed watch gone quiet that nothing reads any more is read again by that sweep, more slowly, and watched again once
 * the thread runs (`wakeMovedHandedWatches`).
 * Arming, re-arming and stopping run in the caller's commit; the sweep's repairs are bookkeeping (`dbWrite`).
 */
import { and, eq, or, sql } from 'drizzle-orm';
import type { ApplyContext } from '../commit/types';
import type { CatalogConnectionRow } from '../connections/types';
import type { Db } from '../db/client';
import { catalogConnections, type T3WatchRow, t3WatchColumns, t3Watches } from '../db/schema/index';
import { dbWrite } from '../db/writes';
import type { Services } from '../services';
import { callT3 } from '../things/kinds/business/t3code';
import { kickPass } from './kick';
import { AT_WORK } from './status';
import { endedKey, threadStateOf } from './threads';

export interface HandedWatch {
  connectionId: string;
  threadId: string;
  title: string | null;
  /** The project's chat: where its wakes go. */
  conversationId: string;
  agentId: string;
  /** Who the wakes are for: the person who handed it, or whose switch did. */
  personId: string;
}

const theWatch = (burrowId: string, connectionId: string, threadId: string) =>
  and(
    eq(t3Watches.burrowId, burrowId),
    eq(t3Watches.connectionId, connectionId),
    eq(t3Watches.threadId, threadId),
  );

/** A handed thread's watch from `now`: nothing known of it yet, so its state now is read and told once. */
function handedPlace(input: HandedWatch, now: Date) {
  return {
    conversationId: input.conversationId,
    threadRootId: null,
    agentId: input.agentId,
    personId: input.personId,
    reportConversationId: null,
    reportThreadRootId: null,
    state: 'watching' as const,
    wakes: true,
    handed: true,
    seenKey: null,
    told: null,
    dispatchId: null,
    originDispatchId: null,
    armedAt: now,
    checkedAt: null,
    items: 0,
    status: null,
    pending: null,
    asks: null,
    steps: null,
    prs: null,
    runStartedAt: null,
    runEndedAt: null,
    progress: null,
    councilId: null,
    delegationTaskId: null,
    resultMessageId: null,
    reviews: null,
    merge: null,
    finishLine: null,
    finish: null,
    goAheadSince: null,
    goOn: false,
  };
}

const handedRow = (burrowId: string, input: HandedWatch, now: Date) => ({
  burrowId,
  connectionId: input.connectionId,
  threadId: input.threadId,
  title: input.title ?? 'A T3 Code thread',
  ...handedPlace(input, now),
});

/** Watches a handed thread from the project's chat, from what it is doing now; any earlier watch of it is replaced. */
export async function armHandedWatch(ctx: ApplyContext, input: HandedWatch): Promise<void> {
  const place = handedPlace(input, ctx.now);
  await ctx.tx
    .insert(t3Watches)
    .values(handedRow(ctx.burrow.id, input, ctx.now))
    .onConflictDoUpdate({
      target: [t3Watches.connectionId, t3Watches.threadId],
      set: { ...place, ...(input.title ? { title: input.title } : {}) },
    });
}

/** The handed watches of every Whombat, as the own-threads sweep compares them with the threads' records. */
export async function handedWatchKeys(
  db: Db,
): Promise<{ burrowId: string; connectionId: string; threadId: string }[]> {
  return db
    .select({
      burrowId: t3Watches.burrowId,
      connectionId: t3Watches.connectionId,
      threadId: t3Watches.threadId,
    })
    .from(t3Watches)
    .where(eq(t3Watches.handed, true));
}

/** Puts back the watch of a thread still handed that has none; a watch there already is left as it is. */
export async function restoreHandedWatch(
  db: Db,
  burrowId: string,
  input: HandedWatch,
  now: Date,
): Promise<boolean> {
  const rows = await dbWrite(db, (w) =>
    w
      .insert(t3Watches)
      .values(handedRow(burrowId, input, now))
      .onConflictDoNothing()
      .returning({ threadId: t3Watches.threadId }),
  );
  return rows.length > 0;
}

/** Drops the watches of threads no longer handed (settled, or given back without their watch going). */
export async function dropHandedWatches(
  db: Db,
  keys: readonly { connectionId: string; threadId: string }[],
): Promise<void> {
  if (!keys.length) return;
  await dbWrite(db, (w) =>
    w
      .delete(t3Watches)
      .where(
        and(
          eq(t3Watches.handed, true),
          or(
            ...keys.map((k) =>
              and(eq(t3Watches.connectionId, k.connectionId), eq(t3Watches.threadId, k.threadId)),
            ),
          ),
        ),
      ),
  );
}

/** Whether Whombat watches the thread as one of its own (a hand-over, a follow): such a thread is not the person's to hand. */
export async function watchedByWhombat(db: Db, connectionId: string, threadId: string): Promise<boolean> {
  const [row] = await db
    .select({ handed: t3Watches.handed })
    .from(t3Watches)
    .where(and(eq(t3Watches.connectionId, connectionId), eq(t3Watches.threadId, threadId)))
    .limit(1);
  return row !== undefined && !row.handed;
}

/** Stops watching a thread the person took back: the conversation it was told in, or null when it wasn't watched. */
export async function stopHandedWatch(
  ctx: ApplyContext,
  connectionId: string,
  threadId: string,
): Promise<string | null> {
  const [row] = await ctx.tx
    .delete(t3Watches)
    .where(and(theWatch(ctx.burrow.id, connectionId, threadId), eq(t3Watches.handed, true)))
    .returning({ conversationId: t3Watches.conversationId });
  return row?.conversationId ?? null;
}

/**
 * A handed thread was sent something (the agent's words, the person's answer): it is watched again, so what it does
 * next wakes the agent. What the agent was told of it stays known. The conversation it is told in, or null when it
 * isn't watched as handed.
 */
export async function rearmHandedWatch(
  ctx: ApplyContext,
  connectionId: string,
  threadId: string,
): Promise<string | null> {
  const [row] = await ctx.tx
    .update(t3Watches)
    .set({
      state: 'watching',
      armedAt: ctx.now,
      status: null,
      pending: null,
      asks: null,
      steps: null,
      prs: null,
      runStartedAt: null,
      runEndedAt: null,
      goAheadSince: null,
      finish: null,
      progress: sql`case when ${t3Watches.state} = 'idle' then null else ${t3Watches.progress} end`,
    })
    .where(and(theWatch(ctx.burrow.id, connectionId, threadId), eq(t3Watches.handed, true)))
    .returning({ conversationId: t3Watches.conversationId });
  return row?.conversationId ?? null;
}

/** At most this many quiet handed threads are read in one sweep. */
const QUIET_READS = 20;

/**
 * Handed watches gone quiet that nothing reads any more: the end was told and settling let go of it after its quiet
 * hours, a plan waits for the person, or the thread never had work. The person may set it going again in T3 Code itself
 * (a plan approved, a message of theirs), which no wake follows, so each is read again, a few a sweep, the one read
 * longest ago first, and watched again once it runs, waits on something, or ran since its end was told. One marked for
 * settling is left to that, which reads it every minute and does the same. How many it watched again.
 */
export async function wakeMovedHandedWatches(services: Services): Promise<number> {
  const { db } = services;
  const rows = await db
    .select({ watch: t3WatchColumns, connection: catalogConnections })
    .from(t3Watches)
    .innerJoin(catalogConnections, eq(catalogConnections.id, t3Watches.connectionId))
    .where(
      and(
        eq(t3Watches.handed, true),
        eq(t3Watches.state, 'idle'),
        eq(catalogConnections.status, 'active'),
        // Not marked for settling (`settle-quiet.ts` reads those): no mark, or one taken off (`null`).
        sql`${t3Watches.progress}->'settle'->>'at' is null`,
      ),
    )
    .orderBy(sql`${t3Watches.checkedAt} asc nulls first`)
    .limit(QUIET_READS);
  let woke = 0;
  for (const row of rows as { watch: T3WatchRow; connection: CatalogConnectionRow }[]) {
    const { watch, connection } = row;
    const moved = await threadMoved(services, connection, watch).catch((err: unknown) => {
      services.log.debug(
        { err: err instanceof Error ? err.message : String(err), connectionId: connection.id },
        't3code: a quiet handed thread could not be read',
      );
      return false;
    });
    const [kept] = await dbWrite(db, (w) =>
      w
        .update(t3Watches)
        .set(moved ? { state: 'watching' } : { checkedAt: services.clock() })
        .where(
          and(
            eq(t3Watches.connectionId, watch.connectionId),
            eq(t3Watches.threadId, watch.threadId),
            eq(t3Watches.handed, true),
            eq(t3Watches.state, 'idle'),
          ),
        )
        .returning({ threadId: t3Watches.threadId }),
    );
    if (moved && kept) woke++;
  }
  if (woke) kickPass(services);
  return woke;
}

/** Whether a quiet handed thread runs, waits on something, or ran since the end its watch told. */
async function threadMoved(
  services: Services,
  connection: CatalogConnectionRow,
  watch: T3WatchRow,
): Promise<boolean> {
  const state = threadStateOf(
    await callT3(services, connection, 't3_thread_read', {
      threadId: watch.threadId,
      view: 'activity',
      limit: 1,
      runLimit: 1,
      maxCharsPerItem: 1,
    }),
  );
  if (!state) return false;
  return (
    state.activeRunId !== null ||
    AT_WORK.includes(state.status) ||
    state.activity.pending > 0 ||
    (state.latestRunId !== null && endedKey(state.latestRunId) !== watch.seenKey)
  );
}
