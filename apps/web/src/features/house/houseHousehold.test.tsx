import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { clearRememberedHouseStatus } from '@whombat/client/house/status';
import { afterEach, describe, expect, it } from 'vitest';
import { createWebFixtureFetch, type WebFixtureOptions } from '../../app/fixtureFetch';
import { mockedServices, renderApp } from '../../test/renderApp';

/** Sam's fixture house with the household, recording every House call it answers. */
function recordingFetch(options: WebFixtureOptions = { house: 'seeded' }) {
  const fixture = createWebFixtureFetch(options);
  const calls: { method: string; path: string; body: unknown }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
    const req = new Request(url, init);
    if (url.pathname.includes('/house/')) {
      const text = req.method === 'GET' ? '' : await req.clone().text();
      calls.push({ method: req.method, path: url.pathname, body: text ? JSON.parse(text) : null });
    }
    return fixture(req, init);
  };
  return { fetch, calls };
}

async function openSettings(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole('heading', { name: 'House', level: 1 });
  await user.click(screen.getByRole('button', { name: 'House settings' }));
  const sheet = await screen.findByRole('dialog', { name: 'House settings' });
  await within(sheet).findByText('18 rooms in 4 groups');
  return sheet;
}

describe('House for the household on the web', () => {
  afterEach(() => clearRememberedHouseStatus());

  it('lists each member under People with what they may do, and saves one member’s permissions and For you', async () => {
    const user = userEvent.setup();
    const { fetch, calls } = recordingFetch();
    renderApp('/house', mockedServices(fetch));
    const sheet = await openSettings(user);

    expect(await within(sheet).findByText('See · Use · Doors · Alerts')).toBeTruthy();
    expect(within(sheet).getByText('See')).toBeTruthy();
    expect(within(sheet).getAllByText('See · Use')).toHaveLength(2);
    expect(within(sheet).getByText(/follows their access in Settings → People/)).toBeTruthy();

    await user.click(within(sheet).getByRole('button', { name: 'Change: Mara' }));
    await within(sheet).findByText('What Mara may do');
    const doors = within(sheet).getByRole('switch', { name: 'Doors and gates' });
    expect(doors.getAttribute('aria-checked')).toBe('false');
    await user.click(doors);
    expect(doors.getAttribute('aria-checked')).toBe('true');
    // Mara's row starts with her room, the kids' bathroom and the chill room; one goes.
    expect(within(sheet).getByText('Chillruimte')).toBeTruthy();
    await user.click(within(sheet).getByRole('button', { name: 'Remove Chillruimte' }));
    await user.click(within(sheet).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/house/permissions'))).toBe(true));
    const sent = calls.find((c) => c.path.endsWith('/house/permissions'))?.body as {
      principalId: string;
      permissions: Record<string, boolean>;
      defaultForYou: { kind: string; roomId?: string }[];
    };
    expect(sent.principalId).toBe('prn_mara');
    expect(sent.permissions).toMatchObject({ see: true, use: true, doors: true, technical: false });
    expect(sent.defaultForYou.map((r) => r.roomId)).toEqual(['hrm_mara', 'hrm_kidsbad']);
    expect(await screen.findByText(/Mara sees it at once/)).toBeTruthy();
  });

  it('turns everything off with See House, and turns See House on with anything else', async () => {
    const user = userEvent.setup();
    const { fetch } = recordingFetch();
    renderApp('/house', mockedServices(fetch));
    const sheet = await openSettings(user);
    await user.click(await within(sheet).findByRole('button', { name: 'Change: Anna' }));
    await within(sheet).findByText('What Anna may do');

    const see = within(sheet).getByRole('switch', { name: 'See House' });
    await user.click(see);
    for (const name of ['See House', 'Use', 'Doors and gates', 'Alerts']) {
      expect(within(sheet).getByRole('switch', { name }).getAttribute('aria-checked')).toBe('false');
    }
    expect(within(sheet).getByText('The rest needs See House.')).toBeTruthy();
    await user.click(within(sheet).getByRole('switch', { name: 'Technical' }));
    expect(see.getAttribute('aria-checked')).toBe('true');
  });

  it('opens what Home Assistant has from its source, grouped by what Whombat can run', async () => {
    const user = userEvent.setup();
    const { fetch } = recordingFetch();
    renderApp('/house', mockedServices(fetch));
    const sheet = await openSettings(user);

    expect(await within(sheet).findByText('10 integrations · 20 devices')).toBeTruthy();
    await user.click(within(sheet).getByRole('button', { name: 'Open: What Home Assistant has' }));
    await within(sheet).findByText('Whombat can run these itself');
    expect(within(sheet).getByText('Whombat’s own connections cover these')).toBeTruthy();
    expect(within(sheet).getByText('These run through the maker’s cloud')).toBeTruthy();
    expect(within(sheet).getByText('Whombat can’t run these yet')).toBeTruthy();
    expect(within(sheet).getByText(/Without an admin, Whombat can’t see what automations do/)).toBeTruthy();

    // An integration's devices, and what uses one of them.
    await user.click(within(sheet).getByRole('button', { name: 'Open: Hue Bridge' }));
    await within(sheet).findByText('Spots keuken');
    await user.click(within(sheet).getByRole('button', { name: 'Open: Leeslamp' }));
    expect(await within(sheet).findByText('What uses it')).toBeTruthy();
    expect(await within(sheet).findByText('Welterusten')).toBeTruthy();
    expect(within(sheet).getByText('Avondlicht')).toBeTruthy();

    // Back goes a page back inside the inventory, then to the settings.
    await user.click(within(sheet).getByRole('button', { name: 'Back' }));
    await within(sheet).findByText('Spots keuken');
    await user.click(within(sheet).getByRole('button', { name: 'Back' }));
    await within(sheet).findByText('Whombat can run these itself');
    await user.click(within(sheet).getByRole('button', { name: 'Back' }));
    await within(sheet).findByText('18 rooms in 4 groups');
  });

  it('asks before it records a decision, and sends nothing when cancelled', async () => {
    const user = userEvent.setup();
    const { fetch, calls } = recordingFetch();
    renderApp('/house', mockedServices(fetch));
    const sheet = await openSettings(user);
    await user.click(await within(sheet).findByRole('button', { name: 'Open: What Home Assistant has' }));
    await user.click(await within(sheet).findByRole('button', { name: 'Open: Miele' }));
    await within(sheet).findByText('Vaatwasser');

    await user.click(within(sheet).getByRole('button', { name: 'Decide' }));
    let dialog = await screen.findByRole('alertdialog', { name: 'Miele' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(calls.some((c) => c.path.endsWith('/inventory/decide'))).toBe(false);

    await user.click(within(sheet).getByRole('button', { name: 'Decide' }));
    dialog = await screen.findByRole('alertdialog', { name: 'Miele' });
    await user.click(within(dialog).getByRole('button', { name: /Keep in Home Assistant/ }));
    await waitFor(() => expect(calls.some((c) => c.path.endsWith('/inventory/decide'))).toBe(true));
    expect(calls.find((c) => c.path.endsWith('/inventory/decide'))?.body).toMatchObject({
      itemKind: 'integration',
      itemKey: 'entry:miele',
      decision: 'keep_in_ha',
    });
    expect(await within(sheet).findAllByText(/Stays in Home Assistant/)).not.toHaveLength(0);
  });

  it('drops the admin token when the owner leaves the inventory', async () => {
    const user = userEvent.setup();
    const { fetch, calls } = recordingFetch();
    renderApp('/house', mockedServices(fetch));
    const sheet = await openSettings(user);
    await user.click(await within(sheet).findByRole('button', { name: 'Open: What Home Assistant has' }));
    await user.click(await within(sheet).findByRole('button', { name: 'Use a token' }));
    await user.type(within(sheet).getByLabelText('Token'), 'example-admin-token');
    await user.click(within(sheet).getByRole('button', { name: 'Use and read' }));
    await within(sheet).findByText(/An admin token, kept until/);
    const tokens = () => calls.filter((c) => c.path.endsWith('/inventory/token'));
    expect(tokens()[0]?.body).toMatchObject({ token: 'example-admin-token' });

    await user.click(within(sheet).getByRole('button', { name: 'Back' }));
    await within(sheet).findByText('18 rooms in 4 groups');
    await waitFor(() => expect(tokens().at(-1)?.body).toMatchObject({ token: null }));
  });

  it('shows a member the house the owner shares with them, without House settings', async () => {
    const { fetch } = recordingFetch({ house: 'seeded', channels: 'member' });
    renderApp('/house', mockedServices(fetch));
    await screen.findByRole('heading', { name: 'House', level: 1 });
    // The viewer's own short name heads the row; the owner's name says who picked it.
    expect(await screen.findByText(/^\S+’s own row$/)).toBeTruthy();
    expect(screen.getByText(/^\S+ picked these for you\. Pin or remove things here\.$/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'House settings' })).toBeNull();
    // Anna may use doors but not Technical: Doors and gates shows, Technical doesn't.
    expect(screen.getByRole('heading', { name: 'Doors and gates' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Technical' })).toBeNull();
    // Her row is what the owner picked for her, with no Technical tile.
    const forYou = screen.getByRole('region', { name: 'For you' });
    expect(within(forYou).getAllByRole('button', { name: /^(Kantoor Anna|Keuken|Irrigatie)$/ })).toHaveLength(
      3,
    );
    expect(within(forYou).getByText('Poort')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Technical' })).toBeNull();
    // Asking the assistant about the house is the owner's.
    expect(screen.queryByText(/about the house/)).toBeNull();
    expect(screen.getByText('18 rooms')).toBeTruthy();
    const nav = screen.getByRole('navigation', { name: 'Whombat' });
    expect(within(nav).getByRole('link', { name: 'House' })).toBeTruthy();
  });
});
