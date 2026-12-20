import { createMemoryHistory } from '@tanstack/react-router';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { HaWhombatSource } from '@whombat/client/home-box/v2';
import {
  fillWords,
  homeAssistantPageWords,
  homeBoxPath,
  homeQuestionWords,
} from '@whombat/client/home-box-app';
import { homeAgentLinkWords } from '@whombat/client/home-box-app/react';
import type { ApplianceSummary, PersonalSignIn } from '@whombat/client/managed';
import type { ApplianceSession } from '@whombat/client/session';
import { DEFAULT_PREFERENCES } from '@whombat/core';
import type { PersonalPasskeyList } from '@whombat/protocol/session';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../../app/App';
import type { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
import { fixtureServices, renderApp } from '../../test/renderApp';
import { noteWebHomeAgentReopen } from './agentConnect';
import { webHomeAgentLinks } from './agentLinks';
import { type HomeFrameAccount, HomeFrameAccountProvider } from './frameAccount';

const reopen = vi.hoisted(() => vi.fn());
const passkeyList = vi.hoisted(() => ({ current: null as unknown }));
const passkeys = vi.hoisted(() => ({ current: true }));
vi.mock('./agentConnect', async (original) => ({
  ...(await original<typeof import('./agentConnect')>()),
  webHomeAgentReopen: reopen,
  webHomeAgentPasskeyList: () => passkeyList.current,
}));
vi.mock('../../managed/passkeyEnv', async (original) => ({
  ...(await original<typeof import('../../managed/passkeyEnv')>()),
  webAuthnExists: () => passkeys.current,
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

/** The person's signed passkey list, as this browser keeps it after a passkey sign-in, naming `peers`. */
const keptList = (box: string, ...peers: string[]) =>
  ({
    record: { appliances: [...peers, box], credentialId: 'cred', revision: 1 },
    places: [],
    homeBoxes: [box],
  }) as unknown as PersonalPasskeyList;

/** A passkey touch that let this browser in at `peer` only, with the touch's own signed list naming `list`. */
const touch = (peer: string, list: () => unknown) =>
  vi.fn(
    async (_scope: unknown, _candidate: unknown, _prepared?: unknown) =>
      ({
        list: list(),
        outcomes: [{ appliance: peer, kind: 'open', host: null, homeBox: false }],
      }) as unknown as PersonalSignIn,
  );

/** The page in the account site's frame, which gives the person's account and Whombats. */
function framed(
  services: ReturnType<typeof homeServices>['services'],
  box: string,
  account: HomeFrameAccount,
) {
  const history = createMemoryHistory({ initialEntries: [page(box)] });
  return render(
    <HomeFrameAccountProvider value={account}>
      <App services={services} history={history} />
    </HomeFrameAccountProvider>,
  );
}

/** A Whombat on the account's list (its organization's directory or its Whombat Link list). */
const listed = (device: string, peer: string, name: string): ApplianceSummary => ({
  device,
  orgId: null,
  name,
  state: 'claimed',
  contentPeerId: peer,
  lastSeenAt: null,
  revocationsPending: 0,
});

const OLD_NOTE = 'whombat:home-agent-connected';

beforeEach(() => {
  reopen.mockReset();
  passkeyList.current = null;
  passkeys.current = true;
  sessionStorage.clear();
});

describe('a home’s assistant page', () => {
  it('discovers a Whombat at its own address on a fresh page and observes lost ownership and a closed session', async () => {
    const { services, hub } = homeServices();
    const office = whombat('dev_office', OFFICE, 'Office');
    Object.assign(services, {
      managed: {
        page: { kind: 'box', secure: true },
        applianceId: 'dev_office',
        appliancePeerId: OFFICE,
        applianceName: 'Office',
      },
    });
    passkeyList.current = keptList(hub.app.box, OFFICE);
    const session = office.source.session;
    if (!session) throw new Error('test session');
    const normal = services.session.call.bind(services.session);
    let accountUnavailable = false;
    vi.spyOn(services.session, 'call').mockImplementation((ep, input, options) =>
      accountUnavailable && ep.id === 'me.get'
        ? Promise.reject(new Error('account unavailable'))
        : ['me.get', 'chats.list'].includes(ep.id)
          ? session.call(ep, input, options)
          : normal(ep, input, options),
    );
    services.session.connect();
    await waitFor(() => expect(services.session.state().status).toBe('open'));
    const key = services.queries.me.get().queryKey;
    expect(services.queryClient.getQueryData(key)).toBeUndefined();
    renderApp(page(hub.app.box), services);
    const row = '[data-home-assistant-whombat="dev_office"]';
    await shown(`${row}[data-availability="ready"]`);
    expect(document.querySelectorAll('[data-home-assistant-whombat]')).toHaveLength(1);
    expect(office.calls).toContain('chats.list');
    const me = services.queryClient.getQueryData(key);
    if (!me) throw new Error('missing Whombat account');
    const count = office.calls.length;
    act(() => {
      services.queryClient.setQueryData(key, {
        ...me,
        memberships: me.memberships.map((m) => ({ ...m, role: 'member' as const })),
      });
    });
    await shown(`${row}[data-availability="not_owner"]`);
    expect(office.calls).toHaveLength(count);
    expect(screen.queryByRole('button', { name: /Use Dusty/ })).toBeNull();
    // Look again checks the live account even after a successful read of an earlier role.
    await userEvent.setup().click(screen.getAllByRole('button', { name: w.look })[0] as HTMLElement);
    await shown(`${row}[data-availability="ready"]`);
    expect(office.calls.length).toBeGreaterThan(count);
    // A failed refresh leaves old owner data in the query cache, but it no longer proves readiness.
    accountUnavailable = true;
    const look = () =>
      userEvent.setup().click(screen.getAllByRole('button', { name: w.look })[0] as HTMLElement);
    await look();
    await waitFor(() => expect(services.queryClient.getQueryState(key)?.status).toBe('error'));
    expect(services.queryClient.getQueryData(key)).toBeTruthy();
    await shown(`${row}[data-availability="unreachable"]`);
    expect(screen.queryByRole('button', { name: /Use Dusty/ })).toBeNull();
    accountUnavailable = false;
    await look();
    await shown(`${row}[data-availability="ready"]`);
    act(() => services.session.close());
    await shown(`${row}[data-availability="unreachable"]`);
    expect(document.querySelectorAll('[data-home-assistant-whombat]')).toHaveLength(1);
    expect(hub.holdWhombats).not.toHaveBeenCalled();
  });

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
    // While the change is on its way to the Home box, every switch shows disabled, row and all.
    const session = hub.app.session as unknown as {
      call: (name: string, input: unknown) => Promise<unknown>;
    };
    const real = session.call.bind(session);
    let release = () => {};
    const gate = new Promise<void>((done) => {
      release = done;
    });
    session.call = async (name, input) => {
      if (name === 'assistant.choice' && (input as { action?: string }).action === 'set') await gate;
      return real(name, input);
    };
    const switches = () => rights.getAllByRole('switch') as HTMLButtonElement[];
    const rows = () => [...document.querySelectorAll('[data-home-assistant-right]')];
    expect(switches().map((s) => s.disabled)).toEqual([false, false, false]);
    await user.click(right(w.rights.control.title));
    await waitFor(() => expect(switches().map((s) => s.disabled)).toEqual([true, true, true]));
    expect(rows().map((r) => r.hasAttribute('data-disabled'))).toEqual([true, true, true]);
    // A tap on a disabled switch changes nothing, and the Home box still holds what it had.
    await user.click(right(w.rights.read.title));
    expect(await held(hub)).toMatchObject({ rights: { read: true, suggest: true, control: false } });
    release();
    session.call = real;
    await heldLike(hub, { rights: { read: true, suggest: true, control: true } });
    await waitFor(() => expect(right(w.rights.control.title).getAttribute('aria-checked')).toBe('true'));
    await waitFor(() => expect(switches().map((s) => s.disabled)).toEqual([false, false, false]));
    expect(rows().some((r) => r.hasAttribute('data-disabled'))).toBe(false);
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

  it('connects a Whombat with a passkey touch for that one only, and leaves picking it to the person’s own tap', async () => {
    const user = userEvent.setup();
    const office = whombat('dev_office', OFFICE, 'Office');
    const { services, hub, set, who } = homeServices([]);
    passkeyList.current = keptList(hub.app.box, OFFICE);
    const connect = touch(OFFICE, () => passkeyList.current);
    const account: HomeFrameAccount = {
      signedIn: true,
      onAccount: vi.fn(),
      onSignOut: vi.fn(),
      whombats: { endpoint: 'peer_browser', connect, add: vi.fn() },
    };
    const first = framed(services, hub.app.box, account);
    const whombats = within(await shown('[data-home-assistant-whombats]'));
    // The home itself is never offered as an assistant.
    expect(document.querySelectorAll('[data-home-assistant-whombat]')).toHaveLength(1);
    // The two steps are said before the tap: Connect opens it here, Use picks it.
    expect((await shown('[data-home-assistant-connect-note]')).textContent).toBe(
      'Connect asks for your passkey and opens only that Whombat. It doesn’t pick it: once it shows Online, tap Use.',
    );
    await waitFor(() => expect(now()).toBe('manual'));
    await user.click(whombats.getByRole('button', { name: new RegExp(w.connect) }));
    await waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
    expect(connect.mock.calls[0]?.[0]).toEqual({ app: 'home', integration: [OFFICE], only: [OFFICE] });
    // The same page opens again, and this tab keeps no Whombat to pick there.
    await waitFor(() => expect(reopen).toHaveBeenCalledTimes(1));
    expect(JSON.stringify({ ...sessionStorage })).not.toContain(OFFICE);
    expect(await held(hub)).toMatchObject({ kind: 'unset' });
    expect(webHomeAgentLinks().get(who)).toEqual({ kind: 'unset' });

    // The page again, as the reload opens it: it explains how to pick without opening other Whombats.
    first.unmount();
    framed(services, hub.app.box, account);
    await waitFor(() => expect(told()).toContain('Connected.'));
    expect(hub.holdWhombats).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(told()).toBe(
        'Connected. Once your Whombat shows Online below, tap Use to pick it for this home. If it’s missing, tap “Look again”.',
      ),
    );
    set([office.source]);
    // Its own session says, fresh, that the person owns it and has a private Chat there.
    const use = await screen.findByRole('button', { name: /Use Dusty/ });
    expect(office.calls).toEqual(expect.arrayContaining(['me.get', 'chats.list']));
    // Ready is not picked: only the person's tap picks it.
    expect(await held(hub)).toMatchObject({ kind: 'unset' });
    expect(now()).toBe('manual');
    await user.click(use);
    await heldLike(hub, { kind: 'chosen', pin: { device: 'dev_office', appliance: OFFICE } });
    await waitFor(() => expect(told()).toBe('Dusty on Office now helps with this home.'));
    // Read once: a later visit doesn't look again by itself.
    expect(sessionStorage.length).toBe(0);
  });

  it('never picks a connected Whombat over Off set before the page opened, even from an older page’s note', async () => {
    const office = whombat('dev_office', OFFICE, 'Office');
    const { services, hub, set, who } = homeServices([]);
    const call = hub.app.session.call as (name: string, input: unknown) => Promise<unknown>;
    await call('assistant.choice', { action: 'set', revision: null, choice: { kind: 'off' } });
    // An older page's note named the Whombat to pick; this tab also just came back from Connect.
    sessionStorage.setItem(OLD_NOTE, JSON.stringify({ box: hub.app.box, appliance: OFFICE, at: Date.now() }));
    noteWebHomeAgentReopen(who);
    renderApp(page(hub.app.box), services);
    await waitFor(() => expect(told()).toContain('Connected.'));
    expect(hub.holdWhombats).not.toHaveBeenCalled();
    set([office.source]);
    expect(await screen.findByRole('button', { name: /Use Dusty/ })).toBeTruthy();
    await waitFor(() => expect(now()).toBe('off'));
    expect(await held(hub)).toMatchObject({ kind: 'off' });
    expect(sessionStorage.getItem(OLD_NOTE)).toBeNull();
    expect(sessionStorage.length).toBe(0);
  });

  it('looks again only for the same person and home after Connect', async () => {
    const { services, hub, who } = homeServices([]);
    noteWebHomeAgentReopen({ ...who, person: 'prn_someone_else' });
    renderApp(page(hub.app.box), services);
    await waitFor(() => expect(now()).toBe('manual'));
    expect(hub.holdWhombats).not.toHaveBeenCalled();
    expect(told()).toBe('');
  });

  it('connects from the passkey list where the browser isn’t signed in to the account, and still offers sign-in', async () => {
    const user = userEvent.setup();
    const { services, hub } = homeServices([]);
    passkeyList.current = keptList(hub.app.box, OFFICE);
    const connect = touch(OFFICE, () => passkeyList.current);
    // Signed in with a passkey only: no account list to read and nothing to add a Whombat to.
    const onAccount = vi.fn();
    framed(services, hub.app.box, {
      signedIn: false,
      onAccount,
      onSignOut: null,
      whombats: { endpoint: 'peer_browser', connect },
    });
    const whombats = within(await shown('[data-home-assistant-whombats]'));
    await user.click(whombats.getByRole('button', { name: new RegExp(w.connect) }));
    await waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
    expect(connect.mock.calls[0]?.[0]).toEqual({ app: 'home', integration: [OFFICE], only: [OFFICE] });
    await waitFor(() => expect(reopen).toHaveBeenCalledTimes(1));
    // Signing in still finds the account's own list; there is no offer to add a Whombat without it.
    await user.click(screen.getByRole('button', { name: p.signIn.button }));
    expect(onAccount).toHaveBeenCalled();
    expect(document.querySelector('[data-home-assistant-get]')).toBeNull();
  });

  it('connects a claimed Whombat the account lists where this browser keeps no passkey list, on the person’s tap', async () => {
    const user = userEvent.setup();
    const { services, hub } = homeServices([]);
    const studio = listed('dev_studio', STUDIO, 'Studio');
    const connect = touch(STUDIO, () => keptList(hub.app.box, STUDIO));
    framed(services, hub.app.box, {
      signedIn: true,
      onAccount: vi.fn(),
      onSignOut: vi.fn(),
      whombats: { endpoint: 'peer_browser', connect, directory: async () => [studio] },
    });
    const row = within(await shown('[data-home-assistant-whombat="dev_studio"]'));
    expect(connect).not.toHaveBeenCalled();
    await user.click(row.getByRole('button', { name: new RegExp(w.connect) }));
    await waitFor(() => expect(connect).toHaveBeenCalledTimes(1));
    expect(connect.mock.calls[0]?.[0]).toEqual({ app: 'home', integration: [STUDIO], only: [STUDIO] });
    await waitFor(() => expect(reopen).toHaveBeenCalledTimes(1));
    expect(await held(hub)).toMatchObject({ kind: 'unset' });
  });

  it('says a list that couldn’t be read can be read again, instead of looking forever', async () => {
    const user = userEvent.setup();
    const { services, hub } = homeServices([]);
    let fails = true;
    const directory = vi.fn(async () => {
      if (fails) throw new Error('unavailable');
      return [listed('dev_studio', STUDIO, 'Studio')];
    });
    framed(services, hub.app.box, {
      signedIn: true,
      onAccount: vi.fn(),
      onSignOut: vi.fn(),
      whombats: { endpoint: 'peer_browser', connect: vi.fn(), directory },
    });
    const failed = await shown('[data-home-assistant-directory="failed"]');
    expect(failed.textContent).toBe(
      'Couldn’t read the Whombats on your account. Tap “Look again” to try again.',
    );
    expect(screen.queryByText(w.state.looking)).toBeNull();
    // Never read as an account without Whombats.
    expect(document.querySelector('[data-home-assistant-get]')).toBeNull();
    fails = false;
    await user.click(screen.getByRole('button', { name: w.look }));
    await shown('[data-home-assistant-whombat="dev_studio"]');
    await waitFor(() => expect(document.querySelector('[data-home-assistant-directory]')).toBeNull());
    expect(directory).toHaveBeenCalledTimes(2);
  });

  it('says what would connect a Whombat shown as not connected where Connect isn’t offered', async () => {
    const { services, hub } = homeServices([]);
    passkeyList.current = keptList(hub.app.box, OFFICE);
    // No passkeys in this browser: the touch can't happen here.
    passkeys.current = false;
    const view = framed(services, hub.app.box, {
      signedIn: false,
      onAccount: vi.fn(),
      onSignOut: null,
      whombats: { endpoint: 'peer_browser', connect: vi.fn() },
    });
    const help = await shown('[data-home-assistant-closed-help]');
    expect(help.getAttribute('data-home-assistant-closed-help')).toBe('passkey');
    expect(help.textContent).toBe(
      'This browser can’t use a passkey, so it can’t connect a Whombat that shows “Not connected here”. Open this page in a browser that can.',
    );
    expect(screen.queryByRole('button', { name: new RegExp(`^${w.connect}`) })).toBeNull();
    view.unmount();
    // No way to connect from this place at all: sign in with the passkey here, then look again.
    passkeys.current = true;
    renderApp(page(hub.app.box), services);
    const signIn = await shown('[data-home-assistant-closed-help]');
    expect(signIn.getAttribute('data-home-assistant-closed-help')).toBe('signIn');
    expect(signIn.textContent).toBe(
      'To connect a Whombat that shows “Not connected here”, sign in with your passkey in this browser, then tap “Look again”.',
    );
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
    // Each example fits what its page shares: Energy a day's totals, a device (the charger) its readings and history.
    const row = (to: string) => document.querySelector(`[data-home-assistant-ask-row="${to}"]`)?.textContent;
    expect(row('energy')).toContain(fillWords(p.ask.energy, { ask: q.ask }));
    expect(row('device')).toContain(fillWords(p.ask.device, { ask: q.ask, readings: q.readings }));
    expect(row('device')).toContain(q.readings);
    expect(row('energy')).not.toMatch(/charg/i);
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

  it('tells someone Home doesn’t let ask why, with nothing to pick, connect or allow, and reads none of their Whombats', async () => {
    const user = userEvent.setup();
    const office = whombat('dev_office', OFFICE, 'Office');
    const { services, hub, who } = homeServices([office.source], 'member');
    passkeyList.current = keptList(hub.app.box, OFFICE);
    const directory = vi.fn(async () => [listed('dev_office', OFFICE, 'Office')]);
    const connect = touch(OFFICE, () => keptList(hub.app.box, OFFICE));
    const history = createMemoryHistory({ initialEntries: [page(hub.app.box, '?setup=true')] });
    const app = render(
      <HomeFrameAccountProvider
        value={{
          signedIn: true,
          onAccount: vi.fn(),
          onSignOut: vi.fn(),
          whombats: { endpoint: 'peer_browser', connect, directory, add: vi.fn() },
        }}
      >
        <App services={services} history={history} />
      </HomeFrameAccountProvider>,
    );
    expect(await screen.findByRole('heading', { level: 1, name: w.title })).toBeTruthy();
    await waitFor(() => expect(ask()).toBe('role'));
    expect(screen.getByText(p.ask.role)).toBeTruthy();
    expect(screen.getByText(p.member.help)).toBeTruthy();
    // Nothing to start a question with, and nothing to pick, connect, allow or skip, even on the step after claiming.
    expect(askRows()).toEqual([]);
    expect(
      document.querySelector(
        [
          '[data-home-assistant-ask-open]',
          '[data-home-ask]',
          '[data-home-assistant-section="whombats"]',
          '[data-home-assistant-look]',
          '[data-home-assistant-whombat]',
          '[data-home-assistant-rights]',
          '[data-home-assistant-ways]',
          '[data-home-assistant-now]',
          '[data-home-assistant-setup]',
          '[data-home-assistant-sign-in]',
          '[data-home-assistant-get]',
          '[data-home-assistant-host]',
          '[role="switch"]',
        ].join(', '),
      ),
    ).toBeNull();
    expect(screen.queryByRole('button', { name: /Use Dusty|Connect/ })).toBeNull();
    expect(screen.queryByRole('button', { name: w.skip })).toBeNull();
    // None of their Whombats, the account's list or the Whombats the app holds was read or opened for it.
    expect(office.calls).toEqual([]);
    expect(directory).not.toHaveBeenCalled();
    expect(hub.holdWhombats).not.toHaveBeenCalled();
    expect(connect).not.toHaveBeenCalled();
    // Nothing is kept for them here.
    expect(webHomeAgentLinks().get(who)).toEqual({ kind: 'unset' });
    // The way out is to the home; the sidebar's ways stay too.
    expect(document.querySelector('[data-nav="settings"]')).toBeTruthy();
    await user.click(await shown('[data-home-assistant-leave]'));
    await waitFor(() => expect(history.location.pathname).toBe(homeBoxPath(hub.app.box)));
    app.unmount();
  });

  it('shows no Assistant row in a member’s Settings', async () => {
    const office = whombat('dev_office', OFFICE, 'Office');
    const { services, hub } = homeServices([office.source], 'member');
    renderApp(`${homeBoxPath(hub.app.box)}/settings`, services);
    await shown('[data-setting="web"]');
    expect(document.querySelector('[data-setting="assistant"]')).toBeNull();
    expect(document.querySelector('[data-home-box-row="assistant"], [data-home-assistant-open]')).toBeNull();
    expect(office.calls).toEqual([]);
  });

  it('gives each example in English and Dutch the page that shares what it needs', () => {
    for (const locale of ['en', 'nl'] as const) {
      const words = homeAssistantPageWords(locale);
      // A device's Ask shares its readings and the last day's history, by the name of the form's own switch.
      expect(words.ask.device).toContain('{readings}');
      expect(words.ask.device).toContain('{ask}');
      // Energy shares a day's totals: no charging session in its example.
      expect(words.ask.energy).toContain('{ask}');
      expect(words.ask.energy).not.toMatch(/charg|laad|laden/i);
      expect(words.member.lead).toContain('{home}');
    }
  });

  it('shows the choice in Settings with the way to the page', async () => {
    const { services, hub } = homeServices([]);
    renderApp(`${homeBoxPath(hub.app.box)}/settings`, services);
    await userEvent.setup().click(await shown('[data-setting="assistant"]'));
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
