import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { clearRememberedHouseStatus } from '@whombat/client/house/status';
import { afterEach, describe, expect, it } from 'vitest';
import { fixtureServices, renderApp } from '../../test/renderApp';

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
    await user.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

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
    await user.click(screen.getByRole('button', { name: 'More detail' }));
    const techSheet = await screen.findByRole('dialog', { name: 'Technical' });
    expect(within(techSheet).getByText('Warmtepomp')).toBeTruthy();
    await user.click(within(techSheet).getByRole('button', { name: 'Close' }));

    // House settings sheet (owner only — no members' permissions section in step 1a)
    await user.click(screen.getByRole('button', { name: 'House settings' }));
    const settingsSheet = await screen.findByRole('dialog', { name: 'House settings' });
    expect(within(settingsSheet).getByText('Sources')).toBeTruthy();
    expect(within(settingsSheet).getByText('3 devices to place')).toBeTruthy();
    expect(within(settingsSheet).getByText('2 switches need a word')).toBeTruthy();
    expect(within(settingsSheet).getByText('1 device gone')).toBeTruthy();
    expect(within(settingsSheet).getByText('Remove House')).toBeTruthy();
    expect(within(settingsSheet).queryByText(/who can use/i)).toBeNull();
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

    const relayGroup = screen.getByRole('group', { name: 'Poort relais' });
    await user.click(within(relayGroup).getByRole('button', { name: 'Door' }));
    expect(within(relayGroup).getByRole('button', { name: 'Door' }).getAttribute('aria-pressed')).toBe(
      'true',
    );

    await user.click(screen.getByRole('button', { name: 'Set up House' }));
    await waitFor(() => expect(location()).toBe('/house'));
    await screen.findByRole('heading', { name: 'House', level: 1 });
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
