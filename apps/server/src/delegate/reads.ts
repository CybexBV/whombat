/**
 * Published delegation reads and transactional operations for other server domains (chats, channels, council,
 * t3code, files).
 */
import type { ThreadWork } from '@whombat/core';
import { and, desc, eq, inArray, isNotNull, type SQL, type SQLWrapper, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import {
  type DelegationRow,
  type DelegationTaskRow,
  delegationColumns,
  delegationShots,
  delegations,
  delegationTasks,
} from '../db/schema/index';
import { dbWrite } from '../db/writes';
import { iso } from '../lib/time';
import { t3WatchReportedByTaskIds, watchingPendingTaskIds } from '../t3code/reads';
import { numbersOf } from './card';

const TASKS_DONE = ['done'] as const;
const TASKS_LEFT_OUT = ['offered', 'skipped'] as const;

/** Whether `conversationId` has a live delegation (offered or working). */
export async function hasActiveDelegation(db: Db | Tx, conversationId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: delegations.id })
    .from(delegations)
    .where(
      and(eq(delegations.conversationId, conversationId), inArray(delegations.stage, ['offer', 'working'])),
    )
    .limit(1);
  return !!row;
}

/** Threads in `conversationId` with a live delegation (offered or working). */
export async function activeDelegationThreads(
  db: Db | Tx,
  conversationId: string,
  rootIds: readonly string[] | null,
): Promise<Set<string>> {
  if (rootIds && !rootIds.length) return new Set();
  const rows = await db
    .selectDistinct({ rootId: delegations.threadRootId })
    .from(delegations)
    .where(
      and(
        eq(delegations.conversationId, conversationId),
        inArray(delegations.stage, ['offer', 'working']),
        rootIds ? inArray(delegations.threadRootId, [...rootIds]) : isNotNull(delegations.threadRootId),
      ),
    );
  return new Set(rows.flatMap((r) => (r.rootId ? [r.rootId] : [])));
}

/** Newest live checklist per thread root for `ChatThread.work`. */
export async function delegationThreadWorks(
  db: Db | Tx,
  conversationId: string,
  rootIds: readonly string[],
): Promise<Map<string, ThreadWork>> {
  const out = new Map<string, ThreadWork>();
  if (!rootIds.length) return out;
  const checklists = await db
    .select({
      id: delegations.id,
      rootId: delegations.threadRootId,
      stage: delegations.stage,
      handedAt: delegations.handedAt,
      createdAt: delegations.createdAt,
    })
    .from(delegations)
    .where(
      and(
        eq(delegations.conversationId, conversationId),
        inArray(delegations.threadRootId, [...rootIds]),
        inArray(delegations.stage, ['working', 'offer']),
      ),
    )
    .orderBy(desc(delegations.createdAt));
  const listIds = checklists.map((d) => d.id);
  const tasks = listIds.length
    ? await db
        .select({
          id: delegationTasks.id,
          delegationId: delegationTasks.delegationId,
          state: delegationTasks.state,
          mergeState: delegationTasks.mergeState,
          threadId: delegationTasks.threadId,
          position: delegationTasks.position,
          createdAt: delegationTasks.createdAt,
          kind: delegationTasks.kind,
        })
        .from(delegationTasks)
        .where(inArray(delegationTasks.delegationId, listIds))
    : [];
  const taskIds = tasks.map((t) => t.id);
  const workingWithThread = tasks.filter((t) => t.state === 'working' && t.threadId);
  const [pendingTaskIds, saidOf] = await Promise.all([
    watchingPendingTaskIds(db, taskIds),
    t3WatchReportedByTaskIds(
      db,
      workingWithThread.map((t) => t.id),
    ),
  ]);
  const needsYou = new Set(tasks.filter((t) => pendingTaskIds.has(t.id)).map((t) => t.delegationId));
  const reported = new Set<string>();
  for (const id of new Set(workingWithThread.map((t) => t.delegationId))) {
    const list = tasks.filter((t) => t.delegationId === id);
    const numbers = numbersOf(list);
    for (const t of workingWithThread) {
      if (
        t.delegationId === id &&
        t.kind !== 'final' &&
        saidOf.get(t.threadId as string)?.[String(numbers.get(t.id))]
      ) {
        reported.add(t.id);
      }
    }
  }
  for (const d of checklists) {
    if (!d.rootId || out.has(d.rootId)) continue;
    if (d.stage === 'offer') {
      out.set(d.rootId, {
        kind: 'tasks',
        done: 0,
        total: tasks.filter((t) => t.delegationId === d.id && t.state === 'offered' && t.kind === 'task')
          .length,
        working: 0,
        needsYou: true,
        offered: true,
        since: iso(d.createdAt),
      });
      continue;
    }
    const mine = tasks.filter(
      (t) => t.delegationId === d.id && !(TASKS_LEFT_OUT as readonly string[]).includes(t.state),
    );
    const working = mine.filter((t) => t.state === 'working');
    out.set(d.rootId, {
      kind: 'tasks',
      done:
        mine.filter((t) => (TASKS_DONE as readonly string[]).includes(t.state)).length +
        working.filter((t) => reported.has(t.id)).length,
      total: mine.length,
      working: new Set(working.map((t) => t.threadId ?? t.id)).size,
      needsYou: needsYou.has(d.id),
      since: iso(d.handedAt ?? new Date()),
    });
  }
  return out;
}

/** SQL predicate that holds while an attachment is still retained by `delegation_shots`. */
export function delegationShotRetainsAttachment(attachmentId: SQLWrapper): SQL {
  return sql`exists (select 1 from ${delegationShots} s where ${attachmentId} in (s.before_id, s.after_id, s.compare_id))`;
}

/** Latest delegation created for `councilId`, or null. */
export async function latestDelegationForCouncil(
  db: Db | Tx,
  councilId: string,
): Promise<DelegationRow | null> {
  const [d] = await db
    .select(delegationColumns)
    .from(delegations)
    .where(eq(delegations.councilId, councilId))
    .orderBy(desc(delegations.createdAt))
    .limit(1);
  return d ?? null;
}

/** Latest active (offered or working) delegation created for `councilId`, or null. */
export async function activeDelegationForCouncil(
  db: Db | Tx,
  councilId: string,
): Promise<DelegationRow | null> {
  const [d] = await db
    .select(delegationColumns)
    .from(delegations)
    .where(and(eq(delegations.councilId, councilId), inArray(delegations.stage, ['offer', 'working'])))
    .orderBy(desc(delegations.createdAt))
    .limit(1);
  return d ?? null;
}

/** All task rows belonging to `delegationId`. */
export async function loadDelegationTasks(db: Db | Tx, delegationId: string): Promise<DelegationTaskRow[]> {
  return db.select().from(delegationTasks).where(eq(delegationTasks.delegationId, delegationId));
}

/** The card message and optional council id of the delegation owning `taskId`. */
export async function delegationOriginOfTask(
  db: Db | Tx,
  taskId: string,
): Promise<{ messageId: string | null; councilId: string | null } | null> {
  const [row] = await db
    .select({ messageId: delegations.messageId, councilId: delegations.councilId })
    .from(delegationTasks)
    .innerJoin(delegations, eq(delegations.id, delegationTasks.delegationId))
    .where(eq(delegationTasks.id, taskId));
  return row ?? null;
}

/** SQL predicate: `taskId` refers to a delegation task currently in state `'working'`. */
export function delegationTaskWorkingSql(taskId: SQLWrapper): SQL {
  return sql`exists (select 1 from ${delegationTasks} where ${delegationTasks.id} = ${taskId} and ${delegationTasks.state} = 'working')`;
}

/** Records the base branch observed on a delegation's pull requests through the write barrier. */
export async function setDelegationBaseBranch(
  db: Db,
  delegationId: string,
  baseBranch: string,
): Promise<void> {
  await dbWrite(db, (w) => w.update(delegations).set({ baseBranch }).where(eq(delegations.id, delegationId)));
}

/**
 * Every T3 Code thread a checklist's tasks started, for the Projects place's record of who started each thread
 * (`code-projects/origins.ts`).
 */
export async function delegationThreadsStarted(
  db: Db | Tx,
): Promise<{ burrowId: string; connectionId: string; threadId: string }[]> {
  const rows = await db
    .select({
      burrowId: delegationTasks.burrowId,
      connectionId: delegations.connectionId,
      threadId: delegationTasks.threadId,
    })
    .from(delegationTasks)
    .innerJoin(delegations, eq(delegations.id, delegationTasks.delegationId))
    .where(isNotNull(delegationTasks.threadId));
  return rows.flatMap((r) =>
    r.threadId && r.connectionId ? [{ ...r, threadId: r.threadId, connectionId: r.connectionId }] : [],
  );
}
