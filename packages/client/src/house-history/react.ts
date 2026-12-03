/**
 * React hooks for Whombat House history, energy figures, and Home Assistant long-term statistics
 * imports (provisional minor 53). Works in both React DOM (web) and React Native (phone).
 */
import { type InfiniteData, useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  HouseEnergyPeriod,
  HouseEnergyResponse,
  HouseHistoryImportJobView,
  HouseHistoryRange,
  HouseHistoryResolutionQuery,
} from '@whombat/core';
import { api, type HouseHistoryImportBody } from '@whombat/core/contracts';
import { useEffect, useRef } from 'react';
import type { CallInput, CommitResult } from '../http/types';
import { infiniteEndpointKey, queryKeys } from '../query/keys';
import { useWhombat } from '../react/context';
import { type QueryHookOptions, queryHook } from '../react/queries';
import { houseHistoryImportStatus, invalidateHouseHistory } from './index';

const historyRead = api.house.history;
const energyRead = api.house.energy;
const importStart = api.house['history.import'];
const importsList = api.house['history.imports'];
/** How often a running import is looked at again. */
const IMPORT_POLL_MS = 3_000;

function okOrThrow<T>(res: CommitResult<T>): T {
  if (res.status !== 'ok') throw new Error(`Unexpected ${res.status} response from house history`);
  return res.data;
}

const useHistoryReadRaw = queryHook(historyRead);
const useEnergyReadRaw = queryHook(energyRead);
const useImportsListRaw = queryHook(importsList);

export interface HouseCapabilityHistoryQuery {
  range?: HouseHistoryRange;
  from?: string;
  to?: string;
  resolution?: HouseHistoryResolutionQuery;
  cursor?: string;
  limit?: number;
}

/** Reads one page of history statistics for a single capability. Pass null burrow/capabilityId to wait. */
export function useHouseCapabilityHistory(
  burrow: string | null | undefined,
  capabilityId: string | null | undefined,
  query: HouseCapabilityHistoryQuery = {},
  options?: QueryHookOptions<typeof historyRead>,
) {
  return useHistoryReadRaw(burrow && capabilityId ? { params: { burrow, capabilityId }, query } : null, {
    retry: false,
    staleTime: 60_000,
    ...options,
  });
}

export interface HouseEnergyQuery {
  period?: HouseEnergyPeriod;
  date?: string;
  cursor?: string;
  limit?: number;
}

/** Reads household energy totals, period buckets, and the first page of per-device consumption. */
export function useHouseEnergy(
  burrow: string | null | undefined,
  query: HouseEnergyQuery = {},
  options?: QueryHookOptions<typeof energyRead>,
) {
  return useEnergyReadRaw(burrow ? { params: { burrow }, query } : null, {
    retry: false,
    staleTime: 60_000,
    ...options,
  });
}

/** Infinite-paged query for walking every device in the Energy section's per-device consumption list. */
export function useHouseEnergyInfinite(
  burrow: string | null | undefined,
  query: Omit<HouseEnergyQuery, 'cursor'> = {},
  options?: { enabled?: boolean },
) {
  const { client } = useWhombat();
  const enabled = Boolean(burrow) && (options?.enabled ?? true);
  return useInfiniteQuery<
    HouseEnergyResponse,
    Error,
    InfiniteData<HouseEnergyResponse, string | undefined>,
    readonly unknown[],
    string | undefined
  >({
    queryKey: infiniteEndpointKey(energyRead, { params: { burrow: burrow ?? '' }, query }),
    enabled,
    retry: false,
    staleTime: 60_000,
    initialPageParam: undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    queryFn: async ({ signal, pageParam }) => {
      if (!burrow) throw new Error('burrow is required');
      const res = await client.request(energyRead, {
        params: { burrow },
        query: { ...query, ...(pageParam ? { cursor: pageParam } : {}) },
        signal,
      } as CallInput<typeof energyRead>);
      return okOrThrow(res);
    },
  });
}

/** Lists active and recent Home Assistant statistics import jobs (owner only). */
export function useHouseHistoryImports(
  burrow: string | null | undefined,
  query: { deviceId?: string; limit?: number } = {},
  options?: QueryHookOptions<typeof importsList>,
) {
  return useImportsListRaw(burrow ? { params: { burrow }, query } : null, {
    retry: false,
    staleTime: 15_000,
    ...options,
  });
}

/** Starts a resumable Home Assistant long-term hourly statistics import for a device (owner only). */
export function useStartHouseHistoryImport(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<HouseHistoryImportJobView, Error, HouseHistoryImportBody>({
    mutationFn: async (body) =>
      okOrThrow(
        await client.request(importStart, {
          params: { burrow },
          body,
        }),
      ),
    onSuccess: () => {
      invalidateHouseHistory(qc);
    },
  });
}

/**
 * A device's Home Assistant import as the history card shows it: its newest job, followed while it runs, and the
 * history read again once it has finished. `requestError` is the error of the request that started it.
 */
export function useHouseHistoryImport(
  burrow: string | null | undefined,
  deviceId: string | null | undefined,
  options: { enabled?: boolean; requestError?: unknown } = {},
) {
  const qc = useQueryClient();
  const enabled = options.enabled ?? true;
  const query = useImportsListRaw(
    burrow && deviceId && enabled ? { params: { burrow }, query: { deviceId, limit: 1 } } : null,
    {
      retry: false,
      refetchInterval: (q) => {
        const state = q.state.data?.imports[0]?.state;
        return state === 'pending' || state === 'running' ? IMPORT_POLL_MS : false;
      },
    },
  );
  const job = query.data?.imports[0] ?? null;
  const state = job?.state;
  const seen = useRef(state);
  useEffect(() => {
    // Only a job seen running and then finished brings new hours; a card opened on an old job reads nothing again.
    if ((seen.current === 'pending' || seen.current === 'running') && state === 'done') {
      void qc.invalidateQueries({ queryKey: queryKeys.scope('house.history') });
      void qc.invalidateQueries({ queryKey: queryKeys.scope('house.energy') });
    }
    seen.current = state;
  }, [qc, state]);
  return { job, status: houseHistoryImportStatus(job, options.requestError) };
}
