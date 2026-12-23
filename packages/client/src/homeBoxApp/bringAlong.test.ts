/**
 * Bringing a person's own connections along, against a made-up Home box that locks and a made-up Whombat that seals as the
 * contract says: what comes, what doesn't and why, each answer lost once, two tabs at once, and what comes back.
 */

import { bytesToHex, utf8ToBytes, verifyBytes } from '@whombat/core/audit';
import {
  type BringCandidate,
  CONNECTION_REACHES_A_MINUTE,
  connectionLockText,
  HOME_API,
  type HomeCallInput,
  type HomeCallName,
  type TypedLogin,
} from '@whombat/home-api/v2';
import { BRING_VECTOR, HOME_BOX, KEYS } from '@whombat/home-api/v2/examples';
import { parsePeerId } from '@whombat/secure-channel';
import { describe, expect, it } from 'vitest';
import {
  BRING_PASSKEY_PAGE,
  type BringItem,
  bringByDefault,
  bringMayAgain,
  bringOffers,
  bringWay,
  matchBring,
  readBringHome,
  withHandled,
} from './bringAlong';
import { FAKE_BRING_CONNECTIONS as HAS, openFakeSeal } from './fakeBringAlong';
import { type BringLoss, type BringWorld, bringWorld } from './fakeBringWorld';
import { fromBase64url } from './fakeWorldIdentity';

const secrets = Object.values(HAS).flatMap(({ logins }) =>
  Object.values(logins as Record<string, TypedLogin>).map((l) =>
    l.kind === 'account' ? l.password : 'key' in l ? l.key : '',
  ),
);

describe('the made-up ends', () => {
  it('open and check the contract’s own lock and login', async () => {
    const { lock, lockPrivateKey, sealed, login } = BRING_VECTOR;
    const { signature, ...said } = lock;
    expect(await openFakeSeal(said, fromBase64url(lockPrivateKey), sealed)).toEqual(login);
    expect(
      await openFakeSeal({ ...said, address: '192.168.20.66' }, fromBase64url(lockPrivateKey), sealed),
    ).toBe(null);
    const key = bytesToHex(parsePeerId(lock.box).publicKey?.raw as Uint8Array);
    expect(
      verifyBytes(bytesToHex(fromBase64url(signature)), utf8ToBytes(connectionLockText(said)), key),
    ).toBe(true);
  });
});

describe('what can come', () => {
  const by = (items: BringItem[]) => Object.fromEntries(items.map((i) => [i.name, i.step ?? i.is]));

  it('takes each ESPHome device for itself and says what Home has', async () => {
    const w = bringWorld({ has: Object.values(HAS), home: { sources: { connections: 'seeded' } } });
    expect(by(await w.read())).toEqual({
      'UniFi Protect': 'here',
      Greenhouse: 'comes',
      'Desk plug': 'comes',
      'Bathroom fan': 'comes',
      'Attic sensor': 'no_address',
      'Victron Energy': 'comes',
      'Car charger': 'comes',
      Frigate: 'comes',
    });
    // Without a broker Frigate's cameras would never report anything.
    expect(by(await bringWorld({ has: [HAS.frigate] }).read())).toEqual({ Frigate: 'broker' });
  });

  it('says what the person has to do at the Whombat first', async () => {
    const home = { connections: [], room: new Map([['unifi_protect', true] as const]), single: [] };
    const say = (state: BringCandidate['state']) =>
      matchBring([{ ...HAS.protect.candidate, state }], home)[0]?.step;
    expect([say('unreachable'), say('sign_in'), say('no_login'), say('too_old')]).toEqual([
      'not_reached',
      'sign_in',
      'no_login',
      'too_old',
    ]);
    expect(matchBring([HAS.protect.candidate], { ...home, room: new Map() })[0]?.step).toBe('not_offered');
    expect(
      matchBring([HAS.protect.candidate], { ...home, room: new Map([['unifi_protect', false]]) })[0]?.step,
    ).toBe('full');
  });

  it('never puts a second GX in the place of the one Home has', async () => {
    const elsewhere = { ...HAS.victron, candidate: { ...HAS.victron.candidate, address: '10.100.20.113' } };
    const w = bringWorld({ has: [elsewhere], home: { empty: false } });
    const [gx] = await w.read();
    expect(gx).toMatchObject({ is: 'step', step: 'other_here' });
    await w.run.start({ whombat: w.whombat, items: [gx as BringItem] });
    expect(w.rows()).toEqual({ 'Victron Energy': 'other_here' });
    expect(w.calls('home')).not.toContain('discovery.addManual');
  });

  it('neither ticks nor offers what was handled before', async () => {
    const w = bringWorld();
    const items = await w.read(['con_unifi-protect', 'con_victron']);
    expect(bringByDefault(items).map((i) => i.name)).toEqual(['Greenhouse', 'Desk plug', 'Bathroom fan']);
    expect(bringOffers(items).map((i) => i.family)).toEqual(['esphome', 'esphome', 'esphome']);
  });

  it('keeps the newest when the box has no room for more, and drops what is gone first', () => {
    const had = Array.from({ length: 64 }, (_, i) => `con_${i}`);
    // One more than fits: the oldest the Whombat no longer has goes, and the rest stays.
    expect(withHandled(had, ['con_new'], ['con_0', 'con_1'])).toEqual([
      'con_0',
      'con_1',
      ...had.slice(3),
      'con_new',
    ]);
    expect(withHandled(had, ['con_new'], had)).toHaveLength(64);
    expect(withHandled(had, ['con_new'], had).at(-1)).toBe('con_new');
  });
});

describe('one yes', () => {
  it('brings everything, each with what Home would choose itself', async () => {
    const w = bringWorld();
    await w.choose();
    expect(await w.start({ on: true })).toBe(true);
    expect(w.run.state()).toMatchObject({ phase: 'done', problem: null, prompt: false });
    expect(w.rows()).toEqual({
      'UniFi Protect': 'came',
      Greenhouse: 'came',
      'Desk plug': 'came',
      'Bathroom fan': 'came',
      'Victron Energy': 'came',
    });
    // One begin and one touch, for exactly the connections with a login.
    expect(w.touch.asked).toHaveLength(1);
    expect(w.asked.filter((a) => a.call === 'bring.begin')).toMatchObject([
      {
        input: { box: HOME_BOX.key, home: 'Linden Lane', connections: ['con_unifi-protect', 'con_esphome'] },
      },
    ]);
    const handed = w.asked.filter((a) => a.call === 'bring.handOver');
    expect(handed).toHaveLength(4);
    expect(handed.filter((a) => (a.input as HomeCallInput<'bring.handOver'>).touch)).toHaveLength(1);
    // The cameras with their events, and pictures for nobody.
    const row = w.run.state().rows.find((r) => r.item.family === 'unifi_protect');
    expect(row).toMatchObject({ things: 3, answered: { kind: 'certificate' }, whombat: { name: 'Office' } });
    const saved = await w.direct.call('connections.setup', {
      action: 'connection',
      connection: row?.home as string,
    });
    if (saved.status !== 'connection') throw new Error('not saved');
    expect(saved.items).toHaveLength(3);
    for (const item of saved.items)
      expect(item).toMatchObject({ kind: 'camera', snapshot: false, stream: [], liveView: [] });
    expect(saved.items.map((i) => i.kind === 'camera' && i.events.length > 0)).toEqual([true, true, true]);
    // What a device can do goes at Ask me at most.
    const parts = await w.direct.call('push.setup', { action: 'endpoints', family: 'esphome', limit: 50 });
    if (parts.status !== 'endpoints') throw new Error('no parts');
    const mine = parts.endpoints.filter((e) => /Greenhouse|Desk plug|Bathroom fan/.test(e.name));
    expect(mine).toHaveLength(4 + 2 + 3);
    expect(new Set(mine.map((e) => e.write))).toEqual(new Set(['ask', null]));
    expect(await w.remembered()).toEqual({
      on: true,
      handled: expect.arrayContaining(['con_unifi-protect', 'con_esphome', 'con_victron']),
    });
  });

  it('holds no login, seal, lock or ticket where a screen, a cache or a log could find it', async () => {
    const w = bringWorld({ has: Object.values(HAS), home: { sources: { connections: 'seeded' } } });
    w.lose({ side: 'home', call: 'connections.setup', action: 'signIn', how: 'lose' });
    await w.start();
    const passed = w.asked.flatMap((a) => {
      const input = a.input as { login?: { sealed?: string }; ticket?: string; touch?: { id: string } };
      return [input.login?.sealed, input.ticket, input.touch && 'signature'].filter((x) => !!x) as string[];
    });
    expect(passed.length).toBeGreaterThan(4);
    const shown = w.states.join('\n');
    for (const secret of [...secrets, ...passed]) expect(shown).not.toContain(secret);
    // Nor does anything this app sends carry a login it could read.
    const sent = JSON.stringify(w.asked);
    for (const secret of secrets) expect(sent).not.toContain(secret);
  });

  it('asks nobody for a passkey when nothing takes a login', async () => {
    const w = bringWorld({ has: [HAS.victron, HAS.charger] });
    expect(await w.start()).toBe(true);
    expect(w.rows()).toEqual({ 'Victron Energy': 'came', 'Car charger': 'came' });
    expect(w.calls('whombat')).toEqual([]);
  });

  it('opens a dismissed prompt again with the same yes, and anew once that ended', async () => {
    const w = bringWorld({ has: [HAS.protect] });
    w.touch.dismissNext(2);
    expect(await w.start()).toBe(false);
    expect(w.run.state()).toMatchObject({ phase: 'touch', prompt: false, problem: null });
    expect(await w.run.touch()).toBe(false);
    expect(w.calls('whombat')).toEqual(['bring.begin']);
    w.pass(6 * 60_000);
    expect(await w.run.touch()).toBe(true);
    expect(w.calls('whombat')).toEqual(['bring.begin', 'bring.begin', 'bring.handOver']);
    expect(w.rows()).toEqual({ 'UniFi Protect': 'came' });
  });

  it('gives no login without a passkey, brings the rest, and goes on once there is one', async () => {
    const w = bringWorld({ passkeys: [] });
    await w.choose();
    expect(await w.start({ on: true })).toBe(true);
    expect(w.run.state()).toMatchObject({ phase: 'done', problem: null });
    expect(w.rows()).toEqual({
      'UniFi Protect': 'passkey',
      Greenhouse: 'passkey',
      'Desk plug': 'passkey',
      'Bathroom fan': 'passkey',
      'Victron Energy': 'came',
    });
    // Not even a draft was begun for them, and none of them counts as handled.
    expect(w.calls('home').filter((c) => c.endsWith(':begin'))).toEqual([]);
    expect(w.calls('whombat')).toEqual(['bring.begin']);
    expect(w.touch.asked).toEqual([]);
    expect(await w.remembered()).toEqual({ on: true, handled: ['con_victron'] });
    const waits = w.run.state().rows.filter(bringMayAgain);
    expect(waits).toHaveLength(4);
    // The web app has a page to add one, the phone hasn't.
    expect(waits[0] && bringWay(waits[0], BRING_PASSKEY_PAGE)).toEqual({
      to: 'passkey',
      device: 'dev_office',
      path: BRING_PASSKEY_PAGE,
    });
    expect(waits[0] && bringWay(waits[0])).toBe(null);
    w.bring.addPasskey();
    await w.run.start({ whombat: w.whombat, items: waits.map((r) => r.item) });
    expect(new Set(Object.values(w.rows()))).toEqual(new Set(['came']));
  });

  it('signs nothing for another yes than this one', async () => {
    const w = bringWorld({ has: [HAS.protect] });
    // Another device's key than the one this app has there.
    expect(await w.start({ whombat: { ...w.whombat, endpoint: KEYS.teoBrowser } })).toBe(false);
    expect(w.run.state()).toMatchObject({ phase: 'idle', problem: 'challenge', rows: [] });
    expect(w.touch.asked).toEqual([]);
    w.run.use({ homeName: 'Linden Lane', passkeys: { platform: null } });
    await w.start();
    expect(w.run.state().problem).toBe('passkey_here');
  });

  it('brings nothing when what had to come first didn’t', async () => {
    const w = bringWorld();
    expect(await w.start({ first: async () => false })).toBe(false);
    expect(w.run.state()).toMatchObject({ phase: 'idle', problem: 'first', rows: [] });
    expect(await w.has()).toEqual([]);
  });

  it('stops asking when the yes ended, and keeps what came by then', async () => {
    const w = bringWorld();
    await w.start({
      first: async () => {
        w.bring.endYes();
        return true;
      },
    });
    const { phase, rows } = w.run.state();
    expect(phase).toBe('done');
    expect(w.rows()).toMatchObject({ 'UniFi Protect': 'yes_ended', 'Victron Energy': 'came' });
    expect(rows.filter(bringMayAgain)).toHaveLength(4);
    // Again, with a new yes, for only those.
    expect(await w.start()).toBe(true);
    expect(new Set(Object.values(w.rows()))).toEqual(new Set(['came']));
  });
});

describe('what goes wrong', () => {
  it('sends no login where another certificate answers', async () => {
    const other = {
      ...HAS.protect,
      candidate: { ...HAS.protect.candidate, certificate: `${'BB:'.repeat(31)}BB` },
    };
    const w = bringWorld({ has: [other, HAS.victron] });
    await w.start();
    expect(w.rows()).toEqual({ 'UniFi Protect': 'certificate', 'Victron Energy': 'came' });
    expect(w.calls('whombat')).toEqual(['bring.begin']);
    expect(w.calls('home')).not.toContain('connections.setup:lock');
    expect(w.calls('home')).toContain('connections.setup:cancel');
  });

  it('shows who answered when the Whombat pinned nothing', async () => {
    const open = { ...HAS.protect, candidate: { ...HAS.protect.candidate, certificate: null } };
    const w = bringWorld({ has: [open] });
    await w.start();
    expect(w.run.state().rows[0]).toMatchObject({
      is: 'came',
      answered: { kind: 'certificate', name: 'Camera console' },
    });
  });

  it('says why the Whombat gave nothing, and where the way goes on', async () => {
    const w = bringWorld({ has: [HAS.protect, HAS.victron] });
    const items = bringByDefault(await w.read());
    // It moved after the list was read.
    w.bring.set([{ ...HAS.protect, candidate: { ...HAS.protect.candidate, state: 'sign_in' } }, HAS.victron]);
    await w.run.start({ whombat: w.whombat, items });
    expect(w.rows()).toEqual({ 'UniFi Protect': 'sign_in', 'Victron Energy': 'came' });
    const row = w.run.state().rows[0];
    expect(row && bringWay(row)).toEqual({
      to: 'whombat',
      device: 'dev_office',
      connection: 'con_unifi-protect',
    });
  });

  it('waits its turn when the box takes no more addresses this minute', async () => {
    const many = {
      ...HAS.esphome,
      candidate: {
        ...HAS.esphome.candidate,
        devices: Array.from({ length: 24 }, (_, i) => ({
          device: `bd_aaaaaaaaaaaaaaa${String.fromCharCode(97 + i)}`,
          name: `Node ${i}`,
          address: `192.168.4.${100 + i}`,
        })),
      },
    };
    const w = bringWorld({ has: [many] });
    const items = bringByDefault(await w.read());
    await w.run.start({ whombat: w.whombat, items });
    expect(new Set(Object.values(w.rows()))).toEqual(new Set(['unreachable']));
    // Each was reached once: the run kept under the box's limit by itself, over more than one minute.
    expect(w.calls('home').filter((c) => c.endsWith(':begin'))).toHaveLength(24);
    expect(w.passed()).toBeGreaterThan(60_000);
    expect(w.passed()).toBeLessThan(120_000);
  });

  const steps: [BringLoss['call'], string | undefined, BringLoss['side']][] = [
    ['bring.handOver', undefined, 'whombat'],
    ['connections.setup', 'begin', 'home'],
    ['connections.setup', 'lock', 'home'],
    ['connections.setup', 'signIn', 'home'],
    ['connections.setup', 'preview', 'home'],
    ['connections.setup', 'confirm', 'home'],
    ['push.setup', 'candidates', 'home'],
    ['push.setup', 'preview', 'home'],
    ['push.setup', 'confirm', 'home'],
    ['discovery.addManual', undefined, 'home'],
    ['connectors.directory', undefined, 'home'],
    ['assistant.choice', 'set', 'home'],
  ];
  // A question that changes nothing is asked again. A login or a new device isn't, unless Home can say what became of it.
  const ends: Record<string, string> = {
    'connections.setup:signIn lose': 'home_away',
    'connections.setup:signIn drop': 'home_away',
    'discovery.addManual drop': 'home_away',
    // It is there, and nothing says who added it.
    'discovery.addManual lose': 'here',
  };
  it.each(
    steps.flatMap(([call, action, side]) =>
      (['drop', 'lose'] as const).map((how) => ({ call, action, side, how })),
    ),
  )('goes on when the answer to $call $action is lost ($how)', async ({ call, action, side, how }) => {
    const w = bringWorld();
    await w.choose();
    const items = bringByDefault(await w.read());
    w.lose({ side, call, how, ...(action && { action }) });
    await w.run.start({ whombat: w.whombat, items, on: true });
    const end = ends[`${action ? `${call}:${action}` : call} ${how}`];
    const said = Object.values(w.rows());
    expect(said.filter((s) => s !== 'came')).toEqual(end ? [end] : []);
    expect(said).toHaveLength(5);
    // Never twice, whatever became of the answer.
    const has = await w.has();
    expect(new Set(has).size).toBe(has.length);
    const all = !end || end === 'here';
    expect(has).toHaveLength(all ? 5 : 4);
    // And what didn't come can come with another yes.
    if (all) return;
    await w.start();
    expect(new Set(Object.values(w.rows()))).toEqual(new Set(['came']));
    expect(await w.has()).toHaveLength(5);
  });

  it('waits when the box is busy because of somebody else', async () => {
    const w = bringWorld({ has: [HAS.protect] });
    const gone = { family: 'heos', address: '192.168.4.99' } as const;
    for (let i = 0; i < CONNECTION_REACHES_A_MINUTE - 1; i++)
      await w.direct.call('connections.setup', { action: 'begin', target: gone });
    // The first reach still goes, and the sign-in waits for the next minute.
    await w.start();
    expect(w.rows()).toEqual({ 'UniFi Protect': 'came' });
    expect(w.passed()).toBeGreaterThanOrEqual(60_000);
    expect(w.touch.asked).toHaveLength(1);
  });

  it('leaves a Whombat that stays away alone, and the others come', async () => {
    const w = bringWorld();
    const items = bringByDefault(await w.read());
    const gone = { side: 'whombat', call: 'bring.handOver', how: 'drop' } as const;
    w.lose(gone, gone, gone, gone, gone, gone, gone, gone);
    await w.run.start({ whombat: w.whombat, items });
    expect(w.rows()).toMatchObject({ 'UniFi Protect': 'whombat_away', 'Victron Energy': 'came' });
    expect(await w.has()).toEqual(['c-victron']);
    // Each was asked for twice at most, and the draft it was for didn't stay in the box.
    expect(w.calls('whombat').filter((c) => c === 'bring.handOver')).toHaveLength(8);
    expect(w.calls('home').filter((c) => c.endsWith(':cancel'))).toHaveLength(4);
  });

  it('does each thing once when two tabs say yes at the same time', async () => {
    const w = bringWorld();
    await w.choose();
    const other = w.tab();
    const items = bringByDefault(await w.read());
    const start = { whombat: w.whombat, items, on: true };
    await Promise.all([w.run.start(start), other.run.start({ ...start, whombat: other.whombat })]);
    const both = [w.run, other.run].map((r) => r.state().rows.map((row) => row.is));
    items.forEach((_, i) => {
      const said = [both[0]?.[i], both[1]?.[i]];
      expect(said).toContain('came');
      expect(['came', 'here']).toEqual(expect.arrayContaining(said));
    });
    const has = await w.has();
    expect(has).toHaveLength(5);
    expect((await w.remembered())?.handled.toSorted()).toEqual([
      'con_esphome',
      'con_unifi-protect',
      'con_victron',
    ]);
  });
});

describe('taking it back', () => {
  const undone = (w: BringWorld) => Object.values(w.rows()).filter((s) => s === 'undone').length;

  it('undoes one, then all, though the box itself only takes the newest back', async () => {
    const w = bringWorld();
    await w.choose();
    await w.start({ on: true });
    const before = await w.has();
    expect(before).toHaveLength(5);
    expect(await w.run.undo('con_unifi-protect')).toBe(true);
    expect(await w.has()).toHaveLength(4);
    await w.run.undoAll();
    expect(undone(w)).toBe(5);
    expect(await w.has()).toEqual([]);
    const parts = await w.direct.call('push.setup', { action: 'endpoints', family: 'esphome', limit: 50 });
    expect(parts.status === 'endpoints' && parts.endpoints.some((e) => /Desk plug/.test(e.name))).toBe(false);
    // Undone is handled: none of it comes or is offered by itself.
    const items = await w.read((await w.remembered())?.handled);
    expect(bringByDefault(items)).toEqual([]);
    expect(bringOffers(items)).toEqual([]);
  });

  it('leaves alone what the home rests on by now', async () => {
    const w = bringWorld({ has: [HAS.protect, HAS.frigate], home: { sources: { connections: 'seeded' } } });
    // Protect is here already; Frigate comes, then something else changes, so only taking it away is left.
    await w.start();
    expect(w.rows()).toEqual({ Frigate: 'came' });
    const summary = await w.direct.call('connections.setup', { action: 'summary' });
    if (summary.status !== 'summary') throw new Error('no summary');
    const speakers = summary.summary.connections.find((c) => c.family === 'heos');
    const preview = await w.direct.call('connections.setup', {
      action: 'preview',
      revision: summary.summary.revision,
      change: { kind: 'remove', connection: speakers?.connection as string },
    });
    if (preview.status !== 'preview') throw new Error('no preview');
    await w.direct.call('connections.setup', {
      action: 'confirm',
      confirm: preview.confirm,
      request: 'request-of-another',
    });
    const frigate = w.run.state().rows[0]?.home as string;
    w.box.connectionBecame(frigate, { login: { kind: 'account', set: '2026-12-01T09:00:00Z' } });
    expect(await w.run.undo('con_frigate')).toBe(false);
    expect(w.run.state().rows[0]).toMatchObject({
      is: 'came',
      undo: { problem: 'in_use', uses: ['Porch light at the door', 'Robin'] },
    });
  });

  it('ends with the box’s own window', async () => {
    const w = bringWorld({ has: [HAS.victron] });
    await w.start();
    w.pass(31 * 60_000);
    expect(await w.run.undo('con_victron')).toBe(false);
    expect(w.run.state().rows[0]?.undo?.problem).toBe('expired');
  });

  it.each(['drop', 'lose'] as const)('looks what became of an undo without an answer (%s)', async (how) => {
    const w = bringWorld({ has: [HAS.protect] });
    await w.start();
    w.lose({ side: 'home', call: 'connections.setup', action: 'undo', how });
    expect(await w.run.undo('con_unifi-protect')).toBe(true);
    expect(await w.has()).toEqual([]);
  });
});

describe('later', () => {
  const on = { on: true, handled: [] };

  it('brings what takes no login by itself and offers the rest, once a visit', async () => {
    const w = bringWorld();
    await w.choose(on);
    await w.run.later(w.whombat);
    const { rows, offer } = w.run.state();
    expect(rows).toMatchObject([{ by: 'itself', is: 'came', item: { family: 'victron' } }]);
    expect(offer).toMatchObject({ whombat: { name: 'Office' } });
    expect(offer?.items.map((i) => i.name)).toEqual([
      'UniFi Protect',
      'Greenhouse',
      'Desk plug',
      'Bathroom fan',
    ]);
    expect(w.touch.asked).toEqual([]);
    const asked = w.asked.length;
    await w.run.later(w.whombat);
    expect(w.asked).toHaveLength(asked);
    // “Not now” leaves them behind for good, and the notice's Undo keeps the GX away.
    await w.run.putOffersAway(w.whombat);
    await w.run.undo('con_victron');
    const next = w.tab().run;
    await next.later(w.whombat);
    expect(next.state()).toMatchObject({ rows: [], offer: null });
    expect(await w.has()).toEqual([]);
  });

  it('stays away once the person removed it in Home, also when nobody noted that it came', async () => {
    const w = bringWorld({ has: [HAS.victron] });
    await w.choose(on);
    await w.direct.call('discovery.addManual', {
      maker: 'victron',
      address: '10.100.20.112',
      testOnly: false,
    });
    await w.run.later(w.whombat);
    expect(w.run.state().rows).toEqual([]);
    expect((await w.remembered())?.handled).toEqual(['con_victron']);
    await w.direct.call('devices.delete', { device: 'victron-gx' });
    const next = w.tab().run;
    await next.later(w.whombat);
    expect(await w.has()).toEqual([]);
  });

  it.each([
    ['it is switched off', async (w: BringWorld) => w.choose({ on: false, handled: [] })],
    [
      'another Whombat is chosen',
      async (w: BringWorld) => {
        await w.choose(on);
        w.whombat.account = 'acc_other';
      },
    ],
    ['nothing is chosen', async () => {}],
  ])('is quiet when %s', async (_why, set) => {
    const w = bringWorld();
    await set(w);
    await w.run.later(w.whombat);
    expect(w.run.state()).toMatchObject({ rows: [], offer: null, problem: null });
    expect(w.calls('whombat')).toEqual([]);
  });

  it('asks again in the same visit when one of the two didn’t answer', async () => {
    const w = bringWorld({ has: [HAS.victron] });
    await w.choose(on);
    w.lose({ side: 'whombat', call: 'bring.candidates', how: 'drop' });
    await w.run.later(w.whombat);
    expect(w.run.state()).toMatchObject({ rows: [], problem: null });
    await w.run.later(w.whombat);
    expect(w.run.state().rows).toHaveLength(1);
  });

  it('keeps what another device remembered in the meantime', async () => {
    const w = bringWorld({ has: [HAS.victron] });
    await w.choose({ on: true, handled: ['con_elsewhere'] });
    let once = true;
    const { call } = w.box.session;
    // Another phone writes between this app's read and its write.
    w.box.session.call = (async (name: HomeCallName, input: never) => {
      const out = await call(name, input);
      if (once && name === 'assistant.choice' && (input as { action: string }).action === 'read') {
        once = false;
        const held = out as { revision: string };
        await call('assistant.choice', {
          action: 'set',
          revision: held.revision,
          choice: {
            kind: 'chosen',
            pin: (out as unknown as { choice: { pin: never } }).choice.pin,
            rights: { read: true, suggest: true, control: false },
            bring: { on: true, handled: ['con_elsewhere', 'con_theirs'] },
          },
        });
      }
      return out;
    }) as never;
    await w.run.remember(w.whombat, { handled: ['con_victron'] });
    expect(await w.remembered()).toEqual({
      on: true,
      handled: ['con_elsewhere', 'con_theirs', 'con_victron'],
    });
  });
});

describe('a login that stopped working', () => {
  it('is taken from the Whombat again, and nothing else of the connection changes', async () => {
    const w = bringWorld({ has: [HAS.protect], home: { sources: { connections: 'seeded' } } });
    const before = await readBringHome(w.direct);
    const row = before.connections.find((c) => c.address === '192.168.4.2');
    if (!row) throw new Error('no recorder');
    w.box.connectionBecame(row.connection, { state: 'auth' });
    const [item] = await w.read();
    expect(item).toMatchObject({ is: 'here', renews: true, home: row.connection });
    await w.run.start({ whombat: w.whombat, items: [item as BringItem] });
    expect(w.run.state().rows[0]).toMatchObject({ is: 'came', undo: null, home: row.connection });
    const after = (await readBringHome(w.direct)).connections.find((c) => c.address === '192.168.4.2');
    expect(after).toMatchObject({
      connection: row.connection,
      state: 'on',
      name: row.name,
      items: row.items,
    });
  });
});

it('speaks the contract these fakes were written for', () => {
  expect(HOME_API.minor).toBeGreaterThanOrEqual(62);
});
