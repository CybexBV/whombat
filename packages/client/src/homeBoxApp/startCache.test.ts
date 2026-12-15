import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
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
  readHomeStartSnapshot,
  seedHomeStartCache,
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
});
