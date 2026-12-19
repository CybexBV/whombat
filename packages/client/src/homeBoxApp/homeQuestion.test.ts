import {
  DEFAULT_PREFERENCES,
  HomeProposal,
  HomeRoutine,
  type HomeTopic,
  Message,
  type ThreadView,
} from '@whombat/core';
import type { HomeCallInput } from '@whombat/home-api/v2';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApplianceSession } from '../session/types';
import { memoryHomeAgentLinkStore } from './agentLink';
import { createFakeHomeApp } from './fake';
import {
  askFromHome,
  dismissHomeOffer,
  HOME_REVIEW_MS,
  homeDestinations,
  homeOffer,
  homeSuggestion,
  reviewHomeOffer,
} from './homeQuestion';
import {
  HOME_ROUTINE_KINDS,
  HOME_ROUTINE_WHOLE_HOME,
  homeRoutinePlan,
  homeRoutineSnapshot,
} from './homeRoutine';
import {
  type HomeSnapshot,
  type HomeTarget,
  homeIdentity,
  homeQuestionText,
  homeQuestionWords,
  homeSnapshot,
  safeHomeQuestion,
} from './homeSnapshot';

const at = '2026-12-10T12:00:00.000Z';
const owner = 'prn_mara';
const agent = 'prn_dusty';
const room = 'cnv_chat';
const active = () => true;
const control = { kind: 'control', value: false } as const;
const rule: HomeProposal = {
  kind: 'rule',
  name: 'Hall light',
  value: true,
  when: { on: 'time', at: '19:30', days: ['mon', 'tue'] },
};
let seq = 0;

function box() {
  const id = `msg_root${++seq}`;
  const auth = {
    channel: 'app',
    account: { id: 'acc_mara' },
    appliance: { id: 'appliance' },
    endpointId: 'ep_browser',
    authzGeneration: 1,
  };
  const membership = {
    burrowId: 'bur_home',
    burrowSlug: 'home',
    burrowName: 'Home',
    role: 'owner',
    principalId: owner,
  };
  const chat = {
    id: room,
    title: 'Dusty',
    default: true,
    homeAssistantId: agent,
    room: 'chat',
    unread: 0,
    lastAt: null,
  };
  const message = (topic: HomeTopic, text: string) =>
    Message.parse({
      id,
      text,
      conversationId: room,
      authorId: owner,
      createdAt: at,
      editedAt: null,
      mentions: [],
      attachments: [],
      reactions: [],
      threadRootId: null,
      replyCount: 0,
      lastReplyAt: null,
      threadParticipantIds: [],
      clientId: null,
      card: { kind: 'pill', text: 'Whombat Home', tone: 'neutral', homeQuestion: topic },
    });
  const thread: ThreadView = {
    root: message('control', ''),
    conversationId: room,
    replies: [],
    where: 'Chat',
    topic: null,
    more: null,
  };
  const call = vi.fn(
    async (ep: { id: string }, input: { body: { homeQuestion: { topic: HomeTopic }; text: string } }) => {
      switch (ep.id) {
        case 'me.get':
          return {
            status: 200,
            body: {
              account: { id: 'acc_mara', email: 'mara@example.com', name: 'Mara', title: '', createdAt: at },
              preferences: DEFAULT_PREFERENCES,
              memberships: [membership],
            },
          };
        case 'chats.list':
          return { status: 200, body: { chats: [chat] } };
        case 'chats.start': {
          thread.root = message(input.body.homeQuestion.topic, input.body.text);
          return {
            status: 201,
            body: {
              message: thread.root,
              conversation: {
                id: room,
                burrowId: 'bur_home',
                kind: 'dm',
                slug: 'chat',
                title: 'Chat',
                topic: '',
                actions: [],
                prNumber: null,
                repoId: null,
                createdAt: at,
                lastMessageAt: null,
              },
            },
          };
        }
        case 'messages.thread':
          return { status: 200, body: thread };
        default:
          throw new Error(ep.id);
      }
    },
  );
  const session = { state: () => ({ status: 'open', info: auth }), call } as unknown as ApplianceSession;
  const source = { session, owner: true, name: 'My box', device: 'device' };
  return { auth, source, session, thread, call, chat, membership };
}

async function setup(proposal: HomeProposal = control, word = 'on', valve = false) {
  const app = createFakeHomeApp({ health: 'fine' });
  const api = app.session;
  // Give the fake app a direct route and the same current way as its me answer.
  const before = api.state();
  const way = (await api.call('me', {})).ways.find((w) => w.thisOne);
  if (before.state !== 'open' || !way) throw new Error('test app');
  const state: typeof before = { ...before, route: 'own_link', way: way.way };
  vi.spyOn(api, 'state').mockImplementation(() => state);
  const real = api.call.bind(api);
  const calls = vi.spyOn(api, 'call');
  const peer = box();
  const [destination] = await homeDestinations([peer.source]);
  if (!destination) throw new Error('no destination');
  if (valve) {
    const page = await real('device', { device: 'kitchen-ceiling' });
    const read = { ...page, device: { ...page.device, kind: 'valve' as const } };
    calls.mockImplementation((name, input) =>
      name === 'device' ? Promise.resolve(read) : real(name, input),
    );
  }
  const snapshot = await homeSnapshot(api, { device: 'kitchen-ceiling' });
  const target = snapshot.targets.find((t) => t.word === word);
  if (!target) throw new Error('no target');
  const share = {
    connection: app.connection,
    who: homeIdentity(api),
    homeName: 'My house',
    destination,
    topic: proposal.kind,
    question: 'Please switch off.',
    snapshot,
    target,
    extra: false,
    made: Date.now(),
    consent: { local: memoryHomeAgentLinkStore() },
  };
  const root = await askFromHome(share, active);
  const reply = {
    ...peer.thread.root,
    id: 'msg_suggest',
    authorId: agent,
    threadRootId: root,
    card: { kind: 'pill', text: 'Whombat Home', tone: 'neutral', homeProposal: proposal },
  } as Message;
  peer.thread.replies = [reply];
  const offer = () => homeOffer(peer.session, peer.thread);
  const review = async () => {
    const take = offer();
    if (!take) throw new Error('no offer');
    return reviewHomeOffer(take, peer.session, app.connection, active);
  };
  return {
    ...peer,
    offer,
    review,
    reply,
    share,
    app,
    state,
    calls,
    real,
    writes: () => calls.mock.calls.filter(([name]) => name === 'control' || name === 'rules.save'),
  };
}
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('one Home question', () => {
  it('only shares the selected measurements and never a source, a name, free text or presence', async () => {
    const { session } = createFakeHomeApp();
    const page = await session.call('device', { device: 'kitchen-ceiling' });
    page.device.name = 'secret alias';
    page.device.where = '203.0.113.1';
    page.health = { state: 'battery_low', since: at, lastSeen: null, reason: 'secret token', battery: 5 };
    const v = page.values[0];
    if (!v) throw new Error('no values');
    page.values.push(
      { ...v, reading: { kind: 'state', state: 'secret_state' } },
      { ...v, reading: { kind: 'presence', present: true } },
    );
    vi.spyOn(session, 'call').mockResolvedValueOnce(page);
    const snapshot = await homeSnapshot(session, { device: page.device.id });
    const text = homeQuestionText('device', 'Help?', snapshot, true);
    expect(text).toContain('5%');
    expect(text).not.toMatch(/secret|203\.0|presence|kitchen|1\/1\/1|true/i);
    expect(snapshot.info).not.toEqual(snapshot.extra);
    expect(homeQuestionText('control', 'Help?', snapshot, true)).toBeNull();
    expect(homeQuestionText('device', 'password: test', snapshot, false)).toBeNull();
  });
  it('compares only adjacent periods and includes cost only when selected', async () => {
    const { session } = createFakeHomeApp({ now: () => new Date(at) });
    const view = await homeSnapshot(session, { period: 'day', day: '2026-12-09' }, 'nl');
    expect(view.info).toContain('2026-12-08');
    expect(view.info).toContain('2026-12-09');
    expect(view.info).toContain('kWh');
    expect(view.info).not.toContain('€');
    expect(view.extra).toContain('€');
  });
  it('refuses pasted credentials, hosts and executable or malformed proposals', () => {
    for (const text of [
      'https://example.com',
      'password abc',
      'token=secret',
      '192.0.2.1',
      'aa:bb:cc:dd:ee:ff',
      'wachtwoord x',
      'Bearer xyz',
      'me@example.com',
      'sk-123456789',
      '10.100.0.1',
      '01:18:00-23:00:34',
      'error code 123456',
      'error code E41 and pin 5221',
      'KXQ7-MTR4-BH29-VWNA-C3PD-YEFG-8JQT',
      'k2yYEuahsBbseB3Q799Y2YKS',
      'qqqqqqqqqqqqqqqqqqqqqqqqqqq',
    ])
      expect(safeHomeQuestion(text), text).toBe(false);
    for (const text of [
      'Doe het licht om 19:30 aan.',
      'What does error code E41 mean?',
      'It shows error code 12.',
      'Why is it switching on/off from 18:00-23:00?',
      'Het energiemanagementsysteem geeft foutcode E41. Kan het aan/uit?',
    ])
      expect(safeHomeQuestion(text), text).toBe(true);
    for (const bad of [
      { ...control, device: 'other' },
      { ...control, value: 'switch' },
      { ...rule, program: 'eval()' },
      { ...rule, when: { on: 'time', at: '24:00' } },
      { ...rule, when: { on: 'sun', event: 'sunset', offset: 999 } },
    ])
      expect(HomeProposal.safeParse(bad).success).toBe(false);
  });
  it('excludes closed, older, non-owner and non-private destinations', async () => {
    const { source, chat, membership, call } = box();
    expect(
      await homeDestinations([
        { ...source, session: null },
        { ...source, owner: false },
      ]),
    ).toEqual([]);
    expect(call).not.toHaveBeenCalled();
    chat.room = 'feedback';
    expect(await homeDestinations([source])).toEqual([]);
    chat.room = 'chat';
    chat.homeAssistantId = '';
    expect(await homeDestinations([source])).toEqual([]);
    chat.homeAssistantId = agent;
    membership.role = 'member';
    expect(await homeDestinations([source])).toEqual([]);
    const app = createFakeHomeApp();
    const state = app.session.state();
    if (state.state !== 'open') throw new Error('test app');
    vi.spyOn(app.session, 'state')
      .mockReturnValueOnce({ ...state, route: 'whombat' })
      .mockReturnValueOnce({ ...state, route: 'home_network', you: { ...state.you, role: 'member' } });
    expect(() => homeIdentity(app.session)).toThrow();
    expect(() => homeIdentity(app.session)).toThrow();
  });
  it('sends the preview into just one private thread, then operates only once on explicit confirmation', async () => {
    const a = await setup();
    const sent = a.call.mock.calls.find(([ep]) => ep.id === 'chats.start')?.[1].body;
    expect(sent).toEqual({
      text: homeQuestionText('control', a.share.question, a.share.snapshot, false, a.share.target),
      homeQuestion: { topic: 'control', chat: room, assistant: agent },
    });
    expect(JSON.stringify(sent)).not.toMatch(/kitchen|ceiling|hw_|My house|1\/1\/1/i);
    const r = await a.review();
    expect(r.device).toContain('Ceiling');
    expect(a.writes()).toHaveLength(0);
    expect(a.offer()).toBeNull();
    expect(await Promise.all([r.confirm(), r.confirm()])).toEqual(['confirmed', 'changed']);
    expect(a.writes()).toEqual([
      ['control', { device: 'kitchen-ceiling', control: 'on', value: false, request: expect.any(String) }],
    ]);
  });
  it('validates a new rule through the editor, reads the draft, and only saves it off', async () => {
    const a = await setup(rule);
    const r = await a.review();
    expect(r.rule).toBe(rule.name);
    expect(r.says).toBeTruthy();
    expect(a.writes()).toHaveLength(0);
    expect(await r.confirm()).toBe('saved');
    expect(a.writes()).toEqual([['rules.save', { draft: expect.any(String) }]]);
  });
  it('refuses a replacement control, new limits or a draft for another action', async () => {
    for (const change of ['source', 'limits', 'draft']) {
      const a = await setup(
        change === 'draft' ? rule : { kind: 'control', value: 30 },
        change === 'draft' ? 'on' : 'level',
      );
      expect(a.offer()).not.toBeNull();
      a.calls.mockImplementation(async (op, input) => {
        const out = await a.real(op, input);
        if (op === 'device' && 'values' in out && 'device' in out && 'source' in out) {
          if (change === 'source') return { ...out, device: { ...out.device, where: 'another device' } };
          if (change === 'limits')
            return {
              ...out,
              values: out.values.map((v) =>
                v.range?.kind === 'number' ? { ...v, range: { ...v.range, max: 80 } } : v,
              ),
            };
        }
        if (op === 'rules.draft' && 'willBe' in out && 'sets' in out) return { ...out, sets: ['other.on'] };
        return out;
      });
      await expect(a.review()).rejects.toThrow();
      expect(a.writes()).toHaveLength(0);
    }
  });
  it('rejects a forged or superseded reply, a switched account, a wrong Home, a decline and a replay', async () => {
    const a = await setup();
    a.reply.authorId = owner;
    expect(a.offer()).toBeNull();
    a.reply.authorId = agent;
    a.thread.replies.push({ ...a.reply, id: 'msg_later', card: null });
    expect(a.offer()).toBeNull();
    a.thread.replies.pop();
    a.auth.authzGeneration++;
    expect(a.offer()).toBeNull();
    a.auth.authzGeneration--;
    const offer = a.offer();
    if (!offer) throw new Error('no offer');
    await expect(
      reviewHomeOffer(offer, a.session, { ...a.app.connection, box: 'other' }, active),
    ).rejects.toThrow();
    await expect(reviewHomeOffer(offer, a.session, a.app.connection, active)).rejects.toThrow();
    const b = await setup();
    const declined = b.offer();
    if (!declined) throw new Error('no offer');
    dismissHomeOffer(declined);
    expect(b.offer()).toBeNull();
    expect(a.writes()).toHaveLength(0);
  });
  it('refuses invalid limits, stale access, changed values, pause and expired reviews', async () => {
    expect((await setup({ ...control, value: 999 }, 'level')).offer()).toBeNull();
    for (const change of ['role', 'account', 'paused', 'changed', 'later', 'expired']) {
      const a = await setup();
      const r = await a.review();
      if (change === 'role') a.state.you.role = 'member';
      if (change === 'account') a.membership.role = 'member';
      if (change === 'paused') await a.app.session.call('pause.set', { paused: true });
      if (change === 'changed')
        await a.app.session.call('control', {
          device: 'kitchen-ceiling',
          control: 'on',
          value: false,
          request: 'req-manual-1234',
        });
      if (change === 'later') a.reply.editedAt = at;
      if (change === 'expired') vi.spyOn(Date, 'now').mockReturnValueOnce(Date.now() + HOME_REVIEW_MS);
      a.calls.mockClear();
      expect(await r.confirm(), change).toBe('changed');
      expect(a.writes()).toHaveLength(0);
    }
  });
  it('does not retry after an uncertain result', async () => {
    const a = await setup();
    const r = await a.review();
    a.calls.mockImplementation(async (op, input) => {
      if (op === 'control') throw new Error('answer lost');
      return a.real(op, input);
    });
    expect(await r.confirm()).toBe('uncertain');
    expect(await r.confirm()).toBe('changed');
    expect(a.writes()).toHaveLength(1);
  });
});

describe('a routine from a sentence', () => {
  const sentence =
    'When everyone leaves the house, turn off the lights, lower the heating and activate the alarm.';
  const words = homeQuestionWords('en');
  const refs = (s: HomeSnapshot, pick: (t: HomeTarget) => boolean) =>
    s.targets.flatMap((t, i) => (pick(t) ? [`c${i + 1}`] : []));
  const leaving = (s: HomeSnapshot) => ({
    homeRoutine: {
      name: 'Leaving home',
      when: { on: 'presence', who: 'everyone', change: 'leaves' },
      steps: [
        ...refs(s, (t) => t.kind === 'light' && t.range.kind === 'on').map((control) => ({
          do: 'set',
          control,
          value: false,
        })),
        ...refs(s, (t) => t.kind === 'climate').map((control) => ({ do: 'set', control, value: 17 })),
        { do: 'mode', to: 'away' },
      ],
      missing: ['alarm'],
    },
  });
  async function routine(
    answer: (s: HomeSnapshot) => Record<string, unknown> = leaving,
    channel?: 'valve' | 'blind',
  ) {
    const app = createFakeHomeApp({ health: 'fine' });
    const api = app.session;
    const before = api.state();
    const way = (await api.call('me', {})).ways.find((w) => w.thisOne);
    if (before.state !== 'open' || !way) throw new Error('test app');
    const state: typeof before = { ...before, route: 'own_link', way: way.way };
    vi.spyOn(api, 'state').mockImplementation(() => state);
    const real = api.call.bind(api);
    const calls = vi.spyOn(api, 'call');
    const peer = box();
    const [destination] = await homeDestinations([peer.source]);
    if (!destination) throw new Error('no destination');
    if (channel === 'blind') {
      const page = await real('device', { device: 'kitchen-blind' });
      calls.mockImplementation(async (op, input) =>
        op === 'device' && 'device' in input && input.device === page.device.id
          ? { ...page, assistantRule: true }
          : real(op, input),
      );
    }
    if (channel === 'valve') {
      const page = await real('device', { device: 'living-thermostat' });
      const temperature = page.values.find((v) => v.writable);
      if (!temperature) throw new Error('test thermostat');
      const channels = ['closed', 'position'].map((word) => ({
        ...temperature,
        id: `${page.device.id}.${word}`,
        range: { kind: 'number' as const, min: 0, max: 100, step: 1, unit: '%' },
        reading: { kind: 'number' as const, value: 30, unit: '%' },
      }));
      calls.mockImplementation(async (op, input) =>
        op === 'device' && 'device' in input && input.device === page.device.id
          ? { ...page, values: [...page.values, ...channels] }
          : real(op, input),
      );
    }
    const snapshot = await homeRoutineSnapshot(api, HOME_ROUTINE_WHOLE_HOME);
    const share = {
      connection: app.connection,
      who: homeIdentity(api),
      homeName: 'My house',
      destination,
      topic: 'rule' as const,
      question: sentence,
      snapshot,
      extra: false,
      made: Date.now(),
      consent: { local: memoryHomeAgentLinkStore() },
    };
    const root = await askFromHome(share, active);
    const reply = {
      ...peer.thread.root,
      id: 'msg_suggest',
      authorId: agent,
      threadRootId: root,
      card: { kind: 'pill', text: 'Whombat Home', tone: 'neutral', ...answer(snapshot) },
    } as Message;
    peer.thread.replies = [reply];
    const offer = () => homeOffer(peer.session, peer.thread);
    const review = async () => {
      const take = offer();
      if (!take) throw new Error('no offer');
      return reviewHomeOffer(take, peer.session, app.connection, active);
    };
    const writes = () =>
      calls.mock.calls.filter(([name]) =>
        ['control', 'rules.save', 'mode.set', 'targets.choose'].includes(name),
      );
    return { ...peer, app, api, state, calls, real, snapshot, reply, offer, review, writes };
  }

  it('lists controls by kind and limits only, then saves the reviewed routine off and names what it leaves out', async () => {
    const a = await routine();
    expect(a.snapshot.targets.every((t) => HOME_ROUTINE_KINDS.includes(t.kind))).toBe(true);
    expect(a.snapshot.info).toContain('c1 · ');
    expect(a.snapshot.extra).toContain('Kitchen');
    const sent = a.call.mock.calls.find(([ep]) => ep.id === 'chats.start')?.[1].body;
    expect(sent?.text).toBe(homeQuestionText('rule', sentence, a.snapshot, false));
    expect(sent?.homeQuestion.topic).toBe('rule');
    expect(sent?.text).not.toMatch(
      /kitchen|ceiling|island|living|bedroom|study|garage|car-charger|fridge|1\/1\/1/i,
    );
    const r = await a.review();
    expect(a.writes()).toHaveLength(0);
    expect(r.device).toBe(words.routine.when.everyoneLeaves);
    expect(r.routine?.steps).toHaveLength(10);
    expect(r.now).toContain('Ceiling');
    expect(r.now).toContain(words.routine.missing.alarm);
    expect(r.routine?.missing).toEqual([words.routine.missing.alarm]);
    expect(r.says).toBeTruthy();
    expect(r.rule).toBe('Leaving home');
    const draft = a.calls.mock.calls.find(
      ([name]) => name === 'rules.draft',
    )?.[1] as HomeCallInput<'rules.draft'>;
    expect(draft.body).toMatchObject({
      when: [{ on: 'presence', who: 'everyone', change: 'leaves' }],
      do: expect.arrayContaining([
        { do: 'set', device: 'kitchen-ceiling', control: 'on', value: false },
        { do: 'set', device: 'living-thermostat', control: 'set-to', value: 17 },
        { do: 'mode', to: 'away' },
      ]),
    });
    expect(await Promise.all([r.confirm(), r.confirm()])).toEqual(['saved', 'changed']);
    expect(a.writes()).toEqual([['rules.save', { draft: expect.any(String) }]]);
    const saved = (await a.real('rules', {})).rules.find((rule) => rule.name === 'Leaving home');
    expect(saved?.on).toBe(false);
    expect(a.offer()).toBeNull();
  });

  it('keeps a routine to listed controls within their limits and never opens anything', async () => {
    const base = { name: 'Away', when: { on: 'time', at: '08:00' } };
    for (const bad of [
      { ...base, steps: [] },
      { ...base, steps: [{ do: 'set', control: 'c33', value: false }] },
      {
        ...base,
        steps: [
          { do: 'set', control: 'c1', value: false },
          { do: 'set', control: 'c1', value: true },
        ],
      },
      {
        ...base,
        steps: [
          { do: 'mode', to: 'away' },
          { do: 'mode', to: 'night' },
        ],
      },
      { ...base, steps: [{ do: 'set', control: 'c1', value: false }], program: 'eval()' },
      { ...base, steps: [{ do: 'disarm' }] },
      { ...base, steps: [{ do: 'mode', to: 'away' }], missing: ['alarm', 'alarm'] },
      {
        ...base,
        when: { on: 'presence', who: 'prn_mara', change: 'leaves' },
        steps: [{ do: 'mode', to: 'away' }],
      },
    ])
      expect(HomeRoutine.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    const a = await routine();
    const light = a.snapshot.targets.find((t) => t.range.kind === 'on');
    const heat = a.snapshot.targets.find((t) => t.kind === 'climate');
    if (!light || !heat) throw new Error('no targets');
    const listed = [light, heat, { ...light, range: { kind: 'open' as const } }];
    const plan = (steps: HomeRoutine['steps']) =>
      homeRoutinePlan(HomeRoutine.parse({ ...base, steps }), listed);
    expect(plan([{ do: 'set', control: 'c4', value: false }])).toBeNull();
    expect(plan([{ do: 'set', control: 'c2', value: 99 }])).toBeNull();
    expect(plan([{ do: 'set', control: 'c1', value: 3 }])).toBeNull();
    expect(plan([{ do: 'set', control: 'c3', value: true }])).toBeNull();
    expect(
      plan([
        { do: 'set', control: 'c3', value: true },
        { do: 'set', control: 'c1', value: false },
      ]),
    ).toMatchObject({ steps: [{ do: 'set', target: light, value: false }], missing: ['open'] });
    expect(plan([{ do: 'set', control: 'c3', value: false }])?.missing).toEqual([]);
    // Only the routine's own form answers a routine question, and only that question's.
    a.reply.card = { ...a.reply.card, homeProposal: rule } as Message['card'];
    expect(a.offer()).toBeNull();
    const b = await routine((s) => ({
      homeRoutine: { ...leaving(s).homeRoutine, steps: [{ do: 'set', control: 'c32', value: false }] },
    }));
    expect(b.offer()).toBeNull();
    const c = await setup();
    c.reply.card = {
      ...c.reply.card,
      homeProposal: undefined,
      ...leaving(c.share.snapshot),
    } as Message['card'];
    expect(c.offer()).toBeNull();
    expect([...a.writes(), ...b.writes(), ...c.writes()]).toHaveLength(0);
  });

  it('refuses opening a valve through the single scheduled action as well', async () => {
    const a = await setup(rule, 'on', true);
    expect(a.share.target.kind).toBe('valve');
    expect(a.thread.root.text).toContain('Allowed · Off (closed only)');
    expect(a.thread.root.text).not.toContain('On / Off');
    expect(a.offer()).toBeNull();
    expect(homeSuggestion(a.session, a.thread)).toBe('opening');
    a.reply.editedAt = at;
    expect(homeSuggestion(a.session, a.thread)).toBeNull();
    expect(a.writes()).toHaveLength(0);
    expect(a.calls.mock.calls.some(([name]) => name === 'rules.draft')).toBe(false);

    const close = await setup({ ...rule, value: false }, 'on', true);
    expect((await close.review()).now).toContain('Allowed · Off (closed only)');
    const manual = await setup({ kind: 'control', value: true }, 'on', true);
    expect(manual.thread.root.text).toContain('Allowed · On / Off');
    expect(manual.offer()?.proposal).toEqual({ kind: 'control', value: true });
  });

  it('leaves ambiguous channels out of a routine and explains a reply with only a valve opening', async () => {
    const a = await routine(
      (s) => ({
        homeRoutine: {
          name: 'Morning heat',
          when: { on: 'time', at: '06:00' },
          steps: [
            {
              do: 'set',
              control: refs(s, (t) => t.kind === 'climate' && t.word === 'position')[0],
              value: 60,
            },
          ],
        },
      }),
      'valve',
    );
    expect(a.snapshot.targets.some((t) => t.kind === 'climate' && t.word === 'closed')).toBe(false);
    expect(a.snapshot.info).toContain('0 % (closed only)');
    expect(a.snapshot.extra).toContain('0 % (closed only)');
    expect(a.offer()).toBeNull();
    expect(homeSuggestion(a.session, a.thread)).toBe('opening');
    expect(a.writes()).toHaveLength(0);
  });

  it('refuses a previously checked blind if Home withdraws its check at review or confirmation', async () => {
    for (const before of ['review', 'confirm']) {
      const a = await routine(
        (s) => ({
          homeRoutine: {
            name: 'Morning light',
            when: { on: 'time', at: '08:00' },
            steps: [{ do: 'set', control: refs(s, (t) => t.id === 'kitchen-blind.position')[0], value: 0 }],
          },
        }),
        'blind',
      );
      expect(a.offer()).not.toBeNull();
      const review = before === 'confirm' ? await a.review() : null;
      a.calls.mockImplementation(a.real);
      if (review) expect(await review.confirm()).toBe('changed');
      else await expect(a.review()).rejects.toThrow();
      expect(a.writes()).toHaveLength(0);
    }
  });

  it('never treats an unverified cover as a blind in a single scheduled action or a routine', async () => {
    const { session } = createFakeHomeApp({ health: 'fine' });
    const read = session.call.bind(session);
    const page = await read('device', { device: 'kitchen-blind' });
    let checked = false;
    vi.spyOn(session, 'call').mockImplementation(async (op, input) =>
      op === 'device' && 'device' in input && input.device === page.device.id
        ? checked
          ? { ...page, assistantRule: true }
          : page
        : read(op, input),
    );
    const one = () => homeSnapshot(session, { device: page.device.id });
    const list = () => homeRoutineSnapshot(session, HOME_ROUTINE_WHOLE_HOME);
    const unverified = await one();
    const target = unverified.targets.find((t) => t.word === 'position');
    if (!target) throw new Error('test cover');
    expect(homeQuestionText('rule', 'Open it.', unverified, false, target)).toBeNull();
    expect(homeQuestionText('control', 'Open it.', unverified, false, target)).toBeTruthy();
    expect((await list()).targets.some((t) => t.id === target.id)).toBe(false);
    checked = true;
    const verified = await one();
    const safe = verified.targets.find((t) => t.id === target.id);
    expect(homeQuestionText('rule', 'Open it.', verified, false, safe)).toBeTruthy();
    expect((await list()).targets.some((t) => t.id === target.id)).toBe(true);
    expect(safe?.binding).not.toEqual(target.binding);
    expect(safe?.signature).not.toEqual(target.signature);
  });

  it('only closes valves, including percentage controls on heating devices', async () => {
    const { snapshot } = await routine();
    const [light] = snapshot.targets;
    if (!light) throw new Error('no target');
    const percent = { kind: 'number', min: 0, max: 100, step: 1, unit: '%' } as const;
    const plan = (target: HomeTarget, value: number | boolean) =>
      homeRoutinePlan(
        HomeRoutine.parse({
          name: 'Away',
          when: { on: 'time', at: '08:00' },
          steps: [
            { do: 'set', control: 'c1', value },
            { do: 'mode', to: 'away' },
          ],
        }),
        [target],
      );
    const blocked = { steps: [{ do: 'mode', to: 'away' }], missing: ['open'] };
    const preview = (target: HomeTarget, locale = 'en') =>
      homeQuestionText(
        'rule',
        'Close it.',
        { ...snapshot, routine: false, targets: [target] },
        false,
        target,
        locale,
      );
    // A KNX light or a relay can share the garage door's address.
    for (const kind of ['light', 'power'] as const) {
      const relay = { ...light, kind, assistantRule: false };
      expect(preview(relay)).toBeNull();
      if (kind === 'light') expect(plan(relay, true)).toEqual(blocked);
      expect(preview({ ...relay, assistantRule: true })).toBeTruthy();
    }
    for (const kind of ['valve', 'climate'] as const) {
      for (const word of ['closed', 'closed-2']) {
        const unknown = { ...light, kind, word, range: percent };
        for (const value of [0, 1, 50, 100]) expect(plan(unknown, value)).toEqual(blocked);
        expect(preview(unknown)).toBeNull();
      }
    }
    const position = { ...light, kind: 'valve' as const, word: 'position', range: percent };
    expect(preview(position)).toContain('0 % (closed only)');
    expect(preview(position, 'nl')).toContain('0 % (alleen dicht)');
    expect(preview({ ...position, range: { ...percent, min: 1 } })).toBeNull();
    for (const [kind, word] of [
      ['valve', 'position'],
      ['climate', 'position'],
      ['climate', 'valve-2'],
      ['climate', 'heating'],
    ] as const) {
      const valve = { ...light, kind, word, range: percent };
      for (const value of [1, 50, 100]) expect(plan(valve, value)).toEqual(blocked);
      expect(plan(valve, 0)?.steps[0]).toMatchObject({ do: 'set', value: 0 });
    }
    const switched = { ...light, kind: 'valve' as const, range: { kind: 'on' as const } };
    expect(plan(switched, true)).toEqual(blocked);
    expect(plan(switched, false)?.steps[0]).toMatchObject({ do: 'set', value: false });
    for (const word of ['position', 'closed', 'position-2']) {
      const cover: HomeTarget = { ...light, kind: 'blind', word, range: percent, assistantRule: false };
      for (const value of [0, 50, 100]) {
        expect(plan(cover, value)).toEqual(blocked);
        expect(plan({ ...cover, assistantRule: true }, value)?.missing).toEqual([]);
      }
    }
    for (const word of ['heating-setpoint', 'heating-target', 'set-to']) {
      const thermostat: HomeTarget = { ...light, kind: 'climate', word, range: { ...percent, unit: '°C' } };
      expect(plan(thermostat, 17)?.missing).toEqual([]);
    }
  });

  it('follows the same controls, not their readings, and refuses a replaced control, an edit or a replay', async () => {
    const a = await routine();
    // Someone switches a light while the person reads the suggestion: still the same routine.
    await a.real('control', {
      device: 'kitchen-ceiling',
      control: 'on',
      value: false,
      request: 'req-manual-1234',
    });
    const r = await a.review();
    expect(r.routine?.steps.length).toBe(10);
    expect(a.offer()).toBeNull();
    for (const change of ['limits', 'edited', 'paused']) {
      const b = await routine();
      if (change === 'edited') b.reply.editedAt = at;
      if (change === 'paused') await b.real('pause.set', { paused: true });
      if (change === 'limits')
        b.calls.mockImplementation(async (op, input) => {
          const out = await b.real(op, input);
          if (op === 'device' && 'values' in out && 'device' in out && out.device.id === 'living-thermostat')
            return {
              ...out,
              values: out.values.map((v) =>
                v.range?.kind === 'number' ? { ...v, range: { ...v.range, max: 25 } } : v,
              ),
            };
          return out;
        });
      if (change === 'edited') expect(b.offer(), change).toBeNull();
      else await expect(b.review(), change).rejects.toThrow();
      expect(b.writes()).toHaveLength(0);
    }
  });

  it('says when nobody shares their location, and still saves only off', async () => {
    const a = await routine();
    a.calls.mockImplementation(async (op, input) =>
      op === 'presence' ? { sharing: false, people: [] } : a.real(op, input),
    );
    const r = await a.review();
    expect(r.routine?.warnings).toEqual([words.routine.sharing]);
    expect(r.now).toContain(words.routine.sharing);
    expect(await r.confirm()).toBe('saved');
  });
});
