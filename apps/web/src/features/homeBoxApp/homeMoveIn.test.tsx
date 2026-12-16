/**
 * The familiar move-in on a Home box speaking Home API 2.22: each person's start screen right after Bring in, where each
 * thing stands with the owner's compatibility switch, Bring in from a Whombat's folder, and a dashboard light Home
 * reaches only through Home Assistant. Against the fixture world's made-up Home box and Whombat
 * (`@whombat/client/home-box-app/fake`), as its owner, an admin or a member.
 */
import { QueryClient } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { render, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { FakeMigrationScenario } from '@whombat/client/home-box-app/fake';
import { FAKE_DASHBOARD_IDS } from '@whombat/client/home-box-app/fake';
import { useHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { type ReactNode, useEffect, useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { HOME_DASHBOARDS_FIXTURE_KEY, HOME_MIGRATION_FIXTURE_KEY } from '../../app/homeBoxAppFixtures';
import { Providers } from '../../app/providers';
import { type AppServices, createAppServices } from '../../app/services';
import { HomeDashboardPage } from '../homeDashboards/HomeDashboard';
import { HomeBoxProvider, useHomeBoxEntries, useHomeBoxHere, useHomeHub } from './context';
import { HomeMigratePage } from './HomeMigratePage';

const O = { locale: 'en', timeZone: 'Europe/Amsterdam' };

function services(
  as: 'owner' | 'admin' | 'member',
  migration: FakeMigrationScenario,
  dashboards: 'none' | 'family' = 'none',
): AppServices {
  localStorage.setItem(HOME_MIGRATION_FIXTURE_KEY, migration);
  localStorage.setItem(HOME_DASHBOARDS_FIXTURE_KEY, dashboards);
  return createAppServices({
    fixtures: { homeBoxes: as, homeJoinMs: 1 },
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } }),
  });
}

afterEach(() => {
  localStorage.removeItem(HOME_MIGRATION_FIXTURE_KEY);
  localStorage.removeItem(HOME_DASHBOARDS_FIXTURE_KEY);
});

function renderIn(app: AppServices, ui: ReactNode, at = '/') {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => ui }),
    history: createMemoryHistory({ initialEntries: [at] }),
    notFoundMode: 'root',
  });
  return render(
    <Providers services={app}>
      <RouterProvider router={router} />
    </Providers>,
  );
}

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

const migrate = (as: 'owner' | 'admin' | 'member', scenario: FakeMigrationScenario, at: string) =>
  renderIn(
    services(as, scenario),
    <InHomeBox>
      <HomeMigratePage />
    </InHomeBox>,
    at,
  );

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

const enabled = async (selector: string) =>
  waitFor(
    () => {
      const el = document.querySelector(selector) as HTMLButtonElement | null;
      if (!el || el.disabled) throw new Error(`${selector} isn't ready`);
      return el;
    },
    { timeout: 5_000 },
  );

const checked = (selector: string) => (document.querySelector(selector) as HTMLInputElement | null)?.checked;

describe('the start screens', () => {
  it('recommends the owner’s own start, copies it for them alone and shows it before the rest of the move', async () => {
    const user = userEvent.setup();
    migrate('owner', 'choose', '/?starts=true');
    const pick = (await found('[data-home-move-in-start-pick]')) as HTMLSelectElement;
    expect(pick.value).toBe('dashboard-wall');
    expect(checked('[data-home-move-in-layout="familiar"] input')).toBe(true);
    await found('[data-home-move-in-copy="dashboard-wall"]');
    // Private by default: sharing it is the owner's own tick.
    expect(checked('[data-home-move-in-share-yours]')).toBe(false);
    expect(checked('[data-home-move-in-household]')).toBe(false);

    await user.click(await enabled('[data-home-migrate-continue]'));
    const familiar = await found('[data-home-move-in-familiar]');
    expect(familiar.querySelectorAll('li').length).toBeGreaterThan(0);
    // It became their start, so Open it now opens Home itself.
    const open = await found('[data-home-move-in-open]');
    expect(open.getAttribute('href')).not.toContain('/dashboards/');
    expect(document.querySelector('[data-home-move-in="starts-done"] [role="status"]')).not.toBeNull();

    // The rest of the move comes after: Home's AI, nothing ticked away.
    await user.click(await enabled('[data-home-migrate-continue]'));
    await found('[data-home-move-ai="start"]');
    expect(checked('[data-home-move-ai-part="answers"]')).toBe(true);
  });

  it('takes another start the owner picks, and doesn’t copy one Home brought in before a second time', async () => {
    const user = userEvent.setup();
    migrate('owner', 'choose', '/?starts=true');
    const pick = (await found('[data-home-move-in-start-pick]')) as HTMLSelectElement;
    await user.selectOptions(pick, 'lovelace');
    expect(pick.value).toBe('lovelace');
    // The recommendation is now the owner's choice, and the other dashboard isn't copied.
    await waitFor(() =>
      expect(document.querySelector('[data-home-move-in-copy="dashboard-wall"]')).toBeNull(),
    );
    expect(document.querySelector('[data-home-move-in-copy="lovelace"]')).toBeNull();
    await user.click(await enabled('[data-home-migrate-continue]'));
    await found('[data-home-move-ai="start"]');
    expect(document.querySelector('[data-home-move-in="starts-done"]')).toBeNull();
  });

  it('asks Home’s AI to improve the layout with only the dashboards ticked', async () => {
    const user = userEvent.setup();
    migrate('owner', 'choose', '/?starts=true');
    await user.click(await found('[data-home-move-in-layout="improve"] input'));
    await found('[data-home-move-in-ai-next]');
    await user.click(await enabled('[data-home-migrate-continue]'));
    await found('[data-home-move-in="starts-done"] [data-home-move-in-ai-next]');
    await user.click(await enabled('[data-home-migrate-continue]'));
    await found('[data-home-move-ai="start"]');
    expect(checked('[data-home-move-ai-part="dashboards"]')).toBe(true);
    expect(checked('[data-home-move-ai-part="answers"]')).toBe(false);
    expect(checked('[data-home-move-ai-part="automations"]')).toBe(false);
  });

  it('starts fresh without copying anything', async () => {
    const user = userEvent.setup();
    migrate('owner', 'choose', '/?starts=true');
    await user.click(await found('[data-home-move-in-layout="fresh"] input'));
    await waitFor(() => expect(document.querySelector('[data-home-move-in-yours]')).toBeNull());
    await user.click(await enabled('[data-home-migrate-continue]'));
    await found('[data-home-move-ai="start"]');
  });
});

describe('where each thing stands', () => {
  it('filters the rows, opens one’s reasons, and switches compatibility on only after the owner’s yes', async () => {
    const user = userEvent.setup();
    migrate('owner', 'shadow', '/?status=true');
    await found('[data-home-move-in-summary]');
    await found('[data-home-move-in-row]');
    const all = document.querySelectorAll('[data-home-move-in-row]').length;

    await user.click(await found('[data-home-move-in-state="native"]'));
    await waitFor(() => {
      const states = [...document.querySelectorAll('[data-home-move-in-row]')].map((r) =>
        r.getAttribute('data-home-move-in-row-state'),
      );
      expect(states.length).toBeGreaterThan(0);
      expect(states.length).toBeLessThan(all);
      expect(new Set(states)).toEqual(new Set(['native']));
    });
    await user.click(await found('[data-home-move-in-filter="all"]'));
    await waitFor(() => expect(document.querySelectorAll('[data-home-move-in-row]').length).toBe(all));

    const head = (await found('[data-home-move-in-row] button[aria-expanded]')) as HTMLButtonElement;
    await user.click(head);
    expect(head.getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById(head.getAttribute('aria-controls') ?? '')).not.toBeNull();

    // Off by default; the switch asks first, and No sends nothing.
    await found('[data-home-move-in-compat="off"]');
    await user.click(await found('[data-home-move-in-compat-on]'));
    await user.click(await enabled('[data-home-move-in-compat-yes]'));
    await found('[data-home-move-in-compat="on"]');
    // Pause is one press, without a question.
    await user.click(await enabled('[data-home-move-in-compat-off]'));
    await found('[data-home-move-in-compat="off"]');
  });

  it('shows an admin where compatibility stands, without the owner’s switch', async () => {
    migrate('admin', 'shadow', '/?status=true');
    await found('[data-home-move-in-compat="off"]');
    expect(document.querySelector('[data-home-move-in-compat-on]')).toBeNull();
    expect(document.querySelector('[data-home-move-in-compat-off]')).toBeNull();
  });

  it('tells a member the move is an owner’s or admin’s', async () => {
    migrate('member', 'shadow', '/?status=true');
    await found('[data-home-migrate="not-yours"]');
    expect(document.querySelector('[data-home-move-in="status"]')).toBeNull();
  });

  it('opens the breakdown and the start screens from where the move stands', async () => {
    const user = userEvent.setup();
    migrate('owner', 'choose', '/');
    await user.click(await found('[data-home-move-in-entry-open]'));
    await found('[data-home-move-in="status"]');
    await user.click(await found('[data-home-move-in-back]'));
    await user.click(await found('[data-home-move-in-entry-starts]'));
    await found('[data-home-move-in="starts"]');
  });
});

describe('Bring in from a Whombat’s folder', () => {
  it('reads the connection by itself and a folder only on Read it, saying which sources it read', async () => {
    const user = userEvent.setup();
    migrate('owner', 'bring_in', '/');
    await found('[data-home-migrate-group="devices"]');
    await found('[data-home-move-in-sources]');
    expect(checked('[data-home-move-in-source="live"]')).toBe(true);
    await user.click(await found('[data-home-move-in-source="both"]'));
    expect(checked('[data-home-move-in-source="both"]')).toBe(true);
    // Nothing is read until Read it.
    expect(document.querySelector('[data-home-move-in-from-files]')).toBeNull();
    await user.click(await enabled('[data-home-move-in-read]'));
    await found('[data-home-move-in-from-files] li');
  });
});

/** Switches compatibility on as the owner before the dashboard shows, as the status page's yes would. */
function CompatibilityOn({ children }: { children: ReactNode }) {
  const here = useHomeBoxHere();
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!here?.app || on) return;
    void here.app.call('migration.compatibility', { enabled: true }).then(() => setOn(true));
  }, [here?.app, on]);
  return on ? children : null;
}

function Dashboard({ id = FAKE_DASHBOARD_IDS.evening, page }: { id?: string; page?: string }) {
  const here = useHomeBoxHere();
  return here && here.state.phase === 'open' ? (
    <HomeDashboardPage here={here} id={id} pageKey={page ?? null} o={O} />
  ) : null;
}

describe('a dashboard light Home reaches through Home Assistant', () => {
  it('shows how it goes, and only explicit On and Off once the owner switched compatibility on', async () => {
    const user = userEvent.setup();
    renderIn(
      // Shadow holds every control, so the move is at Choose here.
      services('owner', 'choose', 'family'),
      <InHomeBox>
        <CompatibilityOn>
          <Dashboard />
        </CompatibilityOn>
      </InHomeBox>,
    );
    const lamp = await found('[data-dash-light="bedroom-lamp.on"][data-dash-light-moved]');
    expect(lamp.querySelector('[data-dash-light-via]')?.textContent).toBeTruthy();
    // The reading lamp is Home's own, and stays the card it was.
    expect(
      document.querySelector('[data-dash-light="living-reading-lamp.on"][data-dash-light-moved]'),
    ).toBeNull();
    const reading = () =>
      document.querySelector('[data-dash-light="bedroom-lamp.on"] small:not([data-dash-light-via])')
        ?.textContent;
    const before = reading();
    await user.click(await enabled('[data-dash-light="bedroom-lamp.on"] [data-dash-light-on]'));
    // Home Assistant confirmed it: the card shows the new reading, and Off stays a press of its own.
    await waitFor(() => expect(reading()).not.toBe(before), { timeout: 5_000 });
    expect(await enabled('[data-dash-light="bedroom-lamp.on"] [data-dash-light-off]')).not.toBeNull();
  });

  it('offers no On and Off through Home Assistant while compatibility is off', async () => {
    renderIn(
      services('owner', 'choose', 'family'),
      <InHomeBox>
        <Dashboard />
      </InHomeBox>,
    );
    const lamp = await found('[data-dash-light="bedroom-lamp.on"][data-dash-light-moved]');
    expect(lamp.querySelector('[data-dash-light-on]')).toBeNull();
    expect(lamp.querySelector('[data-dash-light-via]')?.textContent).toBeTruthy();
  });

  it('leaves an admin’s dashboard as it was', async () => {
    renderIn(
      services('admin', 'shadow', 'family'),
      <InHomeBox>
        <Dashboard id={FAKE_DASHBOARD_IDS.family} page="kitchen" />
      </InHomeBox>,
    );
    await found('[data-dash-light]');
    expect(document.querySelector('[data-dash-light-moved]')).toBeNull();
  });
});
