/**
 * Settings → the assistant → What it may do (settings-groups.md) against the fixture world with servers:
 * each server with Ask me first · Go ahead, asking before Go ahead and saving Ask me first at once; the keys
 * row by row with its folds; what it did, a link to Done. Facts (names, addresses, the request), not sentences.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { keptSitesText, permissionsText } from '@whombat/client';
import { burrow } from '@whombat/fixtures';
import { describe, expect, it, vi } from 'vitest';
import { createWebFixtureFetch } from '../../../app/fixtureFetch';
import { FIXTURE_KEPT_SITE } from '../../../app/keptSiteFixtures';
import { ASSISTANT_NAME } from '../../../app/oneFixtures';
import { mockedServices, renderApp } from '../../../test/renderApp';

const B = `/burrows/${burrow.slug}`;
const MAY = '/settings?tab=may';
const T = permissionsText(ASSISTANT_NAME);
const K = keptSitesText(ASSISTANT_NAME);

/** The fixture world with servers, recording every write; `risky` sets a server to Ask me first. */
function world() {
  const inner = createWebFixtureFetch({ hosts: true });
  const calls: { method: string; path: string; body: unknown }[] = [];
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
    const req = input instanceof Request ? input : new Request(url, init);
    if (req.method !== 'GET') {
      const text = await req.clone().text();
      calls.push({
        method: req.method,
        path: url.pathname.replace('/api/v1', ''),
        body: text ? JSON.parse(text) : undefined,
      });
    }
    return inner(req);
  });
  const risky = (server: string) =>
    inner(
      new Request(`http://whombat.test/api/v1${B}/hosts/servers/${server}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ asksFirst: 'risky' }),
      }),
    );
  return { fetch, calls, risky };
}

describe('Settings → the assistant → What it may do', () => {
  it('opens All keys at a key a link names (`&key=`)', async () => {
    renderApp(`${MAY}&key=settings.change`, mockedServices(world().fetch));
    const keys = await screen.findByRole('region', { name: T.keys });
    expect(await within(keys).findByRole('group', { name: 'All keys' })).toBeTruthy();
    expect(
      within(keys)
        .getByRole('button', { name: /^All keys/ })
        .getAttribute('aria-expanded'),
    ).toBe('true');
  });

  it('opens Everything it did on Done', async () => {
    const user = userEvent.setup();
    const app = renderApp(MAY, mockedServices(world().fetch));
    const did = await screen.findByRole('region', { name: T.did });
    const see = within(did).getByRole('link', { name: T.didButton });
    expect(see.getAttribute('href')).toBe('/done');
    await user.click(see);
    await waitFor(() => expect(app.location()).toBe('/done'));
  });

  it('is a page of Settings, by the assistant’s name', async () => {
    renderApp(MAY, mockedServices(world().fetch));
    expect(
      await screen.findByRole('heading', { name: `What ${ASSISTANT_NAME} may do`, level: 1 }),
    ).toBeTruthy();
    const row = document.querySelector('[data-settings-row="may"]') as HTMLElement;
    expect(row.getAttribute('aria-current')).toBe('page');
    expect(row.textContent).toContain(`What ${ASSISTANT_NAME} may do`);
    await waitFor(() => expect(document.querySelector('[data-agent-part="may"]')).toBeTruthy());
  });

  it('lists the websites kept signed in with until when, and Stop takes one away at once', async () => {
    const { fetch, calls } = world();
    const user = userEvent.setup();
    renderApp(MAY, mockedServices(fetch));
    const kept = await screen.findByRole('region', { name: K.title });
    expect(within(kept).getByText(FIXTURE_KEPT_SITE)).toBeTruthy();
    expect(within(kept).getByText(/^until /)).toBeTruthy();
    await user.click(within(kept).getByRole('button', { name: K.stopLabel(FIXTURE_KEPT_SITE) }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'DELETE')?.path).toMatch(new RegExp(`^${B}/kept-sites/kst_`)),
    );
    // With none left, the list isn't there.
    await waitFor(() => expect(screen.queryByRole('region', { name: K.title })).toBeNull());
  });
});
