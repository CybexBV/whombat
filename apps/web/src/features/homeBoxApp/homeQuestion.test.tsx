import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { homeBoxPath, homeQuestionWords } from '@whombat/client/home-box-app';
import type { ApplianceSession } from '@whombat/client/session';
import { chatThreadHref, DEFAULT_PREFERENCES } from '@whombat/core';
import { burrow, cnv_dm_dusty, DM_DUSTY_MESSAGES, dusty, mara } from '@whombat/fixtures';
import { expect, it, vi } from 'vitest';
import type { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
import { fixtureServices, renderApp } from '../../test/renderApp';
import type { HomeBoxHub } from './hub';
import type { LazyHomeBoxHub } from './lazyHub';

const w = homeQuestionWords('en');
function destination(name: string, delivery?: Promise<void>) {
  const messages: string[] = [];
  const session = {
    state: () => ({
      status: 'open',
      info: {
        channel: 'app',
        account: { id: 'acc_mara' },
        appliance: { id: name },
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
      if (ep.id !== 'chats.start' && ep.id !== 'messages.thread') throw new Error(ep.id);
      if (ep.id === 'chats.start') {
        messages.push(input.body.text);
        await delivery;
      }
      const root = {
        ...DM_DUSTY_MESSAGES[0],
        authorId: mara.id,
        id: 'msg_home',
        text: messages[0],
        card: {
          kind: 'pill',
          text: 'Whombat Home',
          tone: 'neutral',
          homeQuestion: input.body?.homeQuestion.topic ?? 'control',
        },
      };
      if (ep.id === 'messages.thread') {
        const reply = {
          ...root,
          id: 'msg_offer',
          authorId: dusty.id,
          threadRootId: root.id,
          text: 'Switch off?',
          card: {
            kind: 'pill',
            text: 'Whombat Home',
            tone: 'neutral',
            homeProposal: { kind: 'control', value: false },
          },
        };
        return {
          status: 200,
          body: {
            conversationId: cnv_dm_dusty.id,
            root,
            replies: [reply],
            where: 'Chat',
            topic: null,
            more: null,
          },
        };
      }
      return { status: 201, body: { conversation: cnv_dm_dusty, message: root } };
    },
  } as unknown as ApplianceSession;
  return { source: { name, device: name, owner: true, session }, messages };
}

async function homeServices() {
  const services = fixtureServices({ homeBoxes: 'owner' });
  const hub = services.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>;
  const home = hub.app.session;
  const before = home.state();
  const way = (await home.call('me', {})).ways.find((w) => w.thisOne);
  if (before.state !== 'open' || !way) throw new Error('test session');
  vi.spyOn(home, 'state').mockReturnValue({ ...before, route: 'own_link', way: way.way });
  return { services, hub, home };
}

it('offers Ask on a Whombat’s own address when its session opens on a Home device page and hides it on close', async () => {
  const { services, hub } = await homeServices();
  // The direct-address hub has no pool. It exposes the same empty list as lazySingleWhombatHomeBoxHub.
  hub.assistantSources = () => [];
  Object.assign(services, {
    managed: {
      page: { kind: 'box', secure: true },
      applianceId: 'dev_office',
      appliancePeerId: 'office',
      applianceName: 'Office',
    },
  });
  // The generic fixture models an older box that says nothing about roles. Use the owner's actual reply.
  const owner = destination('Office');
  const normal = services.session.call.bind(services.session);
  const calls = vi
    .spyOn(services.session, 'call')
    .mockImplementation((ep, input, options) =>
      ep.id === 'me.get' ? owner.source.session.call(ep, input, options) : normal(ep, input, options),
    );
  const key = services.queries.me.get().queryKey;
  renderApp(`${homeBoxPath(hub.app.box)}/devices/kitchen-ceiling`, services);
  await screen.findByRole('heading', { name: /Ceiling/ });
  expect(services.queryClient.getQueryData(key)).toBeUndefined();
  act(() => services.session.connect());
  const button = () => screen.queryByRole('button', { name: w.ask });
  await waitFor(() => expect(services.queryClient.getQueryData(key)).toBeDefined());
  await waitFor(() => expect(button()).toBeTruthy());
  const me = services.queryClient.getQueryData(key);
  if (!me) throw new Error('missing Whombat account');
  act(() => {
    services.queryClient.setQueryData(key, {
      ...me,
      memberships: me.memberships.map((m) => ({ ...m, role: 'member' as const })),
    });
  });
  await waitFor(() => expect(button()).toBeNull());
  act(() => {
    services.queryClient.setQueryData(key, me);
  });
  await waitFor(() => expect(button()).toBeTruthy());
  expect(calls.mock.calls.map(([ep]) => ep.id)).not.toContain('chats.list');
  act(() => services.session.close());
  await waitFor(() => expect(button()).toBeNull());
});

it('previews optional readings and waits for a destination and consent before opening the private thread', async () => {
  const user = userEvent.setup();
  const { services, hub } = await homeServices();
  const first = destination('Office');
  let release!: () => void;
  const second = destination(
    'Personal',
    new Promise<void>((resolve) => {
      release = resolve;
    }),
  );
  hub.assistantSources = () => [first.source, second.source];
  hub.openWhombat = vi.fn();
  renderApp(`${homeBoxPath(hub.app.box)}/devices/kitchen-ceiling`, services);
  await user.click(await screen.findByRole('button', { name: w.ask }));
  const dialog = within(await screen.findByRole('dialog'));
  const send = dialog.getByRole('button', { name: w.send }) as HTMLButtonElement;
  const select = dialog.getByRole('combobox', { name: w.destination });
  await dialog.findByRole('option', { name: /Personal/ });
  expect(send.disabled).toBe(true);
  await user.selectOptions(select, 'Personal');
  await user.click(await dialog.findByRole('checkbox', { name: w.readings }));
  expect(dialog.getByText(new RegExp(w.values)).textContent).not.toContain('Ceiling');
  expect(first.messages).toEqual([]);
  expect(second.messages).toEqual([]);
  await user.click(send);
  await waitFor(() => expect(second.messages).toHaveLength(1));
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog')).toBeTruthy();
  await act(async () => release());
  await waitFor(() =>
    expect(hub.openWhombat).toHaveBeenCalledWith('Personal', chatThreadHref('chat', 'msg_home')),
  );
  expect(first.messages).toEqual([]);
  expect(second.messages).toHaveLength(1);
  expect(second.messages[0]).toContain(w.values);
});

it('asks from a device page and requires review and confirmation in private Chat before operating it', async () => {
  const user = userEvent.setup({ delay: null });
  const { services, hub, home } = await homeServices();
  const assistant = destination('Mine');
  // The review is bound to the Whombat session the question went through: this page's own.
  hub.assistantSources = () => [{ ...assistant.source, session: services.session }];
  hub.openWhombat = vi.fn();
  const normal = services.session.call.bind(services.session);
  vi.spyOn(services.session, 'call').mockImplementation((ep, input, options) =>
    ['me.get', 'chats.list', 'chats.start', 'messages.thread'].includes(ep.id)
      ? assistant.source.session.call(ep, input, options)
      : normal(ep, input, options),
  );
  const calls = vi.spyOn(home, 'call');
  const writes = () => calls.mock.calls.filter(([call]) => call === 'control');
  // Chat opens this Whombat's session first, as when the person has their Whombat open beside Home.
  const app = renderApp('/chat', services);
  await waitFor(() => expect(services.session.state().status).toBe('open'));
  act(() => app.history.push(`${homeBoxPath(hub.app.box)}/devices/kitchen-ceiling`));
  await user.click(await screen.findByRole('button', { name: w.ask }));
  const dialog = within(await screen.findByRole('dialog'));
  await dialog.findByRole('option', { name: /Mine/ });
  await user.selectOptions(dialog.getByRole('combobox', { name: w.destination }), 'Mine');
  await user.selectOptions(dialog.getByRole('combobox', { name: w.topic }), 'control');
  await user.selectOptions(await dialog.findByRole('combobox', { name: w.target }), 'kitchen-ceiling.on');
  await user.type(dialog.getByRole('textbox', { name: w.question }), 'Turn it off.');
  await user.click(dialog.getByRole('button', { name: w.send }));
  await waitFor(() =>
    expect(hub.openWhombat).toHaveBeenCalledWith('Mine', chatThreadHref('chat', 'msg_home')),
  );
  expect(assistant.messages).toHaveLength(1);
  expect(writes()).toHaveLength(0);
  act(() => app.history.push(chatThreadHref('chat', 'msg_home')));
  await user.click(await screen.findByRole('button', { name: w.review }));
  const review = within(await screen.findByRole('dialog'));
  expect(await review.findByText(/Ceiling/)).toBeTruthy();
  expect(writes()).toHaveLength(0);
  await user.click(review.getByRole('button', { name: /Set to Off/i }));
  expect(await review.findByText(w.confirmed)).toBeTruthy();
  await act(async () => hub.app.setReachable(false));
  await act(async () => hub.app.setReachable(true));
  expect(review.getByText(w.confirmed)).toBeTruthy();
  expect(writes()).toHaveLength(1);
});

function deferredLazyHub(target: HomeBoxHub) {
  let real: HomeBoxHub | null = null;
  let resolveReady!: (hub: HomeBoxHub) => void;
  let rejectReady!: (err: Error) => void;
  const pending = new Promise<HomeBoxHub>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const listeners = new Set<() => void>();
  const ensureReady = vi.fn(() => {
    if (real) return Promise.resolve(real);
    return pending;
  });
  const lazyHub: LazyHomeBoxHub = {
    ...target,
    ensureReady,
    getReady: () => real,
    subscribe(listener) {
      listeners.add(listener);
      const off = target.subscribe(listener);
      return () => {
        listeners.delete(listener);
        off();
      };
    },
    entries: () => target.entries(),
    connection: (box) => (real ? real.connection(box) : null),
  };
  return {
    lazyHub,
    ensureReady,
    finish() {
      real = target;
      for (const fn of [...listeners]) fn();
      resolveReady(target);
    },
    fail(err: Error) {
      rejectReady(err);
    },
  };
}

it('waits for an unloaded lazy HomeBoxHub before reviewing and confirming a suggested change', async () => {
  const user = userEvent.setup({ delay: null });
  const { services, hub, home } = await homeServices();
  const assistant = destination('MineFail');
  hub.assistantSources = () => [{ ...assistant.source, session: services.session }];
  hub.openWhombat = vi.fn();
  const normal = services.session.call.bind(services.session);
  vi.spyOn(services.session, 'call').mockImplementation((ep, input, options) =>
    ['me.get', 'chats.list', 'chats.start', 'messages.thread'].includes(ep.id)
      ? assistant.source.session.call(ep, input, options)
      : normal(ep, input, options),
  );
  const calls = vi.spyOn(home, 'call');
  const writes = () => calls.mock.calls.filter(([call]) => call === 'control');
  const app = renderApp('/chat', services);
  await waitFor(() => expect(services.session.state().status).toBe('open'));
  act(() => app.history.push(`${homeBoxPath(hub.app.box)}/devices/kitchen-ceiling`));
  await user.click(await screen.findByRole('button', { name: w.ask }));
  const dialog = within(await screen.findByRole('dialog'));
  await dialog.findByRole('option', { name: /MineFail/ });
  await user.selectOptions(dialog.getByRole('combobox', { name: w.destination }), 'MineFail');
  await user.selectOptions(dialog.getByRole('combobox', { name: w.topic }), 'control');
  await user.selectOptions(await dialog.findByRole('combobox', { name: w.target }), 'kitchen-ceiling.on');
  await user.type(dialog.getByRole('textbox', { name: w.question }), 'Turn it off.');
  await user.click(dialog.getByRole('button', { name: w.send }));
  await waitFor(() =>
    expect(hub.openWhombat).toHaveBeenCalledWith('MineFail', chatThreadHref('chat', 'msg_home')),
  );

  // Simulate opening private Chat in a fresh ApplianceApp holding an unloaded LazyHomeBoxHub.
  const lazy = deferredLazyHub(hub);
  services.homeBoxes = lazy.lazyHub;
  act(() => app.history.push(chatThreadHref('chat', 'msg_home')));
  await user.click(await screen.findByRole('button', { name: w.review }));
  const review = within(await screen.findByRole('dialog'));
  expect(review.getByRole('status').textContent).toBe(w.checking);
  expect(lazy.ensureReady).toHaveBeenCalled();
  expect(review.queryByText(w.changed)).toBeNull();

  await act(async () => lazy.finish());
  const confirm = await review.findByRole('button', { name: /Set to Off/i });
  expect(writes()).toHaveLength(0);
  await user.click(confirm);
  expect(await review.findByText(w.confirmed)).toBeTruthy();
  expect(writes()).toHaveLength(1);
});

it('fails closed without writing if loading the lazy HomeBoxHub fails during review', async () => {
  const user = userEvent.setup({ delay: null });
  const { services, hub, home } = await homeServices();
  const assistant = destination('MineFail');
  hub.assistantSources = () => [{ ...assistant.source, session: services.session }];
  hub.openWhombat = vi.fn();
  const normal = services.session.call.bind(services.session);
  vi.spyOn(services.session, 'call').mockImplementation((ep, input, options) =>
    ['me.get', 'chats.list', 'chats.start', 'messages.thread'].includes(ep.id)
      ? assistant.source.session.call(ep, input, options)
      : normal(ep, input, options),
  );
  const calls = vi.spyOn(home, 'call');
  const writes = () => calls.mock.calls.filter(([call]) => call === 'control');
  const app = renderApp('/chat', services);
  await waitFor(() => expect(services.session.state().status).toBe('open'));
  act(() => app.history.push(`${homeBoxPath(hub.app.box)}/devices/kitchen-ceiling`));
  await user.click(await screen.findByRole('button', { name: w.ask }));
  const dialog = within(await screen.findByRole('dialog'));
  await dialog.findByRole('option', { name: /MineFail/ });
  await user.selectOptions(dialog.getByRole('combobox', { name: w.destination }), 'MineFail');
  await user.selectOptions(dialog.getByRole('combobox', { name: w.topic }), 'control');
  await user.selectOptions(await dialog.findByRole('combobox', { name: w.target }), 'kitchen-ceiling.on');
  await user.type(dialog.getByRole('textbox', { name: w.question }), 'Turn it off.');
  await user.click(dialog.getByRole('button', { name: w.send }));
  await waitFor(() =>
    expect(hub.openWhombat).toHaveBeenCalledWith('MineFail', chatThreadHref('chat', 'msg_home')),
  );

  const lazy = deferredLazyHub(hub);
  services.homeBoxes = lazy.lazyHub;
  act(() => app.history.push(chatThreadHref('chat', 'msg_home')));
  await user.click(await screen.findByRole('button', { name: w.review }));
  const review = within(await screen.findByRole('dialog'));
  await act(async () => lazy.fail(new Error('chunk failed')));
  expect(await review.findByText(w.changed)).toBeTruthy();
  expect(review.queryByRole('button', { name: /Set to /i })).toBeNull();
  expect(writes()).toHaveLength(0);
});
