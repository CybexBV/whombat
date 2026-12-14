// @vitest-environment jsdom
/**
 * A dashboard read one page at a time against the made-up home: each page its own cache entry, the page before
 * standing in while the next is read, pages read ahead, live readings into every page read, and a Home box at 2.14
 * answering every page at once.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { DashboardView } from '@whombat/home-api/v2';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { FAKE_DASHBOARD_IDS } from '../homeBox/fakeDashboards';
import { homeAppApi } from './api';
import { dashResolves } from './dashboards';
import { patchDashboardReadings } from './dashboardsCache';
import { type DashPageAsk, useHomeDashboard, useHomeDashboardPrefetch } from './dashboardsReact';
import { createFakeHomeApp } from './fake';
import { homeAppQueryKey, makeHomeBoxQueryClient } from './react';

const ID = FAKE_DASHBOARD_IDS.family;

function setup(wholeDashboards = false) {
  const fake = createFakeHomeApp({ as: 'owner', dashboards: 'family', wholeDashboards });
  const api = homeAppApi(() => fake.connection.session());
  const asked: unknown[] = [];
  const app = {
    call: ((call: string, input: unknown) => {
      if (call === 'dashboard') asked.push(input);
      return api.call(call as never, input as never);
    }) as typeof api.call,
  };
  const qc = makeHomeBoxQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children);
  return { app, asked, qc, wrapper };
}

const pagesRead = (qc: ReturnType<typeof makeHomeBoxQueryClient>) =>
  qc
    .getQueryCache()
    .findAll({ queryKey: homeAppQueryKey('dashboard') })
    .map((q) => (q.state.data as DashboardView | undefined)?.page);

describe('a dashboard one page at a time', () => {
  it('reads each page once, the page before standing in while the next is read', async () => {
    const h = setup();
    const hook = renderHook(({ ask }: { ask: DashPageAsk }) => useHomeDashboard(h.app, ID, true, ask), {
      wrapper: h.wrapper,
      initialProps: { ask: { page: null } as DashPageAsk },
    });
    await waitFor(() => expect(hook.result.current.data?.page).toBe('home'));
    expect(h.asked).toEqual([{ id: ID }]);

    hook.rerender({ ask: { page: 'kitchen' } });
    // The home page's answer keeps the frame: it says which page it resolves, so the kitchen's sections wait.
    expect(hook.result.current.isPlaceholderData).toBe(true);
    expect(hook.result.current.data?.page).toBe('home');
    expect(dashResolves(hook.result.current.data as DashboardView, 'kitchen')).toBe(false);
    await waitFor(() => expect(hook.result.current.data?.page).toBe('kitchen'));
    const kitchen = hook.result.current.data as DashboardView;
    expect(kitchen.values.map((v) => v.value)).toContain('kitchen-thermostat.temperature');
    expect(kitchen.values.map((v) => v.value)).not.toContain('victron-gx.sun');
    expect(kitchen.dashboard.pages.length).toBeGreaterThan(1);

    // Back home opens from the cache at once.
    hook.rerender({ ask: { page: null } });
    expect(hook.result.current.isPlaceholderData).toBe(false);
    expect(hook.result.current.data?.page).toBe('home');
    expect(h.asked).toEqual([{ id: ID }, { id: ID, page: 'kitchen' }]);
  });

  it('reads a page ahead and puts live readings into every page read', async () => {
    const h = setup();
    const ahead = renderHook(() => useHomeDashboardPrefetch(h.app, ID, true), { wrapper: h.wrapper });
    act(() => ahead.result.current('energy'));
    act(() => ahead.result.current(null));
    await waitFor(() => expect(pagesRead(h.qc).sort()).toEqual(['energy', 'home']));
    // Read again within half a minute: nothing more is asked.
    act(() => ahead.result.current('energy'));
    expect(h.asked).toHaveLength(2);

    const energy = renderHook(() => useHomeDashboard(h.app, ID, true, { page: 'energy' }), {
      wrapper: h.wrapper,
    });
    expect(energy.result.current.data?.page).toBe('energy');
    expect(energy.result.current.isPlaceholderData).toBe(false);

    const reading = { kind: 'number', value: 4321, unit: 'W' } as const;
    act(() => patchDashboardReadings(h.qc, [{ value: 'victron-gx.sun', reading }]));
    const sunIn = (page: string) =>
      (h.qc
        .getQueryCache()
        .findAll({ queryKey: homeAppQueryKey('dashboard') })
        .map((q) => q.state.data as DashboardView)
        .find((v) => v.page === page)
        ?.values.find((v) => v.value === 'victron-gx.sun')?.reading ?? null) as unknown;
    expect(sunIn('home')).toEqual(reading);
    expect(sunIn('energy')).toEqual(reading);
  });

  it('reads the whole dashboard from a Home box at 2.14, and reads nothing ahead', async () => {
    const h = setup(true);
    const ahead = renderHook(() => useHomeDashboardPrefetch(h.app, ID, false), { wrapper: h.wrapper });
    act(() => ahead.result.current('energy'));
    const hook = renderHook(() => useHomeDashboard(h.app, ID), { wrapper: h.wrapper });
    await waitFor(() => expect(hook.result.current.data).toBeDefined());
    const whole = hook.result.current.data as DashboardView;
    expect(whole.page).toBeUndefined();
    expect(dashResolves(whole, 'energy')).toBe(true);
    expect(whole.values.map((v) => v.value)).toEqual(
      expect.arrayContaining(['victron-gx.sun', 'kitchen-thermostat.temperature']),
    );
    expect(h.asked).toEqual([{ id: ID }]);
  });
});
