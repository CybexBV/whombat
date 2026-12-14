/**
 * Following a project's milestones after they landed (docs/decisions/projects.md): whether this box runs the landed
 * commit (Beta). Landing itself is told by the lead and checked (`projects/gate.ts`). Unlike an ordinary job's finish
 * line, nothing here gives up after a day or a week: a project's milestone is followed until the project ends.
 */

import type { ProjectMilestone, ProjectRow } from '../db/schema/index';
import { githubScope } from '../managed/providers/github-adapter';
import type { Services } from '../services';
import { buildFacts, isOwnRepository } from '../t3code/finish';
import { milestoneFollowed } from './commands';
import { projectCommit } from './launch';
import { milestoneRepo } from './record';

/** A milestone is looked at on GitHub at most this often. */
export const MILESTONE_CHECK_EVERY_MS = 3 * 60_000;

const contains = (status: string) => status === 'ahead' || status === 'identical';

/** Whether a landed milestone still waits for this box to run it. Pure. */
export function milestoneToFollow(m: ProjectMilestone, now: Date): boolean {
  const waits = m.state === 'landed' && m.landedCommit !== null && m.runtime !== false;
  if (!waits) return false;
  return !m.checkedAt || now.getTime() - Date.parse(m.checkedAt) >= MILESTONE_CHECK_EVERY_MS;
}

/** One milestone: in this box's build yet. */
async function followOne(services: Services, project: ProjectRow, m: ProjectMilestone): Promise<void> {
  const adapter = services.github.adapter;
  const repo = milestoneRepo(project, m);
  if (!adapter || !repo) return;
  const { buildSha, channel } = buildFacts(services);
  await githubScope.run({ burrowId: project.burrowId }, async () => {
    if (m.state === 'landed' && m.landedCommit) {
      // Only Whombat's own repository is built into this box, and only a box on Beta takes it before Production: another
      // repository's step, or any step on a Production box, is finished once it landed (it reaches Production with a
      // release made later, which the project doesn't wait for).
      if (!isOwnRepository(repo) || (await channel()) === 'production') {
        await services.pipeline.commit(
          milestoneFollowed,
          { projectId: project.id, stepId: m.stepId, runtime: false },
          projectCommit(project),
        );
        return;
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
    }
  });
}

/** Each watcher pass: every landed milestone of the projects given that waits to reach this box. */
export async function followMilestones(services: Services, open: readonly ProjectRow[]): Promise<void> {
  const now = services.clock();
  for (const project of open) {
    // Paused, a project follows nothing either: it goes on where it was once the person lets it.
    if (project.state === 'paused') continue;
    for (const m of project.milestones) {
      if (!milestoneToFollow(m, now)) continue;
      await followOne(services, project, m).catch((err: unknown) =>
        services.log.warn(
          { projectId: project.id, stepId: m.stepId, err: err instanceof Error ? err.name : 'error' },
          'project: a milestone could not be followed',
        ),
      );
    }
  }
}
