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
  classifyCapability,
  doorActionsForCapability,
  effectiveClimateLimits,
  HOUSE_FOR_YOU_MAX,
  type HouseActionCommand,
  type HouseActionOutcome,
  HouseActionOutcome as HouseActionOutcomeSchema,
  type HouseActionResult,
  HouseCapabilityId,
  HouseCapabilityKind,
  HouseCapabilityMeta,
  HouseClimateLimits,
  HouseDeviceClass,
  HouseDeviceId,
  HouseDevicePlacement,
  HouseDoorCommand,
  HouseEngineKind,
  HouseEverydayAction,
  HouseGroupDraft,
  HousePersonMapId,
  HouseRoomDraft,
  HouseRoomId,
  HouseSourceId,
  HouseTileRef,
  type HouseViewer,
  newId,
  PrincipalId,
  viewerCanActCapability,
} from '@whombat/core';
import { and, eq, inArray, lt } from 'drizzle-orm';
import { z } from 'zod';
import { smartHomePrincipal } from '../automations/home-triggers';
import { currentCommandScope, externalEffect } from '../commit/scope';
import { type ApplyContext, defineCommand } from '../commit/types';
import { callTarget } from '../connections/call-target';
import type { Db, Tx } from '../db/client';
import {
  catalogConnections,
  houseActions,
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
import { assertHaWritable, planHouseHaCall } from '../things/kinds/home/ha-plan';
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

/** Action records are kept for 30 days. */
export const HOUSE_ACTION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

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

async function viewerForActor(db: Db | Tx, burrowId: string, actorId: string): Promise<HouseViewer | null> {
  const owner = await thePerson(db, burrowId);
  if (owner && owner.id === actorId) return { role: 'owner' };
  return null;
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
  temperatureUnit: z.enum(['C', 'F']),
});

const SetupSourceInput = z.object({
  sourceId: HouseSourceId,
  connectionId: ConnectionId,
  engine: HouseEngineKind,
  name: z.string().min(1).max(120),
  readOnly: z.boolean(),
  discovery: DiscoverySchema,
});

/** Inserts discovered devices and capabilities for a source using room lookup by external area id. */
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
  for (const dev of devices) {
    const matchedRoom = dev.externalAreaId ? (roomByAreaId.get(dev.externalAreaId) ?? null) : null;
    const placement: z.output<typeof HouseDevicePlacement> =
      dev.defaultPlacement === 'technical' ? 'technical' : matchedRoom ? 'room' : 'unplaced';
    const roomId = placement === 'room' && matchedRoom ? matchedRoom.id : null;
    const deviceClass = initialClassForDevice(dev, placement, matchedRoom?.name ?? null, engine);
    const deviceId = newId('houseDevice');

    await tx.insert(houseDevices).values({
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
      await tx.insert(houseCapabilities).values({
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
}

async function upsertDiscoveredPeople(
  tx: Tx,
  houseId: string,
  sourceId: string,
  people: readonly DiscoveredPerson[],
  now: Date,
): Promise<void> {
  for (const p of people) {
    const [existing] = await tx
      .select()
      .from(housePeopleMap)
      .where(and(eq(housePeopleMap.sourceId, sourceId), eq(housePeopleMap.haUserId, p.haUserId)));
    if (existing) {
      if (existing.haName !== p.haName || existing.haPersonEntityId !== p.haPersonEntityId) {
        await tx
          .update(housePeopleMap)
          .set({ haName: p.haName, haPersonEntityId: p.haPersonEntityId, updatedAt: now })
          .where(eq(housePeopleMap.id, existing.id));
      }
    } else {
      await tx.insert(housePeopleMap).values({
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
    await tx.insert(houses).values({
      id: houseId,
      burrowId: ctx.burrow.id,
      name: input.name,
      revision: 1,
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
    for (const src of input.sources) {
      for (const f of src.discovery.groups) {
        if (!allFloors.some((x) => x.externalFloorId === f.externalFloorId)) allFloors.push(f);
      }
      for (const r of src.discovery.rooms) {
        if (!allRooms.some((x) => x.externalAreaId === r.externalAreaId)) allRooms.push(r);
      }
    }

    for (const f of allFloors) {
      const gid = newId('houseGroup');
      floorGroupByExt.set(f.externalFloorId, gid);
      await tx.insert(houseGroups).values({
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
      await tx.insert(houseGroups).values({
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
    await tx.insert(houseGroups).values([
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
    ]);

    // Insert rooms from discovered areas.
    let roomPos = 0;
    const firstFloorGroupId = [...floorGroupByExt.values()][0];
    for (const r of allRooms) {
      const groupId =
        (r.externalFloorId ? floorGroupByExt.get(r.externalFloorId) : null) ??
        fallbackGroupId ??
        firstFloorGroupId;
      if (!groupId) continue;
      const roomId = newId('houseRoom');
      roomByAreaId.set(r.externalAreaId, { id: roomId, name: r.name });
      await tx.insert(houseRooms).values({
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
    const nextInsideSensors = input.insideSensorIds ?? house.insideSensorIds;
    const nextLimits = input.climateLimits !== undefined ? input.climateLimits : house.climateLimits;

    await tx
      .update(houses)
      .set({
        name: nextName,
        revision: nextRevision,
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

    const [roomRows, existingDevices] = await Promise.all([
      tx.select().from(houseRooms).where(eq(houseRooms.houseId, house.id)),
      tx.select().from(houseDevices).where(eq(houseDevices.sourceId, src.id)),
    ]);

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
      knownAreaIds,
      discovery: input.discovery as EngineDiscovery,
      now: ctx.now,
    });

    // Insert new devices (in matching area room, or Unplaced).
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

    // Update matched devices and their capabilities (preserving owner placement and classification!).
    let capChanged = false;
    for (const { existing, discovered } of diff.matchedDevices) {
      if (
        existing.missingSince !== null ||
        existing.goneAt !== null ||
        existing.ambiguous !== discovered.ambiguous ||
        existing.unregistered !== discovered.unregistered ||
        existing.entityId !== discovered.entityId
      ) {
        await tx
          .update(houseDevices)
          .set({
            entityId: discovered.entityId,
            unregistered: discovered.unregistered,
            ambiguous: discovered.ambiguous,
            missingSince: null,
            goneAt: null,
            updatedAt: ctx.now,
          })
          .where(eq(houseDevices.id, existing.id));
      }

      const existingCaps = await tx
        .select()
        .from(houseCapabilities)
        .where(eq(houseCapabilities.deviceId, existing.id));
      const byExt = new Map(existingCaps.map((c) => [c.externalId, c]));
      const seenCapIds = new Set<string>();

      for (const cap of discovered.capabilities) {
        const match = byExt.get(cap.externalId);
        if (match) {
          seenCapIds.add(match.id);
          if (
            match.entityId !== cap.entityId ||
            match.ambiguous !== cap.ambiguous ||
            match.unregistered !== cap.unregistered ||
            match.missingSince !== null ||
            match.name !== cap.name
          ) {
            capChanged = true;
            await tx
              .update(houseCapabilities)
              .set({
                entityId: cap.entityId,
                name: cap.name,
                unregistered: cap.unregistered,
                ambiguous: cap.ambiguous,
                meta: cap.meta,
                missingSince: null,
                updatedAt: ctx.now,
              })
              .where(eq(houseCapabilities.id, match.id));
          }
        } else {
          capChanged = true;
          await tx.insert(houseCapabilities).values({
            id: newId('houseCapability'),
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
          await tx
            .update(houseCapabilities)
            .set({ missingSince: ctx.now, updatedAt: ctx.now })
            .where(eq(houseCapabilities.id, oldCap.id));
        }
      }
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

    // Offer newly discovered HA areas in House settings (never auto-creating rooms after setup).
    const floorNames = new Map(input.discovery.groups.map((f) => [f.externalFloorId, f.name]));
    const discoveredAreas = diff.newAreas.map((a) => ({
      sourceId: src.id,
      externalAreaId: a.externalAreaId,
      name: a.name,
      externalFloorId: a.externalFloorId,
      floorName: a.externalFloorId ? (floorNames.get(a.externalFloorId) ?? null) : null,
    }));
    await tx
      .update(houseSources)
      .set({ discoveredAreas, updatedAt: ctx.now })
      .where(eq(houseSources.id, src.id));

    // Upsert HA person users.
    await upsertDiscoveredPeople(tx, house.id, src.id, input.discovery.people, ctx.now);

    const anyChanged = diff.changed || capChanged;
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

/* Commit-then-act for `house.act` and `house.door` -------------------------------------------------------------- */

/** Settles an action intent once its `complete` continuation finishes. */
export const houseSettleAction = defineCommand({
  name: 'house.settle_action',
  schema: z.object({
    actionId: z.string().min(1).max(64),
    outcome: HouseActionOutcomeSchema,
    haContextId: z.string().max(128).nullable(),
    error: z.string().max(300).nullable(),
    auditText: z.string().max(200).nullable(),
  }),
  async apply(tx, ctx, input) {
    const [row] = await tx
      .select()
      .from(houseActions)
      .where(and(eq(houseActions.id, input.actionId), eq(houseActions.burrowId, ctx.burrow.id)));
    if (!row) return { settled: false };
    if (row.state !== 'pending') return { settled: false };

    await tx
      .update(houseActions)
      .set({
        state: input.outcome,
        haContextId: input.haContextId,
        error: input.error,
        settledAt: ctx.now,
      })
      .where(eq(houseActions.id, row.id));

    await ctx.emit({
      type: row.op === 'house.door' ? 'house.door_acted' : 'house.acted',
      kind: 'System',
      // Everyday taps carry no text so they stay out of chats and Done recently; doors carry plain text.
      text: row.op === 'house.door' ? input.auditText : null,
      where: row.op === 'house.door' ? 'House' : null,
      payload: {
        actionId: row.id,
        deviceId: row.deviceId,
        capabilityId: row.capabilityId,
        outcome: input.outcome,
        ...(input.haContextId ? { haContextId: input.haContextId } : {}),
      },
    });
    return { settled: true };
  },
});

async function prepareAndRunHouseAction(
  tx: Tx,
  ctx: ApplyContext,
  op: 'house.act' | 'house.door',
  input: { deviceId: string; capabilityId: string; action: HouseActionCommand },
): Promise<HouseActionResult> {
  const viewer = await viewerForActor(tx, ctx.burrow.id, ctx.actor.id);
  if (!viewer) throw ownerOnlyError('House is for the owner of this Whombat only.');

  const [house] = await tx.select().from(houses).where(eq(houses.burrowId, ctx.burrow.id));
  if (!house) throw notFound('House');

  const [dev] = await tx
    .select()
    .from(houseDevices)
    .where(and(eq(houseDevices.id, input.deviceId), eq(houseDevices.houseId, house.id)));
  if (!dev || dev.hidden || dev.goneAt !== null) throw notFound('Device');
  if (dev.ambiguous || dev.missingSince !== null) throw conflict(`${dev.name} is currently unavailable.`);

  const [cap] = await tx
    .select()
    .from(houseCapabilities)
    .where(and(eq(houseCapabilities.id, input.capabilityId), eq(houseCapabilities.deviceId, dev.id)));
  if (!cap || cap.ambiguous || cap.missingSince !== null) throw notFound('Capability');

  const [src] = await tx.select().from(houseSources).where(eq(houseSources.id, dev.sourceId));
  if (!src?.enabled) throw conflict('This device’s source is not enabled.');
  if (src.readOnly) throw forbidden('This device is read only through House.');

  const roomName = dev.roomId
    ? ((await tx.select({ name: houseRooms.name }).from(houseRooms).where(eq(houseRooms.id, dev.roomId)))[0]
        ?.name ?? null)
    : null;

  const classification = classifyCapability({
    kind: cap.kind,
    engine: dev.engine,
    placement: dev.placement,
    deviceClass: dev.deviceClass,
    ownerSetClass: dev.ownerSetClass,
    entityDeviceClass: cap.meta.deviceClass,
    haDomain: cap.meta.haDomain,
    name: cap.name,
    entityId: cap.entityId,
    roomName,
    readOnly: cap.readOnly || src.readOnly,
    needsCode: cap.meta.needsCode,
  });

  if (op === 'house.act' && classification.doorKind !== null) {
    throw badRequest('Door, lock and gate controls must use house.door.');
  }
  if (op === 'house.door' && classification.doorKind === null) {
    throw badRequest('This control is not a door, lock or gate.');
  }

  const effectiveLimits =
    cap.kind === 'climate'
      ? effectiveClimateLimits(
          dev.climateLimits ?? null,
          house.climateLimits ?? null,
          cap.meta.min,
          cap.meta.max,
        )
      : null;

  const capForCheck = {
    readOnly: classification.readOnly,
    actedWith: classification.actedWith,
    modeActedWith: classification.modeActedWith,
    meta: { ...cap.meta, doorKind: classification.doorKind },
  };
  if (!viewerCanActCapability(viewer, capForCheck, input.action, effectiveLimits)) {
    throw forbidden('You are not allowed to run that control.');
  }
  if (input.action.kind === 'door') {
    const allowed = doorActionsForCapability(capForCheck);
    const doorCommand = input.action.command;
    if (!allowed.some((a) => a.kind === doorCommand)) {
      throw badRequest(`${cap.name} does not support that door action.`);
    }
  }

  const svc = houseServiceFor(ctx.services);
  const srcHealth = svc.sourceHealthFor(src.id, src.engine);
  if (srcHealth && !srcHealth.answering) {
    throw conflict(`${src.name} is not answering just now.`);
  }

  let boundCallTarget: string | null = null;
  let doorAuditTitle = `${cap.name}`;
  if (src.engine === 'homeassistant') {
    if (!src.connectionId || !cap.entityId) {
      throw conflict('This device has no Home Assistant entity.');
    }
    const [conn] = await tx
      .select()
      .from(catalogConnections)
      .where(eq(catalogConnections.id, src.connectionId));
    const writable = assertHaWritable(conn);
    boundCallTarget = callTarget(writable);
    // Validate domain/service fit before committing intent.
    const preview = planHouseHaCall({
      entityId: cap.entityId,
      capabilityKind: cap.kind,
      doorKind: classification.doorKind,
      name: cap.name,
      state: null,
      action: input.action,
      climateLimits: effectiveLimits,
    });
    doorAuditTitle = preview.title;
  }

  const scope = currentCommandScope();
  const requestId = scope?.requestId ?? null;
  const actionId = newId('houseAction');

  await tx.insert(houseActions).values({
    id: actionId,
    houseId: house.id,
    burrowId: ctx.burrow.id,
    requestId,
    op,
    actorId: ctx.actor.id,
    deviceId: dev.id,
    capabilityId: cap.id,
    action: input.action,
    sourceId: src.id,
    callTarget: boundCallTarget,
    state: 'pending',
    haContextId: null,
    error: null,
    createdAt: ctx.now,
    settledAt: null,
  });

  // Defer session receipt completion until the continuation finishes outside the burrow lock.
  scope?.deferResult?.();

  // Result object populated by `complete` before `Pipeline.commit` returns: holds outcome and action id only.
  const result: HouseActionResult = {
    actionId,
    outcome: 'not_confirmed',
    error: null,
  };

  const services = ctx.services;
  const burrowId = ctx.burrow.id;
  const actorId = ctx.actor.id;
  const onBehalfOf = ctx.onBehalfOf;
  const houseId = house.id;
  const deviceId = dev.id;
  const capabilityId = cap.id;
  const sourceId = src.id;
  const engineKind = src.engine;
  const connectionId = src.connectionId;
  const capExternalId = cap.externalId;
  const capEntityId = cap.entityId;
  const capKind = cap.kind;
  const capName = cap.name;
  const doorKind = classification.doorKind;
  const actionPayload = input.action;

  ctx.complete(async () => {
    let outcome: HouseActionOutcome = 'not_confirmed';
    let haContextId: string | null = null;
    let error: string | null = null;

    try {
      // Re-check permission, device/capability, and source binding outside the burrow lock.
      const recheckViewer = await viewerForActor(services.db, burrowId, actorId);
      const [freshDev] = await services.db
        .select()
        .from(houseDevices)
        .where(and(eq(houseDevices.id, deviceId), eq(houseDevices.houseId, houseId)));
      const [freshCap] = await services.db
        .select()
        .from(houseCapabilities)
        .where(and(eq(houseCapabilities.id, capabilityId), eq(houseCapabilities.deviceId, deviceId)));
      const [freshSrc] = await services.db.select().from(houseSources).where(eq(houseSources.id, sourceId));

      if (
        !recheckViewer ||
        !freshDev ||
        freshDev.hidden ||
        freshDev.goneAt !== null ||
        freshDev.ambiguous ||
        !freshCap ||
        !freshSrc ||
        !freshSrc.enabled ||
        freshSrc.readOnly
      ) {
        outcome = 'failed';
        error = 'Device or permission changed before the action could be sent.';
      } else {
        const engine = houseServiceFor(services).engineFor(engineKind);
        if (!engine) {
          outcome = 'failed';
          error = 'No engine is available for this device.';
        } else {
          const sent = await externalEffect(`${op}.engine`, () =>
            engine.act({
              sourceId,
              connectionId,
              expectedCallTarget: boundCallTarget,
              entityId: freshCap.entityId ?? capEntityId,
              externalId: capExternalId,
              capabilityKind: capKind,
              doorKind,
              name: capName,
              action: actionPayload,
              climateLimits: effectiveLimits,
            }),
          );
          outcome = sent.outcome;
          haContextId = sent.haContextId;
          error = sent.error;
        }
      }
    } catch (err) {
      outcome = 'failed';
      error = (err instanceof Error ? err.message : 'Action failed.').slice(0, 300);
    }

    result.outcome = outcome;
    result.error = error;

    try {
      const settled = await services.pipeline.commit(
        houseSettleAction,
        {
          actionId,
          outcome,
          haContextId,
          error,
          auditText: op === 'house.door' ? doorAuditTitle : null,
        },
        { burrowId, actorId, onBehalfOf },
      );
      return settled.status === 'ok' ? settled.eventIds : [];
    } catch (err) {
      services.log.warn(
        { actionId, err: err instanceof Error ? err.message : String(err) },
        'house action settle failed',
      );
      return [];
    }
  });

  return result;
}

export const houseAct = defineCommand({
  name: 'house.act',
  schema: z.object({
    deviceId: HouseDeviceId,
    capabilityId: HouseCapabilityId,
    action: HouseEverydayAction,
  }),
  async apply(tx, ctx, input): Promise<HouseActionResult> {
    return prepareAndRunHouseAction(tx, ctx, 'house.act', input);
  },
});

export const houseDoor = defineCommand({
  name: 'house.door',
  schema: z.object({
    deviceId: HouseDeviceId,
    capabilityId: HouseCapabilityId,
    action: HouseDoorCommand,
  }),
  async apply(tx, ctx, input): Promise<HouseActionResult> {
    return prepareAndRunHouseAction(tx, ctx, 'house.door', input);
  },
});

/** Start-up sweep: turns every open `pending` action in this burrow into `not_confirmed` without resending. */
export const houseRecoverActions = defineCommand({
  name: 'house.recover_actions',
  schema: z.object({}),
  async apply(tx, ctx) {
    await requireSmartHomeSigner(tx, ctx.actor.id);
    const open = await tx
      .select({ id: houseActions.id })
      .from(houseActions)
      .where(and(eq(houseActions.burrowId, ctx.burrow.id), eq(houseActions.state, 'pending')));
    if (open.length === 0) return { recovered: 0 };

    await tx
      .update(houseActions)
      .set({
        state: 'not_confirmed',
        error: 'Whombat restarted before this action was confirmed.',
        settledAt: ctx.now,
      })
      .where(
        inArray(
          houseActions.id,
          open.map((r) => r.id),
        ),
      );

    return { recovered: open.length };
  },
});

/** Deletes house action records older than 30 days. */
export const housePruneActions = defineCommand({
  name: 'house.prune_actions',
  schema: z.object({}),
  async apply(tx, ctx) {
    await requireSmartHomeSigner(tx, ctx.actor.id);
    const cutoff = new Date(ctx.now.getTime() - HOUSE_ACTION_RETENTION_MS);
    const deleted = await tx
      .delete(houseActions)
      .where(and(eq(houseActions.burrowId, ctx.burrow.id), lt(houseActions.createdAt, cutoff)))
      .returning({ id: houseActions.id });
    return { deleted: deleted.length };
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
  houseAct,
  houseDoor,
  houseSettleAction,
  houseRecoverActions,
  housePruneActions,
];
