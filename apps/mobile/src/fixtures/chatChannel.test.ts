/**
 * Chat in the one-Whombat demo world (chat-channel.md AP-2460): its writes change it. `conformance.test.ts` checks its answers.
 */
import { type AnyEndpoint, api, type ChatThread, type Message, type RealtimeEvent } from '@whombat/core';
import { at, mara } from '@whombat/fixtures';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { describe, expect, it } from 'vitest';
import { FIXTURE_ORIGIN } from '../data/config';
import { demoClient } from '../demo/session';
import { createClock } from '../lib/time';
import { ASSISTANT_ID, DEFAULT_CHAT_ID, HEAT_PROPOSAL } from './assistant';
import { CHAT_ROOTS, FEATURE_REQUEST_ID, ZFS_APPROVAL } from './chatChannel';
import { createFixtureServer } from './fixture-server';

const burrow = 'burrow-hq';

function setup(o: { tasks?: boolean; signIns?: boolean; watches?: boolean } = {}) {
  const timers: { fn: () => void; ms: number }[] = [];
  const now = createClock(new Date(at('14:05')), Date.now());
  const server = createFixtureServer({
    inner: createFixtureFetch(),
    now,
    setTimer: (fn, ms) => timers.push({ fn, ms }),
    assistant: true,
    chat: true,
    ...o,
  });
  const client = demoClient(server.fetch);
  const events: { topic: string; event: RealtimeEvent }[] = [];
  server.realtime.onEvent((event, frame) => events.push({ topic: frame.topic, event }));
  server.realtime.connect();
  const flush = () => {
    for (const t of timers.splice(0)) t.fn();
  };
  /** The raw answer, parsed with the endpoint's own response schema (strictly: what a newer app would choke on). */
  const raw = async (ep: AnyEndpoint, path: string, init?: RequestInit) => {
    const res = await server.fetch(`${FIXTURE_ORIGIN}/api/v1/burrows/${burrow}${path}`, init);
    const data = (await res.json()) as unknown;
    const parsed = ep.response.safeParse(data);
    if (!parsed.success) throw new Error(`${ep.id}: ${parsed.error.message}`);
    return { status: res.status, data };
  };
  return { client, events, flush, raw, server };
}

const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

describe('Chat in the demo world (AP-2460)', () => {
  it('settles a thread and opens it again, refusing one Neo works on or one that waits (CS-03, CS-05)', async () => {
    const s = setup();
    const put = (rootId: string, settled: boolean) =>
      s.server.fetch(`${FIXTURE_ORIGIN}/api/v1/burrows/${burrow}/chats/threads/${rootId}/settled`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ settled }),
      });
    const done = await s.raw(api.chats.settle, `/chats/threads/${CHAT_ROOTS.backups}/settled`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ settled: true }),
    });
    expect((done.data as { thread: ChatThread }).thread.settled?.how).toBe('person');
    expect(s.events.find((e) => e.event.type === 'chat.settled')).toMatchObject({
      topic: `me:${mara.id}`,
      event: { rootId: CHAT_ROOTS.backups, room: 'chat', settled: { how: 'person' } },
    });
    const busy = await put(CHAT_ROOTS.firmware, true);
    expect(busy.status).toBe(409);
    expect(((await busy.json()) as { error: { message: string } }).error.message).toContain('still working');
    const waits = await put(CHAT_ROOTS.memory, true);
    expect(((await waits.json()) as { error: { message: string } }).error.message).toContain('your answer');
    const back = await put(CHAT_ROOTS.backups, false);
    expect(((await back.json()) as { thread: ChatThread }).thread.settled).toBeNull();
  });

  it('keeps the name Mara gives a thread in its row, takes it away on null and keeps it on Refresh title', async () => {
    const s = setup();
    const path = `/chats/threads/${CHAT_ROOTS.heat}/title`;
    const put = (title: string | null) =>
      s.raw(api.chats.renameThread, path, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title }),
      });
    const listed = async () =>
      (
        (await s.raw(api.chats.threads, '/chats/threads?room=chat&state=open')).data as {
          threads: ChatThread[];
        }
      ).threads.find((t) => t.rootId === CHAT_ROOTS.heat)?.title;
    expect(await listed()).toBeUndefined();
    const named = await put('Heat pump winter plan');
    expect((named.data as { thread: ChatThread }).thread.title).toEqual({
      text: 'Heat pump winter plan',
      by: 'person',
    });
    expect(await listed()).toEqual({ text: 'Heat pump winter plan', by: 'person' });
    expect(s.events.find((e) => e.event.type === 'thread.titled')).toMatchObject({
      topic: `me:${mara.id}`,
      event: { rootId: CHAT_ROOTS.heat, title: { by: 'person' } },
    });
    const again = await s.raw(api.chats.retitleThread, `${path}/refresh`, post({}));
    expect(again.data).toMatchObject({ outcome: 'same', thread: { title: { by: 'person' } } });
    await put(null);
    expect(await listed()).toBeUndefined();
  });

  it('lists what is new, reads a thread and marks it unread again (TU-04, CIB-06)', async () => {
    const s = setup();
    const unread = async () =>
      (
        (await s.raw(api.chats.unread, '/chats/unread?room=chat')).data as {
          threads: { rootId: string; unread: number }[];
        }
      ).threads;
    expect(await unread()).toEqual([
      { rootId: CHAT_ROOTS.memory, unread: 1 },
      { rootId: CHAT_ROOTS.plans, unread: 1 },
      { rootId: CHAT_ROOTS.backups, unread: 1 },
    ]);
    const thread = await s.raw(api.messages.thread, `/messages/${CHAT_ROOTS.plans}/thread`);
    const last = (thread.data as { replies: Message[] }).replies.at(-1)?.id;
    const read = await s.raw(
      api.chats.readThread,
      `/chats/threads/${CHAT_ROOTS.plans}/read`,
      post({ messageId: last }),
    );
    expect(read.data).toMatchObject({ rootId: CHAT_ROOTS.plans, unread: 0, roomUnread: 2 });
    expect(s.events.at(-1)?.event).toMatchObject({ type: 'conversation.unread', unread: 2 });
    const marked = await s.raw(api.chats.markUnread, `/chats/threads/${CHAT_ROOTS.plans}/unread`, post({}));
    expect(marked.data).toMatchObject({ rootId: CHAT_ROOTS.plans, unread: 1, roomUnread: 3 });
    // A thread with nothing from someone else stays as it is.
    const firmware = await s.raw(
      api.chats.markUnread,
      `/chats/threads/${CHAT_ROOTS.firmware}/unread`,
      post({}),
    );
    expect(firmware.data).toMatchObject({ unread: 0 });
  });

  it('starts a thread from the composer: Neo thinks in it, then answers there', async () => {
    const s = setup();
    const sent = await s.raw(
      api.messages.send,
      `/conversations/${DEFAULT_CHAT_ID}/messages`,
      post({ text: 'Is the NAS backed up?', clientId: 'cli_1' }),
    );
    const root = (sent.data as { message: Message }).message;
    expect(root).toMatchObject({ threadRootId: null, clientId: 'cli_1' });
    const typing = s.events.find((e) => e.event.type === 'typing')?.event;
    expect(typing).toMatchObject({ threadRootId: root.id, principalId: ASSISTANT_ID });
    s.flush();
    const created = s.events.filter((e) => e.event.type === 'message.created').map((e) => e.event);
    expect(created.at(-1)).toMatchObject({ message: { threadRootId: root.id, authorId: ASSISTANT_ID } });
    const updated = s.events.filter((e) => e.event.type === 'message.updated').map((e) => e.event);
    expect(updated.at(-1)).toMatchObject({
      type: 'message.updated',
      message: { id: root.id, replyCount: 1 },
    });
    // Neo's answer is new to Mara: her badge says so.
    expect(s.events.at(-1)?.event).toMatchObject({
      type: 'conversation.unread',
      conversationId: DEFAULT_CHAT_ID,
    });
  });

  it('decides the heat pump in its thread and caps the ZFS cache tonight', async () => {
    const s = setup();
    await s.raw(
      api.deviceSkills.decide,
      `/device-skills/${HEAT_PROPOSAL}/decide`,
      post({ actions: { room_setpoint: { tier: 'can' } }, switchOn: true }),
    );
    const updated = s.events.find(
      (e) => e.topic === `conv:${DEFAULT_CHAT_ID}` && e.event.type === 'message.updated',
    );
    expect(updated?.event).toMatchObject({
      message: { threadRootId: CHAT_ROOTS.heat, card: { status: 'on' } },
    });
    const decided = await s.raw(
      api.approvals.decide,
      `/approvals/${ZFS_APPROVAL}/decide`,
      post({ decision: 'approve', executeAt: at('03:00', 1) }),
    );
    expect(decided.data).toMatchObject({ approval: { state: 'approved', executeAt: at('03:00', 1) } });
  });

  it('puts a feature request to Mara on its card and decides it there, once', async () => {
    const s = setup();
    const thread = await s.raw(api.messages.thread, `/messages/${CHAT_ROOTS.feature}/thread`);
    const card = (thread.data as { replies: Message[] }).replies.at(-1)?.card;
    expect(card).toMatchObject({
      kind: 'feature_request',
      requestId: FEATURE_REQUEST_ID,
      request: { state: 'waiting', value: 7, canBuild: true, number: 21 },
    });
    // A question needs words.
    const empty = await s.server.fetch(
      `${FIXTURE_ORIGIN}/api/v1/burrows/${burrow}/trackers/feature-requests/${FEATURE_REQUEST_ID}/decide`,
      post({ choice: 'ask', note: ' ' }),
    );
    expect(empty.status).toBe(422);
    const decided = await s.raw(
      api.tracker.decide,
      `/trackers/feature-requests/${FEATURE_REQUEST_ID}/decide`,
      post({ choice: 'decline', note: 'Not this year.' }),
    );
    expect(decided.data).toMatchObject({
      request: { state: 'decided', choice: 'decline', note: 'Not this year.', decidedById: mara.id },
    });
    const updated = s.events.find(
      (e) => e.topic === `conv:${DEFAULT_CHAT_ID}` && e.event.type === 'message.updated',
    );
    expect(updated?.event).toMatchObject({
      message: { threadRootId: CHAT_ROOTS.feature, card: { request: { state: 'decided' } } },
    });
    // It no longer waits: the thread can settle, and a second answer is refused in plain words.
    const open = await s.raw(api.chats.threads, '/chats/threads?state=open');
    const waiting = (open.data as { threads: ChatThread[] }).threads.filter((t) => t.waiting);
    expect(waiting.map((t) => t.rootId)).not.toContain(CHAT_ROOTS.feature);
    const again = await s.server.fetch(
      `${FIXTURE_ORIGIN}/api/v1/burrows/${burrow}/trackers/feature-requests/${FEATURE_REQUEST_ID}/decide`,
      post({ choice: 'approve' }),
    );
    expect(again.status).toBe(409);
    expect(((await again.json()) as { error: { message: string } }).error.message).toContain('isn’t waiting');
  });
});

describe('what answers in Chat, in the demo world (AP-2732)', () => {
  const put = (body: unknown): RequestInit => ({ ...post(body), method: 'PUT' });

  it('saves a thread’s choice, tells Mara’s devices, and the next reply runs on it', async () => {
    const s = setup();
    const saved = await s.raw(
      api.chats.setThreadRuntime,
      `/chats/threads/${CHAT_ROOTS.firmware}/runtime`,
      put({ runtime: { provider: 'codex', model: 'gpt-6-luna' } }),
    );
    expect(saved.data).toEqual({ thread: { provider: 'codex', model: 'gpt-6-luna' } });
    expect(s.events.at(-1)).toMatchObject({
      topic: `me:${mara.id}`,
      event: { type: 'chat.thread_runtime', rootId: CHAT_ROOTS.firmware },
    });
    // The same as Neo's own: stored as none.
    const back = await s.raw(
      api.chats.setThreadRuntime,
      `/chats/threads/${CHAT_ROOTS.firmware}/runtime`,
      put({ runtime: { provider: 'claude' } }),
    );
    expect(back.data).toEqual({ thread: null });
    // A new question with a choice: Neo's answer says what answered it.
    const sent = await s.raw(
      api.messages.send,
      `/conversations/${DEFAULT_CHAT_ID}/messages`,
      post({ text: 'Quick one', clientId: 'cli_2', runtime: { provider: 'codex', model: 'gpt-6-luna' } }),
    );
    const root = (sent.data as { message: Message }).message;
    s.flush();
    const answer = s.events
      .map((e) => e.event)
      .filter((e): e is Extract<RealtimeEvent, { type: 'message.created' }> => e.type === 'message.created')
      .at(-1);
    expect(answer?.message).toMatchObject({
      threadRootId: root.id,
      ranOn: { provider: 'codex', model: 'gpt-6-luna', fast: true },
    });
  });
});

describe('one-time Find My watches in the demo Chat (findmy-watch.md)', () => {
  const watchOf = (data: unknown) =>
    (data as { replies: Message[] }).replies.flatMap((m) =>
      m.card?.kind === 'findmy_watch' ? [m.card] : [],
    )[0];

  it('has one watching and one that happened, and Cancel ends the first on its message', async () => {
    const s = setup({ watches: true });
    const noor = await s.raw(api.messages.thread, `/messages/${CHAT_ROOTS.watchNoor}/thread`);
    const card = watchOf(noor.data);
    expect(card?.watch?.status).toBe('watching');
    const ruben = await s.raw(api.messages.thread, `/messages/${CHAT_ROOTS.watchRuben}/thread`);
    expect(watchOf(ruben.data)?.watch?.status).toBe('happened');

    const cancelled = await s.raw(
      api.connections.findMyWatchCancel,
      `/find-my/watches/${card?.watchId}/cancel`,
      post({}),
    );
    expect(cancelled.data).toMatchObject({ id: card?.watchId, status: 'cancelled' });
    const updated = s.events
      .map((e) => e.event)
      .find((e): e is Extract<RealtimeEvent, { type: 'message.updated' }> => e.type === 'message.updated');
    expect(updated?.message.card).toMatchObject({ kind: 'findmy_watch', watch: { status: 'cancelled' } });
    const after = await s.raw(api.messages.thread, `/messages/${CHAT_ROOTS.watchNoor}/thread`);
    expect(watchOf(after.data)?.watch?.status).toBe('cancelled');
    // Once ended it answers as it is.
    const again = await s.raw(
      api.connections.findMyWatchCancel,
      `/find-my/watches/${card?.watchId}/cancel`,
      post({}),
    );
    expect(again.data).toMatchObject({ status: 'cancelled' });
  });
});

describe('tonight’s server work in the demo Chat (AP-4306)', () => {
  it('has a task card per job, and the running one ends on its message', async () => {
    const s = setup({ tasks: true });
    const thread = await s.raw(api.messages.thread, `/messages/${CHAT_ROOTS.tasks}/thread`);
    const cards = (thread.data as { replies: Message[] }).replies.flatMap((m) =>
      m.card?.kind === 'task' ? [m.card] : [],
    );
    expect(cards.map((c) => c.state)).toEqual(['ok', 'warning', 'error', 'running']);
    s.flush();
    const ended = s.events
      .map((e) => e.event)
      .filter((e): e is Extract<RealtimeEvent, { type: 'message.updated' }> => e.type === 'message.updated')
      .find((e) => e.message.card?.kind === 'task');
    expect(ended?.message.card).toMatchObject({ kind: 'task', state: 'ok', serverId: 'the-falcon' });
    const after = await s.raw(api.messages.thread, `/messages/${CHAT_ROOTS.tasks}/thread`);
    expect(
      (after.data as { replies: Message[] }).replies.flatMap((m) =>
        m.card?.kind === 'task' ? [m.card.state] : [],
      ),
    ).not.toContain('running');
  });
});
