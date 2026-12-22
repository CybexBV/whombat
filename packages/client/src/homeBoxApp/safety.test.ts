import { HOME_CALLS, SAFETY_SAVE_REFUSALS, type SafetyOutput } from '@whombat/home-api/v2';
import { SAFETY_CALL_EXAMPLES } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { createDemoSafety } from './fakeSafety';
import {
  homeSafetyActiveChoices,
  homeSafetyAdd,
  homeSafetyAddAll,
  homeSafetyDefaults,
  homeSafetyDraftNow,
  homeSafetyDraftOf,
  homeSafetyDraftProblems,
  homeSafetyEdit,
  homeSafetyPerson,
  homeSafetyPlace,
  homeSafetyRemove,
  homeSafetySaveInput,
  homeSafetySetupRows,
  homeSafetySilenceChoices,
  homeSafetySpoken,
  homeSafetyTo,
  homeSafetyUrgent,
  homeSafetyView,
  homeSafetyWords,
} from './safety';

const NIGHT = HOME_CALLS.safety.output.parse(SAFETY_CALL_EXAMPLES.safety.output);
const SETUP = HOME_CALLS['safety.setup'].output.parse(SAFETY_CALL_EXAMPLES['safety.setup'].output);
const o = { locale: 'en', timeZone: 'Europe/Amsterdam', now: new Date('2026-12-18T02:41:00+01:00') };
const LEAK = NIGHT.alarms[0] as SafetyOutput['alarms'][number];

describe('what goes off', () => {
  it('says what and where first, then what to do, and to how many a message went', () => {
    const [warning] = homeSafetyView(NIGHT, o).warnings;
    expect(warning).toMatchObject({
      kind: 'water',
      title: 'Water: Bathroom floor',
      untold: false,
      lost: null,
    });
    expect(warning?.act).toBe(homeSafetyWords('en').act.water);
    expect(warning?.since).toContain('02:35');
    expect(warning?.told).toContain('3');
  });

  it('stands out when no message went to anyone, and never says one arrived', () => {
    const [warning] = homeSafetyView({ ...NIGHT, alarms: [{ ...LEAK, told: 0 }] }, o).warnings;
    expect(warning?.untold).toBe(true);
    expect(warning?.told).toBe(homeSafetyWords('en').toldNobody);
  });

  it('keeps going when Home loses the detector, and puts a test after a real warning', () => {
    const sensors = NIGHT.sensors.map((s) => (s.kind === 'water' ? { ...s, state: 'lost' as const } : s));
    const test = { ...LEAK, id: 'sw_testtesttesttest', test: true, startedAt: '2026-12-18T02:40:00+01:00' };
    const view = homeSafetyView({ ...NIGHT, sensors, alarms: [test, LEAK] }, o);
    expect(view.warnings.map((w) => w.test)).toEqual([false, true]);
    expect(view.warnings[0]?.lost).toBe(homeSafetyWords('en').lostActive);
    expect(homeSafetyUrgent({ ...NIGHT, alarms: [test] })).toBe(false);
    expect(homeSafetyUrgent(NIGHT)).toBe(true);
  });

  it('names who knows, or says that someone does', () => {
    const answered = { at: '2026-12-18T02:39:00+01:00', person: 'hp_someoneelseaaaaa' };
    const s = { ...NIGHT, alarms: [{ ...LEAK, answered }] };
    expect(homeSafetyView(s, o, () => 'Joris').warnings[0]?.known).toBe('Joris knows since 02:39');
    expect(homeSafetyView(s, o).warnings[0]?.known).toBe('Someone knows since 02:39');
  });

  it('puts the room first unless the name already says it', () => {
    expect(homeSafetyPlace({ name: 'Boiler cupboard', roomName: 'Utility room' })).toBe(
      'Utility room · Boiler cupboard',
    );
    expect(homeSafetyPlace({ name: 'Bathroom floor', roomName: 'Bathroom' })).toBe('Bathroom floor');
    expect(homeSafetyPlace({ name: 'Smoke', roomName: null })).toBe('Smoke');
  });
});

describe('the detectors', () => {
  it('never counts one Home doesn’t hear from as watching, and lists it to look at', () => {
    const view = homeSafetyView(NIGHT, o);
    expect(view.quiet).toBe(homeSafetyWords('en').quiet(2, { count: '2' }));
    expect(view.look).toHaveLength(1);
    expect(view.look[0]).toMatchObject({ kind: 'carbon_monoxide', tone: 'off', batteryLow: true });
    for (const state of ['lost', 'fault', 'unknown'] as const) {
      const all = homeSafetyView({ ...NIGHT, sensors: NIGHT.sensors.map((s) => ({ ...s, state })) }, o);
      expect(all.silent).toBe(true);
      expect(all.quiet).toBe(homeSafetyWords('en').noneWorking);
      expect(all.look).toHaveLength(NIGHT.sensors.length);
    }
  });

  it('says that it never heard from one and to test it, not that it was lost', () => {
    const w = homeSafetyWords('en');
    const sensors = NIGHT.sensors.map((s) => ({ ...s, state: 'lost' as const, heard: null }));
    const view = homeSafetyView({ ...NIGHT, alarms: [], sensors }, o);
    expect(view.look).toHaveLength(NIGHT.sensors.length);
    for (const s of view.look) {
      expect(s).toMatchObject({ stateText: w.unheard, unheard: w.unheardLine, tone: 'off' });
      expect(s.detail.split(' · ')).not.toContain(w.states.lost);
      expect(s.detail).not.toContain(w.neverHeard);
    }
    // It is not counted as one that watches either.
    expect(view.silent).toBe(true);
    // One that spoke before and went quiet is lost, with when.
    expect(homeSafetyView(NIGHT, o).look[0]).toMatchObject({ stateText: w.states.lost, unheard: null });
  });

  it('asks to set the page up only where Home watches no detector', () => {
    const w = homeSafetyWords('en');
    expect(homeSafetyView({ ...NIGHT, revision: 0 }, o).openSetup).toBe(w.sensors);
    expect(homeSafetyView({ ...NIGHT, revision: 0, alarms: [], sensors: [] }, o).openSetup).toBe(w.openSetup);
  });

  it('says why no message would go out', () => {
    const w = homeSafetyWords('en').reach;
    const at = (reach: SafetyOutput['reach']) => homeSafetyView({ ...NIGHT, reach }, o).reach;
    expect(at({ link: false, people: 0, of: 2 })).toBe(w.off);
    expect(at({ link: true, people: 0, of: 2 })).toBe(w.none);
    expect(at({ link: true, people: 1, of: 2 })).toBeNull();
  });

  it('asks for another test after half a year', () => {
    const [first] = homeSafetyView(NIGHT, { ...o, now: new Date('2027-07-01T12:00:00+02:00') }).sensors;
    expect(first?.testDue).toBe(true);
    expect(homeSafetyView(NIGHT, o).sensors[0]?.testDue).toBe(false);
  });

  it('shows below 2.59 nowhere', () => {
    expect(homeSafetySpoken({ major: 2, minor: 58 })).toBe(false);
    expect(homeSafetySpoken({ major: 2, minor: 59 })).toBe(true);
  });
});

describe('the setup', () => {
  const draft = homeSafetyDraftOf(SETUP);
  const found = SETUP.found[0] as (typeof SETUP.found)[number];

  it('adds all that Home recognises, and leaves what a person must name', () => {
    expect(homeSafetyAddAll(SETUP, draft).sensors).toHaveLength(3);
    const known = { ...SETUP, found: [{ ...found, kind: 'heat' as const }] };
    expect(homeSafetyAddAll(known, draft).sensors).toHaveLength(4);
    const added = homeSafetyAdd(draft, found, 'heat');
    expect(homeSafetyAdd(added, found, 'smoke')).toBe(added);
    expect(homeSafetySaveInput(3, added)).toMatchObject({ revision: 3 });
  });

  it('marks a detector others could fake, before and after it is added, and keeps it to choose', () => {
    expect(found.canBeImitated).toBe(true);
    const row = (d: typeof draft) =>
      homeSafetySetupRows(d, homeSafetyView(NIGHT, o), 'en', SETUP).find((r) => r.valueId === found.valueId);
    expect(row(homeSafetyAdd(draft, found, 'heat'))?.imitable).toBe(true);
    const saved = { ...NIGHT, sensors: NIGHT.sensors.map((s) => ({ ...s, canBeImitated: true })) };
    expect(homeSafetySetupRows(draft, homeSafetyView(saved, o), 'en', SETUP).every((r) => r.imitable)).toBe(
      true,
    );
    expect(homeSafetySetupRows(draft, homeSafetyView(NIGHT, o), 'en', SETUP).some((r) => r.imitable)).toBe(
      false,
    );
  });

  it('names the automation that already warns for a detector, and says nothing where Home knows of none', () => {
    const rows = homeSafetySetupRows(draft, null, 'en', SETUP);
    const [routine] = SETUP.routines;
    expect(rows.filter((r) => r.routines.length).map((r) => r.valueId)).toEqual([routine?.valueId]);
    expect(rows.flatMap((r) => r.routines)[0]).toMatchObject({ rule: routine?.rule });
    expect(
      homeSafetySetupRows(draft, null, 'en', { ...SETUP, routines: [] }).flatMap((r) => r.routines),
    ).toEqual([]);
  });

  it('asks for a name and for someone to warn', () => {
    const at = draft.sensors[0]?.valueId as string;
    const none = homeSafetyTo(homeSafetyEdit(draft, at, { name: ' ' }), 'some');
    expect(homeSafetyDraftProblems(none, 'en').map((p) => p.at)).toEqual([at, 'to']);
    expect(homeSafetySaveInput(3, none)).toBeNull();
    const one = homeSafetyPerson(homeSafetyTo(draft, 'some'), 'hp_joostbrookendaaa', true);
    expect(homeSafetyDraftProblems(one, 'en')).toEqual([]);
    expect(homeSafetyRemove(draft, at).sensors).toHaveLength(2);
  });

  it('chooses everyone, the owners and admins, or some people', () => {
    const admins = homeSafetyTo(draft, 'admins');
    expect(homeSafetySaveInput(0, admins)).toMatchObject({ revision: 0, to: { admins: true } });
    expect(homeSafetyTo(admins, 'everyone').to).toEqual({ everyone: true });
    expect(homeSafetyPerson(homeSafetyTo(admins, 'some'), 'hp_joostbrookendaaa', true).to).toEqual({
      people: ['hp_joostbrookendaaa'],
    });
  });

  it('is Home’s own choice until someone saves it, if it watches any', () => {
    expect(homeSafetyDefaults({ ...SETUP, revision: 0 })).toBe(true);
    expect(homeSafetyDefaults(SETUP)).toBe(false);
    expect(homeSafetyDefaults({ ...SETUP, revision: 0, sensors: [] })).toBe(false);
  });

  it('never drops a detector Home began to watch while someone changed the page', () => {
    const [first, ...rest] = SETUP.sensors;
    const base = { ...SETUP, revision: 0, sensors: rest };
    const mine = homeSafetyRemove(homeSafetyDraftOf(base), rest[0]?.valueId as string);
    const now = homeSafetyDraftNow(mine, base, { ...SETUP, revision: 0 });
    // The new one came along; the one they took out stays out.
    expect(now.sensors.map((s) => s.valueId)).toEqual([...rest.slice(1), first].map((s) => s?.valueId));
    expect(homeSafetyDraftNow(mine, base, base)).toBe(mine);
  });

  it('turns a wired contact round, and keeps an unusual silence among the choices', () => {
    expect(homeSafetyActiveChoices({ is: 'on', on: true }, 'en').map((c) => c.chosen)).toEqual([true, false]);
    expect(homeSafetyActiveChoices({ is: 'state', active: ['wet'], clear: ['dry'] }, 'en')).toEqual([]);
    const choices = homeSafetySilenceChoices(36_000, 'en');
    expect(choices.find((c) => c.chosen)?.value).toBe(36_000);
    expect(homeSafetySilenceChoices(null, 'en')[0]?.chosen).toBe(true);
  });

  it('has words for every refusal in both languages', () => {
    for (const lang of ['en', 'nl'])
      for (const why of SAFETY_SAVE_REFUSALS) expect(homeSafetyWords(lang).refused[why]).toBeTruthy();
  });
});

describe('the made-up detectors', () => {
  const me = { person: 'hp_mmmmmmmmmmmmmmmm', role: 'owner' as const };
  it('answers within the contract: a warning, “I know”, a lost detector, and a test for one person', () => {
    let at = Date.parse('2026-12-18T20:00:00+01:00');
    const fake = createDemoSafety({ now: () => at, people: () => [me, { person: 'hp_nnnnnnnnnnnnnnnn' }] });
    const read = () => HOME_CALLS.safety.output.parse(fake.answer('safety', {}, me));
    expect(read().alarms).toEqual([]);
    fake.goOff('water');
    const [going] = read().alarms;
    expect(going).toMatchObject({ kind: 'water', told: 2, test: false, endedAt: null });
    expect(fake.answer('safety.answer', { alarm: going?.id }, me)).toEqual({ status: 'done' });
    expect(fake.answer('safety.answer', { alarm: going?.id }, me)).toMatchObject({ why: 'already' });
    fake.settle('water', 'lost');
    expect(read().alarms[0]?.endedAt).toBeNull();
    fake.settle('water');
    expect(read().alarms[0]?.endedAt).not.toBeNull();
    const smoke = read().sensors.find((s) => s.kind === 'smoke')?.id;
    expect(fake.answer('safety.test', { sensor: smoke, on: true }, me)).toMatchObject({ status: 'set' });
    at += 3_000;
    expect(read().alarms[0]).toMatchObject({ kind: 'smoke', test: true, told: 1 });
    const view = homeSafetyView(read(), { locale: 'en', now: new Date(at) });
    expect(view.sensors.find((s) => s.id === smoke)?.testing?.passed).toBe(homeSafetyWords('en').test.ok);
  });

  it('warns the owners and admins before anyone saves the page, and hears a new detector once it is tested', () => {
    let at = Date.parse('2026-12-18T20:00:00+01:00');
    const people = [me, { person: 'hp_nnnnnnnnnnnnnnnn', role: 'member' as const }];
    const fake = createDemoSafety({ now: () => at, people: () => people, fresh: true });
    const read = () => HOME_CALLS.safety.output.parse(fake.answer('safety', {}, me));
    const setup = () => HOME_CALLS['safety.setup'].output.parse(fake.answer('safety.setup', {}, me));
    expect(setup()).toMatchObject({ revision: 0, to: { admins: true } });
    expect(read()).toMatchObject({ revision: 0, reach: { people: 1, of: 1 } });
    fake.goOff('smoke');
    expect(read().alarms[0]?.told).toBe(1);
    const leak = () => read().sensors.find((s) => s.kind === 'water');
    expect(leak()).toMatchObject({ state: 'lost', heard: null });
    expect(fake.answer('safety.test', { sensor: leak()?.id, on: true }, me)).toMatchObject({ status: 'set' });
    at += 20_000;
    expect(leak()).toMatchObject({ state: 'ok' });
    expect(leak()?.heard).not.toBeNull();
    // Kept as it is: only the revision moves.
    const was = setup();
    const kept = homeSafetySaveInput(0, homeSafetyDraftOf(was));
    expect(fake.answer('safety.save', kept, me)).toEqual({ status: 'saved', revision: 1 });
    expect(setup()).toEqual({ ...was, revision: 1 });
  });

  it('saves a detector a person named, and keeps one that goes off as it is', () => {
    const fake = createDemoSafety({ now: () => Date.now(), people: () => [me] });
    const setup = () => HOME_CALLS['safety.setup'].output.parse(fake.answer('safety.setup', {}, me));
    const first = setup();
    const added = homeSafetyAdd(homeSafetyDraftOf(first), first.found[0] as never, 'heat');
    const input = homeSafetySaveInput(first.revision, added);
    expect(HOME_CALLS['safety.save'].output.parse(fake.answer('safety.save', input, me)).status).toBe(
      'saved',
    );
    expect(setup().sensors).toHaveLength(4);
    expect(setup().found).toHaveLength(0);
    fake.goOff('smoke');
    const now = setup();
    const without = { ...homeSafetyDraftOf(now), sensors: now.sensors.filter((s) => s.kind !== 'smoke') };
    expect(fake.answer('safety.save', homeSafetySaveInput(now.revision, without), me)).toMatchObject({
      why: 'going_off',
    });
  });
});
