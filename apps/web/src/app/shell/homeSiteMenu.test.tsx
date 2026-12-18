/**
 * The name's menu on a Home-only person's home on the account site (`/homebox/<key>`, docs/decisions/product-apps.md):
 * its Add is Whombat Home's own Add a home on this site, never Whombat's add page on another address; its other way
 * back is the person's homes. Against fixture mode's made-up Home box, seen by its owner with no Whombat.
 */
import { render, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { HomeBoxEntry } from '@whombat/client/home-box/v2';
import { homeBoxPath } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX, FAKE_HOME_OWN_HOST } from '@whombat/client/home-box-app/fake';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HomeFrameAccountProvider } from '../../features/homeBoxApp/frameAccount';
import { HomeOnlyApp } from '../../features/homeBoxApp/HomeOnlyApp';
import { HOME_ADD_PATH } from '../../features/homeBoxApp/homeOnlyPath';
import type { HomeBoxHub } from '../../features/homeBoxApp/hub';
import { liveT } from '../../i18n/live';
import { fixtureHomeBoxHub } from '../homeBoxAppFixtures';
import '../../test/renderApp';

const BASE = homeBoxPath(FAKE_HOME_BOX.key);

/** The made-up Home box, reached at its own address through its own Link: no Whombat of the person's carries it. */
function homeOnlyHub(): HomeBoxHub {
  const base = fixtureHomeBoxHub({
    as: 'owner',
    whombatName: 'Unused',
    open: () => {},
    openWhombat: () => {},
    joinMs: 1,
  });
  let from: readonly HomeBoxEntry[] | null = null;
  let entries: readonly HomeBoxEntry[] = [];
  return {
    ...base,
    entries() {
      const now = base.entries();
      if (now !== from) {
        from = now;
        entries = now.map((e) => ({
          ...e,
          via: [],
          reach: [{ route: 'own_link', host: FAKE_HOME_OWN_HOST }],
        }));
      }
      return entries;
    },
  };
}

const waitForEl = (selector: string) =>
  waitFor(() => {
    const found = document.querySelector(selector);
    if (!found) throw new Error(`no ${selector} yet`);
    return found as HTMLElement;
  });

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

describe('a Home-only person’s menu on the account site', () => {
  it('adds a home on Whombat Home’s own page, here, and goes back to the homes', async () => {
    const user = userEvent.setup();
    const heard = vi.fn(() => heard.mock.calls.length);
    window.addEventListener('whombat:navigate', heard);
    const onLeave = vi.fn();
    render(
      <HomeFrameAccountProvider value={{ signedIn: true, onAccount: () => {}, onSignOut: () => {} }}>
        <HomeOnlyApp hub={homeOnlyHub()} initial={BASE} onLeave={onLeave} />
      </HomeFrameAccountProvider>,
    );
    await waitForEl('[data-home-section="paired"]');
    await user.click(await waitForEl('[data-whombat-switcher]'));
    const adds = document.querySelectorAll('[data-menu-add]');
    expect(adds).toHaveLength(1);
    const add = adds[0] as HTMLElement;
    expect(add.textContent).toContain(liveT('pe.home.add'));
    // An action in this site, not a link to another address.
    expect(add.tagName).toBe('BUTTON');
    await user.click(add);
    expect(window.location.pathname).toBe(HOME_ADD_PATH);
    expect(heard).toHaveBeenCalled();
    window.removeEventListener('whombat:navigate', heard);

    await user.click(await waitForEl('[data-whombat-switcher]'));
    await user.click(await waitForEl('[data-home-only-whombats]'));
    await waitFor(() => expect(onLeave).toHaveBeenCalled());
  });
});
