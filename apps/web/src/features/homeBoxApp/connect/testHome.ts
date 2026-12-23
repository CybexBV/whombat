/** The made-up home for the tests of the connector pages: a story of the demo, and what its Home box was asked. */

import { createMemoryHistory } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { homeBoxPath } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { createElement, StrictMode } from 'react';
import { vi } from 'vitest';
import { App } from '../../../app/App';
import type { fixtureHomeBoxHub } from '../../../app/homeBoxAppFixtures';
import { LOCALE_OVERRIDE_KEY } from '../../../app/theme/noFlash';
import { fixtureServices } from '../../../test/renderApp';

export const HOME = homeBoxPath(FAKE_HOME_BOX.key);
export const CONNECTORS = `${HOME}/connectors`;

export interface Stories {
  connectors?: 'empty' | 'busy' | 'address' | 'legacy';
  bring?: 'choose' | 'nopasskey' | 'later' | 'renew' | 'older';
  sources?: 'seeded' | 'held';
  api?: string;
  lang?: 'nl';
}
export function openHome(url: string, stories: Stories = {}) {
  for (const key of ['connectors', 'bring', 'sources', 'api'] as const)
    if (stories[key]) localStorage.setItem(`whombat:fixture-home-${key}`, stories[key]);
  if (stories.lang) sessionStorage.setItem(LOCALE_OVERRIDE_KEY, 'nl-NL');
  const history = createMemoryHistory({ initialEntries: [url] });
  function start() {
    const services = fixtureServices({ homeBoxes: 'owner' });
    const hub = services.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>;
    const openWhombat = vi.spyOn(hub, 'openWhombat');
    const calls = vi.spyOn(hub.app.session, 'call');
    // As the app itself starts: what a page does when it opens or closes must stand being done twice.
    const view = render(createElement(StrictMode, null, createElement(App, { services, history })));
    return { hub, calls, openWhombat, view };
  }
  let now = start();
  return {
    history,
    at: () => history.location.href.replace(HOME, ''),
    hub: () => now.hub,
    openWhombat: () => now.openWhombat,
    /** What the Home box was asked, by the call's name. */
    asked: (name: string) => now.calls.mock.calls.filter(([c]) => c === name).map(([, input]) => input),
    /** The tab again at the same address: a new page over the same history, with nothing in memory. */
    reload() {
      now.view.unmount();
      now = start();
    },
    back: () => act(() => history.back()),
  };
}
export const tidy = () => {
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
};

export const get = <T extends HTMLElement = HTMLElement>(selector: string, root: ParentNode = document) =>
  waitFor(() => {
    const el = root.querySelector<T>(selector);
    if (!el) throw new Error(`Waiting for ${selector}`);
    return el;
  });
export const press = async (name: string | RegExp) =>
  fireEvent.click(await screen.findByRole('button', { name }));
export async function address(value: string) {
  const form = await get('[data-connect-address]');
  fireEvent.change(await get('input', form), { target: { value } });
  fireEvent.click(await get('button[type="submit"]', form));
}
/** What the card is about now. */
export const next = async () => (await get('[data-connect-next]')).getAttribute('data-connect-next');
