/**
 * Project reads and projections for the runtime's root socket (`managed/root-socket.ts` and `managed/chat-root.ts`):
 * loads an open project by id for `POST /projects/<id>/landed` and reads a chat thread's linked project and launches
 * for `GET /chat/threads/<msgId>`, keeping all `projects` and `project_launches` queries inside Projects.
 */
import { and, asc, desc, eq, isNull } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { type ProjectRow, projectLaunches, projects } from '../db/schema/index';

const rootThreadProjectColumns = {
  id: projects.id,
  title: projects.title,
  planId: projects.planId,
  repo: projects.repo,
  t3ProjectId: projects.t3ProjectId,
  connectionId: projects.connectionId,
  state: projects.state,
  pausedWhy: projects.pausedWhy,
  pausedFrom: projects.pausedFrom,
  brief: projects.brief,
  fingerprint: projects.fingerprint,
  approval: projects.approval,
  ask: projects.ask,
  sensitive: projects.sensitive,
  milestones: projects.milestones,
  decisions: projects.decisions,
  questions: projects.questions,
  nudges: projects.nudges,
  day: projects.day,
  createdAt: projects.createdAt,
  updatedAt: projects.updatedAt,
  endedAt: projects.endedAt,
};

export type RootThreadProject = Pick<ProjectRow, keyof typeof rootThreadProjectColumns>;

export interface RootProjectLaunch {
  requestId: string;
  milestoneId: string;
  stage: string;
  attempt: number;
  kind: string;
  state: string;
  threadId: string | null;
  sentAt: Date;
  answeredAt: Date | null;
  endedAt: Date | null;
  title: string | null;
  modelSelection: unknown;
}

/** One open project by id (null when missing or already ended), for root-socket operations. */
export async function openProjectById(db: Db | Tx, id: string): Promise<ProjectRow | null> {
  const [project] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, id), isNull(projects.endedAt)));
  return project ?? null;
}

/** The newest project linked to a chat thread root, or null when none exists. */
export async function threadProjectForRoot(
  db: Db | Tx,
  threadRootId: string,
): Promise<RootThreadProject | null> {
  const [project] = await db
    .select(rootThreadProjectColumns)
    .from(projects)
    .where(eq(projects.threadRootId, threadRootId))
    .orderBy(desc(projects.createdAt))
    .limit(1);
  return project ?? null;
}

/** Launches of a project in the order they were sent, projected for read-only root-socket inspection. */
export async function projectLaunchesForRoot(db: Db | Tx, projectId: string): Promise<RootProjectLaunch[]> {
  const rows = await db
    .select({
      requestId: projectLaunches.requestId,
      milestoneId: projectLaunches.milestoneId,
      stage: projectLaunches.stage,
      attempt: projectLaunches.attempt,
      kind: projectLaunches.kind,
      state: projectLaunches.state,
      threadId: projectLaunches.threadId,
      sentAt: projectLaunches.sentAt,
      answeredAt: projectLaunches.answeredAt,
      endedAt: projectLaunches.endedAt,
      call: projectLaunches.call,
    })
    .from(projectLaunches)
    .where(eq(projectLaunches.projectId, projectId))
    .orderBy(asc(projectLaunches.sentAt));
  return rows.map((l) => ({
    requestId: l.requestId,
    milestoneId: l.milestoneId,
    stage: l.stage,
    attempt: l.attempt,
    kind: l.kind,
    state: l.state,
    threadId: l.threadId,
    sentAt: l.sentAt,
    answeredAt: l.answeredAt,
    endedAt: l.endedAt,
    title: typeof l.call.title === 'string' ? l.call.title : null,
    modelSelection: l.call.modelSelection ?? null,
  }));
}
