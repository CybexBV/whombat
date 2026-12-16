/**
 * The person's word on a project (docs/decisions/projects.md): Go ahead on the plan card's waiting step is their
 * approval, stored in the project, and Cancel on any of its steps withdraws it. Only the person the project is for
 * gives either: not a member, not the agent, not a turn Whombat started. Nothing is posted in their name, and the
 * steps change only as the record says.
 */
import { type CodeProjectManagement, type ProjectQueue, softwareOn } from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import { clearQueueApproval } from '../code-projects/queue-consent';
import type { ApplyContext } from '../commit/types';
import type { CatalogConnectionRow } from '../connections/types';
import {
  catalogConnections,
  type ProjectLaunchRow,
  type ProjectMilestone,
  type ProjectRow,
  projectLaunches,
  projects,
} from '../db/schema/index';
import type { PlanRow } from '../domain/plans';
import { tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { conflict, forbidden } from '../lib/errors';
import type { Services } from '../services';
import { softwareSetupOf } from '../software/setup';
import { kickPass } from '../t3code/kick';
import { callT3 } from '../things/kinds/business/t3code';
import { unfinishedDependencies } from './dependencies';
import { milestoneModels } from './milestone-models';
import { withModels } from './models';
import { lockedOffer, type QueueScope, queueHours } from './queued';
import {
  AT_WORK,
  afterLanding,
  FAILED_STEP_PAUSES,
  projectOfPlan,
  resetFailedMilestone,
  restarted,
  sendRequestId,
} from './record';
import { resumeWork } from './repo-lock';
import { roadmapApproved, syncPlan } from './roadmap';
import { timedMilestones } from './save';

export const NOT_YOURS = 'Only the person this project is for approves its steps.';
export const NOTHING_WAITS = 'Nothing in this project waits for your go-ahead here.';
export const ROADMAP_CHANGED = 'The roadmap changed since it was offered: look at it again first.';

/** The words a project's lead is sent when its work is withdrawn. */
export const STOP_AT_SAFE_POINT =
  'Stop at the next safe point: commit what you have on your branch, push it, and say where you stopped. Don’t land anything.';

function theirs(ctx: ApplyContext, project: ProjectRow): void {
  if (ctx.actor.kind !== 'person' || ctx.actor.id !== project.personId) throw forbidden(NOT_YOURS);
}

/** The project of a plan the person acts on, locked; null for any other plan. */
export async function projectForPlan(ctx: ApplyContext, plan: PlanRow): Promise<ProjectRow | null> {
  return projectOfPlan(ctx.tx, plan.id, true);
}

/**
 * What an approval of the roadmap as it now stands does to the record: the project runs, a milestone Cancel stopped
 * starts again where it was, one whose lead wasn't told to land yet goes through the gate again (the roadmap's councils
 * and sensitive list as they are now), and the milestones not started yet take who builds and reviews them from Settings
 * and the project. With `resume`, a failed-step pause is lifted and the failed milestone starts over. Used for the
 * person's Go ahead and for a change of Whombat's own that keeps what they approved.
 */
export async function approveRoadmap(
  ctx: ApplyContext,
  project: ProjectRow,
  approval: NonNullable<ProjectRow['approval']>,
  resume: boolean,
): Promise<
  Pick<typeof projects.$inferInsert, 'approval' | 'state' | 'pausedWhy' | 'pausedFrom' | 'pausedAt'> & {
    milestones: ProjectMilestone[];
  }
> {
  if ((await unfinishedDependencies(ctx.tx, project)).length)
    throw conflict(
      tServer(await burrowLocale(ctx.services, ctx.burrow.id), 'codeProjects.dependencies.blocked'),
    );
  return buildApprovedRoadmap(ctx, project, approval, resume);
}

async function buildApprovedRoadmap(
  ctx: ApplyContext,
  project: ProjectRow,
  approval: NonNullable<ProjectRow['approval']>,
  resume: boolean,
): Promise<
  Pick<typeof projects.$inferInsert, 'approval' | 'state' | 'pausedWhy' | 'pausedFrom' | 'pausedAt'> & {
    milestones: ProjectMilestone[];
  }
> {
  const set: Pick<
    typeof projects.$inferInsert,
    'approval' | 'state' | 'pausedWhy' | 'pausedFrom' | 'pausedAt'
  > = {
    approval,
  };
  const resumeFailed =
    resume &&
    project.state === 'paused' &&
    !!project.pausedWhy &&
    FAILED_STEP_PAUSES.has(project.pausedWhy) &&
    (project.milestones.some((m) => m.state === 'failed') ||
      !project.milestones.some((m) => AT_WORK.includes(m.state)));
  if (project.state === 'roadmap' || resumeFailed) {
    set.state = 'running';
    if (resumeFailed) {
      set.pausedWhy = null;
      set.pausedFrom = null;
      set.pausedAt = null;
    }
  }
  // Approved while paused: it goes on running once the person lets it, not back to waiting for this Go ahead.
  if (
    project.state === 'paused' &&
    !resumeFailed &&
    (project.pausedFrom === 'roadmap' || project.pausedFrom === 'interview')
  )
    set.pausedFrom = 'running';
  const setup = softwareOn(ctx.burrow) ? softwareSetupOf(ctx.burrow) : null;
  const prepared = resumeFailed
    ? project.milestones.map((m) => (m.state === 'failed' ? resetFailedMilestone(m) : m))
    : project.milestones;
  let milestones = afterLanding(
    project,
    withModels(prepared, await milestoneModels(ctx.tx, project, setup)).map((m) =>
      m.state === 'stopped'
        ? restarted(m)
        : m.state === 'landing' && m.handoffs.landTold !== m.approvedCommit
          ? { ...m, state: 'gate' as const, approvedCommit: null }
          : m,
    ),
    ctx.at,
  );
  if (resumeFailed) milestones = await resumeWork(ctx.tx, ctx, project, milestones);
  return { ...set, milestones: timedMilestones(ctx, project, milestones) };
}

/**
 * Go ahead on a project's waiting step: the roadmap's approval (as drafted, by its fingerprint), or a design, contract
 * or sensitive ask left on a record from before those went on by themselves. Stored in the
 * project; the step goes back to what the record says.
 */
export async function projectGoAhead(
  ctx: ApplyContext,
  plan: PlanRow,
  project: ProjectRow,
  stepId: string,
): Promise<{ kind: NonNullable<ProjectRow['ask']>['kind'] }> {
  theirs(ctx, project);
  return applyGoAhead(ctx, plan, project, stepId);
}

/** The watcher signs its own write. Only the exact roadmap the owner put in the queue can take this path. */
export async function startQueuedRoadmap(
  ctx: ApplyContext,
  scope: QueueScope,
  projectId: string,
  approval: NonNullable<CodeProjectManagement['items'][number]['approval']>,
  queue: ProjectQueue,
): Promise<boolean> {
  if (
    ctx.actor.kind !== 'agent' ||
    ctx.actor.id !== scope.agentId ||
    ctx.burrow.id !== scope.burrowId ||
    approval.personId !== scope.personId
  )
    return false;
  const offer = await lockedOffer(ctx.tx, scope, projectId, approval.planId, approval.stepId);
  if (!offer || offer.fingerprint !== approval.fingerprint) return false;
  if ((await unfinishedDependencies(ctx.tx, offer.project)).length) return false;
  // Waiting for locks or starting the previous item can cross the end of tonight's window.
  if (!queueHours(queue, ctx.services.clock(), ctx.burrow.timeZone)) return false;
  await applyGoAhead(ctx, offer.plan, offer.project, approval.stepId, true);
  return true;
}

async function applyGoAhead(
  ctx: ApplyContext,
  plan: PlanRow,
  project: ProjectRow,
  stepId: string,
  dependenciesChecked = false,
): Promise<{ kind: NonNullable<ProjectRow['ask']>['kind'] }> {
  const ask = project.ask;
  if (!ask || ask.stepId !== stepId) throw conflict(NOTHING_WAITS);
  const set: Partial<typeof projects.$inferInsert> = { ask: null, updatedAt: ctx.now };
  let milestones = project.milestones;
  if (ask.kind === 'roadmap') {
    if (!project.fingerprint || ask.fingerprint !== project.fingerprint) throw conflict(ROADMAP_CHANGED);
    const roadmapApproval = { fingerprint: project.fingerprint, at: ctx.at, by: project.personId };
    const approved = dependenciesChecked
      ? await buildApprovedRoadmap(ctx, project, roadmapApproval, true)
      : await approveRoadmap(ctx, project, roadmapApproval, true);
    Object.assign(set, approved);
    milestones = approved.milestones;
    await clearQueueApproval(ctx, project.conversationId, project.id);
  } else {
    // A milestone's design, contract or sensitive change from before, approved as the commit it was offered at.
    milestones = milestones.map((m) =>
      m.stepId === stepId
        ? { ...m, handoffs: { ...m.handoffs, [`${ask.kind}Approved`]: ask.commit ?? true } }
        : m,
    );
    set.milestones = milestones;
  }
  await ctx.tx.update(projects).set(set).where(eq(projects.id, project.id));
  await syncPlan(ctx, plan, {
    state: set.state ?? project.state,
    pausedWhy: set.pausedWhy !== undefined ? set.pausedWhy : project.pausedWhy,
    milestones,
    ask: null,
  });
  // The first builder starts in the pass right after this, not at the next tick.
  nextPassNow(ctx);
  return { kind: ask.kind };
}

/** Once the person's word is committed, the watcher runs a pass at once so the project acts on it. */
function nextPassNow(ctx: ApplyContext): void {
  const services = ctx.services;
  ctx.after(async () => kickPass(services));
}

/**
 * Cancel on a project's step: the person withdraws the roadmap's approval. Launches not started yet are cancelled,
 * a lead at work is told to stop at its next safe point (after the commit), and the roadmap waits for a new Go ahead.
 */
export async function projectWithdraw(ctx: ApplyContext, plan: PlanRow, project: ProjectRow): Promise<void> {
  theirs(ctx, project);
  await clearQueueApproval(ctx, project.conversationId, project.id);
  if (!roadmapApproved(project) && project.state !== 'running') return;
  const live = await ctx.tx
    .select()
    .from(projectLaunches)
    .where(
      and(eq(projectLaunches.projectId, project.id), inArray(projectLaunches.state, ['sent', 'started'])),
    )
    .for('update');
  if (live.length)
    await ctx.tx
      .update(projectLaunches)
      .set({ state: 'ended', endedAt: ctx.now })
      .where(
        inArray(
          projectLaunches.requestId,
          live.map((l) => l.requestId),
        ),
      );
  const stopped = new Set(live.filter((l) => l.state === 'started').map((l) => l.milestoneId));
  // A milestone at work stops; one the gate let land is stopped too: its lead is told not to land.
  const milestones = timedMilestones(
    ctx,
    project,
    project.milestones.map((m) =>
      ['running', 'gate', 'landing'].includes(m.state) || stopped.has(m.stepId)
        ? { ...m, state: 'stopped' as const }
        : m,
    ),
  );
  const first = milestones.find((m) => !['done', 'in_beta', 'landed'].includes(m.state));
  const ask =
    first && project.fingerprint
      ? {
          kind: 'roadmap' as const,
          stepId: first.stepId,
          fingerprint: project.fingerprint,
          commit: null,
          at: ctx.at,
        }
      : null;
  const nextState = project.state === 'paused' ? 'paused' : 'roadmap';
  await ctx.tx
    .update(projects)
    .set({
      approval: null,
      ask,
      milestones,
      state: nextState,
      ...(project.state === 'paused' ? { pausedFrom: 'roadmap' } : {}),
      updatedAt: ctx.now,
    })
    .where(eq(projects.id, project.id));
  await syncPlan(ctx, plan, { state: nextState, pausedWhy: project.pausedWhy, milestones, ask });
  nextPassNow(ctx);
  const started = live.filter((l) => l.state === 'started' && l.threadId);
  if (started.length) {
    const services = ctx.services;
    ctx.background('project: stop withdrawn threads', () => stopThreads(services, project, started));
  }
}

/** Tells each thread to stop at its next safe point; one T3 Code can't reach now is interrupted later by hand. */
export async function stopThreads(
  services: Services,
  project: Pick<ProjectRow, 'id' | 'connectionId'>,
  launches: readonly Pick<ProjectLaunchRow, 'threadId' | 'requestId'>[],
): Promise<void> {
  if (!project.connectionId) return;
  const [connection] = await services.db
    .select()
    .from(catalogConnections)
    .where(eq(catalogConnections.id, project.connectionId));
  if (!connection) return;
  for (const l of launches) {
    if (!l.threadId) continue;
    await callT3(
      services,
      connection as CatalogConnectionRow,
      't3_thread_send',
      {
        threadId: l.threadId,
        message: STOP_AT_SAFE_POINT,
        clientRequestId: sendRequestId(l.requestId, 'stop'),
      },
      'things.action',
    ).catch((err: unknown) =>
      services.log.warn(
        { projectId: project.id, requestId: l.requestId, err: err instanceof Error ? err.name : 'error' },
        'project: a thread could not be told to stop',
      ),
    );
  }
}

/**
 * Interrupts each thread's running turn at once (`stop: true`) without starting a new turn on one that is already
 * idle. Used for threads a project replaced or ended, so an orphaned run that wakes up cannot keep working beside it.
 */
export async function interruptThreads(
  services: Services,
  project: Pick<ProjectRow, 'id' | 'connectionId'>,
  launches: readonly { threadId: string | null; requestId?: string | null }[],
  reason: string,
  given?: CatalogConnectionRow | null,
): Promise<void> {
  let connection = given ?? null;
  if (!connection) {
    if (!project.connectionId) return;
    const [row] = await services.db
      .select()
      .from(catalogConnections)
      .where(eq(catalogConnections.id, project.connectionId));
    connection = (row as CatalogConnectionRow | undefined) ?? null;
  }
  if (!connection) return;
  const seen = new Set<string>();
  for (const l of launches) {
    if (!l.threadId || seen.has(l.threadId)) continue;
    seen.add(l.threadId);
    await callT3(
      services,
      connection,
      't3_thread_interrupt',
      { threadId: l.threadId, stop: true, reason },
      'things.action',
    ).catch((err: unknown) =>
      services.log.warn(
        { projectId: project.id, requestId: l.requestId, err: err instanceof Error ? err.name : 'error' },
        'project: an ended thread could not be interrupted',
      ),
    );
  }
}
