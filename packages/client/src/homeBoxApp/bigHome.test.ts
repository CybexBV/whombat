/**
 * A home with many rooms and lights: which floors of Rooms start open, what someone's own folds keep, who sees rooms
 * without devices, when Devices speaks of a comparison, and what a wall with many lights shows first.
 */
import type { Overview } from '@whombat/home-api';
import type { SharedTargetsPage } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { buildDevicesList, createFakeHomeState } from '../homeBox/fakeHome';
import {
  HOME_ROOMS_ALL_OPEN_MAX,
  type HomeFloorFolds,
  homeDevicesListView,
  homeFloorFoldsText,
  homeFoldFloorsView,
  readHomeFloorFolds,
  sharedWallView,
} from './bigHome';
import { sharedScreenView } from './householdSetup';

const EN = { locale: 'en' };
const NONE: HomeFloorFolds = new Map();

type RoomSketch = { on?: number; of?: number; devices?: number };
/** A home drawn by its floors: each room with its lights and how many devices it has. */
function home(floors: Record<string, RoomSketch[]>): Pick<Overview, 'floors' | 'devices'> {
  const built = Object.entries(floors).map(([id, rooms]) => ({
    id,
    name: `Floor ${id}`,
    rooms: rooms.map(({ on = 0, of = 0, devices = 2 }, i) => ({
      id: `${id}-${i}`,
      name: `Room ${id}-${i}`,
      floor: id,
      outside: false,
      temperature: null,
      facts: of ? [{ fact: 'lights' as const, on, of }] : [],
      devices,
    })),
  }));
  return { floors: built, devices: built.flatMap((f) => f.rooms).reduce((n, r) => n + r.devices, 0) };
}
const rooms = (n: number, room: RoomSketch = {}) => Array.from({ length: n }, () => room);
const open = (view: ReturnType<typeof homeFoldFloorsView>) => view.filter((f) => f.open).map((f) => f.id);

describe('Rooms’ floors', () => {
  it('opens only the first floor of a home with 53 rooms, and every floor of a small one', () => {
    const big = home({ a: rooms(20), b: rooms(20), c: rooms(13) });
    expect(open(homeFoldFloorsView(big, { manage: true, folds: NONE }, EN))).toEqual(['a']);
    const atMost = home({ a: rooms(HOME_ROOMS_ALL_OPEN_MAX - 1), b: rooms(1) });
    expect(open(homeFoldFloorsView(atMost, { manage: true, folds: NONE }, EN))).toEqual(['a', 'b']);
    const oneMore = home({ a: rooms(HOME_ROOMS_ALL_OPEN_MAX), b: rooms(1) });
    expect(open(homeFoldFloorsView(oneMore, { manage: true, folds: NONE }, EN))).toEqual(['a']);
  });

  it('puts the person’s own choice before both', () => {
    const folds = new Map([
      ['a', false],
      ['c', true],
    ]);
    const big = home({ a: rooms(20), b: rooms(20), c: rooms(13) });
    expect(open(homeFoldFloorsView(big, { manage: false, folds }, EN))).toEqual(['c']);
    const small = home({ a: rooms(2), b: rooms(2) });
    expect(open(homeFoldFloorsView(small, { manage: false, folds }, EN))).toEqual(['b']);
  });

  it('says how many rooms there are and how many lights are on, also while folded', () => {
    const view = homeFoldFloorsView(
      home({ a: rooms(20), b: [{ on: 2, of: 3 }, { on: 1, of: 1 }, { of: 4 }], c: [{ of: 2 }], d: [{}] }),
      { manage: false, folds: NONE },
      EN,
    );
    expect(view.map((f) => [f.count?.slice(0, 2).trim(), f.lights?.[0] ?? null, f.hasLights])).toEqual([
      ['20', null, false],
      ['3', '3', true],
      ['1', null, true],
      ['1', null, false],
    ]);
  });

  it('shows rooms without devices as one line to who may manage them, and to nobody else', () => {
    const o = home({ a: [{ of: 1 }, { devices: 0 }, { devices: 0 }], b: rooms(3, { devices: 0 }) });
    const [first, second] = homeFoldFloorsView(o, { manage: true, folds: NONE }, EN);
    expect(first?.rooms.map((r) => r.id)).toEqual(['a-0']);
    expect(first?.count).toContain('1');
    expect(first?.empty?.label).toContain('2');
    expect(first?.empty?.rooms.map((r) => r.id)).toEqual(['a-1', 'a-2']);
    // Only its heading and the line: nothing to fold.
    expect(second).toMatchObject({ count: null, rooms: [], folds: false, open: true });
    expect(second?.empty?.rooms).toHaveLength(3);
    const others = homeFoldFloorsView(o, { manage: false, folds: NONE }, EN);
    expect(others.map((f) => f.id)).toEqual(['a']);
    expect(others[0]?.empty).toBeNull();
  });

  it('counts a floor to start open by what it shows', () => {
    const o = home({ a: rooms(3, { devices: 0 }), b: rooms(13), c: rooms(2) });
    // The first floor with rooms to show is the one that opens; empty rooms don't make a home big.
    expect(
      homeFoldFloorsView(o, { manage: true, folds: NONE }, EN).map((f) => [f.id, f.folds && f.open]),
    ).toEqual([
      ['a', false],
      ['b', true],
      ['c', false],
    ]);
    const mostlyEmpty = home({ a: rooms(20, { devices: 0 }), b: rooms(3), c: rooms(2) });
    expect(open(homeFoldFloorsView(mostlyEmpty, { manage: false, folds: NONE }, EN))).toEqual(['b', 'c']);
  });

  it('keeps every room of a home without devices, for its first steps', () => {
    const view = homeFoldFloorsView(
      home({ a: rooms(10, { devices: 0 }), b: rooms(10, { devices: 0 }) }),
      { manage: false, folds: NONE },
      EN,
    );
    expect(view.map((f) => [f.rooms.length, f.folds, f.open, f.empty])).toEqual([
      [10, false, true, null],
      [10, false, true, null],
    ]);
  });

  it('keeps floor ids and open or folded, nothing else, and drops floors that are gone', () => {
    const folds = new Map([
      ['a', true],
      ['gone', false],
    ]);
    const text = homeFloorFoldsText(folds, [{ id: 'a' }, { id: 'b' }]);
    expect(JSON.parse(text)).toEqual({ a: true });
    expect([...readHomeFloorFolds(text)]).toEqual([['a', true]]);
    for (const bad of [null, '', 'no', '[true]', '"a"', 'null']) expect(readHomeFloorFolds(bad).size).toBe(0);
    expect([...readHomeFloorFolds('{"a":"yes","b":false}')]).toEqual([['b', false]]);
  });

  it('speaks Dutch', () => {
    const o = home({ a: [{ on: 1, of: 1 }, { devices: 0 }] });
    const [floor] = homeFoldFloorsView(o, { manage: true, folds: NONE }, { locale: 'nl' });
    expect(floor?.lights).toContain('lamp');
    expect(floor?.empty?.label).toContain('apparaten');
  });
});

describe('Devices', () => {
  it('drops Differs and the comparison while no listed device is compared', () => {
    const list = buildDevicesList(
      createFakeHomeState(() => new Date('2026-12-12T14:32:00+01:00')),
      { limit: 200 },
    );
    expect(homeDevicesListView(list, { kind: 'all' }, null, EN).compared).toBe(true);
    const none = {
      ...list,
      counts: { ...list.counts, differs: 0 },
      rows: list.rows.map((r) => ({ ...r, compare: 'not_compared' as const })),
    };
    const view = homeDevicesListView(none, { kind: 'all' }, null, EN);
    expect(view.compared).toBe(false);
    expect(view.chips.map((c) => c.id)).not.toContain('differs');
    // One that is compared brings both back, and so does having chosen Differs: there must be a way out of it.
    const [first, ...others] = none.rows;
    const one = { ...none, rows: first ? [{ ...first, compare: 'matches' as const }, ...others] : [] };
    expect(homeDevicesListView(one, { kind: 'all' }, null, EN).compared).toBe(true);
    const chosen = homeDevicesListView({ ...none, rows: [] }, { kind: 'differs' }, null, EN);
    expect(chosen.chips.find((c) => c.id === 'differs')?.pressed).toBe(true);
  });
});

describe('the wall', () => {
  const NOW = Date.parse('2026-12-12T21:01:30Z');
  type Target = SharedTargetsPage['targets'][number];
  const target = (more: Partial<Target>, i: number): Target => ({
    target: `ht_wall${String.fromCharCode(97 + Math.floor(i / 26), 97 + (i % 26))}aaaaaaaaaa`,
    revision: 1,
    kind: 'light',
    power: 'off',
    percent: null,
    basis: 'measured',
    result: 'unknown',
    end: null,
    controls: ['power'],
    ...more,
  });
  const UNKNOWN: Partial<Target> = { power: 'unknown', basis: 'unknown', controls: [] };
  const blind = (percent: number): Partial<Target> => ({
    kind: 'blind',
    power: 'unknown',
    percent,
    controls: ['position'],
  });
  const tiles = (sketch: Partial<Target>[], pending: ReadonlySet<string> = new Set()) =>
    sharedScreenView({
      kind: 'wall',
      page: {
        privacy: 'shared',
        expires: new Date(NOW + 600_000).toISOString(),
        targets: sketch.map(target),
        next: null,
      },
      receivedAt: NOW,
      localNow: NOW,
      o: EN,
      pending,
    }).tiles;

  it('shows what is on and blinds that aren’t open first, the rest under one line, each with its own number', () => {
    const many = Array.from(
      { length: 90 },
      (_, i): Partial<Target> => (i === 4 || i === 60 ? { power: 'on' } : {}),
    );
    const view = sharedWallView(tiles([...many, blind(100), blind(40), blind(0), UNKNOWN]), 'en');
    expect(view.tiles.map((t) => t.label)).toEqual(['Light 5', 'Light 61', 'Blind 2', 'Blind 3']);
    expect(view.rest?.tiles).toHaveLength(90);
    expect(view.rest?.line.split(' · ').map((part) => Number.parseInt(part, 10))).toEqual([88, 1, 1]);
  });

  it('keeps a light that waits for its reading in sight', () => {
    const many = Array.from({ length: 20 }, () => ({}));
    const waits = tiles(many)[7]?.target ?? '';
    const view = sharedWallView(tiles(many, new Set([waits])), 'en');
    expect(view.tiles.map((t) => t.label)).toEqual(['Light 8']);
    expect(view.rest?.line).toContain('19');
  });

  it('folds nothing on a small wall, with what is on first', () => {
    const view = sharedWallView(tiles([{}, UNKNOWN, { power: 'on' }]), 'en');
    expect(view.rest).toBeNull();
    expect(view.tiles.map((t) => t.label)).toEqual(['Light 3', 'Light 1', 'Light 2']);
  });
});
