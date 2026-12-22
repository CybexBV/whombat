/**
 * What a dashboard on the web says needs someone, over the fixture world's Home box: nothing while all is well, each
 * matter with the way to deal with it, broken devices that stay hidden in this browser until there are more, and from
 * when a page is that couldn’t be read again.
 */
import { QueryClient } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxWords } from '@whombat/client/home-box';
import { homeDashboardWords } from '@whombat/client/home-box-app';
import { FAKE_DASHBOARD_IDS } from '@whombat/client/home-box-app/fake';
import { homeAppQueryKey, useHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import {
  type fixtureHomeBoxHub,
  HOME_DASHBOARDS_FIXTURE_KEY,
  HOME_HEALTH_FIXTURE_KEY,
} from '../../app/homeBoxAppFixtures';
import { Providers } from '../../app/providers';
import { type AppServices, createAppServices } from '../../app/services';
import { HomeBoxProvider, useHomeBoxEntries, useHomeHub } from '../homeBoxApp/context';
import { HomeDashboardStart } from './HomeDashboard';

const O = { locale: 'en', timeZone: 'Europe/Amsterdam' };
let client: QueryClient;

afterEach(() => {
  cleanup();
  localStorage.clear();
});

function InHomeBox({ children }: { children: ReactNode }) {
  const hub = useHomeHub();
  const entry = useHomeBoxEntries(hub)[0];
  const connection = hub && entry ? hub.connection(entry.box) : null;
  client = useHomeBoxQueryClient(entry?.box ?? '');
  if (!hub || !entry || !connection) return null;
  return (
    <HomeBoxProvider hub={hub} entry={entry} connection={connection} client={client}>
      {children}
    </HomeBoxProvider>
  );
}

function open(health: string, as: 'owner' | 'member' = 'owner'): AppServices {
  localStorage.setItem(HOME_DASHBOARDS_FIXTURE_KEY, 'family');
  localStorage.setItem(HOME_HEALTH_FIXTURE_KEY, health);
  const app = createAppServices({
    fixtures: { homeBoxes: as, homeJoinMs: 1 },
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } }),
  });
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <InHomeBox>
          <HomeDashboardStart o={O} fallback={null} />
        </InHomeBox>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
    notFoundMode: 'root',
  });
  render(
    <Providers services={app}>
      <RouterProvider router={router} />
    </Providers>,
  );
  return app;
}

const row = (id: string) => document.querySelector<HTMLElement>(`[data-dash-notice-row="${id}"]`);
const shown = (id: string) =>
  waitFor(
    () => {
      const found = row(id);
      if (!found) throw new Error(`no ${id} row yet`);
      return found;
    },
    { timeout: 4_000 },
  );

describe('what a dashboard says needs someone', () => {
  it('says nothing while all is well', async () => {
    open('fine');
    await waitFor(() => expect(document.querySelector('[data-dash-room]')).not.toBeNull(), {
      timeout: 4_000,
    });
    expect(document.querySelector('[data-dash-notice]')).toBeNull();
  });

  it('says control is paused, with Settings only for who may resume it', async () => {
    open('paused');
    const owner = await shown('paused');
    expect(owner.textContent).toContain(homeBoxWords('en').control.pausedTitle);
    expect(owner.querySelector('a')?.getAttribute('href')).toMatch(/\/settings\?section=control$/);
    expect(owner.querySelector('button')).toBeNull();
    cleanup();
    open('paused', 'member');
    expect((await shown('paused')).querySelector('a')).toBeNull();
  });

  it('leads to People and to Rooms, and keeps a hidden row away in this browser', async () => {
    open('attention');
    expect((await shown('joins')).querySelector('a')?.getAttribute('href')).toMatch(/\/people$/);
    const devices = await shown('devices');
    expect(devices.querySelector('a')?.getAttribute('href')).toMatch(/\/rooms$/);
    const hide = devices.querySelector('button');
    expect(hide?.getAttribute('aria-label')).toContain('2 devices');
    await userEvent.click(hide as HTMLButtonElement);
    expect(row('devices')).toBeNull();
    expect(row('joins')).not.toBeNull();
    cleanup();
    open('attention');
    await shown('joins');
    expect(row('devices')).toBeNull();
  });

  it('keeps the keyboard’s place when a row is hidden: on the row that stays, else at the page’s top', async () => {
    open('attention');
    await shown('joins');
    await userEvent.click((await shown('devices')).querySelector('button') as HTMLButtonElement);
    expect(row('joins')?.contains(document.activeElement)).toBe(true);
    cleanup();
    localStorage.clear();
    // A member has no one waiting to join on their page: the card goes with its only row.
    open('attention', 'member');
    await userEvent.click((await shown('devices')).querySelector('button') as HTMLButtonElement);
    expect(document.querySelector('[data-dash-notice]')).toBeNull();
    expect((document.activeElement as HTMLElement).dataset.dashMenu).toBe('');
  });

  it('says from when a page is that couldn’t be read again', async () => {
    const app = open('fine');
    await waitFor(() => expect(document.querySelector('[data-dash-room]')).not.toBeNull(), {
      timeout: 4_000,
    });
    const { session } = (app.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>).app;
    const call = session.call.bind(session);
    session.call = (async (name: string, input: Record<string, unknown>) => {
      if (name === 'dashboard') throw new Error('no answer');
      return call(name as never, input as never);
    }) as typeof session.call;
    await act(async () => {
      await client.refetchQueries({
        queryKey: homeAppQueryKey('dashboard', { id: FAKE_DASHBOARD_IDS.family, page: '' }),
      });
    });
    const stale = await shown('stale');
    expect(stale.textContent).toContain(homeDashboardWords('en').page.failed);
    expect(stale.textContent).toMatch(/\d{2}:\d{2}/);
    session.call = call;
    await userEvent.click(stale.querySelector('button') as HTMLButtonElement);
    await waitFor(() => expect(row('stale')).toBeNull(), { timeout: 4_000 });
  });
});
