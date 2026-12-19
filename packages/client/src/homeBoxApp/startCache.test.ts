import { QueryClient } from '@tanstack/react-query';
import { TARGET_CALL_EXAMPLES } from '@whombat/home-api/v2/examples';
import { describe, expect, it, vi } from 'vitest';
import { homeAppQueryKey } from './react';
import {
  clearRememberedHomeRoutes,
  orderHomeBoxReach,
  preferredHomeRouteKey,
  rememberHomeRoute,
} from './routes';
import {
  extractHomeStartSnapshot,
  HOME_START_CACHE_MAX_AGE_MS,
  HOME_START_CACHE_MAX_CHARS,
  readHomeStartSnapshot,
  seedHomeStartCache,
  seedHomeStartSnapshot,
  serializeHomeStartSnapshot,
} from './startCache';

describe('Home start snapshot cache & route ordering', () => {
  it('seeds live start data as fresh and disk snapshots as stale without clobbering live data', () => {
    const qc = new QueryClient();
    const box = '12D3KooWHomeStartTest11111111111111111111111111111111';
    const staleStart = {
      dashboards: { dashboards: [], start: null },
      pause: { paused: true, since: '2026-12-10T00:00:00Z', by: 'Alex' },
      favourites: { items: [] },
    };

    // Hydrate from disk (stale: dataUpdatedAt === 1)
    expect(seedHomeStartCache(qc, staleStart, { stale: true })).toBe(true);
    expect(qc.getQueryState(homeAppQueryKey('dashboards'))?.dataUpdatedAt).toBe(1);
    expect(qc.getQueryData(homeAppQueryKey('pause'))).toEqual(staleStart.pause);
    // Stale disk snapshots are never re-persisted back to disk until live data arrives.
    expect(extractHomeStartSnapshot(qc, box)).toBeNull();

    // Live fast-start replaces stale data with fresh dataUpdatedAt.
    const liveNow = Date.parse('2026-12-11T12:00:00Z');
    const liveStart = {
      dashboards: { dashboards: [], start: null },
      pause: { paused: false, since: null, by: null },
      favourites: { items: [] },
    };
    expect(seedHomeStartCache(qc, liveStart, { nowMs: liveNow })).toBe(true);
    expect(qc.getQueryState(homeAppQueryKey('pause'))?.dataUpdatedAt).toBe(liveNow);
    expect(qc.getQueryData(homeAppQueryKey('pause'))).toEqual(liveStart.pause);

    // Late stale hydration cannot overwrite fresher live data.
    seedHomeStartCache(qc, staleStart, { stale: true });
    expect(qc.getQueryData(homeAppQueryKey('pause'))).toEqual(liveStart.pause);

    // Extraction writes only allowlisted live start data and rejects wrong box / expired snapshots.
    const snap = extractHomeStartSnapshot(qc, box, { api: { major: 2, minor: 18 }, nowMs: liveNow });
    expect(snap).not.toBeNull();
    expect(readHomeStartSnapshot(snap, box, liveNow + 1_000)).toEqual(snap);
    expect(
      readHomeStartSnapshot(snap, '12D3KooWOtherBox111111111111111111111111111111111111', liveNow),
    ).toBeNull();
    expect(readHomeStartSnapshot(snap, box, liveNow + HOME_START_CACHE_MAX_AGE_MS + 1)).toBeNull();
  });

  it('orders cellular routes behind own_link and remembers last working route per network', () => {
    clearRememberedHomeRoutes();
    const box = '12D3KooWRouteOrderTest1111111111111111111111111111111';
    const lan = { route: 'home_network' as const, address: '192.168.1.50', handle: 'h1' };
    const own = { route: 'own_link' as const, host: 'linden.whombat.app' };

    // Wi-Fi keeps LAN first by default.
    expect(orderHomeBoxReach([lan, own], { cellular: false })).toEqual([lan, own]);
    // Cellular moves own_link ahead of LAN while preserving LAN as last fallback.
    expect(orderHomeBoxReach([lan, own], { cellular: true })).toEqual([own, lan]);

    // Remembering own_link on a non-home Wi-Fi puts it first on that Wi-Fi only.
    rememberHomeRoute(box, 'wifi|10.99.0.4', own);
    expect(
      orderHomeBoxReach([lan, own], {
        cellular: false,
        preferredKey: preferredHomeRouteKey(box, 'wifi|10.99.0.4'),
      }),
    ).toEqual([own, lan]);
    expect(
      orderHomeBoxReach([lan, own], {
        cellular: false,
        preferredKey: preferredHomeRouteKey(box, 'wifi|192.168.1.10'),
      }),
    ).toEqual([lan, own]);

    clearRememberedHomeRoutes(box);
    expect(preferredHomeRouteKey(box, 'wifi|10.99.0.4')).toBeNull();
  });

  it('persists and hydrates household targets and plans, and drops targets gracefully when over size cap', () => {
    const qc = new QueryClient();
    const box = '12D3KooWHouseholdCacheTest11111111111111111111111111';
    const liveNow = Date.parse('2026-12-15T12:00:00Z');
    const targetsPage = {
      privacy: 'personal' as const,
      permissions: {
        configure: true,
        diagnose: true,
        manageAccess: true,
        pauseHome: true,
        shareSelf: true,
        policy: 'existing' as const,
      },
      at: '2026-12-15T11:59:58.000Z',
      expires: '2026-12-15T12:00:13.000Z',
      targets: [
        {
          target: 'ht_aaaaaaaaaaaaaaaa',
          revision: 0,
          device: 'lamp-1',
          room: 'living',
          name: 'Reading lamp',
          kind: 'light' as const,
          channels: { power: 'lamp-1.on' },
          state: {
            basis: 'measured' as const,
            source: 'lamp-1.on',
            reading: { kind: 'on' as const, on: true },
            freshness: {
              state: 'fresh' as const,
              at: '2026-12-15T11:59:58.000Z',
              validUntil: '2026-12-15T12:00:28.000Z',
            },
          },
          capabilities: [
            {
              action: 'power' as const,
              value: 'lamp-1.on',
              range: { kind: 'on' as const },
              permission: 'off' as const,
            },
          ],
          unavailable: 'unsupported' as const,
          handover: { state: 'unknown' as const, writer: null },
          dependencies: [],
          decision: null,
          hold: null,
        },
      ],
      next: null,
    };
    const plansPage = { goals: [], plans: [], next: null };

    qc.setQueryData(homeAppQueryKey('dashboards'), { dashboards: [], start: null }, { updatedAt: liveNow });
    qc.setQueryData(
      homeAppQueryKey('targets', { house: true }),
      { pages: [{ page: targetsPage, receivedAt: liveNow }] },
      { updatedAt: liveNow },
    );
    qc.setQueryData(homeAppQueryKey('plans'), plansPage, { updatedAt: liveNow });

    const snap = extractHomeStartSnapshot(qc, box, { api: { major: 2, minor: 18 }, nowMs: liveNow });
    if (!snap) throw new Error('expected extracted snapshot');
    expect(snap.targets).toEqual([targetsPage]);
    expect(snap.plans).toEqual(plansPage);

    const json = serializeHomeStartSnapshot(snap);
    if (!json) throw new Error('expected serialized snapshot');
    const parsed = readHomeStartSnapshot(JSON.parse(json), box, liveNow + 1_000);
    expect(parsed).toEqual(snap);
    if (!parsed) throw new Error('expected parsed snapshot');

    // Hydrate into a fresh QueryClient as stale (dataUpdatedAt === 1), preserving savedAt as receivedAt.
    const fresh = new QueryClient();
    expect(seedHomeStartSnapshot(fresh, parsed, { stale: true })).toBe(true);
    expect(fresh.getQueryState(homeAppQueryKey('targets', { house: true }))?.dataUpdatedAt).toBe(1);
    expect(fresh.getQueryData(homeAppQueryKey('targets', { house: true }))).toEqual({
      pages: [{ page: targetsPage, receivedAt: liveNow }],
    });
    expect(fresh.getQueryState(homeAppQueryKey('plans'))?.dataUpdatedAt).toBe(1);
    expect(fresh.getQueryData(homeAppQueryKey('plans'))).toEqual(plansPage);

    // Oversized targets fall back to saving the rest of the snapshot without targets.
    const huge = {
      ...snap,
      targets: Array.from({ length: Math.ceil(HOME_START_CACHE_MAX_CHARS / 400) }, () => targetsPage),
    };
    const trimmed = serializeHomeStartSnapshot(huge);
    if (!trimmed) throw new Error('expected trimmed snapshot');
    const parsedTrimmed = readHomeStartSnapshot(JSON.parse(trimmed), box, liveNow + 1_000);
    expect(parsedTrimmed?.targets).toBeUndefined();
    expect(parsedTrimmed?.plans).toEqual(plansPage);
    expect(parsedTrimmed?.start.dashboards).toEqual({ dashboards: [], start: null });
  });
});

describe('Home start snapshot clocks', () => {
  it('keeps and restores wall times only: a room’s or dashboard’s read, timed on the steady clock, is never kept or seeded', () => {
    // `Date` is the phone's wall clock and `performance` its steady clock, which counts only within one run of the app.
    vi.useFakeTimers({ toFake: ['Date', 'performance'] });
    try {
      vi.setSystemTime(Date.parse('2026-12-11T12:00:00Z'));
      const wall = Date.now();
      const box = '12D3KooWHomeStartTest11111111111111111111111111111111';
      const page = TARGET_CALL_EXAMPLES.targets.output;
      const live = new QueryClient();
      live.setQueryData(homeAppQueryKey('dashboards'), { dashboards: [], start: null }, { updatedAt: wall });
      live.setQueryData(
        homeAppQueryKey('targets', { house: true }),
        { pages: [{ page, receivedAt: wall }] },
        { updatedAt: wall },
      );
      // The room's and the dashboard's own reads measure time passed on the steady clock.
      live.setQueryData(
        homeAppQueryKey('targets', { room: 'living-room' }),
        { room: 'living-room', pages: [{ page, receivedAt: performance.now() }] },
        { updatedAt: wall },
      );
      live.setQueryData(
        homeAppQueryKey('targets', { all: true }),
        { pages: [{ page, receivedAt: performance.now() }] },
        { updatedAt: wall },
      );

      const snap = extractHomeStartSnapshot(live, box);
      if (!snap) throw new Error('expected extracted snapshot');
      expect(snap.savedAt).toBe(wall);
      expect(snap.targets).toEqual([page]);
      const json = serializeHomeStartSnapshot(snap);
      if (!json) throw new Error('expected serialized snapshot');
      expect(json).not.toContain('receivedAt');

      // In a later run of the app, an hour on by the wall clock.
      vi.setSystemTime(wall + 3_600_000);
      const restored = readHomeStartSnapshot(JSON.parse(json), box);
      if (!restored) throw new Error('expected restored snapshot');
      const qc = new QueryClient();
      expect(seedHomeStartSnapshot(qc, restored, { stale: true })).toBe(true);
      expect(qc.getQueryData(homeAppQueryKey('targets', { house: true }))).toEqual({
        pages: [{ page, receivedAt: wall }],
      });
      expect(qc.getQueryData(homeAppQueryKey('targets', { room: 'living-room' }))).toBeUndefined();
      expect(qc.getQueryData(homeAppQueryKey('targets', { all: true }))).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
