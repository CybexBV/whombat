import { DEFAULT_PREFERENCES, HomeProposal, type HomeTopic, Message, type ThreadView } from '@whombat/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ApplianceSession } from '../session/types';
import { createFakeHomeApp } from './fake';
import {
  askFromHome,
  dismissHomeOffer,
  HOME_REVIEW_MS,
  homeDestinations,
  homeOffer,
  reviewHomeOffer,
} from './homeQuestion';
import { homeIdentity, homeQuestionText, homeSnapshot, safeHomeQuestion } from './homeSnapshot';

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

async function setup(proposal: HomeProposal = control, word = 'on') {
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
