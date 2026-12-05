/**
 * Camera stills for Whombat House (`house.image`, a room screen's camera, House's own desk widgets):
 * - enforces `cameras` permission, capability/device visibility, and `HOUSE_PRESENCE_ALERTS_MINOR` BEFORE
 *   touching any cache or engine;
 * - reads a still from the capability's own engine (Home Assistant `camera_proxy`, UniFi Protect snapshot,
 *   or a native integration's `still`);
 * - validates image magic bytes, caps raw size, downscales oversized JPEGs/PNGs off the event loop via
 *   `servedPicture`, and caches briefly (5 s TTL, 16 MiB LRU, single-flight deduplication).
 */
import {
  classifyCapability,
  HOUSE_IMAGE_DEFAULT_SIDE,
  type HouseCameraImage,
  type HouseViewer,
  viewerCanPass,
  viewerCanSeeCapability,
} from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import type { BurrowAccess } from '../auth/request';
import { houseCapabilities, houseDevices, houseRooms, houseSources, houses } from '../db/schema/index';
import { ApiError, notFound } from '../lib/errors';
import type { Services } from '../services';
import { type Picture, PictureCache, servedPicture } from '../things/images';
import { houseViewerFor, protocolKnowsHousePresenceAlerts } from './access';
import { houseServiceFor } from './service';

export const HOUSE_STILL_TTL_MS = 5_000;
export const HOUSE_STILL_FAIL_TTL_MS = 3_000;
export const HOUSE_STILL_CACHE_BYTES = 16 * 1024 * 1024;
/**
 * The path a signed picture ref names for a House camera's still (`imageRef` with the camera capability's id in place
 * of a connection's): read through the camera's own engine, whatever it is.
 */
export const HOUSE_STILL_REF_PATH = '/house-still';

interface StillCacheState {
  cache: PictureCache;
  takenAtByKey: Map<string, string>;
}

const stillCaches = new WeakMap<Services, StillCacheState>();

function stillCacheFor(services: Services): StillCacheState {
  let state = stillCaches.get(services);
  if (!state) {
    state = {
      cache: new PictureCache(HOUSE_STILL_CACHE_BYTES),
      takenAtByKey: new Map(),
    };
    stillCaches.set(services, state);
  }
  return state;
}

/** Clears cached camera stills for a `Services` instance (e.g. on close or in tests). */
export function clearHouseStillCache(services: Services): void {
  stillCaches.delete(services);
}

/**
 * Reads a sized, briefly cached still for one camera capability.
 * Refuses with `not_found` for viewers without `cameras`, hidden/gone devices, unplaced/Technical devices
 * the viewer may not see, or non-camera capabilities (never revealing existence).
 */
export async function readHouseCameraImage(
  services: Services,
  access: BurrowAccess,
  capabilityId: string,
  opts: {
    size?: number;
    protocolMinor?: number;
    viewer?: HouseViewer;
  } = {},
): Promise<HouseCameraImage> {
  if (!protocolKnowsHousePresenceAlerts(opts.protocolMinor)) throw notFound('Camera');
  const viewer = opts.viewer ?? (await houseViewerFor(services.db, access, opts.protocolMinor));
  if (!viewer) throw notFound('Camera');
  return houseCameraImageFor(services, access.burrow.id, viewer, capabilityId, opts.size);
}

/**
 * The still of one camera capability for `viewer` (a person's House rights), from any engine: `not_found` for
 * whatever that person may not see, the same way `readHouseCameraImage` refuses.
 */
export async function houseCameraImageFor(
  services: Services,
  burrowId: string,
  viewer: HouseViewer,
  capabilityId: string,
  size?: number,
): Promise<HouseCameraImage> {
  if (!viewerCanPass(viewer, 'cameras')) throw notFound('Camera');

  const [house] = await services.db
    .select({ id: houses.id })
    .from(houses)
    .where(eq(houses.burrowId, burrowId));
  if (!house) throw notFound('Camera');

  const [cap] = await services.db
    .select()
    .from(houseCapabilities)
    .where(and(eq(houseCapabilities.id, capabilityId), eq(houseCapabilities.houseId, house.id)));
  if (cap?.kind !== 'camera' || cap.ambiguous || cap.missingSince !== null) {
    throw notFound('Camera');
  }

  const [dev] = await services.db
    .select()
    .from(houseDevices)
    .where(and(eq(houseDevices.id, cap.deviceId), eq(houseDevices.houseId, house.id)));
  if (!dev || dev.hidden || dev.goneAt !== null || dev.ambiguous || dev.missingSince !== null) {
    throw notFound('Camera');
  }
  if (dev.placement === 'unplaced' && viewer.role !== 'owner') throw notFound('Camera');
  if (dev.placement === 'technical' && !viewerCanPass(viewer, 'technical')) throw notFound('Camera');
  if (dev.ownerSetClass && dev.deviceClass === 'owner' && viewer.role !== 'owner') {
    throw notFound('Camera');
  }
  if (dev.ownerSetClass && dev.deviceClass === 'door' && !viewerCanPass(viewer, 'doors')) {
    throw notFound('Camera');
  }

  const [src] = await services.db
    .select()
    .from(houseSources)
    .where(and(eq(houseSources.id, cap.sourceId), eq(houseSources.enabled, true)));
  if (!src) throw notFound('Camera');

  const roomName = dev.roomId
    ? ((
        await services.db
          .select({ name: houseRooms.name })
          .from(houseRooms)
          .where(eq(houseRooms.id, dev.roomId))
      )[0]?.name ?? null)
    : null;

  const classification = classifyCapability({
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
  if (!viewerCanSeeCapability(viewer, classification)) throw notFound('Camera');

  return readCameraStill(services, { houseId: house.id, cap, dev, src }, size);
}

/**
 * A camera capability's still from its own engine, sized and briefly cached, for a caller that checked first who may
 * see it (a person's House permissions, or the camera the owner put on a room screen). `not_found` when the engine
 * has no stills; `unavailable` when it didn't give one now.
 */
export async function readCameraStill(
  services: Services,
  rows: {
    houseId: string;
    cap: typeof houseCapabilities.$inferSelect;
    dev: typeof houseDevices.$inferSelect;
    src: typeof houseSources.$inferSelect;
  },
  size?: number,
): Promise<HouseCameraImage> {
  const { cap, dev, src } = rows;
  const svc = houseServiceFor(services);
  const engine = svc.engineFor(src.engine);
  if (!engine?.still) throw notFound('Camera');

  const large = (size ?? HOUSE_IMAGE_DEFAULT_SIDE) > HOUSE_IMAGE_DEFAULT_SIDE;
  const cacheKey = `${rows.houseId}|${cap.id}|${large ? 'l' : 's'}`;
  const state = stillCacheFor(services);

  const picture: Picture | null = await state.cache.through(
    cacheKey,
    () => services.clock().getTime(),
    async () => {
      const raw = await engine.still?.(src.id, {
        connectionId: src.connectionId,
        externalId: cap.externalId,
        deviceExternalId: cap.deviceExternalId ?? dev.externalId,
        entityId: cap.entityId,
      });
      if (!raw || raw.bytes.byteLength === 0) return null;
      const buf = Buffer.isBuffer(raw.bytes) ? raw.bytes : Buffer.from(raw.bytes);
      const served = await servedPicture(services, buf, true, large);
      if (served) {
        state.takenAtByKey.set(cacheKey, services.clock().toISOString());
      }
      return served;
    },
    (pic) => (pic ? HOUSE_STILL_TTL_MS : HOUSE_STILL_FAIL_TTL_MS),
  );

  if (!picture) {
    throw new ApiError('unavailable', 'Couldn’t read a picture from this camera right now.', {
      details: { code: 'not_answering' },
    });
  }

  const takenAt = state.takenAtByKey.get(cacheKey) ?? services.clock().toISOString();
  return {
    capabilityId: cap.id,
    deviceId: dev.id,
    contentType: picture.contentType,
    data: picture.bytes.toString('base64'),
    etag: picture.etag,
    takenAt,
  };
}
