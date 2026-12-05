/**
 * Moving devices off Home Assistant (`api.house.move.*`, session minor 57, owner only).
 */
import { z } from 'zod';
import {
  HouseMoveMatchItem,
  HouseMovePreview,
  HouseMoveRecord,
  HouseMoveScope,
} from '../domain/house-moving.js';
import { HouseDeviceId, HouseId, HouseMoveId, HouseSourceId } from '../ids.js';
import { BurrowParam, endpoint, QueryBool } from './endpoint.js';

export const HouseMoveMatchesResponse = z.object({
  houseId: HouseId,
  matches: z.array(HouseMoveMatchItem),
});
export type HouseMoveMatchesResponse = z.infer<typeof HouseMoveMatchesResponse>;

export const HouseMovePrepareBody = z
  .object({
    scope: HouseMoveScope,
    haSourceId: HouseSourceId.optional(),
    nativeSourceId: HouseSourceId,
    deviceId: HouseDeviceId.optional(),
    /** Explicit owner confirmation naming the matched Home Assistant device and native device key. */
    confirmedHaDeviceId: HouseDeviceId.optional(),
    confirmedNativeDeviceKey: z.string().min(1).max(200).optional(),
    /** Deprecated bare flag kept optional for wire compatibility; never sufficient on its own. */
    confirmedDeviceMatch: z.boolean().optional(),
    /** Gateway target address before handover (usually Home Assistant), kept for rollback guidance. */
    gatewayPreviousTarget: z.string().trim().min(1).max(255).optional(),
  })
  .refine((v) => v.scope !== 'device' || v.deviceId !== undefined, {
    message: 'deviceId is required for a single-device move',
  });
export type HouseMovePrepareBody = z.infer<typeof HouseMovePrepareBody>;

export const HouseMoveListResponse = z.object({
  houseId: HouseId,
  moves: z.array(HouseMoveRecord),
});
export type HouseMoveListResponse = z.infer<typeof HouseMoveListResponse>;

export const HouseMoveRecordResponse = z.object({
  move: HouseMoveRecord,
});
export type HouseMoveRecordResponse = z.infer<typeof HouseMoveRecordResponse>;

export const houseMoveEndpoints = {
  'move.matches': endpoint({
    id: 'house.move.matches',
    method: 'GET',
    path: '/burrows/:burrow/house/move/matches',
    summary:
      'List strict hardware/protocol matches between Home Assistant devices and running native integrations (owner only)',
    params: z.object({ burrow: BurrowParam }),
    query: z.object({
      haSourceId: HouseSourceId.optional(),
      nativeSourceId: HouseSourceId.optional(),
    }),
    response: HouseMoveMatchesResponse,
  }),
  'move.preview': endpoint({
    id: 'house.move.preview',
    method: 'GET',
    path: '/burrows/:burrow/house/move/preview',
    summary:
      'Preview moving a device or whole take-over integration off Home Assistant, including capability diffs and dependants (owner only)',
    params: z.object({ burrow: BurrowParam }),
    query: z.object({
      scope: HouseMoveScope,
      haSourceId: HouseSourceId.optional(),
      nativeSourceId: HouseSourceId,
      deviceId: HouseDeviceId.optional(),
      confirmedHaDeviceId: HouseDeviceId.optional(),
      confirmedNativeDeviceKey: z.string().min(1).max(200).optional(),
      confirmedDeviceMatch: QueryBool.optional(),
      gatewayPreviousTarget: z.string().trim().min(1).max(255).optional(),
    }),
    response: HouseMovePreview,
  }),
  'move.list': endpoint({
    id: 'house.move.list',
    method: 'GET',
    path: '/burrows/:burrow/house/moves',
    summary: 'List saved device moves off Home Assistant (owner only)',
    params: z.object({ burrow: BurrowParam }),
    query: z.object({
      activeOnly: z.coerce.boolean().optional(),
    }),
    response: HouseMoveListResponse,
  }),
  'move.get': endpoint({
    id: 'house.move.get',
    method: 'GET',
    path: '/burrows/:burrow/house/moves/:moveId',
    summary: 'Read one saved device move record (owner only)',
    params: z.object({ burrow: BurrowParam, moveId: HouseMoveId }),
    response: HouseMoveRecordResponse,
  }),
  'move.prepare': endpoint({
    id: 'house.move.prepare',
    method: 'POST',
    path: '/burrows/:burrow/house/move/prepare',
    summary: 'Step 1 (prepare): save a verified move plan for a device or take-over integration (owner only)',
    params: z.object({ burrow: BurrowParam }),
    body: HouseMovePrepareBody,
    status: 201,
    response: HouseMoveRecordResponse,
  }),
  'move.switch': endpoint({
    id: 'house.move.switch',
    method: 'POST',
    path: '/burrows/:burrow/house/moves/:moveId/switch',
    summary:
      'Step 2 (switch): switch device source mappings to native, hide HA bridge entities, and rewrite older Whombat automations in one commit (owner only, never resent)',
    params: z.object({ burrow: BurrowParam, moveId: HouseMoveId }),
    body: z.object({}),
    response: HouseMoveRecordResponse,
  }),
  'move.check': endpoint({
    id: 'house.move.check',
    method: 'POST',
    path: '/burrows/:burrow/house/moves/:moveId/check',
    summary: 'Step 3 (check): verify live native state and responsiveness of moved devices (owner only)',
    params: z.object({ burrow: BurrowParam, moveId: HouseMoveId }),
    body: z.object({}),
    response: HouseMoveRecordResponse,
  }),
  'move.confirm': endpoint({
    id: 'house.move.confirm',
    method: 'POST',
    path: '/burrows/:burrow/house/moves/:moveId/confirm',
    summary:
      'Step 4 (confirm): finalize the move and keep the Home Assistant bridge entities permanently hidden (owner only, never resent)',
    params: z.object({ burrow: BurrowParam, moveId: HouseMoveId }),
    body: z.object({}),
    response: HouseMoveRecordResponse,
  }),
  'move.rollback': endpoint({
    id: 'house.move.rollback',
    method: 'POST',
    path: '/burrows/:burrow/house/moves/:moveId/rollback',
    summary:
      'Move back before confirm: restore Home Assistant source mappings, bridge visibility, and prior Whombat automation versions (owner only, never resent)',
    params: z.object({ burrow: BurrowParam, moveId: HouseMoveId }),
    body: z.object({}),
    response: HouseMoveRecordResponse,
  }),
} as const;
