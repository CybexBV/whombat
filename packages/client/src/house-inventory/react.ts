/**
 * React hooks for Whombat House's Home Assistant inventory (`house.inventory.*`, minor 47).
 * Works in both React DOM (web) and React Native (phone).
 *
 * - `useHouseInventory` / `useHouseInventoryInfinite`: paged inventory read + top counts.
 * - `useHouseInventoryRelated`: on-demand `search/related` lookup when the owner opens one device.
 * - `useRefreshHouseInventory`: triggers a fresh read from Home Assistant.
 * - `useSetHouseInventoryToken`: gives a short-lived admin token (never cached) or drops it (`token: null`).
 * - `useDecideHouseInventory`: saves or clears the owner's decision (`keep_in_ha`, `drop`, or `null`).
 * - `useDropInventoryTokenOnClose`: drops any held admin token when the owner leaves the inventory section.
 */
import { type InfiniteData, useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  HouseInventoryReadResponse,
  HouseInventorySection,
  HouseInventoryStatusFilter,
  HouseInventoryTakeoverFilter,
} from '@whombat/core';
import {
  api,
  type HouseInventoryDecideBody,
  type HouseInventoryDecideResponse,
  type HouseInventoryRefreshBody,
  type HouseInventoryRefreshResponse,
  type HouseInventoryTokenBody,
  type HouseInventoryTokenResponse,
} from '@whombat/core/contracts';
import { useEffect, useRef } from 'react';
import type { CallInput, CommitResult } from '../http/types';
import { infiniteEndpointKey } from '../query/keys';
import { useWhombat } from '../react/context';
import { type QueryHookOptions, queryHook } from '../react/queries';
import { invalidateHouseInventory } from './index';

const invRead = api.house['inventory.read'];
const invRefresh = api.house['inventory.refresh'];
const invToken = api.house['inventory.token'];
const invDecide = api.house['inventory.decide'];
const invRelated = api.house['inventory.related'];

function okOrThrow<T>(res: CommitResult<T>): T {
  if (res.status !== 'ok') throw new Error(`Unexpected ${res.status} response from house inventory`);
  return res.data;
}

const useInventoryReadRaw = queryHook(invRead);
const useInventoryRelatedRaw = queryHook(invRelated);

export interface HouseInventoryReadQuery {
  sourceId?: string;
  section?: HouseInventorySection;
  integrationKey?: string;
  takeover?: HouseInventoryTakeoverFilter;
  status?: HouseInventoryStatusFilter;
  q?: string;
  cursor?: string;
  limit?: number;
}

/** Reads one page of the stored Home Assistant inventory with summary counts. Pass null burrow to wait. */
export function useHouseInventory(
  burrow: string | null | undefined,
  query: HouseInventoryReadQuery = {},
  options?: QueryHookOptions<typeof invRead>,
) {
  return useInventoryReadRaw(burrow ? { params: { burrow }, query } : null, {
    retry: false,
    staleTime: 30_000,
    ...options,
  });
}

/** Cursor-paged infinite query for walking any section (or one large integration's devices). */
export function useHouseInventoryInfinite(
  burrow: string | null | undefined,
  query: Omit<HouseInventoryReadQuery, 'cursor'> = {},
  options?: { enabled?: boolean },
) {
  const { client } = useWhombat();
  const enabled = Boolean(burrow) && (options?.enabled ?? true);
  return useInfiniteQuery<
    HouseInventoryReadResponse,
    Error,
    InfiniteData<HouseInventoryReadResponse, string | undefined>,
    readonly unknown[],
    string | undefined
  >({
    queryKey: infiniteEndpointKey(invRead, { params: { burrow: burrow ?? '' }, query }),
    enabled,
    retry: false,
    staleTime: 30_000,
    initialPageParam: undefined,
    getNextPageParam: (last) => last.page.nextCursor ?? undefined,
    queryFn: async ({ signal, pageParam }) => {
      if (!burrow) throw new Error('burrow is required');
      const res = await client.request(invRead, {
        params: { burrow },
        query: { ...query, ...(pageParam ? { cursor: pageParam } : {}) },
        signal,
      } as CallInput<typeof invRead>);
      return okOrThrow(res);
    },
  });
}

export interface HouseInventoryRelatedTarget {
  sourceId?: string;
  haDeviceId?: string;
  entityId?: string;
}

/**
 * Reads what depends on one device or standalone entity (`search/related`, Whombat automations,
 * Apple Home bridges). Pass `target: null` until the owner opens a specific device.
 */
export function useHouseInventoryRelated(
  burrow: string | null | undefined,
  target: HouseInventoryRelatedTarget | null | undefined,
  options?: QueryHookOptions<typeof invRelated>,
) {
  const ready = Boolean(burrow && target && (target.haDeviceId || target.entityId));
  return useInventoryRelatedRaw(ready && burrow && target ? { params: { burrow }, query: target } : null, {
    retry: false,
    staleTime: 60_000,
    ...options,
  });
}

/** Refreshes the inventory from Home Assistant (using a held admin token if present, else non-admin). */
export function useRefreshHouseInventory(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<HouseInventoryRefreshResponse, Error, HouseInventoryRefreshBody | undefined>({
    mutationFn: async (body) =>
      okOrThrow(
        await client.request(invRefresh, {
          params: { burrow },
          body: body ?? {},
        }),
      ),
    onSuccess: () => {
      invalidateHouseInventory(qc);
    },
  });
}

/**
 * Stores a sealed short-lived Home Assistant admin token (`token: string`) or drops it (`token: null`). The mutation
 * keeps what it sent as its variables, so it is never kept after it ends (`gcTime: 0`) and a screen calls `reset()`
 * once it is sent.
 */
export function useSetHouseInventoryToken(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<HouseInventoryTokenResponse, Error, HouseInventoryTokenBody>({
    gcTime: 0,
    mutationFn: async (body) =>
      okOrThrow(
        await client.request(invToken, {
          params: { burrow },
          body,
        }),
      ),
    onSuccess: () => {
      invalidateHouseInventory(qc);
    },
  });
}

/** Records or clears the owner's decision (`keep_in_ha`, `drop`, or `null`) for an inventory item. */
export function useDecideHouseInventory(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<HouseInventoryDecideResponse, Error, HouseInventoryDecideBody>({
    mutationFn: async (body) =>
      okOrThrow(
        await client.request(invDecide, {
          params: { burrow },
          body,
        }),
      ),
    onSuccess: () => {
      invalidateHouseInventory(qc);
    },
  });
}

/**
 * Drops any held Home Assistant admin token automatically when the inventory view actually closes,
 * enforcing the "dropped when the owner closes the inventory or after 24 hours" rule while ignoring
 * React Strict Mode's simulated mount -> unmount -> remount cycle. Always sends the idempotent drop
 * on real close (harmless when no token is held, avoiding any race if the owner closes right after
 * submitting a token).
 */
export function useDropInventoryTokenOnClose(
  burrow: string | null | undefined,
  sourceId?: string | null,
  _hasAdminToken?: boolean,
): void {
  const { client } = useWhombat();
  const stateRef = useRef({ burrow, sourceId });
  stateRef.current = { burrow, sourceId };
  const dropTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (dropTimerRef.current !== null) {
      clearTimeout(dropTimerRef.current);
      dropTimerRef.current = null;
    }
    return () => {
      const cur = stateRef.current;
      if (!cur.burrow) return;
      const targetBurrow = cur.burrow;
      const targetSourceId = cur.sourceId;
      dropTimerRef.current = setTimeout(() => {
        dropTimerRef.current = null;
        void client
          .request(invToken, {
            params: { burrow: targetBurrow },
            body: {
              ...(targetSourceId ? { sourceId: targetSourceId } : {}),
              token: null,
            },
          })
          .catch(() => undefined);
      }, 0);
    };
  }, [client]);
}
