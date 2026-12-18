/** How many sessions opened per way in and per app build: kept in memory, one log line a day, nothing about who. */
import { describe, expect, it } from 'vitest';
import type { SessionTransport } from '../direct/transport';
import { ROUTE_COUNT_BUILDS_MAX, SessionRouteCounts, sessionRoute } from './route-counts';

const direct = (network: 'lan' | 'loopback' | 'tailscale' | 'door', door?: 'open'): SessionTransport => ({
  via: 'direct',
  network,
  tls: false,
  page: null,
  ...(door ? { door } : {}),
});

describe('sessionRoute', () => {
  it('tells the five ways in apart', () => {
    expect(sessionRoute({ via: 'relay' })).toBe('relay');
    expect(sessionRoute(undefined)).toBe('relay');
    expect(sessionRoute(direct('lan'))).toBe('lan');
    expect(sessionRoute(direct('loopback'))).toBe('lan');
    expect(sessionRoute(direct('tailscale'))).toBe('tailscale');
    expect(sessionRoute(direct('door'))).toBe('door');
    expect(sessionRoute(direct('door', 'open'))).toBe('open');
  });
});

describe('SessionRouteCounts', () => {
  it('counts per way and per build, logs the day once and starts again', () => {
    const lines: { obj: Record<string, unknown>; msg: string }[] = [];
    let now = Date.parse('2026-12-18T00:00:00Z');
    const counts = new SessionRouteCounts(
      { info: (obj, msg) => lines.push({ obj: obj as never, msg }) },
      () => now,
    );
    counts.opened('open', { platform: 'android', build: 'android 3.359.0 (3590)' });
    counts.opened('open', { platform: 'web', build: '3.359.0' });
    counts.opened('door', { platform: 'web', build: '3.359.0' });
    counts.opened('relay', { platform: 'ios', build: '3.358.0<script>' });
    expect(counts.today().routes).toEqual({ lan: 0, tailscale: 0, door: 1, open: 2, relay: 1 });
    expect(counts.today().builds).toEqual({
      'android 3.359.0 (3590)': { open: 1 },
      'web 3.359.0': { open: 1, door: 1 },
      'ios 3.358.0script': { relay: 1 },
    });
    expect(counts.lastDay()).toBeNull();

    now += 3600_000;
    const day = counts.rollover();
    expect(lines).toHaveLength(1);
    expect(lines[0]?.obj).toMatchObject({ routes: { open: 2, door: 1 }, until: '2026-12-18T01:00:00.000Z' });
    expect(counts.lastDay()).toEqual(day);
    expect(counts.today().routes.open).toBe(0);
    expect(counts.today().since).toBe('2026-12-18T01:00:00.000Z');
  });

  it('counts a device that has not enrolled under its platform alone', () => {
    const counts = new SessionRouteCounts({ info: () => {} });
    for (let i = 0; i < ROUTE_COUNT_BUILDS_MAX + 5; i++)
      counts.opened('open', { platform: 'web', build: `stranger ${i}` }, false);
    counts.opened('open', { platform: 'web', build: '3.359.0' });
    expect(counts.today().routes.open).toBe(ROUTE_COUNT_BUILDS_MAX + 6);
    expect(counts.today().builds).toEqual({
      'web (not enrolled)': { open: ROUTE_COUNT_BUILDS_MAX + 5 },
      'web 3.359.0': { open: 1 },
    });
  });

  it('keeps only so many builds apart; the rest count together', () => {
    const counts = new SessionRouteCounts({ info: () => {} });
    for (let i = 0; i < ROUTE_COUNT_BUILDS_MAX + 5; i++)
      counts.opened('open', { platform: 'web', build: `1.${i}` });
    const builds = counts.today().builds;
    expect(Object.keys(builds)).toHaveLength(ROUTE_COUNT_BUILDS_MAX + 1);
    expect(builds.other).toEqual({ open: 5 });
  });
});
