import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { clearRememberedHouseStatus } from '@whombat/client/house/status';
import { afterEach, describe, expect, it } from 'vitest';
import { createWebFixtureFetch } from '../../app/fixtureFetch';
import { mockedServices, renderApp } from '../../test/renderApp';

function recordingFetch() {
  const fixture = createWebFixtureFetch({ house: 'seeded' });
  const calls: { method: string; path: string; search: string; body: unknown }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
    const req = new Request(url, init);
    if (url.pathname.includes('/energy/')) {
      const text = req.method === 'GET' ? '' : await req.clone().text();
      calls.push({
        method: req.method,
        path: url.pathname,
        search: url.search,
        body: text ? JSON.parse(text) : null,
      });
    }
    return fixture(req, init);
  };
  return { fetch, calls };
}

async function openEnergyPicks(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole('heading', { name: 'House', level: 1 });
  await user.click(screen.getByRole('button', { name: 'House settings' }));
  const sheet = await screen.findByRole('dialog', { name: 'House settings' });
  expect(await within(sheet).findByText(/8 meters · From Home Assistant/)).toBeTruthy();
  await user.click(within(sheet).getByRole('button', { name: 'Change: Energy meters' }));
  await within(sheet).findByText('Started from Home Assistant');
  return sheet;
}

describe('Energy meters picker in House settings on the web', () => {
  afterEach(() => clearRememberedHouseStatus());

  it('picks meters per role, saves owner picks, and resets back to suggestions', async () => {
    const user = userEvent.setup();
    const { fetch, calls } = recordingFetch();
    renderApp('/house', mockedServices(fetch));
    const sheet = await openEnergyPicks(user);

    // Starts on Grid in with Slimme meter · Energie import checked.
    const gridInSwitch = await within(sheet).findByRole('switch', {
      name: 'Use Slimme meter · Energie import for Grid in',
    });
    expect(gridInSwitch.getAttribute('aria-checked')).toBe('true');

    // Switch to Devices role and turn on Vaatwasser.
    await user.click(within(sheet).getByRole('button', { name: /Devices/ }));
    const dishwasher = await within(sheet).findByRole('switch', {
      name: 'Use Vaatwasser · Verbruik for Devices',
    });
    expect(dishwasher.getAttribute('aria-checked')).toBe('false');
    await user.click(dishwasher);
    expect(dishwasher.getAttribute('aria-checked')).toBe('true');

    await user.click(within(sheet).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    const savedPut = calls.find((c) => c.method === 'PUT')?.body as {
      picks: { devices: string[] };
    };
    expect(savedPut.picks.devices).toContain('hcp_dishwasher_energy');
    expect(await screen.findByText('Energy meters saved.')).toBeTruthy();
    expect(await within(sheet).findByText('Your picks')).toBeTruthy();

    // Reset back to Home Assistant's suggestions.
    await user.click(within(sheet).getByRole('button', { name: 'Reset to suggestions' }));
    await waitFor(() =>
      expect(calls.filter((c) => c.method === 'PUT').some((c) => (c.body as { reset?: boolean }).reset)).toBe(
        true,
      ),
    );
    expect(await within(sheet).findByText('Started from Home Assistant')).toBeTruthy();
  });

  it('filters by search and picked meters, and moves a meter across roles', async () => {
    const user = userEvent.setup();
    const { fetch } = recordingFetch();
    renderApp('/house', mockedServices(fetch));
    const sheet = await openEnergyPicks(user);

    // Search narrows candidates.
    await user.type(within(sheet).getByRole('searchbox', { name: 'Find a meter' }), 'Zonnepanelen');
    const solarInGrid = await within(sheet).findByRole('switch', {
      name: 'Use Zonnepanelen · Opbrengst for Grid in',
    });
    expect(solarInGrid.getAttribute('aria-checked')).toBe('false');
    expect(within(sheet).getByText(/In Solar/)).toBeTruthy();

    // Toggling it into Grid in removes it from Solar.
    await user.click(solarInGrid);
    expect(solarInGrid.getAttribute('aria-checked')).toBe('true');
    const solarTab = within(sheet).getByRole('button', { name: /^Solar$/ });
    expect(solarTab.textContent).toBe('Solar');
  });
});
