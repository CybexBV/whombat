/** The actual destination of the browser and private Chat handoffs. The history entry carries only a page path. */
import { createMemoryHistory } from '@tanstack/react-router';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createFakeSession, restHandler } from '@whombat/client/fake';
import {
  connectorDirectoryQuestion,
  connectorDirectoryWords,
  type HomeConnectorDraft,
  homeIdentity,
  homeQuestionWords,
  homeWebPath,
  hueGuideWords,
} from '@whombat/client/home-box-app';
import { dusty } from '@whombat/fixtures';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import { createWebFixtureFetch, FIXTURE_BASE_URL } from '../../app/fixtureFetch';
import type { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
import { createFakeHomeAsk } from '../../managed/fake/homeAsk';
import { fixtureServices, renderApp } from '../../test/renderApp';
import { openHomeConnectorChatDraft } from './HomeConnectorChatDraft';
import { HomeOnlyApp } from './HomeOnlyApp';
import * as questions from './HomeQuestion';

const w = connectorDirectoryWords('en');
const q = homeQuestionWords('en');
const close: (() => void)[] = [];
afterEach(() => {
  for (const clear of close.splice(0).reverse()) clear();
  localStorage.clear();
  vi.restoreAllMocks();
});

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
  const search = async () => (await screen.findByRole('searchbox', { name: w.search })) as HTMLInputElement;
  expect((await search()).value).toBe('Phillips Hue');
  expect(window.location.pathname + window.location.search + window.location.hash).toBe(path);
  expect(JSON.stringify(window.history.state)).not.toContain('Hue');
  view.unmount();
  render(<HomeOnlyApp hub={hub} onLeave={leave} />);
  fireEvent.click(await screen.findByRole('button', { name: w.inventory.addConnector }));
  expect((await search()).value).toBe('');
  expect(leave).not.toHaveBeenCalled();
  untouched();
});

it('uses an ordinary Chat suggestion for one search with no implicit bridge choice and no history replay', async () => {
  const { arrive, untouched, path } = await home();
  const history = arrive();
  const input = (await screen.findByRole('searchbox', { name: w.search })) as HTMLInputElement;
  expect(input.value).toBe('Phillips Hue');
  await screen.findByText('Hue Bridge downstairs');
  expect(screen.getByText('Hue Bridge upstairs')).toBeTruthy();
  expect(document.querySelector('[data-home-connector-detail], [data-home-hue]')).toBeNull();
  expect(history.location.href).toBe(path);
  expect(JSON.stringify(history.location)).not.toContain('Hue');
  act(() => history.push(path.replace('/connectors', '/settings')));
  await screen.findByRole('link', { name: /Connectors/ });
  act(() => history.back());
  fireEvent.click(await screen.findByRole('button', { name: w.inventory.addConnector }));
  expect(((await screen.findByRole('searchbox', { name: w.search })) as HTMLInputElement).value).toBe('');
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
  const selected = suggestion.closest<HTMLElement>('[data-home-connector-found]');
  if (!selected) throw new Error('Missing reviewed equipment');
  expect(selected.textContent).toContain('Hue Bridge upstairs');
  expect(document.querySelector('[data-home-hue]')).toBeNull();
  untouched();
  fireEvent.click(within(selected).getByRole('button', { name: /Hue Bridge upstairs/ }));
  await screen.findByRole('button', { name: /Hue Bridge upstairs/ });
  expect(screen.queryByText('Hue Bridge downstairs')).toBeNull();
  expect(history.location.href).toBe(path);
  untouched();
});

it('allows manual setup after a stale Chat review without finding a replacement automatically', async () => {
  const { arrive, untouched } = await home();
  arrive({ familyId: 'c-philips-hue', query: null, revision: 'out-of-date', equipment: null });
  expect(await screen.findByText(w.stale)).toBeTruthy();
  expect(screen.getByRole('searchbox', { name: w.search })).toBeTruthy();
  expect(document.querySelector('[data-home-hue], [data-home-connector-detail]')).toBeNull();
  untouched();
});

it('drops the Chat search when the other session closes', async () => {
  const { arrive, session, untouched } = await home();
  arrive();
  const input = (await screen.findByRole('searchbox', { name: w.search })) as HTMLInputElement;
  expect(input.value).toBe('Phillips Hue');
  act(() => {
    session.close();
  });
  await screen.findByRole('button', { name: w.inventory.addConnector });
  expect(screen.queryByDisplayValue('Phillips Hue')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: w.inventory.addConnector }));
  expect(await screen.findByRole('searchbox', { name: w.search })).toHaveProperty('value', '');
  untouched();
});

it('previews a question via HomeAsk only on request, leaving local equipment out of the preview', async () => {
  const { services, path, untouched } = await home();
  renderApp(path, services);
  fireEvent.click(await screen.findByRole('button', { name: w.inventory.addConnector }));
  const search = await screen.findByRole('searchbox', { name: w.search });
  fireEvent.change(search, { target: { value: 'Hue' } });
  fireEvent.click(await screen.findByRole('button', { name: /Philips Hue.*Built in/ }));
  const help = await screen.findByRole('combobox', { name: q.topic });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.queryByRole('button', { name: q.ask })).toBeNull();
  fireEvent.change(help, { target: { value: 'start' } });
  const button = await screen.findByRole('button', { name: q.ask });
  expect(screen.queryByRole('dialog')).toBeNull();
  fireEvent.click(button);
  const dialog = await screen.findByRole('dialog');
  await waitFor(() =>
    expect((within(dialog).getByRole('button', { name: q.send }) as HTMLButtonElement).disabled).toBe(false),
  );
  expect(dialog.textContent).toContain('Philips Hue');
  expect(dialog.textContent).not.toMatch(/upstairs|downstairs|10\.100\./i);
  untouched();
});

it.each(['save', 'chat loss'])(
  'keeps placement suggestions on the confirmed bridge until %s',
  async (end) => {
    const { services, path, app, arrive, session } = await home();
    const hue = hueGuideWords('en');
    const ask = vi.spyOn(questions, 'HomeAsk');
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
    const view = renderApp(path, services);
    fireEvent.click(await screen.findByRole('button', { name: new RegExp(w.action.resume) }));
    fireEvent.click(await screen.findByRole('button', { name: hue.resume }));
    await screen.findByDisplayValue('Hall lamp');
    const start = ask.mock.calls.at(-1)?.[0].start;
    if (start?.kind !== 'connector' || start.intent !== 'place') throw new Error('Missing room review');
    const facts = await start.read(app.session);
    const lamp = facts.devices?.find((d) => d.name === 'Hall lamp');
    if (!lamp) throw new Error('Missing fixture light');
    view.unmount();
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
    const row = marked.closest<HTMLElement>('[data-home-connector-row="pending"]');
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
      await screen.findByText(hue.done);
      expect(steps()).toHaveLength(2);
      expect(steps()[1]?.[1]).toMatchObject({
        action: 'finish',
        changes: [{ device: lamp.id, name: 'Reading light' }],
      });
      fireEvent.click(await screen.findByRole('button', { name: hue.back }));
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
