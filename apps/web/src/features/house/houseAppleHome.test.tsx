import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { clearRememberedHouseStatus } from '@whombat/client/house/status';
import { afterEach, describe, expect, it } from 'vitest';
import { createWebFixtureFetch } from '../../app/fixtureFetch';
import { mockedServices, renderApp } from '../../test/renderApp';

/** Sam's fixture house with Apple Home on, recording every Apple Home call it answers. */
function recordingFetch() {
  const fixture = createWebFixtureFetch({ house: 'seeded' });
  const calls: { method: string; path: string; search: string; body: unknown }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
    const req = new Request(url, init);
    if (url.pathname.includes('/apple-home')) {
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

async function openAppleHome(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole('heading', { name: 'House', level: 1 });
  await user.click(screen.getByRole('button', { name: 'House settings' }));
  const sheet = await screen.findByRole('dialog', { name: 'House settings' });
  expect(await within(sheet).findByText('On · 6 devices')).toBeTruthy();
  await user.click(within(sheet).getByRole('button', { name: 'Change: Apple Home' }));
  await within(sheet).findByText('Running');
  return sheet;
}

describe('Apple Home in House settings on the web', () => {
  afterEach(() => clearRememberedHouseStatus());

  it('shows the bridge’s status and the setup code only when asked', async () => {
    const user = userEvent.setup();
    const { fetch, calls } = recordingFetch();
    renderApp('/house', mockedServices(fetch));
    const sheet = await openAppleHome(user);

    expect(within(sheet).getByText('6 devices in Apple Home · Paired with 1 Apple device')).toBeTruthy();
    expect(within(sheet).queryByText('284-17-593')).toBeNull();
    // The page's own read never asks the box for the code; Show code does.
    const codeReads = () => calls.filter((c) => c.method === 'GET' && /code=(true|1)/.test(c.search));
    expect(codeReads()).toHaveLength(0);
    await user.click(within(sheet).getByRole('button', { name: 'Show code' }));
    expect(await within(sheet).findByText('284-17-593')).toBeTruthy();
    expect(codeReads()).toHaveLength(1);
    expect(within(sheet).getByRole('img', { name: 'Setup code for Apple Home' })).toBeTruthy();
    await user.click(within(sheet).getByRole('button', { name: 'Hide' }));
    expect(within(sheet).queryByText('284-17-593')).toBeNull();
  });

  it('saves the picks, with a door’s own “may also open” and its warning', async () => {
    const user = userEvent.setup();
    const { fetch, calls } = recordingFetch();
    renderApp('/house', mockedServices(fetch));
    const sheet = await openAppleHome(user);

    await user.click(await within(sheet).findByRole('switch', { name: 'Show Leeslamp' }));
    expect(within(sheet).getByRole('heading', { name: /What Apple Home shows · 7 of 149/ })).toBeTruthy();
    // A gate that only pulses never gets “may also open”; the garage door does, with its warning.
    expect(
      within(sheet).queryByRole('switch', { name: /Let Apple Home open, unlock or disarm Poort/ }),
    ).toBeNull();
    await user.click(within(sheet).getByRole('switch', { name: 'Show Garagedeur as a door' }));
    const allow = within(sheet).getByRole('switch', {
      name: 'Let Apple Home open, unlock or disarm Garagedeur',
    });
    expect(within(sheet).getAllByText(/can’t tell a tap from an automation/).length).toBeGreaterThan(0);
    await user.click(allow);
    await user.click(within(sheet).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(calls.some((c) => c.method === 'PUT')).toBe(true));
    const sent = calls.find((c) => c.method === 'PUT')?.body as {
      picks: { exposedDeviceIds: string[]; doors: { exposedDeviceIds: string[]; devicePolicies: object } };
    };
    expect(sent.picks.exposedDeviceIds).toContain('hdv_woonkamer_l1');
    expect(sent.picks.doors.exposedDeviceIds).toContain('hdv_door_garagedeur');
    expect(sent.picks.doors.devicePolicies).toEqual({ hdv_door_garagedeur: 'allow_act' });
    expect(await screen.findByText(/Saved\. Apple Home shows it/)).toBeTruthy();
  });

  it('words each of two switches when a device is both everyday and a door', async () => {
    const user = userEvent.setup();
    const { fetch } = recordingFetch();
    renderApp('/house', mockedServices(fetch));
    const sheet = await openAppleHome(user);

    const everyday = await within(sheet).findByRole('switch', { name: 'Show Carport' });
    const door = within(sheet).getByRole('switch', { name: 'Show Carport as a door' });
    const row = everyday.parentElement as HTMLElement;
    expect(door.parentElement).toBe(row);
    expect(within(row).getByText('Show')).toBeTruthy();
    expect(within(row).getByText('Show the door')).toBeTruthy();
    // A device with one switch needs no word beside it.
    const lamp = within(sheet).getByRole('switch', { name: 'Show Leeslamp' }).parentElement as HTMLElement;
    expect(within(lamp).queryByText('Show')).toBeNull();
    await user.click(door);
    expect(door.getAttribute('aria-checked')).toBe('true');
    expect(everyday.getAttribute('aria-checked')).toBe('false');
  });

  it('starts with what Home Assistant showed without saving it', async () => {
    const user = userEvent.setup();
    const { fetch, calls } = recordingFetch();
    renderApp('/house', mockedServices(fetch));
    const sheet = await openAppleHome(user);

    expect(await within(sheet).findByText('Start with what Home Assistant showed')).toBeTruthy();
    await user.click(within(sheet).getByRole('button', { name: 'Use these' }));
    expect(within(sheet).getByRole('heading', { name: /8 of 149/ })).toBeTruthy();
    expect(within(sheet).getByRole('switch', { name: 'Show Leeslamp' }).getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(calls.some((c) => c.method === 'PUT')).toBe(false);
  });

  it('asks before a reset, sends nothing when cancelled, and shows the new code after', async () => {
    const user = userEvent.setup();
    const { fetch, calls } = recordingFetch();
    renderApp('/house', mockedServices(fetch));
    const sheet = await openAppleHome(user);
    const resets = () => calls.filter((c) => c.path.endsWith('/apple-home/reset'));

    await user.click(within(sheet).getByRole('button', { name: 'Reset' }));
    let dialog = await screen.findByRole('alertdialog', { name: 'Reset Apple Home?' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(resets()).toHaveLength(0);

    await user.click(within(sheet).getByRole('button', { name: 'Reset' }));
    dialog = await screen.findByRole('alertdialog', { name: 'Reset Apple Home?' });
    await user.click(within(dialog).getByRole('button', { name: 'Reset pairing' }));
    expect(await within(sheet).findByText('531-62-874')).toBeTruthy();
    expect(resets()).toHaveLength(1);
  });

  it('turns Apple Home off', async () => {
    const user = userEvent.setup();
    const { fetch, calls } = recordingFetch();
    renderApp('/house', mockedServices(fetch));
    const sheet = await openAppleHome(user);
    await user.click(within(sheet).getByRole('switch', { name: 'Show in Apple Home' }));
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({ enabled: false }));
  });
});
