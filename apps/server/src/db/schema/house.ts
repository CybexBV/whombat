/**
 * Whombat House tables: the household's rooms, groups, sources, devices, capability definitions, For you
 * pins, Home Assistant user mappings, member permissions, and 30-day action records.
 *
 * Written only through the commit pipeline. Live device state is never stored here: each engine owns its
 * own live state.
 */
import type {
  DeskScreenSize,
  HouseActionCommand,
  HouseActionErrorCode,
  HouseActionState,
  HouseCapabilityKind,
  HouseCapabilityMeta,
  HouseClimateLimits,
  HouseColdWatch,
  HouseDeviceClass,
  HouseDevicePlacement,
  HouseDiscoveredArea,
  HouseEngineKind,
  HouseGroupKind,
  HouseIntegrationId,
  HouseInventoryDecision,
  HouseInventoryItemKind,
  HouseInventoryStoredSnapshot,
  HouseMemberPermissions,
  HouseNameKey,
  HousePresenceReportState,
  HouseSceneAction,
  HouseSpot,
  HouseTempUnit,
  HouseTileRef,
  HouseWatchCheckId,
} from '@whombat/core';
import { isNotNull, isNull, sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex } from 'drizzle-orm/pg-core';
import { ts } from './common';
import { catalogConnections } from './connections-catalog';
import { applianceEndpoints } from './managed';
import { principals } from './principals';
import { burrows } from './tenancy';

export const houses = pgTable('houses', {
  id: text('id').primaryKey(),
  burrowId: text('burrow_id')
    .notNull()
    .unique()
    .references(() => burrows.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  revision: integer('revision').notNull().default(1),
  temperatureUnit: text('temperature_unit').$type<HouseTempUnit>().notNull().default('C'),
  insideSensorIds: jsonb('inside_sensor_ids').$type<string[]>().notNull().default([]),
  climateLimits: jsonb('climate_limits').$type<HouseClimateLimits | null>(),
  /** House spot and geofence radius for People presence (separate from the burrow's weather place). */
  spot: jsonb('spot').$type<HouseSpot | null>(),
  createdAt: ts('created_at').notNull(),
  updatedAt: ts('updated_at').notNull(),
});

export const houseSources = pgTable(
  'house_sources',
  {
    id: text('id').primaryKey(),
    houseId: text('house_id')
      .notNull()
      .references(() => houses.id, { onDelete: 'cascade' }),
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    engine: text('engine').$type<HouseEngineKind>().notNull(),
    connectionId: text('connection_id').references(() => catalogConnections.id, { onDelete: 'set null' }),
    nativeInstanceId: text('native_instance_id'),
    nativeIntegration: text('native_integration').$type<HouseIntegrationId | null>(),
    name: text('name').notNull(),
    readOnly: boolean('read_only').notNull().default(false),
    enabled: boolean('enabled').notNull().default(true),
    temperatureUnit: text('temperature_unit').$type<HouseTempUnit>().notNull().default('C'),
    weatherEntityId: text('weather_entity_id'),
    discoveredAreas: jsonb('discovered_areas').$type<HouseDiscoveredArea[]>().notNull().default([]),
    excludedEntities: jsonb('excluded_entities')
      .$type<{ entityId: string; excludedAt: string }[]>()
      .notNull()
      .default([]),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    index('house_sources_house_idx').on(t.houseId),
    uniqueIndex('house_sources_house_conn_uidx')
      .on(t.houseId, t.connectionId)
      .where(isNotNull(t.connectionId)),
    uniqueIndex('house_sources_house_native_uidx')
      .on(t.houseId, t.nativeInstanceId)
      .where(isNotNull(t.nativeInstanceId)),
  ],
);

export const houseGroups = pgTable(
  'house_groups',
  {
    id: text('id').primaryKey(),
    houseId: text('house_id')
      .notNull()
      .references(() => houses.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    kind: text('kind').$type<HouseGroupKind>().notNull().default('rooms'),
    position: integer('position').notNull().default(0),
    externalFloorId: text('external_floor_id'),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [index('house_groups_house_pos_idx').on(t.houseId, t.position)],
);

export const houseRooms = pgTable(
  'house_rooms',
  {
    id: text('id').primaryKey(),
    houseId: text('house_id')
      .notNull()
      .references(() => houses.id, { onDelete: 'cascade' }),
    groupId: text('group_id')
      .notNull()
      .references(() => houseGroups.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    icon: text('icon'),
    position: integer('position').notNull().default(0),
    externalAreaId: text('external_area_id'),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [index('house_rooms_house_group_idx').on(t.houseId, t.groupId, t.position)],
);

export const houseDevices = pgTable(
  'house_devices',
  {
    id: text('id').primaryKey(),
    houseId: text('house_id')
      .notNull()
      .references(() => houses.id, { onDelete: 'cascade' }),
    sourceId: text('source_id')
      .notNull()
      .references(() => houseSources.id, { onDelete: 'cascade' }),
    engine: text('engine').$type<HouseEngineKind>().notNull(),
    placement: text('placement').$type<HouseDevicePlacement>().notNull().default('unplaced'),
    roomId: text('room_id').references(() => houseRooms.id, { onDelete: 'set null' }),
    position: integer('position').notNull().default(0),
    name: text('name').notNull(),
    nameKey: text('name_key').$type<HouseNameKey | null>(),
    nameNumber: integer('name_number'),
    ownerSetName: boolean('owner_set_name').notNull().default(false),
    deviceClass: text('device_class').$type<HouseDeviceClass>().notNull().default('owner'),
    ownerSetClass: boolean('owner_set_class').notNull().default(false),
    hidden: boolean('hidden').notNull().default(false),
    climateLimits: jsonb('climate_limits').$type<HouseClimateLimits | null>(),
    externalId: text('external_id').notNull(),
    deviceExternalId: text('device_external_id'),
    entityId: text('entity_id'),
    unregistered: boolean('unregistered').notNull().default(false),
    ambiguous: boolean('ambiguous').notNull().default(false),
    missingSince: ts('missing_since'),
    goneAt: ts('gone_at'),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    index('house_devices_house_place_idx').on(t.houseId, t.placement, t.roomId),
    uniqueIndex('house_devices_source_ext_uidx').on(t.sourceId, t.externalId),
  ],
);

export const houseCapabilities = pgTable(
  'house_capabilities',
  {
    id: text('id').primaryKey(),
    houseId: text('house_id')
      .notNull()
      .references(() => houses.id, { onDelete: 'cascade' }),
    deviceId: text('device_id')
      .notNull()
      .references(() => houseDevices.id, { onDelete: 'cascade' }),
    sourceId: text('source_id')
      .notNull()
      .references(() => houseSources.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<HouseCapabilityKind>().notNull(),
    name: text('name').notNull(),
    externalId: text('external_id').notNull(),
    deviceExternalId: text('device_external_id'),
    entityId: text('entity_id'),
    unregistered: boolean('unregistered').notNull().default(false),
    ambiguous: boolean('ambiguous').notNull().default(false),
    readOnly: boolean('read_only').notNull().default(false),
    meta: jsonb('meta').$type<HouseCapabilityMeta>().notNull(),
    /** Owner-marked freezer or fridge temperature watch limit on a temperature sensor capability. */
    coldWatch: jsonb('cold_watch').$type<HouseColdWatch | null>(),
    pairedContactId: text('paired_contact_id'),
    position: integer('position').notNull().default(0),
    missingSince: ts('missing_since'),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    index('house_capabilities_device_pos_idx').on(t.deviceId, t.position),
    index('house_capabilities_house_entity_idx').on(t.houseId, t.entityId),
    uniqueIndex('house_capabilities_source_ext_uidx').on(t.sourceId, t.externalId),
  ],
);

export const houseForYou = pgTable(
  'house_for_you',
  {
    houseId: text('house_id')
      .notNull()
      .references(() => houses.id, { onDelete: 'cascade' }),
    principalId: text('principal_id')
      .notNull()
      .references(() => principals.id, { onDelete: 'cascade' }),
    tiles: jsonb('tiles').$type<HouseTileRef[]>().notNull().default([]),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [primaryKey({ name: 'house_for_you_pk', columns: [t.houseId, t.principalId] })],
);

export const housePeopleMap = pgTable(
  'house_people_map',
  {
    id: text('id').primaryKey(),
    houseId: text('house_id')
      .notNull()
      .references(() => houses.id, { onDelete: 'cascade' }),
    sourceId: text('source_id')
      .notNull()
      .references(() => houseSources.id, { onDelete: 'cascade' }),
    haUserId: text('ha_user_id').notNull(),
    haPersonEntityId: text('ha_person_entity_id'),
    haName: text('ha_name').notNull(),
    principalId: text('principal_id').references(() => principals.id, { onDelete: 'set null' }),
    confirmed: boolean('confirmed').notNull().default(false),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    index('house_people_map_house_idx').on(t.houseId),
    uniqueIndex('house_people_map_source_user_uidx').on(t.sourceId, t.haUserId),
  ],
);

export const housePermissions = pgTable(
  'house_permissions',
  {
    houseId: text('house_id')
      .notNull()
      .references(() => houses.id, { onDelete: 'cascade' }),
    principalId: text('principal_id')
      .notNull()
      .references(() => principals.id, { onDelete: 'cascade' }),
    permissions: jsonb('permissions').$type<HouseMemberPermissions>().notNull(),
    defaultForYou: jsonb('default_for_you').$type<HouseTileRef[]>().notNull().default([]),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [primaryKey({ name: 'house_permissions_pk', columns: [t.houseId, t.principalId] })],
);

export const houseScenes = pgTable(
  'house_scenes',
  {
    id: text('id').primaryKey(),
    houseId: text('house_id')
      .notNull()
      .references(() => houses.id, { onDelete: 'cascade' }),
    roomId: text('room_id').references(() => houseRooms.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    icon: text('icon'),
    position: integer('position').notNull().default(0),
    actions: jsonb('actions').$type<HouseSceneAction[]>().notNull().default([]),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [index('house_scenes_house_pos_idx').on(t.houseId, t.position)],
);

export const houseActions = pgTable(
  'house_actions',
  {
    id: text('id').primaryKey(),
    houseId: text('house_id')
      .notNull()
      .references(() => houses.id, { onDelete: 'cascade' }),
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    requestId: text('request_id'),
    op: text('op').$type<'house.act' | 'house.door' | 'house.scene.run' | 'screen.house.act'>().notNull(),
    sceneId: text('scene_id'),
    actorId: text('actor_id')
      .notNull()
      .references(() => principals.id, { onDelete: 'cascade' }),
    deviceId: text('device_id').notNull(),
    capabilityId: text('capability_id').notNull(),
    action: jsonb('action').$type<HouseActionCommand>().notNull(),
    sourceId: text('source_id').notNull(),
    callTarget: text('call_target'),
    state: text('state').$type<HouseActionState>().notNull().default('pending'),
    haContextId: text('ha_context_id'),
    errorCode: text('error_code').$type<HouseActionErrorCode | null>(),
    errorDetail: text('error_detail'),
    createdAt: ts('created_at').notNull(),
    settledAt: ts('settled_at'),
  },
  (t) => [
    index('house_actions_house_ctx_idx').on(t.houseId, t.haContextId).where(isNotNull(t.haContextId)),
    index('house_actions_pending_idx').on(t.createdAt).where(sql`${t.state} = 'pending'`),
    index('house_actions_created_idx').on(t.createdAt),
    uniqueIndex('house_actions_request_uidx')
      .on(t.burrowId, t.actorId, t.op, t.requestId)
      .where(isNotNull(t.requestId)),
  ],
);

export const houseInventories = pgTable(
  'house_inventories',
  {
    houseId: text('house_id')
      .notNull()
      .references(() => houses.id, { onDelete: 'cascade' }),
    sourceId: text('source_id')
      .notNull()
      .references(() => houseSources.id, { onDelete: 'cascade' }),
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    snapshot: jsonb('snapshot').$type<HouseInventoryStoredSnapshot | null>(),
    readAt: ts('read_at'),
    /** Sealed with `KeyCustody.seal` (`house_inventory_token:<houseId>:<sourceId>`); dropped on close or after 24 hours. */
    adminTokenEnc: text('admin_token_enc'),
    adminTokenExpiresAt: ts('admin_token_expires_at'),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    primaryKey({ name: 'house_inventories_pk', columns: [t.houseId, t.sourceId] }),
    index('house_inventories_token_exp_idx')
      .on(t.adminTokenExpiresAt)
      .where(isNotNull(t.adminTokenExpiresAt)),
  ],
);

export const houseInventoryDecisions = pgTable(
  'house_inventory_decisions',
  {
    houseId: text('house_id')
      .notNull()
      .references(() => houses.id, { onDelete: 'cascade' }),
    sourceId: text('source_id')
      .notNull()
      .references(() => houseSources.id, { onDelete: 'cascade' }),
    itemKind: text('item_kind').$type<HouseInventoryItemKind>().notNull(),
    itemKey: text('item_key').notNull(),
    decision: text('decision').$type<HouseInventoryDecision>().notNull(),
    note: text('note'),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    primaryKey({
      name: 'house_inventory_decisions_pk',
      columns: [t.houseId, t.sourceId, t.itemKind, t.itemKey],
    }),
    index('house_inventory_decisions_source_idx').on(t.houseId, t.sourceId),
  ],
);

/**
 * Per-person House presence state. Stores only opt-in sharing and phone-computed Home / Away plus
 * timestamps — never any coordinates.
 */
export const housePresence = pgTable(
  'house_presence',
  {
    houseId: text('house_id')
      .notNull()
      .references(() => houses.id, { onDelete: 'cascade' }),
    principalId: text('principal_id')
      .notNull()
      .references(() => principals.id, { onDelete: 'cascade' }),
    sharing: boolean('sharing').notNull().default(false),
    reportedState: text('reported_state').$type<HousePresenceReportState | null>(),
    reportedAt: ts('reported_at'),
    stateChangedAt: ts('state_changed_at'),
    backgroundAllowed: boolean('background_allowed').notNull().default(true),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [primaryKey({ name: 'house_presence_pk', columns: [t.houseId, t.principalId] })],
);

/**
 * Active and recently resolved house alert episodes, used to deduplicate pushes, withdraw cleared
 * notifications, and verify current permission when a push is tapped (`push.resolve`).
 */
export const houseAlertEvents = pgTable(
  'house_alert_events',
  {
    id: text('id').primaryKey(),
    houseId: text('house_id')
      .notNull()
      .references(() => houses.id, { onDelete: 'cascade' }),
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    alertKey: text('alert_key').notNull(),
    checkId: text('check_id').$type<HouseWatchCheckId>().notNull(),
    subjectId: text('subject_id').notNull(),
    subjectName: text('subject_name').notNull(),
    roomId: text('room_id').references(() => houseRooms.id, { onDelete: 'set null' }),
    deviceId: text('device_id').references(() => houseDevices.id, { onDelete: 'set null' }),
    capabilityId: text('capability_id').references(() => houseCapabilities.id, { onDelete: 'set null' }),
    sourceId: text('source_id').references(() => houseSources.id, { onDelete: 'set null' }),
    urgent: boolean('urgent').notNull().default(false),
    openedAt: ts('opened_at').notNull(),
    resolvedAt: ts('resolved_at'),
    lastPushedAt: ts('last_pushed_at'),
    pushedPrincipalIds: jsonb('pushed_principal_ids').$type<string[]>().notNull().default([]),
    pushGroup: text('push_group').notNull(),
  },
  (t) => [
    uniqueIndex('house_alert_events_house_open_uidx').on(t.houseId, t.alertKey).where(isNull(t.resolvedAt)),
    index('house_alert_events_burrow_opened_idx').on(t.burrowId, t.openedAt),
  ],
);

/**
 * Enrolled Whombat House room screens: each room screen binds a `display` endpoint and a dedicated
 * `system: 'room_screen'` signing principal to one room (or unassigned if that room was deleted).
 */
export const houseRoomScreens = pgTable(
  'house_room_screens',
  {
    id: text('id').primaryKey(),
    houseId: text('house_id')
      .notNull()
      .references(() => houses.id, { onDelete: 'cascade' }),
    burrowId: text('burrow_id')
      .notNull()
      .references(() => burrows.id, { onDelete: 'cascade' }),
    roomId: text('room_id').references(() => houseRooms.id, { onDelete: 'set null' }),
    endpointId: text('endpoint_id')
      .notNull()
      .references(() => applianceEndpoints.id, { onDelete: 'cascade' }),
    principalId: text('principal_id')
      .notNull()
      .references(() => principals.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    device: text('device'),
    cameraDeviceId: text('camera_device_id').references(() => houseDevices.id, { onDelete: 'set null' }),
    size: jsonb('size').$type<DeskScreenSize | null>(),
    lastSeenAt: ts('last_seen_at'),
    createdAt: ts('created_at').notNull(),
    updatedAt: ts('updated_at').notNull(),
  },
  (t) => [
    index('house_room_screens_house_idx').on(t.houseId),
    index('house_room_screens_room_idx').on(t.roomId).where(isNotNull(t.roomId)),
    uniqueIndex('house_room_screens_endpoint_uidx').on(t.endpointId),
    uniqueIndex('house_room_screens_principal_uidx').on(t.principalId),
  ],
);
