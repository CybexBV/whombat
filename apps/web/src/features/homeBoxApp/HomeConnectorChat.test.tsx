/** The actual Ask form and Chat suggestion, with the managed fake for private Chat and a sealed Home fixture.
 * The destination reads the draft as the directory would. No setup handler is mounted. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  createBrowserHistory,
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from '@tanstack/react-router';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createFakeSession, restHandler } from '@whombat/client/fake';
import {
  type ConnectorQuestionFacts,
  HOME_REVIEW_MS,
  type HomeConnectorDraft,
  type HomeThread,
  homeQuestionWords,
} from '@whombat/client/home-box-app';
import { burrow, dusty } from '@whombat/fixtures';
import { type ReactNode, StrictMode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { AppServicesContext } from '../../app/appServicesContext';
import { createWebFixtureFetch, FIXTURE_BASE_URL } from '../../app/fixtureFetch';
import { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
import { createAppServices } from '../../app/services';
import { WebI18nProvider } from '../../i18n/provider';
import { createFakeHomeAsk } from '../../managed/fake/homeAsk';
import { HomeBoxProvider, useHomeBoxHere } from './context';
import { useHomeConnectorChatDraft } from './HomeConnectorChatDraft';
import { HomeAsk, HomeSuggestion } from './HomeQuestion';

const w = homeQuestionWords('en');
const c = w.connector;
const button = (name: string) => screen.findByRole('button', { name });
const cancel: (() => void)[] = [];
afterEach(() => {
  for (const close of cancel.splice(0).reverse()) close();
  localStorage.clear();
  vi.restoreAllMocks();
});

function Directory() {
  const here = useHomeBoxHere();
  if (!here) throw new Error('Missing Home fixture');
  const draft = useHomeConnectorChatDraft(here);
  return <output data-testid="directory">{JSON.stringify(draft)}</output>;
}
const readDraft = () =>
  JSON.parse(screen.getByTestId('directory').textContent ?? 'null') as HomeConnectorDraft | null;

async function setup(hosted = false) {
  const opened = vi.fn();
  const hub = fixtureHomeBoxHub({ as: 'owner', whombatName: 'Office', open: vi.fn(), openWhombat: opened });
  const { app } = hub;
  const ask = createFakeHomeAsk();
  ask.controls.on();
  const device = 'dev_office';
  const { session } = createFakeSession({
    handle: ask.wrap(device, restHandler(createWebFixtureFetch(), { origin: FIXTURE_BASE_URL })),
    account: { id: 'acc_mara', name: 'Mara Okafor' },
  });
  const services = createAppServices({
    session,
    realtime: null,
    homeBoxes: hub,
    managed: hosted
      ? {
          applianceId: device,
          applianceName: 'Office',
          appliancePeerId: 'peer',
          applianceFingerprint: 'box',
          deviceFingerprint: 'browser',
          kitPending: false,
          signOut: vi.fn(),
          switchAppliance: vi.fn(),
        }
      : undefined,
  });
  const history = hosted ? createBrowserHistory() : createMemoryHistory({ initialEntries: ['/chat'] });
  const router = createRouter({ routeTree: createRootRoute(), history });
  const client = new QueryClient();
  session.connect();
  cancel.push(() => {
    history.destroy();
    session.close();
    services.queryClient.clear();
    client.clear();
  });
  await waitFor(() => expect(session.state().status).toBe('open'));
  hub.assistantSources = () => [{ device, owner: true, session, name: dusty.name }];
  const wrap = (children: ReactNode) => (
    <StrictMode>
      <WebI18nProvider>
        <AppServicesContext.Provider value={services}>
          <QueryClientProvider client={services.queryClient}>
            <RouterContextProvider router={router}>{children}</RouterContextProvider>
          </QueryClientProvider>
        </AppServicesContext.Provider>
      </WebI18nProvider>
    </StrictMode>
  );
  const inHome = (children: ReactNode) => (
    <HomeBoxProvider hub={hub} connection={app.connection} entry={app.entry()} client={client}>
      {children}
    </HomeBoxProvider>
  );
  const view = render(wrap(null));
  const draw = (child: ReactNode) => view.rerender(wrap(child));
  const user = userEvent.setup({ delay: null });
  const thread = async () => {
    const messageId = ask.controls.threads().at(-1)?.root;
    if (!messageId) throw new Error('No message');
    return services.client.messages.thread({ params: { burrow: burrow.slug, messageId } });
  };
  const ordinary = async () => {
    ask.controls.suggestConnector({ intent: 'start', query: 'Hue' });
    await services.client.chats.start({
      params: { burrow: burrow.slug },
      body: { text: 'Help me connect Hue.' },
    });
    return thread();
  };
  const open = async (data: HomeThread) => {
    draw(<HomeSuggestion thread={data} />);
    await user.click(await button(c.open));
    return within(await screen.findByRole('dialog'));
  };
  const navigate = async () => {
    await user.click(await button(c.confirm));
    await waitFor(() => expect(history.location.href).toBe(`/homebox/${app.box}/connectors`));
  };
  const directory = () => draw(inHome(<Directory />));
  return {
    app,
    hub,
    user,
    session,
    ask,
    opened,
    draw,
    inHome,
    thread,
    ordinary,
    open,
    navigate,
    directory,
    history,
  };
}

it('asks which home in ordinary private Chat and carries only a search into one visit, even in Strict Mode', async () => {
  const h = await setup();
  const rows = [h.app.entry(), { ...h.app.entry(), box: 'second', name: 'Other home' }];
  h.hub.entries = () => rows;
  const calls = vi.spyOn(h.app.session, 'call');
  const dialog = await h.open(await h.ordinary());
  expect(dialog.getByText(c.chooseHome)).toBeTruthy();
  expect(calls).not.toHaveBeenCalled();
  await h.user.click(dialog.getByRole('button', { name: h.app.entry().name ?? '' }));
  await dialog.findByText(/Hue/);
  await h.navigate();
  expect(calls.mock.calls.every(([op]) => op === 'me' || op === 'assistant.choice')).toBe(true);
  expect(JSON.stringify(h.history.location)).not.toContain('Hue');
  h.directory();
  expect(readDraft()).toMatchObject({ box: h.app.box, intent: 'start', query: 'Hue', equipment: null });
  h.draw(null);
  h.directory();
  expect(readDraft()).toBeNull();
});

async function twoBridges() {
  const h = await setup();
  const facts: ConnectorQuestionFacts = {
    familyId: 'hue',
    family: 'Philips Hue',
    evidence: 'family',
    requires: ['bridge', 'button'],
    allowed: true,
    equipment: [
      { id: 'up', name: 'Upstairs' },
      { id: 'down', name: 'Downstairs' },
    ],
    revision: 'local-step',
  };
  const read = vi.fn(async () => facts);
  h.draw(h.inHome(<HomeAsk start={{ kind: 'connector', intent: 'start', read }} />));
  await h.user.click(await button(w.ask));
  const preview = within(await screen.findByRole('dialog'));
  const send = preview.getByRole('button', { name: w.send }) as HTMLButtonElement;
  await waitFor(() => expect(send.disabled).toBe(false));
  expect(preview.getAllByText(/Philips Hue/).length).toBeGreaterThan(0);
  expect(preview.queryByText(/Downstairs/)).toBeNull();
  expect(h.ask.controls.threads()).toEqual([]);
  await h.user.click(send);
  await waitFor(() => expect(h.opened).toHaveBeenCalledOnce());
  expect(h.ask.controls.threads()[0]?.text).not.toMatch(/Upstairs|Downstairs|local-step/);
  const review = await h.open(await h.thread());
  return { h, review, read };
}

it('previews Home facts without equipment names, then requires a bridge and a second check before opening setup', async () => {
  const { h, review, read } = await twoBridges();
  const confirm = (await review.findByRole('button', { name: c.confirm })) as HTMLButtonElement;
  expect(confirm.disabled).toBe(true);
  await h.user.click(review.getByRole('radio', { name: 'Downstairs' }));
  expect(confirm.disabled).toBe(false);
  read.mockClear();
  await h.navigate();
  expect(read).toHaveBeenCalledOnce();
  expect(JSON.stringify(h.history.location)).not.toMatch(/Downstairs|local-step/);
  h.directory();
  expect(readDraft()).toMatchObject({ box: h.app.box, equipment: { id: 'down' }, revision: 'local-step' });
  act(() => h.app.setReachable(false));
  expect(readDraft()).toBeNull();
  act(() => h.app.setReachable(true));
  expect(readDraft()).toBeNull();
});

it.each(['off', 'another Whombat'])(
  'keeps only manual navigation if the assistant changes to %s before confirmation',
  async (choice) => {
    const h = await setup();
    const dialog = await h.open(await h.ordinary());
    const confirm = await dialog.findByRole('button', { name: c.confirm });
    const read = await h.app.session.call('assistant.choice', { action: 'read' });
    await h.app.session.call('assistant.choice', {
      action: 'set',
      revision: read.revision,
      choice:
        choice === 'off'
          ? { kind: 'off' }
          : {
              kind: 'chosen',
              pin: {
                device: 'dev_studio',
                appliance: `12D3KooW${'Desk'.repeat(11)}`,
                account: 'acc_mara',
                assistant: dusty.id,
                assistantName: dusty.name,
                name: 'Studio',
              },
              rights: { read: true, suggest: true, control: true },
            },
    });
    await h.user.click(confirm);
    await h.user.click(await dialog.findByRole('button', { name: c.open }));
    h.directory();
    expect(readDraft()).toBeNull();
  },
);

it.each([HOME_REVIEW_MS, -HOME_REVIEW_MS])(
  'does not open a Home session when the clock jumps by %i ms before the timer runs',
  async (jump) => {
    const h = await setup();
    const thread = await h.ordinary();
    h.draw(<HomeSuggestion thread={thread} />);
    const open = await button(c.open);
    const connect = vi.spyOn(h.hub, 'connection');
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + jump);
    await h.user.click(open);
    const dialog = within(await screen.findByRole('dialog'));
    expect(connect).not.toHaveBeenCalled();
    expect(dialog.getByRole('button', { name: c.open })).toBeTruthy();
  },
);

it.each(['pick', 'saving'])('keeps manual navigation if the review expires during %s', async (step) => {
  const { h, review, read } = await twoBridges();
  const pick = await review.findByRole('radio', { name: 'Downstairs' });
  const expire = () => vi.spyOn(Date, 'now').mockReturnValue(Date.now() + HOME_REVIEW_MS);
  const before = h.history.location.href;
  if (step === 'pick') expire();
  await h.user.click(pick);
  if (step === 'saving') {
    const snapshot = await read();
    read.mockImplementationOnce(async () => {
      expire();
      return snapshot;
    });
    await h.user.click(review.getByRole('button', { name: c.confirm }));
  }
  const manual = await review.findByRole('button', { name: c.open });
  expect(review.getByText(c.manual)).toBeTruthy();
  expect(h.history.location.href).toBe(before);
  await h.user.click(manual);
  h.directory();
  expect(readDraft()).toBeNull();
});

it('falls back to manual navigation if confirm beats a delayed expiry timer', async () => {
  const h = await setup();
  const dialog = await h.open(await h.ordinary());
  const confirm = await dialog.findByRole('button', { name: c.confirm });
  const before = h.history.location.href;
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + HOME_REVIEW_MS);
  await h.user.click(confirm);
  expect(h.history.location.href).toBe(before);
  expect(dialog.queryByRole('button', { name: c.confirm })).toBeNull();
  expect(dialog.getByRole('button', { name: c.open })).toBeTruthy();
});

it('opens an expired card manually without checking a Home session or passing any fields', async () => {
  const h = await setup();
  const thread = await h.ordinary();
  const reply = thread.replies[0];
  if (!reply) throw new Error('No reply');
  reply.createdAt = new Date(Date.now() - HOME_REVIEW_MS).toISOString();
  const connect = vi.spyOn(h.hub, 'connection');
  const dialog = await h.open(thread);
  expect(dialog.queryByRole('button', { name: c.confirm })).toBeNull();
  await h.user.click(dialog.getByRole('button', { name: c.open }));
  expect(connect).not.toHaveBeenCalled();
  h.directory();
  expect(readDraft()).toBeNull();
});

it.each(['back', 'reopen', 'sign out', 'different account', 'expiry'] as const)(
  'forgets a pending handoff on %s before the directory mounts',
  async (step) => {
    const h = await setup();
    await h.open(await h.ordinary());
    await h.navigate();
    if (step === 'back') {
      const target = h.history.location.href;
      act(() => {
        h.history.push('/chat');
        h.history.push(target);
      });
    } else if (step === 'reopen') act(() => h.history.push(h.history.location.href));
    else if (step === 'expiry') vi.spyOn(Date, 'now').mockReturnValue(Date.now() + HOME_REVIEW_MS);
    else if (step === 'different account') {
      const before = h.session.state();
      if (before.status !== 'open' || !before.info.account) throw new Error('Missing Chat account');
      vi.spyOn(h.session, 'state').mockReturnValue({
        ...before,
        info: { ...before.info, account: { ...before.info.account, id: 'acc_other' } },
      });
    } else act(() => h.session.close());
    h.directory();
    expect(readDraft()).toBeNull();
  },
);

it('keeps a hosted handoff across the Home router mount, then clears it even on a second visit to the same URL', async () => {
  const prior = window.location.href;
  window.history.replaceState(null, '', '/chat');
  cancel.push(() => window.history.replaceState(null, '', prior));
  const h = await setup(true);
  await h.open(await h.ordinary());
  await h.navigate();
  const path = `/homebox/${h.app.box}/connectors`;
  expect(window.location.pathname).toBe(path);
  const history = createBrowserHistory();
  cancel.push(() => history.destroy());
  const router = createRouter({ routeTree: createRootRoute(), history });
  h.draw(<RouterContextProvider router={router}>{h.inHome(<Directory />)}</RouterContextProvider>);
  expect(readDraft()).toMatchObject({ query: 'Hue' });
  expect(JSON.stringify(window.history.state)).not.toContain('Hue');
  act(() => history.push(path));
  expect(readDraft()).toBeNull();
});

it('reviews the local names behind numbered suggestions, refusing a different setup revision on confirm', async () => {
  const h = await setup();
  const facts: ConnectorQuestionFacts = {
    familyId: 'hue',
    family: 'Philips Hue',
    evidence: 'family',
    allowed: true,
    revision: 'paired',
    devices: [{ id: 'lamp-id', name: 'Ceiling light' }],
    rooms: [{ id: 'room-id', name: 'Reading room' }],
  };
  h.ask.controls.suggestConnector({
    intent: 'place',
    suggestions: [{ device: 1, name: 'Reading light', room: 1 }],
  });
  h.draw(h.inHome(<HomeAsk start={{ kind: 'connector', intent: 'place', read: async () => facts }} />));
  await h.user.click(await button(w.ask));
  const send = (await button(w.send)) as HTMLButtonElement;
  await waitFor(() => expect(send.disabled).toBe(false));
  await h.user.click(send);
  await waitFor(() => expect(h.opened).toHaveBeenCalledOnce());
  expect(h.ask.controls.threads()[0]?.text).not.toMatch(/Ceiling light|Reading room|lamp-id|room-id/);
  const dialog = await h.open(await h.thread());
  await dialog.findByText('Ceiling light');
  expect(dialog.getByText('Reading light')).toBeTruthy();
  expect(dialog.getByText('Reading room')).toBeTruthy();
  facts.revision = 'another';
  await h.user.click(dialog.getByRole('button', { name: c.confirm }));
  await dialog.findByText(c.checkFailed);
  expect(h.history.location.href).toBe('/chat');
});

it('never gives a different connection the confirmed fields, even if it has the same home key', async () => {
  const h = await setup();
  await h.open(await h.ordinary());
  await h.navigate();
  const other = fixtureHomeBoxHub({
    as: 'admin',
    whombatName: 'Office',
    open: vi.fn(),
    openWhombat: vi.fn(),
  });
  const client = new QueryClient();
  cancel.push(() => client.clear());
  expect(other.app.box).toBe(h.app.box);
  h.draw(
    <HomeBoxProvider hub={other} connection={other.app.connection} entry={other.app.entry()} client={client}>
      <Directory />
    </HomeBoxProvider>,
  );
  expect(readDraft()).toBeNull();
  h.draw(null);
  h.directory();
  expect(readDraft()).toBeNull();
});

it('keeps a navigation-only card when an unsupported model gets an explanation alone', async () => {
  const h = await setup();
  const facts: ConnectorQuestionFacts = {
    familyId: 'hue',
    family: 'Philips Hue',
    evidence: 'unsupported',
    allowed: false,
  };
  h.draw(h.inHome(<HomeAsk start={{ kind: 'connector', intent: 'start', read: async () => facts }} />));
  await h.user.click(await button(w.ask));
  const send = (await button(w.send)) as HTMLButtonElement;
  await waitFor(() => expect(send.disabled).toBe(false));
  await h.user.click(send);
  await waitFor(() => expect(h.opened).toHaveBeenCalledOnce());
  expect(h.ask.controls.threads()[0]).toMatchObject({ connector: null, request: { allowed: false } });
  const calls = vi.spyOn(h.app.session, 'call');
  const dialog = await h.open(await h.thread());
  expect(dialog.queryByRole('button', { name: c.confirm })).toBeNull();
  await h.user.click(dialog.getByRole('button', { name: c.open }));
  expect(calls).not.toHaveBeenCalled();
  expect(h.history.location.href).toBe(`/homebox/${h.app.box}/connectors`);
  h.directory();
  expect(readDraft()).toBeNull();
});

it('removes the preview when Home withdraws setup rights while it is open', async () => {
  const h = await setup();
  const thread = await h.ordinary();
  const dialog = await h.open(thread);
  await dialog.findByRole('button', { name: c.confirm });
  const state = h.app.connection.state();
  if (state.phase !== 'open') throw new Error('Missing Home session');
  vi.spyOn(h.app.connection, 'state').mockReturnValue({ ...state, you: { ...state.you, role: 'member' } });
  h.draw(<HomeSuggestion thread={thread} />);
  await dialog.findByRole('button', { name: c.open });
  expect(dialog.queryByRole('button', { name: c.confirm })).toBeNull();
  expect(dialog.queryByText(/Hue/)).toBeNull();
  expect(h.history.location.href).toBe('/chat');
});
