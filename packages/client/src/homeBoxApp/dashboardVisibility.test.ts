import type { DashboardValue } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { dashboardContacts, dashboardPlaying, visibleOnDashboard } from './dashboardVisibility';

const contact: DashboardValue = {
  value: 'gate.open',
  name: 'Gate',
  deviceName: 'Gate',
  deviceKind: 'contact',
  room: null,
  control: null,
  reading: { kind: 'open', open: false },
  fresh: true,
};

describe('dashboard visibility', () => {
  it('requires every named contact to report closed recently before hiding', () => {
    const read = (...values: DashboardValue[]) => dashboardContacts({ values }, ['gate.open']);
    expect(read(contact)).toBe(false);
    expect(read()).toBeNull();
    expect(read({ ...contact, fresh: false })).toBeNull();
    expect(read({ ...contact, reading: { kind: 'on', on: false } })).toBeNull();
    expect(read({ ...contact, reading: { kind: 'open', open: true } })).toBe(true);
    expect(dashboardContacts({ values: [contact] }, ['gate.open', 'porch.open'])).toBeNull();
  });
  it('keeps uncertain widgets visible, including stale players and partial lists', () => {
    const stopped = { fresh: true, playback: 'stopped' } as const;
    expect(dashboardPlaying([stopped], false)).toBe(false);
    expect(dashboardPlaying([stopped], true)).toBeNull();
    expect(dashboardPlaying([{ ...stopped, fresh: false }], false)).toBeNull();
    expect(dashboardPlaying([{ ...stopped, playback: 'playing' }], true)).toBe(true);
    const facts = { lights_on: false, health: true, playing: null, contact: false };
    for (const showWhen of ['playing', 'health', undefined] as const)
      expect(visibleOnDashboard({ showWhen }, facts)).toBe(true);
    for (const showWhen of ['contact', 'lights_on'] as const)
      expect(visibleOnDashboard({ showWhen }, facts)).toBe(false);
  });
});
