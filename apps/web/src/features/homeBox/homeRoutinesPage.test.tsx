/**
 * The one Routines page of a Home box at 2.13 or later, against fixture mode's made-up home: every routine by room
 * first, the household's goals and plans after them, then what makes routines; a long list folded by room, open where
 * the person left it when they come back from a routine; and Rooms without Energy and Automations as tabs. A Home box
 * below 2.13 keeps its Automations tab, its open list and its words.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxWords, homeRoutineWords } from '@whombat/client/home-box';
import { homeBoxPath, homeHouseholdWords } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { afterEach, describe, expect, it } from 'vitest';
import { HOME_HOUSEHOLD_FIXTURE_KEY, HOME_ROUTINES_FIXTURE_KEY } from '../../app/homeBoxAppFixtures';
import { fixtureServices, renderApp } from '../../test/renderApp';

const API_KEY = 'whombat:fixture-home-api';
const H = homeHouseholdWords('en');
const W = homeBoxWords('en');
const BASE = homeBoxPath(FAKE_HOME_BOX.key);

function open(path: string, stored: Record<string, string> = {}) {
  for (const [key, value] of Object.entries({ [HOME_HOUSEHOLD_FIXTURE_KEY]: 'ready', ...stored }))
    localStorage.setItem(key, value);
  return renderApp(path, fixtureServices({ homeBoxes: 'owner' }));
}

const waitForEl = (selector: string) =>
  waitFor(() => {
    const found = document.querySelector(selector);
    if (!found) throw new Error(`no ${selector} yet`);
    return found as HTMLElement;
  });
const opened = () =>
  [...document.querySelectorAll('[data-home-rules-fold][aria-expanded="true"]')].map((b) =>
    b.getAttribute('data-home-rules-fold'),
  );
const folds = (room: string) => document.querySelector(`[data-home-rules-fold="${room}"]`) as HTMLElement;
const tabs = async () =>
  within(await screen.findByRole('navigation', { name: W.tabs.label }))
    .getAllByRole('link')
    .map((l) => l.textContent ?? '');
const before = (a: Element, b: Element) =>
  !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

afterEach(() => {
  for (const key of [API_KEY, HOME_HOUSEHOLD_FIXTURE_KEY, HOME_ROUTINES_FIXTURE_KEY])
    localStorage.removeItem(key);
});

describe('Routines on a Home box at 2.13 or later', () => {
  it('lists every routine once, before the goals, the plans and what makes routines', async () => {
    open(`${BASE}/routines`);
    const list = await waitForEl('[data-home-rules-group]');
    const goals = await waitForEl('[data-household-card="goals"]');
    const plans = await waitForEl('[data-household-advanced]');
    const templates = await waitForEl('[data-home-workshop-templates]');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(H.nav.routines);
    expect(before(list, goals) && before(goals, plans) && before(plans, templates)).toBe(true);
    expect(screen.getAllByRole('link', { name: 'Good night' })).toHaveLength(1);
    // Nothing here leads to a second page with the same list.
    expect(document.querySelector(`main a[href="${BASE}/automations"]`)).toBeNull();
    expect(screen.getByRole('link', { name: homeRoutineWords('en', 13).newRule })).toBeTruthy();
    // About twenty routines: every room is open, and can still be folded.
    const rooms = document.querySelectorAll('[data-home-rules-fold]').length;
    expect(opened()).toHaveLength(rooms);
    await userEvent.click(folds('kitchen'));
    expect(document.querySelector('[data-home-rules-group="kitchen"]')).toBeNull();
    expect(opened()).toHaveLength(rooms - 1);
  });

  it('takes the old Automations address there with what follows it', async () => {
    const { history } = open(`${BASE}/automations?from=mail#home-flows-place`);
    await waitFor(() => expect(history.location.pathname).toBe(`${BASE}/routines`));
    expect(history.location.search).toContain('from=mail');
    expect(history.location.hash).toBe('#home-flows-place');
  });

  it('folds a whole house’s routines by room, and is as they left it back from a routine', async () => {
    const user = userEvent.setup();
    const { history } = open(`${BASE}/routines`, { [HOME_ROUTINES_FIXTURE_KEY]: 'away' });
    await waitForEl('[data-home-rules-fold="garden"]');
    expect(opened()).toEqual([]);
    expect(document.querySelector('[data-home-rule]')).toBeNull();

    await user.click(folds('garden'));
    const garden = await waitForEl('[data-home-rules-group="garden"]');
    // What they all say about Home Assistant is said once, above them.
    const unread = homeRoutineWords('en', 13).ha.unknown;
    expect(screen.getAllByText(unread)).toHaveLength(1);
    expect(garden.textContent).not.toContain(unread);

    await user.click(within(garden).getAllByRole('link')[0] as HTMLElement);
    const back = await waitForEl('[data-home-rule-back]');
    expect(history.location.pathname).toContain(`${BASE}/automations/hr_`);
    await user.click(back);
    await waitForEl('[data-home-rules-group="garden"]');
    expect(history.location.pathname).toBe(`${BASE}/routines`);
    expect(opened()).toEqual(['garden']);

    const find = document.querySelector('[data-home-rules-find]') as HTMLElement;
    await user.type(find, 'study heating');
    await waitFor(() => expect(opened()).toEqual(['study']));
    await user.clear(find);
    await waitFor(() => expect(opened()).toEqual(['garden']));
  });

  it('gives Rooms only its own tabs, with the rooms before the mode and who’s home', async () => {
    open(`${BASE}/rooms`);
    const modes = await waitForEl('[data-home-modes]');
    expect(await tabs()).toEqual([W.tabs.rooms, W.tabs.devices]);
    expect(before(await screen.findByText('Kitchen'), modes)).toBe(true);
  });

  it('keeps Compare in Rooms while the Home box still compares', async () => {
    open(`${BASE}/rooms`, { [API_KEY]: '2.20' });
    await waitForEl('[data-home-section="paired"]');
    await waitFor(async () => {
      const names = await tabs();
      expect(names.map((n) => n.replace(/\d+$/, ''))).toEqual([W.tabs.rooms, W.tabs.devices, W.tabs.compare]);
    });
  });
});

describe('a Home box below 2.13', () => {
  it('keeps the Automations tab after Energy, its open list and its words', async () => {
    const { history } = open(`${BASE}/automations`, {
      [API_KEY]: '2.12',
      [HOME_ROUTINES_FIXTURE_KEY]: 'away',
    });
    await waitForEl('[data-home-rule]');
    const w = homeRoutineWords('en', 12);
    expect(history.location.pathname).toBe(`${BASE}/automations`);
    const names = await tabs();
    expect(names.indexOf(w.tab.label)).toBe(names.indexOf(W.tabs.energy) + 1);
    expect(document.querySelector('[data-home-rules-fold]')).toBeNull();
    expect(document.querySelectorAll('[data-home-rule]')).toHaveLength(156);
    expect(document.querySelector('[data-home-rules-shared]')).toBeNull();
    expect(screen.getAllByText(w.ha.unknown).length).toBeGreaterThan(3);
    expect(screen.getByRole('link', { name: w.newRule })).toBeTruthy();
    const page = document.querySelector('[data-home-section]') as HTMLElement;
    expect(page.textContent).toContain(w.tab.closing);

    history.push(BASE);
    const modes = await waitForEl('[data-home-modes]');
    expect(before(modes, await screen.findByText('Kitchen'))).toBe(true);
  });
});
