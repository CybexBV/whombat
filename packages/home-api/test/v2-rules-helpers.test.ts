import { describe, expect, it } from 'vitest';
import {
  CALL_EXAMPLES,
  COFFEE_CUPS,
  FAN_LEVEL,
  GUESTS_TONIGHT,
  HALL_TIMER,
  IMPORTED_HELPER_ROWS,
  IMPORTED_HELPERS_SUMMARY,
  RULES_HELPERS_EXAMPLES,
  RULES_HELPERS_REFUSED,
  WORKSHOP_EXAMPLES,
} from '../src/v2/examples.js';
import {
  askerRefusal,
  CounterSpec,
  counterAfter,
  HelperRow,
  HelperSpec,
  HOME_API,
  HOME_CALLS,
  HOME_MESSAGE_MAX_BYTES,
  HOME_RULES_HELPERS_MINOR,
  HOME_RULES_WORKSHOP_MINOR,
  homeJsonBytes,
  IMPORTED_HELPER_OUTCOMES,
  ImportedHelperRow,
  ImportedHelpersSummary,
  importedHelperNeedsAttention,
  RULES_HELPERS_ROUTES,
  RulesHelperReading,
  RulesHelperRow,
  RulesHelperSpec,
  RulesHelpersInput,
  RulesHelpersOutput,
  RulesWorkshopInput,
  RulesWorkshopOutput,
  readCall,
  rulesHelperReadingKind,
  rulesHelpersAvailable,
  rulesHelpersRouteAllowed,
  rulesHelperValueFits,
  rulesHelperWritableRange,
  workshopHelperRow,
  workshopKeepsSpec,
} from '../src/v2/index.js';

const CALL = 'rules.helpers';
const before = HOME_RULES_HELPERS_MINOR - 1;
const inputs = Object.values(RULES_HELPERS_EXAMPLES).map((e) => e.input);
const read = (data: unknown) => RulesHelpersOutput.safeParse(data);
const rows = Object.values(IMPORTED_HELPER_ROWS);
const counter = GUESTS_TONIGHT.spec;

describe('Home API 2.29: counters, numbers without a unit and imported helpers', () => {
  it('is 2.29 and its call is rules.helpers', () => {
    expect(HOME_RULES_HELPERS_MINOR).toBe(29);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_RULES_HELPERS_MINOR);
    expect(HOME_CALLS[CALL].since).toBe(HOME_RULES_HELPERS_MINOR);
    expect(CALL_EXAMPLES[CALL]).toBe(RULES_HELPERS_EXAMPLES.imported);
    expect(rulesHelpersAvailable(before)).toBe(false);
    expect(rulesHelpersAvailable(HOME_RULES_HELPERS_MINOR)).toBe(true);
    expect(rulesHelpersAvailable(Number.NaN)).toBe(false);
  });

  it('is unknown to an older app or an older Home box, and to a Whombat', () => {
    for (const input of inputs) {
      expect(readCall('home_box', CALL, input, before, HOME_RULES_HELPERS_MINOR)).toEqual({
        ok: false,
        error: { code: 'unknown_call', call: CALL },
      });
      expect(readCall('home_box', CALL, input, HOME_RULES_HELPERS_MINOR, before).ok).toBe(false);
      expect(readCall('whombat', CALL, input, HOME_RULES_HELPERS_MINOR, HOME_RULES_HELPERS_MINOR).ok).toBe(
        false,
      );
      expect(readCall('home_box', CALL, input, HOME_RULES_HELPERS_MINOR, HOME_RULES_HELPERS_MINOR).ok).toBe(
        true,
      );
    }
  });

  it('is the owner’s and admins’, as the workshop, never a member’s, a shared screen’s or an assistant’s', () => {
    expect(HOME_CALLS[CALL]).toMatchObject({
      answeredBy: 'home_box',
      need: 'admin',
      screens: false,
      agents: false,
    });
    expect(HOME_CALLS[CALL].changes).toBe('rules');
    for (const input of inputs) {
      for (const role of ['owner', 'admin'] as const)
        expect(askerRefusal(CALL, { who: 'person', role }, input)).toBeNull();
      expect(askerRefusal(CALL, { who: 'person', role: 'member' }, input)).toEqual({
        code: 'not_allowed',
        need: 'admin',
      });
      expect(askerRefusal(CALL, { who: 'agent', role: 'owner', jobs: ['agents'] }, input)).toBeTruthy();
      expect(askerRefusal(CALL, { who: 'screen', jobs: ['screens'] }, input)).toBeTruthy();
    }
    expect([...RULES_HELPERS_ROUTES]).toEqual(['home_network', 'own_link']);
    expect(rulesHelpersRouteAllowed('whombat')).toBe(false);
    expect(rulesHelpersRouteAllowed('own_link')).toBe(true);
  });

  it('has an example of every action and answer, and each goes there and back within one message', () => {
    const actions = RulesHelpersInput.options.map((o) => o.shape.action.value);
    const seen = new Set<string>();
    const statuses = new Set<string>();
    for (const [name, { input, output }] of Object.entries(RULES_HELPERS_EXAMPLES)) {
      expect(RulesHelpersInput.safeParse(input).success, `${name} input`).toBe(true);
      const o = read(output);
      expect(o.success, `${name} output ${o.error?.message}`).toBe(true);
      expect(read(JSON.parse(JSON.stringify(output))).data).toEqual(o.data);
      seen.add(input.action);
      statuses.add(output.status);
      expect(homeJsonBytes({ ok: true, api: HOME_API, output })).toBeLessThan(HOME_MESSAGE_MAX_BYTES);
    }
    expect([...seen].sort()).toEqual([...actions].sort());
    expect([...statuses].sort()).toEqual(['helper', 'helpers', 'imported', 'refused', 'saved']);
    for (const { input, why } of RULES_HELPERS_REFUSED)
      expect(RulesHelpersInput.safeParse(input).success, why).toBe(false);
  });
});

describe('counters and numbers without a unit', () => {
  it('keeps every helper the workshop keeps, and adds a counter and a number without a unit', () => {
    const workshop = WORKSHOP_EXAMPLES.helpers.output.helpers;
    for (const h of workshop) {
      expect(RulesHelperSpec.parse(h.spec)).toEqual(HelperSpec.parse(h.spec));
      expect(workshopKeepsSpec(RulesHelperSpec.parse(h.spec))).toBe(true);
    }
    expect(RulesHelperSpec.safeParse(counter).success).toBe(true);
    expect(RulesHelperSpec.safeParse(FAN_LEVEL.spec).success).toBe(true);
    expect(workshopKeepsSpec(RulesHelperSpec.parse(counter))).toBe(false);
    expect(workshopKeepsSpec(RulesHelperSpec.parse(FAN_LEVEL.spec))).toBe(false);
    // 2.21's own schemas never take them, so nothing changes for an older app or an older Home box.
    expect(HelperSpec.safeParse(counter).success).toBe(false);
    expect(HelperSpec.safeParse(FAN_LEVEL.spec).success).toBe(false);
    const save = { action: 'helper.save', helper: 'guests-tonight', revision: null, name: 'Guests tonight' };
    expect(RulesWorkshopInput.safeParse({ ...save, spec: counter }).success).toBe(false);
    expect(RulesWorkshopInput.safeParse({ ...save, spec: FAN_LEVEL.spec }).success).toBe(false);
    expect(HelperRow.safeParse(GUESTS_TONIGHT).success).toBe(false);
  });

  it('leaves counters and numbers without a unit out of 2.21’s workshop pages, and keeps the rest as they were', () => {
    const page = RULES_HELPERS_EXAMPLES.helpers.output.helpers.map((h) => RulesHelperRow.parse(h));
    const older = page.flatMap((h) => {
      const row = workshopHelperRow(h);
      return row ? [row] : [];
    });
    expect(older.map((h) => h.helper)).toEqual(['hall-timer']);
    expect(older[0]).toEqual(HelperRow.parse(HALL_TIMER));
    expect(RulesWorkshopOutput.safeParse({ status: 'helpers', helpers: older, next: null }).success).toBe(
      true,
    );
    expect(workshopHelperRow(RulesHelperRow.parse(COFFEE_CUPS))).toBeNull();
    // A number with a unit is 2.21's as ever.
    const withUnit = {
      ...FAN_LEVEL,
      spec: { ...FAN_LEVEL.spec, range: { ...FAN_LEVEL.spec.range, unit: '%' } },
    };
    const kept = workshopHelperRow(
      RulesHelperRow.parse({ ...withUnit, reading: { kind: 'number', value: 2, unit: '%' } }),
    );
    expect(kept && HelperRow.safeParse(kept).success).toBe(true);
    expect(kept && 'imported' in kept).toBe(false);
  });

  it('reads a counter as a whole count and a number without a unit as an amount, never as 2.21’s number', () => {
    expect(rulesHelperReadingKind(RulesHelperSpec.parse(counter))).toBe('count');
    expect(rulesHelperReadingKind(RulesHelperSpec.parse(FAN_LEVEL.spec))).toBe('amount');
    expect(rulesHelperReadingKind(RulesHelperSpec.parse(HALL_TIMER.spec))).toBe('state');
    expect(RulesHelperReading.safeParse({ kind: 'count', value: 2.5 }).success).toBe(false);
    expect(RulesHelperReading.safeParse({ kind: 'number', value: 2, unit: null }).success).toBe(false);
    expect(
      RulesHelperRow.safeParse({ ...GUESTS_TONIGHT, reading: { kind: 'amount', value: 3 } }).success,
    ).toBe(false);
    expect(
      RulesHelperRow.safeParse({ ...FAN_LEVEL, reading: { kind: 'number', value: 2, unit: '%' } }).success,
    ).toBe(false);
    expect(RulesHelperRow.safeParse({ ...GUESTS_TONIGHT, text: 'three' }).success).toBe(false);
    expect(RulesHelperRow.safeParse({ ...GUESTS_TONIGHT, imported: 'counter.guests' }).success).toBe(false);
  });

  it('keeps a counter whole, within a million and with its start between its ends', () => {
    const ok = CounterSpec.parse(counter);
    expect(CounterSpec.safeParse({ ...ok, step: 0 }).success).toBe(false);
    expect(CounterSpec.safeParse({ ...ok, min: 12, max: 12 }).success).toBe(false);
    expect(CounterSpec.safeParse({ ...ok, step: 13 }).success).toBe(false);
    expect(CounterSpec.safeParse({ ...ok, initial: -1 }).success).toBe(false);
    expect(CounterSpec.safeParse({ ...ok, min: -1_000_001 }).success).toBe(false);
    expect(CounterSpec.safeParse({ ...ok, restore: undefined }).success).toBe(false);
    expect(CounterSpec.safeParse({ ...ok, unit: '%' }).success).toBe(false);
  });

  it('steps a counter as Home Assistant’s does, stopping at either end', () => {
    const c = CounterSpec.parse({ kind: 'counter', min: -2, max: 7, step: 3, initial: 1, restore: false });
    expect(counterAfter(c, 1, { do: 'increment' })).toBe(4);
    expect(counterAfter(c, 6, { do: 'increment' })).toBe(7);
    expect(counterAfter(c, 7, { do: 'increment' })).toBe(7);
    expect(counterAfter(c, 0, { do: 'decrement' })).toBe(-2);
    expect(counterAfter(c, 7, { do: 'reset' })).toBe(1);
    expect(counterAfter(c, 1, { do: 'set', value: 5 })).toBe(5);
    expect(counterAfter(c, 1, { do: 'set', value: 8 })).toBeNull();
    expect(counterAfter(c, 1, { do: 'set', value: 2.5 })).toBeNull();
  });

  it('says what a rule or a person may set each kind to', () => {
    const c = RulesHelperSpec.parse(counter);
    const fan = RulesHelperSpec.parse(FAN_LEVEL.spec);
    expect(rulesHelperWritableRange(c)).toEqual({ kind: 'count', min: 0, max: 12 });
    expect(rulesHelperWritableRange(fan)).toEqual({ kind: 'amount', min: 0, max: 5, step: 1 });
    expect(rulesHelperWritableRange(RulesHelperSpec.parse(HALL_TIMER.spec))).toEqual({
      kind: 'state',
      states: ['active', 'paused', 'idle'],
    });
    expect(rulesHelperValueFits(c, 12)).toBe(true);
    expect(rulesHelperValueFits(c, 13)).toBe(false);
    expect(rulesHelperValueFits(c, 1.5)).toBe(false);
    expect(rulesHelperValueFits(c, true)).toBe(false);
    expect(rulesHelperValueFits(fan, 3)).toBe(true);
    expect(rulesHelperValueFits(fan, 3.5)).toBe(false);
    expect(rulesHelperValueFits(fan, '3')).toBe(false);
    expect(rulesHelperValueFits(RulesHelperSpec.parse(HALL_TIMER.spec), 'paused')).toBe(true);
    expect(rulesHelperValueFits(RulesHelperSpec.parse(HALL_TIMER.spec), 'finished')).toBe(false);
    const schedule = WORKSHOP_EXAMPLES.helpers.output.helpers[1].spec;
    expect(rulesHelperValueFits(RulesHelperSpec.parse(schedule), true)).toBe(false);
  });
});

describe('what Bring in did with each imported helper', () => {
  it('lists those that need a person first, and counts them as the summary does', () => {
    expect(rows.map((r) => r.name)).toEqual([
      'Alarm note',
      'Guest mode',
      'Heating schedule',
      'Night mode',
      'Coffee cups',
      'Doorbell rings',
      'Hall timer',
    ]);
    const attention = rows.filter(importedHelperNeedsAttention);
    expect(attention.length).toBe(IMPORTED_HELPERS_SUMMARY.attention);
    expect(rows.slice(0, attention.length)).toEqual(attention);
    for (const outcome of IMPORTED_HELPER_OUTCOMES)
      expect(rows.filter((r) => r.outcome === outcome).length, outcome).toBe(
        IMPORTED_HELPERS_SUMMARY.outcomes[outcome],
      );
  });

  it('says whether the imported rules may use a helper, and an owner’s edit or a running rule as a conflict', () => {
    const r = (row: unknown) => ImportedHelperRow.safeParse(row).success;
    const coffee = IMPORTED_HELPER_ROWS.coffee;
    const hall = IMPORTED_HELPER_ROWS.hallTimer;
    const night = IMPORTED_HELPER_ROWS.nightMode;
    expect(r(coffee) && r(hall) && r(night)).toBe(true);
    expect(r({ ...coffee, usable: false })).toBe(false);
    expect(r({ ...IMPORTED_HELPER_ROWS.guestMode, usable: true, behind: 0 })).toBe(false);
    expect(r({ ...hall, usable: false, behind: 2 })).toBe(true);
    expect(r({ ...night, usable: true })).toBe(false);
    expect(r({ ...night, usable: true, behind: 0 })).toBe(true);
    expect(r({ ...IMPORTED_HELPER_ROWS.alarmNote, refused: null })).toBe(false);
    expect(r({ ...coffee, refused: 'invalid' })).toBe(false);
    expect(r({ ...coffee, word: null })).toBe(false);
    expect(r({ ...IMPORTED_HELPER_ROWS.doorbell, word: 'doorbell-rings' })).toBe(false);
    expect(r({ ...coffee, revision: null })).toBe(false);
    expect(r({ ...hall, rules: [hall.rules[0], hall.rules[0]] })).toBe(false);
  });

  it('shows no text, time zone, Home Assistant id or Bring in’s own words', () => {
    const r = (extra: Record<string, unknown>) =>
      ImportedHelperRow.safeParse({ ...IMPORTED_HELPER_ROWS.heating, ...extra }).success;
    expect(r({})).toBe(true);
    for (const extra of [
      { why: 'the schedule keeps Europe/Lisbon and this home Europe/Amsterdam' },
      { timeZone: 'Europe/Lisbon' },
      { entityId: 'schedule.heating' },
      { presets: [{ word: 't1', text: 'Code 1234' }] },
      { text: 'Code 1234' },
    ])
      expect(r(extra), Object.keys(extra)[0]).toBe(false);
    expect(r({ refused: 'the schedule keeps another time zone' })).toBe(false);
    expect(r({ ref: 'schedule.heating' })).toBe(false);
    const json = JSON.stringify(RULES_HELPERS_EXAMPLES.imported);
    for (const word of ['input_', 'counter.', 'timer.', 'schedule.', 'Europe/', 'UTC'])
      expect(json.includes(word), word).toBe(false);
  });

  it('lists and counts nothing while the Home box can’t read what Bring in recorded', () => {
    const unreadable = RULES_HELPERS_EXAMPLES.unreadable.output;
    expect(read(unreadable).success).toBe(true);
    expect(read({ ...unreadable, rows: [IMPORTED_HELPER_ROWS.coffee] }).success).toBe(false);
    expect(read({ ...unreadable, next: 'abc' }).success).toBe(false);
    expect(
      ImportedHelpersSummary.safeParse({
        ...unreadable.summary,
        outcomes: { ...unreadable.summary.outcomes, installed: 1 },
      }).success,
    ).toBe(false);
    expect(ImportedHelpersSummary.safeParse({ ...IMPORTED_HELPERS_SUMMARY, attention: 8 }).success).toBe(
      false,
    );
    const page = RULES_HELPERS_EXAMPLES.imported.output;
    expect(read({ ...page, rows: [...page.rows, page.rows[0]] }).success).toBe(false);
  });

  it('the workshop’s minor stays as it was', () => {
    expect(HOME_RULES_WORKSHOP_MINOR).toBe(21);
    expect(HOME_CALLS['rules.workshop'].since).toBe(HOME_RULES_WORKSHOP_MINOR);
  });
});
