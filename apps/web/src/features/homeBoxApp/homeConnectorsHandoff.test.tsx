/** The actual destination of the browser and private Chat handoffs. The history entry carries only a page path. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory } from '@tanstack/react-router';
import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { createFakeSession, restHandler } from '@whombat/client/fake';
import {
  connectorDirectoryQuestion,
  connectorDirectoryWords,
  connectorPageWords,
  type HomeConnectorDraft,
  homeIdentity,
  homeWebPath,
  hueGuideWords,
} from '@whombat/client/home-box-app';
import { useHueGuide } from '@whombat/client/home-box-app/react';
import { dusty } from '@whombat/fixtures';
import { type ReactNode, useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import { createWebFixtureFetch, FIXTURE_BASE_URL } from '../../app/fixtureFetch';
import type { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
import { createFakeHomeAsk } from '../../managed/fake/homeAsk';
import { fixtureServices } from '../../test/renderApp';
import { openHomeConnectorChatDraft } from './HomeConnectorChatDraft';
import { HomeOnlyApp } from './HomeOnlyApp';

const w = connectorDirectoryWords('en');
const add = connectorPageWords('en').add;
const close: (() => void)[] = [];
afterEach(() => {
  for (const clear of close.splice(0).reverse()) clear();
  localStorage.clear();
  vi.restoreAllMocks();
});

function Queries({ children }: { children: ReactNode }) {
  const [client] = useState(() => new QueryClient());
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

async function home() {
  const services = fixtureServices({ homeBoxes: 'owner' });
  const hub = services.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>;
  const { app } = hub;
  const { box, person } = homeIdentity(app.session);
  const path = homeWebPath(box, { kind: 'connector' });
  if (!path) throw new Error('Missing connector path');
  const ask = createFakeHomeAsk();
  ask.controls.on();
  const device = 'dev_office';
  const { session } = createFakeSession({
    handle: ask.wrap(device, restHandler(createWebFixtureFetch(), { origin: FIXTURE_BASE_URL })),
    account: { id: 'acc_mara', name: 'Mara Okafor' },
  });
  session.connect();
  close.push(() => session.close());
  await waitFor(() => expect(session.state().status).toBe('open'));
  hub.assistantSources = () => [{ device, owner: true, session, name: dusty.name }];
  const calls = vi.spyOn(app.session, 'call');
  const untouched = () => {
    for (const [name] of calls.mock.calls)
      expect([
        'connectors.guide',
        'hue.pair',
        'discovery.scan',
        'discovery.add',
        'connectors.build.start',
      ]).not.toContain(name);
    expect(ask.controls.threads()).toHaveLength(0);
  };
  const draft: HomeConnectorDraft = {
    box,
    person,
    intent: 'start',
    query: 'Phillips Hue',
    familyId: null,
    revision: null,
    equipment: null,
    placements: [],
  };
  const arrive = (changes: Partial<HomeConnectorDraft> = {}) => {
    const history = createMemoryHistory({ initialEntries: ['/chat'] });
    close.push(() => history.destroy());
    openHomeConnectorChatDraft({
      draft: { ...draft, ...changes },
      until: Date.now() + 60_000,
      connection: app.connection,
      session,
      history,
      hosted: false,
      open: () => history.push(path),
    });
    render(<App services={services} history={history} />);
    return history;
  };
  return { app, services, hub, draft, path, session, arrive, untouched };
}

it('carries a hosted Chat review across the switch to Home’s browser router exactly once', async () => {
  const { app, hub, draft, path, session, untouched } = await home();
  const prior = { url: window.location.href, state: window.history.state };
  const chat = createMemoryHistory({ initialEntries: ['/chat'] });
  close.push(() => {
    chat.destroy();
    window.history.replaceState(prior.state, '', prior.url);
  });
  openHomeConnectorChatDraft({
    draft,
    until: Date.now() + 60_000,
    connection: app.connection,
    session,
    history: chat,
    hosted: true,
    open: () => window.history.pushState(null, '', path),
  });
  const leave = vi.fn();
  const view = render(<HomeOnlyApp hub={hub} onLeave={leave} />);
  const search = async () => (await screen.findByRole('searchbox', { name: add.search })) as HTMLInputElement;
  expect((await search()).value).toBe('Phillips Hue');
  expect(window.location.pathname + window.location.search + window.location.hash).toBe(path);
  expect(JSON.stringify(window.history.state)).not.toContain('Hue');
  view.unmount();
  render(<HomeOnlyApp hub={hub} onLeave={leave} />);
  fireEvent.click(await screen.findByRole('button', { name: connectorPageWords('en').add.title }));
  expect((await search()).value).toBe('');
  expect(leave).not.toHaveBeenCalled();
  untouched();
});

it('uses an ordinary Chat suggestion for one search with no implicit bridge choice and no history replay', async () => {
  const { arrive, untouched, path } = await home();
  const history = arrive();
  const input = (await screen.findByRole('searchbox', { name: add.search })) as HTMLInputElement;
  expect(input.value).toBe('Phillips Hue');
  // Both bridges are one card: nothing picks one for the person.
  const found = await waitFor(() => {
    const card = document.querySelector('[data-connect-found="c-philips-hue"]');
    if (!card) throw new Error('Missing found card');
    return card;
  });
  expect(found.textContent).toContain('2 bridges');
  expect(document.querySelector('[data-home-connector-detail], [data-home-hue]')).toBeNull();
  expect(history.location.href).toBe(path);
  expect(JSON.stringify(history.location)).not.toContain('Hue');
  act(() => history.push(path.replace('/connectors', '/settings')));
  await screen.findByRole('link', { name: /Connectors/ });
  act(() => history.back());
  fireEvent.click(await screen.findByRole('button', { name: connectorPageWords('en').add.title }));
  expect(((await screen.findByRole('searchbox', { name: add.search })) as HTMLInputElement).value).toBe('');
  untouched();
});

it('checks the exact Chat equipment again and offers the same guide as a manual choice', async () => {
  const { app, arrive, untouched, path } = await home();
  const intent = connectorDirectoryQuestion(app.connection, 'start', 'c-philips-hue');
  const { equipment, familyId, revision } = await intent.read(app.session);
  const upstairs = equipment?.find((e) => e.name.includes('Hue Bridge upstairs'));
  if (!upstairs || !revision) throw new Error('Missing review choice');
  const history = arrive({ familyId, revision, equipment: upstairs, query: null });
  const suggestion = await screen.findByText('Suggested in Chat');
  const selected = suggestion.closest<HTMLElement>('[data-connect-row="found"]');
  if (!selected) throw new Error('Missing reviewed equipment');
  expect(selected.textContent).toContain('Hue Bridge upstairs');
  expect(document.querySelector('[data-home-hue]')).toBeNull();
  untouched();
  // The person's own press is the same as for any found bridge: Home asks that one, and pairs nothing yet.
  fireEvent.click(within(selected).getByRole('button', { name: /Hue Bridge upstairs/ }));
  await screen.findByText(hueGuideWords('en').confirm);
  expect(screen.queryByText('Hue Bridge downstairs')).toBeNull();
  expect(history.location.href).toBe(`${path}?connector=c-philips-hue&way=hue`);
  expect(JSON.stringify(history.location)).not.toMatch(/upstairs|10\.100\./);
});

it('allows manual setup after a stale Chat review without finding a replacement automatically', async () => {
  const { arrive, untouched } = await home();
  arrive({ familyId: 'c-philips-hue', query: null, revision: 'out-of-date', equipment: null });
  expect(await screen.findByText(w.stale)).toBeTruthy();
  expect(screen.getByRole('searchbox', { name: add.search })).toBeTruthy();
  expect(document.querySelector('[data-home-hue], [data-home-connector-detail]')).toBeNull();
  untouched();
});

it('drops the Chat search when the other session closes', async () => {
  const { arrive, session, untouched } = await home();
  arrive();
  const input = (await screen.findByRole('searchbox', { name: add.search })) as HTMLInputElement;
  expect(input.value).toBe('Phillips Hue');
  act(() => {
    session.close();
  });
  await screen.findByRole('button', { name: connectorPageWords('en').add.title });
  expect(screen.queryByDisplayValue('Phillips Hue')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: connectorPageWords('en').add.title }));
  expect(await screen.findByRole('searchbox', { name: add.search })).toHaveProperty('value', '');
  untouched();
});

it.each(['save', 'chat loss'])(
  'keeps placement suggestions on the confirmed bridge until %s',
  async (end) => {
    const { app, arrive, session } = await home();
    const hue = hueGuideWords('en');
    const first = await app.session.call('connectors.guide', {
      action: 'start',
      family: 'c-philips-hue',
      target: { address: '10.100.20.81' },
    });
    if (first.state !== 'step') throw new Error('Missing fixture bridge');
    const press = await app.session.call('connectors.guide', {
      action: 'approve',
      understood: true,
      setup: first.setup,
      revision: first.revision,
    });
    if (press.state !== 'step') throw new Error('Missing fixture approval');
    const connected = await app.session.call('connectors.guide', {
      action: 'check',
      setup: press.setup,
      revision: press.revision,
    });
    expect(connected.state).toBe('connected');
    // What an older app asked in Chat: names and rooms for the lights of this very setup.
    const { pending } = await app.session.call('connectors.directory', {});
    const [half] = pending;
    if (!half) throw new Error('Missing unfinished setup');
    const guide = renderHook(() => useHueGuide({ box: app.box, connection: app.connection, role: 'owner' }), {
      wrapper: Queries,
    });
    await waitFor(() => expect(guide.result.current.access).toBe('ready'));
    await act(async () => void (await guide.result.current.resume(half)));
    await waitFor(() => expect(guide.result.current.question).toBeTruthy());
    const start = guide.result.current.question;
    if (start?.kind !== 'connector' || start.intent !== 'place') throw new Error('Missing room review');
    const facts = await start.read(app.session);
    const lamp = facts.devices?.find((d) => d.name === 'Hall lamp');
    if (!lamp) throw new Error('Missing fixture light');
    guide.unmount();
    const calls = vi.spyOn(app.session, 'call');
    calls.mockClear();
    arrive({
      familyId: facts.familyId,
      intent: 'place',
      query: null,
      revision: facts.revision ?? null,
      equipment: facts.equipment?.[0] ?? null,
      placements: [{ device: lamp, name: 'Reading light' }],
    });
    const marked = await screen.findByText('Suggested in Chat');
    const row = marked.closest<HTMLElement>('[data-connect-row="half"]');
    if (!row) throw new Error('Wrong pending review');
    fireEvent.click(within(row).getByRole('button'));
    const suggested = await screen.findByRole('button', { name: hue.suggestions });
    expect(screen.getByRole('button', { name: hue.resume })).toBeTruthy();
    const steps = () => calls.mock.calls.filter(([name]) => name === 'connectors.guide');
    expect(steps()).toHaveLength(0);
    fireEvent.click(suggested);
    await screen.findByDisplayValue('Reading light');
    expect(steps()).toEqual([['connectors.guide', { action: 'resume', setup: first.setup }]]);
    if (end === 'save') {
      fireEvent.click(await screen.findByRole('button', { name: hue.finish }));
      const done = await screen.findByRole('button', { name: hue.done });
      expect(steps()).toHaveLength(2);
      expect(steps()[1]?.[1]).toMatchObject({
        action: 'finish',
        changes: [{ device: lamp.id, name: 'Reading light' }],
      });
      fireEvent.click(done);
      await screen.findByRole('link', { name: /Reading light/ });
      expect(screen.queryByText(w.stale)).toBeNull();
      expect(screen.queryByText('Suggested in Chat')).toBeNull();
    } else {
      act(() => {
        session.close();
      });
      await waitFor(() => expect(screen.queryByDisplayValue('Reading light')).toBeNull());
      expect(steps()).toHaveLength(1);
    }
  },
);
