/**
 * What the dashboard's insight widgets read, in React (`dashInsights.ts` says what they show): Statistics' ranged
 * `history` of one reading, Power breakdown's averages over today or the week (`history` takes four readings a call,
 * so up to four calls), and the timeline's device list with the changes the live `values` messages write into it while
 * the page is open. The previous answer stays on screen while the next is read. Works in React DOM and React Native.
 */
import { keepPreviousData, useQueries, useQuery } from '@tanstack/react-query';
import type { DashboardValue, DevicesList, HistoryRange, HomeHistory } from '@whombat/home-api/v2';
import { useMemo, useRef } from 'react';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import {
  type DashDistributionPeriod,
  type DashTimelineEntry,
  dashSeriesAverage,
  dashTimelineEntries,
  dashTimelineFromValues,
  dashTimelineMerge,
} from './dashInsights';
import { homeAppQueryKey } from './reactBase';

/** Refusals of the Home box are answers: reads try once more only when the session itself failed. */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

/** Today's line grows: a period that holds today is read again every five minutes. */
const AGAIN_MS = 5 * 60_000;

/** One reading's history over the period around `day`; the same read Compare makes, so they share it. */
export function useDashStatistics(
  app: HomeAppApi | null,
  value: string,
  day: string,
  range: HistoryRange,
  today: string,
  enabled = true,
) {
  const values = [value];
  return useQuery({
    queryKey: homeAppQueryKey('history', { values, day, range }),
    queryFn: () => (app as HomeAppApi).call('history', { values, day, range }),
    enabled: app !== null && enabled,
    placeholderData: keepPreviousData,
    retry: retryReadOnce,
    staleTime: 60_000,
    refetchInterval: (q) => {
      const h = q.state.data as HomeHistory | undefined;
      return !h || (h.to ?? h.day) >= today ? AGAIN_MS : false;
    },
  });
}

export interface DashDistributionAverages {
  /** Each reading's average over the period; null until every call answered. */
  averages: ReadonlyMap<string, number | null> | null;
  /** Reading for the first time. */
  loading: boolean;
  /** An answer from before is on screen while the next is read. */
  busy: boolean;
  /** A call failed: its error, and when the answer on screen was read, if there is one. */
  error: unknown;
  updatedAt: number;
  readAgain: () => void;
}

/**
 * Power breakdown's averages over today or the week (`day` or `week` of `history`), in calls of four readings. `now`
 * reads nothing: the dashboard's live readings are the answer then.
 */
export function useDashDistributionAverages(
  app: HomeAppApi | null,
  values: readonly string[],
  period: DashDistributionPeriod,
  day: string,
  enabled = true,
): DashDistributionAverages {
  const range: HistoryRange = period === 'week' ? 'week' : 'day';
  const chunks = useMemo(() => {
    const out: string[][] = [];
    for (let i = 0; i < values.length; i += 4) out.push(values.slice(i, i + 4));
    return out;
  }, [values]);
  const on = app !== null && enabled && period !== 'now';
  const results = useQueries({
    queries: chunks.map((ids) => ({
      queryKey: homeAppQueryKey('history', { values: ids, day, range }),
      queryFn: () => (app as HomeAppApi).call('history', { values: ids, day, range }),
      enabled: on,
      placeholderData: keepPreviousData,
      retry: retryReadOnce,
      staleTime: 60_000,
      refetchInterval: AGAIN_MS,
    })),
  });
  // At most four small answers: worked out again on each render.
  let averages: Map<string, number | null> | null = null;
  if (on && results.every((r) => r.data && (r.data.range ?? 'day') === range)) {
    averages = new Map();
    for (const r of results)
      for (const s of r.data?.series ?? []) averages.set(s.value, dashSeriesAverage(s.home));
  }
  const failed = results.find((r) => r.isError);
  return {
    averages,
    loading: on && results.some((r) => r.isPending),
    busy: on && results.some((r) => r.isPlaceholderData),
    error: failed?.error ?? null,
    updatedAt: Math.min(...results.map((r) => r.dataUpdatedAt || Number.POSITIVE_INFINITY)),
    readAgain: () => {
      for (const r of results) void r.refetch();
    },
  };
}

/** The most device pages the timeline reads: a thousand devices. */
const DEVICE_PAGES = 5;
const PAGE = 200;

/**
 * Every device's values with when each last changed (`devices`, page by page), as one list the live `values` messages
 * keep current; its key's `call` is `devices`, which is how those messages find it.
 */
export function useDashTimelineDevices(app: HomeAppApi | null, enabled = true) {
  return useQuery({
    queryKey: homeAppQueryKey('devices', { limit: PAGE, pages: DEVICE_PAGES }),
    queryFn: async (): Promise<DevicesList> => {
      const api = app as HomeAppApi;
      let page = await api.call('devices', { limit: PAGE });
      const rows = [...page.rows];
      for (let n = 1; n < DEVICE_PAGES && page.next; n++) {
        page = await api.call('devices', { limit: PAGE, after: page.next });
        rows.push(...page.rows);
      }
      return { ...page, rows };
    },
    enabled: app !== null && enabled,
    placeholderData: keepPreviousData,
    retry: retryReadOnce,
    staleTime: 60_000,
    refetchInterval: AGAIN_MS,
  });
}

/**
 * The timeline's changes: what the device list and the dashboard's own values say now, and every change seen since the
 * page opened, newest first.
 */
export function useDashTimeline(app: HomeAppApi | null, values: readonly DashboardValue[], enabled = true) {
  const q = useDashTimelineDevices(app, enabled);
  const logRef = useRef<DashTimelineEntry[]>([]);
  const log = useMemo(() => {
    // The device list first: its rows say which value of a device changed and in which room.
    let next = logRef.current;
    if (q.data) next = dashTimelineMerge(next, dashTimelineEntries(q.data.rows));
    next = dashTimelineMerge(next, dashTimelineFromValues(values));
    logRef.current = next;
    return next;
  }, [q.data, values]);
  return {
    log,
    loading: q.isPending && log.length === 0,
    error: q.isError ? q.error : null,
    updatedAt: q.dataUpdatedAt,
    /** More devices than the timeline reads: how many it does. */
    partial: q.data?.next ? q.data.rows.length : null,
    readAgain: () => void q.refetch(),
  };
}
