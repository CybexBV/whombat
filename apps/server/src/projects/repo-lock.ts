/**
 * Per-repository coordination across running projects (docs/decisions/projects.md): at most one active milestone
 * (`AT_WORK`) works on a given GitHub repository at a time across all running projects in a burrow, so parallel
 * projects don't race on `DECISIONS.md`, shared feature files or merge conflicts. Milestones on different repositories
 * still run in parallel, paused projects never hold a repository, and waiting projects take turns in FIFO order
 * (`waitingForSince`) so one project with consecutive milestones on a repo cannot starve another.
 */
import { and, eq, isNull, ne } from 'drizzle-orm';
import type { ApplyContext } from '../commit/types';
import type { Tx } from '../db/client';
import { type ProjectMilestone, type ProjectRow, projects } from '../db/schema/index';
import { AT_WORK, milestoneRepo, nextMilestone } from './record';
import { roadmapApproved } from './roadmap';
import { saveOne } from './save';

export interface RepoBlocker {
  kind: 'active' | 'queued';
  projectId: string;
  title: string;
  repo: string;
}

/** Case-insensitive repository key (`owner/name`), or null when a milestone has no repository. Pure. */
export const repoKey = (repo: string | null | undefined): string | null => repo?.trim().toLowerCase() || null;

/**
 * Why `project`'s next queued milestone `m` cannot start on its repository right now, or null when it may start:
 * either another running project already has a milestone at work (`AT_WORK`) on the same repo, or another approved
 * running project has been waiting longer (`waitingForSince`, tie-broken by project id) for the same repo. Pure.
 */
export function repoBlocker(
  project: Pick<ProjectRow, 'id' | 'repo' | 'milestones'>,
  m: ProjectMilestone,
  others: readonly Pick<
    ProjectRow,
    'id' | 'title' | 'state' | 'repo' | 'approval' | 'fingerprint' | 'milestones'
  >[],
): RepoBlocker | null {
  const fullRepo = milestoneRepo(project, m);
  const key = repoKey(fullRepo);
  if (!key || !fullRepo) return null;
  const running = others.filter((o) => o.id !== project.id && o.state === 'running');
  for (const other of running) {
    if (
      other.milestones.some((om) => AT_WORK.includes(om.state) && repoKey(milestoneRepo(other, om)) === key)
    )
      return { kind: 'active', projectId: other.id, title: other.title, repo: fullRepo };
  }
  const mySince = typeof m.handoffs.waitingForSince === 'string' ? m.handoffs.waitingForSince : null;
  let winner: { projectId: string; title: string; since: string } | null = null;
  for (const other of running) {
    if (!roadmapApproved(other)) continue;
    const om = nextMilestone(other);
    if (!om || repoKey(milestoneRepo(other, om)) !== key) continue;
    const otherSince = typeof om.handoffs.waitingForSince === 'string' ? om.handoffs.waitingForSince : null;
    if (!otherSince) continue;
    const beatsMe =
      mySince === null || otherSince < mySince || (otherSince === mySince && other.id < project.id);
    if (!beatsMe) continue;
    if (!winner || otherSince < winner.since || (otherSince === winner.since && other.id < winner.projectId))
      winner = { projectId: other.id, title: other.title, since: otherSince };
  }
  return winner ? { kind: 'queued', projectId: winner.projectId, title: winner.title, repo: fullRepo } : null;
}

/** Looks up any other open running project in the burrow that holds or precedes `project` on `m`'s repository. */
export async function findRepoBlocker(
  tx: Tx,
  project: ProjectRow,
  m: ProjectMilestone,
): Promise<RepoBlocker | null> {
  if (!repoKey(milestoneRepo(project, m))) return null;
  const others = await tx
    .select({
      id: projects.id,
      title: projects.title,
      state: projects.state,
      repo: projects.repo,
      approval: projects.approval,
      fingerprint: projects.fingerprint,
      milestones: projects.milestones,
    })
    .from(projects)
    .where(
      and(
        eq(projects.burrowId, project.burrowId),
        isNull(projects.endedAt),
        eq(projects.state, 'running'),
        ne(projects.id, project.id),
      ),
    );
  return repoBlocker(project, m, others);
}

/** Records on a queued milestone that it is waiting for another project on the same repo (idempotent). */
export async function noteRepoWait(
  tx: Tx,
  ctx: ApplyContext,
  project: ProjectRow,
  m: ProjectMilestone,
  blocker: RepoBlocker,
): Promise<void> {
  const since = typeof m.handoffs.waitingForSince === 'string' ? m.handoffs.waitingForSince : ctx.at;
  if (
    m.handoffs.waitingForRepo === blocker.repo &&
    m.handoffs.waitingForProject === blocker.title &&
    m.handoffs.waitingForSince === since
  )
    return;
  await saveOne(tx, ctx, project, {
    ...m,
    handoffs: {
      ...m.handoffs,
      waitingForRepo: blocker.repo,
      waitingForProject: blocker.title,
      waitingForSince: since,
    },
  });
}

/** Clears repository-wait fields from a milestone's handoffs once it starts or pauses. Pure. */
export function clearRepoWait(handoffs: ProjectMilestone['handoffs']): ProjectMilestone['handoffs'] {
  if (
    handoffs.waitingForRepo === undefined &&
    handoffs.waitingForProject === undefined &&
    handoffs.waitingForSince === undefined
  )
    return handoffs;
  return {
    ...handoffs,
    waitingForRepo: null,
    waitingForProject: null,
    waitingForSince: null,
  };
}
