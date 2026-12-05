/**
 * The house as a room screen's checks read it inside a transaction: devices with their classified capabilities, the
 * rooms' names and the stored scenes, and from those the doors and whole-house scenes the owner may put on a screen.
 */
import {
  classifyCapability,
  type HouseCapability,
  type HouseDevice,
  type HouseRoomScreenDoorOption,
  type HouseRoomScreenSceneOption,
  type HouseScene,
  type HouseSnapshot,
  isRoomScreenDoorDevice,
  isSafeWholeHouseScene,
  type RoomScreenPickWorld,
} from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import {
  houseCapabilities,
  houseDevices,
  houseRooms,
  houseScenes,
  houseSources,
  type houses,
} from '../db/schema/index';

/**
 * Builds a lightweight view of the house from `db` (devices with their classified capabilities, rooms' names, stored
 * scenes) for checking scene safety and the owner's door and scene picks inside a transaction.
 */
export async function loadPickWorld(
  db: Db | Tx,
  house: typeof houses.$inferSelect,
): Promise<RoomScreenPickWorld> {
  const [view, sceneRows] = await Promise.all([
    loadRoomDevicesSnapshotForSceneCheck(db, house.id),
    db.select().from(houseScenes).where(eq(houseScenes.houseId, house.id)),
  ]);
  return {
    ...view,
    climateLimits: house.climateLimits,
    temperatureUnit: house.temperatureUnit,
    scenes: sceneRows.map(storedScene),
  };
}

/** A stored scene as the safety checks read it. */
export function storedScene(row: typeof houseScenes.$inferSelect): HouseScene {
  return {
    id: row.id,
    name: row.name,
    roomId: row.roomId,
    icon: row.icon,
    position: row.position,
    actions: row.actions,
    seenWith: 'use',
    actedWith: 'use',
  };
}

/** Builds a lightweight device-only HouseSnapshot view from `db` for checking scene safety inside a transaction. */
export async function loadRoomDevicesSnapshotForSceneCheck(
  db: Db | Tx,
  houseId: string,
): Promise<Pick<HouseSnapshot, 'devices'> & { rooms: { id: string; name: string }[] }> {
  const [devRows, capRows, srcRows, roomRows] = await Promise.all([
    db.select().from(houseDevices).where(eq(houseDevices.houseId, houseId)),
    db.select().from(houseCapabilities).where(eq(houseCapabilities.houseId, houseId)),
    db.select().from(houseSources).where(eq(houseSources.houseId, houseId)),
    db.select().from(houseRooms).where(eq(houseRooms.houseId, houseId)),
  ]);
  const srcById = new Map(srcRows.map((s) => [s.id, s]));
  const roomById = new Map(roomRows.map((r) => [r.id, r]));
  const capsByDevice = new Map<string, (typeof capRows)[number][]>();
  for (const c of capRows) {
    const list = capsByDevice.get(c.deviceId) ?? [];
    list.push(c);
    capsByDevice.set(c.deviceId, list);
  }
  const devices: HouseDevice[] = [];
  for (const dev of devRows) {
    const src = srcById.get(dev.sourceId);
    if (!src?.enabled) continue;
    const roomName = dev.roomId ? (roomById.get(dev.roomId)?.name ?? null) : null;
    const caps: HouseCapability[] = (capsByDevice.get(dev.id) ?? []).map((cap) => {
      const cls = classifyCapability({
        kind: cap.kind,
        engine: dev.engine,
        placement: dev.placement,
        deviceClass: dev.deviceClass,
        ownerSetClass: dev.ownerSetClass,
        entityDeviceClass: cap.meta.deviceClass,
        doorKind: cap.meta.doorKind,
        haDomain: cap.meta.haDomain,
        name: cap.name,
        entityId: cap.entityId,
        roomName,
        readOnly: cap.readOnly || src.readOnly,
        needsCode: cap.meta.needsCode,
        entityCategory: cap.meta.entityCategory,
      });
      return {
        id: cap.id,
        deviceId: dev.id,
        kind: cap.kind,
        name: cap.name,
        available: !dev.ambiguous && !dev.missingSince && !dev.goneAt && !cap.ambiguous && !cap.missingSince,
        readOnly: cls.readOnly,
        seenWith: cls.seenWith,
        actedWith: cls.actedWith,
        meta: { ...cap.meta, doorKind: cls.doorKind },
        source: {
          engine: dev.engine,
          sourceId: dev.sourceId,
          externalId: cap.externalId,
          deviceExternalId: cap.deviceExternalId,
          entityId: cap.entityId,
          unregistered: cap.unregistered,
          ambiguous: cap.ambiguous,
          temperatureUnit: src.temperatureUnit,
        },
        state: { available: true, stale: false, lastChanged: null },
      };
    });
    devices.push({
      id: dev.id,
      placement: dev.placement,
      roomId: dev.roomId,
      position: dev.position,
      name: dev.name,
      deviceClass: dev.deviceClass,
      ownerSetClass: dev.ownerSetClass,
      hidden: dev.hidden,
      available: !dev.ambiguous && !dev.missingSince && !dev.goneAt,
      stale: false,
      ambiguous: dev.ambiguous,
      missingSince: dev.missingSince?.toISOString() ?? null,
      gone: dev.goneAt !== null,
      climateLimits: dev.climateLimits,
      source: {
        engine: dev.engine,
        sourceId: dev.sourceId,
        externalId: dev.externalId,
        deviceExternalId: dev.deviceExternalId,
        entityId: dev.entityId,
        unregistered: dev.unregistered,
        ambiguous: dev.ambiguous,
        temperatureUnit: src.temperatureUnit,
      },
      capabilities: caps,
    });
  }
  return { devices, rooms: roomRows.map((r) => ({ id: r.id, name: r.name })) };
}

export async function loadStoredSceneForRoomScreen(
  db: Db | Tx,
  houseId: string,
  sceneId: string,
): Promise<HouseScene | null> {
  const [row] = await db
    .select()
    .from(houseScenes)
    .where(and(eq(houseScenes.id, sceneId), eq(houseScenes.houseId, houseId)));
  return row ? storedScene(row) : null;
}

/** The doors, gates and locks the owner may put on a room screen, by room and name. */
export function doorOptions(world: RoomScreenPickWorld): HouseRoomScreenDoorOption[] {
  const roomNames = new Map(world.rooms.map((r) => [r.id, r.name]));
  return world.devices
    .filter((d) => isRoomScreenDoorDevice(world, d.id))
    .map((d) => ({
      deviceId: d.id,
      name: d.name.slice(0, 120),
      roomName: d.roomId ? (roomNames.get(d.roomId) ?? null) : null,
    }))
    .sort((a, b) => (a.roomName ?? '').localeCompare(b.roomName ?? '') || a.name.localeCompare(b.name))
    .slice(0, 200);
}

/** The stored scenes the owner may put on a room screen: those of lights and everyday blinds only. */
export function sceneOptions(world: RoomScreenPickWorld): HouseRoomScreenSceneOption[] {
  const roomNames = new Map(world.rooms.map((r) => [r.id, r.name]));
  return (world.scenes ?? [])
    .filter((sc) => isSafeWholeHouseScene(sc, world))
    .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.name.localeCompare(b.name))
    .map((sc) => ({
      sceneId: sc.id,
      name: sc.name.slice(0, 120),
      roomName: sc.roomId ? (roomNames.get(sc.roomId) ?? null) : null,
    }))
    .slice(0, 100);
}
