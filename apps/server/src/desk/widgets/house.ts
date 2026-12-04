/**
 * House's own widgets on the screens (Home now, Favourites, Rooms, Cameras): the house as one thing with a page of its
 * own (`house:home`), read from House whatever its devices speak (Home Assistant, a native integration, Apple Home),
 * with the person's own House rights. Read-only: a screen shows the house, it doesn't work it.
 *
 * The page is made here, not by `things.page`: a house has no connection, and a house without Home Assistant has no
 * other page to show it. Its cameras' pictures are House's stills, served by `houseDeskPicture` after the same checks
 * as House's own pictures.
 */
import {
  convertTemp,
  DESK_HOUSE_REF,
  type HouseCapability,
  type HouseOverview,
  type HouseSnapshot,
  type HouseTempUnit,
  type HouseTile,
  type HouseTileRef,
  type HouseViewer,
  projectOverview,
  type ThingImage,
  type ThingPage,
  type ThingPageItem,
  type ThingPageKpi,
  type ThingPagePanel,
  viewerHasHouse,
} from '@whombat/core';
import { eq } from 'drizzle-orm';
import type { ConnectionViewer } from '../../connections/store';
import { houses } from '../../db/schema/index';
import { houseViewerForPrincipal } from '../../house/access';
import { forYouRefsOf } from '../../house/reads';
import { loadHouseSnapshot } from '../../house/snapshot';
import { HOUSE_STILL_REF_PATH, houseCameraImageFor } from '../../house/stills';
import { notFound } from '../../lib/errors';
import type { Services } from '../../services';
import { imageRef, type Picture, readImageRef, thingImage } from '../../things/images';
import { clip, plural } from '../../things/words';
import { buildHouseHaCamerasPanel, buildHouseHaHomeNowPanel, buildHouseHaRoomsPanel } from './house-ha';
import type { WidgetCtx } from './types';

/** The kind the house's page is: its widgets' names and which of them a locked screen leaves out. */
export const HOUSE_DESK_CATALOG = 'house';
/** Favourites on a screen, at most. */
const FAVOURITES_MAX = 24;

const unitLabel = (u: HouseTempUnit) => (u === 'F' ? '°F' : '°C');
const reading1 = (v: number) => v.toFixed(1).replace('-', '−');

export const isHouseRef = (ref: string | undefined): boolean => !!ref?.startsWith('house:');

/** The person's House rights, or null when they have no part of the house (no House, or a member without any). */
async function houseViewerOf(services: Services, viewer: ConnectionViewer): Promise<HouseViewer | null> {
  if (viewer.principal.kind !== 'person') return null;
  const house = await houseViewerForPrincipal(services.db, viewer.burrowId, viewer.principal.id);
  return house && viewerHasHouse(house) ? house : null;
}

/** The house as *Add a widget* lists it, for a person who may see it; null without a house or without rights. */
export async function houseDeskThing(
  services: Services,
  ctx: WidgetCtx,
): Promise<{ ref: string; name: string; catalogId: string } | null> {
  const viewer = await houseViewerOf(services, ctx.viewer).catch(() => null);
  if (!viewer) return null;
  const [house] = await services.db
    .select({ name: houses.name })
    .from(houses)
    .where(eq(houses.burrowId, ctx.viewer.burrowId));
  if (!house) return null;
  return { ref: DESK_HOUSE_REF, name: clip(house.name || 'House', 120), catalogId: HOUSE_DESK_CATALOG };
}

/** A favourite as a line: what it is and how it is now. Doors and locks are private on a locked screen. */
function favouriteItem(tile: HouseTile, unit: HouseTempUnit): ThingPageItem | null {
  switch (tile.kind) {
    case 'room': {
      const right =
        tile.temperature !== null
          ? `${reading1(convertTemp(tile.temperature, tile.tempUnit ?? unit, unit))} ${unitLabel(unit)}`
          : tile.lightsTotal > 0
            ? tile.lightsOn > 0
              ? `${plural(tile.lightsOn, 'light')} on`
              : 'Lights off'
            : '';
      return { id: clip(tile.roomId, 200), title: clip(tile.name, 160), ...(right ? { right } : {}) };
    }
    case 'device': {
      const right = !tile.available
        ? 'Not answering'
        : tile.on === true
          ? 'On'
          : tile.on === false
            ? 'Off'
            : '';
      return {
        id: clip(tile.capabilityId, 200),
        title: clip(tile.name, 160),
        ...(tile.roomName ? { detail: clip(tile.roomName, 120) } : {}),
        ...(right ? { right } : {}),
        ...(!tile.available ? { tone: 'warn' as const } : {}),
        ...(tile.doorKind ? { private: true } : {}),
      };
    }
    case 'scene':
      return {
        id: clip(tile.sceneId, 200),
        title: clip(tile.name, 160),
        detail: clip(tile.roomName ?? 'Whole house', 120),
      };
    case 'door': {
      const right =
        tile.locked === true
          ? 'Locked'
          : tile.locked === false
            ? 'Unlocked'
            : tile.open === true
              ? 'Open'
              : tile.open === false
                ? 'Closed'
                : '';
      return {
        id: clip(tile.capabilityId, 200),
        title: clip(tile.name, 160),
        ...(right ? { right } : {}),
        ...(tile.open === true || tile.locked === false ? { tone: 'warn' as const } : {}),
        private: true,
      };
    }
    case 'technical':
      return { id: 'technical', title: 'Technical', right: plural(tile.deviceCount, 'device') };
    default:
      return null;
  }
}

/** The person's House favourites (their For you), as they show them in House, read-only. */
function favouritesPanel(overview: HouseOverview | null): ThingPagePanel | null {
  if (!overview) return null;
  const items = overview.forYou
    .map((tile) => favouriteItem(tile, overview.temperatureUnit ?? 'C'))
    .filter((i): i is ThingPageItem => i !== null)
    .slice(0, FAVOURITES_MAX);
  if (items.length === 0) return null;
  return { kind: 'list', id: 'favourites', place: 'main', title: 'Favourites', items };
}

/** The house at a glance: lights on and doors open, from what the person may see. */
function figuresPanel(overview: HouseOverview | null): ThingPagePanel | null {
  if (!overview) return null;
  const lightsOn = overview.groups.flatMap((g) => g.rooms).reduce((n, r) => n + r.lightsOn, 0);
  const items: ThingPageKpi[] = [{ key: 'lights', label: 'Lights on', value: String(lightsOn) }];
  // Doors, gates and locks only: an alarm is armed or not, never open.
  const doors = overview.doors?.filter((d) => d.doorKind !== 'alarm') ?? null;
  if (doors) {
    const open = doors.filter((d) => d.open === true || d.locked === false).length;
    items.push({
      key: 'doors',
      label: 'Open',
      value: String(open),
      rest: `/ ${doors.length}`,
      ...(open > 0 ? { tone: 'warn' as const } : {}),
      private: true,
    });
  }
  return { kind: 'kpis', id: 'figures', items };
}

/**
 * The house's page for the screens from `snapshot`: what `viewer` may see of it now, from every source, with
 * `forYou` as their favourites and `cameraImage` signing each camera's picture.
 */
export function houseDeskPageOf(
  snapshot: HouseSnapshot,
  viewer: HouseViewer,
  forYou: readonly HouseTileRef[],
  at: { now: Date; timeZone: string },
  cameraImage: (cap: HouseCapability, alt: string) => ThingImage | undefined,
): ThingPage {
  const overview = projectOverview(snapshot, viewer, forYou);
  const panels = [
    figuresPanel(overview),
    buildHouseHaHomeNowPanel(snapshot, null, at.now, at.timeZone, viewer),
    favouritesPanel(overview),
    buildHouseHaRoomsPanel(snapshot, null, viewer),
    buildHouseHaCamerasPanel(snapshot, null, viewer, cameraImage),
  ].filter((p): p is ThingPagePanel => p !== null);
  // Only the sources behind what this person sees: a member isn't told of a camera system they can't see.
  const down = (overview?.sourcesNotAnswering.length ?? 0) > 0;
  return {
    id: DESK_HOUSE_REF,
    kind: 'connection',
    catalogId: HOUSE_DESK_CATALOG,
    name: clip(snapshot.name || 'House', 120),
    icon: 'home',
    status: down ? 'warn' : 'ok',
    badge: down ? 'Not everything is answering' : 'Running fine',
    facts: [],
    runsOn: null,
    settings: false,
    tabs: [{ key: 'overview', label: 'Summary', panels }],
    actions: [],
    readAt: at.now.toISOString(),
    refreshS: 10,
  };
}

/** The house's page for the person whose screen it is, read from House now. */
export async function houseDeskPage(services: Services, ctx: WidgetCtx): Promise<ThingPage> {
  const viewer = await houseViewerOf(services, ctx.viewer);
  if (!viewer) throw notFound('House');
  const snapshot = await loadHouseSnapshot(services, ctx.viewer.burrowId);
  if (!snapshot) throw notFound('House');
  const forYou = await forYouRefsOf(services.db, snapshot.houseId, ctx.viewer.principal.id, viewer);
  return houseDeskPageOf(snapshot, viewer, forYou, ctx, (cap, alt) =>
    thingImage(
      imageRef(
        { services, row: { id: cap.id }, now: ctx.now },
        { path: HOUSE_STILL_REF_PATH, snapshot: true },
      ),
      alt,
      'wide',
    ),
  );
}

/**
 * A camera's picture on the house's page: only a ref signed for a House still, for a camera this person may see now
 * (their House rights, as House's own pictures check them). Every refusal is the same `not_found`.
 */
export async function houseDeskPicture(
  services: Services,
  viewer: ConnectionViewer,
  ref: string,
): Promise<Picture> {
  const payload = readImageRef(services.custody, ref, services.clock());
  if (!payload || payload.p !== HOUSE_STILL_REF_PATH) throw notFound('Picture');
  const house = await houseViewerOf(services, viewer).catch(() => null);
  if (!house) throw notFound('Picture');
  const still = await houseCameraImageFor(services, viewer.burrowId, house, payload.c).catch(() => null);
  if (!still) throw notFound('Picture');
  return {
    bytes: Buffer.from(still.data, 'base64'),
    contentType: still.contentType as Picture['contentType'],
    etag: still.etag,
    snapshot: true,
  };
}
