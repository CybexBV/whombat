import type { Overview, RoomCard } from '@whombat/home-api';
import { describe, expect, it } from 'vitest';
import { dashHomeGroups, dashLightSummary, dashRoomIcon, dashRoomReadings } from './dashboardHome';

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
