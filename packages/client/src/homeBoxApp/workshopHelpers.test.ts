import { HelperRow, HelperSpec, type HomeApiVersion } from '@whombat/home-api/v2';
import { DOORBELL_SOURCE, HALL_TIMER, WORKSHOP_EXAMPLES } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { homeClock } from '../homeBox/when';
import {
  helperAboutText,
  helperChoiceWords,
  helperDaysText,
  helperDerivedCandidates,
  helperDraftKind,
  helperDraftNamed,
  helperDraftOf,
  helperDraftOp,
  helperDraftSpec,
  helperNumberTo,
  helperProblemText,
  helperReadingText,
  helperStateWord,
  helperTextTo,
  helperTimerActions,
  helperTimerClock,
  helperWordFor,
  homeWorkshopHelpersShown,
  homeWorkshopHelpersWords,
  homeWorkshopMayPermit,
  newHelperDraft,
  readHelperNumber,
  sourceLastText,
  sourcePermissionsChanged,
  sourcePermissionsDraft,
  toggleSourceField,
  toggleSourceRule,
  workshopHelpersClock,
} from './workshopHelpers';

const at21: HomeApiVersion = { major: 2, minor: 21 };
const w = homeWorkshopHelpersWords('en');
const rows = WORKSHOP_EXAMPLES.helpers.output.helpers.map((h) => HelperRow.parse(h));

describe('who sees helpers and events from outside', () => {
  it('is an owner or admin on the home network or the own Link, at 2.21', () => {
    expect(homeWorkshopHelpersShown({ role: 'owner', api: at21, route: 'home_network' })).toBe(true);
    expect(homeWorkshopHelpersShown({ role: 'admin', api: at21, route: 'own_link' })).toBe(true);
    expect(homeWorkshopHelpersShown({ role: 'member', api: at21, route: 'home_network' })).toBe(false);
    expect(homeWorkshopHelpersShown({ role: 'owner', api: at21, route: 'whombat' })).toBe(false);
    expect(
      homeWorkshopHelpersShown({ role: 'owner', api: { major: 2, minor: 20 }, route: 'home_network' }),
    ).toBe(false);
    expect(homeWorkshopHelpersShown({ role: 'owner', api: null, route: 'home_network' })).toBe(false);
    expect(homeWorkshopHelpersShown({ role: 'owner', api: at21, route: null })).toBe(false);
  });
  it('lets only the owner choose who hears a source', () => {
    expect(homeWorkshopMayPermit('owner')).toBe(true);
    expect(homeWorkshopMayPermit('admin')).toBe(false);
    expect(homeWorkshopMayPermit(null)).toBe(false);
  });
});

describe('words made from what a person types', () => {
  it('makes helper and state words that fit the contract', () => {
    expect(helperWordFor('Hall timer')).toBe('hall-timer');
    expect(helperWordFor('Café – Één!')).toBe('cafe-een');
    expect(helperWordFor('Hall timer', ['hall-timer'])).toBe('hall-timer-2');
    expect(helperWordFor('***')).toBe('helper');
    expect(helperWordFor('x'.repeat(60))).toHaveLength(40);
    expect(helperStateWord('Home office')).toBe('home_office');
    expect(helperStateWord('2nd floor')).toBe('n_2nd_floor');
    expect(helperChoiceWords('Home, Away,\nGuests, home')).toEqual(['home', 'away', 'guests']);
    expect(readHelperNumber('21,5')).toBe(21.5);
    expect(readHelperNumber('−3')).toBe(-3);
    expect(readHelperNumber('3 °C')).toBeNull();
  });
});

describe('a helper as a form and back', () => {
  it('gives every example helper back unchanged', () => {
    for (const row of rows) {
      const back = helperDraftSpec(helperDraftOf(row));
      expect(back).toEqual({ ok: true, helper: row.helper, name: row.name, spec: row.spec });
    }
  });

  it('makes each of the seven kinds from a new form', () => {
    const made = (patch: Partial<ReturnType<typeof newHelperDraft>>) =>
      helperDraftSpec({ ...newHelperDraft(patch.kind), helper: 'h', name: 'H', ...patch });
    const specs = [
      made({ kind: 'toggle', initial: 'on' }),
      made({ kind: 'number', min: '5', max: '30', step: '0,5', unit: '°C', initial: '20.5' }),
      made({ kind: 'choice', options: 'Home, Away, Guests', initial: 'away' }),
      made({ kind: 'text', presets: [{ word: null, text: 'The cleaner comes today' }] }),
      made({ kind: 'timer', minutes: '2', seconds: '30', keeps: false }),
      made({ kind: 'schedule', blocks: [{ days: ['sat', 'mon'], from: '22:00', to: '06:30' }] }),
      made({
        kind: 'derived',
        op: 'max',
        inputs: ['kitchen.temperature', 'hall.temperature'],
        unit: '°C',
        atLeast: '2',
        staleMinutes: '30',
      }),
      made({
        kind: 'derived',
        op: 'threshold',
        inputs: ['kitchen.temperature'],
        above: '25',
        below: '23',
        staleMinutes: '10',
      }),
    ];
    for (const s of specs) {
      expect(s.ok).toBe(true);
      if (s.ok) expect(HelperSpec.safeParse(s.spec).success).toBe(true);
    }
    const [toggle, number, choice, text, timer, schedule, , threshold] = specs.map((s) =>
      s.ok ? s.spec : null,
    );
    expect(toggle).toEqual({ kind: 'toggle', initial: true });
    expect(number).toMatchObject({ range: { step: 0.5, unit: '°C' }, initial: 20.5 });
    expect(choice).toEqual({ kind: 'choice', options: ['home', 'away', 'guests'], initial: 'away' });
    expect(text).toEqual({
      kind: 'text',
      presets: [{ word: 'the_cleaner_comes_today', text: 'The cleaner comes today' }],
    });
    expect(timer).toEqual({ kind: 'timer', seconds: 150, keepsAcrossRestart: false });
    // Days in the week's order whatever order they were picked.
    expect(schedule).toEqual({
      kind: 'schedule',
      blocks: [{ days: ['mon', 'sat'], from: '22:00', to: '06:30' }],
    });
    expect(threshold).toEqual({
      kind: 'derived',
      of: { op: 'threshold', input: 'kitchen.temperature', above: 25, below: 23, staleAfter: 600 },
    });
  });

  it('names what to fix before anything is sent', () => {
    const base = { ...newHelperDraft('number'), helper: 'heat', name: 'Heat' };
    const problems = (patch: Partial<typeof base>, taken: string[] = []) => {
      const out = helperDraftSpec({ ...base, ...patch }, taken);
      return out.ok ? [] : out.problems;
    };
    expect(problems({ name: ' ' })).toContain('name');
    expect(problems({ helper: 'Heat!' })).toContain('word');
    expect(problems({}, ['heat'])).toContain('wordTaken');
    expect(problems({ min: '10', max: '5' })).toContain('range');
    expect(problems({ initial: '0.5' })).toContain('initial');
    expect(problems({ kind: 'choice', options: 'one' })).toContain('options');
    expect(problems({ kind: 'text', presets: [{ word: 'empty', text: 'x' }] })).toContain('presets');
    expect(problems({ kind: 'timer', minutes: '1441', seconds: '0' })).toContain('seconds');
    expect(problems({ kind: 'schedule', blocks: [{ days: [], from: '07:00', to: '07:00' }] })).toContain(
      'blocks',
    );
    expect(problems({ kind: 'derived', op: 'mean', inputs: ['a.b', 'a.b'] })).toContain('inputs');
    expect(problems({ kind: 'derived', op: 'mean', inputs: ['a.b', 'c.d'], atLeast: '3' })).toContain(
      'atLeast',
    );
    expect(problems({ kind: 'derived', op: 'mean', inputs: ['a.b', 'c.d'], staleMinutes: '0.5' })).toContain(
      'stale',
    );
    expect(problems({ kind: 'derived', op: 'threshold', inputs: [''], above: '1', below: '2' })).toEqual(
      expect.arrayContaining(['input', 'threshold']),
    );
  });

  it('keeps a saved helper’s word and kind, and lets a new one’s word follow its name', () => {
    const fresh = helperDraftNamed(newHelperDraft('toggle'), 'Guest mode', []);
    expect(fresh.helper).toBe('guest-mode');
    expect(helperDraftNamed({ ...fresh, wordChosen: true }, 'Visitors', []).helper).toBe('guest-mode');
    const saved = helperDraftOf(HelperRow.parse(HALL_TIMER));
    expect(helperDraftNamed(saved, 'Porch timer', []).helper).toBe('hall-timer');
    expect(helperDraftKind(saved, 'toggle').kind).toBe('timer');
    const derived = helperDraftOp({ ...newHelperDraft('derived'), inputs: ['a.b', 'c.d'] }, 'threshold');
    expect(derived.inputs).toEqual(['a.b']);
    expect(helperDraftOp(derived, 'any_on').inputs).toEqual(['', '']);
  });
});

describe('what a helper reads and is, in words', () => {
  const timer = HelperRow.parse(HALL_TIMER);
  const now = Date.parse('2026-12-16T14:32:00+01:00');
  it('counts a running timer down and offers its buttons', () => {
    expect(helperReadingText(timer, w, now)).toContain('4:10');
    expect(helperTimerClock(3723)).toBe('1:02:03');
    expect(helperTimerActions(timer)).toEqual(['pause', 'cancel']);
    expect(helperTimerActions({ reading: { kind: 'state', state: 'paused' } })).toEqual(['resume', 'cancel']);
    expect(helperTimerActions({ reading: null })).toEqual(['start']);
  });
  it('says a text, a switch, a number and an unknown reading', () => {
    const [, schedule, note, temperature] = rows;
    expect(note && helperReadingText(note, w, now)).toBe('The cleaner comes today');
    expect(schedule && helperReadingText(schedule, w, now)).toBe(w.reading.off);
    expect(temperature && helperReadingText(temperature, w, now, 'nl')).toBe('21,4 °C');
    expect(temperature && helperReadingText({ ...temperature, reading: null }, w, now)).toBe(
      w.reading.unknown,
    );
  });
  it('says a schedule’s days and hours and a combined value’s inputs', () => {
    expect(helperDaysText(['mon', 'tue', 'wed', 'thu', 'fri'])).toBe('Mon–Fri');
    expect(helperDaysText(['mon', 'tue', 'sat'])).toBe('Mon, Tue, Sat');
    expect(helperDaysText(['sat', 'sun'], 'nl')).toBe('za, zo');
    const [, schedule, , temperature] = rows;
    expect(schedule && helperAboutText(schedule, w, (v) => v)).toContain('07:00–08:30');
    expect(temperature && helperAboutText(temperature, w, (v) => v)).toContain('2');
  });
  it('explains a stale, gone or circular combined value', () => {
    const name = (v: string) => (v === 'kitchen.temperature' ? 'Kitchen temperature' : v);
    expect(helperProblemText({ problem: { problem: 'stale' } }, w, name)).toBe(w.problem.stale);
    expect(
      helperProblemText({ problem: { problem: 'input_gone', value: 'kitchen.temperature' } }, w, name),
    ).toContain('Kitchen temperature');
    expect(helperProblemText({ problem: null }, w, name)).toBeNull();
  });
  it('checks what a person sets by hand against the helper', () => {
    const number = HelperRow.parse({
      ...HALL_TIMER,
      helper: 'heat',
      value: 'helper.heat',
      spec: { kind: 'number', range: { min: 5, max: 30, step: 0.5, unit: '°C' }, initial: null },
      reading: { kind: 'number', value: 20, unit: '°C' },
      endsAt: null,
    });
    expect(helperNumberTo(number, '21,5')).toEqual({ kind: 'number', value: 21.5 });
    expect(helperNumberTo(number, '21.2')).toBeNull();
    expect(helperNumberTo(number, '31')).toBeNull();
    expect(helperTextTo('  ')).toEqual({ kind: 'text', text: null });
    expect(helperTextTo('Back at six')).toEqual({ kind: 'text', text: 'Back at six' });
    expect(helperTextTo('x'.repeat(121))).toBeNull();
  });
  it('offers a combined value only values that read its way, never itself', () => {
    const values = [
      { id: 'kitchen.temperature', name: 'Kitchen', reads: 'number' as const },
      { id: 'hall.motion', name: 'Hall', reads: 'presence' as const },
      { id: 'helper.self', name: 'Self', reads: 'number' as const },
      { id: 'porch.light', name: 'Porch', reads: 'on' as const },
    ];
    expect(helperDerivedCandidates(values, 'mean', 'self').map((v) => v.id)).toEqual(['kitchen.temperature']);
    expect(helperDerivedCandidates(values, 'any_on', 'self').map((v) => v.id)).toEqual(['porch.light']);
  });
});

describe('who hears an event source', () => {
  const doorbell = WORKSHOP_EXAMPLES.sources.output.sources[0];
  it('starts from what the source has and sends only declared fields', () => {
    const draft = sourcePermissionsDraft(DOORBELL_SOURCE as never);
    expect(draft).toEqual({
      source: DOORBELL_SOURCE.source,
      revision: 4,
      rules: [DOORBELL_SOURCE.rules[0].rule],
      fields: ['button'],
    });
    expect(sourcePermissionsChanged(draft, doorbell as never)).toBe(false);
    const off = toggleSourceField(draft, DOORBELL_SOURCE as never, 'button');
    expect(off.fields).toEqual([]);
    expect(toggleSourceField(draft, DOORBELL_SOURCE as never, 'token').fields).toEqual(['button']);
    const more = toggleSourceRule(off, 'hr_hallmotionaaaaaa');
    expect(more.rules).toHaveLength(2);
    expect(sourcePermissionsChanged(more, doorbell as never)).toBe(true);
    let full = draft;
    for (let i = 0; i < 40; i++) full = toggleSourceRule(full, `hr_${String(i).padStart(16, 'a')}`);
    expect(full.rules).toHaveLength(32);
  });
});

describe('when an event source last brought an event', () => {
  // 10:02 in UTC is 11:02 in Amsterdam: the time the runs on the tab would say for the same moment.
  const last = '2026-12-16T10:02:00Z';
  const now = Date.parse('2026-12-16T14:40:00Z');
  const tz = 'Europe/Amsterdam';

  it('says the time on the runs’ 24-hour clock in the Home box’s time zone, in English and Dutch', () => {
    for (const locale of ['en', 'nl'] as const) {
      const words = homeWorkshopHelpersWords(locale);
      const text = sourceLastText({ last }, words, now, locale, tz);
      expect(text).toContain(homeClock(last, { locale, timeZone: tz }));
      expect(text).toContain('11:02');
      expect(text).not.toMatch(/AM|PM/);
      expect(workshopHelpersClock(last, locale, tz)).toBe('11:02');
    }
  });

  it('says the day in the Home box’s time zone once it isn’t today there', () => {
    // 23:30 in UTC on the 15th is already the 16th in Amsterdam, so it is today there.
    expect(sourceLastText({ last: '2026-12-15T23:30:00Z' }, w, now, 'en', tz)).toContain('00:30');
    const yesterday = sourceLastText({ last: '2026-12-15T09:00:00Z' }, w, now, 'en', tz);
    expect(yesterday).toContain('15 December');
    expect(sourceLastText({ last: null }, w, now, 'en', tz)).toBe(w.sources.never);
  });
});
