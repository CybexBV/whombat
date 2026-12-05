/**
 * Monitoring in the demo world: ending UniFi's quiet window and keeping quiet again, and a server check's limit with
 * Undo, each answer through the session.
 */
import { heldLine, thingStateWords } from '@whombat/client';
import { api, type ThingPage, type ThingPageNotice } from '@whombat/core';
import { at } from '@whombat/fixtures';
import { createFixtureFetch } from '@whombat/fixtures/fetch';
import { describe, expect, it } from 'vitest';
import { demoClient } from '../demo/session';
import { createClock } from '../lib/time';
import { createFixtureServer } from './fixture-server';
import { MONITORING_THINGS } from './monitoring';

const burrow = 'burrow-hq';
const ZONE = 'Europe/Amsterdam';

function setup() {
  const now = createClock(new Date(at('14:05')), Date.now());
  const server = createFixtureServer({
    inner: createFixtureFetch(),
    now,
    setTimer: () => {},
    assistant: true,
    services: true,
  });
  return { client: demoClient(server.fetch, { validateResponses: true }), now };
}

const lines = (page: ThingPage): ThingPageNotice[] =>
  page.tabs.flatMap((t) => t.panels.flatMap((p) => (p.kind === 'notices' ? p.items : [])));

async function ok<T>(p: Promise<{ status: string; data?: T }>): Promise<T> {
  const res = await p;
  if (res.status !== 'ok') throw new Error(`answered ${res.status}`);
  return res.data as T;
}

describe('monitoring in the demo world', () => {
  it('ends the window now and keeps quiet again for an hour, never until a time that has passed', async () => {
    const { client } = setup();
    const thing = MONITORING_THINGS.unifi;
    const ended = await ok(client.request(api.things.endQuiet, { params: { burrow, thing } }));
    expect(ended.keptQuiet).toBeNull();
    const after = await ok(client.request(api.things.page, { params: { burrow, thing } }));
    expect(after.keptQuiet).toBeUndefined();
    expect(lines(after).some((n) => heldLine(n))).toBe(false);
    const kept = await ok(
      client.request(api.things.keepQuiet, {
        params: { burrow, thing },
        body: { minutes: 60, note: 'Firmware' },
      }),
    );
    expect(kept.keptQuiet?.words).toBe('Quiet until 15:05 · Firmware');
    const home = await ok(client.request(api.home.overview, { params: { burrow } }));
    const row = home.things.find((t) => t.id === thing);
    expect(row && thingStateWords(row, Date.parse(at('14:05')), ZONE)).toBe('Quiet until 15:05');
    // A time that has passed is refused.
    await expect(
      client.request(api.things.keepQuiet, { params: { burrow, thing }, body: { until: at('13:00') } }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });

  it('changes a server check’s limit and puts it back with Undo', async () => {
    const { client } = setup();
    const thing = MONITORING_THINGS.pve02;
    const watch = await ok(client.request(api.things.watch, { params: { burrow, thing } }));
    const space = watch.checks.find((c) => c.check === 'host.disk.space_high');
    expect(space?.limit?.defaultValue).toBe(90);
    expect(space?.limit?.items.map((i) => i.subject.name)).toEqual(['/mnt/backup']);
    const set = await ok(
      client.request(api.things.setWatchLimit, {
        params: { burrow, thing },
        body: { check: 'host.disk.space_high', limit: 85 },
      }),
    );
    expect(set.watch.checks.find((c) => c.check === 'host.disk.space_high')?.limit?.value).toBe(85);
    if (!set.changeId) throw new Error('no change to undo');
    await ok(client.request(api.changes.undo, { params: { burrow, changeId: set.changeId } }));
    const back = await ok(client.request(api.things.watch, { params: { burrow, thing } }));
    expect(back.checks.find((c) => c.check === 'host.disk.space_high')?.limit?.value).toBeNull();
    await expect(
      client.request(api.things.setWatchLimit, {
        params: { burrow, thing },
        body: { check: 'host.disk.space_high', limit: 140 },
      }),
    ).rejects.toMatchObject({ code: 'validation_failed' });
  });
});
