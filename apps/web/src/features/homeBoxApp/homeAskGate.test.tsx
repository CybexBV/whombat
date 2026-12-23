/**
 * Ask from Home on the web under the person's assistant choice for the home (PAPP-18, 19): Off shows no Ask; a chosen
 * Whombat is picked for them, no other is offered, and while it is away the form says so and offers none instead; its
 * rights narrow what Ask helps with; a form showing an older choice still shares nothing the choice no longer allows;
 * a suggestion is reviewed only while the choice stays; and a routine shows every step, what it leaves out and what to
 * know before it saves switched off.
 */
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  HOME_ROUTINE_WHOLE_HOME,
  homeBoxPath,
  homeQuestionWords,
  homeRoutineSnapshot,
} from '@whombat/client/home-box-app';
import { homeAgentLinkWords, homeAskGateWords } from '@whombat/client/home-box-app/react';
import type { ApplianceSession } from '@whombat/client/session';
import { chatThreadHref, DEFAULT_PREFERENCES } from '@whombat/core';
import { burrow, cnv_dm_dusty, DM_DUSTY_MESSAGES, dusty, mara } from '@whombat/fixtures';
import type { PersonalPasskeyList } from '@whombat/protocol/session';
import { afterEach, expect, it, vi } from 'vitest';
import type { fixtureHomeBoxHub } from '../../app/homeBoxAppFixtures';
import { fixtureServices, renderApp } from '../../test/renderApp';
import { createHomeBoxHub } from './hub';

// The signed passkey list this browser keeps, where a test gives one; else the browser's own.
const passkeyList = vi.hoisted(() => ({ current: undefined as unknown }));
vi.mock('./agentConnect', async (original) => {
  const real = await original<typeof import('./agentConnect')>();
  return {
    ...real,
    webHomeAgentPasskeyList: () =>
      passkeyList.current === undefined ? real.webHomeAgentPasskeyList() : passkeyList.current,
  };
});

const w = homeQuestionWords('en');
const g = homeAskGateWords('en');
const l = homeAgentLinkWords('en');
const OFFICE = `12D3KooW${'Desk'.repeat(11)}`;
const STUDIO = `12D3KooW${'Kiln'.repeat(11)}`;
const ALL = { read: true, suggest: true, control: true };
const SUGGEST = { read: true, suggest: true, control: false };
const READ = { read: true, suggest: false, control: false };
const pin = (device: string, appliance: string) => ({
  device,
  appliance,
  account: 'acc_mara',
  assistant: dusty.id,
  name: device === 'dev_office' ? 'Office' : 'Studio',
  assistantName: dusty.name,
});

// Unused reviews remain bound to their own message until expiry, even across fixture sessions.
let messageNumber = 0;

/** One of the person's Whombats: its session, its private Chat with Dusty, and what the assistant answers. */
function whombat(device: string, appliance: string, status: 'open' | 'closed' = 'open') {
  const started: string[] = [];
  const rootId = `msg_home${++messageNumber}`;
  let topic: string;
  let reply: Record<string, unknown> = { homeProposal: { kind: 'control', value: false } };
  const session = {
    state: () => ({
      status,
      info: {
        channel: 'app',
        protocol: { major: 1, minor: 143 },
        account: { id: 'acc_mara' },
        appliance: { id: appliance },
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
        started.push(input.body.text);
        topic = input.body.homeQuestion.topic;
      }
      const root = {
        ...DM_DUSTY_MESSAGES[0],
        authorId: mara.id,
        id: rootId,
        text: started[0],
        card: {
          kind: 'pill',
          text: 'Whombat Home',
          tone: 'neutral',
          homeQuestion: topic,
        },
      };
      if (ep.id === 'messages.thread')
        return {
          status: 200,
          body: {
            conversationId: cnv_dm_dusty.id,
            root,
            replies: [
              {
                ...root,
                id: 'msg_offer',
                authorId: dusty.id,
                threadRootId: root.id,
                text: 'Here is a suggestion.',
                card: { kind: 'pill', text: 'Whombat Home', tone: 'neutral', ...reply },
              },
            ],
            where: 'Chat',
            topic: null,
            more: null,
          },
        };
      return { status: 201, body: { conversation: cnv_dm_dusty, message: root } };
    },
  } as unknown as ApplianceSession;
  return {
    rootId,
    started,
    answer: (card: Record<string, unknown>) => {
      reply = card;
    },
    source: { device, name: device === 'dev_office' ? 'Office' : 'Studio', owner: true, session },
  };
}

async function homeServices() {
  const services = fixtureServices({ homeBoxes: 'owner' });
  const hub = services.homeBoxes as ReturnType<typeof fixtureHomeBoxHub>;
  const home = hub.app.session;
  const before = home.state();
  const way = (await home.call('me', {})).ways.find((w) => w.thisOne);
  if (before.state !== 'open' || !way) throw new Error('test session');
  vi.spyOn(home, 'state').mockReturnValue({ ...before, route: 'own_link', way: way.way });
  const real = home.call.bind(home) as (name: string, input: unknown) => Promise<unknown>;
  const calls = vi.spyOn(home, 'call');
  /** The person's choice, as they set it on another device, over what the Home box holds now. */
  const choose = async (choice: Record<string, unknown>) => {
    const { revision } = (await real('assistant.choice', { action: 'read' })) as { revision: string | null };
    await real('assistant.choice', { action: 'set', revision, choice });
  };
  const reads = () => calls.mock.calls.filter(([name]) => name === 'assistant.choice').length;
  const writes = () => calls.mock.calls.filter(([name]) => name === 'control' || name === 'rules.save');
  hub.openWhombat = vi.fn();
  return { services, hub, home, real, calls, choose, reads, writes };
}
const devicePage = (box: string) => `${homeBoxPath(box)}/devices/kitchen-ceiling`;

afterEach(() => {
  vi.restoreAllMocks();
  passkeyList.current = undefined;
});

it('offers no Ask, manual or otherwise, once the person turned the assistant off for this home', async () => {
  const { services, hub, choose, reads } = await homeServices();
  const office = whombat('dev_office', OFFICE);
  hub.assistantSources = () => [office.source];
  await choose({ kind: 'off' });
  renderApp(devicePage(hub.app.box), services);
  await waitFor(() => expect(reads()).toBeGreaterThan(0));
  await screen.findAllByText(/Ceiling/);
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(screen.queryByRole('button', { name: w.ask })).toBeNull();
  expect(office.started).toEqual([]);
});

it('picks the chosen assistant for the person, offers no other, and narrows what it helps with to its rights', async () => {
  const user = userEvent.setup({ delay: null });
  const { services, hub, choose } = await homeServices();
  const office = whombat('dev_office', OFFICE);
  const studio = whombat('dev_studio', STUDIO);
  hub.assistantSources = () => [studio.source, office.source];
  await choose({ kind: 'chosen', pin: pin('dev_office', OFFICE), rights: SUGGEST });
  renderApp(devicePage(hub.app.box), services);
  await user.click(await screen.findByRole('button', { name: w.ask }));
  const dialog = within(await screen.findByRole('dialog'));
  const where = (await dialog.findByRole('combobox', { name: w.destination })) as HTMLSelectElement;
  await waitFor(() => expect(where.value).toBe('dev_office'));
  expect(dialog.queryByRole('option', { name: /Studio/ })).toBeNull();
  expect(
    dialog.getByText(g.pinned.replace('{assistant}', dusty.name).replace('{name}', 'Office')),
  ).toBeTruthy();
  // Suggesting a change needs the right to control: the form only checks the device.
  expect(dialog.queryByRole('combobox', { name: w.topic })).toBeNull();
  const send = dialog.getByRole('button', { name: w.send }) as HTMLButtonElement;
  await waitFor(() => expect(send.disabled).toBe(false));
  await user.click(send);
  await waitFor(() =>
    expect(hub.openWhombat).toHaveBeenCalledWith('dev_office', chatThreadHref('chat', office.rootId)),
  );
  expect(office.started).toHaveLength(1);
  expect(studio.started).toEqual([]);
});

it('says the chosen assistant is away and never offers another Whombat instead', async () => {
  const user = userEvent.setup({ delay: null });
  const { services, hub, choose } = await homeServices();
  const office = whombat('dev_office', OFFICE, 'closed');
  const studio = whombat('dev_studio', STUDIO);
  hub.assistantSources = () => [office.source, studio.source];
  await choose({ kind: 'chosen', pin: pin('dev_office', OFFICE), rights: ALL });
  renderApp(devicePage(hub.app.box), services);
  await user.click(await screen.findByRole('button', { name: w.ask }));
  const dialog = within(await screen.findByRole('dialog'));
  expect(await dialog.findByText(l.resolved.unreachable.replace('{name}', 'Office'))).toBeTruthy();
  expect(dialog.queryByRole('combobox')).toBeNull();
  expect((dialog.getByRole('button', { name: w.send }) as HTMLButtonElement).disabled).toBe(true);
  expect([office.started, studio.started]).toEqual([[], []]);
});

it('says the chosen assistant may not help with automations when it may only read, and shares nothing', async () => {
  const user = userEvent.setup({ delay: null });
  const { services, hub, choose } = await homeServices();
  const office = whombat('dev_office', OFFICE);
  hub.assistantSources = () => [office.source];
  await choose({ kind: 'chosen', pin: pin('dev_office', OFFICE), rights: READ });
  renderApp(`${homeBoxPath(hub.app.box)}/automations`, services);
  await user.click(await screen.findByRole('button', { name: w.newRule }));
  const dialog = within(await screen.findByRole('dialog'));
  const alert = await dialog.findByRole('alert');
  expect(alert.textContent).toBe(g.notAllowed.replace('{assistant}', dusty.name));
  expect(dialog.queryByRole('textbox')).toBeNull();
  expect((dialog.getByRole('button', { name: w.send }) as HTMLButtonElement).disabled).toBe(true);
  expect(office.started).toEqual([]);
});

it('shares nothing when the choice changed after the form read it, and says why', async () => {
  const user = userEvent.setup({ delay: null });
  const { services, hub, home, real } = await homeServices();
  const office = whombat('dev_office', OFFICE);
  const studio = whombat('dev_studio', STUDIO);
  hub.assistantSources = () => [office.source, studio.source];
  renderApp(devicePage(hub.app.box), services);
  await user.click(await screen.findByRole('button', { name: w.ask }));
  const dialog = within(await screen.findByRole('dialog'));
  await dialog.findByRole('option', { name: /Studio/ });
  await user.selectOptions(dialog.getByRole('combobox', { name: w.destination }), 'dev_studio');
  const send = dialog.getByRole('button', { name: w.send }) as HTMLButtonElement;
  await waitFor(() => expect(send.disabled).toBe(false));
  // On another device the person picks the Office Whombat; this form hasn't heard yet.
  vi.spyOn(home, 'call').mockImplementation((async (name: string, input: unknown) =>
    name === 'assistant.choice'
      ? {
          status: 'choice',
          revision: 'b'.repeat(32),
          choice: {
            kind: 'chosen',
            pin: pin('dev_office', OFFICE),
            rights: ALL,
            at: '2026-12-19T10:00:00.000Z',
          },
        }
      : real(name, input)) as never);
  await user.click(send);
  expect(await dialog.findByText(g.refused.other)).toBeTruthy();
  expect([office.started, studio.started]).toEqual([[], []]);
  expect(hub.openWhombat).not.toHaveBeenCalled();
});

/** Asks through this page's own Whombat session, as Chat's review needs, and opens the thread's review. */
async function askAndReview(
  user: ReturnType<typeof userEvent.setup>,
  h: Awaited<ReturnType<typeof homeServices>>,
  page: string,
  ask: (dialog: ReturnType<typeof within>) => Promise<void>,
  answer: Record<string, unknown>,
) {
  const { services, hub } = h;
  const assistant = whombat('dev_office', OFFICE);
  assistant.answer(answer);
  hub.assistantSources = () => [{ ...assistant.source, session: services.session }];
  const normal = services.session.call.bind(services.session);
  vi.spyOn(services.session, 'call').mockImplementation((ep, input, options) =>
    ['me.get', 'chats.list', 'chats.start', 'messages.thread'].includes(ep.id)
      ? assistant.source.session.call(ep, input, options)
      : normal(ep, input, options),
  );
  const app = renderApp('/chat', services);
  await waitFor(() => expect(services.session.state().status).toBe('open'));
  act(() => app.history.push(page));
  const label = page.endsWith('/automations') ? w.newRule : w.ask;
  await user.click(await screen.findByRole('button', { name: label }));
  const dialog = within(await screen.findByRole('dialog'));
  await dialog.findByRole('option', { name: /Office/ });
  await user.selectOptions(dialog.getByRole('combobox', { name: w.destination }), 'dev_office');
  await ask(dialog);
  const send = dialog.getByRole('button', { name: w.send }) as HTMLButtonElement;
  await waitFor(() => expect(send.disabled).toBe(false));
  await user.click(send);
  await waitFor(() => expect(hub.openWhombat).toHaveBeenCalled());
  expect(assistant.started).toHaveLength(1);
  act(() => app.history.push(chatThreadHref('chat', assistant.rootId)));
  return { ...assistant, returnHome: () => act(() => app.history.push(page)) };
}

function askForControl(
  user: ReturnType<typeof userEvent.setup>,
  h: Awaited<ReturnType<typeof homeServices>>,
) {
  return askAndReview(
    user,
    h,
    devicePage(h.hub.app.box),
    async (dialog) => {
      await user.selectOptions(dialog.getByRole('combobox', { name: w.topic }), 'control');
      await user.selectOptions(await dialog.findByRole('combobox', { name: w.target }), 'kitchen-ceiling.on');
      await user.type(dialog.getByRole('textbox', { name: w.question }), 'Turn it off.');
    },
    { homeProposal: { kind: 'control', value: false } },
  );
}

it('reads the device again when returning from a confirmed control in Chat', async () => {
  const user = userEvent.setup({ delay: null });
  const h = await homeServices();
  const { returnHome } = await askForControl(user, h);
  await user.click(await screen.findByRole('button', { name: w.review }));
  const review = within(await screen.findByRole('dialog'));
  await user.click(await review.findByRole('button', { name: /Set to Off/i }));
  expect(await review.findByText(w.confirmed)).toBeTruthy();
  await user.click(review.getByRole('button', { name: w.close }));
  const reads = () => h.calls.mock.calls.filter(([name]) => name === 'device').length;
  const before = reads();
  await returnHome();
  await screen.findByRole('heading', { name: /Ceiling/ });
  await waitFor(() => expect(reads()).toBeGreaterThan(before));
  expect(h.writes()).toHaveLength(1);
});

it('shows no suggestion for review once the assistant was turned off after the question went', async () => {
  const user = userEvent.setup({ delay: null });
  const h = await homeServices();
  await askForControl(user, h);
  await h.choose({ kind: 'off' });
  await user.click(await screen.findByRole('button', { name: w.review }));
  const review = within(await screen.findByRole('dialog'));
  expect(await review.findByText(g.review.refused)).toBeTruthy();
  expect(review.queryByRole('button', { name: /Set to /i })).toBeNull();
  expect(h.writes()).toHaveLength(0);
});

it('explains why an older Home box cannot check devices for an assistant draft', async () => {
  const user = userEvent.setup({ delay: null });
  const { hub, services, calls } = await homeServices();
  const assistant = whombat('dev_office', OFFICE);
  hub.assistantSources = () => [assistant.source];
  const state = hub.app.connection.state();
  if (state.phase !== 'open') throw new Error('test connection');
  vi.spyOn(hub.app.connection, 'state').mockReturnValue({ ...state, api: { major: 2, minor: 46 } });
  renderApp(`${homeBoxPath(hub.app.box)}/automations`, services);
  await user.click(await screen.findByRole('button', { name: w.newRule }));
  const dialog = within(await screen.findByRole('dialog'));
  expect(await dialog.findByText(w.updateForDrafts)).toBeTruthy();
  await user.selectOptions(dialog.getByRole('combobox', { name: w.topic }), 'rule');
  expect(await dialog.findByText(w.updateForDrafts)).toBeTruthy();
  expect((dialog.getByRole('button', { name: w.send }) as HTMLButtonElement).disabled).toBe(true);
  expect(assistant.started).toEqual([]);
  expect(calls.mock.calls.some(([name]) => name === 'rules.draft')).toBe(false);
});

it('explains a refused scheduled opening in the Chat that asked, without offering a review', async () => {
  const user = userEvent.setup({ delay: null });
  const h = await homeServices();
  const page = await h.home.call('device', { device: 'kitchen-ceiling' });
  h.calls.mockImplementation((async (name: string, input: { device?: string }) =>
    name === 'device' && input.device === page.device.id
      ? { ...page, device: { ...page.device, kind: 'valve' } }
      : h.real(name, input)) as never);
  const assistant = await askAndReview(
    user,
    h,
    `${homeBoxPath(h.hub.app.box)}/automations`,
    async (dialog) => {
      await user.selectOptions(dialog.getByRole('combobox', { name: w.topic }), 'rule');
      await dialog.findByRole('option', { name: /Ceiling/ });
      await user.selectOptions(dialog.getByRole('combobox', { name: w.device }), 'kitchen-ceiling');
      await user.selectOptions(await dialog.findByRole('combobox', { name: w.target }), 'kitchen-ceiling.on');
      await user.type(dialog.getByRole('textbox', { name: w.question }), 'Open the valve at 06:00.');
    },
    { homeProposal: { kind: 'rule', name: 'Morning heat', value: true, when: { on: 'time', at: '06:00' } } },
  );
  expect(await screen.findByText(`${w.routine.notIncluded} ${w.routine.missing.open}`)).toBeTruthy();
  expect(assistant.started[0]).toContain('Off (closed only)');
  expect(screen.queryByRole('button', { name: w.review })).toBeNull();
  expect(screen.queryByRole('button', { name: w.save })).toBeNull();
  expect(h.calls.mock.calls.some(([name]) => name === 'rules.draft')).toBe(false);
  expect(h.writes()).toHaveLength(0);
});

it('shows a routine’s every step, what it leaves out and what to know, then saves it switched off', async () => {
  const user = userEvent.setup({ delay: null });
  const h = await homeServices();
  const snapshot = await homeRoutineSnapshot(h.home, HOME_ROUTINE_WHOLE_HOME, 'en');
  const light = snapshot.targets.findIndex((t) => t.kind === 'light' && t.range.kind === 'on');
  // Nobody shares their location with Home yet: the routine saves, and the review says it won't start.
  vi.spyOn(h.home, 'call').mockImplementation((async (name: string, input: unknown) =>
    name === 'presence' ? { sharing: false, people: [] } : h.real(name, input)) as never);
  const { returnHome } = await askAndReview(
    user,
    h,
    `${homeBoxPath(h.hub.app.box)}/automations`,
    async (dialog) => {
      await dialog.findByRole('combobox', { name: w.rooms });
      await user.type(
        dialog.getByRole('textbox', { name: w.question }),
        'When everyone leaves, turn off the lights, switch to Away and arm the alarm.',
      );
    },
    {
      homeRoutine: {
        name: 'Leaving home',
        when: { on: 'presence', who: 'everyone', change: 'leaves' },
        steps: [
          { do: 'set', control: `c${light + 1}`, value: false },
          { do: 'mode', to: 'away' },
        ],
        missing: ['alarm'],
      },
    },
  );
  await user.click(await screen.findByRole('button', { name: w.review }));
  const review = within(await screen.findByRole('dialog'));
  const steps = within(await review.findByRole('region', { name: g.review.steps }));
  expect(steps.getAllByRole('listitem')).toHaveLength(2);
  expect(
    within(review.getByRole('region', { name: w.routine.notIncluded })).getByText(w.routine.missing.alarm),
  ).toBeTruthy();
  expect(
    within(review.getByRole('region', { name: g.review.warnings })).getByText(w.routine.sharing),
  ).toBeTruthy();
  expect(review.getByText(w.routine.when.everyoneLeaves)).toBeTruthy();
  expect(review.getByText(w.routine.savesOff)).toBeTruthy();
  expect(h.writes()).toHaveLength(0);
  await user.click(review.getByRole('button', { name: w.save }));
  expect(await review.findByText(w.saved)).toBeTruthy();
  expect(h.writes()).toEqual([['rules.save', { draft: expect.any(String) }]]);
  const saved = (await h.home.call('rules', {})).rules.find((r) => r.name === 'Leaving home');
  expect(saved?.on).toBe(false);
  await user.click(review.getByRole('button', { name: w.close }));
  await returnHome();
  const row = await screen.findByRole('link', { name: 'Leaving home' });
  expect(row.closest('[data-home-rule]')?.getAttribute('data-home-rule-on')).toBe('false');
  expect(h.writes()).toHaveLength(1);
});

/**
 * The browser's own hub over the person's Whombats as the app has them at first load: the Office enrolled here but away
 * before the app learnt whose it is, and the Studio a member's (its session would answer as an owner's: it is never
 * asked). The passkey list names both, as a rediscovery would.
 */
function enrolledAtFirstLoad(box: string) {
  const office = whombat('dev_office', OFFICE, 'closed');
  const studio = whombat('dev_studio', STUDIO);
  const studioCalls = vi.spyOn(studio.source.session, 'call');
  const hub = createHomeBoxHub({
    identity: { get: async () => ({}) as never },
    open: () => {},
    openWhombat: () => {},
    appVersion: '3.300.0',
    deviceName: () => 'Firefox on a Mac',
    whombatsKnown: () => true,
    whombats: () => [
      { ...office.source, owner: false, connecting: false, peer: OFFICE, enrolled: true },
      { ...studio.source, owner: false, connecting: false, peer: STUDIO, member: true, enrolled: true },
    ],
  });
  passkeyList.current = {
    record: { appliances: [OFFICE, STUDIO, box], credentialId: 'cred', revision: 1 },
    places: [],
    homeBoxes: [box],
  } as unknown as PersonalPasskeyList;
  return { office, studio, studioCalls, sources: hub.assistantSources };
}

it('keeps Ask for a chosen assistant that was away at first load, says so, and asks nobody else', async () => {
  const user = userEvent.setup({ delay: null });
  const { services, hub, choose } = await homeServices();
  const { office, studio, studioCalls, sources } = enrolledAtFirstLoad(hub.app.box);
  hub.assistantSources = sources;
  await choose({ kind: 'chosen', pin: pin('dev_office', OFFICE), rights: ALL });
  renderApp(devicePage(hub.app.box), services);
  await user.click(await screen.findByRole('button', { name: w.ask }));
  const dialog = within(await screen.findByRole('dialog'));
  // Away, not one to connect again: the passkey list naming it changes nothing.
  expect(await dialog.findByText(l.resolved.unreachable.replace('{name}', 'Office'))).toBeTruthy();
  expect(dialog.queryByRole('combobox')).toBeNull();
  expect((dialog.getByRole('button', { name: w.send }) as HTMLButtonElement).disabled).toBe(true);
  expect([office.started, studio.started]).toEqual([[], []]);
  expect(studioCalls).not.toHaveBeenCalled();
});

it('offers no Ask with nothing chosen when the only Whombats here are away or a member’s', async () => {
  const { services, hub, reads } = await homeServices();
  const { studio, studioCalls, sources } = enrolledAtFirstLoad(hub.app.box);
  hub.assistantSources = sources;
  renderApp(devicePage(hub.app.box), services);
  await waitFor(() => expect(reads()).toBeGreaterThan(0));
  await screen.findAllByText(/Ceiling/);
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(screen.queryByRole('button', { name: w.ask })).toBeNull();
  expect(studio.started).toEqual([]);
  expect(studioCalls).not.toHaveBeenCalled();
});
