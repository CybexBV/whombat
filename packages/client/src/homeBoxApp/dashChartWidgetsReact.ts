/**
 * The dashboard's chart widgets in React (Home API 2.38): Compare's ranged `history`, read again every few minutes
 * while it shows today, and Energy use's week or month (`energy`). The previous range stays on screen while the next
 * one is read. Works in React DOM and React Native.
 */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { HistoryRange } from '@whombat/home-api/v2';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAppApi } from './api';
import type { DashUsagePeriod } from './dashChartWidgets';
import { homeAppQueryKey } from './reactBase';

/** Refusals of the Home box are answers: reads try once more only when the session itself failed. */
function retryReadOnce(failureCount: number, error: unknown): boolean {
  return !(error instanceof HomeBoxV2Error) && failureCount < 1;
}

/** Today's line grows: a day is read again every five minutes, longer ranges when they go stale. */
const DAY_AGAIN_MS = 5 * 60_000;

/** The readings Compare names over a range ending around `day`, in one `history` call (up to four values). */
export function useDashCompareHistory(
  app: HomeAppApi | null,
  values: readonly string[],
  day: string,
  range: HistoryRange,
  enabled = true,
) {
  const ids = values.slice(0, 4);
  return useQuery({
    queryKey: homeAppQueryKey('history', { values: ids, day, range }),
    queryFn: () => (app as HomeAppApi).call('history', { values: ids, day, range }),
    enabled: app !== null && enabled && ids.length > 0,
    placeholderData: keepPreviousData,
    retry: retryReadOnce,
    staleTime: 60_000,
    refetchInterval: range === 'day' ? DAY_AGAIN_MS : false,
  });
}

/** Energy use's week or month around `day`, the same read as the Energy tab's. */
export function useDashUsage(app: HomeAppApi | null, day: string, period: DashUsagePeriod, enabled = true) {
  return useQuery({
    queryKey: homeAppQueryKey('energy', { period, day }),
    queryFn: () => (app as HomeAppApi).call('energy', { period, day }),
    enabled: app !== null && enabled,
    placeholderData: keepPreviousData,
    retry: retryReadOnce,
    staleTime: 60_000,
    refetchInterval: DAY_AGAIN_MS,
  });
}
