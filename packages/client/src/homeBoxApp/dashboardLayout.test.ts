import { DashboardInput } from '@whombat/home-api/v2';
import { expect, it } from 'vitest';
import type { DashPickValue } from './dashboardEdit';
import { dashboardWidgetLayout } from './dashboardLayout';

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
