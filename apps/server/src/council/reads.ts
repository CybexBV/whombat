/**
 * Published council reads for other server domains (chats, channels, delegate, projects, desk, wake, t3code, files).
 */
import type { CouncilStage, ThreadWork } from '@whombat/core';
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  notInArray,
  type SQL,
  type SQLWrapper,
  sql,
} from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import {
  type CouncilMemberRow,
  type CouncilRow,
  councilMembers,
  councilShots,
  councils,
  dispatches,
  messages,
} from '../db/schema/index';
import { iso } from '../lib/time';
import { markOf } from './members';

/** Whether `conversationId` has an active council. */
export async function hasActiveCouncil(db: Db | Tx, conversationId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: councils.id })
    .from(councils)
    .where(and(eq(councils.conversationId, conversationId), eq(councils.state, 'active')))
    .limit(1);
  return !!row;
}

/** Threads in `conversationId` that have an active council. */
export async function activeCouncilThreads(
  db: Db | Tx,
  conversationId: string,
  rootIds: readonly string[] | null,
): Promise<Set<string>> {
  if (rootIds && !rootIds.length) return new Set();
  const rows = await db
    .selectDistinct({ rootId: councils.threadRootId })
    .from(councils)
    .where(
      and(
        eq(councils.conversationId, conversationId),
        eq(councils.state, 'active'),
        rootIds ? inArray(councils.threadRootId, [...rootIds]) : isNotNull(councils.threadRootId),
      ),
    );
  return new Set(rows.flatMap((r) => (r.rootId ? [r.rootId] : [])));
}

/** Newest live council per thread root for `ChatThread.work`. */
export async function councilThreadWorks(
  db: Db | Tx,
  conversationId: string,
  rootIds: readonly string[],
): Promise<Map<string, ThreadWork>> {
  const out = new Map<string, ThreadWork>();
  if (!rootIds.length) return out;
  const live = await db
    .select({
      id: councils.id,
      rootId: councils.threadRootId,
      stage: councils.stage,
      round: councils.round,
      createdAt: councils.createdAt,
    })
    .from(councils)
    .where(
      and(
        eq(councils.conversationId, conversationId),
        inArray(councils.threadRootId, [...rootIds]),
        notInArray(councils.stage, ['done', 'stopped']),
      ),
    )
    .orderBy(desc(councils.createdAt));
  const councilIds = live.map((c) => c.id);
  const members = councilIds.length
    ? await db
        .select({
          councilId: councilMembers.councilId,
          role: councilMembers.role,
          stage: councilMembers.stage,
          round: councilMembers.round,
          position: councilMembers.position,
          provider: councilMembers.provider,
          label: councilMembers.label,
          state: councilMembers.state,
        })
        .from(councilMembers)
        .where(inArray(councilMembers.councilId, councilIds))
    : [];
  for (const c of live) {
    if (!c.rootId || out.has(c.rootId)) continue;
    const round = members
      .filter(
        (m) => m.councilId === c.id && m.role === 'member' && m.stage === c.stage && m.round === c.round,
      )
      .sort((a, b) => a.position - b.position);
    out.set(c.rootId, {
      kind: 'council',
      stage: c.stage as CouncilStage,
      answered: round.filter((m) => m.state !== 'working').length,
      of: round.length,
      members: round.slice(0, 6).map((m) => ({
        mark: markOf(m.provider),
        letter: (m.label.trim()[0] ?? '?').toUpperCase(),
        working: m.state === 'working',
      })),
      since: iso(c.createdAt),
    });
  }
  return out;
}

/** Recent councils in `burrowId` together with members for the specified council ids (for the desk Software page). */
export async function recentCouncilsInBurrow(
  db: Db | Tx,
  burrowId: string,
  limit: number,
): Promise<CouncilRow[]> {
  return db
    .select()
    .from(councils)
    .where(eq(councils.burrowId, burrowId))
    .orderBy(desc(councils.updatedAt))
    .limit(limit);
}

/** All members of `councilIds`. */
export async function councilMembersByCouncilIds(
  db: Db | Tx,
  councilIds: readonly string[],
): Promise<CouncilMemberRow[]> {
  if (!councilIds.length) return [];
  return db
    .select()
    .from(councilMembers)
    .where(inArray(councilMembers.councilId, [...councilIds]));
}

/** Card message ids (`live`, `final`) posted for a council, for tracing who asked for a wake. */
export async function councilCardMessageIds(db: Db | Tx, councilId: string): Promise<string[]> {
  const [council] = await db
    .select({ live: councils.liveMessageId, final: councils.finalMessageId })
    .from(councils)
    .where(eq(councils.id, councilId));
  if (!council) return [];
  return [council.live, council.final].filter((id): id is string => !!id);
}

/** SQL predicate that holds while an attachment is still retained by `council_shots`. */
export function councilShotRetainsAttachment(attachmentId: SQLWrapper): SQL {
  return sql`exists (select 1 from ${councilShots} s where ${attachmentId} in (s.before_id, s.after_id, s.compare_id))`;
}

/** When the latest finished review or research council in this thread ended, or null. */
export async function latestFinishedReviewCouncilAt(
  db: Db | Tx,
  conversationId: string,
  threadRootId: string,
): Promise<Date | null> {
  const [ended] = await db
    .select({ endedAt: councils.endedAt })
    .from(councils)
    .where(
      and(
        eq(councils.conversationId, conversationId),
        eq(councils.threadRootId, threadRootId),
        eq(councils.state, 'done'),
        inArray(councils.kind, ['review', 'research']),
      ),
    )
    .orderBy(desc(councils.endedAt))
    .limit(1);
  return ended?.endedAt ?? null;
}

/** Whether another active council (besides `exceptCouncilId`) is running in this thread. */
export async function hasOtherActiveCouncilInThread(
  db: Db | Tx,
  opts: {
    burrowId: string;
    conversationId: string;
    threadRootId: string | null;
    exceptCouncilId: string | null;
  },
): Promise<boolean> {
  const [at] = await db
    .select({ id: councils.id })
    .from(councils)
    .where(
      and(
        eq(councils.burrowId, opts.burrowId),
        eq(councils.conversationId, opts.conversationId),
        opts.threadRootId ? eq(councils.threadRootId, opts.threadRootId) : isNull(councils.threadRootId),
        eq(councils.state, 'active'),
        ...(opts.exceptCouncilId ? [ne(councils.id, opts.exceptCouncilId)] : []),
      ),
    )
    .limit(1);
  return !!at;
}

/** Reads one council's state by id, or null. */
export async function councilStateById(db: Db | Tx, councilId: string): Promise<string | null> {
  const [row] = await db.select({ state: councils.state }).from(councils).where(eq(councils.id, councilId));
  return row?.state ?? null;
}

/** Reads one full council row by id, or null. */
export async function councilById(db: Db | Tx, councilId: string): Promise<CouncilRow | null> {
  const [row] = await db.select().from(councils).where(eq(councils.id, councilId));
  return row ?? null;
}

/** Reads `{ id, state, lead }` for a list of council ids. */
export async function councilStatusRows(
  db: Db | Tx,
  councilIds: readonly string[],
): Promise<{ id: string; state: string; lead: string | null }[]> {
  if (!councilIds.length) return [];
  return db
    .select({ id: councils.id, state: councils.state, lead: councils.builderThreadId })
    .from(councils)
    .where(inArray(councils.id, [...councilIds]));
}

/** Whether `dispatchId` is a wake dispatch belonging to a council member. */
export async function isCouncilMemberDispatch(db: Db | Tx, dispatchId: string): Promise<boolean> {
  const [member] = await db
    .select({ id: councilMembers.id })
    .from(councilMembers)
    .where(eq(councilMembers.dispatchId, dispatchId))
    .limit(1);
  return !!member;
}

/**
 * The turn that started the council this wake is for, and whether that council finished (`state === 'done'`).
 * Null when the wake belongs to no council in this burrow and conversation.
 */
export async function councilWakeOrigin(
  db: Db | Tx,
  wake: { id: string; burrowId: string; conversationId: string },
): Promise<{
  trigger: string;
  askedById: string | null;
  onBehalfOfAccountId: string | null;
  capped: boolean;
  finished: boolean;
} | null> {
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

/** SQL predicate: a council exists and is no longer active (`state <> 'active'`). */
export function councilInactiveSql(councilId: SQLWrapper): SQL {
  return sql`exists (select 1 from ${councils} where ${councils.id} = ${councilId} and ${councils.state} <> 'active')`;
}

/**
 * Every T3 Code thread a council started (its members' and its builder's), for the Projects place's record of who
 * started each thread (`code-projects/origins.ts`).
 */
export async function councilThreadsStarted(
  db: Db | Tx,
): Promise<{ burrowId: string; connectionId: string; threadId: string; t3ProjectId: string | null }[]> {
  const [members, builders] = await Promise.all([
    db
      .select({
        burrowId: councils.burrowId,
        connectionId: councils.connectionId,
        threadId: councilMembers.threadId,
        t3ProjectId: councils.projectId,
      })
      .from(councilMembers)
      .innerJoin(councils, eq(councils.id, councilMembers.councilId))
      .where(isNotNull(councilMembers.threadId)),
    db
      .select({
        burrowId: councils.burrowId,
        connectionId: councils.connectionId,
        threadId: councils.builderThreadId,
        t3ProjectId: councils.projectId,
      })
      .from(councils)
      .where(isNotNull(councils.builderThreadId)),
  ]);
  return [...members, ...builders].flatMap((r) => (r.threadId ? [{ ...r, threadId: r.threadId }] : []));
}
