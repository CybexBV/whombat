import { homeInviteLink, type PeerIdString } from '@whombat/home-api/v2';
import { generateIdentity } from '@whombat/secure-channel';
import { afterEach, expect, it, vi } from 'vitest';
import { joinHomeBoxOverPipe } from '../homeBox/v2/join';
import { FAKE_WORLD_HOME_LETTERS } from './fakeWorld';
import { letters, session, start } from './fakeWorldTestSession';
import { ruleReuseCopyCheck } from './ruleReuseReact';

afterEach(() => {
  vi.useRealTimers();
});

const BULB = 'zigbee-colour-bulb';
const LAMP = 'zigbee-bedside-lamp';
const routine = (device: string) => ({
  kind: 'steps' as const,
  when: [{ on: 'time' as const, at: '19:30' }],
  onlyIf: [],
  do: [{ do: 'set' as const, device, control: 'on', value: true }],
  until: null,
});

it('starts a new home empty, adds only what its owner adds and copies a routine only to a matching lamp', async () => {
  // Zigbee devices join seconds apart and lamps report a moment later: the clock moves on by itself, and jumps here.
  vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout'] });
  const { box } = await start('new');
  const app = await generateIdentity();
  const joined = await joinHomeBoxOverPipe({
    pipe: letters(box),
    appIdentity: app,
    letters: FAKE_WORLD_HOME_LETTERS,
    name: 'Lena Waters',
    joiner: { kind: 'browser', device: 'Study browser' },
  });
  expect(joined.ok).toBe(true);
  const s = await session(box, app, 'home_network');
  try {
    // Nothing set up: rooms, and no lamp, routine or scene.
    const overview = await s.call('overview', {});
    expect(overview.tiles.lights.of).toBe(0);
    expect(overview.floors.flatMap((f) => f.rooms.map((r) => r.id))).toContain('study');
    expect((await s.call('devices', { limit: 50 })).rows).toEqual([]);
    expect((await s.call('rules', { limit: 50 })).total).toBe(0);
    expect(await s.call('rules.flows', { action: 'flows' })).toMatchObject({ status: 'flows', flows: [] });
    expect(await s.call('rules.flows', { action: 'scripts' })).toMatchObject({
      status: 'scripts',
      scripts: [],
    });
    expect((await s.call('scenes', {})).scenes).toEqual([]);

    // No sample groups, templates, helpers or event sources from the populated home.
    expect(await s.call('groups', { action: 'groups', limit: 5 })).toMatchObject({
      status: 'groups',
      rows: [],
    });
    expect(await s.call('rules.helpers', { action: 'helpers' })).toMatchObject({
      status: 'helpers',
      helpers: [],
    });
    expect(await s.call('rules.workshop', { action: 'templates' })).toMatchObject({
      status: 'templates',
      templates: [],
    });
    expect(await s.call('rules.workshop', { action: 'sources' })).toMatchObject({
      status: 'sources',
      sources: [],
    });

    // Her own phone joins by the invite People made for her, once.
    const me = await s.call('me', {});
    expect(me.ways.map((w) => w.kind)).toEqual(['browser']);
    const made = await s.call('invites.make', { person: me.person, kind: 'app', days: 7 });
    const link = homeInviteLink(made.link);
    expect(await box.inviteJoins({ link, kind: 'phone', device: 'Olive phone' })).toBe(true);
    expect(await box.inviteJoins({ link, kind: 'phone', device: 'Another phone' })).toBe(false);
    const other = link.replace(box.key, '12D3KooWAWgatSRuFFmE4zGbaR6Vn3JSPG3HMgh4pf5zAxpwe4oG');
    expect(await box.inviteJoins({ link: other, kind: 'phone', device: 'Olive phone' })).toBe(false);
    expect((await s.call('me', {})).ways.map((w) => w.kind).sort()).toEqual(['browser', 'phone']);

    // A Matter code that pairs only over Bluetooth adds nothing.
    const matter = s.call('matter.commission', { code: '1111-111-1111' });
    const refused = expect(matter).rejects.toMatchObject({ error: { code: 'matter', problem: 'ble_only' } });
    await vi.advanceTimersByTimeAsync(2000);
    await refused;
    expect((await s.call('devices', { limit: 50 })).rows).toEqual([]);

    // The first Zigbee window lets three devices join, one lamp among them, in no room.
    await s.call('zigbee.permitJoin', { seconds: 254 });
    await vi.advanceTimersByTimeAsync(12_500);
    await s.call('zigbee.permitJoin', { seconds: 0 });
    const rows = (await s.call('devices', { limit: 50 })).rows;
    expect(rows.map((r) => [r.id, r.kind, r.room])).toEqual([
      [BULB, 'light', null],
      ['zigbee-door-sensor', 'contact', null],
      ['zigbee-smart-plug', 'power', null],
    ]);

    // Placed in a room that exists; a made-up room is refused.
    await expect(s.call('devices.update', { device: BULB, room: 'nowhere' })).rejects.toMatchObject({
      error: { code: 'not_found', what: 'room' },
    });
    const placed = await s.call('devices.update', { device: BULB, room: 'study' });
    expect(placed.device).toMatchObject({ id: BULB, room: 'study' });

    // Its switch is waiting until the lamp reports back, then confirmed; a sensor can't be switched.
    // A session answers one call at a time: a second one looks while the first waits for the lamp.
    const look = await session(box, app, 'home_network');
    const sent = s.call('control', { device: BULB, control: 'on', value: false, request: 'first-switch-1' });
    await vi.advanceTimersByTimeAsync(300);
    const waiting = (await look.call('devices', { limit: 50 })).rows.find((r) => r.id === BULB);
    await look.close();
    expect(waiting?.main?.lastSet?.state).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1500);
    expect(await sent).toMatchObject({ outcome: 'confirmed' });
    const confirmed = (await s.call('devices', { limit: 50 })).rows.find((r) => r.id === BULB);
    expect(confirmed?.main?.lastSet?.state).toBe('confirmed');
    await expect(
      s.call('control', { device: 'zigbee-door-sensor', control: 'open', value: true, request: 'sensor-1' }),
    ).rejects.toMatchObject({ error: { code: 'not_controllable' } });

    // A routine for the lamp, saved switched off, then switched on.
    const draft = await s.call('rules.draft', { name: 'Evening lamp', body: routine(BULB), takesOver: [] });
    expect(draft).toMatchObject({ rooms: ['study'], sets: [`${BULB}.on`], willBe: 'off' });
    const saved = await s.call('rules.save', { draft: draft.draft });
    expect(saved.on).toBe(false);
    expect((await s.call('rules.switch', { rule: saved.rule, on: true })).on).toBe(true);

    // Offered for copying from the study, to any other room; a room without a lamp has nothing to pick.
    const list = await s.call('rules.reuse', { action: 'list' });
    if (list.status !== 'list') throw new Error(list.status);
    expect(list.sources).toEqual([
      { rule: saved.rule, name: 'Evening lamp', origin: { room: 'study', name: 'Study' }, lastSuccess: null },
    ]);
    await expect(
      s.call('rules.reuse', { action: 'targets', rule: saved.rule, room: 'study' }),
    ).rejects.toMatchObject({ error: { code: 'invalid_input' } });
    const garage = await s.call('rules.reuse', { action: 'targets', rule: saved.rule, room: 'garage' });
    if (garage.status !== 'targets') throw new Error(garage.status);
    expect(garage.slots).toEqual([
      {
        from: { value: `${BULB}.on`, name: 'Colour bulb · Light' },
        read: false,
        write: true,
        candidates: [],
      },
    ]);

    // A second lamp joins on the next opening and goes in the bedroom: the only candidate there.
    await s.call('zigbee.permitJoin', { seconds: 254 });
    await vi.advanceTimersByTimeAsync(4500);
    await s.call('zigbee.permitJoin', { seconds: 0 });
    await s.call('devices.update', { device: LAMP, room: 'bedroom' });
    const bedroom = await s.call('rules.reuse', { action: 'targets', rule: saved.rule, room: 'bedroom' });
    if (bedroom.status !== 'targets') throw new Error(bedroom.status);
    expect(bedroom.slots[0]?.candidates).toEqual([
      { value: `${LAMP}.on`, name: 'Bedside lamp · Light', conflict: false },
    ]);

    // A value that isn't a candidate is refused; the lamp is reviewed, saved off once, read back and undone once.
    const edit = (to: string) => ({
      kind: 'reuse' as const,
      rule: saved.rule,
      room: 'bedroom',
      name: 'Evening lamp in Bedroom',
      mapping: [{ from: `${BULB}.on`, to }],
    });
    await expect(
      s.call('rules.reuse', { action: 'preview', edit: edit('zigbee-smart-plug.on') }),
    ).rejects.toMatchObject({ error: { code: 'invalid_input' } });
    const preview = await s.call('rules.reuse', { action: 'preview', edit: edit(`${LAMP}.on`) });
    if (preview.status !== 'preview' || !preview.review) throw new Error(preview.status);
    expect(preview.conflicts).toEqual([]);
    expect(preview.reuse.lines.join(' ')).toMatch(/bedside lamp/i);
    expect(preview.reuse.lines.join(' ')).not.toMatch(/colour bulb/i);
    const copy = await s.call('rules.reuse', { action: 'save', review: preview.review });
    if (copy.status !== 'saved') throw new Error(copy.status);
    await expect(s.call('rules.reuse', { action: 'save', review: preview.review })).rejects.toMatchObject({
      error: { code: 'expired' },
    });
    const read = await s.call('rule', { rule: copy.created });
    expect(read).toMatchObject({ on: false, rooms: ['bedroom'], sets: [`${LAMP}.on`] });
    const controls = [{ from: `${BULB}.on`, to: `${LAMP}.on` }];
    expect(
      ruleReuseCopyCheck(read, { created: copy.created, room: 'bedroom', origin: 'study', controls }),
    ).toBe('confirmed');
    // The original is as it was, still on.
    expect(await s.call('rule', { rule: saved.rule })).toMatchObject({ on: true, sets: [`${BULB}.on`] });

    // Another routine now sets the bedside lamp: a second copy there is a conflict, never a review to save.
    const again = await s.call('rules.reuse', { action: 'preview', edit: edit(`${LAMP}.on`) });
    if (again.status !== 'preview') throw new Error(again.status);
    expect(again).toMatchObject({
      review: null,
      conflicts: [{ why: 'another_routine', value: `${LAMP}.on` }],
    });

    expect(await s.call('rules.reuse', { action: 'undo', undo: copy.undo })).toEqual({ status: 'undone' });
    await expect(s.call('rule', { rule: copy.created })).rejects.toMatchObject({
      error: { code: 'not_found' },
    });
    await expect(s.call('rules.reuse', { action: 'undo', undo: copy.undo })).rejects.toMatchObject({
      error: { code: 'expired' },
    });
    expect((await s.call('rules', { limit: 50 })).rules.map((r) => r.rule)).toEqual([saved.rule]);
  } finally {
    await s.close();
  }
}, 60_000);

it('keeps the made-up home for every other scenario', async () => {
  const { box } = await start('fresh');
  const app = await generateIdentity();
  await joinHomeBoxOverPipe({
    pipe: letters(box),
    appIdentity: app,
    letters: FAKE_WORLD_HOME_LETTERS,
    name: 'Lena Waters',
    joiner: { kind: 'browser', device: 'Study browser' },
  });
  const s = await session(box, app, 'home_network');
  try {
    expect((await s.call('overview', {})).tiles.lights.of).toBeGreaterThan(0);
    expect((await s.call('rules', { limit: 50 })).total).toBeGreaterThan(0);
    expect(box.key as PeerIdString).toMatch(/^12D3KooW/);
  } finally {
    await s.close();
  }
});
