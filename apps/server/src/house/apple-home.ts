/**
 * The owner's Apple Home: turning Whombat's Apple Home bridge on or off and picking what it shows (`house.appleHome.set`,
 * through the commit pipeline), the owner-only reads (the page with the setup code, the device picker, the picks Home
 * Assistant's own HomeKit Bridge suggests) and unpairing or making a new bridge, which change only the house service's
 * pairing store. The bridge itself runs in the house service; `apple-home-feeder.ts` feeds it and runs its writes.
 */
import {
  APPLE_HOME_MAX_BRIDGED,
  APPLE_HOME_MAX_PICKS,
  appleHomeCandidate,
  appleHomeDoorPolicy,
  appleHomePickedIds,
  appleHomePicksWithin,
  appleHomeServiceKind,
  type HouseAppleHomeBridgeStatus,
  type HouseAppleHomeDeviceItem,
  type HouseAppleHomeDevicesFilter,
  type HouseAppleHomeDevicesResponse,
  type HouseAppleHomeFromHaResponse,
  HouseAppleHomePicks,
  type HouseAppleHomeResetResponse,
  type HouseAppleHomeResponse,
  type HouseAppleHomeSetResponse,
  type HouseAppleHomeSettings,
  type HouseAppleHomeUnpairResponse,
  isAppleHomeDoorCapability,
  isAppleHomeEligibleDevice,
  normalizeAppleHomePicks,
} from '@whombat/core';
import { and, eq, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { BurrowAccess } from '../auth/request';
import { defineCommand } from '../commit/types';
import type { Db, Tx } from '../db/client';
import { houseDevices, houses } from '../db/schema/index';
import { ownerOnlyError } from '../domain/people-on-whombat';
import { tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { ApiError, notFound } from '../lib/errors';
import type { Services } from '../services';
import { protocolKnowsAppleHome, requireHouseOwner } from './access';
import { APPLE_HOME_STATUS_OFF } from './apple-home-feeder';
import { parseAppleHomeSettings } from './apple-home-principal';
import { viewerForActor } from './commands-actions';
import { HouseServiceRpcError } from './native-engine';
import { releaseHouseServiceIfUnused, syncHouseNativeMarker } from './native-marker';
import { openSetupCount, requireHouseServiceReleaseGate } from './native-setup';
import { houseServiceFor } from './service';
import { loadHouseSnapshot } from './snapshot';

// ---------------------------------------------------------------------------------------------------------------
// Turning it on and picking what it shows
// ---------------------------------------------------------------------------------------------------------------

/** One bridge per box: Apple Home pairs with one Whombat bridge, so a second house can't take it over. */
async function refuseIfAnotherHouseShows(db: Db | Tx, houseId: string): Promise<void> {
  const [other] = await db
    .select({ id: houses.id })
    .from(houses)
    .where(and(ne(houses.id, houseId), sql`${houses.appleHome} ->> 'enabled' = 'true'`))
    .limit(1);
  if (other) {
    throw new ApiError('conflict', 'Apple Home already shows another house on this Whombat.', {
      details: { code: 'already_exists' },
    });
  }
}

/** Saves whether Apple Home is on and what it shows; picks of devices the house no longer has are dropped. */
export const houseAppleHomeSet = defineCommand({
  name: 'house.appleHome.set',
  schema: z.object({
    enabled: z.boolean().optional(),
    picks: HouseAppleHomePicks.optional(),
  }),
  async apply(tx, ctx, input): Promise<{ changed: boolean; settings: HouseAppleHomeSettings }> {
    const viewer = await viewerForActor(tx, ctx.burrow.id, ctx.actor.id);
    if (viewer?.role !== 'owner') throw ownerOnlyError('House is for the owner of this Whombat only.');
    const [house] = await tx.select().from(houses).where(eq(houses.burrowId, ctx.burrow.id));
    if (!house) throw notFound('House');

    const current = parseAppleHomeSettings(house.appleHome);
    const enabled = input.enabled ?? current.enabled;
    if (enabled && !current.enabled) await refuseIfAnotherHouseShows(tx, house.id);
    const deviceIds = await tx
      .select({ id: houseDevices.id })
      .from(houseDevices)
      .where(eq(houseDevices.houseId, house.id));
    const picks = appleHomePicksWithin(
      normalizeAppleHomePicks(input.picks ?? current.picks),
      new Set(deviceIds.map((d) => d.id)),
    );
    // A HAP bridge holds 150 accessories with itself: more picks would show different devices after each restart.
    const pickedCount = appleHomePickedIds(picks).length;
    if (pickedCount > APPLE_HOME_MAX_BRIDGED) {
      const locale = await burrowLocale(ctx.services, ctx.burrow.id);
      throw new ApiError(
        'bad_request',
        tServer(locale, 'house.appleHome.tooMany', { max: APPLE_HOME_MAX_BRIDGED, count: pickedCount }),
        { details: { code: 'too_many_devices', max: APPLE_HOME_MAX_BRIDGED } },
      );
    }
    const settings: HouseAppleHomeSettings = { enabled, picks };
    if (JSON.stringify(settings) === JSON.stringify(current) && house.appleHome !== null) {
      return { changed: false, settings };
    }

    await tx.update(houses).set({ appleHome: settings }).where(eq(houses.id, house.id));
    await ctx.emit({
      type: 'house.apple_home_set',
      kind: 'System',
      text: null,
      where: 'House',
      payload: {
        houseId: house.id,
        enabled,
        everyday: picks.exposedDeviceIds.length,
        doors: picks.doors.exposedDeviceIds.length,
        doorsActing: Object.values(picks.doors.devicePolicies).filter((p) => p === 'allow_act').length,
      },
    });

    const services = ctx.services;
    const burrowId = ctx.burrow.id;
    ctx.after(async () => {
      const svc = houseServiceFor(services);
      // The house service runs only while something needs it, Apple Home among them: the bridge stops before the
      // house service may, and the house service is asked to run before the bridge is configured.
      if (enabled) {
        await syncHouseNativeMarker(services);
      } else {
        await svc.appleHome.resync();
        // Without an answer from the house service the marker stays, as it does after a hub's removal.
        const left = await svc.native.status().catch(() => null);
        if (left)
          await releaseHouseServiceIfUnused(services, left.instances.length + openSetupCount(services));
      }
      await svc.refreshBurrow(burrowId);
      if (enabled) await svc.appleHome.resync();
    });
    return { changed: true, settings };
  },
});

export const HOUSE_APPLE_HOME_COMMANDS = [houseAppleHomeSet];

// ---------------------------------------------------------------------------------------------------------------
// Owner-only reads and the bridge's own actions
// ---------------------------------------------------------------------------------------------------------------

async function requireAppleHomeOwner(
  services: Services,
  access: BurrowAccess,
  protocolMinor: number | undefined,
): Promise<{ houseId: string; settings: HouseAppleHomeSettings }> {
  if (!protocolKnowsAppleHome(protocolMinor)) throw notFound('House');
  await requireHouseOwner(services.db, access);
  const [house] = await services.db
    .select({ id: houses.id, appleHome: houses.appleHome })
    .from(houses)
    .where(eq(houses.burrowId, access.burrow.id));
  if (!house) throw notFound('House');
  return { houseId: house.id, settings: parseAppleHomeSettings(house.appleHome) };
}

/** Whether this box can run the bridge: a house service, and a release to go back to that has one too. */
async function appleHomeAvailable(services: Services): Promise<boolean> {
  if (!houseServiceFor(services).native.isConfigured) return false;
  return services.newerAutomations.houseServiceReady();
}

/** The checks before turning Apple Home on. */
export async function requireAppleHomeCanStart(services: Services): Promise<void> {
  if (!houseServiceFor(services).native.isConfigured) {
    throw new ApiError('conflict', 'This Whombat can’t run Apple Home.', {
      details: { code: 'house_service_unavailable' },
    });
  }
  await requireHouseServiceReleaseGate(services);
}

function withoutCode(status: HouseAppleHomeBridgeStatus): HouseAppleHomeBridgeStatus {
  return { ...status, pairing: null };
}

function bridgeError(err: unknown): never {
  if (err instanceof HouseServiceRpcError) {
    if (err.code === 'not_supported') {
      throw new ApiError('conflict', 'Apple Home is off.', { details: { code: 'apple_home_off' } });
    }
    if (err.code === 'bad_request') {
      throw new ApiError('bad_request', err.message);
    }
    throw new ApiError('conflict', err.message, { details: { code: 'house_service_unavailable' } });
  }
  throw err;
}

function bridgeFor(burrowId: string, settings: HouseAppleHomeSettings, services: Services) {
  const feeder = houseServiceFor(services).appleHome;
  return settings.enabled && feeder.burrowId === burrowId ? feeder : null;
}

/**
 * `house.appleHome`: on or off, the picks, and the bridge (the owner's only). The setup code is read from the bridge
 * only when the owner asks to see it (`withCode`), so an ordinary visit never fetches it.
 */
export async function readHouseAppleHome(
  services: Services,
  access: BurrowAccess,
  protocolMinor?: number,
  withCode = false,
): Promise<HouseAppleHomeResponse> {
  const { settings } = await requireAppleHomeOwner(services, access, protocolMinor);
  const feeder = bridgeFor(access.burrow.id, settings, services);
  const bridge = feeder
    ? await feeder.readStatus(withCode)
    : settings.enabled
      ? houseServiceFor(services).appleHome.status
      : APPLE_HOME_STATUS_OFF;
  return {
    available: await appleHomeAvailable(services),
    enabled: settings.enabled,
    picks: settings.picks,
    bridge,
    maxBridged: APPLE_HOME_MAX_BRIDGED,
  };
}

/** `house.appleHome.set`: the settings as saved and the bridge without its setup code. */
export async function setHouseAppleHome(
  services: Services,
  access: BurrowAccess,
  body: { enabled?: boolean; picks?: HouseAppleHomeSettings['picks'] },
  protocolMinor?: number,
): Promise<HouseAppleHomeSetResponse> {
  await requireAppleHomeOwner(services, access, protocolMinor);
  if (body.enabled === true) await requireAppleHomeCanStart(services);
  const res = await services.pipeline.commit(houseAppleHomeSet, body, {
    burrowId: access.burrow.id,
    actorId: access.principal.id,
  });
  if (res.status !== 'ok') throw new ApiError('conflict', res.message);
  const { settings } = res.result;
  const feeder = bridgeFor(access.burrow.id, settings, services);
  return {
    enabled: settings.enabled,
    picks: settings.picks,
    bridge: settings.enabled
      ? withoutCode(feeder?.status ?? houseServiceFor(services).appleHome.status)
      : APPLE_HOME_STATUS_OFF,
  };
}

/** `house.appleHome.devices`: the devices Apple Home can show, paged, with how each would show and what is picked. */
export async function readHouseAppleHomeDevices(
  services: Services,
  access: BurrowAccess,
  query: { filter: HouseAppleHomeDevicesFilter; q?: string; cursor?: string; limit: number },
  protocolMinor?: number,
): Promise<HouseAppleHomeDevicesResponse> {
  const { settings } = await requireAppleHomeOwner(services, access, protocolMinor);
  if (query.cursor !== undefined && !/^\d+$/.test(query.cursor)) {
    throw new ApiError('bad_request', 'Invalid devices page cursor.', {
      details: { code: 'invalid_cursor' },
    });
  }
  const offset = query.cursor ? Number.parseInt(query.cursor, 10) : 0;
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new ApiError('bad_request', 'Invalid devices page cursor.', {
      details: { code: 'invalid_cursor' },
    });
  }
  const snapshot = await loadHouseSnapshot(services, access.burrow.id);
  if (!snapshot) throw notFound('House');

  const roomNames = new Map(snapshot.rooms.map((r) => [r.id, r.name.toLowerCase()]));
  const everydayPicks = new Set(settings.picks.exposedDeviceIds);
  const doorPicks = new Set(settings.picks.doors.exposedDeviceIds);
  const search = query.q?.trim().toLowerCase() ?? '';
  const items: HouseAppleHomeDeviceItem[] = [];
  for (const dev of snapshot.devices) {
    const candidate = appleHomeCandidate(dev);
    if (!candidate) continue;
    const picked = { everyday: everydayPicks.has(dev.id), door: doorPicks.has(dev.id) };
    if (query.filter === 'picked' && !picked.everyday && !picked.door) continue;
    const roomName = dev.roomId ? (roomNames.get(dev.roomId) ?? '') : '';
    if (search && !dev.name.toLowerCase().includes(search) && !roomName.includes(search)) continue;
    items.push({
      id: dev.id,
      name: dev.name,
      nameKey: dev.nameKey ?? null,
      nameNumber: dev.nameNumber ?? null,
      roomId: dev.roomId,
      engine: dev.source.engine,
      everyday: candidate.everyday,
      door: candidate.door,
      picked,
      doorPolicy: picked.door ? appleHomeDoorPolicy(dev.id, settings.picks) : null,
    });
  }
  items.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const page = items.slice(offset, offset + query.limit);
  return {
    devices: page,
    nextCursor: offset + page.length < items.length ? String(offset + page.length) : null,
    total: items.length,
  };
}

/**
 * Home Assistant's own HomeKit Bridges for a burrow, with the entity ids each shows in Apple Home; null when there is
 * no Home Assistant inventory to read. The inventory that knows them registers it.
 */
export type HouseAppleHomeHaReader = (
  services: Services,
  burrowId: string,
) => Promise<{ id: string; name: string; entityIds: readonly string[] }[] | null>;

const haReaders = new WeakMap<Services, HouseAppleHomeHaReader>();

export function registerHouseAppleHomeHaReader(
  services: Services,
  reader: HouseAppleHomeHaReader | null,
): void {
  if (reader) haReaders.set(services, reader);
  else haReaders.delete(services);
}

/** `house.appleHome.fromHa`: picks to start with, from what Home Assistant's HomeKit Bridge showed. */
export async function readHouseAppleHomeFromHa(
  services: Services,
  access: BurrowAccess,
  protocolMinor?: number,
): Promise<HouseAppleHomeFromHaResponse> {
  await requireAppleHomeOwner(services, access, protocolMinor);
  const none: HouseAppleHomeFromHaResponse = {
    available: false,
    bridges: [],
    exposedDeviceIds: [],
    doorDeviceIds: [],
    skippedCount: 0,
  };
  const reader = haReaders.get(services);
  const bridges = reader ? await reader(services, access.burrow.id) : null;
  if (!bridges) return none;
  const snapshot = await loadHouseSnapshot(services, access.burrow.id);
  if (!snapshot) throw notFound('House');

  const shown = new Set(bridges.flatMap((b) => b.entityIds.map((e) => e.toLowerCase())));
  const exposedDeviceIds: string[] = [];
  const doorDeviceIds: string[] = [];
  let skippedCount = 0;
  for (const dev of snapshot.devices) {
    const caps = dev.capabilities.filter(
      (c) => c.source.entityId && shown.has(c.source.entityId.toLowerCase()),
    );
    if (caps.length === 0) continue;
    let everyday = false;
    let door = false;
    if (isAppleHomeEligibleDevice(dev)) {
      for (const cap of caps) {
        if (!appleHomeServiceKind(dev, cap)) continue;
        if (isAppleHomeDoorCapability(dev, cap)) door = true;
        else if (cap.seenWith !== 'owner') everyday = true;
      }
    }
    if (!everyday && !door) {
      skippedCount += 1;
      continue;
    }
    if (everyday && exposedDeviceIds.length < APPLE_HOME_MAX_PICKS) exposedDeviceIds.push(dev.id);
    if (door && doorDeviceIds.length < APPLE_HOME_MAX_PICKS) doorDeviceIds.push(dev.id);
  }
  return {
    available: true,
    bridges: bridges
      .slice(0, 20)
      .map((b) => ({ id: b.id.slice(0, 256), name: b.name.slice(0, 200) || b.id })),
    exposedDeviceIds,
    doorDeviceIds,
    skippedCount,
  };
}

/** `house.appleHome.unpair`: removes one paired Apple device, or all; the setup code stays. */
export async function unpairHouseAppleHome(
  services: Services,
  access: BurrowAccess,
  controllerId: string | undefined,
  protocolMinor?: number,
): Promise<HouseAppleHomeUnpairResponse> {
  const { settings } = await requireAppleHomeOwner(services, access, protocolMinor);
  const feeder = bridgeFor(access.burrow.id, settings, services);
  if (!feeder) throw new ApiError('conflict', 'Apple Home is off.', { details: { code: 'apple_home_off' } });
  try {
    return { bridge: withoutCode(await feeder.unpair(controllerId)) };
  } catch (err) {
    bridgeError(err);
  }
}

/** `house.appleHome.reset`: a new bridge with a new setup code; every Apple device has to pair again. */
export async function resetHouseAppleHome(
  services: Services,
  access: BurrowAccess,
  protocolMinor?: number,
): Promise<HouseAppleHomeResetResponse> {
  const { houseId } = await requireAppleHomeOwner(services, access, protocolMinor);
  await refuseIfAnotherHouseShows(services.db, houseId);
  const feeder = houseServiceFor(services).appleHome;
  if (!houseServiceFor(services).native.isConfigured) {
    throw new ApiError('conflict', 'This Whombat can’t run Apple Home.', {
      details: { code: 'house_service_unavailable' },
    });
  }
  try {
    const status = await feeder.reset();
    return { bridge: withoutCode(status), pairing: status.pairing };
  } catch (err) {
    bridgeError(err);
  }
}
