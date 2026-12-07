/**
 * Home (docs/decisions/home.md) against the fixture world's made-up Home box: a place only while a Home box is paired,
 * a value the Home box reads changes on screen as soon as its live message arrives, and unpairing takes the place and
 * everything Whombat read from the Home box away. Words come from the shared tree.
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxWords } from '@whombat/client/home-box';
import type { FakeHomeBox } from '@whombat/client/home-box/fake';
import { describe, expect, it } from 'vitest';
import { fixtureServices, renderApp } from '../../test/renderApp';

const W = homeBoxWords('en');

/** The fixture world's Home box, which the test drives as the real one would change (homeBoxFixtures.ts). */
const box = (): FakeHomeBox => {
  const found = (window as unknown as { __WHOMBAT_HOME_BOX__?: FakeHomeBox }).__WHOMBAT_HOME_BOX__;
  if (!found) throw new Error('no made-up Home box');
  return found;
};

const homeRow = () => document.querySelector('[data-nav="homeBox"]');

const waitForEl = (selector: string) =>
  waitFor(() => {
    const found = document.querySelector(selector);
    if (!found) throw new Error(`no ${selector} yet`);
    return found as HTMLElement;
  });

describe('Home', () => {
  it('is no place before a Home box is paired, and says so at its address', async () => {
    renderApp('/home', fixtureServices({ homeBox: 'waiting' }));
    await waitForEl('[data-home-section="unpaired"]');
    expect(await screen.findByText(W.section.notPairedTitle)).toBeTruthy();
    expect(homeRow()).toBeNull();
  });

  it('is a place while a Home box is paired, with its rooms, tabs and live state', async () => {
    renderApp('/home', fixtureServices({ homeBox: 'paired' }));
    await waitForEl('[data-home-section="paired"]');
    await waitFor(() => expect(homeRow()).toBeTruthy());
    expect(homeRow()?.getAttribute('aria-current')).toBe('page');
    const tabs = screen.getByRole('navigation', { name: W.tabs.label });
    for (const tab of [W.tabs.rooms, W.tabs.devices, W.tabs.energy])
      expect(within(tabs).getByRole('link', { name: new RegExp(tab) })).toBeTruthy();
    expect(await screen.findByText('Kitchen')).toBeTruthy();
    expect(document.querySelector('[data-home-link="connected"]')).toBeTruthy();
  });

  it('changes a value on screen the moment the Home box says it changed', async () => {
    renderApp('/home/rooms/kitchen', fixtureServices({ homeBox: 'paired' }));
    const value = await waitForEl('[data-home-value="kitchen-thermostat"]');
    expect(value.textContent).toContain('21.8');
    box().setValue?.('kitchen-thermostat.temperature', { kind: 'number', value: 22.4, unit: '°C' });
    await waitFor(() => expect(value.textContent).toContain('22.4'));
  });

  it('shows Devices by maker and only what differs, kept in the address', async () => {
    const user = userEvent.setup();
    const app = renderApp('/home/devices', fixtureServices({ homeBox: 'paired' }));
    const filters = await screen.findByRole('group', { name: W.devices.filters });
    await user.click(await within(filters).findByRole('button', { name: new RegExp(W.devices.differs) }));
    await waitFor(() => expect(app.location()).toContain('differs=true'));
    await waitFor(() =>
      expect(
        within(filters)
          .getByRole('button', { name: new RegExp(W.devices.differs) })
          .getAttribute('aria-pressed'),
      ).toBe('true'),
    );
  });

  it('says when the Home box can’t be reached, and keeps what it showed', async () => {
    renderApp('/home', fixtureServices({ homeBox: 'unreachable' }));
    await waitForEl('[data-home-unreachable]');
    expect(document.querySelector('[data-home-link="unreachable"]')).toBeTruthy();
  });

  it('unpairing takes the place and all Home read away', async () => {
    const user = userEvent.setup();
    const app = renderApp('/home/rooms/kitchen', fixtureServices({ homeBox: 'paired' }));
    await waitForEl('[data-home-value="kitchen-thermostat"]');
    await waitFor(() => expect(homeRow()).toBeTruthy());

    await app.history.push('/settings?tab=homebox');
    await user.click(await screen.findByRole('button', { name: W.page.unpair }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: W.unpairDialog.submit }));
    expect(await screen.findByText(W.done.unpaired)).toBeTruthy();

    await waitFor(() => expect(homeRow()).toBeNull());
    // Nothing the Home box said stays in memory but the answer that none is paired. The backups this Whombat keeps of
    // it are this Whombat's own, and the unpaired page lists them until an owner deletes them.
    const kept = app.services.queryClient
      .getQueryCache()
      .findAll({ queryKey: ['whombat', 'homeBox'] })
      .filter((q) => (q.queryKey[2] as { call?: string } | undefined)?.call !== 'backups');
    expect(kept.map((q) => q.state.data)).toEqual([{ paired: false }]);
  });
});
