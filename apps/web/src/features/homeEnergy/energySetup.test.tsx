/**
 * What Home does with the energy on the web, against the made-up Home box: the card says what is control and what is
 * advice, the page saves each switch and form by itself, an admin sees more than they may change, and a box from
 * before this has neither.
 */
import { QueryClient } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeEnergySetupWords } from '@whombat/client/home-box-app';
import { FAKE_ENERGY_UNITS } from '@whombat/client/home-box-app/fake';
import { useHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type fixtureHomeBoxHub,
  HOME_CHARGER_FIXTURE_KEY,
  HOME_ENERGY_SETUP_FIXTURE_KEY,
} from '../../app/homeBoxAppFixtures';
import { Providers } from '../../app/providers';
import { createAppServices } from '../../app/services';
import { HomeBoxProvider, useHomeBoxEntries, useHomeBoxHere, useHomeHub } from '../homeBoxApp/context';
import { ChargerMore } from '../homeCharger/ChargerMore';
import { EnergyNowCard } from './EnergyNowCard';
import { EnergySetupPage } from './EnergySetupPage';

const w = homeEnergySetupWords('en');
const O = { locale: 'en', timeZone: 'Europe/Amsterdam' };
const API = 'whombat:fixture-home-api';
type Who = 'owner' | 'admin' | 'member';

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

function Opened({ children }: { children: ReactNode }) {
  return useHomeBoxHere()?.state.phase === 'open' ? children : null;
}

function open(story: string, ui: ReactNode, who: Who = 'owner') {
  localStorage.setItem(HOME_ENERGY_SETUP_FIXTURE_KEY, story);
  const services = createAppServices({
    fixtures: { homeBoxes: who, homeJoinMs: 1 },
    queryClient: new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 30_000 } } }),
  });
  const hub = services.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>;
  const call = vi.spyOn(hub.app.session, 'call');
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <InHomeBox>
          <Opened>{ui}</Opened>
        </InHomeBox>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
    notFoundMode: 'root',
  });
  render(
    <Providers services={services}>
      <RouterProvider router={router} />
    </Providers>,
  );
  return {
    asked: (name: string) => call.mock.calls.filter(([n]) => n === name).length,
    saved: () => call.mock.calls.filter(([n]) => n === 'energy.setup.save').map(([, input]) => input),
  };
}

const at = <T extends HTMLElement = HTMLElement>(selector: string) =>
  waitFor(
    () => {
      const el = document.querySelector<T>(selector);
      if (!el) throw new Error(`no ${selector} yet`);
      return el;
    },
    { timeout: 5_000 },
  );
const unit = (id: string) => at(`[data-home-energy-unit="${id}"]`);

afterEach(() => {
  cleanup();
  for (const key of [HOME_ENERGY_SETUP_FIXTURE_KEY, HOME_CHARGER_FIXTURE_KEY, API])
    localStorage.removeItem(key);
  vi.restoreAllMocks();
});

describe('the card', () => {
  it('says what Home does, and to the owner what is next', async () => {
    open('on', <EnergyNowCard o={O} />);
    const card = await at('[data-home-energy-now="on"]');
    expect(card.querySelector('[data-home-energy-live]')?.textContent).toContain(w.now.doing.car.active);
    expect(card.querySelector('[data-home-energy-advice]')).toBeNull();
    await waitFor(() => expect(card.textContent).toContain(w.glance.next));
  });

  it('draws advice apart, in words that say it isn’t done', async () => {
    open('rehearsal', <EnergyNowCard o={O} />);
    const card = await at('[data-home-energy-now="rehearsal"]');
    expect(card.querySelector('[data-home-energy-live]')).toBeNull();
    const advice = card.querySelector('[data-home-energy-advice]');
    expect(advice?.textContent).toContain(w.advice.now.rehearsal);
    expect(advice?.textContent).toContain(w.now.would.car.active);
    expect(card.textContent).not.toContain(w.now.doing.car.active);
    expect(card.querySelector('[data-energy-tone="ok"]')).toBeNull();
  });

  it('lets the owner say that they switched it off, and nobody else', async () => {
    const user = userEvent.setup();
    const { saved } = open('notstopping stillOn', <EnergyNowCard o={O} />);
    const stop = await at('[data-home-energy-stop="car-charger"]');
    await user.click(within(stop).getByRole('button'));
    const dialog = await screen.findByRole('dialog');
    expect(saved()).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: w.now.switchedOff.button }));
    await waitFor(() => expect(stop.textContent).toContain('still says it is on'));
    expect(saved()).toEqual([{ revision: 6, stopped: ['car-charger'] }]);
    cleanup();
    open('notstopping', <EnergyNowCard o={O} />, 'member');
    const card = await at('[data-home-energy-now="attention"]');
    expect(card.querySelector('[role="alert"]')).not.toBeNull();
    expect(card.querySelector('[data-home-energy-stop]')).toBeNull();
  });

  it('says while it is off that something may still be on, on the card and the page', async () => {
    open('notstopping off', <EnergyNowCard o={O} />);
    const card = await at('[data-home-energy-now="off"]');
    await waitFor(() => expect(card.querySelector('[data-home-energy-stop]')).not.toBeNull());
    expect(card.textContent).toContain(w.now.switchedOff.whileOff);
    expect(card.textContent).not.toContain(w.stateSub.off);
    cleanup();
    open('notstopping off', <EnergySetupPage />);
    const page = await at('[data-home-energy-problems]');
    await waitFor(() => expect(page.querySelector('[data-home-energy-stop]')).not.toBeNull());
    expect(document.body.textContent).not.toContain(w.stateSub.off);
    cleanup();
    // The household is told as well, without a way in.
    open('notstopping off', <EnergyNowCard o={O} />, 'member');
    const theirs = await at('[data-home-energy-now="off"]');
    expect(theirs.querySelector('[role="alert"]')).not.toBeNull();
    expect(theirs.querySelector('a, button')).toBeNull();
  });

  it('stays away from the household while Home does nothing, and has no way in for them', async () => {
    const off = open('fresh', <EnergyNowCard o={O} />, 'member');
    await waitFor(() => expect(off.asked('energy.now')).toBeGreaterThan(0));
    expect(document.querySelector('[data-home-energy-now]')).toBeNull();
    cleanup();
    open('on', <EnergyNowCard o={O} />, 'member');
    await at('[data-home-energy-now="on"]');
    expect(document.querySelector('[data-home-energy-setup-open]')).toBeNull();
  });

  it('isn’t there on a Home box from before it', async () => {
    localStorage.setItem(API, '2.55');
    const { asked } = open(
      'on',
      <>
        <EnergyNowCard o={O} />
        <p>here</p>
      </>,
    );
    await screen.findByText('here');
    expect(document.querySelector('[data-home-energy-now]')).toBeNull();
    expect(asked('energy.now')).toBe(0);
  });
});

/** Every sentence of the page that a home which only gets advice says differently. */
const promises = (words: object, over: object): string[] =>
  Object.entries(over).flatMap(([key, value]) => {
    const said = (words as Record<string, unknown>)[key];
    return typeof said === 'string' ? [said] : said ? promises(said, value as object) : [];
  });

describe('a home where nothing is steered', () => {
  it.each(['fresh', 'newowner', 'half', 'rehearsal'])('reads no promise on the page: %s', async (story) => {
    open(story, <EnergySetupPage />);
    await at('[data-home-energy-later]');
    await at('[data-home-energy-function="car_sun"]');
    const text = document.body.textContent ?? '';
    expect(text).toContain(w.advice.later);
    for (const said of [
      ...promises(w, w.advice),
      ...Object.values(w.functions).map((f) => f.sub),
      w.functionState.does,
      w.functionState.always,
      w.settings.shedSub,
      w.check.test,
    ])
      expect(text).not.toContain(said);
  });

  it('shows the advice someone gets for it', async () => {
    open('rehearsal', <EnergySetupPage />);
    const preview = await at('[data-energy-glance="preview"]');
    await waitFor(() => expect(preview.textContent).toContain(w.now.would.car.active));
  });
});

describe('the page', () => {
  it('saves a switch at once and asks before it turns everything off', async () => {
    const user = userEvent.setup();
    const { saved } = open('on', <EnergySetupPage />);
    const row = await at('[data-home-energy-function="car_cheap"]');
    await user.click(within(row).getByRole('switch'));
    await waitFor(() => expect(saved()).toEqual([{ revision: 6, functions: { car_cheap: false } }]));
    await waitFor(() => expect(within(row).getByRole('switch').getAttribute('aria-checked')).toBe('false'));
    await user.click(await at('[data-home-energy-on]'));
    expect(saved()).toHaveLength(1);
    await user.click(await screen.findByRole('button', { name: w.turnOffNow }));
    await waitFor(() => expect(saved()[1]).toEqual({ revision: 7, on: false }));
    await waitFor(() =>
      expect(document.querySelector('[data-energy-glance="does"]')?.textContent).toContain(w.glance.doesOff),
    );
  });

  it('keeps the questions of a unit until they are saved, with the wrong one marked', async () => {
    const user = userEvent.setup();
    const { saved } = open('half', <EnergySetupPage />);
    const charger = await unit(FAKE_ENERGY_UNITS.charger);
    await user.click(within(charger).getByRole('button', { expanded: false }));
    const most = await within(charger).findByLabelText(w.settings.maxA);
    expect(most).toHaveProperty('value', '');
    await user.type(most, '400');
    await user.click(within(charger).getByRole('button', { name: w.save }));
    expect(most.getAttribute('aria-invalid')).toBe('true');
    expect(saved()).toEqual([]);
    await user.clear(most);
    await user.type(most, '16');
    await user.click(within(charger).getByRole('button', { name: w.save }));
    await waitFor(() =>
      expect(saved()[0]).toMatchObject({
        units: [{ settings: { role: 'car_charger', maxA: 16, minA: null } }],
      }),
    );
  });

  it('shows an admin everything as text, with only the functions to switch', async () => {
    open('on', <EnergySetupPage />, 'admin');
    const row = await at('[data-home-energy-function="legionella"]');
    expect(within(row).queryByRole('switch')).toBeNull();
    const car = await at('[data-home-energy-function="car_sun"]');
    expect(within(car).getByRole('switch')).toBeTruthy();
    expect(document.querySelector('[data-home-energy-on]')).toBeNull();
    expect(document.querySelectorAll('[data-home-energy-setup] input')).toHaveLength(0);
    expect(document.body.textContent).toContain(w.ownerOnly);
  });

  it('leaves turning it on to the automation in a home that has one', async () => {
    open('ruled', <EnergySetupPage />);
    const link = await at<HTMLAnchorElement>('[data-home-energy-rule]');
    expect(link.getAttribute('href')).toContain('/automations/hr_');
    expect(document.querySelector('[data-home-energy-on]')).toBeNull();
  });

  it('turns a reading round that counts the other way', async () => {
    const user = userEvent.setup();
    open('wrongway', <EnergySetupPage />);
    const row = await at('[data-home-energy-reading="solar_power"]');
    expect(within(row).queryByRole('button', { name: w.check.right })).toBeNull();
    await user.click(within(row).getByRole('button', { name: w.check.turn }));
    await waitFor(() => expect(row.textContent).toContain(w.check.state.right));
  });
});

describe('the charger’s modal', () => {
  it.each([
    ['on', 'set_up'],
    ['fresh', 'advice'],
    ['rehearsal', 'advice'],
  ])('offers the owner the setup where Home doesn’t steer it: %s', async (story, kind) => {
    const user = userEvent.setup();
    localStorage.setItem(HOME_CHARGER_FIXTURE_KEY, 'waiting blocked=not_linked');
    open(story, <ChargerMore o={O} />);
    await user.click(await at('[data-home-charger-more]'));
    const offer = await at(`[data-home-energy-offer="${kind}"]`);
    expect(offer.querySelector('a')?.getAttribute('href')).toContain('/energy/setup?unit=eu_');
    // Under a charger Home only advises on, nothing promises the choices.
    expect(offer.textContent?.includes(w.charger.setUpSub)).toBe(kind === 'set_up');
  });
});
