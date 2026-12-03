import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { clearRememberedHouseStatus } from '@whombat/client/house/status';
import { afterEach, describe, expect, it } from 'vitest';
import { createWebFixtureFetch } from '../../app/fixtureFetch';
import { fixtureServices, mockedServices, renderApp } from '../../test/renderApp';

describe('Whombat House on the web', () => {
  afterEach(() => {
    clearRememberedHouseStatus();
    try {
      localStorage.removeItem('whombat:house-status:v1');
    } catch {
      // ignore
    }
  });

  it('shows House in the sidebar after Inbox only when a house exists', async () => {
    const off = renderApp('/chat', fixtureServices({ house: 'off' }));
    const offNav = await screen.findByRole('navigation', { name: 'Whombat' });
    expect(within(offNav).getByRole('link', { name: /Inbox/ })).toBeTruthy();
    expect(within(offNav).queryByRole('link', { name: /^House$/ })).toBeNull();
    off.unmount();

    renderApp('/chat', fixtureServices({ house: 'seeded' }));
    const navLinks = await waitFor(() => {
      const nav = screen.getByRole('navigation', { name: 'Whombat' });
      const links = within(nav).getAllByRole('link');
      expect(links.some((l) => l.getAttribute('href') === '/house')).toBe(true);
      return links;
    });
    const inboxIdx = navLinks.findIndex((l) => l.getAttribute('href') === '/inbox');
    const houseIdx = navLinks.findIndex((l) => l.getAttribute('href') === '/house');
    expect(inboxIdx).toBeGreaterThanOrEqual(0);
    expect(houseIdx).toBe(inboxIdx + 1);
  });

  it('renders Sam’s House, toggles lights in a room sheet, confirms doors, edits For you, and opens Technical & Settings', async () => {
    const user = userEvent.setup();
    renderApp('/house', fixtureServices({ house: 'seeded' }));

    // Summary line & sections
    await screen.findByRole('heading', { name: 'House', level: 1 });
    expect(screen.getByText('11 lights on')).toBeTruthy();
    expect(screen.getByText('21.4° inside')).toBeTruthy();
    expect(screen.getByText('Keuken')).toBeTruthy();
    expect(screen.getByText('Garage')).toBeTruthy();

    // Open a room sheet and toggle a light
    await user.click(screen.getByRole('button', { name: /Keuken/ }));
    const roomSheet = await screen.findByRole('dialog', { name: 'Keuken' });
    expect(within(roomSheet).getAllByText(/Lights on at sunset/).length).toBeGreaterThan(0);
    const switches = within(roomSheet).getAllByRole('switch');
    expect(switches.length).toBeGreaterThan(0);
    const firstSwitch = switches[0] as HTMLElement;
    const beforeChecked = firstSwitch.getAttribute('aria-checked');
    await user.click(firstSwitch);
    await waitFor(() =>
      expect(within(roomSheet).getAllByRole('switch')[0]?.getAttribute('aria-checked')).not.toBe(
        beforeChecked,
      ),
    );
    await user.click(within(roomSheet).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Keuken' })).toBeNull());

    // Doors: Open asks for confirmation before running
    const openButtons = screen.getAllByRole('button', { name: 'Open' });
    expect(openButtons.length).toBeGreaterThan(0);
    await user.click(openButtons[0] as HTMLElement);
    const confirm = await screen.findByRole('alertdialog');
    expect(confirm.textContent).toMatch(/Open /);
    // Keyboard focus moves into the confirm and back to the door's button when it closes.
    expect(document.activeElement).toBe(confirm);
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(document.activeElement).toBe(openButtons[0]);

    // Confirm opening the door
    await user.click(screen.getAllByRole('button', { name: 'Open' })[0] as HTMLElement);
    const confirm2 = await screen.findByRole('alertdialog');
    const confirmBtn = within(confirm2)
      .getAllByRole('button')
      .find((b) => b.textContent !== 'Cancel');
    expect(confirmBtn).toBeTruthy();
    await user.click(confirmBtn as HTMLElement);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    // For you: Change mode shows Add and unpin buttons
    await user.click(screen.getByRole('button', { name: 'Change' }));
    expect(screen.getByRole('button', { name: 'Add' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Done' }));

    // Technical sheet + More detail
    // Technical sheet (subtitle matches mock)
    await user.click(screen.getByRole('button', { name: 'More detail' }));
    const techSheet = await screen.findByRole('dialog', { name: 'Technical' });
    expect(within(techSheet).getByText('Verwarming')).toBeTruthy();
    expect(within(techSheet).getByText('Warmtepomp')).toBeTruthy();
    await user.click(within(techSheet).getByRole('button', { name: 'Close' }));

    // Mara's room sheet: blinds, temperature ("20.6° now" / "Floor heating"), Mode ("Heat" + Change)
    const [maraTile] = screen.getAllByRole('button', { name: 'Mara' });
    expect(maraTile).toBeDefined();
    if (maraTile) await user.click(maraTile);
    const maraSheet = await screen.findByRole('dialog', { name: 'Mara' });
    expect(await within(maraSheet).findByText('20.6° now')).toBeTruthy();
    expect(within(maraSheet).getByText('Floor heating')).toBeTruthy();
    expect(within(maraSheet).getByText('Heat')).toBeTruthy();
    expect(within(maraSheet).queryByText(/More detail/)).toBeNull();
    const [maraClose] = within(maraSheet).getAllByRole('button', { name: 'Close' });
    if (maraClose) await user.click(maraClose);

    // Dedicated room sections: Laadpaal (Charging), Irrigatie (Watering), Bijkeuken (Freezer)
    const [laadTile] = screen.getAllByRole('button', { name: 'Laadpaal' });
    expect(laadTile).toBeDefined();
    if (laadTile) await user.click(laadTile);
    const laadSheet = await screen.findByRole('dialog', { name: 'Laadpaal' });
    expect(await within(laadSheet).findByText('Charging')).toBeTruthy();
    expect(within(laadSheet).getByText('7.4 kW')).toBeTruthy();
    await user.click(within(laadSheet).getByRole('button', { name: 'Close' }));

    const [irrTile] = screen.getAllByRole('button', { name: 'Irrigatie' });
    expect(irrTile).toBeDefined();
    if (irrTile) await user.click(irrTile);
    const irrSheet = await screen.findByRole('dialog', { name: 'Irrigatie' });
    expect(await within(irrSheet).findByText('Watering')).toBeTruthy();
    expect(within(irrSheet).getByText('Off')).toBeTruthy();
    await user.click(within(irrSheet).getByRole('button', { name: 'Close' }));

    // House settings sheet (owner only — no members' permissions section in step 1a)
    const settingsBtn = screen.getByRole('button', { name: 'House settings' });
    await user.click(settingsBtn);
    const settingsSheet = await screen.findByRole('dialog', { name: 'House settings' });
    expect(document.activeElement).toBe(settingsSheet);
    expect(within(settingsSheet).getByText('Sources')).toBeTruthy();
    expect(within(settingsSheet).getByText('3 devices to place')).toBeTruthy();
    expect(within(settingsSheet).getByText('2 switches need a word')).toBeTruthy();
    expect(within(settingsSheet).getByText('1 device gone')).toBeTruthy();
    expect(within(settingsSheet).getByText('Remove House')).toBeTruthy();
    expect(within(settingsSheet).queryByText(/who can use/i)).toBeNull();
    await user.click(within(settingsSheet).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'House settings' })).toBeNull());
    expect(document.activeElement).toBe(settingsBtn);
  });

  it('never offers Set up House when a member opens /house', async () => {
    const baseFetch = createWebFixtureFetch({ house: 'setup' });
    const memberFetch: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
      const req = new Request(url, init);
      const res = await baseFetch(req, init);
      if (req.method === 'GET' && url.pathname === '/api/v1/me') {
        const data = (await res.json()) as {
          memberships: Array<Record<string, unknown>>;
          [k: string]: unknown;
        };
        return Response.json({
          ...data,
          memberships: data.memberships.map((m) => ({ ...m, role: 'member', access: 'talk' })),
        });
      }
      return res;
    };
    const { location } = renderApp('/house', mockedServices(memberFetch));
    await waitFor(() => expect(location()).toBe('/channels'));
    expect(screen.queryByRole('link', { name: 'Set up House' })).toBeNull();
  });

  it('shows member wording without Set up House when HousePageScreen renders a 403 forbidden reply', async () => {
    const baseFetch = createWebFixtureFetch({ house: 'setup' });
    const forbiddenFetch: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
      const req = new Request(url, init);
      if (req.method === 'GET' && url.pathname.endsWith('/house/overview')) {
        return Response.json(
          { error: { code: 'not_allowed', message: 'Not allowed', details: { code: 'not_allowed' } } },
          { status: 403 },
        );
      }
      return baseFetch(req, init);
    };
    renderApp('/house', mockedServices(forbiddenFetch));
    await screen.findByText('House isn’t available for members yet.');
    expect(screen.queryByRole('link', { name: 'Set up House' })).toBeNull();
  });

  it('shows the source-not-answering banner and keeps live Victron readings when HA is down', async () => {
    renderApp('/house', fixtureServices({ house: 'down' }));
    await screen.findByRole('heading', { name: 'House', level: 1 });
    expect(screen.getByText(/Home Assistant isn’t answering/)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'House settings' }).length).toBeGreaterThan(0);
    expect(screen.getByText(/Solar 0\.4 kW/)).toBeTruthy();
  });

  it('previews sources, lets the owner classify ambiguous devices, and creates a house from /house/setup', async () => {
    const user = userEvent.setup();
    const { location } = renderApp('/house/setup', fixtureServices({ house: 'setup' }));
    await screen.findByRole('heading', { name: 'Set up House', level: 1 });

    expect(await screen.findByText('Home Assistant · Thuis')).toBeTruthy();
    expect(screen.getByText('Victron GX')).toBeTruthy();
    expect(screen.getByText('Poort relais')).toBeTruthy();

    // Only door-like switches start chosen; the pond pump waits for the owner (“Until you choose…”).
    const pumpGroup = screen.getByRole('group', { name: 'Pomp vijver' });
    for (const choice of within(pumpGroup).getAllByRole('button')) {
      expect(choice.getAttribute('aria-pressed')).not.toBe('true');
    }
    const relayGroup = screen.getByRole('group', { name: 'Poort relais' });
    expect(within(relayGroup).getByRole('button', { name: 'Door' }).getAttribute('aria-pressed')).toBe(
      'true',
    );
    await user.click(within(relayGroup).getByRole('button', { name: 'Door' }));
    expect(within(relayGroup).getByRole('button', { name: 'Door' }).getAttribute('aria-pressed')).toBe(
      'true',
    );

    await user.click(screen.getByRole('button', { name: 'Set up House' }));
    await waitFor(() => expect(location()).toBe('/house'));
    await screen.findByRole('heading', { name: 'House', level: 1 });
    expect(await screen.findByText('House is ready')).toBeTruthy();
  });

  it('says where to set House up later when the owner picks Not now', async () => {
    const user = userEvent.setup();
    const { location } = renderApp('/house/setup', fixtureServices({ house: 'setup' }));
    await screen.findByText('Poort relais');
    await user.click(screen.getByRole('button', { name: 'Not now' }));
    expect(await screen.findByText('You can set it up later from the connection’s page')).toBeTruthy();
    await waitFor(() => expect(location()).not.toBe('/house/setup'));
  });

  it('shows an Open House card on Home Assistant while keeping HA favourites and hiding Rooms, and offers setup before', async () => {
    const seeded = renderApp(
      '/things/connection%3Acon_home-assistant',
      fixtureServices({ services: true, connectors: 'connected', house: 'seeded' }),
    );
    await screen.findByRole('link', { name: 'Open House' });
    // Pinned HA favourites stay visible until later House steps cover them; Rooms moves into House.
    expect(screen.getByRole('heading', { name: 'Controls', level: 2 })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Rooms', level: 2 })).toBeNull();
    seeded.unmount();

    renderApp(
      '/things/connection%3Acon_home-assistant',
      fixtureServices({ services: true, connectors: 'connected', house: 'setup' }),
    );
    await screen.findByRole('link', { name: 'Set up House' });
    expect(await screen.findByRole('heading', { name: 'Controls', level: 2 })).toBeTruthy();
  });
});
