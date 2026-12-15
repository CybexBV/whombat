/**
 * Today's numbers of the Projects place (docs/decisions/projects-place.md): changes landed on a repository's default
 * branch, fixes and new features among them, issues closed as completed, changes that reached Beta. Kept per
 * repository (`repo_changes`, `repo_days`), so two code projects on one repository count it once.
 *
 * STUB: the numbers' owner fills these in; the signatures are what the views and routes call.
 */
import type { CodeTileCount, CodeTileResponse, CodeToday } from '@whombat/core';
import type { Services } from '../services';

/** A repository whose numbers are counted. */
export interface RepoRef {
  githubRepoId: number;
  /** `owner/name`. */
  repo: string;
  /** Whombat's own repository: Reached Beta counts on a Whombat that follows Beta. */
  whombat: boolean;
}

export interface NumbersOptions {
  now: Date;
  timeZone: string;
  /** This Whombat follows Beta: Reached Beta shows for Whombat's own repository. */
  betaBox: boolean;
  /** Threads settled, from the settle records. */
  settled: CodeTileCount;
}

/** Today's numbers over the given repositories (each counted once); every tile 0 without one. */
export async function todayOf(
  _services: Services,
  _burrowId: string,
  repos: readonly RepoRef[],
  opts: NumbersOptions,
): Promise<CodeToday> {
  const zero = { today: 0, week: 0 };
  return {
    day: opts.now.toISOString().slice(0, 10),
    timeZone: opts.timeZone,
    landed: { ...zero, byPr: 0 },
    fixes: zero,
    features: zero,
    pending: 0,
    issues: zero,
    beta: repos.some((r) => r.whombat) && opts.betaBox ? zero : null,
    settled: opts.settled,
    github: repos.length > 0,
    asOf: null,
  };
}

/** The list behind the landed, fixes, features, issues or beta tile. */
export async function tileOf(
  _services: Services,
  _burrowId: string,
  tile: 'landed' | 'fixes' | 'features' | 'issues' | 'beta',
  _repos: readonly RepoRef[],
  opts: { now: Date; timeZone: string; range: 'today' | 'week'; betaBox: boolean },
): Promise<CodeTileResponse> {
  return { tile, range: opts.range };
}
