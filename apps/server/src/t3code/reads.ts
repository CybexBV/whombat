/**
 * Published T3 Code watch reads and transactional operations for other server domains (chats, channels, council,
 * delegate, projects, trackers, automations and report-turn guards).
 */
import { type ChatThreadJob, T3ThreadUpdate } from '@whombat/core';
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  type SQL,
  type SQLWrapper,
  sql,
} from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { catalogConnections, dispatches, t3Launches, t3Watches } from '../db/schema/index';
import { iso } from '../lib/time';
import { progressOf } from './progress';
import { jobEndOf } from './status';

export type T3WatchInsert = typeof t3Watches.$inferInsert;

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
      councilId: t3Watches.councilId,
      delegationTaskId: t3Watches.delegationTaskId,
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
 * (the person, or in a channel anyone in it). Excludes council and checklist threads.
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
        isNull(t3Watches.councilId),
        isNull(t3Watches.delegationTaskId),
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
 * Preserves marks across follow-up hand-overs from the same Chat thread while excluding council/delegation threads.
 */
export function reportThreads(place: Pick<ReportWatchPlace, 'agentId' | 'conversationId' | 'threadRootId'>) {
  return and(
    eq(t3Watches.agentId, place.agentId),
    isNull(t3Watches.councilId),
    isNull(t3Watches.delegationTaskId),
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

/** Origin dispatches and watch metadata for threads reported by a `t3_thread` wake. */
export async function t3WatchOriginsForWake(db: Db | Tx, wakeId: string) {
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

/** Watch status snapshots for specific threads on a connection (used when building delegation cards). */
export async function t3WatchesForThreads(db: Db | Tx, connectionId: string, threadIds: readonly string[]) {
  if (!threadIds.length) return [];
  return db
    .select({
      threadId: t3Watches.threadId,
      pending: t3Watches.pending,
      steps: t3Watches.steps,
      program: t3Watches.program,
      state: t3Watches.state,
      status: t3Watches.status,
      progress: t3Watches.progress,
    })
    .from(t3Watches)
    .where(and(eq(t3Watches.connectionId, connectionId), inArray(t3Watches.threadId, [...threadIds])));
}

/** Delegation task ids among `taskIds` whose active T3 Code watch has a pending question or permission. */
export async function watchingPendingTaskIds(db: Db | Tx, taskIds: readonly string[]): Promise<Set<string>> {
  if (!taskIds.length) return new Set();
  const rows = await db
    .select({ taskId: t3Watches.delegationTaskId, pending: t3Watches.pending })
    .from(t3Watches)
    .where(and(inArray(t3Watches.delegationTaskId, [...taskIds]), eq(t3Watches.state, 'watching')));
  return new Set(rows.filter((r) => r.pending !== null && r.taskId !== null).map((r) => r.taskId as string));
}

/** Reported item summaries per thread id for delegation task watches. */
export async function t3WatchReportedByTaskIds(
  db: Db | Tx,
  taskIds: readonly string[],
): Promise<Map<string, Record<string, string>>> {
  if (!taskIds.length) return new Map();
  const rows = await db
    .select({ threadId: t3Watches.threadId, progress: t3Watches.progress })
    .from(t3Watches)
    .where(inArray(t3Watches.delegationTaskId, [...taskIds]));
  return new Map(rows.map((w) => [w.threadId, progressOf(w.progress).reported]));
}

/** Reported item summaries for one watched thread (`Item 3 done: …`). */
export async function t3WatchReportedForThread(
  db: Db | Tx,
  connectionId: string,
  threadId: string,
): Promise<Record<string, string>> {
  const [watch] = await db
    .select({ progress: t3Watches.progress })
    .from(t3Watches)
    .where(and(eq(t3Watches.connectionId, connectionId), eq(t3Watches.threadId, threadId)));
  const reported = (watch?.progress as { reported?: unknown } | null | undefined)?.reported;
  const out: Record<string, string> = {};
  if (reported && typeof reported === 'object')
    for (const [n, line] of Object.entries(reported)) if (typeof line === 'string' && line) out[n] = line;
  return out;
}

/** SQL predicate: an active watch exists for `(connectionId, threadId)`. */
export function t3WatchWatchingSql(connectionId: SQLWrapper, threadId: SQLWrapper): SQL {
  return sql`exists (
    select 1 from ${t3Watches}
    where ${t3Watches.connectionId} = ${connectionId}
      and ${t3Watches.threadId} = ${threadId}
      and ${t3Watches.state} = 'watching'
  )`;
}

/** SQL predicate: an idle completed watch for `taskId` has not yet been rechecked after `endedAt`. */
export function t3WatchNeedsCleanupSql(taskId: SQLWrapper, endedAt: SQLWrapper): SQL {
  return sql`exists (
    select 1 from ${t3Watches}
    where ${t3Watches.delegationTaskId} = ${taskId}
      and ${t3Watches.state} = 'idle'
      and ${t3Watches.status} in ('completed', 'idle')
      and (${t3Watches.checkedAt} is null or ${t3Watches.checkedAt} < ${endedAt})
  )`;
}

/* Transactional writes ------------------------------------------------------------------------------------------ */

/** Inserts or replaces a T3 Code watch row inside the caller's transaction. */
export async function upsertT3Watch(
  tx: Tx,
  key: { burrowId: string; connectionId: string; threadId: string },
  watch: Omit<T3WatchInsert, 'burrowId' | 'connectionId' | 'threadId'>,
): Promise<void> {
  await tx
    .insert(t3Watches)
    .values({ ...key, ...watch })
    .onConflictDoUpdate({ target: [t3Watches.connectionId, t3Watches.threadId], set: watch });
}

/** Marks one watched thread idle on `connectionId`. */
export async function idleT3Watch(tx: Tx, connectionId: string, threadId: string): Promise<void> {
  await tx
    .update(t3Watches)
    .set({ state: 'idle' })
    .where(and(eq(t3Watches.connectionId, connectionId), eq(t3Watches.threadId, threadId)));
}

/** Marks multiple watched threads idle on `connectionId`. */
export async function idleT3Watches(
  tx: Tx,
  connectionId: string,
  threadIds: readonly string[],
): Promise<void> {
  if (!threadIds.length) return;
  await tx
    .update(t3Watches)
    .set({ state: 'idle' })
    .where(and(eq(t3Watches.connectionId, connectionId), inArray(t3Watches.threadId, [...threadIds])));
}

/** Marks a thread's watch idle within `burrowId` (used when resetting a delegation's final thread). */
export async function idleT3WatchInBurrow(tx: Tx, burrowId: string, threadId: string): Promise<void> {
  await tx
    .update(t3Watches)
    .set({ state: 'idle' })
    .where(and(eq(t3Watches.threadId, threadId), eq(t3Watches.burrowId, burrowId)));
}

/** Updates a delegation task thread's watch after the task ends (stays watching silently for PR merge when `watching`). */
export async function setT3WatchAfterTaskEnd(
  tx: Tx,
  connectionId: string,
  threadId: string,
  watching: boolean,
): Promise<void> {
  await tx
    .update(t3Watches)
    .set({ state: watching ? 'watching' : 'idle', ...(watching ? { wakes: false } : {}) })
    .where(and(eq(t3Watches.connectionId, connectionId), eq(t3Watches.threadId, threadId)));
}

/** Resumes watching a thread in `tx` (for council follow-up or delegation check waits). */
export async function rewatchT3Thread(
  tx: Tx,
  connectionId: string,
  threadId: string,
  opts: { armedAt: Date; wakes?: boolean; delegationTaskId?: string },
): Promise<void> {
  await tx
    .update(t3Watches)
    .set({
      state: 'watching',
      armedAt: opts.armedAt,
      ...(opts.wakes !== undefined ? { wakes: opts.wakes } : {}),
    })
    .where(
      and(
        eq(t3Watches.connectionId, connectionId),
        eq(t3Watches.threadId, threadId),
        ...(opts.delegationTaskId ? [eq(t3Watches.delegationTaskId, opts.delegationTaskId)] : []),
      ),
    );
}

/** Rearms an existing delegation thread watch for a new task run on the same thread. */
export async function rearmDelegationT3Watch(
  tx: Tx,
  connectionId: string,
  threadId: string,
  taskId: string,
  now: Date,
): Promise<void> {
  await tx
    .update(t3Watches)
    .set({
      state: 'watching',
      wakes: true,
      armedAt: now,
      checkedAt: null,
      status: null,
      pending: null,
      asks: null,
      steps: null,
      runStartedAt: null,
      runEndedAt: null,
      delegationTaskId: taskId,
    })
    .where(and(eq(t3Watches.connectionId, connectionId), eq(t3Watches.threadId, threadId)));
}

/** Re-watches idle completed delegation task watches so one cleanup sweep can observe PRs merged elsewhere. */
export async function rewatchIdleDelegationWatches(
  tx: Tx,
  connectionId: string,
  taskIds: readonly string[],
  endedAt: Date,
  now: Date,
): Promise<void> {
  if (!taskIds.length) return;
  await tx
    .update(t3Watches)
    .set({ state: 'watching', wakes: false, armedAt: now })
    .where(
      and(
        eq(t3Watches.connectionId, connectionId),
        inArray(t3Watches.delegationTaskId, [...taskIds]),
        eq(t3Watches.state, 'idle'),
        inArray(t3Watches.status, ['completed', 'idle']),
        or(isNull(t3Watches.checkedAt), lt(t3Watches.checkedAt, endedAt)),
      ),
    );
}

/**
 * Every T3 Code thread Whombat started that this module still knows, with its title, for the Projects place's record of
 * who started each thread (`code-projects/origins.ts`): a launch T3 Code answered (kept a week), and a watched thread
 * that works for a council or a delegation task. Any other watch is left out: the agent also arms one when it only sent
 * to or answered the person's own thread.
 */
export async function t3ThreadsStarted(
  db: Db | Tx,
): Promise<{ burrowId: string; connectionId: string; threadId: string; title: string | null }[]> {
  const [watched, launched] = await Promise.all([
    db
      .select({
        burrowId: t3Watches.burrowId,
        connectionId: t3Watches.connectionId,
        threadId: t3Watches.threadId,
        title: t3Watches.title,
      })
      .from(t3Watches)
      // A thread the person handed over is watched too, but they started it.
      .where(
        and(
          eq(t3Watches.handed, false),
          or(isNotNull(t3Watches.councilId), isNotNull(t3Watches.delegationTaskId)),
        ),
      ),
    db
      .select({
        burrowId: t3Launches.burrowId,
        connectionId: t3Launches.connectionId,
        threadId: t3Launches.threadId,
        title: t3Launches.title,
      })
      .from(t3Launches)
      .where(isNotNull(t3Launches.threadId)),
  ]);
  return [...watched, ...launched].flatMap((r) => (r.threadId ? [{ ...r, threadId: r.threadId }] : []));
}
