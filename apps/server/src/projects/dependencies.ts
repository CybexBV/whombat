import type { ProjectBoard } from '@whombat/core';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { lockedDependsOn } from '../code-projects/dependencies';
import type { Db, Tx } from '../db/client';
import { type ProjectRow, type ProjectState, projects } from '../db/schema/index';

export interface DependencyScope {
  burrowId: string;
  conversationId: string;
  personId: string;
}

export type ResolvedDependency = NonNullable<ProjectBoard['items'][number]['dependencies']>[number];
export type DependencyOption = NonNullable<ProjectBoard['dependencyOptions']>[number];

export interface DependencyProjectSummary {
  id: string;
  title: string;
  state: ProjectState;
  endedAt: Date | null;
}

export interface ManageDependencyProject extends DependencyProjectSummary {
  planId: string | null;
  ask: ProjectRow['ask'];
}

const DEPENDENCY_OPTIONS_MAX = 100;
const TITLE_MAX = 200;

/** Maps a scoped prerequisite row to what the board shows; missing, withdrawn or foreign rows block as unavailable. */
export function resolveDependency(
  projectId: string,
  row: Pick<DependencyProjectSummary, 'title' | 'state' | 'endedAt'> | undefined,
): ResolvedDependency {
  if (!row) return { projectId, title: null, state: 'unavailable' };
  const title = row.title.slice(0, TITLE_MAX);
  if (row.state === 'finished') return { projectId, title, state: 'done' };
  if (row.state === 'withdrawn' || row.endedAt !== null) return { projectId, title, state: 'unavailable' };
  return { projectId, title, state: 'waiting' };
}

/** Whether a project in the same project chat is an open idea or active roadmap that can be added as a prerequisite. */
export function isOpenDependencyTarget(row: Pick<DependencyProjectSummary, 'state' | 'endedAt'>): boolean {
  return (
    row.endedAt === null &&
    (row.state === 'interview' ||
      row.state === 'roadmap' ||
      row.state === 'running' ||
      row.state === 'paused')
  );
}

/** Whether an off-page management item is still unstarted/paused and must survive truncated board reads. */
export function isLiveManagementProject(row: Pick<DependencyProjectSummary, 'state' | 'endedAt'>): boolean {
  return (
    row.endedAt === null && (row.state === 'interview' || row.state === 'roadmap' || row.state === 'paused')
  );
}

/** Loads board dependency options (same-chat visible ideas + active roadmaps, up to 100) and resolves saved deps in one pass. */
export async function loadBoardDependencies(
  db: Db,
  scope: DependencyScope,
  visibleIdeaIds: readonly string[],
  depIds: readonly string[],
): Promise<{
  dependencyOptions: DependencyOption[];
  resolvedById: Map<string, DependencyProjectSummary>;
}> {
  const lookupIds = [...new Set([...visibleIdeaIds, ...depIds])];
  const [lookupRows, activeRoadmaps] = await Promise.all([
    lookupIds.length
      ? db
          .select({
            id: projects.id,
            title: projects.title,
            state: projects.state,
            endedAt: projects.endedAt,
          })
          .from(projects)
          .where(
            and(
              eq(projects.burrowId, scope.burrowId),
              eq(projects.conversationId, scope.conversationId),
              eq(projects.personId, scope.personId),
              inArray(projects.id, lookupIds),
            ),
          )
      : Promise.resolve<DependencyProjectSummary[]>([]),
    db
      .select({
        id: projects.id,
        title: projects.title,
        state: projects.state,
      })
      .from(projects)
      .where(
        and(
          eq(projects.burrowId, scope.burrowId),
          eq(projects.conversationId, scope.conversationId),
          eq(projects.personId, scope.personId),
          isNull(projects.endedAt),
          inArray(projects.state, ['running', 'paused']),
        ),
      )
      .orderBy(
        sql`case when ${projects.state} = 'running' then 0 else 1 end`,
        desc(projects.updatedAt),
        projects.id,
      )
      .limit(DEPENDENCY_OPTIONS_MAX),
  ]);

  const resolvedById = new Map(lookupRows.map((row) => [row.id, row]));
  const dependencyOptions: DependencyOption[] = [];
  const seen = new Set<string>();
  for (const id of visibleIdeaIds) {
    if (dependencyOptions.length >= DEPENDENCY_OPTIONS_MAX || seen.has(id)) continue;
    const row = resolvedById.get(id);
    if (!row || row.endedAt !== null || (row.state !== 'interview' && row.state !== 'roadmap')) continue;
    seen.add(id);
    dependencyOptions.push({ projectId: row.id, title: row.title.slice(0, TITLE_MAX) });
  }
  for (const active of activeRoadmaps) {
    if (dependencyOptions.length >= DEPENDENCY_OPTIONS_MAX || seen.has(active.id)) continue;
    seen.add(active.id);
    dependencyOptions.push({ projectId: active.id, title: active.title.slice(0, TITLE_MAX) });
  }
  return { dependencyOptions, resolvedById };
}

/** Loads scoped project rows under share lock for validating dependency edits and preserving off-page items. */
export async function loadManageDependencyProjects(
  tx: Tx,
  scope: DependencyScope,
  ids: readonly string[],
): Promise<Map<string, ManageDependencyProject>> {
  const unique = [...new Set(ids)];
  if (!unique.length) return new Map();
  const rows = await tx
    .select({
      id: projects.id,
      title: projects.title,
      state: projects.state,
      endedAt: projects.endedAt,
      planId: projects.planId,
      ask: projects.ask,
    })
    .from(projects)
    .where(
      and(
        eq(projects.burrowId, scope.burrowId),
        eq(projects.conversationId, scope.conversationId),
        eq(projects.personId, scope.personId),
        inArray(projects.id, unique),
      ),
    )
    .for('share');
  return new Map(rows.map((row) => [row.id, row]));
}

/** Returns the subset of `depIds` in the same project chat and owner scope that have completed (`finished`). */
export async function finishedDependencyIds(
  tx: Tx,
  scope: DependencyScope,
  depIds: readonly string[],
): Promise<Set<string>> {
  const unique = [...new Set(depIds)];
  if (!unique.length) return new Set();
  const rows = await tx
    .select({ id: projects.id })
    .from(projects)
    .where(
      and(
        eq(projects.burrowId, scope.burrowId),
        eq(projects.conversationId, scope.conversationId),
        eq(projects.personId, scope.personId),
        eq(projects.state, 'finished'),
        inArray(projects.id, unique),
      ),
    )
    .for('share');
  return new Set(rows.map((row) => row.id));
}

/** Prerequisite ids that still block `project` from starting, verified under lock. */
export async function unfinishedDependencies(
  tx: Tx,
  project: Pick<ProjectRow, 'id' | 'burrowId' | 'conversationId' | 'personId'>,
): Promise<string[]> {
  const dependsOn = await lockedDependsOn(tx, project.burrowId, project.conversationId, project.id);
  if (!dependsOn.length) return [];
  const finished = await finishedDependencyIds(
    tx,
    {
      burrowId: project.burrowId,
      conversationId: project.conversationId,
      personId: project.personId,
    },
    dependsOn,
  );
  return dependsOn.filter((id) => !finished.has(id));
}
