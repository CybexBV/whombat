import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeQuestionWords, type MoveAskStart, type MoveLayout } from '@whombat/client/home-box-app';
import type { ApplianceSession } from '@whombat/client/session';
import { chatThreadHref, DEFAULT_PREFERENCES } from '@whombat/core';
import { burrow, cnv_dm_dusty, DM_DUSTY_MESSAGES, dusty, mara } from '@whombat/fixtures';
import { expect, it, vi } from 'vitest';
import type { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
import { Providers } from '../../app/providers';
import { fixtureServices, testQueryClient } from '../../test/renderApp';
import { HomeBoxProvider } from './context';
import { MoveAsk } from './MoveQuestion';

const w = homeQuestionWords('en');
const m = w.move;
/** Names, rooms and Home's ids: shown in the picker, never in what goes to Chat. */
const PRIVATE = /Bedside|Bedroom|Attic|Mara|mk_|bedroom-bedside|Hall tablet|Alarm/;

const layout: MoveLayout = {
  madeBy: 'bring_in',
  missing: 1,
  notCopied: [{ why: 'custom_card' }],
  pages: [
    {
      key: 'hall',
      title: 'Hall tablet',
      icon: 'home',
      accent: 'blue',
      room: null,
      bar: true,
      sections: [{ kind: 'note', text: 'Alarm code is in the drawer' }],
    },
  ] as unknown as MoveLayout['pages'],
};

/** Where the move stands, as a 2.22 Home box answers `migration.status` (the contract's example home, in short). */
const ROWS = {
  lamp: {
    key: 'mk_bedsidelampaaaaa',
    name: 'Bedside lamp',
    room: { room: 'bedroom', name: 'Bedroom' },
    kind: 'light',
    state: 'connected',
    reasons: ['through_home_assistant', 'control_supported'],
    native: { device: 'bedroom-bedside-lamp', values: ['bedroom-bedside-lamp.on'] },
    reading: { reading: { kind: 'on', on: true }, from: 'home_assistant', at: '2026-12-16T09:28:03+01:00' },
    controls: [{ control: 'power', via: 'home_assistant', value: null, now: true }],
    verification: { reading: 'not_compared', control: 'confirmed', at: '2026-12-15T22:41:00+01:00' },
    withoutHomeAssistant: 'stops',
    usedBy: { routines: 1, dashboards: 1 },
    review: 0,
    replace: null,
  },
  fan: {
    key: 'mk_atticfanaaaaaaaa',
    name: 'Attic fan',
    room: { room: 'attic', name: 'Attic' },
    kind: null,
    state: 'attention',
    reasons: ['unavailable', 'no_match'],
    native: null,
    reading: null,
    controls: [],
    verification: { reading: 'not_compared', control: 'not_tried', at: null },
    withoutHomeAssistant: 'stops',
    usedBy: { routines: 1, dashboards: 0 },
    review: 1,
    replace: null,
  },
};
const STATUS = {
  checked: '2026-12-16T09:30:00+01:00',
  broughtIn: { at: '2026-12-15T10:20:00+01:00', live: true, files: true },
  compatibility: { enabled: true, available: true, why: null, since: null, by: 'Mara Okafor' },
  totals: {
    things: 151,
    byState: { native: 118, connected: 14, read_only: 13, attention: 6 },
    withoutHomeAssistant: { keepsWorking: 118, partly: 0, stops: 33 },
    routines: { total: 42, home: 3, homeAssistant: 5, stay: 34, toCheck: 2 },
    review: { guesses: 4, suggestions: 7 },
  },
  readiness: { ready: false, blockers: [{ blocker: 'home_assistant_needed', count: 33 }] },
};

function chat() {
  const sent: { id: string; body: { text: string; homeQuestion?: { topic: string } } }[] = [];
  const session = {
    state: () => ({
      status: 'open',
      info: {
        channel: 'app',
        account: { id: 'acc_mara' },
        appliance: { id: 'Mine' },
        endpointId: 'ep_browser',
        authzGeneration: 1,
      },
    }),
    async call(ep: { id: string }, input: { body: { text: string; homeQuestion: { topic: string } } }) {
      if (ep.id === 'me.get')
        return {
          status: 200,
          body: {
            account: {
              id: 'acc_mara',
              name: mara.name,
              email: 'mara@example.com',
              title: '',
              createdAt: burrow.createdAt,
            },
            preferences: DEFAULT_PREFERENCES,
            memberships: [
              {
                role: 'owner',
                burrowId: burrow.id,
                burrowSlug: burrow.slug,
                burrowName: burrow.name,
                principalId: mara.id,
              },
            ],
          },
        };
      if (ep.id === 'chats.list')
        return {
          status: 200,
          body: {
            chats: [
              {
                id: cnv_dm_dusty.id,
                title: dusty.name,
                unread: 0,
                lastAt: null,
                room: 'chat',
                default: true,
                homeAssistantId: dusty.id,
              },
            ],
          },
        };
      if (ep.id !== 'chats.start') throw new Error(ep.id);
      sent.push({ id: ep.id, body: input.body });
      const root = {
        ...DM_DUSTY_MESSAGES[0],
        authorId: mara.id,
        id: 'msg_move',
        text: input.body.text,
        threadRootId: null,
        card: {
          kind: 'pill',
          text: 'Whombat Home',
          tone: 'neutral',
          homeQuestion: input.body.homeQuestion.topic,
        },
      };
      return { status: 201, body: { conversation: cnv_dm_dusty, message: root } };
    },
  } as unknown as ApplianceSession;
  return { source: { name: 'Mine', device: 'Mine', owner: true, session }, sent };
}

async function renderMove(start: MoveAskStart) {
  const services = fixtureServices({ homeBoxes: 'owner' });
  const hub = services.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>;
  const home = hub.app.session;
  const before = home.state();
  const way = (await home.call('me', {})).ways.find((x) => x.thisOne);
  if (before.state !== 'open' || !way) throw new Error('test session');
  vi.spyOn(home, 'state').mockReturnValue({ ...before, route: 'own_link', way: way.way });
  const real = home.call.bind(home);
  vi.spyOn(home, 'call').mockImplementation((async (name: string, input: Record<string, unknown>) => {
    if (name !== 'migration.status') return real(name as never, input as never);
    if (input.key)
      return { ...STATUS, rows: Object.values(ROWS).filter((row) => row.key === input.key), next: null };
    if (input.state === 'connected') return { ...STATUS, rows: [ROWS.lamp], next: null };
    if (input.state === 'attention') return { ...STATUS, rows: [ROWS.fan], next: null };
    if (input.state) return { ...STATUS, rows: [], next: null };
    return { ...STATUS, rows: [ROWS.fan], next: 'p2' };
  }) as never);
  const assistant = chat();
  hub.assistantSources = () => [assistant.source];
  hub.openWhombat = vi.fn();
  const entry = hub.entries().find((e) => e.box === hub.app.box);
  const connection = hub.connection(hub.app.box);
  if (!entry || !connection) throw new Error('no Home');
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <HomeBoxProvider hub={hub} entry={entry} connection={connection} client={testQueryClient()}>
          <MoveAsk start={start} layout={layout} />
        </HomeBoxProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  });
  render(
    <Providers services={services}>
      <RouterProvider router={router} />
    </Providers>,
  );
  return { hub, assistant };
}

it('shares only counts and reasons, and opens the private thread only after the person shares', async () => {
  const user = userEvent.setup({ delay: null });
  const { hub, assistant } = await renderMove({ kind: 'gap', key: 'mk_bedsidelampaaaaa' });
  await user.click(await screen.findByRole('button', { name: w.ask }));
  const dialog = within(await screen.findByRole('dialog'));
  // The thing is chosen by its own name here, on this device.
  const thing = await dialog.findByRole('combobox', { name: m.thing });
  expect(within(thing).getByRole('option', { name: /Bedside lamp/ })).toBeTruthy();
  const send = dialog.getByRole('button', { name: w.send }) as HTMLButtonElement;
  // The one private Chat is chosen for the person; still nothing goes until they share.
  await waitFor(() => expect(document.querySelector('[data-move-preview]')).toBeTruthy());
  expect(assistant.sent).toHaveLength(0);
  await user.selectOptions(dialog.getByRole('combobox', { name: w.destination }), 'Mine');
  const preview = await waitFor(() => {
    const node = document.querySelector('[data-move-preview]');
    if (!node) throw new Error('no preview');
    return node.textContent ?? '';
  });
  expect(preview).toContain('151');
  expect(preview).not.toMatch(PRIVATE);
  expect(assistant.sent).toHaveLength(0);
  await waitFor(() => expect(send.disabled).toBe(false));
  await user.click(send);
  await waitFor(() =>
    expect(hub.openWhombat).toHaveBeenCalledWith('Mine', chatThreadHref('chat', 'msg_move')),
  );
  expect(assistant.sent).toHaveLength(1);
  expect(assistant.sent[0]?.body.homeQuestion?.topic).toBe('device');
  expect(assistant.sent[0]?.body.text).not.toMatch(PRIVATE);
});

it('describes the dashboard by its shape and refuses a file that isn’t a picture', async () => {
  const user = userEvent.setup({ delay: null, applyAccept: false });
  await renderMove({ kind: 'dashboard' });
  await user.click(await screen.findByRole('button', { name: w.ask }));
  const dialog = within(await screen.findByRole('dialog'));
  await user.selectOptions(await dialog.findByRole('combobox', { name: w.destination }), 'Mine');
  expect(dialog.getByText(m.layoutScope)).toBeTruthy();
  const preview = await waitFor(() => {
    const node = document.querySelector('[data-move-preview]');
    if (!node) throw new Error('no preview');
    return node.textContent ?? '';
  });
  expect(preview).toContain(m.facts.madeBy.bring_in);
  expect(preview).not.toMatch(PRIVATE);
  const input = document.querySelector<HTMLInputElement>('[data-move-screenshot] input[type="file"]');
  if (!input) throw new Error('no file input');
  await user.upload(input, new File(['notes'], 'notes.txt', { type: 'text/plain' }));
  expect(await dialog.findByText(m.picture.type)).toBeTruthy();
});
