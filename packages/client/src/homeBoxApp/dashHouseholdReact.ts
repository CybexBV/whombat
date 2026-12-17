/**
 * The dashboard's household board in React, for the web and the phone (`dashHousehold.ts`): one read of a dashboard's
 * calendar week, lists and timers, shared by its three cards, and every change sent once. Each change answers the
 * whole board, which replaces what the cards show; a refusal or a lost answer says so on the card and is never sent
 * again by itself. Another person's change reaches the app as `changed` with `dashboards`, and the board is read
 * again (`live.ts`). Works in React DOM and React Native.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { DashboardPlannerInput, PlannerDate } from '@whombat/home-api/v2';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeViewOptions } from '../homeBox/when';
import type { HomeAppApi } from './api';
import {
  type DashHouseholdRead,
  dashHouseholdRefusal,
  dashLocalDate,
  dashNextTimerEnd,
  dashWeekStart,
  homeDashboardHouseholdSpoken,
} from './dashHousehold';
import type { DashOutdoorPlace } from './dashOutdoor';
import { homeAppQueryKey } from './reactBase';

/** The open Home box as the household cards need it: the outdoor widgets' place fits as it is. */
export type DashHouseholdPlace = DashOutdoorPlace;

/** A change, without the dashboard and week every op names. */
export type DashHouseholdChange = DistributiveOmit<DashboardPlannerInput, 'dashboard' | 'from' | 'days'>;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** The calendar shows one week, Monday first. */
const WEEK = 7;
/** Read again now and then, so another device's change shows even when no `changed` arrives. */
const READ_EVERY_MS = 60_000;

function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

/** The query key of a dashboard's board for a week: every card of that dashboard shares the one read. */
export function dashHouseholdKey(dashboard: string, from: PlannerDate) {
  return homeAppQueryKey('dashboard.planner', { dashboard, from, days: WEEK });
}

/** Re-renders every `ms` while `on`, so timers count down; null `ms` stops. */
export function useDashTick(ms: number | null): number {
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    if (ms === null) return;
    const id = setInterval(() => setTick(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return tick;
}

export type DashHouseholdState = 'older' | 'loading' | 'failed' | 'shown';

/**
 * A dashboard's household board, this week's. `enabled` false (a preview in the editor) reads nothing and sends
 * nothing. `older`: the Home box is below 2.39, or doesn't know the call.
 */
export function useDashHousehold(
  place: DashHouseholdPlace,
  dashboard: string,
  o: HomeViewOptions,
  enabled = true,
) {
  const qc = useQueryClient();
  const app: HomeAppApi | null = place.app;
  const spoken = homeDashboardHouseholdSpoken(place.version);
  // The week of the Home box's today; until the first answer, of today in the home's time zone.
  const [guess] = useState(() => dashWeekStart(dashLocalDate(o.now ?? new Date(), o.timeZone)));
  const [from, setFrom] = useState<PlannerDate>(guess);
  const key = dashHouseholdKey(dashboard, from);
  const query = useQuery<DashHouseholdRead>({
    queryKey: key,
    queryFn: async () => {
      if (!app) throw new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() });
      const board = await app.call('dashboard.planner', { op: 'read', dashboard, from, days: WEEK });
      return { board, receivedAt: Date.now() };
    },
    enabled: app !== null && spoken && enabled,
    retry: retryReadOnce,
    staleTime: 10_000,
    // Read again when a running timer ends, so the Home box says it finished; else now and then.
    refetchInterval: (q) => {
      const data = q.state.data;
      const end = data ? dashNextTimerEnd(data) : null;
      return end === null ? READ_EVERY_MS : Math.min(READ_EVERY_MS, Math.max(1_000, end - Date.now() + 500));
    },
  });
  // A revocation must also hide a previously cached week.
  const read = query.isError || !spoken || !enabled ? null : (query.data ?? null);
  // The Home box's today decides the week, not the phone's.
  const today = read?.board.today ?? null;
  useEffect(() => {
    if (!today) return;
    const start = dashWeekStart(today);
    if (start !== from) setFrom(start);
  }, [today, from]);

  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<{ text: string; alert: boolean } | null>(null);
  const busy = useRef(false);
  const live = enabled && spoken && place.connected && app !== null && read !== null;

  /** Sends one change once; true when the Home box took it. */
  const send = useCallback(
    async (change: DashHouseholdChange): Promise<boolean> => {
      if (!live || !app || busy.current) return false;
      busy.current = true;
      setSending(true);
      setNotice(null);
      try {
        const input = { ...change, dashboard, from, days: WEEK } as DashboardPlannerInput;
        const board = await app.call('dashboard.planner', input);
        qc.setQueryData<DashHouseholdRead>(key, { board, receivedAt: Date.now() });
        return true;
      } catch (error) {
        setNotice({ text: dashHouseholdRefusal(error, o), alert: true });
        void qc.invalidateQueries({ queryKey: key });
        return false;
      } finally {
        busy.current = false;
        setSending(false);
      }
    },
    [live, app, dashboard, from, qc, key, o],
  );

  const { refetch } = query;
  const error = query.error;
  const unknown = error instanceof HomeBoxV2Error && error.error.code === 'unknown_call';
  const state: DashHouseholdState =
    !spoken || unknown ? 'older' : read ? 'shown' : query.isError ? 'failed' : 'loading';

  return useMemo(
    () => ({
      state,
      read,
      /** Changes may be sent now: connected, read, and not a preview. */
      live,
      sending,
      notice,
      /** Says something on the card, such as a timer that finished. */
      tell: (text: string) => setNotice({ text, alert: false }),
      dismiss: () => setNotice(null),
      send,
      readAgain: () => void refetch(),
    }),
    [state, read, live, sending, notice, send, refetch],
  );
}
