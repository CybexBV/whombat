/**
 * Whombat House room screens:
 * - Owner management (`house.roomScreens.list`, `.add`, `.update`, `.remove`): enrolls a tablet showing the
 *   six-letter display code as a `display` endpoint with a dedicated `system: 'room_screen'` signing
 *   principal bound to one room, allows renaming, moving rooms, picking/clearing an optional camera still,
 *   and revokes both endpoint key and principal immediately on removal.
 * - Room-screen operations (`screen.house.state`, `screen.house.act`, `screen.house.image`): always showing
 *   (ignores the box screen's locked view and cannot unlock it), strictly limited to its own room's lights,
 *   everyday non-door blinds, safe inspectable scenes, outside weather, and optional owner-picked camera.
 */
import {
  classifyCapability,
  DESK_WORDS,
  type DeskScreenSize,
  fillDeskWords,
  HOUSE_ROOM_SCREENS_MAX,
  type HouseActionErrorCode,
  type HouseActionOutcome,
  type HouseCapability,
  type HouseDevice,
  type HouseRoomScreen,
  HouseRoomScreenAction,
  type HouseRoomScreenActResult,
  type HouseRoomScreenCamera,
  type HouseRoomScreenCameraOption,
  type HouseRoomScreenState,
  type HouseScene,
  type HouseSnapshot,
  isRoomScreenActableCapability,
  isRoomScreenActionAllowed,
  isSafeRoomScreenScene,
  newId,
  projectRoomScreenState,
} from '@whombat/core';
import {
  HouseCapabilityId,
  HouseDeviceId,
  HouseRoomId,
  HouseRoomScreenId,
  HouseSceneId,
} from '@whombat/core/ids';
import {
  HOUSE_ROOM_SCREENS_MINOR,
  type HouseRoomScreensAddInput,
  type HouseRoomScreensListOutput,
  type HouseRoomScreensRemoveInput,
  type HouseRoomScreensUpdateInput,
  type ScreenHouseActInput,
  type ScreenHouseImageInput,
  type ScreenHouseImageOutput,
  type ScreenHouseStateInput,
} from '@whombat/protocol/session';
import { and, asc, count, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { smartHomePrincipal } from '../automations/home-triggers';
import { currentCommandScope, externalEffect } from '../commit/scope';
import { defineCommand } from '../commit/types';
import { callTarget } from '../connections/call-target';
import type { Db, Tx } from '../db/client';
import {
  applianceEndpoints,
  catalogConnections,
  houseActions,
  houseCapabilities,
  houseDevices,
  houseRoomScreens,
  houseRooms,
  houseScenes,
  houseSources,
  houses,
  principals,
  screens,
} from '../db/schema/index';
import { dbWrite } from '../db/writes';
import { screenError } from '../desk/screen-sessions';
import { insertSystemPrincipal } from '../domain/members';
import { ownerOnlyError } from '../domain/people-on-whombat';
import { thePerson } from '../domain/the-person';
import { ApiError, forbidden, notFound } from '../lib/errors';
import type { SessionOpContext } from '../managed/dispatcher';
import { screenDeviceLine } from '../managed/display';
import {
  announceRevocation,
  isRoomScreenSession,
  isScreenEndpoint,
  type Revocation,
  requireEnrolled,
  revokeEndpointIn,
  SCREEN_ENROLLED_VIA,
} from '../managed/trust';
import { loadPrincipalRow } from '../read/principals';
import type { Services } from '../services';
import { imageRef, pictureFor, readImageRef } from '../things/images';
import { assertHaWritable, houseActionErrorCodeOf, planHouseHaCall } from '../things/kinds/home/ha-plan';
import { snapshotForProtocol } from './access';
import { houseSettleAction } from './commands-actions';
import { houseServiceFor } from './service';
import { loadHouseSnapshot } from './snapshot';

/** A room screen counts as online while it fetched state or connected recently. */
const ONLINE_MS = 2 * 60_000;
/** Throttle `lastSeenAt` / `size` bookkeeping writes on `screen.house.state`. */
const SEEN_THROTTLE_MS = 30_000;
const PICTURE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const PICTURE_BASE64_MAX = 4_500_000;

const lastSeenWrites = new Map<string, { at: number; sizeKey: string }>();
let makeRoomScreenId: () => string = () => newId('houseRoomScreen');

/** Test hook to supply deterministic room-screen ids (for example ids containing `_` and `-`). */
export function setRoomScreenIdGeneratorForTest(fn: (() => string) | null): void {
  makeRoomScreenId = fn ?? (() => newId('houseRoomScreen'));
}

function taggedHouseError(
  httpCode: 'bad_request' | 'conflict' | 'forbidden',
  code: string,
  message: string,
): ApiError {
  return new ApiError(httpCode, message, { details: { code } });
}

export interface RoomScreenSubscriptionInfo {
  id: string;
  houseId: string;
  burrowId: string;
  roomId: string | null;
  endpointId: string;
  principalId: string;
  cameraSourceId: string | null;
}

/** Loads active room-screen binding for `endpointId` (null if missing or principal/endpoint revoked). */
export async function loadRoomScreenByEndpoint(
  db: Db | Tx,
  endpointId: string,
): Promise<RoomScreenSubscriptionInfo | null> {
  const [row] = await db
    .select({
      id: houseRoomScreens.id,
      houseId: houseRoomScreens.houseId,
      burrowId: houseRoomScreens.burrowId,
      roomId: houseRoomScreens.roomId,
      endpointId: houseRoomScreens.endpointId,
      principalId: houseRoomScreens.principalId,
      cameraDeviceId: houseRoomScreens.cameraDeviceId,
      principalRevokedAt: principals.revokedAt,
      endpointRevokedAt: applianceEndpoints.revokedAt,
    })
    .from(houseRoomScreens)
    .innerJoin(principals, eq(principals.id, houseRoomScreens.principalId))
    .innerJoin(applianceEndpoints, eq(applianceEndpoints.id, houseRoomScreens.endpointId))
    .where(eq(houseRoomScreens.endpointId, endpointId));

  if (!row || row.principalRevokedAt || row.endpointRevokedAt) return null;

  let cameraSourceId: string | null = null;
  if (row.cameraDeviceId) {
    const [camDev] = await db
      .select({ sourceId: houseDevices.sourceId, hidden: houseDevices.hidden, goneAt: houseDevices.goneAt })
      .from(houseDevices)
      .where(eq(houseDevices.id, row.cameraDeviceId));
    if (camDev && !camDev.hidden && !camDev.goneAt) cameraSourceId = camDev.sourceId;
  }

  return {
    id: row.id,
    houseId: row.houseId,
    burrowId: row.burrowId,
    roomId: row.roomId,
    endpointId: row.endpointId,
    principalId: row.principalId,
    cameraSourceId,
  };
}

/** Resolves the single House owned by `accountId` (throws `owner_only` for members, `not_found` when absent). */
async function resolveOwnerHouse(db: Db | Tx, accountId: string) {
  const rows = await db
    .select({ house: houses, principal: principals })
    .from(houses)
    .innerJoin(principals, eq(principals.burrowId, houses.burrowId))
    .where(and(eq(principals.accountId, accountId), eq(principals.kind, 'person')));

  if (rows.length === 0) throw notFound('House');
  for (const r of rows) {
    const owner = await thePerson(db, r.house.burrowId);
    if (owner && owner.id === r.principal.id) {
      return { house: r.house, owner: r.principal };
    }
  }
  throw ownerOnlyError('House is for the owner of this Whombat only.');
}

async function resolveValidCamera(db: Db | Tx, houseId: string, deviceId: string) {
  const [dev] = await db
    .select()
    .from(houseDevices)
    .where(and(eq(houseDevices.id, deviceId), eq(houseDevices.houseId, houseId)));
  if (!dev || dev.hidden || dev.goneAt !== null) {
    throw taggedHouseError('bad_request', 'camera_invalid', 'That camera is not available in this house.');
  }
  const caps = await db
    .select()
    .from(houseCapabilities)
    .where(and(eq(houseCapabilities.deviceId, dev.id), eq(houseCapabilities.kind, 'camera')));
  const cap = caps.find((c) => Boolean(c.entityId));
  if (!cap?.entityId) {
    throw taggedHouseError('bad_request', 'camera_invalid', 'That device does not provide a camera still.');
  }
  const [src] = await db
    .select()
    .from(houseSources)
    .where(and(eq(houseSources.id, dev.sourceId), eq(houseSources.enabled, true)));
  if (src?.engine !== 'homeassistant' || !src.connectionId) {
    throw taggedHouseError('bad_request', 'camera_invalid', 'That camera’s source is not enabled.');
  }
  return {
    device: dev,
    capability: cap,
    source: src,
    connectionId: src.connectionId,
    path: `/api/camera_proxy/${cap.entityId}`,
  };
}

async function loadCameraOptions(db: Db | Tx, houseId: string): Promise<HouseRoomScreenCameraOption[]> {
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

  const enabledHaSources = new Set(
    srcs.filter((s) => s.engine === 'homeassistant' && Boolean(s.connectionId)).map((s) => s.id),
  );
  const camDeviceIds = new Set(caps.filter((c) => Boolean(c.entityId)).map((c) => c.deviceId));
  const roomNames = new Map(rooms.map((r) => [r.id, r.name]));

  return devs
    .filter((d) => !d.hidden && !d.goneAt && camDeviceIds.has(d.id) && enabledHaSources.has(d.sourceId))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((d) => ({
      deviceId: d.id,
      name: d.name,
      roomId: d.roomId,
      roomName: d.roomId ? (roomNames.get(d.roomId) ?? null) : null,
    }));
}

async function toRoomScreenSummary(
  db: Db | Tx,
  row: typeof houseRoomScreens.$inferSelect,
  now: Date,
): Promise<HouseRoomScreen> {
  const [room] = row.roomId
    ? await db.select({ name: houseRooms.name }).from(houseRooms).where(eq(houseRooms.id, row.roomId))
    : [undefined];
  const [cam] = row.cameraDeviceId
    ? await db
        .select({ name: houseDevices.name, hidden: houseDevices.hidden, goneAt: houseDevices.goneAt })
        .from(houseDevices)
        .where(eq(houseDevices.id, row.cameraDeviceId))
    : [undefined];
  const activeCam = cam && !cam.hidden && !cam.goneAt;
  return {
    id: row.id,
    houseId: row.houseId,
    roomId: row.roomId,
    roomName: room?.name ?? null,
    name: row.name,
    device: row.device,
    cameraDeviceId: activeCam ? row.cameraDeviceId : null,
    cameraName: activeCam ? cam.name : null,
    size: row.size,
    online: Boolean(row.lastSeenAt && now.getTime() - row.lastSeenAt.getTime() < ONLINE_MS),
    lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Revokes a room-screen endpoint and its dedicated principal atomically (outside owner commands, e.g. orphan cleanup). */
async function revokeRoomScreenEndpoint(
  services: Services,
  endpointId: string,
  byEndpointId: string | null = null,
): Promise<boolean> {
  const now = services.clock();
  const result = await services.pipeline.transactAccount(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('whombat/endpoints'))`);
    const [row] = await tx
      .select()
      .from(applianceEndpoints)
      .where(eq(applianceEndpoints.id, endpointId))
      .for('update');
    if (!row || !isScreenEndpoint(row)) return null;
    const [deskScreen] = await tx
      .select({ id: screens.id })
      .from(screens)
      .where(eq(screens.endpointId, row.id))
      .limit(1);
    if (deskScreen) return null;
    if (row.revokedAt) {
      const [rs] = await tx
        .select({ id: houseRoomScreens.id, principalId: houseRoomScreens.principalId })
        .from(houseRoomScreens)
        .where(eq(houseRoomScreens.endpointId, row.id));
      if (rs) {
        await tx
          .update(principals)
          .set({ revokedAt: now })
          .where(and(eq(principals.id, rs.principalId), isNull(principals.revokedAt)));
        await tx.delete(houseRoomScreens).where(eq(houseRoomScreens.id, rs.id));
      }
      return null;
    }
    return revokeEndpointIn(tx, services, {
      row,
      by: { accountId: row.accountId, endpointId: byEndpointId },
      now,
    });
  });
  if (!result) return false;
  announceRevocation(services, result);
  return true;
}

/** Loads the caller's own room-screen row; revokes an orphaned key if its screen/principal disappeared. */
async function ownRoomScreen(c: SessionOpContext): Promise<typeof houseRoomScreens.$inferSelect> {
  const endpoint = c.principal.endpoint;
  if (!endpoint || !isRoomScreenSession(c.principal)) {
    throw forbidden('Only a room screen asks for this.');
  }
  const [row] = await c.services.db
    .select()
    .from(houseRoomScreens)
    .where(eq(houseRoomScreens.endpointId, endpoint.id));
  if (row) {
    const [principal] = await c.services.db
      .select({ revokedAt: principals.revokedAt })
      .from(principals)
      .where(eq(principals.id, row.principalId));
    if (principal && !principal.revokedAt) return row;
  }
  await revokeRoomScreenEndpoint(c.services, endpoint.id);
  throw forbidden('This room screen was removed.');
}

function recordRoomScreenSeen(
  services: Services,
  screenId: string,
  size: DeskScreenSize | undefined,
  now: Date,
): void {
  const sizeKey = size ? `${size.width}x${size.height}` : '';
  const prev = lastSeenWrites.get(screenId);
  if (prev && now.getTime() - prev.at < SEEN_THROTTLE_MS && (!size || prev.sizeKey === sizeKey)) return;
  if (lastSeenWrites.size > 256) lastSeenWrites.clear();
  lastSeenWrites.set(screenId, { at: now.getTime(), sizeKey: sizeKey || prev?.sizeKey || '' });
  void dbWrite(services.db, (w) =>
    w
      .update(houseRoomScreens)
      .set({ lastSeenAt: now, ...(size ? { size } : {}) })
      .where(eq(houseRoomScreens.id, screenId)),
  ).catch((err) => {
    services.log.warn({ screenId, err: String(err) }, 'house room screen last_seen write failed');
  });
}

/* Commands (commit pipeline) ------------------------------------------------------------------------------------- */

export const houseRoomScreenUpdate = defineCommand({
  name: 'house.room_screen.update',
  schema: z.object({
    screenId: HouseRoomScreenId,
    name: z.string().trim().min(1).max(40).optional(),
    roomId: HouseRoomId.optional(),
    cameraDeviceId: HouseDeviceId.nullable().optional(),
  }),
  async apply(tx, ctx, input): Promise<HouseRoomScreen> {
    const owner = await thePerson(tx, ctx.burrow.id);
    if (!owner || owner.id !== ctx.actor.id) {
      throw ownerOnlyError('House is for the owner of this Whombat only.');
    }
    const [house] = await tx.select().from(houses).where(eq(houses.burrowId, ctx.burrow.id));
    if (!house) throw notFound('House');

    const [existing] = await tx
      .select()
      .from(houseRoomScreens)
      .where(and(eq(houseRoomScreens.id, input.screenId), eq(houseRoomScreens.houseId, house.id)));
    if (!existing) throw notFound('Room screen');

    let nextRoomId = existing.roomId;
    if (input.roomId !== undefined) {
      const [room] = await tx
        .select({ id: houseRooms.id })
        .from(houseRooms)
        .where(and(eq(houseRooms.id, input.roomId), eq(houseRooms.houseId, house.id)));
      if (!room) throw notFound('Room');
      nextRoomId = room.id;
    }

    let nextCameraId = existing.cameraDeviceId;
    if (input.cameraDeviceId !== undefined) {
      if (input.cameraDeviceId === null) {
        nextCameraId = null;
      } else {
        await resolveValidCamera(tx, house.id, input.cameraDeviceId);
        nextCameraId = input.cameraDeviceId;
      }
    }

    const nextName = input.name ?? existing.name;
    const [updated] = await tx
      .update(houseRoomScreens)
      .set({
        name: nextName,
        roomId: nextRoomId,
        cameraDeviceId: nextCameraId,
        updatedAt: ctx.now,
      })
      .where(eq(houseRoomScreens.id, existing.id))
      .returning();

    if (nextName !== existing.name) {
      await tx
        .update(principals)
        .set({ name: nextName, shortName: nextName })
        .where(eq(principals.id, existing.principalId));
    }

    const nextRevision = house.revision + 1;
    await tx
      .update(houses)
      .set({ revision: nextRevision, updatedAt: ctx.now })
      .where(eq(houses.id, house.id));

    await ctx.emit({
      type: 'house.room_screen_updated',
      kind: 'System',
      text: null,
      where: 'House',
      payload: {
        screenId: existing.id,
        roomId: nextRoomId,
        cameraDeviceId: nextCameraId,
      },
    });

    const services = ctx.services;
    const burrowId = ctx.burrow.id;
    const houseId = house.id;
    ctx.after(async () => {
      houseServiceFor(services).emitReset(burrowId, nextRevision, houseId);
    });

    return toRoomScreenSummary(tx, updated ?? existing, ctx.now);
  },
});

export const houseRoomScreenRemove = defineCommand({
  name: 'house.room_screen.remove',
  schema: z.object({
    screenId: HouseRoomScreenId,
    byEndpointId: z.string().min(1).max(64).nullable().optional(),
  }),
  async apply(tx, ctx, input) {
    const owner = await thePerson(tx, ctx.burrow.id);
    if (!owner || owner.id !== ctx.actor.id) {
      throw ownerOnlyError('House is for the owner of this Whombat only.');
    }
    const [house] = await tx.select().from(houses).where(eq(houses.burrowId, ctx.burrow.id));
    if (!house) throw notFound('House');

    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('whombat/endpoints'))`);
    const [existing] = await tx
      .select()
      .from(houseRoomScreens)
      .where(and(eq(houseRoomScreens.id, input.screenId), eq(houseRoomScreens.houseId, house.id)));
    if (!existing) throw notFound('Room screen');

    // Revoke dedicated screen principal immediately so no further signing/commits can happen.
    await tx
      .update(principals)
      .set({ revokedAt: ctx.now })
      .where(and(eq(principals.id, existing.principalId), isNull(principals.revokedAt)));

    const [ep] = await tx
      .select()
      .from(applianceEndpoints)
      .where(eq(applianceEndpoints.id, existing.endpointId))
      .for('update');

    let revocation: Revocation | null = null;
    if (ep && !ep.revokedAt) {
      revocation = await revokeEndpointIn(tx, ctx.services, {
        row: ep,
        by: { accountId: ep.accountId, endpointId: input.byEndpointId ?? null },
        now: ctx.now,
      });
    } else {
      await tx.delete(houseRoomScreens).where(eq(houseRoomScreens.id, existing.id));
    }

    await ctx.emit({
      type: 'house.room_screen_removed',
      kind: 'System',
      text: `Removed room screen “${existing.name}”`,
      where: 'House',
      payload: {
        screenId: existing.id,
        endpointId: existing.endpointId,
        principalId: existing.principalId,
      },
    });

    const services = ctx.services;
    ctx.after(async () => {
      if (revocation) announceRevocation(services, revocation);
    });

    return { ok: true as const };
  },
});

interface ValidatedRoomScreenStep {
  house: typeof houses.$inferSelect;
  dev: typeof houseDevices.$inferSelect;
  cap: typeof houseCapabilities.$inferSelect;
  src: typeof houseSources.$inferSelect;
  action: z.output<typeof HouseRoomScreenAction>;
  boundCallTarget: string | null;
  capabilityUnit: 'C' | 'F';
}

/**
 * Validates one room-screen step against fresh DB rows: must be a non-hidden, non-gone device in the room
 * screen's assigned room, an actable light or everyday non-door blind, and an allowed room-screen action.
 */
async function validateRoomScreenStep(
  db: Db | Tx,
  services: Services,
  params: {
    house: typeof houses.$inferSelect;
    roomId: string;
    roomName: string | null;
    deviceId: string;
    capabilityId: string;
    action: z.output<typeof HouseRoomScreenAction>;
    checkLiveHa: boolean;
  },
): Promise<ValidatedRoomScreenStep> {
  const [dev] = await db
    .select()
    .from(houseDevices)
    .where(and(eq(houseDevices.id, params.deviceId), eq(houseDevices.houseId, params.house.id)));
  if (!dev || dev.hidden || dev.goneAt !== null) {
    throw taggedHouseError('forbidden', 'not_allowed', 'This room screen may not act on that device.');
  }
  if (dev.placement !== 'room' || dev.roomId !== params.roomId) {
    throw taggedHouseError('forbidden', 'not_allowed', 'This room screen may only act in its own room.');
  }
  if (dev.ambiguous || dev.missingSince !== null) {
    throw taggedHouseError('conflict', 'unavailable', `${dev.name} is currently unavailable.`);
  }

  const [cap] = await db
    .select()
    .from(houseCapabilities)
    .where(and(eq(houseCapabilities.id, params.capabilityId), eq(houseCapabilities.deviceId, dev.id)));
  if (!cap) throw notFound('Capability');
  if (cap.ambiguous || cap.missingSince !== null) {
    throw taggedHouseError('conflict', 'unavailable', `${cap.name} is currently unavailable.`);
  }

  const [src] = await db.select().from(houseSources).where(eq(houseSources.id, dev.sourceId));
  if (!src?.enabled) {
    throw taggedHouseError('conflict', 'source_changed', 'This device’s source is not enabled.');
  }
  if (src.readOnly) {
    throw taggedHouseError('forbidden', 'read_only', 'This device is read only through House.');
  }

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
    roomName: params.roomName,
    readOnly: cap.readOnly || src.readOnly,
    needsCode: cap.meta.needsCode,
    entityCategory: cap.meta.entityCategory,
  });

  const capForCheck: Pick<HouseCapability, 'kind' | 'seenWith' | 'actedWith' | 'readOnly' | 'meta'> = {
    kind: cap.kind,
    seenWith: classification.seenWith,
    actedWith: classification.actedWith,
    readOnly: classification.readOnly,
    meta: {
      ...cap.meta,
      doorKind: classification.doorKind,
    },
  };
  const devForCheck: Pick<HouseDevice, 'placement' | 'hidden' | 'gone' | 'deviceClass' | 'ownerSetClass'> = {
    placement: dev.placement,
    hidden: dev.hidden,
    gone: dev.goneAt !== null,
    deviceClass: dev.deviceClass,
    ownerSetClass: dev.ownerSetClass,
  };
  if (
    !isRoomScreenActableCapability(devForCheck, capForCheck) ||
    !isRoomScreenActionAllowed(capForCheck, params.action)
  ) {
    throw taggedHouseError(
      'forbidden',
      'not_allowed',
      'A room screen can only control lights and blinds in its room.',
    );
  }

  const svc = houseServiceFor(services);
  const health = svc.sourceHealthFor(src.id, src.engine);
  if (health && !health.answering) {
    throw taggedHouseError('conflict', 'not_answering', `${src.name} is not answering just now.`);
  }

  let boundCallTarget: string | null = null;
  if (src.engine === 'homeassistant') {
    if (!src.connectionId || !cap.entityId) {
      throw taggedHouseError('conflict', 'no_entity', 'This device has no Home Assistant entity.');
    }
    const [conn] = await db
      .select()
      .from(catalogConnections)
      .where(eq(catalogConnections.id, src.connectionId));
    const writable = assertHaWritable(conn);
    boundCallTarget = callTarget(writable);
    if (params.checkLiveHa) {
      const rawState = svc.ha.rawStateOf(src.id, cap.entityId);
      planHouseHaCall({
        entityId: cap.entityId,
        capabilityKind: cap.kind,
        doorKind: null,
        name: cap.name,
        state: rawState ? { s: rawState.s, a: rawState.a } : null,
        action: params.action,
        deviceClimateLimits: null,
        houseClimateLimits: null,
        isOwner: false,
        targetTemperatureUnit: params.house.temperatureUnit,
        temperatureUnit: src.temperatureUnit,
        haPlatform: cap.meta.haPlatform,
        mediaSources: cap.meta.mediaSources,
      });
    }
  }

  return {
    house: params.house,
    dev,
    cap,
    src,
    action: params.action,
    boundCallTarget,
    capabilityUnit: src.temperatureUnit,
  };
}

/** Builds a lightweight device-only HouseSnapshot view from `db` for checking scene safety inside a transaction. */
async function loadRoomDevicesSnapshotForSceneCheck(
  db: Db | Tx,
  houseId: string,
): Promise<Pick<HouseSnapshot, 'devices'>> {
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
  return { devices };
}

async function loadStoredSceneForRoomScreen(
  db: Db | Tx,
  houseId: string,
  sceneId: string,
): Promise<HouseScene | null> {
  const [row] = await db
    .select()
    .from(houseScenes)
    .where(and(eq(houseScenes.id, sceneId), eq(houseScenes.houseId, houseId)));
  if (!row) return null;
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

const ScreenHouseActCommandSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('capability'),
    deviceId: HouseDeviceId,
    capabilityId: HouseCapabilityId,
    action: HouseRoomScreenAction,
  }),
  z.object({
    kind: z.literal('scene'),
    sceneId: HouseSceneId,
  }),
]);

/**
 * Commit-then-act command executed by a room screen's dedicated `system: 'room_screen'` signing principal.
 * Signs the intent event as the room screen principal, validates every target light/blind/safe-scene both
 * inside the commit transaction and again before calling the engine, and records each step in `house_actions`.
 */
export const houseRoomScreenAct = defineCommand({
  name: 'screen.house.act',
  schema: ScreenHouseActCommandSchema,
  async apply(tx, ctx, input): Promise<HouseRoomScreenActResult> {
    const actorPrincipal = await loadPrincipalRow(tx, ctx.actor.id);
    if (
      actorPrincipal?.kind !== 'system' ||
      actorPrincipal.system !== 'room_screen' ||
      actorPrincipal.revokedAt
    ) {
      throw forbidden('Only a room screen principal may run screen.house.act.');
    }
    const [screenRow] = await tx
      .select()
      .from(houseRoomScreens)
      .where(
        and(eq(houseRoomScreens.principalId, ctx.actor.id), eq(houseRoomScreens.burrowId, ctx.burrow.id)),
      );
    if (!screenRow) throw forbidden('This room screen is not active.');
    if (!screenRow.roomId) {
      throw taggedHouseError('conflict', 'room_not_assigned', 'This room screen is not assigned to a room.');
    }

    const [house] = await tx.select().from(houses).where(eq(houses.id, screenRow.houseId));
    if (!house) throw notFound('House');
    const [room] = await tx
      .select({ id: houseRooms.id, name: houseRooms.name })
      .from(houseRooms)
      .where(and(eq(houseRooms.id, screenRow.roomId), eq(houseRooms.houseId, house.id)));
    if (!room) {
      throw taggedHouseError('conflict', 'room_not_assigned', 'This room screen’s room no longer exists.');
    }

    const rawSteps: Array<{
      deviceId: string;
      capabilityId: string;
      action: z.output<typeof HouseRoomScreenAction>;
    }> = [];

    if (input.kind === 'capability') {
      rawSteps.push({
        deviceId: input.deviceId,
        capabilityId: input.capabilityId,
        action: input.action,
      });
    } else {
      const scene = await loadStoredSceneForRoomScreen(tx, house.id, input.sceneId);
      const snap = await loadRoomDevicesSnapshotForSceneCheck(tx, house.id);
      if (!scene || !isSafeRoomScreenScene(scene, snap, room.id) || !scene.actions?.length) {
        throw taggedHouseError('forbidden', 'not_allowed', 'This scene cannot be run from a room screen.');
      }
      for (const step of scene.actions) {
        const parsedAction = HouseRoomScreenAction.safeParse(step.action);
        if (!parsedAction.success) {
          throw taggedHouseError('forbidden', 'not_allowed', 'This scene cannot be run from a room screen.');
        }
        rawSteps.push({
          deviceId: step.deviceId,
          capabilityId: step.capabilityId,
          action: parsedAction.data,
        });
      }
    }

    const validatedSteps: ValidatedRoomScreenStep[] = [];
    for (const step of rawSteps) {
      validatedSteps.push(
        await validateRoomScreenStep(tx, ctx.services, {
          house,
          roomId: room.id,
          roomName: room.name,
          deviceId: step.deviceId,
          capabilityId: step.capabilityId,
          action: step.action,
          checkLiveHa: true,
        }),
      );
    }

    const scope = currentCommandScope();
    const baseRequestId = scope?.requestId ?? null;
    const actionPlans = validatedSteps.map((step, idx) => ({
      actionId: newId('houseAction'),
      requestId: baseRequestId
        ? validatedSteps.length === 1
          ? baseRequestId
          : `${baseRequestId}:${idx}`
        : null,
      step,
    }));

    for (const plan of actionPlans) {
      await tx.insert(houseActions).values({
        id: plan.actionId,
        houseId: house.id,
        burrowId: ctx.burrow.id,
        requestId: plan.requestId,
        op: 'screen.house.act',
        sceneId: input.kind === 'scene' ? input.sceneId : null,
        actorId: ctx.actor.id,
        deviceId: plan.step.dev.id,
        capabilityId: plan.step.cap.id,
        action: plan.step.action,
        sourceId: plan.step.src.id,
        callTarget: plan.step.boundCallTarget,
        state: 'pending',
        haContextId: null,
        errorCode: null,
        errorDetail: null,
        createdAt: ctx.now,
        settledAt: null,
      });
    }

    const actionIds = actionPlans.map((p) => p.actionId);
    await ctx.emit({
      type: 'house.room_screen_acted',
      kind: 'System',
      text: null,
      where: 'House',
      payload: {
        screenId: screenRow.id,
        roomId: room.id,
        kind: input.kind,
        ...(input.kind === 'scene' ? { sceneId: input.sceneId } : {}),
        actionIds,
      },
    });

    scope?.deferResult?.();

    const result: HouseRoomScreenActResult = {
      outcome: 'not_confirmed',
      actionIds,
      errorCode: null,
      detail: null,
    };

    const services = ctx.services;
    const burrowId = ctx.burrow.id;
    const screenId = screenRow.id;
    const committedRoomId = room.id;
    const houseId = house.id;

    ctx.complete(async () => {
      // Settle via the burrow's smart-home system signer so removing the room screen mid-tap never
      // leaves `house_actions` stuck in `pending`.
      const settleActorId = await smartHomePrincipal.ensure(services, burrowId);
      const settledEventIds: string[] = [];
      let anyFailed = false;
      let allDone = true;
      let firstErrorCode: HouseActionErrorCode | null = null;
      let firstDetail: string | null = null;

      // Re-verify the room screen is still active, unrevoked, and assigned to the same room before acting.
      const [freshScreen] = await services.db
        .select({
          roomId: houseRoomScreens.roomId,
          principalRevokedAt: principals.revokedAt,
          endpointRevokedAt: applianceEndpoints.revokedAt,
        })
        .from(houseRoomScreens)
        .innerJoin(principals, eq(principals.id, houseRoomScreens.principalId))
        .innerJoin(applianceEndpoints, eq(applianceEndpoints.id, houseRoomScreens.endpointId))
        .where(eq(houseRoomScreens.id, screenId));

      const screenStillValid = Boolean(
        freshScreen &&
          !freshScreen.principalRevokedAt &&
          !freshScreen.endpointRevokedAt &&
          freshScreen.roomId === committedRoomId,
      );

      let sceneStillSafe = true;
      if (screenStillValid && input.kind === 'scene') {
        const scene = await loadStoredSceneForRoomScreen(services.db, houseId, input.sceneId);
        const snap = await loadRoomDevicesSnapshotForSceneCheck(services.db, houseId);
        sceneStillSafe = Boolean(scene && isSafeRoomScreenScene(scene, snap, committedRoomId));
      }

      const [freshHouse] = screenStillValid
        ? await services.db.select().from(houses).where(eq(houses.id, houseId))
        : [undefined];
      const [freshRoom] = freshHouse
        ? await services.db
            .select({ id: houseRooms.id, name: houseRooms.name })
            .from(houseRooms)
            .where(and(eq(houseRooms.id, committedRoomId), eq(houseRooms.houseId, freshHouse.id)))
        : [undefined];

      for (const plan of actionPlans) {
        let outcome: HouseActionOutcome = 'not_confirmed';
        let haContextId: string | null = null;
        let errorCode: HouseActionErrorCode | null = null;
        let detail: string | null = null;

        try {
          if (!screenStillValid || !sceneStillSafe || !freshHouse || !freshRoom) {
            outcome = 'failed';
            errorCode = 'not_allowed';
          } else {
            const rechecked = await validateRoomScreenStep(services.db, services, {
              house: freshHouse,
              roomId: freshRoom.id,
              roomName: freshRoom.name,
              deviceId: plan.step.dev.id,
              capabilityId: plan.step.cap.id,
              action: plan.step.action,
              checkLiveHa: false,
            });
            if (rechecked.src.id !== plan.step.src.id || rechecked.src.engine !== plan.step.src.engine) {
              outcome = 'failed';
              errorCode = 'source_changed';
            } else {
              const runtimeSvc = houseServiceFor(services);
              const engine = runtimeSvc.engineFor(rechecked.src.engine);
              if (!engine) {
                outcome = 'failed';
                errorCode = 'no_engine';
              } else {
                const sent = await externalEffect('screen.house.act.engine', () =>
                  engine.act({
                    sourceId: rechecked.src.id,
                    connectionId: rechecked.src.connectionId,
                    expectedCallTarget: plan.step.boundCallTarget,
                    entityId: rechecked.cap.entityId,
                    externalId: rechecked.cap.externalId,
                    capabilityKind: rechecked.cap.kind,
                    doorKind: null,
                    name: rechecked.cap.name,
                    action: plan.step.action,
                    deviceClimateLimits: null,
                    houseClimateLimits: null,
                    isOwner: false,
                    houseTempUnit: freshHouse.temperatureUnit,
                    sourceTempUnit: rechecked.capabilityUnit,
                  }),
                );
                outcome = sent.outcome;
                haContextId = sent.haContextId;
                errorCode = sent.errorCode;
                detail = sent.detail;
              }
            }
          }
        } catch (err) {
          outcome = 'failed';
          errorCode = houseActionErrorCodeOf(err);
          detail = null;
        }

        if (outcome !== 'done') allDone = false;
        if (outcome === 'failed') {
          anyFailed = true;
          if (!firstErrorCode) firstErrorCode = errorCode;
          if (!firstDetail && detail) firstDetail = detail;
        }

        try {
          const settled = await services.pipeline.commit(
            houseSettleAction,
            {
              actionId: plan.actionId,
              outcome,
              haContextId,
              errorCode,
              detail,
              auditText: null,
            },
            { burrowId, actorId: settleActorId },
          );
          if (settled.status === 'ok') settledEventIds.push(...settled.eventIds);
        } catch (err) {
          services.log.warn(
            { actionId: plan.actionId, err: err instanceof Error ? err.message : String(err) },
            'house room screen action settle failed',
          );
        }
      }

      result.outcome = allDone ? 'done' : anyFailed ? 'failed' : 'not_confirmed';
      result.errorCode = firstErrorCode;
      result.detail = firstDetail;
      return settledEventIds;
    });

    return result;
  },
});

export const HOUSE_ROOM_SCREEN_COMMANDS = [houseRoomScreenUpdate, houseRoomScreenRemove, houseRoomScreenAct];

/* Session handlers ----------------------------------------------------------------------------------------------- */

async function listRoomScreens(c: SessionOpContext): Promise<HouseRoomScreensListOutput> {
  const { account } = requireEnrolled(c.principal);
  const { house } = await resolveOwnerHouse(c.services.db, account.id);
  const now = c.services.clock();
  const [rows, cameras] = await Promise.all([
    c.services.db
      .select()
      .from(houseRoomScreens)
      .where(eq(houseRoomScreens.houseId, house.id))
      .orderBy(asc(houseRoomScreens.createdAt)),
    loadCameraOptions(c.services.db, house.id),
  ]);
  const screens = await Promise.all(rows.map((r) => toRoomScreenSummary(c.services.db, r, now)));
  return {
    screens,
    canAdd: screens.length < HOUSE_ROOM_SCREENS_MAX,
    cameras,
  };
}

async function addRoomScreen(c: SessionOpContext, input: HouseRoomScreensAddInput): Promise<HouseRoomScreen> {
  const { account, endpoint } = requireEnrolled(c.principal);
  const services = c.services;
  const display = c.trust.display;
  const now = services.clock();
  const t = now.getTime();

  if (display.triesLeft(account.id, t) === 0) {
    const min = Math.max(1, Math.ceil((display.retryAt(account.id, t) - t) / 60_000));
    throw new ApiError('rate_limited', `Too many wrong letters. Try again in ${min} min.`, {
      details: { code: 'wrong_code', triesLeft: 0 },
    });
  }

  const { house, owner } = await resolveOwnerHouse(services.db, account.id);

  // Check room, optional camera, and capacity before consuming the 6-letter enrollment code.
  const [roomCheck] = await services.db
    .select({ id: houseRooms.id })
    .from(houseRooms)
    .where(and(eq(houseRooms.id, input.roomId), eq(houseRooms.houseId, house.id)));
  if (!roomCheck) throw notFound('Room');

  if (input.cameraDeviceId) {
    await resolveValidCamera(services.db, house.id, input.cameraDeviceId);
  }

  const [existingCount] = await services.db
    .select({ n: count() })
    .from(houseRoomScreens)
    .where(eq(houseRoomScreens.houseId, house.id));
  if ((existingCount?.n ?? 0) >= HOUSE_ROOM_SCREENS_MAX) {
    throw taggedHouseError(
      'conflict',
      'room_screens_full',
      'This house already has the maximum number of room screens.',
    );
  }

  const taken = display.take(input.code, t);
  if (!taken.ok) {
    if (taken.reason === 'expired') throw screenError('pairing_expired', DESK_WORDS.errors.pairing_expired);
    const left = display.wrongTry(account.id, t);
    throw screenError(
      'wrong_code',
      left > 0
        ? fillDeskWords(DESK_WORDS.errors.wrong_code, { n: left })
        : 'Those letters don’t match the screen. Wait ten minutes before trying again.',
      { triesLeft: left },
    );
  }

  const request = taken.request;
  if (request.protocolMinor < HOUSE_ROOM_SCREENS_MINOR) {
    display.release(request);
    throw taggedHouseError(
      'conflict',
      'screen_update_required',
      'Update the Whombat app on that screen before adding it as a room screen.',
    );
  }
  let created: typeof houseRoomScreens.$inferSelect;
  try {
    const { result } = await services.pipeline.transact(house.burrowId, async (session) => {
      const tx = session.tx;
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('whombat/house-room-screens'))`);
      const [insideCount] = await tx
        .select({ n: count() })
        .from(houseRoomScreens)
        .where(eq(houseRoomScreens.houseId, house.id));
      if ((insideCount?.n ?? 0) >= HOUSE_ROOM_SCREENS_MAX) {
        throw taggedHouseError(
          'conflict',
          'room_screens_full',
          'This house already has the maximum number of room screens.',
        );
      }

      const [room] = await tx
        .select({ id: houseRooms.id })
        .from(houseRooms)
        .where(and(eq(houseRooms.id, input.roomId), eq(houseRooms.houseId, house.id)));
      if (!room) throw notFound('Room');

      const cameraDeviceId = input.cameraDeviceId ?? null;
      if (cameraDeviceId) {
        await resolveValidCamera(tx, house.id, cameraDeviceId);
      }

      const endpointId = await c.trust.insertEndpoint(tx, {
        identity: { peerId: request.peerId, publicKey: request.publicKey },
        accountId: account.id,
        endpoint: request.endpoint,
        via: SCREEN_ENROLLED_VIA,
        by: endpoint.id,
        at: now,
      });

      const screenId = makeRoomScreenId();
      const { id: principalId } = await insertSystemPrincipal(session, {
        burrowId: house.burrowId,
        name: input.name,
        shortName: input.name,
        system: 'room_screen',
        handle: 'room-screen',
        createdAt: now,
      });

      const [inserted] = await tx
        .insert(houseRoomScreens)
        .values({
          id: screenId,
          houseId: house.id,
          burrowId: house.burrowId,
          roomId: room.id,
          endpointId,
          principalId,
          name: input.name,
          device: screenDeviceLine(request.endpoint),
          cameraDeviceId,
          size: null,
          lastSeenAt: null,
          createdAt: now,
          updatedAt: now,
        })
        .returning();

      await session.append(owner.id, {
        type: 'house.room_screen_added',
        kind: 'System',
        text: `Added room screen “${input.name}”`,
        where: 'House',
        payload: { screenId, roomId: room.id, endpointId, principalId },
        createdAt: now.toISOString(),
      });

      return inserted as typeof houseRoomScreens.$inferSelect;
    });
    created = result;
  } catch (err) {
    const app = err instanceof ApiError ? (err.extra.details as { code?: unknown } | undefined) : undefined;
    if (err instanceof ApiError && (err.code === 'forbidden' || app?.code === 'endpoint_enrolled')) {
      display.drop(request);
    } else {
      display.release(request);
    }
    throw err;
  }

  display.added(request, {
    id: created.id,
    name: created.name,
    kind: 'room',
    ...(created.roomId ? { roomId: created.roomId } : {}),
  });
  services.log.info(
    { screenId: created.id, roomId: created.roomId, peer: request.peerId.slice(-8) },
    'house: a device became a room screen',
  );
  return toRoomScreenSummary(services.db, created, now);
}

async function updateRoomScreen(
  c: SessionOpContext,
  input: HouseRoomScreensUpdateInput,
): Promise<HouseRoomScreen> {
  const { account } = requireEnrolled(c.principal);
  const { house, owner } = await resolveOwnerHouse(c.services.db, account.id);
  const out = await c.services.pipeline.commit(houseRoomScreenUpdate, input, {
    burrowId: house.burrowId,
    actorId: owner.id,
  });
  if (out.status !== 'ok') throw forbidden('Could not update room screen.');
  return out.result;
}

async function removeRoomScreen(
  c: SessionOpContext,
  input: HouseRoomScreensRemoveInput,
): Promise<{ ok: true }> {
  const { account, endpoint } = requireEnrolled(c.principal);
  const { house, owner } = await resolveOwnerHouse(c.services.db, account.id);
  const out = await c.services.pipeline.commit(
    houseRoomScreenRemove,
    { screenId: input.screenId, byEndpointId: endpoint.id },
    { burrowId: house.burrowId, actorId: owner.id },
  );
  if (out.status !== 'ok') throw forbidden('Could not remove room screen.');
  return out.result;
}

async function buildCameraForState(
  services: Services,
  snapshot: HouseSnapshot,
  cameraDeviceId: string | null,
  now: Date,
): Promise<{ camera: HouseRoomScreenCamera | null; cameraSourceId: string | null }> {
  if (!cameraDeviceId) return { camera: null, cameraSourceId: null };
  const dev = snapshot.devices.find((d) => d.id === cameraDeviceId && !d.hidden && !d.gone);
  if (!dev) return { camera: null, cameraSourceId: null };
  const camCap = dev.capabilities.find((cap) => cap.kind === 'camera' && Boolean(cap.source.entityId));
  if (!camCap?.source.entityId) return { camera: null, cameraSourceId: null };

  const [src] = await services.db
    .select({
      connectionId: houseSources.connectionId,
      engine: houseSources.engine,
      enabled: houseSources.enabled,
    })
    .from(houseSources)
    .where(eq(houseSources.id, dev.source.sourceId));
  if (!src?.enabled || src.engine !== 'homeassistant' || !src.connectionId) {
    return { camera: null, cameraSourceId: null };
  }

  const ref = imageRef(
    { services, row: { id: src.connectionId }, now },
    { path: `/api/camera_proxy/${camCap.source.entityId}`, snapshot: true },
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

async function roomScreenState(
  c: SessionOpContext,
  input: ScreenHouseStateInput,
): Promise<HouseRoomScreenState> {
  const row = await ownRoomScreen(c);
  const now = c.services.clock();
  recordRoomScreenSeen(c.services, row.id, input.size, now);

  // Room screens are always showing: they never consult `desk_screens.locked_view` or PIN lock state,
  // and they never resolve "Why it's on" causes.
  const rawSnapshot = await loadHouseSnapshot(c.services, row.burrowId);
  if (!rawSnapshot) throw notFound('House');
  const snapshot = snapshotForProtocol(rawSnapshot, c.principal.protocolMinor);

  const { camera, cameraSourceId } = await buildCameraForState(c.services, snapshot, row.cameraDeviceId, now);
  return projectRoomScreenState(snapshot, {
    screenId: row.id,
    screenName: row.name,
    burrowId: row.burrowId,
    roomId: row.roomId,
    now: now.toISOString(),
    camera,
    cameraSourceId,
  });
}

async function roomScreenAct(
  c: SessionOpContext,
  input: ScreenHouseActInput,
): Promise<HouseRoomScreenActResult> {
  const row = await ownRoomScreen(c);
  const out = await c.services.pipeline.commit(houseRoomScreenAct, input, {
    burrowId: row.burrowId,
    actorId: row.principalId,
  });
  if (out.status !== 'ok') throw forbidden('This room screen cannot run that action.');
  return out.result;
}

async function roomScreenImage(
  c: SessionOpContext,
  input: ScreenHouseImageInput,
): Promise<ScreenHouseImageOutput> {
  const row = await ownRoomScreen(c);
  if (!row.cameraDeviceId || row.cameraDeviceId !== input.deviceId) {
    throw notFound('Picture');
  }
  const camera = await resolveValidCamera(c.services.db, row.houseId, row.cameraDeviceId).catch(() => null);
  if (!camera) throw notFound('Picture');

  const payload = readImageRef(c.services.custody, input.ref, c.services.clock());
  if (payload?.s !== 'c' || payload.c !== camera.connectionId || payload.p !== camera.path) {
    throw notFound('Picture');
  }

  const [conn] = await c.services.db
    .select()
    .from(catalogConnections)
    .where(eq(catalogConnections.id, camera.connectionId));
  if (conn?.status !== 'active') throw notFound('Picture');

  const picture = await pictureFor(c.services, conn, payload).catch(() => null);
  if (!picture || !PICTURE_TYPES.has(picture.contentType)) throw notFound('Picture');
  const data = Buffer.from(picture.bytes).toString('base64');
  if (data.length > PICTURE_BASE64_MAX) throw notFound('Picture');
  return { type: picture.contentType as ScreenHouseImageOutput['type'], data };
}

// biome-ignore lint/suspicious/noExplicitAny: each handler receives its op's parsed input.
type RoomScreenHandler = (c: SessionOpContext, input: any) => Promise<unknown>;

export const HOUSE_ROOM_SCREEN_SESSION_HANDLERS: Readonly<Record<string, RoomScreenHandler>> = {
  'house.roomScreens.list': (c) => listRoomScreens(c),
  'house.roomScreens.add': (c, i) => addRoomScreen(c, i),
  'house.roomScreens.update': (c, i) => updateRoomScreen(c, i),
  'house.roomScreens.remove': (c, i) => removeRoomScreen(c, i),
  'screen.house.state': (c, i) => roomScreenState(c, i),
  'screen.house.act': (c, i) => roomScreenAct(c, i),
  'screen.house.image': (c, i) => roomScreenImage(c, i),
};
