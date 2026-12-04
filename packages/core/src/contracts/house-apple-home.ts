/**
 * Whombat House's Apple Home bridge (`api.house.appleHome*`, session minor `HOUSE_APPLE_HOME_MINOR`, owner only).
 */
import { z } from 'zod';
import { Count, Cursor } from '../domain/common.js';
import { HouseDoorActionKind, HouseDoorKind, HouseEngineKind, HouseNameNumber } from '../domain/house.js';
import { HouseNameKey } from '../domain/house-names.js';
import {
  HouseAppleHomeBridgeStatus,
  HouseAppleHomeDoorPolicy,
  HouseAppleHomePairing,
  HouseAppleHomePicks,
} from '../house/apple-home.js';
import { HouseDeviceId, HouseRoomId } from '../ids.js';
import { BurrowParam, endpoint, limitQuery, QueryBool } from './endpoint.js';

export const HOUSE_APPLE_HOME_DEVICES_DEFAULT_LIMIT = 40;
export const HOUSE_APPLE_HOME_DEVICES_MAX_LIMIT = 60;

/**
 * The owner's Apple Home page: whether it is on, the picks, and the bridge. Its setup code and QR payload (a secret,
 * only in this owner-only read and in `house.appleHome.reset`) come only when asked for with `code`. `available` is
 * false on a box that can't run the bridge (no house service yet, or the release a box would go back to lacks it).
 */
export const HouseAppleHomeResponse = z.object({
  available: z.boolean(),
  enabled: z.boolean(),
  picks: HouseAppleHomePicks,
  bridge: HouseAppleHomeBridgeStatus,
  /** Apple Home shows at most this many devices behind one bridge. */
  maxBridged: z.number().int().min(1),
});
export type HouseAppleHomeResponse = z.infer<typeof HouseAppleHomeResponse>;

/** Turns Apple Home on or off and/or replaces the picks. `allow_act` is accepted only as one device's own choice. */
export const HouseAppleHomeSetBody = z
  .object({
    enabled: z.boolean().optional(),
    picks: HouseAppleHomePicks.optional(),
  })
  .refine((v) => v.enabled !== undefined || v.picks !== undefined, {
    message: 'Say what to change: enabled, picks or both.',
  });
export type HouseAppleHomeSetBody = z.infer<typeof HouseAppleHomeSetBody>;

/** After a change: the settings as saved and the bridge without its setup code. */
export const HouseAppleHomeSetResponse = z.object({
  enabled: z.boolean(),
  picks: HouseAppleHomePicks,
  bridge: HouseAppleHomeBridgeStatus,
});
export type HouseAppleHomeSetResponse = z.infer<typeof HouseAppleHomeSetResponse>;

export const HouseAppleHomeDevicesFilter = z.enum(['all', 'picked']);
export type HouseAppleHomeDevicesFilter = z.infer<typeof HouseAppleHomeDevicesFilter>;

/** One device the owner can pick for Apple Home, with how it would show there. */
export const HouseAppleHomeDeviceItem = z.object({
  id: HouseDeviceId,
  name: z.string().min(1).max(120),
  nameKey: HouseNameKey.nullable().optional(),
  nameNumber: HouseNameNumber.nullable().optional(),
  roomId: HouseRoomId.nullable(),
  engine: HouseEngineKind,
  /** It has an everyday control or reading Apple Home shows. */
  everyday: z.boolean(),
  /** Its door, lock, gate, garage door or alarm (or a door contact), with the commands a policy could let through. */
  door: z
    .object({
      kind: z.union([HouseDoorKind, z.literal('contact')]),
      commands: z.array(HouseDoorActionKind),
    })
    .nullable(),
  picked: z.object({ everyday: z.boolean(), door: z.boolean() }),
  /** What Apple Home may do with this door now (its own choice or the default); null when not picked as a door. */
  doorPolicy: HouseAppleHomeDoorPolicy.nullable(),
});
export type HouseAppleHomeDeviceItem = z.infer<typeof HouseAppleHomeDeviceItem>;

export const HouseAppleHomeDevicesResponse = z.object({
  devices: z.array(HouseAppleHomeDeviceItem),
  nextCursor: Cursor.nullable(),
  total: Count,
});
export type HouseAppleHomeDevicesResponse = z.infer<typeof HouseAppleHomeDevicesResponse>;

/**
 * “Start with what Home Assistant showed”: the House devices Home Assistant's own HomeKit Bridge put in Apple Home,
 * split into everyday picks and door picks. Only a suggestion: nothing changes until the owner saves picks.
 * `available` is false when no Home Assistant inventory is there to read.
 */
export const HouseAppleHomeFromHaResponse = z.object({
  available: z.boolean(),
  bridges: z.array(z.object({ id: z.string().min(1).max(256), name: z.string().min(1).max(200) })).max(20),
  exposedDeviceIds: z.array(HouseDeviceId),
  doorDeviceIds: z.array(HouseDeviceId),
  /** Devices Home Assistant showed that Apple Home can't show from Whombat (not in a room, hidden, or nothing to show). */
  skippedCount: Count,
});
export type HouseAppleHomeFromHaResponse = z.infer<typeof HouseAppleHomeFromHaResponse>;

export const HouseAppleHomeUnpairBody = z.object({
  /** Leave out to remove every paired Apple device. */
  controllerId: z.string().min(1).max(64).optional(),
});
export type HouseAppleHomeUnpairBody = z.infer<typeof HouseAppleHomeUnpairBody>;

export const HouseAppleHomeUnpairResponse = z.object({ bridge: HouseAppleHomeBridgeStatus });
export type HouseAppleHomeUnpairResponse = z.infer<typeof HouseAppleHomeUnpairResponse>;

/** A new bridge: every Apple device is unpaired and the setup code is new (a secret: the owner's only). */
export const HouseAppleHomeResetResponse = z.object({
  bridge: HouseAppleHomeBridgeStatus,
  pairing: HouseAppleHomePairing.nullable(),
});
export type HouseAppleHomeResetResponse = z.infer<typeof HouseAppleHomeResetResponse>;

export const houseAppleHomeEndpoints = {
  appleHome: endpoint({
    id: 'house.appleHome',
    method: 'GET',
    path: '/burrows/:burrow/house/apple-home',
    summary:
      'Apple Home bridge: on or off, the picks, its status; with code, its setup code and QR (owner only, secret)',
    params: z.object({ burrow: BurrowParam }),
    /** `code`: also the setup code and QR payload, read from the bridge only then. */
    query: z.object({ code: QueryBool.optional() }),
    response: HouseAppleHomeResponse,
  }),

  'appleHome.set': endpoint({
    id: 'house.appleHome.set',
    method: 'PUT',
    path: '/burrows/:burrow/house/apple-home',
    summary: 'Turn Apple Home on or off and pick what it shows and what it may do with doors (owner only)',
    params: z.object({ burrow: BurrowParam }),
    body: HouseAppleHomeSetBody,
    response: HouseAppleHomeSetResponse,
  }),

  'appleHome.devices': endpoint({
    id: 'house.appleHome.devices',
    method: 'GET',
    path: '/burrows/:burrow/house/apple-home/devices',
    summary: 'Paged devices the owner can show in Apple Home, with how each would show and what is picked',
    params: z.object({ burrow: BurrowParam }),
    query: z.object({
      filter: HouseAppleHomeDevicesFilter.default('all'),
      q: z.string().trim().max(80).optional(),
      cursor: Cursor.optional(),
      limit: limitQuery(HOUSE_APPLE_HOME_DEVICES_DEFAULT_LIMIT, HOUSE_APPLE_HOME_DEVICES_MAX_LIMIT),
    }),
    response: HouseAppleHomeDevicesResponse,
  }),

  'appleHome.fromHa': endpoint({
    id: 'house.appleHome.fromHa',
    method: 'GET',
    path: '/burrows/:burrow/house/apple-home/from-home-assistant',
    summary: 'Picks suggested from what Home Assistant’s HomeKit Bridge showed in Apple Home (owner only)',
    params: z.object({ burrow: BurrowParam }),
    response: HouseAppleHomeFromHaResponse,
  }),

  'appleHome.unpair': endpoint({
    id: 'house.appleHome.unpair',
    method: 'POST',
    path: '/burrows/:burrow/house/apple-home/unpair',
    summary:
      'Remove one paired Apple device, or all of them, keeping the setup code (owner only, never resent)',
    params: z.object({ burrow: BurrowParam }),
    body: HouseAppleHomeUnpairBody,
    response: HouseAppleHomeUnpairResponse,
  }),

  'appleHome.reset': endpoint({
    id: 'house.appleHome.reset',
    method: 'POST',
    path: '/burrows/:burrow/house/apple-home/reset',
    summary:
      'Make a new Apple Home bridge with a new setup code, unpairing every Apple device (owner only, secret)',
    params: z.object({ burrow: BurrowParam }),
    body: z.object({}),
    response: HouseAppleHomeResetResponse,
  }),
} as const;
