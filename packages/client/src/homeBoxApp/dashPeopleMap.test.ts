import { describe, expect, it } from 'vitest';
import {
  type PeopleMapPin,
  peopleMapKey,
  peopleMapOffset,
  peopleMapPins,
  peopleMapRadius,
  peopleMapView,
} from './dashPeopleMap';
import type { DashPeople } from './dashPeopleReact';

function pin(person: string, latitude: number, longitude: number): PeopleMapPin {
  return {
    person,
    name: person,
    label: person,
    ageMinutes: 0,
    at: '2026-12-21T11:00:00Z',
    point: { latitude, longitude, accuracyM: 8 },
  };
}
const a = pin('me', 52.37, 4.9);
const b = pin('them', 52.38, 4.88);

describe('dashboard map', () => {
  it('keeps preferences separate from positions and other viewers', () => {
    expect(peopleMapKey('home', 'me')).not.toBe(peopleMapKey('home', 'them'));
    expect(peopleMapKey('home', 'me')).not.toBe(peopleMapKey('flat', 'me'));
  });
  it('keeps my private pin with no presence rows and drops missing, stale or unauthorized data', () => {
    const data = {
      person: 'me',
      status: 'empty',
      liveSupported: true,
      live: { locations: [a, b], recipients: [] },
      rows: [],
      sharing: false,
    } as unknown as DashPeople;
    expect(peopleMapPins(data, 'You').map((p) => p.label)).toEqual(['You']);
    expect(peopleMapPins({ ...data, liveError: true }, 'You')).toEqual([]);
    expect(peopleMapPins({ ...data, status: 'offline' }, 'You')).toEqual([]);
    expect(peopleMapPins({ ...data, sharing: true }, 'You')).toHaveLength(1);
    expect(peopleMapPins({ ...data, person: null }, 'You')).toEqual([]);
  });
  it('fits a spread and focuses the selected member as the phone moves', () => {
    const view = peopleMapView([a, b], 340, null, null);
    expect(view?.markers).toHaveLength(2);
    expect(view?.markers.every((m) => m.x > 30 && m.x < 280 && m.y > 50 && m.y < 205)).toBe(true);
    const focused = peopleMapView([a, b], 340, b.person, null);
    expect(focused?.markers[0]).toMatchObject({ pin: b, x: 148, y: 124 });
    expect(focused?.tiles).not.toEqual(
      peopleMapView([a, pin('them', 52.31, 4.95)], 340, b.person, null)?.tiles,
    );
    expect(peopleMapView([], 340, null, null)).toBeNull();
  });
  it('keeps a person on screen when zooming past the group bounds', () => {
    const view = peopleMapView([a, b], 340, null, 18);
    expect(view?.markers[0]).toMatchObject({ pin: a, x: 148, y: 124 });
  });
  it('stacks nearby people and keeps both accessible', () => {
    const same = { ...a, person: 'other' };
    const view = peopleMapView([a, same], 320, same.person, null);
    expect(view?.markers).toHaveLength(1);
    expect(view?.markers[0]?.group).toEqual([same, a]);
  });
  it('fits a household on different continents, including a polar viewport', () => {
    const pins = [pin('north', 84, -10), pin('south', -84, 120)];
    const map = peopleMapView(pins, 320, null, null);
    expect(map?.markers).toHaveLength(2);
    expect(map?.markers.every((m) => m.y >= 50 && m.y < 205)).toBe(true);
  });
  it('wraps the date line and never requests tiles outside the world', () => {
    const view = peopleMapView([pin('a', 0, 179.99), pin('b', 0, -179.99)], 350, null, null);
    expect(view?.zoom).toBeGreaterThan(10);
    expect(view?.markers).toHaveLength(2);
    for (const lat of [-90, 0, 90]) {
      const map = peopleMapView([pin('a', lat, 180)], 390, null, 1);
      expect(map?.tiles.length).toBeGreaterThan(0);
      for (const tile of map?.tiles ?? [])
        expect(tile.url).toMatch(/^https:\/\/tile\.openstreetmap\.org\/1\/[01]\/[01]\.png$/);
    }
  });
});

it('moves a place by the tapped pixel offset, including across the date line', () => {
  const origin = { latitude: 52, longitude: 179.999 };
  const offset = peopleMapOffset(origin, 15, 64, -32);
  expect(offset.longitude).toBeLessThan(-179);
  expect(offset.latitude).toBeGreaterThan(origin.latitude);
  const view = peopleMapView(
    [pin('draft', origin.latitude, origin.longitude), pin('next', offset.latitude, offset.longitude)],
    400,
    'draft',
    15,
  );
  expect(view?.markers[1]).toMatchObject({ x: 242, y: 92 });
  expect(peopleMapOffset(origin, 0, 0, -280).latitude).toBeCloseTo(85.05113);
  expect(peopleMapRadius({ latitude: 0, longitude: 0 }, 15, 100)).toBeCloseTo(20.93, 2);
  expect(peopleMapRadius({ latitude: 60, longitude: 0 }, 15, 100)).toBeCloseTo(41.86, 2);
});
