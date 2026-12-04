/**
 * Whombat House REST & session contract (`api.house`, session minor 42; members minor 46).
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
  HOUSE_SCENE_ACTIONS_MAX,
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
  HouseLiveVersion,
  HouseMemberPermissions,
  HouseMyPresence,
  HouseNameNumber,
  HouseOverview,
  HousePersonMapping,
  HousePersonPresence,
  HousePosition,
  HousePresenceReportState,
  HouseRoom,
  HouseRoomDetail,
  HouseSceneAction,
  HouseSceneRunResult,
  HouseServerStartId,
  HouseSourceDownReason,
  HouseSourceSummary,
  HouseSpot,
  HouseTempUnit,
  HouseTile,
  HouseTileRef,
  ProjectedHouseScene,
} from '../domain/house.js';
import { HouseHaPlainSummary } from '../domain/house-ha-automations.js';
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
import { HouseNameKey } from '../domain/house-names.js';
import {
  HouseDeviceRemoveOutcome,
  HouseIntegrationId,
  HouseIntegrationSharing,
  HouseNativeFound,
  HouseNativeInstancePatch,
  HouseNibeRelaySetting,
  HouseNibeRelayStatus,
  HouseSetupAnswer,
  HouseSetupTurn,
  HouseTextKey,
} from '../domain/house-native.js';
import { MemberAccess, MemberRole } from '../domain/members.js';
import {
  HouseHelperDefinition,
  HouseHelperId,
  HouseHelperOperation,
  HouseHelperState,
  HousePresenceState,
  HouseSequenceDefinition,
  HouseSequenceId,
} from '../house/automations/model.js';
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
  HouseSceneId,
  HouseSourceId,
  PrincipalId,
} from '../ids.js';
import { BurrowParam, endpoint, limitQuery, QueryBool } from './endpoint.js';
import { houseAlarmEndpoints } from './house-alarm.js';
import { houseAppleHomeEndpoints } from './house-apple-home.js';
import { houseHaAutomationsEndpoints } from './house-ha-automations.js';
import { houseHistoryEndpoints } from './house-history.js';
import { houseMoveEndpoints } from './house-moving.js';
import { houseSwitchOffEndpoints } from './house-switch-off.js';

export const HOUSE_DEVICES_DEFAULT_LIMIT = 30;
export const HOUSE_DEVICES_MAX_LIMIT = 60;
export const HOUSE_ROOM_DEVICES_DEFAULT_LIMIT = 40;
export const HOUSE_ROOM_DEVICES_MAX_LIMIT = 60;
export const HOUSE_READINGS_DEFAULT_LIMIT = 60;
export const HOUSE_READINGS_MAX_LIMIT = 100;
export const HOUSE_SCENES_DEFAULT_LIMIT = 40;
export const HOUSE_SCENES_MAX_LIMIT = 100;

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
  'has_house_automations',
  'automation_not_allowed',
  'automation_invalid',
  'invalid_group',
  'room_required',
  'invalid_cursor',
  'no_ha_source',
  'source_unavailable',
  'admin_token_rejected',
  'admin_token_not_admin',
  'invalid_target',
  'room_screens_full',
  'camera_invalid',
  'room_not_assigned',
  'screen_update_required',
  'scene_limit',
  'built_in_scene',
  'duplicate_action',
  'invalid_scene_action',
  'not_sharing',
  'invalid_timestamp',
  'not_temperature_sensor',
  'invalid_range',
  'no_matching_sensors',
  'release_gate_closed',
  'house_service_unavailable',
  'house_service_starting',
  'paused_for_restore',
  'setup_not_found',
  'use_upload_stream',
  'upload_busy',
  'native_instance_not_found',
  'no_device_match',
  'ambiguous_device_match',
  'house_automations_required',
  'apple_home_bridge_required',
  'automation_cannot_rewrite',
  'move_already_in_progress',
  'no_devices_to_move',
  'move_not_found',
  'move_invalid_state',
  'move_already_confirmed',
  'device_already_moved',
  'device_is_part',
  'native_device_missing',
  'replacement_not_ready',
  'manual_turn_off_required',
  'ambiguous_capability_match',
  'integration_device_unmatched',
  'move_plan_stale',
  'move_would_loosen_access',
  'move_check_failed',
  'move_in_progress',
  'move_unmatched_control',
  'unmatched_capability_in_use',
  'owner_confirmation_required',
  'invalid_relay_target',
  'native_source_not_answering',
  'ha_not_answering_for_device',
  'already_set_up',
  'invalid_sensor',
  'invalid_siren',
  'invalid_recipient',
  'alarm_disabled',
  'alarm_not_disarmed',
  'has_house_automations',
  'not_movable',
  'missing_dependency',
  'already_imported',
  'import_not_found',
  'ha_read_only',
  'ha_access_denied',
  'not_read',
  'house_automations_unavailable',
  'replacement_off',
  'still_on',
  'in_use',
  'device_not_writable',
  'uses_scene',
  'automation_acts_on_source',
  'ha_still_needed',
  'ha_not_read',
  'source_paused',
] as const;
export const HouseErrorCode = z.enum(HOUSE_ERROR_CODES);
export type HouseErrorCode = z.infer<typeof HouseErrorCode>;

/**
 * Why an `out_of_range` climate target refusal happened, carried in `error.details.reason`
 * alongside `details.code: 'out_of_range'`.
 */
export const HOUSE_CLIMATE_RANGE_REASONS = ['device_range', 'member_limits'] as const;
export const HouseClimateRangeReason = z.enum(HOUSE_CLIMATE_RANGE_REASONS);
export type HouseClimateRangeReason = z.infer<typeof HouseClimateRangeReason>;

/** Structured details carried on pre-commit House refusals (`error.details`). */
export const HouseErrorDetails = z.object({
  code: HouseErrorCode,
  reason: HouseClimateRangeReason.optional(),
  revision: z.number().int().min(1).optional(),
});
export type HouseErrorDetails = z.infer<typeof HouseErrorDetails>;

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
  /** Always 0: nothing waits for the owner's word, as every switch, button and cover starts everyday. */
  toMark: Count,
  gone: Count,
  total: Count,
  /**
   * Devices that show under Doors and gates, and devices in Technical. A box that sends them also answers the
   * `doors`, `door_choices`, `technical` and `technical_choices` device lists; the apps offer those settings only then.
   */
  doors: Count.optional(),
  technical: Count.optional(),
});
export type HouseSettingsCounts = z.infer<typeof HouseSettingsCounts>;

export const HouseMemberPermissionRow = z.object({
  principalId: PrincipalId,
  name: z.string().min(1).max(120),
  /** Dusty access (`talk`, `ask`, `work`) shown beside House permissions in Settings. */
  access: MemberAccess,
  /** Member role (`member` or `admin`); admins cannot manage House or set House permissions. */
  role: MemberRole.default('member'),
  permissions: HouseMemberPermissions,
  defaultForYou: z.array(HouseTileRef).max(HOUSE_FOR_YOU_MAX),
});
export type HouseMemberPermissionRow = z.infer<typeof HouseMemberPermissionRow>;

export const HousePermissionsSetBody = z.object({
  principalId: PrincipalId,
  permissions: HouseMemberPermissions,
  /** Tiles this member's For you starts with (up to 8); omit to keep their current starting tiles. */
  defaultForYou: z.array(HouseTileRef).max(HOUSE_FOR_YOU_MAX).optional(),
});
export type HousePermissionsSetBody = z.infer<typeof HousePermissionsSetBody>;

export const HousePermissionsSetResponse = z.object({
  member: HouseMemberPermissionRow,
});
export type HousePermissionsSetResponse = z.infer<typeof HousePermissionsSetResponse>;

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

/**
 * Which devices `house.devices` lists: all of them, those to place, gone, or with switches, buttons or covers the
 * owner may fine-tune (`to_mark`: everyday, a door or only them, nothing waiting); those that show under Doors and
 * gates (`doors`) and those the owner may mark as one (`door_choices`); those in Technical (`technical`, in the
 * order House shows them) and those the owner may put there (`technical_choices`: not doors and gates, which have
 * their own part).
 */
export const HouseDevicesFilter = z.enum([
  'all',
  'to_place',
  'to_mark',
  'gone',
  'doors',
  'door_choices',
  'technical',
  'technical_choices',
]);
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
  /** The class it works as: the owner's choice when `ownerSetClass`, else everyday or a door by itself. */
  deviceClass: HouseDeviceClass,
  ownerSetClass: z.boolean(),
  /** Always false: nothing waits for the owner's word. */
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
  /** Shows under Doors and gates: a lock, the alarm, or a switch, button or cover that works as a door. */
  door: z.boolean().optional(),
  /**
   * The owner's mark decides whether it shows under Doors and gates (marked a door it does, marked everyday it
   * doesn't). False for a lock or an alarm, which always do, and for a device with nothing that could open.
   */
  doorChoice: z.boolean().optional(),
  /**
   * Its place among the devices it shows with (its room's, or Technical's), lowest first; ties go by name. The owner
   * orders Technical by setting it with `house.devices.set`.
   */
  position: HousePosition.optional(),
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

export const HouseSetupDeviceClassChoice = z.object({
  connectionId: ConnectionId,
  externalId: z.string().min(1).max(256),
  deviceClass: HouseDeviceClass,
});
export type HouseSetupDeviceClassChoice = z.infer<typeof HouseSetupDeviceClassChoice>;

export const HouseSetupBody = z.object({
  name: z.string().trim().min(1).max(80),
  connectionIds: z.array(ConnectionId).max(20).default([]),
  /** Optional owner classifications chosen during setup preview so those devices start marked. */
  deviceClasses: z.array(HouseSetupDeviceClassChoice).max(200).optional(),
  nativeInstanceIds: z.array(HouseNativeInstanceId).max(20).optional(),
});
export type HouseSetupBody = z.infer<typeof HouseSetupBody>;

export const HousePreviewNativeSource = z.object({
  instanceId: HouseNativeInstanceId,
  integration: HouseIntegrationId,
  title: z.string().min(1).max(120),
  selected: z.boolean(),
  answering: z.boolean(),
  roomCount: Count,
  deviceCount: Count,
});
export type HousePreviewNativeSource = z.infer<typeof HousePreviewNativeSource>;

export const HousePreviewSource = z.object({
  connectionId: ConnectionId,
  engine: HouseEngineKind,
  name: z.string().min(1).max(120),
  readOnly: z.boolean(),
  selected: z.boolean(),
  answering: z.boolean(),
  roomCount: Count,
  deviceCount: Count,
});
export type HousePreviewSource = z.infer<typeof HousePreviewSource>;

export const HousePreviewGroup = z.object({
  connectionId: ConnectionId.optional(),
  nativeInstanceId: HouseNativeInstanceId.optional(),
  externalFloorId: z.string().min(1).max(256).nullable(),
  name: z.string().min(1).max(80),
});
export type HousePreviewGroup = z.infer<typeof HousePreviewGroup>;

export const HousePreviewRoom = z.object({
  connectionId: ConnectionId.optional(),
  nativeInstanceId: HouseNativeInstanceId.optional(),
  externalAreaId: z.string().min(1).max(256),
  externalFloorId: z.string().min(1).max(256).nullable(),
  name: z.string().min(1).max(80),
});
export type HousePreviewRoom = z.infer<typeof HousePreviewRoom>;

export const HousePreviewNeedsWord = z.object({
  connectionId: ConnectionId,
  externalId: z.string().min(1).max(256),
  name: z.string().min(1).max(120),
  roomName: z.string().max(80).nullable(),
  what: z.enum(['switch', 'button', 'cover']),
  suggestedClass: HouseDeviceClass.nullable(),
});
export type HousePreviewNeedsWord = z.infer<typeof HousePreviewNeedsWord>;

export const HousePreviewResponse = z.object({
  /** Running native integrations ready to build the house from; omitted for sessions below `HOUSE_SETUP_FIRST_MINOR`. */
  nativeSources: z.array(HousePreviewNativeSource).optional(),
  sources: z.array(HousePreviewSource),
  groups: z.array(HousePreviewGroup),
  rooms: z.array(HousePreviewRoom),
  /** Always empty: setup asks about no switch, button or cover, which all start everyday or as a door. */
  needsWord: z.array(HousePreviewNeedsWord),
});
export type HousePreviewResponse = z.infer<typeof HousePreviewResponse>;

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
  spot: HouseSpot.nullable().optional(),
  sources: z.array(HouseSourceSummary),
});
export type HouseRoomsSetResponse = z.infer<typeof HouseRoomsSetResponse>;

export const HouseDevicesSetBody = z.object({
  deviceId: HouseDeviceId,
  /**
   * Custom owner-chosen name. Apps send `name` only when the person actually edited it (never echo back
   * a localized display name derived from `nameKey`, so showing a Dutch name never pins it).
   */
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

export const HouseScenesPageResponse = z.object({
  houseId: HouseId,
  revision: z.number().int().min(1),
  liveVersion: HouseLiveVersion,
  serverStartId: HouseServerStartId,
  scenes: z.array(ProjectedHouseScene),
  totalScenes: Count,
  nextCursor: Cursor.nullable(),
});
export type HouseScenesPageResponse = z.infer<typeof HouseScenesPageResponse>;

export const HouseSceneSetBody = z.object({
  /** Omit to create a new scene; supply an existing stored scene id to update it. */
  sceneId: HouseSceneId.optional(),
  name: z.string().trim().min(1).max(120),
  roomId: HouseRoomId.nullable().optional(),
  icon: z.string().trim().min(1).max(40).nullable().optional(),
  position: HousePosition.optional(),
  actions: z.array(HouseSceneAction).min(1).max(HOUSE_SCENE_ACTIONS_MAX),
});
export type HouseSceneSetBody = z.infer<typeof HouseSceneSetBody>;

export const HouseSceneSetResponse = z.object({
  scene: ProjectedHouseScene,
  revision: z.number().int().min(1),
});
export type HouseSceneSetResponse = z.infer<typeof HouseSceneSetResponse>;

export const HouseSceneRemoveBody = z.object({
  sceneId: HouseSceneId,
});
export type HouseSceneRemoveBody = z.infer<typeof HouseSceneRemoveBody>;

export const HouseSceneRemoveResponse = z.object({
  removed: z.literal(true),
  sceneId: HouseSceneId,
  revision: z.number().int().min(1),
});
export type HouseSceneRemoveResponse = z.infer<typeof HouseSceneRemoveResponse>;

export const HouseSceneRunBody = z.object({
  sceneId: HouseSceneId,
});
export type HouseSceneRunBody = z.infer<typeof HouseSceneRunBody>;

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
  /**
   * The house's circle as it is now (session minor 83): only to a phone's presence-only key, which can read nothing
   * else, so it learns that the owner moved or cleared the circle.
   */
  spot: HouseSpot.nullable().optional(),
});
export type HousePresenceSetResponse = z.infer<typeof HousePresenceSetResponse>;

// ---------------------------------------------------------------------------------------------------------------
// Native integrations (house service, session minor 53)
// ---------------------------------------------------------------------------------------------------------------

export const HouseNativeIntegrationSummary = z.object({
  id: HouseIntegrationId,
  sharing: HouseIntegrationSharing,
  textKeys: z.array(HouseTextKey),
  canDiscover: z.boolean(),
  /** One instance per box that adds devices while it runs (Matter, Zigbee, Z-Wave); absent from older boxes. */
  single: z.boolean().optional(),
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
  /** Why it isn't answering: `auth_revoked` when the hub refused its saved key (the list says to pair it again). */
  reason: HouseSourceDownReason.nullable().optional(),
  deviceCount: Count,
  /** House source id if this instance is already joined to the house, else null. */
  sourceId: HouseSourceId.nullable(),
  /** Protocol variant (`nibegw` vs `modbus` for Nibe); omitted for sessions below `HOUSE_HEATING_MOVES_MINOR`. */
  protocol: z.string().min(1).max(40).nullable().optional(),
  /** Gateway IP/host for single-target UDP gateways (NibeGW); omitted below `HOUSE_HEATING_MOVES_MINOR`. */
  gatewayHost: z.string().min(1).max(255).nullable().optional(),
  /** Active read-only side-by-side relay target on NibeGW; omitted below `HOUSE_HEATING_MOVES_MINOR`. */
  relay: HouseNibeRelaySetting.nullable().optional(),
  /** Live runtime status of the NibeGW relay (active, fault, or external controller); omitted below `HOUSE_HEATING_MOVES_MINOR`. */
  relayStatus: HouseNibeRelayStatus.nullable().optional(),
});
export type HouseNativeInstanceSummary = z.infer<typeof HouseNativeInstanceSummary>;

export const HouseNativeConfigureBody = z.object({
  instanceId: HouseNativeInstanceId,
  patch: HouseNativeInstancePatch,
});
export type HouseNativeConfigureBody = z.infer<typeof HouseNativeConfigureBody>;

export const HouseNativeConfigureResponse = z.object({
  instance: HouseNativeInstanceSummary,
});
export type HouseNativeConfigureResponse = z.infer<typeof HouseNativeConfigureResponse>;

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
  /**
   * Since when the house, brought back from a backup file onto this Whombat, waits for its owner to start it
   * (`house.native.release`); null or absent: it isn't waiting (absent from boxes before it).
   */
  heldSince: Timestamp.nullable().optional(),
  storeVersion: z.number().int().min(1).nullable(),
  storeFloor: z.number().int().min(1).nullable(),
  integrations: z.array(HouseNativeIntegrationSummary),
  instances: z.array(HouseNativeInstanceSummary),
  /** Box's own LAN IPv4 address when known, for instructions like pointing Home Assistant's Nibe integration here. */
  localAddress: z.string().max(255).nullable().optional(),
});
export type HouseNativeInstancesResponse = z.infer<typeof HouseNativeInstancesResponse>;

export const HouseNativeInstanceRemoveBody = z.object({
  instanceId: HouseNativeInstanceId,
});
export type HouseNativeInstanceRemoveBody = z.infer<typeof HouseNativeInstanceRemoveBody>;

// ---------------------------------------------------------------------------------------------------------------
// House automations supporting state: helpers, sequences, presence, watch checks (session minor 60, `HOUSE_AUTOMATIONS_MINOR`)
// ---------------------------------------------------------------------------------------------------------------

export const HOUSE_AUTOMATION_WATCH_CHECK_IDS = [
  'house.automation_failed',
  'house.automation_refused',
  'house.automation_deadline_failed',
] as const;
export const HouseAutomationWatchCheckId = z.enum(HOUSE_AUTOMATION_WATCH_CHECK_IDS);
export type HouseAutomationWatchCheckId = z.infer<typeof HouseAutomationWatchCheckId>;

export const HouseHelperView = z.object({
  definition: HouseHelperDefinition,
  state: HouseHelperState,
});
export type HouseHelperView = z.infer<typeof HouseHelperView>;

export const HouseAutomationsHelpersResponse = z.object({
  helpers: z.array(HouseHelperView),
});
export type HouseAutomationsHelpersResponse = z.infer<typeof HouseAutomationsHelpersResponse>;

export const HouseAutomationsHelperSetBody = z.discriminatedUnion('action', [
  z.object({ action: z.literal('upsert'), definition: HouseHelperDefinition }).strict(),
  z.object({ action: z.literal('remove'), helperId: HouseHelperId }).strict(),
  z
    .object({
      action: z.literal('operate'),
      helperId: HouseHelperId,
      operation: HouseHelperOperation,
    })
    .strict(),
]);
export type HouseAutomationsHelperSetBody = z.infer<typeof HouseAutomationsHelperSetBody>;

export const HouseAutomationsHelperSetResponse = z.object({
  helper: HouseHelperView.nullable(),
  removed: z.boolean().optional(),
});
export type HouseAutomationsHelperSetResponse = z.infer<typeof HouseAutomationsHelperSetResponse>;

export const HouseAutomationsSequencesResponse = z.object({
  sequences: z.array(HouseSequenceDefinition),
  /** Plain-words step summaries keyed by sequence id (minor `HOUSE_IMPORT_LEFTOVERS_MINOR`+), naming real devices. */
  summaries: z.record(z.string(), HouseHaPlainSummary).optional(),
});
export type HouseAutomationsSequencesResponse = z.infer<typeof HouseAutomationsSequencesResponse>;

export const HouseAutomationsSequenceSetBody = z.discriminatedUnion('action', [
  z.object({ action: z.literal('upsert'), sequence: HouseSequenceDefinition }).strict(),
  z.object({ action: z.literal('remove'), sequenceId: HouseSequenceId }).strict(),
]);
export type HouseAutomationsSequenceSetBody = z.infer<typeof HouseAutomationsSequenceSetBody>;

export const HouseAutomationsSequenceSetResponse = z.object({
  sequence: HouseSequenceDefinition.nullable(),
  removed: z.boolean().optional(),
});
export type HouseAutomationsSequenceSetResponse = z.infer<typeof HouseAutomationsSequenceSetResponse>;

export const HouseAutomationsPresenceSetBody = z.object({
  personId: PrincipalId,
  state: HousePresenceState,
});
export type HouseAutomationsPresenceSetBody = z.infer<typeof HouseAutomationsPresenceSetBody>;

export const HouseAutomationsPresenceSetResponse = z.object({
  personId: PrincipalId,
  state: HousePresenceState,
  updatedAt: Timestamp,
});
export type HouseAutomationsPresenceSetResponse = z.infer<typeof HouseAutomationsPresenceSetResponse>;

export const HouseAutomationWatchCheckView = z.object({
  id: HouseAutomationWatchCheckId,
  title: z.string(),
  on: z.boolean(),
  startsOn: z.boolean(),
});
export type HouseAutomationWatchCheckView = z.infer<typeof HouseAutomationWatchCheckView>;

export const HouseAutomationsWatchResponse = z.object({
  checks: z.array(HouseAutomationWatchCheckView),
});
export type HouseAutomationsWatchResponse = z.infer<typeof HouseAutomationsWatchResponse>;

export const HouseAutomationsSetWatchBody = z.object({
  checkId: HouseAutomationWatchCheckId,
  on: z.boolean(),
});
export type HouseAutomationsSetWatchBody = z.infer<typeof HouseAutomationsSetWatchBody>;

export const HouseAutomationsSetWatchResponse = z.object({
  checkId: HouseAutomationWatchCheckId,
  on: z.boolean(),
});
export type HouseAutomationsSetWatchResponse = z.infer<typeof HouseAutomationsSetWatchResponse>;

/** Removes one device of a native hub or controller from the house service, unpairing it where it can. */
export const HouseNativeDeviceRemoveBody = z.object({
  deviceId: HouseDeviceId,
});
export type HouseNativeDeviceRemoveBody = z.infer<typeof HouseNativeDeviceRemoveBody>;

/**
 * What became of a device removal: the house service's own outcome, or `not_confirmed` when its answer never came (cut
 * off, too late). The device stays in the house then; asking again finishes it.
 */
export const HouseNativeDeviceRemoveOutcome = z.enum([...HouseDeviceRemoveOutcome.options, 'not_confirmed']);
export type HouseNativeDeviceRemoveOutcome = z.infer<typeof HouseNativeDeviceRemoveOutcome>;

export const HouseNativeDeviceRemoveResponse = z.object({
  /** True when the device left the house: `unpaired`, or `forgotten` (the person resets the device too). */
  removed: z.boolean(),
  outcome: HouseNativeDeviceRemoveOutcome,
  /** The integration's reason when `refused` (a light behind a bridge: remove the bridge). */
  detail: z.string().max(300).nullable(),
});
export type HouseNativeDeviceRemoveResponse = z.infer<typeof HouseNativeDeviceRemoveResponse>;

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
      /** Only the devices of this source (an integration's page lists its own devices). */
      sourceId: HouseSourceId.optional(),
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

  preview: endpoint({
    id: 'house.preview',
    method: 'GET',
    path: '/burrows/:burrow/house/preview',
    summary:
      'Preview available sources, rooms, groups and devices needing classification before creating a house',
    params: z.object({ burrow: BurrowParam }),
    response: HousePreviewResponse,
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

  'permissions.set': endpoint({
    id: 'house.permissions.set',
    method: 'PUT',
    path: '/burrows/:burrow/house/permissions',
    summary: 'Set a member’s House permissions and starting For you tiles (owner only)',
    params: z.object({ burrow: BurrowParam }),
    body: HousePermissionsSetBody,
    response: HousePermissionsSetResponse,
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

  scenes: endpoint({
    id: 'house.scenes',
    method: 'GET',
    path: '/burrows/:burrow/house/scenes',
    summary: 'Whombat scenes and built-in per-room All off scenes visible to this viewer (paged)',
    params: z.object({ burrow: BurrowParam }),
    query: z.object({
      roomId: HouseRoomId.optional(),
      includeBuiltIn: QueryBool.optional(),
      cursor: Cursor.optional(),
      limit: limitQuery(HOUSE_SCENES_DEFAULT_LIMIT, HOUSE_SCENES_MAX_LIMIT),
    }),
    response: HouseScenesPageResponse,
  }),

  'scene.set': endpoint({
    id: 'house.scene.set',
    method: 'POST',
    path: '/burrows/:burrow/house/scenes/set',
    summary: 'Create or update a Whombat scene (owner only)',
    params: z.object({ burrow: BurrowParam }),
    body: HouseSceneSetBody,
    response: HouseSceneSetResponse,
  }),

  'scene.remove': endpoint({
    id: 'house.scene.remove',
    method: 'POST',
    path: '/burrows/:burrow/house/scenes/remove',
    summary: 'Remove a stored Whombat scene (owner only)',
    params: z.object({ burrow: BurrowParam }),
    body: HouseSceneRemoveBody,
    response: HouseSceneRemoveResponse,
  }),

  'scene.run': endpoint({
    id: 'house.scene.run',
    method: 'POST',
    path: '/burrows/:burrow/house/scenes/run',
    summary: 'Run a Whombat scene or a room’s All off (commit-then-act receipt op, one record per action)',
    params: z.object({ burrow: BurrowParam }),
    body: HouseSceneRunBody,
    response: HouseSceneRunResult,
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
    summary:
      'Update the viewer’s own presence sharing or report being home or away (never accepts coordinates)',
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

  'native.configure': endpoint({
    id: 'house.native.configure',
    method: 'POST',
    path: '/burrows/:burrow/house/native/instances/configure',
    summary:
      'Update live settings of a running native integration instance such as NibeGW read-only relay (owner only)',
    params: z.object({ burrow: BurrowParam }),
    body: HouseNativeConfigureBody,
    response: HouseNativeConfigureResponse,
  }),
  'native.release': endpoint({
    id: 'house.native.release',
    method: 'POST',
    path: '/burrows/:burrow/house/native/release',
    summary:
      'Start a house brought back from a backup file: its devices are controlled from this Whombat from now on (owner only)',
    params: z.object({ burrow: BurrowParam }),
    response: z.object({ released: z.boolean() }),
  }),

  'automations.helpers': endpoint({
    id: 'house.automations.helpers',
    method: 'GET',
    path: '/burrows/:burrow/house/automations/helpers',
    summary: 'List house automation helpers and their current runtime states (owner only)',
    params: z.object({ burrow: BurrowParam }),
    response: HouseAutomationsHelpersResponse,
  }),

  'automations.helperSet': endpoint({
    id: 'house.automations.helperSet',
    method: 'POST',
    path: '/burrows/:burrow/house/automations/helpers',
    summary: 'Create, update, remove, or operate on a house automation helper (owner only)',
    params: z.object({ burrow: BurrowParam }),
    body: HouseAutomationsHelperSetBody,
    response: HouseAutomationsHelperSetResponse,
  }),

  'automations.sequences': endpoint({
    id: 'house.automations.sequences',
    method: 'GET',
    path: '/burrows/:burrow/house/automations/sequences',
    summary: 'List named house automation sequences (owner only)',
    params: z.object({ burrow: BurrowParam }),
    response: HouseAutomationsSequencesResponse,
  }),

  'automations.sequenceSet': endpoint({
    id: 'house.automations.sequenceSet',
    method: 'POST',
    path: '/burrows/:burrow/house/automations/sequences',
    summary: 'Create, update, or remove a named house automation sequence (owner only)',
    params: z.object({ burrow: BurrowParam }),
    body: HouseAutomationsSequenceSetBody,
    response: HouseAutomationsSequenceSetResponse,
  }),

  'automations.presenceSet': endpoint({
    id: 'house.automations.presenceSet',
    method: 'POST',
    path: '/burrows/:burrow/house/automations/presence',
    summary: 'Set whether a person is home, away or unknown for house automations (owner only)',
    params: z.object({ burrow: BurrowParam }),
    body: HouseAutomationsPresenceSetBody,
    response: HouseAutomationsPresenceSetResponse,
  }),

  'automations.watch': endpoint({
    id: 'house.automations.watch',
    method: 'GET',
    path: '/burrows/:burrow/house/automations/watch',
    summary: 'Read What Whombat watches settings for house automations (owner only)',
    params: z.object({ burrow: BurrowParam }),
    response: HouseAutomationsWatchResponse,
  }),

  'automations.setWatch': endpoint({
    id: 'house.automations.setWatch',
    method: 'POST',
    path: '/burrows/:burrow/house/automations/watch',
    summary: 'Turn a house automation watch check on or off (owner only)',
    params: z.object({ burrow: BurrowParam }),
    body: HouseAutomationsSetWatchBody,
    response: HouseAutomationsSetWatchResponse,
  }),

  'native.deviceRemove': endpoint({
    id: 'house.native.deviceRemove',
    method: 'POST',
    path: '/burrows/:burrow/house/native/devices/remove',
    summary:
      'Remove one native device from the house service, unpairing it where it can, and then from the house (owner only, never resent)',
    params: z.object({ burrow: BurrowParam }),
    body: HouseNativeDeviceRemoveBody,
    response: HouseNativeDeviceRemoveResponse,
  }),

  ...houseMoveEndpoints,

  ...houseAlarmEndpoints,

  ...houseHaAutomationsEndpoints,

  ...houseAppleHomeEndpoints,

  ...houseHistoryEndpoints,

  ...houseSwitchOffEndpoints,
} as const;

export type HouseApiOpName = `house.${keyof typeof houseEndpoints & string}`;
