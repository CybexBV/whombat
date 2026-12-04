import type { HousePresenceSetBody, PresenceFix } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { createPresenceEngine, type PresenceSendResult } from './engine';
import {
  PRESENCE_RENEW_AFTER_MS,
  type PresenceAccess,
  type PresenceRegion,
  type PresenceTarget,
  presenceRegionId,
} from './model';

const SPOT = { lat: 52, lon: 5, radiusM: 150 };
const north = (m: number): PresenceFix => ({ lat: SPOT.lat + m / 111_195, lon: SPOT.lon, accuracyM: 10 });
const T0 = Date.parse('2026-12-04T08:00:00Z');
const MIN = 60_000;

const HOME = { key: 'org_a/dev_home', orgId: 'org_a', device: 'dev_home', peerId: 'peer_home' };
const WORK = { key: 'org_a/dev_work', orgId: 'org_a', device: 'dev_work', peerId: 'peer_work' };

function house(ids: typeof HOME, burrow: string) {
  return { ...ids, registry: 'acct_1', community: false, burrow, houseId: `hse_${burrow}`, spot: SPOT };
}

function world(opts: { access?: PresenceAccess; fix?: PresenceFix | null } = {}) {
  let stored: PresenceTarget[] = [];
  let clock = T0;
  const sent: { device: string; body: HousePresenceSetBody }[] = [];
  const state = {
    access: opts.access ?? ('always' as PresenceAccess),
    fix: opts.fix === undefined ? north(20) : opts.fix,
    /** What the next sends answer (`later` while the iPhone is locked, say). */
    answer: (): PresenceSendResult => ({ outcome: 'sent' }),
    watched: [] as PresenceRegion[],
    renewals: false,
    fixes: 0,
  };
  const engine = createPresenceEngine({
    now: () => clock,
    store: {
      read: async () => stored,
      write: async (t) => {
        stored = t;
      },
    },
    sender: {
      async send(target, body) {
        const result = state.answer();
        if (result.outcome === 'sent') sent.push({ device: target.device, body });
        return result;
      },
    },
    os: {
      access: async () => state.access,
      fix: async () => {
        state.fixes += 1;
        return state.fix;
      },
      watch: async (regions) => {
        state.watched = regions;
      },
      renewals: async (on) => {
        state.renewals = on;
      },
    },
  });
  return {
    engine,
    state,
    sent,
    stored: () => stored,
    advance(ms: number) {
      clock += ms;
    },
    now: () => clock,
  };
}

const inner = (ids: typeof HOME) => presenceRegionId('inner', ids.key);
const outer = (ids: typeof HOME) => presenceRegionId('outer', ids.key);

describe('Home or Away from this phone', () => {
  it('turning sharing on watches the house, looks where the phone is and says Home once', async () => {
    const w = world();
    await w.engine.start(house(HOME, 'thuis'), { backgroundTold: true });
    expect(w.state.watched.map((r) => r.identifier)).toEqual([inner(HOME), outer(HOME)]);
    expect(w.state.renewals).toBe(true);
    expect(w.sent).toEqual([
      { device: 'dev_home', body: { state: 'home', seenAt: new Date(T0).toISOString() } },
    ]);
  });

  it('sends once per change, not on every event or fix', async () => {
    const w = world();
    await w.engine.start(house(HOME, 'thuis'), { backgroundTold: true });
    // The OS's own repeats and the margin's events while the phone stays home.
    for (const [ring, event] of [
      ['inner', 'enter'],
      ['outer', 'enter'],
      ['inner', 'exit'],
      ['inner', 'enter'],
    ] as const) {
      w.advance(5 * MIN);
      await w.engine.regionEvent({ identifier: presenceRegionId(ring, HOME.key), event });
    }
    expect(w.sent).toHaveLength(1);
    // Leaving: a fix 2 km out agrees with the OS.
    w.advance(10 * MIN);
    w.state.fix = north(2000);
    await w.engine.regionEvent({ identifier: outer(HOME), event: 'exit' });
    await w.engine.regionEvent({ identifier: outer(HOME), event: 'exit' });
    expect(w.sent.map((s) => s.body.state)).toEqual(['home', 'away']);
    // Back home.
    w.advance(60 * MIN);
    w.state.fix = north(10);
    await w.engine.regionEvent({ identifier: inner(HOME), event: 'enter' });
    expect(w.sent.map((s) => s.body.state)).toEqual(['home', 'away', 'home']);
  });

  it('renews a still phone’s report before the box counts it as not known, and only when due', async () => {
    const w = world();
    await w.engine.start(house(HOME, 'thuis'), { backgroundTold: true });
    w.advance(30 * MIN);
    const fixesBefore = w.state.fixes;
    await w.engine.renew();
    // Not due yet: no location asked, nothing sent.
    expect(w.state.fixes).toBe(fixesBefore);
    expect(w.sent).toHaveLength(1);
    w.advance(PRESENCE_RENEW_AFTER_MS);
    await w.engine.renew();
    expect(w.sent.map((s) => s.body.state)).toEqual(['home', 'home']);
    expect(w.sent[1]?.body.seenAt).toBe(new Date(w.now()).toISOString());
    // Without a fix there is nothing new to say: the old state isn't sent as if fresh.
    w.advance(PRESENCE_RENEW_AFTER_MS);
    w.state.fix = null;
    await w.engine.renew();
    expect(w.sent).toHaveLength(2);
  });

  it('keeps a crossing the box couldn’t take, with the time it happened, and sends it at the next chance', async () => {
    const w = world();
    await w.engine.start(house(HOME, 'thuis'), { backgroundTold: true });
    // A locked iPhone: the box can't be reached right now.
    w.state.answer = () => ({ outcome: 'later' });
    w.advance(20 * MIN);
    w.state.fix = north(3000);
    const leftAt = w.now();
    await w.engine.regionEvent({ identifier: outer(HOME), event: 'exit' });
    expect(w.sent).toHaveLength(1);
    w.state.answer = () => ({ outcome: 'sent' });
    w.advance(40 * MIN);
    await w.engine.flush();
    expect(w.sent[1]?.body).toEqual({ state: 'away', seenAt: new Date(leftAt).toISOString() });
    await w.engine.flush();
    expect(w.sent).toHaveLength(2);
  });

  it('reports to the box whose house it is, with several Whombats on one phone', async () => {
    const w = world();
    await w.engine.start(house(HOME, 'thuis'), { backgroundTold: true });
    await w.engine.start(house(WORK, 'werk'), { backgroundTold: true });
    expect(w.state.watched).toHaveLength(4);
    w.advance(10 * MIN);
    w.state.fix = null;
    await w.engine.regionEvent({ identifier: outer(WORK), event: 'exit' });
    expect(w.sent.at(-1)).toMatchObject({ device: 'dev_work', body: { state: 'away' } });
    expect(w.sent.filter((s) => s.device === 'dev_home')).toHaveLength(1);
  });

  it('stops watching a house when the box says this person doesn’t share there any more', async () => {
    const w = world();
    await w.engine.start(house(HOME, 'thuis'), { backgroundTold: true });
    await w.engine.start(house(WORK, 'werk'), { backgroundTold: true });
    w.state.answer = () => ({ outcome: 'stopped' });
    w.advance(10 * MIN);
    w.state.fix = null;
    await w.engine.regionEvent({ identifier: outer(HOME), event: 'exit' });
    expect(w.stored().map((t) => t.key)).toEqual([WORK.key]);
    expect(w.state.watched.map((r) => r.identifier)).toEqual([inner(WORK), outer(WORK)]);
    expect(w.state.renewals).toBe(true);
    await w.engine.stop(WORK.key);
    expect(w.state.watched).toEqual([]);
    expect(w.state.renewals).toBe(false);
  });

  it('tells the box when the phone stops allowing location in the background', async () => {
    const w = world();
    await w.engine.start(house(HOME, 'thuis'), { backgroundTold: true });
    w.state.access = 'while_using';
    await w.engine.flush();
    expect(w.sent.at(-1)?.body).toEqual({ backgroundAllowed: false });
    await w.engine.flush();
    expect(w.sent.filter((s) => 'backgroundAllowed' in s.body)).toHaveLength(1);
  });

  it('follows the circle the owner moved, and forgets everything at sign-out', async () => {
    const w = world();
    await w.engine.start(house(HOME, 'thuis'), { backgroundTold: true });
    await w.engine.update(HOME.key, {
      sharing: true,
      spot: { lat: 52.001, lon: 5, radiusM: 300 },
      houseId: 'hse_thuis',
      burrow: 'thuis',
    });
    expect(w.state.watched[0]).toMatchObject({ latitude: 52.001, radius: 300 });
    await w.engine.stopAll();
    expect(w.stored()).toEqual([]);
    expect(w.state.watched).toEqual([]);
    expect(w.state.renewals).toBe(false);
  });

  it('drops a report the box refused instead of sending it again and again', async () => {
    const w = world();
    w.state.answer = () => ({ outcome: 'refused' });
    await w.engine.start(house(HOME, 'thuis'), { backgroundTold: true });
    w.state.answer = () => ({ outcome: 'sent' });
    // Nothing new seen since: the refused report isn't sent again.
    w.state.fix = null;
    await w.engine.flush();
    expect(w.sent).toEqual([]);
    expect(w.stored()[0]?.seen).toBeNull();
  });
});
