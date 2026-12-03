/**
 * Commit-pipeline commands for Whombat House: every household write passes through here.
 *
 * - `house.setup`, `house.remove`, `house.rooms.set`, `house.devices.set`, `house.forYou.set`,
 *   `house.people.set`, `house.sync_source`.
 * - `house.act` and `house.door` follow commit-then-act: the transaction checks permission and records
 *   intent with `deferResult()` keyed by the session request's own id; the `complete` continuation
 *   re-checks permission and source binding outside the burrow lock, calls the engine catching every error,
 *   and settles the action record via `house.settle_action`. Receipts hold only `{ actionId, outcome, error? }`.
 * - `house.recover_actions` turns any open `pending` actions into `not_confirmed` on startup without resending.
 * - `house.prune_actions` drops action records older than 30 days.
 */
import {
  ConnectionId,
  canonicalJson,
  HOUSE_FOR_YOU_MAX,
  HouseCapabilityId,
  HouseCapabilityKind,
  HouseCapabilityMeta,
  HouseClimateLimits,
  HouseDeviceClass,
  HouseDeviceId,
  HouseDevicePlacement,
  HouseEngineKind,
  HouseGroupDraft,
  HousePersonMapId,
  HouseRoomDraft,
  HouseRoomId,
  HouseSourceId,
  HouseTempUnit,
  HouseTileRef,
  newId,
  PrincipalId,
} from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { smartHomePrincipal } from '../automations/home-triggers';
import { type ApplyContext, defineCommand } from '../commit/types';
import type { Tx } from '../db/client';
import {
  catalogConnections,
  houseCapabilities,
  houseDevices,
  houseForYou,
  houseGroups,
  housePeopleMap,
  houseRooms,
  houseSources,
  houses,
  principals,
} from '../db/schema/index';
import { ownerOnlyError } from '../domain/people-on-whombat';
import { thePerson } from '../domain/the-person';
import { ApiError, badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { loadPrincipalRow } from '../read/principals';
import type { Services } from '../services';
import {
  HOUSE_ACTION_COMMANDS,
  HOUSE_ACTION_RETENTION_MS,
  houseAct,
  houseDoor,
  housePruneActions,
  houseRecoverActions,
  houseSettleAction,
  viewerForActor,
} from './commands-actions';
import type {
  DiscoveredDevice,
  DiscoveredGroup,
  DiscoveredPerson,
  DiscoveredRoom,
  EngineDiscovery,
} from './engine';
import { diffSourceDiscovery, initialClassForDevice } from './ha-mapper';
import { buildSettingsDeviceItem, engineForCatalogId } from './reads';
import { houseServiceFor } from './service';

export {
  HOUSE_ACTION_RETENTION_MS,
  houseAct,
  houseDoor,
  housePruneActions,
  houseRecoverActions,
  houseSettleAction,
};

async function requireOwnerActor(tx: Tx, ctx: ApplyContext): Promise<string> {
  const owner = await thePerson(tx, ctx.burrow.id);
  if (!owner || ctx.actor.kind !== 'person' || ctx.actor.id !== owner.id) {
    throw ownerOnlyError('House settings are for the owner of this Whombat only.');
  }
  return owner.id;
}

async function requireSmartHomeSigner(tx: Tx, actorId: string): Promise<void> {
  const row = await loadPrincipalRow(tx, actorId);
  if (!smartHomePrincipal.is(row)) {
    throw forbidden('Only Whombat’s smart home signer updates House from a source.');
  }
}

const DiscoveredCapSchema = z.object({
  externalId: z.string().min(1).max(256),
  deviceExternalId: z.string().max(256).nullable(),
  entityId: z.string().max(256).nullable(),
  unregistered: z.boolean(),
  ambiguous: z.boolean(),
  kind: HouseCapabilityKind,
  name: z.string().min(1).max(120),
  readOnly: z.boolean(),
  meta: HouseCapabilityMeta,
  position: z.number().int().min(0),
});

const DiscoveredDeviceSchema = z.object({
  externalId: z.string().min(1).max(256),
  deviceExternalId: z.string().max(256).nullable(),
  entityId: z.string().max(256).nullable(),
  unregistered: z.boolean(),
  ambiguous: z.boolean(),
  name: z.string().min(1).max(120),
  externalAreaId: z.string().max(256).nullable(),
  defaultPlacement: HouseDevicePlacement,
  capabilities: z.array(DiscoveredCapSchema),
});

const DiscoverySchema = z.object({
  complete: z.boolean(),
  groups: z.array(
    z.object({
      externalFloorId: z.string().min(1).max(256),
      name: z.string().min(1).max(80),
      position: z.number().int().min(0),
    }),
  ),
  rooms: z.array(
    z.object({
      externalAreaId: z.string().min(1).max(256),
      externalFloorId: z.string().max(256).nullable(),
      name: z.string().min(1).max(80),
      icon: z.string().max(40).nullable(),
      position: z.number().int().min(0),
    }),
  ),
  devices: z.array(DiscoveredDeviceSchema),
  people: z.array(
    z.object({
      haUserId: z.string().min(1).max(128),
      haPersonEntityId: z.string().max(256).nullable(),
      haName: z.string().min(1).max(120),
    }),
  ),
  temperatureUnit: HouseTempUnit,
  weatherEntityId: z.string().max(256).nullable().optional(),
});

const SetupSourceInput = z.object({
  sourceId: HouseSourceId,
  connectionId: ConnectionId,
  engine: HouseEngineKind,
  name: z.string().min(1).max(120),
  readOnly: z.boolean(),
  discovery: DiscoverySchema,
});

const INSERT_CHUNK_SIZE = 250;
const UPDATE_ID_CHUNK_SIZE = 500;

async function insertChunked<T>(
  rows: readonly T[],
  size: number,
  fn: (chunk: T[]) => Promise<unknown>,
): Promise<void> {
  for (let i = 0; i < rows.length; i += size) {
    await fn(rows.slice(i, i + size) as T[]);
  }
}

/** Inserts discovered devices and capabilities in chunked multi-row batches to keep lock holds short. */
async function insertDiscoveredDevices(
  tx: Tx,
  params: {
    houseId: string;
    sourceId: string;
    engine: z.output<typeof HouseEngineKind>;
    devices: readonly DiscoveredDevice[];
    roomByAreaId: ReadonlyMap<string, { id: string; name: string }>;
    now: Date;
  },
): Promise<void> {
  const { houseId, sourceId, engine, devices, roomByAreaId, now } = params;
  if (devices.length === 0) return;

  const deviceValues: (typeof houseDevices.$inferInsert)[] = [];
  const capValues: (typeof houseCapabilities.$inferInsert)[] = [];

  for (const dev of devices) {
    const matchedRoom = dev.externalAreaId ? (roomByAreaId.get(dev.externalAreaId) ?? null) : null;
    const placement: z.output<typeof HouseDevicePlacement> =
      dev.defaultPlacement === 'technical' ? 'technical' : matchedRoom ? 'room' : 'unplaced';
    const roomId = placement === 'room' && matchedRoom ? matchedRoom.id : null;
    const deviceClass = initialClassForDevice(dev, placement, matchedRoom?.name ?? null, engine);
    const deviceId = newId('houseDevice');

    deviceValues.push({
      id: deviceId,
      houseId,
      sourceId,
      engine,
      placement,
      roomId,
      name: dev.name,
      deviceClass,
      ownerSetClass: false,
      hidden: false,
      climateLimits: null,
      externalId: dev.externalId,
      deviceExternalId: dev.deviceExternalId,
      entityId: dev.entityId,
      unregistered: dev.unregistered,
      ambiguous: dev.ambiguous,
      missingSince: null,
      goneAt: null,
      createdAt: now,
      updatedAt: now,
    });

    for (const cap of dev.capabilities) {
      capValues.push({
        id: newId('houseCapability'),
        houseId,
        deviceId,
        sourceId,
        kind: cap.kind,
        name: cap.name,
        externalId: cap.externalId,
        deviceExternalId: cap.deviceExternalId,
        entityId: cap.entityId,
        unregistered: cap.unregistered,
        ambiguous: cap.ambiguous,
        readOnly: cap.readOnly,
        meta: cap.meta,
        pairedContactId: null,
        position: cap.position,
        missingSince: null,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  await insertChunked(deviceValues, INSERT_CHUNK_SIZE, (chunk) => tx.insert(houseDevices).values(chunk));
  await insertChunked(capValues, INSERT_CHUNK_SIZE, (chunk) => tx.insert(houseCapabilities).values(chunk));
}

async function upsertDiscoveredPeople(
  tx: Tx,
  houseId: string,
  sourceId: string,
  people: readonly DiscoveredPerson[],
  now: Date,
): Promise<void> {
  if (people.length === 0) return;
  const existingRows = await tx.select().from(housePeopleMap).where(eq(housePeopleMap.sourceId, sourceId));
  const byUser = new Map(existingRows.map((r) => [r.haUserId, r]));
  const toInsert: (typeof housePeopleMap.$inferInsert)[] = [];

  for (const p of people) {
    const existing = byUser.get(p.haUserId);
    if (existing) {
      if (existing.haName !== p.haName || existing.haPersonEntityId !== p.haPersonEntityId) {
        await tx
          .update(housePeopleMap)
          .set({ haName: p.haName, haPersonEntityId: p.haPersonEntityId, updatedAt: now })
          .where(eq(housePeopleMap.id, existing.id));
      }
    } else {
      toInsert.push({
        id: newId('housePersonMap'),
        houseId,
        sourceId,
        haUserId: p.haUserId,
        haPersonEntityId: p.haPersonEntityId,
        haName: p.haName,
        principalId: null,
        confirmed: false,
        updatedAt: now,
      });
    }
  }

  if (toInsert.length > 0) {
    await insertChunked(toInsert, INSERT_CHUNK_SIZE, (chunk) => tx.insert(housePeopleMap).values(chunk));
  }
}

/** Creates the house with zero or more sources, reading initial floors/areas once. */
export const houseSetup = defineCommand({
  name: 'house.setup',
  schema: z.object({
    name: z.string().trim().min(1).max(80),
    sources: z.array(SetupSourceInput).max(20).default([]),
  }),
  async apply(tx, ctx, input) {
    await requireOwnerActor(tx, ctx);
    const [existing] = await tx
      .select({ id: houses.id })
      .from(houses)
      .where(eq(houses.burrowId, ctx.burrow.id));
    if (existing) throw conflict('A house is already set up on this Whombat.');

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

    const allFloors: DiscoveredGroup[] = [];
    const allRooms: DiscoveredRoom[] = [];
    const seenFloors = new Set<string>();
    const seenAreas = new Set<string>();
    for (const src of input.sources) {
      for (const f of src.discovery.groups) {
        if (!seenFloors.has(f.externalFloorId)) {
          seenFloors.add(f.externalFloorId);
          allFloors.push(f);
        }
      }
      for (const r of src.discovery.rooms) {
        if (!seenAreas.has(r.externalAreaId)) {
          seenAreas.add(r.externalAreaId);
          allRooms.push(r);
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
      allRooms.some((r) => !r.externalFloorId || !floorGroupByExt.has(r.externalFloorId));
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
        name: 'Technical',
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

    // Insert rooms from discovered areas in one batch.
    let roomPos = 0;
    const firstFloorGroupId = [...floorGroupByExt.values()][0];
    const roomValues: (typeof houseRooms.$inferInsert)[] = [];
    for (const r of allRooms) {
      const groupId =
        (r.externalFloorId ? floorGroupByExt.get(r.externalFloorId) : null) ??
        fallbackGroupId ??
        firstFloorGroupId;
      if (!groupId) continue;
      const roomId = newId('houseRoom');
      roomByAreaId.set(r.externalAreaId, { id: roomId, name: r.name });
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
    if (roomValues.length > 0) {
      await insertChunked(roomValues, INSERT_CHUNK_SIZE, (chunk) => tx.insert(houseRooms).values(chunk));
    }

    // Insert sources, devices, capabilities and HA people mappings.
    for (const src of input.sources) {
      await tx.insert(houseSources).values({
        id: src.sourceId,
        houseId,
        burrowId: ctx.burrow.id,
        engine: src.engine,
        connectionId: src.connectionId,
        name: src.name,
        readOnly: src.readOnly,
        enabled: true,
        temperatureUnit: src.discovery.temperatureUnit,
        weatherEntityId: src.discovery.weatherEntityId ?? null,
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
      svc.emitReset(burrowId, 1);
    });

    return { houseId };
  },
});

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
      throw badRequest('Type the house’s exact name to remove it.');
    }

    // Refuse removal while native devices exist.
    const nativeDevs = await tx
      .select({ id: houseDevices.id })
      .from(houseDevices)
      .where(and(eq(houseDevices.houseId, house.id), eq(houseDevices.engine, 'native')))
      .limit(1);
    if (nativeDevs.length > 0) {
      throw conflict('Remove native house devices before removing House.');
    }

    const sources = await tx
      .select({ id: houseSources.id, engine: houseSources.engine })
      .from(houseSources)
      .where(eq(houseSources.houseId, house.id));

    await tx.delete(houses).where(eq(houses.id, house.id));

    await ctx.emit({
      type: 'house.removed',
      kind: 'System',
      text: `Removed House “${house.name}”`,
      where: 'House',
      payload: { houseId: house.id, name: house.name },
    });

    const services = ctx.services;
    const burrowId = ctx.burrow.id;
    const nextRev = house.revision + 1;
    ctx.after(async () => {
      const svc = houseServiceFor(services);
      for (const s of sources) {
        if (s.engine === 'homeassistant') svc.ha.detachSource(s.id);
        else if (s.engine === 'victron') svc.victron.detachSource(s.id);
      }
      svc.emitReset(burrowId, nextRev);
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

    const nextRevision = house.revision + 1;
    const nextName = input.name ?? house.name;
    const nextTempUnit = input.temperatureUnit ?? house.temperatureUnit;
    const nextInsideSensors = input.insideSensorIds ?? house.insideSensorIds;
    const nextLimits = input.climateLimits !== undefined ? input.climateLimits : house.climateLimits;

    await tx
      .update(houses)
      .set({
        name: nextName,
        revision: nextRevision,
        temperatureUnit: nextTempUnit,
        insideSensorIds: nextInsideSensors,
        climateLimits: nextLimits,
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
      if (!targetGroupId) throw badRequest(`Room “${draft.name}” needs a valid group.`);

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
      for (const src of input.addSources) {
        await tx.insert(houseSources).values({
          id: src.sourceId,
          houseId: house.id,
          burrowId: ctx.burrow.id,
          engine: src.engine,
          connectionId: src.connectionId,
          name: src.name,
          readOnly: src.readOnly,
          enabled: true,
          temperatureUnit: src.discovery.temperatureUnit,
          weatherEntityId: src.discovery.weatherEntityId ?? null,
          discoveredAreas: [],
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
    ctx.after(async () => {
      const svc = houseServiceFor(services);
      for (const s of detachedSources) {
        if (s.engine === 'homeassistant') svc.ha.detachSource(s.id);
        else if (s.engine === 'victron') svc.victron.detachSource(s.id);
      }
      await svc.refreshBurrow(burrowId);
      svc.emitReset(burrowId, nextRevision);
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
    deviceClass: HouseDeviceClass.optional(),
    climateLimits: HouseClimateLimits.nullable().optional(),
    hidden: z.boolean().optional(),
    pairedContactId: HouseCapabilityId.nullable().optional(),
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
      .select({ readOnly: houseSources.readOnly })
      .from(houseSources)
      .where(eq(houseSources.id, dev.sourceId));
    const caps = await tx.select().from(houseCapabilities).where(eq(houseCapabilities.deviceId, dev.id));

    const nextRevision = house.revision + 1;

    if (input.remove) {
      const roomName = dev.roomId
        ? ((
            await tx.select({ name: houseRooms.name }).from(houseRooms).where(eq(houseRooms.id, dev.roomId))
          )[0]?.name ?? null)
        : null;
      const snapshotItem = buildSettingsDeviceItem(dev, caps, roomName, src?.readOnly ?? false);
      await tx.delete(houseDevices).where(eq(houseDevices.id, dev.id));
      await tx
        .update(houses)
        .set({ revision: nextRevision, updatedAt: ctx.now })
        .where(eq(houses.id, house.id));
      await ctx.emit({
        type: 'house.device_removed',
        kind: 'System',
        text: null,
        where: 'House',
        payload: { houseId: house.id, deviceId: dev.id },
      });
      const services = ctx.services;
      const burrowId = ctx.burrow.id;
      ctx.after(async () => {
        const svc = houseServiceFor(services);
        await svc.refreshBurrow(burrowId);
        svc.emitReset(burrowId, nextRevision);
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
      throw badRequest('Choose a room for this device.');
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

    const nextDeviceClass = input.deviceClass ?? dev.deviceClass;
    const nextOwnerSetClass = input.deviceClass !== undefined ? true : dev.ownerSetClass;
    // Placing an ambiguous device resolves ambiguity.
    const nextAmbiguous = input.placement !== undefined || input.roomId !== undefined ? false : dev.ambiguous;

    const [updated] = await tx
      .update(houseDevices)
      .set({
        name: input.name ?? dev.name,
        placement: nextPlacement,
        roomId: nextRoomId,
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
    ctx.after(async () => {
      const svc = houseServiceFor(services);
      await svc.refreshBurrow(burrowId);
      svc.emitReset(burrowId, nextRevision);
    });

    return {
      device: buildSettingsDeviceItem(updated ?? dev, refreshedCaps, roomName, src?.readOnly ?? false),
      removed: false,
    };
  },
});

/** Saves up to eight pinned For you tiles for the calling person. */
export const houseForYouSet = defineCommand({
  name: 'house.forYou.set',
  schema: z.object({
    tiles: z.array(HouseTileRef).max(HOUSE_FOR_YOU_MAX),
  }),
  async apply(tx, ctx, input) {
    const viewer = await viewerForActor(tx, ctx.burrow.id, ctx.actor.id);
    if (!viewer) throw ownerOnlyError('House is for the owner of this Whombat only.');
    const [house] = await tx.select({ id: houses.id }).from(houses).where(eq(houses.burrowId, ctx.burrow.id));
    if (!house) throw notFound('House');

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

/** Commits source registry sync differences as the `smart_home` signer without text. */
export const houseSyncSource = defineCommand({
  name: 'house.sync_source',
  schema: z.object({
    sourceId: HouseSourceId,
    discovery: DiscoverySchema,
  }),
  async apply(tx, ctx, input) {
    await requireSmartHomeSigner(tx, ctx.actor.id);
    const [src] = await tx
      .select()
      .from(houseSources)
      .where(and(eq(houseSources.id, input.sourceId), eq(houseSources.burrowId, ctx.burrow.id)));
    if (!src?.enabled) return { changed: false };
    if (!input.discovery.complete) return { changed: false };

    const [house] = await tx.select().from(houses).where(eq(houses.id, src.houseId));
    if (!house) return { changed: false };

    const [roomRows, existingDevices, allSourceCaps] = await Promise.all([
      tx.select().from(houseRooms).where(eq(houseRooms.houseId, house.id)),
      tx.select().from(houseDevices).where(eq(houseDevices.sourceId, src.id)),
      tx.select().from(houseCapabilities).where(eq(houseCapabilities.sourceId, src.id)),
    ]);

    const roomById = new Map(roomRows.map((r) => [r.id, r]));
    const roomByAreaId = new Map<string, { id: string; name: string }>();
    const knownAreaIds = new Set<string>();
    for (const r of roomRows) {
      if (r.externalAreaId) {
        knownAreaIds.add(r.externalAreaId);
        roomByAreaId.set(r.externalAreaId, { id: r.id, name: r.name });
      }
    }

    const diff = diffSourceDiscovery({
      existingDevices,
      existingCapabilities: allSourceCaps,
      knownAreaIds,
      discovery: input.discovery as EngineDiscovery,
      now: ctx.now,
    });

    // Track external ids held by stored rows so rewriting on entity-id fallback never collides.
    const deviceOwnerByExt = new Map(existingDevices.map((d) => [d.externalId, d.id]));
    const capOwnerByExt = new Map(allSourceCaps.map((c) => [c.externalId, c.id]));
    const capsByDevice = new Map<string, (typeof allSourceCaps)[number][]>();
    for (const c of allSourceCaps) {
      const list = capsByDevice.get(c.deviceId) ?? [];
      list.push(c);
      capsByDevice.set(c.deviceId, list);
    }

    // Update matched devices and their capabilities (preserving owner placement and explicit classification).
    let capChanged = false;
    let deviceUpdated = false;
    const newCapValues: (typeof houseCapabilities.$inferInsert)[] = [];
    const missingCapIds: string[] = [];

    for (const { existing, discovered } of diff.matchedDevices) {
      const extCollision =
        existing.externalId !== discovered.externalId &&
        deviceOwnerByExt.has(discovered.externalId) &&
        deviceOwnerByExt.get(discovered.externalId) !== existing.id;
      const nextDevExternalId = extCollision ? existing.externalId : discovered.externalId;
      const nextDevAmbiguous = discovered.ambiguous || extCollision;
      const roomName = existing.roomId ? (roomById.get(existing.roomId)?.name ?? null) : null;
      const nextDeviceClass = existing.ownerSetClass
        ? existing.deviceClass
        : initialClassForDevice(discovered, existing.placement, roomName, src.engine);

      if (
        existing.externalId !== nextDevExternalId ||
        existing.deviceExternalId !== discovered.deviceExternalId ||
        existing.missingSince !== null ||
        existing.goneAt !== null ||
        existing.ambiguous !== nextDevAmbiguous ||
        existing.unregistered !== discovered.unregistered ||
        existing.entityId !== discovered.entityId ||
        existing.deviceClass !== nextDeviceClass
      ) {
        deviceUpdated = true;
        if (existing.externalId !== nextDevExternalId) {
          deviceOwnerByExt.delete(existing.externalId);
          deviceOwnerByExt.set(nextDevExternalId, existing.id);
        }
        await tx
          .update(houseDevices)
          .set({
            externalId: nextDevExternalId,
            deviceExternalId: discovered.deviceExternalId,
            entityId: discovered.entityId,
            deviceClass: nextDeviceClass,
            unregistered: discovered.unregistered,
            ambiguous: nextDevAmbiguous,
            missingSince: null,
            goneAt: null,
            updatedAt: ctx.now,
          })
          .where(eq(houseDevices.id, existing.id));
      }

      const existingCaps = capsByDevice.get(existing.id) ?? [];
      const capByExt = new Map(existingCaps.map((c) => [c.externalId, c]));
      const capsByEntityId = new Map<string, (typeof existingCaps)[number][]>();
      for (const c of existingCaps) {
        if (c.entityId) {
          const list = capsByEntityId.get(c.entityId) ?? [];
          list.push(c);
          capsByEntityId.set(c.entityId, list);
        }
      }

      // Match capabilities in two passes: registry externalId first, then unique entityId fallback.
      const seenCapIds = new Set<string>();
      const matchedCapByIndex = new Map<number, (typeof existingCaps)[number]>();
      for (let i = 0; i < discovered.capabilities.length; i += 1) {
        const cap = discovered.capabilities[i];
        if (!cap) continue;
        const byExtMatch = capByExt.get(cap.externalId);
        if (byExtMatch && !seenCapIds.has(byExtMatch.id)) {
          seenCapIds.add(byExtMatch.id);
          matchedCapByIndex.set(i, byExtMatch);
        }
      }
      for (let i = 0; i < discovered.capabilities.length; i += 1) {
        if (matchedCapByIndex.has(i)) continue;
        const cap = discovered.capabilities[i];
        if (!cap?.entityId) continue;
        const candidates = (capsByEntityId.get(cap.entityId) ?? []).filter((c) => !seenCapIds.has(c.id));
        if (candidates.length === 1 && candidates[0]) {
          seenCapIds.add(candidates[0].id);
          matchedCapByIndex.set(i, candidates[0]);
        }
      }

      for (let i = 0; i < discovered.capabilities.length; i += 1) {
        const cap = discovered.capabilities[i];
        if (!cap) continue;
        const match = matchedCapByIndex.get(i);
        if (match) {
          const capExtCollision =
            match.externalId !== cap.externalId &&
            capOwnerByExt.has(cap.externalId) &&
            capOwnerByExt.get(cap.externalId) !== match.id;
          const nextCapExtId = capExtCollision ? match.externalId : cap.externalId;
          const nextCapAmbiguous = cap.ambiguous || capExtCollision;
          const metaChanged = canonicalJson(match.meta) !== canonicalJson(cap.meta);
          if (
            match.externalId !== nextCapExtId ||
            match.deviceExternalId !== cap.deviceExternalId ||
            match.entityId !== cap.entityId ||
            match.kind !== cap.kind ||
            match.name !== cap.name ||
            match.readOnly !== cap.readOnly ||
            match.ambiguous !== nextCapAmbiguous ||
            match.unregistered !== cap.unregistered ||
            match.position !== cap.position ||
            match.missingSince !== null ||
            metaChanged
          ) {
            capChanged = true;
            if (match.externalId !== nextCapExtId) {
              capOwnerByExt.delete(match.externalId);
              capOwnerByExt.set(nextCapExtId, match.id);
            }
            await tx
              .update(houseCapabilities)
              .set({
                externalId: nextCapExtId,
                deviceExternalId: cap.deviceExternalId,
                entityId: cap.entityId,
                kind: cap.kind,
                name: cap.name,
                readOnly: cap.readOnly,
                unregistered: cap.unregistered,
                ambiguous: nextCapAmbiguous,
                meta: cap.meta,
                position: cap.position,
                missingSince: null,
                updatedAt: ctx.now,
              })
              .where(eq(houseCapabilities.id, match.id));
          }
        } else {
          // Guard against a capability moving from another device in the same source without unique collision.
          if (capOwnerByExt.has(cap.externalId)) continue;
          const capId = newId('houseCapability');
          capOwnerByExt.set(cap.externalId, capId);
          capChanged = true;
          newCapValues.push({
            id: capId,
            houseId: house.id,
            deviceId: existing.id,
            sourceId: src.id,
            kind: cap.kind,
            name: cap.name,
            externalId: cap.externalId,
            deviceExternalId: cap.deviceExternalId,
            entityId: cap.entityId,
            unregistered: cap.unregistered,
            ambiguous: cap.ambiguous,
            readOnly: cap.readOnly,
            meta: cap.meta,
            pairedContactId: null,
            position: cap.position,
            missingSince: null,
            createdAt: ctx.now,
            updatedAt: ctx.now,
          });
        }
      }

      for (const oldCap of existingCaps) {
        if (!seenCapIds.has(oldCap.id) && oldCap.missingSince === null) {
          capChanged = true;
          missingCapIds.push(oldCap.id);
        }
      }
    }

    if (newCapValues.length > 0) {
      await insertChunked(newCapValues, INSERT_CHUNK_SIZE, (chunk) =>
        tx.insert(houseCapabilities).values(chunk),
      );
    }

    if (missingCapIds.length > 0) {
      await insertChunked(missingCapIds, UPDATE_ID_CHUNK_SIZE, (chunk) =>
        tx
          .update(houseCapabilities)
          .set({ missingSince: ctx.now, updatedAt: ctx.now })
          .where(inArray(houseCapabilities.id, chunk)),
      );
    }

    // Insert new devices (in matching area room, or Unplaced) after externalId rewrites settle.
    if (diff.newDevices.length > 0) {
      await insertDiscoveredDevices(tx, {
        houseId: house.id,
        sourceId: src.id,
        engine: src.engine,
        devices: diff.newDevices,
        roomByAreaId,
        now: ctx.now,
      });
    }

    // Apply missing / 7-day gone updates.
    for (const upd of diff.missingUpdates) {
      await tx
        .update(houseDevices)
        .set({
          missingSince: upd.missingSince,
          goneAt: upd.goneAt,
          updatedAt: ctx.now,
        })
        .where(eq(houseDevices.id, upd.id));
    }

    // Offer newly discovered HA areas in House settings and persist source temperatureUnit / weatherEntityId.
    const floorNames = new Map(input.discovery.groups.map((f) => [f.externalFloorId, f.name]));
    const discoveredAreas = diff.newAreas.map((a) => ({
      sourceId: src.id,
      externalAreaId: a.externalAreaId,
      name: a.name,
      externalFloorId: a.externalFloorId,
      floorName: a.externalFloorId ? (floorNames.get(a.externalFloorId) ?? null) : null,
    }));
    const nextWeatherId = input.discovery.weatherEntityId ?? null;
    const sourceMetaChanged =
      src.temperatureUnit !== input.discovery.temperatureUnit ||
      src.weatherEntityId !== nextWeatherId ||
      canonicalJson(src.discoveredAreas ?? []) !== canonicalJson(discoveredAreas);

    if (sourceMetaChanged) {
      await tx
        .update(houseSources)
        .set({
          discoveredAreas,
          temperatureUnit: input.discovery.temperatureUnit,
          weatherEntityId: nextWeatherId,
          updatedAt: ctx.now,
        })
        .where(eq(houseSources.id, src.id));
    }

    // Upsert HA person users.
    await upsertDiscoveredPeople(tx, house.id, src.id, input.discovery.people, ctx.now);

    const anyChanged = diff.changed || capChanged || deviceUpdated || sourceMetaChanged;
    if (anyChanged) {
      const nextRevision = house.revision + 1;
      await tx
        .update(houses)
        .set({ revision: nextRevision, updatedAt: ctx.now })
        .where(eq(houses.id, house.id));
      await ctx.emit({
        type: 'house.source_synced',
        kind: 'System',
        text: null,
        where: null,
        payload: {
          houseId: house.id,
          sourceId: src.id,
          added: diff.newDevices.length,
          missing: diff.missingUpdates.length,
        },
      });
      const services = ctx.services;
      const burrowId = ctx.burrow.id;
      ctx.after(async () => {
        const svc = houseServiceFor(services);
        await svc.refreshBurrow(burrowId);
        svc.emitReset(burrowId, nextRevision);
      });
    }

    return { changed: anyChanged };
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
      engine: mapped.engine,
      name: row.label,
      readOnly: mapped.readOnly || row.access !== 'manage',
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
  houseSyncSource,
  ...HOUSE_ACTION_COMMANDS,
];
