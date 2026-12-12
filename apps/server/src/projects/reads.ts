/**
 * Published project reads for shared server surfaces (Home overview, chat thread state).
 */
import { and, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { burrows, projects } from '../db/schema/index';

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
      projectsOn: burrows.projects,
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

/**
 * Threads in `conversationId` that have a running project while projects are switched on for its burrow.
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
        eq(burrows.projects, true),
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
