/**
 * Collects the `house` backup category: house settings, sources (matching connections in directory),
 * groups, rooms, non-gone devices and capabilities (rooms, classes, climate limits, paired contacts),
 * For you tiles, Home Assistant user mappings, and active members' House permissions.
 *
 * Never collects action records (`house_actions`), live device state, runtime exclusion/area caches,
 * or room screens' credentials.
 */
import {
  type BackupCategoryEstimate,
  type BackupHouseTileRef,
  type HouseClimateLimits,
  type HouseTempUnit,
  type HouseTileRef,
  normalizeHousePermissions,
} from '@whombat/core';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { Db } from '../../db/client';
import {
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
} from '../../db/schema/index';
import { iso } from '../../lib/time';
import type { Services } from '../../services';
import type { CategoryOut, CollectOut, CollectScope } from './scope';

function normalizeLimits(
  limits: HouseClimateLimits | null | undefined,
  fallbackUnit: HouseTempUnit,
): HouseClimateLimits | null {
  if (!limits) return null;
  return limits.unit ? limits : { ...limits, unit: fallbackUnit };
}

function toBackupTiles(tiles: readonly HouseTileRef[]): BackupHouseTileRef[] {
  const out: BackupHouseTileRef[] = [];
  for (const t of tiles) {
    if (t.kind === 'room') out.push({ kind: 'room', room: t.roomId });
    else if (t.kind === 'device') out.push({ kind: 'device', device: t.deviceId });
    else if (t.kind === 'door') out.push({ kind: 'door', device: t.deviceId, capability: t.capabilityId });
    else if (t.kind === 'scene') out.push({ kind: 'scene', scene: t.sceneId });
    else if (t.kind === 'technical') out.push({ kind: 'technical' });
  }
  return out;
}

/** True when this burrow has a House set up (only then is `house` offered in backups). */
export async function houseOffered(services: Services, burrowId: string): Promise<boolean> {
  const [row] = await services.db.select({ id: houses.id }).from(houses).where(eq(houses.burrowId, burrowId));
  return Boolean(row);
}

/** Cheap size estimate for the `house` category (`offered: false` when no house exists). */
export async function estimateHouse(db: Db, burrowId: string): Promise<BackupCategoryEstimate> {
  const [house] = await db.select({ id: houses.id }).from(houses).where(eq(houses.burrowId, burrowId));
  if (!house) return { id: 'house', count: 0, bytes: 0, offered: false };

  const [[devs], [caps], [rooms], [perms]] = await Promise.all([
    db
      .select({ c: sql<number>`count(*)::int` })
      .from(houseDevices)
      .where(and(eq(houseDevices.houseId, house.id), isNull(houseDevices.goneAt))),
    db
      .select({ c: sql<number>`count(*)::int` })
      .from(houseCapabilities)
      .where(eq(houseCapabilities.houseId, house.id)),
    db.select({ c: sql<number>`count(*)::int` }).from(houseRooms).where(eq(houseRooms.houseId, house.id)),
    db
      .select({ c: sql<number>`count(*)::int` })
      .from(housePermissions)
      .where(eq(housePermissions.houseId, house.id)),
  ]);

  const bytes =
    1500 +
    Number(rooms?.c ?? 0) * 240 +
    Number(devs?.c ?? 0) * 420 +
    Number(caps?.c ?? 0) * 380 +
    Number(perms?.c ?? 0) * 320;
  return { id: 'house', count: 1, bytes, offered: true };
}

/** Collects every House backup record in dependency order. */
export async function collectHouse(scope: CollectScope, out: CategoryOut, _all: CollectOut): Promise<void> {
  const db = scope.db;
  const [house] = await db.select().from(houses).where(eq(houses.burrowId, scope.burrow.id));
  if (!house) return;

  const [sourceRows, groupRows, roomRows, deviceRows, capRows, forYouRows, mapRows, permRows, personRows] =
    await Promise.all([
      db
        .select()
        .from(houseSources)
        .where(eq(houseSources.houseId, house.id))
        .orderBy(asc(houseSources.createdAt), asc(houseSources.id)),
      db
        .select()
        .from(houseGroups)
        .where(eq(houseGroups.houseId, house.id))
        .orderBy(asc(houseGroups.position), asc(houseGroups.id)),
      db
        .select()
        .from(houseRooms)
        .where(eq(houseRooms.houseId, house.id))
        .orderBy(asc(houseRooms.position), asc(houseRooms.id)),
      db
        .select()
        .from(houseDevices)
        .where(and(eq(houseDevices.houseId, house.id), isNull(houseDevices.goneAt)))
        .orderBy(asc(houseDevices.placement), asc(houseDevices.position), asc(houseDevices.id)),
      db
        .select()
        .from(houseCapabilities)
        .where(eq(houseCapabilities.houseId, house.id))
        .orderBy(asc(houseCapabilities.deviceId), asc(houseCapabilities.position), asc(houseCapabilities.id)),
      db
        .select()
        .from(houseForYou)
        .where(eq(houseForYou.houseId, house.id))
        .orderBy(asc(houseForYou.principalId)),
      db
        .select()
        .from(housePeopleMap)
        .where(eq(housePeopleMap.houseId, house.id))
        .orderBy(asc(housePeopleMap.id)),
      db
        .select()
        .from(housePermissions)
        .where(eq(housePermissions.houseId, house.id))
        .orderBy(asc(housePermissions.principalId)),
      db
        .select({
          id: principals.id,
          kind: principals.kind,
          system: principals.system,
          memberAccess: principals.memberAccess,
          memberRemovedAt: principals.memberRemovedAt,
        })
        .from(principals)
        .where(eq(principals.burrowId, scope.burrow.id)),
    ]);

  const activePersonIds = new Set<string>();
  const activeMemberIds = new Set<string>();
  for (const p of personRows) {
    if (p.kind !== 'person' || p.system !== null) continue;
    if (p.memberAccess === null) {
      activePersonIds.add(p.id);
    } else if (p.memberRemovedAt === null) {
      activePersonIds.add(p.id);
      activeMemberIds.add(p.id);
    }
  }

  const keptDeviceIds = new Set(deviceRows.map((d) => d.id));
  const keptCaps = capRows.filter((c) => keptDeviceIds.has(c.deviceId));
  const keptCapIds = new Set(keptCaps.map((c) => c.id));
  const insideSensorIds = (house.insideSensorIds ?? []).filter((id) => keptCapIds.has(id));

  await out.record({
    type: 'house',
    id: house.id,
    name: house.name,
    temperatureUnit: house.temperatureUnit,
    insideSensorIds,
    climateLimits: normalizeLimits(house.climateLimits, house.temperatureUnit),
    createdAt: iso(house.createdAt),
    updatedAt: iso(house.updatedAt),
  });

  for (const src of sourceRows) {
    out.ref(src.connectionId);
    await out.record({
      type: 'house_source',
      id: src.id,
      engine: src.engine,
      connectionId: src.connectionId,
      name: src.name,
      readOnly: src.readOnly,
      enabled: src.enabled,
      temperatureUnit: src.temperatureUnit,
      weatherEntityId: src.weatherEntityId,
      createdAt: iso(src.createdAt),
      updatedAt: iso(src.updatedAt),
    });
  }

  for (const grp of groupRows) {
    await out.record({
      type: 'house_group',
      id: grp.id,
      name: grp.name,
      kind: grp.kind,
      position: grp.position,
      externalFloorId: grp.externalFloorId,
      createdAt: iso(grp.createdAt),
      updatedAt: iso(grp.updatedAt),
    });
  }

  for (const rm of roomRows) {
    await out.record({
      type: 'house_room',
      id: rm.id,
      groupId: rm.groupId,
      name: rm.name,
      icon: rm.icon,
      position: rm.position,
      externalAreaId: rm.externalAreaId,
      createdAt: iso(rm.createdAt),
      updatedAt: iso(rm.updatedAt),
    });
  }

  for (const dev of deviceRows) {
    await out.record({
      type: 'house_device',
      id: dev.id,
      sourceId: dev.sourceId,
      engine: dev.engine,
      placement: dev.placement,
      roomId: dev.roomId,
      position: dev.position,
      name: dev.name,
      nameKey: dev.nameKey,
      nameNumber: dev.nameNumber,
      ownerSetName: dev.ownerSetName,
      deviceClass: dev.deviceClass,
      ownerSetClass: dev.ownerSetClass,
      hidden: dev.hidden,
      climateLimits: normalizeLimits(dev.climateLimits, house.temperatureUnit),
      externalId: dev.externalId,
      deviceExternalId: dev.deviceExternalId,
      entityId: dev.entityId,
      unregistered: dev.unregistered,
      createdAt: iso(dev.createdAt),
      updatedAt: iso(dev.updatedAt),
    });
  }

  for (const cap of keptCaps) {
    await out.record({
      type: 'house_capability',
      id: cap.id,
      device: cap.deviceId,
      sourceId: cap.sourceId,
      kind: cap.kind,
      name: cap.name,
      externalId: cap.externalId,
      deviceExternalId: cap.deviceExternalId,
      entityId: cap.entityId,
      unregistered: cap.unregistered,
      readOnly: cap.readOnly,
      meta: cap.meta,
      pairedContactId:
        cap.pairedContactId && keptCapIds.has(cap.pairedContactId) ? cap.pairedContactId : null,
      position: cap.position,
      createdAt: iso(cap.createdAt),
      updatedAt: iso(cap.updatedAt),
    });
  }

  for (const row of forYouRows) {
    if (!activePersonIds.has(row.principalId)) continue;
    out.ref(row.principalId);
    await out.record({
      type: 'house_for_you',
      principalId: row.principalId,
      tiles: toBackupTiles(row.tiles ?? []),
      updatedAt: iso(row.updatedAt),
    });
  }

  for (const row of mapRows) {
    const keepPrincipal = row.principalId && activePersonIds.has(row.principalId) ? row.principalId : null;
    if (keepPrincipal) out.ref(keepPrincipal);
    await out.record({
      type: 'house_person_map',
      id: row.id,
      sourceId: row.sourceId,
      haUserId: row.haUserId,
      haPersonEntityId: row.haPersonEntityId,
      haName: row.haName,
      principalId: keepPrincipal,
      confirmed: keepPrincipal !== null && row.confirmed,
      updatedAt: iso(row.updatedAt),
    });
  }

  for (const row of permRows) {
    if (!activeMemberIds.has(row.principalId)) continue;
    out.ref(row.principalId);
    await out.record({
      type: 'house_permission',
      principalId: row.principalId,
      permissions: normalizeHousePermissions(row.permissions),
      defaultForYou: toBackupTiles(row.defaultForYou ?? []),
      updatedAt: iso(row.updatedAt),
    });
  }
}
