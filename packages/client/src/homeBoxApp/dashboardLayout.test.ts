import { DashboardInput } from '@whombat/home-api/v2';
import { expect, it } from 'vitest';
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

it('creates four private pages, omitting unbound controls and keeping lighting on every page', () => {
  const d = DashboardInput.parse(dashboardWidgetLayout([], 'nl'));
  expect(d.shared).toBe(false);
  expect(d.pages.map((p) => p.title)).toEqual(['Overzicht', 'Woonkamer', 'Buiten', 'Inzichten']);
  expect(d.pages.every((p) => p.bar && p.sections[0]?.kind === 'chips')).toBe(true);
  expect(d.pages[0]?.sections.map((s) => s.kind)).toEqual(['chips', 'favourites', 'health']);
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
