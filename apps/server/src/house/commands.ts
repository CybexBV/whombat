/**
 * Commit-pipeline commands for Whombat House: every household write passes through here.
 *
 * - `house.setup`, `house.remove`, `house.rooms.set`, `house.devices.set`, `house.forYou.set`,
 *   `house.people.set`, `house.sync_source`.
 * - `house.act` and `house.door` follow commit-then-act: the transaction checks permission and records
 *   intent with `deferResult()` keyed by the session request's own id; the `complete` continuation
 *   re-checks permission and source binding outside the burrow lock, calls the engine catching every error,
 *   and settles the action record via `house.settle_action`. Receipts hold only `{ actionId, outcome, errorCode?, detail? }`.
 * - `house.recover_actions` turns any open `pending` actions into `not_confirmed` on startup without resending.
 * - `house.prune_actions` drops action records older than 30 days.
 */
import {
  HOUSE_FOR_YOU_MAX,
  HOUSE_POSITION_MAX,
  HOUSE_TECHNICAL_GROUP_NAME,
  HouseCapabilityId,
  HouseClimateLimits,
  HouseColdWatch,
  HouseDeviceClass,
  HouseDeviceId,
  HouseDevicePlacement,
  HouseGroupDraft,
  HouseMemberPermissions,
  HouseNativeInstanceId,
  HousePersonMapId,
  HousePosition,
  HouseRoomDraft,
  HouseRoomId,
  HouseSetupDeviceClassChoice,
  HouseSourceId,
  HouseSpot,
  HouseTempUnit,
  HouseTileRef,
  houseThingId,
  isColdWatchCapableSensor,
  newId,
  normalizeHousePermissions,
  PrincipalId,
  topics,
} from '@whombat/core';
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { type ApplyContext, defineCommand } from '../commit/types';
import type { Tx } from '../db/client';
import {
  applianceEndpoints,
  catalogConnections,
  houseCapabilities,
  houseDevices,
  houseForYou,
  houseGroups,
  houseHaAutomationImports,
  housePeopleMap,
  housePermissions,
  houseRoomScreens,
  houseRooms,
  houseSources,
  houses,
  noticeQuiets,
  noticeStates,
  principals,
  quietWindows,
  thingCauses,
  watchOffs,
  watchOns,
} from '../db/schema/index';
import { ownerOnlyError } from '../domain/people-on-whombat';
import { thePerson } from '../domain/the-person';
import { ApiError, notFound } from '../lib/errors';
import { announceRevocation, type Revocation, revokeEndpointIn } from '../managed/trust';
import { loadPrincipalRow } from '../read/principals';
import type { Services } from '../services';
import {
  HOUSE_ALARM_COMMANDS,
  houseAlarmPersistDeadlines,
  houseAlarmPersistState,
  houseAlarmSet,
} from './alarm-commands';
import { houseSyncAlerts } from './alerts';
import {
  HOUSE_ACTION_COMMANDS,
  HOUSE_ACTION_RETENTION_MS,
  houseAct,
  houseDoor,
  housePruneActions,
  houseRecoverActions,
  houseSettleAction,
  validateHouseActionTarget,
  viewerForActor,
} from './commands-actions';
import {
  HOUSE_ASSISTANT_COMMANDS,
  houseAssistantAct,
  houseAssistantDoor,
  houseAssistantSceneRun,
} from './commands-assistant';
import { HOUSE_HA_AUTOMATION_COMMANDS } from './commands-ha-automations';
import { HOUSE_HA_ORIGINAL_COMMANDS } from './commands-ha-originals';
import {
  HOUSE_INVENTORY_COMMANDS,
  houseInventoryDecide,
  houseInventoryPruneTokens,
  houseInventorySaveSnapshot,
  houseInventorySetToken,
} from './commands-inventory';
import { HOUSE_MOVING_COMMANDS } from './commands-moving';
import {
  HOUSE_SCENE_COMMANDS,
  houseSceneRemove,
  houseSceneRun,
  houseSceneSet,
  houseSettleSceneActions,
} from './commands-scenes';
import {
  houseSetExcludedEntities,
  houseSyncSource,
  INSERT_CHUNK_SIZE,
  insertChunked,
  insertDiscoveredDevices,
  SetupSourceInput,
  upsertDiscoveredPeople,
} from './commands-sync';
import type { DiscoveredGroup, EngineDiscovery } from './engine';
import { adoptedActingOnSources, broughtOverStillDependingOn } from './ha-automations-adopt';
import { HOUSE_TRIGGER_COMMANDS } from './house-triggers';
import { moveHoldOnRemoval, moveHoldOnSources } from './move-holds';
import { syncHouseNativeMarker } from './native-marker';
import { housePresenceSet } from './presence';
import { buildSettingsDeviceItem, engineForCatalogId } from './reads';
import { HOUSE_ROOM_SCREEN_COMMANDS } from './room-screens';
import { houseServiceFor } from './service';
import { assertOwnerDefaultTilesExist, assertTilesVisibleToViewer, memberPinnableScenes } from './visibility';

export {
  HOUSE_ACTION_RETENTION_MS,
  HOUSE_ALARM_COMMANDS,
  HOUSE_INVENTORY_COMMANDS,
  houseAct,
  houseAlarmPersistDeadlines,
  houseAlarmPersistState,
  houseAlarmSet,
  houseAssistantAct,
  houseAssistantDoor,
  houseAssistantSceneRun,
  houseDoor,
  houseInventoryDecide,
  houseInventoryPruneTokens,
  houseInventorySaveSnapshot,
  houseInventorySetToken,
  housePresenceSet,
  housePruneActions,
  houseRecoverActions,
  houseSceneRemove,
  houseSceneRun,
  houseSceneSet,
  houseSetExcludedEntities,
  houseSettleAction,
  houseSettleSceneActions,
  houseSyncAlerts,
  houseSyncSource,
  validateHouseActionTarget,
};

async function requireOwnerActor(tx: Tx, ctx: ApplyContext): Promise<string> {
  const owner = await thePerson(tx, ctx.burrow.id);
  if (!owner || ctx.actor.kind !== 'person' || ctx.actor.id !== owner.id) {
    throw ownerOnlyError('House settings are for the owner of this Whombat only.');
  }
  return owner.id;
}

/** Creates the house with zero or more sources, reading initial floors/areas once. */
export const houseSetup = defineCommand({
  name: 'house.setup',
  schema: z.object({
    name: z.string().trim().min(1).max(80),
    sources: z.array(SetupSourceInput).max(20).default([]),
    deviceClasses: z.array(HouseSetupDeviceClassChoice).max(200).optional(),
  }),
  async apply(tx, ctx, input) {
    await requireOwnerActor(tx, ctx);
    const [existing] = await tx
      .select({ id: houses.id })
      .from(houses)
      .where(eq(houses.burrowId, ctx.burrow.id));
    if (existing) {
      throw new ApiError('conflict', 'A house is already set up on this Whombat.', {
        details: { code: 'already_exists' },
      });
    }

    const houseId = newId('house');
    const initialTempUnit =
      input.sources.find((s) => s.engine === 'homeassistant' && s.discovery.complete)?.discovery
        .temperatureUnit ??
      input.sources.find((s) => s.discovery.complete)?.discovery.temperatureUnit ??
      'C';
    await tx.insert(houses).values({
      id: houseId,
      burrowId: ctx.burrow.id,
      name: input.name,
      revision: 1,
      temperatureUnit: initialTempUnit,
      insideSensorIds: [],
      climateLimits: null,
      createdAt: ctx.now,
      updatedAt: ctx.now,
    });

    // Collect floors and areas once across initial sources to seed rooms and groups.
    const floorGroupByExt = new Map<string, string>();
    const roomByAreaId = new Map<string, { id: string; name: string }>();
    let groupPos = 0;

    // Catalog sources (such as Home Assistant) seed rooms first so a native room with the same folded name on the
    // same floor merges into the catalog room and preserves its `externalAreaId` for later Home Assistant syncs.
    const orderedSources = [
      ...input.sources.filter((s) => s.engine !== 'native'),
      ...input.sources.filter((s) => s.engine === 'native'),
    ];
    const foldRoomName = (name: string): string => name.trim().replace(/\s+/g, ' ').toLowerCase();

    const allFloors: DiscoveredGroup[] = [];
    const seenFloors = new Set<string>();
    for (const src of orderedSources) {
      for (const f of src.discovery.groups) {
        if (!seenFloors.has(f.externalFloorId)) {
          seenFloors.add(f.externalFloorId);
          allFloors.push(f);
        }
      }
    }

    const groupValues: (typeof houseGroups.$inferInsert)[] = [];
    for (const f of allFloors) {
      const gid = newId('houseGroup');
      floorGroupByExt.set(f.externalFloorId, gid);
      groupValues.push({
        id: gid,
        houseId,
        name: f.name,
        kind: 'rooms',
        position: groupPos++,
        externalFloorId: f.externalFloorId,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      });
    }

    // Fallback rooms group when areas have no floor or when no floors exist.
    let fallbackGroupId: string | null = null;
    const needsFallback =
      allFloors.length === 0 ||
      orderedSources.some((src) =>
        src.discovery.rooms.some((r) => !r.externalFloorId || !floorGroupByExt.has(r.externalFloorId)),
      );
    if (needsFallback) {
      fallbackGroupId = newId('houseGroup');
      groupValues.push({
        id: fallbackGroupId,
        houseId,
        name: allFloors.length === 0 ? 'Rooms' : 'Other rooms',
        kind: 'rooms',
        position: groupPos++,
        externalFloorId: null,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      });
    }

    // Technical and Unplaced are the only non-room groups.
    groupValues.push(
      {
        id: newId('houseGroup'),
        houseId,
        name: HOUSE_TECHNICAL_GROUP_NAME,
        kind: 'technical',
        position: groupPos++,
        externalFloorId: null,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      },
      {
        id: newId('houseGroup'),
        houseId,
        name: 'Unplaced',
        kind: 'unplaced',
        position: groupPos++,
        externalFloorId: null,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      },
    );
    await tx.insert(houseGroups).values(groupValues);

    // Insert rooms from discovered areas in one batch, merging same-named rooms on the same floor so setup matches
    // the deduplicated preview.
    let roomPos = 0;
    const firstFloorGroupId = [...floorGroupByExt.values()][0];
    const roomValues: (typeof houseRooms.$inferInsert)[] = [];
    const roomByGroupAndName = new Map<string, { id: string; name: string }>();
    for (const src of orderedSources) {
      for (const r of src.discovery.rooms) {
        if (roomByAreaId.has(r.externalAreaId)) continue;
        const groupId =
          (r.externalFloorId ? floorGroupByExt.get(r.externalFloorId) : null) ??
          fallbackGroupId ??
          firstFloorGroupId;
        if (!groupId) continue;
        const folded = foldRoomName(r.name);
        const nameKey = `${groupId}\u0000${folded}`;
        const existingRoom = folded ? roomByGroupAndName.get(nameKey) : undefined;
        if (existingRoom) {
          roomByAreaId.set(r.externalAreaId, existingRoom);
          continue;
        }
        const roomId = newId('houseRoom');
        const entry = { id: roomId, name: r.name };
        roomByAreaId.set(r.externalAreaId, entry);
        if (folded) roomByGroupAndName.set(nameKey, entry);
        roomValues.push({
          id: roomId,
          houseId,
          groupId,
          name: r.name,
          icon: r.icon,
          position: roomPos++,
          externalAreaId: r.externalAreaId,
          createdAt: ctx.now,
          updatedAt: ctx.now,
        });
      }
    }
    if (roomValues.length > 0) {
      await insertChunked(roomValues, INSERT_CHUNK_SIZE, (chunk) => tx.insert(houseRooms).values(chunk));
    }

    // Index optional owner classifications from setup preview by connectionId + externalId.
    const overridesByConn = new Map<string, Map<string, z.output<typeof HouseDeviceClass>>>();
    for (const choice of input.deviceClasses ?? []) {
      const m =
        overridesByConn.get(choice.connectionId) ?? new Map<string, z.output<typeof HouseDeviceClass>>();
      m.set(choice.externalId, choice.deviceClass);
      overridesByConn.set(choice.connectionId, m);
    }

    // Insert sources, devices, capabilities and HA people mappings.
    for (const src of input.sources) {
      await tx.insert(houseSources).values({
        id: src.sourceId,
        houseId,
        burrowId: ctx.burrow.id,
        engine: src.engine,
        connectionId: src.connectionId,
        nativeInstanceId: src.nativeInstanceId ?? null,
        nativeIntegration: src.nativeIntegration ?? null,
        name: src.name,
        readOnly: src.readOnly,
        enabled: true,
        temperatureUnit: src.discovery.temperatureUnit,
        weatherEntityId: src.discovery.weatherEntityId ?? null,
        energyPrefs: src.discovery.energyPrefs ?? null,
        discoveredAreas: [],
        createdAt: ctx.now,
        updatedAt: ctx.now,
      });
      await insertDiscoveredDevices(tx, {
        houseId,
        sourceId: src.sourceId,
        engine: src.engine,
        devices: src.discovery.devices,
        roomByAreaId,
        // A native source has no connection, so no preview choices.
        classOverrides: src.connectionId ? overridesByConn.get(src.connectionId) : undefined,
        now: ctx.now,
      });
      await upsertDiscoveredPeople(tx, houseId, src.sourceId, src.discovery.people, ctx.now);
    }

    await ctx.emit({
      type: 'house.setup',
      kind: 'System',
      text: `Set up House “${input.name}”`,
      where: 'House',
      payload: { houseId, name: input.name, sourceCount: input.sources.length },
    });

    const services = ctx.services;
    const burrowId = ctx.burrow.id;
    ctx.after(async () => {
      const svc = houseServiceFor(services);
      await svc.refreshBurrow(burrowId);
      svc.emitReset(burrowId, 1, houseId);
      await syncHouseNativeMarker(services);
    });

    return { houseId };
  },
});

/**
 * Switches off once each siren on the sources about to go (`sourceIds` null: the whole house) when one may be
 * sounding, and records every attempt with the removal; the removal goes on whatever the outcome.
 */
async function silenceSirensBeforeRemoval(
  ctx: ApplyContext,
  houseId: string,
  sourceIds: readonly string[] | null,
): Promise<void> {
  const attempts = await houseServiceFor(ctx.services).alarm.silenceSirensBeforeRemoval(
    ctx.burrow.id,
    sourceIds,
  );
  if (attempts.length === 0) return;
  const allOff = attempts.every((a) => a.outcome === 'done');
  const removing = sourceIds === null ? 'the house' : 'their source';
  await ctx.emit({
    type: 'house.alarm_sirens_silenced',
    kind: 'System',
    text: allOff
      ? `Switched the sirens off before removing ${removing}`
      : `Couldn’t switch every siren off before removing ${removing}`,
    where: 'House',
    payload: {
      houseId,
      removed: sourceIds === null ? 'house' : 'sources',
      sirens: attempts.map((a) => ({
        deviceId: a.deviceId,
        capabilityId: a.capabilityId,
        name: a.name,
        outcome: a.outcome,
        errorCode: a.errorCode,
      })),
    },
  });
}

/** Removes the house (confirmed by its name; refused while native devices exist). */
export const houseRemove = defineCommand({
  name: 'house.remove',
  schema: z.object({
    name: z.string().trim().min(1).max(80),
  }),
  async apply(tx, ctx, input) {
    await requireOwnerActor(tx, ctx);
    const [house] = await tx.select().from(houses).where(eq(houses.burrowId, ctx.burrow.id));
    if (!house) throw notFound('House');
    if (house.name.trim() !== input.name.trim()) {
      throw new ApiError('bad_request', 'Type the house’s exact name to remove it.', {
        details: { code: 'name_mismatch' },
      });
    }

    // Refuse removal while native devices exist.
    const nativeDevs = await tx
      .select({ id: houseDevices.id })
      .from(houseDevices)
      .where(and(eq(houseDevices.houseId, house.id), eq(houseDevices.engine, 'native')))
      .limit(1);
    if (nativeDevs.length > 0) {
      throw new ApiError('conflict', 'Remove native house devices before removing House.', {
        details: { code: 'has_native_devices' },
      });
    }

    // Brought-over Home Assistant automations would vanish with the house, and their Home Assistant originals may
    // already be off: the owner removes them (or turns Home Assistant's back on) first.
    const imported = await tx
      .select({ id: houseHaAutomationImports.id })
      .from(houseHaAutomationImports)
      .where(eq(houseHaAutomationImports.houseId, house.id))
      .limit(1);
    if (imported.length > 0) {
      throw new ApiError('conflict', 'Remove the automations brought over from Home Assistant first.', {
        details: { code: 'has_house_automations' },
      });
    }

    const sources = await tx
      .select({ id: houseSources.id, engine: houseSources.engine })
      .from(houseSources)
      .where(eq(houseSources.houseId, house.id));
    const permRows = await tx
      .select({ principalId: housePermissions.principalId, permissions: housePermissions.permissions })
      .from(housePermissions)
      .where(eq(housePermissions.houseId, house.id));
    const notifiedMemberIds = permRows
      .filter((p) => normalizeHousePermissions(p.permissions).see)
      .map((p) => p.principalId);

    // Revoke every enrolled room screen's endpoint and dedicated principal atomically before deleting House.
    const roomScreenRows = await tx
      .select({
        id: houseRoomScreens.id,
        principalId: houseRoomScreens.principalId,
        endpointId: houseRoomScreens.endpointId,
      })
      .from(houseRoomScreens)
      .where(eq(houseRoomScreens.houseId, house.id));
    const revocations: Revocation[] = [];
    if (roomScreenRows.length > 0) {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('whombat/endpoints'))`);
      for (const rs of roomScreenRows) {
        await tx
          .update(principals)
          .set({ revokedAt: ctx.now })
          .where(and(eq(principals.id, rs.principalId), isNull(principals.revokedAt)));
        const [ep] = await tx
          .select()
          .from(applianceEndpoints)
          .where(eq(applianceEndpoints.id, rs.endpointId))
          .for('update');
        if (ep && !ep.revokedAt) {
          revocations.push(
            await revokeEndpointIn(tx, ctx.services, {
              row: ep,
              by: { accountId: ep.accountId, endpointId: null },
              now: ctx.now,
            }),
          );
        }
      }
    }

    // Nothing would be left to switch a sounding siren off once the house is gone.
    await silenceSirensBeforeRemoval(ctx, house.id, null);

    await tx.delete(houses).where(eq(houses.id, house.id));
    const watchThingId = houseThingId(house.id);
    await Promise.all([
      tx
        .delete(noticeQuiets)
        .where(and(eq(noticeQuiets.ownerId, ctx.burrow.id), eq(noticeQuiets.thingId, watchThingId))),
      tx
        .delete(watchOffs)
        .where(and(eq(watchOffs.ownerId, ctx.burrow.id), eq(watchOffs.thingId, watchThingId))),
      tx.delete(watchOns).where(and(eq(watchOns.ownerId, ctx.burrow.id), eq(watchOns.thingId, watchThingId))),
      tx.delete(noticeStates).where(eq(noticeStates.thingId, watchThingId)),
      tx
        .delete(quietWindows)
        .where(and(eq(quietWindows.ownerId, ctx.burrow.id), eq(quietWindows.thingId, watchThingId))),
      tx
        .delete(thingCauses)
        .where(and(eq(thingCauses.ownerId, ctx.burrow.id), eq(thingCauses.thingId, watchThingId))),
    ]);

    await ctx.emit({
      type: 'house.removed',
      kind: 'System',
      text: `Removed House “${house.name}”`,
      where: 'House',
      payload: { houseId: house.id, name: house.name },
    });

    for (const memberId of notifiedMemberIds) {
      ctx.publish(topics.me(memberId), { type: 'house.changed' });
    }

    const services = ctx.services;
    const burrowId = ctx.burrow.id;
    const removedHouseId = house.id;
    const nextRev = house.revision + 1;
    ctx.after(async () => {
      for (const rev of revocations) announceRevocation(services, rev);
      const svc = houseServiceFor(services);
      svc.alarm.stopBurrow(burrowId);
      for (const s of sources) {
        if (s.engine === 'homeassistant') svc.ha.detachSource(s.id);
        else if (s.engine === 'victron') svc.victron.detachSource(s.id);
        else if (s.engine === 'native') svc.native.detachSource(s.id);
        else if (s.engine === 'protect') svc.protect.detachSource(s.id);
      }
      for (const memberId of notifiedMemberIds) {
        svc.notifyMemberChanged({
          burrowId,
          principalId: memberId,
          houseId: removedHouseId,
          revision: nextRev,
          hasSee: false,
        });
      }
      svc.emitReset(burrowId, nextRev, removedHouseId);
      // A removed house leaves Apple Home before the house service may stop.
      await svc.appleHome.resync();
      await syncHouseNativeMarker(services);
    });

    return { removed: true as const };
  },
});

/** Updates rooms, room groups, house settings and sources against the revision the owner saw. */
export const houseRoomsSet = defineCommand({
  name: 'house.rooms.set',
  schema: z.object({
    revision: z.number().int().min(1),
    name: z.string().trim().min(1).max(80).optional(),
    temperatureUnit: HouseTempUnit.optional(),
    groups: z.array(HouseGroupDraft).max(50),
    rooms: z.array(HouseRoomDraft).max(200),
    insideSensorIds: z.array(HouseCapabilityId).max(20).optional(),
    climateLimits: HouseClimateLimits.nullable().optional(),
    spot: HouseSpot.nullable().optional(),
    addSources: z.array(SetupSourceInput).max(20).optional(),
    removeSourceIds: z.array(HouseSourceId).max(20).optional(),
  }),
  async apply(tx, ctx, input) {
    await requireOwnerActor(tx, ctx);
    const [house] = await tx.select().from(houses).where(eq(houses.burrowId, ctx.burrow.id));
    if (!house) throw notFound('House');

    if (house.revision !== input.revision) {
      throw new ApiError('conflict', 'The rooms changed meanwhile. Reload and try again.', {
        details: { code: 'stale', revision: house.revision },
      });
    }

    // A siren on a source being removed would be out of reach afterwards: switch it off first.
    if (input.removeSourceIds && input.removeSourceIds.length > 0) {
      await silenceSirensBeforeRemoval(ctx, house.id, input.removeSourceIds);
    }

    const nextRevision = house.revision + 1;
    const nextName = input.name ?? house.name;
    const nextTempUnit = input.temperatureUnit ?? house.temperatureUnit;
    const nextInsideSensors = input.insideSensorIds ?? house.insideSensorIds;
    // Limits keep the unit they were set in and are never rewritten on a house unit switch.
    const nextLimits = input.climateLimits !== undefined ? input.climateLimits : house.climateLimits;
    const nextSpot = input.spot !== undefined ? input.spot : house.spot;

    await tx
      .update(houses)
      .set({
        name: nextName,
        revision: nextRevision,
        temperatureUnit: nextTempUnit,
        insideSensorIds: nextInsideSensors,
        climateLimits: nextLimits,
        spot: nextSpot,
        updatedAt: ctx.now,
      })
      .where(eq(houses.id, house.id));

    // Existing room groups (Technical and Unplaced stay untouched).
    const existingGroups = await tx.select().from(houseGroups).where(eq(houseGroups.houseId, house.id));
    const existingRoomGroups = new Map(
      existingGroups.filter((g) => g.kind === 'rooms').map((g) => [g.id, g]),
    );

    const keptGroupIds = new Set<string>();
    const resolvedGroupIdsByIdx: string[] = [];

    for (const draft of input.groups) {
      const existingGroup = draft.id ? existingRoomGroups.get(draft.id) : undefined;
      if (draft.id && existingGroup) {
        keptGroupIds.add(draft.id);
        resolvedGroupIdsByIdx.push(draft.id);
        await tx
          .update(houseGroups)
          .set({
            name: draft.name,
            position: draft.position,
            externalFloorId: draft.externalFloorId ?? existingGroup.externalFloorId,
            updatedAt: ctx.now,
          })
          .where(eq(houseGroups.id, draft.id));
      } else {
        const gid = newId('houseGroup');
        keptGroupIds.add(gid);
        resolvedGroupIdsByIdx.push(gid);
        await tx.insert(houseGroups).values({
          id: gid,
          houseId: house.id,
          name: draft.name,
          kind: 'rooms',
          position: draft.position,
          externalFloorId: draft.externalFloorId ?? null,
          createdAt: ctx.now,
          updatedAt: ctx.now,
        });
      }
    }

    // Existing rooms.
    const existingRooms = await tx.select().from(houseRooms).where(eq(houseRooms.houseId, house.id));
    const existingRoomMap = new Map(existingRooms.map((r) => [r.id, r]));
    const keptRoomIds = new Set<string>();
    const roomByAreaId = new Map<string, { id: string; name: string }>();

    for (const draft of input.rooms) {
      let targetGroupId: string | null = null;
      if (draft.groupId && keptGroupIds.has(draft.groupId)) {
        targetGroupId = draft.groupId;
      } else if (draft.groupIndex !== undefined) {
        targetGroupId = resolvedGroupIdsByIdx[draft.groupIndex] ?? null;
      } else {
        targetGroupId = resolvedGroupIdsByIdx[0] ?? null;
      }
      if (!targetGroupId) {
        throw new ApiError('bad_request', `Room “${draft.name}” needs a valid group.`, {
          details: { code: 'invalid_group' },
        });
      }

      const existingRoom = draft.id ? existingRoomMap.get(draft.id) : undefined;
      if (draft.id && existingRoom) {
        keptRoomIds.add(draft.id);
        const areaId =
          draft.externalAreaId !== undefined ? draft.externalAreaId : existingRoom.externalAreaId;
        await tx
          .update(houseRooms)
          .set({
            groupId: targetGroupId,
            name: draft.name,
            icon: draft.icon !== undefined ? draft.icon : existingRoom.icon,
            position: draft.position,
            externalAreaId: areaId,
            updatedAt: ctx.now,
          })
          .where(eq(houseRooms.id, draft.id));
        if (areaId) roomByAreaId.set(areaId, { id: draft.id, name: draft.name });
      } else {
        const rid = newId('houseRoom');
        keptRoomIds.add(rid);
        await tx.insert(houseRooms).values({
          id: rid,
          houseId: house.id,
          groupId: targetGroupId,
          name: draft.name,
          icon: draft.icon ?? null,
          position: draft.position,
          externalAreaId: draft.externalAreaId ?? null,
          createdAt: ctx.now,
          updatedAt: ctx.now,
        });
        if (draft.externalAreaId) roomByAreaId.set(draft.externalAreaId, { id: rid, name: draft.name });
      }
    }

    // Devices whose room was deleted move to Unplaced so nothing is lost.
    const removedRoomIds = existingRooms.map((r) => r.id).filter((id) => !keptRoomIds.has(id));
    if (removedRoomIds.length > 0) {
      await tx
        .update(houseDevices)
        .set({ placement: 'unplaced', roomId: null, updatedAt: ctx.now })
        .where(and(eq(houseDevices.houseId, house.id), inArray(houseDevices.roomId, removedRoomIds)));
      await tx.delete(houseRooms).where(inArray(houseRooms.id, removedRoomIds));
    }

    const removedGroupIds = [...existingRoomGroups.keys()].filter((id) => !keptGroupIds.has(id));
    if (removedGroupIds.length > 0) {
      await tx.delete(houseGroups).where(inArray(houseGroups.id, removedGroupIds));
    }

    // Remove requested sources.
    const detachedSources: { id: string; engine: string }[] = [];
    if (input.removeSourceIds && input.removeSourceIds.length > 0) {
      const toRemove = await tx
        .select()
        .from(houseSources)
        .where(and(eq(houseSources.houseId, house.id), inArray(houseSources.id, input.removeSourceIds)));
      if (toRemove.length > 0) {
        // What was brought over from Home Assistant and never turned on would vanish with its source. Once on, the
        // Automations list holds it and the source may go; until then the source stays.
        const stillDepending = await broughtOverStillDependingOn(
          tx,
          toRemove.map((s) => s.id),
        );
        if (stillDepending) {
          throw new ApiError('conflict', 'Remove the automations brought over from Home Assistant first.', {
            details: { code: 'has_house_automations' },
          });
        }
        // One that is on and still uses devices that never left this source would stay on and never start or do
        // nothing.
        const acting = await adoptedActingOnSources(
          tx,
          toRemove.map((s) => s.id),
        );
        if (acting) {
          throw new ApiError(
            'conflict',
            `“${acting.name}” still uses devices from this source. Move them to Whombat or turn it off first.`,
            { details: { code: 'automation_acts_on_source', ...acting } },
          );
        }
      }
      for (const s of toRemove) detachedSources.push({ id: s.id, engine: s.engine });
      if (toRemove.length > 0) {
        await tx.delete(houseSources).where(
          inArray(
            houseSources.id,
            toRemove.map((s) => s.id),
          ),
        );
      }
    }

    // Add newly attached sources.
    if (input.addSources && input.addSources.length > 0) {
      const existingSources = await tx
        .select({
          connectionId: houseSources.connectionId,
          nativeInstanceId: houseSources.nativeInstanceId,
        })
        .from(houseSources)
        .where(eq(houseSources.houseId, house.id));
      const existingConnIds = new Set(existingSources.map((s) => s.connectionId).filter(Boolean));
      const existingNativeIds = new Set(existingSources.map((s) => s.nativeInstanceId).filter(Boolean));

      for (const src of input.addSources) {
        if (src.connectionId && existingConnIds.has(src.connectionId)) continue;
        if (src.nativeInstanceId && existingNativeIds.has(src.nativeInstanceId)) continue;
        if (src.connectionId) existingConnIds.add(src.connectionId);
        if (src.nativeInstanceId) existingNativeIds.add(src.nativeInstanceId);

        const floorNames = new Map(src.discovery.groups.map((f) => [f.externalFloorId, f.name]));
        const discoveredAreas = src.discovery.rooms
          .filter((r) => !roomByAreaId.has(r.externalAreaId))
          .map((a) => ({
            sourceId: src.sourceId,
            externalAreaId: a.externalAreaId,
            name: a.name,
            externalFloorId: a.externalFloorId,
            floorName: a.externalFloorId ? (floorNames.get(a.externalFloorId) ?? null) : null,
          }));

        await tx.insert(houseSources).values({
          id: src.sourceId,
          houseId: house.id,
          burrowId: ctx.burrow.id,
          engine: src.engine,
          connectionId: src.connectionId,
          nativeInstanceId: src.nativeInstanceId ?? null,
          nativeIntegration: src.nativeIntegration ?? null,
          name: src.name,
          readOnly: src.readOnly,
          enabled: true,
          temperatureUnit: src.discovery.temperatureUnit,
          weatherEntityId: src.discovery.weatherEntityId ?? null,
          energyPrefs: src.discovery.energyPrefs ?? null,
          discoveredAreas,
          createdAt: ctx.now,
          updatedAt: ctx.now,
        });
        await insertDiscoveredDevices(tx, {
          houseId: house.id,
          sourceId: src.sourceId,
          engine: src.engine,
          devices: src.discovery.devices,
          roomByAreaId,
          now: ctx.now,
        });
        await upsertDiscoveredPeople(tx, house.id, src.sourceId, src.discovery.people, ctx.now);
      }
    }

    await ctx.emit({
      type: 'house.rooms_updated',
      kind: 'System',
      text: null,
      where: 'House',
      payload: { houseId: house.id, revision: nextRevision },
    });

    const services = ctx.services;
    const burrowId = ctx.burrow.id;
    const houseId = house.id;
    ctx.after(async () => {
      const svc = houseServiceFor(services);
      for (const s of detachedSources) {
        if (s.engine === 'homeassistant') svc.ha.detachSource(s.id);
        else if (s.engine === 'victron') svc.victron.detachSource(s.id);
        else if (s.engine === 'native') svc.native.detachSource(s.id);
        else if (s.engine === 'protect') svc.protect.detachSource(s.id);
      }
      await svc.refreshBurrow(burrowId);
      svc.emitReset(burrowId, nextRevision, houseId);
      await syncHouseNativeMarker(services);
    });

    return { houseId: house.id, revision: nextRevision };
  },
});

/** Updates one device's room/placement, class, climate limits, visibility, paired contact, or removes it. */
export const houseDevicesSet = defineCommand({
  name: 'house.devices.set',
  schema: z.object({
    deviceId: HouseDeviceId,
    name: z.string().trim().min(1).max(120).optional(),
    placement: HouseDevicePlacement.optional(),
    roomId: HouseRoomId.nullable().optional(),
    position: HousePosition.optional(),
    deviceClass: HouseDeviceClass.optional(),
    climateLimits: HouseClimateLimits.nullable().optional(),
    hidden: z.boolean().optional(),
    pairedContactId: HouseCapabilityId.nullable().optional(),
    coldWatch: z
      .object({
        capabilityId: HouseCapabilityId,
        watch: HouseColdWatch.nullable(),
      })
      .optional(),
    remove: z.boolean().optional(),
  }),
  async apply(tx, ctx, input) {
    await requireOwnerActor(tx, ctx);
    const [house] = await tx.select().from(houses).where(eq(houses.burrowId, ctx.burrow.id));
    if (!house) throw notFound('House');

    const [dev] = await tx
      .select()
      .from(houseDevices)
      .where(and(eq(houseDevices.id, input.deviceId), eq(houseDevices.houseId, house.id)));
    if (!dev) throw notFound('Device');

    const [src] = await tx
      .select({
        readOnly: houseSources.readOnly,
        engine: houseSources.engine,
        nativeInstanceId: houseSources.nativeInstanceId,
      })
      .from(houseSources)
      .where(eq(houseSources.id, dev.sourceId));
    const caps = await tx.select().from(houseCapabilities).where(eq(houseCapabilities.deviceId, dev.id));

    const nextRevision = house.revision + 1;

    if (input.remove) {
      const hold = await moveHoldOnRemoval(tx, house.id, dev);
      const roomName = dev.roomId
        ? ((
            await tx.select({ name: houseRooms.name }).from(houseRooms).where(eq(houseRooms.id, dev.roomId))
          )[0]?.name ?? null)
        : null;
      const snapshotItem = buildSettingsDeviceItem(dev, caps, roomName, src?.readOnly ?? false);
      await hold.dropHidden(tx);
      const removedIds = [dev.id, ...hold.alsoRemove];
      await tx.delete(houseDevices).where(inArray(houseDevices.id, removedIds));
      await tx
        .update(houses)
        .set({ revision: nextRevision, updatedAt: ctx.now })
        .where(eq(houses.id, house.id));
      for (const deviceId of removedIds)
        await ctx.emit({
          type: 'house.device_removed',
          kind: 'System',
          text: null,
          where: 'House',
          payload: { houseId: house.id, deviceId },
        });
      const services = ctx.services;
      const burrowId = ctx.burrow.id;
      const houseId = house.id;
      ctx.after(async () => {
        const svc = houseServiceFor(services);
        await svc.refreshBurrow(burrowId);
        svc.emitReset(burrowId, nextRevision, houseId);
      });
      return { device: snapshotItem, removed: true };
    }

    let nextPlacement = input.placement ?? dev.placement;
    let nextRoomId = input.roomId !== undefined ? input.roomId : dev.roomId;
    if (input.roomId !== undefined && input.roomId !== null && input.placement === undefined) {
      nextPlacement = 'room';
    }
    if (nextPlacement !== 'room') {
      nextRoomId = null;
    } else if (!nextRoomId) {
      throw new ApiError('bad_request', 'Choose a room for this device.', {
        details: { code: 'room_required' },
      });
    }

    let roomName: string | null = null;
    if (nextRoomId) {
      const [room] = await tx
        .select()
        .from(houseRooms)
        .where(and(eq(houseRooms.id, nextRoomId), eq(houseRooms.houseId, house.id)));
      if (!room) throw notFound('Room');
      roomName = room.name;
    }

    // A device put in Technical without a place of its own goes last there, after the ones the owner ordered.
    let nextPosition = input.position ?? dev.position;
    if (input.position === undefined && nextPlacement === 'technical' && dev.placement !== 'technical') {
      const [last] = await tx
        .select({ top: sql<number | null>`max(${houseDevices.position})` })
        .from(houseDevices)
        .where(and(eq(houseDevices.houseId, house.id), eq(houseDevices.placement, 'technical')));
      nextPosition = Math.min((last?.top ?? -1) + 1, HOUSE_POSITION_MAX);
    }

    const nextDeviceClass = input.deviceClass ?? dev.deviceClass;
    const nextOwnerSetClass = input.deviceClass !== undefined ? true : dev.ownerSetClass;
    // Placing an ambiguous device resolves ambiguity.
    const nextAmbiguous = input.placement !== undefined || input.roomId !== undefined ? false : dev.ambiguous;

    const nameChanged = input.name !== undefined && input.name !== dev.name;
    const nextOwnerSetName = nameChanged ? true : dev.ownerSetName;
    const nextNameKey = nameChanged ? null : dev.nameKey;
    const nextNameNumber = nameChanged ? null : dev.nameNumber;

    const [updated] = await tx
      .update(houseDevices)
      .set({
        name: input.name ?? dev.name,
        nameKey: nextNameKey,
        nameNumber: nextNameNumber,
        ownerSetName: nextOwnerSetName,
        placement: nextPlacement,
        roomId: nextRoomId,
        position: nextPosition,
        deviceClass: nextDeviceClass,
        ownerSetClass: nextOwnerSetClass,
        climateLimits: input.climateLimits !== undefined ? input.climateLimits : dev.climateLimits,
        hidden: input.hidden ?? dev.hidden,
        ambiguous: nextAmbiguous,
        updatedAt: ctx.now,
      })
      .where(eq(houseDevices.id, dev.id))
      .returning();

    if (input.pairedContactId !== undefined) {
      if (input.pairedContactId !== null) {
        const [contact] = await tx
          .select({ id: houseCapabilities.id })
          .from(houseCapabilities)
          .where(
            and(eq(houseCapabilities.id, input.pairedContactId), eq(houseCapabilities.houseId, house.id)),
          );
        if (!contact) throw notFound('Contact sensor');
      }
      // Attach paired contact to pulse door capabilities on this device.
      for (const cap of caps) {
        if (cap.kind === 'switch' || cap.kind === 'button') {
          await tx
            .update(houseCapabilities)
            .set({ pairedContactId: input.pairedContactId, updatedAt: ctx.now })
            .where(eq(houseCapabilities.id, cap.id));
        }
      }
    }

    if (input.coldWatch !== undefined) {
      const targetCap = caps.find((c) => c.id === input.coldWatch?.capabilityId);
      if (!targetCap) throw notFound('Capability');
      if (
        input.coldWatch.watch !== null &&
        !isColdWatchCapableSensor({
          kind: targetCap.kind,
          meta: targetCap.meta,
          state: { available: true, stale: false, lastChanged: null },
        })
      ) {
        throw new ApiError(
          'bad_request',
          'Only a temperature sensor can be watched as a freezer or fridge.',
          {
            details: { code: 'not_temperature_sensor' },
          },
        );
      }
      await tx
        .update(houseCapabilities)
        .set({ coldWatch: input.coldWatch.watch, updatedAt: ctx.now })
        .where(eq(houseCapabilities.id, targetCap.id));
    }

    await tx
      .update(houses)
      .set({ revision: nextRevision, updatedAt: ctx.now })
      .where(eq(houses.id, house.id));

    await ctx.emit({
      type: 'house.device_updated',
      kind: 'System',
      text: null,
      where: 'House',
      payload: { houseId: house.id, deviceId: dev.id },
    });

    const refreshedCaps = await tx
      .select()
      .from(houseCapabilities)
      .where(eq(houseCapabilities.deviceId, dev.id));

    const services = ctx.services;
    const burrowId = ctx.burrow.id;
    const houseId = house.id;
    ctx.after(async () => {
      const svc = houseServiceFor(services);
      await svc.refreshBurrow(burrowId);
      svc.emitReset(burrowId, nextRevision, houseId);
    });

    return {
      device: buildSettingsDeviceItem(updated ?? dev, refreshedCaps, roomName, src?.readOnly ?? false),
      removed: false,
    };
  },
});

/** Saves up to eight pinned For you tiles for the calling person (own row only). */
export const houseForYouSet = defineCommand({
  name: 'house.forYou.set',
  schema: z.object({
    tiles: z.array(HouseTileRef).max(HOUSE_FOR_YOU_MAX),
  }),
  async apply(tx, ctx, input) {
    const viewer = await viewerForActor(tx, ctx.burrow.id, ctx.actor.id);
    if (!viewer) {
      const actor = await loadPrincipalRow(tx, ctx.actor.id);
      if (actor && actor.kind === 'person' && actor.memberAccess !== null) {
        throw notFound('House');
      }
      throw ownerOnlyError('House is for the owner of this Whombat only.');
    }
    const [house] = await tx.select({ id: houses.id }).from(houses).where(eq(houses.burrowId, ctx.burrow.id));
    if (!house) throw notFound('House');

    if (viewer.role === 'member') {
      const scenes = await memberPinnableScenes(ctx.services, ctx.burrow.id, viewer, input.tiles);
      await assertTilesVisibleToViewer(tx, house.id, viewer, input.tiles, scenes);
    }

    await tx
      .insert(houseForYou)
      .values({
        houseId: house.id,
        principalId: ctx.actor.id,
        tiles: input.tiles,
        updatedAt: ctx.now,
      })
      .onConflictDoUpdate({
        target: [houseForYou.houseId, houseForYou.principalId],
        set: { tiles: input.tiles, updatedAt: ctx.now },
      });

    const services = ctx.services;
    const burrowId = ctx.burrow.id;
    ctx.after(async () => {
      await houseServiceFor(services).refreshBurrow(burrowId);
    });

    return { houseId: house.id };
  },
});

/** Sets one active member's House permissions and starting For you tiles (owner only, never admins). */
export const housePermissionsSet = defineCommand({
  name: 'house.permissions.set',
  schema: z.object({
    principalId: PrincipalId,
    permissions: HouseMemberPermissions,
    defaultForYou: z.array(HouseTileRef).max(HOUSE_FOR_YOU_MAX).optional(),
  }),
  async apply(tx, ctx, input) {
    await requireOwnerActor(tx, ctx);
    const [house] = await tx
      .select({ id: houses.id, revision: houses.revision })
      .from(houses)
      .where(eq(houses.burrowId, ctx.burrow.id));
    if (!house) throw notFound('House');

    const [target] = await tx
      .select({
        id: principals.id,
        name: principals.name,
        memberAccess: principals.memberAccess,
        memberRole: principals.memberRole,
      })
      .from(principals)
      .where(
        and(
          eq(principals.id, input.principalId),
          eq(principals.burrowId, ctx.burrow.id),
          eq(principals.kind, 'person'),
          isNull(principals.system),
          isNotNull(principals.memberAccess),
          isNull(principals.memberRemovedAt),
        ),
      );
    if (!target?.memberAccess) throw notFound('Member');

    const [existing] = await tx
      .select({
        permissions: housePermissions.permissions,
        defaultForYou: housePermissions.defaultForYou,
      })
      .from(housePermissions)
      .where(and(eq(housePermissions.houseId, house.id), eq(housePermissions.principalId, target.id)));

    const permissions = normalizeHousePermissions(input.permissions);
    const prevSee = existing ? normalizeHousePermissions(existing.permissions).see : false;
    const seeChanged = prevSee !== permissions.see;
    if (input.defaultForYou !== undefined) {
      await assertOwnerDefaultTilesExist(tx, house.id, input.defaultForYou);
    }
    const defaultForYou = input.defaultForYou ?? ((existing?.defaultForYou ?? []) as HouseTileRef[]);
    const defaultForYouChanged =
      input.defaultForYou !== undefined &&
      JSON.stringify(existing?.defaultForYou ?? []) !== JSON.stringify(defaultForYou);

    await tx
      .insert(housePermissions)
      .values({
        houseId: house.id,
        principalId: target.id,
        permissions,
        defaultForYou,
        updatedAt: ctx.now,
      })
      .onConflictDoUpdate({
        target: [housePermissions.houseId, housePermissions.principalId],
        set: {
          permissions,
          defaultForYou,
          updatedAt: ctx.now,
        },
      });

    await ctx.emit({
      type: 'house.permissions_set',
      kind: 'System',
      text: null,
      where: 'House',
      aboutId: target.id,
      payload: {
        houseId: house.id,
        principalId: target.id,
        permissions,
        defaultForYouCount: defaultForYou.length,
      },
    });

    // Content-free signal on this member's own `me:` topic only.
    ctx.publish(topics.me(target.id), { type: 'house.changed' });

    const services = ctx.services;
    const burrowId = ctx.burrow.id;
    const houseId = house.id;
    const houseRevision = house.revision;
    const targetId = target.id;
    const hasSee = permissions.see;
    ctx.after(async () => {
      const svc = houseServiceFor(services);
      svc.notifyMemberChanged({
        burrowId,
        principalId: targetId,
        houseId,
        revision: houseRevision,
        hasSee,
      });
      if (defaultForYouChanged || seeChanged) {
        await svc.refreshBurrow(burrowId);
      }
    });

    return {
      member: {
        principalId: target.id,
        name: target.name,
        access: target.memberAccess,
        role: target.memberRole === 'admin' ? ('admin' as const) : ('member' as const),
        permissions,
        defaultForYou,
      },
    };
  },
});

/** Confirms or changes Home Assistant user to Whombat person mappings. */
export const housePeopleSet = defineCommand({
  name: 'house.people.set',
  schema: z.object({
    mappings: z
      .array(
        z.object({
          id: HousePersonMapId,
          principalId: PrincipalId.nullable(),
          confirmed: z.boolean(),
        }),
      )
      .max(100),
  }),
  async apply(tx, ctx, input) {
    await requireOwnerActor(tx, ctx);
    const [house] = await tx.select({ id: houses.id }).from(houses).where(eq(houses.burrowId, ctx.burrow.id));
    if (!house) throw notFound('House');

    for (const item of input.mappings) {
      if (item.principalId) {
        const [person] = await tx
          .select({ id: principals.id })
          .from(principals)
          .where(
            and(
              eq(principals.id, item.principalId),
              eq(principals.burrowId, ctx.burrow.id),
              eq(principals.kind, 'person'),
            ),
          );
        if (!person) throw notFound('Person');
      }
      await tx
        .update(housePeopleMap)
        .set({
          principalId: item.principalId,
          confirmed: item.principalId ? item.confirmed : false,
          updatedAt: ctx.now,
        })
        .where(and(eq(housePeopleMap.id, item.id), eq(housePeopleMap.houseId, house.id)));
    }

    const rows = await tx.select().from(housePeopleMap).where(eq(housePeopleMap.houseId, house.id));
    return {
      mappings: rows.map((r) => ({
        id: r.id,
        sourceId: r.sourceId,
        haUserId: r.haUserId,
        haPersonEntityId: r.haPersonEntityId,
        haName: r.haName,
        principalId: r.principalId,
        confirmed: r.confirmed,
      })),
    };
  },
});

/** Detaches a removed native integration instance from the house (if joined) and updates the marker. */
export const houseDetachNativeSource = defineCommand({
  name: 'house.detach_native_source',
  schema: z.object({
    instanceId: HouseNativeInstanceId,
  }),
  async apply(tx, ctx, input) {
    await requireOwnerActor(tx, ctx);
    const [house] = await tx.select().from(houses).where(eq(houses.burrowId, ctx.burrow.id));
    if (!house) return { detached: false };

    const matching = await tx
      .select({ id: houseSources.id })
      .from(houseSources)
      .where(and(eq(houseSources.houseId, house.id), eq(houseSources.nativeInstanceId, input.instanceId)));
    if (matching.length === 0) return { detached: false };
    const hold = await moveHoldOnSources(
      tx,
      house.id,
      matching.map((m) => m.id),
    );
    await hold.dropHidden(tx);

    const nextRevision = house.revision + 1;
    await tx.delete(houseSources).where(
      inArray(
        houseSources.id,
        matching.map((m) => m.id),
      ),
    );
    await tx
      .update(houses)
      .set({ revision: nextRevision, updatedAt: ctx.now })
      .where(eq(houses.id, house.id));

    await ctx.emit({
      type: 'house.rooms_updated',
      kind: 'System',
      text: null,
      where: 'House',
      payload: { houseId: house.id, revision: nextRevision },
    });

    const services = ctx.services;
    const burrowId = ctx.burrow.id;
    const houseId = house.id;
    const sourceIds = matching.map((m) => m.id);
    ctx.after(async () => {
      const svc = houseServiceFor(services);
      for (const id of sourceIds) svc.native.detachSource(id);
      await svc.refreshBurrow(burrowId);
      svc.emitReset(burrowId, nextRevision, houseId);
      await syncHouseNativeMarker(services);
    });

    return { detached: true };
  },
});

/** Helper used by routes to pre-discover connections outside the burrow write lock before committing. */
export async function discoverConnectionsForHouse(
  services: Services,
  burrowId: string,
  connectionIds: readonly string[],
): Promise<z.output<typeof SetupSourceInput>[]> {
  if (connectionIds.length === 0) return [];
  const rows = await services.db
    .select()
    .from(catalogConnections)
    .where(
      and(
        eq(catalogConnections.burrowId, burrowId),
        eq(catalogConnections.status, 'active'),
        inArray(catalogConnections.id, [...new Set(connectionIds)]),
      ),
    );
  const svc = houseServiceFor(services);
  const out: z.output<typeof SetupSourceInput>[] = [];
  for (const row of rows) {
    const mapped = engineForCatalogId(row.catalogId);
    if (!mapped) continue;
    const sourceId = newId('houseSource');
    const engine = svc.engineFor(mapped.engine);
    const discovery: EngineDiscovery = engine
      ? await engine.discover(sourceId, row.id)
      : { complete: false, groups: [], rooms: [], devices: [], people: [], temperatureUnit: 'C' };
    out.push({
      sourceId,
      connectionId: row.id,
      nativeInstanceId: null,
      nativeIntegration: null,
      engine: mapped.engine,
      name: row.label,
      readOnly: mapped.readOnly || row.access !== 'manage',
      discovery,
    });
  }
  return out;
}

/** Helper used by routes to pre-discover native house service instances outside the burrow write lock. */
export async function discoverNativeInstancesForHouse(
  services: Services,
  instanceIds: readonly string[],
): Promise<z.output<typeof SetupSourceInput>[]> {
  if (instanceIds.length === 0) return [];
  const uniqueIds = [...new Set(instanceIds)];
  const svc = houseServiceFor(services);
  let status: Awaited<ReturnType<typeof svc.native.status>>;
  try {
    status = await svc.native.status();
  } catch {
    throw new ApiError('conflict', 'The house service is not answering just now.', {
      details: { code: 'house_service_unavailable' },
    });
  }

  const byId = new Map(status.instances.map((i) => [i.id, i]));
  const out: z.output<typeof SetupSourceInput>[] = [];
  for (const id of uniqueIds) {
    const inst = byId.get(id);
    if (!inst) {
      throw new ApiError('not_found', 'That smart home device or hub was not found.', {
        details: { code: 'native_instance_not_found', instanceId: id },
      });
    }
    const sourceId = newId('houseSource');
    const discovery = await svc.native.discoverInstance(inst.id);
    out.push({
      sourceId,
      connectionId: null,
      nativeInstanceId: inst.id,
      nativeIntegration: inst.integration,
      engine: 'native',
      name: inst.title,
      readOnly: false,
      discovery,
    });
  }
  return out;
}

export const HOUSE_COMMANDS = [
  houseSetup,
  houseRemove,
  houseRoomsSet,
  houseDevicesSet,
  houseForYouSet,
  housePeopleSet,
  housePermissionsSet,
  housePresenceSet,
  houseSyncAlerts,
  houseSyncSource,
  houseSetExcludedEntities,
  houseDetachNativeSource,
  ...HOUSE_ACTION_COMMANDS,
  ...HOUSE_ALARM_COMMANDS,
  ...HOUSE_INVENTORY_COMMANDS,
  ...HOUSE_HA_AUTOMATION_COMMANDS,
  ...HOUSE_HA_ORIGINAL_COMMANDS,
  ...HOUSE_MOVING_COMMANDS,
  ...HOUSE_TRIGGER_COMMANDS,
  ...HOUSE_SCENE_COMMANDS,
  ...HOUSE_ASSISTANT_COMMANDS,
  ...HOUSE_ROOM_SCREEN_COMMANDS,
];
