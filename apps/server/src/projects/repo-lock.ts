/**
 * Per-repository coordination across projects (docs/decisions/projects.md): at most one active milestone (`AT_WORK`)
 * works on a given GitHub repository at a time across all open projects in a burrow, so parallel projects don't race on
 * `DECISIONS.md`, shared feature files or merge conflicts. Milestones on different repositories still run in parallel.
 * A paused project whose step got its repository keeps it for a day of pause (a step that only waited for its turn never
 * had it); a step at work that goes on again while another project's step holds it waits its turn. Waiting projects
 * take turns in FIFO order (`waitingForSince`) so one project with consecutive milestones on a repo cannot starve
 * another.
 */
import { and, eq, inArray, isNull, ne } from 'drizzle-orm';
import type { ApplyContext } from '../commit/types';
import type { Tx } from '../db/client';
import { type ProjectMilestone, type ProjectRow, projects } from '../db/schema/index';
import { AT_WORK, milestoneRepo, readyMilestones } from './record';
import { roadmapApproved } from './roadmap';
import { saveOne } from './save';

export interface RepoBlocker {
  kind: 'active' | 'queued';
  projectId: string;
  title: string;
  repo: string;
  /** The project holding it is paused: the person is told so. */
  paused: boolean;
}

/** Case-insensitive repository key (`owner/name`), or null when a milestone has no repository. Pure. */
export const repoKey = (repo: string | null | undefined): string | null => repo?.trim().toLowerCase() || null;

/**
 * How long a paused project keeps the repository its step at work holds: nobody else starts there meanwhile, so a short
 * pause loses nothing; after it others may, and the paused one waits its turn when it goes on.
 */
export const PAUSE_HOLDS_MS = 24 * 3600_000;

type Other = Pick<
  ProjectRow,
  'id' | 'title' | 'state' | 'repo' | 'approval' | 'fingerprint' | 'milestones' | 'pausedAt' | 'updatedAt'
>;

/** Whether a milestone at work only waits for its turn on its repository (it hasn't had it). Pure. */
const waitsTurn = (m: Pick<ProjectMilestone, 'handoffs'>) => typeof m.handoffs.waitingForProject === 'string';

/**
 * Whether `other` has a step at work on the repository `key`: running, or paused for less than `PAUSE_HOLDS_MS` (one
 * paused before the time was kept counts from its last change). `waiting` counts a running one's step that waits for
 * its turn too; a paused one's never held it. Pure.
 */
const worksOn = (other: Other, key: string, waiting: boolean, now: Date) => {
  const pausedSince = other.pausedAt ?? other.updatedAt;
  const holds =
    other.state === 'running' ||
    (other.state === 'paused' && now.getTime() - pausedSince.getTime() < PAUSE_HOLDS_MS);
  return (
    holds &&
    other.milestones.some(
      (om) =>
        AT_WORK.includes(om.state) &&
        (!waitsTurn(om) || (waiting && other.state === 'running')) &&
        repoKey(milestoneRepo(other, om)) === key,
    )
  );
};

const blockedBy = (o: Other, repo: string): RepoBlocker => ({
  kind: 'active',
  projectId: o.id,
  title: o.title,
  repo,
  paused: o.state === 'paused',
});

/**
 * Why `project`'s next queued milestone `m` cannot start on its repository right now, or null when it may start:
 * either another project holds it (`worksOn`: a running one also with a step waiting for its turn), or another
 * approved running project has been waiting longer (`waitingForSince`, tie-broken by project id) for the same repo.
 * Pure.
 */
export function repoBlocker(
  project: Pick<ProjectRow, 'id' | 'repo' | 'milestones'>,
  m: ProjectMilestone,
  others: readonly Other[],
  now: Date,
): RepoBlocker | null {
  const fullRepo = milestoneRepo(project, m);
  const key = repoKey(fullRepo);
  if (!key || !fullRepo) return null;
  const holder = others.find((o) => o.id !== project.id && worksOn(o, key, true, now));
  if (holder) return blockedBy(holder, fullRepo);
  const running = others.filter((o) => o.id !== project.id && o.state === 'running');
  const mySince = typeof m.handoffs.waitingForSince === 'string' ? m.handoffs.waitingForSince : null;
  let winner: { projectId: string; title: string; since: string } | null = null;
  for (const other of running) {
    if (!roadmapApproved(other)) continue;
    // Its longest wait on this repository counts: two of its steps can be ready at once.
    const otherSince =
      readyMilestones(other)
        .filter((x) => repoKey(milestoneRepo(other, x)) === key)
        .flatMap((x) => (typeof x.handoffs.waitingForSince === 'string' ? [x.handoffs.waitingForSince] : []))
        .sort()[0] ?? null;
    if (!otherSince) continue;
    const beatsMe =
      mySince === null || otherSince < mySince || (otherSince === mySince && other.id < project.id);
    if (!beatsMe) continue;
    if (!winner || otherSince < winner.since || (otherSince === winner.since && other.id < winner.projectId))
      winner = { projectId: other.id, title: other.title, since: otherSince };
  }
  return winner
    ? { kind: 'queued', projectId: winner.projectId, title: winner.title, repo: fullRepo, paused: false }
    : null;
}

/**
 * The other project whose step at work holds the repository a step at work of `project` that went on again works on
 * (`worksOn`), and not itself waiting for its turn (two that went on again never wait for each other). Pure.
 */
export function repoHolder(
  project: Pick<ProjectRow, 'id' | 'repo' | 'milestones'>,
  m: ProjectMilestone,
  others: readonly Other[],
  now: Date,
): RepoBlocker | null {
  const fullRepo = milestoneRepo(project, m);
  const key = repoKey(fullRepo);
  if (!key || !fullRepo) return null;
  const holder = others.find((o) => o.id !== project.id && worksOn(o, key, false, now));
  return holder ? blockedBy(holder, fullRepo) : null;
}

/** Looks up any other open project in the burrow that holds or precedes `project` on `m`'s repository. */
export async function findRepoBlocker(
  tx: Tx,
  ctx: ApplyContext,
  project: ProjectRow,
  m: ProjectMilestone,
): Promise<RepoBlocker | null> {
  if (!repoKey(milestoneRepo(project, m))) return null;
  return repoBlocker(project, m, await othersOf(tx, project), ctx.now);
}

/** Looks up the other project whose step at work holds the repository of `project`'s step at work `m`. */
export async function findRepoHolder(
  tx: Tx,
  ctx: ApplyContext,
  project: ProjectRow,
  m: ProjectMilestone,
): Promise<RepoBlocker | null> {
  if (!repoKey(milestoneRepo(project, m))) return null;
  return repoHolder(project, m, await othersOf(tx, project), ctx.now);
}

/** On every route out of pause, recheck both repositories and restart the idle clock for each active step. */
export async function resumeWork(
  tx: Tx,
  ctx: ApplyContext,
  project: ProjectRow,
  milestones: ProjectMilestone[],
): Promise<ProjectMilestone[]> {
  const others = milestones.some((m) => AT_WORK.includes(m.state)) ? await othersOf(tx, project) : [];
  return milestones.map((m) => {
    if (!AT_WORK.includes(m.state)) return m;
    const holder = repoHolder(project, m, others, ctx.now);
    return {
      ...m,
      handoffs: {
        ...(holder ? { ...m.handoffs, ...repoWait(m, holder, ctx.at) } : clearRepoWait(m.handoffs)),
        pausedHere: null,
        eventAt: ctx.at,
      },
    };
  });
}

/** The burrow's other open projects that may hold a repository: running or paused. */
async function othersOf(tx: Tx, project: ProjectRow): Promise<Other[]> {
  return tx
    .select({
      id: projects.id,
      title: projects.title,
      state: projects.state,
      repo: projects.repo,
      approval: projects.approval,
      fingerprint: projects.fingerprint,
      milestones: projects.milestones,
      pausedAt: projects.pausedAt,
      updatedAt: projects.updatedAt,
    })
    .from(projects)
    .where(
      and(
        eq(projects.burrowId, project.burrowId),
        isNull(projects.endedAt),
        inArray(projects.state, ['running', 'paused']),
        ne(projects.id, project.id),
      ),
    );
}

/** Records on a milestone that it waits for another project on the same repo (idempotent). */
export async function noteRepoWait(
  tx: Tx,
  ctx: ApplyContext,
  project: ProjectRow,
  m: ProjectMilestone,
  blocker: RepoBlocker,
): Promise<void> {
  const wait = repoWait(m, blocker, ctx.at);
  if (Object.entries(wait).every(([k, v]) => (m.handoffs[k] ?? null) === v)) return;
  await saveOne(tx, ctx, project, { ...m, handoffs: { ...m.handoffs, ...wait } });
}

/** What a milestone keeps of the project it waits for on its repository, since when it waits included. Pure. */
export function repoWait(
  m: Pick<ProjectMilestone, 'handoffs'>,
  blocker: RepoBlocker,
  at: string,
): Record<
  'waitingForRepo' | 'waitingForProject' | 'waitingForSince' | 'waitingForPaused',
  string | true | null
> {
  return {
    waitingForRepo: blocker.repo,
    waitingForProject: blocker.title,
    waitingForSince: typeof m.handoffs.waitingForSince === 'string' ? m.handoffs.waitingForSince : at,
    waitingForPaused: blocker.paused || null,
  };
}

/** Clears repository-wait fields from a milestone's handoffs once it starts, goes on or pauses. Pure. */
export function clearRepoWait(handoffs: ProjectMilestone['handoffs']): ProjectMilestone['handoffs'] {
  if (
    handoffs.waitingForRepo === undefined &&
    handoffs.waitingForProject === undefined &&
    handoffs.waitingForSince === undefined &&
    handoffs.waitingForPaused === undefined
  )
    return handoffs;
  return {
    ...handoffs,
    waitingForRepo: null,
    waitingForProject: null,
    waitingForSince: null,
    waitingForPaused: null,
  };
}
