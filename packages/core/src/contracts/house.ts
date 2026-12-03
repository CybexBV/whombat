/**
 * Whombat House REST & session contract (`api.house`, session minor 42).
 *
 * Every read stays under the 64 KiB session result limit (device lists and large device readings are paged).
 * Every House read reply (`house.overview`, `house.room`, `house.device`) and every `house.update` frame
 * carries a monotonic `liveVersion` so apps merge live patches with in-flight reads instead of cancelling
 * reads. Mutations go through the commit pipeline; `house.act` and `house.door` commit intent first and run
 * the device command in their completion continuation, returning `{ actionId, outcome, errorCode?, detail? }`.
 *
 * App reconnect lifecycle: on every session ready (new or resumed), send `house.watch` again for any open
 * room and re-read House without cancelling in-flight reads (`cancelRefetch: false`); reset the expected
 * `house.update` sequence only when the `house` topic is newly granted on a subscription.
 */
import { z } from 'zod';
import { Count, Cursor, Timestamp } from '../domain/common.js';
import {
  HOUSE_ACTION_ERROR_CODES,
  HOUSE_FOR_YOU_MAX,
  HOUSE_IMAGE_MAX_SIDE,
  HouseActionResult,
  HouseCameraImage,
  HouseCapabilityKind,
  HouseClimateLimits,
  HouseColdWatch,
  HouseDeviceClass,
  HouseDeviceDetail,
  HouseDevicePlacement,
  HouseDoorCommand,
  HouseEngineKind,
  HouseEverydayAction,
  HouseGroup,
  HouseMemberPermissions,
  HouseMyPresence,
  HouseNameKey,
  HouseNameNumber,
  HouseOverview,
  HousePersonMapping,
  HousePersonPresence,
  HousePosition,
  HousePresenceReportState,
  HouseRoom,
  HouseRoomDetail,
  HouseSourceSummary,
  HouseSpot,
  HouseTempUnit,
  HouseTile,
  HouseTileRef,
} from '../domain/house.js';
import {
  ConnectionId,
  HouseCapabilityId,
  HouseDeviceId,
  HouseGroupId,
  HouseId,
  HousePersonMapId,
  HouseRoomId,
  HouseSourceId,
  PrincipalId,
} from '../ids.js';
import { BurrowParam, endpoint, limitQuery } from './endpoint.js';

export const HOUSE_DEVICES_DEFAULT_LIMIT = 30;
export const HOUSE_DEVICES_MAX_LIMIT = 60;
export const HOUSE_ROOM_DEVICES_DEFAULT_LIMIT = 40;
export const HOUSE_ROOM_DEVICES_MAX_LIMIT = 60;
export const HOUSE_READINGS_DEFAULT_LIMIT = 60;
export const HOUSE_READINGS_MAX_LIMIT = 100;

/**
 * Why a House read or mutation was refused before committing, carried in `error.details.code` over REST
 * and the session alike. Apps phrase from this code in the viewer's language and never show the server's
 * fallback `message` text.
 */
export const HOUSE_ERROR_CODES = [
  ...HOUSE_ACTION_ERROR_CODES,
  'owner_only',
  'stale',
  'already_exists',
  'name_mismatch',
  'has_native_devices',
  'invalid_group',
  'room_required',
  'invalid_cursor',
  'not_sharing',
  'invalid_timestamp',
  'not_temperature_sensor',
] as const;
export const HouseErrorCode = z.enum(HOUSE_ERROR_CODES);
export type HouseErrorCode = z.infer<typeof HouseErrorCode>;

export const HouseStatusResponse = z.discriminatedUnion('exists', [
  z.object({ exists: z.literal(false) }),
  z.object({
    exists: z.literal(true),
    houseId: HouseId,
    name: z.string().min(1).max(80),
    role: z.enum(['owner', 'member']),
    permissions: HouseMemberPermissions,
  }),
]);
export type HouseStatusResponse = z.infer<typeof HouseStatusResponse>;

export const HouseAvailableSource = z.object({
  connectionId: ConnectionId,
  engine: HouseEngineKind,
  name: z.string().min(1).max(120),
  readOnly: z.boolean(),
});
export type HouseAvailableSource = z.infer<typeof HouseAvailableSource>;

export const HouseDiscoveredArea = z.object({
  sourceId: HouseSourceId,
  externalAreaId: z.string().min(1).max(256),
  name: z.string().min(1).max(80),
  externalFloorId: z.string().min(1).max(256).nullable(),
  floorName: z.string().min(1).max(80).nullable(),
});
export type HouseDiscoveredArea = z.infer<typeof HouseDiscoveredArea>;

export const HouseInsideSensorOption = z.object({
  capabilityId: HouseCapabilityId,
  deviceId: HouseDeviceId,
  roomName: z.string().max(80).nullable(),
  name: z.string().min(1).max(120),
  unit: z.string().max(32).nullable(),
});
export type HouseInsideSensorOption = z.infer<typeof HouseInsideSensorOption>;

export const HouseSettingsCounts = z.object({
  toPlace: Count,
  toMark: Count,
  gone: Count,
  total: Count,
});
export type HouseSettingsCounts = z.infer<typeof HouseSettingsCounts>;

export const HouseMemberPermissionRow = z.object({
  principalId: PrincipalId,
  name: z.string().min(1).max(120),
  permissions: HouseMemberPermissions,
  defaultForYou: z.array(HouseTileRef).max(HOUSE_FOR_YOU_MAX),
});
export type HouseMemberPermissionRow = z.infer<typeof HouseMemberPermissionRow>;

export const HouseExcludedEntity = z.object({
  sourceId: HouseSourceId,
  entityId: z.string().min(1).max(256),
  excludedAt: Timestamp,
  deviceId: HouseDeviceId.nullable().optional(),
  name: z.string().min(1).max(120).nullable().optional(),
});
export type HouseExcludedEntity = z.infer<typeof HouseExcludedEntity>;

export const HouseSettingsResponse = z.object({
  houseId: HouseId,
  name: z.string().min(1).max(80),
  revision: z.number().int().min(1),
  temperatureUnit: HouseTempUnit.optional(),
  sources: z.array(HouseSourceSummary),
  availableSources: z.array(HouseAvailableSource),
  groups: z.array(HouseGroup),
  rooms: z.array(HouseRoom),
  newAreas: z.array(HouseDiscoveredArea),
  excludedEntities: z.array(HouseExcludedEntity).default([]),
  insideSensorIds: z.array(HouseCapabilityId),
  insideSensorOptions: z.array(HouseInsideSensorOption),
  climateLimits: HouseClimateLimits.nullable(),
  /** House spot and geofence radius for People presence (separate from the weather town). */
  spot: HouseSpot.nullable().optional(),
  /** What Whombat watches thing id (`house:<houseId>`) for managing the house's alert checks. */
  houseThingId: z.string().min(1).max(100).optional(),
  peopleMapping: z.array(HousePersonMapping),
  counts: HouseSettingsCounts,
  members: z.array(HouseMemberPermissionRow),
});
export type HouseSettingsResponse = z.infer<typeof HouseSettingsResponse>;

export const HouseDevicesFilter = z.enum(['all', 'to_place', 'to_mark', 'gone']);
export type HouseDevicesFilter = z.infer<typeof HouseDevicesFilter>;

export const HouseTemperatureCapabilityOption = z.object({
  capabilityId: HouseCapabilityId,
  name: z.string().min(1).max(120),
  coldWatch: HouseColdWatch.nullable(),
});
export type HouseTemperatureCapabilityOption = z.infer<typeof HouseTemperatureCapabilityOption>;

export const HouseSettingsDeviceItem = z.object({
  id: HouseDeviceId,
  name: z.string().min(1).max(120),
  nameKey: HouseNameKey.nullable().optional(),
  nameNumber: HouseNameNumber.nullable().optional(),
  placement: HouseDevicePlacement,
  roomId: HouseRoomId.nullable(),
  deviceClass: HouseDeviceClass,
  ownerSetClass: z.boolean(),
  needsClass: z.boolean(),
  hidden: z.boolean(),
  available: z.boolean(),
  ambiguous: z.boolean(),
  unregistered: z.boolean(),
  gone: z.boolean(),
  missingSince: Timestamp.nullable(),
  climateLimits: HouseClimateLimits.nullable(),
  engine: HouseEngineKind,
  sourceId: HouseSourceId,
  capabilityCount: Count,
  primaryKinds: z.array(HouseCapabilityKind).max(8),
  pairedContactId: HouseCapabilityId.nullable(),
  /** Temperature sensor capabilities on this device that may be marked as a freezer or fridge watch. */
  temperatureCapabilities: z.array(HouseTemperatureCapabilityOption).optional(),
});
export type HouseSettingsDeviceItem = z.infer<typeof HouseSettingsDeviceItem>;

export const HouseDevicesPageResponse = z.object({
  devices: z.array(HouseSettingsDeviceItem),
  nextCursor: Cursor.nullable(),
  total: Count,
});
export type HouseDevicesPageResponse = z.infer<typeof HouseDevicesPageResponse>;

export const HouseSetupBody = z.object({
  name: z.string().trim().min(1).max(80),
  connectionIds: z.array(ConnectionId).max(20).default([]),
});
export type HouseSetupBody = z.infer<typeof HouseSetupBody>;

export const HouseSetupResponse = z.object({
  houseId: HouseId,
  name: z.string().min(1).max(80),
  revision: z.number().int().min(1),
  sources: z.array(HouseSourceSummary),
  groups: z.array(HouseGroup),
  rooms: z.array(HouseRoom),
  counts: HouseSettingsCounts,
});
export type HouseSetupResponse = z.infer<typeof HouseSetupResponse>;

export const HouseRoomDraft = z.object({
  id: HouseRoomId.optional(),
  groupId: HouseGroupId.optional(),
  /** Index into the request's `groups` array when referencing a newly created group. */
  groupIndex: z.number().int().min(0).optional(),
  name: z.string().trim().min(1).max(80),
  icon: z.string().trim().min(1).max(40).nullable().optional(),
  position: HousePosition,
  externalAreaId: z.string().min(1).max(256).nullable().optional(),
});
export type HouseRoomDraft = z.infer<typeof HouseRoomDraft>;

export const HouseGroupDraft = z.object({
  id: HouseGroupId.optional(),
  name: z.string().trim().min(1).max(80),
  position: HousePosition,
  externalFloorId: z.string().min(1).max(256).nullable().optional(),
});
export type HouseGroupDraft = z.infer<typeof HouseGroupDraft>;

export const HouseRoomsSetBody = z.object({
  /** Revision the owner last read; a mismatch refuses with conflict (`details.code: 'stale'`). */
  revision: z.number().int().min(1),
  name: z.string().trim().min(1).max(80).optional(),
  temperatureUnit: HouseTempUnit.optional(),
  groups: z.array(HouseGroupDraft).max(50),
  rooms: z.array(HouseRoomDraft).max(200),
  insideSensorIds: z.array(HouseCapabilityId).max(20).optional(),
  climateLimits: HouseClimateLimits.nullable().optional(),
  /** House spot and geofence radius for People presence (null clears it). */
  spot: HouseSpot.nullable().optional(),
  addConnectionIds: z.array(ConnectionId).max(20).optional(),
  removeSourceIds: z.array(HouseSourceId).max(20).optional(),
});
export type HouseRoomsSetBody = z.infer<typeof HouseRoomsSetBody>;

export const HouseRoomsSetResponse = z.object({
  revision: z.number().int().min(1),
  name: z.string().min(1).max(80),
  temperatureUnit: HouseTempUnit.optional(),
  groups: z.array(HouseGroup),
  rooms: z.array(HouseRoom),
  insideSensorIds: z.array(HouseCapabilityId),
  climateLimits: HouseClimateLimits.nullable(),
  spot: HouseSpot.nullable().optional(),
  sources: z.array(HouseSourceSummary),
});
export type HouseRoomsSetResponse = z.infer<typeof HouseRoomsSetResponse>;

export const HouseDevicesSetBody = z.object({
  deviceId: HouseDeviceId,
  name: z.string().trim().min(1).max(120).optional(),
  position: HousePosition.optional(),
  placement: HouseDevicePlacement.optional(),
  roomId: HouseRoomId.nullable().optional(),
  deviceClass: HouseDeviceClass.optional(),
  climateLimits: HouseClimateLimits.nullable().optional(),
  hidden: z.boolean().optional(),
  /** Pairs a door contact capability with a pulse door capability on this device (null clears). */
  pairedContactId: HouseCapabilityId.nullable().optional(),
  /** Marks or clears a temperature sensor on this device as a watched freezer or fridge. */
  coldWatch: z
    .object({
      capabilityId: HouseCapabilityId,
      watch: HouseColdWatch.nullable(),
    })
    .optional(),
  /** Removes a gone or unwanted device from the house. */
  remove: z.boolean().optional(),
});
export type HouseDevicesSetBody = z.infer<typeof HouseDevicesSetBody>;

export const HouseDevicesSetResponse = z.object({
  device: HouseSettingsDeviceItem,
  removed: z.boolean(),
});
export type HouseDevicesSetResponse = z.infer<typeof HouseDevicesSetResponse>;

export const HousePeopleSetBody = z.object({
  mappings: z
    .array(
      z.object({
        id: HousePersonMapId,
        principalId: PrincipalId.nullable(),
        confirmed: z.boolean(),
      }),
    )
    .max(100),
});
export type HousePeopleSetBody = z.infer<typeof HousePeopleSetBody>;

export const HousePresenceResponse = z.object({
  houseId: HouseId,
  /** House spot and radius so the phone can evaluate the geofence locally; null until set by the owner. */
  spot: HouseSpot.nullable(),
  me: HouseMyPresence,
  people: z.array(HousePersonPresence),
});
export type HousePresenceResponse = z.infer<typeof HousePresenceResponse>;

/**
 * Own-only presence update. Strict object: rejects any unexpected keys (including coordinates) so no
 * person's location ever crosses the wire.
 */
export const HousePresenceSetBody = z
  .strictObject({
    sharing: z.boolean().optional(),
    state: HousePresenceReportState.optional(),
    seenAt: Timestamp.optional(),
    backgroundAllowed: z.boolean().optional(),
  })
  .refine((v) => v.state === undefined || v.seenAt !== undefined, {
    message: 'seenAt is required when reporting Home or Away.',
    path: ['seenAt'],
  })
  .refine((v) => v.sharing !== undefined || v.state !== undefined || v.backgroundAllowed !== undefined, {
    message: 'Provide sharing, state, or backgroundAllowed.',
  });
export type HousePresenceSetBody = z.infer<typeof HousePresenceSetBody>;

export const HousePresenceSetResponse = z.object({
  me: HouseMyPresence,
});
export type HousePresenceSetResponse = z.infer<typeof HousePresenceSetResponse>;

export const houseEndpoints = {
  status: endpoint({
    id: 'house.status',
    method: 'GET',
    path: '/burrows/:burrow/house/status',
    summary: 'Whether a house exists and what this viewer may do',
    params: z.object({ burrow: BurrowParam }),
    response: HouseStatusResponse,
  }),

  overview: endpoint({
    id: 'house.overview',
    method: 'GET',
    path: '/burrows/:burrow/house/overview',
    summary: 'House summary, For you tiles, rooms by group, doors, Technical and source health',
    params: z.object({ burrow: BurrowParam }),
    response: HouseOverview,
  }),

  room: endpoint({
    id: 'house.room',
    method: 'GET',
    path: '/burrows/:burrow/house/rooms/:roomId',
    summary: 'One room with the devices and causes this viewer may see (paged for large rooms)',
    params: z.object({ burrow: BurrowParam, roomId: HouseRoomId }),
    query: z.object({
      cursor: Cursor.optional(),
      limit: limitQuery(HOUSE_ROOM_DEVICES_DEFAULT_LIMIT, HOUSE_ROOM_DEVICES_MAX_LIMIT),
    }),
    response: HouseRoomDetail,
  }),

  device: endpoint({
    id: 'house.device',
    method: 'GET',
    path: '/burrows/:burrow/house/devices/:deviceId',
    summary: 'One device with its readings (More detail, paged)',
    params: z.object({ burrow: BurrowParam, deviceId: HouseDeviceId }),
    query: z.object({
      cursor: Cursor.optional(),
      limit: limitQuery(HOUSE_READINGS_DEFAULT_LIMIT, HOUSE_READINGS_MAX_LIMIT),
    }),
    response: HouseDeviceDetail,
  }),

  act: endpoint({
    id: 'house.act',
    method: 'POST',
    path: '/burrows/:burrow/house/act',
    summary: 'Act on an everyday capability (commit-then-act, receipt holds outcome and action id only)',
    params: z.object({ burrow: BurrowParam }),
    body: z.object({
      deviceId: HouseDeviceId,
      capabilityId: HouseCapabilityId,
      action: HouseEverydayAction,
    }),
    response: HouseActionResult,
  }),

  door: endpoint({
    id: 'house.door',
    method: 'POST',
    path: '/burrows/:burrow/house/door',
    summary: 'Act on a lock, gate, garage, door or alarm (never resent automatically)',
    params: z.object({ burrow: BurrowParam }),
    body: z.object({
      deviceId: HouseDeviceId,
      capabilityId: HouseCapabilityId,
      action: HouseDoorCommand,
    }),
    response: HouseActionResult,
  }),

  'forYou.set': endpoint({
    id: 'house.forYou.set',
    method: 'PUT',
    path: '/burrows/:burrow/house/for-you',
    summary: 'Set up to eight tiles in the viewer’s For you row',
    params: z.object({ burrow: BurrowParam }),
    body: z.object({
      tiles: z.array(HouseTileRef).max(HOUSE_FOR_YOU_MAX),
    }),
    response: z.object({ tiles: z.array(HouseTile) }),
  }),

  settings: endpoint({
    id: 'house.settings',
    method: 'GET',
    path: '/burrows/:burrow/house/settings',
    summary: 'Owner’s House settings: sources, rooms and groups, sensors, mappings and counts',
    params: z.object({ burrow: BurrowParam }),
    response: HouseSettingsResponse,
  }),

  devices: endpoint({
    id: 'house.devices',
    method: 'GET',
    path: '/burrows/:burrow/house/devices',
    summary: 'Paged owner list of house devices filtered by placement, classification or gone',
    params: z.object({ burrow: BurrowParam }),
    query: z.object({
      filter: HouseDevicesFilter.default('all'),
      q: z.string().trim().max(80).optional(),
      cursor: Cursor.optional(),
      limit: limitQuery(HOUSE_DEVICES_DEFAULT_LIMIT, HOUSE_DEVICES_MAX_LIMIT),
    }),
    response: HouseDevicesPageResponse,
  }),

  setup: endpoint({
    id: 'house.setup',
    method: 'POST',
    path: '/burrows/:burrow/house/setup',
    summary: 'Create the house with zero or more sources and read its initial rooms and groups',
    params: z.object({ burrow: BurrowParam }),
    body: HouseSetupBody,
    status: 201,
    response: HouseSetupResponse,
  }),

  remove: endpoint({
    id: 'house.remove',
    method: 'POST',
    path: '/burrows/:burrow/house/remove',
    summary: 'Remove the house (confirmed by its name; refused while native devices or automations exist)',
    params: z.object({ burrow: BurrowParam }),
    body: z.object({ name: z.string().trim().min(1).max(80) }),
    response: z.object({ removed: z.literal(true) }),
  }),

  'rooms.set': endpoint({
    id: 'house.rooms.set',
    method: 'PUT',
    path: '/burrows/:burrow/house/rooms',
    summary: 'Update rooms, groups, house settings and sources against the revision the owner saw',
    params: z.object({ burrow: BurrowParam }),
    body: HouseRoomsSetBody,
    response: HouseRoomsSetResponse,
  }),

  'devices.set': endpoint({
    id: 'house.devices.set',
    method: 'POST',
    path: '/burrows/:burrow/house/devices/set',
    summary: 'Update a device’s room, class, climate limits, visibility or paired contact, or remove it',
    params: z.object({ burrow: BurrowParam }),
    body: HouseDevicesSetBody,
    response: HouseDevicesSetResponse,
  }),

  'people.set': endpoint({
    id: 'house.people.set',
    method: 'PUT',
    path: '/burrows/:burrow/house/people',
    summary: 'Confirm or change Home Assistant user to Whombat person mappings',
    params: z.object({ burrow: BurrowParam }),
    body: HousePeopleSetBody,
    response: z.object({ mappings: z.array(HousePersonMapping) }),
  }),

  presence: endpoint({
    id: 'house.presence',
    method: 'GET',
    path: '/burrows/:burrow/house/presence',
    summary: 'House geofence circle, the viewer’s own presence state, and People presence (viewers with see)',
    params: z.object({ burrow: BurrowParam }),
    response: HousePresenceResponse,
  }),

  'presence.set': endpoint({
    id: 'house.presence.set',
    method: 'POST',
    path: '/burrows/:burrow/house/presence',
    summary: 'Update the viewer’s own presence sharing or report Home / Away (never accepts coordinates)',
    params: z.object({ burrow: BurrowParam }),
    body: HousePresenceSetBody,
    response: HousePresenceSetResponse,
  }),

  image: endpoint({
    id: 'house.image',
    method: 'GET',
    path: '/burrows/:burrow/house/cameras/:capabilityId/image',
    summary: 'Fetch a sized, briefly cached still for one camera capability (viewers with cameras)',
    params: z.object({ burrow: BurrowParam, capabilityId: HouseCapabilityId }),
    query: z.object({
      size: z.coerce.number().int().min(120).max(HOUSE_IMAGE_MAX_SIDE).optional(),
    }),
    response: HouseCameraImage,
  }),
} as const;

export type HouseApiOpName = `house.${keyof typeof houseEndpoints & string}`;
