/**
 * Restores the `house` backup category (`house.jsonl`):
 * - keeps the file's ids for what this Whombat doesn't have yet (a fresh box), so Apple Home's accessories, the
 *   history, automations and the house service's instances still point at the same things; else makes new ones;
 * - matches sources by catalog connection, a native source by its house service instance (attached to it again); a
 *   source with neither stays disconnected and its devices and capabilities are marked `missingSince` so they remain
 *   unavailable until reconnected;
 * - matches people by member (the owner maps to the restorer; active members match by same-box id or email
 *   only; unmatched or removed people get nothing);
 * - brings back scenes, the alarm's settings (disarmed), helpers (a running timer stopped), sequences and hourly history;
 * - resolves cross-capability links (`insideSensorIds`, `pairedContactId`) and Apple Home's picks in the `later` phase.
 */
import {
  allEnergyPickIds,
  allOffSceneId,
  type BackupHouseHistoryRecord,
  type BackupHouseLine,
  type BackupHouseSceneAction,
  type BackupHouseTileRef,
  HOUSE_FOR_YOU_MAX,
  HouseAlarmConfig,
  HouseAppleHomeSettings,
  type HouseClimateLimits,
  type HouseEnergyPicksSetting,
  HouseHelperDefinition,
  type HouseHelperState,
  type HouseSceneAction,
  HouseSequenceDefinition,
  type HouseTempUnit,
  type HouseTileRef,
  type JsonValue,
  newId,
  normalizeHousePermissions,
  parseHouseEnergyPicksSetting,
  remapHouseEnergyPicks,
} from '@whombat/core';
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import {
  catalogConnections,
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
import { appleHomePickIds, remapAppleHomePicks } from './house-apple-home';
import type { RecordOutcome, RestoreRun } from './run';

/**
 * The file's own id when nothing here has it yet (a fresh box), else a new one. Ids are random, so one that is free
 * here is the thing the file names: keeping it keeps Apple Home's accessories, history and the house service's links.
 */
async function keptOrNewId(
  run: RestoreRun,
  column: AnyPgColumn,
  id: string,
  make: () => string,
): Promise<string> {
  const rows = await run.db.execute<{ one: number }>(
    sql`select 1 as one from ${column.table} where ${column} = ${id} limit 1`,
  );
  const taken = Array.isArray(rows)
    ? rows.length > 0
    : ((rows as { rows?: unknown[] }).rows?.length ?? 0) > 0;
  return taken ? make() : id;
}

/**
 * A room and its own All off scene, whose id is made from the room's: a sequence, an automation or a tile that runs a
 * room's All off finds the room's scene here. `id` null: the room isn't here (a preview's stand-in).
 */
function rememberRoom(run: RestoreRun, fileId: string, id: string | null): void {
  run.remember(fileId, id ?? run.standIn(fileId), 'house');
  const scene = allOffSceneId(fileId);
  run.remember(scene, id ? allOffSceneId(id) : run.standIn(scene), 'house');
}

/** This Whombat's id for a file's id, unless it isn't here (or is only a preview's stand-in). */
async function resolved(run: RestoreRun, id: string | null | undefined): Promise<string | null> {
  const target = await run.resolve(id);
  return target && !run.isStandIn(target) ? target : null;
}

function sameLimits(
  a: HouseClimateLimits | null | undefined,
  b: HouseClimateLimits | null | undefined,
  unitA: HouseTempUnit,
  unitB: HouseTempUnit,
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.minTemp === b.minTemp && a.maxTemp === b.maxTemp && (a.unit ?? unitA) === (b.unit ?? unitB);
}

async function targetHouse(run: RestoreRun) {
  const [row] = await run.db.select().from(houses).where(eq(houses.burrowId, run.burrow.id));
  return row ?? null;
}

/**
 * Matches a source principal id from the backup to an active person on this Whombat:
 * - source owner (`member === null` and `email === makerEmail`) maps to `run.restorer.id` when `!memberOnly`;
 * - active source members match an active (non-removed) member on this Whombat by same-box id or email only;
 * - removed or unmatched people always return `null` (and receive nothing).
 */
async function resolveHousePerson(
  run: RestoreRun,
  sourcePrincipalId: string,
  opts: { memberOnly: boolean },
): Promise<string | null> {
  const entry = run.directory.get(sourcePrincipalId);
  if (entry?.type !== 'person') return null;

  if (entry.member === null) {
    if (opts.memberOnly) return null;
    if (entry.email.toLowerCase() === run.makerEmail) return run.restorer.id;
    return null;
  }

  if (entry.member.removedAt !== null) return null;

  const activeMembers = await run.db
    .select({
      id: principals.id,
      email: principals.email,
    })
    .from(principals)
    .where(
      and(
        eq(principals.burrowId, run.burrow.id),
        eq(principals.kind, 'person'),
        isNull(principals.system),
        isNotNull(principals.memberAccess),
        isNull(principals.memberRemovedAt),
      ),
    );

  if (activeMembers.length === 0) return null;

  if (run.sameBurrow) {
    const byId = activeMembers.find((m) => m.id === sourcePrincipalId);
    if (byId) return byId.id;
  }

  const emailLower = entry.email.toLowerCase();
  if (emailLower) {
    const byEmail = activeMembers.find((m) => m.email?.toLowerCase() === emailLower);
    if (byEmail) return byEmail.id;
  }

  return null;
}

async function remapTiles(run: RestoreRun, tiles: readonly BackupHouseTileRef[]): Promise<HouseTileRef[]> {
  const out: HouseTileRef[] = [];
  for (const tile of tiles) {
    if (out.length >= HOUSE_FOR_YOU_MAX) break;
    if (tile.kind === 'room') {
      const roomId = await run.resolve(tile.room);
      if (roomId && !run.isStandIn(roomId)) out.push({ kind: 'room', roomId });
    } else if (tile.kind === 'device') {
      const deviceId = await run.resolve(tile.device);
      if (deviceId && !run.isStandIn(deviceId)) out.push({ kind: 'device', deviceId });
    } else if (tile.kind === 'door') {
      const deviceId = await run.resolve(tile.device);
      const capabilityId = await run.resolve(tile.capability);
      if (deviceId && capabilityId && !run.isStandIn(deviceId) && !run.isStandIn(capabilityId)) {
        out.push({ kind: 'door', deviceId, capabilityId });
      }
    } else if (tile.kind === 'scene') {
      // A room's own All off is named after its room: it follows the room to its id here.
      const roomId = tile.room ? await resolved(run, tile.room) : null;
      const sceneId = tile.room ? (roomId ? allOffSceneId(roomId) : null) : await resolved(run, tile.scene);
      if (sceneId) out.push({ kind: 'scene', sceneId });
    } else if (tile.kind === 'technical') {
      out.push({ kind: 'technical' });
    }
  }
  return out;
}

/** A scene's actions on the devices here; actions on a device that didn't come back are left out. */
async function remapSceneActions(
  run: RestoreRun,
  actions: readonly BackupHouseSceneAction[],
): Promise<HouseSceneAction[]> {
  const out: HouseSceneAction[] = [];
  for (const a of actions) {
    const deviceId = await resolved(run, a.device);
    const capabilityId = await resolved(run, a.capability);
    if (deviceId && capabilityId) out.push({ deviceId, capabilityId, action: a.action });
  }
  return out;
}

/**
 * The alarm's settings on the devices and people here: sensors, sirens and people that didn't come back are left out.
 * Null when the file's settings don't read by today's rules.
 */
async function remapAlarmConfig(run: RestoreRun, stored: unknown): Promise<HouseAlarmConfig | null> {
  const read = HouseAlarmConfig.safeParse(stored);
  if (!read.success) return null;
  const config = read.data;
  const pair = async <T extends { deviceId: string; capabilityId: string }>(items: readonly T[]) => {
    const out: T[] = [];
    for (const it of items) {
      const deviceId = await resolved(run, it.deviceId);
      const capabilityId = await resolved(run, it.capabilityId);
      if (deviceId && capabilityId) out.push({ ...it, deviceId, capabilityId });
    }
    return out;
  };
  const caps = async (ids: readonly string[]) => {
    const out: string[] = [];
    for (const id of ids) {
      const t = await resolved(run, id);
      if (t) out.push(t);
    }
    return out;
  };
  let notify: string[] | null = null;
  if (config.notifyPrincipalIds) {
    notify = [];
    for (const id of config.notifyPrincipalIds) {
      const t = await resolveHousePerson(run, id, { memberOnly: false });
      if (t) notify.push(t);
    }
  }
  const parsed = HouseAlarmConfig.safeParse({
    ...config,
    sensors: await pair(config.sensors),
    sirens: await pair(config.sirens),
    notifyPrincipalIds: notify,
    safetySensors: {
      ...config.safetySensors,
      extraSensorIds: await caps(config.safetySensors.extraSensorIds),
      excludedSensorIds: await caps(config.safetySensors.excludedSensorIds),
    },
  });
  return parsed.success ? parsed.data : null;
}

/** A helper's value as it comes back: a running timer stops (its end has passed or belongs to the other box). */
function restoredHelperState(state: HouseHelperState): HouseHelperState {
  if (state.kind === 'timer' && state.status === 'running') {
    return { ...state, status: 'idle', endsAt: null, remainingMs: null };
  }
  return state;
}

const HISTORY_INSERT_ROWS = 500;

/** One capability's hourly history back, hours this Whombat has already kept as they are. */
async function restoreHistory(run: RestoreRun, record: BackupHouseHistoryRecord): Promise<void> {
  const capabilityId = await resolved(run, record.capability);
  if (!capabilityId) return;
  const from = Date.parse(record.from);
  const now = run.ctx.now;
  const rows = record.hours.map(([offset, mean, min, max, sum, state, change, samples, coveredMs]) => ({
    capabilityId,
    bucketStart: new Date(from + offset * 3_600_000),
    statKind: record.statKind,
    unit: record.unit,
    mean,
    min,
    max,
    sum,
    state,
    change,
    samples,
    coveredMs,
    origin: record.origin,
    updatedAt: now,
  }));
  for (let i = 0; i < rows.length; i += HISTORY_INSERT_ROWS) {
    await run.tx
      .insert(houseHistoryHourly)
      .values(rows.slice(i, i + HISTORY_INSERT_ROWS))
      .onConflictDoNothing({ target: [houseHistoryHourly.capabilityId, houseHistoryHourly.bucketStart] });
  }
}

/** Restores one `house.jsonl` record during the main `records` pass. */
export async function restoreHouse(run: RestoreRun, record: BackupHouseLine): Promise<RecordOutcome> {
  switch (record.type) {
    case 'house': {
      const existing = await targetHouse(run);
      if (!existing) {
        if (run.dry) {
          run.remember(record.id, run.standIn(record.id), 'house');
          return 'added';
        }
        const id = await keptOrNewId(run, houses.id, record.id, () => newId('house'));
        await run.tx.insert(houses).values({
          id,
          burrowId: run.burrow.id,
          name: record.name,
          revision: 1,
          temperatureUnit: record.temperatureUnit,
          insideSensorIds: [],
          climateLimits: record.climateLimits,
          spot: record.spot,
          // Apple Home's picks name devices: they come back in the later pass, once the devices are here.
          appleHome: null,
          createdAt: new Date(record.createdAt),
          updatedAt: new Date(record.updatedAt),
        });
        run.remember(record.id, id, 'house');
        return 'added';
      }
      run.remember(record.id, existing.id, 'house');
      // A spot this house has none of yet comes back whatever else differs.
      if (!run.dry && existing.spot === null && record.spot !== null) {
        await run.tx.update(houses).set({ spot: record.spot }).where(eq(houses.id, existing.id));
      }
      const same =
        existing.name === record.name &&
        existing.temperatureUnit === record.temperatureUnit &&
        sameLimits(
          existing.climateLimits,
          record.climateLimits,
          existing.temperatureUnit,
          record.temperatureUnit,
        ) &&
        (record.spot === null ||
          existing.spot === null ||
          JSON.stringify(existing.spot) === JSON.stringify(record.spot));
      if (same) return 'unchanged';
      return run.different(async () => {
        await run.tx
          .update(houses)
          .set({
            name: record.name,
            temperatureUnit: record.temperatureUnit,
            climateLimits: record.climateLimits,
            ...(record.spot !== null ? { spot: record.spot } : {}),
            revision: sql`${houses.revision} + 1`,
            updatedAt: run.ctx.now,
          })
          .where(eq(houses.id, existing.id));
      });
    }

    case 'house_source': {
      const house = await targetHouse(run);
      if (!house) {
        if (run.dry) run.remember(record.id, run.standIn(record.id), 'house');
        return 'detail';
      }
      const rawConn = record.connectionId ? await run.resolve(record.connectionId) : null;
      let targetConnId: string | null = rawConn && !run.isStandIn(rawConn) ? rawConn : null;
      if (targetConnId) {
        const [conn] = await run.db
          .select({ id: catalogConnections.id })
          .from(catalogConnections)
          .where(
            and(eq(catalogConnections.id, targetConnId), eq(catalogConnections.burrowId, run.burrow.id)),
          );
        if (!conn) targetConnId = null;
      }

      const mappedId = run.mapped(record.id);
      let existing =
        mappedId && !run.isStandIn(mappedId)
          ? (
              await run.db
                .select()
                .from(houseSources)
                .where(and(eq(houseSources.id, mappedId), eq(houseSources.houseId, house.id)))
            )[0]
          : undefined;
      if (!existing && targetConnId) {
        existing = (
          await run.db
            .select()
            .from(houseSources)
            .where(and(eq(houseSources.houseId, house.id), eq(houseSources.connectionId, targetConnId)))
        )[0];
      }
      // A native source is its house service instance: the same instance here is the same source, never another of
      // the same name.
      if (!existing && record.nativeInstanceId) {
        existing = (
          await run.db
            .select()
            .from(houseSources)
            .where(
              and(
                eq(houseSources.houseId, house.id),
                eq(houseSources.nativeInstanceId, record.nativeInstanceId),
              ),
            )
        )[0];
      }
      if (!existing && !targetConnId && !record.nativeInstanceId) {
        existing = (
          await run.db
            .select()
            .from(houseSources)
            .where(
              and(
                eq(houseSources.houseId, house.id),
                isNull(houseSources.connectionId),
                isNull(houseSources.nativeInstanceId),
                eq(houseSources.engine, record.engine),
                eq(houseSources.name, record.name),
                record.retiredAt ? isNotNull(houseSources.retiredAt) : isNull(houseSources.retiredAt),
              ),
            )
        )[0];
      }
      // A removed Home Assistant's kept devices never join a source in use here, nor a live one a kept source.
      if (existing && (existing.retiredAt !== null) !== (record.retiredAt !== null)) existing = undefined;
      const retiredAt = record.retiredAt ? new Date(record.retiredAt) : null;
      const pausedAt = record.pausedAt && !retiredAt ? new Date(record.pausedAt) : null;

      if (run.dry) {
        run.remember(record.id, existing ? existing.id : run.standIn(record.id), 'house');
        return 'detail';
      }

      if (!existing) {
        const id = await keptOrNewId(run, houseSources.id, record.id, () => newId('houseSource'));
        await run.tx.insert(houseSources).values({
          id,
          houseId: house.id,
          burrowId: run.burrow.id,
          engine: record.engine,
          // Kept from a removed Home Assistant: never connected or switched on again. Paused: switched off, so the
          // restored box doesn't start talking to that Home Assistant by itself.
          connectionId: retiredAt ? null : targetConnId,
          nativeInstanceId: record.nativeInstanceId,
          nativeIntegration: record.nativeInstanceId ? record.nativeIntegration : null,
          name: record.name,
          readOnly: retiredAt ? true : record.readOnly,
          enabled: record.enabled && !pausedAt && !retiredAt,
          temperatureUnit: record.temperatureUnit,
          weatherEntityId: record.weatherEntityId,
          discoveredAreas: [],
          excludedEntities: [],
          pausedAt,
          retiredAt,
          createdAt: new Date(record.createdAt),
          updatedAt: new Date(record.updatedAt),
        });
        run.remember(record.id, id, 'house');
        return 'detail';
      }

      run.remember(record.id, existing.id, 'house');
      if (run.onDifferent === 'replace' && existing.retiredAt === null) {
        let nextConn = existing.connectionId;
        if (!nextConn && targetConnId) {
          const [clash] = await run.db
            .select({ id: houseSources.id })
            .from(houseSources)
            .where(and(eq(houseSources.houseId, house.id), eq(houseSources.connectionId, targetConnId)));
          if (!clash) nextConn = targetConnId;
        }
        let nextNative = existing.nativeInstanceId;
        if (!nextNative && record.nativeInstanceId) {
          const [clash] = await run.db
            .select({ id: houseSources.id })
            .from(houseSources)
            .where(
              and(
                eq(houseSources.houseId, house.id),
                eq(houseSources.nativeInstanceId, record.nativeInstanceId),
              ),
            );
          if (!clash) nextNative = record.nativeInstanceId;
        }
        await run.tx
          .update(houseSources)
          .set({
            connectionId: nextConn,
            nativeInstanceId: nextNative,
            nativeIntegration: nextNative ? (existing.nativeIntegration ?? record.nativeIntegration) : null,
            name: record.name,
            readOnly: record.readOnly,
            // A restore may pause Home Assistant, never resume it: that is the owner's own switch.
            enabled: record.enabled && !pausedAt && !existing.pausedAt,
            pausedAt: existing.pausedAt ?? pausedAt,
            temperatureUnit: record.temperatureUnit,
            weatherEntityId: record.weatherEntityId,
            updatedAt: run.ctx.now,
          })
          .where(eq(houseSources.id, existing.id));
      }
      return 'detail';
    }

    case 'house_group': {
      const house = await targetHouse(run);
      if (!house) {
        if (run.dry) run.remember(record.id, run.standIn(record.id), 'house');
        return 'detail';
      }
      const allGroups = await run.db.select().from(houseGroups).where(eq(houseGroups.houseId, house.id));
      const mappedId = run.mapped(record.id);
      let existing =
        mappedId && !run.isStandIn(mappedId) ? allGroups.find((g) => g.id === mappedId) : undefined;
      if (!existing && record.kind !== 'rooms') {
        existing = allGroups.find((g) => g.kind === record.kind);
      }
      if (!existing && record.externalFloorId) {
        existing = allGroups.find(
          (g) => g.kind === record.kind && g.externalFloorId === record.externalFloorId,
        );
      }
      if (!existing) {
        const lower = record.name.toLowerCase();
        existing = allGroups.find((g) => g.kind === record.kind && g.name.toLowerCase() === lower);
      }

      if (run.dry) {
        run.remember(record.id, existing ? existing.id : run.standIn(record.id), 'house');
        return 'detail';
      }

      if (!existing) {
        const id = await keptOrNewId(run, houseGroups.id, record.id, () => newId('houseGroup'));
        await run.tx.insert(houseGroups).values({
          id,
          houseId: house.id,
          name: record.name,
          kind: record.kind,
          position: record.position,
          externalFloorId: record.externalFloorId,
          createdAt: new Date(record.createdAt),
          updatedAt: new Date(record.updatedAt),
        });
        run.remember(record.id, id, 'house');
        return 'detail';
      }

      run.remember(record.id, existing.id, 'house');
      if (run.onDifferent === 'replace') {
        await run.tx
          .update(houseGroups)
          .set({
            name: record.name,
            position: record.position,
            externalFloorId: record.externalFloorId,
            updatedAt: run.ctx.now,
          })
          .where(eq(houseGroups.id, existing.id));
      }
      return 'detail';
    }

    case 'house_room': {
      const house = await targetHouse(run);
      const groupId = await run.resolve(record.groupId);
      if (!house || !groupId || run.isStandIn(groupId)) {
        if (run.dry) rememberRoom(run, record.id, null);
        return 'detail';
      }
      const allRooms = await run.db.select().from(houseRooms).where(eq(houseRooms.houseId, house.id));
      const mappedId = run.mapped(record.id);
      let existing =
        mappedId && !run.isStandIn(mappedId) ? allRooms.find((r) => r.id === mappedId) : undefined;
      if (!existing && record.externalAreaId) {
        existing = allRooms.find((r) => r.externalAreaId === record.externalAreaId);
      }
      if (!existing) {
        const lower = record.name.toLowerCase();
        existing = allRooms.find((r) => r.groupId === groupId && r.name.toLowerCase() === lower);
      }

      if (run.dry) {
        rememberRoom(run, record.id, existing?.id ?? null);
        return 'detail';
      }

      if (!existing) {
        const id = await keptOrNewId(run, houseRooms.id, record.id, () => newId('houseRoom'));
        await run.tx.insert(houseRooms).values({
          id,
          houseId: house.id,
          groupId,
          name: record.name,
          icon: record.icon,
          position: record.position,
          externalAreaId: record.externalAreaId,
          createdAt: new Date(record.createdAt),
          updatedAt: new Date(record.updatedAt),
        });
        rememberRoom(run, record.id, id);
        return 'detail';
      }

      rememberRoom(run, record.id, existing.id);
      if (run.onDifferent === 'replace') {
        await run.tx
          .update(houseRooms)
          .set({
            groupId,
            name: record.name,
            icon: record.icon,
            position: record.position,
            externalAreaId: record.externalAreaId,
            updatedAt: run.ctx.now,
          })
          .where(eq(houseRooms.id, existing.id));
      }
      return 'detail';
    }

    case 'house_device': {
      const house = await targetHouse(run);
      const sourceId = await run.resolve(record.sourceId);
      if (!house || !sourceId || run.isStandIn(sourceId)) {
        if (run.dry) run.remember(record.id, run.standIn(record.id), 'house');
        return 'detail';
      }
      const rawRoomId = record.roomId ? await run.resolve(record.roomId) : null;
      const roomId = rawRoomId && !run.isStandIn(rawRoomId) ? rawRoomId : null;
      const placement = record.placement === 'room' && !roomId ? 'unplaced' : record.placement;

      const [src] = await run.db
        .select({
          connectionId: houseSources.connectionId,
          nativeInstanceId: houseSources.nativeInstanceId,
          retiredAt: houseSources.retiredAt,
        })
        .from(houseSources)
        .where(and(eq(houseSources.id, sourceId), eq(houseSources.houseId, house.id)));
      if (!src) return 'detail';
      // A native source's devices wait for its house service instance, which reports them itself.
      const unmatchedSource = src.connectionId === null && src.nativeInstanceId === null;
      // A removed Home Assistant's kept devices stay gone and hidden from rooms, there for their history.
      const keptSince = src.retiredAt;
      const originHaSourceId = record.originHaSourceId ? await resolved(run, record.originHaSourceId) : null;

      const mappedId = run.mapped(record.id);
      let existing =
        mappedId && !run.isStandIn(mappedId)
          ? (
              await run.db
                .select()
                .from(houseDevices)
                .where(and(eq(houseDevices.id, mappedId), eq(houseDevices.houseId, house.id)))
            )[0]
          : undefined;
      if (!existing) {
        existing = (
          await run.db
            .select()
            .from(houseDevices)
            .where(and(eq(houseDevices.sourceId, sourceId), eq(houseDevices.externalId, record.externalId)))
        )[0];
      }

      if (run.dry) {
        run.remember(record.id, existing ? existing.id : run.standIn(record.id), 'house');
        return 'detail';
      }

      if (!existing) {
        const id = await keptOrNewId(run, houseDevices.id, record.id, () => newId('houseDevice'));
        await run.tx.insert(houseDevices).values({
          id,
          houseId: house.id,
          sourceId,
          engine: record.engine,
          placement,
          roomId,
          position: record.position,
          name: record.name,
          nameKey: record.nameKey,
          nameNumber: record.nameNumber,
          ownerSetName: record.ownerSetName,
          deviceClass: record.deviceClass,
          ownerSetClass: record.ownerSetClass,
          hidden: record.hidden || keptSince !== null,
          climateLimits: record.climateLimits,
          externalId: record.externalId,
          deviceExternalId: record.deviceExternalId,
          entityId: record.entityId,
          unregistered: record.unregistered,
          ambiguous: false,
          originHaSourceId,
          originHaDeviceId: record.originHaDeviceId,
          originHaExternalId: record.originHaExternalId,
          originHaEntityIds: record.originHaEntityIds,
          missingSince: keptSince ?? (unmatchedSource ? run.ctx.now : null),
          goneAt: keptSince,
          createdAt: new Date(record.createdAt),
          updatedAt: new Date(record.updatedAt),
        });
        run.remember(record.id, id, 'house');
        return 'detail';
      }

      run.remember(record.id, existing.id, 'house');
      if (run.onDifferent === 'replace') {
        await run.tx
          .update(houseDevices)
          .set({
            placement,
            roomId,
            position: record.position,
            name: record.name,
            nameKey: record.nameKey,
            nameNumber: record.nameNumber,
            ownerSetName: record.ownerSetName,
            deviceClass: record.deviceClass,
            ownerSetClass: record.ownerSetClass,
            hidden: record.hidden || keptSince !== null,
            climateLimits: record.climateLimits,
            deviceExternalId: record.deviceExternalId,
            entityId: record.entityId,
            unregistered: record.unregistered,
            missingSince: unmatchedSource ? (existing.missingSince ?? run.ctx.now) : existing.missingSince,
            goneAt: keptSince ? (existing.goneAt ?? keptSince) : null,
            updatedAt: run.ctx.now,
          })
          .where(eq(houseDevices.id, existing.id));
      }
      return 'detail';
    }

    case 'house_capability': {
      const house = await targetHouse(run);
      const deviceId = await run.resolve(record.device);
      const sourceId = await run.resolve(record.sourceId);
      if (!house || !deviceId || !sourceId || run.isStandIn(deviceId) || run.isStandIn(sourceId)) {
        if (run.dry) run.remember(record.id, run.standIn(record.id), 'house');
        return 'detail';
      }

      const [src] = await run.db
        .select({ connectionId: houseSources.connectionId, nativeInstanceId: houseSources.nativeInstanceId })
        .from(houseSources)
        .where(and(eq(houseSources.id, sourceId), eq(houseSources.houseId, house.id)));
      if (!src) return 'detail';
      const unmatchedSource = src.connectionId === null && src.nativeInstanceId === null;

      const mappedId = run.mapped(record.id);
      let existing =
        mappedId && !run.isStandIn(mappedId)
          ? (
              await run.db
                .select()
                .from(houseCapabilities)
                .where(and(eq(houseCapabilities.id, mappedId), eq(houseCapabilities.houseId, house.id)))
            )[0]
          : undefined;
      if (!existing) {
        existing = (
          await run.db
            .select()
            .from(houseCapabilities)
            .where(
              and(
                eq(houseCapabilities.sourceId, sourceId),
                eq(houseCapabilities.externalId, record.externalId),
              ),
            )
        )[0];
      }

      if (run.dry) {
        run.remember(record.id, existing ? existing.id : run.standIn(record.id), 'house');
        return 'detail';
      }

      if (!existing) {
        const id = await keptOrNewId(run, houseCapabilities.id, record.id, () => newId('houseCapability'));
        await run.tx.insert(houseCapabilities).values({
          id,
          houseId: house.id,
          deviceId,
          sourceId,
          kind: record.kind,
          name: record.name,
          externalId: record.externalId,
          deviceExternalId: record.deviceExternalId,
          entityId: record.entityId,
          unregistered: record.unregistered,
          ambiguous: false,
          readOnly: record.readOnly,
          meta: record.meta,
          pairedContactId: null,
          originHaEntityId: record.originHaEntityId,
          coldWatch: record.coldWatch,
          position: record.position,
          missingSince: unmatchedSource ? run.ctx.now : null,
          createdAt: new Date(record.createdAt),
          updatedAt: new Date(record.updatedAt),
        });
        run.remember(record.id, id, 'house');
        return 'detail';
      }

      run.remember(record.id, existing.id, 'house');
      if (run.onDifferent === 'replace') {
        await run.tx
          .update(houseCapabilities)
          .set({
            deviceId,
            kind: record.kind,
            name: record.name,
            deviceExternalId: record.deviceExternalId,
            entityId: record.entityId,
            unregistered: record.unregistered,
            readOnly: record.readOnly,
            meta: record.meta,
            coldWatch: record.coldWatch,
            position: record.position,
            missingSince: unmatchedSource ? (existing.missingSince ?? run.ctx.now) : existing.missingSince,
            updatedAt: run.ctx.now,
          })
          .where(eq(houseCapabilities.id, existing.id));
      }
      return 'detail';
    }

    case 'house_for_you': {
      if (run.dry) return 'detail';
      const house = await targetHouse(run);
      if (!house) return 'detail';
      const targetPrincipalId = await resolveHousePerson(run, record.principalId, { memberOnly: false });
      if (!targetPrincipalId) return 'detail';
      const tiles = await remapTiles(run, record.tiles);
      const [existing] = await run.db
        .select()
        .from(houseForYou)
        .where(and(eq(houseForYou.houseId, house.id), eq(houseForYou.principalId, targetPrincipalId)));
      if (!existing) {
        await run.tx.insert(houseForYou).values({
          houseId: house.id,
          principalId: targetPrincipalId,
          tiles,
          updatedAt: new Date(record.updatedAt),
        });
      } else if (run.onDifferent === 'replace') {
        await run.tx
          .update(houseForYou)
          .set({ tiles, updatedAt: run.ctx.now })
          .where(and(eq(houseForYou.houseId, house.id), eq(houseForYou.principalId, targetPrincipalId)));
      }
      return 'detail';
    }

    case 'house_person_map': {
      if (run.dry) return 'detail';
      const house = await targetHouse(run);
      const sourceId = await run.resolve(record.sourceId);
      if (!house || !sourceId || run.isStandIn(sourceId)) return 'detail';

      const targetPrincipalId = record.principalId
        ? await resolveHousePerson(run, record.principalId, { memberOnly: false })
        : null;
      const confirmed = targetPrincipalId !== null && record.confirmed;

      const [existing] = await run.db
        .select()
        .from(housePeopleMap)
        .where(and(eq(housePeopleMap.sourceId, sourceId), eq(housePeopleMap.haUserId, record.haUserId)));

      if (!existing) {
        const id = newId('housePersonMap');
        await run.tx.insert(housePeopleMap).values({
          id,
          houseId: house.id,
          sourceId,
          haUserId: record.haUserId,
          haPersonEntityId: record.haPersonEntityId,
          haName: record.haName,
          principalId: targetPrincipalId,
          confirmed,
          updatedAt: new Date(record.updatedAt),
        });
        run.remember(record.id, id, 'house');
      } else {
        run.remember(record.id, existing.id, 'house');
        if (run.onDifferent === 'replace') {
          await run.tx
            .update(housePeopleMap)
            .set({
              haPersonEntityId: record.haPersonEntityId,
              haName: record.haName,
              principalId: targetPrincipalId,
              confirmed,
              updatedAt: run.ctx.now,
            })
            .where(eq(housePeopleMap.id, existing.id));
        }
      }
      return 'detail';
    }

    case 'house_permission': {
      if (run.dry) return 'detail';
      const house = await targetHouse(run);
      if (!house) return 'detail';
      const targetPrincipalId = await resolveHousePerson(run, record.principalId, { memberOnly: true });
      if (!targetPrincipalId) return 'detail';

      const permissions = normalizeHousePermissions(record.permissions);
      const defaultForYou = await remapTiles(run, record.defaultForYou);

      const [existing] = await run.db
        .select()
        .from(housePermissions)
        .where(
          and(eq(housePermissions.houseId, house.id), eq(housePermissions.principalId, targetPrincipalId)),
        );
      if (!existing) {
        await run.tx.insert(housePermissions).values({
          houseId: house.id,
          principalId: targetPrincipalId,
          permissions,
          defaultForYou,
          updatedAt: new Date(record.updatedAt),
        });
      } else if (run.onDifferent === 'replace') {
        await run.tx
          .update(housePermissions)
          .set({ permissions, defaultForYou, updatedAt: run.ctx.now })
          .where(
            and(eq(housePermissions.houseId, house.id), eq(housePermissions.principalId, targetPrincipalId)),
          );
      }
      return 'detail';
    }

    case 'house_scene': {
      const house = await targetHouse(run);
      if (!house) {
        if (run.dry) run.remember(record.id, run.standIn(record.id), 'house');
        return 'detail';
      }
      const roomId = record.roomId ? await resolved(run, record.roomId) : null;
      const mappedId = run.mapped(record.id);
      let existing =
        mappedId && !run.isStandIn(mappedId)
          ? (
              await run.db
                .select()
                .from(houseScenes)
                .where(and(eq(houseScenes.id, mappedId), eq(houseScenes.houseId, house.id)))
            )[0]
          : undefined;
      if (!existing) {
        const lower = record.name.toLowerCase();
        const same = await run.db.select().from(houseScenes).where(eq(houseScenes.houseId, house.id));
        existing = same.find((s) => s.name.toLowerCase() === lower && s.roomId === roomId);
      }
      if (run.dry) {
        run.remember(record.id, existing ? existing.id : run.standIn(record.id), 'house');
        return 'detail';
      }
      const actions = await remapSceneActions(run, record.actions);
      if (!existing) {
        const id = await keptOrNewId(run, houseScenes.id, record.id, () => newId('houseScene'));
        await run.tx.insert(houseScenes).values({
          id,
          houseId: house.id,
          roomId,
          name: record.name,
          icon: record.icon,
          position: record.position,
          actions,
          createdAt: new Date(record.createdAt),
          updatedAt: new Date(record.updatedAt),
        });
        run.remember(record.id, id, 'house');
        return 'detail';
      }
      run.remember(record.id, existing.id, 'house');
      if (run.onDifferent === 'replace') {
        await run.tx
          .update(houseScenes)
          .set({
            roomId,
            name: record.name,
            icon: record.icon,
            position: record.position,
            actions,
            updatedAt: run.ctx.now,
          })
          .where(eq(houseScenes.id, existing.id));
      }
      return 'detail';
    }

    case 'house_alarm': {
      const house = await targetHouse(run);
      if (!house) return 'detail';
      const [existing] = await run.db.select().from(houseAlarms).where(eq(houseAlarms.houseId, house.id));
      if (existing) {
        // This house's own alarm panel is the file's: automations and For you that name it find it here.
        run.remember(record.device, existing.deviceId, 'house');
        run.remember(record.capability, existing.capabilityId, 'house');
        run.remember(record.source, existing.sourceId, 'house');
      }
      if (run.dry) {
        if (!existing) {
          run.remember(record.device, run.standIn(record.device), 'house');
          run.remember(record.capability, run.standIn(record.capability), 'house');
          run.remember(record.source, run.standIn(record.source), 'house');
        }
        return 'detail';
      }
      const config = await remapAlarmConfig(run, record.config);
      if (!config) return 'detail';
      if (!existing) {
        const deviceId = await keptOrNewId(run, houseAlarms.deviceId, record.device, () =>
          newId('houseDevice'),
        );
        const capabilityId = await keptOrNewId(run, houseAlarms.capabilityId, record.capability, () =>
          newId('houseCapability'),
        );
        const sourceId = await keptOrNewId(run, houseAlarms.sourceId, record.source, () =>
          newId('houseSource'),
        );
        // Its settings only, never its state: a restored alarm starts disarmed.
        await run.tx.insert(houseAlarms).values({
          houseId: house.id,
          burrowId: run.burrow.id,
          deviceId,
          capabilityId,
          sourceId,
          revision: 1,
          config,
          state: 'disarmed',
          targetMode: null,
          previousArmedMode: null,
          stateChangedAt: run.ctx.now,
          deadlineAt: null,
          bypassedSensors: [],
          activeSensorIds: [],
          triggerInfo: null,
          changedBy: null,
          sirenDeadlines: [],
          createdAt: new Date(record.createdAt),
          updatedAt: new Date(record.updatedAt),
        });
        run.remember(record.device, deviceId, 'house');
        run.remember(record.capability, capabilityId, 'house');
        run.remember(record.source, sourceId, 'house');
        return 'detail';
      }
      // An alarm that is armed or sounding keeps its settings: changing them now could leave the house unguarded.
      if (run.onDifferent === 'replace' && existing.state === 'disarmed') {
        await run.tx
          .update(houseAlarms)
          .set({ config, revision: existing.revision + 1, updatedAt: run.ctx.now })
          .where(eq(houseAlarms.houseId, house.id));
      }
      return 'detail';
    }

    case 'house_helper': {
      const house = await targetHouse(run);
      const fileId = record.definition.id;
      if (!house) return 'detail';
      const mappedId = run.mapped(fileId);
      let [existing] = await run.db
        .select()
        .from(houseHelpers)
        .where(
          and(
            eq(houseHelpers.burrowId, run.burrow.id),
            eq(houseHelpers.id, mappedId && !run.isStandIn(mappedId) ? mappedId : fileId),
          ),
        );
      if (!existing) {
        const lower = record.definition.name.toLowerCase();
        const all = await run.db.select().from(houseHelpers).where(eq(houseHelpers.houseId, house.id));
        existing = all.find(
          (h) => h.definition.kind === record.definition.kind && h.definition.name.toLowerCase() === lower,
        );
      }
      if (run.dry) {
        run.remember(fileId, existing ? existing.id : run.standIn(fileId), 'house');
        return 'detail';
      }
      if (!existing) {
        const id = await keptOrNewId(run, houseHelpers.id, fileId, () => newId('houseHelper'));
        const definition = HouseHelperDefinition.parse({ ...record.definition, id });
        await run.tx.insert(houseHelpers).values({
          id,
          burrowId: run.burrow.id,
          houseId: house.id,
          definition,
          state: restoredHelperState(record.state),
          changedAtMs: record.changedAtMs,
          updatedAt: run.ctx.now,
        });
        run.remember(fileId, id, 'house');
        return 'detail';
      }
      run.remember(fileId, existing.id, 'house');
      if (run.onDifferent === 'replace') {
        const definition = HouseHelperDefinition.parse({ ...record.definition, id: existing.id });
        await run.tx
          .update(houseHelpers)
          .set({ definition, updatedAt: run.ctx.now })
          .where(eq(houseHelpers.id, existing.id));
      }
      return 'detail';
    }

    case 'house_sequence': {
      const house = await targetHouse(run);
      const fileId = record.id;
      if (!house) return 'detail';
      const mappedId = run.mapped(fileId);
      let [existing] = await run.db
        .select()
        .from(houseSequences)
        .where(
          and(
            eq(houseSequences.burrowId, run.burrow.id),
            eq(houseSequences.id, mappedId && !run.isStandIn(mappedId) ? mappedId : fileId),
          ),
        );
      const name = typeof record.definition.name === 'string' ? record.definition.name.toLowerCase() : null;
      if (!existing && name) {
        const all = await run.db.select().from(houseSequences).where(eq(houseSequences.houseId, house.id));
        existing = all.find((q) => q.definition.name.toLowerCase() === name);
      }
      if (run.dry) {
        run.remember(fileId, existing ? existing.id : run.standIn(fileId), 'house');
        return 'detail';
      }
      const id =
        existing?.id ?? (await keptOrNewId(run, houseSequences.id, fileId, () => newId('houseSequence')));
      // Its steps name devices, scenes, helpers and people: the ones here, by the restore's map. Its own id isn't
      // one of them; the sequence is remembered only once it is here, so nothing else points at one left out.
      const remapped = await run.remapJson({ ...record.definition, id: null } as JsonValue);
      const missing = remapped.missing.filter((m) => m !== fileId);
      const parsed = HouseSequenceDefinition.safeParse({ ...(remapped.value as object), id });
      if (!parsed.success || missing.length > 0) {
        // A sequence whose devices didn't all come back would run only half: it waits for the person instead.
        if (existing) run.remember(fileId, existing.id, 'house');
        else run.note('missing_reference', 'house');
        return 'detail';
      }
      if (!existing) {
        await run.tx.insert(houseSequences).values({
          id,
          burrowId: run.burrow.id,
          houseId: house.id,
          definition: parsed.data,
          updatedAt: run.ctx.now,
        });
      } else if (run.onDifferent === 'replace') {
        await run.tx
          .update(houseSequences)
          .set({ definition: parsed.data, updatedAt: run.ctx.now })
          .where(eq(houseSequences.id, existing.id));
      }
      run.remember(fileId, id, 'house');
      return 'detail';
    }

    case 'house_history': {
      if (run.dry) return 'detail';
      if (!(await targetHouse(run))) return 'detail';
      await restoreHistory(run, record);
      return 'detail';
    }
  }
}

/**
 * Apple Home's picks on the devices here: each picked device and door rule by its id here, a device that didn't come
 * back no longer picked, and no door with a looser rule than the file gave it (`./house-apple-home.ts`).
 */
async function remapAppleHome(
  run: RestoreRun,
  houseId: string,
  stored: unknown,
): Promise<HouseAppleHomeSettings | null> {
  const read = HouseAppleHomeSettings.safeParse(stored);
  if (!read.success) return null;
  const fileIds = appleHomePickIds(read.data.picks);
  // A door's own rule names its device as an object key, which the batch's look-up of the restore map doesn't see.
  await run.preload(fileIds);
  const here = new Map<string, string>();
  for (const fileId of fileIds) {
    const id = await resolved(run, fileId);
    if (id) here.set(fileId, id);
  }
  if (here.size > 0) {
    const present = await run.db
      .select({ id: houseDevices.id })
      .from(houseDevices)
      .where(and(eq(houseDevices.houseId, houseId), inArray(houseDevices.id, [...new Set(here.values())])));
    const ids = new Set(present.map((d) => d.id));
    for (const [fileId, id] of here) if (!ids.has(id)) here.delete(fileId);
  }
  return remapAppleHomePicks(read.data, here);
}

/** The energy meter picks on the capabilities here; one that didn't come back is no longer picked. */
async function remapEnergyPicks(
  run: RestoreRun,
  houseId: string,
  stored: unknown,
): Promise<HouseEnergyPicksSetting | null> {
  const setting = parseHouseEnergyPicksSetting(stored);
  if (!setting) return null;
  const here = new Map<string, string>();
  for (const fileId of allEnergyPickIds(setting.picks)) {
    const id = await resolved(run, fileId);
    if (id) here.set(fileId, id);
  }
  if (here.size > 0) {
    const present = await run.db
      .select({ id: houseCapabilities.id })
      .from(houseCapabilities)
      .where(
        and(
          eq(houseCapabilities.houseId, houseId),
          inArray(houseCapabilities.id, [...new Set(here.values())]),
        ),
      );
    const ids = new Set(present.map((c) => c.id));
    for (const [fileId, id] of here) if (!ids.has(id)) here.delete(fileId);
  }
  return remapHouseEnergyPicks(setting, here);
}

/**
 * Second pass (`phase === 'later'`) after all capabilities are restored: links `houses.insideSensorIds`, the energy
 * meter picks and `house_capabilities.paired_contact_id` onto the restored capability ids and bumps house revision.
 */
export async function restoreHouseLater(run: RestoreRun, record: BackupHouseLine): Promise<void> {
  const house = await targetHouse(run);
  if (!house) return;

  if (record.type === 'house') {
    const mapped: string[] = [];
    for (const srcId of record.insideSensorIds) {
      const targetId = await run.resolve(srcId);
      if (targetId && !run.isStandIn(targetId)) mapped.push(targetId);
    }
    let validIds: string[] = [];
    if (mapped.length > 0) {
      const found = await run.db
        .select({ id: houseCapabilities.id })
        .from(houseCapabilities)
        .where(and(eq(houseCapabilities.houseId, house.id), inArray(houseCapabilities.id, mapped)));
      const present = new Set(found.map((r) => r.id));
      validIds = mapped.filter((id) => present.has(id));
    }
    const shouldWriteSensors =
      validIds.length > 0 && (house.insideSensorIds.length === 0 || run.onDifferent === 'replace');
    // Apple Home's picks name devices and rooms: the ones here, now that they are back.
    let appleHome: HouseAppleHomeSettings | null = null;
    if (record.appleHome && (house.appleHome === null || run.onDifferent === 'replace')) {
      appleHome = await remapAppleHome(run, house.id, record.appleHome);
    }
    // The energy meter picks likewise; none coming back leaves what is here.
    let energyPicks: HouseEnergyPicksSetting | null = null;
    if (record.energyPicks && (house.energyPicks === null || run.onDifferent === 'replace')) {
      energyPicks = await remapEnergyPicks(run, house.id, record.energyPicks);
    }
    await run.tx
      .update(houses)
      .set({
        ...(shouldWriteSensors ? { insideSensorIds: validIds } : {}),
        ...(appleHome ? { appleHome } : {}),
        ...(energyPicks ? { energyPicks } : {}),
        revision: sql`${houses.revision} + 1`,
        updatedAt: run.ctx.now,
      })
      .where(eq(houses.id, house.id));
    return;
  }

  if (record.type === 'house_capability' && record.pairedContactId) {
    const capId = await run.resolve(record.id);
    const contactId = await run.resolve(record.pairedContactId);
    if (!capId || !contactId || run.isStandIn(capId) || run.isStandIn(contactId)) return;
    const rows = await run.db
      .select({ id: houseCapabilities.id, pairedContactId: houseCapabilities.pairedContactId })
      .from(houseCapabilities)
      .where(and(eq(houseCapabilities.houseId, house.id), inArray(houseCapabilities.id, [capId, contactId])));
    const capRow = rows.find((r) => r.id === capId);
    const contactRow = rows.find((r) => r.id === contactId);
    if (!capRow || !contactRow) return;
    if (capRow.pairedContactId === null || run.onDifferent === 'replace') {
      await run.tx
        .update(houseCapabilities)
        .set({ pairedContactId: contactId, updatedAt: run.ctx.now })
        .where(eq(houseCapabilities.id, capId));
    }
  }
}
