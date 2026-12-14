/**
 * Published project reads for shared server surfaces (Home overview, chat thread state).
 */
import { and, eq, inArray, isNotNull, isNull, type SQL, type SQLWrapper, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { burrows, projectShots, projects } from '../db/schema/index';
import type { ViewProject } from './view';

/**
 * Plan ids among `planIds` that belong to a project which should not count as actively working on Home:
 * paused, interview, roadmap or ended projects, or any project in a burrow where projects are switched off.
 */
export async function hiddenProjectPlanIds(db: Db | Tx, planIds: readonly string[]): Promise<Set<string>> {
  if (!planIds.length) return new Set();
  const rows = await db
    .select({
      planId: projects.planId,
      state: projects.state,
      projectsOn: burrows.software,
    })
    .from(projects)
    .leftJoin(burrows, eq(burrows.id, projects.burrowId))
    .where(inArray(projects.planId, [...new Set(planIds)]));
  const hidden = new Set<string>();
  for (const row of rows) {
    if (row.planId && (row.state !== 'running' || row.projectsOn !== true)) hidden.add(row.planId);
  }
  return hidden;
}

/** The projects whose roadmaps are among `planIds`, by plan id: what a plan's card and pane show of its project. */
export async function projectsOfPlans(
  db: Db | Tx,
  planIds: readonly string[],
): Promise<Map<string, ViewProject>> {
  if (!planIds.length) return new Map();
  const rows = await db
    .select({
      planId: projects.planId,
      id: projects.id,
      state: projects.state,
      repo: projects.repo,
      brief: projects.brief,
      approval: projects.approval,
      milestones: projects.milestones,
      decisions: projects.decisions,
      pausedAt: projects.pausedAt,
      createdAt: projects.createdAt,
      endedAt: projects.endedAt,
    })
    .from(projects)
    .where(inArray(projects.planId, [...new Set(planIds)]));
  return new Map(rows.flatMap(({ planId, ...project }) => (planId ? [[planId, project] as const] : [])));
}

/**
 * Threads in `conversationId` that have a running project while software development (and with it projects) is on.
 */
export async function runningProjectThreads(
  db: Db | Tx,
  conversationId: string,
  rootIds: readonly string[] | null,
): Promise<Set<string>> {
  if (rootIds && !rootIds.length) return new Set();
  const rows = await db
    .selectDistinct({ rootId: projects.threadRootId })
    .from(projects)
    .innerJoin(burrows, eq(burrows.id, projects.burrowId))
    .where(
      and(
        eq(projects.conversationId, conversationId),
        isNull(projects.endedAt),
        eq(projects.state, 'running'),
        eq(burrows.software, true),
        rootIds ? inArray(projects.threadRootId, [...rootIds]) : isNotNull(projects.threadRootId),
      ),
    );
  return new Set(rows.flatMap((r) => (r.rootId ? [r.rootId] : [])));
}

/**
 * Threads in `conversationId` holding an open project (`ended_at is null`), including paused, interview and roadmap
 * projects, so automatic and bulk settling keep their threads open.
 */
export async function openProjectThreadsInRoom(
  db: Db | Tx,
  conversationId: string,
  rootIds: readonly string[] | null,
): Promise<Set<string>> {
  if (rootIds && !rootIds.length) return new Set();
  const rows = await db
    .selectDistinct({ rootId: projects.threadRootId })
    .from(projects)
    .where(
      and(
        eq(projects.conversationId, conversationId),
        isNull(projects.endedAt),
        rootIds ? inArray(projects.threadRootId, [...rootIds]) : isNotNull(projects.threadRootId),
      ),
    );
  return new Set(rows.flatMap((r) => (r.rootId ? [r.rootId] : [])));
}

/**
 * SQL predicate that holds while an attachment is still retained by an open or recently ended project's pictures.
 */
export function projectShotRetainsAttachment(attachmentId: SQLWrapper, endedAfter: Date): SQL {
  return sql`exists (
    select 1 from ${projectShots} s
    join ${projects} p on p.id = s.project_id
    where ${attachmentId} in (s.before_id, s.after_id, s.compare_id)
      and (p.ended_at is null or p.ended_at > ${endedAfter.toISOString()}::timestamptz)
  )`;
}

/**
 * SQL predicate that holds when the thread `threadRootId` of `conversationId` holds a project with the person's Go
 * ahead: the project does that thread's work now.
 */
export function approvedProjectInThread(conversationId: SQLWrapper, threadRootId: SQLWrapper): SQL {
  return sql`exists (
    select 1 from ${projects} p
    where p.conversation_id = ${conversationId}
      and p.thread_root_id = ${threadRootId}
      and p.approval is not null
  )`;
}
