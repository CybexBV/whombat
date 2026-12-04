/**
 * Collects the `house` backup category: house settings (its spot, Apple Home), sources (matching connections in
 * directory, a native source with its house service instance), groups, rooms, non-gone devices and capabilities (rooms,
 * classes, climate limits, paired contacts, cold watches), scenes, For you tiles, Home Assistant user mappings, active
 * members' House permissions, the alarm's settings, helpers, sequences and hourly history; and the house service's
 * copy (its instances, keys and files) as the file's own entry.
 *
 * Never collects action records (`house_actions`), live device state, the alarm's state, short-term history, runtime
 * exclusion/area caches, or room screens' credentials.
 */
import {
  BACKUP_HOUSE_HISTORY_HOURS_MAX,
  type BackupCategoryEstimate,
  type BackupHouseHistoryHour,
  type BackupHouseTileRef,
  collectBackupIds,
  type HouseClimateLimits,
  type HouseTempUnit,
  type HouseTileRef,
  isBuiltInAllOffSceneId,
  type JsonObject,
  normalizeHousePermissions,
  roomIdForAllOffSceneId,
} from '@whombat/core';
import { and, asc, eq, gt, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { Db } from '../../db/client';
import {
  houseAlarms,
  houseCapabilities,
  houseDevices,
  houseForYou,
  houseGroups,
  houseHelpers,
  houseHistoryHourly,
  housePeopleMap,
  housePermissions,
  houseRooms,
  houseScenes,
  houseSequences,
  houseSources,
  houses,
  principals,
} from '../../db/schema/index';
import { iso } from '../../lib/time';
import type { Services } from '../../services';
import { spoolHouseServiceCopy } from '../house-service';
import type { CategoryOut, CollectOut, CollectScope } from './scope';

function normalizeLimits(
  limits: HouseClimateLimits | null | undefined,
  fallbackUnit: HouseTempUnit,
): HouseClimateLimits | null {
  if (!limits) return null;
  return limits.unit ? limits : { ...limits, unit: fallbackUnit };
}

function toBackupTiles(
  tiles: readonly HouseTileRef[],
  roomIds: readonly { id: string }[],
): BackupHouseTileRef[] {
  const out: BackupHouseTileRef[] = [];
  for (const t of tiles) {
    if (t.kind === 'room') out.push({ kind: 'room', room: t.roomId });
    else if (t.kind === 'device') out.push({ kind: 'device', device: t.deviceId });
    else if (t.kind === 'door') out.push({ kind: 'door', device: t.deviceId, capability: t.capabilityId });
    else if (t.kind === 'scene') {
      // A room's own All off is named after its room: the room goes with it, so the scene can follow it.
      const room = isBuiltInAllOffSceneId(t.sceneId) ? roomIdForAllOffSceneId(t.sceneId, roomIds) : null;
      out.push({ kind: 'scene', scene: t.sceneId, ...(room ? { room } : {}) });
    } else if (t.kind === 'technical') out.push({ kind: 'technical' });
  }
  return out;
}

/** Hourly history rows read per query while collecting. */
const HISTORY_PAGE_ROWS = 5000;

/**
 * Every kept capability's hourly history, read a page at a time (by capability and hour) and written as records of up
 * to 31 days of hours with the same kind, unit and origin.
 */
async function collectHistory(db: Db, out: CategoryOut, capIds: readonly string[]): Promise<void> {
  if (capIds.length === 0) return;
  const ids = [...capIds].sort();
  type Row = typeof houseHistoryHourly.$inferSelect;
  let group: {
    capability: string;
    statKind: Row['statKind'];
    unit: string;
    origin: Row['origin'];
    from: number;
    hours: BackupHouseHistoryHour[];
  } | null = null;
  const flush = async () => {
    if (!group) return;
    await out.record({
      type: 'house_history',
      capability: group.capability,
      statKind: group.statKind,
      unit: group.unit,
      origin: group.origin,
      from: new Date(group.from).toISOString(),
      hours: group.hours,
    });
    group = null;
  };
  // A few hundred capabilities at a time keep each query's id list short.
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    let after: { capabilityId: string; bucketStart: Date } | null = null;
    for (;;) {
      const page: Row[] = await db
        .select()
        .from(houseHistoryHourly)
        .where(
          and(
            inArray(houseHistoryHourly.capabilityId, chunk),
            after
              ? or(
                  gt(houseHistoryHourly.capabilityId, after.capabilityId),
                  and(
                    eq(houseHistoryHourly.capabilityId, after.capabilityId),
                    gt(houseHistoryHourly.bucketStart, after.bucketStart),
                  ),
                )
              : undefined,
          ),
        )
        .orderBy(asc(houseHistoryHourly.capabilityId), asc(houseHistoryHourly.bucketStart))
        .limit(HISTORY_PAGE_ROWS);
      for (const r of page) {
        const at = r.bucketStart.getTime();
        const g = group as typeof group;
        const offset = g ? Math.round((at - g.from) / 3_600_000) : 0;
        if (
          !g ||
          g.capability !== r.capabilityId ||
          g.statKind !== r.statKind ||
          g.unit !== r.unit ||
          g.origin !== r.origin ||
          g.hours.length >= BACKUP_HOUSE_HISTORY_HOURS_MAX ||
          offset > 1_000_000
        ) {
          await flush();
          group = {
            capability: r.capabilityId,
            statKind: r.statKind,
            unit: r.unit.slice(0, 64),
            origin: r.origin,
            from: at,
            hours: [],
          };
        }
        const cur = group as unknown as { from: number; hours: BackupHouseHistoryHour[] };
        const finite = (v: number | null) => (v !== null && Number.isFinite(v) ? v : null);
        cur.hours.push([
          Math.round((at - cur.from) / 3_600_000),
          finite(r.mean),
          finite(r.min),
          finite(r.max),
          finite(r.sum),
          finite(r.state),
          finite(r.change),
          Math.max(0, r.samples),
          Math.min(3_600_000, Math.max(0, r.coveredMs)),
        ]);
      }
      if (page.length < HISTORY_PAGE_ROWS) break;
      const last = page[page.length - 1] as Row;
      after = { capabilityId: last.capabilityId, bucketStart: last.bucketStart };
    }
  }
  await flush();
}

/**
 * The devices the file carries: those still here, and the ones a removed Home Assistant's kept source holds (gone and
 * hidden on purpose, kept for their history).
 */
function carriedDevices(db: Db, houseId: string) {
  return and(
    eq(houseDevices.houseId, houseId),
    or(
      isNull(houseDevices.goneAt),
      inArray(
        houseDevices.sourceId,
        db
          .select({ id: houseSources.id })
          .from(houseSources)
          .where(and(eq(houseSources.houseId, houseId), isNotNull(houseSources.retiredAt))),
      ),
    ),
  );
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

  const [[devs], [caps], [rooms], [perms], [hours]] = await Promise.all([
    db.select({ c: sql<number>`count(*)::int` }).from(houseDevices).where(carriedDevices(db, house.id)),
    db
      .select({ c: sql<number>`count(*)::int` })
      .from(houseCapabilities)
      .where(eq(houseCapabilities.houseId, house.id)),
    db.select({ c: sql<number>`count(*)::int` }).from(houseRooms).where(eq(houseRooms.houseId, house.id)),
    db
      .select({ c: sql<number>`count(*)::int` })
      .from(housePermissions)
      .where(eq(housePermissions.houseId, house.id)),
    db
      .select({ c: sql<number>`count(*)::int` })
      .from(houseHistoryHourly)
      .where(
        inArray(
          houseHistoryHourly.capabilityId,
          db
            .select({ id: houseCapabilities.id })
            .from(houseCapabilities)
            .where(eq(houseCapabilities.houseId, house.id)),
        ),
      ),
  ]);

  const bytes =
    1500 +
    Number(rooms?.c ?? 0) * 240 +
    Number(devs?.c ?? 0) * 420 +
    Number(caps?.c ?? 0) * 380 +
    Number(perms?.c ?? 0) * 320 +
    // An hour of history is about 60 bytes in the file.
    Number(hours?.c ?? 0) * 60;
  return { id: 'house', count: 1, bytes, offered: true };
}

/** Collects every House backup record in dependency order. */
export async function collectHouse(scope: CollectScope, out: CategoryOut, all: CollectOut): Promise<void> {
  const db = scope.db;
  const [house] = await db.select().from(houses).where(eq(houses.burrowId, scope.burrow.id));
  if (!house) return;

  const [
    sourceRows,
    groupRows,
    roomRows,
    deviceRows,
    capRows,
    forYouRows,
    mapRows,
    permRows,
    personRows,
    sceneRows,
    alarmRows,
    helperRows,
    sequenceRows,
  ] = await Promise.all([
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
      .where(carriedDevices(db, house.id))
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
    db
      .select()
      .from(houseScenes)
      .where(eq(houseScenes.houseId, house.id))
      .orderBy(asc(houseScenes.position), asc(houseScenes.id)),
    db.select().from(houseAlarms).where(eq(houseAlarms.houseId, house.id)),
    db.select().from(houseHelpers).where(eq(houseHelpers.houseId, house.id)).orderBy(asc(houseHelpers.id)),
    db
      .select()
      .from(houseSequences)
      .where(eq(houseSequences.houseId, house.id))
      .orderBy(asc(houseSequences.id)),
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
    spot: house.spot ?? null,
    appleHome: house.appleHome ?? null,
    energyPicks: (house.energyPicks ?? null) as JsonObject | null,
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
      nativeInstanceId: src.nativeInstanceId,
      nativeIntegration: src.nativeInstanceId ? src.nativeIntegration : null,
      name: src.name,
      readOnly: src.readOnly,
      enabled: src.enabled,
      temperatureUnit: src.temperatureUnit,
      weatherEntityId: src.weatherEntityId,
      pausedAt: src.pausedAt ? iso(src.pausedAt) : null,
      retiredAt: src.retiredAt ? iso(src.retiredAt) : null,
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
      originHaSourceId: dev.originHaSourceId,
      originHaDeviceId: dev.originHaDeviceId,
      originHaExternalId: dev.originHaExternalId,
      originHaEntityIds: dev.originHaEntityIds ?? [],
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
      coldWatch: cap.coldWatch ?? null,
      originHaEntityId: cap.originHaEntityId,
      position: cap.position,
      createdAt: iso(cap.createdAt),
      updatedAt: iso(cap.updatedAt),
    });
  }

  // Scenes before For you, whose tiles name them.
  for (const sc of sceneRows) {
    await out.record({
      type: 'house_scene',
      id: sc.id,
      roomId: sc.roomId,
      name: sc.name,
      icon: sc.icon,
      position: sc.position,
      actions: (sc.actions ?? [])
        .filter((a) => keptCapIds.has(a.capabilityId))
        .map((a) => ({ device: a.deviceId, capability: a.capabilityId, action: a.action })),
      createdAt: iso(sc.createdAt),
      updatedAt: iso(sc.updatedAt),
    });
  }

  // The alarm's settings, never its state; its people are referred to like For you's. Before For you and the
  // members' permissions, whose tiles may name the alarm's panel.
  for (const alarm of alarmRows) {
    for (const id of alarm.config.notifyPrincipalIds ?? []) if (activePersonIds.has(id)) out.ref(id);
    await out.record({
      type: 'house_alarm',
      device: alarm.deviceId,
      capability: alarm.capabilityId,
      source: alarm.sourceId,
      config: {
        ...alarm.config,
        notifyPrincipalIds: alarm.config.notifyPrincipalIds?.filter((id) => activePersonIds.has(id)) ?? null,
      } as unknown as JsonObject,
      createdAt: iso(alarm.createdAt),
      updatedAt: iso(alarm.updatedAt),
    });
  }

  for (const row of forYouRows) {
    if (!activePersonIds.has(row.principalId)) continue;
    out.ref(row.principalId);
    await out.record({
      type: 'house_for_you',
      principalId: row.principalId,
      tiles: toBackupTiles(row.tiles ?? [], roomRows),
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
      defaultForYou: toBackupTiles(row.defaultForYou ?? [], roomRows),
      updatedAt: iso(row.updatedAt),
    });
  }

  for (const h of helperRows) {
    await out.record({
      type: 'house_helper',
      definition: h.definition,
      state: h.state,
      changedAtMs: Math.max(0, h.changedAtMs),
      updatedAt: iso(h.updatedAt),
    });
  }

  for (const q of sequenceRows) {
    // People its checks name (someone home or away) come back as the people here.
    for (const id of collectBackupIds(q.definition as unknown as JsonObject))
      if (id.startsWith('prn_')) out.ref(id);
    await out.record({
      type: 'house_sequence',
      id: q.id,
      definition: q.definition as unknown as JsonObject,
      updatedAt: iso(q.updatedAt),
    });
  }

  await collectHistory(db, out, [...keptCapIds]);
  await collectServiceCopy(scope, out, all, {
    sources: sourceRows.flatMap((s) =>
      s.nativeInstanceId ? [{ name: s.name, instanceId: s.nativeInstanceId }] : [],
    ),
    appleHome: house.appleHome?.enabled === true,
  });
}

/**
 * The house service's copy as the file's own entry. What it doesn't carry (no house service answering, a native
 * source whose instance isn't in it, Apple Home's bridge without its pairing) comes back needing to be set up again,
 * and the file says so by name.
 */
async function collectServiceCopy(
  scope: CollectScope,
  out: CategoryOut,
  all: CollectOut,
  needs: { sources: { name: string; instanceId: string }[]; appleHome: boolean },
): Promise<void> {
  let carried: { instanceIds: string[]; scopes: string[] } | null = null;
  try {
    const copy = await spoolHouseServiceCopy(scope.services, scope.scratch);
    if (copy) {
      all.houseService = { spool: copy.spool, size: copy.size };
      carried = copy;
    }
  } catch (err) {
    scope.services.log.warn(
      { err: err instanceof Error ? err.message : String(err) },
      'backup: the house service’s copy was left out',
    );
  }
  const instances = new Set(carried?.instanceIds ?? []);
  const names = needs.sources.filter((s) => !instances.has(s.instanceId)).map((s) => s.name);
  if (needs.appleHome && !carried?.scopes.includes('apple_home')) names.push('Apple Home');
  out.note('sign_in_left_out', names.length, names);
}
