/**
 * Following one person in Find My without Postgres (docs/decisions/findmy-follow.md): against the made-up Mac, on an
 * injected clock that only the waits move. What it shows and counts, every way it ends, what it leaves behind on the
 * Mac, and that nothing which compares places ever hears of it.
 */
import {
  FIND_MY_FOLLOW_LEASE_MS,
  FIND_MY_FOLLOW_MAX_MS,
  FIND_MY_FOLLOW_MS,
  type FindMyFollowMode,
  HostFindMyFollow,
  HostFindMyFollowMap,
} from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { HostsActor } from './client';
import { FIND_MY_FOLLOW_UNLOCKS, FindMyStore } from './findmy';
import { findMyPersonId } from './findmy-rows';
import { FakeFindMyMac } from './testing/fake-findmy';

const ACTOR: HostsActor = { id: 'pr_owner', name: 'Owner', role: 'admin' };
const S = 1000;
const MIN = 60 * S;
const MARA = findMyPersonId('Mara Visser');
const RUBEN = findMyPersonId('Ruben Visser');
const PHONE = 'viewer_phone';
const LAPTOP = 'viewer_laptop';

/** The made-up Mac with everyone read once, and a clock whose waits run `meanwhile` as they pass. */
async function setup({ locked = false, mode = 'locked' as FindMyFollowMode } = {}) {
  const mac = new FakeFindMyMac();
  const start = Date.parse('2026-12-24T14:00:00Z');
  let now = start;
  mac.now = () => now;
  /** Runs every second of waiting; a view asks from here, as an app does on its own clock. */
  let meanwhile: (() => void) | null = null;
  const store = new FindMyStore({
    now: () => now,
    sleep: async (ms) => {
      for (let left = ms; left > 0; left -= S) {
        now += Math.min(left, S);
        meanwhile?.();
      }
    },
  });
  const heard: string[] = [];
  store.onRead(() => heard.push('read'));
  for (const p of mac.people) if (p.row.length > 1) p.row = [...p.row.slice(0, -1), 'Now'];
  store.refresh(mac, 'studio', ACTOR, 'Studio');
  await store.idle('studio');
  now += 10 * MIN;
  mac.locked = locked;
  mac.steps.length = 0;
  mac.views.length = 0;
  heard.length = 0;
  const state = { mode };
  const began = now;
  const t = {
    mac,
    store,
    state,
    heard,
    follow: (person = MARA, viewer = PHONE) =>
      store.follow(mac, 'studio', { person, viewer }, ACTOR, 'Studio', async () => state.mode),
    look: (viewer = PHONE) => HostFindMyFollow.parse(store.following('studio', viewer)),
    /** What happens each second while it follows; every view asks unless told otherwise. */
    each: (work: (second: number) => void) => {
      meanwhile = () => work(Math.round((now - began) / S));
    },
    done: () => store.settled('studio'),
    later: (ms: number) => {
      now += ms;
    },
    second: () => Math.round((now - began) / S),
  };
  t.each(() => void t.look());
  return t;
}

describe('following someone', () => {
  it('unlocks the Mac once, looks every few seconds and stops after five minutes with the Mac put back', async () => {
    const t = await setup({ locked: true });
    const seen: HostFindMyFollow[] = [];
    t.each(() => seen.push(t.look()));
    expect(HostFindMyFollow.parse(t.follow())).toMatchObject({
      state: 'opening',
      person: { id: MARA, name: 'Mara Visser' },
      row: null,
      map: null,
    });
    await t.done();

    const last = t.look();
    expect(last).toMatchObject({ state: 'ended', end: { code: 'time' }, row: null, map: null });
    expect(t.second()).toBeGreaterThanOrEqual(FIND_MY_FOLLOW_MS / S);
    expect(t.second()).toBeLessThan(FIND_MY_FOLLOW_MS / S + 10);

    const ops = t.mac.ops();
    for (const once of ['unlock', 'ui.open', 'ui.quit', 'keys'])
      expect(
        ops.filter((o) => o === once),
        once,
      ).toHaveLength(1);
    expect(ops.slice(-3)).toEqual(['ui.quit', 'keys', 'status']);
    expect(t.mac.locked).toBe(true);
    expect(t.mac.running).toBe(false);

    const following = seen.filter((s) => s.state === 'following');
    expect(following[0]?.row).toMatchObject({ place: 'Home', address: 'Damrak 1, Amsterdam', when: 'Now' });
    expect(following.at(-1)?.map?.n).toBe(1);
    // The same picture is still a new look: its time moves on, its number doesn't.
    expect(following.at(-1)?.map?.at).not.toBe(following[0]?.map?.at);
    // Every look belongs to one view, so the hosts service writes them down as one.
    const looks = t.mac.steps.flatMap((s, i) => (s.op === 'look' ? [t.mac.views[i]] : []));
    expect(looks.length).toBeGreaterThan(50);
    expect(new Set(looks).size).toBe(1);
    expect(looks[0]).toMatch(/^follow_[A-Za-z0-9_-]+$/);
    // Nothing that compares places heard of it, and what was read before still stands.
    expect(t.heard).toEqual([]);
    expect(t.store.view('studio').people).toHaveLength(3);
  });

  it('shows Find My’s map to the views that look, and to nobody once it ended', async () => {
    const t = await setup();
    const maps: string[] = [];
    t.each((second) => {
      const seen = t.look();
      if (second === 20) t.mac.mapPicture = 'bWFwMg==';
      if (seen.map)
        maps.push(HostFindMyFollowMap.parse(t.store.followMap('studio', PHONE, 'Studio')).imageB64);
      if (seen.map) expect(() => t.store.followMap('studio', LAPTOP, 'Studio')).toThrow(/isn’t following/);
      if (second === 40) t.store.unfollow('studio', PHONE);
    });
    t.follow();
    await t.done();
    expect([...new Set(maps)]).toEqual(['ZmluZG15', 'bWFwMg==']);
    expect(() => t.store.followMap('studio', PHONE, 'Studio')).toThrow(/isn’t following/);
    expect(t.look()).toMatchObject({ state: 'ended', end: { code: 'stopped' }, map: null, row: null });
    // Why it ended is said for a while, and then forgotten.
    t.later(3 * MIN);
    expect(t.look().state).toBe('none');
  });

  it('counts only what is newer in Find My, never a new look, picture or read', async () => {
    const t = await setup();
    const mara = t.mac.people[0];
    if (!mara) throw new Error('no Mara');
    mara.chosen = ['Home', 'Nearby', 'Damrak 1, Amsterdam', '5 minutes ago'];
    t.each((second) => {
      t.look();
      // Another picture at every look, as an animated map gives.
      t.mac.mapPicture = Buffer.from(`map ${second}`).toString('base64');
      if (second === 100) mara.chosen = ['Damrak 40, Amsterdam', 'Now'];
      if (second === 130) mara.chosen = ['Rokin 12, Amsterdam', 'Now'];
      if (second === 160) mara.chosen = ['Spui 3, Amsterdam', 'Now'];
      if (second === 170) t.store.unfollow('studio', PHONE);
    });
    t.follow();
    await t.done();
    const seen = t.look();
    expect(seen.news.count).toBe(3);
    expect(seen.news.everyS).toBeGreaterThanOrEqual(25);
    expect(seen.news.everyS).toBeLessThanOrEqual(35);
    const facts = t.store.facts()[0]?.follow;
    expect(facts).toMatchObject({ ended: 'stopped', news: { count: 3 } });
    expect(facts?.pictures).toBeGreaterThan(30);
    // What a test on a real Mac may read says nothing about who or where.
    expect(JSON.stringify(t.store.facts())).not.toMatch(/Mara|Visser|Damrak|Rokin|Amsterdam|Home/);
  });

  it('drops the place from the list once the street is somewhere else', async () => {
    const t = await setup();
    const ruben = t.mac.people[1];
    if (!ruben) throw new Error('no Ruben');
    const rows: (string | null | undefined)[][] = [];
    t.each((second) => {
      const { row } = t.look();
      if (row) rows.push([row.place, row.address]);
      if (second === 30) ruben.chosen = ['9 km', 'Havenweg 3, Dronten', 'Now'];
      if (second === 60) t.store.unfollow('studio', PHONE);
    });
    t.follow(RUBEN);
    await t.done();
    expect(rows[0]).toEqual(['Lelystad', 'Stationsplein 2, Lelystad']);
    expect(rows.at(-1)).toEqual([null, 'Havenweg 3, Dronten']);
  });

  it('keeps them in the middle of the map, and leaves it when that lets go of them', async () => {
    const presses = (t: Awaited<ReturnType<typeof setup>>) =>
      t.mac.steps.filter((s) => s.op === 'ui.press' && s.role === 'button').length;
    const t = await setup();
    t.follow();
    await t.done();
    // Chosen once, then again about every half minute.
    expect(presses(t)).toBeGreaterThanOrEqual(8);
    expect(presses(t)).toBeLessThanOrEqual(12);

    const lets = await setup();
    lets.mac.pressLetsGo = true;
    const rows: (string | null | undefined)[] = [];
    lets.each(() => {
      const { row } = lets.look();
      if (row) rows.push(row.address);
    });
    lets.follow();
    await lets.done();
    // Chosen, let go of by the second press, chosen again and then left alone; no look without them was shown.
    expect(presses(lets)).toBe(3);
    expect(new Set(rows)).toEqual(new Set(['Damrak 1, Amsterdam']));
  });

  it('goes on through looks without an address, and counts the location they belong to once', async () => {
    const t = await setup();
    const ruben = t.mac.people[1];
    if (!ruben) throw new Error('no Ruben');
    const say = (words: string, when: string) => {
      ruben.row = ['2 km', words.includes(',') ? 'Wilgendam' : words, when];
      ruben.chosen = ['2 km', words, when];
    };
    say('Kerkpad, Wilgendam', '3 min ago');
    const shown = new Set<string | null | undefined>();
    t.each((second) => {
      // A newer location, whose address Find My finds later; then the address goes and comes back for nothing new.
      if (second === 60) say('Address unavailable', 'Now');
      if (second === 80) say('Havenkade, Wilgendam', 'Now');
      if (second === 120) say('Address unavailable', 'Now');
      if (second === 140) say('Havenkade, Wilgendam', 'Now');
      const { row } = t.look();
      if (row) shown.add(row.address ?? row.place);
    });
    t.follow(RUBEN);
    await t.done();
    expect(shown).toEqual(new Set(['Kerkpad, Wilgendam', 'Address unavailable', 'Havenkade, Wilgendam']));
    expect(t.look()).toMatchObject({ end: { code: 'time' }, news: { count: 1 } });
    // They stay in the middle of the map all that time: chosen again every half minute.
    const rows = t.mac.steps.filter((s) => s.op === 'ui.press' && s.role === 'button');
    expect(rows.length).toBeGreaterThanOrEqual(6);
  });

  it('calls a house number that comes and goes no news', async () => {
    const t = await setup();
    const ruben = t.mac.people[1];
    if (!ruben) throw new Error('no Ruben');
    ruben.row = ['2 km', 'Wilgendam', 'Now'];
    ruben.chosen = ['2 km', 'Kerkpad, Wilgendam', 'Now'];
    const shown: (string | null | undefined)[] = [];
    t.each((second) => {
      // Find My finds the number halfway, and leaves it out again later.
      if (second === 60) ruben.chosen = ['2 km', 'Kerkpad 4, Wilgendam', 'Now'];
      if (second === 120) ruben.chosen = ['2 km', 'Kerkpad, Wilgendam', 'Now'];
      const { row } = t.look();
      if (row) shown.push(row.address);
    });
    t.follow(RUBEN);
    await t.done();
    expect(new Set(shown)).toEqual(new Set(['Kerkpad, Wilgendam', 'Kerkpad 4, Wilgendam']));
    expect(t.look()).toMatchObject({ end: { code: 'time' }, news: { count: 0 } });
  });
});

describe('more than one view', () => {
  it('share one Mac: the same person once, and more time for asking', async () => {
    const t = await setup({ locked: true });
    t.each((second) => {
      t.look(PHONE);
      if (second > 60) t.look(LAPTOP);
      if (second === 60) t.follow(MARA, LAPTOP);
      // One of them leaves: it goes on for the other.
      if (second === 120) {
        t.store.unfollow('studio', PHONE);
        expect(t.look(PHONE).state).toBe('none');
        expect(t.look(LAPTOP).state).toBe('following');
      }
    });
    t.follow();
    await t.done();
    expect(t.look(LAPTOP).end?.code).toBe('time');
    expect(t.second()).toBeGreaterThanOrEqual(60 + FIND_MY_FOLLOW_MS / S);
    expect(t.mac.ops().filter((o) => o === 'unlock')).toHaveLength(1);
  });

  it('move together to the person asked for last, without closing the Mac, and the other one is told', async () => {
    const t = await setup({ locked: true });
    t.each((second) => {
      t.look(PHONE);
      if (second > 60) t.look(LAPTOP);
      if (second === 60) t.follow(RUBEN, LAPTOP);
      if (second === 61) expect(t.look(LAPTOP)).toMatchObject({ state: 'opening', row: null, map: null });
      if (second === 90) {
        expect(t.look(PHONE)).toMatchObject({
          state: 'ended',
          end: { code: 'switched' },
          person: { name: 'Ruben Visser' },
          row: null,
          map: null,
        });
        expect(() => t.store.followMap('studio', PHONE, 'Studio')).toThrow();
        expect(t.look(LAPTOP)).toMatchObject({ state: 'following', person: { name: 'Ruben Visser' } });
      }
      if (second === 100) t.store.unfollow('studio', LAPTOP);
    });
    t.follow();
    await t.done();
    expect(t.mac.ops().filter((o) => o === 'unlock')).toHaveLength(1);
    expect(t.mac.locked).toBe(true);
  });

  it('can’t go on for ever, however often someone asks', async () => {
    const t = await setup();
    // Whether asking again still gave more time, at each look.
    const more: boolean[] = [];
    let asked = 0;
    t.each((second) => {
      // Nobody uses the Mac all that time.
      t.mac.idle = 600 + second;
      const seen = t.look();
      if (seen.state === 'following') more.push(seen.more);
      if (second - asked < 60 || second > FIND_MY_FOLLOW_MAX_MS / S - 60) return;
      asked = second;
      t.follow();
    });
    t.follow();
    await t.done();
    expect(more[0]).toBe(true);
    expect(more.at(-1)).toBe(false);
    expect(t.look().end?.code).toBe('time');
    expect(t.second()).toBeGreaterThanOrEqual(FIND_MY_FOLLOW_MAX_MS / S);
    expect(t.second()).toBeLessThan(FIND_MY_FOLLOW_MAX_MS / S + 10);
  });
});

describe('it ends', () => {
  const at = async (
    code: string,
    o: Parameters<typeof setup>[0],
    what: (t: Awaited<ReturnType<typeof setup>>, second: number) => void,
  ) => {
    const t = await setup(o);
    t.each((second) => {
      t.look();
      what(t, second);
    });
    t.follow();
    await t.done();
    expect(t.look().end?.code).toBe(code);
    // However it ended, the Mac is as it was.
    expect(t.mac.locked).toBe(o?.locked ?? false);
    expect(t.mac.running).toBe(false);
    return t;
  };

  it('half a minute after the last view stopped asking', async () => {
    const t = await setup({ locked: true });
    t.each((second) => {
      if (second <= 60) t.look();
    });
    t.follow();
    await t.done();
    expect(t.look().end?.code).toBe('left');
    expect(t.second()).toBeGreaterThan(60 + FIND_MY_FOLLOW_LEASE_MS / S);
    expect(t.second()).toBeLessThan(60 + FIND_MY_FOLLOW_LEASE_MS / S + 15);
    expect(t.mac.locked).toBe(true);
  });

  it('the moment someone uses the Mac, also one that Whombat unlocked', async () => {
    for (const locked of [false, true]) {
      const t = await at('in_use', { locked }, (x, second) => {
        // Whombat's own unlock counts as input too, and isn't someone's.
        x.mac.idle = second < 60 ? (locked ? second : 600) : 0;
      });
      expect(t.second()).toBeLessThan(75);
    }
  });

  it('never for a press of Whombat’s own that counts as input on the Mac', async () => {
    const t = await setup();
    // A press the app doesn't take becomes a click: the Mac counts from it as from anyone's.
    let clicked = -600;
    t.each((second) => {
      t.look();
      t.mac.idle = second - clicked;
    });
    t.mac.before = (step) => {
      if (step.op === 'ui.press') clicked = t.second();
    };
    t.follow();
    await t.done();
    expect(t.look().end?.code).toBe('time');
    // Someone who goes on using it is still seen, right after such a press too.
    const used = await setup();
    let last = -600;
    used.each((second) => {
      used.look();
      if (second > 40) last = second;
      used.mac.idle = second - last;
    });
    used.mac.before = (step) => {
      if (step.op === 'ui.press') last = used.second();
    };
    used.follow();
    await used.done();
    expect(used.look().end?.code).toBe('in_use');
    expect(used.second()).toBeLessThan(60);
  });

  it('when the Mac locks, when another app stays in front, and when Find My has no location for them', async () => {
    const lockedMeanwhile = await setup();
    lockedMeanwhile.each((second) => {
      lockedMeanwhile.look();
      if (second === 30) lockedMeanwhile.mac.locked = true;
    });
    lockedMeanwhile.follow();
    await lockedMeanwhile.done();
    expect(lockedMeanwhile.look().end?.code).toBe('locked');

    const covered = await at('covered', {}, (t, second) => {
      if (second === 30) t.mac.inFront = 'com.apple.finder';
      if (second > 31) expect(t.look().map?.at ?? null).not.toBe(undefined);
    });
    // The look with the other app on it was never shown.
    expect(covered.store.facts()[0]?.follow?.looks).toBeLessThan(12);

    await at('gone', {}, (t, second) => {
      if (second === 30) t.mac.people = t.mac.people.filter((p) => p.name !== 'Mara Visser');
    });
  });

  it('not when Find My only opened behind another app: it is asked to come forward once', async () => {
    const t = await setup();
    t.mac.before = (step) => {
      if (step.op === 'ui.open') t.mac.inFront = 'com.apple.finder';
    };
    t.follow();
    await t.done();
    expect(t.look().end?.code).toBe('time');
    expect(t.mac.ops().filter((o) => o === 'ui.focus')).toHaveLength(1);
  });

  it('when Follow is switched off, and never starts where it isn’t allowed to unlock', async () => {
    await at('off', { locked: true }, (t, second) => {
      if (second === 30) t.state.mode = 'off';
    });
    const t = await at('locked', { locked: true, mode: 'unlocked' }, () => {});
    expect(t.mac.ops()).toEqual(['status']);
    await at('time', { locked: false, mode: 'unlocked' }, () => {});
  });

  it('after three looks in a row that didn’t work, not after one', async () => {
    let failing = false;
    const t = await setup({ locked: true });
    const answer = t.mac.call.bind(t.mac);
    t.mac.call = async (req) => {
      const { op } = (req.body ?? {}) as { op?: string };
      if (failing && op === 'look') return { ok: false, op, code: 'timeout', message: '' } as never;
      return answer(req);
    };
    t.each((second) => {
      t.look();
      failing = second === 30 || second === 31 || second >= 60;
    });
    t.follow();
    await t.done();
    expect(t.look().end).toMatchObject({ code: 'failed', problem: { code: 'timeout' } });
    expect(t.second()).toBeGreaterThan(60);
    expect(t.second()).toBeLessThan(90);
    expect(t.mac.locked).toBe(true);
  });

  it('before it touches the Mac when the person left while it waited for its turn', async () => {
    const t = await setup({ locked: true });
    t.follow();
    t.store.unfollow('studio', PHONE);
    await t.done();
    expect(t.mac.steps).toEqual([]);
    expect(t.look().end?.code).toBe('stopped');
  });

  it('when Whombat stops, with the Mac put back first', async () => {
    const t = await setup({ locked: true });
    let closed: Promise<void> | null = null;
    t.each((second) => {
      t.look();
      if (second === 30) closed ??= t.store.close();
    });
    t.follow();
    await t.done();
    await closed;
    expect(t.look().end?.code).toBe('closing');
    expect(t.mac.locked).toBe(true);
    expect(t.mac.running).toBe(false);
  });
});

describe('beside the Mac’s other work', () => {
  it('lets a read and a picture in with Find My open, and goes on with the person after them', async () => {
    const t = await setup({ locked: true });
    let read = false;
    t.each((second) => {
      t.look();
      if (second === 40) {
        t.store.refresh(t.mac, 'studio', ACTOR, 'Studio', { look: false });
        t.store.exact(t.mac, 'studio', RUBEN, ACTOR, 'Studio');
      }
      if (second > 40 && !read && !t.store.view('studio').reading) {
        read = true;
        expect(t.look().state).toBe('following');
      }
      if (second === 120) t.store.unfollow('studio', PHONE);
    });
    t.follow();
    // Whoever waits for a read isn't kept waiting by following.
    await t.done();
    expect(read).toBe(true);
    expect(t.heard).toEqual(['read']);
    expect(t.store.view('studio').exact).toMatchObject({ person: RUBEN, state: 'ready' });
    const ops = t.mac.ops();
    for (const once of ['unlock', 'ui.open', 'ui.quit', 'keys'])
      expect(
        ops.filter((o) => o === once),
        once,
      ).toHaveLength(1);
    expect(t.mac.maxInFlight).toBe(1);
  });

  it('waits for a read that runs, and unlocks a Mac only a few times in ten minutes', async () => {
    const t = await setup({ locked: true });
    t.each(() => {});
    for (let i = 0; i < FIND_MY_FOLLOW_UNLOCKS.times; i++) {
      t.follow();
      await t.done();
      expect(t.look().end?.code).toBe('left');
    }
    t.follow();
    await t.done();
    const refused = t.look();
    expect(refused.end?.code).toBe('resting');
    expect(Date.parse(refused.end?.again ?? '')).toBeGreaterThan(Date.parse(refused.asOf));
    expect(t.mac.ops().filter((o) => o === 'unlock')).toHaveLength(FIND_MY_FOLLOW_UNLOCKS.times);
    t.later(10 * MIN);
    t.follow();
    await t.done();
    expect(t.look().end?.code).toBe('left');
  });

  it('is only for someone Whombat read, and never for one of two of the same name', async () => {
    const t = await setup();
    expect(() => t.follow(findMyPersonId('Somebody Else'))).toThrow(/Read it again/);
    t.mac.people = [
      { name: 'Sam Visser', row: ['5 km', 'Lelystad', 'Now'] },
      { name: 'Sam Visser', row: ['9 km', 'Dronten', 'Now'] },
    ];
    t.store.refresh(t.mac, 'studio', ACTOR, 'Studio');
    await t.store.idle('studio');
    const [sam] = t.store.view('studio').people;
    expect(() => t.follow(sam?.id ?? '')).toThrow(/more than one Sam Visser/);
  });
});
