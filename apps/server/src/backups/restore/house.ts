/**
 * Restores the `house` backup category (`house.jsonl`):
 * - matches sources by catalog connection (an unmatched source stays disconnected and its devices and
 *   capabilities are marked `missingSince` so they remain unavailable until reconnected);
 * - matches people by member (the owner maps to the restorer; active members match by email/id, else
 *   unique handle, else unique display name on this Whombat; unmatched or removed people get nothing);
 * - resolves cross-capability links (`insideSensorIds` and `pairedContactId`) in the `later` phase.
 */
import {
  type BackupHouseLine,
  type BackupHouseTileRef,
  HOUSE_FOR_YOU_MAX,
  type HouseClimateLimits,
  type HouseTempUnit,
  type HouseTileRef,
  newId,
  normalizeHousePermissions,
} from '@whombat/core';
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import {
  catalogConnections,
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
import type { RecordOutcome, RestoreRun } from './run';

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
 * - active source members match an active (non-removed) member on this Whombat by same-burrow id or email,
 *   else unique case-insensitive handle, else unique case-insensitive display name;
 * - removed or unmatched people always return `null` (and receive nothing).
 */
async function resolveHousePerson(
  run: RestoreRun,
  sourcePrincipalId: string,
  opts: { memberOnly: boolean },
): Promise<string | null> {
  const entry = run.directory.get(sourcePrincipalId);
  if (!entry || entry.type !== 'person') return null;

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
      handle: principals.handle,
      name: principals.name,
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
  const byEmail = activeMembers.find((m) => m.email?.toLowerCase() === emailLower);
  if (byEmail) return byEmail.id;

  const handleLower = entry.handle.trim().toLowerCase();
  if (handleLower.length > 0) {
    const byHandle = activeMembers.filter((m) => m.handle.trim().toLowerCase() === handleLower);
    if (byHandle.length === 1 && byHandle[0]) return byHandle[0].id;
  }

  const nameLower = entry.name.trim().toLowerCase();
  if (nameLower.length > 0) {
    const byName = activeMembers.filter((m) => m.name.trim().toLowerCase() === nameLower);
    if (byName.length === 1 && byName[0]) return byName[0].id;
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
    } else if (tile.kind === 'technical') {
      out.push({ kind: 'technical' });
    }
  }
  return out;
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
        const id = newId('house');
        await run.tx.insert(houses).values({
          id,
          burrowId: run.burrow.id,
          name: record.name,
          revision: 1,
          temperatureUnit: record.temperatureUnit,
          insideSensorIds: [],
          climateLimits: record.climateLimits,
          createdAt: new Date(record.createdAt),
          updatedAt: new Date(record.updatedAt),
        });
        run.remember(record.id, id, 'house');
        return 'added';
      }
      run.remember(record.id, existing.id, 'house');
      const same =
        existing.name === record.name &&
        existing.temperatureUnit === record.temperatureUnit &&
        sameLimits(
          existing.climateLimits,
          record.climateLimits,
          existing.temperatureUnit,
          record.temperatureUnit,
        );
      if (same) return 'unchanged';
      return run.different(async () => {
        await run.tx
          .update(houses)
          .set({
            name: record.name,
            temperatureUnit: record.temperatureUnit,
            climateLimits: record.climateLimits,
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
      if (!existing && !targetConnId) {
        existing = (
          await run.db
            .select()
            .from(houseSources)
            .where(
              and(
                eq(houseSources.houseId, house.id),
                isNull(houseSources.connectionId),
                eq(houseSources.engine, record.engine),
                eq(houseSources.name, record.name),
              ),
            )
        )[0];
      }

      if (run.dry) {
        run.remember(record.id, existing ? existing.id : run.standIn(record.id), 'house');
        return 'detail';
      }

      if (!existing) {
        const id = newId('houseSource');
        await run.tx.insert(houseSources).values({
          id,
          houseId: house.id,
          burrowId: run.burrow.id,
          engine: record.engine,
          connectionId: targetConnId,
          name: record.name,
          readOnly: record.readOnly,
          enabled: record.enabled,
          temperatureUnit: record.temperatureUnit,
          weatherEntityId: record.weatherEntityId,
          discoveredAreas: [],
          excludedEntities: [],
          createdAt: new Date(record.createdAt),
          updatedAt: new Date(record.updatedAt),
        });
        run.remember(record.id, id, 'house');
        return 'detail';
      }

      run.remember(record.id, existing.id, 'house');
      if (run.onDifferent === 'replace') {
        let nextConn = existing.connectionId;
        if (!nextConn && targetConnId) {
          const [clash] = await run.db
            .select({ id: houseSources.id })
            .from(houseSources)
            .where(and(eq(houseSources.houseId, house.id), eq(houseSources.connectionId, targetConnId)));
          if (!clash) nextConn = targetConnId;
        }
        await run.tx
          .update(houseSources)
          .set({
            connectionId: nextConn,
            name: record.name,
            readOnly: record.readOnly,
            enabled: record.enabled,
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
        const id = newId('houseGroup');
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
        if (run.dry) run.remember(record.id, run.standIn(record.id), 'house');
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
        run.remember(record.id, existing ? existing.id : run.standIn(record.id), 'house');
        return 'detail';
      }

      if (!existing) {
        const id = newId('houseRoom');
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
        run.remember(record.id, id, 'house');
        return 'detail';
      }

      run.remember(record.id, existing.id, 'house');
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
        .select({ connectionId: houseSources.connectionId })
        .from(houseSources)
        .where(and(eq(houseSources.id, sourceId), eq(houseSources.houseId, house.id)));
      if (!src) return 'detail';
      const unmatchedSource = src.connectionId === null;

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
        const id = newId('houseDevice');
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
          hidden: record.hidden,
          climateLimits: record.climateLimits,
          externalId: record.externalId,
          deviceExternalId: record.deviceExternalId,
          entityId: record.entityId,
          unregistered: record.unregistered,
          ambiguous: false,
          missingSince: unmatchedSource ? run.ctx.now : null,
          goneAt: null,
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
            hidden: record.hidden,
            climateLimits: record.climateLimits,
            deviceExternalId: record.deviceExternalId,
            entityId: record.entityId,
            unregistered: record.unregistered,
            missingSince: unmatchedSource ? (existing.missingSince ?? run.ctx.now) : existing.missingSince,
            goneAt: null,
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
        .select({ connectionId: houseSources.connectionId })
        .from(houseSources)
        .where(and(eq(houseSources.id, sourceId), eq(houseSources.houseId, house.id)));
      if (!src) return 'detail';
      const unmatchedSource = src.connectionId === null;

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
        const id = newId('houseCapability');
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
  }
}

/**
 * Second pass (`phase === 'later'`) after all capabilities are restored: links `houses.insideSensorIds`
 * and `house_capabilities.paired_contact_id` onto the restored capability ids and bumps house revision.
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
    await run.tx
      .update(houses)
      .set({
        ...(shouldWriteSensors ? { insideSensorIds: validIds } : {}),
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
