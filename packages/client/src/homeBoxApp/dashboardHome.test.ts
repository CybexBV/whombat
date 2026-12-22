import type { DeviceRow, Overview, RoomCard, RoomPage } from '@whombat/home-api';
import { describe, expect, it } from 'vitest';
import {
  dashHomeGroups,
  dashLightSummary,
  dashRoomIcon,
  dashRoomLamp,
  dashRoomPageCurrent,
  dashRoomPageLamp,
  dashRoomReadings,
} from './dashboardHome';

const room = (id: string, on: number | null): RoomCard => ({
  id,
  name: id,
  floor: 'ground',
  temperature: 21.5,
  devices: 2,
  outside: false,
  facts: on === null ? [] : [{ fact: 'lights', on, of: 2 }],
});
const floors = [
  {
    id: 'ground',
    name: 'Ground floor',
    rooms: [room('Kitchen', 1), room('Living room', 0), room('Hall', null), room('Office', 1)],
  },
];
const tiles: Overview['tiles'] = {
  lights: { on: 2, of: 6, rooms: 2 },
  open: { count: 0, first: null },
  using: null,
  battery: null,
  outside: null,
};

describe('Home’s default dashboard', () => {
  it('groups real rooms in floor order and distinguishes lights off from no lights', () => {
    const groups = dashHomeGroups(
      { floors: [...floors, { id: 'empty', name: 'Empty', rooms: [] }] },
      { locale: 'nl' },
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]?.rooms.map((r) => r.lightsOn)).toEqual([1, 0, null, 1]);
    expect(groups[0]?.rooms.map((r) => r.lightsOf)).toEqual([2, 2, 0, 2]);
    expect(groups[0]?.rooms[0]).toMatchObject({ name: 'Kitchen', temperature: '21,5 °C', page: null });
  });
  it('links the lit rooms, never attributing the home total to a partial set', () => {
    const summary = dashLightSummary({ tiles, floors }, { locale: 'en' });
    expect(summary?.rooms.map((r) => r.name)).toEqual(['Kitchen', 'Office']);
    expect(summary?.title).toBe('2 lights on');
    const part = dashLightSummary({ tiles, floors: [] }, {});
    expect(part).toMatchObject({ on: 2, of: 6, rooms: [] });
    const off = dashLightSummary(
      { tiles: { ...tiles, lights: { on: 0, of: 6, rooms: 0 } }, floors },
      { locale: 'nl' },
    );
    expect(off).toMatchObject({ on: 0, rooms: [], title: 'Alle lampen uit' });
    expect(
      dashLightSummary({ tiles: { ...tiles, lights: { on: 0, of: 0, rooms: 0 } }, floors: [] }, {}),
    ).toBeNull();
  });
  it('does not imply a light without a room is in a known room', () => {
    expect(
      dashLightSummary({ tiles: { ...tiles, lights: { on: 3, of: 6, rooms: 2 } }, floors }, {}),
    ).toMatchObject({ rooms: [], on: 3 });
  });
  it('shortens the blind position next to its icon and keeps the full reading for speech', () => {
    const r = room('Kitchen', 1);
    r.facts.push({ fact: 'blinds', closed: 0 });
    const card = dashHomeGroups({ floors: [{ id: 'one', name: 'One', rooms: [r] }] }, { locale: 'en' })[0]
      ?.rooms[0];
    if (!card) throw Error('Missing room');
    expect(card.spoken).toContain('Blinds open');
    expect(dashRoomReadings(card, { locale: 'en' }).blinds?.text).toBe('Open');
    expect(dashRoomReadings({ ...card, blindPosition: 100 }, { locale: 'nl' }).blinds?.text).toBe('Dicht');
  });
  it('keeps large lighting summaries short in both languages', () => {
    const home = {
      tiles: { ...tiles, lights: { on: 4, of: 6, rooms: 3 } },
      floors: [{ id: 'one', name: 'One', rooms: [room('A', 1), room('B', 2), room('C', 1)] }],
    };
    expect(dashLightSummary(home, { locale: 'nl' })).toMatchObject({
      rooms: [{ room: 'A' }],
      suffix: '+2 meer',
    });
    expect(dashLightSummary(home, { locale: 'en' })?.suffix).toBe('+2 more');
  });
  it('uses decorative room icons for familiar names and a neutral fallback', () => {
    expect(
      ['Keuken', 'Bijkeuken', 'Living room', 'Office 2', 'Slaapkamer', 'Great Hall', 'Collection'].map(
        dashRoomIcon,
      ),
    ).toEqual(['kitchen', 'laundry', 'living', 'office', 'bedroom', 'entry', 'other']);
  });
});

describe('a room card’s bulb', () => {
  const value = (id: string, on: boolean, writable = true) => ({
    id,
    name: 'Power',
    reading: { kind: 'on' as const, on },
    since: null,
    compare: 'matches' as const,
    writable,
    range: { kind: 'on' as const },
  });
  const lampRow = (id: string, more: Partial<DeviceRow> = {}): DeviceRow => ({
    id,
    name: 'Desk lamp',
    room: 'study',
    roomName: 'Study',
    kind: 'light',
    maker: 'knx',
    where: '1/1/30',
    main: value(`${id}.on`, true),
    more: [],
    compare: 'matches',
    ...more,
  });
  const page = (devices: DeviceRow[]): RoomPage => ({
    room: room('study', 1),
    floorName: 'Ground floor',
    tiles: {
      temperature: null,
      humidity: null,
      lights: { on: 1, of: devices.length, since: null },
      power: null,
    },
    groups: devices.length ? [{ group: 'lights', devices }] : [],
  });
  const o = { locale: 'en' };
  /** The study's card while its one light is on. */
  const one = { name: 'Study', lightsOn: 1, lightsOf: 1 };

  it('switches the room’s one lamp, named after the lamp and the room', () => {
    const lamp = dashRoomPageLamp(page([lampRow('desk')]), o);
    expect(dashRoomLamp({ ...one, lamp })).toEqual({
      key: 'desk.on',
      on: true,
      label: 'Desk lamp, Study',
      set: { target: { device: 'desk', control: 'on', value: 'desk.on' }, value: false },
    });
    // It follows the card's own count, so the bulb and the card never disagree.
    expect(dashRoomLamp({ ...one, lightsOn: 0, lamp })).toMatchObject({
      on: false,
      set: { value: true },
    });
  });

  it('switches a lamp that only has a level by that level', () => {
    const level = {
      ...value('desk.level', true),
      reading: { kind: 'number' as const, value: 40, unit: '%' as const },
      range: { kind: 'number' as const, min: 0, max: 100, step: 1, unit: '%' as const },
    };
    const lamp = dashRoomPageLamp(page([lampRow('desk', { main: level })]), o);
    expect(lamp).toMatchObject({ on: true, level: 40, switch: null });
    expect(dashRoomLamp({ ...one, lamp })?.set).toMatchObject({
      target: { value: 'desk.level' },
      value: 0,
    });
  });

  it('is no switch for more lights, an unread room or a lamp that can’t be set from here', () => {
    expect(dashRoomPageLamp(page([lampRow('desk'), lampRow('shelf')]), o)).toBeNull();
    expect(dashRoomPageLamp(page([]), o)).toBeNull();
    expect(dashRoomPageLamp(undefined, o)).toBeNull();
    const read = dashRoomPageLamp(page([lampRow('desk', { main: value('desk.on', true, false) })]), o);
    expect(dashRoomLamp({ ...one, lamp: read })).toBeNull();
    expect(dashRoomLamp(one)).toBeNull();
  });

  it('is no switch once the card counts another light, whatever was read of its room before', () => {
    const lamp = dashRoomPageLamp(page([lampRow('desk')]), o);
    expect(dashRoomLamp({ ...one, lightsOf: 2, lamp })).toBeNull();
    expect(dashRoomLamp({ name: 'Study', lightsOn: 1, lamp })).toBeNull();
  });

  it('is no switch for a lamp that hasn’t said whether it is on', () => {
    const quiet = { ...value('desk.on', false), reading: null };
    expect(dashRoomPageLamp(page([lampRow('desk', { main: quiet })]), o)).toBeNull();
    const level = {
      ...quiet,
      id: 'desk.level',
      range: { kind: 'number' as const, min: 0, max: 100, step: 1, unit: '%' as const },
    };
    expect(dashRoomPageLamp(page([lampRow('desk', { main: level })]), o)).toBeNull();
  });

  it('goes by the room’s own page only while that is current', () => {
    const read = { isFetchedAfterMount: true, isStale: false, isFetching: false, isError: false };
    expect(dashRoomPageCurrent(read)).toBe(true);
    // Read a moment before this screen opened.
    expect(dashRoomPageCurrent({ ...read, isFetchedAfterMount: false })).toBe(true);
    // Read long before, on its way again, or not answered.
    expect(dashRoomPageCurrent({ ...read, isFetchedAfterMount: false, isStale: true })).toBe(false);
    expect(dashRoomPageCurrent({ ...read, isFetching: true })).toBe(false);
    expect(dashRoomPageCurrent({ ...read, isError: true })).toBe(false);
  });
});
