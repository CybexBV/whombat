/**
 * A project's part of each T3 Code watcher pass (docs/decisions/projects.md): launches without an answer are looked at
 * again, running projects move on, landed milestones are followed to Beta, pictures no word of the agent carried are
 * posted, and threads the project is done with are settled in T3 Code. Only on a Whombat with software development
 * switched on: off, nothing of a project runs.
 */
import { projectsOn } from '@whombat/core';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { projectMorningPass } from '../code-projects/morning';
import { projectQueuesPass } from '../code-projects/queue';
import { burrows, dispatches, type ProjectRow, plans, projectShots, projects } from '../db/schema/index';
import type { Services } from '../services';
import { publishProjectCards } from './card';
import { driveProjects } from './drive';
import { followMilestones } from './follow';
import { projectCommit, reconcileLaunches } from './launch';
import { LANDED, openProjects } from './record';
import { syncProjectPlan } from './save';
import { settleEndedThreads } from './settle';
import { projectPicturesPosted } from './shots';
import { resumeCheckPauses } from './stages';

/** How long pictures of a landed step wait for an agent's word before Whombat posts them itself. */
const UNTOLD_MS = 15 * 60_000;

const TURN_ENDED: readonly string[] = ['done', 'failed', 'cancelled'];

/**
 * Pictures no word of the agent carried: once the turn they were offered to ended, or, offered to none (the day's
 * wakes were used up), a while after their step landed, Whombat posts them itself in the project's thread.
 */
export async function postLeftPictures(services: Services, on: ReadonlySet<string>): Promise<void> {
  const rows = await services.db
    .select({
      projectId: projectShots.projectId,
      stepId: projectShots.milestoneId,
      offeredTo: projectShots.offeredTo,
      updatedAt: projectShots.updatedAt,
      turn: dispatches.state,
      burrowId: projects.burrowId,
      agentId: projects.agentId,
      state: projects.state,
      milestones: projects.milestones,
    })
    .from(projectShots)
    .innerJoin(projects, eq(projects.id, projectShots.projectId))
    .leftJoin(dispatches, eq(dispatches.id, projectShots.offeredTo))
    .where(
      and(isNull(projectShots.toldAt), isNull(projects.endedAt), inArray(projectShots.burrowId, [...on])),
    );
  const now = services.clock().getTime();
  const due = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    const ended = r.offeredTo ? !r.turn || TURN_ENDED.includes(r.turn) : false;
    const m = r.milestones.find((x) => x.stepId === r.stepId);
    const landed = !!m && LANDED.includes(m.state);
    const waited =
      !r.offeredTo && (landed || r.state === 'finished') && now - r.updatedAt.getTime() >= UNTOLD_MS;
    if (ended || waited) due.set(`${r.projectId}:${r.stepId}`, r);
  }
  for (const r of due.values())
    await services.pipeline
      .commit(projectPicturesPosted, { projectId: r.projectId, stepId: r.stepId }, projectCommit(r))
      .catch((err: unknown) =>
        services.log.warn({ err: err instanceof Error ? err.name : 'error' }, 'project: pictures not posted'),
      );
}

/** Re-syncs any paused project whose plan card still has an active step left over from an earlier release. */
async function syncPausedPlans(services: Services, open: readonly ProjectRow[]): Promise<void> {
  const paused = open.filter((p) => p.state === 'paused' && p.planId);
  if (!paused.length) return;
  const rows = await services.db
    .select({ id: plans.id, steps: plans.steps })
    .from(plans)
    .where(
      inArray(
        plans.id,
        paused.map((p) => p.planId as string),
      ),
    );
  const stale = new Set(rows.filter((r) => r.steps.some((s) => s.state === 'active')).map((r) => r.id));
  for (const project of paused) {
    if (!project.planId || !stale.has(project.planId)) continue;
    await services.pipeline
      .commit(syncProjectPlan, { projectId: project.id }, projectCommit(project))
      .catch((err: unknown) =>
        services.log.warn(
          { projectId: project.id, err: err instanceof Error ? err.name : 'error' },
          'project: plan not synced',
        ),
      );
  }
}

/** Each project's live card, sent again where it changed; one that can't be sent waits for the next pass. */
const sendCards = (services: Services, on: ReadonlySet<string>) =>
  publishProjectCards(services, on).catch((err: unknown) =>
    services.log.warn({ err: err instanceof Error ? err.name : 'error' }, 'project: cards not sent'),
  );

export async function projectsPass(services: Services): Promise<void> {
  const on = new Set(
    (await services.db.select({ id: burrows.id, software: burrows.software }).from(burrows))
      .filter((b) => projectsOn(b))
      .map((b) => b.id),
  );
  if (!on.size) {
    // Cards shown before projects were switched off go.
    await sendCards(services, on);
    return;
  }
  await reconcileLaunches(services, on);
  await projectQueuesPass(services, on);
  const open = (await openProjects(services.db)).filter((p) => on.has(p.burrowId));
  await syncPausedPlans(services, open);
  const resumed = await resumeCheckPauses(services, open);
  const current = resumed ? (await openProjects(services.db)).filter((p) => on.has(p.burrowId)) : open;
  await driveProjects(services, current);
  await followMilestones(services, current);
  await postLeftPictures(services, on);
  await settleEndedThreads(services, on);
  await projectMorningPass(services, on).catch((err: unknown) =>
    services.log.warn({ err: err instanceof Error ? err.name : 'error' }, 'project: morning briefing failed'),
  );
  // Last, so each project's live card says what this pass did.
  await sendCards(services, on);
}
