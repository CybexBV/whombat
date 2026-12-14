/**
 * Saving a project's record from inside a command (docs/decisions/projects.md): its milestones shown on its plan, a
 * pause told in its thread, and the launches of a milestone or a stage ended. Shared by the project's commands.
 */
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { type ApplyContext, defineCommand } from '../commit/types';
import type { Tx } from '../db/client';
import {
  type ProjectMilestone,
  type ProjectRow,
  type ProjectStage,
  projectLaunches,
  projects,
} from '../db/schema/index';
import { lockPlanRow } from '../domain/plans';
import { forbidden, notFound } from '../lib/errors';
import {
  afterLanding,
  forgetLandingWait,
  MAX_RESTARTS,
  milestoneOf,
  PROJECT_ENDED,
  resetFailedMilestone,
  restartsOf,
  SELF_RESTARTS,
} from './record';
import { syncPlan } from './roadmap';
import { PAUSE_NOTICE, tellProject } from './tell';
import { logPhaseEnds, timeSteps } from './timing';

export const isEnded = (p: Pick<ProjectRow, 'state'>) =>
  (PROJECT_ENDED as readonly string[]).includes(p.state);

/** Only Whombat (the agent's signature) runs a project's own bookkeeping. */
export function asWhombat(ctx: ApplyContext): void {
  if (ctx.actor.kind !== 'agent') throw forbidden('Only Whombat runs a project.');
}

export async function lockProject(tx: Tx, ctx: ApplyContext, id: string): Promise<ProjectRow> {
  const [row] = await tx
    .select()
    .from(projects)
    .where(and(eq(projects.id, id), eq(projects.burrowId, ctx.burrow.id)))
    .for('update');
  if (!row) throw notFound('Project');
  return row;
}

/**
 * Pauses a project (kept as it is, nothing starts); a second pause keeps the first reason. The person is told why in
 * the project's thread, unless they paused it themselves.
 */
export async function pause(
  tx: Tx,
  ctx: ApplyContext,
  project: ProjectRow,
  why: string,
  stepId?: string | null,
  vars?: Record<string, string>,
): Promise<boolean> {
  if (project.state === 'paused' || isEnded(project)) return false;
  if (await restartInstead(tx, ctx, project, why, stepId)) return false;
  // Going on after an unexpected landing acknowledges only the step the person looked at.
  const milestones = project.milestones.map((m) =>
    stepId === m.stepId || m.handoffs.pausedHere
      ? { ...m, handoffs: { ...m.handoffs, pausedHere: stepId === m.stepId || null } }
      : m,
  );
  const paused = {
    state: 'paused',
    pausedWhy: why,
    pausedFrom: project.state,
    pausedAt: ctx.now,
    milestones,
  } as const;
  const next: ProjectRow = { ...project, ...paused, updatedAt: ctx.now };
  await tx
    .update(projects)
    .set({ ...paused, updatedAt: ctx.now })
    .where(eq(projects.id, project.id));
  const plan = project.planId ? await lockPlanRow(tx, ctx.burrow.id, project.planId) : null;
  if (plan) await syncPlan(ctx, plan, next);
  const notice = PAUSE_NOTICE[why];
  if (notice && ctx.actor.kind === 'agent') await tellProject(ctx, project, notice, stepId, vars);
  return true;
}

/**
 * A step a brake stopped for a technical reason (its review rounds, hard tries or stalls ran out) starts again by
 * itself instead of waiting for the person: it is queued as the person's go-on would, keeping the last pushed commit
 * and what the last round found, so a fresh builder carries on from there. The agent is woken to say so (and may log a
 * direction for the builder); the person is asked only once the restarts ran out. Returns whether it restarted.
 */
async function restartInstead(
  tx: Tx,
  ctx: ApplyContext,
  project: ProjectRow,
  why: string,
  stepId: string | null | undefined,
): Promise<boolean> {
  if (project.state !== 'running' || !SELF_RESTARTS.has(why) || !stepId) return false;
  const m = milestoneOf(project, stepId);
  if (m?.state !== 'failed') return false;
  const n = restartsOf(m);
  if (n >= MAX_RESTARTS) return false;
  const reset = resetFailedMilestone(m);
  await saveOne(tx, ctx, project, {
    ...reset,
    handoffs: { ...reset.handoffs, restarts: n + 1, restartWhy: why, restartAt: ctx.at },
  });
  return true;
}

/** Brings a paused project's plan card in step with its paused state when an earlier pause left an active step behind. */
export const syncProjectPlan = defineCommand({
  name: 'project.sync_plan',
  schema: z.object({ projectId: z.string().min(1).max(80) }),
  async apply(tx, ctx, input): Promise<{ synced: boolean }> {
    asWhombat(ctx);
    const project = await lockProject(tx, ctx, input.projectId);
    if (project.state !== 'paused' || !project.planId) return { synced: false };
    const plan = await lockPlanRow(tx, ctx.burrow.id, project.planId);
    if (!plan?.steps.some((s) => s.state === 'active')) return { synced: false };
    await syncPlan(ctx, plan, project);
    return { synced: true };
  },
});

/**
 * The milestones about to be saved, timed: the start of each phase entered kept on its milestone, and each phase that
 * ended logged with how long it took once the save is committed. Each save passes here, and so do the writes that move
 * steps without `saveMilestones` (a resume, a Cancel, a Go ahead).
 */
export function timedMilestones(
  ctx: ApplyContext,
  project: Pick<ProjectRow, 'id' | 'milestones'>,
  given: ProjectMilestone[],
): ProjectMilestone[] {
  const timed = timeSteps(project.milestones, given, ctx.at);
  if (timed.ended.length) {
    const log = ctx.services.log;
    ctx.after(async () => logPhaseEnds(log, project.id, timed.ended));
  }
  return timed.milestones;
}

/** Saves a project's milestones (and more) and shows them on its plan. */
export async function saveMilestones(
  tx: Tx,
  ctx: ApplyContext,
  project: ProjectRow,
  given: ProjectMilestone[],
  more: Partial<typeof projects.$inferInsert> = {},
): Promise<ProjectRow> {
  // A milestone that changed had a job event now: what a stall is measured from.
  const before = new Map(project.milestones.map((m) => [m.stepId, JSON.stringify(m)]));
  const milestones = timedMilestones(
    ctx,
    project,
    afterLanding(
      project,
      given
        .map(forgetLandingWait)
        .map((m) =>
          before.get(m.stepId) === JSON.stringify(m)
            ? m
            : { ...m, handoffs: { ...m.handoffs, eventAt: ctx.at } },
        ),
      ctx.at,
    ),
  );
  const next = { ...project, ...more, milestones } as ProjectRow;
  await tx
    .update(projects)
    .set({ ...more, milestones, updatedAt: ctx.now })
    .where(eq(projects.id, project.id));
  const plan = project.planId ? await lockPlanRow(tx, ctx.burrow.id, project.planId) : null;
  if (plan) await syncPlan(ctx, plan, next);
  return next;
}

/** A milestone with one change, saved; returns the project as saved. */
export async function saveOne(
  tx: Tx,
  ctx: ApplyContext,
  project: ProjectRow,
  next: ProjectMilestone,
  more = {},
) {
  return saveMilestones(
    tx,
    ctx,
    project,
    project.milestones.map((x) => (x.stepId === next.stepId ? next : x)),
    more,
  );
}

/** Ends the lead launches of a milestone still sent or started: its thread is done with. */
export async function endLeads(tx: Tx, ctx: ApplyContext, projectId: string, stepId: string): Promise<void> {
  await tx
    .update(projectLaunches)
    .set({ state: 'ended', endedAt: ctx.now })
    .where(
      and(
        eq(projectLaunches.projectId, projectId),
        eq(projectLaunches.milestoneId, stepId),
        eq(projectLaunches.kind, 'lead'),
        inArray(projectLaunches.state, ['sent', 'started']),
      ),
    );
}

/** Ends a stage's review launches still started: their verdict is in. */
export async function endReviews(
  tx: Tx,
  ctx: ApplyContext,
  projectId: string,
  stepId: string,
  stage: ProjectStage,
) {
  await tx
    .update(projectLaunches)
    .set({ state: 'ended', endedAt: ctx.now })
    .where(
      and(
        eq(projectLaunches.projectId, projectId),
        eq(projectLaunches.milestoneId, stepId),
        eq(projectLaunches.stage, stage),
        eq(projectLaunches.kind, 'review'),
        inArray(projectLaunches.state, ['sent', 'started']),
      ),
    );
}
