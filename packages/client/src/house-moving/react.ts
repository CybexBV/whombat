/**
 * React hooks for moving a device off Home Assistant (`house.move.*`, provisional minor 51), owner only. Works in both
 * React DOM (web) and React Native (phone).
 *
 * - `useHouseMoveMatches`: devices Home Assistant and a native integration both report, matched by identifiers only.
 * - `useHouseMovePreview`: what a move would take over, leave behind and touch, and what stops it.
 * - `useHouseMoves` / `useHouseMove`: the saved moves and one move with its steps.
 * - `usePrepareHouseMove`, `useSwitchHouseMove`, `useCheckHouseMove`, `useConfirmHouseMove`, `useMoveBackHouseMove`:
 *   the steps, each one commit on the box.
 * - `useTurnOffMoveHaAutomation`: switches Home Assistant's own automation off after the owner's yes, or records that
 *   the owner did it by hand.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { HouseMoveRecord, HouseMoveScope } from '@whombat/core';
import {
  api,
  type HouseMoveHaAutomationTurnOffBody,
  type HouseMoveHaAutomationTurnOffResponse,
  type HouseMovePrepareBody,
} from '@whombat/core/contracts';
import type { CommitResult } from '../http/types';
import { useWhombat } from '../react/context';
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
const turnOffOp = api.house['move.haAutomationTurnOff'];

function okOrThrow<T>(res: CommitResult<T>): T {
  if (res.status !== 'ok') throw new Error(`Unexpected ${res.status} response from a house move`);
  return res.data;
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
}

/** The preview of one move; pass a null query until the owner opens the move sheet. */
export function useHouseMovePreview(
  burrow: string | null | undefined,
  query: HouseMovePreviewQuery | null | undefined,
  options?: QueryHookOptions<typeof previewOp>,
) {
  return usePreviewRaw(burrow && query ? { params: { burrow }, query } : null, {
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

/** Switches a Home Assistant automation off after the owner's yes (`confirm: true`), or records the owner did it. */
export function useTurnOffMoveHaAutomation(burrow: string) {
  const { client } = useWhombat();
  const qc = useQueryClient();
  return useMutation<
    HouseMoveHaAutomationTurnOffResponse,
    Error,
    { moveId: string } & HouseMoveHaAutomationTurnOffBody
  >({
    mutationFn: async ({ moveId, ...body }) =>
      okOrThrow(await client.request(turnOffOp, { params: { burrow, moveId }, body })),
    onSuccess: () => invalidateHouseMoves(qc),
  });
}
