import { createMemoryHistory } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { HaWhombatSource } from '@whombat/client/home-box/v2';
import { homeAssistantPageWords, homeBoxPath, homeQuestionWords } from '@whombat/client/home-box-app';
import { homeAgentLinkWords } from '@whombat/client/home-box-app/react';
import type { PersonalSignIn } from '@whombat/client/managed';
import type { ApplianceSession } from '@whombat/client/session';
import { DEFAULT_PREFERENCES } from '@whombat/core';
import type { PersonalPasskeyList } from '@whombat/protocol/session';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import type { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
import { fixtureServices, renderApp } from '../../test/renderApp';
import { noteWebHomeAgentConnected, webHomeAgentConnected } from './agentConnect';
import { webHomeAgentLinks } from './agentLinks';
import { type HomeFrameAccount, HomeFrameAccountProvider } from './frameAccount';

const reopen = vi.hoisted(() => vi.fn());
const passkeyList = vi.hoisted(() => ({ current: null as unknown }));
vi.mock('./agentConnect', async (original) => ({
  ...(await original<typeof import('./agentConnect')>()),
  webHomeAgentReopen: reopen,
  webHomeAgentPasskeyList: () => passkeyList.current,
}));
vi.mock('../../managed/passkeyEnv', async (original) => ({
  ...(await original<typeof import('../../managed/passkeyEnv')>()),
  webAuthnExists: () => true,
}));

const w = homeAgentLinkWords('en');
const p = homeAssistantPageWords('en');
const q = homeQuestionWords('en');
const OFFICE = `12D3KooW${'Desk'.repeat(11)}`;
const STUDIO = `12D3KooW${'Stud'.repeat(11)}`;

/** One of the person's Whombats over a session the app holds: `me` and the private Chat as a Whombat answers them. */
function whombat(device: string, peer: string, name: string, assistant = 'Dusty') {
  let status: 'open' | 'closed' = 'open';
  const calls: string[] = [];
  const at = '2026-12-19T10:00:00.000Z';
  const info = {
    channel: 'app',
    account: { id: 'acc_mara', name: 'Mara', principals: [] },
    appliance: { id: peer, name: null },
    endpointId: 'ep_browser',
    authzGeneration: 1,
    protocol: { major: 2, minor: 140 },
  };
  const session = {
    state: () => (status === 'open' ? { status: 'open', info } : { status, reason: 'offline' }),
    async call(ep: { id: string }) {
      calls.push(ep.id);
      if (status !== 'open') throw new Error('closed');
      if (ep.id === 'me.get')
        return {
          status: 200,
          body: {
            account: { id: 'acc_mara', email: 'mara@example.com', name: 'Mara', title: '', createdAt: at },
            preferences: DEFAULT_PREFERENCES,
            memberships: [
              {
                burrowId: 'bur_home',
                burrowSlug: 'home',
                burrowName: 'Home',
                role: 'owner',
                principalId: 'prn_mara',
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
                id: 'cnv_chat',
                title: assistant,
                default: true,
                homeAssistantId: `prn_${assistant.toLowerCase()}`,
                room: 'chat',
                unread: 0,
                lastAt: null,
              },
            ],
          },
        };
      throw new Error(ep.id);
    },
  } as unknown as ApplianceSession;
  const source: HaWhombatSource = { device, name, owner: true, session };
  return {
    source,
    calls,
    close() {
      status = 'closed';
    },
  };
}

/** The fixture's Home box, with the person's Whombats as the app's hub would hand them, told when they change. */
function homeServices(sources: HaWhombatSource[] = [], person: 'owner' | 'member' = 'owner') {
  const services = fixtureServices({ homeBoxes: person });
  const hub = services.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>;
  let list = sources;
  const listeners = new Set<() => void>();
  hub.assistantSources = () => list;
  hub.subscribe = (l) => {
    listeners.add(l);
    return () => listeners.delete(l);
  };
  hub.holdWhombats = vi.fn();
  const set = (next: HaWhombatSource[]) => {
    list = next;
    for (const l of [...listeners]) l();
  };
  const st = hub.app.session.state();
  if (st.state !== 'open') throw new Error('test session');
  const who = { home: hub.app.box, person: st.you.person };
  return { services, hub, set, who };
}

/** The element `selector` names, once it shows. */
const shown = (selector: string) =>
  waitFor(() => {
    const el = document.querySelector<HTMLElement>(selector);
    if (!el) throw new Error(`no ${selector}`);
    return el;
  });
const told = () => document.querySelector('[data-home-assistant-told]')?.textContent;
/** Where a question starts: the section's state, its rows, and the right a missing row needs. */
const ask = () =>
  document.querySelector('[data-home-assistant-ask]')?.getAttribute('data-home-assistant-ask') ?? null;
const askRows = () =>
  [...document.querySelectorAll('[data-home-assistant-ask-row]')].map((r) =>
    r.getAttribute('data-home-assistant-ask-row'),
  );
const askLimit = () =>
  document.querySelector('[data-home-assistant-ask-limit]')?.getAttribute('data-home-assistant-ask-limit') ??
  null;
const now = () =>
  document.querySelector('[data-home-assistant-now]')?.getAttribute('data-home-assistant-now');

type Hub = ReturnType<typeof homeServices>['hub'];
/** The person's choice as the Home box keeps it: an owner's is the Home box's from Home API 2.47. */
async function held(hub: Hub): Promise<Record<string, unknown>> {
  const call = hub.app.session.call as (
    name: string,
    input: unknown,
  ) => Promise<{ choice: Record<string, unknown> }>;
  return (await call('assistant.choice', { action: 'read' })).choice;
}
/** Waits until the Home box keeps a choice like `like`. */
const heldLike = (hub: Hub, like: Record<string, unknown>) =>
  waitFor(async () => expect(await held(hub)).toMatchObject(like));

const page = (box: string, rest = '') => `${homeBoxPath(box)}/assistant${rest}`;

beforeEach(() => {
  reopen.mockReset();
  passkeyList.current = null;
});

describe('a home’s assistant page', () => {
  it('finds the person’s Whombat, picks it with read and suggest, and lets them allow control', async () => {
    const user = userEvent.setup();
    const office = whombat('dev_office', OFFICE, 'Office');
    const { services, hub, who } = homeServices([office.source]);
    renderApp(page(hub.app.box), services);
    expect(await screen.findByRole('heading', { level: 1, name: w.title })).toBeTruthy();
    // The page opens from Settings, and the sidebar says so.
    expect(document.querySelector('[data-nav="settings"]')?.getAttribute('aria-current')).toBe('page');
    expect(document.querySelector('[data-nav="rooms"]')?.getAttribute('aria-current')).toBeNull();
    // Nothing picked: Ask works as always.
    await waitFor(() => expect(now()).toBe('manual'));
    await user.click(await screen.findByRole('button', { name: /Use Dusty/ }));
    // The owner's choice is the Home box's, so their phone and other browsers show it too; this browser keeps none.
    await heldLike(hub, {
      kind: 'chosen',
      pin: { device: 'dev_office', appliance: OFFICE, account: 'acc_mara', assistant: 'prn_dusty' },
      rights: { read: true, suggest: true, control: false },
    });
    expect(webHomeAgentLinks().get(who)).toEqual({ kind: 'unset' });
    await waitFor(() => expect(told()).toBe('Dusty on Office now helps with this home.'));
    // Nothing was opened for it: the page read only the session the app already held.
    expect(hub.holdWhombats).not.toHaveBeenCalled();
    const rights = within(await shown('[data-home-assistant-rights]'));
    const right = (title: string) => rights.getByRole('switch', { name: new RegExp(title) });
    await user.click(right(w.rights.control.title));
    await heldLike(hub, { rights: { read: true, suggest: true, control: true } });
    await waitFor(() => expect(right(w.rights.control.title).getAttribute('aria-checked')).toBe('true'));
    // Read off takes what needs it with it.
    await user.click(right(w.rights.read.title));
    await heldLike(hub, { rights: { read: false, suggest: false, control: false } });
    await waitFor(() => expect(right(w.rights.suggest.title).getAttribute('aria-checked')).toBe('false'));
  });

  it('shows a choice made on the person’s other device at once', async () => {
    const { services, hub } = homeServices([]);
    renderApp(page(hub.app.box), services);
    await waitFor(() => expect(now()).toBe('manual'));
    // No Whombat to ask yet: the way is to connect one, not a page without Ask.
    await waitFor(() => expect(ask()).toBe('none'));
    const call = hub.app.session.call as (name: string, input: unknown) => Promise<unknown>;
    await call('assistant.choice', { action: 'set', revision: null, choice: { kind: 'off' } });
    await waitFor(() => expect(now()).toBe('off'));
    expect(screen.getByText(w.resolved.off)).toBeTruthy();
    await waitFor(() => expect(ask()).toBe('off'));
  });

  it('shows a chosen Whombat that stopped answering as it is, never another one in its place', async () => {
    const user = userEvent.setup();
    const office = whombat('dev_office', OFFICE, 'Office');
    const studio = whombat('dev_studio', STUDIO, 'Studio', 'Ollie');
    const { services, hub, set } = homeServices([office.source]);
    renderApp(page(hub.app.box), services);
    await user.click(await screen.findByRole('button', { name: /Use Dusty/ }));
    await waitFor(() => expect(now()).toBe('ready'));
    office.close();
    set([{ ...office.source }, studio.source]);
    await waitFor(() => expect(now()).toBe('unreachable'));
    expect(screen.getByText('Office can’t be reached right now. Try again later.')).toBeTruthy();
    // Nowhere to start a question while it is away, and no other Whombat's Ask in its place.
    await waitFor(() => expect(ask()).toBe('away'));
    expect(askRows()).toEqual([]);
    expect(document.querySelector('[data-home-ask]')).toBeNull();
    // The other Whombat is offered, but only the person's tap would pick it.
    expect(await screen.findByRole('button', { name: /Use Ollie/ })).toBeTruthy();
    expect(await held(hub)).toMatchObject({ kind: 'chosen', pin: { device: 'dev_office' } });
    // Look again asks the app to open its sessions with the person's Whombats, on the person's tap.
    await user.click(screen.getAllByRole('button', { name: w.look })[0] as HTMLElement);
    expect(hub.holdWhombats).toHaveBeenCalled();
  });

  it('switches Ask to pick each time or off, and back', async () => {
    const user = userEvent.setup();
    const office = whombat('dev_office', OFFICE, 'Office');
    const { services, hub } = homeServices([office.source]);
    renderApp(page(hub.app.box), services);
    const ways = within(await shown('[data-home-assistant-ways]'));
    await waitFor(() => expect(now()).toBe('manual'));
    await user.click(ways.getByRole('button', { name: p.now.off }));
    await heldLike(hub, { kind: 'off' });
    expect(told()).toBe(p.told.off);
    await waitFor(() => expect(now()).toBe('off'));
    // Off: no way to start a question here, only the way back.
    await waitFor(() => expect(ask()).toBe('off'));
    expect(askRows()).toEqual([]);
    expect(document.querySelector('[data-home-assistant-ask-open], [data-home-ask]')).toBeNull();
    await user.click(ways.getByRole('button', { name: w.manual }));
    await heldLike(hub, { kind: 'unset' });
    await waitFor(() => expect(now()).toBe('manual'));
    await waitFor(() => expect(askRows()).toEqual(['energy', 'device', 'routine']));
  });

  it('is the optional step after claiming: Skip goes to the home and isn’t offered again', async () => {
    const user = userEvent.setup();
    const { services, hub } = homeServices([]);
    const app = renderApp(page(hub.app.box, '?setup=true'), services);
    expect(await screen.findByRole('heading', { level: 1, name: /Add your assistant to/ })).toBeTruthy();
    expect(await screen.findByText(w.state.none)).toBeTruthy();
    await waitFor(() => expect(now()).toBe('manual'));
    // The step is only about the choice: where questions start waits for the home.
    expect(ask()).toBeNull();
    await user.click(screen.getByRole('button', { name: w.skip }));
    await heldLike(hub, { kind: 'skipped' });
    await waitFor(() => expect(app.location()).toBe(homeBoxPath(hub.app.box)));
    // Back on the step, nothing asks again: the way on is to the home.
    app.unmount();
    const again = renderApp(page(hub.app.box, '?setup=true'), services);
    const go = await screen.findByRole('button', { name: /Go to/ });
    expect(screen.queryByRole('button', { name: w.skip })).toBeNull();
    await user.click(go);
    await waitFor(() => expect(again.location()).toBe(homeBoxPath(hub.app.box)));
  });

  it('connects a Whombat this browser holds no session with, with a passkey touch for that one only', async () => {
    const user = userEvent.setup();
    const { services, hub } = homeServices([]);
    passkeyList.current = {
      record: { appliances: [OFFICE, hub.app.box], credentialId: 'cred', revision: 1 },
      places: [],
      homeBoxes: [hub.app.box],
    } as unknown as PersonalPasskeyList;
    const connect = vi.fn(
      async (_scope: unknown, _candidate: unknown) =>
        ({
          list: passkeyList.current,
          outcomes: [{ appliance: OFFICE, kind: 'open', host: null, homeBox: false }],
        }) as unknown as PersonalSignIn,
    );
    const account: HomeFrameAccount = {
      signedIn: true,
      onAccount: vi.fn(),
      onSignOut: vi.fn(),
      whombats: { endpoint: 'peer_browser', connect, add: vi.fn() },
    };
    const history = createMemoryHistory({ initialEntries: [page(hub.app.box)] });
    render(
      <HomeFrameAccountProvider value={account}>
        <App services={services} history={history} />
      </HomeFrameAccountProvider>,
    );
    const whombats = within(await shown('[data-home-assistant-whombats]'));
    // The home itself is never offered as an assistant.
    expect(document.querySelectorAll('[data-home-assistant-whombat]')).toHaveLength(1);
    await user.click(whombats.getByRole('button', { name: new RegExp(w.connect) }));
    await waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
    expect(connect.mock.calls[0]?.[0]).toEqual({ app: 'home', integration: [OFFICE], only: [OFFICE] });
    await waitFor(() => expect(reopen).toHaveBeenCalledTimes(1));
    // After the page opens again, this tab picks that Whombat once it answers.
    expect(webHomeAgentConnected(hub.app.box)).toBe(OFFICE);
  });

  it('picks the Whombat this tab just connected once the page opens again and it answers', async () => {
    const office = whombat('dev_office', OFFICE, 'Office');
    const { services, hub, set } = homeServices([]);
    noteWebHomeAgentConnected(hub.app.box, OFFICE);
    renderApp(page(hub.app.box), services);
    // The person's Connect asked for it: the app opens its sessions with their Whombats once more.
    await waitFor(() => expect(hub.holdWhombats).toHaveBeenCalledTimes(1));
    set([office.source]);
    await heldLike(hub, { kind: 'chosen', pin: { appliance: OFFICE } });
    expect(webHomeAgentConnected(hub.app.box)).toBeNull();
  });

  it('offers to sign in where nobody is, and to get a Whombat where the account has none', async () => {
    const user = userEvent.setup();
    const { services, hub } = homeServices([]);
    const onAccount = vi.fn();
    const history = createMemoryHistory({ initialEntries: [page(hub.app.box)] });
    const view = render(
      <HomeFrameAccountProvider value={{ signedIn: false, onAccount, onSignOut: null }}>
        <App services={services} history={history} />
      </HomeFrameAccountProvider>,
    );
    await user.click(await screen.findByRole('button', { name: p.signIn.button }));
    expect(onAccount).toHaveBeenCalled();
    view.unmount();
    const add = vi.fn();
    render(
      <HomeFrameAccountProvider
        value={{
          signedIn: true,
          onAccount,
          onSignOut: vi.fn(),
          whombats: { endpoint: 'peer_browser', connect: vi.fn(), add },
        }}
      >
        <App services={services} history={createMemoryHistory({ initialEntries: [page(hub.app.box)] })} />
      </HomeFrameAccountProvider>,
    );
    await user.click(await screen.findByRole('button', { name: p.get.button }));
    expect(add).toHaveBeenCalled();
  });

  it('starts a question where it belongs: Energy and Devices by their plain address, a routine in Home’s form', async () => {
    const user = userEvent.setup();
    const office = whombat('dev_office', OFFICE, 'Office');
    const { services, hub } = homeServices([office.source]);
    const app = renderApp(page(hub.app.box), services);
    await waitFor(() => expect(askRows()).toEqual(['energy', 'device', 'routine']));
    expect(ask()).toBe('rows');
    // The links name the page and nothing else: no reading, question or choice goes along.
    const base = homeBoxPath(hub.app.box);
    const open = (to: string) =>
      document.querySelector(`[data-home-assistant-ask-open="${to}"]`)?.getAttribute('href');
    expect(open('energy')).toBe(`${base}/energy`);
    expect(open('device')).toBe(`${base}/devices`);
    // A routine starts here, in the same form as Automations: nothing goes before the person shares it.
    const routine = within(await shown('[data-home-assistant-ask-row="routine"]'));
    await user.click(routine.getByRole('button', { name: q.newRule }));
    expect(await shown('[data-home-question]')).toBeTruthy();
    expect(office.calls).not.toContain('chats.start');
    await user.click(screen.getByRole('button', { name: q.cancel }));
    // Energy opens with its own Ask, where the person picks the day.
    await user.click(await shown('[data-home-assistant-ask-open="energy"]'));
    await waitFor(() => expect(app.location()).toBe(`${base}/energy`));
    expect(await shown('[data-home-ask]')).toBeTruthy();
  });

  it('offers only what the chosen assistant may do here, and says which switch allows more', async () => {
    const user = userEvent.setup();
    const office = whombat('dev_office', OFFICE, 'Office');
    const { services, hub } = homeServices([office.source]);
    renderApp(page(hub.app.box), services);
    await user.click(await screen.findByRole('button', { name: /Use Dusty/ }));
    await waitFor(() => expect(now()).toBe('ready'));
    await waitFor(() => expect(askRows()).toEqual(['energy', 'device', 'routine']));
    expect(askLimit()).toBeNull();
    const rights = within(await shown('[data-home-assistant-rights]'));
    const right = (title: string) => rights.getByRole('switch', { name: new RegExp(`^${title}`) });
    await user.click(right(w.rights.suggest.title));
    await heldLike(hub, { rights: { read: true, suggest: false, control: false } });
    await waitFor(() => expect(askRows()).toEqual(['energy', 'device']));
    expect(askLimit()).toBe('suggest');
    await user.click(right(w.rights.read.title));
    await heldLike(hub, { rights: { read: false, suggest: false, control: false } });
    await waitFor(() => expect(askRows()).toEqual([]));
    expect(askLimit()).toBe('read');
    expect(document.querySelector('[data-home-ask]')).toBeNull();
  });

  it('tells someone Home doesn’t let ask, with no way to start a question', async () => {
    const office = whombat('dev_office', OFFICE, 'Office');
    const { services, hub } = homeServices([office.source], 'member');
    renderApp(page(hub.app.box), services);
    await waitFor(() => expect(ask()).toBe('role'));
    expect(askRows()).toEqual([]);
    expect(document.querySelector('[data-home-assistant-ask-open], [data-home-ask]')).toBeNull();
  });

  it('shows the choice in Settings with the way to the page', async () => {
    const { services, hub } = homeServices([]);
    renderApp(`${homeBoxPath(hub.app.box)}/settings`, services);
    const change = await screen.findByRole('link', { name: p.settings.changeLabel });
    expect(change.getAttribute('href')).toBe(page(hub.app.box));
    await waitFor(() =>
      expect(document.querySelector('[data-home-assistant-choice]')?.textContent).toBe(p.now.manual),
    );
    // What the person picked anywhere shows here, from the Home box.
    const call = hub.app.session.call as (name: string, input: unknown) => Promise<unknown>;
    await call('assistant.choice', { action: 'set', revision: null, choice: { kind: 'off' } });
    await waitFor(() =>
      expect(document.querySelector('[data-home-assistant-choice]')?.textContent).toBe(p.now.off),
    );
  });
});
