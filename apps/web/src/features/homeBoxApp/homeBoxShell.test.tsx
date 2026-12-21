/**
 * A shared Home box in the web app (docs/decisions/home.md) against fixture mode's made-up one: it opens at its own
 * address with its own places, its Home pages read it over the person's session, the name's menu lists it once with
 * the Whombat, and a session that drops says so in one line while the last values stay.
 */
import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxAppWords, homeBoxPath } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { accountPageWords } from '@whombat/client/managed';
import { describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import type { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
import { fixtureServices, renderApp } from '../../test/renderApp';
import { HomeFrameAccountProvider } from './frameAccount';

const W = homeBoxAppWords('en');
const A = accountPageWords('en');
const BASE = homeBoxPath(FAKE_HOME_BOX.key);

const waitForEl = (selector: string) =>
  waitFor(() => {
    const found = document.querySelector(selector);
    if (!found) throw new Error(`no ${selector} yet`);
    return found as HTMLElement;
  });

describe('a shared Home box', () => {
  it('opens at its own address with its rooms, read over the person’s session', async () => {
    renderApp(BASE, fixtureServices({ homeBoxes: 'member' }));
    await waitForEl('[data-home-section="paired"]');
    expect(await screen.findByText('Kitchen')).toBeTruthy();
    const places = screen.getByRole('navigation', { name: W.nav.label });
    expect(within(places).getByRole('link', { name: W.nav.home }).getAttribute('aria-current')).toBe('page');
    expect(within(places).getByRole('link', { name: W.nav.people })).toBeTruthy();
    // The frame ends with the person as this Home box knows them; no count of joins for a member.
    expect((await waitForEl('[data-homebox-me]')).getAttribute('data-role')).toBe('member');
    expect(document.querySelector('[data-home-join-count]')).toBeNull();
  });

  it('shows the owner who waits to join on People, and who they are at its foot', async () => {
    const user = userEvent.setup();
    renderApp(BASE, fixtureServices({ homeBoxes: 'owner' }));
    expect((await waitForEl('[data-home-join-count]')).getAttribute('data-home-join-count')).toBe('1');
    const me = await waitForEl('[data-homebox-me]');
    expect(me.getAttribute('data-role')).toBe('owner');
    // Their name opens a small menu: People with their role, the theme and the language; nothing of an account where
    // the page around the home gives none.
    await user.click(me);
    const menu = await waitForEl('[data-home-account-menu]');
    expect(menu.querySelector('[data-home-menu="people"]')?.getAttribute('href')).toBe(`${BASE}/people`);
    expect(within(menu).getByText(A.frame.people(W.roles.owner))).toBeTruthy();
    expect(within(menu).getByText('Nederlands')).toBeTruthy();
    expect(menu.querySelector('[data-home-menu="account"]')).toBeNull();
  });

  it('offers the account and signing out from the person’s menu where the site gives them', async () => {
    const user = userEvent.setup();
    const onAccount = vi.fn();
    const onSignOut = vi.fn();
    render(
      <HomeFrameAccountProvider value={{ signedIn: true, onAccount, onSignOut }}>
        <App
          services={fixtureServices({ homeBoxes: 'member' })}
          history={createMemoryHistory({ initialEntries: [BASE] })}
        />
      </HomeFrameAccountProvider>,
    );
    await user.click(await waitForEl('[data-homebox-me]'));
    await user.click(await waitForEl('[data-home-menu="account"]'));
    expect(onAccount).toHaveBeenCalledOnce();
    await user.click(await waitForEl('[data-homebox-me]'));
    await user.click(await waitForEl('[data-home-menu="sign-out"]'));
    expect(onSignOut).toHaveBeenCalledOnce();
  });

  it('opens home settings first and finds phone, browser and shared controls separately', async () => {
    const user = userEvent.setup();
    const first = renderApp(`${BASE}/settings`, fixtureServices({ homeBoxes: 'owner' }));
    await waitForEl('[data-setting="android"]');
    expect(document.querySelector('[data-home-notify], [data-household-card="app-sensors"]')).toBeNull();
    expect(
      [...document.querySelectorAll('[data-group] [data-setting]')].map((e) =>
        e.getAttribute('data-setting'),
      ),
    ).toEqual([
      'details',
      'rooms',
      'connectors',
      'energy',
      'people',
      'security',
      'control',
      'connections',
      'updates',
      'help',
      'alerts',
      'sharing',
      'privacy',
      'assistant',
      'web',
      'android',
      'ios',
    ]);
    const input = screen.getByRole('searchbox');
    await user.type(input, 'battery');
    expect(document.querySelectorAll('[data-setting]')).toHaveLength(1);
    await user.click(await waitForEl('[data-setting="android"]'));
    await waitForEl('[data-household-card="app-sensors"]');
    expect(document.querySelector('[data-home-notify-here]')).toBeNull();
    await user.click(screen.getByRole('link', { name: 'All settings' }));
    await user.clear(screen.getByRole('searchbox'));
    await user.click(await waitForEl('[data-setting="ios"]'));
    expect(await screen.findByText('Add to Home Screen')).toBeTruthy();
    expect(document.querySelector('[data-household-card="app-sensors"]')).toBeNull();
    await user.click(screen.getByRole('link', { name: /Browser notifications/ }));
    await waitForEl('[data-home-notify-here]');
    const start = screen.getByRole('combobox');
    await user.selectOptions(start, 'energy');
    expect((start as HTMLSelectElement).value).toBe('energy');
    first.unmount();
    const next = renderApp(BASE, fixtureServices({ homeBoxes: 'owner' }));
    await waitFor(() => expect(next.location()).toBe(`${BASE}/energy`));
    const places = screen.getByRole('navigation', { name: W.nav.label });
    await user.click(within(places).getByRole('link', { name: W.nav.home }));
    await waitFor(() => expect(next.location()).toBe(BASE));
    await waitForEl('[data-home-section="paired"]');
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('whombat:home-start:')) localStorage.removeItem(key);
    }
  });

  it('finds electricity prices from Settings for a household member', async () => {
    const user = userEvent.setup();
    const app = renderApp(`${BASE}/settings`, fixtureServices({ homeBoxes: 'member' }));
    await waitForEl('[data-setting="energy"]');
    await user.type(screen.getByRole('searchbox'), 'dynamic contract');
    expect(document.querySelectorAll('[data-setting]')).toHaveLength(1);
    await user.click(await waitForEl('[data-setting="energy"]'));
    await waitForEl('[data-home-energy-prices]');
    expect(app.location()).toBe(`${BASE}/energy`);
  });

  it('lets the owner rename the home from its Settings, and only them and admins', async () => {
    const user = userEvent.setup();
    renderApp(`${BASE}/settings?section=details`, fixtureServices({ homeBoxes: 'owner' }));
    await user.click(await waitForEl('[data-home-rename]'));
    const form = await waitForEl('[data-home-rename-form]');
    const field = within(form).getByRole('textbox');
    await user.clear(field);
    await user.type(field, 'Linden Cottage');
    await user.click(within(form).getByRole('button', { name: A.rename.save }));
    expect(await screen.findByText(A.rename.saved('Linden Cottage'))).toBeTruthy();
  });

  it('keeps Rename from a member', async () => {
    renderApp(`${BASE}/settings?section=details`, fixtureServices({ homeBoxes: 'member' }));
    await waitForEl('[data-home-box-row="you"]');
    expect(document.querySelector('[data-home-rename]')).toBeNull();
  });

  it('is listed once in the name’s menu, beside the Whombat, and ticked while open', async () => {
    const user = userEvent.setup();
    renderApp(BASE, fixtureServices({ homeBoxes: 'owner' }));
    await waitForEl('[data-home-section="paired"]');
    await user.click(document.querySelector('[data-whombat-switcher]') as HTMLElement);
    const homes = await screen.findByRole('list', { name: W.menu.homes });
    const rows = within(homes).getAllByRole('button');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.getAttribute('data-homebox')).toBe(FAKE_HOME_BOX.key);
    expect(rows[0]?.getAttribute('aria-current')).toBe('true');
    expect(screen.getByRole('link', { name: W.menu.add })).toBeTruthy();
  });

  it('says when it can’t reach the Home box, and keeps what it read', async () => {
    const services = fixtureServices({ homeBoxes: 'member' });
    renderApp(BASE, services);
    await waitForEl('[data-home-section="paired"]');
    const hub = services.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>;
    hub.app.setReachable(false);
    const bar = await waitForEl('[data-home-connection="closed"]');
    expect(bar.textContent).toBeTruthy();
    expect(screen.getByText('Kitchen')).toBeTruthy();
    hub.app.setReachable(true);
    await waitFor(() => expect(document.querySelector('[data-home-connection="closed"]')).toBeNull());
  });

  it('opens an invite link at /home/join beside the Whombat’s pages, using it at once', async () => {
    const link = `${FAKE_HOME_BOX.key}.qrstuvwxyzABCDEFGHIJKL.linden.whombat.app`;
    renderApp(`/home/join#${link}`, fixtureServices({ homeBoxes: 'owner', homeJoinMs: 1 }));
    const form = await waitForEl('[data-add-box="invite"]');
    expect((form.querySelector('[data-add-box-invite-link]') as HTMLInputElement).value).toBe(link);
    // The made-up Home box says the invite was used: what it says shows, so the link went to it.
    expect(await within(form).findByText(W.errors.inviteUsed)).toBeTruthy();
  });

  it('isn’t there for a key that isn’t one of the person’s Home boxes', async () => {
    renderApp(homeBoxPath('12D3KooWNotOneOfYours'), fixtureServices({ homeBoxes: 'member' }));
    expect(await screen.findByText(W.session.notFound)).toBeTruthy();
  });
});
