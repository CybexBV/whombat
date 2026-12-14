/**
 * Per-repository coordination across projects (docs/decisions/projects.md): steps of different projects in one GitHub
 * repository work at the same time only when both name the folders they work in and none of them overlap
 * (`pathsApart`, the rule two steps of one project follow); a step that names none works in the whole repository.
 * Steps in different repositories always run in parallel. A paused project whose step got its turn keeps what that
 * step covers for a day of pause (a step that only waited for its turn never had it); a step at work that goes on again
 * while another project's step holds its folders waits its turn. Waiting steps whose folders overlap take turns in FIFO
 * order (`waitingForSince`) so one project with consecutive milestones on a repo cannot starve another. Landing goes one
 * step at a time per repository, whatever project it is of (`landingHolder`). Each decision is read again under a lock
 * on the repository (`lockRepo`), so two projects never both take overlapping folders at once.
 */
import { and, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import type { ApplyContext } from '../commit/types';
import type { Db, Tx } from '../db/client';
import { type ProjectMilestone, type ProjectRow, projects } from '../db/schema/index';
import { ApiError } from '../lib/errors';
import { AT_WORK, landingHeld, milestoneRepo, pathsApart, pathsWiden, readyMilestones } from './record';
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
 * How long a paused project keeps what its step at work holds (its folders, or the whole repository when it names
 * none): nobody else starts there meanwhile, so a short pause loses nothing; after it others may, and the paused one
 * waits its turn when it goes on.
 */
export const PAUSE_HOLDS_MS = 24 * 3600_000;

/**
 * How long a paused project's landing keeps other projects' landings in the repository waiting: as long as a landing
 * may run by itself (`LANDING_OWN_WAIT_MS`). A landing that stopped has nothing going on, and a day of it would hold
 * every other project at its gate.
 */
export const PAUSED_LANDING_HOLDS_MS = 90 * 60_000;

type Other = Pick<
  ProjectRow,
  'id' | 'title' | 'state' | 'repo' | 'approval' | 'fingerprint' | 'milestones' | 'pausedAt' | 'updatedAt'
>;

/** Whether a milestone at work only waits for its turn on its repository (it hasn't had it). Pure. */
const waitsTurn = (m: Pick<ProjectMilestone, 'handoffs'>) => typeof m.handoffs.waitingForProject === 'string';

/** Whether a project's steps still hold what they work on: running, or paused for less than `PAUSE_HOLDS_MS`. Pure. */
const holds = (other: Other, now: Date) => {
  const pausedSince = other.pausedAt ?? other.updatedAt;
  return (
    other.state === 'running' ||
    (other.state === 'paused' && now.getTime() - pausedSince.getTime() < PAUSE_HOLDS_MS)
  );
};

/**
 * Whether `other` has a step at work on the repository `key` whose folders `m`'s overlap: running, or paused for less
 * than `PAUSE_HOLDS_MS` (one paused before the time was kept counts from its last change). `waiting` counts a running
 * one's step that waits for its turn too; a paused one's never held it. Pure.
 */
const worksOn = (
  other: Other,
  key: string,
  m: Pick<ProjectMilestone, 'paths'>,
  waiting: boolean,
  now: Date,
) =>
  holds(other, now) &&
  other.milestones.some(
    (om) =>
      AT_WORK.includes(om.state) &&
      (!waitsTurn(om) || (waiting && other.state === 'running')) &&
      repoKey(milestoneRepo(other, om)) === key &&
      !pathsApart(om.paths, m.paths),
  );

const blockedBy = (o: Other, repo: string): RepoBlocker => ({
  kind: 'active',
  projectId: o.id,
  title: o.title,
  repo,
  paused: o.state === 'paused',
});

/**
 * Why `project`'s next queued milestone `m` cannot start on its repository right now, or null when it may start:
 * either another project holds folders it works in (`worksOn`: a running one also with a step waiting for its turn),
 * or another approved running project has been waiting longer (`waitingForSince`, tie-broken by project id) for
 * folders it works in. Pure.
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
  const holder = others.find((o) => o.id !== project.id && worksOn(o, key, m, true, now));
  if (holder) return blockedBy(holder, fullRepo);
  const running = others.filter((o) => o.id !== project.id && o.state === 'running');
  const mySince = typeof m.handoffs.waitingForSince === 'string' ? m.handoffs.waitingForSince : null;
  let winner: { projectId: string; title: string; since: string } | null = null;
  for (const other of running) {
    if (!roadmapApproved(other)) continue;
    // Its longest wait on folders this step's overlap counts: two of its steps can be ready at once, and one that
    // works elsewhere in the repository doesn't hold this one back.
    const otherSince =
      readyMilestones(other)
        .filter((x) => repoKey(milestoneRepo(other, x)) === key && !pathsApart(x.paths, m.paths))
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
 * The other project whose step at work holds folders a step at work of `project` that went on again works in
 * (`worksOn`), and not itself waiting for its turn (two that went on again never wait for each other). A step whose
 * work is done (at the gate or landing) waits for no one's work: only one landing at a time counts there
 * (`landingHolder`), and the other project's step would wait at its gate for this one's landing. Pure.
 */
export function repoHolder(
  project: Pick<ProjectRow, 'id' | 'repo' | 'milestones'>,
  m: ProjectMilestone,
  others: readonly Other[],
  now: Date,
): RepoBlocker | null {
  if (m.state === 'gate' || m.state === 'landing') return null;
  const fullRepo = milestoneRepo(project, m);
  const key = repoKey(fullRepo);
  if (!key || !fullRepo) return null;
  const holder = others.find((o) => o.id !== project.id && worksOn(o, key, m, false, now));
  return holder ? blockedBy(holder, fullRepo) : null;
}

/**
 * The other project whose step is landing in the repository where `m` waits to land (`waitsToLand`): landings go one
 * at a time per repository, whatever their folders, as the landing merges the newest default branch. A paused one's
 * landing holds it for `PAUSED_LANDING_HOLDS_MS`; one that waits its turn (from before a step at the gate stopped
 * waiting) lands nothing. A step let through its gate whose order to land waits for another landing goes first of the
 * steps at a gate, but holds back no other such step: two of them never wait for each other. Pure.
 */
export function landingHolder(
  project: Pick<ProjectRow, 'id' | 'repo'>,
  m: Pick<ProjectMilestone, 'repo' | 'state'>,
  others: readonly Other[],
  now: Date,
): RepoBlocker | null {
  const fullRepo = milestoneRepo(project, m);
  const key = repoKey(fullRepo);
  if (!key || !fullRepo) return null;
  const holder = others.find(
    (o) =>
      o.id !== project.id &&
      (o.state === 'running' ||
        (o.state === 'paused' &&
          now.getTime() - (o.pausedAt ?? o.updatedAt).getTime() < PAUSED_LANDING_HOLDS_MS)) &&
      o.milestones.some(
        (om) =>
          om.state === 'landing' &&
          !waitsTurn(om) &&
          !(m.state === 'landing' && landingHeld(om)) &&
          repoKey(milestoneRepo(o, om)) === key,
      ),
  );
  return holder ? blockedBy(holder, fullRepo) : null;
}

/** One lock class for a repository's turns, so a repository's key can't collide with another table's lock. */
export const REPO_LOCK_CLASS = 0x5748525f;

/**
 * Takes the lock on one repository of a Whombat until the transaction ends: whatever reads the other projects' steps
 * there to decide a turn waits for a decision another transaction is making on it. Taken after the project's own row
 * lock, never before, so two projects never wait for each other in turn.
 */
export async function lockRepo(tx: Tx, burrowId: string, key: string): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(${REPO_LOCK_CLASS}::int, hashtext(${`${burrowId}/${key}`}))`,
  );
}

/** Looks up any other open project in the burrow that holds or precedes `project` on `m`'s repository. */
export async function findRepoBlocker(
  tx: Tx,
  ctx: ApplyContext,
  project: ProjectRow,
  m: ProjectMilestone,
): Promise<RepoBlocker | null> {
  const key = repoKey(milestoneRepo(project, m));
  if (!key) return null;
  await lockRepo(tx, ctx.burrow.id, key);
  return repoBlocker(project, m, await othersOf(tx, project), ctx.now);
}

/** Looks up the other project whose step at work holds the repository of `project`'s step at work `m`. */
export async function findRepoHolder(
  tx: Tx,
  ctx: ApplyContext,
  project: ProjectRow,
  m: ProjectMilestone,
): Promise<RepoBlocker | null> {
  const key = repoKey(milestoneRepo(project, m));
  if (!key) return null;
  await lockRepo(tx, ctx.burrow.id, key);
  return repoHolder(project, m, await othersOf(tx, project), ctx.now);
}

/** Looks up, under the repository's lock, the other project whose step is landing where `m` waits to land. */
export async function findLandingHolder(
  tx: Tx,
  ctx: ApplyContext,
  project: ProjectRow,
  m: ProjectMilestone,
): Promise<RepoBlocker | null> {
  const key = repoKey(milestoneRepo(project, m));
  if (!key) return null;
  await lockRepo(tx, ctx.burrow.id, key);
  return landingHolder(project, m, await othersOf(tx, project), ctx.now);
}

/**
 * Refuses a roadmap change of a running project that widens the folders of a step at work (a folder outside its old
 * ones, or none named any more: the whole repository) while another project's step works in the new ones: the two
 * would build over each other. A step that waits for its turn is read again with its new folders anyway, and a paused
 * project's steps are when it goes on. Throws `held` with the step's number and the other project's title.
 */
export async function checkWidened(
  tx: Tx,
  ctx: ApplyContext,
  project: ProjectRow,
  milestones: readonly ProjectMilestone[],
): Promise<void> {
  if (project.state !== 'running') return;
  const widened = milestones.filter((m) => {
    const was = project.milestones.find((x) => x.stepId === m.stepId);
    return !!was && m.state === 'running' && !waitsTurn(m) && pathsWiden(was.paths, m.paths);
  });
  // Every repository in one order, so two transactions never take them the other way round.
  const keys = [...new Set(widened.flatMap((m) => repoKey(milestoneRepo(project, m)) ?? []))].sort();
  for (const key of keys) await lockRepo(tx, ctx.burrow.id, key);
  for (const m of widened) {
    const holder = await findRepoHolder(tx, ctx, project, m);
    if (holder)
      throw new ApiError('conflict', 'held', {
        details: { step: milestones.indexOf(m) + 1, project: holder.title },
      });
  }
}

/** On every route out of pause, recheck both repositories and restart the idle clock for each active step. */
export async function resumeWork(
  tx: Tx,
  ctx: ApplyContext,
  project: ProjectRow,
  milestones: ProjectMilestone[],
): Promise<ProjectMilestone[]> {
  const atWork = milestones.filter((m) => AT_WORK.includes(m.state));
  // Every repository the steps work in, in one order, so two transactions never take them the other way round.
  const keys = [...new Set(atWork.flatMap((m) => repoKey(milestoneRepo(project, m)) ?? []))].sort();
  for (const key of keys) await lockRepo(tx, ctx.burrow.id, key);
  const others = atWork.length ? await othersOf(tx, project) : [];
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

/**
 * A first look, without the repository's lock, at whether another project's step lands where `m` waits to land: the
 * pass asks under the lock (`findLandingHolder`) only when the answer may change something.
 */
export async function peekLandingHolder(
  db: Db,
  project: ProjectRow,
  m: ProjectMilestone,
  now: Date,
): Promise<RepoBlocker | null> {
  if (!repoKey(milestoneRepo(project, m))) return null;
  return landingHolder(project, m, await othersOf(db, project), now);
}

/** The burrow's other open projects that may hold a repository: running or paused. */
async function othersOf(tx: Db | Tx, project: ProjectRow): Promise<Other[]> {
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
