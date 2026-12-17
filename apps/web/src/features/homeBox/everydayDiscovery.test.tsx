/**
 * Find devices, where the first-use card's lamp step leads, as a screen reader gets it on the web: what the look on the
 * network found is said, every row's fields and buttons have the device they are for in their names, and a test's
 * answer arrives in a polite region that was there before it. Words come from the catalog, so these check names and roles, not sentences.
 */
import { waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxPath, homeDeviceSetupWords, homeDiscoveryWords } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { describe, expect, it } from 'vitest';
import { fixtureServices, renderApp } from '../../test/renderApp';

const DW = homeDiscoveryWords('en');
const PAIR = homeDeviceSetupWords('en').hue.pair;
const BASE = homeBoxPath(FAKE_HOME_BOX.key);

const waitForEl = (selector: string) =>
  waitFor(() => {
    const found = document.querySelector(selector);
    if (!found) throw new Error(`no ${selector} yet`);
    return found as HTMLElement;
  });

/** A row's device name, as the row shows it. */
const nameOf = (row: HTMLElement) => row.querySelector('[id$="-name"]')?.textContent ?? '';

describe('Find devices for a screen reader', () => {
  it('says what the look found, as a count rather than the word for looking', async () => {
    renderApp(`${BASE}/discover`, fixtureServices({ homeBoxes: 'owner' }));
    await waitForEl('[data-home-discovery-group="shelly"]');
    const said = await waitForEl('[data-home-discovery-said]');
    expect(said.getAttribute('role')).toBe('status');
    await waitFor(() => expect(said.textContent).toMatch(/^\d+ /));
  });

  it('names every row’s fields and buttons after its device, its own word first', async () => {
    renderApp(`${BASE}/discover`, fixtureServices({ homeBoxes: 'owner' }));
    const shelly = await waitForEl('[data-home-discovered="shelly:a8032abe1234"]');
    const hue = await waitForEl('[data-home-discovered="hue:001788fffe654321"]');
    const shellyName = nameOf(shelly);
    const hueName = nameOf(hue);
    expect(shellyName).not.toBe('');
    expect(hueName).not.toBe('');
    expect(
      within(shelly).getByRole('combobox', { name: `${DW.manage.deviceKind} ${shellyName}` }),
    ).toBeTruthy();
    // The device is in the button's name, which is what a screen reader's list of buttons and voice control use.
    const ignore = within(shelly).getByRole('button', { name: `${DW.ignore} ${shellyName}` });
    expect(ignore.hasAttribute('aria-describedby')).toBe(false);
    const pair = await waitFor(() => within(hue).getByRole('button', { name: `${PAIR} ${hueName}` }));
    expect(pair.hasAttribute('data-home-hue-pair')).toBe(true);
    expect(pair.hasAttribute('aria-describedby')).toBe(false);
  });

  it('says a test’s answer in a polite region that was there before it', async () => {
    const user = userEvent.setup();
    renderApp(`${BASE}/discover`, fixtureServices({ homeBoxes: 'owner' }));
    await user.click(await waitForEl('[data-home-discovery-manual-toggle]'));
    const form = await waitForEl('[data-home-discovery-manual]');
    const region = within(form).getByRole('status');
    expect(region.textContent).toBe('');
    await user.type(within(form).getByLabelText(DW.manualAddress), '10.100.20.42');
    await user.click(within(form).getByRole('button', { name: DW.manualTest }));
    await waitFor(() => expect(region.textContent).not.toBe(''));
    expect(within(form).getByRole('status')).toBe(region);
  });
});
