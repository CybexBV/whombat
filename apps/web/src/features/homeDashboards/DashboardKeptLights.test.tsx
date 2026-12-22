/**
 * What a tap on a light can be undone with, against the fixture world's made-up Home box: the page of every light on
 * keeps what went off, and the bulb of a room with one lamp is that lamp's switch. Also where a thermostat without a
 * reported setting has its “Set temperature”.
 */
import { QueryClient } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxWords } from '@whombat/client/home-box';
import { HomeBoxV2Error } from '@whombat/client/home-box/v2';
import { type DashboardView, dashSections, homeDashboardWords } from '@whombat/client/home-box-app';
import { FAKE_DASHBOARD_IDS, FAKE_TWO_CHANNEL_DASHBOARD } from '@whombat/client/home-box-app/fake';
import { useHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { type ReactNode, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type fixtureHomeBoxHub, HOME_DASHBOARDS_FIXTURE_KEY } from '../../app/homeBoxAppFixtures';
import { Providers } from '../../app/providers';
import { createAppServices } from '../../app/services';
import { HomeBoxProvider, useHomeBoxEntries, useHomeBoxHere, useHomeHub } from '../homeBoxApp/context';
import { DashSections } from './dashboardSections';
import { HomeDashboardPage } from './HomeDashboard';
import s from './HomeDashboards.module.css';

const W = homeDashboardWords('en');
const O = { locale: 'en', timeZone: 'Europe/Amsterdam' };

beforeEach(() => {
  localStorage.setItem(HOME_DASHBOARDS_FIXTURE_KEY, 'family');
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  localStorage.removeItem(HOME_DASHBOARDS_FIXTURE_KEY);
  vi.unstubAllGlobals();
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

function OnPage({ page }: { page: string }) {
  const here = useHomeBoxHere();
  return here?.state.phase === 'open' ? (
    <HomeDashboardPage here={here} id={FAKE_DASHBOARD_IDS.family} pageKey={page} o={O} />
  ) : null;
}

function open(page: string) {
  const services = createAppServices({
    fixtures: { homeBoxes: 'owner', homeJoinMs: 1 },
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } }),
  });
  let go!: (page: string) => void;
  function Root() {
    const [shown, setShown] = useState(page);
    go = setShown;
    return (
      <InHomeBox>
        <OnPage page={shown} />
      </InHomeBox>
    );
  }
  const router = createRouter({
    routeTree: createRootRoute({ component: Root }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
    notFoundMode: 'root',
  });
  render(
    <Providers services={services}>
      <RouterProvider router={router} />
    </Providers>,
  );
  /** Another page of the same dashboard, as its tab opens it. */
  const { session } = (services.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>).app;
  return { session, go: (next: string) => act(async () => go(next)) };
}

const rows = () => [...document.querySelectorAll<HTMLElement>('[data-dash-light]')];
const names = () => rows().map((row) => row.dataset.dashLight);
const lit = () => rows().map((row) => row.querySelector('[role="switch"]')?.getAttribute('aria-checked'));

describe('the page of every light on', () => {
  async function lights() {
    const user = userEvent.setup();
    const page = open('lights');
    await waitFor(() => expect(rows().length).toBeGreaterThan(1), { timeout: 5_000 });
    await waitFor(() =>
      expect(within(rows()[0] as HTMLElement).getByRole('switch')).toHaveProperty('disabled', false),
    );
    return { user, page, start: names() };
  }

  it('keeps a light that is switched off in its place, so the tap can be undone', async () => {
    const { user, start } = await lights();
    const first = () => within(rows()[0] as HTMLElement).getByRole('switch');
    await user.click(first());
    await waitFor(() => expect(first().getAttribute('aria-checked')).toBe('false'));
    expect(names()).toEqual(start);
    expect(rows()[0]?.textContent).toContain(W.values.off);
    await user.click(first());
    await waitFor(() => expect(first().getAttribute('aria-checked')).toBe('true'));
    expect(names()).toEqual(start);
  });

  it('says each light’s room, and dims one that can', async () => {
    await lights();
    const ceiling = document.querySelector<HTMLElement>('[data-dash-light="kitchen-ceiling.on"]');
    if (!ceiling) throw new Error('no ceiling light');
    await waitFor(() => expect(ceiling.textContent).toContain('Kitchen'));
    expect(within(ceiling).getByRole('slider').getAttribute('aria-disabled')).toBeNull();
  });

  it('keeps them all after All lights off, and starts again when the page is opened again', async () => {
    const { user, page, start } = await lights();
    const allOff = () => screen.getByRole('button', { name: W.allLights.allOff });
    await user.click(allOff());
    await waitFor(() => expect(lit()).toEqual(start.map(() => 'false')));
    expect(names()).toEqual(start);
    expect(allOff()).toHaveProperty('disabled', true);
    expect(screen.queryByText(W.allLights.noneOn)).toBeNull();
    await page.go('energy');
    await waitFor(() => expect(rows()).toHaveLength(0));
    await page.go('lights');
    await screen.findByText(W.allLights.noneOn, undefined, { timeout: 5_000 });
    expect(rows()).toHaveLength(0);
  });
});

describe('a room card’s bulb', () => {
  it('switches a room’s one lamp, and opens the lights of a room with more', async () => {
    const user = userEvent.setup();
    open('home');
    const lamp = await screen.findByRole('switch', { name: 'Desk lamp, Study' }, { timeout: 5_000 });
    expect(lamp.closest('[data-dash-room]')?.getAttribute('data-dash-room')).toBe('study');
    expect(lamp.getAttribute('aria-checked')).toBe('true');
    await user.click(lamp);
    await waitFor(() => expect(lamp.getAttribute('aria-checked')).toBe('false'));
    expect(screen.queryByRole('dialog')).toBeNull();
    const kitchen = document.querySelector<HTMLElement>('[data-dash-room="kitchen"] button');
    expect(kitchen?.getAttribute('aria-haspopup')).toBe('dialog');
    await user.click(kitchen as HTMLElement);
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('Kitchen island');
    // Where a light is wired isn't for this window.
    expect(dialog.textContent).not.toMatch(/KNX|\d\/\d\/\d/);
  });
});

describe('a lamp that doesn’t answer from its room’s card', () => {
  it('shows it waiting, then says the light didn’t confirm and leaves it as it was', async () => {
    const user = userEvent.setup();
    const { session } = open('home');
    const lamp = await screen.findByRole('switch', { name: 'Desk lamp, Study' }, { timeout: 5_000 });
    const call = session.call.bind(session);
    let refuse!: () => void;
    session.call = ((name: string, input: Record<string, unknown>) =>
      name === 'control'
        ? new Promise((_, reject) => {
            refuse = () =>
              reject(
                new HomeBoxV2Error({
                  code: 'not_confirmed',
                  request: String(input.request),
                  value: 'study-desk-lamp.on',
                  sentAt: new Date().toISOString(),
                }),
              );
          })
        : call(name as never, input as never)) as typeof session.call;
    await user.click(lamp);
    await waitFor(() => expect(lamp.getAttribute('aria-busy')).toBe('true'));
    await act(async () => refuse());
    await screen.findByText(homeBoxWords('en').control.notConfirmedNote.other);
    // The page reads the light again, and the card has the switch back as the light reports it.
    const again = await screen.findByRole('switch', { name: 'Desk lamp, Study' }, { timeout: 5_000 });
    await waitFor(() => expect(again.getAttribute('aria-busy')).toBeNull());
    expect(again.getAttribute('aria-checked')).toBe('true');
  });

  it('is no switch while control is paused', async () => {
    const { session } = open('home');
    await screen.findByRole('switch', { name: 'Desk lamp, Study' }, { timeout: 5_000 });
    await act(async () => {
      await session.call('pause.set', { paused: true });
    });
    await waitFor(() => expect(screen.queryByRole('switch', { name: 'Desk lamp, Study' })).toBeNull());
  });
});

/** One section drawn by itself, with taps going to `act`. */
function drawSection(view: DashboardView, more: Partial<Parameters<typeof DashSections>[0]['ctx']> = {}) {
  const page = view.dashboard.pages[0];
  if (!page) throw new Error('no page');
  const taps = vi.fn();
  const drawn = render(
    <DashSections
      sections={dashSections({ view, page, homeLights: null, o: O })}
      ctx={{
        view,
        o: O,
        w: W,
        app: null as never,
        api: null as never,
        act: taps,
        press: null,
        link: () => ({ to: '/', search: {} }),
        homeLights: null,
        ...more,
      }}
    />,
  );
  return { ...drawn, taps };
}

describe('a thermostat that reports no setting', () => {
  it('has Set temperature inside the card’s own padding', async () => {
    const user = userEvent.setup();
    const base = FAKE_TWO_CHANNEL_DASHBOARD;
    const page = base.dashboard.pages[0];
    if (!page) throw new Error('no page');
    const heat = {
      deviceName: 'Hall thermostat',
      deviceKind: 'climate' as const,
      room: null,
    };
    const view: DashboardView = {
      ...base,
      dashboard: {
        ...base.dashboard,
        pages: [
          {
            ...page,
            sections: [
              { kind: 'climate', temperature: 'hall-heat.temperature', setpoint: 'hall-heat.set-to' },
            ],
          },
        ],
      },
      values: [
        {
          ...heat,
          value: 'hall-heat.temperature',
          name: 'Temperature',
          reading: { kind: 'number', value: 19.5, unit: '°C' },
          control: null,
        },
        {
          ...heat,
          value: 'hall-heat.set-to',
          name: 'Set to',
          reading: null,
          control: { word: 'set-to', range: { kind: 'number', min: 5, max: 30, step: 0.5, unit: '°C' } },
        },
      ],
      lights: [],
    };
    const drawn = drawSection(view);
    const words = homeBoxWords('en').room;
    const button = drawn.getByRole('button', { name: words.chooseTemperature });
    expect(button.closest(`.${s.pad}`)).not.toBeNull();
    await user.click(button);
    await user.click(drawn.getByRole('button', { name: words.applyTarget }));
    expect(drawn.taps).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        kind: 'control',
        target: expect.objectContaining({ value: 'hall-heat.set-to' }),
      }),
    );
  });
});
