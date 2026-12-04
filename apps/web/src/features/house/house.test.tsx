import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { clearRememberedHouseStatus } from '@whombat/client/house/status';
import { afterEach, describe, expect, it } from 'vitest';
import { createWebFixtureFetch } from '../../app/fixtureFetch';
import { fixtureServices, mockedServices, renderApp } from '../../test/renderApp';

/**
 * Sam's fixture house, with one test's own answers in front: `answer` returns a Response to use instead of the
 * fixture's, or null to let the fixture answer (`base()` gives the fixture's own answer to change).
 */
function houseFetch(
  answer: (url: URL, base: () => Promise<Response>, req: Request) => Promise<Response | null>,
): typeof globalThis.fetch {
  const fixture = createWebFixtureFetch({ house: 'seeded' });
  return async (input, init) => {
    const url = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
    const req = new Request(url, init);
    const own = await answer(url, () => fixture(req.clone(), init), req);
    return own ?? fixture(req, init);
  };
}

describe('Whombat House on the web', () => {
  afterEach(() => {
    // Forgets the answer in memory and every burrow's stored copy, so no test starts with the last one's House.
    clearRememberedHouseStatus();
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
    const openButtons = screen.getAllByRole('button', { name: /^Open: / });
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
    await user.click(screen.getAllByRole('button', { name: /^Open: / })[0] as HTMLElement);
    const confirm2 = await screen.findByRole('alertdialog');
    const confirmBtn = within(confirm2)
      .getAllByRole('button')
      .find((b) => b.textContent !== 'Cancel');
    expect(confirmBtn).toBeTruthy();
    await user.click(confirmBtn as HTMLElement);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    // For you: Change mode shows Add and unpin buttons
    await user.click(screen.getByRole('button', { name: 'Change: For you' }));
    expect(screen.getByRole('button', { name: 'Add' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Done: For you' }));

    // Technical: the tile carries the house's own name for its heating group, and the row's line comes from the
    // house's own devices.
    expect(screen.getByRole('button', { name: 'Verwarming' })).toBeTruthy();
    const techLine = 'All running normally · vloerverwarming 34° · ventilatie normal';
    expect(screen.getByText(techLine)).toBeTruthy();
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
    // Switches, buttons and covers start everyday: a calm row to fine-tune them, no count asking for a word.
    expect(within(settingsSheet).getByText('Switches, buttons and covers')).toBeTruthy();
    expect(within(settingsSheet).queryByText(/need a word/)).toBeNull();
    expect(within(settingsSheet).getByText('1 device gone')).toBeTruthy();
    expect(within(settingsSheet).getByText('Remove House')).toBeTruthy();
    expect(within(settingsSheet).queryByText(/who can use/i)).toBeNull();
    await user.click(within(settingsSheet).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'House settings' })).toBeNull());
    expect(document.activeElement).toBe(settingsBtn);
  });

  it('lets the owner change what shows under Doors and gates and in Technical from House settings', async () => {
    const user = userEvent.setup();
    const baseFetch = createWebFixtureFetch({ house: 'seeded' });
    const sent: Record<string, unknown>[] = [];
    const recording: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(String(input instanceof Request ? input.url : input), 'http://whombat.test');
      const req = new Request(url, init);
      if (req.method === 'POST' && url.pathname.endsWith('/house/devices/set')) {
        sent.push((await req.clone().json()) as Record<string, unknown>);
      }
      return baseFetch(req, init);
    };
    renderApp('/house', mockedServices(recording));
    await screen.findByRole('heading', { name: 'House', level: 1 });
    await user.click(screen.getByRole('button', { name: 'House settings' }));
    const sheet = await screen.findByRole('dialog', { name: 'House settings' });

    // Doors and gates: a gate's relay found by its name can be taken out, after a question; a lock and a garage
    // cover always show.
    await user.click(await within(sheet).findByRole('button', { name: 'Change: Doors and gates' }));
    const poort = await within(sheet).findByRole('switch', { name: 'Poort under Doors and gates' });
    expect(poort.getAttribute('aria-checked')).toBe('true');
    for (const real of ['Voordeur', 'Garagedeur']) {
      expect(within(sheet).getByText(real)).toBeTruthy();
      expect(within(sheet).queryByRole('switch', { name: `${real} under Doors and gates` })).toBeNull();
    }
    expect(within(sheet).getAllByText(/Always shown/).length).toBeGreaterThanOrEqual(3);

    // Switching it off asks first and sends nothing until the owner says yes.
    await user.click(poort);
    const question = await screen.findByRole('alertdialog', { name: 'Take Poort out of Doors and gates?' });
    expect(within(question).getByText(/room screens and automations/)).toBeTruthy();
    await user.click(within(question).getByRole('button', { name: 'Cancel' }));
    expect(sent).toEqual([]);
    expect(poort.getAttribute('aria-checked')).toBe('true');
    await user.click(poort);
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Take it out' }),
    );
    await waitFor(() =>
      expect(
        within(sheet)
          .getByRole('switch', { name: 'Poort under Doors and gates' })
          .getAttribute('aria-checked'),
      ).toBe('false'),
    );
    expect(sent).toEqual([expect.objectContaining({ deviceClass: 'everyday' })]);
    // Putting it back narrows who may open it, so it needs no question.
    await user.click(within(sheet).getByRole('switch', { name: 'Poort under Doors and gates' }));
    await waitFor(() =>
      expect(
        within(sheet)
          .getByRole('switch', { name: 'Poort under Doors and gates' })
          .getAttribute('aria-checked'),
      ).toBe('true'),
    );
    expect(screen.queryByRole('alertdialog')).toBeNull();

    // Technical, under the house's own name for it: take a device out, and put it back.
    await user.click(within(sheet).getByRole('button', { name: 'Back' }));
    await user.click(await within(sheet).findByRole('button', { name: 'Change: Verwarming' }));
    await user.click(await within(sheet).findByRole('button', { name: 'Take out: Warmtepomp' }));
    await user.click(await within(sheet).findByRole('button', { name: 'Add: Warmtepomp' }));
    expect(await within(sheet).findByRole('button', { name: 'Take out: Warmtepomp' })).toBeTruthy();

    // And change its order: the first can't go up, and moving it down puts it after the next one, with one toast.
    const order = () =>
      within(sheet)
        .getAllByRole('button', { name: /^Take out: / })
        .map((b) => b.getAttribute('aria-label')?.replace('Take out: ', ''));
    await waitFor(() => expect(order().slice(0, 2)).toEqual(['Warmtepomp', 'Vloerverwarming']));
    expect(
      (within(sheet).getByRole('button', { name: 'Move Warmtepomp up' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    await user.click(within(sheet).getByRole('button', { name: 'Move Warmtepomp down' }));
    await waitFor(() => expect(order().slice(0, 2)).toEqual(['Vloerverwarming', 'Warmtepomp']));
    expect(await screen.findByText('Warmtepomp moved down')).toBeTruthy();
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
    // A member may open House; without a house shared with them it says so, and never offers to set one up.
    await screen.findByText(/shared House with you|House isn’t shared with you/);
    expect(location()).toBe('/house');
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
    expect(screen.getByText(/zonnepanelen and thuisbatterij live from Victron/)).toBeTruthy();
    // The doors keep their buttons, switched off, while Home Assistant doesn't answer.
    const openButtons = screen.getAllByRole('button', { name: /^Open: / });
    expect(openButtons.length).toBeGreaterThan(0);
    for (const button of openButtons) expect((button as HTMLButtonElement).disabled).toBe(true);
  });

  it('remembers House’s answer under the burrow’s own key and forgets it when cleared', async () => {
    renderApp('/house', fixtureServices({ house: 'seeded' }));
    await screen.findByRole('heading', { name: 'House', level: 1 });
    const keys = () => Object.keys(localStorage).filter((k) => k.startsWith('whombat:house-status:'));
    await waitFor(() => expect(keys().length).toBeGreaterThan(0));
    clearRememberedHouseStatus();
    expect(keys()).toEqual([]);
  });

  it('pages and searches all of a large house’s lights in “Add to For you”', async () => {
    const user = userEvent.setup();
    const lamps = Array.from({ length: 70 }, (_, i) => ({
      id: `hdv_lamp_${i + 1}`,
      name: `Lamp ${i + 1}`,
      nameKey: null,
      nameNumber: null,
      placement: 'room',
      roomId: 'hrm_woonkamer',
      deviceClass: 'everyday',
      ownerSetClass: true,
      needsClass: false,
      hidden: false,
      available: true,
      ambiguous: false,
      unregistered: false,
      gone: false,
      missingSince: null,
      climateLimits: null,
      engine: 'homeassistant',
      sourceId: 'hsr_ha_thuis',
      capabilityCount: 1,
      primaryKinds: ['light'],
      pairedContactId: null,
    }));
    const pagesAsked: string[] = [];
    const bigHouse = houseFetch(async (url) => {
      if (!url.pathname.endsWith('/house/devices')) return null;
      const q = (url.searchParams.get('q') ?? '').toLowerCase();
      const offset = Number(url.searchParams.get('cursor') ?? '0');
      pagesAsked.push(`${q}@${offset}`);
      const found = lamps.filter((l) => l.name.toLowerCase().includes(q));
      const page = found.slice(offset, offset + 30);
      const next = offset + 30 < found.length ? String(offset + 30) : null;
      return Response.json({ devices: page, nextCursor: next, total: found.length });
    });
    renderApp('/house', mockedServices(bigHouse));
    await screen.findByRole('heading', { name: 'House', level: 1 });
    await user.click(screen.getByRole('button', { name: 'Change: For you' }));
    await user.click(screen.getByRole('button', { name: 'Add' }));
    const pick = await screen.findByRole('dialog', { name: 'Add to For you' });
    await within(pick).findByText('Lamp 30');
    expect(within(pick).queryByText('Lamp 45')).toBeNull();

    await user.click(within(pick).getByRole('button', { name: 'Show more' }));
    expect(await within(pick).findByText('Lamp 45')).toBeTruthy();

    await user.type(
      within(pick).getByRole('searchbox', { name: 'Find a room, a light or a door' }),
      'Lamp 67',
    );
    expect(await within(pick).findByText('Lamp 67')).toBeTruthy();
    await waitFor(() => expect(within(pick).queryByText('Lamp 45')).toBeNull());
    expect(pagesAsked).toContain('lamp 67@0');
  });

  it('labels a press control Press, and leaves Home Assistant’s class words out of More detail', async () => {
    const user = userEvent.setup();
    const withChime = houseFetch(async (url, base) => {
      if (!url.pathname.endsWith('/house/rooms/hrm_keuken')) return null;
      const room = (await (await base()).json()) as { devices: Array<Record<string, unknown>> };
      const light = room.devices[0] as { capabilities: Array<Record<string, unknown>> };
      const cap = light.capabilities[0] as { state: Record<string, unknown> };
      room.devices.push({
        ...light,
        id: 'hdv_chime',
        name: 'Bel',
        extraReadingCount: 0,
        capabilities: [
          { ...cap, id: 'hcp_chime', kind: 'button', name: 'Bel', state: { ...cap.state, on: undefined } },
        ],
      });
      return Response.json(room);
    });
    renderApp('/house', mockedServices(withChime));
    await screen.findByRole('heading', { name: 'House', level: 1 });
    await user.click(screen.getByRole('button', { name: /Keuken/ }));
    const sheet = await screen.findByRole('dialog', { name: 'Keuken' });
    expect(await within(sheet).findByRole('button', { name: 'Press' })).toBeTruthy();
    expect(within(sheet).queryByRole('button', { name: 'Button' })).toBeNull();
    await user.click(within(sheet).getByRole('button', { name: 'Close' }));

    // Technical → a device's More detail lists its readings without the source's own class words.
    await user.click(screen.getByRole('button', { name: 'More detail' }));
    const tech = await screen.findByRole('dialog', { name: 'Technical' });
    await user.click(within(tech).getByRole('button', { name: /Warmtepomp/ }));
    await within(tech).findByText('Supply temperature');
    expect(within(tech).queryByText('temperature')).toBeNull();
    expect(within(tech).queryByText('power')).toBeNull();
  });

  it('lets the owner pick a choice and type a number in a device’s settings, within its range', async () => {
    const user = userEvent.setup();
    renderApp('/house', fixtureServices({ house: 'seeded' }));
    await screen.findByRole('heading', { name: 'House', level: 1 });
    await user.click(screen.getByRole('button', { name: 'More detail' }));
    const tech = await screen.findByRole('dialog', { name: 'Technical' });

    // A choice: Change opens the options, picking one sends it.
    await user.click(within(tech).getByRole('button', { name: /Ventilatie/ }));
    await within(tech).findByText('Ventilation level');
    const level = within(tech).getByText('Ventilation level').closest('[data-house-setting]') as HTMLElement;
    expect(within(level).getByText('Normal')).toBeTruthy();
    await user.click(within(level).getByRole('button', { name: /^Change\b/ }));
    await user.selectOptions(
      within(level).getByRole('combobox', { name: 'Choose Ventilation level' }),
      'Boost',
    );
    await waitFor(() => expect(within(level).getByText('Boost')).toBeTruthy());
    await user.click(within(tech).getByRole('button', { name: 'Back' }));

    // A number: its range shows, a number outside it is refused on the row, one inside it is sent.
    await user.click(within(tech).getByRole('button', { name: /Warmtepomp/ }));
    await within(tech).findByText('Hot water target');
    const target = () =>
      within(tech).getByText('Hot water target').closest('[data-house-setting]') as HTMLElement;
    expect(within(target()).getByText('50°C · 40 to 60°C')).toBeTruthy();
    await user.click(within(target()).getByRole('button', { name: /^Change\b/ }));
    const field = within(tech).getByRole('textbox', { name: 'New value for Hot water target' });
    await user.clear(field);
    await user.type(field, '75{Enter}');
    expect(within(target()).getByRole('alert').textContent).toContain('60');
    await user.clear(field);
    await user.type(field, '55{Enter}');
    await waitFor(() => expect(within(target()).getByText('55°C · 40 to 60°C')).toBeTruthy());
    expect(within(tech).queryByRole('textbox', { name: 'New value for Hot water target' })).toBeNull();
  });

  it('says a setting is on its way, sends it once, and says so when the box refuses it or no answer comes', async () => {
    const user = userEvent.setup();
    const acts: unknown[] = [];
    let answer!: (res: Response | Error) => void;
    const settings = houseFetch(async (url, _base, req) => {
      if (req.method === 'POST' && url.pathname.endsWith('/house/act')) {
        acts.push(await req.clone().json());
        const res = await new Promise<Response | Error>((r) => {
          answer = r;
        });
        if (res instanceof Error) throw res;
        return res;
      }
      return null;
    });
    renderApp('/house', mockedServices(settings));
    await screen.findByRole('heading', { name: 'House', level: 1 });
    await user.click(screen.getByRole('button', { name: 'More detail' }));
    const tech = await screen.findByRole('dialog', { name: 'Technical' });
    await user.click(within(tech).getByRole('button', { name: /Warmtepomp/ }));
    await within(tech).findByText('Hot water target');
    const row = () =>
      within(tech).getByText('Hot water target').closest('[data-house-setting]') as HTMLElement;
    const setTo = async (value: string) => {
      await user.click(within(row()).getByRole('button', { name: /^Change\b/ }));
      const field = within(tech).getByRole('textbox', { name: 'New value for Hot water target' });
      await user.clear(field);
      await user.type(field, `${value}{Enter}`);
    };

    // On its way: said as such, and a second tap sends nothing until the box answers.
    await setTo('55');
    expect(await within(row()).findByText(/Setting to 55°C…/)).toBeTruthy();
    const change = within(row()).getByRole('button', { name: /^Change\b/ });
    expect((change as HTMLButtonElement).disabled).toBe(true);
    await user.click(change);
    expect(acts).toHaveLength(1);

    // Refused: the box's reason, and the value the device still has.
    answer(
      Response.json(
        { error: { code: 'conflict', message: 'Busy', details: { code: 'busy' } } },
        { status: 409 },
      ),
    );
    expect((await within(row()).findByRole('alert')).textContent).toMatch(/busy/);
    expect(within(row()).getByText(/^50°C/)).toBeTruthy();

    // No answer at all: it may have changed, so it says to check the device.
    await setTo('45');
    await waitFor(() => expect(acts).toHaveLength(2));
    answer(new TypeError('Failed to fetch'));
    expect((await within(row()).findByRole('alert')).textContent).toMatch(/confirmation/);
    expect(within(row()).getByText(/^50°C/)).toBeTruthy();
  });

  it('opens a reading’s history, shows the house’s energy and what Home Assistant brought over', async () => {
    const user = userEvent.setup();
    renderApp('/house', fixtureServices({ house: 'seeded', houseHistory: true }));
    await screen.findByRole('heading', { name: 'House', level: 1 });
    await user.click(screen.getByRole('button', { name: 'More detail' }));
    const tech = await screen.findByRole('dialog', { name: 'Technical' });

    // Energy sits in Technical once the house has recorded some.
    const energy = await within(tech).findByRole('region', { name: 'Energy' });
    expect(within(energy).getByRole('button', { name: 'Day', pressed: true })).toBeTruthy();
    expect(within(energy).getByText('Grid in')).toBeTruthy();

    // A reading opens its own page: the value now, then its history, ending now.
    await user.click(within(tech).getByRole('button', { name: /Warmtepomp/ }));
    await user.click(await within(tech).findByRole('button', { name: /Supply temperature/ }));
    expect(await within(tech).findByRole('heading', { name: 'Supply temperature', level: 2 })).toBeTruthy();
    const card = within(tech).getByRole('region', { name: 'Supply temperature history, 24h' });
    expect(await within(card).findByText('Avg')).toBeTruthy();
    await user.click(within(card).getByRole('button', { name: '7d' }));
    expect(await within(tech).findByRole('region', { name: 'Supply temperature history, 7d' })).toBeTruthy();
    // The owner may bring the device's history over from Home Assistant.
    expect(within(tech).getByRole('button', { name: 'Import from Home Assistant' })).toBeTruthy();
    // Escape goes back to the device first.
    await user.keyboard('{Escape}');
    expect(await within(tech).findByRole('button', { name: /Supply temperature/ })).toBeTruthy();
    expect(within(tech).getByText('Mode').closest('button')).toBeNull();

    // House settings says, under the Home Assistant source, what came over.
    await user.click(within(tech).getByRole('button', { name: 'Close' }));
    await user.click(screen.getByRole('button', { name: 'House settings' }));
    const sheet = await screen.findByRole('dialog', { name: 'House settings' });
    const row = (await within(sheet).findByText('History from Home Assistant')).closest(
      '[data-house-source-history]',
    ) as HTMLElement;
    expect(within(row).getByText(/hours brought over/)).toBeTruthy();
  });

  it('lists, adds, changes and removes room screens in House settings', async () => {
    const user = userEvent.setup();
    renderApp('/house', fixtureServices({ house: 'seeded' }));
    await screen.findByRole('heading', { name: 'House', level: 1 });
    await user.click(screen.getByRole('button', { name: 'House settings' }));
    const sheet = await screen.findByRole('dialog', { name: 'House settings' });

    // The reference's Keuken row: what it shows, and Change.
    await within(sheet).findByText('Room screens');
    expect(within(sheet).getByText('Lights, blinds, scenes and the driveway still')).toBeTruthy();

    // Wrong letters are said under the letters; the right ones add the screen.
    await user.click(within(sheet).getByRole('button', { name: 'Add a room screen' }));
    const letters = within(sheet).getByRole('textbox', { name: 'The six letters' });
    await user.type(letters, 'wrngxx');
    await user.type(within(sheet).getByRole('textbox', { name: 'Name' }), 'Hall tablet');
    await user.selectOptions(within(sheet).getByRole('combobox', { name: 'Room' }), 'Buiten');
    await user.click(within(sheet).getByRole('button', { name: 'Add screen' }));
    expect((await within(sheet).findByRole('alert')).textContent).toMatch(/letters/);
    await user.clear(letters);
    await user.type(letters, 'ab-cd-ef');
    expect((letters as HTMLInputElement).value).toBe('ABCDEF');
    await user.click(within(sheet).getByRole('button', { name: 'Add screen' }));
    expect(await screen.findByText('Hall tablet is added.')).toBeTruthy();
    expect(await within(sheet).findByText('Hall tablet')).toBeTruthy();
    expect(within(sheet).getByText('Buiten · Lights, blinds and scenes')).toBeTruthy();

    // Change: another room, then remove it after a question.
    await user.click(within(sheet).getByRole('button', { name: 'Change: Hall tablet' }));
    await user.selectOptions(within(sheet).getByRole('combobox', { name: 'Room' }), 'Keuken');
    await user.click(within(sheet).getByRole('button', { name: 'Save' }));
    expect(await within(sheet).findByText('Keuken · Lights, blinds and scenes')).toBeTruthy();
    await user.click(within(sheet).getByRole('button', { name: 'Change: Hall tablet' }));
    await user.click(within(sheet).getByRole('button', { name: 'Remove' }));
    const ask = await screen.findByRole('alertdialog', { name: 'Remove Hall tablet?' });
    await user.click(within(ask).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('Hall tablet is removed.')).toBeTruthy();
    await waitFor(() => expect(within(sheet).queryByText('Hall tablet')).toBeNull());
    expect(within(sheet).getByText('Keuken')).toBeTruthy();
  });

  it('puts doors, a whole-house scene and a calendar on a room screen, and takes a door off again', async () => {
    const user = userEvent.setup();
    renderApp('/house', fixtureServices({ house: 'seeded' }));
    await screen.findByRole('heading', { name: 'House', level: 1 });
    await user.click(screen.getByRole('button', { name: 'House settings' }));
    const sheet = await screen.findByRole('dialog', { name: 'House settings' });

    await user.click(await within(sheet).findByRole('button', { name: 'Change: Keuken' }));
    const doors = within(sheet).getByRole('region', { name: 'Doors and gates' });
    await user.click(within(doors).getByRole('switch', { name: 'Show Poort on this screen' }));
    await user.click(within(doors).getByRole('switch', { name: 'Show Achterdeur on this screen' }));
    const scenes = within(sheet).getByRole('region', { name: 'Scenes for the whole house' });
    expect(within(scenes).getByText('Whole house')).toBeTruthy();
    await user.click(within(scenes).getByRole('switch', { name: 'Show Goedenavond on this screen' }));
    const calendar = within(sheet).getByRole('combobox', { name: /^Calendar/ });
    await waitFor(() => expect((calendar as HTMLSelectElement).disabled).toBe(false));
    await user.selectOptions(calendar, 'Family · sam@example.com');
    await user.click(within(sheet).getByRole('button', { name: 'Save' }));
    expect(await within(sheet).findByText(/2 doors · Family calendar/)).toBeTruthy();

    // Taking one off: the screen keeps the other.
    await user.click(within(sheet).getByRole('button', { name: 'Change: Keuken' }));
    const again = within(sheet).getByRole('region', { name: 'Doors and gates' });
    const poort = within(again).getByRole('switch', { name: 'Show Poort on this screen' });
    expect(poort.getAttribute('aria-checked')).toBe('true');
    await user.click(poort);
    await user.click(within(sheet).getByRole('button', { name: 'Save' }));
    expect(await within(sheet).findByText(/1 door · Family calendar/)).toBeTruthy();
  });

  it('says to wait ten minutes after five wrong letters, and leaves the room out when the screen is named after it', async () => {
    const user = userEvent.setup();
    renderApp('/house', fixtureServices({ house: 'seeded' }));
    await screen.findByRole('heading', { name: 'House', level: 1 });
    await user.click(screen.getByRole('button', { name: 'House settings' }));
    const sheet = await screen.findByRole('dialog', { name: 'House settings' });

    await user.click(await within(sheet).findByRole('button', { name: 'Add a room screen' }));
    await user.type(within(sheet).getByRole('textbox', { name: 'Name' }), 'Hall tablet');
    await user.selectOptions(within(sheet).getByRole('combobox', { name: 'Room' }), 'Buiten');
    const letters = within(sheet).getByRole('textbox', { name: 'The six letters' });
    for (let i = 0; i < 5; i++) {
      await user.clear(letters);
      await user.type(letters, 'wrngxx');
      await user.click(within(sheet).getByRole('button', { name: 'Add screen' }));
      await within(sheet).findByRole('alert');
    }
    await waitFor(() => expect(within(sheet).getByRole('alert').textContent).toMatch(/ten minutes/));
    await user.click(within(sheet).getByRole('button', { name: 'Cancel' }));

    // The Keuken screen shows Keuken: its remove question doesn't say the room twice.
    await user.click(await within(sheet).findByRole('button', { name: 'Change: Keuken' }));
    await user.click(within(sheet).getByRole('button', { name: 'Remove' }));
    const ask = await screen.findByRole('alertdialog', { name: 'Remove Keuken?' });
    expect(ask.textContent).toContain('its room');
    expect(ask.textContent).not.toContain('showing Keuken');
  });

  it('draws a pinned blind and thermostat as what they are, and sends a blind’s Close once', async () => {
    const user = userEvent.setup();
    let release!: () => void;
    const acts: unknown[] = [];
    const pinned = houseFetch(async (url, base, req) => {
      if (url.pathname.endsWith('/house/overview')) {
        const overview = (await (await base()).json()) as { forYou: unknown[] };
        overview.forYou.push(
          {
            kind: 'device',
            deviceId: 'hdv_mara_raam',
            roomId: 'hrm_mara',
            roomName: 'Mara',
            name: 'Raam',
            capabilityId: 'hcp_mara_raam',
            capabilityKind: 'cover',
            on: null,
            available: true,
            stale: false,
            canAct: true,
            status: { kind: 'cover', state: 'open', position: 100 },
          },
          {
            kind: 'device',
            deviceId: 'hdv_mara_floor',
            roomId: 'hrm_mara',
            roomName: 'Mara',
            name: 'Floor heating',
            capabilityId: 'hcp_mara_floor',
            capabilityKind: 'climate',
            on: null,
            available: true,
            stale: false,
            canAct: true,
            status: { kind: 'climate', action: 'heating', targetTemp: 21 },
          },
        );
        return Response.json(overview);
      }
      if (req.method === 'POST' && url.pathname.endsWith('/house/act')) {
        acts.push(await req.clone().json());
        await new Promise<void>((r) => {
          release = r;
        });
        return Response.json({ actionId: 'hac_raam', outcome: 'done' });
      }
      return null;
    });
    renderApp('/house', mockedServices(pinned));
    await screen.findByRole('heading', { name: 'House', level: 1 });
    // No light switch for either: the thermostat has no quick action, the blind offers Close.
    expect(screen.queryByRole('button', { name: 'Raam', pressed: false })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Floor heating', pressed: false })).toBeNull();
    const close = await screen.findByRole('button', { name: 'Close: Raam' });
    await user.click(close);
    await user.click(close);
    await waitFor(() => expect(acts).toHaveLength(1));
    expect(acts[0]).toMatchObject({
      capabilityId: 'hcp_mara_raam',
      action: { kind: 'set_cover', command: 'close' },
    });
    release();
  });

  it('previews sources, asks about no switch, and creates a house from /house/setup', async () => {
    const user = userEvent.setup();
    const { location } = renderApp('/house/setup', fixtureServices({ house: 'setup' }));
    await screen.findByRole('heading', { name: 'Set up House', level: 1 });

    expect(await screen.findByText('Home Assistant · Thuis')).toBeTruthy();
    expect(screen.getByText('Victron GX')).toBeTruthy();
    // Every switch, button and cover starts everyday (or as a door by its name): setup asks about none of them.
    expect(screen.queryByText('Needs a word from you')).toBeNull();
    expect(screen.queryByRole('group', { name: 'Pomp vijver' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Set up House' }));
    await waitFor(() => expect(location()).toBe('/house'));
    await screen.findByRole('heading', { name: 'House', level: 1 });
    expect(await screen.findByText('House is ready')).toBeTruthy();
  });

  it('says where to set House up later when the owner picks Not now', async () => {
    const user = userEvent.setup();
    const { location } = renderApp('/house/setup', fixtureServices({ house: 'setup' }));
    await screen.findByText('Home Assistant · Thuis');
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
