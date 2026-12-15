/**
 * Bring in on a shared Home box (docs/decisions/home.md HOM-275): besides the Home box's own Home Assistant connection,
 * Home Assistant's folder through the person's own Whombat, which reads it over SSH; the app hands the zip to the Home
 * box and shows what it would bring in. Against the fixture world's made-up Home box and Whombat.
 */
import { QueryClient } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { render, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxWords, homeSetupWords } from '@whombat/client/home-box';
import { fillWords } from '@whombat/client/home-box-app';
import type { FakeMigrationScenario } from '@whombat/client/home-box-app/fake';
import { useHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { HOME_MIGRATION_FIXTURE_KEY } from '../../app/homeBoxAppFixtures';
import { Providers } from '../../app/providers';
import { type AppServices, createAppServices } from '../../app/services';
import { HomeBoxProvider, useHomeBoxEntries, useHomeHub } from '../homeBoxApp/context';
import { BringInPage } from './HomeBringIn';

const S = homeSetupWords('en').bringIn;

function services(migration: FakeMigrationScenario): AppServices {
  localStorage.setItem(HOME_MIGRATION_FIXTURE_KEY, migration);
  return createAppServices({
    fixtures: { homeBoxes: 'owner', homeJoinMs: 1 },
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } }),
  });
}

afterEach(() => {
  localStorage.removeItem(HOME_MIGRATION_FIXTURE_KEY);
});

function InHomeBox({ children }: { children: ReactNode }) {
  const hub = useHomeHub();
  const entry = useHomeBoxEntries(hub)[0];
  const connection = hub && entry ? hub.connection(entry.box) : null;
  const client = useHomeBoxQueryClient(entry?.box ?? '');
  if (!hub || !entry || !connection) return null;
  return (
    <HomeBoxProvider hub={hub} entry={entry} connection={connection} client={client}>
      {children}
    </HomeBoxProvider>
  );
}

function renderBringIn(app: AppServices) {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <InHomeBox>
          <BringInPage owner o={{ locale: 'en' }} w={homeBoxWords('en')} banner={null} />
        </InHomeBox>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
    notFoundMode: 'root',
  });
  return render(
    <Providers services={app}>
      <RouterProvider router={router} />
    </Providers>,
  );
}

/** The element once it is there. */
async function found(selector: string): Promise<HTMLElement> {
  return waitFor(
    () => {
      const el = document.querySelector(selector);
      if (!el) throw new Error(`no ${selector} yet`);
      return el as HTMLElement;
    },
    { timeout: 5_000 },
  );
}

describe('Bring in from Home Assistant’s folder', () => {
  it('reads the folder through the person’s Whombat and shows what it would bring in', async () => {
    const user = userEvent.setup();
    renderBringIn(services('not_started'));
    // The Home box has no Home Assistant connection of its own yet: its folder needs none.
    const choice = await found('[data-home-bring-in-folder]');
    expect(choice.textContent).toContain(
      fillWords(S.fromFolder, { whombat: 'Burrow HQ', name: 'Linden Lane' }),
    );
    const radio = choice.querySelector('input') as HTMLInputElement;
    expect(radio.disabled).toBe(false);
    await user.click(radio);
    await user.click(await found('[data-home-bring-in-read]'));
    const preview = await found('[data-home-bring-in-preview]');
    expect(preview.textContent).toContain('Read from Home Assistant’s folder at');
    expect(document.querySelector('[data-home-bring-in-submit]')).not.toBeNull();
  });
});
