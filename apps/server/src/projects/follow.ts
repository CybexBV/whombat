/**
 * Following a project's milestones after they landed (docs/decisions/projects.md): whether this box runs the landed
 * commit (Beta). Landing itself is told by the lead and checked (`projects/gate.ts`). Unlike an ordinary job's finish
 * line, nothing here gives up after a day or a week: a project's milestone is followed until the project ends. While a
 * step of Whombat's own repository has landed and waits for Beta, the box asks its own manager every few minutes to
 * look for the release that has it, for the first while after the landing; the hourly look does the rest.
 */

import type { ProjectMilestone, ProjectRow } from '../db/schema/index';
import { githubScope } from '../managed/providers/github-adapter';
import { askOwnUpdateCheck, ownUpdateCheckOn } from '../managed/update-check';
import type { Services } from '../services';
import { buildFacts, isOwnRepository } from '../t3code/finish';
import { milestoneFollowed } from './commands';
import { projectCommit } from './launch';
import { milestoneRepo } from './record';

/** A milestone is looked at on GitHub at most this often. */
export const MILESTONE_CHECK_EVERY_MS = 3 * 60_000;

/** While a landed step waits for Beta, the box asks its manager to look for its update at most this often. */
export const UPDATE_ASK_EVERY_MS = 3 * 60_000;

/**
 * For this long after a step landed: a release normally reaches Beta well within it, and after it the box's own hourly
 * look finds it.
 */
export const UPDATE_ASK_FOR_MS = 90 * 60_000;

/**
 * Whether a milestone waits for this box to run it in a release of Whombat's own repository: landed there, not found in
 * the box's build yet and not done without it (another repository's, or a box on Production). Pure.
 */
export const waitsForBeta = (
  project: Pick<ProjectRow, 'repo' | 'state'>,
  m: Pick<ProjectMilestone, 'state' | 'landedCommit' | 'landedAt' | 'runtime' | 'repo'>,
): boolean =>
  project.state !== 'paused' &&
  m.state === 'landed' &&
  !!m.landedCommit &&
  !!m.landedAt &&
  m.runtime !== false &&
  isOwnRepository(milestoneRepo(project, m));

/**
 * Whether the box asks its manager now to look for its update: a step landed within `UPDATE_ASK_FOR_MS` still waits
 * for Beta, and the last ask was at least `UPDATE_ASK_EVERY_MS` ago (or there was none). Pure.
 */
export function updateAskDue(landedAts: readonly string[], lastAsk: number | null, now: number): boolean {
  const fresh = landedAts.some((at) => {
    const since = now - Date.parse(at);
    return Number.isFinite(since) && since >= 0 && since < UPDATE_ASK_FOR_MS;
  });
  return fresh && (lastAsk === null || now - lastAsk >= UPDATE_ASK_EVERY_MS);
}

/** When this server last asked its manager to look for an update for a landed step. */
const lastAsks = new WeakMap<Services, number>();

const contains = (status: string) => status === 'ahead' || status === 'identical';

/** Whether a landed milestone still waits for this box to run it. Pure. */
export function milestoneToFollow(m: ProjectMilestone, now: Date): boolean {
  const waits = m.state === 'landed' && m.landedCommit !== null && m.runtime !== false;
  if (!waits) return false;
  return !m.checkedAt || now.getTime() - Date.parse(m.checkedAt) >= MILESTONE_CHECK_EVERY_MS;
}

/** One milestone: in this box's build yet. Whether it is done with waiting for the box (in it, or done without it). */
async function followOne(services: Services, project: ProjectRow, m: ProjectMilestone): Promise<boolean> {
  const adapter = services.github.adapter;
  const repo = milestoneRepo(project, m);
  if (!adapter || !repo) return false;
  const { buildSha, channel } = buildFacts(services);
  return githubScope.run({ burrowId: project.burrowId }, async () => {
    if (m.state !== 'landed' || !m.landedCommit) return false;
    // Only Whombat's own repository is built into this box, and only a box on Beta takes it before Production: another
    // repository's step, or any step on a Production box, is finished once it landed (it reaches Production with a
    // release made later, which the project doesn't wait for).
    if (!isOwnRepository(repo) || (await channel()) === 'production') {
      await services.pipeline.commit(
        milestoneFollowed,
        { projectId: project.id, stepId: m.stepId, runtime: false },
        projectCommit(project),
      );
      return true;
    }
    const inBuild =
      buildSha !== null &&
      (buildSha.toLowerCase() === m.landedCommit.toLowerCase() ||
        contains(await adapter.compareStatus(repo, m.landedCommit, buildSha)));
    await services.pipeline.commit(
      milestoneFollowed,
      {
        projectId: project.id,
        stepId: m.stepId,
        ...(inBuild ? { inBetaAt: services.clock().toISOString() } : {}),
      },
      projectCommit(project),
    );
    return inBuild;
  });
}

/**
 * Asks this box's manager to look for its update now, when a step that landed lately still waits for it and the last
 * ask was a few minutes ago: the same look as the owner's “Check for updates”, so the step needn't wait for the hourly
 * one. The manager decides whether and when it installs what it finds. Never on a box without a real manager.
 */
async function askForBeta(
  services: Services,
  waiting: readonly { project: ProjectRow; m: ProjectMilestone }[],
) {
  if (!waiting.length || !ownUpdateCheckOn(services)) return;
  const now = services.clock().getTime();
  const landedAts = waiting.flatMap(({ m }) => (m.landedAt ? [m.landedAt] : []));
  if (!updateAskDue(landedAts, lastAsks.get(services) ?? null, now)) return;
  lastAsks.set(services, now);
  const res = await askOwnUpdateCheck(services);
  if (res)
    services.log.info(
      {
        steps: waiting.map(({ project, m }) => `${project.id}/${m.stepId}`).slice(0, 5),
        result: res.result,
        decision: res.decision ?? null,
      },
      'project: asked the manager to look for the update with a landed step',
    );
}

/** Each watcher pass: every landed milestone of the projects given that waits to reach this box. */
export async function followMilestones(services: Services, open: readonly ProjectRow[]): Promise<void> {
  const now = services.clock();
  const waiting: { project: ProjectRow; m: ProjectMilestone }[] = [];
  for (const project of open) {
    // Paused, a project follows nothing either: it goes on where it was once the person lets it.
    if (project.state === 'paused') continue;
    for (const m of project.milestones) {
      let done = false;
      if (milestoneToFollow(m, now))
        done = await followOne(services, project, m).catch((err: unknown) => {
          services.log.warn(
            { projectId: project.id, stepId: m.stepId, err: err instanceof Error ? err.name : 'error' },
            'project: a milestone could not be followed',
          );
          return false;
        });
      if (!done && waitsForBeta(project, m)) waiting.push({ project, m });
    }
  }
  await askForBeta(services, waiting);
}
