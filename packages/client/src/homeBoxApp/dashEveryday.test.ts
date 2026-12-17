import type { FavouriteRow, HealthList } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import {
  type DashFreshValue,
  dashAgo,
  dashEverydayTitle,
  dashFavouriteTiles,
  dashHealth,
  dashOpenNow,
} from './dashEveryday';

const now = new Date('2026-12-17T18:00:00Z');
const o = { locale: 'en', now, timeZone: 'UTC' };
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();

function contact(
  value: string,
  name: string,
  room: string | null,
  open: boolean | null,
  extra: Partial<DashFreshValue> = {},
): DashFreshValue {
  return {
    value,
    deviceName: name,
    name: 'Open',
    deviceKind: 'contact',
    room,
    reading: open === null ? null : { kind: 'open', open },
    control: null,
    fresh: true,
    observed: ago(2),
    ...extra,
  };
}

const rooms = [
  { room: 'kitchen', name: 'Kitchen', floor: null, lightsOn: 0, lightsTotal: 0 },
  { room: 'garage', name: 'Garage', floor: null, lightsOn: 0, lightsTotal: 0 },
];

describe('Open now', () => {
  it('flags open and unknown contacts and never calls a stale one closed', () => {
    const view = {
      rooms,
      missing: [{ kind: 'value' as const, value: 'gone-sensor.open' }],
      values: [
        contact('kitchen-window.open', 'Kitchen window', 'kitchen', true, { observed: ago(18) }),
        contact('garage-door.open', 'Garage door', 'garage', false, { fresh: false, observed: ago(78) }),
        contact('front-door.open', 'Front door', null, false),
        contact('gate.on', 'Gate', null, null, { reading: { kind: 'on', on: false } }),
        contact('patio.open', 'Patio doors', null, false, { fresh: undefined }),
      ],
    };
    const ids = [
      'front-door.open',
      'garage-door.open',
      'kitchen-window.open',
      'gate.on',
      'patio.open',
      'gone-sensor.open',
    ];
    const out = dashOpenNow(ids, view, o);
    expect(out.attention.map((r) => [r.key, r.state, r.why])).toEqual([
      ['kitchen-window.open', 'open', null],
      ['garage-door.open', 'unknown', 'stale'],
      ['gate.on', 'unknown', 'not_contact'],
      ['patio.open', 'unknown', 'stale'],
      ['gone-sensor.open', 'unknown', 'removed'],
    ]);
    expect(out.attention[0]?.line).toContain('Kitchen');
    expect(out.attention[0]?.line).toContain('18 min');
    expect(out.attention[1]?.line).toContain('16:42');
    expect(out.closed).toBe(1);
    expect(out.monitored).toBe(6);
    expect(out.allClosed).toBeNull();
    expect(out.needsAttention).toBe(true);
    expect(out.all.at(-1)?.key).toBe('front-door.open');
  });

  it('keeps a stale contact’s last known open state visible', () => {
    const view = {
      rooms,
      missing: [],
      values: [contact('a.open', 'Shed door', null, true, { fresh: false })],
    };
    const row = dashOpenNow(['a.open'], view, o).attention[0];
    expect(row?.state).toBe('unknown');
    expect(row?.lastOpen).toBe(true);
    expect(row?.explain).not.toBeNull();
  });

  it('offers “all closed” only when every contact reads closed now', () => {
    const values = [
      contact('a.open', 'A', null, false),
      contact('b.open', 'B', null, false, { observed: ago(5) }),
    ];
    const out = dashOpenNow(['a.open', 'b.open'], { rooms, missing: [], values }, o);
    expect(out.allClosed?.title).toContain('2');
    expect(out.allClosed?.line).toContain('5 min');
    expect(out.needsAttention).toBe(false);
  });
});

describe('Device health', () => {
  const list: Pick<HealthList, 'rows' | 'counts'> = {
    counts: { ok: 36, notResponding: 1, batteryLow: 1, unknown: 0 },
    rows: [
      {
        device: 'motion',
        name: 'Motion sensor',
        room: 'hall',
        roomName: 'Upstairs hall',
        state: 'battery_low',
        since: ago(600),
        lastSeen: ago(1),
        battery: 12,
        reason: 'battery_low',
      },
      {
        device: 'garage-sensor',
        name: 'Garage sensor',
        room: 'garage',
        roomName: 'Garage',
        state: 'not_responding',
        since: ago(78),
        lastSeen: ago(78),
        battery: null,
        reason: 'no_signal',
      },
    ] as HealthList['rows'],
  };

  it('puts devices that stopped responding first, then low batteries', () => {
    const out = dashHealth(list, null, o);
    expect(out.rows.map((r) => r.device)).toEqual(['garage-sensor', 'motion']);
    expect(out.rows[0]?.line).toContain('16:42');
    expect(out.rows[1]?.tail).toBe('12 %');
    expect(out.offline).toBe(1);
    expect(out.lowBattery).toBe(1);
    expect(out.foot).toContain('36');
    expect(out.foot).toContain('38');
    expect(out.clear).toBeNull();
  });

  it('filters by room and folds when clear', () => {
    expect(dashHealth(list, 'garage', o).rows.map((r) => r.device)).toEqual(['garage-sensor']);
    expect(dashHealth(list, null, o).rooms.map((r) => r.room)).toEqual(['garage', 'hall']);
    const clear = dashHealth(
      { rows: [], counts: { ok: 5, notResponding: 0, batteryLow: 0, unknown: 1 } },
      null,
      o,
    );
    expect(clear.clear).toContain('6');
    expect(clear.foot).toContain('1 unknown');
    expect(clear.needsLook).toBe(false);
  });
});

describe('My favourites', () => {
  it('draws the viewer’s own rows in their order, switches and scenes apart', () => {
    const rows: FavouriteRow[] = [
      {
        kind: 'value',
        value: 'floor-lamp.on',
        device: 'floor-lamp',
        deviceName: 'Floor lamp',
        name: 'On',
        deviceKind: 'light',
        room: null,
        roomName: null,
        reading: { kind: 'on', on: true },
        control: { word: 'on', range: { kind: 'on' } },
      },
      { kind: 'scene', scene: 'dinner', name: 'Dinner', room: null, roomName: null },
    ] as FavouriteRow[];
    const tiles = dashFavouriteTiles(rows, o);
    expect(tiles.map((t) => [t.key, t.switch, t.scene, t.on])).toEqual([
      ['value:floor-lamp.on', true, false, true],
      ['scene:dinner', false, true, false],
    ]);
    expect(tiles[1]?.sub).toBe('Scene');
  });
});

describe('words', () => {
  it('takes the dashboard’s own title and says how long ago', () => {
    expect(dashEverydayTitle({ kind: 'open_now', title: 'Before leaving' })).toBe('Before leaving');
    expect(dashEverydayTitle({ kind: 'health' }, { locale: 'nl' })).toBe('Apparaatstatus');
    expect(dashAgo(ago(0), o)).toBe('just now');
    expect(dashAgo(ago(200), o)).toBe('at 14:40');
  });
});
