/**
 * The Security page (Whombat security-watch.md) in the fixture world: the row at the end of Servers opens it, the groups
 * that ask nothing are folded, and Ignore moves a finding with Undo in the toast. A box's own answers cover the first
 * comparison, a page with nothing on it and a Whombat too old to have it.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SecurityView } from '@whombat/core';
import { SECURITY_MINOR } from '@whombat/protocol/session';
import { describe, expect, it, vi } from 'vitest';
import { createWebFixtureFetch } from '../../../app/fixtureFetch';
import { fixtureServices, mockedServices, renderApp } from '../../../test/renderApp';

const world = () => fixtureServices({ hosts: true, connectors: 'connected' });
const region = (name: string) => screen.findByRole('region', { name }, { timeout: 12_000 });

/** The fixture world with the box's own answer to the page, at a session minor. */
function boxAnswering(view: SecurityView, protocolMinor: number = SECURITY_MINOR) {
  const inner = createWebFixtureFetch({ hosts: true });
  const asked = vi.fn();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://whombat.test');
    if (!/\/burrows\/[^/]+\/security$/.test(url.pathname))
      return inner(input instanceof Request ? input : new Request(url, init));
    asked();
    return new Response(JSON.stringify(view), { headers: { 'content-type': 'application/json' } });
  };
  return { asked, services: mockedServices(fetch, { protocolMinor }) };
}

const empty: SecurityView = {
  findings: [],
  places: [],
  summary: 'Nothing found',
  note: 'What this can’t promise',
  readAt: new Date().toISOString(),
};

describe('Security', () => {
  it('opens from the Servers list, right after Open to the internet', async () => {
    const user = userEvent.setup();
    const app = renderApp('/servers', world());
    const rows = await screen.findByRole('navigation', { name: 'Servers' }, { timeout: 12_000 });
    const row = within(rows).getByRole('link', { name: /^Security/ });
    const hrefs = within(rows)
      .getAllByRole('link')
      .map((a) => a.getAttribute('href'));
    expect(hrefs[hrefs.indexOf('/internet') + 1]).toBe('/security');
    await user.click(row);
    await waitFor(() => expect(app.location()).toBe('/security'));
    expect(await screen.findByRole('heading', { level: 1, name: 'Security' })).toBeTruthy();
  });

  it('says for each finding how bad it is, where it runs and where to read more', async () => {
    renderApp('/security', world());
    const now = await region('Update now');
    const row = within(now).getByText('spiceterm').closest('[data-finding]') as HTMLElement;
    expect(within(row).getByText('Critical')).toBeTruthy();
    expect(within(row).getByText('Used in attacks')).toBeTruthy();
    expect(within(row).getByText('Update to 3.4.3')).toBeTruthy();
    expect(within(row).getByRole('link', { name: 'pve-02' }).getAttribute('href')).toBe(
      '/things/server%3Apve-02',
    );
    const advisory = within(row).getByRole('link', { name: 'CVE-2026-1234' });
    expect(advisory.getAttribute('target')).toBe('_blank');
    expect(within(row).getByText('and 2 more')).toBeTruthy();
    expect(within(row).getByRole('link', { name: 'Open the conversation' }).getAttribute('href')).toContain(
      '/chat?thread=',
    );
    // The assistant is still looking at the one for later.
    expect(within(await region('For later')).getByText(/is looking at this$/)).toBeTruthy();
    const places = await region('Where Whombat looked');
    expect(places.querySelector('[data-place-state="unsupported"]')?.textContent).toContain('studio');
  });

  it('keeps what asks nothing folded until it is opened', async () => {
    const user = userEvent.setup();
    renderApp('/security', world());
    const fine = await region('Doesn’t affect you');
    const fold = within(fine).getByRole('button', { name: /^Doesn’t affect you/ });
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    expect(within(fine).queryByText('openssh-server')).toBeNull();
    await user.click(fold);
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    expect(within(fine).getByText('openssh-server')).toBeTruthy();
  });

  it('Ignore moves a finding to Ignored, and Undo brings it back', async () => {
    const user = userEvent.setup();
    renderApp('/security', world());
    await user.click(within(await region('Update now')).getByRole('button', { name: 'Ignore' }));
    // It was the only one there, so the group goes.
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Update now' })).toBeNull());
    const ignored = await region('Ignored');
    await user.click(within(ignored).getByRole('button', { name: /^Ignored/ }));
    expect(within(ignored).getByText('spiceterm')).toBeTruthy();
    expect(within(ignored).getAllByRole('button', { name: 'Bring it back' })).toHaveLength(2);
    await user.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(within(await region('Update now')).getByText('spiceterm')).toBeTruthy();
  });

  it('Update starts it, and the finding says so', async () => {
    const user = userEvent.setup();
    renderApp('/security', world());
    // Only what Whombat can update itself has the button.
    expect(within(await region('For later')).queryByRole('button', { name: 'Update now' })).toBeNull();
    const now = await region('Update now');
    await user.click(within(now).getByRole('button', { name: 'Update now' }));
    expect(await within(now).findByText(/is updating this$/)).toBeTruthy();
    expect(within(now).queryByRole('button', { name: 'Update now' })).toBeNull();
  });

  it('Bring it back puts an ignored one where it belongs', async () => {
    const user = userEvent.setup();
    renderApp('/security', world());
    const ignored = await region('Ignored');
    await user.click(within(ignored).getByRole('button', { name: /^Ignored/ }));
    await user.click(within(ignored).getByRole('button', { name: 'Bring it back' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Ignored' })).toBeNull());
    expect(within(await region('For later')).getByText('libxml2')).toBeTruthy();
  });

  it('is calm before the first comparison', async () => {
    renderApp('/security', boxAnswering({ ...empty, readAt: null }).services);
    expect(await screen.findByText(/first comparison/, {}, { timeout: 12_000 })).toBeTruthy();
    expect(screen.queryByText(/^Checked/)).toBeNull();
    expect(screen.queryByText(empty.summary)).toBeNull();
  });

  it('shows the box’s summary, its note and a problem when nothing was found', async () => {
    renderApp('/security', boxAnswering({ ...empty, problem: 'A list is out of reach' }).services);
    expect(await screen.findByText(empty.summary, {}, { timeout: 12_000 })).toBeTruthy();
    expect(screen.getByText(/^Checked/)).toBeTruthy();
    expect(screen.getByText('A list is out of reach')).toBeTruthy();
    expect(screen.getByText(empty.note)).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Update now' })).toBeNull();
  });

  it('asks an older Whombat nothing, and leaves its row out of Servers', async () => {
    const box = boxAnswering(empty, SECURITY_MINOR - 1);
    const app = renderApp('/security', box.services);
    expect(await screen.findByText(/^Update this Whombat/, {}, { timeout: 12_000 })).toBeTruthy();
    expect(box.asked).not.toHaveBeenCalled();
    app.unmount();
    renderApp('/servers', boxAnswering(empty, SECURITY_MINOR - 1).services);
    expect(await screen.findByRole('link', { name: /^Open to the internet/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /^Security/ })).toBeNull();
  });
});
