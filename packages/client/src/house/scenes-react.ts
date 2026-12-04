/**
 * React Query hooks for Whombat scenes (`@whombat/client/house/react`):
 *
 * - `useHouseScenesList`: every scene this viewer may see and run (`house.scenes`, read page by page to the end).
 * - `useHouseScenesAvailable`: whether this box lets this viewer list and run scenes (a member's from a later box).
 * - `useHouseSceneRun`: runs a scene or a room's All off (`house.scene.run`, never resent: one run per tap).
 * - `useHouseSceneRunner`: runs scenes one tap at a time on a page and says how each run went.
 * - `useHouseSceneSave` and `useHouseSceneRemove`: the owner's editor (`house.scene.set`, `house.scene.remove`).
 */
import { type InfiniteData, useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { api, type HouseSceneSetBody, type HouseScenesPageResponse } from '@whombat/core/contracts';
import type { HouseSceneRunResult } from '@whombat/core/domain';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { CommitResult, ResponseData } from '../http/types';
import { invalidateHouseQueries } from '../query/house';
import { endpointKey } from '../query/keys';
import { useSessionProtocol, useWhombat } from '../react/context';
import { useMyRole } from '../react/members';
import { houseSceneErrorMessage, houseSceneOutcomeMessage, houseScenesAvailable } from './scenes';

const h = api.house;

function okOrThrow<T>(result: CommitResult<T>): T {
  if (result.status === 'ok') return result.data;
  throw new Error(result.status === 'blocked' ? result.message : 'That needs an approval first.');
}

/**
 * Every scene the viewer may see, read to the end: the owner's list leaves out each room's All off
 * (`includeBuiltIn: false`); a room's own list passes `roomId`.
 */
export function useHouseScenesList(
  burrow: string | null | undefined,
  opts?: { roomId?: string | null; includeBuiltIn?: boolean; enabled?: boolean },
) {
  const { client } = useWhombat();
  const available = useHouseScenesAvailable(burrow);
  const enabled = Boolean(burrow) && available && (opts?.enabled ?? true);
  const params = { burrow: burrow ?? '' };
  const baseQuery = {
    ...(opts?.roomId ? { roomId: opts.roomId } : {}),
    includeBuiltIn: opts?.includeBuiltIn ?? true,
    limit: 100,
  };
  const query = useInfiniteQuery<
    HouseScenesPageResponse,
    Error,
    InfiniteData<HouseScenesPageResponse, string | undefined>,
    readonly unknown[],
    string | undefined
  >({
    queryKey: [...endpointKey(h.scenes, { params, query: baseQuery }), 'pages'],
    enabled,
    retry: false,
    staleTime: 30_000,
    initialPageParam: undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    queryFn: async ({ pageParam, signal }) =>
      okOrThrow(
        await client.request(h.scenes, {
          params,
          query: { ...baseQuery, ...(pageParam ? { cursor: pageParam } : {}) },
          signal,
        }),
      ),
  });
  // The list is short (a house keeps at most 100 scenes): read every page, so counts and the editor see them all.
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage({ cancelRefetch: false });
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);
  const first = query.data?.pages[0] ?? null;
  const scenes = query.data ? query.data.pages.flatMap((p) => p.scenes) : [];
  return {
    available,
    scenes,
    total: first?.totalScenes ?? scenes.length,
    isLoading: query.isLoading,
    error: query.error,
    refetch: query.refetch,
  };
}

/** Whether this viewer may list and run scenes on this box: false until their role is known. */
export function useHouseScenesAvailable(burrow: string | null | undefined): boolean {
  const protocol = useSessionProtocol();
  const role = useMyRole(burrow);
  return role.known && houseScenesAvailable(protocol, role.role);
}

/** Runs a scene (`house.scene.run`). One request per tap: the receipt answers a repeat, never the devices twice. */
export function useHouseSceneRun(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<HouseSceneRunResult, Error, { sceneId: string }>({
    retry: false,
    mutationFn: async (body) => okOrThrow(await client.request(h['scene.run'], { params: { burrow }, body })),
    onSettled: () => {
      invalidateHouseQueries(qc, ['house.overview', 'house.room']);
    },
  });
}

/** How long after a scene ran a tap on it again is left alone. */
export const SCENE_RAN_QUIET_MS = 3000;

/**
 * Runs scenes from a page's tiles and rows: a scene already on its way, or that just ran, ignores another tap, and each
 * run ends in one short message for the page's toast.
 */
export function useHouseSceneRunner(burrow: string, locale: string, onMessage: (message: string) => void) {
  const run = useHouseSceneRun(burrow);
  const available = useHouseScenesAvailable(burrow);
  // The ref answers a second tap that lands before the page draws again; the state redraws the busy button.
  const running = useRef<Set<string>>(new Set());
  // When each scene last ran: its devices are still switching and its message still shows, so a tap then is the same
  // wish again, not a second run.
  const ranAt = useRef<Map<string, number>>(new Map());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const { mutateAsync } = run;
  const start = useCallback(
    async (sceneId: string, name: string) => {
      if (running.current.has(sceneId)) return;
      const ran = ranAt.current.get(sceneId);
      if (ran !== undefined && Date.now() - ran < SCENE_RAN_QUIET_MS) return;
      running.current.add(sceneId);
      setBusy(new Set(running.current));
      try {
        const result = await mutateAsync({ sceneId });
        ranAt.current.set(sceneId, Date.now());
        onMessage(houseSceneOutcomeMessage(result, name, locale).message);
      } catch (err) {
        onMessage(houseSceneErrorMessage(err, locale));
      } finally {
        running.current.delete(sceneId);
        setBusy(new Set(running.current));
      }
    },
    [mutateAsync, onMessage, locale],
  );
  return { available, run: start, busy: (sceneId: string) => busy.has(sceneId) };
}

export type HouseSceneRunner = ReturnType<typeof useHouseSceneRunner>;

/** Saves a scene (`house.scene.set`, owner only) and refreshes every place scenes show. */
export function useHouseSceneSave(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<ResponseData<(typeof h)['scene.set']>, Error, HouseSceneSetBody>({
    retry: false,
    mutationFn: async (body) => okOrThrow(await client.request(h['scene.set'], { params: { burrow }, body })),
    onSettled: () => {
      invalidateHouseQueries(qc, ['house.scenes', 'house.overview', 'house.room']);
    },
  });
}

/** Deletes a scene (`house.scene.remove`, owner only); the box takes it off every For you row too. */
export function useHouseSceneRemove(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<ResponseData<(typeof h)['scene.remove']>, Error, { sceneId: string }>({
    retry: false,
    mutationFn: async (body) =>
      okOrThrow(await client.request(h['scene.remove'], { params: { burrow }, body })),
    onSettled: () => {
      invalidateHouseQueries(qc, ['house.scenes', 'house.overview', 'house.room']);
    },
  });
}
