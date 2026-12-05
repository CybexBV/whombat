/**
 * A project's part of each T3 Code watcher pass (docs/decisions/projects.md): launches without an answer are looked at
 * again, running projects move on, and landed milestones are followed to Beta. Only on a Whombat with projects
 * switched on: off, nothing of a project runs.
 */
import { projectsOn } from '@whombat/core';
import { burrows } from '../db/schema/index';
import type { Services } from '../services';
import { driveProjects } from './drive';
import { followMilestones } from './follow';
import { reconcileLaunches } from './launch';
import { openProjects } from './record';

export async function projectsPass(services: Services): Promise<void> {
  const on = new Set(
    (await services.db.select({ id: burrows.id, projects: burrows.projects }).from(burrows))
      .filter((b) => projectsOn(b))
      .map((b) => b.id),
  );
  if (!on.size) return;
  await reconcileLaunches(services, on);
  const open = (await openProjects(services.db)).filter((p) => on.has(p.burrowId));
  await driveProjects(services, open);
  await followMilestones(services, open);
}
