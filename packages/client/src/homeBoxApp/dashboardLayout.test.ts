import { DashboardInput } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import type { DashPickValue } from './dashboardEdit';
import { dashboardEverydayLayout, dashboardWidgetLayout } from './dashboardLayout';

const pick = (device: string, word: string, unit: '°C' | '%', room: string): DashPickValue => ({
  value: `${device}.${word}`,
  name: word,
  device,
  deviceName: device,
  deviceKind: 'sensor',
  room,
  roomName: room,
  reading: { kind: 'number', value: 15, unit },
  range: null,
  writable: false,
});

it('creates private pages with lighting on every one, and no page about a room while no room has anything', () => {
  const d = DashboardInput.parse(dashboardWidgetLayout([], 'nl'));
  expect(d.shared).toBe(false);
  expect(d.pages.map((p) => p.title)).toEqual(['Overzicht', 'Buiten', 'Inzichten']);
  expect(d.pages.every((p) => p.bar && p.sections[0]?.kind === 'chips')).toBe(true);
  expect(d.pages[0]?.sections.map((s) => s.kind)).toEqual(['chips', 'favourites', 'health', 'holds']);
});
it('pairs room sensors and skips commands when picking contacts', () => {
  const door: DashPickValue = {
    ...pick('door', 'open', '%', 'hall'),
    deviceKind: 'contact',
    reading: { kind: 'open', open: true },
  };
  const d = DashboardInput.parse(
    dashboardWidgetLayout([
      door,
      { ...door, value: 'gate.open', device: 'gate', writable: true },
      pick('hall', 'temperature', '°C', 'hall'),
      { ...pick('hall', 'heating', '%', 'hall'), deviceKind: 'climate' },
      pick('garden', 'humidity', '%', 'outside'),
      pick('den', 'temperature', '°C', 'den'),
      pick('den', 'humidity', '%', 'den'),
    ]),
  );
  expect(d.pages[0]?.sections).toContainEqual({ kind: 'open_now', contacts: ['door.open'] });
  expect(d.pages[0]?.sections).toContainEqual({
    kind: 'compare',
    values: ['hall.temperature', 'den.temperature'],
  });
  expect(d.pages[1]?.sections).toContainEqual({
    kind: 'air',
    temperature: 'den.temperature',
    humidity: 'den.humidity',
  });
});

/** A lamp that dims, and a thermostat with its set point, in a room. */
const lamp = (device: string, room: string): DashPickValue => ({
  ...pick(device, 'level', '%', room),
  deviceKind: 'light',
  writable: true,
  range: { kind: 'number', unit: '%', min: 0, max: 100 },
});
const thermostat = (device: string, room: string): DashPickValue[] => [
  { ...pick(device, 'temperature', '°C', room), deviceKind: 'climate' },
  {
    ...pick(device, 'set-to', '°C', room),
    deviceKind: 'climate',
    writable: true,
    range: { kind: 'number', unit: '°C', min: 5, max: 30 },
  },
];
const roomPage = (values: DashPickValue[], players: Parameters<typeof dashboardWidgetLayout>[2] = []) => {
  const page = DashboardInput.parse(dashboardWidgetLayout(values, 'en', players)).pages.find((p) => p.room);
  // The first section is the whole home's lights, as on every page.
  return page && { title: page.title, room: page.room, icon: page.icon, sections: page.sections.slice(1) };
};

describe('the page about one room', () => {
  const kitchen = [
    lamp('kitchen-lamp', 'kitchen'),
    pick('kitchen-air', 'temperature', '°C', 'kitchen'),
    pick('kitchen-air', 'humidity', '%', 'kitchen'),
    ...thermostat('kitchen-heat', 'kitchen'),
  ];

  it('is the living room’s, in both languages, with nothing of another room', () => {
    for (const name of ['Living room', 'Woonkamer']) {
      const own = [lamp('reading-lamp', 'lounge-1'), ...thermostat('living-heat', 'lounge-1')].map((v) => ({
        ...v,
        roomName: name,
      }));
      const page = roomPage([...kitchen, ...own], [{ room: 'kitchen', kind: 'speaker' }]);
      expect(page).toMatchObject({ title: name, room: 'lounge-1', icon: 'sofa' });
      // It has no humidity and no player, so no air card and no player card.
      expect(page?.sections.map((s) => s.kind)).toEqual(['colour_light', 'climate']);
      expect(JSON.stringify(page?.sections)).not.toContain('kitchen');
      expect(page?.sections).toContainEqual(expect.objectContaining({ setpoint: 'living-heat.set-to' }));
    }
  });

  it('is the room with the most to show when there is no living room, or nothing in it', () => {
    const hall = lamp('hall-lamp', 'hall');
    const contact = { ...pick('living-window', 'open', '%', 'living'), deviceKind: 'contact' };
    const page = roomPage([hall, contact, ...kitchen]);
    expect(page).toMatchObject({ title: 'kitchen', room: 'kitchen', icon: 'kitchen' });
    expect(page?.sections.map((s) => s.kind)).toEqual(['air', 'colour_light', 'climate']);
  });

  it('has the player card only for a player in that room; a projection screen isn’t one', () => {
    const values = [lamp('reading-lamp', 'living'), ...kitchen];
    const kinds = (players: Parameters<typeof dashboardWidgetLayout>[2]) =>
      roomPage(values, players)?.sections.map((s) => s.kind);
    expect(kinds([{ room: 'living', kind: 'speaker' }])).toEqual(['media', 'colour_light']);
    expect(kinds([{ room: 'living', kind: 'projection_screen' }])).toEqual(['colour_light']);
    expect(kinds([{ room: 'kitchen', kind: 'speaker' }])).toEqual(['colour_light']);
  });
});

it('uses the everyday layout without making up any bindings or changing sharing', () => {
  const empty = DashboardInput.parse(dashboardEverydayLayout([], 'nl'));
  expect(empty.pages.map((p) => p.title)).toEqual(['Overzicht', 'Huishouden', 'Inzichten']);
  expect(empty.shared).toBe(false);
  expect(empty.pages.every((p) => p.sections[0]?.kind === 'clock')).toBe(true);
  expect(empty.pages[1]?.sections.map((s) => s.kind)).toEqual([
    'clock',
    'heading',
    'calendar',
    'list',
    'heading',
    'timers',
  ]);
  const values: DashPickValue[] = [
    pick('hall', 'temperature', '°C', 'hall'),
    pick('bath', 'humidity', '%', 'bath'),
    {
      ...pick('oven', 'power', '%', 'kitchen'),
      deviceKind: 'power',
      reading: { kind: 'number', value: 200, unit: 'W' },
    },
    {
      ...pick('oven', 'power2', '%', 'kitchen'),
      deviceKind: 'power',
      reading: { kind: 'number', value: 200, unit: 'W' },
    },
    {
      ...pick('grid', 'power', '%', 'kitchen'),
      deviceKind: 'energy',
      reading: { kind: 'number', value: 400, unit: 'W' },
    },
    {
      ...pick('lamp', 'on', '%', 'hall'),
      deviceKind: 'light',
      writable: true,
      reading: { kind: 'on', on: false },
      range: { kind: 'on' },
    },
  ];
  const d = DashboardInput.parse(dashboardEverydayLayout(values));
  const sections = d.pages.flatMap((p) => p.sections);
  expect(sections).toContainEqual(
    expect.objectContaining({ kind: 'tile', value: 'lamp.on', tap: 'control' }),
  );
  expect(sections).toContainEqual(
    expect.objectContaining({ kind: 'distribution', width: 'third', values: ['oven.power'] }),
  );
  expect(sections).toContainEqual(expect.objectContaining({ kind: 'alerts', humidity: 'bath.humidity' }));
});

import { dashboardClockText } from './dashboardWidgets';

it('uses the home date and localises the day boundary on both clock formats', () => {
  const time = new Date('2026-12-16T23:05:00Z');
  const o = { timeZone: 'Europe/Amsterdam', locale: 'en' };
  expect(dashboardClockText(time, o, false)).toMatchObject({
    time: '00:05',
    date: expect.stringContaining('17'),
  });
  expect(dashboardClockText(time, o, true)).toMatchObject({
    time: '12:05',
    period: expect.stringMatching(/am/i),
  });
});
