/**
 * The settled-cards world (`EXPO_PUBLIC_WHOMBAT_SETTLE=1`, AP-730…AP-735) through the fixture server and the chat view
 * model: the roots in PR #482's room, the report thread folded and settled as on John's reports thread, the live runs
 * in their threads and the agent saying what it does.
 */
import type { RealtimeEvent } from '@whombat/core';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { describe, expect, it } from 'vitest';
import { chatItems } from '../data/messages';
import { demoClient } from '../demo/session';
import { createClock } from '../lib/time';
import { minutesAfterSeed, worldContext } from '../test/world';
import { createFixtureServer } from './fixture-server';
import { REPORT_ROOT } from './settle';

const burrow = 'burrow-hq';

function setup() {
  const now = createClock(minutesAfterSeed(0), Date.now());
  const stops: (() => void)[] = [];
  const pulses: (() => void)[] = [];
  const server = createFixtureServer({
    inner: createFixtureFetch(),
    now,
    settle: true,
    every: (fn) => {
      pulses.push(fn);
      return () => stops.push(fn);
    },
  });
  const client = demoClient(server.fetch);
  const events: RealtimeEvent[] = [];
  server.realtime.onEvent((e) => events.push(e));
  server.realtime.connect();
  return { client, events, pulses };
}

describe('the settle world', () => {
  it('shows the report thread as John would want it: lines, runs with what they did, cards only for the active', async () => {
    const { client } = setup();
    const thread = await client.messages.thread({ params: { burrow, messageId: REPORT_ROOT } });
    const messages = [thread.root, ...thread.replies];
    const items = chatItems(messages, worldContext(), { authors: true, threads: false });
    // The schedule is inside its run.
    expect(items).toHaveLength(messages.length - 1);
    // Finished work folds to a line; only the active run and what needs attention keep their cards.
    expect(items.map((i) => i.display)).toEqual([
      'full',
      'line',
      null,
      'line',
      'line',
      'line',
      'line',
      'line',
      'line',
      'live',
      'full',
    ]);
    const fix = items.find((i) => i.id === 'msg_settle-run1');
    expect(fix?.card?.runSettled?.chips).toMatchObject({ prNumber: 3 });
    expect(fix?.inside).toEqual([]);
    const follow = items.find((i) => i.id === 'msg_settle-run2');
    expect(follow?.inside).toHaveLength(1);
    expect(items.find((i) => i.id === 'msg_settle-live')?.card?.runSettled?.title).toContain('#3104');
  });

  it('has the agent say what it does in the report thread, and think in the question’s', () => {
    const { events, pulses } = setup();
    // Its first pulse came before the socket opened; the next one, 4 s later, reaches the app.
    expect(pulses).toHaveLength(1);
    pulses[0]?.();
    expect(events.map((e) => e.type)).toEqual(['activity.updated', 'typing', 'typing']);
    const activity = events[0];
    if (activity?.type !== 'activity.updated') throw new Error('no activity');
    expect(activity.activity).toMatchObject({ title: 'Editing format.ts', threadRootId: REPORT_ROOT });
  });
});
