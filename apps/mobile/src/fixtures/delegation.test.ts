/** A delegation in the demo world's Chat (delegate.md): the card parses as the contract has it, its four buttons act. */
import { api, type ChatThread, type Message, type RealtimeEvent } from '@whombat/core';
import { at } from '@whombat/fixtures';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { describe, expect, it } from 'vitest';
import { FIXTURE_ORIGIN } from '../data/config';
import { createClock } from '../lib/time';
import { DELEGATION_ID, DELEGATION_ROOT, DELEGATION_TASKS, type DelegationFixtureStage } from './delegation';
import { createFixtureServer } from './fixture-server';

const burrow = 'burrow-hq';

function setup(delegation: DelegationFixtureStage | null) {
  const now = createClock(new Date(at('14:05')), Date.now());
  const server = createFixtureServer({
    inner: createFixtureFetch(),
    now,
    setTimer: () => {},
    assistant: true,
    chat: true,
    delegation,
  });
  const events: RealtimeEvent[] = [];
  server.realtime.onEvent((event) => events.push(event));
  server.realtime.connect();
  const call = (path: string, init?: RequestInit) =>
    server.fetch(`${FIXTURE_ORIGIN}/api/v1/burrows/${burrow}${path}`, init);
  const message = async () => {
    const res = await call(`/messages/${DELEGATION_ROOT}/thread`);
    const replies = api.messages.thread.response.parse(await res.json()).replies as Message[];
    return replies.find((m) => m.card?.kind === 'delegation') ?? null;
  };
  const card = async () => {
    const found = (await message())?.card;
    return found?.kind === 'delegation' ? found : null;
  };
  const listed = async () => {
    const res = await call('/chats/threads');
    const threads = api.chats.threads.response.parse(await res.json()).threads as ChatThread[];
    return threads.find((t) => t.rootId === DELEGATION_ROOT) ?? null;
  };
  const press = (which: 'pick' | 'ai' | 'start' | 'stop-task' | 'stop', body: Record<string, unknown> = {}) =>
    call(`/delegations/${which}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ delegationId: DELEGATION_ID, ...body }),
    });
  const updated = () =>
    events.flatMap((e) =>
      e.type === 'message.updated' && e.message.card?.kind === 'delegation' ? [e.message.card] : [],
    );
  return { call, card, listed, message, press, updated };
}

describe('a delegation in the demo Chat', () => {
  it('ticks and unticks a task on the card’s message', async () => {
    const s = setup('offer');
    const res = await s.press('pick', { taskId: DELEGATION_TASKS.names, picked: true });
    expect(api.delegations.pick.response.parse(await res.json())).toEqual({
      delegationId: DELEGATION_ID,
      stage: 'offer',
    });
    expect(s.updated()[0]?.tasks.find((t) => t.id === DELEGATION_TASKS.names)?.picked).toBe(true);
    expect((await s.press('pick', { taskId: 'dlt_nothing', picked: true })).status).toBe(404);
  });

  it('hands the ticked tasks over: up to three at work, the one after another waits, the rest skipped', async () => {
    const s = setup('offer');
    const res = await s.press('start');
    expect(api.delegations.start.response.parse(await res.json()).stage).toBe('working');
    const card = await s.card();
    expect(card?.handedAt).toBeTruthy();
    const state = (id: string) => card?.tasks.find((t) => t.id === id)?.state;
    expect(state(DELEGATION_TASKS.rows)).toBe('working');
    expect(state(DELEGATION_TASKS.search)).toBe('queued');
    expect(state(DELEGATION_TASKS.names)).toBe('skipped');
    // Handed over: no more ticks, no second hand-over.
    expect((await s.press('start')).status).toBe(409);
    expect((await s.press('pick', { taskId: DELEGATION_TASKS.names, picked: true })).status).toBe(409);
  });

  it('stops one task, then all of them', async () => {
    const s = setup('working');
    // Tasks at work keep the thread from settling; an ended card doesn't.
    expect((await s.listed())?.handedOver).toBe(true);
    const one = await s.press('stop-task', { taskId: DELEGATION_TASKS.contrast });
    expect(api.delegations.stopTask.response.parse(await one.json()).stage).toBe('working');
    expect((await s.card())?.tasks.find((t) => t.id === DELEGATION_TASKS.contrast)?.state).toBe('stopped');
    const all = await s.press('stop');
    expect(api.delegations.stop.response.parse(await all.json()).stage).toBe('stopped');
    const card = await s.card();
    expect(card).toMatchObject({ live: false, outcome: 'stopped' });
    expect(card?.tasks.map((t) => t.state)).not.toContain('working');
    expect((await s.press('stop')).status).toBe(409);
    expect((await s.listed())?.handedOver).toBe(false);
  });
});
