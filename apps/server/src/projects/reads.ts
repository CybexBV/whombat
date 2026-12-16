/**
 * Published project reads for shared server surfaces (Home overview, chat thread state).
 */
import { and, desc, eq, inArray, isNotNull, isNull, type SQL, type SQLWrapper, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { burrows, type ProjectRow, projectShots, projects } from '../db/schema/index';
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

/** What the Projects place reads of an open project: its ideas, and what the project chat's turns are told. */
export type OpenProjectBrief = Pick<
  ProjectRow,
  | 'id'
  | 'title'
  | 'state'
  | 'pausedFrom'
  | 'planId'
  | 'ask'
  | 'conversationId'
  | 'threadRootId'
  | 't3ProjectId'
  | 'createdAt'
  | 'updatedAt'
>;

/**
 * The burrow's open projects in one conversation (a project chat: its jobs and ideas, each in a thread of its own), or
 * on one T3 Code project wherever they were started, the newest first.
 */
export async function openProjectsWhere(
  db: Db | Tx,
  burrowId: string,
  where: { conversationId: string; queuedFirst?: string[] } | ProjectPlace,
  limit = 40,
): Promise<OpenProjectBrief[]> {
  // A queued approval must stay visible and revocable even when a busy chat has more than one page of work.
  const queued = 'conversationId' in where ? where.queuedFirst : undefined;
  return db
    .select({
      id: projects.id,
      title: projects.title,
      state: projects.state,
      pausedFrom: projects.pausedFrom,
      planId: projects.planId,
      ask: projects.ask,
      conversationId: projects.conversationId,
      threadRootId: projects.threadRootId,
      t3ProjectId: projects.t3ProjectId,
      createdAt: projects.createdAt,
      updatedAt: projects.updatedAt,
    })
    .from(projects)
    .where(
      and(
        eq(projects.burrowId, burrowId),
        isNull(projects.endedAt),
        queued ? inArray(projects.state, ['interview', 'roadmap']) : undefined,
        'conversationId' in where ? eq(projects.conversationId, where.conversationId) : onT3Project(where),
      ),
    )
    .orderBy(
      ...(queued?.length ? [desc(inArray(projects.id, queued))] : []),
      desc(projects.updatedAt),
      projects.id,
    )
    .limit(limit);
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

type ProjectPlace = { connectionId: string; t3ProjectId: string };

/** A T3 project id is local to one connection. A job may work here for just one milestone. */
export function onT3Project({ connectionId, t3ProjectId }: ProjectPlace) {
  return and(
    eq(projects.connectionId, connectionId),
    sql`(${projects.t3ProjectId} = ${t3ProjectId} or exists (select 1 from jsonb_array_elements(${projects.milestones}) m
              where m->>'t3ProjectId' = ${t3ProjectId}))`,
  );
}

/** Bound the rows read for suggestions before loading any project details into memory. */
export function openWorkOnT3(db: Db, burrowId: string, place: ProjectPlace) {
  return db
    .select()
    .from(projects)
    .where(and(eq(projects.burrowId, burrowId), isNull(projects.endedAt), onT3Project(place)))
    .orderBy(desc(projects.updatedAt), projects.id)
    .limit(100);
}

/** The projects on a T3 Code project (their own or a step's) that finished since `since`, the newest first. */
export async function finishedOnT3(
  db: Db | Tx,
  burrowId: string,
  place: ProjectPlace,
  since: Date,
): Promise<
  { id: string; title: string; endedAt: Date; conversationId: string; threadRootId: string | null }[]
> {
  const rows = await db
    .select({
      id: projects.id,
      title: projects.title,
      endedAt: projects.endedAt,
      conversationId: projects.conversationId,
      threadRootId: projects.threadRootId,
    })
    .from(projects)
    .where(
      and(
        eq(projects.burrowId, burrowId),
        eq(projects.state, 'finished'),
        sql`${projects.endedAt} >= ${since.toISOString()}::timestamptz`,
        onT3Project(place),
      ),
    )
    .orderBy(desc(projects.endedAt))
    .limit(20);
  return rows.flatMap((r) => (r.endedAt ? [{ ...r, endedAt: r.endedAt }] : []));
}
