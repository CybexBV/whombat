/**
 * React hooks for bringing Home Assistant’s automations into Whombat (`house.haAutomations.*`, minor 56).
 * Works in both React DOM (web) and React Native (phone).
 *
 * - `useHouseHaAutomations` / `useHouseHaAutomationsInfinite`: the proposal, paged, with counts.
 * - `useHouseHaAutomationDetail`: one item’s page (pass `target: null` until the owner opens one).
 * - `useRefreshHouseHaAutomations`: reads Home Assistant again.
 * - `useImportHouseHaAutomations`: brings picks over, each automation off.
 * - `useSetHouseHaAutomationEnabled`: turns a brought-over automation on or off.
 * - `useSwitchOffHaAutomation`: switches Home Assistant’s original off, or records the owner did it there.
 * - `useRemoveHouseHaAutomation`: removes a brought-over item.
 * - `useHouseHaAlarmPanelSupported` / `useSetHouseHaAlarmPanel`: says a Home Assistant alarm panel is Whombat's alarm.
 */
import { type InfiniteData, useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type {
  HouseHaAutomationsReadResponse,
  HouseHaItemKind,
  HouseHaKindFilter,
  HouseHaStatusFilter,
} from '@whombat/core';
import {
  api,
  type HouseHaAlarmPanelBody,
  type HouseHaAlarmPanelResponse,
  type HouseHaAutomationRemoveBody,
  type HouseHaAutomationRemoveResponse,
  type HouseHaAutomationSetEnabledBody,
  type HouseHaAutomationSetEnabledResponse,
  type HouseHaAutomationSwitchOffHaBody,
  type HouseHaAutomationSwitchOffHaResponse,
  type HouseHaAutomationsImportBody,
  type HouseHaAutomationsImportResponse,
  type HouseHaAutomationsRefreshBody,
  type HouseHaAutomationsRefreshResponse,
} from '@whombat/core/contracts';
import {
  HOUSE_ALARM_MOVE_MINOR,
  HOUSE_HA_AUTOMATIONS_MINOR,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { invalidateHouseMoves } from '../house-moving/index';
import type { CallInput, CommitResult } from '../http/types';
import { invalidateHouseQueries } from '../query/house';
import { infiniteEndpointKey } from '../query/keys';
import { useSessionProtocol, useWhombat } from '../react/context';
import { type QueryHookOptions, queryHook } from '../react/queries';
import { invalidateHouseHaAutomations } from './index';

const haRead = api.house['haAutomations.read'];
const haDetail = api.house['haAutomations.detail'];
const haRefresh = api.house['haAutomations.refresh'];
const haImport = api.house['haAutomations.import'];
const haSetEnabled = api.house['haAutomations.setEnabled'];
const haSwitchOff = api.house['haAutomations.switchOffHa'];
const haRemove = api.house['haAutomations.remove'];
const haAlarmPanel = api.house['haAutomations.alarmPanel'];

function okOrThrow<T>(res: CommitResult<T>): T {
  if (res.status !== 'ok') throw new Error(`Unexpected ${res.status} response from house automations`);
  return res.data;
}

/** Whether this box knows bringing Home Assistant's automations over (session minor 56); REST answers for itself. */
export function useHouseHaAutomationsSupported(): boolean {
  const { client } = useWhombat();
  const protocol = useSessionProtocol();
  return !client.session || protocolAtLeast(protocol, HOUSE_HA_AUTOMATIONS_MINOR);
}

const useReadRaw = queryHook(haRead);
const useDetailRaw = queryHook(haDetail);

export interface HouseHaAutomationsQuery {
  sourceId?: string;
  kind?: HouseHaKindFilter;
  status?: HouseHaStatusFilter;
  q?: string;
  cursor?: string;
  limit?: number;
}

/** One page of the proposal with its counts. Pass a null burrow to wait. */
export function useHouseHaAutomations(
  burrow: string | null | undefined,
  query: HouseHaAutomationsQuery = {},
  options?: QueryHookOptions<typeof haRead>,
) {
  return useReadRaw(burrow ? { params: { burrow }, query: { kind: 'all', status: 'all', ...query } } : null, {
    retry: false,
    staleTime: 30_000,
    ...options,
  });
}

/** The proposal, cursor-paged, for a list that loads more as the owner scrolls. */
export function useHouseHaAutomationsInfinite(
  burrow: string | null | undefined,
  query: Omit<HouseHaAutomationsQuery, 'cursor'> = {},
  options?: { enabled?: boolean },
) {
  const { client } = useWhombat();
  const enabled = Boolean(burrow) && (options?.enabled ?? true);
  const fullQuery = { kind: 'all' as const, status: 'all' as const, ...query };
  return useInfiniteQuery<
    HouseHaAutomationsReadResponse,
    Error,
    InfiniteData<HouseHaAutomationsReadResponse, string | undefined>,
    readonly unknown[],
    string | undefined
  >({
    queryKey: infiniteEndpointKey(haRead, { params: { burrow: burrow ?? '' }, query: fullQuery }),
    enabled,
    retry: false,
    staleTime: 30_000,
    initialPageParam: undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    queryFn: async ({ signal, pageParam }) => {
      if (!burrow) throw new Error('burrow is required');
      const res = await client.request(haRead, {
        params: { burrow },
        query: { ...fullQuery, ...(pageParam ? { cursor: pageParam } : {}) },
        signal,
      } as CallInput<typeof haRead>);
      return okOrThrow(res);
    },
  });
}

export interface HouseHaAutomationTarget {
  sourceId?: string;
  kind: HouseHaItemKind;
  haEntityId: string;
}

/** One item’s full page: translation, changes, reasons and what was brought over. */
export function useHouseHaAutomationDetail(
  burrow: string | null | undefined,
  target: HouseHaAutomationTarget | null | undefined,
  options?: QueryHookOptions<typeof haDetail>,
) {
  return useDetailRaw(burrow && target ? { params: { burrow }, query: target } : null, {
    retry: false,
    staleTime: 30_000,
    ...options,
  });
}

/** Reads Home Assistant’s automations, scripts, scenes and helpers again. */
export function useRefreshHouseHaAutomations(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<HouseHaAutomationsRefreshResponse, Error, HouseHaAutomationsRefreshBody | undefined>({
    mutationFn: async (body) =>
      okOrThrow(await client.request(haRefresh, { params: { burrow }, body: body ?? {} })),
    onSuccess: () => invalidateHouseHaAutomations(qc),
  });
}

/** Brings the owner’s picks over; each automation starts off. */
export function useImportHouseHaAutomations(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<HouseHaAutomationsImportResponse, Error, HouseHaAutomationsImportBody>({
    mutationFn: async (body) => okOrThrow(await client.request(haImport, { params: { burrow }, body })),
    onSuccess: () => invalidateHouseHaAutomations(qc),
  });
}

/**
 * Turns a brought-over automation on or off; the reply says whether to offer switching Home Assistant’s off. A move
 * waiting for Whombat's copy offers that next, so the moves are read again too, also after a lost answer.
 */
export function useSetHouseHaAutomationEnabled(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<HouseHaAutomationSetEnabledResponse, Error, HouseHaAutomationSetEnabledBody>({
    mutationFn: async (body) => okOrThrow(await client.request(haSetEnabled, { params: { burrow }, body })),
    onSettled: () => {
      invalidateHouseHaAutomations(qc);
      invalidateHouseMoves(qc);
    },
  });
}

/**
 * Switches Home Assistant’s original off (`confirmManual: true` when the owner did it there). A move that holds the
 * automation records it too, so its moves are read again, also after a refusal or a lost answer.
 */
export function useSwitchOffHaAutomation(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<HouseHaAutomationSwitchOffHaResponse, Error, HouseHaAutomationSwitchOffHaBody>({
    mutationFn: async (body) => okOrThrow(await client.request(haSwitchOff, { params: { burrow }, body })),
    onSettled: () => {
      invalidateHouseHaAutomations(qc);
      invalidateHouseMoves(qc);
    },
  });
}

/** Removes a brought-over automation, script, scene or helper. */
export function useRemoveHouseHaAutomation(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<HouseHaAutomationRemoveResponse, Error, HouseHaAutomationRemoveBody>({
    mutationFn: async (body) => okOrThrow(await client.request(haRemove, { params: { burrow }, body })),
    onSuccess: () => invalidateHouseHaAutomations(qc),
  });
}

/** Whether this box can stand Whombat's alarm in for a Home Assistant alarm panel (`HOUSE_ALARM_MOVE_MINOR`). */
export function useHouseHaAlarmPanelSupported(): boolean {
  const { client } = useWhombat();
  const protocol = useSessionProtocol();
  return !client.session || protocolAtLeast(protocol, HOUSE_ALARM_MOVE_MINOR);
}

/**
 * Says whether Whombat's alarm stands in for a Home Assistant alarm panel. The list is read again (items follow the
 * panel), and so are the alarm's settings, which keep the panels.
 */
export function useSetHouseHaAlarmPanel(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<HouseHaAlarmPanelResponse, Error, HouseHaAlarmPanelBody>({
    mutationFn: async (body) => okOrThrow(await client.request(haAlarmPanel, { params: { burrow }, body })),
    onSettled: () => {
      invalidateHouseHaAutomations(qc);
      invalidateHouseQueries(qc, ['house.alarm.get'], { cancelRefetch: false });
    },
  });
}
