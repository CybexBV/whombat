/**
 * A shared Home box in the web app (docs/decisions/home.md) against fixture mode's made-up one: it opens at its own
 * address with its own places, its Home pages read it over the person's session, the name's menu lists it once with
 * the Whombat, and a session that drops says so in one line while the last values stay.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxAppWords, homeBoxPath } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { describe, expect, it } from 'vitest';
import type { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
import { fixtureServices, renderApp } from '../../test/renderApp';

const W = homeBoxAppWords('en');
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
    renderApp(BASE, fixtureServices({ homeBoxes: 'owner' }));
    expect((await waitForEl('[data-home-join-count]')).getAttribute('data-home-join-count')).toBe('1');
    const me = await waitForEl('[data-homebox-me]');
    expect(me.getAttribute('data-role')).toBe('owner');
    expect(me.getAttribute('href')).toBe(`${BASE}/people`);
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
    expect(screen.getByRole('button', { name: W.menu.add })).toBeTruthy();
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
