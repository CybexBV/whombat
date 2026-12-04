/**
 * React hooks for House settings → Apple Home (`house.appleHome*`, session minor 55, the owner's), web and phone.
 *
 * The setup code lets any Apple device near the house pair with it, so no hook keeps it in the query cache: the page's
 * read is kept without it, and `useHouseAppleHomeCode` and `useHouseAppleHomeReset` hand it to the screen that asked,
 * which holds it only while it shows it.
 */
import {
  type InfiniteData,
  keepPreviousData,
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type { HouseAppleHomePairing } from '@whombat/core';
import {
  api,
  type HouseAppleHomeDevicesFilter,
  type HouseAppleHomeDevicesResponse,
  type HouseAppleHomeResponse,
  type HouseAppleHomeSetBody,
  type HouseAppleHomeSetResponse,
} from '@whombat/core/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CommitResult } from '../http/types';
import { endpointKey, queryKeys } from '../query/keys';
import { useWhombat } from '../react/context';
import { appleHomePollMs } from './appleHome';

const h = api.house;

function okOrThrow<T>(result: CommitResult<T>): T {
  if (result.status === 'ok') return result.data;
  throw new Error(result.status === 'blocked' ? result.message : 'That needs an approval first.');
}

/** Reads Apple Home's page again: on or off, the picks, the status and the devices. */
export function invalidateHouseAppleHome(qc: QueryClient): void {
  for (const id of ['house.appleHome', 'house.appleHome.devices', 'house.appleHome.fromHa'] as const) {
    void qc.invalidateQueries({ queryKey: queryKeys.scope(id) });
  }
}

/**
 * The page without the setup code: whether it is on, the picks, the bridge's status and the 149 limit. `poll` reads
 * the status again while the page is open (soon while the bridge starts or failed, now and then while it runs); the
 * settings row doesn't poll.
 */
export function useHouseAppleHome(
  burrow: string | null | undefined,
  options?: { enabled?: boolean; poll?: boolean },
) {
  const { client } = useWhombat();
  return useQuery<HouseAppleHomeResponse>({
    queryKey: endpointKey(h.appleHome, { params: { burrow: burrow ?? '' } }),
    enabled: Boolean(burrow) && (options?.enabled ?? true),
    refetchInterval: options?.poll ? (query) => appleHomePollMs(query.state.data) : false,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const data = okOrThrow(await client.request(h.appleHome, { params: { burrow: burrow ?? '' }, signal }));
      return { ...data, bridge: { ...data.bridge, pairing: null } };
    },
  });
}

/**
 * The setup code, read when the owner asks to see it and held only by the screen while it shows it: never in the
 * query cache, and gone when the screen hides it or closes.
 */
export function useHouseAppleHomeCode(burrow: string) {
  const { client } = useWhombat();
  const [pairing, setPairing] = useState<HouseAppleHomePairing | null>(null);
  const [isPending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const show = useCallback(async () => {
    setPending(true);
    setError(null);
    try {
      const data = okOrThrow(
        await client.request(h.appleHome, { params: { burrow }, query: { code: true } }),
      );
      if (live.current) setPairing(data.bridge.pairing);
    } catch (err) {
      if (live.current) setError(err);
    } finally {
      if (live.current) setPending(false);
    }
  }, [client, burrow]);
  const hide = useCallback(() => setPairing(null), []);
  return { pairing, show, hide, isPending, error, set: setPairing };
}

/** Turns Apple Home on or off and/or saves the picks. */
export function useHouseAppleHomeSet(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<HouseAppleHomeSetResponse, Error, HouseAppleHomeSetBody>({
    mutationFn: async (body) =>
      okOrThrow(await client.request(h['appleHome.set'], { params: { burrow }, body })),
    onSettled: () => invalidateHouseAppleHome(qc),
  });
}

/** The devices the owner can pick, a page at a time, searched on the box. */
export function useHouseAppleHomeDevices(
  burrow: string | null | undefined,
  filter: HouseAppleHomeDevicesFilter,
  q?: string,
  options?: { enabled?: boolean },
) {
  const { client } = useWhombat();
  const params = { burrow: burrow ?? '' };
  const trimmed = q?.trim() || undefined;
  const baseQuery = { filter, ...(trimmed ? { q: trimmed } : {}) };
  const query = useInfiniteQuery<
    HouseAppleHomeDevicesResponse,
    Error,
    InfiniteData<HouseAppleHomeDevicesResponse, string | undefined>,
    readonly unknown[],
    string | undefined
  >({
    queryKey: [...endpointKey(h['appleHome.devices'], { params, query: baseQuery }), 'pages'],
    enabled: Boolean(burrow) && (options?.enabled ?? true),
    retry: false,
    staleTime: 30_000,
    placeholderData: keepPreviousData,
    initialPageParam: undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    queryFn: async ({ pageParam, signal }) =>
      okOrThrow(
        await client.request(h['appleHome.devices'], {
          params,
          query: { ...baseQuery, ...(pageParam ? { cursor: pageParam } : {}) },
          signal,
        }),
      ),
  });
  const devices = query.data ? query.data.pages.flatMap((p) => p.devices) : [];
  return {
    devices,
    total: query.data?.pages[0]?.total ?? devices.length,
    isLoading: query.isLoading,
    isFetching: query.isFetching,
    error: query.error,
    hasMore: query.hasNextPage,
    more: () => {
      if (!query.isFetching && query.hasNextPage) void query.fetchNextPage({ cancelRefetch: false });
    },
  };
}

/** What Home Assistant's own bridge showed in Apple Home, as picks to start with. */
export function useHouseAppleHomeFromHa(burrow: string | null | undefined, options?: { enabled?: boolean }) {
  const { client } = useWhombat();
  return useQuery({
    queryKey: endpointKey(h['appleHome.fromHa'], { params: { burrow: burrow ?? '' } }),
    enabled: Boolean(burrow) && (options?.enabled ?? true),
    retry: false,
    staleTime: 60_000,
    queryFn: async ({ signal }) =>
      okOrThrow(await client.request(h['appleHome.fromHa'], { params: { burrow: burrow ?? '' }, signal })),
  });
}

/**
 * Makes a new bridge with a new setup code, unpairing every Apple device. Never sent again by itself; the new code goes
 * to `onPairing` and never into the mutation's kept result.
 */
export function useHouseAppleHomeReset(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<
    HouseAppleHomeSetResponse['bridge'],
    Error,
    { onPairing: (pairing: HouseAppleHomePairing | null) => void }
  >({
    gcTime: 0,
    retry: false,
    mutationFn: async ({ onPairing }) => {
      const data = okOrThrow(await client.request(h['appleHome.reset'], { params: { burrow }, body: {} }));
      onPairing(data.pairing);
      return { ...data.bridge, pairing: null };
    },
    onSettled: () => invalidateHouseAppleHome(qc),
  });
}
