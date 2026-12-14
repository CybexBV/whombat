/**
 * Threads' titles (docs/decisions/thread-titles.md), end to end: a thread a person starts gets a quiet title turn on
 * the provider's smallest model, told only the thread and served `thread_title` alone; an unclear first message gets
 * one more try after the assistant's reply; a person's own name wins over a late title and an empty one gives it back;
 * Refresh title answers whether the title still fits; a channel's thread is named for everyone. Postgres because every
 * step is a signed commit, a queued turn and a read of the thread lists.
 */
import { topics } from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { issueDispatchToken } from '../auth/agent-tokens';
import { sendMessage } from '../commands/messages';
import { dispatches, events, principals, threadTitles } from '../db/schema/index';
import { createProject } from '../projects/create';
import type { BusFrame } from '../realtime/bus';
import { buildDispatchContext } from '../runtime/context';
import { IDS } from '../seed/test-world';
import { useTestServer } from '../test/harness';
import { mcpClient } from '../test/mcp';
import { addPersonalAgent, type PersonalSetup } from '../test/personal';
import { sessionFor } from '../test/tokens';
import { THREAD_TITLED_EVENT, writeThreadTitle } from './commands';
import { startThreadTitles, threadTitlePass } from './watch';

const t = useTestServer({ seed: true, app: true, listen: true });
const B = '/api/v1/burrows/burrow-hq';
const ready = async () => true;
let mine: PersonalSetup;
let cookie: string;
let accountId: string;
const frames: BusFrame[] = [];

beforeAll(async () => {
  mine = await addPersonalAgent(t.services, t.burrowId, IDS.mara, {
    name: 'Dusty',
    services: null,
    grants: [],
  });
  ({ cookie } = await sessionFor(t.services, IDS.mara));
  const [person] = await t.services.db.select().from(principals).where(eq(principals.id, IDS.mara));
  accountId = person?.accountId ?? '';
  t.services.bus.onFrame((frame) => {
    frames.push(frame);
  });
});

beforeEach(async () => {
  frames.length = 0;
  // Every earlier turn ended: each case sees only its own.
  await t.services.db
    .update(dispatches)
    .set({ state: 'done', finishedAt: new Date() })
    .where(inArray(dispatches.state, ['queued', 'claimed', 'running']));
});

const pass = () => threadTitlePass(t.services, t.burrowId, { ready, catchUp: false });

async function send(authorId: string, text: string, extra: Record<string, unknown> = {}) {
  const res = await t.commit(authorId, sendMessage, { conversationId: mine.dmId, text, ...extra });
  if (res.status !== 'ok') throw new Error(`send: ${res.status}`);
  return res.result.id as string;
}

async function row(rootId: string) {
  const [r] = await t.services.db.select().from(threadTitles).where(eq(threadTitles.rootId, rootId));
  return r;
}

/** The title turn queued for a thread. */
async function titleTurn(rootId: string) {
  const r = await row(rootId);
  const [turn] = await t.services.db
    .select()
    .from(dispatches)
    .where(and(eq(dispatches.id, r?.dispatchId ?? ''), eq(dispatches.trigger, 'thread_title')));
  if (!turn) throw new Error('no title turn');
  return turn;
}

/** What the title turn answers with `thread_title`. */
async function name(dispatchId: string, title: string, unclear?: boolean) {
  const res = await t.commit(mine.agentId, writeThreadTitle, {
    dispatchId,
    title,
    ...(unclear ? { unclear } : {}),
  });
  if (res.status !== 'ok') throw new Error(`name: ${res.status}`);
  return res.result;
}

async function listed(rootId: string) {
  const res = await t.api.inject({ method: 'GET', url: `${B}/chats/threads`, headers: { cookie } });
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as { threads: { rootId: string; title?: { text: string; by: string } }[] }).threads.find(
    (x) => x.rootId === rootId,
  );
}

const rename = (url: string, title: string | null) =>
  t.api.inject({ method: 'PUT', url: `${B}${url}/title`, headers: { cookie }, payload: { title } });

function titledFrame() {
  return frames.filter((f) => f.event.type === 'thread.titled').at(-1);
}

describe('a thread’s title', () => {
  it('is written by a quiet turn on the smallest model that reads only the thread', async () => {
    const root = await send(
      IDS.mara,
      'I am going to call a test service, can you watch its logs while I do?',
    );
    expect(await row(root)).toMatchObject({ state: 'due', turn: 'first', title: null });
    await pass();
    const turn = await titleTurn(root);
    expect(turn).toMatchObject({
      state: 'queued',
      conversationId: mine.dmId,
      onBehalfOfAccountId: accountId,
      runtime: { provider: 'claude', model: 'haiku' },
    });
    // A thread of its own that no message has: nothing of the turn shows in the thread.
    expect(turn.threadRootId).not.toBe(root);
    const context = await buildDispatchContext(t.services, turn);
    expect(context.threadTitle).toMatchObject({
      turn: 'first',
      previous: null,
      lines: [{ who: 'person', text: expect.stringContaining('test service') }],
    });

    const token = await issueDispatchToken(t.services, turn.id);
    const mcp = await mcpClient(t.baseUrl, token.token);
    try {
      expect((await mcp.client.listTools()).tools.map((x) => x.name)).toEqual(['thread_title']);
      expect((await mcp.call('post_message', { conversationId: mine.dmId, text: 'hi' })).isError).toBe(true);
      expect(await mcp.call('thread_title', { title: '“Watch logs during the test call.”' })).toMatchObject({
        isError: false,
        body: { kept: true },
      });
    } finally {
      await mcp.close();
    }
    expect((await listed(root))?.title).toEqual({ text: 'Watch logs during the test call', by: 'auto' });
    expect(titledFrame()).toMatchObject({
      topic: topics.me(IDS.mara),
      event: { rootId: root, title: { text: 'Watch logs during the test call', by: 'auto' } },
    });
    // The signed event carries ids, never the title.
    const [event] = await t.services.db.select().from(events).where(eq(events.type, THREAD_TITLED_EVENT));
    expect(JSON.stringify(event?.payload)).not.toContain('Watch logs');
  });

  it('tries once more after the assistant’s first reply when the first message is unclear', async () => {
    const root = await send(IDS.mara, 'fix this');
    await pass();
    await name((await titleTurn(root)).id, 'Fix request', true);
    expect(await row(root)).toMatchObject({ state: 'after_reply', title: 'Fix request' });

    await send(mine.agentId, 'The NAS backup has failed every night since Tuesday; I’ll look at its log.', {
      threadRootId: root,
    });
    expect(await row(root)).toMatchObject({ state: 'due', turn: 'again' });
    await pass();
    const turn = await titleTurn(root);
    const context = await buildDispatchContext(t.services, turn);
    expect(context.threadTitle?.turn).toBe('again');
    expect(context.threadTitle?.lines.map((l) => l.who)).toEqual(['person', 'assistant']);
    await name(turn.id, 'NAS backup failing every night', true);
    // Only the first turn waits for a reply.
    expect(await row(root)).toMatchObject({ state: 'done', title: 'NAS backup failing every night' });
  });

  it('keeps a person’s own name over a late title, and an empty name gives it back', async () => {
    const root = await send(IDS.mara, 'Can you help me plan the office move in March?');
    await pass();
    const late = await titleTurn(root);

    const named = await rename(`/chats/threads/${root}`, '  Office   move ');
    expect(named.statusCode, named.body).toBe(200);
    expect(named.json().thread.title).toEqual({ text: 'Office move', by: 'person' });
    expect(titledFrame()?.event).toMatchObject({ rootId: root, title: { by: 'person' } });
    expect(await name(late.id, 'Office relocation plan')).toEqual({ kept: false });
    expect((await listed(root))?.title).toEqual({ text: 'Office move', by: 'person' });

    const back = await rename(`/chats/threads/${root}`, null);
    expect(back.statusCode, back.body).toBe(200);
    expect(back.json().thread.title).toBeUndefined();
    expect(await row(root)).toMatchObject({ state: 'due', turn: 'refresh', title: null });
    await pass();
    const turn = await titleTurn(root);
    expect((await buildDispatchContext(t.services, turn)).threadTitle).toMatchObject({
      turn: 'refresh',
      previous: null,
    });
  });

  it('takes the name of a project started in it over a late title, but never over the person’s own name', async () => {
    const root = await send(IDS.mara, 'Make the shop 100× faster, all of it');
    await pass();
    const late = await titleTurn(root);
    const start = (title: string, at: string) =>
      t.commit(mine.agentId, createProject, { title, conversationId: mine.dmId, threadRootId: at });
    expect((await start('Speed up the shop', root)).status).toBe('ok');
    expect((await listed(root))?.title).toEqual({ text: 'Speed up the shop', by: 'auto' });
    expect(titledFrame()?.event).toMatchObject({
      rootId: root,
      title: { text: 'Speed up the shop', by: 'auto' },
    });
    // The title turn that was still at work comes too late: the project's name stays.
    expect(await name(late.id, 'Shop performance')).toEqual({ kept: false });
    expect((await row(root))?.title).toBe('Speed up the shop');

    const mineToo = await send(IDS.mara, 'Can you tidy the invoices page?');
    expect((await rename(`/chats/threads/${mineToo}`, 'Invoices')).statusCode).toBe(200);
    expect((await start('Invoice page tidy-up', mineToo)).status).toBe('ok');
    expect((await listed(mineToo))?.title).toEqual({ text: 'Invoices', by: 'person' });
  });

  it('answers a refresh with whether the title still fits', async () => {
    const root = await send(IDS.mara, 'What does the heat pump use in winter?');
    await pass();
    await name((await titleTurn(root)).id, 'Heat pump winter use');
    const stop = startThreadTitles(t.services, { ready, catchUp: false });
    try {
      const asked = t.api.inject({
        method: 'POST',
        url: `${B}/chats/threads/${root}/title/refresh`,
        headers: { cookie },
      });
      const turn = await vi.waitFor(async () => {
        const r = await row(root);
        if (r?.state !== 'writing') throw new Error('not started yet');
        return titleTurn(root);
      });
      expect((await buildDispatchContext(t.services, turn)).threadTitle?.previous).toBe(
        'Heat pump winter use',
      );
      await name(turn.id, 'Heat pump winter use');
      const res = await asked;
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toMatchObject({
        outcome: 'same',
        thread: { title: { text: 'Heat pump winter use' } },
      });
    } finally {
      stop();
    }
  });

  it('names a channel’s thread for everyone in it, and only through the channel', async () => {
    const made = await t.api.inject({
      method: 'POST',
      url: `${B}/channels`,
      headers: { cookie },
      payload: { name: 'titles' },
    });
    expect(made.statusCode, made.body).toBeLessThan(300);
    const channelId = (made.json() as { channel: { id: string } }).channel.id;
    const res = await t.commit(IDS.mara, sendMessage, {
      conversationId: channelId,
      text: 'Who has the van keys?',
    });
    if (res.status !== 'ok') throw new Error('not posted');
    const root = res.result.id as string;
    expect(await row(root)).toMatchObject({ state: 'due', conversationId: channelId });

    expect((await rename(`/chats/threads/${root}`, 'Van keys')).statusCode).toBe(404);
    const named = await rename(`/channels/${channelId}/threads/${root}`, 'Van keys');
    expect(named.statusCode, named.body).toBe(200);
    expect(named.json().thread.title).toEqual({ text: 'Van keys', by: 'person' });
    expect(titledFrame()).toMatchObject({ topic: topics.conversation(channelId), event: { rootId: root } });
  });
});
