/**
 * Reading a project's record (docs/decisions/projects.md): where it stands, its milestones and launches. Pure helpers
 * and plain reads; every write goes through `projects/commands.ts`.
 */
import { createHash } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import {
  type ProjectLaunchKind,
  type ProjectMilestone,
  type ProjectRow,
  type ProjectStage,
  projectLaunches,
  projects,
} from '../db/schema/index';

/**
 * What is sensitive in Whombat's own repository unless the person widened it: migrations, the protocol and contract
 * packages, keys, money and the commit pipeline. A list only grows without the person's yes.
 */
export const WHOMBAT_SENSITIVE: readonly string[] = [
  'apps/server/src/db/migrations/',
  'packages/protocol/',
  'packages/core/src/contracts/',
  'packages/control-contracts/',
  'packages/secure-channel/',
  'contracts/',
  'apps/server/src/keys/',
  'packages/core/src/keys/',
  'apps/server/src/vault/',
  'packages/core/src/vault/',
  'apps/server/src/finance/',
  'packages/core/src/finance/',
  'apps/server/src/commit/',
];

/** States in which a project is over: nothing of it runs or is followed any more. */
export const PROJECT_ENDED = ['finished', 'withdrawn'] as const;

/**
 * The `clientRequestId` of one launch: from the record (project, milestone, stage, attempt, kind), never from a turn,
 * so every try of the same launch, before or after a restart, carries the same id. Pure.
 */
export function projectRequestId(input: {
  projectId: string;
  milestoneId: string;
  stage: ProjectStage;
  attempt: number;
  kind: ProjectLaunchKind;
}): string {
  const hash = createHash('sha256')
    .update([input.projectId, input.milestoneId, input.stage, String(input.attempt), input.kind].join('\n'))
    .digest('hex');
  return `wbp-${hash.slice(0, 40)}`;
}

/** Whether `path` is under one of the sensitive prefixes (a prefix ending in `/` is a folder, else one file). Pure. */
export function isSensitivePath(path: string, sensitive: readonly string[]): boolean {
  return sensitive.some((p) => (p.endsWith('/') ? path.startsWith(p) : path === p));
}

/** The sensitive list of one milestone: the project's and its own. Pure. */
export function sensitiveOf(project: Pick<ProjectRow, 'sensitive'>, milestone?: ProjectMilestone): string[] {
  return [...new Set([...project.sensitive, ...(milestone?.sensitive ?? [])])];
}

export async function loadProject(db: Db | Tx, burrowId: string, id: string): Promise<ProjectRow | null> {
  const [row] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, id), eq(projects.burrowId, burrowId)));
  return row ?? null;
}

/** The project whose roadmap a plan is, locked for the caller's commit when `lock`. */
export async function projectOfPlan(db: Db | Tx, planId: string, lock = false): Promise<ProjectRow | null> {
  const q = db.select().from(projects).where(eq(projects.planId, planId));
  const [row] = lock ? await q.for('update') : await q;
  return row ?? null;
}

/** The project a T3 Code thread was started for, if any. */
export async function projectOfThread(
  db: Db | Tx,
  connectionId: string,
  threadId: string,
): Promise<{ projectId: string; kind: ProjectLaunchKind } | null> {
  const [row] = await db
    .select({ projectId: projectLaunches.projectId, kind: projectLaunches.kind })
    .from(projectLaunches)
    .where(and(eq(projectLaunches.connectionId, connectionId), eq(projectLaunches.threadId, threadId)));
  return row ?? null;
}

/** The projects of a burrow that haven't ended. */
export async function openProjects(db: Db | Tx, burrowId?: string): Promise<ProjectRow[]> {
  return db
    .select()
    .from(projects)
    .where(
      burrowId ? and(isNull(projects.endedAt), eq(projects.burrowId, burrowId)) : isNull(projects.endedAt),
    );
}

export function milestoneOf(
  project: Pick<ProjectRow, 'milestones'>,
  stepId: string,
): ProjectMilestone | null {
  return project.milestones.find((m) => m.stepId === stepId) ?? null;
}

/** A milestone as it starts: queued, nothing tried. */
export function newMilestone(
  input: Pick<ProjectMilestone, 'stepId' | 'stages' | 'doneCheck'> & Partial<ProjectMilestone>,
): ProjectMilestone {
  return {
    dependsOn: null,
    uses: null,
    sensitive: [],
    check: null,
    councils: [],
    state: 'queued',
    stage: null,
    fails: {},
    handoffs: {},
    approvedCommit: null,
    landedCommit: null,
    landedAt: null,
    inBetaAt: null,
    runtime: null,
    checkedAt: null,
    ...input,
  };
}
