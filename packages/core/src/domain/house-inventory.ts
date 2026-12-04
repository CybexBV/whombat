/**
 * Whombat House milestone 2 domain model: the inventory of the house's Home Assistant.
 *
 * Pure Zod schemas shared by the server, web app, and phone app. Nothing here is prose:
 * all labels, missing-part notices, takeover buckets, and statuses are structured keys
 * phrased by the apps from their EN and NL catalogs.
 */
import { z } from 'zod';
import { ConnectionId, HouseDeviceId, HouseId, HouseSourceId } from '../ids.js';
import { AutomationId } from './automation-common.js';
import { Count, Cursor, Timestamp } from './common.js';
import { HouseDeviceMoveOffer } from './house.js';
import { HouseIntegrationId } from './house-native.js';

// ---------------------------------------------------------------------------------------------------------------
// Enums & keys
// ---------------------------------------------------------------------------------------------------------------

export const HOUSE_INVENTORY_TAKEOVERS = ['native', 'server', 'cloud', 'none'] as const;
export const HouseInventoryTakeover = z.enum(HOUSE_INVENTORY_TAKEOVERS);
export type HouseInventoryTakeover = z.infer<typeof HouseInventoryTakeover>;

export const HOUSE_INVENTORY_SERVER_KINDS = ['victron', 'unifi_protect', 'device'] as const;
export const HouseInventoryServerKind = z.enum(HOUSE_INVENTORY_SERVER_KINDS);
export type HouseInventoryServerKind = z.infer<typeof HouseInventoryServerKind>;

export const HOUSE_INVENTORY_STATUSES = ['moved', 'decided', 'blocking'] as const;
export const HouseInventoryStatus = z.enum(HOUSE_INVENTORY_STATUSES);
export type HouseInventoryStatus = z.infer<typeof HouseInventoryStatus>;

export const HOUSE_INVENTORY_DECISIONS = ['keep_in_ha', 'drop'] as const;
export const HouseInventoryDecision = z.enum(HOUSE_INVENTORY_DECISIONS);
export type HouseInventoryDecision = z.infer<typeof HouseInventoryDecision>;

export const HOUSE_INVENTORY_ITEM_KINDS = [
  'integration',
  'device',
  'automation',
  'script',
  'scene',
  'helper',
  'notification',
  'apple_home',
] as const;
export const HouseInventoryItemKind = z.enum(HOUSE_INVENTORY_ITEM_KINDS);
export type HouseInventoryItemKind = z.infer<typeof HouseInventoryItemKind>;

export const HOUSE_INVENTORY_SECTIONS = [
  'integrations',
  'devices',
  'automations',
  'scripts',
  'scenes',
  'helpers',
  'notifications',
  'apple_home',
] as const;
export const HouseInventorySection = z.enum(HOUSE_INVENTORY_SECTIONS);
export type HouseInventorySection = z.infer<typeof HouseInventorySection>;

export const HOUSE_INVENTORY_TAKEOVER_FILTERS = [
  'all',
  'native',
  'server',
  'cloud',
  'none',
  'custom',
] as const;
export const HouseInventoryTakeoverFilter = z.enum(HOUSE_INVENTORY_TAKEOVER_FILTERS);
export type HouseInventoryTakeoverFilter = z.infer<typeof HouseInventoryTakeoverFilter>;

export const HOUSE_INVENTORY_STATUS_FILTERS = ['all', 'moved', 'decided', 'blocking'] as const;
export const HouseInventoryStatusFilter = z.enum(HOUSE_INVENTORY_STATUS_FILTERS);
export type HouseInventoryStatusFilter = z.infer<typeof HouseInventoryStatusFilter>;

export const HOUSE_INVENTORY_MISSING_PARTS = [
  'devices',
  'entities',
  'areas',
  'config_entries',
  'manifests',
  'automation_configs',
  'script_configs',
  'scene_configs',
  'homekit_filters',
  'services',
] as const;
export const HouseInventoryMissingPart = z.enum(HOUSE_INVENTORY_MISSING_PARTS);
export type HouseInventoryMissingPart = z.infer<typeof HouseInventoryMissingPart>;

export const HOUSE_INVENTORY_HELPER_KINDS = [
  'input_boolean',
  'input_number',
  'input_select',
  'input_text',
  'input_datetime',
  'input_button',
  'timer',
  'counter',
  'schedule',
  'template',
  'group',
] as const;
export const HouseInventoryHelperKind = z.enum(HOUSE_INVENTORY_HELPER_KINDS);
export type HouseInventoryHelperKind = z.infer<typeof HouseInventoryHelperKind>;

export const HouseInventoryItemKey = z.string().min(1).max(256);
export type HouseInventoryItemKey = z.infer<typeof HouseInventoryItemKey>;

// ---------------------------------------------------------------------------------------------------------------
// Stored inventory shapes (persisted as the last read per Home Assistant source)
// ---------------------------------------------------------------------------------------------------------------

export const HouseInventoryDeviceRef = z.object({
  /** Home Assistant device registry id (or `ent:<entity_id>` when an entity has no device). */
  haDeviceId: z.string().min(1).max(256),
  name: z.string().min(1).max(160),
});
export type HouseInventoryDeviceRef = z.infer<typeof HouseInventoryDeviceRef>;

export const HouseInventoryDevice = z.object({
  /** Stable key for decisions: `dev:<haDeviceId>` or `ent:<entityId>`. */
  key: HouseInventoryItemKey,
  /** Home Assistant device registry id, or null for a standalone entity without a device. */
  haDeviceId: z.string().min(1).max(256).nullable(),
  /** Primary entity id when `haDeviceId` is null (or first entity id of the device). */
  primaryEntityId: z.string().min(1).max(256).nullable(),
  name: z.string().min(1).max(160),
  manufacturer: z.string().max(120).nullable(),
  model: z.string().max(120).nullable(),
  areaId: z.string().max(160).nullable().default(null),
  areaName: z.string().max(120).nullable(),
  labels: z.array(z.string().min(1).max(160)).default([]),
  /** Entity ids belonging to this device (capped for storage compactness, full count in `entityCount`). */
  entityIds: z.array(z.string().min(1).max(256)),
  entityCount: Count,
  disabled: z.boolean(),
  /** Home Assistant device registry `[domain, id]` identifier tuples for strict native matching. */
  identifiers: z.array(z.tuple([z.string().min(1).max(120), z.string().min(1).max(200)])).default([]),
  /** Home Assistant device registry `[type, value]` connection tuples (e.g. `['mac', 'aa:bb:cc:dd:ee:ff']`). */
  connections: z.array(z.tuple([z.string().min(1).max(80), z.string().min(1).max(200)])).default([]),
  /** Home Assistant device registry `serial_number` when reported. */
  serialNumber: z.string().max(160).nullable().default(null),
});
export type HouseInventoryDevice = z.infer<typeof HouseInventoryDevice>;

export const HouseInventoryIntegration = z.object({
  /** Stable key for decisions: `entry:<entryId>`, `entry:<entryId>:zigbee2mqtt`, or `platform:<domain>`. */
  key: HouseInventoryItemKey,
  entryId: z.string().min(1).max(256).nullable(),
  domain: z.string().min(1).max(120),
  title: z.string().min(1).max(160),
  /** Home Assistant config entry state (`loaded`, `setup_error`, `setup_retry`, `not_loaded`, etc.), or null when inferred. */
  state: z.string().max(64).nullable(),
  /** Home Assistant config entry source (`user`, `zeroconf`, `dhcp`, `ssdp`, `import`, etc.), or null when inferred. */
  source: z.string().max(64).nullable(),
  disabled: z.boolean(),
  /** True when `manifest/list` says `is_built_in: false` (HACS or local `custom_components`). */
  custom: z.boolean(),
  /** Home Assistant manifest `iot_class` (`local_push`, `cloud_polling`, etc.) when known. */
  iotClass: z.string().max(64).nullable(),
  takeover: HouseInventoryTakeover,
  /** Present when `takeover === 'native'`. */
  nativeIntegration: HouseIntegrationId.nullable(),
  /** Present when `takeover === 'server'`. */
  serverKind: HouseInventoryServerKind.nullable(),
  /** True when this entry represents Zigbee2MQTT devices hosted over MQTT. */
  zigbee2mqtt: z.boolean(),
  entityCount: Count,
  devices: z.array(HouseInventoryDevice),
});
export type HouseInventoryIntegration = z.infer<typeof HouseInventoryIntegration>;

export const HouseInventoryAutomation = z.object({
  key: HouseInventoryItemKey,
  entityId: z.string().min(1).max(256),
  alias: z.string().min(1).max(160),
  enabled: z.boolean(),
  configReadable: z.boolean(),
  deviceRefs: z.array(HouseInventoryDeviceRef),
  entityIds: z.array(z.string().min(1).max(256)),
  areaIds: z.array(z.string().min(1).max(160)).default([]),
  floorIds: z.array(z.string().min(1).max(160)).default([]),
  labelIds: z.array(z.string().min(1).max(160)).default([]),
});
export type HouseInventoryAutomation = z.infer<typeof HouseInventoryAutomation>;

export const HouseInventoryScript = z.object({
  key: HouseInventoryItemKey,
  entityId: z.string().min(1).max(256),
  alias: z.string().min(1).max(160),
  configReadable: z.boolean(),
  deviceRefs: z.array(HouseInventoryDeviceRef),
  entityIds: z.array(z.string().min(1).max(256)),
  areaIds: z.array(z.string().min(1).max(160)).default([]),
  floorIds: z.array(z.string().min(1).max(160)).default([]),
  labelIds: z.array(z.string().min(1).max(160)).default([]),
});
export type HouseInventoryScript = z.infer<typeof HouseInventoryScript>;

export const HouseInventoryScene = z.object({
  key: HouseInventoryItemKey,
  entityId: z.string().min(1).max(256),
  name: z.string().min(1).max(160),
  configReadable: z.boolean(),
  deviceRefs: z.array(HouseInventoryDeviceRef),
  entityIds: z.array(z.string().min(1).max(256)),
  areaIds: z.array(z.string().min(1).max(160)).default([]),
  floorIds: z.array(z.string().min(1).max(160)).default([]),
  labelIds: z.array(z.string().min(1).max(160)).default([]),
});
export type HouseInventoryScene = z.infer<typeof HouseInventoryScene>;

export const HouseInventoryHelper = z.object({
  key: HouseInventoryItemKey,
  entityId: z.string().min(1).max(256).nullable(),
  entryId: z.string().min(1).max(256).nullable(),
  kind: HouseInventoryHelperKind,
  name: z.string().min(1).max(160),
});
export type HouseInventoryHelper = z.infer<typeof HouseInventoryHelper>;

export const HouseInventoryNotification = z.object({
  key: HouseInventoryItemKey,
  /** Full service name such as `notify.mobile_app_phone` or `notify.send_message`. */
  service: z.string().min(1).max(160),
  name: z.string().min(1).max(160),
  description: z.string().max(240).nullable(),
});
export type HouseInventoryNotification = z.infer<typeof HouseInventoryNotification>;

export const HouseInventoryAppleHomeFilter = z.object({
  includeDomains: z.array(z.string().min(1).max(64)),
  excludeDomains: z.array(z.string().min(1).max(64)),
  includeEntities: z.array(z.string().min(1).max(256)),
  excludeEntities: z.array(z.string().min(1).max(256)),
  includeEntityGlobs: z.array(z.string().min(1).max(256)),
  excludeEntityGlobs: z.array(z.string().min(1).max(256)),
});
export type HouseInventoryAppleHomeFilter = z.infer<typeof HouseInventoryAppleHomeFilter>;

export const HouseInventoryAppleHomeBridge = z.object({
  key: HouseInventoryItemKey,
  entryId: z.string().min(1).max(256),
  title: z.string().min(1).max(160),
  mode: z.enum(['bridge', 'accessory']).nullable(),
  state: z.string().max(64).nullable(),
  disabled: z.boolean(),
  filterReadable: z.boolean(),
  filter: HouseInventoryAppleHomeFilter.nullable(),
  exposedEntityCount: Count.nullable(),
  exposedDeviceCount: Count.nullable(),
  /** Representative sample of exposed entity ids (capped for compactness). */
  sampleEntities: z.array(z.string().min(1).max(256)),
});
export type HouseInventoryAppleHomeBridge = z.infer<typeof HouseInventoryAppleHomeBridge>;

export const HouseHaKnxGroupAddressConfig = z.object({
  write: z.string().min(5).max(16).nullable().optional(),
  state: z.string().min(5).max(16).nullable().optional(),
  passive: z.array(z.string().min(5).max(16)).max(32).optional(),
  dpt: z.string().min(1).max(24).nullable().optional(),
});
export type HouseHaKnxGroupAddressConfig = z.infer<typeof HouseHaKnxGroupAddressConfig>;

/**
 * Normalized config read from Home Assistant's `knx/get_entity_config` for a UI-created KNX entity (`knx_es_<ULID>`).
 * Keeps only the group addresses and thermostat parameters needed to pair it by proof; no raw prose.
 */
export const HouseHaKnxUiEntityConfig = z.object({
  platform: z.string().min(1).max(40),
  addresses: z.record(z.string().min(1).max(64), HouseHaKnxGroupAddressConfig).default({}),
  sceneNumber: z.number().int().min(1).max(64).nullable().optional(),
  buttonPayload: z.string().min(1).max(40).nullable().optional(),
  temperatureStep: z.number().positive().max(5).nullable().optional(),
  setpointShiftStep: z.number().positive().max(5).nullable().optional(),
  setpointShiftMin: z.number().min(-30).max(0).nullable().optional(),
  setpointShiftMax: z.number().min(0).max(30).nullable().optional(),
  minTemp: z.number().min(-20).max(60).nullable().optional(),
  maxTemp: z.number().min(-20).max(60).nullable().optional(),
});
export type HouseHaKnxUiEntityConfig = z.infer<typeof HouseHaKnxUiEntityConfig>;

/** Persisted raw snapshot of the last Home Assistant inventory read (stored in `house_inventories.snapshot`). */
export const HouseInventoryStoredSnapshot = z.object({
  haVersion: z.string().max(64).nullable(),
  readWithAdminToken: z.boolean(),
  missingParts: z.array(HouseInventoryMissingPart),
  integrations: z.array(HouseInventoryIntegration),
  automations: z.array(HouseInventoryAutomation),
  scripts: z.array(HouseInventoryScript),
  scenes: z.array(HouseInventoryScene),
  helpers: z.array(HouseInventoryHelper),
  notifications: z.array(HouseInventoryNotification),
  appleHomeBridges: z.array(HouseInventoryAppleHomeBridge),
  /** Lookup tables (area id -> name/floor/labels, entity id -> name/area/labels) for `search/related` & indirect target matching. */
  areaNames: z.record(z.string(), z.string()).default({}),
  areaFloorIds: z.record(z.string(), z.string()).default({}),
  areaLabels: z.record(z.string(), z.array(z.string())).default({}),
  entityNames: z.record(z.string(), z.string()).default({}),
  entityAreaIds: z.record(z.string(), z.string()).default({}),
  entityLabels: z.record(z.string(), z.array(z.string())).default({}),
  /** Group-address configs read via `knx/get_entity_config` for UI-created KNX entities (`knx_es_*`), keyed by `entity_id`. */
  knxUiEntities: z.record(z.string(), HouseHaKnxUiEntityConfig).optional(),
});
export type HouseInventoryStoredSnapshot = z.infer<typeof HouseInventoryStoredSnapshot>;

// ---------------------------------------------------------------------------------------------------------------
// Owner decisions, summary counts, and projected view shapes
// ---------------------------------------------------------------------------------------------------------------

export const HouseInventoryDecisionRecord = z.object({
  itemKind: HouseInventoryItemKind,
  itemKey: HouseInventoryItemKey,
  decision: HouseInventoryDecision,
  note: z.string().max(240).nullable(),
  updatedAt: Timestamp,
});
export type HouseInventoryDecisionRecord = z.infer<typeof HouseInventoryDecisionRecord>;

export const HouseInventoryStatusCounts = z.object({
  moved: Count,
  decided: Count,
  keepInHa: Count,
  drop: Count,
  blocking: Count,
  total: Count,
});
export type HouseInventoryStatusCounts = z.infer<typeof HouseInventoryStatusCounts>;

export const HouseInventoryTakeoverCounts = z.object({
  native: Count,
  server: Count,
  cloud: Count,
  none: Count,
  custom: Count,
});
export type HouseInventoryTakeoverCounts = z.infer<typeof HouseInventoryTakeoverCounts>;

export const HouseInventorySummary = z.object({
  overall: HouseInventoryStatusCounts,
  integrations: HouseInventoryStatusCounts,
  devices: HouseInventoryStatusCounts,
  byTakeover: HouseInventoryTakeoverCounts,
  automations: HouseInventoryStatusCounts,
  scripts: HouseInventoryStatusCounts,
  scenes: HouseInventoryStatusCounts,
  helpers: HouseInventoryStatusCounts,
  notifications: HouseInventoryStatusCounts,
  appleHomeBridges: HouseInventoryStatusCounts,
});
export type HouseInventorySummary = z.infer<typeof HouseInventorySummary>;

export const HouseInventoryDeviceView = z.object({
  key: HouseInventoryItemKey,
  integrationKey: HouseInventoryItemKey,
  haDeviceId: z.string().min(1).max(256).nullable(),
  primaryEntityId: z.string().min(1).max(256).nullable(),
  name: z.string().min(1).max(160),
  manufacturer: z.string().max(120).nullable(),
  model: z.string().max(120).nullable(),
  areaName: z.string().max(120).nullable(),
  entityCount: Count,
  disabled: z.boolean(),
  whombatDeviceId: HouseDeviceId.nullable(),
  moved: z.boolean(),
  exposedToAppleHome: z.boolean(),
  status: HouseInventoryStatus,
  decision: HouseInventoryDecision.nullable(),
  /** True when the displayed decision comes from the parent integration rather than a per-device override. */
  decisionInherited: z.boolean(),
  note: z.string().max(240).nullable(),
  /** Present when an unambiguous hardware/protocol match exists against a native integration. */
  moveOffer: HouseDeviceMoveOffer.nullable().optional(),
});
export type HouseInventoryDeviceView = z.infer<typeof HouseInventoryDeviceView>;

export const HouseInventoryIntegrationView = z.object({
  key: HouseInventoryItemKey,
  entryId: z.string().min(1).max(256).nullable(),
  domain: z.string().min(1).max(120),
  title: z.string().min(1).max(160),
  state: z.string().max(64).nullable(),
  source: z.string().max(64).nullable(),
  disabled: z.boolean(),
  custom: z.boolean(),
  iotClass: z.string().max(64).nullable(),
  takeover: HouseInventoryTakeover,
  nativeIntegration: HouseIntegrationId.nullable(),
  serverKind: HouseInventoryServerKind.nullable(),
  zigbee2mqtt: z.boolean(),
  entityCount: Count,
  deviceCount: Count,
  devicesCounts: HouseInventoryStatusCounts,
  /** True when only a prefix of this integration's devices fit inline; fetch more with `section: 'devices'`. */
  devicesTruncated: z.boolean(),
  devices: z.array(HouseInventoryDeviceView),
  moved: z.boolean(),
  status: HouseInventoryStatus,
  decision: HouseInventoryDecision.nullable(),
  note: z.string().max(240).nullable(),
});
export type HouseInventoryIntegrationView = z.infer<typeof HouseInventoryIntegrationView>;

export const HouseInventoryAutomationView = HouseInventoryAutomation.extend({
  status: HouseInventoryStatus,
  decision: HouseInventoryDecision.nullable(),
  note: z.string().max(240).nullable(),
});
export type HouseInventoryAutomationView = z.infer<typeof HouseInventoryAutomationView>;

export const HouseInventoryScriptView = HouseInventoryScript.extend({
  status: HouseInventoryStatus,
  decision: HouseInventoryDecision.nullable(),
  note: z.string().max(240).nullable(),
});
export type HouseInventoryScriptView = z.infer<typeof HouseInventoryScriptView>;

export const HouseInventorySceneView = HouseInventoryScene.extend({
  status: HouseInventoryStatus,
  decision: HouseInventoryDecision.nullable(),
  note: z.string().max(240).nullable(),
});
export type HouseInventorySceneView = z.infer<typeof HouseInventorySceneView>;

export const HouseInventoryHelperView = HouseInventoryHelper.extend({
  status: HouseInventoryStatus,
  decision: HouseInventoryDecision.nullable(),
  note: z.string().max(240).nullable(),
});
export type HouseInventoryHelperView = z.infer<typeof HouseInventoryHelperView>;

export const HouseInventoryNotificationView = HouseInventoryNotification.extend({
  status: HouseInventoryStatus,
  decision: HouseInventoryDecision.nullable(),
  note: z.string().max(240).nullable(),
});
export type HouseInventoryNotificationView = z.infer<typeof HouseInventoryNotificationView>;

export const HouseInventoryAppleHomeBridgeView = HouseInventoryAppleHomeBridge.extend({
  status: HouseInventoryStatus,
  decision: HouseInventoryDecision.nullable(),
  note: z.string().max(240).nullable(),
});
export type HouseInventoryAppleHomeBridgeView = z.infer<typeof HouseInventoryAppleHomeBridgeView>;

export const HouseInventorySourceInfo = z.object({
  sourceId: HouseSourceId,
  name: z.string().min(1).max(120),
  connectionId: ConnectionId.nullable(),
  readAt: Timestamp.nullable(),
  hasAdminToken: z.boolean(),
  adminTokenExpiresAt: Timestamp.nullable(),
});
export type HouseInventorySourceInfo = z.infer<typeof HouseInventorySourceInfo>;

export const HouseInventoryPage = z.discriminatedUnion('section', [
  z.object({
    section: z.literal('integrations'),
    integrations: z.array(HouseInventoryIntegrationView),
    nextCursor: Cursor.nullable(),
    total: Count,
  }),
  z.object({
    section: z.literal('devices'),
    integrationKey: HouseInventoryItemKey.nullable(),
    devices: z.array(HouseInventoryDeviceView),
    nextCursor: Cursor.nullable(),
    total: Count,
  }),
  z.object({
    section: z.literal('automations'),
    automations: z.array(HouseInventoryAutomationView),
    nextCursor: Cursor.nullable(),
    total: Count,
  }),
  z.object({
    section: z.literal('scripts'),
    scripts: z.array(HouseInventoryScriptView),
    nextCursor: Cursor.nullable(),
    total: Count,
  }),
  z.object({
    section: z.literal('scenes'),
    scenes: z.array(HouseInventorySceneView),
    nextCursor: Cursor.nullable(),
    total: Count,
  }),
  z.object({
    section: z.literal('helpers'),
    helpers: z.array(HouseInventoryHelperView),
    nextCursor: Cursor.nullable(),
    total: Count,
  }),
  z.object({
    section: z.literal('notifications'),
    notifications: z.array(HouseInventoryNotificationView),
    nextCursor: Cursor.nullable(),
    total: Count,
  }),
  z.object({
    section: z.literal('apple_home'),
    appleHomeBridges: z.array(HouseInventoryAppleHomeBridgeView),
    nextCursor: Cursor.nullable(),
    total: Count,
  }),
]);
export type HouseInventoryPage = z.infer<typeof HouseInventoryPage>;

export const HouseInventoryReadResponse = z.object({
  houseId: HouseId,
  sources: z.array(HouseInventorySourceInfo),
  sourceId: HouseSourceId.nullable(),
  hasRead: z.boolean(),
  readAt: Timestamp.nullable(),
  haVersion: z.string().max(64).nullable(),
  readWithAdminToken: z.boolean(),
  hasAdminToken: z.boolean(),
  adminTokenExpiresAt: Timestamp.nullable(),
  missingParts: z.array(HouseInventoryMissingPart),
  summary: HouseInventorySummary.nullable(),
  page: HouseInventoryPage,
});
export type HouseInventoryReadResponse = z.infer<typeof HouseInventoryReadResponse>;

// ---------------------------------------------------------------------------------------------------------------
// Device dependants (`house.inventory.related`, on demand via HA `search/related`)
// ---------------------------------------------------------------------------------------------------------------

export const HouseInventoryRelatedRef = z.object({
  id: z.string().min(1).max(256),
  name: z.string().min(1).max(160),
});
export type HouseInventoryRelatedRef = z.infer<typeof HouseInventoryRelatedRef>;

export const HouseInventoryWhombatAutomationRef = z.object({
  automationId: AutomationId,
  name: z.string().min(1).max(160),
  enabled: z.boolean(),
});
export type HouseInventoryWhombatAutomationRef = z.infer<typeof HouseInventoryWhombatAutomationRef>;

export const HouseInventoryRelatedResponse = z.object({
  sourceId: HouseSourceId,
  targetKind: z.enum(['device', 'entity']),
  targetId: z.string().min(1).max(256),
  targetName: z.string().min(1).max(160),
  /** True when Home Assistant refused `search/related` (e.g. non-admin token without an admin token set). */
  haAccessDenied: z.boolean(),
  automations: z.array(HouseInventoryRelatedRef),
  scripts: z.array(HouseInventoryRelatedRef),
  scenes: z.array(HouseInventoryRelatedRef),
  groups: z.array(HouseInventoryRelatedRef),
  areas: z.array(HouseInventoryRelatedRef),
  configEntries: z.array(HouseInventoryRelatedRef),
  whombatAutomations: z.array(HouseInventoryWhombatAutomationRef),
  appleHomeBridges: z.array(HouseInventoryRelatedRef),
});
export type HouseInventoryRelatedResponse = z.infer<typeof HouseInventoryRelatedResponse>;
