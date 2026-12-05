/**
 * Following a project's milestones after Whombat let them land (docs/decisions/projects.md): whether the approved
 * commit is on the repository's default branch, and then whether this box runs it (Beta). Unlike an ordinary job's
 * finish line, nothing here gives up after a day or a week: a project's milestone is followed until the project ends.
 */

import type { ProjectMilestone, ProjectRow } from '../db/schema/index';
import { githubScope } from '../managed/providers/github-adapter';
import type { Services } from '../services';
import { buildFacts, isOwnRepository } from '../t3code/finish';
import { milestoneFollowed } from './commands';
import { projectCommit } from './launch';
import { openProjects } from './record';

/** A milestone is looked at on GitHub at most this often. */
export const MILESTONE_CHECK_EVERY_MS = 3 * 60_000;

const contains = (status: string) => status === 'ahead' || status === 'identical';

/** Whether a milestone still waits for something Whombat checks itself (landing, then Beta). Pure. */
export function milestoneToFollow(m: ProjectMilestone, now: Date): boolean {
  const waits =
    (m.state === 'landing' && m.approvedCommit !== null) ||
    (m.state === 'landed' && m.landedCommit !== null && m.runtime !== false);
  if (!waits) return false;
  return !m.checkedAt || now.getTime() - Date.parse(m.checkedAt) >= MILESTONE_CHECK_EVERY_MS;
}

/** One milestone: on the default branch yet, and in this box's build yet. */
async function followOne(services: Services, project: ProjectRow, m: ProjectMilestone): Promise<void> {
  const adapter = services.github.adapter;
  const repo = project.repo;
  if (!adapter || !repo) return;
  const { buildSha, channel } = buildFacts(services);
  await githubScope.run({ burrowId: project.burrowId }, async () => {
    if (m.state === 'landing' && m.approvedCommit) {
      // The default branch's newest commit, compared with the approved one.
      const [head] = await adapter.listCommits(repo, { limit: 1 });
      const onMain = !!head && contains(await adapter.compareStatus(repo, m.approvedCommit, head.sha));
      await services.pipeline.commit(
        milestoneFollowed,
        {
          projectId: project.id,
          stepId: m.stepId,
          ...(onMain ? { landedCommit: m.approvedCommit, landedAt: services.clock().toISOString() } : {}),
        },
        projectCommit(project),
      );
      return;
    }
    if (m.state === 'landed' && m.landedCommit) {
      // Only Whombat's own repository is built into this box, and only a box on Beta takes it before Production.
      if (!isOwnRepository(repo) || (await channel()) === 'production') return;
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

/** Each watcher pass: every milestone of every open project that waits to land or to reach this box. */
export async function followMilestones(services: Services): Promise<void> {
  const now = services.clock();
  for (const project of await openProjects(services.db)) {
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
