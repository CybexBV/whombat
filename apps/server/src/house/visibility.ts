/**
 * Database-backed visibility checks for Whombat House, matching `@whombat/core`'s `projectDevice` and
 * `viewerCanSeeCapability` rules without needing live engine state.
 *
 * Used by member input guards, `house.forYou.set`, `house.permissions.set`, and `validateHouseActionTarget`
 * so everything a member cannot see answers plain `not_found` consistently across reads, For you and actions.
 */
import {
  type CapabilityClassification,
  classifyCapability,
  type HouseCapabilityKind,
  type HouseTileRef,
  type HouseViewer,
  projectSceneById,
  viewerCanPass,
  viewerCanSeeCapability,
} from '@whombat/core';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { houseCapabilities, houseDevices, houseRooms, houseSources } from '../db/schema/index';
import { notFound } from '../lib/errors';
import type { Services } from '../services';
import { loadHouseSnapshot } from './snapshot';

type DeviceRow = typeof houseDevices.$inferSelect;
type CapabilityRow = typeof houseCapabilities.$inferSelect;

function isReadingKind(kind: HouseCapabilityKind): boolean {
  return kind === 'sensor' || kind === 'binary' || kind === 'energy';
}

export interface ClassifiedCapabilityRow {
  cap: CapabilityRow;
  classification: CapabilityClassification;
}

export interface DeviceVisibilityResult {
  visible: boolean;
  device: DeviceRow;
  capabilities: ClassifiedCapabilityRow[];
  visibleCapIds: Set<string>;
  visibleDoorCapIds: Set<string>;
}

/**
 * Evaluates whether `device` and each of its capabilities are visible to `viewer`, matching
 * `packages/core/src/house/project.ts` (`projectDevice`) rule-for-rule.
 */
export function evaluateDeviceVisibility(
  viewer: HouseViewer,
  device: DeviceRow,
  capabilities: readonly ClassifiedCapabilityRow[],
): {
  visible: boolean;
  visibleCapIds: Set<string>;
  visibleDoorCapIds: Set<string>;
} {
  const empty = { visible: false, visibleCapIds: new Set<string>(), visibleDoorCapIds: new Set<string>() };
  if (device.hidden || device.goneAt !== null) return empty;
  if (device.placement === 'unplaced' && viewer.role !== 'owner') return empty;
  if (device.placement === 'technical' && !viewerCanPass(viewer, 'technical')) return empty;
  if (device.ownerSetClass && device.deviceClass === 'owner' && viewer.role !== 'owner') return empty;
  const canSeeDoors = viewerCanPass(viewer, 'doors');
  if (device.ownerSetClass && device.deviceClass === 'door' && !canSeeDoors) return empty;

  const isDoorDevice =
    device.deviceClass === 'door' ||
    capabilities.some((c) => c.classification.doorKind !== null || c.classification.isContact);

  const visibleCaps = capabilities.filter((c) => viewerCanSeeCapability(viewer, c.classification));
  if (visibleCaps.length === 0) return empty;

  // Hide inferred door devices that only have auxiliary readings left for viewers without `doors`.
  if (!canSeeDoors && isDoorDevice) {
    const hasNonReadingControl = visibleCaps.some((c) => !isReadingKind(c.cap.kind));
    if (!hasNonReadingControl) return empty;
  }

  const visibleCapIds = new Set<string>();
  const visibleDoorCapIds = new Set<string>();
  for (const item of visibleCaps) {
    visibleCapIds.add(item.cap.id);
    if (canSeeDoors && device.placement !== 'unplaced' && item.classification.doorKind !== null) {
      visibleDoorCapIds.add(item.cap.id);
    }
  }
  return { visible: true, visibleCapIds, visibleDoorCapIds };
}

/** Loads a device's enabled source, room name and classified capabilities, returning its visibility for `viewer`. */
export async function loadDeviceVisibility(
  db: Db | Tx,
  houseId: string,
  deviceId: string,
  viewer: HouseViewer,
): Promise<DeviceVisibilityResult | null> {
  const [device] = await db
    .select()
    .from(houseDevices)
    .where(and(eq(houseDevices.id, deviceId), eq(houseDevices.houseId, houseId)));
  if (!device || device.hidden || device.goneAt !== null) return null;

  const [src] = await db
    .select({ enabled: houseSources.enabled, readOnly: houseSources.readOnly })
    .from(houseSources)
    .where(eq(houseSources.id, device.sourceId));
  if (!src?.enabled) return null;

  const roomName = device.roomId
    ? ((
        await db.select({ name: houseRooms.name }).from(houseRooms).where(eq(houseRooms.id, device.roomId))
      )[0]?.name ?? null)
    : null;

  const rawCaps = await db
    .select()
    .from(houseCapabilities)
    .where(and(eq(houseCapabilities.houseId, houseId), eq(houseCapabilities.deviceId, device.id)));

  const capabilities: ClassifiedCapabilityRow[] = rawCaps.map((cap) => ({
    cap,
    classification: classifyCapability({
      kind: cap.kind,
      engine: device.engine,
      placement: device.placement,
      deviceClass: device.deviceClass,
      ownerSetClass: device.ownerSetClass,
      entityDeviceClass: cap.meta.deviceClass,
      doorKind: cap.meta.doorKind,
      haDomain: cap.meta.haDomain,
      name: cap.name,
      entityId: cap.entityId,
      roomName,
      readOnly: cap.readOnly || src.readOnly,
      needsCode: cap.meta.needsCode,
      entityCategory: cap.meta.entityCategory,
    }),
  }));

  const evalRes = evaluateDeviceVisibility(viewer, device, capabilities);
  return {
    visible: evalRes.visible,
    device,
    capabilities,
    visibleCapIds: evalRes.visibleCapIds,
    visibleDoorCapIds: evalRes.visibleDoorCapIds,
  };
}

/**
 * Which scenes a member may pin to For you: those their scene list shows them, the ones they may run. The house is
 * only read when the tiles pin a scene.
 */
export async function memberPinnableScenes(
  services: Services,
  burrowId: string,
  viewer: HouseViewer,
  tiles: readonly HouseTileRef[],
): Promise<(sceneId: string) => boolean> {
  if (!tiles.some((t) => t.kind === 'scene')) return () => false;
  const snapshot = await loadHouseSnapshot(services, burrowId);
  return (sceneId) => snapshot !== null && projectSceneById(snapshot, sceneId, viewer) !== null;
}

/**
 * Verifies every tile ref a member tries to save in `house.forYou.set` is visible to them; anything
 * missing or hidden by their permissions answers `not_found`.
 */
export async function assertTilesVisibleToViewer(
  db: Db | Tx,
  houseId: string,
  viewer: HouseViewer,
  tiles: readonly HouseTileRef[],
  /** Whether the member may run a scene, as their scene list decides; without it no scene can be pinned. */
  sceneVisible: (sceneId: string) => boolean = () => false,
): Promise<void> {
  if (tiles.length === 0) return;

  const roomIds = [...new Set(tiles.filter((t) => t.kind === 'room').map((t) => t.roomId))];
  const existingRooms = new Set<string>();
  if (roomIds.length > 0) {
    const rows = await db
      .select({ id: houseRooms.id })
      .from(houseRooms)
      .where(and(eq(houseRooms.houseId, houseId), inArray(houseRooms.id, roomIds)));
    for (const r of rows) existingRooms.add(r.id);
  }

  const deviceCache = new Map<string, DeviceVisibilityResult | null>();
  const getDevice = async (deviceId: string) => {
    if (deviceCache.has(deviceId)) return deviceCache.get(deviceId) ?? null;
    const loaded = await loadDeviceVisibility(db, houseId, deviceId, viewer);
    deviceCache.set(deviceId, loaded);
    return loaded;
  };

  for (const tile of tiles) {
    if (tile.kind === 'room') {
      if (!existingRooms.has(tile.roomId)) throw notFound('Room');
    } else if (tile.kind === 'device') {
      const loaded = await getDevice(tile.deviceId);
      if (!loaded?.visible) throw notFound('Device');
    } else if (tile.kind === 'door') {
      if (!viewerCanPass(viewer, 'doors')) throw notFound('Device');
      const loaded = await getDevice(tile.deviceId);
      if (!loaded?.visible || !loaded.visibleDoorCapIds.has(tile.capabilityId)) {
        throw notFound('Device');
      }
    } else if (tile.kind === 'technical') {
      if (!viewerCanPass(viewer, 'technical')) throw notFound('House');
    } else if (tile.kind === 'scene') {
      if (!sceneVisible(tile.sceneId)) throw notFound('Scene');
    }
  }
}

/**
 * Verifies tile refs the owner chooses as a member's starting `defaultForYou` belong to this house.
 * Does not require the member to currently hold the permission (hidden until granted, as projection does).
 */
export async function assertOwnerDefaultTilesExist(
  db: Db | Tx,
  houseId: string,
  tiles: readonly HouseTileRef[],
): Promise<void> {
  if (tiles.length === 0) return;

  const roomIds = [...new Set(tiles.filter((t) => t.kind === 'room').map((t) => t.roomId))];
  if (roomIds.length > 0) {
    const rows = await db
      .select({ id: houseRooms.id })
      .from(houseRooms)
      .where(and(eq(houseRooms.houseId, houseId), inArray(houseRooms.id, roomIds)));
    const found = new Set(rows.map((r) => r.id));
    for (const id of roomIds) {
      if (!found.has(id)) throw notFound('Room');
    }
  }

  const deviceIds = [
    ...new Set(tiles.filter((t) => t.kind === 'device' || t.kind === 'door').map((t) => t.deviceId)),
  ];
  const foundDevices = new Set<string>();
  if (deviceIds.length > 0) {
    const rows = await db
      .select({ id: houseDevices.id })
      .from(houseDevices)
      .where(
        and(
          eq(houseDevices.houseId, houseId),
          inArray(houseDevices.id, deviceIds),
          isNull(houseDevices.goneAt),
        ),
      );
    for (const r of rows) foundDevices.add(r.id);
    for (const id of deviceIds) {
      if (!foundDevices.has(id)) throw notFound('Device');
    }
  }

  const doorTiles = tiles.filter((t) => t.kind === 'door');
  if (doorTiles.length > 0) {
    const capIds = [...new Set(doorTiles.map((t) => t.capabilityId))];
    const rows = await db
      .select({ id: houseCapabilities.id, deviceId: houseCapabilities.deviceId })
      .from(houseCapabilities)
      .where(and(eq(houseCapabilities.houseId, houseId), inArray(houseCapabilities.id, capIds)));
    const capToDevice = new Map(rows.map((r) => [r.id, r.deviceId]));
    for (const t of doorTiles) {
      if (capToDevice.get(t.capabilityId) !== t.deviceId) throw notFound('Capability');
    }
  }
}
