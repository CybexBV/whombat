import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { clearRememberedHouseStatus } from '@whombat/client/house/status';
import { afterEach, describe, expect, it } from 'vitest';
import { createWebFixtureFetch } from '../../app/fixtureFetch';
import { mockedServices, renderApp } from '../../test/renderApp';

/** Sam's fixture house, recording every pause and removal it answers. */
function recordingFetch(houseSwitchOff: 'seeded' | 'ready' = 'seeded') {
  const fixture = createWebFixtureFetch({ house: 'seeded', houseSwitchOff });
  const calls: { path: string; body: unknown }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
    const req = new Request(url, init);
    if (req.method === 'POST' && /\/home-assistant\/(pause|remove)$/.test(url.pathname)) {
      calls.push({ path: url.pathname.split('/').pop() ?? '', body: await req.clone().json() });
    }
    return fixture(req, init);
  };
  return { fetch, calls };
}

async function openNeeds(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole('heading', { name: 'House', level: 1 });
  await user.click(screen.getByRole('button', { name: 'House settings' }));
  const sheet = await screen.findByRole('dialog', { name: 'House settings' });
  await user.click(
    await within(sheet).findByRole('button', { name: 'Open: What still needs Home Assistant' }),
  );
  await within(sheet).findByRole('heading', { name: 'Devices' });
  return sheet;
}

describe('What still needs Home Assistant in House settings on the web', () => {
  afterEach(() => clearRememberedHouseStatus());

  it('names each thing with what to do, and leaving one behind takes it off the list', async () => {
    const user = userEvent.setup();
    const { fetch } = recordingFetch();
    renderApp('/house', mockedServices(fetch));
    const sheet = await openNeeds(user);

    for (const name of [
      'Hanglamp eettafel',
      'Tuinverlichting bij zonsondergang',
      'Poort dicht na tien minuten',
    ]) {
      expect(within(sheet).getByText(name)).toBeTruthy();
    }
    expect(within(sheet).getByText(/For you · Uses Hanglamp eettafel/)).toBeTruthy();
    expect(within(sheet).getByText(/Readings its move left behind/)).toBeTruthy();
    // Something Whombat itself uses is changed where it lives: no Leave behind for it.
    expect(
      within(sheet).queryByRole('button', { name: 'Leave behind: Tuinverlichting bij zonsondergang' }),
    ).toBeNull();

    await user.click(within(sheet).getByRole('button', { name: 'Leave behind: Spots keuken' }));
    await waitFor(() => expect(within(sheet).queryByText('Spots keuken')).toBeNull());
  });

  it('pauses Home Assistant with the switch, and says so', async () => {
    const user = userEvent.setup();
    const { fetch, calls } = recordingFetch();
    renderApp('/house', mockedServices(fetch));
    const sheet = await openNeeds(user);

    const sw = within(sheet).getByRole('switch', { name: 'Pause Home Assistant' });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    await user.click(sw);
    await waitFor(() => expect(sw.getAttribute('aria-checked')).toBe('true'));
    expect(calls).toEqual([{ path: 'pause', body: { sourceId: 'hsr_ha_thuis', paused: true } }]);
    expect(within(sheet).getByText(/Paused since/)).toBeTruthy();
  });

  it('doesn’t offer removing while something needs it', async () => {
    const user = userEvent.setup();
    const { fetch, calls } = recordingFetch();
    renderApp('/house', mockedServices(fetch));
    const sheet = await openNeeds(user);

    // The button waits until nothing needs it.
    expect(within(sheet).getByRole('button', { name: 'Remove' }).hasAttribute('disabled')).toBe(true);
    expect(calls).toEqual([]);
  });

  it('removes it once nothing needs it, and keeps the unmoved devices', async () => {
    const user = userEvent.setup();
    const { fetch, calls } = recordingFetch('ready');
    renderApp('/house', mockedServices(fetch));
    await screen.findByRole('heading', { name: 'House', level: 1 });
    await user.click(screen.getByRole('button', { name: 'House settings' }));
    const sheet = await screen.findByRole('dialog', { name: 'House settings' });
    await user.click(
      await within(sheet).findByRole('button', { name: 'Open: What still needs Home Assistant' }),
    );
    await within(sheet).findByText('Nothing needs Home Assistant any more. You can remove it.');

    await user.click(within(sheet).getByRole('button', { name: 'Remove' }));
    const ask = await screen.findByRole('alertdialog', { name: 'Remove Home Assistant?' });
    await user.click(within(ask).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('Kept from Home Assistant')).toBeTruthy();
    expect(screen.getByText('2 devices kept with their history')).toBeTruthy();
    expect(calls).toEqual([{ path: 'remove', body: { sourceId: 'hsr_ha_thuis' } }]);
  });
});
