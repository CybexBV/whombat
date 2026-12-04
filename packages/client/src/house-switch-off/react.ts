/**
 * React hooks for Whombat House without Home Assistant (`house.ha.*`, owner only). Work in React DOM (web) and React
 * Native (phone).
 *
 * - `useHouseHaNeeds`: what still needs the house's Home Assistant, all pages read one after another.
 * - `usePauseHouseHa`: pauses Home Assistant (a fresh read is saved first) or resumes it.
 * - `useRemoveHouseHa`: removes it once nothing needs it, or removes the devices kept from it.
 */
import { type InfiniteData, useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  HouseHaNeedsResponse,
  HouseHaPauseBody,
  HouseHaPauseResponse,
  HouseHaRemoveBody,
  HouseHaRemoveResponse,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import type { CallInput, CommitResult } from '../http/types';
import { infiniteEndpointKey } from '../query/keys';
import { useWhombat } from '../react/context';
import { invalidateHouseSwitchOff } from './index';

const needsRead = api.house['ha.needs'];
const pauseOp = api.house['ha.pause'];
const removeOp = api.house['ha.remove'];

function okOrThrow<T>(res: CommitResult<T>): T {
  if (res.status !== 'ok') throw new Error(`Unexpected ${res.status} response from House`);
  return res.data;
}

/**
 * The list for one Home Assistant source (the first when none is given), paged by the server; `fetchNextPage` reads
 * the next. Pass a null burrow to wait.
 */
export function useHouseHaNeeds(
  burrow: string | null | undefined,
  query: { sourceId?: string | null } = {},
  options?: { enabled?: boolean },
) {
  const { client } = useWhombat();
  const enabled = Boolean(burrow) && (options?.enabled ?? true);
  const sourceId = query.sourceId ?? undefined;
  const q = sourceId ? { sourceId } : {};
  return useInfiniteQuery<
    HouseHaNeedsResponse,
    Error,
    InfiniteData<HouseHaNeedsResponse, string | undefined>,
    readonly unknown[],
    string | undefined
  >({
    queryKey: infiniteEndpointKey(needsRead, { params: { burrow: burrow ?? '' }, query: q }),
    enabled,
    retry: false,
    staleTime: 15_000,
    initialPageParam: undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    queryFn: async ({ signal, pageParam }) => {
      if (!burrow) throw new Error('burrow is required');
      const res = await client.request(needsRead, {
        params: { burrow },
        query: { ...q, ...(pageParam ? { cursor: pageParam } : {}) },
        signal,
      } as CallInput<typeof needsRead>);
      return okOrThrow(res);
    },
  });
}

/** Pauses Home Assistant (`paused: true`) or resumes it. */
export function usePauseHouseHa(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<HouseHaPauseResponse, Error, HouseHaPauseBody>({
    mutationFn: async (body) => okOrThrow(await client.request(pauseOp, { params: { burrow }, body })),
    onSettled: () => invalidateHouseSwitchOff(qc),
  });
}

/** Removes Home Assistant (refused, naming what still needs it, until nothing does), or a source kept from it. */
export function useRemoveHouseHa(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<HouseHaRemoveResponse, Error, HouseHaRemoveBody>({
    mutationFn: async (body) => okOrThrow(await client.request(removeOp, { params: { burrow }, body })),
    onSettled: () => invalidateHouseSwitchOff(qc),
  });
}
