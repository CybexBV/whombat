import { homeAlarmFresh, homeAppApi } from '@whombat/client/home-box-app';
import { expect, it, vi } from 'vitest';
import { demoHomeApp } from './homeBoxApp';

it('loads the phone demo’s Home and Routines tabs with the same household', async () => {
  const box = demoHomeApp();
  const app = homeAppApi(() => box.connection.session());
  expect((await app.call('plans', {})).goals.length).toBeGreaterThan(0);
  expect((await app.call('rules.decisions', {})).decisions.length).toBeGreaterThan(0);
  expect((await app.call('targets', {})).targets.length).toBeGreaterThan(0);
});

it('checks the rehearsal against the phone clock on each read, including a later refresh', async () => {
  const box = demoHomeApp();
  const api = homeAppApi(() => box.connection.session());
  vi.useFakeTimers({ toFake: ['Date'] });
  try {
    for (const date of ['2026-12-17T10:00:00Z', '2026-12-17T10:01:00Z']) {
      vi.setSystemTime(new Date(date));
      const read = await api.call('alarm', {});
      expect(read.status === 'alarm' && homeAlarmFresh(read, Date.now())).toBe(true);
    }
  } finally {
    vi.useRealTimers();
  }
});
