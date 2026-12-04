/**
 * Home Assistant's originals of brought-over automations, followed live: who turned one on, what Whombat does about
 * it, the guard against switching it off over and over, and the key that keeps notices to one a day.
 */
import { describe, expect, it } from 'vitest';
import {
  applyHaOriginalsEvent,
  type HaOriginalLive,
  noticeDay,
  noticeKey,
  type OriginalRecord,
  originalStep,
  recordAfterSeen,
  SWITCH_BACK_GUARD_MS,
} from './ha-automations-originals';

const HALL = 'automation.example_hall_light';
const T0 = Date.parse('2026-12-04T18:00:00Z');

/** Whombat's copy is on and Home Assistant's original was switched off. */
const switchedOff = (over: Partial<OriginalRecord> = {}): OriginalRecord => ({
  enabled: true,
  haEnabledLastSeen: false,
  haSwitchedOffAt: new Date(T0 - 3_600_000),
  bothOnSince: null,
  ...over,
});

describe('reading Home Assistant’s events about the originals', () => {
  it('sees every original on a fresh look, with the user only when the context is the change’s', () => {
    const states = new Map<string, HaOriginalLive>();
    const seen = applyHaOriginalsEvent(states, {
      a: {
        [HALL]: { s: 'on', a: {}, c: 'ctx_restart', lc: 100 },
        'automation.example_by_person': { s: 'on', a: {}, c: { id: 'ctx_p', user_id: 'usr_1' }, lc: 100 },
        // The automation ran since it was turned on: that run's context says nothing about who turned it on.
        'automation.example_ran_since': {
          s: 'on',
          a: {},
          c: { id: 'ctx_run', user_id: 'usr_1', parent_id: 'ctx_trigger' },
          lc: 100,
          lu: 200,
        },
        'automation.example_broken': { s: 'unavailable', a: {}, c: 'ctx_x', lc: 100 },
      },
    });
    expect(seen).toEqual([
      { entityId: HALL, on: true, fresh: true, userId: null },
      { entityId: 'automation.example_by_person', on: true, fresh: true, userId: 'usr_1' },
      { entityId: 'automation.example_ran_since', on: true, fresh: true, userId: null },
    ]);
    expect(states.get('automation.example_broken')?.state).toBe('unavailable');
  });

  it('keeps the user of a change whose context only names a new id', () => {
    const states = new Map<string, HaOriginalLive>();
    applyHaOriginalsEvent(states, { a: { [HALL]: { s: 'on', a: {}, c: 'ctx_0', lc: 1 } } });
    // A person switches it off, then on again: the second change's context names only its id, the user stayed.
    expect(
      applyHaOriginalsEvent(states, {
        c: { [HALL]: { '+': { s: 'off', c: { user_id: 'usr_1', id: 'c1' } } } },
      }),
    ).toEqual([{ entityId: HALL, on: false, fresh: false, userId: 'usr_1' }]);
    expect(applyHaOriginalsEvent(states, { c: { [HALL]: { '+': { s: 'on', c: 'c2' } } } })).toEqual([
      { entityId: HALL, on: true, fresh: false, userId: 'usr_1' },
    ]);
    // Something without a user turns it off and on: the context drops the user.
    applyHaOriginalsEvent(states, { c: { [HALL]: { '+': { s: 'off', c: { user_id: null, id: 'c3' } } } } });
    expect(applyHaOriginalsEvent(states, { c: { [HALL]: { '+': { s: 'on', c: 'c4' } } } })).toEqual([
      { entityId: HALL, on: true, fresh: false, userId: null },
    ]);
  });

  it('says nothing for an update of its attributes, and forgets a removed one', () => {
    const states = new Map<string, HaOriginalLive>();
    applyHaOriginalsEvent(states, { a: { [HALL]: { s: 'on', a: {}, c: 'ctx_0', lc: 1 } } });
    const ran = applyHaOriginalsEvent(states, {
      c: { [HALL]: { '+': { a: { last_triggered: '2026-12-04T18:00:00Z' }, c: 'ctx_run', lu: 2 } } },
    });
    expect(ran).toEqual([]);
    expect(applyHaOriginalsEvent(states, { r: [HALL] })).toEqual([]);
    expect(states.has(HALL)).toBe(false);
  });
});

describe('what Whombat does when an original is seen', () => {
  it('switches one Home Assistant turned back on by itself off again, saying whether it was a restart', () => {
    expect(originalStep(switchedOff(), { on: true, fresh: true, userId: null }, T0, null)).toEqual({
      kind: 'switch_off',
      why: 'restart',
    });
    expect(originalStep(switchedOff(), { on: true, fresh: false, userId: null }, T0, null)).toEqual({
      kind: 'switch_off',
      why: 'itself',
    });
  });

  it('leaves one a person turned on alone: both run', () => {
    expect(originalStep(switchedOff(), { on: true, fresh: false, userId: 'usr_1' }, T0, null)).toEqual({
      kind: 'runs_twice',
      why: 'person',
    });
    expect(originalStep(switchedOff(), { on: true, fresh: true, userId: 'usr_1' }, T0, null)).toEqual({
      kind: 'runs_twice',
      why: 'person',
    });
  });

  it('stops switching one that comes back within ten minutes', () => {
    const seen = { on: true, fresh: false, userId: null };
    expect(originalStep(switchedOff(), seen, T0, T0 - SWITCH_BACK_GUARD_MS + 1_000)).toEqual({
      kind: 'runs_twice',
      why: 'keeps_coming_back',
    });
    expect(originalStep(switchedOff(), seen, T0, T0 - SWITCH_BACK_GUARD_MS)).toEqual({
      kind: 'switch_off',
      why: 'itself',
    });
  });

  it('only records what it sees while Whombat’s copy is off, or when the record knew it on', () => {
    const on = { on: true, fresh: false, userId: null };
    expect(originalStep(switchedOff({ enabled: false }), on, T0, null)).toEqual({ kind: 'record' });
    const bothOn = switchedOff({ haEnabledLastSeen: true, haSwitchedOffAt: null, bothOnSince: new Date(T0) });
    expect(originalStep(bothOn, on, T0, null)).toEqual({ kind: 'none' });
    expect(originalStep(bothOn, { ...on, on: false }, T0, null)).toEqual({ kind: 'record' });
    expect(originalStep(switchedOff(), { ...on, on: false }, T0, null)).toEqual({ kind: 'none' });
  });

  it('writes the record as a fresh read would', () => {
    const now = new Date(T0);
    expect(recordAfterSeen(switchedOff(), true, now)).toEqual({
      haEnabledLastSeen: true,
      haSwitchedOffAt: null,
      bothOnSince: now,
    });
    const bothOn = switchedOff({
      haEnabledLastSeen: true,
      haSwitchedOffAt: null,
      bothOnSince: new Date(T0 - 1),
    });
    expect(recordAfterSeen(bothOn, false, now)).toEqual({
      haEnabledLastSeen: false,
      haSwitchedOffAt: null,
      bothOnSince: null,
    });
    expect(recordAfterSeen(bothOn, true, now)).toBeNull();
  });
});

describe('one notice a day', () => {
  it('keys a notice by its kind, the automation and the box’s day', () => {
    const evening = new Date('2026-12-04T22:30:00Z');
    const later = new Date('2026-12-04T22:50:00Z');
    expect(noticeDay(evening, 'Europe/Amsterdam')).toBe('2026-12-04');
    expect(noticeDay(new Date('2026-12-04T23:30:00Z'), 'Europe/Amsterdam')).toBe('2026-12-05');
    const id = 'aut_example0000000001';
    const day = noticeDay(evening, 'Europe/Amsterdam');
    expect(noticeKey('switched_back', id, day)).toBe(
      noticeKey('switched_back', id, noticeDay(later, 'Europe/Amsterdam')),
    );
    expect(noticeKey('switched_back', id, day)).not.toBe(noticeKey('runs_twice', id, day));
    expect(noticeKey('switched_back', id, day)).not.toBe(noticeKey('switched_back', id, '2026-12-05'));
    expect(noticeKey('runs_twice', `aut_${'x'.repeat(64)}`, day).length).toBeLessThanOrEqual(64);
  });
});
