/**
 * Looks Neo looked into in the demo world (look-research-mobile.md AP-5925): on Needs you with their research, on Home
 * Assistant's page, with their threads in Chat; the step goes from found to fixing to fixed with the go-ahead and Neo's
 * word in the thread; every answer parses with its endpoint's schema (the client checks them).
 */
import { api } from '@whombat/core';
import { at } from '@whombat/fixtures';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { describe, expect, it } from 'vitest';
import { demoClient } from '../demo/session';
import { createClock } from '../lib/time';
import { createFixtureServer } from './fixture-server';
import { LOOK_KEYS, LOOK_ROOTS } from './looks';

const burrow = 'burrow-hq';

function setup(looks = true) {
  const now = createClock(new Date(at('14:05')), Date.now());
  const timers: (() => void)[] = [];
  const server = createFixtureServer({
    inner: createFixtureFetch(),
    now,
    setTimer: (fn) => timers.push(fn),
    assistant: true,
    chat: true,
    looks,
  });
  return { client: demoClient(server.fetch, { validateResponses: true }), timers };
}

async function home(client: ReturnType<typeof setup>['client']) {
  const res = await client.request(api.home.overview, { params: { burrow } });
  if (res.status !== 'ok') throw new Error(res.status);
  return res.data;
}

describe('looks in the demo world', () => {
  it('takes the step: fixing with Mara’s go-ahead in the thread, then fixed with Neo’s word', async () => {
    const { client, timers } = setup();
    const fixed = await client.request(api.looks.fix, { params: { burrow }, body: { key: LOOK_KEYS.ha } });
    if (fixed.status !== 'ok') throw new Error(fixed.status);
    expect(fixed.data.research).toMatchObject({ state: 'fixing' });
    expect(fixed.data.research.fix).toBeUndefined();
    const thread = async () => {
      const res = await client.request(api.messages.thread, {
        params: { burrow, messageId: LOOK_ROOTS.ha },
      });
      if (res.status !== 'ok') throw new Error(res.status);
      return res.data;
    };
    expect((await thread()).replies.at(-1)?.text).toContain('restart Zigbee');
    for (const fn of timers.splice(0)) fn();
    const item = (await home(client)).needsYou.find((i) => i.research?.key === LOOK_KEYS.ha);
    expect(item?.research).toMatchObject({ state: 'fixed', title: 'Zigbee works again' });
    expect((await thread()).replies.length).toBe(3);
  });
});
