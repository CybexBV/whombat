/**
 * React hooks for Whombat House history, energy figures, and Home Assistant long-term statistics
 * imports (minor 59). Works in both React DOM (web) and React Native (phone).
 */
import {
  type InfiniteData,
  keepPreviousData,
  skipToken,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type {
  HouseCapabilityHistoryResponse,
  HouseEnergyCandidatesFilter,
  HouseEnergyCandidatesResponse,
  HouseEnergyPeriod,
  HouseEnergyPicksResponse,
  HouseEnergyPicksSetBody,
  HouseEnergyResponse,
  HouseHistoryImportJobView,
  HouseHistoryRange,
  HouseHistoryResolutionQuery,
} from '@whombat/core';
import { api, type HouseHistoryImportBody } from '@whombat/core/contracts';
import { useEffect, useRef } from 'react';
import type { CallInput, CommitResult } from '../http/types';
import { endpointKey, infiniteEndpointKey, queryKeys } from '../query/keys';
import { useWhombat } from '../react/context';
import { type QueryHookOptions, queryHook } from '../react/queries';
import { useScreenFocusEnabled } from '../react/screenFocus';
import { houseHistoryImportStatus, invalidateHouseHistory, readWholeHistoryRange } from './index';

const historyRead = api.house.history;
const energyRead = api.house.energy;
const energyPicksRead = api.house['energy.picks'];
const energyCandidatesRead = api.house['energy.candidates'];
const energyPicksSet = api.house['energy.picks.set'];
const importStart = api.house['history.import'];
const importsList = api.house['history.imports'];
/** How often a running import is looked at again. */
const IMPORT_POLL_MS = 3_000;

function okOrThrow<T>(res: CommitResult<T>): T {
  if (res.status !== 'ok') throw new Error(`Unexpected ${res.status} response from house history`);
  return res.data;
}

const useEnergyReadRaw = queryHook(energyRead);
const useImportsListRaw = queryHook(importsList);

export interface HouseCapabilityHistoryQuery {
  range?: HouseHistoryRange;
  from?: string;
  to?: string;
  resolution?: HouseHistoryResolutionQuery;
}

/** The page size the history card asks for: the most a page may hold, so a range takes few reads. */
const HISTORY_PAGE_LIMIT = 400;

/**
 * Reads a capability's history over a whole range, every page of it, so the chart ends at now; the summary is the
 * range's own. Pass null burrow/capabilityId to wait.
 */
export function useHouseCapabilityHistory(
  burrow: string | null | undefined,
  capabilityId: string | null | undefined,
  query: HouseCapabilityHistoryQuery = {},
  options: { enabled?: boolean } = {},
) {
  const { client } = useWhombat();
  const pageQuery = { ...query, limit: HISTORY_PAGE_LIMIT };
  const queryKey = endpointKey(historyRead, {
    params: { burrow: burrow ?? '', capabilityId: capabilityId ?? '' },
    query: pageQuery,
  });
  const enabled = useScreenFocusEnabled(options.enabled, queryKey);
  return useQuery<HouseCapabilityHistoryResponse, Error>({
    queryKey,
    enabled,
    retry: false,
    staleTime: 60_000,
    queryFn:
      burrow && capabilityId
        ? ({ signal }) =>
            readWholeHistoryRange(async (cursor) =>
              okOrThrow(
                await client.request(historyRead, {
                  params: { burrow, capabilityId },
                  query: { ...pageQuery, ...(cursor ? { cursor } : {}) },
                  signal,
                } as CallInput<typeof historyRead>),
              ),
            )
        : skipToken,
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
  query: { deviceId?: string; limit?: number; cursor?: string } = {},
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

/** Reads the house's energy meter picks, current suggestions, and origin (owner only). */
export function useHouseEnergyPicks(burrow: string | null | undefined, options?: { enabled?: boolean }) {
  const { client } = useWhombat();
  const queryKey = endpointKey(energyPicksRead, { params: { burrow: burrow ?? '' } });
  const enabled = useScreenFocusEnabled(Boolean(burrow) && (options?.enabled ?? true), queryKey);
  return useQuery<HouseEnergyPicksResponse, Error>({
    queryKey,
    enabled,
    retry: false,
    staleTime: 30_000,
    queryFn: burrow
      ? async ({ signal }) => okOrThrow(await client.request(energyPicksRead, { params: { burrow }, signal }))
      : skipToken,
  });
}

/** Paged kWh meter candidates the owner may assign to energy roles, searchable on the box. */
export function useHouseEnergyCandidates(
  burrow: string | null | undefined,
  filter: HouseEnergyCandidatesFilter,
  q?: string,
  options?: { enabled?: boolean },
) {
  const { client } = useWhombat();
  const params = { burrow: burrow ?? '' };
  const trimmed = q?.trim() || undefined;
  const baseQuery = { filter, ...(trimmed ? { q: trimmed } : {}) };
  const query = useInfiniteQuery<
    HouseEnergyCandidatesResponse,
    Error,
    InfiniteData<HouseEnergyCandidatesResponse, string | undefined>,
    readonly unknown[],
    string | undefined
  >({
    queryKey: [...endpointKey(energyCandidatesRead, { params, query: baseQuery }), 'pages'],
    enabled: Boolean(burrow) && (options?.enabled ?? true),
    retry: false,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
    initialPageParam: undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    queryFn: async ({ pageParam, signal }) =>
      okOrThrow(
        await client.request(energyCandidatesRead, {
          params,
          query: { ...baseQuery, ...(pageParam ? { cursor: pageParam } : {}) },
          signal,
        }),
      ),
  });
  const candidates = query.data ? query.data.pages.flatMap((p) => p.candidates) : [];
  return {
    candidates,
    total: query.data?.pages[0]?.total ?? candidates.length,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error,
    hasMore: query.hasNextPage,
    more: () => {
      if (!query.isFetching && query.hasNextPage) void query.fetchNextPage({ cancelRefetch: false });
    },
  };
}

/** Saves the owner's energy meter picks or resets them to suggestions (owner only). */
export function useHouseEnergyPicksSet(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<HouseEnergyPicksResponse, Error, HouseEnergyPicksSetBody>({
    mutationFn: async (body) => okOrThrow(await client.request(energyPicksSet, { params: { burrow }, body })),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.scope('house.energy.picks') });
      void qc.invalidateQueries({ queryKey: queryKeys.scope('house.energy.candidates') });
      void qc.invalidateQueries({ queryKey: queryKeys.scope('house.energy') });
    },
  });
}
