import type { FakeHandler } from '@whombat/client/fake';
import { dusty, mara } from '@whombat/fixtures';
import { afterEach, describe, expect, it } from 'vitest';
import { createFakeHomeAsk } from './homeAsk';

afterEach(() => localStorage.clear());

const CHAT = 'cnv_chat';
const context = { accountId: 'acc_mara', requestId: 'req_1', endpointId: 'end_1', channel: 'app' as const };
const params = { burrow: 'burrow-hq' };

/** The world underneath: Mara's one membership without a role, her Chat, and every other call answered plainly. */
const world: FakeHandler = async (op) => {
  if (op === 'me.get')
    return { status: 200, body: { memberships: [{ principalId: mara.id, burrowSlug: params.burrow }] } };
  if (op === 'chats.list')
    return { status: 200, body: { chats: [{ id: CHAT, default: true, room: 'chat', archivedAt: null }] } };
  if (op === 'conversations.get') return { status: 200, body: { conversation: { id: CHAT, kind: 'dm' } } };
  return { status: 200, body: { op } };
};

const question = (over: Record<string, unknown> = {}) => ({
  params,
  body: {
    text: 'Why did my energy use change?',
    homeQuestion: { topic: 'energy', chat: CHAT, assistant: dusty.id },
    ...over,
  },
});

describe('the fake private Chat for questions from Whombat Home', () => {
  it('leaves the world as it was until a journey turns it on', async () => {
    const handle = createFakeHomeAsk().wrap('dev_1', world);
    expect((await handle('chats.start', question(), context)).body).toEqual({ op: 'chats.start' });
    expect((await handle('chats.list', { params }, context)).body).not.toMatchObject({
      chats: [{ homeAssistantId: dusty.id }],
    });
  });

  it('names the owner and the Chat’s assistant, and refuses another Chat, assistant or kind of thread', async () => {
    const ask = createFakeHomeAsk();
    ask.controls.on();
    const handle = ask.wrap('dev_1', world);
    expect((await handle('me.get', {}, context)).body).toMatchObject({ memberships: [{ role: 'owner' }] });
    expect((await handle('chats.list', { params }, context)).body).toMatchObject({
      chats: [{ id: CHAT, homeAssistantId: dusty.id }],
    });
    for (const wrong of [
      { homeQuestion: { topic: 'energy', chat: 'cnv_other', assistant: dusty.id } },
      { homeQuestion: { topic: 'energy', chat: CHAT, assistant: mara.id } },
      { subject: { kind: 'device', id: 'x' } },
      { reuseThread: true },
      { runtime: { provider: 'claude' } },
    ])
      expect((await handle('chats.start', question(wrong), context)).status).toBe(403);
    expect(ask.controls.threads()).toEqual([]);
  });

  it('marks the question, answers it, suggests only for a value, and keeps the thread over a reload', async () => {
    const ask = createFakeHomeAsk();
    ask.controls.on();
    ask.controls.propose({ kind: 'control', value: false });
    const handle = ask.wrap('dev_1', world);
    const energy = await handle('chats.start', question(), context);
    expect(energy.status).toBe(201);
    const root = (energy.body as { message: { id: string; card: unknown; authorId: string } }).message;
    expect(root.authorId).toBe(mara.id);
    expect(root.card).toMatchObject({ kind: 'pill', homeQuestion: 'energy' });
    const control = await handle(
      'chats.start',
      question({ homeQuestion: { topic: 'control', chat: CHAT, assistant: dusty.id } }),
      context,
    );
    expect(control.status).toBe(201);
    expect(ask.controls.threads().map((t) => [t.topic, t.proposal])).toEqual([
      ['energy', null],
      ['control', { kind: 'control', value: false }],
    ]);

    const reloaded = createFakeHomeAsk();
    const thread = await reloaded.wrap('dev_1', world)(
      'messages.thread',
      { params: { messageId: root.id } },
      context,
    );
    expect(thread.body).toMatchObject({
      root: { id: root.id, replyCount: 1 },
      replies: [{ authorId: dusty.id, threadRootId: root.id }],
    });
    // Another Whombat's thread of the same id isn't this one's.
    expect(
      (await reloaded.wrap('dev_2', world)('messages.thread', { params: { messageId: root.id } }, context))
        .body,
    ).toEqual({ op: 'messages.thread' });
    reloaded.reset();
    expect(createFakeHomeAsk().controls.threads()).toEqual([]);
  });
});

describe('the fake connector replies', () => {
  const request = {
    intent: 'start',
    family: 'Philips Hue',
    evidence: 'family',
    requires: ['bridge'],
    matches: 2,
    allowed: true,
  };
  const askAbout = (connector: unknown) =>
    question({ homeQuestion: { topic: 'device', chat: CHAT, assistant: dusty.id, connector } });

  it('advertises connector support and keeps the reviewed facts and matching proposal on separate messages', async () => {
    const ask = createFakeHomeAsk();
    ask.controls.on();
    const handle = ask.wrap('dev_1', world);
    expect((await handle('chats.list', { params }, context)).body).toMatchObject({
      chats: [{ homeConnectors: true }],
    });
    const answer = await handle('chats.start', askAbout(request), context);
    expect(answer.status).toBe(201);
    const [sent] = ask.controls.threads();
    expect(sent).toMatchObject({ request, connector: { intent: 'start' } });
    const view = await handle('messages.thread', { params: { messageId: sent?.root } }, context);
    expect(view.body).toMatchObject({
      root: { card: { homeQuestion: 'device', homeConnectorRequest: request } },
      replies: [{ card: { text: 'Whombat Home', tone: 'neutral', homeConnector: { intent: 'start' } } }],
    });
    await handle('chats.start', askAbout({ ...request, evidence: 'unverified' }), context);
    expect(ask.controls.threads().at(-1)?.connector).toBeNull();
    expect((await handle('chats.start', askAbout({ ...request, address: 'private' }), context)).status).toBe(
      400,
    );
  });

  it('answers an ordinary message only in the default private Chat, with no Home grant or numbered choices', async () => {
    const ask = createFakeHomeAsk();
    ask.controls.on();
    const handle = ask.wrap('dev_1', world);
    const send = (conversationId: string) =>
      handle(
        'messages.send',
        {
          params: { ...params, conversationId },
          body: { text: 'Help me connect Hue downstairs.', clientId: 'send-1' },
        },
        context,
      );
    ask.controls.suggestConnector({ intent: 'place', suggestions: [{ device: 1, room: 1 }] });
    expect((await send(CHAT)).body).toEqual({ op: 'messages.send' });
    expect(() => ask.controls.suggestConnector({ intent: 'start', query: 'PIN 1234' })).toThrow();
    const connector = { intent: 'start', query: 'Hue' } as const;
    ask.controls.suggestConnector(connector);
    expect((await send('cnv_shared')).body).toEqual({ op: 'messages.send' });
    expect((await send(CHAT)).body).toMatchObject({ message: { card: null, clientId: 'send-1' } });
    expect(ask.controls.threads()).toMatchObject([{ topic: null, request: null, connector }]);
    expect((await send(CHAT)).body).toEqual({ op: 'messages.send' });
  });
});
