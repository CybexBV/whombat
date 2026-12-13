/**
 * Whombat Home on each screen in React (Home API 2.13; docs/design-handoff/home-everywhere/): the person's targets
 * across the house, Home's goals and plans, routine decisions with their original evidence, the owner's impact and
 * diagnostics, and a shared screen's own projection with its reviewed choices. Works in React DOM and React Native.
 *
 * Every read is the person's own, in their sealed session. When Home refuses one (`not_allowed`), everything private
 * the household views hold goes at once: the house, plans, decisions, impact, diagnostics and the room pilot's memory.
 * A shared screen keeps only its projection, which goes when it expires, when Home refuses it or when the screen is
 * left. A choice from a shared screen is reviewed by Home first and sent once; a lost answer only reads again.
 */
import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type DeviceImpact,
  type EnergyDiagnostics,
  HOME_TARGETS_MINOR,
  type PlansPage,
  type RuleDecisions,
  type SharedTargetsPage,
  type TargetChoiceResult,
  type TargetIntent,
  type TargetReview,
} from '@whombat/home-api/v2';
import { useCallback, useEffect, useRef, useState } from 'react';
import { newControlRequest } from '../homeBox/control';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { type HomeAppApi, homeAppError } from './api';
import {
  type HouseTargets,
  homeHouseholdWords,
  houseHomeNow,
  houseTargetList,
  readHouseTargets,
} from './household';
import { readSharedTargets } from './householdSetup';
import { homeAppQueryKey } from './react';
import { roomPilotMemory } from './roomPilotMemory';
import { earliestFreshValidUntil } from './targetFreshness';

/** The open Home box as the household views need it. */
export interface HouseholdHere {
  app: HomeAppApi | null;
  /** The session's connection: the room memory dropped on lost access belongs to it. */
  connection: object | null;
  /** The minor both sides speak; null while no session has opened. */
  minor: number | null;
}

const unreachable = () => new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
const refused = (e: unknown) => homeAppError(e)?.code === 'not_allowed';
const spoken = (here: HouseholdHere) =>
  here.app !== null && here.minor !== null && here.minor >= HOME_TARGETS_MINOR;

function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

/** The calls whose answers hold the person's private or shared view of the home: all go at once on refusal. */
const PRIVATE_CALLS = [
  'targets',
  'targets.shared',
  'plans',
  'rules.decisions',
  'lights.results',
  'devices.impact',
  'energy.diagnostics',
  'presence',
  'energy',
  'energy.tariff',
  'favourites',
  'mode',
] as const;

/**
 * Takes what the queries matching `key` hold out of the cache. A query a page still shows keeps its place with its data
 * gone, so the page shows why instead of reading again in a loop; one nobody shows goes altogether.
 */
function forget(qc: QueryClient, key: readonly unknown[]): void {
  const cache = qc.getQueryCache();
  for (const query of cache.findAll({ queryKey: key })) {
    if (query.getObserversCount() > 0) query.setState({ data: undefined, dataUpdatedAt: 0 });
    else cache.remove(query);
  }
}

/** Home refused the person a read: everything private of the household views goes at once. */
export function dropHousehold(qc: QueryClient, connection: object | null): void {
  if (connection) roomPilotMemory(connection).clear();
  for (const call of PRIVATE_CALLS) forget(qc, homeAppQueryKey(call));
}

/** A shared screen's projection goes: on leaving, expiry, sign-out or refusal. */
export function dropShared(qc: QueryClient): void {
  forget(qc, homeAppQueryKey('targets.shared'));
}

function useGuarded<T>(here: HouseholdHere, read: (app: HomeAppApi) => Promise<T>) {
  const qc = useQueryClient();
  return async () => {
    const app = here.app;
    if (!app) throw unreachable();
    try {
      return await read(app);
    } catch (e) {
      if (refused(e)) dropHousehold(qc, here.connection);
      throw e;
    }
  };
}

/** How long until the house read or its soonest fresh target reading expires at Home's clock, less a second. */
function untilExpiry(house: HouseTargets, localNow: number): number {
  const now = houseHomeNow(house, localNow);
  const pageExpires = Math.min(...house.pages.map(({ page }) => Date.parse(page.expires)));
  const readingExpires = earliestFreshValidUntil(houseTargetList(house), now);
  const next = readingExpires !== null ? Math.min(pageExpires, readingExpires) : pageExpires;
  return Math.min(60_000, Math.max(2_000, next - now - 1_000));
}

/** The person's targets across the house, every page, read again before they expire. */
export function useHouseTargets(here: HouseholdHere, enabled = true) {
  const queryFn = useGuarded(here, (app) =>
    readHouseTargets((after) => app.call('targets', after ? { after } : {})),
  );
  return useQuery<HouseTargets>({
    queryKey: homeAppQueryKey('targets', { house: true }),
    queryFn,
    enabled: enabled && spoken(here),
    retry: retryReadOnce,
    staleTime: 5_000,
    refetchInterval: (query) => (query.state.data ? untilExpiry(query.state.data, Date.now()) : false),
  });
}

/** Home's household goals and its specialists' plans. A plan explains; it never authorises a write. */
export function useHomePlans(here: HouseholdHere, enabled = true) {
  const queryFn = useGuarded(here, async (app) => {
    const first = (await app.call('plans', {})) as PlansPage;
    const goals = [...first.goals];
    const plans = [...first.plans];
    let next = first.next;
    for (let i = 0; next !== null && i < 20; i++) {
      const page = (await app.call('plans', { after: next })) as PlansPage;
      goals.push(...page.goals);
      plans.push(...page.plans);
      next = page.next === next ? null : page.next;
    }
    // Proposals are dropped here: a preview or proposal never shows as Home's next step.
    return { goals, plans, next: null } satisfies PlansPage;
  });
  return useQuery<PlansPage>({
    queryKey: homeAppQueryKey('plans'),
    queryFn,
    enabled: enabled && spoken(here),
    retry: retryReadOnce,
    staleTime: 15_000,
  });
}

/** The routines' decisions with the evidence they kept then and the replies that came later. */
export function useRuleDecisions(here: HouseholdHere, enabled = true) {
  const queryFn = useGuarded(here, (app) => app.call('rules.decisions', {}) as Promise<RuleDecisions>);
  return useQuery<RuleDecisions>({
    queryKey: homeAppQueryKey('rules.decisions'),
    queryFn,
    enabled: enabled && spoken(here),
    retry: retryReadOnce,
    staleTime: 15_000,
  });
}

/** What a device's replacement would touch. Home answers it to an admin or the owner only. */
export function useDeviceImpact(here: HouseholdHere, device: string | null, enabled = true) {
  const queryFn = useGuarded(
    here,
    (app) => app.call('devices.impact', { device: device ?? '' }) as Promise<DeviceImpact>,
  );
  return useQuery<DeviceImpact>({
    queryKey: homeAppQueryKey('devices.impact', { device }),
    queryFn,
    enabled: enabled && device !== null && spoken(here),
    retry: retryReadOnce,
  });
}

/** The controller's energy inputs, each with its own freshness. Home answers it to an admin or the owner only. */
export function useEnergyDiagnostics(here: HouseholdHere, enabled = true) {
  const queryFn = useGuarded(here, (app) => app.call('energy.diagnostics', {}) as Promise<EnergyDiagnostics>);
  return useQuery<EnergyDiagnostics>({
    queryKey: homeAppQueryKey('energy.diagnostics'),
    queryFn,
    enabled: enabled && spoken(here),
    retry: retryReadOnce,
  });
}

/** A shared screen's projection and when this screen received it. */
export interface SharedRead {
  page: SharedTargetsPage;
  receivedAt: number;
}

/** A shared screen's own projection (`targets.shared`), read again before it expires. */
export function useSharedTargets(here: HouseholdHere, ref: string, enabled = true) {
  const qc = useQueryClient();
  return useQuery<SharedRead>({
    queryKey: homeAppQueryKey('targets.shared', { ref }),
    queryFn: async () => {
      const app = here.app;
      if (!app) throw unreachable();
      try {
        const page = await readSharedTargets((after) =>
          app.call('targets.shared', after ? { ref, after } : { ref }),
        );
        return { page, receivedAt: Date.now() };
      } catch (e) {
        if (refused(e)) dropShared(qc);
        throw e;
      }
    },
    enabled: enabled && spoken(here),
    retry: retryReadOnce,
    staleTime: 5_000,
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data) return false;
      return Math.min(60_000, Math.max(2_000, Date.parse(data.page.expires) - Date.now() - 1_000));
    },
  });
}

/** Drops a shared screen's projection when it is left (unmounted), so nothing stays behind for the next person. */
export function useSharedLeave(): () => void {
  const qc = useQueryClient();
  useEffect(() => () => dropShared(qc), [qc]);
  return useCallback(() => dropShared(qc), [qc]);
}

export type SharedChoiceOutcome = { ok: true; announce: string } | { ok: false; notice: string };

/** A review Home gave for a choice: its single-use id and the request id the choice goes out with. */
interface SharedReviewed {
  review: string;
  request: string;
}

/** How a tap ended: Home took it, its answer was lost (Home may have it), or nothing came of it. */
type SharedTried =
  | { kind: 'taken'; outcome: SharedChoiceOutcome }
  | { kind: 'lost'; outcome: SharedChoiceOutcome; reviewed: SharedReviewed }
  | { kind: 'none'; outcome: SharedChoiceOutcome };

/**
 * A choice on a shared screen: Home reviews it, then it is sent once. A refusal or a lost answer reads the projection
 * again and says so; nothing is repeated by itself. Pending targets show “Waiting for a reading” until Check again.
 *
 * Taps on a target at one revision share one outcome while it is on its way, and a choice Home took is never sent
 * again at that revision. A tap that sent nothing, or that Home refused, leaves the next tap free to start afresh.
 * After a lost answer the next tap asks Home again with the same request, which Home answers with the first outcome
 * if it had it, so a person can try again without the light being switched twice.
 */
export function useSharedChoice(here: HouseholdHere, ref: string, locale?: string | null) {
  const qc = useQueryClient();
  const w = homeHouseholdWords(locale);
  /** Locally pending choices by target → revision they were issued on; clears as soon as Home advances revision. */
  const [pending, setPending] = useState<ReadonlyMap<string, number>>(() => new Map());
  /** Taps on their way, and choices Home took, by target and revision. */
  const taps = useRef(new Map<string, Promise<SharedChoiceOutcome>>());
  /** Choices whose answer was lost, by target and revision: the person's next tap sends the same request. */
  const lost = useRef(new Map<string, SharedReviewed>());
  const readAgain = useCallback(
    () => qc.refetchQueries({ queryKey: homeAppQueryKey('targets.shared', { ref }) }),
    [qc, ref],
  );
  const clearAll = useCallback(() => {
    setPending(new Map());
    taps.current.clear();
    lost.current.clear();
  }, []);

  const choose = useCallback(
    (tile: { target: string; revision: number; intent: TargetIntent }): Promise<SharedChoiceOutcome> => {
      const key = `${tile.target}:${tile.revision}`;
      const already = taps.current.get(key);
      if (already) return already;
      const notPending = () =>
        setPending((p) => {
          if (!p.has(tile.target)) return p;
          const next = new Map(p);
          next.delete(tile.target);
          return next;
        });
      const none = (notice: string): SharedTried => ({ kind: 'none', outcome: { ok: false, notice } });

      const send = async (
        app: HomeAppApi,
        reviewed: SharedReviewed,
      ): Promise<SharedTried | 'review_ran_out'> => {
        setPending((p) => {
          const next = new Map(p);
          next.set(tile.target, tile.revision);
          return next;
        });
        let answer: TargetChoiceResult;
        try {
          answer = (await app.call('targets.choose', {
            review: reviewed.review,
            request: reviewed.request,
            confirmed: true,
          })) as TargetChoiceResult;
        } catch (e) {
          await readAgain().catch(() => {});
          const error = homeAppError(e);
          // The answer was lost: Home may or may not have it. Read, say so, never send it again by itself.
          if (!error || error.code === 'unreachable')
            return { kind: 'lost', outcome: { ok: false, notice: w.shared.noReply }, reviewed };
          notPending();
          if (error.code === 'not_allowed') {
            dropShared(qc);
            clearAll();
          }
          if (error.code === 'expired') return 'review_ran_out';
          return none(w.shared.notSent);
        }
        if (answer.status === 'refused') {
          notPending();
          if (answer.problem === 'expired') return 'review_ran_out';
          await readAgain().catch(() => {});
          return none(w.shared.refused);
        }
        return { kind: 'taken', outcome: { ok: true, announce: w.shared.waiting } };
      };

      const fresh = async (app: HomeAppApi): Promise<SharedTried> => {
        let review: TargetReview;
        try {
          review = (await app.call('targets.review', {
            target: tile.target,
            revision: tile.revision,
            request: newControlRequest(),
            choice: { kind: 'set' as const, intent: tile.intent },
          })) as TargetReview;
        } catch (e) {
          if (refused(e)) {
            dropShared(qc);
            clearAll();
          }
          await readAgain().catch(() => {});
          return none(w.shared.notSent);
        }
        if (review.status === 'refused') {
          await readAgain().catch(() => {});
          return none(w.shared.refused);
        }
        const sent = await send(app, { review: review.review, request: review.request.request });
        // Home took too long to be asked: it never took this request, so nothing was sent.
        if (sent === 'review_ran_out') {
          await readAgain().catch(() => {});
          return none(w.shared.notSent);
        }
        return sent;
      };

      const run = async (): Promise<SharedTried> => {
        const app = here.app;
        if (!app) return none(w.shared.notSent);
        const earlier = lost.current.get(key);
        if (earlier) {
          const again = await send(app, earlier);
          // A request Home had would get its first answer; a review that ran out means Home never took it.
          if (again !== 'review_ran_out') return again;
        }
        return fresh(app);
      };

      const outcome = run().then((tried) => {
        if (tried.kind === 'lost') lost.current.set(key, tried.reviewed);
        else lost.current.delete(key);
        // Only a choice Home took keeps later taps at this revision from sending; anything else may be tried again.
        if (tried.kind !== 'taken') taps.current.delete(key);
        return tried.outcome;
      });
      taps.current.set(key, outcome);
      return outcome;
    },
    [clearAll, here.app, qc, readAgain, w],
  );

  /** Check again: only reads. Pending marks go only when the fresh read succeeds; a failed read keeps them. */
  const check = useCallback(async (): Promise<string> => {
    try {
      await qc.refetchQueries(
        { queryKey: homeAppQueryKey('targets.shared', { ref }) },
        { throwOnError: true },
      );
    } catch (e) {
      if (refused(e)) {
        dropShared(qc);
        clearAll();
        return w.state.lost;
      }
      return w.state.error;
    }
    setPending(new Map());
    return w.shared.updated;
  }, [clearAll, qc, ref, w]);

  return { pending, choose, check };
}
