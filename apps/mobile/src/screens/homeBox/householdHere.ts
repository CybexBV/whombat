/**
 * What the household tabs of a Home box share on the phone (Home API 2.13; docs/design-handoff/home-everywhere/): the
 * person's targets across the house and Home's plans, read in their own session, and the state each tab starts with —
 * still reading, Home didn't reply, access ended, the session away (the last read with its “As of”), or paused. Nothing
 * here writes. Words and views come from `@whombat/client/home-box-app`.
 */
import type { UseQueryResult } from '@tanstack/react-query';
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  HOME_TARGETS_MINOR,
  type HomeConnectionState,
  type HouseholdInput,
  type HouseholdLink,
  type HouseTargets,
  homeAppError,
  houseCurrent,
  householdAsOf,
  householdPause,
  houseNextTransitionMs,
  houseSnapshotAt,
} from '@whombat/client/home-box-app';
import {
  type HouseholdHere,
  useHomePlans,
  useHouseTargets,
  useRuleDecisions,
} from '@whombat/client/home-box-app/react';
import { useEffect, useState } from 'react';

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
  /**
   * The session is still being set up (an app start, a reconnect), or has just opened and reads the saved copy again: a
   * saved read isn't a lost connection yet.
   */
  connecting?: boolean;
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
 * they are, cached while the session is away or the snapshot expired); then a read that failed; then still reading.
 */
export function householdState(
  base: Pick<HouseholdBase, 'phase' | 'reconnect' | 'o'> & { here?: Pick<HouseholdHere, 'minor'> },
  house: HouseTargets | undefined,
  queries: readonly UseQueryResult<unknown>[],
  localNow = Date.now(),
): HouseholdState {
  const retry = () => {
    if (base.phase === 'closed') base.reconnect();
    for (const q of queries) void q.refetch();
  };
  const lost = base.phase === 'refused' || queries.some(refused);
  const read = queries.every((q) => q.data !== undefined);
  const snapAt = houseSnapshotAt(house ?? null);
  if (lost) return { problem: 'lost', cached: false, active: false, asOf: null, pause: null, retry };
  if (read) {
    const minor = base.here?.minor ?? HOME_TARGETS_MINOR;
    const liveHouse = queries[0]?.dataUpdatedAt !== 1;
    const current = house && liveHouse ? houseCurrent(minor, house, localNow) : false;
    const cached = base.phase !== 'open' || !current;
    return {
      problem: null,
      cached,
      connecting:
        base.phase === 'connecting' ||
        (base.phase === 'open' && !liveHouse && queries[0]?.isFetching === true),
      active: !cached,
      asOf: cached && snapAt !== null ? householdAsOf(snapAt, base.o) : null,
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
  const readyToFetch = base.phase !== 'connecting';
  const house = useHouseTargets(base.here, readyToFetch);
  const plans = useHomePlans(base.here, readyToFetch);
  const decisions = useRuleDecisions(base.here, need.decisions === true && readyToFetch);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 10_000);
    return () => clearInterval(id);
  }, []);
  // Flip to cached/stale at the exact page or reading expiry boundary as Home's clock advances.
  useEffect(() => {
    void tick;
    const wait = houseNextTransitionMs(house.data ?? null, Date.now());
    if (wait === null) return;
    const id = setTimeout(() => setTick((n) => n + 1), Math.min(wait, 60_000));
    return () => clearTimeout(id);
  }, [house.data, tick]);
  const localNow = Date.now();
  const queries: UseQueryResult<unknown>[] = need.decisions ? [house, plans, decisions] : [house, plans];
  const state = householdState(base, house.data, queries, localNow);
  const input: HouseholdInput | null =
    state.problem === null && house.data && plans.data
      ? {
          minor: base.here.minor ?? 0,
          house: house.data,
          plans: plans.data,
          decisions: decisions.data ?? null,
          rooms: base.rooms,
          localNow,
          o: base.o,
        }
      : null;
  return { state, input };
}
