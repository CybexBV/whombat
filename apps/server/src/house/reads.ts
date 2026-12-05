/**
 * Read builders for all Whombat House read endpoints:
 * - `house.status`, `house.overview`, `house.room`, `house.device` (paged), `house.settings`, `house.devices` (paged).
 *
 * Every read applies viewer projection before computing counts/tiles/summaries, stays well within
 * the 64 KiB session result limit (even on a 6,000-entity house), and hides House from apps below minor 42.
 */
import {
  decodeHouseRoomCursor,
  EMPTY_HOUSE_PERMISSIONS,
  type HouseAvailableSource,
  type HouseDeviceDetail,
  type HouseDevicesFilter,
  type HouseDevicesPageResponse,
  type HouseDiscoveredArea,
  type HouseEngineKind,
  type HouseExcludedEntity,
  type HouseInsideSensorOption,
  type HouseMemberPermissionRow,
  type HouseOverview,
  type HousePersonMapping,
  type HousePreviewGroup,
  type HousePreviewNativeSource,
  type HousePreviewResponse,
  type HousePreviewRoom,
  type HousePreviewSource,
  type HouseRoomDetail,
  type HouseScenesPageResponse,
  type HouseSettingsCounts,
  type HouseSettingsDeviceItem,
  type HouseSettingsResponse,
  type HouseSourceSummary,
  type HouseStatusResponse,
  type HouseTemperatureCapabilityOption,
  type HouseTileRef,
  type HouseViewer,
  houseThingId,
  isColdWatchCapableSensor,
  newId,
  normalizeHousePermissions,
  projectDeviceDetail,
  projectOverview,
  projectRoom,
  projectScenes,
  viewerPermissions,
} from '@whombat/core';
import { and, asc, eq, isNotNull, isNull } from 'drizzle-orm';
import type { BurrowAccess } from '../auth/request';
import type { Db, Tx } from '../db/client';
import {
  catalogConnections,
  houseAlarms,
  houseCapabilities,
  houseDevices,
  houseForYou,
  houseGroups,
  housePeopleMap,
  housePermissions,
  houseRooms,
  houseSources,
  houses,
  principals,
} from '../db/schema/index';
import { ApiError, notFound } from '../lib/errors';
import type { Services } from '../services';
import {
  houseViewerFor,
  protocolKnowsHouse,
  protocolKnowsHouseFor,
  protocolKnowsHouseMoving,
  protocolKnowsHousePresenceAlerts,
  protocolKnowsHousePreview,
  protocolKnowsHouseScenesFor,
  protocolKnowsHouseSetupFirst,
  protocolKnowsHouseSwitchOff,
  requireHouseOwner,
  snapshotForProtocol,
} from './access';
import { computeMoveOffersForHouse } from './moving';
import { HouseServiceRpcError } from './native-engine';
import { houseServiceFor } from './service';
import {
  alarmDoorItem,
  compareInDevicesList,
  deviceClassNow,
  deviceDoorFacts,
  deviceHasClassChoice,
  inDevicesList,
} from './settings-lists';
import { loadHouseSnapshot } from './snapshot';

const INSIDE_SENSOR_OPTIONS_MAX = 100;
const NEW_AREAS_MAX = 60;

export function engineForCatalogId(catalogId: string): { engine: HouseEngineKind; readOnly: boolean } | null {
  if (catalogId === 'homeassistant') return { engine: 'homeassistant', readOnly: false };
  if (catalogId === 'victron') return { engine: 'victron', readOnly: true };
  if (catalogId === 'unifi_protect') return { engine: 'protect', readOnly: true };
  return null;
}

export async function readHouseStatus(
  services: Services,
  access: BurrowAccess,
  protocolMinor?: number,
): Promise<HouseStatusResponse> {
  if (!protocolKnowsHouseFor(access.principal, protocolMinor)) return { exists: false };
  const viewer = await houseViewerFor(services.db, access, protocolMinor);
  if (!viewer) return { exists: false };

  const [house] = await services.db
    .select({ id: houses.id, name: houses.name })
    .from(houses)
    .where(eq(houses.burrowId, access.burrow.id));
  if (!house) return { exists: false };

  return {
    exists: true,
    houseId: house.id,
    name: house.name,
    role: viewer.role,
    permissions: viewerPermissions(viewer),
  };
}

/** A person's For you tiles: their own, else a member's the owner chose for them, else none. */
export async function forYouRefsOf(
  db: Db | Tx,
  houseId: string,
  principalId: string,
  viewer: HouseViewer,
): Promise<HouseTileRef[]> {
  const [forYouRow] = await db
    .select({ tiles: houseForYou.tiles })
    .from(houseForYou)
    .where(and(eq(houseForYou.houseId, houseId), eq(houseForYou.principalId, principalId)));
  if (forYouRow) return forYouRow.tiles as HouseTileRef[];
  if (viewer.role !== 'member') return [];
  // Members start with the owner's chosen tiles until they save their own For you row.
  const [permRow] = await db
    .select({ defaultForYou: housePermissions.defaultForYou })
    .from(housePermissions)
    .where(and(eq(housePermissions.houseId, houseId), eq(housePermissions.principalId, principalId)));
  return (permRow?.defaultForYou ?? []) as HouseTileRef[];
}

export async function readHouseOverview(
  services: Services,
  access: BurrowAccess,
  protocolMinor?: number,
  opts?: { roomScreen?: boolean },
): Promise<HouseOverview> {
  const viewer = await houseViewerFor(services.db, access, protocolMinor, opts);
  if (!viewer) throw notFound('House');

  const rawSnapshot = await loadHouseSnapshot(services, access.burrow.id);
  if (!rawSnapshot) throw notFound('House');
  const snapshot = snapshotForProtocol(rawSnapshot, protocolMinor);

  const forYouRefs = await forYouRefsOf(services.db, snapshot.houseId, access.principal.id, viewer);
  const overview = projectOverview(snapshot, viewer, forYouRefs, opts);
  if (!overview) throw notFound('House');
  let shaped: HouseOverview = overview;
  if (!protocolKnowsHousePresenceAlerts(protocolMinor)) {
    const { people: _p, alerts: _a, ...rest } = shaped;
    shaped = {
      ...rest,
      forYou: rest.forYou.map((tile) => {
        if (tile.kind === 'room' || tile.kind === 'device' || tile.kind === 'door') {
          const { alert: _ta, ...tileRest } = tile;
          return tileRest;
        }
        return tile;
      }),
      groups: rest.groups.map((g) => ({
        ...g,
        rooms: g.rooms.map(({ alerts: _ra, ...roomRest }) => roomRest),
      })),
    };
  }
  if (!protocolKnowsHousePreview(protocolMinor) && shaped.summary.outsideWeather) {
    const { windBft: _omit, ...weather } = shaped.summary.outsideWeather;
    shaped = { ...shaped, summary: { ...shaped.summary, outsideWeather: weather } };
  }
  // An app that can't run scenes for this person gets no scene tiles, rather than a Run that answers “not found”.
  if (!protocolKnowsHouseScenesFor(access.principal, protocolMinor)) {
    shaped = { ...shaped, forYou: shaped.forYou.filter((tile) => tile.kind !== 'scene') };
  }
  return shaped;
}

export async function readHouseRoom(
  services: Services,
  access: BurrowAccess,
  roomId: string,
  page: { cursor?: string; limit?: number } = {},
  protocolMinor?: number,
): Promise<HouseRoomDetail> {
  const viewer = await houseViewerFor(services.db, access, protocolMinor);
  if (!viewer) throw notFound('Room');

  // Validate cursor before loading the snapshot so bad cursors never hit DB/engine reads.
  if (page.cursor !== undefined && !decodeHouseRoomCursor(page.cursor)) {
    throw new ApiError('bad_request', 'Invalid room page cursor.', {
      details: { code: 'invalid_cursor' },
    });
  }

  const rawSnapshot = await loadHouseSnapshot(services, access.burrow.id, {
    resolveCausesForRoomId: roomId,
  });
  if (!rawSnapshot) throw notFound('Room');
  const snapshot = snapshotForProtocol(rawSnapshot, protocolMinor);

  const detail = projectRoom(snapshot, roomId, viewer, {
    cursor: page.cursor,
    limit: page.limit,
    includeScenes: protocolKnowsHouseScenesFor(access.principal, protocolMinor),
  });
  if (!detail) throw notFound('Room');
  if (!protocolKnowsHousePresenceAlerts(protocolMinor)) {
    const { alerts: _a, room, ...rest } = detail;
    const { alerts: _ra, ...roomRest } = room;
    return { ...rest, room: roomRest };
  }
  return detail;
}

export async function readHouseScenes(
  services: Services,
  access: BurrowAccess,
  query: { roomId?: string; includeBuiltIn?: boolean; cursor?: string; limit?: number } = {},
  protocolMinor?: number,
): Promise<HouseScenesPageResponse> {
  if (!protocolKnowsHouseScenesFor(access.principal, protocolMinor)) throw notFound('House');
  const viewer = await houseViewerFor(services.db, access, protocolMinor);
  if (!viewer) throw notFound('House');

  if (query.cursor !== undefined && !/^\d+$/.test(query.cursor)) {
    throw new ApiError('bad_request', 'Invalid scenes page cursor.', {
      details: { code: 'invalid_cursor' },
    });
  }
  const offset = query.cursor ? Number.parseInt(query.cursor, 10) : 0;
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new ApiError('bad_request', 'Invalid scenes page cursor.', {
      details: { code: 'invalid_cursor' },
    });
  }

  const rawSnapshot = await loadHouseSnapshot(services, access.burrow.id);
  if (!rawSnapshot) throw notFound('House');
  const snapshot = snapshotForProtocol(rawSnapshot, protocolMinor);

  const page = projectScenes(snapshot, viewer, {
    roomId: query.roomId,
    includeBuiltIn: query.includeBuiltIn,
    offset,
    limit: query.limit,
  });
  if (!page) throw notFound('House');
  return {
    houseId: snapshot.houseId,
    revision: snapshot.revision,
    liveVersion: snapshot.liveVersion ?? 0,
    serverStartId: snapshot.serverStartId ?? '',
    scenes: page.scenes,
    totalScenes: page.totalScenes,
    nextCursor: page.nextCursor,
  };
}

export async function readHouseDevice(
  services: Services,
  access: BurrowAccess,
  deviceId: string,
  page: { cursor?: string; limit?: number },
  protocolMinor?: number,
): Promise<HouseDeviceDetail> {
  const viewer = await houseViewerFor(services.db, access, protocolMinor);
  if (!viewer) throw notFound('Device');

  if (page.cursor !== undefined && !/^\d+$/.test(page.cursor)) {
    throw new ApiError('bad_request', 'Invalid device page cursor.', {
      details: { code: 'invalid_cursor' },
    });
  }
  const offset = page.cursor ? Number.parseInt(page.cursor, 10) : 0;
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new ApiError('bad_request', 'Invalid device page cursor.', {
      details: { code: 'invalid_cursor' },
    });
  }

  const rawSnapshot = await loadHouseSnapshot(services, access.burrow.id);
  if (!rawSnapshot) throw notFound('Device');
  const snapshot = snapshotForProtocol(rawSnapshot, protocolMinor);

  const detail = projectDeviceDetail(snapshot, deviceId, viewer, {
    offset,
    limit: page.limit,
  });
  if (!detail) throw notFound('Device');
  let shown: typeof detail = detail;
  if (!protocolKnowsHousePresenceAlerts(protocolMinor)) {
    const { alerts: _a, ...rest } = detail;
    shown = rest;
  }
  if (viewer.role === 'owner' && protocolKnowsHouseMoving(protocolMinor)) {
    const offers = await computeMoveOffersForHouse(services, snapshot.houseId, protocolMinor);
    const moveOffer = offers.byDeviceId.get(deviceId) ?? null;
    if (moveOffer) return { ...shown, moveOffer };
  }
  return shown;
}

export function buildSettingsDeviceItem(
  dev: typeof houseDevices.$inferSelect,
  caps: readonly (typeof houseCapabilities.$inferSelect)[],
  roomName: string | null,
  sourceReadOnly: boolean,
): HouseSettingsDeviceItem {
  const ordered = [...caps].sort((a, b) => a.position - b.position);
  const primaryKinds = [...new Set(ordered.map((c) => c.kind))].slice(0, 8);
  const pairedContactId = ordered.find((c) => c.pairedContactId)?.pairedContactId ?? null;
  const { door, doorChoice } = deviceDoorFacts(dev, ordered, roomName, sourceReadOnly);
  const available = !dev.ambiguous && dev.missingSince === null && dev.goneAt === null;
  const temperatureCapabilities: HouseTemperatureCapabilityOption[] = ordered
    .filter((c) =>
      isColdWatchCapableSensor({
        kind: c.kind,
        meta: c.meta,
        state: { available: true, stale: false, lastChanged: null },
      }),
    )
    .map((c) => ({
      capabilityId: c.id,
      name: c.name,
      coldWatch: c.coldWatch ?? null,
    }));

  return {
    id: dev.id,
    name: dev.name,
    nameKey: dev.ownerSetName ? null : (dev.nameKey ?? null),
    nameNumber: dev.ownerSetName ? null : (dev.nameNumber ?? null),
    placement: dev.placement,
    roomId: dev.roomId,
    deviceClass: deviceClassNow(dev, ordered, roomName),
    ownerSetClass: dev.ownerSetClass,
    // Nothing waits for the owner's word: an unmarked switch, button or cover is everyday.
    needsClass: false,
    hidden: dev.hidden,
    available,
    ambiguous: dev.ambiguous,
    unregistered: dev.unregistered,
    gone: dev.goneAt !== null,
    missingSince: dev.missingSince?.toISOString() ?? null,
    climateLimits: dev.climateLimits ?? null,
    engine: dev.engine,
    sourceId: dev.sourceId,
    capabilityCount: ordered.length,
    primaryKinds,
    pairedContactId,
    door,
    doorChoice,
    position: dev.position,
    ...(temperatureCapabilities.length > 0 ? { temperatureCapabilities } : {}),
  };
}

export async function readHouseSettings(
  services: Services,
  access: BurrowAccess,
  protocolMinor?: number,
): Promise<HouseSettingsResponse> {
  if (!protocolKnowsHouse(protocolMinor)) throw notFound('House');
  await requireHouseOwner(services.db, access);

  const [house] = await services.db.select().from(houses).where(eq(houses.burrowId, access.burrow.id));
  if (!house) throw notFound('House');

  const [
    sourceRows,
    groupRows,
    roomRows,
    deviceRows,
    capRows,
    peopleRows,
    connRows,
    memberRows,
    permRows,
    alarmRows,
  ] = await Promise.all([
    services.db.select().from(houseSources).where(eq(houseSources.houseId, house.id)),
    services.db.select().from(houseGroups).where(eq(houseGroups.houseId, house.id)),
    services.db.select().from(houseRooms).where(eq(houseRooms.houseId, house.id)),
    services.db.select().from(houseDevices).where(eq(houseDevices.houseId, house.id)),
    services.db.select().from(houseCapabilities).where(eq(houseCapabilities.houseId, house.id)),
    services.db.select().from(housePeopleMap).where(eq(housePeopleMap.houseId, house.id)),
    services.db
      .select()
      .from(catalogConnections)
      .where(and(eq(catalogConnections.burrowId, access.burrow.id), eq(catalogConnections.status, 'active'))),
    services.db
      .select({
        id: principals.id,
        name: principals.name,
        memberAccess: principals.memberAccess,
        memberRole: principals.memberRole,
      })
      .from(principals)
      .where(
        and(
          eq(principals.burrowId, access.burrow.id),
          eq(principals.kind, 'person'),
          isNull(principals.system),
          isNotNull(principals.memberAccess),
          isNull(principals.memberRemovedAt),
        ),
      )
      .orderBy(asc(principals.createdAt), asc(principals.id)),
    services.db.select().from(housePermissions).where(eq(housePermissions.houseId, house.id)),
    services.db.select().from(houseAlarms).where(eq(houseAlarms.houseId, house.id)),
  ]);

  const svc = houseServiceFor(services);
  const deviceCountsBySource = new Map<string, number>();
  // Each source's own rooms, not the whole house's: “4 devices in 2 rooms”.
  const roomsBySource = new Map<string, Set<string>>();
  // The source keeping a removed Home Assistant's devices counts them all: every one of them is gone on purpose.
  const keptSourceIds = new Set(sourceRows.filter((s) => s.retiredAt !== null).map((s) => s.id));
  for (const d of deviceRows) {
    if (d.goneAt && !keptSourceIds.has(d.sourceId)) continue;
    deviceCountsBySource.set(d.sourceId, (deviceCountsBySource.get(d.sourceId) ?? 0) + 1);
    if (d.roomId) {
      const rooms = roomsBySource.get(d.sourceId) ?? new Set<string>();
      rooms.add(d.roomId);
      roomsBySource.set(d.sourceId, rooms);
    }
  }

  const activeConnIds = new Set(connRows.map((c) => c.id));
  const knowsSwitchOff = protocolKnowsHouseSwitchOff(protocolMinor);
  // The source that keeps a removed Home Assistant's devices means nothing to an app that can't say what it is.
  const listedSources = knowsSwitchOff ? sourceRows : sourceRows.filter((s) => s.retiredAt === null);
  const sources: HouseSourceSummary[] = listedSources.map((s) => {
    const h = svc.sourceHealthFor(s.id, s.engine);
    const needsConn = s.engine === 'homeassistant' || s.engine === 'victron' || s.engine === 'protect';
    // Paused or kept on purpose, it isn't “not answering”: nothing asks it.
    const quiet = s.pausedAt !== null || s.retiredAt !== null;
    const connInactive = !quiet && needsConn && (!s.connectionId || !activeConnIds.has(s.connectionId));
    const answering = quiet ? true : connInactive ? false : h ? h.answering : true;
    const downSince = answering
      ? null
      : h?.downSince
        ? h.downSince.toISOString()
        : connInactive
          ? s.updatedAt.toISOString()
          : null;
    return {
      id: s.id,
      engine: s.engine,
      connectionId: s.connectionId,
      ...(s.nativeInstanceId ? { nativeInstanceId: s.nativeInstanceId } : {}),
      ...(s.nativeIntegration ? { nativeIntegration: s.nativeIntegration } : {}),
      name: s.name,
      readOnly: s.readOnly,
      temperatureUnit: s.temperatureUnit,
      answering,
      downSince,
      deviceCount: deviceCountsBySource.get(s.id) ?? 0,
      roomCount: roomsBySource.get(s.id)?.size ?? 0,
      ...(knowsSwitchOff && s.pausedAt !== null ? { paused: true } : {}),
      ...(knowsSwitchOff && s.retiredAt !== null ? { retired: true } : {}),
    };
  });

  const usedConnIds = new Set(
    sourceRows.map((s) => s.connectionId).filter((id): id is string => Boolean(id)),
  );
  const availableSources: HouseAvailableSource[] = [];
  for (const conn of connRows) {
    if (usedConnIds.has(conn.id)) continue;
    const mapped = engineForCatalogId(conn.catalogId);
    if (!mapped) continue;
    availableSources.push({
      connectionId: conn.id,
      engine: mapped.engine,
      name: conn.label,
      readOnly: mapped.readOnly || conn.access !== 'manage',
    });
  }

  const roomById = new Map(roomRows.map((r) => [r.id, r]));
  const sourceReadOnly = new Map(sourceRows.map((s) => [s.id, s.readOnly]));
  const sourceOn = new Map(sourceRows.map((s) => [s.id, s.enabled]));
  const capsByDevice = new Map<string, (typeof capRows)[number][]>();
  for (const cap of capRows) {
    const list = capsByDevice.get(cap.deviceId) ?? [];
    list.push(cap);
    capsByDevice.set(cap.deviceId, list);
  }

  const alarmRow = alarmRows[0];
  const counts: HouseSettingsCounts = {
    toPlace: 0,
    toMark: 0,
    gone: 0,
    total: deviceRows.length,
    doors: alarmRow && alarmDoorItem(alarmRow) ? 1 : 0,
    technical: 0,
  };
  const insideSensorOptions: HouseInsideSensorOption[] = [];

  for (const dev of deviceRows) {
    const caps = capsByDevice.get(dev.id) ?? [];
    const roomName = dev.roomId ? (roomById.get(dev.roomId)?.name ?? null) : null;
    if (dev.goneAt !== null) {
      counts.gone += 1;
    } else {
      if (dev.placement === 'unplaced' || dev.ambiguous) counts.toPlace += 1;
      const readOnly = sourceReadOnly.get(dev.sourceId) ?? false;
      // As the lists count them: what the House page shows there (`inDevicesList`).
      const shown = !dev.hidden && (sourceOn.get(dev.sourceId) ?? false);
      if (shown && dev.placement === 'technical') counts.technical = (counts.technical ?? 0) + 1;
      if (shown && dev.placement !== 'unplaced' && deviceDoorFacts(dev, caps, roomName, readOnly).door) {
        counts.doors = (counts.doors ?? 0) + 1;
      }
      if (!dev.hidden && insideSensorOptions.length < INSIDE_SENSOR_OPTIONS_MAX) {
        for (const cap of caps) {
          if (insideSensorOptions.length >= INSIDE_SENSOR_OPTIONS_MAX) break;
          if ((cap.kind === 'sensor' && cap.meta.deviceClass === 'temperature') || cap.kind === 'climate') {
            insideSensorOptions.push({
              capabilityId: cap.id,
              deviceId: dev.id,
              roomName,
              name: cap.name,
              unit: cap.meta.unit,
            });
          }
        }
      }
    }
  }

  const knownAreaIds = new Set(
    roomRows.map((r) => r.externalAreaId).filter((id): id is string => Boolean(id)),
  );
  const newAreas: HouseDiscoveredArea[] = [];
  for (const s of sourceRows) {
    for (const a of s.discoveredAreas ?? []) {
      if (newAreas.length >= NEW_AREAS_MAX) break;
      if (!knownAreaIds.has(a.externalAreaId)) newAreas.push(a);
    }
  }

  const peopleMapping: HousePersonMapping[] = peopleRows.map((p) => ({
    id: p.id,
    sourceId: p.sourceId,
    haUserId: p.haUserId,
    haPersonEntityId: p.haPersonEntityId,
    haName: p.haName,
    principalId: p.principalId,
    confirmed: p.confirmed,
  }));

  const capBySourceEntity = new Map<string, { deviceId: string; name: string }>();
  for (const cap of capRows) {
    if (!cap.entityId) continue;
    const key = `${cap.sourceId}:${cap.entityId}`;
    if (!capBySourceEntity.has(key)) {
      capBySourceEntity.set(key, { deviceId: cap.deviceId, name: cap.name });
    }
  }
  const excludedEntities: HouseExcludedEntity[] = [];
  for (const s of sourceRows) {
    if (s.engine !== 'homeassistant') continue;
    const liveAttached = svc.ha.health(s.id) !== null;
    const records = liveAttached
      ? svc.ha.excludedEntityRecordsOf(s.id).map((r) => ({
          entityId: r.entityId,
          excludedAt: r.excludedAt.toISOString(),
        }))
      : (s.excludedEntities ?? []);
    for (const item of records) {
      const matched = capBySourceEntity.get(`${s.id}:${item.entityId}`);
      excludedEntities.push({
        sourceId: s.id,
        entityId: item.entityId,
        excludedAt: item.excludedAt,
        ...(matched ? { deviceId: matched.deviceId, name: matched.name } : {}),
      });
    }
  }
  excludedEntities.sort(
    (a, b) => a.sourceId.localeCompare(b.sourceId) || a.entityId.localeCompare(b.entityId),
  );

  const permByPrincipal = new Map(permRows.map((p) => [p.principalId, p]));
  const members: HouseMemberPermissionRow[] = memberRows.map((m) => {
    const perm = permByPrincipal.get(m.id);
    return {
      principalId: m.id,
      name: m.name,
      access: m.memberAccess as 'talk' | 'ask' | 'work',
      role: m.memberRole === 'admin' ? 'admin' : 'member',
      permissions: perm ? normalizeHousePermissions(perm.permissions) : { ...EMPTY_HOUSE_PERMISSIONS },
      defaultForYou: (perm?.defaultForYou ?? []) as HouseTileRef[],
    };
  });

  return {
    houseId: house.id,
    name: house.name,
    revision: house.revision,
    temperatureUnit: house.temperatureUnit,
    sources,
    availableSources,
    groups: groupRows
      .sort((a, b) => a.position - b.position)
      .map((g) => ({
        id: g.id,
        name: g.name,
        kind: g.kind,
        position: g.position,
        externalFloorId: g.externalFloorId,
      })),
    rooms: roomRows
      .sort((a, b) => a.position - b.position)
      .map((r) => ({
        id: r.id,
        groupId: r.groupId,
        name: r.name,
        icon: r.icon,
        position: r.position,
        externalAreaId: r.externalAreaId,
      })),
    newAreas,
    insideSensorIds: house.insideSensorIds,
    insideSensorOptions,
    climateLimits: house.climateLimits ?? null,
    ...(protocolKnowsHousePresenceAlerts(protocolMinor)
      ? { spot: house.spot ?? null, houseThingId: houseThingId(house.id) }
      : {}),
    peopleMapping,
    counts,
    members,
    excludedEntities,
  };
}

export async function readHouseDevices(
  services: Services,
  access: BurrowAccess,
  query: { filter: HouseDevicesFilter; q?: string; sourceId?: string; cursor?: string; limit: number },
  protocolMinor?: number,
): Promise<HouseDevicesPageResponse> {
  if (!protocolKnowsHouse(protocolMinor)) throw notFound('House');
  await requireHouseOwner(services.db, access);

  if (query.cursor !== undefined && !/^\d+$/.test(query.cursor)) {
    throw new ApiError('bad_request', 'Invalid devices page cursor.', {
      details: { code: 'invalid_cursor' },
    });
  }
  const offset = query.cursor ? Number.parseInt(query.cursor, 10) : 0;
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new ApiError('bad_request', 'Invalid devices page cursor.', {
      details: { code: 'invalid_cursor' },
    });
  }

  const [house] = await services.db
    .select({ id: houses.id })
    .from(houses)
    .where(eq(houses.burrowId, access.burrow.id));
  if (!house) throw notFound('House');

  const [sourceRows, roomRows, deviceRows, capRows, alarmRows] = await Promise.all([
    services.db.select().from(houseSources).where(eq(houseSources.houseId, house.id)),
    services.db.select().from(houseRooms).where(eq(houseRooms.houseId, house.id)),
    services.db.select().from(houseDevices).where(eq(houseDevices.houseId, house.id)),
    services.db.select().from(houseCapabilities).where(eq(houseCapabilities.houseId, house.id)),
    services.db.select().from(houseAlarms).where(eq(houseAlarms.houseId, house.id)),
  ]);

  const roomById = new Map(roomRows.map((r) => [r.id, r]));
  const sourceReadOnly = new Map(sourceRows.map((s) => [s.id, s.readOnly]));
  const sourceOn = new Map(sourceRows.map((s) => [s.id, s.enabled]));
  const capsByDevice = new Map<string, (typeof capRows)[number][]>();
  for (const cap of capRows) {
    const list = capsByDevice.get(cap.deviceId) ?? [];
    list.push(cap);
    capsByDevice.set(cap.deviceId, list);
  }

  const search = query.q?.trim().toLowerCase() ?? '';
  const listed: { item: HouseSettingsDeviceItem; position: number }[] = [];
  for (const dev of deviceRows) {
    const caps = capsByDevice.get(dev.id) ?? [];
    const roomName = dev.roomId ? (roomById.get(dev.roomId)?.name ?? null) : null;
    const item = buildSettingsDeviceItem(dev, caps, roomName, sourceReadOnly.get(dev.sourceId) ?? false);

    const classChoice = query.filter === 'to_mark' && deviceHasClassChoice(dev, caps, roomName);
    if (!inDevicesList({ ...item, classChoice }, query.filter, sourceOn.get(dev.sourceId) ?? false)) continue;
    if (query.sourceId && dev.sourceId !== query.sourceId) continue;
    if (search && !item.name.toLowerCase().includes(search) && !roomName?.toLowerCase().includes(search)) {
      continue;
    }
    listed.push({ item, position: dev.position });
  }
  const alarm = alarmRows[0] ? alarmDoorItem(alarmRows[0]) : null;
  if (
    alarm &&
    query.filter === 'doors' &&
    !query.sourceId &&
    (!search || alarm.name.toLowerCase().includes(search))
  ) {
    listed.push({ item: alarm, position: 0 });
  }

  listed.sort((a, b) => compareInDevicesList(query.filter, a, b));
  const allItems = listed.map((l) => l.item);

  const slice = allItems.slice(offset, offset + query.limit);
  const nextCursor = offset + slice.length < allItems.length ? String(offset + slice.length) : null;

  return {
    devices: slice,
    nextCursor,
    total: allItems.length,
  };
}

const PREVIEW_GROUPS_MAX = 50;
const PREVIEW_ROOMS_MAX = 200;

/**
 * Read-only preview of available sources and discovered floors/areas before creating a house. It asks about no switch,
 * button or cover: each starts everyday, or as a door when its class or name says so, and the owner fine-tunes later.
 * Temporary engine discovery state is detached before returning.
 */
export async function previewHouseSetup(
  services: Services,
  access: BurrowAccess,
  protocolMinor?: number,
): Promise<HousePreviewResponse> {
  if (!protocolKnowsHousePreview(protocolMinor)) throw notFound('House');
  await requireHouseOwner(services.db, access);

  const connRows = await services.db
    .select()
    .from(catalogConnections)
    .where(and(eq(catalogConnections.burrowId, access.burrow.id), eq(catalogConnections.status, 'active')));

  const eligible = connRows
    .map((row) => {
      const mapped = engineForCatalogId(row.catalogId);
      return mapped ? { row, mapped } : null;
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null);

  const nativeFirst = protocolKnowsHouseSetupFirst(protocolMinor);
  const svc = houseServiceFor(services);
  const nativeSources: HousePreviewNativeSource[] = [];
  const sources: HousePreviewSource[] = [];
  const groups: HousePreviewGroup[] = [];
  const rooms: HousePreviewRoom[] = [];
  const seenFloors = new Set<string>();
  const seenAreas = new Set<string>();
  const tempSources: { sourceId: string; engine: HouseEngineKind }[] = [];

  try {
    if (nativeFirst && svc.native.isConfigured && (await services.newerAutomations.houseServiceReady())) {
      try {
        const status = await svc.native.status();
        for (const inst of status.instances) {
          if (!inst.enabled) continue;
          const discovery = status.paused
            ? {
                complete: false,
                groups: [],
                rooms: [],
                devices: [],
                people: [],
                temperatureUnit: 'C' as const,
              }
            : await svc.native.discoverInstance(inst.id);
          nativeSources.push({
            instanceId: inst.id,
            integration: inst.integration,
            title: inst.title,
            selected: true,
            answering: !status.paused && inst.answering && discovery.complete,
            roomCount: discovery.rooms.length,
            deviceCount: discovery.complete ? discovery.devices.length : inst.deviceCount,
          });
          for (const floor of discovery.groups) {
            if (groups.length >= PREVIEW_GROUPS_MAX) break;
            const floorKey = `native:${inst.id}:${floor.externalFloorId}`;
            if (seenFloors.has(floorKey)) continue;
            seenFloors.add(floorKey);
            groups.push({
              nativeInstanceId: inst.id,
              externalFloorId: floor.externalFloorId,
              name: floor.name,
            });
          }
          for (const room of discovery.rooms) {
            if (rooms.length >= PREVIEW_ROOMS_MAX) break;
            const areaKey = `native:${inst.id}:${room.externalAreaId}`;
            if (seenAreas.has(areaKey)) continue;
            seenAreas.add(areaKey);
            rooms.push({
              nativeInstanceId: inst.id,
              externalAreaId: room.externalAreaId,
              externalFloorId: room.externalFloorId,
              name: room.name,
            });
          }
        }
      } catch (err) {
        // The house service is optional before anything native is set up; skip it when not running.
        if (!(err instanceof HouseServiceRpcError)) throw err;
      }
    }

    for (const { row, mapped } of eligible) {
      const readOnly = mapped.readOnly || row.access !== 'manage';

      const tempSourceId = newId('houseSource');
      tempSources.push({ sourceId: tempSourceId, engine: mapped.engine });
      const engine = svc.engineFor(mapped.engine);
      const discovery = engine
        ? await engine.discover(tempSourceId, row.id)
        : { complete: true, groups: [], rooms: [], devices: [], people: [], temperatureUnit: 'C' as const };

      sources.push({
        connectionId: row.id,
        engine: mapped.engine,
        name: row.label,
        readOnly,
        selected: !nativeFirst,
        answering: discovery.complete,
        roomCount: discovery.rooms.length,
        deviceCount: discovery.devices.length,
      });

      for (const floor of discovery.groups) {
        if (groups.length >= PREVIEW_GROUPS_MAX) break;
        const floorKey = `${row.id}:${floor.externalFloorId}`;
        if (seenFloors.has(floorKey)) continue;
        seenFloors.add(floorKey);
        groups.push({ connectionId: row.id, externalFloorId: floor.externalFloorId, name: floor.name });
      }
      for (const room of discovery.rooms) {
        if (rooms.length >= PREVIEW_ROOMS_MAX) continue;
        const areaKey = `${row.id}:${room.externalAreaId}`;
        if (seenAreas.has(areaKey)) continue;
        seenAreas.add(areaKey);
        rooms.push({
          connectionId: row.id,
          externalAreaId: room.externalAreaId,
          externalFloorId: room.externalFloorId,
          name: room.name,
        });
      }
    }
  } finally {
    for (const s of tempSources) {
      if (s.engine === 'homeassistant') svc.ha.detachSource(s.sourceId);
      else if (s.engine === 'victron') svc.victron.detachSource(s.sourceId);
      else if (s.engine === 'protect') svc.protect.detachSource(s.sourceId);
    }
  }

  return { ...(nativeFirst ? { nativeSources } : {}), sources, groups, rooms, needsWord: [] };
}
