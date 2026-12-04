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
  HouseActionResult,
  HouseCapabilityKind,
  HouseClimateLimits,
  HouseDeviceClass,
  HouseDeviceDetail,
  HouseDevicePlacement,
  HouseDoorCommand,
  HouseEngineKind,
  HouseEverydayAction,
  HouseGroup,
  HouseMemberPermissions,
  HouseNameKey,
  HouseNameNumber,
  HouseOverview,
  HousePersonMapping,
  HousePosition,
  HouseRoom,
  HouseRoomDetail,
  HouseSourceSummary,
  HouseTempUnit,
  HouseTile,
  HouseTileRef,
} from '../domain/house.js';
import {
  HouseCapabilityHistoryResponse,
  HouseEnergyDate,
  HouseEnergyPeriod,
  HouseEnergyResponse,
  HouseHistoryImportJobView,
  HouseHistoryRange,
  HouseHistoryResolutionQuery,
} from '../domain/house-history.js';
import {
  HouseInventoryDecision,
  HouseInventoryItemKey,
  HouseInventoryItemKind,
  HouseInventoryMissingPart,
  HouseInventoryReadResponse,
  HouseInventoryRelatedResponse,
  HouseInventorySection,
  HouseInventoryStatus,
  HouseInventoryStatusFilter,
  HouseInventorySummary,
  HouseInventoryTakeoverFilter,
} from '../domain/house-inventory.js';
import {
  HouseIntegrationId,
  HouseIntegrationSharing,
  HouseNativeFound,
  HouseSetupAnswer,
  HouseSetupTurn,
  HouseTextKey,
} from '../domain/house-native.js';
import {
  HOUSE_ENERGY_DEVICES_DEFAULT_LIMIT,
  HOUSE_ENERGY_DEVICES_MAX_LIMIT,
} from '../house/history-energy.js';
import { HOUSE_INVENTORY_PAGE_DEFAULT, HOUSE_INVENTORY_PAGE_MAX } from '../house/inventory.js';
import { HouseServiceId } from '../house/service-contract.js';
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
export const HOUSE_HISTORY_DEFAULT_LIMIT = 200;
export const HOUSE_HISTORY_MAX_LIMIT = 400;
export const HOUSE_HISTORY_IMPORTS_DEFAULT_LIMIT = 20;
export const HOUSE_HISTORY_IMPORTS_MAX_LIMIT = 50;
/** Largest raw file accepted inline inside `house.native.setupContinue` (stays safely below 64 KiB CONTROL limit). */
export const HOUSE_SETUP_INLINE_FILE_MAX_BYTES = 32 * 1024;
/** Largest setup file accepted via a chunked `house-setup-file` session upload stream (matches `HouseSetupStep.file`). */
export const HOUSE_SETUP_FILE_MAX_BYTES = 64 * 1024 * 1024;

export const HouseNativeInstanceId = HouseServiceId;
export type HouseNativeInstanceId = z.infer<typeof HouseNativeInstanceId>;

export const HouseSetupId = HouseServiceId;
export type HouseSetupId = z.infer<typeof HouseSetupId>;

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
  'release_gate_closed',
  'house_service_unavailable',
  'setup_not_found',
  'use_upload_stream',
  'native_instance_not_found',
  'no_ha_source',
  'source_unavailable',
  'admin_token_rejected',
  'admin_token_not_admin',
  'invalid_target',
  'invalid_range',
  'no_matching_sensors',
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
  peopleMapping: z.array(HousePersonMapping),
  counts: HouseSettingsCounts,
  members: z.array(HouseMemberPermissionRow),
});
export type HouseSettingsResponse = z.infer<typeof HouseSettingsResponse>;

export const HouseDevicesFilter = z.enum(['all', 'to_place', 'to_mark', 'gone']);
export type HouseDevicesFilter = z.infer<typeof HouseDevicesFilter>;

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
  nativeInstanceIds: z.array(HouseNativeInstanceId).max(20).optional(),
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
  addConnectionIds: z.array(ConnectionId).max(20).optional(),
  addNativeInstanceIds: z.array(HouseNativeInstanceId).max(20).optional(),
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

// ---------------------------------------------------------------------------------------------------------------
// Native integrations (house service, session minor 46)
// ---------------------------------------------------------------------------------------------------------------

export const HouseNativeIntegrationSummary = z.object({
  id: HouseIntegrationId,
  sharing: HouseIntegrationSharing,
  textKeys: z.array(HouseTextKey),
  canDiscover: z.boolean(),
});
export type HouseNativeIntegrationSummary = z.infer<typeof HouseNativeIntegrationSummary>;

export const HouseNativeInstanceSummary = z.object({
  id: HouseNativeInstanceId,
  integration: HouseIntegrationId,
  title: z.string().min(1).max(120),
  uniqueKey: z.string().min(1).max(200),
  enabled: z.boolean(),
  answering: z.boolean(),
  downSince: Timestamp.nullable(),
  deviceCount: Count,
  /** House source id if this instance is already joined to the house, else null. */
  sourceId: HouseSourceId.nullable(),
});
export type HouseNativeInstanceSummary = z.infer<typeof HouseNativeInstanceSummary>;

export const HouseNativeFoundResponse = z.object({
  found: z.array(HouseNativeFound),
  integrations: z.array(HouseNativeIntegrationSummary),
});
export type HouseNativeFoundResponse = z.infer<typeof HouseNativeFoundResponse>;

export const HouseNativeSetupBeginBody = z.object({
  integration: HouseIntegrationId,
  found: HouseNativeFound.nullable().optional(),
  host: z.string().trim().max(255).nullable().optional(),
});
export type HouseNativeSetupBeginBody = z.infer<typeof HouseNativeSetupBeginBody>;

export const HouseNativeSetupContinueBody = z.object({
  setupId: HouseSetupId,
  answer: HouseSetupAnswer,
});
export type HouseNativeSetupContinueBody = z.infer<typeof HouseNativeSetupContinueBody>;

export const HouseNativeSetupCancelBody = z.object({
  setupId: HouseSetupId,
});
export type HouseNativeSetupCancelBody = z.infer<typeof HouseNativeSetupCancelBody>;

export const HouseNativeInstancesResponse = z.object({
  ready: z.boolean(),
  paused: z.boolean(),
  storeVersion: z.number().int().min(1).nullable(),
  storeFloor: z.number().int().min(1).nullable(),
  integrations: z.array(HouseNativeIntegrationSummary),
  instances: z.array(HouseNativeInstanceSummary),
});
export type HouseNativeInstancesResponse = z.infer<typeof HouseNativeInstancesResponse>;

export const HouseNativeInstanceRemoveBody = z.object({
  instanceId: HouseNativeInstanceId,
});
export type HouseNativeInstanceRemoveBody = z.infer<typeof HouseNativeInstanceRemoveBody>;

// ---------------------------------------------------------------------------------------------------------------
// Home Assistant inventory (provisional session minor 45)
// ---------------------------------------------------------------------------------------------------------------

export const HouseInventoryRefreshBody = z.object({
  sourceId: HouseSourceId.optional(),
});
export type HouseInventoryRefreshBody = z.infer<typeof HouseInventoryRefreshBody>;

export const HouseInventoryRefreshResponse = z.object({
  sourceId: HouseSourceId,
  readAt: Timestamp,
  haVersion: z.string().max(64).nullable(),
  readWithAdminToken: z.boolean(),
  hasAdminToken: z.boolean(),
  adminTokenExpiresAt: Timestamp.nullable(),
  missingParts: z.array(HouseInventoryMissingPart),
  summary: HouseInventorySummary,
});
export type HouseInventoryRefreshResponse = z.infer<typeof HouseInventoryRefreshResponse>;

export const HouseInventoryTokenBody = z.object({
  sourceId: HouseSourceId.optional(),
  /** Long-lived Home Assistant admin token to store sealed for 24 hours, or null to drop any held token. */
  token: z.string().trim().min(1).max(4096).nullable(),
});
export type HouseInventoryTokenBody = z.infer<typeof HouseInventoryTokenBody>;

export const HouseInventoryTokenResponse = z.object({
  sourceId: HouseSourceId,
  hasAdminToken: z.boolean(),
  adminTokenExpiresAt: Timestamp.nullable(),
});
export type HouseInventoryTokenResponse = z.infer<typeof HouseInventoryTokenResponse>;

export const HouseInventoryDecideBody = z.object({
  sourceId: HouseSourceId.optional(),
  itemKind: HouseInventoryItemKind,
  itemKey: HouseInventoryItemKey,
  /** Owner choice (`keep_in_ha` or `drop`), or null to clear the decision. */
  decision: HouseInventoryDecision.nullable(),
  note: z.string().trim().max(240).nullable().optional(),
});
export type HouseInventoryDecideBody = z.infer<typeof HouseInventoryDecideBody>;

export const HouseInventoryDecideResponse = z.object({
  sourceId: HouseSourceId,
  itemKind: HouseInventoryItemKind,
  itemKey: HouseInventoryItemKey,
  decision: HouseInventoryDecision.nullable(),
  note: z.string().max(240).nullable(),
  status: HouseInventoryStatus,
  summary: HouseInventorySummary.nullable(),
});
export type HouseInventoryDecideResponse = z.infer<typeof HouseInventoryDecideResponse>;

// ---------------------------------------------------------------------------------------------------------------
// House history, energy, and Home Assistant statistics import (provisional session minor 53)
// ---------------------------------------------------------------------------------------------------------------

export const HouseHistoryImportBody = z.object({
  deviceId: HouseDeviceId,
  /** Optional Home Assistant entity ids to import; when omitted, imports all matched sensors on the device. */
  haEntityIds: z.array(z.string().trim().min(1).max(256)).max(100).optional(),
  /** Optional explicit Home Assistant source id; defaults to the house's enabled Home Assistant source. */
  sourceId: HouseSourceId.optional(),
});
export type HouseHistoryImportBody = z.infer<typeof HouseHistoryImportBody>;

export const HouseHistoryImportsResponse = z.object({
  imports: z.array(HouseHistoryImportJobView),
  /** More imports past this page (the reply stays under 48 KiB). */
  nextCursor: Cursor.nullable(),
});
export type HouseHistoryImportsResponse = z.infer<typeof HouseHistoryImportsResponse>;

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

  'native.found': endpoint({
    id: 'house.native.found',
    method: 'GET',
    path: '/burrows/:burrow/house/native/found',
    summary: 'Discover hubs and devices on the home network through the house service (owner only)',
    params: z.object({ burrow: BurrowParam }),
    query: z.object({
      integration: HouseIntegrationId.optional(),
    }),
    response: HouseNativeFoundResponse,
  }),

  'native.setupBegin': endpoint({
    id: 'house.native.setupBegin',
    method: 'POST',
    path: '/burrows/:burrow/house/native/setup/begin',
    summary:
      'Begin setting up a native integration instance from a found thing or typed address (owner only)',
    params: z.object({ burrow: BurrowParam }),
    body: HouseNativeSetupBeginBody,
    response: HouseSetupTurn,
  }),

  'native.setupContinue': endpoint({
    id: 'house.native.setupContinue',
    method: 'POST',
    path: '/burrows/:burrow/house/native/setup/continue',
    summary:
      'Continue a native integration setup turn with an answer (owner only; large files use house-setup-file upload stream)',
    params: z.object({ burrow: BurrowParam }),
    body: HouseNativeSetupContinueBody,
    response: HouseSetupTurn,
  }),

  'native.setupCancel': endpoint({
    id: 'house.native.setupCancel',
    method: 'POST',
    path: '/burrows/:burrow/house/native/setup/cancel',
    summary: 'Cancel an active native integration setup session (owner only)',
    params: z.object({ burrow: BurrowParam }),
    body: HouseNativeSetupCancelBody,
    response: z.object({ cancelled: z.boolean() }),
  }),

  'native.instances': endpoint({
    id: 'house.native.instances',
    method: 'GET',
    path: '/burrows/:burrow/house/native/instances',
    summary: 'List native integration instances with health and house membership (owner only)',
    params: z.object({ burrow: BurrowParam }),
    response: HouseNativeInstancesResponse,
  }),

  'native.instanceRemove': endpoint({
    id: 'house.native.instanceRemove',
    method: 'POST',
    path: '/burrows/:burrow/house/native/instances/remove',
    summary:
      'Remove a native integration instance from the house service and detach it from the house (owner only, never resent)',
    params: z.object({ burrow: BurrowParam }),
    body: HouseNativeInstanceRemoveBody,
    response: z.object({ removed: z.boolean() }),
  }),

  'inventory.read': endpoint({
    id: 'house.inventory.read',
    method: 'GET',
    path: '/burrows/:burrow/house/inventory',
    summary: 'Paged Home Assistant inventory with summary counts and last-read metadata',
    params: z.object({ burrow: BurrowParam }),
    query: z.object({
      sourceId: HouseSourceId.optional(),
      section: HouseInventorySection.default('integrations'),
      integrationKey: HouseInventoryItemKey.optional(),
      takeover: HouseInventoryTakeoverFilter.default('all'),
      status: HouseInventoryStatusFilter.default('all'),
      q: z.string().trim().max(80).optional(),
      cursor: Cursor.optional(),
      limit: limitQuery(HOUSE_INVENTORY_PAGE_DEFAULT, HOUSE_INVENTORY_PAGE_MAX),
    }),
    response: HouseInventoryReadResponse,
  }),

  'inventory.refresh': endpoint({
    id: 'house.inventory.refresh',
    method: 'POST',
    path: '/burrows/:burrow/house/inventory/refresh',
    summary: 'Read the house’s Home Assistant inventory again (with or without a held admin token)',
    params: z.object({ burrow: BurrowParam }),
    body: HouseInventoryRefreshBody,
    response: HouseInventoryRefreshResponse,
  }),

  'inventory.token': endpoint({
    id: 'house.inventory.token',
    method: 'POST',
    path: '/burrows/:burrow/house/inventory/token',
    summary: 'Store a sealed Home Assistant admin token for up to 24 hours, or drop it (never resent)',
    params: z.object({ burrow: BurrowParam }),
    body: HouseInventoryTokenBody,
    response: HouseInventoryTokenResponse,
  }),

  'inventory.decide': endpoint({
    id: 'house.inventory.decide',
    method: 'POST',
    path: '/burrows/:burrow/house/inventory/decide',
    summary: 'Record or clear the owner’s decision (keep in Home Assistant or drop) for an inventory item',
    params: z.object({ burrow: BurrowParam }),
    body: HouseInventoryDecideBody,
    response: HouseInventoryDecideResponse,
  }),

  'inventory.related': endpoint({
    id: 'house.inventory.related',
    method: 'GET',
    path: '/burrows/:burrow/house/inventory/related',
    summary: 'Read what depends on one Home Assistant device or entity on demand (`search/related`)',
    params: z.object({ burrow: BurrowParam }),
    query: z.object({
      sourceId: HouseSourceId.optional(),
      haDeviceId: z.string().trim().min(1).max(256).optional(),
      entityId: z.string().trim().min(1).max(256).optional(),
    }),
    response: HouseInventoryRelatedResponse,
  }),

  history: endpoint({
    id: 'house.history',
    method: 'GET',
    path: '/burrows/:burrow/house/capabilities/:capabilityId/history',
    summary:
      'Paged history statistics for one numeric-with-unit capability over a range (owner and members with see)',
    params: z.object({ burrow: BurrowParam, capabilityId: HouseCapabilityId }),
    query: z.object({
      range: HouseHistoryRange.default('24h'),
      from: Timestamp.optional(),
      to: Timestamp.optional(),
      resolution: HouseHistoryResolutionQuery.default('auto'),
      cursor: Cursor.optional(),
      limit: limitQuery(HOUSE_HISTORY_DEFAULT_LIMIT, HOUSE_HISTORY_MAX_LIMIT),
    }),
    response: HouseCapabilityHistoryResponse,
  }),

  energy: endpoint({
    id: 'house.energy',
    method: 'GET',
    path: '/burrows/:burrow/house/energy',
    summary:
      'Household energy totals, period buckets and paged per-device consumption (day, week, month or year)',
    params: z.object({ burrow: BurrowParam }),
    query: z.object({
      period: HouseEnergyPeriod.default('day'),
      date: HouseEnergyDate.optional(),
      cursor: Cursor.optional(),
      limit: limitQuery(HOUSE_ENERGY_DEVICES_DEFAULT_LIMIT, HOUSE_ENERGY_DEVICES_MAX_LIMIT),
    }),
    response: HouseEnergyResponse,
  }),

  'history.import': endpoint({
    id: 'house.history.import',
    method: 'POST',
    path: '/burrows/:burrow/house/history/import',
    summary: 'Start a resumable Home Assistant long-term hourly statistics import for a device (owner only)',
    params: z.object({ burrow: BurrowParam }),
    body: HouseHistoryImportBody,
    response: HouseHistoryImportJobView,
  }),

  'history.imports': endpoint({
    id: 'house.history.imports',
    method: 'GET',
    path: '/burrows/:burrow/house/history/imports',
    summary: 'List active and recent Home Assistant statistics import jobs (owner only)',
    params: z.object({ burrow: BurrowParam }),
    query: z.object({
      deviceId: HouseDeviceId.optional(),
      cursor: Cursor.optional(),
      limit: limitQuery(HOUSE_HISTORY_IMPORTS_DEFAULT_LIMIT, HOUSE_HISTORY_IMPORTS_MAX_LIMIT),
    }),
    response: HouseHistoryImportsResponse,
  }),
} as const;

export type HouseApiOpName = `house.${keyof typeof houseEndpoints & string}`;
