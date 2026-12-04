/**
 * React hooks for moving a device off Home Assistant (`house.move.*`, minor 57), owner only. Works in both
 * React DOM (web) and React Native (phone).
 *
 * - `useHouseMoveMatches`: devices Home Assistant and a native integration both report, matched by identifiers only.
 * - `useHouseMovePreview`: what a move would take over, leave behind and touch, and what stops it.
 * - `useHouseMoves` / `useHouseMove`: the saved moves and one move with its steps.
 * - `usePrepareHouseMove`, `useSwitchHouseMove`, `useCheckHouseMove`, `useConfirmHouseMove`, `useMoveBackHouseMove`:
 *   the steps, each one commit on the box.
 * Switching off a Home Assistant automation a move holds is `useSwitchOffHaAutomation` in
 * `@whombat/client/house-ha-automations/react`: the move records it too.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { HouseMoveRecord, HouseMoveScope } from '@whombat/core';
import { api, type HouseMovePrepareBody } from '@whombat/core/contracts';
import { HOUSE_HEATING_MOVES_MINOR, HOUSE_MOVING_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import type { CommitResult } from '../http/types';
import { useSessionProtocol, useWhombat } from '../react/context';
import { type QueryHookOptions, queryHook } from '../react/queries';
import { invalidateHouseMoves } from './index';

const matchesOp = api.house['move.matches'];
const previewOp = api.house['move.preview'];
const listOp = api.house['move.list'];
const getOp = api.house['move.get'];
const prepareOp = api.house['move.prepare'];
const switchOp = api.house['move.switch'];
const checkOp = api.house['move.check'];
const confirmOp = api.house['move.confirm'];
const rollbackOp = api.house['move.rollback'];

function okOrThrow<T>(res: CommitResult<T>): T {
  if (res.status !== 'ok') throw new Error(`Unexpected ${res.status} response from a house move`);
  return res.data;
}

/**
 * Whether this box knows moving devices (session minor 57); without a session (REST, fixtures) the box answers for
 * itself. The screens are the owner's only, so they decide who sees them.
 */
export function useHouseMovingSupported(): boolean {
  const { client } = useWhombat();
  const protocol = useSessionProtocol();
  return !client.session || protocolAtLeast(protocol, HOUSE_MOVING_MINOR);
}

/** Whether this box knows Move all matched, Nibe handover and native configure (`HOUSE_HEATING_MOVES_MINOR`). */
export function useHouseHeatingMovesSupported(): boolean {
  const { client } = useWhombat();
  const protocol = useSessionProtocol();
  return !client.session || protocolAtLeast(protocol, HOUSE_HEATING_MOVES_MINOR);
}

const useMatchesRaw = queryHook(matchesOp);
const usePreviewRaw = queryHook(previewOp);
const useListRaw = queryHook(listOp);
const useGetRaw = queryHook(getOp);

/** Matches between Home Assistant's devices and running native integrations. Pass a null burrow to wait. */
export function useHouseMoveMatches(
  burrow: string | null | undefined,
  query: { haSourceId?: string; nativeSourceId?: string } = {},
  options?: QueryHookOptions<typeof matchesOp>,
) {
  return useMatchesRaw(burrow ? { params: { burrow }, query } : null, {
    retry: false,
    staleTime: 30_000,
    ...options,
  });
}

export interface HouseMovePreviewQuery {
  scope: HouseMoveScope;
  nativeSourceId: string;
  haSourceId?: string;
  deviceId?: string;
  confirmedHaDeviceId?: string;
  confirmedNativeDeviceKey?: string;
  gatewayPreviousTarget?: string;
}

/** The preview of one move; pass a null query until the owner opens the move sheet. */
export function useHouseMovePreview(
  burrow: string | null | undefined,
  query: HouseMovePreviewQuery | null | undefined,
  options?: QueryHookOptions<typeof previewOp>,
) {
  const wireQuery = query
    ? {
        scope: query.scope,
        nativeSourceId: query.nativeSourceId,
        ...(query.haSourceId ? { haSourceId: query.haSourceId } : {}),
        ...(query.deviceId ? { deviceId: query.deviceId } : {}),
        ...(query.confirmedHaDeviceId ? { confirmedHaDeviceId: query.confirmedHaDeviceId } : {}),
        ...(query.confirmedNativeDeviceKey
          ? { confirmedNativeDeviceKey: query.confirmedNativeDeviceKey }
          : {}),
        ...(query.gatewayPreviousTarget?.trim()
          ? { gatewayPreviousTarget: query.gatewayPreviousTarget.trim() }
          : {}),
      }
    : null;
  return usePreviewRaw(burrow && wireQuery ? { params: { burrow }, query: wireQuery } : null, {
    retry: false,
    staleTime: 15_000,
    ...options,
  });
}

/** The house's moves, newest first (`activeOnly`: those that still hold their devices). */
export function useHouseMoves(
  burrow: string | null | undefined,
  query: { activeOnly?: boolean } = {},
  options?: QueryHookOptions<typeof listOp>,
) {
  // A query string: `activeOnly` is sent only when it is asked for.
  const q = query.activeOnly ? { activeOnly: 'true' } : {};
  return useListRaw(burrow ? { params: { burrow }, query: q } : null, { retry: false, ...options });
}

/** One move with its steps, or nothing while `moveId` is null. */
export function useHouseMove(
  burrow: string | null | undefined,
  moveId: string | null | undefined,
  options?: QueryHookOptions<typeof getOp>,
) {
  return useGetRaw(burrow && moveId ? { params: { burrow, moveId } } : null, { retry: false, ...options });
}

/** Saves a move as prepared (nothing changes yet); the box checks the preview again and refuses with its first block. */
export function usePrepareHouseMove(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<{ move: HouseMoveRecord }, Error, HouseMovePrepareBody>({
    mutationFn: async (body) => okOrThrow(await client.request(prepareOp, { params: { burrow }, body })),
    onSuccess: () => invalidateHouseMoves(qc),
  });
}

/** One of the move's steps after prepare, or Move back: each takes only the move's id. */
function useMoveStep(
  burrow: string,
  op: typeof switchOp | typeof checkOp | typeof confirmOp | typeof rollbackOp,
) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<{ move: HouseMoveRecord }, Error, { moveId: string }>({
    mutationFn: async ({ moveId }) =>
      okOrThrow(await client.request(op, { params: { burrow, moveId }, body: {} })),
    onSuccess: () => invalidateHouseMoves(qc),
  });
}

/** Switches the device to Whombat's own integration (the bridge keeps it, hidden, until the confirm). */
export const useSwitchHouseMove = (burrow: string) => useMoveStep(burrow, switchOp);
/** Checks the device answers through Whombat now. */
export const useCheckHouseMove = (burrow: string) => useMoveStep(burrow, checkOp);
/** Confirms the move: the bridge's entities for the device stay hidden for good. */
export const useConfirmHouseMove = (burrow: string) => useMoveStep(burrow, confirmOp);
/** Move back: Home Assistant is the device's source again, and its automations are as they were. */
export const useMoveBackHouseMove = (burrow: string) => useMoveStep(burrow, rollbackOp);
