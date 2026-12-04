/**
 * Which Home Assistant capabilities House keeps a live subscription on from the start, before anyone opens a room.
 */
import {
  capabilityKeepsHistory,
  classifyCapability,
  classifyCapabilityStatKind,
  houseThingId,
} from '@whombat/core';
import { eq } from 'drizzle-orm';
import {
  houseCapabilities,
  houseDevices,
  houseForYou,
  housePermissions,
  houseRooms,
  houseScenes,
  type houseSources,
  type houses,
} from '../db/schema/index';
import type { Services } from '../services';
import { checkWatched } from '../things/quiet/defaults';
import { thingQuiet } from '../things/quiet/store';
import { parseAppleHomeSettings } from './apple-home-principal';

const READING_CAPABILITY_KINDS = new Set(['sensor', 'binary', 'energy', 'camera']);

/**
 * Decides whether a Home Assistant capability joins House's always-on base subscription set.
 * Classifies each capability the same way `snapshot.ts` does so contact sensors only subscribe
 * their contact entities (not battery, voltage, or link quality) while doors, contacts, and
 * controls on owner-marked door devices stay subscribed from startup.
 */
export function isBaseHouseCapability(params: {
  cap: Pick<
    typeof houseCapabilities.$inferSelect,
    'id' | 'kind' | 'name' | 'entityId' | 'readOnly' | 'meta'
  > &
    Partial<Pick<typeof houseCapabilities.$inferSelect, 'coldWatch'>>;
  dev: Pick<
    typeof houseDevices.$inferSelect,
    'id' | 'engine' | 'placement' | 'deviceClass' | 'ownerSetClass'
  >;
  sourceReadOnly: boolean;
  roomName: string | null;
  insideSensorSet: ReadonlySet<string>;
  forYouDeviceIds: ReadonlySet<string>;
  sceneCapIds: ReadonlySet<string>;
  /** Contacts paired with a pulse door, which show whether that door is open. */
  pairedContactIds?: ReadonlySet<string>;
  /** The person turned on the low-battery and device-warning alerts, so those sensors need live state too. */
  watchBattery?: boolean;
  watchWarning?: boolean;
}): boolean {
  const { cap, dev, sourceReadOnly, roomName, insideSensorSet, forYouDeviceIds, sceneCapIds } = params;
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
    readOnly: cap.readOnly || sourceReadOnly,
    needsCode: cap.meta.needsCode,
    entityCategory: cap.meta.entityCategory,
  });
  const isOwnerMarkedDoorControl =
    dev.ownerSetClass && dev.deviceClass === 'door' && !READING_CAPABILITY_KINDS.has(cap.kind);
  // House alerts read these from the start: leaks, smoke, carbon monoxide, gas, heat, a watched cold sensor, an open
  // door or window, and the battery and warning sensors once the person turned those alerts on.
  const dc = cap.meta.deviceClass?.toLowerCase() ?? null;
  const isSafetySensor =
    (cap.kind === 'binary' &&
      (dc === 'moisture' ||
        dc === 'water' ||
        dc === 'leak' ||
        dc === 'smoke' ||
        dc === 'carbon_monoxide' ||
        dc === 'co' ||
        dc === 'gas' ||
        dc === 'heat')) ||
    (cap.kind === 'sensor' && (dc === 'carbon_monoxide' || dc === 'co')) ||
    cap.coldWatch != null;
  const isOpeningContact =
    cap.kind === 'binary' && (dc === 'door' || dc === 'garage_door' || dc === 'opening');
  const isOptionalAlertSensor =
    (params.watchBattery === true && (cap.kind === 'sensor' || cap.kind === 'binary') && dc === 'battery') ||
    (params.watchWarning === true &&
      cap.kind === 'binary' &&
      (dc === 'problem' || dc === 'safety' || dc === 'tamper'));

  return (
    cap.kind === 'light' ||
    cap.kind === 'lock' ||
    cap.kind === 'alarm' ||
    classification.doorKind !== null ||
    classification.isContact ||
    isOwnerMarkedDoorControl ||
    params.pairedContactIds?.has(cap.id) === true ||
    isOpeningContact ||
    isSafetySensor ||
    isOptionalAlertSensor ||
    dev.placement === 'technical' ||
    insideSensorSet.has(cap.id) ||
    forYouDeviceIds.has(dev.id) ||
    sceneCapIds.has(cap.id) ||
    cap.kind === 'climate' ||
    (cap.kind === 'button' && cap.meta.haDomain === 'event') ||
    (cap.kind === 'sensor' && (cap.meta.deviceClass === 'temperature' || cap.meta.deviceClass === 'humidity'))
  );
}

/** What a house's live subscriptions are decided from, read once for each refresh of the house. */
export interface HouseSubscriptionContext {
  caps: (typeof houseCapabilities.$inferSelect)[];
  deviceById: ReadonlyMap<string, typeof houseDevices.$inferSelect>;
  roomNameById: ReadonlyMap<string, string>;
  insideSensorSet: ReadonlySet<string>;
  forYouDeviceIds: ReadonlySet<string>;
  sceneCapIds: ReadonlySet<string>;
  pairedContactIds: ReadonlySet<string>;
  /** Apple Home shows its picks live, so their states keep coming from Home Assistant too. */
  appleHomeDeviceIds: ReadonlySet<string>;
  watchBattery: boolean;
  watchWarning: boolean;
}

export async function loadHouseSubscriptionContext(
  services: Services,
  burrowId: string,
  house: typeof houses.$inferSelect,
): Promise<HouseSubscriptionContext> {
  const db = services.db;
  const [devices, roomRows, caps, forYouRows, permRows, sceneRows, quiet] = await Promise.all([
    db.select().from(houseDevices).where(eq(houseDevices.houseId, house.id)),
    db
      .select({ id: houseRooms.id, name: houseRooms.name })
      .from(houseRooms)
      .where(eq(houseRooms.houseId, house.id)),
    db.select().from(houseCapabilities).where(eq(houseCapabilities.houseId, house.id)),
    db.select().from(houseForYou).where(eq(houseForYou.houseId, house.id)),
    db
      .select({ permissions: housePermissions.permissions, defaultForYou: housePermissions.defaultForYou })
      .from(housePermissions)
      .where(eq(housePermissions.houseId, house.id)),
    db.select({ actions: houseScenes.actions }).from(houseScenes).where(eq(houseScenes.houseId, house.id)),
    thingQuiet(db, burrowId, houseThingId(house.id)),
  ]);

  const forYouDeviceIds = new Set<string>();
  for (const fy of forYouRows) {
    for (const tile of fy.tiles) {
      if (tile.kind === 'device' || tile.kind === 'door') forYouDeviceIds.add(tile.deviceId);
    }
  }
  for (const perm of permRows) {
    if (!perm.permissions?.see) continue;
    for (const tile of perm.defaultForYou ?? []) {
      if (tile.kind === 'device' || tile.kind === 'door') forYouDeviceIds.add(tile.deviceId);
    }
  }
  const sceneCapIds = new Set<string>();
  for (const scene of sceneRows) {
    for (const item of scene.actions) sceneCapIds.add(item.capabilityId);
  }
  const appleHome = parseAppleHomeSettings(house.appleHome);
  return {
    caps,
    deviceById: new Map(devices.map((d) => [d.id, d])),
    roomNameById: new Map(roomRows.map((r) => [r.id, r.name])),
    insideSensorSet: new Set(house.insideSensorIds),
    forYouDeviceIds,
    sceneCapIds,
    pairedContactIds: new Set(caps.map((c) => c.pairedContactId).filter((id): id is string => Boolean(id))),
    appleHomeDeviceIds: new Set(
      appleHome.enabled
        ? [...appleHome.picks.exposedDeviceIds, ...appleHome.picks.doors.exposedDeviceIds]
        : [],
    ),
    watchBattery: checkWatched(quiet, 'house.low_battery'),
    watchWarning: checkWatched(quiet, 'house.warning'),
  };
}

/**
 * One Home Assistant source's subscriptions: the base entities House keeps live from the start (lights, room summary
 * temperatures and humidity, doors and contacts with the paired contacts of pulse doors, Technical, inside sensors,
 * For you devices, scene parts, safety sensors, Apple Home's picks, readings that keep history) and each watched room's
 * entities. `historyOnly` names the entities followed only to keep their history: no screen shows them live.
 */
export function haSubscriptionsForSource(
  ctx: HouseSubscriptionContext,
  src: Pick<typeof houseSources.$inferSelect, 'id' | 'readOnly' | 'temperatureUnit'>,
  watchedRoomIds: ReadonlySet<string>,
): { baseEntities: string[]; roomEntities: Map<string, string[]>; historyOnly: Set<string> } {
  const baseEntities: string[] = [];
  const roomEntities = new Map<string, string[]>();
  const historyOnly = new Set<string>();
  const liveEntities = new Set<string>();
  for (const cap of ctx.caps) {
    if (cap.sourceId !== src.id || !cap.entityId) continue;
    const dev = ctx.deviceById.get(cap.deviceId);
    if (!dev || dev.hidden || dev.goneAt) continue;

    const roomName = dev.roomId ? (ctx.roomNameById.get(dev.roomId) ?? null) : null;
    const shownLive =
      ctx.appleHomeDeviceIds.has(dev.id) ||
      isBaseHouseCapability({
        cap,
        dev,
        sourceReadOnly: src.readOnly,
        roomName,
        insideSensorSet: ctx.insideSensorSet,
        forYouDeviceIds: ctx.forYouDeviceIds,
        sceneCapIds: ctx.sceneCapIds,
        pairedContactIds: ctx.pairedContactIds,
        watchBattery: ctx.watchBattery,
        watchWarning: ctx.watchWarning,
      });
    // A reading that keeps history is followed also when nobody has its room open.
    const keepsHistory =
      (cap.kind === 'sensor' || cap.kind === 'energy') &&
      capabilityKeepsHistory({ kind: cap.kind, meta: cap.meta, engine: 'homeassistant' }) &&
      classifyCapabilityStatKind({ kind: cap.kind, meta: cap.meta, sourceTempUnit: src.temperatureUnit }) !==
        null;
    const inWatchedRoom = dev.placement === 'room' && dev.roomId != null && watchedRoomIds.has(dev.roomId);

    if (shownLive || keepsHistory) baseEntities.push(cap.entityId);
    if (shownLive || inWatchedRoom) liveEntities.add(cap.entityId);
    else if (keepsHistory) historyOnly.add(cap.entityId);

    if (inWatchedRoom && dev.roomId) {
      const list = roomEntities.get(dev.roomId) ?? [];
      list.push(cap.entityId);
      roomEntities.set(dev.roomId, list);
    }
  }
  // An entity two capabilities share is history-only only when neither is shown.
  for (const eid of liveEntities) historyOnly.delete(eid);
  return { baseEntities, roomEntities, historyOnly };
}
