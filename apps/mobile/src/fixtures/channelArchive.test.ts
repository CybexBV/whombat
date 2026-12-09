/** The demo box keeps archived channels apart (`channels.list` with `archived`), brings one back and deletes only an
 * archived one for good. */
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

const burrow = 'burrow-hq';

describe('archived channels in the demo world', () => {
  it('lists them apart, brings one back and deletes only an archived one', async () => {
    const c = client();
    const ids = async (archived: boolean) => {
      const list = await c.request(api.channels.list, {
        params: { burrow },
        query: archived ? { archived } : {},
      });
      if (list.status !== 'ok') throw new Error(list.status);
      return list.data.channels.map((ch) => ch.id);
    };
    expect(await ids(true)).toEqual(['cnv_ch_old-shop']);
    expect(await ids(false)).not.toContain('cnv_ch_old-shop');

    // An open channel is refused; an archived one goes for good.
    const general = { burrow, conversationId: 'cnv_ch_general' as never };
    await expect(c.request(api.channels.delete, { params: general })).rejects.toMatchObject({
      details: { code: 'channel_not_archived' },
    });
    const old = { burrow, conversationId: 'cnv_ch_old-shop' as never };
    await c.request(api.channels.update, { params: old, body: { archived: false } });
    expect(await ids(false)).toContain('cnv_ch_old-shop');
    await c.request(api.channels.update, { params: old, body: { archived: true } });
    const gone = await c.request(api.channels.delete, { params: old });
    expect(gone.status === 'ok' && gone.data.conversationId).toBe('cnv_ch_old-shop');
    expect(await ids(true)).toEqual([]);
    expect(await ids(false)).not.toContain('cnv_ch_old-shop');
  });
});
