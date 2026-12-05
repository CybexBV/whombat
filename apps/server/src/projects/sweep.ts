/**
 * A project's part of each T3 Code watcher pass (docs/decisions/projects.md): launches without an answer are looked at
 * again and landed milestones are followed to Beta.
 */
import type { Services } from '../services';
import { followMilestones } from './follow';
import { reconcileLaunches } from './launch';

export async function projectsPass(services: Services): Promise<void> {
  await reconcileLaunches(services);
  await followMilestones(services);
}
