/**
 * What the household tabs of a Home box share on the phone (Home API 2.13; docs/design-handoff/home-everywhere/): the
 * person's targets across the house and Home's plans, read in their own session, and the state each tab starts with —
 * still reading, Home didn't reply, access ended, the session away (the last read with its “As of”), or paused. Nothing
 * here writes. Words and views come from `@whombat/client/home-box-app`.
 */
import type { UseQueryResult } from '@tanstack/react-query';
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type HomeConnectionState,
  type HouseholdInput,
  type HouseholdLink,
  type HouseTargets,
  homeAppError,
  householdAsOf,
  householdPause,
} from '@whombat/client/home-box-app';
import {
  type HouseholdHere,
  useHomePlans,
  useHouseTargets,
  useRuleDecisions,
} from '@whombat/client/home-box-app/react';

/** What every household tab gets from the Home page. */
export interface HouseholdBase {
  here: HouseholdHere;
  /** Where the Home box's session stands now. */
  phase: HomeConnectionState['phase'];
  /** Tries the session again now, when it is away. */
  reconnect: () => void;
  o: HomeViewOptions;
  /** Room id → name, from the Home box's rooms. */
  rooms: ReadonlyMap<string, string>;
  /** The owner's pause card shows above the tab already, so the tab doesn't say it twice. */
  pauseShown: boolean;
  /** Opens where a row or notice leads. */
  go: (to: HouseholdLink) => void;
}

export type HouseholdProblem = 'loading' | 'error' | 'lost' | null;

export interface HouseholdState {
  problem: HouseholdProblem;
  /** The session is away: the last read shows with its date and time, and nothing is offered that changes anything. */
  cached: boolean;
  /** Open and read: what Home allows may be offered. */
  active: boolean;
  /** “As of 12 Dec, 22:01”: Home's time of the read shown while the session is away. */
  asOf: string | null;
  pause: 'paused' | 'restore' | null;
  retry: () => void;
}

/** Home refused the person a read, or a read the page shows was taken away after such a refusal. */
function refused(q: UseQueryResult<unknown>): boolean {
  if (homeAppError(q.error)?.code === 'not_allowed') return true;
  // `dropHousehold` keeps a shown query with its data gone: it is never “success without data” otherwise.
  return q.status === 'success' && q.data === undefined && !q.isFetching;
}

/**
 * The state a household tab starts with, from the reads it shows. Access ended wins; then the reads it has (shown as
 * they are, cached while the session is away); then a read that failed; then still reading.
 */
export function householdState(
  base: Pick<HouseholdBase, 'phase' | 'reconnect' | 'o'>,
  house: HouseTargets | undefined,
  queries: readonly UseQueryResult<unknown>[],
): HouseholdState {
  const retry = () => {
    if (base.phase === 'closed') base.reconnect();
    for (const q of queries) void q.refetch();
  };
  const lost = base.phase === 'refused' || queries.some(refused);
  const read = queries.every((q) => q.data !== undefined);
  const first = house?.pages[0]?.page.at;
  if (lost) return { problem: 'lost', cached: false, active: false, asOf: null, pause: null, retry };
  if (read) {
    const cached = base.phase !== 'open';
    return {
      problem: null,
      cached,
      active: !cached,
      asOf: cached && first ? householdAsOf(Date.parse(first), base.o) : null,
      pause: householdPause(house ?? null),
      retry,
    };
  }
  const failed = queries.some((q) => q.isError) || base.phase === 'closed';
  return {
    problem: failed ? 'error' : 'loading',
    cached: false,
    active: false,
    asOf: null,
    pause: null,
    retry,
  };
}

/**
 * The household's reads for a tab (targets and plans, and the routines' decisions when `decisions`), the state the tab
 * starts with, and the views' input once everything it needs is read.
 */
export function useHousehold(base: HouseholdBase, need: { decisions?: boolean } = {}) {
  const house = useHouseTargets(base.here);
  const plans = useHomePlans(base.here);
  const decisions = useRuleDecisions(base.here, need.decisions === true);
  const queries: UseQueryResult<unknown>[] = need.decisions ? [house, plans, decisions] : [house, plans];
  const state = householdState(base, house.data, queries);
  const input: HouseholdInput | null =
    state.problem === null && house.data && plans.data
      ? {
          minor: base.here.minor ?? 0,
          house: house.data,
          plans: plans.data,
          decisions: decisions.data ?? null,
          rooms: base.rooms,
          localNow: Date.now(),
          o: base.o,
        }
      : null;
  return { state, input };
}
