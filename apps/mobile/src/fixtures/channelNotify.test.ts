/**
 * The demo box takes what is on screen (`viewing.set`), and keeps what Mara hears about each channel
 * (`channels.setNotify`): every new message by default, her own choice after it, null back to the default.
 */
import { sessionOps } from '@whombat/client/session';
import { api } from '@whombat/core';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { describe, expect, it } from 'vitest';
import { demoClient } from '../demo/session';
import { createClock } from '../lib/time';
import { minutesAfterSeed } from '../test/world';
import { createFixtureServer } from './fixture-server';

function client() {
  const now = createClock(minutesAfterSeed(0), Date.now());
  const server = createFixtureServer({ inner: createFixtureFetch(), now, setTimer: () => {} });
  return demoClient(server.fetch);
}

const params = { burrow: 'burrow-hq', conversationId: 'cnv_ch_general' as never };

describe('the demo box and what is on screen', () => {
  it('takes a conversation, a thread in it and nothing alike', async () => {
    const session = client().session;
    if (!session) throw new Error('no session');
    await expect(
      sessionOps.viewingSet(session, { conversationId: 'cnv_ch_general', threadRootId: null }),
    ).resolves.toEqual({ ok: true });
    await expect(sessionOps.viewingSet(session, null)).resolves.toEqual({ ok: true });
  });
});

describe('what Mara hears about a channel in the demo world', () => {
  it('starts at every new message, keeps her choice and goes back to the default on null', async () => {
    const c = client();
    const level = async () => {
      const list = await c.request(api.channels.list, { params: { burrow: 'burrow-hq' } });
      if (list.status !== 'ok') throw new Error(list.status);
      return list.data.channels.find((ch) => ch.id === params.conversationId)?.notify;
    };
    expect(await level()).toBe('all');
    const set = await c.request(api.channels.setNotify, { params, body: { notify: 'none' } });
    expect(set.status === 'ok' && set.data.channel.notify).toBe('none');
    expect(await level()).toBe('none');
    await c.request(api.channels.setNotify, { params, body: { notify: null } });
    expect(await level()).toBe('all');
  });
});
