/**
 * Published T3 Code watch reads for other server domains (chats, channels, trackers, automations and report-turn
 * guards).
 */
import type { ChatThreadJob } from '@whombat/core';
import { and, desc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { catalogConnections, t3Launches, t3Watches } from '../db/schema/index';
import { iso } from '../lib/time';
import { jobEndOf } from './status';

/* The last hand-over determines whether a send is new work or part of the current job. */
export async function handoverWatch(db: Db, burrowId: string, connectionId: string, threadId: string) {
  const [watch] = await db
    .select({
      state: t3Watches.state,
      goAheadSince: t3Watches.goAheadSince,
      repo: t3Watches.repo,
      merge: t3Watches.merge,
      finishLine: t3Watches.finishLine,
      originDispatchId: t3Watches.originDispatchId,
    })
    .from(t3Watches)
    .where(
      and(
        eq(t3Watches.connectionId, connectionId),
        eq(t3Watches.burrowId, burrowId),
        eq(t3Watches.threadId, threadId),
      ),
    );
  return watch;
}

/** Whether any T3 Code watch in `conversationId` is currently active. */
export async function hasWatchingT3Watch(db: Db | Tx, conversationId: string): Promise<boolean> {
  const [row] = await db
    .select({ threadId: t3Watches.threadId })
    .from(t3Watches)
    .where(and(eq(t3Watches.conversationId, conversationId), eq(t3Watches.state, 'watching')))
    .limit(1);
  return !!row;
}

/** Threads in `room` with an active T3 Code watch. */
export async function watchingT3Threads(
  db: Db | Tx,
  room: { conversationId: string; agentId: string },
  rootIds: readonly string[] | null,
): Promise<Set<string>> {
  if (rootIds && !rootIds.length) return new Set();
  const rows = await db
    .selectDistinct({ rootId: t3Watches.threadRootId })
    .from(t3Watches)
    .where(
      and(
        eq(t3Watches.conversationId, room.conversationId),
        eq(t3Watches.agentId, room.agentId),
        eq(t3Watches.state, 'watching'),
        rootIds ? inArray(t3Watches.threadRootId, [...rootIds]) : isNotNull(t3Watches.threadRootId),
      ),
    );
  return new Set(rows.flatMap((r) => (r.rootId ? [r.rootId] : [])));
}

/**
 * How the latest job each thread handed to T3 Code ended (`ChatThread.job`), for threads nobody has written in since
 * (the person, or in a channel anyone in it).
 */
export async function endedT3Jobs(
  db: Db | Tx,
  room: { conversationId: string; agentId: string },
  rootIds: readonly string[],
): Promise<Map<string, ChatThreadJob>> {
  if (!rootIds.length) return new Map();
  const watches = await db
    .select({
      threadRootId: t3Watches.threadRootId,
      state: t3Watches.state,
      status: t3Watches.status,
      prs: t3Watches.prs,
      progress: t3Watches.progress,
      runEndedAt: t3Watches.runEndedAt,
      wroteAt: sql<string | Date | null>`(
        select max(m.created_at) from messages m join principals p on p.id = m.author_id
         where m.conversation_id = ${room.conversationId} and p.kind = 'person' and m.deleted_at is null
           and (m.id = ${t3Watches.threadRootId} or m.thread_root_id = ${t3Watches.threadRootId}))`,
    })
    .from(t3Watches)
    .where(
      and(
        eq(t3Watches.conversationId, room.conversationId),
        eq(t3Watches.agentId, room.agentId),
        inArray(t3Watches.threadRootId, [...rootIds]),
      ),
    )
    .orderBy(desc(t3Watches.armedAt));
  const out = new Map<string, ChatThreadJob>();
  const seen = new Set<string>();
  for (const w of watches) {
    if (!w.threadRootId || seen.has(w.threadRootId)) continue;
    seen.add(w.threadRootId);
    const end = jobEndOf(w);
    if (!end) continue;
    if (w.wroteAt !== null && new Date(w.wroteAt).getTime() > end.endedAt.getTime()) continue;
    out.set(w.threadRootId, { outcome: end.outcome, endedAt: iso(end.endedAt) });
  }
  return out;
}

/** Raw repository names recorded on T3 Code watches in `conversationId` for `rootIds`. */
export async function t3WatchRepos(
  db: Db | Tx,
  conversationId: string,
  rootIds: readonly string[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!rootIds.length) return out;
  const rows = await db
    .select({
      rootId: t3Watches.threadRootId,
      repo: sql<
        string | null
      >`coalesce(nullif(${t3Watches.progress} #>> '{pullRequest,repo}', ''), nullif(${t3Watches.repo}, ''))`,
    })
    .from(t3Watches)
    .where(and(eq(t3Watches.conversationId, conversationId), inArray(t3Watches.threadRootId, [...rootIds])));
  for (const r of rows) {
    if (!r.rootId || !r.repo) continue;
    const list = out.get(r.rootId);
    if (list) list.push(r.repo);
    else out.set(r.rootId, [r.repo]);
  }
  return out;
}

/** T3 Code watches and their connections for one conversation thread (used by automation fix review verification). */
export async function watchedConnectionsInThread(
  db: Db | Tx,
  conversationId: string,
  threadRootId: string | null,
) {
  return db
    .select({ threadId: t3Watches.threadId, connection: catalogConnections })
    .from(t3Watches)
    .innerJoin(catalogConnections, eq(catalogConnections.id, t3Watches.connectionId))
    .where(
      and(
        eq(t3Watches.conversationId, conversationId),
        threadRootId ? eq(t3Watches.threadRootId, threadRootId) : isNull(t3Watches.threadRootId),
      ),
    );
}

/** Where a report turn works: its conversation and thread, where its own launches are watched. */
export interface ReportWatchPlace {
  agentId: string;
  connectionId: string;
  conversationId: string;
  threadRootId: string | null;
}

/**
 * Predicate matching T3 Code watches owned by a tracker report turn in `place`.
 * Preserves marks across follow-up hand-overs from the same Chat thread.
 */
export function reportThreads(place: Pick<ReportWatchPlace, 'agentId' | 'conversationId' | 'threadRootId'>) {
  return and(
    eq(t3Watches.agentId, place.agentId),
    eq(t3Watches.conversationId, place.conversationId),
    place.threadRootId ? eq(t3Watches.threadRootId, place.threadRootId) : isNull(t3Watches.threadRootId),
    or(
      and(
        eq(t3Watches.reportConversationId, place.conversationId),
        place.threadRootId
          ? eq(t3Watches.reportThreadRootId, place.threadRootId)
          : isNull(t3Watches.reportThreadRootId),
      ),
      and(isNull(t3Watches.reportConversationId), isNull(t3Watches.personId), eq(t3Watches.wakes, false)),
    ),
  );
}

/** Whether `threadId` is owned by the report turn in `place`. */
export async function isReportT3Thread(
  db: Db | Tx,
  place: ReportWatchPlace,
  threadId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ threadId: t3Watches.threadId })
    .from(t3Watches)
    .where(
      and(
        eq(t3Watches.connectionId, place.connectionId),
        eq(t3Watches.threadId, threadId),
        reportThreads(place),
      ),
    )
    .limit(1);
  return !!row;
}

/** All T3 Code thread ids owned by the report turn in `place`. */
export async function reportT3Threads(db: Db | Tx, place: ReportWatchPlace): Promise<Set<string>> {
  const rows = await db
    .select({ threadId: t3Watches.threadId })
    .from(t3Watches)
    .where(and(eq(t3Watches.connectionId, place.connectionId), reportThreads(place)));
  return new Set(rows.map((r) => r.threadId));
}

/** Whether any T3 Code watch in this thread has tracked one or more pull requests. */
export async function threadHasT3PullRequest(
  db: Db | Tx,
  burrowId: string,
  conversationId: string,
  threadRootId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ threadId: t3Watches.threadId })
    .from(t3Watches)
    .where(
      and(
        eq(t3Watches.burrowId, burrowId),
        eq(t3Watches.conversationId, conversationId),
        eq(t3Watches.threadRootId, threadRootId),
        sql`(case when jsonb_typeof(${t3Watches.prs}) = 'array' then jsonb_array_length(${t3Watches.prs}) else 0 end) > 0`,
      ),
    )
    .limit(1);
  return !!row;
}

/**
 * Every T3 Code thread Whombat started that this module still knows, with its title, for the record of who started each
 * thread (`origins.ts`): a launch T3 Code answered (kept a week). A watch is left out: the agent also arms one when it
 * only sent to or answered the person's own thread.
 */
export async function t3ThreadsStarted(
  db: Db | Tx,
): Promise<{ burrowId: string; connectionId: string; threadId: string; title: string | null }[]> {
  const launched = await db
    .select({
      burrowId: t3Launches.burrowId,
      connectionId: t3Launches.connectionId,
      threadId: t3Launches.threadId,
      title: t3Launches.title,
    })
    .from(t3Launches)
    .where(isNotNull(t3Launches.threadId));
  return launched.flatMap((r) => (r.threadId ? [{ ...r, threadId: r.threadId }] : []));
}
