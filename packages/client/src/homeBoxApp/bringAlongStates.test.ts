/**
 * Every state of a run has a way out and says what is so: a try that is called off, an offer that is old, a clock that is off,
 * a yes that ended, a box that is busy, and somebody else signing in.
 */
import { PEOPLE } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import {
  bringAlongWords,
  bringDoneText,
  bringGroups,
  bringMayAgain,
  bringOffers,
  bringWay,
  matchBring,
} from './bringAlong';
import { type FakeBringConnection, FAKE_BRING_CONNECTIONS as HAS } from './fakeBringAlong';
import { type BringBetween, type BringWorld, bringWorld } from './fakeBringWorld';

const w = bringAlongWords('en');
const away = () => new HomeBoxV2Error({ code: 'unreachable', since: '2026-12-23T09:00:00Z' });
const setup = (ask: { call: string; action: string | undefined }, action: string) =>
  ask.call === 'connections.setup' && ask.action === action;
const _w = bringAlongWords('en');
const tick = (ms = 5) => new Promise((done) => setTimeout(done, ms));
/** Holds the first call it is about until it is let go. */
function hold(which: (ask: Parameters<BringBetween>[0]) => boolean) {
  let letGo = () => {};
  let held = false;
  const between: BringBetween = async (ask) => {
    if (!held && which(ask)) {
      held = true;
      await new Promise<void>((done) => {
        letGo = done;
      });
    }
    return ask.go();
  };
  return { between, go: () => letGo(), isHeld: () => held };
}

describe('somebody else on the same connection', () => {
  it('sees nothing of the one before, and what they switch is theirs', async () => {
    const at = bringWorld({ has: [HAS.victron, HAS.protect] });
    await at.choose({ on: true, handled: [] });
    await at.run.start({ whombat: at.whombat, items: (await at.read()).slice(0, 1) });
    at.run.use({ homeName: 'Linden Lane', passkeys: { platform: null } });
    expect(at.run.state().rows).toHaveLength(1);
    // The connection drops for a moment: that is still the same person.
    at.signIn(null);
    expect(at.run.state().rows).toHaveLength(1);
    at.signIn(PEOPLE.ines.person);
    expect(at.run.state()).toEqual({ phase: 'idle', prompt: false, problem: null, rows: [], offer: null });
    expect(await at.run.undo('con_victron')).toBe(false);
    expect(await at.has()).toEqual(['c-victron']);
    await at.run.remember(at.whombat, { on: false });
    expect((await at.remembered())?.on).toBe(false);
    at.signIn(PEOPLE.mara.person);
    expect(at.run.state().rows).toEqual([]);
  });

  it('isn’t who a run of the one before goes on for', async () => {
    const stuck = hold((ask) => setup(ask, 'begin'));
    const at = bringWorld({ has: [HAS.protect], between: stuck.between });
    const run = at.start();
    while (!stuck.isHeld()) await tick();
    at.signIn(PEOPLE.ines.person);
    expect(at.run.state().phase).toBe('idle');
    at.signIn(PEOPLE.mara.person);
    // Mara is back, but what she began before somebody else was here isn't.
    expect(at.run.state().phase).toBe('idle');
    stuck.go();
    await run;
    expect(at.calls('whombat')).toEqual(['bring.begin']);
    expect(await at.has()).toEqual([]);
    expect(at.run.state().rows).toEqual([]);
  });
});

const greenhouse = (at: BringWorld) => at.run.state().rows.find((r) => r.item.name === 'Greenhouse');

describe('an ESPHome device that stopped halfway', () => {
  it('is one step left, with its devices to choose, and never “Home has it already”', async () => {
    let lost = true;
    const at = bringWorld({
      has: [HAS.esphome],
      between: async (ask) => {
        if (lost && ask.call === 'push.setup') throw away();
        return ask.go();
      },
    });
    const [item] = await at.read();
    if (!item) throw new Error('no item');
    await at.run.start({ whombat: at.whombat, items: [item] });
    const row = greenhouse(at);
    expect(row).toMatchObject({
      is: 'step',
      step: 'devices',
      home: expect.any(String),
      undo: { problem: null },
    });
    expect(row && bringWay(row)).toEqual({ to: 'connection', connection: row?.home });
    lost = false;
    // A later look, by the list Home has anyway, says the same.
    const [now] = await at.read();
    expect(now).toMatchObject({ is: 'step', step: 'devices', home: row?.home });
    const calls = at.calls('home');
    expect(calls.filter((c) => c.startsWith('push.setup')).length).toBeLessThan(5);
    // And so does another try from a page that didn't look again.
    await at.run.start({ whombat: at.whombat, items: [item] });
    expect(greenhouse(at)).toMatchObject({ is: 'step', step: 'devices', home: row?.home });
  });
});

describe('an ESPHome that can’t say what it has', () => {
  it.each([
    ['sign_in', 'sign_in'],
    ['unreachable', 'not_reached'],
    ['too_old', 'too_old'],
  ] as const)('is there itself, with what to do (%s)', (state, step) => {
    const home = { connections: [], room: new Map([['esphome', true] as const]), single: [] };
    const { candidate } = HAS.esphome;
    const items = matchBring([{ ...candidate, state, devices: [] }], home);
    expect(items).toMatchObject([{ key: 'con_esphome', device: null, name: 'ESPHome', is: 'step', step }]);
    expect(bringGroups(items, (i) => i, w).map((g) => g.title)).toEqual(['ESPHome']);
    expect(bringOffers(items)).toEqual([]);
  });
});

describe('another try', () => {
  async function failed() {
    let lost = true;
    const at = bringWorld({
      has: [HAS.protect, HAS.victron],
      between: async (ask) => {
        if (lost && setup(ask, 'begin')) throw away();
        return ask.go();
      },
    });
    await at.start();
    lost = false;
    expect(at.rows()).toEqual({ 'UniFi Protect': 'home_away', 'Victron Energy': 'came' });
    const items = at.run
      .state()
      .rows.filter(bringMayAgain)
      .map((r) => r.item);
    return { at, items };
  }

  it('leaves everything as it was when it is called off', async () => {
    const { at, items } = await failed();
    const before = at.run.state().rows;
    at.touch.dismissNext();
    await at.run.start({ whombat: at.whombat, items });
    expect(at.run.state()).toMatchObject({ phase: 'touch', prompt: false });
    expect(at.rows()).toEqual({ 'UniFi Protect': 'waiting', 'Victron Energy': 'came' });
    at.run.cancel();
    expect(at.run.state()).toMatchObject({ phase: 'done', rows: before });
    expect(bringDoneText(at.run.state().rows, w)).toBe(
      '1 connection came along from your Whombat. 1 still needs you.',
    );
  });

  it('does too when the Whombat doesn’t answer, or what had to come first didn’t', async () => {
    const { at, items } = await failed();
    const before = at.run.state().rows;
    at.lose({ side: 'whombat', call: 'bring.begin', how: 'drop' });
    await at.run.start({ whombat: at.whombat, items });
    expect(at.run.state()).toMatchObject({ phase: 'done', problem: 'whombat_away', rows: before });
    await at.run.start({ whombat: at.whombat, items, first: async () => false });
    expect(at.run.state()).toMatchObject({ phase: 'done', problem: 'first', rows: before });
    await at.run.start({ whombat: at.whombat, items });
    expect(at.rows()).toEqual({ 'UniFi Protect': 'came', 'Victron Energy': 'came' });
  });

  it('can start from another page while a dismissed prompt still waits', async () => {
    const at = bringWorld({ has: [HAS.protect, HAS.victron] });
    const items = await at.read();
    at.touch.dismissNext();
    await at.run.start({ whombat: at.whombat, items: items.slice(0, 1) });
    expect(at.run.state().phase).toBe('touch');
    expect(await at.run.start({ whombat: at.whombat, items: items.slice(1) })).toBe(true);
    expect(at.rows()).toEqual({ 'Victron Energy': 'came' });
  });
});

describe('what a visit offers', () => {
  const on = { on: true, handled: [] };

  it('is only what isn’t here by the time the Whombat answered', async () => {
    const slow = hold((ask) => ask.call === 'bring.candidates');
    const at = bringWorld({ has: [HAS.protect, HAS.frigate], between: slow.between });
    await at.choose(on);
    const later = at.run.later(at.whombat);
    while (!slow.isHeld()) await tick();
    await at.run.start({ whombat: at.whombat, items: (await at.read()).slice(0, 1) });
    expect(at.rows()).toEqual({ 'UniFi Protect': 'came' });
    slow.go();
    await later;
    expect(at.run.state().offer).toBe(null);
  });

  it('comes after a run that was still going, and brings what takes no login all the same', async () => {
    const slow = hold((ask) => setup(ask, 'begin'));
    const at = bringWorld({ has: [HAS.protect, HAS.victron], between: slow.between });
    await at.choose(on);
    const running = at.run.start({ whombat: at.whombat, items: (await at.read()).slice(0, 1) });
    while (!slow.isHeld()) await tick();
    const later = at.run.later(at.whombat);
    await tick(20);
    slow.go();
    await Promise.all([running, later]);
    expect(at.run.state().rows).toMatchObject([
      { by: 'person', is: 'came' },
      { by: 'itself', is: 'came', item: { family: 'victron' } },
    ]);
  });

  it('goes once the person connected it by hand, or put it away on another device', async () => {
    const at = bringWorld({ has: [HAS.protect] });
    await at.choose(on);
    await at.run.later(at.whombat);
    expect(at.run.state().offer?.items).toHaveLength(1);
    await at.run.offerAgain();
    expect(at.run.state().offer?.items).toHaveLength(1);
    const other = at.tab();
    await other.run.start({ whombat: other.whombat, items: await at.read() });
    await at.run.offerAgain();
    expect(at.run.state().offer).toBe(null);
  });
});

it('keeps what is being undone while another one still comes', async () => {
  let calls = 0;
  let release = () => {};
  const at: BringWorld = bringWorld({
    has: [HAS.victron, HAS.charger],
    between: async (ask) => {
      if (ask.call === 'discovery.addManual' && ++calls === 2)
        await new Promise<void>((done) => {
          release = done;
        });
      return ask.go();
    },
  });
  await at.choose({ on: true, handled: [] });
  const later = at.run.later(at.whombat);
  while (calls < 2) await tick();
  const undone = at.run.undo('con_victron');
  await tick();
  release();
  await Promise.all([later, undone]);
  expect(at.run.state().rows.map((r) => [r.item.key, r.is])).toEqual([
    ['con_victron', 'undone'],
    ['con_victron-evcs', 'came'],
  ]);
});

describe('a yes that ends', () => {
  const nodes: FakeBringConnection = {
    candidate: {
      ...HAS.esphome.candidate,
      devices: Array.from({ length: 32 }, (_, i) => ({
        device: `bd_${String(i).padStart(16, 'a')}`,
        name: `Node ${i + 1}`,
        address: `192.168.4.${100 + i}`,
      })),
    },
    logins: {},
  };

  it('keeps nobody waiting once it is over', async () => {
    const at = bringWorld({ has: [nodes] });
    const items = await at.read();
    const first = async () => {
      at.pass(5 * 60_000);
      return true;
    };
    await at.run.start({ whombat: at.whombat, items, first });
    expect(new Set(Object.values(at.rows()))).toEqual(new Set(['yes_ended']));
    expect(at.passed()).toBe(5 * 60_000);
    expect(at.calls('home').filter((c) => c === 'connections.setup:begin')).toEqual([]);
  });

  it('is looked at before each wait for a busy box', async () => {
    const at = bringWorld({
      has: [HAS.protect],
      between: async (ask) =>
        setup(ask, 'begin') ? { status: 'failed', problem: 'busy', draft: null, triesLeft: null } : ask.go(),
    });
    const first = async () => {
      at.pass(4 * 60_000 + 45_000);
      return true;
    };
    await at.start({ first });
    expect(at.rows()).toEqual({ 'UniFi Protect': 'yes_ended' });
    // Five seconds were left, and the next try would have been in twelve.
    expect(at.passed()).toBeLessThan(4 * 60_000 + 50_000);
  });
});

it('asks a Whombat for no more than three logins for one device when the box is busy', async () => {
  let busy = Number.POSITIVE_INFINITY;
  const at = bringWorld({
    has: [HAS.protect],
    between: async (ask) => {
      if (setup(ask, 'signIn') && busy-- > 0) {
        // As the real one: it opens the login, which uses up the lock, and only then sees that it is busy.
        const { draft } = ask.input as { draft: string };
        return { status: 'failed', problem: 'busy', draft, triesLeft: null };
      }
      return ask.go();
    },
  });
  await at.start();
  expect(at.rows()).toEqual({ 'UniFi Protect': 'busy' });
  const count = (call: string) => at.asked.filter((a) => (a.action ?? a.call) === call).length;
  expect([count('lock'), count('bring.handOver'), count('signIn')]).toEqual([3, 3, 3]);
  // Each with a lock of its own, and more than the box's minute apart in all.
  expect(at.passed()).toBeGreaterThan(60_000);
  busy = 1;
  await at.start();
  expect(at.rows()).toEqual({ 'UniFi Protect': 'came' });
  expect(count('bring.handOver')).toBe(5);
});

describe('a passkey the Whombat has known for less than a day', () => {
  it('brings what takes no login, and leaves the rest a step with the way to fill it in', async () => {
    const at = bringWorld({ has: [HAS.protect, HAS.victron], whombat: { passkeyIsNew: true } });
    await at.choose();
    await at.start({ on: true });
    expect(at.run.state()).toMatchObject({ phase: 'done', problem: null });
    expect(at.rows()).toEqual({ 'UniFi Protect': 'passkey_new', 'Victron Energy': 'came' });
    expect(at.touch.asked).toEqual([]);
    const [row] = at.run.state().rows;
    expect(row && bringWay(row, '/somewhere')).toEqual({
      to: 'connector',
      family: 'c-unifi-protect',
      address: '192.168.4.2',
    });
    // Another try today would end the same, and it isn't handled: a later day brings it.
    expect(row && bringMayAgain(row)).toBe(false);
    expect((await at.remembered())?.handled).toEqual(['con_victron']);
  });
});
