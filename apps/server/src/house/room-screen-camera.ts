/**
 * A room screen's camera, from any engine with stills (Home Assistant, UniFi Protect, the house's own integrations):
 * the cameras the owner may put on a screen, which of a device's cameras the screen shows, the still's signed ref in
 * the screen's state and the still itself.
 *
 * A device can have more than one camera (a doorbell and its package camera). The screen's state and its picture must
 * name the same one, or the picture is refused: both take the first by id (`screenCameraOf`).
 */
import type { HouseRoomScreenCamera, HouseRoomScreenCameraOption, HouseSnapshot } from '@whombat/core';
import type { ScreenHouseImageInput, ScreenHouseImageOutput } from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import {
  houseCapabilities,
  houseDevices,
  type houseRoomScreens,
  houseRooms,
  houseSources,
} from '../db/schema/index';
import { notFound } from '../lib/errors';
import type { Services } from '../services';
import { imageRef, readImageRef } from '../things/images';
import { taggedHouseError } from './room-screen-access';
import { HOUSE_STILL_REF_PATH, readCameraStill } from './stills';

const PICTURE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const PICTURE_BASE64_MAX = 4_500_000;

/**
 * The camera a screen shows of a device's capabilities: the first camera by id. Compared here rather than ordered by
 * the database, whose collation may sort mixed-case ids differently from the snapshot's side.
 */
export function screenCameraOf<C extends { id: string; kind: string }>(caps: readonly C[]): C | undefined {
  let first: C | undefined;
  for (const cap of caps) if (cap.kind === 'camera' && (!first || cap.id < first.id)) first = cap;
  return first;
}

/** A device the owner may put on a screen as its camera, with the camera it shows and that camera's source. */
export async function resolveValidCamera(db: Db | Tx, houseId: string, deviceId: string) {
  const [dev] = await db
    .select()
    .from(houseDevices)
    .where(and(eq(houseDevices.id, deviceId), eq(houseDevices.houseId, houseId)));
  if (!dev || dev.hidden || dev.goneAt !== null) {
    throw taggedHouseError('bad_request', 'camera_invalid', 'That camera is not available in this house.');
  }
  const cap = screenCameraOf(
    await db
      .select()
      .from(houseCapabilities)
      .where(and(eq(houseCapabilities.deviceId, dev.id), eq(houseCapabilities.kind, 'camera'))),
  );
  if (!cap) {
    throw taggedHouseError('bad_request', 'camera_invalid', 'That device does not provide a camera still.');
  }
  const [src] = await db
    .select()
    .from(houseSources)
    .where(and(eq(houseSources.id, dev.sourceId), eq(houseSources.enabled, true)));
  if (!src) {
    throw taggedHouseError('bad_request', 'camera_invalid', 'That camera’s source is not enabled.');
  }
  return { device: dev, capability: cap, source: src };
}

/** The cameras the owner may put on a screen, by name. */
export async function loadCameraOptions(
  db: Db | Tx,
  houseId: string,
): Promise<HouseRoomScreenCameraOption[]> {
  const [devs, caps, srcs, rooms] = await Promise.all([
    db.select().from(houseDevices).where(eq(houseDevices.houseId, houseId)),
    db
      .select()
      .from(houseCapabilities)
      .where(and(eq(houseCapabilities.houseId, houseId), eq(houseCapabilities.kind, 'camera'))),
    db
      .select()
      .from(houseSources)
      .where(and(eq(houseSources.houseId, houseId), eq(houseSources.enabled, true))),
    db.select().from(houseRooms).where(eq(houseRooms.houseId, houseId)),
  ]);

  const enabledSources = new Set(srcs.map((s) => s.id));
  const camDeviceIds = new Set(caps.map((c) => c.deviceId));
  const roomNames = new Map(rooms.map((r) => [r.id, r.name]));

  return devs
    .filter((d) => !d.hidden && !d.goneAt && camDeviceIds.has(d.id) && enabledSources.has(d.sourceId))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((d) => ({
      deviceId: d.id,
      name: d.name,
      roomId: d.roomId,
      roomName: d.roomId ? (roomNames.get(d.roomId) ?? null) : null,
    }));
}

/** The screen's camera in its state: the device, and a ref signed for the camera it shows. */
export async function buildCameraForState(
  services: Services,
  snapshot: HouseSnapshot,
  cameraDeviceId: string | null,
  now: Date,
): Promise<{ camera: HouseRoomScreenCamera | null; cameraSourceId: string | null }> {
  if (!cameraDeviceId) return { camera: null, cameraSourceId: null };
  const dev = snapshot.devices.find((d) => d.id === cameraDeviceId && !d.hidden && !d.gone);
  if (!dev) return { camera: null, cameraSourceId: null };
  const camCap = screenCameraOf(dev.capabilities);
  if (!camCap) return { camera: null, cameraSourceId: null };

  // A ref bound to this camera's capability: the still comes through House's stills path, from any engine.
  const ref = imageRef(
    { services, row: { id: camCap.id }, now },
    { path: HOUSE_STILL_REF_PATH, snapshot: true },
  );
  return {
    camera: {
      deviceId: dev.id,
      name: dev.name,
      imageRef: ref || null,
      available: dev.available && camCap.available,
    },
    cameraSourceId: dev.source.sourceId,
  };
}

/** The still of the screen's own camera, for a ref signed for the camera it shows; every refusal is `not_found`. */
export async function roomScreenStill(
  services: Services,
  row: typeof houseRoomScreens.$inferSelect,
  input: ScreenHouseImageInput,
): Promise<ScreenHouseImageOutput> {
  if (!row.cameraDeviceId || row.cameraDeviceId !== input.deviceId) throw notFound('Picture');
  const camera = await resolveValidCamera(services.db, row.houseId, row.cameraDeviceId).catch(() => null);
  if (!camera || camera.device.ambiguous || camera.device.missingSince !== null) throw notFound('Picture');
  // As House's own pictures: a camera waiting for the owner to place it again, or gone missing, shows nothing.
  if (camera.capability.ambiguous || camera.capability.missingSince !== null) throw notFound('Picture');

  // Only the ref signed for this camera's still, unexpired.
  const payload = readImageRef(services.custody, input.ref, services.clock());
  if (payload?.s !== 'c' || payload.c !== camera.capability.id || payload.p !== HOUSE_STILL_REF_PATH) {
    throw notFound('Picture');
  }

  const still = await readCameraStill(services, {
    houseId: row.houseId,
    cap: camera.capability,
    dev: camera.device,
    src: camera.source,
  }).catch(() => null);
  if (!still || !PICTURE_TYPES.has(still.contentType)) throw notFound('Picture');
  if (still.data.length > PICTURE_BASE64_MAX) throw notFound('Picture');
  return { type: still.contentType as ScreenHouseImageOutput['type'], data: still.data };
}
