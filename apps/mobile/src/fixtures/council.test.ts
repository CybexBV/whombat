/** Councils in the demo world's Chat (council.md): the cards parse as the contract has them, Stop acts. */
import { api, type ChatThread, type Message, type RealtimeEvent } from '@whombat/core';
import { at } from '@whombat/fixtures';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { describe, expect, it } from 'vitest';
import { FIXTURE_ORIGIN } from '../data/config';
import { createClock } from '../lib/time';
import { COUNCIL_IDS, COUNCIL_ROOTS } from './council';
import { createFixtureServer } from './fixture-server';

const burrow = 'burrow-hq';

function setup(councils = true) {
  const now = createClock(new Date(at('14:05')), Date.now());
  const server = createFixtureServer({
    inner: createFixtureFetch(),
    now,
    setTimer: () => {},
    assistant: true,
    chat: true,
    councils,
  });
  const events: RealtimeEvent[] = [];
  server.realtime.onEvent((event) => events.push(event));
  server.realtime.connect();
  const call = (path: string, init?: RequestInit) =>
    server.fetch(`${FIXTURE_ORIGIN}/api/v1/burrows/${burrow}${path}`, init);
  const thread = async (rootId: string) => {
    const res = await call(`/messages/${rootId}/thread`);
    return api.messages.thread.response.parse(await res.json()).replies as Message[];
  };
  const press = (councilId: string) =>
    call('/councils/stop', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ councilId }),
    });
  const threads = async () => {
    const res = await call('/chats/threads');
    return api.chats.threads.response.parse(await res.json()).threads as ChatThread[];
  };
  return { call, events, press, thread, threads };
}

const councilOf = (replies: Message[]) =>
  replies.flatMap((m) => (m.card?.kind === 'council' ? [{ message: m, card: m.card }] : []))[0];

describe('councils in the demo Chat', () => {
  it('stops a council: it ends as stopped, its working member too, and its thread can settle again', async () => {
    const s = setup();
    // A council at work keeps its thread from settling.
    expect((await s.threads()).find((t) => t.rootId === COUNCIL_ROOTS.review)?.handedOver).toBe(true);
    const res = await s.press(COUNCIL_IDS.review);
    expect(api.councils.stop.response.parse(await res.json()).stage).toBe('stopped');
    const card = councilOf(await s.thread(COUNCIL_ROOTS.review))?.card;
    expect(card).toMatchObject({ live: false, outcome: 'stopped' });
    expect(card?.members.map((m) => m.state)).not.toContain('working');
    expect((await s.press('cnl_nothing')).status).toBe(404);
    // Ended: its thread can settle again.
    expect((await s.threads()).find((t) => t.rootId === COUNCIL_ROOTS.review)?.handedOver).toBe(false);
  });
});
