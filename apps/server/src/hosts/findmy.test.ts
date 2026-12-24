/**
 * Find My on a Mac's page without Postgres (docs/archive/implementation/macos/findmy.md §4): the reads and exact pictures
 * against a made-up Mac behind a stand-in hosts service, with the clock and the waits injected (nothing sleeps).
 */
import { HostFindMy, HostFindMyMap, HostFindMyPicture } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { Housekeeping } from '../lib/housekeeping';
import type { HostsActor } from './client';
import { FindMyStore, findMyFor } from './findmy';
import { cropOf, FIND_MY_APP, helperTooOld, isCropOf, largestImage, stepProblem } from './findmy-mac';
import { findMyPersonId } from './findmy-rows';
import { toHostUiElement } from './map';
import { FakeFindMyMac } from './testing/fake-findmy';

const ACTOR: HostsActor = { id: 'pr_owner', name: 'Owner', role: 'admin' };
const MIN = 60_000;

describe('the Mac’s side', () => {
  it('needs Whombat Helper 1.1.0', () => {
    expect(helperTooOld('1.0.6')).toBe(true);
    expect(helperTooOld('0.9')).toBe(true);
    expect(helperTooOld('1.1.0')).toBe(false);
    expect(helperTooOld('1.2')).toBe(false);
    expect(helperTooOld('2.0.0 (14)')).toBe(false);
    expect(helperTooOld(null)).toBe(false);
  });

  it('calls a step the helper doesn’t know an old helper', () => {
    expect(stepProblem('map.geocode', { code: 'unsupported' })).toEqual({ code: 'helper_old' });
    expect(stepProblem('ui.quit', { code: 'unsupported', message: 'unknown op quit' }).code).toBe(
      'helper_old',
    );
    expect(stepProblem('ui.list', { code: 'unsupported' }).code).toBe('unsupported');
    expect(stepProblem('ui.open', { code: 'not_found' }, { not_found: 'no_find_my' }).code).toBe(
      'no_find_my',
    );
    expect(stepProblem('look', {})).toEqual({ code: 'failed' });
  });

  it('cuts the largest picture, kept inside the screen, and knows a picture that wasn’t cut', () => {
    const el = (desc: string, w: number, h: number) =>
      toHostUiElement({ id: desc, role: 'AXImage', desc, x: 600, y: 120, w, h });
    expect(largestImage([el('Avatar', 48, 48), el('Map', 1800, 1200)])?.description).toBe('Map');
    expect(largestImage([])).toBeNull();
    expect(cropOf({ x: -10, y: 120, w: 1810, h: 3000 }, { w: 3840, h: 2160 })).toEqual({
      x: 0,
      y: 120,
      w: 1800,
      h: 2040,
    });
    expect(isCropOf({ w: 1280, h: 853 }, { w: 1800, h: 1200 })).toBe(true);
    // The whole 3840 × 2160 screen at 1280 px is not that crop.
    expect(isCropOf({ w: 1280, h: 720 }, { w: 1800, h: 1200 })).toBe(false);
    expect(isCropOf({ w: 3840, h: 2560 }, { w: 1800, h: 1200 })).toBe(false);
  });
});

/** A store on an injected clock whose waits only move that clock. */
function setup(mac = new FakeFindMyMac()) {
  let now = Date.parse('2026-11-22T20:00:00Z');
  const warned: { server: string; code: string }[] = [];
  mac.now = () => now;
  const store = new FindMyStore({
    now: () => now,
    sleep: async (ms) => {
      now += ms;
    },
    warn: (facts) => warned.push(facts),
  });
  const read = async () => {
    store.refresh(mac, 'studio', ACTOR, 'Studio');
    await store.idle('studio');
    return HostFindMy.parse(store.view('studio'));
  };
  return {
    mac,
    store,
    read,
    warned,
    later: (ms: number) => {
      now += ms;
    },
    elapsed: () => now - Date.parse('2026-11-22T20:00:00Z'),
  };
}

/** Everyone's phone answered just now, so a read has nobody to wait for. */
function allNew(mac: FakeFindMyMac) {
  for (const p of mac.people) {
    if (p.row.length > 1) p.row = [...p.row.slice(0, -1), 'Now'];
    if (p.chosen) p.chosen = [...p.chosen.slice(0, -1), 'Now'];
  }
}

describe('a read', () => {
  it('unlocks a locked Mac, reads People and their streets, quits Find My and locks the Mac again', async () => {
    const { mac, read, warned, elapsed } = setup();
    allNew(mac);
    mac.locked = true;
    // A locked Mac is nobody's at the moment, whatever its last key press.
    mac.idle = 5;
    const seen = await read();
    expect(seen.problem).toBeNull();
    expect(seen.reading).toBe(false);
    expect(Date.parse(seen.readAt ?? '')).toBe(Date.parse('2026-11-22T20:00:00Z') + elapsed());
    expect(seen.people.map((p) => [p.name, p.place, p.address, p.when, p.nearby])).toEqual([
      ['Mara Visser', 'Home', 'Damrak 1, Amsterdam', 'Now', true],
      ['Ruben Visser', 'Lelystad', 'Stationsplein 2, Lelystad', 'Now', false],
      ['Noor Visser', null, null, 'No location found', false],
    ]);
    expect(seen.people[0]?.id).toBe(findMyPersonId('Mara Visser'));
    expect(seen.people[0]?.location).toEqual({ lat: 52.3765, lon: 4.8962, accuracyM: 100 });
    expect(seen.people[2]?.location).toBeNull();

    const ops = mac.ops();
    expect(ops.slice(0, 4)).toEqual(['status', 'unlock', 'ui.apps', 'ui.open']);
    expect(mac.steps[3]).toMatchObject({ target: FIND_MY_APP });
    expect(mac.steps.find((s) => s.op === 'ui.press')).toMatchObject({ name: 'People', role: 'radio' });
    // Find My is put back and the Mac locked again, and seen to be, before the geocoder runs (it works while locked).
    const quit = ops.indexOf('ui.quit');
    const lock = ops.indexOf('keys');
    expect(quit).toBeGreaterThan(0);
    expect(ops.slice(quit)).toEqual(['ui.quit', 'keys', 'status', 'map.geocode']);
    expect(seen.leftUnlocked).toBeUndefined();
    expect(mac.steps[lock]).toMatchObject({ keys: 'ctrl+cmd+q' });
    expect(mac.steps.find((s) => s.op === 'map.geocode')).toEqual({
      op: 'map.geocode',
      queries: ['Damrak 1, Amsterdam', 'Stationsplein 2, Lelystad'],
    });
    expect(mac.locked).toBe(true);
    expect(mac.running).toBe(false);
    // Its looks are one view, so the hosts service writes down one read and not each look.
    const views = new Set(mac.views);
    expect(views.size).toBe(1);
    expect([...views][0]).toMatch(/^read_[A-Za-z0-9_-]+$/);
    // Only rows and tabs are pressed: never a row's own actions (Remove Friend).
    expect(mac.ops()).not.toContain('ui.action');
    expect(warned).toEqual([]);
  });

  it('reads the same Mac whatever case its id is written in', async () => {
    const { store, read } = setup();
    await read();
    expect(store.peek('STUDIO')?.people).toHaveLength(3);
    // The id it shows is the one it was read under.
    expect(store.view('Studio').server).toBe('studio');
  });

  it('leaves Find My open and the Mac unlocked when that is how it found them', async () => {
    const { mac, read } = setup();
    mac.running = true;
    mac.idle = 75;
    expect((await read()).people).toHaveLength(3);
    expect(mac.ops()).not.toContain('unlock');
    expect(mac.ops()).not.toContain('ui.quit');
    expect(mac.ops()).not.toContain('keys');
    expect(mac.running).toBe(true);
  });

  it('leaves alone a Mac someone used in the last minute', async () => {
    const { mac, read, warned } = setup();
    mac.idle = 12;
    const seen = await read();
    expect(seen.problem).toEqual({ code: 'in_use' });
    expect(seen.people).toEqual([]);
    expect(mac.ops()).toEqual(['status']);
    expect(warned).toEqual([{ server: 'studio', code: 'in_use' }]);
  });

  it('says the helper is old before 1.1.0, or when the agent doesn’t say how long the Mac was left', async () => {
    const old = setup();
    old.mac.version = '1.0.6';
    expect((await old.read()).problem).toEqual({ code: 'helper_old' });
    expect(old.mac.ops()).toEqual(['status']);

    const oldAgent = setup();
    oldAgent.mac.idle = undefined;
    expect((await oldAgent.read()).problem).toEqual({ code: 'helper_old' });
    expect(oldAgent.mac.ops()).toEqual(['status']);
  });

  it('keeps the people when the geocoder is too old, and says why they have no place', async () => {
    const { mac, read } = setup();
    mac.geocodeUnsupported = true;
    const seen = await read();
    expect(seen.people).toHaveLength(3);
    expect(seen.people.every((p) => p.location === null)).toBe(true);
    expect(seen.problem?.code).toBe('helper_old');
  });

  it('stops when Find My never shows its tabs, and still puts the Mac back', async () => {
    const { mac, read, elapsed } = setup();
    mac.locked = true;
    mac.slowLists = Number.POSITIVE_INFINITY;
    const seen = await read();
    expect(seen.problem).toEqual({ code: 'no_find_my' });
    expect(mac.ops().filter((o) => o === 'ui.list')).toHaveLength(16);
    // Eight seconds for the tabs, and a moment to see the Mac lock.
    expect(elapsed()).toBe(8500);
    expect(mac.ops().slice(-3)).toEqual(['ui.quit', 'keys', 'status']);
    expect(mac.locked).toBe(true);
  });

  it('locks the Mac again when the unlock may have happened though it didn’t answer', async () => {
    const { mac, read } = setup();
    mac.locked = true;
    mac.unlockTimesOut = true;
    expect((await read()).problem?.code).toBe('timeout');
    expect(mac.ops()).toEqual(['status', 'unlock', 'keys', 'status']);
    expect(mac.locked).toBe(true);
  });

  it('says no_find_my when the Mac has no Find My', async () => {
    const { mac, read } = setup();
    mac.noApp = true;
    expect((await read()).problem?.code).toBe('no_find_my');
  });

  it('reads at most once in two minutes, and again after', async () => {
    const { mac, store, read, later } = setup();
    await read();
    const steps = mac.steps.length;
    later(90_000);
    expect(store.refresh(mac, 'studio', ACTOR, 'Studio').reading).toBe(false);
    await store.idle('studio');
    expect(mac.steps).toHaveLength(steps);
    later(31_000);
    expect(store.refresh(mac, 'studio', ACTOR, 'Studio').reading).toBe(true);
    await store.idle('studio');
    expect(mac.steps.length).toBeGreaterThan(steps);
  });

  it('runs one job at a time on a Mac: a read in line isn’t doubled, an exact picture is taken in the same go', async () => {
    const { mac, store, read, later } = setup();
    allNew(mac);
    mac.locked = true;
    await read();
    later(3 * MIN);
    const mara = findMyPersonId('Mara Visser');
    let open = () => {};
    mac.gate = new Promise((resolve) => {
      open = resolve;
    });
    const before = mac.steps.length;
    expect(store.refresh(mac, 'studio', ACTOR, 'Studio').reading).toBe(true);
    expect(store.refresh(mac, 'studio', ACTOR, 'Studio').reading).toBe(true);
    expect(store.exact(mac, 'studio', mara, ACTOR, 'Studio').exact).toMatchObject({
      person: mara,
      state: 'taking',
    });
    expect(store.exact(mac, 'studio', mara, ACTOR, 'Studio').exact?.state).toBe('taking');
    open();
    mac.gate = null;
    await store.idle('studio');
    expect(mac.maxInFlight).toBe(1);
    const ops = mac.steps.slice(before).map((s) => String(s.op));
    // One read and then one picture, with the Mac unlocked once for both and locked after the last.
    for (const once of ['unlock', 'ui.open', 'look', 'ui.quit', 'keys', 'map.geocode'])
      expect(
        ops.filter((o) => o === once),
        once,
      ).toHaveLength(1);
    expect(ops.indexOf('look')).toBeLessThan(ops.indexOf('ui.quit'));
    expect(mac.locked).toBe(true);
    expect(store.view('studio')).toMatchObject({ reading: false, exact: { state: 'ready' } });
  });

  it('forgets everything an hour after the last look, never while someone keeps looking', async () => {
    const { store, read, later } = setup();
    await read();
    later(50 * MIN);
    expect(store.view('studio').people).toHaveLength(3);
    later(50 * MIN);
    expect(store.view('studio').people).toHaveLength(3);
    later(61 * MIN);
    store.sweep();
    expect(store.view('studio')).toEqual({
      server: 'studio',
      reading: false,
      readAt: null,
      problem: null,
      people: [],
      exact: null,
    });
  });
});

describe('a Find My connection’s reads', () => {
  it('tell whoever listens after a read that worked, and never after one that didn’t', async () => {
    const { mac, store, read, later } = setup();
    const told: { server: string; places: (string | null)[] }[] = [];
    const stop = store.onRead((server, people) => told.push({ server, places: people.map((p) => p.place) }));
    await read();
    expect(told).toEqual([{ server: 'studio', places: ['Home', 'Lelystad', null] }]);
    mac.idle = 5;
    later(3 * MIN);
    expect((await read()).problem?.code).toBe('in_use');
    expect(told).toHaveLength(1);
    stop();
  });

  it('keep what was read while the Mac is read in the background, and a background read isn’t a look', async () => {
    const { mac, store, later } = setup();
    store.hold(['Studio']);
    store.refresh(mac, 'studio', ACTOR, 'Studio', { look: false });
    await store.idle('studio');
    later(3 * 60 * MIN);
    store.sweep();
    expect(store.peek('studio')?.people).toHaveLength(3);
    // Once it isn't, the hour after the last look applies: the background read wasn't one.
    store.hold([]);
    store.sweep();
    expect(store.peek('studio')).toBeNull();
  });
});

describe('the exact picture', () => {
  it('cuts Find My’s map of the person from the screen, zoomed in, and keeps it ten minutes', async () => {
    const { mac, store, read, later } = setup();
    await read();
    mac.locked = true;
    const before = mac.steps.length;
    const mara = findMyPersonId('Mara Visser');
    store.exact(mac, 'studio', mara, ACTOR, 'Studio');
    await store.idle('studio');
    const steps = mac.steps.slice(before);
    expect(steps.filter((s) => s.op === 'ui.press' && s.name === 'Zoom in')).toHaveLength(2);
    expect(steps.find((s) => s.op === 'ui.press' && s.role === 'button')?.name).toBe('Mara Visser ·');
    expect(steps.find((s) => s.op === 'look')).toEqual({
      op: 'look',
      crop: { x: 600, y: 120, w: 1800, h: 1200 },
      format: 'jpeg',
      max_w: 1280,
    });
    expect(steps.slice(-3).map((s) => s.op)).toEqual(['ui.quit', 'keys', 'status']);
    expect(mac.locked).toBe(true);

    const seen = store.view('studio');
    expect(seen.exact).toEqual({
      person: mara,
      state: 'ready',
      takenAt: expect.any(String),
      problem: null,
      when: 'Now',
      seen: { at: expect.any(String), withinS: 60 },
    });
    const pic = HostFindMyPicture.parse(store.picture('studio', mara, 'Studio'));
    expect(pic).toMatchObject({ person: mara, imageB64: 'ZmluZG15', format: 'jpeg', w: 1280, h: 853 });

    later(11 * MIN);
    expect(() => store.picture('studio', mara, 'Studio')).toThrow(/gone/);
    expect(store.view('studio').exact).toBeNull();
  });

  it('never keeps a picture that wasn’t cut: an agent that sends the whole screen is too old', async () => {
    const { mac, store, read } = setup();
    await read();
    mac.crops = false;
    const mara = findMyPersonId('Mara Visser');
    store.exact(mac, 'studio', mara, ACTOR, 'Studio');
    await store.idle('studio');
    expect(store.view('studio').exact).toMatchObject({ state: 'failed', problem: { code: 'helper_old' } });
    expect(() => store.picture('studio', mara, 'Studio')).toThrow();
  });

  it('fails, not waits, when a read in between no longer has the person', async () => {
    const { mac, store, read, later } = setup();
    await read();
    later(3 * MIN);
    const noor = findMyPersonId('Noor Visser');
    let open = () => {};
    mac.gate = new Promise((resolve) => {
      open = resolve;
    });
    store.refresh(mac, 'studio', ACTOR, 'Studio');
    store.exact(mac, 'studio', noor, ACTOR, 'Studio');
    mac.people = mac.people.filter((p) => p.name !== 'Noor Visser');
    open();
    mac.gate = null;
    await store.idle('studio');
    expect(store.view('studio').exact).toMatchObject({
      person: noor,
      state: 'failed',
      problem: { code: 'not_found' },
    });
  });

  it('waits no longer once someone is back at the Mac, and never moves their window aside', async () => {
    const { mac, store, read, elapsed } = setup();
    await read();
    const ruben = findMyPersonId('Ruben Visser');
    /** Takes Ruben's picture, whose location is old; someone uses the Mac from the wait's second look on. */
    const take = async (theirs: string | null) => {
      Object.assign(mac, { idle: 600, inFront: null });
      let looks = 0;
      mac.before = (step) => {
        if (step.op === 'status' && ++looks === 3) Object.assign(mac, { idle: 0, inFront: theirs });
      };
      const [from, step] = [elapsed(), mac.steps.length];
      store.exact(mac, 'studio', ruben, ACTOR, 'Studio');
      await store.idle('studio');
      expect(elapsed() - from).toBeLessThan(8000);
      expect(mac.ops().slice(step)).not.toContain('ui.focus');
      return store.view('studio').exact;
    };
    // Find My is still in front: the picture is what it showed.
    expect(await take(null)).toMatchObject({ state: 'ready', when: '5 min ago' });
    // They opened something: that stays where it is, and the picture says why there is none.
    expect(await take('com.apple.finder')).toMatchObject({ state: 'failed', problem: { code: 'in_use' } });
  });

  it('is only for someone Whombat read', async () => {
    const { mac, store, read } = setup();
    expect(() => store.exact(mac, 'studio', findMyPersonId('Mara Visser'), ACTOR, 'Studio')).toThrow(
      /Read it again/,
    );
    await read();
    expect(() => store.exact(mac, 'studio', findMyPersonId('Somebody Else'), ACTOR, 'Studio')).toThrow();
  });
});

describe('the map', () => {
  it('pins everyone with a place in the page’s theme, names their spots and leaves out who falls outside', async () => {
    const { mac, store, read } = setup();
    await read();
    const map = HostFindMyMap.parse(
      await store.map(mac, 'studio', { w: 600, h: 400, dark: true }, ACTOR, 'Studio'),
    );
    expect(mac.steps.at(-1)).toEqual({
      op: 'map.snapshot',
      format: 'jpeg',
      pins: [
        { lat: 52.3765, lon: 4.8962 },
        { lat: 52.5085, lon: 5.4752 },
      ],
      w: 600,
      h: 400,
      scale: 2,
      dark: true,
    });
    expect(map).toMatchObject({ server: 'studio', w: 1200, h: 800, lat: 52.44, lon: 5.18, spanM: 30_000 });
    expect(map.points).toEqual([{ person: findMyPersonId('Mara Visser'), x: 10, y: 20 }]);
  });

  it('answers the same picture for a minute, and draws again after it or for another view', async () => {
    const { mac, store, read, later } = setup();
    await read();
    const q = { w: 600, h: 400 };
    await store.map(mac, 'studio', q, ACTOR, 'Studio');
    await store.map(mac, 'studio', q, ACTOR, 'Studio');
    expect(mac.ops().filter((o) => o === 'map.snapshot')).toHaveLength(1);
    await store.map(mac, 'studio', { ...q, lat: 52.4, lon: 5.0, spanM: 5000 }, ACTOR, 'Studio');
    expect(mac.steps.at(-1)).toMatchObject({ lat: 52.4, lon: 5.0, span_m: 5000 });
    later(61_000);
    await store.map(mac, 'studio', q, ACTOR, 'Studio');
    expect(mac.ops().filter((o) => o === 'map.snapshot')).toHaveLength(3);
  });

  it('needs someone with a place, unless it is asked where to look', async () => {
    const { mac, store } = setup();
    await expect(store.map(mac, 'studio', { w: 600, h: 400 }, ACTOR, 'Studio')).rejects.toThrow(/place/);
    const map = await store.map(
      mac,
      'studio',
      { w: 600, h: 400, lat: 52, lon: 5, spanM: 9000 },
      ACTOR,
      'Studio',
    );
    expect(map.points).toEqual([]);
  });
});

describe('the process’s Find My store', () => {
  it('forgets on time through the server’s housekeeping, which stops it on shutdown', async () => {
    const log = { warn: () => undefined };
    const housekeeping = new Housekeeping(() => log, 1e9);
    const services = { clock: () => new Date(), log, housekeeping };
    const store = findMyFor(services);
    expect(findMyFor(services)).toBe(store);
    expect(housekeeping.jobs().map((j) => j.name)).toEqual(['find my forget']);
    await housekeeping.close(0);
  });
});

describe('a location that comes in late', () => {
  it('is waited for: the read chooses someone and reads their row again once it got newer', async () => {
    const { mac, store, read, elapsed } = setup();
    const ruben = mac.people[1];
    if (!ruben) throw new Error('no Ruben');
    ruben.answers = {
      after: 6000,
      row: ['8 km', 'Dronten', 'Now'],
      chosen: ['8 km', 'Havenweg 3, Dronten', 'Now'],
    };
    mac.places['Havenweg 3, Dronten'] = { lat: 52.53, lon: 5.72, accuracy_m: 100 };
    const told: (string | null)[][] = [];
    store.onRead((_, people) => told.push(people.map((p) => p.address)));
    const seen = await read();
    expect(seen.people[1]).toMatchObject({
      address: 'Havenweg 3, Dronten',
      when: 'Now',
      location: { lat: 52.53, lon: 5.72 },
      spot: 'street',
    });
    // Everything about them is one row: its own time, and how old the location was then.
    expect(seen.people[1]?.seen?.at).toBe(seen.people[1]?.rowAt);
    expect(elapsed()).toBeLessThan(20_000);
    // Whoever compares places hears of the read once, with the newer location.
    expect(told).toEqual([['Damrak 1, Amsterdam', 'Havenweg 3, Dronten', null]]);
    expect(store.facts()[0]?.read).toMatchObject({
      people: 3,
      streets: 2,
      waited: 1,
      late: 1,
      problem: null,
    });
  });

  it('is never mistaken for one because a chosen row words things its own way', async () => {
    const { mac, store, read } = setup();
    // The list says the town, the chosen row a label and another way to say how long ago.
    mac.people = ['Mara', 'Ruben', 'Noor'].map((name, i) => ({
      name: `${name} Visser`,
      row: ['5,5 km', 'Lelystad', '4 min ago'],
      chosen: ['Office', '5,5 km', `Kade ${i + 1}, Lelystad`, '4 minutes ago'],
    }));
    const told: (string | null)[][] = [];
    store.onRead((_, people) => told.push(people.map((p) => p.place)));
    const seen = await read();
    expect(seen.people.map((p) => [p.place, p.address])).toEqual([
      ['Lelystad', 'Kade 1, Lelystad'],
      ['Lelystad', 'Kade 2, Lelystad'],
      ['Lelystad', 'Kade 3, Lelystad'],
    ]);
    // Automations compare places by the list's words, as they always did.
    expect(told).toEqual([['Lelystad', 'Lelystad', 'Lelystad']]);
    expect(store.facts()[0]?.read).toMatchObject({ waited: 3, late: 0 });
    // Everyone was chosen once: nobody's row looked newer.
    const rows = mac.steps.filter((s) => s.op === 'ui.press' && s.role === 'button');
    expect(rows).toHaveLength(3);
  });

  it('shows what is known while it waits, and stops waiting after ten seconds', async () => {
    const { mac, store, elapsed } = setup();
    const during: (string | null)[] = [];
    mac.before = (step) => {
      if (step.op !== 'status') return;
      const seen = store.peek('studio');
      if (seen?.reading && seen.people.length) during.push(seen.people[1]?.when ?? null);
    };
    store.refresh(mac, 'studio', ACTOR, 'Studio');
    await store.idle('studio');
    expect(during.length).toBeGreaterThan(5);
    expect(new Set(during)).toEqual(new Set(['5 min ago']));
    expect(elapsed()).toBeLessThan(16_000);
    const seen = store.view('studio');
    expect(seen).toMatchObject({ reading: false, problem: null });
    // Five minutes old when it was read, whatever the time is now.
    const ruben = seen.people[1];
    expect(Date.parse(ruben?.rowAt ?? '') - Date.parse(ruben?.seen?.at ?? '')).toBe(5 * MIN);
  });

  it('holds a busy Mac no longer than that either, for a read or a picture', async () => {
    const { mac, store, read, later, elapsed } = setup();
    // Each time it is asked how it is, it takes three seconds to say.
    mac.before = (step) => {
      if (step.op === 'status') later(3000);
    };
    expect((await read()).people[1]?.when).toBe('5 min ago');
    expect(elapsed()).toBeLessThan(20_000);
    const from = elapsed();
    store.exact(mac, 'studio', findMyPersonId('Ruben Visser'), ACTOR, 'Studio');
    await store.idle('studio');
    expect(store.view('studio').exact).toMatchObject({ state: 'ready', when: '5 min ago' });
    expect(elapsed() - from).toBeLessThan(20_000);
  });

  it('is waited for less in the background once a phone didn’t answer three times: every fourth read', async () => {
    const { mac, store, later } = setup();
    store.hold(['studio']);
    const background = async () => {
      later(15 * MIN);
      store.refresh(mac, 'studio', ACTOR, 'Studio', { look: false });
      await store.idle('studio');
      return store.facts()[0]?.read?.waited;
    };
    const waited: (number | undefined)[] = [];
    for (let i = 0; i < 9; i++) waited.push(await background());
    expect(waited).toEqual([1, 1, 1, 0, 1, 0, 0, 0, 1]);
    // Someone who looks gets the wait whatever the background gave up on.
    later(15 * MIN);
    store.refresh(mac, 'studio', ACTOR, 'Studio');
    await store.idle('studio');
    expect(store.facts()[0]?.read?.waited).toBe(1);
  });

  it('is worth no read that already has everyone: a step that fails while it waits ends the wait', async () => {
    const { mac, read, warned } = setup();
    const answer = mac.call.bind(mac);
    let lists = 0;
    mac.call = async (req) => {
      const { op } = (req.body ?? {}) as { op?: string };
      if (op === 'ui.list' && ++lists > 5) return { ok: false, op, code: 'timeout', message: '' } as never;
      return answer(req);
    };
    const seen = await read();
    expect(seen.problem).toBeNull();
    expect(seen.people.map((p) => p.address)).toEqual([
      'Damrak 1, Amsterdam',
      'Stationsplein 2, Lelystad',
      null,
    ]);
    expect(warned).toEqual([]);
  });

  it('gives the Mac back at once to someone who comes back to it', async () => {
    const { mac, read, elapsed } = setup();
    let lists = 0;
    mac.before = (step) => {
      // Their hand is on the mouse from the fifth list on.
      if (step.op === 'ui.list' && ++lists === 6) mac.idle = 0;
    };
    const seen = await read();
    expect(seen.problem).toBeNull();
    expect(seen.people[1]?.when).toBe('5 min ago');
    expect(elapsed()).toBeLessThan(8000);
  });
});

describe('who is who', () => {
  it('two people of one name are listed and nothing more: no street, no picture, nobody told', async () => {
    const { mac, store, read } = setup();
    mac.people = [
      { name: 'Sam Visser', row: ['5 km', 'Lelystad', 'Now'] },
      { name: 'Sam Visser', row: ['9 km', 'Dronten', 'Now'] },
      {
        name: 'Mara Visser',
        row: ['Nearby', 'Home', 'Now'],
        chosen: ['Home', 'Nearby', 'Damrak 1, Amsterdam', 'Now'],
      },
    ];
    const told: string[][] = [];
    store.onRead((_, people) => told.push(people.map((p) => p.name)));
    const seen = await read();
    expect(seen.people.map((p) => [p.name, p.place, p.address, p.ambiguous ?? false])).toEqual([
      ['Sam Visser', 'Lelystad', null, true],
      ['Sam Visser', 'Dronten', null, true],
      ['Mara Visser', 'Home', 'Damrak 1, Amsterdam', false],
    ]);
    const ids = seen.people.map((p) => p.id);
    expect(new Set(ids).size).toBe(3);
    // Whatever was kept for the one Sam there was before belongs to neither.
    expect(ids).not.toContain(findMyPersonId('Sam Visser'));
    expect(told).toEqual([['Mara Visser']]);
    expect(() => store.exact(mac, 'studio', ids[0] ?? '', ACTOR, 'Studio')).toThrow(
      /more than one Sam Visser/,
    );
    expect(mac.steps.some((s) => s.op === 'ui.press' && String(s.name).startsWith('Sam'))).toBe(false);
  });

  it('a pressed row counts only when it is the person’s own', async () => {
    const { mac, read } = setup();
    mac.people = [
      { name: 'Sam', row: ['5 km', 'Lelystad', 'Now'], chosen: ['Kade 1, Lelystad', 'Now'] },
      { name: 'Sam Visser', row: ['9 km', 'Dronten', 'Now'], chosen: ['Havenweg 3, Dronten', 'Now'] },
    ];
    // Sam leaves the list between the list and the press: “Sam” would then press Sam Visser.
    mac.before = (step) => {
      if (step.op === 'ui.press' && step.name === 'Sam ·')
        mac.people = mac.people.filter((p) => p.name !== 'Sam');
    };
    const seen = await read();
    expect(seen.people.find((p) => p.name === 'Sam')).toMatchObject({ place: 'Lelystad', address: null });
    expect(seen.people.find((p) => p.name === 'Sam Visser')?.address).toBe('Havenweg 3, Dronten');
  });

  it('a row is found by its name on a real Mac, whatever became of the spaces in it', async () => {
    // The hosts service leaves no-break spaces out, or makes them plain ones; the Mac still has them.
    for (const spaces of ['', ' ']) {
      const { mac, store, read } = setup();
      allNew(mac);
      mac.spaces = spaces;
      mac.people.push({ name: 'Mara', row: ['Lelystad', 'Now'], chosen: ['Kade 1, Lelystad', 'Now'] });
      const seen = await read();
      expect(seen.people.map((p) => p.address)).toEqual([
        'Damrak 1, Amsterdam',
        'Stationsplein 2, Lelystad',
        null,
        'Kade 1, Lelystad',
      ]);
      // Each was pressed once: a press that finds nothing would come before one that does.
      const rows = mac.steps.filter((s) => s.op === 'ui.press' && s.role === 'button');
      expect(rows.map((s) => s.name)).toEqual(['Mara Visser ·', 'Ruben Visser ·', 'Mara ·']);
      expect(store.facts()[0]?.read).toMatchObject({
        wasInFront: false,
        people: 4,
        chosen: 3,
        aged: 3,
        streets: 3,
      });
      // Find My open already, and the last thing anyone used.
      mac.running = true;
      store.refresh(mac, 'studio', ACTOR, 'Studio', { freshMs: 0 });
      await store.idle('studio');
      expect(store.facts()[0]?.read?.wasInFront).toBe(true);
    }
  });

  it('a row that holds someone else’s whole name is passed over for their own', async () => {
    const { mac, read } = setup();
    mac.people = [
      { name: 'Big Sam', row: ['9 km', 'Dronten', 'Now'], chosen: ['Havenweg 3, Dronten', 'Now'] },
      { name: 'Sam', row: ['5 km', 'Lelystad', 'Now'], chosen: ['Kade 1, Lelystad', 'Now'] },
    ];
    expect((await read()).people.map((p) => [p.name, p.address])).toEqual([
      ['Big Sam', 'Havenweg 3, Dronten'],
      ['Sam', 'Kade 1, Lelystad'],
    ]);
  });
});

describe('someone abroad', () => {
  /** Ruben in another country: the list has the town and the country, the chosen row what `street` says. */
  const abroad = (street: string, when = '5 min ago') => ({
    name: 'Ruben Visser',
    row: ['210 km', 'Cologne, Germany', when],
    chosen: ['210 km', street, when],
  });

  it('is shown at the street they were chosen for, looked up in that country', async () => {
    const { mac, store, read, later } = setup();
    // The last one chosen stays chosen while the read waits, and says the same all the time: no other location.
    for (const [street, address] of [
      ['Domstraße, Cologne', 'Domstraße, Cologne, Germany'],
      ['Dorfstraße, Hürth', 'Dorfstraße, Hürth, Germany'],
    ] as const) {
      mac.people = [abroad(street)];
      mac.places = { [address]: { lat: 50.94, lon: 6.96, accuracy_m: 100 } };
      later(3 * MIN);
      expect((await read()).people[0]).toMatchObject({
        place: 'Cologne, Germany',
        address,
        when: '5 min ago',
        location: { lat: 50.94, lon: 6.96 },
        spot: 'street',
      });
      expect(store.facts()[0]?.read).toMatchObject({ chosen: 1, streets: 1, waited: 1, late: 0 });
    }
  });

  it('has no street when Find My names only the town, and says so', async () => {
    const { mac, store, read } = setup();
    mac.people = [abroad('Cologne, Germany')];
    mac.places = { 'Cologne, Germany': { lat: 50.94, lon: 6.96, accuracy_m: 100 } };
    expect((await read()).people[0]).toMatchObject({
      place: 'Cologne, Germany',
      address: null,
      spot: 'place',
    });
    expect(store.facts()[0]?.read).toMatchObject({ chosen: 1, streets: 0, spots: 1 });
  });

  it('is where they went when a newer location comes in', async () => {
    const { mac, store, read } = setup();
    mac.people = [
      {
        ...abroad('Domstraße, Cologne'),
        answers: {
          after: 5000,
          row: ['190 km', 'Bonn, Germany', 'Now'],
          chosen: ['190 km', 'Rheinweg, Bonn', 'Now'],
        },
      },
    ];
    expect((await read()).people[0]).toMatchObject({ address: 'Rheinweg, Bonn, Germany', when: 'Now' });
    expect(store.facts()[0]?.read).toMatchObject({ waited: 1, late: 1 });
  });
});

describe('a location without an address', () => {
  const NONE = 'Address unavailable';
  const lelystad = (when: string) => ({
    row: ['5 km', 'Lelystad', when],
    chosen: ['5 km', 'Stationsplein 2, Lelystad', when],
  });
  const unnamed = (when: string) => ({ row: ['5 km', NONE, when], chosen: ['5 km', NONE, when] });

  it('is waited for, and is where they are once Find My found it', async () => {
    const { mac, store, read } = setup();
    mac.people = [{ name: 'Ruben Visser', ...unnamed('Now'), answers: { after: 4000, ...lelystad('Now') } }];
    expect((await read()).people[0]).toMatchObject({
      address: 'Stationsplein 2, Lelystad',
      when: 'Now',
      spot: 'street',
    });
    expect(store.facts()[0]?.read).toMatchObject({ waited: 1, late: 1, streets: 1 });
  });

  it('is said as Find My says it, compared with nothing, never looked up, and still has a picture', async () => {
    const { mac, store, read } = setup();
    mac.people = [{ name: 'Ruben Visser', ...unnamed('Now') }];
    const told: unknown[] = [];
    store.onRead((_, people) => told.push(...people.map((p) => [p.place, p.address, p.location])));
    expect((await read()).people[0]).toMatchObject({
      place: NONE,
      address: null,
      location: null,
      when: 'Now',
    });
    expect(told).toEqual([[null, null, null]]);
    expect(mac.steps.filter((s) => s.op === 'map.geocode')).toEqual([]);
    store.exact(mac, 'studio', findMyPersonId('Ruben Visser'), ACTOR, 'Studio');
    await store.idle('studio');
    expect(store.view('studio').exact?.state).toBe('ready');
  });

  it('takes nothing away from the street of a moment ago', async () => {
    const { mac, store, read } = setup();
    mac.people = [
      { name: 'Mara Visser', row: ['Home', 'Now'], chosen: ['Home', 'Damrak 1, Amsterdam', 'Now'] },
      { name: 'Ruben Visser', ...lelystad('5 min ago'), answers: { after: 3000, ...unnamed('Now') } },
      { name: 'Noor Visser', ...lelystad('9 min ago'), answers: { after: 3000, ...unnamed('Now') } },
    ];
    const seen = await read();
    expect(seen.people.map((p) => [p.address, p.when])).toEqual([
      ['Damrak 1, Amsterdam', 'Now'],
      ['Stationsplein 2, Lelystad', '5 min ago'],
      ['Stationsplein 2, Lelystad', '9 min ago'],
    ]);
    expect(store.facts()[0]?.read).toMatchObject({ late: 0 });
  });
});

describe('putting the Mac back', () => {
  it('looks whether the Mac locked, tries again, and says so when it didn’t', async () => {
    const { mac, store, read, warned, later } = setup();
    allNew(mac);
    mac.locked = true;
    mac.lockIgnored = 2;
    expect((await read()).leftUnlocked).toBeUndefined();
    expect(mac.locked).toBe(true);
    expect(mac.ops().filter((o) => o === 'keys')).toHaveLength(3);

    mac.lockIgnored = 100;
    later(3 * MIN);
    const seen = await read();
    expect(seen.problem).toBeNull();
    expect(seen.leftUnlocked).toBeDefined();
    expect(warned.at(-1)).toEqual({ server: 'studio', code: 'open' });

    // Every minute it tries again, and once it worked there is nothing left to say.
    mac.lockIgnored = 0;
    later(MIN);
    store.lockLeft();
    await store.settled('studio');
    expect(mac.locked).toBe(true);
    expect(store.view('studio').leftUnlocked).toBeUndefined();
  });

  it('leaves a Mac it couldn’t lock to whoever uses it since', async () => {
    const { mac, store, read, later } = setup();
    allNew(mac);
    mac.locked = true;
    mac.lockIgnored = 100;
    expect((await read()).leftUnlocked).toBeDefined();
    mac.lockIgnored = 0;
    later(5 * MIN);
    mac.idle = 10;
    const keys = mac.ops().filter((o) => o === 'keys').length;
    store.lockLeft();
    await store.settled('studio');
    expect(mac.ops().filter((o) => o === 'keys')).toHaveLength(keys);
    expect(store.view('studio').leftUnlocked).toBeUndefined();
  });

  it('leaves a Mac alone when macOS doesn’t say whether anyone is at it', async () => {
    const { mac, read } = setup();
    mac.idle = null;
    const seen = await read();
    expect(seen.problem?.code).toBe('busy');
    expect(mac.ops()).toEqual(['status', 'status']);
    // It often says so the second time, and a locked Mac is nobody's.
    mac.before = () => {
      mac.idle = mac.steps.filter((s) => s.op === 'status').length % 2 ? null : 600;
    };
    expect((await read()).problem).toBeNull();
  });

  it('puts the Mac back when Whombat stops in the middle of a read', async () => {
    const { mac, store } = setup();
    mac.locked = true;
    let closed: Promise<void> | null = null;
    mac.before = (step) => {
      if (step.op === 'ui.press') closed ??= store.close();
    };
    store.refresh(mac, 'studio', ACTOR, 'Studio');
    await store.idle('studio');
    await closed;
    expect(mac.locked).toBe(true);
    expect(mac.running).toBe(false);
    // Nothing new starts after it.
    const steps = mac.steps.length;
    store.refresh(mac, 'studio', ACTOR, 'Studio');
    await store.idle('studio');
    expect(mac.steps).toHaveLength(steps);
  });
});

describe('pictures of more than one person', () => {
  it('are each their own: one asked for later never takes the place of the first', async () => {
    const { mac, store, read } = setup();
    allNew(mac);
    await read();
    const [mara, ruben] = [findMyPersonId('Mara Visser'), findMyPersonId('Ruben Visser')];
    store.exact(mac, 'studio', mara, ACTOR, 'Studio');
    const asked = HostFindMy.parse(store.exact(mac, 'studio', ruben, ACTOR, 'Studio'));
    expect(asked.exact?.person).toBe(ruben);
    expect(asked.exacts?.map((x) => [x.person, x.state])).toEqual([
      [mara, 'taking'],
      [ruben, 'taking'],
    ]);
    await store.idle('studio');
    expect(store.view('studio').exacts?.map((x) => x.state)).toEqual(['ready', 'ready']);
    expect(store.picture('studio', mara, 'Studio').person).toBe(mara);
    expect(store.picture('studio', ruben, 'Studio').person).toBe(ruben);
  });

  it('go once Find My has no location for someone any more', async () => {
    const { mac, store, read, later } = setup();
    allNew(mac);
    await read();
    const mara = findMyPersonId('Mara Visser');
    store.exact(mac, 'studio', mara, ACTOR, 'Studio');
    await store.idle('studio');
    expect(store.picture('studio', mara, 'Studio').person).toBe(mara);
    later(3 * MIN);
    if (mac.people[0]) mac.people[0] = { name: 'Mara Visser', row: ['No location found'] };
    const seen = await read();
    expect(seen.exact).toMatchObject({ person: mara, state: 'failed', problem: { code: 'not_found' } });
    expect(() => store.picture('studio', mara, 'Studio')).toThrow(/gone/);
  });

  it('are never kept when another app stays in front of Find My', async () => {
    const { mac, store, read } = setup();
    allNew(mac);
    await read();
    const mara = findMyPersonId('Mara Visser');
    // It opened behind another app: asked to come forward once, it does.
    mac.before = (step) => {
      if (step.op === 'ui.open') mac.inFront = 'com.apple.finder';
    };
    store.exact(mac, 'studio', mara, ACTOR, 'Studio');
    await store.idle('studio');
    expect(store.view('studio').exact?.state).toBe('ready');
    expect(mac.ops().filter((o) => o === 'ui.focus')).toHaveLength(1);

    mac.comesForward = false;
    store.exact(mac, 'studio', mara, ACTOR, 'Studio');
    await store.idle('studio');
    expect(store.view('studio').exact).toMatchObject({ state: 'failed', problem: { code: 'failed' } });
    expect(() => store.picture('studio', mara, 'Studio')).toThrow();
  });
});
