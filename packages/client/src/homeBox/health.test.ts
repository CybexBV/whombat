import type { HealthRow } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { createFakeHomeHealth } from './fakeHealth';
import { buildDevicesList, createFakeHomeState } from './fakeHome';
import {
  homeHealthCardView,
  homeHealthLine,
  homeHealthMark,
  homeHealthNeedsLook,
  homeHealthPages,
  homeHealthRooms,
  homeHealthSpoken,
} from './health';

const NOW = new Date('2026-12-12T14:32:00Z');
const o = { now: NOW, timeZone: 'UTC', locale: 'en-GB' };
const nl = { ...o, locale: 'nl-NL' };

const row = (over: Partial<HealthRow>): HealthRow => ({
  device: 'd',
  name: 'Device',
  room: 'garden',
  roomName: 'Garden',
  state: 'battery_low',
  since: '2026-12-12T12:15:00Z',
  lastSeen: '2026-12-12T12:15:00Z',
  battery: 12,
  reason: 'Battery at 12%',
  ...over,
});

describe('device health', () => {
  it('is spoken from Home API 2.8 only', () => {
    expect(homeHealthSpoken({ major: 2, minor: 7 })).toBe(false);
    expect(homeHealthSpoken({ major: 2, minor: 8 })).toBe(true);
    expect(homeHealthSpoken(null)).toBe(false);
  });

  it('marks a row only while it needs a look', () => {
    const base = { since: NOW.toISOString(), lastSeen: null, reason: null };
    expect(homeHealthMark({ ...base, state: 'ok', battery: 80 }, o)).toBeNull();
    expect(homeHealthMark({ ...base, state: 'unknown', battery: null }, o)).toBeNull();
    expect(homeHealthMark(undefined, o)).toBeNull();
    expect(homeHealthMark({ ...base, state: 'not_responding', battery: null }, o)?.state).toBe(
      'not_responding',
    );
    const low = homeHealthMark({ ...base, state: 'battery_low', battery: 12 }, o);
    expect(low?.state).toBe('battery_low');
    expect(low?.label).toContain('12');
  });

  it('says on the page since when, last seen only when it differs, and the box’s reason', () => {
    const quiet = homeHealthLine(
      {
        state: 'not_responding',
        since: '2026-12-12T12:15:00Z',
        lastSeen: '2026-12-10T09:00:00Z',
        battery: null,
        reason: 'No reading for 2 hours',
      },
      o,
    );
    expect(quiet?.text).toContain('12:15');
    expect(quiet?.text).toContain('Thursday');
    expect(quiet?.reason).toBe('No reading for 2 hours');
    const same = homeHealthLine(
      {
        state: 'not_responding',
        since: '2026-12-12T12:15:00Z',
        lastSeen: '2026-12-12T12:15:00Z',
        battery: null,
        reason: 'x',
      },
      o,
    );
    expect(same?.text.match(/12:15/g)).toHaveLength(1);
    // A battery with its percent says it in the line; without one the box's words say why.
    const low = homeHealthLine(
      { state: 'battery_low', since: NOW.toISOString(), lastSeen: null, battery: 12, reason: 'r' },
      o,
    );
    expect(low?.text).toContain('12');
    expect(low?.reason).toBeNull();
    expect(
      homeHealthLine(
        { state: 'battery_low', since: NOW.toISOString(), lastSeen: null, battery: null, reason: 'r' },
        o,
      )?.reason,
    ).toBe('r');
    expect(
      homeHealthLine(
        { state: 'ok', since: NOW.toISOString(), lastSeen: null, battery: null, reason: null },
        o,
      ),
    ).toBeNull();
  });

  it('lists not responding first on the card, and only when the counts say so', () => {
    const counts = { ok: 3, notResponding: 1, batteryLow: 2, unknown: 1 };
    expect(homeHealthNeedsLook({ ...counts, notResponding: 0, batteryLow: 0 })).toBe(false);
    expect(homeHealthCardView({ ...counts, notResponding: 0, batteryLow: 0 }, null, o)).toBeNull();
    const card = homeHealthCardView(
      counts,
      {
        counts,
        rows: [
          row({ device: 'a' }),
          row({ device: 'b', state: 'not_responding', battery: null, room: null, roomName: null }),
          row({ device: 'c', battery: 20 }),
        ],
      },
      o,
    );
    expect(card?.rows.map((r) => r.device)).toEqual(['b', 'a', 'c']);
    expect(card?.rows[0]?.detail).toContain('12:15');
    expect(card?.sub).toContain('1');
    expect(card?.sub).toContain('2');
    expect(homeHealthCardView(counts, null, nl)?.title).not.toBe(card?.title);
  });

  it('joins pages once each, and counts rooms', () => {
    const counts = { ok: 0, notResponding: 1, batteryLow: 2, unknown: 0 };
    const list = homeHealthPages([
      { rows: [row({ device: 'a' }), row({ device: 'b' })], total: 3, counts, next: 'p2' },
      { rows: [row({ device: 'b' }), row({ device: 'c', room: 'kitchen' })], total: 3, counts, next: null },
    ]);
    expect(list?.rows.map((r) => r.device)).toEqual(['a', 'b', 'c']);
    expect(list?.next).toBeNull();
    const rooms = homeHealthRooms(list?.rows ?? []);
    expect(rooms.get('garden')).toBe(2);
    expect(rooms.get('kitchen')).toBe(1);
  });
});

describe('the made-up home’s health', () => {
  const state = createFakeHomeState(() => NOW);
  const health = createFakeHomeHealth({
    now: () => NOW,
    read: async (_call, input) => buildDevicesList(state, input as never),
  });

  it('answers health not responding first, paged, and marks every device', async () => {
    const first = await health.answer('health', { limit: 1 });
    expect(first?.rows[0]?.state).toBe('not_responding');
    const weather = state.devices.find((d) => d.id === 'garden-weather');
    expect(weather?.values.map((v) => v.since)).toEqual([first?.rows[0]?.lastSeen, first?.rows[0]?.lastSeen]);
    expect(first?.next).not.toBeNull();
    const rest = await health.answer('health', { limit: 50, after: first?.next ?? undefined });
    expect(rest?.rows.every((r) => r.state === 'battery_low')).toBe(true);
    expect(first?.counts.notResponding).toBe(1);
    expect(first?.counts.batteryLow).toBe(2);
    expect(health.answer('overview', {})).toBeNull();
    const list = health.decorate('devices', buildDevicesList(state, { limit: 200 } as never)) as {
      rows: { health?: unknown }[];
    };
    expect(list.rows.every((r) => r.health)).toBe(true);
  });
});
