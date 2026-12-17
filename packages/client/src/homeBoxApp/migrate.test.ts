import type { HaCandidates, Migration, MigrationCard, RuleRow, ShadowWeek } from '@whombat/home-api/v2';
import { ImportPreview } from '@whombat/home-api/v2';
import {
  CALL_EXAMPLES,
  MIGRATION_CARDS,
  MIGRATION_OLDER_CALLS,
  MIGRATION_SHADOW,
  RULE_IDS,
} from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import {
  type HomeMigrateWhombatAnswer,
  homeMigrateBringInView,
  homeMigrateGroupHeld,
  homeMigrateGroupPairs,
  homeMigrateGuessesView,
  homeMigrateHandBackRows,
  homeMigrateHaRow,
  homeMigrateMayChangeHa,
  homeMigrateMayRun,
  homeMigratePausedRow,
  homeMigratePickView,
  homeMigratePrevStep,
  homeMigrateProblemText,
  homeMigrateScoreless,
  homeMigrateScreen,
  homeMigrateSettingsRow,
  homeMigrateShadowView,
  homeMigrateStepsView,
  homeMigrateTakeOverView,
  homeMigrateTokenLine,
  homeMigrationSpoken,
} from './migrate';
import { homeMigrateCardView } from './migrateCard';
import { homeMigrateWords } from './words';

const o = { locale: 'en', timeZone: 'Europe/Amsterdam' };
const w = homeMigrateWords('en');
const HOME = 'Linden Lane';

const shadow = MIGRATION_SHADOW as unknown as Migration;
const takingOver = CALL_EXAMPLES['migration.set'].output as unknown as Migration;
const candidates = CALL_EXAMPLES['ha.candidates'].output as unknown as HaCandidates;
const week = MIGRATION_OLDER_CALLS['shadow.week'].output as unknown as ShadowWeek;

/** Shadow on a Home box that stops reading Home Assistant after Bring in: no score, nothing to wait for. */
function scoreless(m: Migration): Migration {
  const s = m.shadow;
  if (!s) throw new Error('no shadow');
  return {
    ...m,
    shadow: { ...s, today: null, goodDays: 0, needs: 0, ready: s.since, homeAssistant: null },
  } as Migration;
}

const answer = (
  device: string,
  name: string,
  a: HaCandidates | null,
  testing = false,
): HomeMigrateWhombatAnswer => ({
  device,
  name,
  answer: a,
  testing,
});

describe('who runs the move, and on which Home box', () => {
  it('is for owners and admins, on a Home box at 2.4 or later', () => {
    expect(homeMigrateMayRun('owner')).toBe(true);
    expect(homeMigrateMayRun('admin')).toBe(true);
    expect(homeMigrateMayRun('member')).toBe(false);
    expect(homeMigrateMayRun(null)).toBe(false);
    expect(homeMigrationSpoken({ major: 2, minor: 4 })).toBe(true);
    expect(homeMigrationSpoken({ major: 2, minor: 3 })).toBe(false);
    expect(homeMigrationSpoken(null)).toBe(false);
  });

  it('opens where the move stands', () => {
    expect(homeMigrateScreen({ state: 'not_started', step: null })).toBe('home_assistant');
    expect(homeMigrateScreen({ state: 'setting_up', step: 'rooms' })).toBe('rooms');
    expect(homeMigrateScreen(shadow)).toBe('shadow');
    expect(homeMigrateScreen(takingOver)).toBe('take_over');
    expect(homeMigrateScreen({ state: 'done', step: null })).toBe('take_over');
  });

  it('counts the wizard’s four steps, and Back goes one step back', () => {
    const v = homeMigrateStepsView('rooms', o);
    expect(v.steps.map((s) => s.state)).toEqual(['done', 'done', 'now', 'later']);
    expect(v.now).toBe(w.steps.rooms);
    expect(homeMigratePrevStep('home_assistant')).toBeNull();
    expect(homeMigratePrevStep('choose')).toBe('rooms');
  });

  it('says the Home box’s refusals in its own words', () => {
    const order = new HomeBoxV2Error({ code: 'migration', problem: 'control_first' } as never);
    expect(homeMigrateProblemText(order, o)).toBe(w.problems.control_first);
    const owner = new HomeBoxV2Error({ code: 'not_allowed', need: 'owner' } as never);
    expect(homeMigrateProblemText(owner, o)).toBe(w.problems.owner);
    expect(homeMigrateProblemText(new Error('x'), o)).toBe(w.problems.other);
  });
});

describe('step 1: which Home Assistant', () => {
  it('lists each Home Assistant once, picks the first that works and says why another can’t be used', () => {
    const v = homeMigratePickView([answer('hq', 'Burrow HQ', candidates)], HOME, o);
    expect(v.rows.map((r) => r.state)).toEqual(['works', 'cant_use']);
    expect(v.first).toBe(v.rows[0]?.key);
    expect(v.rows[0]?.at.hole).toBe('10.100.20.10:8123');
    expect(v.rows[0]?.through).toContain('Burrow HQ');
    expect(v.rows[1]?.line).toContain('Burrow HQ');
    expect(v.tested).not.toBeNull();
    expect(v.none).toBeNull();
  });

  it('offers a Home Assistant without KNX, and says KNX was found only when it was', () => {
    const [knx] = candidates.candidates;
    if (knx?.test.state !== 'works') throw new Error('the example’s first Home Assistant works');
    const noKnx = { ...knx, test: { ...knx.test, found: { ...knx.test.found, knx: false } } };
    const [withKnx] = homeMigratePickView([answer('hq', 'Burrow HQ', { candidates: [knx] })], HOME, o).rows;
    const [without] = homeMigratePickView([answer('hq', 'Burrow HQ', { candidates: [noKnx] })], HOME, o).rows;
    expect(withKnx?.line).toContain(w.pick.knx);
    expect(without?.state).toBe('works');
    expect(without?.line).not.toContain(w.pick.knx);
  });

  it('keeps one row when two Whombats reach the same Home Assistant, the way that works first', () => {
    const broken: HaCandidates = {
      candidates: candidates.candidates.slice(0, 1).map((c) => ({
        ...c,
        connection: 'con_riverside',
        test: { state: 'cant_use', checked: c.test.checked, problem: 'unreachable' },
      })) as HaCandidates['candidates'],
    };
    const v = homeMigratePickView(
      [answer('river', 'Riverside', broken), answer('hq', 'Burrow HQ', candidates)],
      HOME,
      o,
    );
    const row = v.rows.find((r) => r.state === 'works');
    expect(v.rows).toHaveLength(2);
    expect(row?.via.map((x) => x.whombat)).toEqual(['Burrow HQ', 'Riverside']);
    expect(row?.through).toContain('Riverside');
    const token = row ? homeMigrateTokenLine(row, HOME, o) : '';
    expect(token).toContain('Burrow HQ');
    expect(token).toContain(HOME);
  });

  it('says so while it tests, and when no Whombat reaches one', () => {
    expect(homeMigratePickView([answer('hq', 'Burrow HQ', null, true)], HOME, o)).toMatchObject({
      testing: true,
      none: null,
    });
    expect(homeMigratePickView([answer('hq', 'Burrow HQ', { candidates: [] })], HOME, o).none).toBe(
      w.pick.none,
    );
  });
});

describe('step 2: Bring in', () => {
  it('offers to commit dashboard and light data even when there are no new native devices', () => {
    const preview = ImportPreview.parse({ ...MIGRATION_OLDER_CALLS['import.preview'].output, adds: 0 });
    expect(homeMigrateBringInView(preview, o).submit).toBeNull();
    for (const files of [false, true]) {
      const sources = { live: true, files, fromFiles: files ? { yamlEntities: 0, starts: true } : null };
      expect(homeMigrateBringInView({ ...preview, sources }, o).submit).toBe('Bring in');
    }
  });

  it('groups what it brings in and names the button by its devices', () => {
    const preview = MIGRATION_OLDER_CALLS['import.preview'].output as never;
    const v = homeMigrateBringInView(preview, o);
    const keys = v.groups.map((g) => g.key);
    expect(keys).toContain('devices');
    expect(keys).toContain('auto');
    expect(v.groups.find((g) => g.key === 'devices')?.rows.length).toBeGreaterThan(0);
    expect(v.submit ?? '').toMatch(/\d/);
  });
});

describe('step 3: rooms and guesses', () => {
  it('shows each guess with what it is about, and who checked one already', () => {
    const review = CALL_EXAMPLES['import.review'].output as never;
    const v = homeMigrateGuessesView(review, { ...o, you: 'Mara Okafor' });
    expect(v.rows).toHaveLength(3);
    const merge = v.rows.find((r) => r.item.startsWith('merge:'));
    expect(merge?.icon).toBe('merge');
    expect(merge?.checked?.small ?? merge?.checked?.text).toContain('Ines Rahman');
    const sensor = v.rows.find((r) => r.item.includes('knx-dpt'));
    expect(sensor?.icon).toBe('sensor');
    expect(sensor?.actions).toBe('right');
    expect(sensor?.device).toBe('office-air');
  });
});

describe('Shadow', () => {
  it('reads the day’s score, the good days, nothing sent and Home Assistant untouched', () => {
    const v = homeMigrateShadowView(shadow, week, null, o);
    expect(v?.tiles.map((t) => t.key)).toEqual(['matched', 'good', 'sent', 'ha']);
    expect(v?.tiles[0]?.value).toContain('99.4');
    expect(v?.tiles[1]?.value).toContain('6');
    expect(v?.tiles[2]?.tone).toBe('ok');
    expect(v?.tiles[3]?.value).toContain('36');
    expect(v?.days.at(-1)?.state).toBe('today');
    expect(v?.ready).toBeNull();
    expect(v?.takeNow).toBe(true);
    expect(v?.nothingSent).toContain('Teo Lindqvist');
    expect(v?.nothingSent).toContain('Kitchen screen');
  });

  it('offers Take over after the seventh good day, until someone keeps listening', () => {
    const s = shadow.shadow;
    if (!s) throw new Error('no shadow');
    const ready = {
      ...shadow,
      shadow: { ...s, goodDays: 7, ready: '2026-12-12T00:00:00+01:00' },
    } as Migration;
    const v = homeMigrateShadowView(ready, week, null, o);
    expect(v?.ready).not.toBeNull();
    expect(v?.takeNow).toBe(false);
    expect(v?.ready?.line).toContain('11 December');
    const kept = {
      ...ready,
      shadow: { ...ready.shadow, keepListening: '2026-12-12T08:00:00+01:00' },
    } as Migration;
    expect(homeMigrateShadowView(kept, week, null, o)?.ready).toBeNull();
  });
});

describe('Shadow with nothing to wait for', () => {
  it('shows only that nothing was sent, with Take over at once', () => {
    const now = scoreless(shadow);
    expect(homeMigrateScoreless(now.shadow)).toBe(true);
    expect(homeMigrateScoreless(shadow.shadow)).toBe(false);
    const conn = {
      connection: { url: 'http://10.100.20.10:8123', state: 'ok', checked: '2026-12-14T09:30:00+01:00' },
    } as never;
    const v = homeMigrateShadowView(now, null, conn, o);
    expect(v).toMatchObject({
      scoreless: true,
      days: [],
      ready: null,
      takeNow: true,
      foot: null,
      haState: null,
    });
    expect(v?.tiles.map((t) => t.key)).toEqual(['sent']);
    expect(v?.free).toBe(w.shadow.free);
    expect(v?.nothingSent).toContain('Teo Lindqvist');
    // An older Home box keeps its week, and says nothing of not needing Home Assistant.
    expect(homeMigrateShadowView(shadow, week, null, o)).toMatchObject({ scoreless: false, free: null });
  });

  it('draws no dots and no good days on Home’s card, and offers Take over at once', () => {
    const card = MIGRATION_CARDS.shadowForAdmin as unknown as MigrationCard;
    const ready = { ...card, shadow: { goodDays: 0, needs: 0, ready: true } } as MigrationCard;
    const admin = homeMigrateCardView(ready, { ...o, role: 'admin' });
    expect(admin).toMatchObject({ kind: 'ready', primary: true, dots: null, line: w.card.shadowLineNow });
    expect(admin?.action).toBe(w.takeOver.take);
    expect(homeMigrateCardView(ready, { ...o, role: 'member' })).toMatchObject({
      action: null,
      dots: null,
      line: w.card.shadowMember,
    });
    // A Home box at 2.22 says the same before Shadow is ready, and starts without a week of listening.
    expect(homeMigrateCardView(card, { ...o, role: 'admin', scoreless: true })).toMatchObject({
      kind: 'shadow',
      dots: null,
      line: w.card.shadowLineNow,
    });
    const notStarted = { ...card, state: 'not_started', shadow: null } as MigrationCard;
    expect(homeMigrateCardView(notStarted, { ...o, role: 'owner', offer: null, scoreless: true })?.line).toBe(
      w.card.startLineNow,
    );
  });

  it('says in Settings that Take over waits on nobody', () => {
    const row = homeMigrateSettingsRow(scoreless(shadow), o);
    expect(row).toMatchObject({ strong: w.settings.rowShadowNow, action: 'take', primary: true });
    const base = { ...shadow, state: 'not_started', shadow: null } as unknown as Migration;
    expect(homeMigrateSettingsRow(base, { ...o, scoreless: true }).text).toBe(w.settings.rowNoneNow);
  });
});

describe('Take over', () => {
  it('goes in three steps, strictly in order, each with Hand back', () => {
    const v = homeMigrateTakeOverView(takingOver, HOME, { ...o, role: 'owner' });
    expect(v?.control).toMatchObject({ state: 'done', action: 'hand_back', ownerOnly: false });
    expect(v?.rooms.state).toBe('now');
    expect(v?.energy.state).toBe('wait');
    const by = new Map(v?.rooms.groups.map((g) => [g.group, g]));
    expect(by.get('whole-home')?.actions).toEqual(['take']);
    expect(by.get('living-room')?.actions).toEqual(['hand_back']);
    expect(by.get('hall')?.actions).toEqual(['try_again', 'hand_back']);
    expect(by.get('hall')?.tone).toBe('warn');
    expect(v?.rooms.progress).toMatchObject({ taken: 1, look: 1, ready: 1 });
    expect(v?.rooms.foot).toContain('Garden');
    expect(v?.everything).toBe(true);
  });

  it('leaves taking control to the owner', () => {
    const v = homeMigrateTakeOverView(shadow, HOME, { ...o, role: 'admin' });
    expect(v?.control).toMatchObject({ state: 'now', action: 'take', ownerOnly: true });
    expect(v?.rooms.state).toBe('wait');
    expect(v?.everything).toBe(false);
    expect(homeMigrateTakeOverView(shadow, HOME, { ...o, role: 'owner' })?.control.ownerOnly).toBe(false);
  });

  it('opens a room to its pairs: Home Assistant’s automation beside Home’s own', () => {
    const rule = {
      rule: RULE_IDS.livingSun,
      name: 'Blinds against the sun',
      says: 'When the sun is strong, the blinds close.',
      takesOver: [{ entity: 'automation.living_room_sun', name: 'Living room: sun', state: 'on' }],
    } as unknown as RuleRow;
    const group = takingOver.takeOver?.rooms.groups.find((g) => g.group === 'living-room');
    if (!group) throw new Error('no living room');
    const pairs = homeMigrateGroupPairs(group, [rule]);
    expect(pairs).toEqual([
      expect.objectContaining({ entity: 'automation.living_room_sun', name: 'Blinds against the sun' }),
    ]);
    expect(homeMigrateGroupPairs(group, [])).toEqual([]);
  });

  it('says which rules of a room a hold keeps back on a Home box without checks, and why', () => {
    const group = {
      ...takingOver.takeOver?.rooms.groups.find((g) => g.group === 'whole-home'),
    } as NonNullable<Migration['takeOver']>['rooms']['groups'][number];
    const row = (rule: string, on: boolean, entity: string) =>
      ({
        rule,
        on,
        takesOver: [{ entity, name: entity, state: 'unknown', switched: null }],
      }) as unknown as RuleRow;
    const held = { ...group, state: 'ready', rules: ['ru_a', 'ru_b', 'ru_c'] } as typeof group;
    const rules = [
      row('ru_a', true, 'automation.a'),
      row('ru_b', false, 'automation.b'),
      row('ru_c', false, 'automation.c'),
    ];
    // Take over went through for one and left two off: the AI move holds one, a deleted part the other.
    const out = homeMigrateGroupHeld(held, rules, new Set(['automation.b']));
    expect(out).toEqual({
      held: [
        { rule: 'ru_b', why: 'suggestion' },
        { rule: 'ru_c', why: 'deleted_part' },
      ],
      free: false,
    });
    // Before Take over only a suggestion is known to hold one; the others still go.
    const before = rules.map((r) => ({ ...r, on: false }));
    expect(homeMigrateGroupHeld(held, before, new Set(['automation.b']))).toEqual({
      held: [{ rule: 'ru_b', why: 'suggestion' }],
      free: true,
    });
    expect(homeMigrateGroupHeld(held, before, new Set())).toBeNull();
    // An older Home box's rules carry checks, which say why on the Take over page.
    const checked = rules.map((r) => ({
      ...r,
      check: { state: 'waiting', matched: 0, differed: 0, since: '' },
    }));
    expect(homeMigrateGroupHeld(held, checked as never, new Set(['automation.b']))).toBeNull();

    const m = {
      ...takingOver,
      takeOver: { ...takingOver.takeOver, rooms: { ...takingOver.takeOver?.rooms, groups: [held] } },
    } as Migration;
    const owner = homeMigrateTakeOverView(m, HOME, {
      ...o,
      role: 'owner',
      rules,
      holding: new Set(['automation.b']),
    })?.rooms.groups[0];
    expect(owner?.actions).toEqual([]);
    expect(owner?.line).toContain(w.takeOver.rooms.heldAnyway);
    const admin = homeMigrateTakeOverView(m, HOME, {
      ...o,
      role: 'admin',
      rules: before,
      holding: new Set(['automation.b']),
    })?.rooms.groups[0];
    expect(admin?.actions).toEqual(['take']);
    expect(admin?.line).not.toContain(w.takeOver.rooms.heldAnyway);
  });

  it('lists what Hand back everything gives back', () => {
    const rows = homeMigrateHandBackRows(takingOver, o);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.at(-1)?.name).toBe(w.takeOver.control.title);
  });
});

describe('the card on Home', () => {
  const card = MIGRATION_CARDS.shadowForAdmin as unknown as MigrationCard;
  const notStarted = {
    state: 'not_started',
    step: null,
    guessesOpen: null,
    shadow: null,
    takeOver: null,
  } as MigrationCard;

  it('offers the move only when a Whombat reaches a Home Assistant that works', () => {
    expect(homeMigrateCardView(notStarted, { ...o, role: 'owner' })).toBeNull();
    expect(homeMigrateCardView(notStarted, { ...o, role: 'member', offer: 'Burrow HQ' })).toBeNull();
    const start = homeMigrateCardView(notStarted, { ...o, role: 'admin', offer: 'Burrow HQ' });
    expect(start).toMatchObject({ kind: 'start', primary: true });
    expect(start?.line).toContain('Burrow HQ');
  });

  it('shows Shadow to everyone, its way in and its good days only to owners and admins', () => {
    const admin = homeMigrateCardView(card, { ...o, role: 'admin', matched: 99.4 });
    expect(admin).toMatchObject({ kind: 'shadow', dots: { good: 6, of: 7, today: true } });
    expect(admin?.action).not.toBeNull();
    expect(admin?.line).toContain('99.4');
    const member = homeMigrateCardView(card, { ...o, role: 'member' });
    expect(member).toMatchObject({ kind: 'shadow', action: null, dots: null });
    const ready = { ...card, shadow: { goodDays: 7, needs: 7, ready: true } } as MigrationCard;
    expect(homeMigrateCardView(ready, { ...o, role: 'owner' })).toMatchObject({
      kind: 'ready',
      primary: true,
    });
    const taking = MIGRATION_CARDS.takingOverForMember as unknown as MigrationCard;
    expect(homeMigrateCardView(taking, { ...o, role: 'member' })).toMatchObject({
      kind: 'taking',
      action: null,
    });
  });
});

describe('Settings', () => {
  it('says where the move stands, with the way back into it', () => {
    const base = {
      ...shadow,
      state: 'not_started',
      shadow: null,
      homeAssistant: null,
    } as unknown as Migration;
    expect(homeMigrateSettingsRow(base, o)).toMatchObject({ action: 'start', primary: true });
    const left = { ...base, state: 'setting_up', step: 'rooms' } as Migration;
    expect(homeMigrateSettingsRow(left, o).strong).toContain(w.steps.rooms);
    expect(homeMigrateSettingsRow(shadow, o)).toMatchObject({ action: 'open', primary: false });
    const s = shadow.shadow;
    if (!s) throw new Error('no shadow');
    const ready = { ...shadow, shadow: { ...s, ready: '2026-12-12T00:00:00+01:00' } } as Migration;
    expect(homeMigrateSettingsRow(ready, o)).toMatchObject({ action: 'take', primary: true });
    expect(homeMigrateSettingsRow(takingOver, o).strong).toContain('1');
    const done = { ...takingOver, state: 'done', done: '2026-12-20T10:00:00+01:00' } as Migration;
    expect(homeMigrateSettingsRow(done, o)).toMatchObject({ action: 'open', ghost: true });
  });

  it('names the Home Assistant it moves from and how it last answered', () => {
    const conn = {
      connection: { url: 'http://10.100.20.10:8123', state: 'ok', checked: '2026-12-14T09:30:00+01:00' },
    } as never;
    const row = homeMigrateHaRow(shadow, conn, HOME, o);
    expect(row.text?.hole).toBe('10.100.20.10:8123');
    expect(row.text?.before + (row.text?.after ?? '')).toContain('Burrow HQ');
    expect(row.state?.tone).toBe('ok');
    expect(row.changeWaits).toBeNull();
    expect(
      homeMigrateHaRow({ homeAssistant: null, state: 'not_started', takeOver: null }, null, HOME, o),
    ).toMatchObject({
      text: null,
      none: w.settings.haNone,
    });
  });

  it('lets another Home Assistant be picked only while Home runs nothing of the old one', () => {
    expect(homeMigrateMayChangeHa(shadow)).toBe(true);
    expect(homeMigrateMayChangeHa(takingOver)).toBe(false);
    expect(homeMigrateHaRow(takingOver, null, HOME, o).changeWaits).toBe(w.settings.haChangeWaits);
    // A room still switching counts, even before the move says it is taking over.
    const t = takingOver.takeOver;
    if (!t) throw new Error('the example takes over');
    const busy = {
      state: 'shadow',
      takeOver: {
        ...t,
        control: { ...t.control, state: 'ready' },
        rooms: {
          ...t.rooms,
          groups: t.rooms.groups.map((g, i) => ({ ...g, state: i === 0 ? 'switching' : 'ready' })),
        },
        energy: { ...t.energy, state: 'waiting' },
      },
    } as Migration;
    expect(homeMigrateMayChangeHa(busy)).toBe(false);
    expect(
      homeMigrateMayChangeHa({
        ...busy,
        takeOver: {
          ...t,
          control: { ...t.control, state: 'ready' },
          rooms: { ...t.rooms, groups: [] },
          energy: { ...t.energy, state: 'waiting' },
        },
      } as Migration),
    ).toBe(true);
  });

  it('says control is paused until Take over, since the home was brought in', () => {
    const pause = { since: '2026-12-05T10:16:00+01:00', by: 'Ines Rahman' };
    expect(homeMigratePausedRow(pause, 'Mara Okafor', o)).toEqual({
      strong: 'Paused until you take over',
      text: 'since Saturday 5 December, 10:16, when your home was brought in. Home only reads your devices. Turning this on is the first step of Take over.',
    });
  });
});

describe('Dutch', () => {
  it('has its own words for every step', () => {
    const nl = homeMigrateWords('nl');
    for (const step of ['bring_in', 'rooms', 'choose'] as const)
      expect(nl.steps[step]).not.toBe(w.steps[step]);
    expect(homeMigrateStepsView('choose', { locale: 'nl' }).kick).toBe(nl.kick);
  });
});
