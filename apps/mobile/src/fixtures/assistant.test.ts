/**
 * The one-Whombat demo world (one-whombat-mobile.md AP-1377): its writes change it. `conformance.test.ts` checks its answers.
 */
import {
  AGENT_NAME_FORM_TEXT,
  AGENT_NAME_RESERVED_TEXT,
  type AnyEndpoint,
  api,
  type RealtimeEvent,
} from '@whombat/core';
import { at, BURROW_ID } from '@whombat/fixtures';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { beforeEach, describe, expect, it } from 'vitest';
import { FIXTURE_ORIGIN } from '../data/config';
import { demoClient } from '../demo/session';
import { createClock } from '../lib/time';
import { ASSISTANT_ID, DEFAULT_CHAT_ID, PVE_CHAT_ID } from './assistant';
import { createFixtureServer } from './fixture-server';

const burrow = 'burrow-hq';

function setup() {
  const timers: { fn: () => void; ms: number }[] = [];
  const now = createClock(new Date(at('14:05')), Date.now());
  const server = createFixtureServer({
    inner: createFixtureFetch(),
    now,
    setTimer: (fn, ms) => timers.push({ fn, ms }),
    assistant: true,
    // The task chats of before Chat (chatChannel.test.ts has Chat's world).
    chat: false,
  });
  const client = demoClient(server.fetch);
  const events: { topic: string; event: RealtimeEvent }[] = [];
  server.realtime.onEvent((event, frame) => events.push({ topic: frame.topic, event }));
  server.realtime.connect();
  const flush = () => {
    for (const t of timers.splice(0)) t.fn();
  };
  return { server, client, timers, events, flush };
}

/** The raw answer, parsed with the endpoint's own response schema (strictly: what a newer app would choke on). */
async function raw(
  s: ReturnType<typeof setup>,
  ep: AnyEndpoint,
  path: string,
  init?: RequestInit,
): Promise<{ status: number; data: unknown }> {
  const res = await s.server.fetch(`${FIXTURE_ORIGIN}/api/v1/burrows/${burrow}${path}`, init);
  const data = (await res.json()) as unknown;
  const parsed = ep.response.safeParse(data);
  if (!parsed.success) throw new Error(`${ep.id}: ${parsed.error.message}`);
  return { status: res.status, data };
}

const post = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

describe('the one-Whombat demo world', () => {
  let s: ReturnType<typeof setup>;
  beforeEach(() => {
    s = setup();
  });

  it('has Done recently with Undo and Review, a pinned panel, and Undo that takes a change back (AP-2266)', async () => {
    const home = await s.client.request(api.home.overview, { params: { burrow } });
    if (home.status !== 'ok') throw new Error(home.status);
    expect(home.data.widgets.map((w) => w.title)).toEqual(['Power use']);
    const [first] = home.data.doneRecently;
    expect(first).toMatchObject({ id: 'chg_home-nest-memory', undo: { state: 'available' } });
    expect(first?.link).toBe(`/chats/${PVE_CHAT_ID}`);
    const undone = await raw(s, api.changes.undo, `/changes/${first?.id}/undo`, post({}));
    expect(undone.data).toMatchObject({ state: 'undone', change: { undo: { state: 'undone' } } });
    expect(s.events.map((e) => e.event.type)).toContain('home.changed');
    const all = await s.client.request(api.changes.list, { params: { burrow }, query: { limit: 2 } });
    if (all.status !== 'ok') throw new Error(all.status);
    expect(all.data.changes).toHaveLength(2);
    expect(all.data.changes[0]?.undo.state).toBe('undone');
    expect(all.data.before).toBe(all.data.changes[1]?.id);
    // A change Neo reported: Undo asks Neo to put it back, and a second press soon after is refused (HR-03).
    const reported = home.data.doneRecently[1];
    const asked = await raw(s, api.changes.undo, `/changes/${reported?.id}/undo`, post({}));
    expect(asked.data).toMatchObject({ state: 'requested', conversationId: DEFAULT_CHAT_ID });
    const again = await s.server.fetch(
      `${FIXTURE_ORIGIN}/api/v1/burrows/${burrow}/changes/${reported?.id}/undo`,
      post({}),
    );
    expect(again.status).toBe(409);
  });

  it('renames Neo with the server’s checks, gives it another face and look, and its chat follows (AP-1551)', async () => {
    await s.client.request(api.conversations.bootstrap, { params: { burrow } });
    const patch = (body: unknown): RequestInit => ({ ...post(body), method: 'PATCH' });
    const refusal = async (body: unknown) => {
      const res = await s.server.fetch(`${FIXTURE_ORIGIN}/api/v1/burrows/${burrow}/agent`, patch(body));
      expect(res.status).toBe(422);
      return ((await res.json()) as { error: { fields: { name: string[] } } }).error.fields.name[0];
    };
    expect(await refusal({ name: 'Whombat' })).toBe(AGENT_NAME_RESERVED_TEXT);
    expect(await refusal({ name: 'rex the dog' })).toBe(AGENT_NAME_FORM_TEXT);
    // No other agent holds a name (OA-08): a person's first name is fine.
    const renamed = await raw(s, api.agent.update, '/agent', patch({ name: 'Joris' }));
    expect((renamed.data as { agent: { name: string; face: string } }).agent).toMatchObject({
      name: 'Joris',
      face: 'neo',
    });
    const faced = await raw(s, api.agent.update, '/agent', patch({ name: 'Banjo' }));
    expect((faced.data as { agent: { name: string } }).agent.name).toBe('Banjo');
    const looked = await raw(s, api.agent.update, '/agent', patch({ face: 'skipper' }));
    expect((looked.data as { agent: { name: string; face: string } }).agent).toMatchObject({
      name: 'Banjo',
      face: 'skipper',
    });
    // A look changes only the look; one the server doesn't know changes nothing.
    const friend = await raw(s, api.agent.update, '/agent', patch({ look: 'clover' }));
    expect((friend.data as { agent: { look: string; face: string } }).agent).toMatchObject({
      look: 'clover',
      face: 'skipper',
    });
    await s.server.fetch(`${FIXTURE_ORIGIN}/api/v1/burrows/${burrow}/agent`, patch({ look: 'gizmo' }));
    expect(s.events.map((e) => [e.topic, e.event.type])).toContainEqual([
      `burrow:${BURROW_ID}`,
      'agent.updated',
    ]);
    const b = await s.client.request(api.conversations.bootstrap, { params: { burrow } });
    if (b.status !== 'ok') throw new Error(b.status);
    expect(b.data.principals.find((p) => p.id === ASSISTANT_ID)).toMatchObject({
      name: 'Banjo',
      face: 'skipper',
      look: 'clover',
    });
    const list = await s.client.request(api.chats.list, { params: { burrow } });
    if (list.status !== 'ok') throw new Error(list.status);
    expect(list.data.chats.find((c) => c.default)?.title).toBe('Banjo');
  });

  it('starts a chat: it is listed, and Neo answers after thinking', async () => {
    const started = await raw(
      s,
      api.chats.start,
      '/chats',
      post({ text: 'Is pve-02 cool again?', subject: { kind: 'server', id: 'pve-02', name: 'pve-02' } }),
    );
    expect(started.status).toBe(201);
    const id = (started.data as { conversation: { id: string } }).conversation.id;
    const list = await s.client.request(api.chats.list, { params: { burrow } });
    if (list.status !== 'ok') throw new Error(list.status);
    expect(list.data.chats[0]).toMatchObject({ id, title: 'Is pve-02 cool again?', default: false });
    expect(s.events.map((e) => e.event.type)).toEqual(['typing']);
    s.flush();
    const reply = s.events.at(-1)?.event;
    expect(reply?.type).toBe('message.created');
    if (reply?.type === 'message.created') expect(reply.message.authorId).toBe(ASSISTANT_ID);
    const messages = await s.client.request(api.messages.list, {
      params: { burrow, conversationId: id },
      query: { limit: 50 },
    });
    if (messages.status !== 'ok') throw new Error(messages.status);
    expect(messages.data.messages).toHaveLength(2);
  });

  it('shuts a guest down: accepted at once, stopped a moment later with a hosts event', async () => {
    const accepted = await raw(
      s,
      api.hosts.guestAction,
      '/hosts/servers/pve-02/guests/pve:118/actions',
      post({ action: 'shutdown', confirm: true }),
    );
    expect(accepted.status).toBe(202);
    s.flush();
    expect(s.events.slice(-2).map((e) => e.event)).toEqual([
      { type: 'hosts.guest', serverId: 'pve-02', guestId: 'pve:118', state: 'stopped' },
      {
        type: 'hosts.task',
        serverId: 'pve-02',
        guestId: 'pve:118',
        actionId: 'act_118_shutdown',
        op: 'shutdown',
        result: 'ok',
      },
    ]);
    const guests = await s.client.request(api.hosts.listGuests, {
      params: { burrow },
      query: { server: 'pve-02' },
    });
    if (guests.status !== 'ok') throw new Error(guests.status);
    expect(guests.data.guests.find((g) => g.id === 'pve:118')?.state).toBe('stopped');
  });
});
