/**
 * Undo never takes more than what came: it knows first and takes away afterwards, for an ESPHome device with its parts, a
 * GX or a charger, and whatever another tab, a routine or the clock did in between.
 */
import type { ConnectionsSetupInput, PushSetupInput } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { type BringRow, bringAlongWords, bringRowView, readBringHome } from './bringAlong';
import { FAKE_BRING_CONNECTIONS as HAS } from './fakeBringAlong';
import { type BringBetween, type BringWorld, bringWorld } from './fakeBringWorld';

const GREENHOUSE = 'con_esphome/bd_greenhouseaaaaaa';
const away = () => new HomeBoxV2Error({ code: 'unreachable', since: '2026-12-23T09:00:00Z' });
const row = (w: BringWorld, key: string) => w.run.state().rows.find((r) => r.item.key === key);
/** One of the Whombat's ESPHome devices comes along, with its four parts. */
async function greenhouse(options: Parameters<typeof bringWorld>[0] = {}) {
  const w = bringWorld({ has: [HAS.esphome], ...options });
  const items = (await w.read()).filter((i) => i.key === GREENHOUSE);
  await w.run.start({ whombat: w.whombat, items });
  expect(row(w, GREENHOUSE)).toMatchObject({ is: 'came', things: 4 });
  const home = row(w, GREENHOUSE)?.home as string;
  return { w, home };
}
async function parts(w: BringWorld) {
  const out = await w.direct.call('push.setup', { action: 'endpoints', family: 'esphome', limit: 50 });
  if (out.status !== 'endpoints') throw new Error('no endpoints');
  return out.endpoints.filter((e) => /Greenhouse/.test(e.name));
}

describe('an ESPHome device', () => {
  it('keeps its parts when the box says it is too late', async () => {
    const { w } = await greenhouse({ boxAhead: 10 * 60_000 });
    // This app waited less long than the box: only the box knows that its half hour is over.
    w.box.session.call = (
      (ask) => (name: string, input: ConnectionsSetupInput) =>
        name === 'connections.setup' && input.action === 'undo'
          ? Promise.resolve({ status: 'refused', why: 'expired', revision: 9 })
          : ask(name as never, input as never)
    )(w.box.session.call.bind(w.box.session)) as never;
    expect(await w.run.undo(GREENHOUSE)).toBe(false);
    expect(row(w, GREENHOUSE)).toMatchObject({ is: 'came', undo: { problem: 'expired' } });
    expect(await parts(w)).toHaveLength(4);
    expect(await w.has()).toEqual(['Greenhouse node']);
  });

  it('stays whole while a routine or scene uses one of its devices, and says which', async () => {
    const { w, home } = await greenhouse();
    w.box.connectionBecame(home, {}, [
      { what: 'routine', name: 'Greenhouse heater' },
      { what: 'scene', name: 'Night' },
    ]);
    expect(await w.run.undo(GREENHOUSE)).toBe(false);
    expect(row(w, GREENHOUSE)).toMatchObject({
      is: 'came',
      undo: { problem: 'in_use', uses: ['Greenhouse heater', 'Night'] },
    });
    expect(await parts(w)).toHaveLength(4);
    expect(await w.has()).toEqual(['Greenhouse node']);
    w.box.connectionBecame(home, {}, []);
    expect(await w.run.undo(GREENHOUSE)).toBe(true);
    expect(await parts(w)).toEqual([]);
    expect(await w.has()).toEqual([]);
  });

  it('stays when the person took more of it into the home since', async () => {
    const { w } = await greenhouse();
    // One part goes out by hand and in again: a device of the person's own choosing now.
    const [one] = await parts(w);
    const change = async (of: Extract<PushSetupInput, { action: 'preview' }>['change']) => {
      const { status, ...at } = await w.direct.call('push.setup', { action: 'summary' });
      if (status !== 'summary' || !('summary' in at)) throw new Error('no summary');
      const { revision } = at.summary;
      const shown = await w.direct.call('push.setup', { action: 'preview', revision, change: of });
      if (shown.status !== 'preview' || !shown.confirm) throw new Error('no preview');
      const { confirm } = shown;
      await w.direct.call('push.setup', { action: 'confirm', confirm, request: `by-hand-${of.kind}-1234` });
    };
    await change({ kind: 'remove', endpoints: [one?.endpoint as string] });
    const found = await w.direct.call('push.setup', {
      action: 'candidates',
      family: 'esphome',
      status: 'ready',
      limit: 50,
    });
    const again = found.status === 'candidates' && found.candidates.find((c) => c.name === one?.name);
    if (!again) throw new Error('no candidate');
    await change({ kind: 'add', candidates: [{ candidate: again.candidate, write: false }] });
    expect(await w.run.undo(GREENHOUSE)).toBe(false);
    expect(row(w, GREENHOUSE)?.undo).toMatchObject({ problem: 'in_use', uses: [one?.name] });
    expect(await parts(w)).toHaveLength(4);
  });

  it('goes on with its parts when only their going got lost', async () => {
    let on = false;
    const between: BringBetween = async ({ call, action, input, go }) => {
      if (on && call === 'push.setup' && action === 'preview') throw away();
      expect(input).toBeDefined();
      return go();
    };
    const { w } = await greenhouse({ between });
    on = true;
    expect(await w.run.undo(GREENHOUSE)).toBe(false);
    expect(row(w, GREENHOUSE)?.undo?.problem).toBe('failed');
    on = false;
    expect(await w.run.undo(GREENHOUSE)).toBe(true);
    expect(await parts(w)).toEqual([]);
    expect(await w.has()).toEqual([]);
  });

  it('leaves everything when nobody could say what uses it', async () => {
    let on = false;
    const { w } = await greenhouse({
      between: async ({ call, action, go }) => {
        if (on && call === 'connections.setup' && action === 'preview') throw away();
        return go();
      },
    });
    on = true;
    expect(await w.run.undo(GREENHOUSE)).toBe(false);
    expect(row(w, GREENHOUSE)?.undo?.problem).toBe('failed');
    expect(await parts(w)).toHaveLength(4);
    expect(await w.has()).toEqual(['Greenhouse node']);
  });
});

it('asks what uses a camera too, though nothing else changed since', async () => {
  const w = bringWorld({ has: [HAS.protect] });
  await w.start();
  const home = row(w, 'con_unifi-protect')?.home as string;
  w.box.connectionBecame(home, {}, [{ what: 'event_source', name: 'Porch bell' }]);
  expect(await w.run.undo('con_unifi-protect')).toBe(false);
  expect(row(w, 'con_unifi-protect')?.undo).toMatchObject({ problem: 'in_use', uses: ['Porch bell'] });
  expect(await w.has()).toEqual(['Porch cameras']);
});

describe('a GX or a charger', () => {
  const failing =
    (call: string, on: () => boolean): BringBetween =>
    async (ask) => {
      if (ask.call === call && on()) throw away();
      return ask.go();
    };

  it('stays when nobody could say what uses it', async () => {
    let on = true;
    const w = bringWorld({ has: [HAS.victron], between: failing('devices.impact', () => on) });
    await w.start();
    expect(await w.run.undo('con_victron')).toBe(false);
    expect(row(w, 'con_victron')).toMatchObject({ is: 'came', undo: { problem: 'failed' } });
    expect(w.calls('home')).not.toContain('devices.delete');
    on = false;
    expect(await w.run.undo('con_victron')).toBe(true);
    expect(await w.has()).toEqual([]);
  });

  it('is left alone once another one took its place', async () => {
    const w = bringWorld({ has: [HAS.victron] });
    await w.start();
    // The person put their other GX there by hand. It has the same place in Home, so the same name as a device.
    await w.direct.call('discovery.addManual', {
      maker: 'victron',
      address: '10.100.20.200',
      testOnly: false,
    });
    expect(await w.run.undo('con_victron')).toBe(true);
    const { single } = await readBringHome(w.direct);
    expect(single.map((s) => s.address)).toEqual(['10.100.20.200']);
  });
});

describe('what was handled before', () => {
  const full = () => ['con_victron', ...Array.from({ length: 63 }, (_, i) => `con_old_${i}`)];

  it('is kept when one more than fits comes, but for what the Whombat no longer has', async () => {
    const old = { ...HAS.charger, candidate: { ...HAS.charger.candidate, connection: 'con_old_0' } };
    const w = bringWorld({ has: [HAS.victron, HAS.protect, old] });
    await w.choose({ on: true, handled: full() });
    await w.run.remember(w.whombat, { handled: ['con_unifi-protect'] });
    const after = (await w.remembered())?.handled;
    expect(after).toHaveLength(64);
    // The oldest two are still there on the Whombat, so the next oldest goes, and only that one.
    expect(after).toEqual(expect.arrayContaining(['con_victron', 'con_old_0', 'con_unifi-protect']));
    expect(after).not.toContain('con_old_1');
  });

  it('loses no more than the oldest when the Whombat can’t say what it has', async () => {
    const w = bringWorld({ has: [HAS.protect] });
    await w.choose({ on: true, handled: full() });
    w.lose({ side: 'whombat', call: 'bring.candidates', how: 'drop' });
    await w.run.remember(w.whombat, { handled: ['con_unifi-protect'] });
    expect((await w.remembered())?.handled).toEqual([...full().slice(1), 'con_unifi-protect']);
  });
});

describe('two tabs that add the same GX', () => {
  it('say once that it came, and the other tab can’t undo it', async () => {
    let release = () => {};
    let held = false;
    const w = bringWorld({
      has: [HAS.victron],
      between: async ({ call, go }) => {
        if (call === 'discovery.addManual' && !held) {
          held = true;
          await new Promise<void>((done) => {
            release = done;
          });
        }
        return go();
      },
    });
    const { run: other, whombat } = w.tab();
    const items = await w.read();
    const first = w.run.start({ whombat: w.whombat, items });
    await new Promise((r) => setTimeout(r, 10));
    const second = other.start({ whombat, items });
    await second;
    release();
    await first;
    expect(other.state().rows).toMatchObject([{ is: 'came', undo: { problem: null } }]);
    expect(w.run.state().rows).toMatchObject([{ is: 'here', undo: null }]);
    expect(await w.run.undo('con_victron')).toBe(false);
    expect(await w.has()).toEqual(['c-victron']);
  });

  it('leaves another GX in its place that was added while this one was looked at', async () => {
    let first = true;
    const w = bringWorld({
      has: [HAS.victron],
      between: async ({ call, go }) => {
        if (call === 'discovery.addManual' && first) {
          first = false;
          await w.direct.call('discovery.addManual', {
            maker: 'victron',
            address: '10.100.20.200',
            testOnly: false,
          });
        }
        return go();
      },
    });
    await w.start();
    expect(w.rows()).toEqual({ 'Victron Energy': 'other_here' });
    const { single } = await readBringHome(w.direct);
    expect(single.map((s) => s.address)).toEqual(['10.100.20.200']);
  });

  it('doesn’t claim one it can’t know it added itself', async () => {
    const w = bringWorld({ has: [HAS.victron] });
    w.lose({ side: 'home', call: 'discovery.addManual', how: 'lose' });
    await w.start();
    // Home has it, and no answer said whose doing that was: so no Undo that could take somebody else's away.
    expect(w.run.state().rows).toMatchObject([{ is: 'here', undo: null }]);
    expect(await w.has()).toEqual(['c-victron']);
  });
});

describe('a save whose answer got lost', () => {
  const confirms = (ask: { call: string; action: string | undefined }) =>
    ask.call === 'connections.setup' && ask.action === 'confirm';

  it('isn’t this one’s when another tab saved the same address meanwhile', async () => {
    let first = true;
    const w: BringWorld = bringWorld({
      has: [HAS.protect],
      between: async (ask) => {
        if (!confirms(ask) || !first) return ask.go();
        first = false;
        const other = w.tab();
        await other.run.start({ whombat: other.whombat, items: await w.read() });
        throw away();
      },
    });
    await w.start();
    expect(w.run.state().rows).toMatchObject([{ is: 'here', undo: null, home: expect.any(String) }]);
    expect(await w.has()).toEqual(['Porch cameras']);
  });

  it('is this one’s, with its Undo, when the box says so the second time', async () => {
    const w = bringWorld({ has: [HAS.protect] });
    w.lose({ side: 'home', call: 'connections.setup', action: 'confirm', how: 'lose' });
    await w.start();
    // The box names no connection when it says the same again, so the list does.
    expect(w.run.state().rows).toMatchObject([{ is: 'came', home: expect.any(String) }]);
    expect(await w.run.undo('con_unifi-protect')).toBe(true);
    expect(await w.has()).toEqual([]);
  });

  it('is only here when no answer ever came', async () => {
    const w = bringWorld({ has: [HAS.protect] });
    const loss = { side: 'home', call: 'connections.setup', action: 'confirm', how: 'lose' } as const;
    w.lose(loss, loss);
    await w.start();
    expect(w.run.state().rows).toMatchObject([{ is: 'here', undo: null, home: expect.any(String) }]);
  });
});

describe('an address Home has already when it comes to saving', () => {
  it.each(['preview', 'confirm'])('is here, and nothing is saved twice (%s)', async (action) => {
    let first = true;
    const w: BringWorld = bringWorld({
      has: [HAS.protect],
      between: async (ask) => {
        if (ask.call === 'connections.setup' && ask.action === action && first) {
          first = false;
          const other = w.tab();
          await other.run.start({ whombat: other.whombat, items: await w.read() });
          return { status: 'refused', why: 'already_added', revision: 7 };
        }
        return ask.go();
      },
    });
    await w.start();
    expect(w.run.state().rows).toMatchObject([{ is: 'here', undo: null, home: expect.any(String) }]);
    expect(await w.has()).toEqual(['Porch cameras']);
  });

  it('is a step when something of another kind is saved there', async () => {
    const w = bringWorld({
      has: [HAS.protect],
      between: async (ask) =>
        ask.call === 'connections.setup' && ask.action === 'preview'
          ? { status: 'refused', why: 'already_added', revision: 7 }
          : ask.go(),
    });
    await w.start();
    expect(w.rows()).toEqual({ 'UniFi Protect': 'taken' });
  });
});

describe('how long it can be undone', () => {
  const view = (w: BringWorld, key: string) =>
    bringRowView(row(w, key) as BringRow, bringAlongWords('en'), { now: w.now() });

  it.each([-31, 31])('counts from here, with the box’s clock %i minutes off', async (minutes) => {
    const w = bringWorld({ has: [HAS.protect, HAS.victron], boxAhead: minutes * 60_000 });
    await w.start();
    for (const key of ['con_unifi-protect', 'con_victron']) expect(view(w, key).undo?.can).toBe(true);
    w.pass(29 * 60_000);
    for (const key of ['con_unifi-protect', 'con_victron']) {
      expect(view(w, key).undo?.can).toBe(true);
      expect(await w.run.undo(key)).toBe(true);
    }
    expect(await w.has()).toEqual([]);
  });

  it('is over when the box says so, also before this app’s own time is', async () => {
    const w = bringWorld({ has: [HAS.protect] });
    await w.start();
    w.pass(31 * 60_000);
    expect(view(w, 'con_unifi-protect').undo?.can).toBe(false);
    expect(await w.run.undo('con_unifi-protect')).toBe(false);
    expect(row(w, 'con_unifi-protect')?.undo?.problem).toBe('expired');
    expect(await w.has()).toEqual(['Porch cameras']);
  });
});
