/**
 * Home's long pages in a home with many rooms and lights, for the web and the phone: which floors of Rooms are open,
 * which rooms have nothing to show, whether Devices compares anything, and what a wall screen shows first. What someone folds or opens is kept on their
 * own device, per home: floor ids and open or folded, nothing else.
 */
import type { DevicesList, Overview } from '@whombat/home-api';
import {
  type HomeDevicesFilter,
  type HomeDevicesView,
  type HomeRoomTileView,
  homeDevicesView,
  homeFloorsView,
} from '../homeBox/views';
import type { HomeViewOptions } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_BIG_HOME_WORDS } from '../i18n/messages/homeBigHome';
import type { SharedTileView } from './householdSetup';

/** The big home's words in a locale. */
export function homeBigHomeWords(locale?: string | null) {
  return clientTree(locale, HOME_BIG_HOME_WORDS);
}

/* Floors --------------------------------------------------------------------------------------------------------- */

/** With more rooms to show than this, only the first floor starts open. */
export const HOME_ROOMS_ALL_OPEN_MAX = 12;

/** Which floors this person opened (true) or folded (false) themselves; the others follow the home's size. */
export type HomeFloorFolds = ReadonlyMap<string, boolean>;

const FOLDS_MAX = 64;

/** The folds kept on this device, from their stored text; anything else reads as none. */
export function readHomeFloorFolds(text: string | null | undefined): HomeFloorFolds {
  if (!text) return new Map();
  try {
    const saved: unknown = JSON.parse(text);
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return new Map();
    return new Map(
      Object.entries(saved)
        .filter((e): e is [string, boolean] => typeof e[1] === 'boolean')
        .slice(0, FOLDS_MAX),
    );
  } catch {
    return new Map();
  }
}

/** The text to keep: only the floors the home still has. */
export function homeFloorFoldsText(folds: HomeFloorFolds, floors: readonly { id: string }[]): string {
  const here = new Set(floors.map((f) => f.id));
  return JSON.stringify(Object.fromEntries([...folds].filter(([id]) => here.has(id)).slice(0, FOLDS_MAX)));
}

export interface HomeFoldFloorView {
  id: string;
  name: string;
  /** “5 rooms”: the rooms its cards show; null on a floor whose rooms have no devices. */
  count: string | null;
  /** “3 lights on”; null while none is. */
  lights: string | null;
  /** It has lights, so it has an All off. */
  hasLights: boolean;
  /** It has cards to fold away. */
  folds: boolean;
  open: boolean;
  rooms: HomeRoomTileView[];
  /** “3 rooms without devices” with those rooms, only for someone who may manage them. */
  empty: { label: string; rooms: { id: string; name: string }[] } | null;
}

/**
 * Rooms' floors: each with its cards, and what its heading says. Rooms without devices aren't cards: whoever may manage
 * rooms gets them as one line, so they can still be opened, renamed or removed, and others don't see them. A home with
 * no devices at all is still being set up and shows every room as it is.
 */
export function homeFoldFloorsView(
  overview: Pick<Overview, 'floors' | 'devices'>,
  who: { manage: boolean; folds: HomeFloorFolds },
  o: HomeViewOptions = {},
): HomeFoldFloorView[] {
  const w = homeBigHomeWords(o.locale).floors;
  const fresh = overview.devices === 0;
  const hasDevices = (room: { devices: number }) => fresh || room.devices > 0;
  // The same floors with only the rooms that have something to show, so their count is of those.
  const shown = new Map(
    homeFloorsView(
      { floors: overview.floors.map((f) => ({ ...f, rooms: f.rooms.filter(hasDevices) })) },
      o,
    ).map((f) => [f.id, f] as const),
  );
  const total = [...shown.values()].reduce((n, f) => n + f.rooms.length, 0);
  const first = shown.keys().next().value;
  return overview.floors.flatMap((floor): HomeFoldFloorView[] => {
    const cards = shown.get(floor.id);
    const empty = who.manage ? floor.rooms.filter((r) => !hasDevices(r)) : [];
    if (!cards && !empty.length) return [];
    const lights = floor.rooms.flatMap((r) => r.facts.filter((x) => x.fact === 'lights'));
    const on = lights.reduce((n, x) => n + x.on, 0);
    const folds = !!cards && !fresh;
    return [
      {
        id: floor.id,
        name: floor.name,
        count: cards?.count ?? null,
        lights: on > 0 ? w.lightsOn(on) : null,
        hasLights: lights.length > 0,
        folds,
        open: !folds || (who.folds.get(floor.id) ?? (total <= HOME_ROOMS_ALL_OPEN_MAX || floor.id === first)),
        rooms: cards?.rooms ?? [],
        empty: empty.length
          ? { label: w.emptyRooms(empty.length), rooms: empty.map((r) => ({ id: r.id, name: r.name })) }
          : null,
      },
    ];
  });
}

/* Devices -------------------------------------------------------------------------------------------------------- */

export interface HomeDevicesListView extends HomeDevicesView {
  /** A listed device is compared with Home Assistant; else the column and each row's word would say nothing. */
  compared: boolean;
}

/** Devices as both apps list them: without Differs while nothing is compared. */
export function homeDevicesListView(
  list: DevicesList,
  filter: HomeDevicesFilter,
  valuesInAll: number | null,
  o: HomeViewOptions = {},
): HomeDevicesListView {
  const view = homeDevicesView(list, filter, valuesInAll, o);
  // While Differs is chosen it stays, so there is a way out of it.
  const compared =
    filter.kind === 'differs' ||
    list.counts.differs > 0 ||
    list.rows.some((r) => r.compare !== 'not_compared');
  return {
    ...view,
    compared,
    chips: compared ? view.chips : view.chips.filter((c) => c.filter.kind !== 'differs'),
  };
}

/* The wall --------------------------------------------------------------------------------------------------------- */

/** A wall with more lights and blinds than this folds the ones that are off or open under one line. */
export const SHARED_TILES_ALL_OPEN_MAX = 12;

export interface SharedWallView {
  /** What is on, blinds that aren't open and what waits for a reading; everything on a wall with few of them. */
  tiles: SharedTileView[];
  /** “78 lights off · 6 blinds open”, with their tiles; null on a wall with few of them. */
  rest: { line: string; tiles: SharedTileView[] } | null;
}

/** A shared screen's tiles as the wall shows them: what is on first, the rest under one line once there are many. */
export function sharedWallView(tiles: readonly SharedTileView[], locale?: string | null): SharedWallView {
  const w = homeBigHomeWords(locale).wall;
  const first = tiles.filter((t) => t.rest === null);
  const rest = tiles.filter((t) => t.rest !== null);
  if (tiles.length <= SHARED_TILES_ALL_OPEN_MAX || !rest.length)
    return { tiles: [...first, ...rest], rest: null };
  const count = (kind: SharedTileView['rest']) => rest.filter((t) => t.rest === kind).length;
  const said = [
    [count('off'), w.lightsOff],
    [count('open'), w.blindsOpen],
    [count('unknown'), w.unknown],
  ] as const;
  return {
    tiles: first,
    rest: { line: said.flatMap(([n, word]) => (n > 0 ? [word(n)] : [])).join(' · '), tiles: rest },
  };
}
