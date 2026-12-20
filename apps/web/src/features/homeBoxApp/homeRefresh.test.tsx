/**
 * A page refresh on a Home box (the browser's own reload): the session is set up again while the pages paint the start
 * Home saved last time. Until it opens they show that copy, or that they are reading, and the frame says it is
 * connecting: never another page, an error, “offline” or the places of an older Home box first.
 */
import type { QueryClient } from '@tanstack/react-query';
import { waitFor } from '@testing-library/react';
import { homeBoxWords } from '@whombat/client/home-box';
import {
  extractHomeStartSnapshot,
  homeBoxPath,
  readHomeStartSnapshot,
  serializeHomeStartSnapshot,
} from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type fixtureHomeBoxHub,
  HOME_DASHBOARDS_FIXTURE_KEY,
  HOME_HOUSEHOLD_FIXTURE_KEY,
} from '../../app/homeBoxAppFixtures';
import { fixtureServices, renderApp } from '../../test/renderApp';
import * as webStartCache from './startCache';
import * as warmPool from './warmPool';

const BASE = homeBoxPath(FAKE_HOME_BOX.key);
const W = homeBoxWords('en');
type Hub = ReturnType<typeof fixtureHomeBoxHub>;

afterEach(() => {
  localStorage.removeItem(HOME_DASHBOARDS_FIXTURE_KEY);
  localStorage.removeItem(HOME_HOUSEHOLD_FIXTURE_KEY);
  vi.restoreAllMocks();
});

/** The start copy kept in memory instead of IndexedDB, for the next page of the test. */
function memoryStartCache() {
  let saved: string | null = null;
  vi.spyOn(webStartCache, 'saveWebHomeStartSnapshot').mockImplementation(async (box, qc, options) => {
    const snap = extractHomeStartSnapshot(qc, box, options ?? {});
    if (snap) saved = serializeHomeStartSnapshot(snap);
  });
  vi.spyOn(webStartCache, 'loadWebHomeStartSnapshot').mockImplementation(async (box) =>
    saved ? readHomeStartSnapshot(JSON.parse(saved), box, Date.now()) : null,
  );
  return { saved: () => saved !== null };
}

/** The Home box's own query client on the page now, and every read that failed in it. */
function homeClient() {
  let client: QueryClient | null = null;
  const failed: string[] = [];
  const real = warmPool.useWarmWebHomeQueryClient;
  vi.spyOn(warmPool, 'useWarmWebHomeQueryClient').mockImplementation((...args) => {
    const qc = real(...args);
    if (qc !== client)
      qc.getQueryCache().subscribe((e) => {
        if (e.type === 'updated' && e.action.type === 'error') failed.push(JSON.stringify(e.query.queryKey));
      });
    client = qc;
    return qc;
  });
  return { client: () => client, failed };
}

/** The fixture's connection, held `connecting` until `open`. */
function connectingConnection(hub: Hub) {
  const inner = hub.connection(FAKE_HOME_BOX.key);
  if (!inner) throw new Error('no fixture connection');
  const openState = inner.state();
  let current: ReturnType<typeof inner.state> = { phase: 'connecting' };
  const listeners = new Set<() => void>();
  const wrapped: typeof inner = {
    ...inner,
    state: () => current,
    session: () => (current.phase === 'open' ? inner.session() : null),
    subscribe(listener) {
      listeners.add(listener);
      const off = inner.subscribe(listener);
      return () => {
        listeners.delete(listener);
        off();
      };
    },
  };
  hub.connection = (box) => (box === FAKE_HOME_BOX.key ? wrapped : null);
  return () => {
    current = openState;
    for (const l of [...listeners]) l();
  };
}

const shown = (selector: string) =>
  [...document.querySelectorAll(selector)].filter((el) => !el.closest('[style*="display: none"]'));

/** Everything the page shows on the way, checked on each change. */
function watchPage() {
  const seen = {
    dashboard: false,
    lostDashboard: false,
    alerts: [] as string[],
    places: [] as string[],
    offline: false,
  };
  const check = () => {
    seen.offline ||= document.querySelector('[data-household-notice="offline"]') !== null;
    const dashboard = shown('[data-dash]').length > 0;
    if (seen.dashboard && !dashboard) seen.lostDashboard = true;
    seen.dashboard ||= dashboard;
    for (const alert of shown('[role="alert"]')) seen.alerts.push(alert.textContent ?? '');
    const places = [...document.querySelectorAll('[data-nav]')]
      .map((a) => a.getAttribute('data-nav'))
      .join(' ');
    if (places && seen.places.at(-1) !== places) seen.places.push(places);
  };
  const observer = new MutationObserver(check);
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  return { seen, check, stop: () => observer.disconnect() };
}

/** An earlier visit that saves the start copy, then the refresh of `path` with the session still connecting. */
async function refresh(path: string) {
  const cache = memoryStartCache();
  const home = homeClient();
  const earlier = renderApp(BASE, fixtureServices({ homeBoxes: 'owner' }));
  await waitFor(() => expect(cache.saved()).toBe(true), { timeout: 3000 });
  earlier.unmount();

  const services = fixtureServices({ homeBoxes: 'owner' });
  const open = connectingConnection(services.homeBoxes as Hub);
  home.failed.length = 0;
  const page = watchPage();
  const view = renderApp(path, services);
  page.check();
  return { client: home.client, page, failed: home.failed, open, view };
}

const reads = (qc: QueryClient | null, call: string) =>
  qc
    ?.getQueryCache()
    .findAll({ predicate: (q) => (q.queryKey[2] as { call?: string } | undefined)?.call === call }) ?? [];

describe('a page refresh while the Home box connects', () => {
  it('keeps Home’s start dashboard from the saved copy until the session opens', async () => {
    localStorage.setItem(HOME_DASHBOARDS_FIXTURE_KEY, 'family');
    const { client, page, failed, open, view } = await refresh(BASE);
    await waitFor(() => expect(shown('[data-dash]')).toHaveLength(1));
    expect(document.querySelector('[data-home-connection="connecting"]')).not.toBeNull();
    // The dashboard's menu reads the list: the read waits for the session instead of failing.
    await waitFor(() =>
      expect(reads(client(), 'dashboards').some((q) => q.state.fetchStatus === 'fetching')).toBe(true),
    );
    expect(page.seen.lostDashboard).toBe(false);
    expect(page.seen.alerts).toEqual([]);

    open();
    await waitFor(() => expect(document.querySelector('[data-home-connection]')).toBeNull());
    await waitFor(() =>
      expect(reads(client(), 'dashboards').every((q) => q.state.fetchStatus === 'idle')).toBe(true),
    );
    page.stop();
    expect(shown('[data-dash]')).toHaveLength(1);
    expect(page.seen.lostDashboard).toBe(false);
    expect(page.seen.alerts).toEqual([]);
    expect(failed).toEqual([]);
    // The places came once, the household's: never an older Home box's first.
    expect(page.seen.places).toHaveLength(1);
    expect(page.seen.places[0]).toContain('rooms');
    view.unmount();
  });

  it('shows Home’s saved copy as of when it was read, not as offline, while the session connects', async () => {
    localStorage.setItem(HOME_HOUSEHOLD_FIXTURE_KEY, 'ready');
    const { page, failed, open, view } = await refresh(BASE);
    await waitFor(() => expect(document.querySelector('[data-household-stamp="cached"]')).not.toBeNull());
    expect(document.querySelector('[data-household-notice="offline"]')).toBeNull();

    open();
    await waitFor(() => expect(document.querySelector('[data-household-stamp="live"]')).not.toBeNull());
    page.stop();
    // Nor while the open session reads it again.
    expect(page.seen.offline).toBe(false);
    expect(page.seen.alerts).toEqual([]);
    expect(failed).toEqual([]);
    view.unmount();
  });

  it('says Rooms is connecting, not that it can’t reach the Home box, until the session opens', async () => {
    const { page, failed, open, view } = await refresh(`${BASE}/rooms`);
    const state = await waitFor(() => {
      const el = document.querySelector('[data-home-link]');
      if (!el) throw new Error('no header yet');
      return el;
    });
    expect(state.textContent).toContain(W.section.connectingState);
    expect(state.textContent).not.toContain(W.section.unreachableState);

    open();
    await waitFor(() => expect(document.querySelector('[data-home-link="connected"]')).not.toBeNull());
    page.stop();
    expect(page.seen.alerts).toEqual([]);
    expect(failed).toEqual([]);
    view.unmount();
  });
});
