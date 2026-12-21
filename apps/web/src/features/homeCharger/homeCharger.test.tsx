/**
 * The car charger's card on a dashboard and the modal it opens, against the made-up Home box: the whole card opens it,
 * a choice shows once the box took it, Cheapest first asks for its goal, and a home that doesn't steer the charger has
 * no buttons at all. A Home box from before the card keeps its tiles.
 */
import { QueryClient } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeChargerWords, homeDashboardWords } from '@whombat/client/home-box-app';
import { FAKE_DASHBOARD_IDS } from '@whombat/client/home-box-app/fake';
import { useHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type fixtureHomeBoxHub,
  HOME_CHARGER_FIXTURE_KEY,
  HOME_DASHBOARDS_FIXTURE_KEY,
} from '../../app/homeBoxAppFixtures';
import { Providers } from '../../app/providers';
import { createAppServices } from '../../app/services';
import { HomeBoxProvider, useHomeBoxEntries, useHomeBoxHere, useHomeHub } from '../homeBoxApp/context';
import { HomeDashboardPage } from '../homeDashboards/HomeDashboard';
import { ChargerMore } from './ChargerMore';

const w = homeChargerWords('en');
const O = { locale: 'en', timeZone: 'Europe/Amsterdam' };
const API = 'whombat:fixture-home-api';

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

function Page() {
  const here = useHomeBoxHere();
  return here && here.state.phase === 'open' ? (
    <HomeDashboardPage here={here} id={FAKE_DASHBOARD_IDS.family} pageKey="charger" o={O} />
  ) : null;
}

function open(charger: string, ui: ReactNode = <Page />) {
  localStorage.setItem(HOME_CHARGER_FIXTURE_KEY, charger);
  localStorage.setItem(HOME_DASHBOARDS_FIXTURE_KEY, 'family');
  const services = createAppServices({
    fixtures: { homeBoxes: 'owner', homeJoinMs: 1 },
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } }),
  });
  const hub = services.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>;
  const call = vi.spyOn(hub.app.session, 'call');
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <InHomeBox>{ui}</InHomeBox> }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
    notFoundMode: 'root',
  });
  render(
    <Providers services={services}>
      <RouterProvider router={router} />
    </Providers>,
  );
  return {
    call,
    sent: () => call.mock.calls.filter(([name]) => name === 'charger.set').map(([, input]) => input),
    asked: (name: string) => call.mock.calls.filter(([n]) => n === name).length,
  };
}

const card = () =>
  waitFor(
    () => {
      const el = document.querySelector<HTMLElement>('[data-home-charger]');
      if (!el) throw new Error('no card yet');
      return el;
    },
    { timeout: 5_000 },
  );

const modes = (scope: HTMLElement) => within(scope).getAllByRole('radio');
const chosen = (scope: HTMLElement) =>
  modes(scope).find((r) => r.getAttribute('aria-checked') === 'true')?.dataset.chargerMode;

/** The modal, opened with the card's own button. */
async function openModal(user: ReturnType<typeof userEvent.setup>) {
  const el = await card();
  await user.click(el.querySelector('button') as HTMLButtonElement);
  return screen.findByRole('dialog');
}

afterEach(() => {
  cleanup();
  for (const key of [HOME_CHARGER_FIXTURE_KEY, HOME_DASHBOARDS_FIXTURE_KEY, API])
    localStorage.removeItem(key);
  vi.restoreAllMocks();
});

describe('the card', () => {
  it('says what leads, three facts and the modes this home has, with the drawing hidden from readers', async () => {
    open('charging');
    const el = await card();
    expect(el.dataset.homeCharger).toBe('charging');
    expect(el.querySelector('[data-charger-lead]')?.textContent).toMatch(/\d/);
    expect(el.querySelectorAll('[data-charger-fact]')).toHaveLength(3);
    expect(modes(el).map((m) => m.dataset.chargerMode)).toEqual(['off', 'sun', 'cheapest', 'now']);
    expect(chosen(el)).toBe('now');
    expect(el.querySelector('[data-charger-scene]')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('opens the modal as a whole, and Escape gives the focus back to it', async () => {
    open('charging');
    const user = userEvent.setup();
    const dialog = await openModal(user);
    expect(within(dialog).getAllByRole('tab')).toHaveLength(3);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe((await card()).querySelector('button'));
  });

  it('sends a choice at once and shows it when the box answers', async () => {
    const { sent } = open('charging');
    const user = userEvent.setup();
    const el = await card();
    await user.click(within(el).getByRole('radio', { name: w.modes.off }));
    await waitFor(() => expect(chosen(el)).toBe('off'));
    expect(sent()).toEqual([expect.objectContaining({ mode: 'off' })]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('moves along the modes with the arrows without choosing one', async () => {
    const { sent } = open('charging');
    const user = userEvent.setup();
    const el = await card();
    within(el).getByRole('radio', { name: w.modes.now }).focus();
    await user.keyboard('{ArrowLeft}');
    expect(document.activeElement).toBe(within(el).getByRole('radio', { name: w.modes.cheapest }));
    expect(chosen(el)).toBe('now');
    expect(sent()).toHaveLength(0);
  });

  it('keeps the old choice when the box refuses, and says so', async () => {
    open('charging refuse');
    const user = userEvent.setup();
    const el = await card();
    await user.click(within(el).getByRole('radio', { name: w.modes.off }));
    expect((await within(el).findByRole('alert')).textContent).toBeTruthy();
    expect(chosen(el)).toBe('now');
  });

  it('has a sentence and no buttons where Home doesn’t steer the charger', async () => {
    open('waiting blocked=manager_off');
    const el = await card();
    expect(within(el).queryAllByRole('radio')).toHaveLength(0);
    expect(el.textContent).toContain(w.blocked.manager_off);
  });

  it('has its modes switched off while the charger can’t be reached', async () => {
    open('away');
    const el = await card();
    for (const mode of modes(el)) expect((mode as HTMLButtonElement).disabled).toBe(true);
  });

  it('keeps the tiles of a Home box from before the card', async () => {
    localStorage.setItem(API, '2.50');
    const { asked } = open('charging');
    await screen.findByText(homeDashboardWords('en').charger.title);
    expect(document.querySelector('[data-home-charger]')).toBeNull();
    expect(document.querySelector('[data-dash-tile]')).not.toBeNull();
    expect(asked('charger')).toBe(0);
  });
});

describe('the modal', () => {
  it('asks for a goal the first time someone picks Cheapest, and sends both together', async () => {
    const { sent } = open('ready');
    const user = userEvent.setup();
    const el = await card();
    await user.click(within(el).getByRole('radio', { name: w.modes.cheapest }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('tab', { selected: true }).textContent).toBe(w.tab.plan);
    expect(sent()).toHaveLength(0);
    await user.click(await within(dialog).findByRole('button', { name: w.plan.start }));
    await waitFor(() => expect(chosen(dialog)).toBe('cheapest'));
    expect(sent()).toEqual([
      expect.objectContaining({ mode: 'cheapest', goal: { kWh: expect.any(Number), readyBy: '07:00' } }),
    ]);
  });

  it('tries another goal without keeping it, until the person uses it', async () => {
    const { sent, call } = open('waiting');
    const user = userEvent.setup();
    const dialog = await openModal(user);
    await user.click(within(dialog).getByRole('tab', { name: w.tab.plan }));
    expect(within(dialog).queryByRole('button', { name: w.plan.use })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: `${w.plan.amount}: ${w.plan.more}` }));
    const use = await within(dialog).findByRole('button', { name: w.plan.use });
    await waitFor(() => expect(call.mock.calls.some(([name]) => name === 'charger.plan')).toBe(true));
    expect(sent()).toHaveLength(0);
    await user.click(use);
    await waitFor(() => expect(sent()).toHaveLength(1));
    await waitFor(() => expect(within(dialog).queryByRole('button', { name: w.plan.use })).toBeNull());
  });

  it('shows the cheapest hours as advice where Home doesn’t steer', async () => {
    open('waiting blocked=no_manager');
    const user = userEvent.setup();
    const dialog = await openModal(user);
    await user.click(within(dialog).getByRole('tab', { name: w.tab.plan }));
    expect(within(dialog).getByText(w.plan.adviceTitle)).toBeTruthy();
    expect(within(dialog).queryAllByRole('radio')).toHaveLength(0);
    for (const name of [w.plan.start, w.plan.use])
      expect(within(dialog).queryByRole('button', { name })).toBeNull();
  });

  it('reads the months only once History is open, back and forth', async () => {
    const { asked } = open('waiting');
    const user = userEvent.setup();
    const dialog = await openModal(user);
    expect(asked('charger.history')).toBe(0);
    await user.click(within(dialog).getByRole('tab', { name: w.tab.history }));
    const title = (await within(dialog).findByRole('heading', { level: 3 })).textContent;
    expect((within(dialog).getByRole('button', { name: w.history.next }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    await user.click(within(dialog).getByRole('button', { name: w.history.previous }));
    await waitFor(() =>
      expect(within(dialog).getByRole('heading', { level: 3 }).textContent).not.toBe(title),
    );
  });

  it('says what went wrong and what to do', async () => {
    open('problem');
    const user = userEvent.setup();
    const dialog = await openModal(user);
    expect(within(dialog).getByRole('tab', { selected: true }).textContent).toBe(w.tab.problem);
    expect(within(dialog).getAllByRole('listitem').length).toBeGreaterThanOrEqual(3);
  });

  it('switches between two chargers', async () => {
    const { call } = open('waiting chargers=2');
    const user = userEvent.setup();
    const dialog = await openModal(user);
    const which = within(dialog).getByRole('radiogroup', { name: w.chargers });
    const name = within(dialog).getByRole('heading', { level: 2 }).textContent;
    const other = within(which)
      .getAllByRole('radio')
      .find((r) => !(r as HTMLInputElement).checked && r.getAttribute('aria-checked') !== 'true');
    await user.click(other as HTMLElement);
    await waitFor(() => expect(within(dialog).getByRole('heading', { level: 2 }).textContent).not.toBe(name));
    expect(call).toHaveBeenCalled();
  });

  it('opens from the Energy tab too, only on a Home box that has it', async () => {
    function Way() {
      return useHomeBoxHere()?.state.phase === 'open' ? <ChargerMore o={O} /> : null;
    }
    open('charging', <Way />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: w.more }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    cleanup();
    localStorage.setItem(API, '2.50');
    const { call } = open('charging', <Way />);
    await waitFor(() => expect(call).toBeDefined());
    expect(screen.queryByRole('button', { name: w.more })).toBeNull();
  });
});
