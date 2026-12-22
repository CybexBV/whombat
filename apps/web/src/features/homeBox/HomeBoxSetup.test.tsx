import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { type HomeSourceMaker, type HomeSources, homeSetupWords } from '@whombat/client/home-box';
import { homeBoxQueryKey } from '@whombat/client/home-box/react';
import { HomeBoxV2Error } from '@whombat/client/home-box/v2';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { afterEach, expect, it, vi } from 'vitest';
import { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
import { ToastProvider } from '../../components/Toast';
import { WebI18nProvider } from '../../i18n/provider';
import { HomeBoxProvider } from '../homeBoxApp/context';
import { SourcesRow } from './HomeBoxSetup';

afterEach(() => vi.restoreAllMocks());

const editAddress = '10.100.20.57';
function address(maker = 'victron') {
  const field = document.querySelector<HTMLInputElement>(`input[id$="-${maker}.address"]`);
  if (!field) throw new Error(`Missing ${maker} address`);
  return field;
}

/** The form opens from the cache. Control the next read independently of live change notifications. */
async function edit(maker: HomeSourceMaker | null, locale = 'en') {
  const hub = fixtureHomeBoxHub({ as: 'owner', whombatName: 'Office', open: vi.fn(), openWhombat: vi.fn() });
  const { app } = hub;
  const call = app.session.call.bind(app.session);
  const before = await call('sources', {});
  const read = vi.fn(async () => before);
  const calls = vi.spyOn(app.session, 'call').mockImplementation(async (name, input) => {
    if (name === 'sources') return read();
    return call(name as never, input as never);
  });
  const writes = () => calls.mock.calls.filter(([name]) => name === 'sources.set').map(([, input]) => input);
  const client = makeHomeBoxQueryClient();
  const live = (sources: HomeSources) => client.setQueryData(homeBoxQueryKey('sources'), sources);
  client.setQueryData(homeBoxQueryKey('sources'), before, { updatedAt: Date.now() - 1_000 });
  const router = createRouter({ routeTree: createRootRoute(), history: createMemoryHistory() });
  const row = (connection = app.connection) => (
    <WebI18nProvider initialLocale={locale}>
      <RouterContextProvider router={router}>
        <HomeBoxProvider
          hub={hub}
          connection={connection}
          entry={{ ...app.entry(), box: connection.box }}
          client={client}
        >
          <ToastProvider>
            <SourcesRow maker={maker} reads="" readsNote="" />
          </ToastProvider>
        </HomeBoxProvider>
      </RouterContextProvider>
    </WebI18nProvider>
  );
  const view = render(row());
  // The page comes to a session that was open already, so it reads once by itself.
  await waitFor(() => expect(read).toHaveBeenCalledOnce());
  await waitFor(() => expect(client.isFetching()).toBe(0));
  read.mockClear();
  const switchBox = () => {
    // The old connection is still open while another home is shown.
    const other = { ...app.session, box: 'other' };
    view.rerender(row({ ...app.connection, box: other.box, session: () => other }));
  };
  const w = homeSetupWords(locale).sources;
  const open = async () => fireEvent.click(await screen.findByRole('button', { name: w.change }));
  const cancel = () => fireEvent.click(screen.getByRole('button', { name: w.cancel }));
  const save = () => fireEvent.click(screen.getByRole('button', { name: w.save }));
  await open();
  fireEvent.change(address(), { target: { value: editAddress } });
  return { app, before, read, writes, live, open, cancel, save, switchBox };
}

it.each(['victron', null] as const)(
  'merges only the edited sources into the latest settings (filter %s)',
  async (maker) => {
    const { before, read, writes, save } = await edit(maker);
    const settings = {
      ...before.settings,
      knx: { on: true, interface: '10.100.20.80' },
      hue: { on: true, bridges: [{ bridgeId: '001788fffe123456', address: '10.100.20.81' }] },
      zigbee: { on: true, channel: 22 },
    };
    read.mockResolvedValueOnce({ ...before, settings });
    const charger = maker ? settings.charger : { ...settings.charger, address: '10.100.20.58' };
    if (!maker) fireEvent.change(address('charger'), { target: { value: charger.address } });
    save();
    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(writes()[0]).toEqual({
      ...settings,
      charger,
      victron: { ...settings.victron, address: editAddress },
    });
  },
);

it.each([
  { maker: 'victron', locale: 'en', refresh: false },
  { maker: null, locale: 'nl', refresh: true },
] as const)(
  'refuses the whole save on a conflict and reopens fresh ($locale, live refresh $refresh)',
  async ({ maker, locale, refresh }) => {
    const { before, read, writes, live, cancel, open, save } = await edit(maker, locale);
    const victron = { ...before.settings.victron, address: '10.100.20.82' };
    const fresh = { ...before, settings: { ...before.settings, victron } };
    if (!maker) fireEvent.change(address('charger'), { target: { value: '10.100.20.58' } });
    if (refresh) {
      live(fresh);
      await screen.findByText(victron.address);
    }
    read.mockResolvedValueOnce(fresh);
    save();
    expect((await screen.findByRole('alert')).textContent).toMatch(locale === 'nl' ? /gewijzigd/ : /changed/);
    expect(writes()).toHaveLength(0);
    expect(address().value).toBe(editAddress);
    await screen.findByText(victron.address);
    cancel();
    await open();
    expect(address().value).toBe(victron.address);
  },
);

it('sends nothing if the edit was undone before saving', async () => {
  const { before, writes, save } = await edit(null);
  fireEvent.change(address(), { target: { value: before.settings.victron.address } });
  await act(async () => {
    save();
  });
  expect(writes()).toHaveLength(0);
});

it('keeps the draft on a failed read and retries only on another save', async () => {
  const { read, writes, save } = await edit('victron');
  read.mockRejectedValueOnce(new HomeBoxV2Error({ code: 'unreachable', since: new Date().toISOString() }));
  save();
  await screen.findByRole('alert');
  expect(writes()).toHaveLength(0);
  expect(address().value).toBe(editAddress);
  save();
  await waitFor(() => expect(writes()).toHaveLength(1));
});

it.each(['save', 'reopen', 'session', 'box'])(
  'guards a pending read against another submit and a stale reply (%s)',
  async (action) => {
    const { app, before, read, writes, open, cancel, switchBox } = await edit('victron');
    let release!: () => void;
    read.mockReturnValueOnce(
      new Promise((resolve) => {
        release = () => resolve(before);
      }),
    );
    const form = address().form;
    if (!form) throw new Error('Missing form');
    await act(async () => {
      fireEvent.submit(form);
      fireEvent.submit(form);
    });
    expect(read).toHaveBeenCalledOnce();
    expect(writes()).toHaveLength(0);
    if (action === 'reopen') {
      cancel();
      await open();
    }
    if (action === 'session') vi.spyOn(app.connection, 'session').mockReturnValue({ ...app.session });
    if (action === 'box') switchBox();
    await act(async () => release());
    expect(writes()).toHaveLength(action === 'save' ? 1 : 0);
    if (action === 'reopen') expect(address().value).toBe(before.settings.victron.address);
  },
);
