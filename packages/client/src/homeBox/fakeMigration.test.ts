import { HOME_API as HOME_API_1 } from '@whombat/home-api';
import {
  HaCandidates,
  HaHandOver,
  type HomeCallName,
  type HomeLiveMessage,
  homeAnswerOutput,
  type Migration,
} from '@whombat/home-api/v2';
import { HOME_BOX } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { createFakeHomeApp, fakeWhombatHomeCall } from '../homeBoxApp/fake';
import { createFakeHomeBox } from './fake';
import {
  createFakeMigration,
  FAKE_HOME_ASSISTANT,
  FAKE_MIGRATION_SCENARIOS,
  type FakeMigrationScenario,
  type FakeMigrationSnapshot,
  type FakeMigrationWho,
} from './fakeMigration';
import { createFakeHomeRules } from './fakeRules';
import { HomeBoxV2Error } from './v2/whombat';

const NOW = new Date('2026-12-12T14:00:00+01:00');
const now = () => NOW;
const MARA: FakeMigrationWho = { role: 'owner', name: 'Mara Okafor' };
const INES: FakeMigrationWho = { role: 'admin', name: 'Ines Rahman' };
const TEO: FakeMigrationWho = { role: 'member', name: 'Teo Lindqvist' };

function world(
  input: { scenario?: FakeMigrationScenario; snapshot?: FakeMigrationSnapshot; scored?: boolean } = {},
) {
  const home = createFakeHomeBox({
    world: 'paired',
    now,
    owner: MARA.name,
    controlTiming: { reportMs: 1, stepMs: 1 },
  });
  const said: HomeLiveMessage[] = [];
  const rules = createFakeHomeRules({
    now,
    owner: MARA.name,
    emit: (m) => said.push(m),
    control: async (control) => {
      const { body } = await home.call({ api: HOME_API_1, lang: 'en', call: 'control', input: control });
      const res = body as { ok: boolean; output?: unknown; error?: unknown };
      if (!res.ok) throw { error: res.error };
      return res.output as never;
    },
  });
  const move = createFakeMigration({
    now,
    home,
    rules,
    owner: MARA.name,
    admin: INES.name,
    through: 'Burrow HQ',
    emit: (m) => said.push(m),
    ...input,
  });
  home.subscribeLive?.((m) => said.push(move.live(m as unknown as HomeLiveMessage)));
  const ask = async (call: string, args: Record<string, unknown> = {}, who: FakeMigrationWho = MARA) => {
    const out = await move.answer(call, args, who);
    if (!out) throw new Error(`${call} isn't the move's`);
    return out;
  };
  /** The answer as Home API 2 reads it: every output must fit the contract. */
  const read = async <N extends HomeCallName>(
    call: N,
    args: Record<string, unknown> = {},
    who: FakeMigrationWho = MARA,
  ) => {
    const out = await ask(call, args, who);
    if (!out.ok) throw new Error(`${call}: ${JSON.stringify(out.error)}`);
    return homeAnswerOutput(call, out.output);
  };
  const step = (args: Record<string, unknown>, who: FakeMigrationWho = MARA) =>
    read('migration.set', args, who) as Promise<Migration>;
  const refused = async (args: Record<string, unknown>, who: FakeMigrationWho = MARA) => {
    const out = await ask('migration.set', args, who);
    if (out.ok) throw new Error('it took the step');
    return out.error;
  };
  const rows = () => rules.rows();
  const ruleOf = (id: string) => rows().find((r) => r.rule === id);
  return { home, rules, move, said, ask, read, step, refused, rows, ruleOf };
}

const takeOver = (what: Record<string, unknown>) => ({ do: 'take_over', what });
const handBack = (what: Record<string, unknown>) => ({ do: 'hand_back', what });

describe('the made-up move from Home Assistant', () => {
  it('starts from each scenario in the contract’s shape', async () => {
    const states: Record<FakeMigrationScenario, Migration['state']> = {
      not_started: 'not_started',
      bring_in: 'setting_up',
      rooms: 'setting_up',
      choose: 'setting_up',
      shadow: 'shadow',
      ready: 'shadow',
      taking_over: 'taking_over',
      done: 'done',
    };
    for (const scenario of FAKE_MIGRATION_SCENARIOS) {
      const w = world({ scenario });
      const m = await w.read('migration');
      expect(m.state, scenario).toBe(states[scenario]);
      await w.read('overview', {}, TEO);
      await w.read('pause');
      await w.read('shadow.week');
    }
    expect((await world({ scenario: 'rooms' }).read('migration')).step).toBe('rooms');
    expect((await world({ scenario: 'bring_in' }).read('migration')).takeOver).toBeNull();
    expect((await world({ scenario: 'not_started' }).read('homeAssistant')).connection).toBeNull();

    // As a Home box that reads Home Assistant only for Bring in: no score, nothing to wait for, ready at once.
    const now = await world({ scenario: 'shadow' }).read('migration');
    expect(now.homeAssistant).toMatchObject({ url: FAKE_HOME_ASSISTANT.url, through: 'Burrow HQ' });
    expect(now.shadow).toMatchObject({
      by: INES.name,
      needs: 0,
      ready: now.shadow?.since,
      today: null,
      homeAssistant: null,
      sent: 0,
      refused: { count: 3 },
    });

    // As an older Home box: today's score and the seven good days it needs.
    const shadow = await world({ scenario: 'shadow', scored: true }).read('migration');
    expect(shadow.shadow).toMatchObject({
      by: INES.name,
      goodDays: 6,
      needs: 7,
      ready: null,
      sent: 0,
      today: { matched: 99.4, toExplain: 1 },
      refused: { count: 3 },
    });
    expect(shadow.shadow?.homeAssistant?.on).toBe(shadow.shadow?.homeAssistant?.automations);
    expect(shadow.shadow?.refused.latest.filter((r) => r.by.name === TEO.name)).toHaveLength(2);
    expect((await world({ scenario: 'ready', scored: true }).read('migration')).shadow?.ready).not.toBeNull();

    const taking = await world({ scenario: 'taking_over' }).read('migration');
    const groups = taking.takeOver?.rooms.groups ?? [];
    expect(groups[0]?.group).toBe('whole-home');
    expect(groups.filter((g) => g.state === 'taken')).toHaveLength(3);
    expect(groups.find((g) => g.state === 'needs_look')?.problem).toMatchObject({ why: 'unreachable' });
    expect(taking.takeOver?.control).toMatchObject({ state: 'taken', by: MARA.name });
    expect(taking.takeOver?.energy.state).toBe('waiting');

    const done = await world({ scenario: 'done' }).read('migration');
    expect(done.done).not.toBeNull();
    expect(done.takeOver?.energy.state).toBe('taken');
  });

  it('has the ledger read Home Assistant when Bring in did, and dates nothing in it after now', async () => {
    // Two days of the examples after a Bring in a week ago, and squeezed into the minutes since a Bring in just now.
    for (const scenario of ['taking_over', 'choose'] as const) {
      const w = world({ scenario });
      const out = await w.read('migration.ledger', { action: 'summary' });
      if (out.status !== 'summary') throw new Error(out.status);
      const { homeAssistant, score, earlier } = out.summary;
      expect(homeAssistant?.read, scenario).toBe(w.move.snapshot().broughtIn);
      const [read, first, second] = [
        homeAssistant?.read,
        earlier?.baseline.frozen,
        score?.baseline.frozen,
      ].map((t) => Date.parse(t ?? '')) as [number, number, number];
      expect(read <= first && first <= second && second <= NOW.getTime(), scenario).toBe(true);
    }
  });

  it('groups rooms one automation runs together, and names the quiet rooms', async () => {
    const m = await world({ scenario: 'choose' }).read('migration');
    const kitchen = m.takeOver?.rooms.groups.find((g) => g.group === 'kitchen');
    expect(kitchen?.rooms.map((r) => r.room)).toEqual(['kitchen', 'living-room']);
    expect(m.takeOver?.rooms.quiet.map((r) => r.room)).toEqual(['utility-room', 'garden']);
    expect(m.takeOver?.rooms.stay.length).toBeGreaterThan(0);
    expect(m.takeOver?.rooms.groups.every((g) => g.state === 'waiting')).toBe(true);
  });

  it('refuses steps out of their order, and changes nothing', async () => {
    const fresh = world();
    expect(await fresh.refused({ do: 'shadow' })).toEqual({ code: 'migration', problem: 'not_brought_in' });
    expect(await fresh.refused(takeOver({ stage: 'control' }))).toMatchObject({ problem: 'not_brought_in' });
    expect(await fresh.refused({ do: 'keep_listening' })).toMatchObject({ problem: 'not_in_shadow' });
    expect(await fresh.refused({ do: 'home_assistant', through: 'Burrow HQ', ha: null })).toEqual({
      code: 'home_assistant',
      problem: 'not_connected',
    });

    const choose = world({ scenario: 'choose' });
    expect(await choose.refused(takeOver({ stage: 'room', group: 'kitchen' }))).toMatchObject({
      problem: 'control_first',
    });
    expect(await choose.refused(takeOver({ stage: 'energy' }))).toMatchObject({ problem: 'control_first' });
    expect(await choose.refused(takeOver({ stage: 'room', group: 'cellar' }))).toEqual({
      code: 'not_found',
      what: 'room_group',
    });

    const taking = world({ scenario: 'taking_over' });
    expect(await taking.refused({ do: 'shadow' })).toMatchObject({ problem: 'hand_back_first' });
    expect(await taking.refused(takeOver({ stage: 'energy' }))).toMatchObject({ problem: 'rooms_first' });
    expect((await taking.read('migration')).state).toBe('taking_over');
  });

  it('previews the same devices and rooms it found, and brings those counts in', async () => {
    const w = world({ scenario: 'bring_in' });
    const found = w.move.found();
    const p = await w.read('import.preview', { from: { kind: 'home_assistant' } });
    expect(p).toMatchObject({ devices: found.devices, rooms: found.rooms, adds: found.devices });
    const both = await w.read('import.preview', {
      from: { kind: 'zip', bytes: 22, sha256: 'a'.repeat(64), combineLive: true },
    });
    expect(both).toMatchObject({ devices: p.devices, rooms: p.rooms, makers: p.makers });
    expect(p.makers.reduce((sum, maker) => sum + maker.devices, 0)).toBe(p.devices);
    expect(p.makers.reduce((sum, maker) => sum + maker.values, 0)).toBe(p.values);
    for (const maker of p.makers)
      expect(maker.kinds.reduce((sum, kind) => sum + kind.count, 0)).toBe(maker.devices);
    expect(await w.read('import.commit', { preview: p.preview })).toMatchObject({
      added: found.devices,
      rooms: found.rooms,
    });
    expect((await w.read('import.preview', { from: { kind: 'home_assistant' } })).adds).toBe(0);
  });

  it('walks the wizard’s steps, and each step is idempotent', async () => {
    const w = world();
    await w.read(
      'homeAssistant.set',
      { connection: { url: FAKE_HOME_ASSISTANT.url, token: 'x'.repeat(40) } },
      INES,
    );
    let m = await w.step({ do: 'home_assistant', through: 'Burrow HQ', ha: FAKE_HOME_ASSISTANT.ha }, INES);
    expect(m).toMatchObject({ state: 'setting_up', step: 'home_assistant', started: { by: INES.name } });
    m = await w.step({ do: 'step', step: 'bring_in' }, INES);
    expect(m.step).toBe('bring_in');
    const preview = await w.read('import.preview', { from: { kind: 'home_assistant' } }, INES);
    expect(preview.automations?.ownVersions).toBe(13);
    expect(preview.automations?.stay).toEqual({ automations: 3, scenes: 1 });
    await w.read('import.commit', { preview: preview.preview }, INES);
    m = await w.read('migration');
    expect(m.takeOver?.control.state).toBe('ready');
    // Bring in writes Home's own versions switched off: Home Assistant runs everything.
    expect(w.rows().filter((r) => r.takesOver.length > 0 && r.on)).toEqual([]);
    expect(await w.step({ do: 'step', step: 'bring_in' }, INES)).toEqual(m);
  });

  it('pauses control for Shadow, refuses a control and counts it, and sends nothing', async () => {
    const w = world({ scenario: 'choose', scored: true });
    const m = await w.step({ do: 'shadow' }, INES);
    expect(m.shadow).toMatchObject({ by: INES.name, goodDays: 0, sent: 0, refused: { count: 0 } });
    expect(await w.read('pause')).toMatchObject({ paused: true, by: INES.name, reason: 'shadow' });
    expect((await w.read('overview')).pause).toMatchObject({ paused: true, reason: 'shadow' });
    expect(w.said.find((s) => s.kind === 'control')).toMatchObject({ paused: true, reason: 'shadow' });
    expect(w.said.some((s) => s.kind === 'changed' && s.what.includes('migration'))).toBe(true);

    const control = await w.ask(
      'control',
      { device: 'kitchen-ceiling', control: 'on', value: true, request: 'req-shadow-1' },
      TEO,
    );
    expect(control).toMatchObject({ ok: false, error: { code: 'paused', by: INES.name } });
    const after = await w.read('migration');
    expect(after.shadow?.refused).toEqual({
      count: 1,
      latest: [{ at: NOW.toISOString(), by: { who: 'person', name: TEO.name }, device: 'kitchen-ceiling' }],
    });
    expect(after.shadow?.sent).toBe(0);
    expect(await w.step({ do: 'shadow' })).toEqual(after);

    const week = await w.read('shadow.week');
    expect(week.days.at(-1)).toMatchObject({ state: 'today', matched: 98.8, toExplain: 2 });
    w.move.goodDays(7);
    const ready = await w.read('migration');
    expect(ready.shadow).toMatchObject({ goodDays: 7, ready: NOW.toISOString() });
    expect((await w.read('shadow.week')).verdict).toBe('passed');
    const kept = await w.step({ do: 'keep_listening' }, INES);
    expect(kept.shadow?.keepListening).toBe(NOW.toISOString());
  });

  it('a day’s score is never 100 while a reading differs unexplained', async () => {
    const week = await world().read('shadow.week');
    const today = week.days.find((d) => d.state === 'today');
    expect(today?.toExplain).toBeGreaterThan(0);
    expect(today?.matched).toBeLessThan(100);
    expect(week.days.filter((d) => d.state === 'clean').every((d) => d.matched === 100)).toBe(true);
  });

  it('takes over control, then each room, then the energy manager', async () => {
    const w = world({ scenario: 'ready' });
    expect(await w.refused(takeOver({ stage: 'control' }), INES)).toEqual({
      code: 'not_allowed',
      need: 'owner',
    });
    let m = await w.step(takeOver({ stage: 'control' }));
    expect(m).toMatchObject({
      state: 'taking_over',
      shadow: null,
      takeOver: { control: { state: 'taken' } },
    });
    expect((await w.read('pause')).paused).toBe(false);
    expect(m.takeOver?.rooms.groups.every((g) => g.state === 'ready')).toBe(true);

    const groups = m.takeOver?.rooms.groups ?? [];
    for (const [n, g] of groups.entries()) {
      m = await w.step(takeOver({ stage: 'room', group: g.group }), INES);
      expect(m.takeOver?.rooms.groups[n]).toMatchObject({ state: 'taken', by: INES.name });
      for (const rule of g.rules) {
        const row = w.ruleOf(rule);
        expect(row?.on).toBe(true);
        expect(row?.takesOver.every((c) => c.state === 'off')).toBe(true);
      }
      if (n < groups.length - 1)
        expect(await w.refused(takeOver({ stage: 'energy' }))).toMatchObject({ problem: 'rooms_first' });
    }
    expect(m.takeOver?.rooms.state).toBe('taken');
    expect(m.takeOver?.energy.state).toBe('ready');
    expect(w.said.some((s) => s.kind === 'changed' && s.what.includes('rules'))).toBe(true);

    m = await w.step(takeOver({ stage: 'energy' }), INES);
    expect(m.state).toBe('done');
    expect(m.done).toBe(NOW.toISOString());
    expect(w.ruleOf(m.takeOver?.energy.rule as string)?.on).toBe(true);
    expect(await w.step(takeOver({ stage: 'energy' }))).toEqual(m);
  });

  it('a group needs a look when Home Assistant doesn’t answer, and takes again once it does', async () => {
    const w = world({ scenario: 'ready' });
    await w.step(takeOver({ stage: 'control' }));
    w.rules.setHaAnswers(false);
    let m = await w.step(takeOver({ stage: 'room', group: 'kitchen' }), INES);
    const kitchen = m.takeOver?.rooms.groups.find((g) => g.group === 'kitchen');
    expect(kitchen).toMatchObject({ state: 'needs_look', problem: { why: 'unreachable' } });
    expect(kitchen?.rules.every((r) => w.ruleOf(r)?.on === false)).toBe(true);
    w.rules.setHaAnswers(true);
    m = await w.step(takeOver({ stage: 'room', group: 'kitchen' }), INES);
    expect(m.takeOver?.rooms.groups.find((g) => g.group === 'kitchen')?.state).toBe('taken');
  });

  it('starts Shadow ready at once, and back there after Hand back everything', async () => {
    const w = world({ scenario: 'choose' });
    const m = await w.step({ do: 'shadow' }, INES);
    expect(m.shadow).toMatchObject({ needs: 0, ready: NOW.toISOString(), today: null, homeAssistant: null });
    const done = world({ scenario: 'done' });
    const back = await done.step(handBack({ stage: 'everything' }), INES);
    expect(back.shadow).toMatchObject({ needs: 0, ready: NOW.toISOString() });
  });

  it('hands a room back, and everything back to Shadow', async () => {
    const w = world({ scenario: 'done', scored: true });
    const before = await w.read('migration');
    const kitchen = before.takeOver?.rooms.groups.find((g) => g.group === 'kitchen');
    let m = await w.step(handBack({ stage: 'room', group: 'kitchen' }), INES);
    expect(m.state).toBe('taking_over');
    expect(m.done).toBeNull();
    expect(m.takeOver?.rooms.groups.find((g) => g.group === 'kitchen')?.state).toBe('ready');
    for (const rule of kitchen?.rules ?? []) {
      expect(w.ruleOf(rule)?.on).toBe(false);
      expect(w.ruleOf(rule)?.takesOver.every((c) => c.state === 'on')).toBe(true);
    }

    m = await w.step(handBack({ stage: 'everything' }), INES);
    expect(m).toMatchObject({ state: 'shadow', shadow: { goodDays: 0, by: INES.name, ready: null } });
    expect(m.takeOver?.control.state).toBe('ready');
    expect(m.takeOver?.energy.state).toBe('waiting');
    expect(w.rows().filter((r) => r.takesOver.length > 0 && r.on)).toEqual([]);
    expect(await w.read('pause')).toMatchObject({ paused: true, reason: 'shadow' });
  });

  it('shows the card on Home: where the wizard was only to owners and admins', async () => {
    const rooms = world({ scenario: 'rooms' });
    expect((await rooms.read('overview', {}, INES)).migration).toMatchObject({
      state: 'setting_up',
      step: 'rooms',
      guessesOpen: 4,
    });
    expect((await rooms.read('overview', {}, TEO)).migration).toMatchObject({
      step: null,
      guessesOpen: null,
    });

    const shadow = world({ scenario: 'shadow' });
    expect((await shadow.read('overview', {}, TEO)).migration?.shadow).toEqual({
      goodDays: 0,
      needs: 0,
      ready: true,
    });
    const scored = world({ scenario: 'shadow', scored: true });
    expect((await scored.read('overview', {}, TEO)).migration?.shadow).toEqual({
      goodDays: 6,
      needs: 7,
      ready: false,
    });
    const taking = world({ scenario: 'taking_over' });
    expect((await taking.read('overview', {}, TEO)).migration?.takeOver).toEqual({
      rooms: { taken: 3, of: 6 },
      energy: false,
    });
  });

  it('keeps the move across a reload: the pause and the taken rooms come back', async () => {
    const taking = world({ scenario: 'taking_over' });
    await taking.step(handBack({ stage: 'room', group: 'bathroom' }), INES);
    const was = await taking.read('migration');
    const again = world({ snapshot: JSON.parse(JSON.stringify(taking.move.snapshot())) });
    expect(await again.read('migration')).toEqual(was);
    for (const g of was.takeOver?.rooms.groups ?? [])
      for (const rule of g.rules) expect(again.ruleOf(rule)?.on, g.group).toBe(g.state === 'taken');

    const shadow = world({ scenario: 'shadow' });
    const back = world({ snapshot: JSON.parse(JSON.stringify(shadow.move.snapshot())) });
    expect(await back.read('pause')).toMatchObject({ paused: true, reason: 'shadow' });
    expect(await back.read('migration')).toEqual(await shadow.read('migration'));
  });

  it('lists Bring in’s guesses in the asker’s language, a page at a time, and takes the answers', async () => {
    const w = world({ scenario: 'rooms' });
    const all = await w.read('import.review', {}, INES);
    expect(all.counts).toEqual({ guesses: 4, merges: 1, notes: 0, open: 4 });
    expect(all.items.map((i) => i.kind)).toEqual(['guess', 'guess', 'guess', 'guess', 'merge']);
    expect(new Set(all.items.map((i) => i.why))).toEqual(
      new Set(['room_number', 'room_name', 'sensor_kind', 'floor', 'rooms_made_one']),
    );
    const dutch = await w.read('import.review', {}, { ...INES, lang: 'nl' });
    expect(dutch.items[0]?.says).not.toBe(all.items[0]?.says);

    const first = await w.read('import.review', { limit: 2 }, INES);
    expect(first.items).toHaveLength(2);
    const rest = await w.read('import.review', { limit: 50, after: first.next }, INES);
    expect([...first.items, ...rest.items].map((i) => i.item)).toEqual(all.items.map((i) => i.item));
    expect(rest.next).toBeNull();
    expect((await w.read('import.review', { open: true }, INES)).items).toHaveLength(4);

    const guess = all.items[0];
    const merge = all.items[4];
    expect(await w.ask('import.review.check', { item: guess?.item, answer: 'keep_apart' }, INES)).toEqual({
      ok: false,
      error: { code: 'invalid_input', paths: ['answer'] },
    });
    expect(
      await w.read('import.review.check', { item: merge?.item, answer: 'keep_apart' }, INES),
    ).toMatchObject({
      checked: { by: INES.name, answer: 'keep_apart' },
    });
    expect(await w.ask('import.review.check', { item: 'guess:nothing', answer: 'right' }, INES)).toEqual({
      ok: false,
      error: { code: 'not_found', what: 'review_item' },
    });

    const placed = await w.read(
      'devices.place',
      { device: 'bedroom-lamp', room: 'study', item: guess?.item },
      INES,
    );
    expect(placed).toMatchObject({
      device: 'bedroom-lamp',
      room: 'study',
      item: { checked: { by: INES.name, answer: 'changed' }, target: { room: { room: 'study' } } },
    });
    expect(w.home.homeState?.devices.find((d) => d.id === 'bedroom-lamp')?.room).toBe('study');
    expect((await w.read('overview', {}, INES)).migration?.guessesOpen).toBe(3);
    expect(
      await w.ask('devices.place', { device: 'study-desk-lamp', room: null, item: guess?.item }, INES),
    ).toEqual({
      ok: false,
      error: { code: 'invalid_input', paths: ['item'] },
    });
  });
});

describe('the made-up Home box and Whombat in fixture mode', () => {
  it('answers the move through the session, with taking control over the owner’s', async () => {
    const admin = createFakeHomeApp({ as: 'admin', now, migration: 'ready' });
    await expect(
      admin.session.call('migration.set', { do: 'take_over', what: { stage: 'control' } }),
    ).rejects.toMatchObject({ error: { code: 'not_allowed', need: 'owner' } });
    const member = createFakeHomeApp({ as: 'member', now, migration: 'ready' });
    await expect(member.session.call('migration', {})).rejects.toBeInstanceOf(HomeBoxV2Error);
    const owner = createFakeHomeApp({ as: 'owner', now, migration: 'ready' });
    const m = await owner.session.call('migration.set', { do: 'take_over', what: { stage: 'control' } });
    expect(m.state).toBe('taking_over');
    expect(m.homeAssistant?.through).toBe('Home Whombat');
  });

  it('lists the Home Assistants its Whombat reaches, and mints a token for the Home box', () => {
    const app = createFakeHomeApp({ as: 'owner', now });
    const listed = fakeWhombatHomeCall(app, 'ha.candidates', {}, { now });
    if (!listed.ok) throw new Error('no candidates');
    const { candidates } = HaCandidates.parse(listed.output);
    expect(candidates.map((c) => c.test.state)).toEqual(['works', 'cant_use']);
    const handed = fakeWhombatHomeCall(app, 'ha.handOver', {
      connection: FAKE_HOME_ASSISTANT.connection,
      box: HOME_BOX.key,
    });
    if (!handed.ok) throw new Error('no token');
    expect(HaHandOver.parse(handed.output).tokenName).toBe('Whombat Home · Linden Lane');
    expect(
      fakeWhombatHomeCall(app, 'ha.handOver', { connection: candidates[1]?.connection, box: HOME_BOX.key }),
    ).toMatchObject({ ok: false, error: { code: 'home_assistant', problem: 'not_admin' } });
    expect(
      fakeWhombatHomeCall(app, 'ha.handOver', { connection: 'con_nothinghere', box: HOME_BOX.key }),
    ).toMatchObject({ ok: false, error: { code: 'home_assistant' } });
  });
});

describe('clearing the made-up import', () => {
  it('previews, refuses a stale confirmation and clears in the contract’s shape', async () => {
    const w = world({ scenario: 'shadow' });
    const first = await w.read('migration.clearImport');
    expect(first).toMatchObject({ state: 'preview', confirm: expect.any(String) });
    await w.step({ do: 'keep_listening' });
    const again = await w.read('migration.clearImport', { confirm: first.confirm });
    expect(again.state).toBe('preview');
    expect(again.confirm).not.toBe(first.confirm);
    expect((await w.read('migration.clearImport', { confirm: again.confirm })).state).toBe('cleared');
    expect((await w.read('migration')).state).toBe('not_started');
    expect((await w.read('pause')).paused).not.toBe(false);
    expect((await w.read('migration.clearImport')).state).toBe('empty');
  });
  it('asks for Hand back while Home runs part of the home', async () => {
    const w = world({ scenario: 'taking_over' });
    expect(await w.read('migration.clearImport')).toMatchObject({ state: 'hand_back', confirm: null });
  });
});
