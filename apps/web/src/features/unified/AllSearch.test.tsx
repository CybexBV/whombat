import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { unifiedWords } from '@whombat/client/unified';
import { burrow, searchAnswer } from '@whombat/fixtures';
import type { PersonalPasskeyList } from '@whombat/protocol/session';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Providers } from '../../app/providers';
import { createAppServices } from '../../app/services';
import { PASSKEYS } from '../../managed/passkeyEnv';
import * as passkey from '../../managed/personalPasskeyStore';
import { HomeHubProvider } from '../homeBoxApp/homeHubContext';
import type { HomeBoxHub } from '../homeBoxApp/hub';
import { AllSearchScreen } from './AllSearch';
import { ALL_SEARCH_PATH, AllWhombatsContext, OwnerBoxesContext, type ReadyBox } from './allContext';
import { HOME_ISSUES_CHOICE } from './allHomesIssues';

import { whombatIdentities } from './whombatIdentity';

const w = unifiedWords('en').switcher;
const reply = { status: 'ok', httpStatus: 202, data: { answer: searchAnswer } } as const;

function whombat(device: string, name: string) {
  const services = createAppServices({ fixtures: true });
  const box: ReadyBox = {
    device,
    name,
    accent: null,
    assistant: 'Dusty',
    look: null,
    burrow: burrow.slug,
    status: 'open',
    services,
  };
  const requests = vi.spyOn(services.client, 'request');
  const ask = vi.spyOn(services.client.search, 'ask').mockResolvedValue(reply);
  const searches = () => requests.mock.calls.filter(([ep]) => ep.id === 'search.query');
  return { box, searches, ask };
}

function setup(search = '') {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  const work = whombat('work', 'Work');
  const lab = whombat('lab', 'Lab');
  const open = vi.fn();
  const all = {
    lead: work.box,
    boxes: [work.box, lab.box],
    active: { current: null },
    unified: { open, openAll: vi.fn(), subscribe: () => () => {}, snapshots: () => [] },
    newChatBox: 'work',
    setNewChatBox: vi.fn(),
  };
  const entries = [
    { box: 'linden', state: 'ready', name: 'Linden Lane', reach: [{}] },
    { box: 'shore', state: 'ready', name: 'Shore', reach: [{}] },
    { box: 'waiting', state: 'waiting', name: 'Waiting', reach: [{}] },
    { box: 'refused', state: 'ready', name: 'Refused', reach: [{}] },
  ];
  let connected = true;
  const listeners = new Set<() => void>();
  const floors = [{ name: 'Ground floor', rooms: [{ id: 'living', name: 'Living room' }] }];
  const connection = vi.fn(() => ({
    state: () => ({ phase: 'open', start: { overview: { floors } } }),
  }));
  const hub = {
    subscribe: () => () => {},
    entries: () => entries,
    subscribeSeen: (notify: () => void) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    seen: (box: string) => ({
      phase: box === 'refused' ? 'refused' : box === 'linden' && connected ? 'open' : 'closed',
    }),
    connection,
  } as unknown as HomeBoxHub;
  const disconnect = () => {
    connected = false;
    for (const listener of listeners) listener();
  };
  const history = createMemoryHistory({ initialEntries: [ALL_SEARCH_PATH + search] });
  const root = createRootRoute();
  const route = createRoute({
    getParentRoute: () => root,
    path: ALL_SEARCH_PATH,
    component: AllSearchScreen,
  });
  const home = createRoute({ getParentRoute: () => root, path: '/homebox/$', component: () => null });
  const router = createRouter({ routeTree: root.addChildren([route, home]), history });
  render(
    <Providers services={work.box.services}>
      <AllWhombatsContext.Provider value={all}>
        <HomeHubProvider value={hub}>
          <OwnerBoxesContext.Provider value={{ ready: all.boxes, offline: [] }}>
            <RouterProvider router={router} />
          </OwnerBoxesContext.Provider>
        </HomeHubProvider>
      </AllWhombatsContext.Provider>
    </Providers>,
  );
  return { work, lab, open, history, connection, disconnect };
}

describe('Search in All Whombats', () => {
  afterEach(() => vi.restoreAllMocks());

  it('uses the saved icon on the filter and its results even with the same assistant', async () => {
    whombatIdentities.set('lab', { icon: 'server', accent: 'teal' });
    try {
      setup('?source=whombat%3Alab&q=backup');
      const filter = await screen.findByRole('button', { name: w.searchWhombat('Lab') });
      const mark = '[data-whombat-icon="server"][data-whombat-accent="teal"]';
      expect(filter.querySelector(mark)).toBeTruthy();
      expect(screen.getByRole('button', { name: w.searchWhombat('Work') }).querySelector(mark)).toBeNull();
      await waitFor(() => expect(document.querySelector(`[data-whombat-tag] ${mark}`)).toBeTruthy());
    } finally {
      act(() => {
        whombatIdentities.set('lab', { icon: 'letter', accent: null });
      });
    }
  });

  it('only reads and asks the selected box, then hides its answer when another one is chosen', async () => {
    const { work, lab, open, connection } = setup('?source=whombat%3Alab&q=backup');
    await waitFor(() => expect(lab.searches()).toHaveLength(1));
    expect(work.searches()).toHaveLength(0);
    expect(connection).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: w.searchWhombat('Lab'), pressed: true })).toBeTruthy();
    expect(screen.queryByRole('combobox')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: /^Ask .* on Lab$/ }));
    await waitFor(() => expect(lab.ask).toHaveBeenCalledOnce());
    expect(work.ask).not.toHaveBeenCalled();
    const action = { name: /Open PR/ };
    fireEvent.click(await screen.findByRole('button', action));
    expect(open).toHaveBeenCalledWith('lab', expect.stringContaining('482'));
    fireEvent.click(screen.getByRole('button', { name: w.searchWhombat('Work') }));
    await waitFor(() => expect(work.searches()).toHaveLength(1));
    expect(screen.queryByRole('button', action)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: w.searchAll }));
    expect(await screen.findByRole('combobox')).toBeTruthy();
  });

  it('discards a late reply even when the person switches back to the first Whombat', async () => {
    const { lab } = setup('?source=whombat%3Alab&q=backup');
    let finish!: () => void;
    lab.ask.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(reply);
        }),
    );
    fireEvent.click(await screen.findByRole('button', { name: /^Ask .* on Lab$/ }));
    fireEvent.click(screen.getByRole('button', { name: w.searchWhombat('Work') }));
    await screen.findByRole('button', { name: /^Ask .* on Work$/ });
    fireEvent.click(screen.getByRole('button', { name: w.searchWhombat('Lab') }));
    await screen.findByRole('button', { name: /^Ask .* on Lab$/ });
    await act(async () => finish());
    expect(screen.queryByRole('button', { name: /Open PR/ })).toBeNull();
  });

  it('searches only names from an open Home session and discards them as soon as it closes', async () => {
    const { work, lab, connection, disconnect, history } = setup();
    fireEvent.click(await screen.findByRole('button', { name: w.searchHome('Linden Lane') }));
    const field = await screen.findByRole('textbox', { name: w.searchHere('Linden Lane') });
    expect(screen.queryByRole('button', { name: /Waiting|Refused/ })).toBeNull();
    expect(screen.getByRole('link', { name: /Energy/ }).getAttribute('href')).toBe('/homebox/linden/energy');
    fireEvent.change(field, { target: { value: 'living' } });
    fireEvent.submit(field);
    const link = screen.getByRole('link', { name: /Living room.*Linden Lane/ });
    expect(link.getAttribute('href')).toBe('/homebox/linden/rooms/living');
    expect(history.location.href).not.toContain('living');
    expect(screen.queryByRole('button', { name: /^Ask / })).toBeNull();
    expect(connection.mock.calls.every((args: unknown[]) => args[0] === 'linden')).toBe(true);
    act(disconnect);
    expect(screen.queryByRole('link', { name: /Living room/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: w.searchWhombat('Work') }));
    await screen.findByRole('button', { name: w.searchWhombat('Work'), pressed: true });
    expect(work.searches()).toHaveLength(0);
    expect(lab.searches()).toHaveLength(0);
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('');
  });

  it('opens the exact Home page, without adding the query to the handoff', async () => {
    const { history, work, lab, connection } = setup('?source=home%3Ashore');
    const field = await screen.findByRole('textbox');
    fireEvent.change(field, { target: { value: 'devices' } });
    fireEvent.click(await screen.findByRole('link', { name: /Devices.*Shore/ }));
    await waitFor(() => expect(history.location.href).toBe('/homebox/shore/devices'));
    expect(work.searches()).toHaveLength(0);
    expect(lab.searches()).toHaveLength(0);
    expect(connection).not.toHaveBeenCalled();
  });

  it('only links a passkey home while enabled, without asking for the key or opening a session', async () => {
    const box = '12D3KooWB4YDRsnEyE1AfeV5fbDEVYP4zcRcTfwhdnxydWRvdMur';
    const owner = 'owner-search';
    const list = {
      record: { userHandle: owner, appliances: [box] },
      homeBoxes: [box],
      places: [{ appliance: box, host: 'beach.example.com' }],
    } as unknown as PersonalPasskeyList;
    vi.spyOn(passkey, 'personalPasskeyHere').mockReturnValue(true);
    vi.spyOn(passkey.PERSONAL_LIST, 'get').mockReturnValue(list);
    const touch = vi.spyOn(PASSKEYS, 'get');
    const { connection, work, lab } = setup(`?source=home%3A${box}`);
    await screen.findByText(w.searchUnavailable);
    act(() => HOME_ISSUES_CHOICE.set(owner, true));
    const door = await screen.findByRole('link', { name: /Rooms/ });
    expect(door.getAttribute('href')).toBe(`/homebox/${box}/rooms`);
    act(() => HOME_ISSUES_CHOICE.set(owner, false));
    expect(screen.queryByRole('link', { name: /Rooms/ })).toBeNull();
    expect(touch).not.toHaveBeenCalled();
    expect(connection).not.toHaveBeenCalled();
    expect(work.searches()).toHaveLength(0);
    expect(lab.searches()).toHaveLength(0);
  });

  it.each(['whombat%3Agone', 'home%3Alinden'])(
    'keeps words from a %s link off other Whombats',
    async (source) => {
      const { work, lab } = setup(`?source=${source}&q=backup`);
      if (source.endsWith('gone')) await screen.findByText(w.searchUnavailable);
      fireEvent.click(await screen.findByRole('button', { name: w.searchAll }));
      await screen.findByRole('button', { name: w.searchAll, pressed: true });
      expect(work.searches()).toHaveLength(0);
      expect(lab.searches()).toHaveLength(0);
      expect(screen.queryByRole('button', { name: /^Ask / })).toBeNull();
    },
  );
});
