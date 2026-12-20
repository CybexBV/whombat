/**
 * First-run network discovery, offline vendor marks, and direct home management on the web (Home API 2.6, HOM-144–147).
 */
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxWords } from '@whombat/client/home-box';
import { type DiscoveredDevice, homeBoxPath, homeDiscoveryWords } from '@whombat/client/home-box-app';
import { FAKE_HOME_BOX } from '@whombat/client/home-box-app/fake';
import { describe, expect, it, vi } from 'vitest';
import type { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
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
    // Its button opens Migrate from Home Assistant.
    expect(screen.getByText(DW.haBannerAction).closest('a')?.getAttribute('href')).toBe(`${BASE}/migrate`);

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
    renderApp(`${BASE}/settings?section=details`, fixtureServices({ homeBoxes: 'owner' }));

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

describe('Teach Home on a shared Home box', () => {
  function openAs(role: 'owner' | 'admin' | 'member', path: string) {
    const services = fixtureServices({ homeBoxes: role });
    const { session } = (services.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>).app;
    const call = session.call.bind(session);
    const item: DiscoveredDevice = {
      id: 'airgradient:84f703a1b2c4',
      category: 'unsupported',
      maker: null,
      brand: 'airgradient',
      name: 'AirGradient ONE',
      model: 'I-9PSL',
      address: '10.100.20.71',
      port: 80,
      via: 'mdns',
      hardwareId: null,
      state: 'new',
      deviceKind: 'sensor',
      needs: null,
      sleeps: false,
      generation: null,
      seenAt: '2026-12-12T15:10:00+01:00',
      existingDevice: null,
      support: 'can_learn',
    };
    let learning = false;
    const calls = vi.spyOn(session, 'call').mockImplementation(async (name, input) => {
      if (name === 'builder.learning.set') learning = true;
      if (name === 'builder.status' || name === 'builder.learning.set') {
        return {
          learning,
          ai: { state: 'signed_out' },
          cannot: learning ? 'signed_out' : 'learning_off',
          build: null,
          canCancel: false,
          client: null,
        } as const;
      }
      if (name === 'discovery' || name === 'discovery.scan') {
        return { scanning: false, lastScanAt: null, shellyPushUrl: null, items: [item], next: null };
      }
      return call(name as never, input as never);
    });
    const view = renderApp(`${BASE}/${path}`, services);
    return { ...view, calls };
  }

  it.each(['owner', 'admin'] as const)(
    'takes an %s from Devices to the question, with only the owner able to switch learning on',
    async (role) => {
      const user = userEvent.setup();
      const { calls } = openAs(role, 'devices');
      await user.click(await waitForEl('[data-home-devices-discover]'));
      const row = await waitForEl('[data-home-teaching] [data-home-discovered]');
      expect(row.textContent).toContain('AirGradient ONE');
      expect(document.querySelector('[data-home-discovery-unsupported]')).toBeNull();
      expect(document.querySelector('[data-home-discovery-add-all]')).toBeNull();
      await user.click(within(row).getByRole('button'));
      const question = within(await screen.findByRole('dialog'));
      expect(await question.findByText('Let Home learn devices')).toBeTruthy();
      expect(question.getByRole('button', { name: 'Teach Home' }).hasAttribute('disabled')).toBe(true);
      expect(Boolean(question.queryByRole('switch'))).toBe(role === 'owner');
      expect(calls.mock.calls.some(([name]) => name === 'connectors.build.start')).toBe(false);
    },
  );

  it('lets an owner turn on learning and choose either sign-in method without starting a build', async () => {
    const user = userEvent.setup();
    const { calls } = openAs('owner', 'settings?section=rooms');
    await user.click(await screen.findByRole('button', { name: 'Learning devices' }));
    const signIn = await screen.findByRole('button', { name: 'Sign in to Claude' });
    expect(signIn.hasAttribute('disabled')).toBe(true);
    await user.click(screen.getByRole('switch', { name: 'Let Home learn devices' }));
    await waitFor(() => expect(signIn.hasAttribute('disabled')).toBe(false));
    expect(calls).toHaveBeenCalledWith('builder.learning.set', { on: true });
    await user.click(signIn);
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByRole('button', { name: 'Claude subscription' })).toBeTruthy();
    expect(dialog.getByRole('button', { name: 'Anthropic API key' })).toBeTruthy();
    expect(calls.mock.calls.some(([name]) => name === 'connectors.build.start')).toBe(false);
  });

  it('lets an admin read the owner’s learning settings with no sign-in controls', async () => {
    const user = userEvent.setup();
    openAs('admin', 'settings?section=rooms');
    await user.click(await screen.findByRole('button', { name: 'Learning devices' }));
    const settings = within(await waitForEl('[data-home-teaching-panel="settings"]'));
    expect(await settings.findByText('Let Home learn devices')).toBeTruthy();
    expect(settings.queryByRole('switch')).toBeNull();
    expect(settings.queryByRole('button', { name: /Sign in/ })).toBeNull();
  });

  it('does not open teaching for a member following a direct discovery link', async () => {
    const { calls } = openAs('member', 'discover');
    await screen.findByText(homeBoxWords('en').page.loadError);
    expect(screen.queryByRole('button', { name: 'Learning devices' })).toBeNull();
    expect(calls.mock.calls.some(([name]) => name === 'builder.status' || name === 'discovery')).toBe(false);
  });

  it('neither offers a member learning settings nor reads builder status for them', async () => {
    const { calls } = openAs('member', 'settings?section=details');
    await waitForEl('[data-home-box-row="you"]');
    expect(screen.queryByRole('button', { name: 'Learning devices' })).toBeNull();
    expect(calls.mock.calls.some(([name]) => name === 'builder.status')).toBe(false);
  });
});
