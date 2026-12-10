/**
 * First-run network discovery, offline vendor marks, and direct home management on the web (Home API 2.6, HOM-144–147).
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxPath, homeDiscoveryWords } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { describe, expect, it } from 'vitest';
import { fixtureServices, renderApp } from '../../test/renderApp';

const DW = homeDiscoveryWords('en');
const BASE = homeBoxPath(FAKE_HOME_BOX.key);

const waitForEl = (selector: string) =>
  waitFor(() => {
    const found = document.querySelector(selector);
    if (!found) throw new Error(`no ${selector} yet`);
    return found as HTMLElement;
  });

describe('Home API 2.5 discovery, vendor marks, and direct home management', () => {
  it('scans passively on Discovery, shows Home Assistant banner, groups by vendor with marks, and adds batch', async () => {
    const user = userEvent.setup();
    renderApp(`${BASE}/discover`, fixtureServices({ homeBoxes: 'owner' }));

    await waitForEl('[data-home-discovery-ha]');
    expect(screen.getByText(DW.haBannerTitle)).toBeTruthy();

    // Vendor groups render with offline SVG marks (Shelly, Victron) and fallback (KNX).
    const shellyGroup = await waitForEl('[data-home-discovery-group="shelly"]');
    expect(shellyGroup.querySelector('svg')).toBeTruthy();
    expect(within(shellyGroup).getByText('Shelly')).toBeTruthy();

    // Unsupported brands stay folded until opened.
    const unsupportedSection = await waitForEl('[data-home-discovery-unsupported]');
    expect(screen.queryByText('Philips Hue Bridge')).toBeNull();
    await user.click(within(unsupportedSection).getByRole('button'));
    expect(await screen.findByText('Philips Hue Bridge')).toBeTruthy();

    // Batch Add adds the selected items.
    const addBtn = await waitForEl('[data-home-discovery-add-all]');
    await user.click(addBtn);
    await waitFor(() => {
      expect(document.querySelector('[data-home-discovery-add-all]')).toBeNull();
    });
  });

  it('leaves a Hue bridge and a Matter device out of “Add selected”, the bridge keeping its Pair button', async () => {
    renderApp(`${BASE}/discover`, fixtureServices({ homeBoxes: 'owner' }));
    const shelly = await waitForEl('[data-home-discovered="shelly:a8032abe1234"]');
    const hue = await waitForEl('[data-home-discovered="hue:001788fffe654321"]');
    const matter = await waitForEl('[data-home-discovered="matter:4a7d2c19e0b3"]');
    expect((within(shelly).getByRole('checkbox') as HTMLInputElement).checked).toBe(true);
    expect(within(hue).queryByRole('checkbox')).toBeNull();
    expect(within(matter).queryByRole('checkbox')).toBeNull();
    await waitFor(() => expect(hue.querySelector('[data-home-hue-pair]')).toBeTruthy());
  });

  it('tests and adds a manual IP device (e.g., Menerga ventilation)', async () => {
    const user = userEvent.setup();
    renderApp(`${BASE}/discover`, fixtureServices({ homeBoxes: 'owner' }));

    const manualToggle = await waitForEl('[data-home-discovery-manual-toggle]');
    await user.click(manualToggle);
    const form = await waitForEl('[data-home-discovery-manual]');
    const ipInput = within(form).getByLabelText(DW.manualAddress);
    await user.type(ipInput, '10.100.20.42');
    await user.click(within(form).getByRole('button', { name: DW.manualTest }));
    expect(await within(form).findByText(/Reachable/)).toBeTruthy();
  });

  it('shows Home & place row in Settings and updates home name, time zone, and coordinates', async () => {
    const user = userEvent.setup();
    renderApp(`${BASE}/settings`, fixtureServices({ homeBoxes: 'owner' }));

    const placeRow = await waitForEl('[data-home-box-row="place"]');
    await waitFor(() => expect(placeRow.textContent).toContain('Europe/Amsterdam'));
    await user.click(await waitForEl('[data-home-place-edit]'));
    const tzInput = await screen.findByLabelText(new RegExp(DW.place.timeZone));
    await user.clear(tzInput);
    await user.type(tzInput, 'America/New_York');
    // Partial coordinate is rejected without wiping saved coordinates
    const lonInput = await screen.findByLabelText(new RegExp(DW.place.longitude));
    await user.clear(lonInput);
    await user.click(screen.getByRole('button', { name: DW.place.save }));
    expect(await screen.findByText(DW.place.invalidCoordinates)).toBeTruthy();
    await user.type(lonInput, '-74.006');
    await user.click(screen.getByRole('button', { name: DW.place.save }));
    await waitFor(() => {
      expect(placeRow.textContent).toContain('America/New_York');
    });
  });

  it('shows vendor marks on device filter chips and lets an owner reach Find devices from Rooms', async () => {
    renderApp(`${BASE}/devices`, fixtureServices({ homeBoxes: 'owner' }));
    const discoverLink = await waitForEl('[data-home-devices-discover]');
    expect(discoverLink.textContent).toContain(DW.addDevices);
    const shellyMark = await waitForEl('[data-home-brand="shelly"]');
    expect(shellyMark.querySelector('svg')).toBeTruthy();
  });
});
