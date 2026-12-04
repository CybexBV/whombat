/**
 * Home Assistant's originals of brought-over automations, followed live: who turned one on (from the event, else from
 * Home Assistant's logbook), whether Home Assistant had just started, what Whombat does about it, the guard against
 * switching it off over and over, and what one check tells the owner.
 */
import { describe, expect, it } from 'vitest';
import { originalsNoticeText } from './commands-ha-originals';
import {
  applyHaOriginalsEvent,
  type HaOriginalLive,
  haStartsIn,
  namesToShow,
  noticeDay,
  type OriginalRecord,
  type OriginalSeenFacts,
  originalStep,
  recordAfterSeen,
  START_AFTER_MS,
  SWITCH_BACK_GUARD_MS,
  startedAround,
  stillToTell,
  turnedOnBy,
  turnedOnByInLogbook,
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

const live = (over: Partial<OriginalSeenFacts> = {}): OriginalSeenFacts => ({
  on: true,
  fresh: false,
  by: 'nobody',
  started: false,
  ...over,
});

describe('reading Home Assistant’s events about the originals', () => {
  it('sees every original on a fresh look, knowing the user only when the context is the change’s', () => {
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
      { entityId: HALL, on: true, fresh: true, userId: null, userKnown: true, changedAtMs: 100_000 },
      {
        entityId: 'automation.example_by_person',
        on: true,
        fresh: true,
        userId: 'usr_1',
        userKnown: true,
        changedAtMs: 100_000,
      },
      {
        entityId: 'automation.example_ran_since',
        on: true,
        fresh: true,
        userId: null,
        userKnown: false,
        changedAtMs: 100_000,
      },
    ]);
    expect(states.get('automation.example_broken')?.state).toBe('unavailable');
  });

  it('keeps the user of a change whose context only names a new id', () => {
    const states = new Map<string, HaOriginalLive>();
    applyHaOriginalsEvent(states, { a: { [HALL]: { s: 'on', a: {}, c: 'ctx_0', lc: 1 } } });
    // A person switches it off, then on again: the second change's context names only its id, the user stayed.
    expect(
      applyHaOriginalsEvent(states, {
        c: { [HALL]: { '+': { s: 'off', c: { user_id: 'usr_1', id: 'c1' }, lc: 2 } } },
      }),
    ).toEqual([
      { entityId: HALL, on: false, fresh: false, userId: 'usr_1', userKnown: true, changedAtMs: 2_000 },
    ]);
    expect(applyHaOriginalsEvent(states, { c: { [HALL]: { '+': { s: 'on', c: 'c2' } } } })).toMatchObject([
      { entityId: HALL, on: true, fresh: false, userId: 'usr_1', userKnown: true },
    ]);
    // Another automation turns it off and on: the context drops the user and names a parent.
    applyHaOriginalsEvent(states, {
      c: { [HALL]: { '+': { s: 'off', c: { user_id: null, id: 'c3', parent_id: 'ctx_other' } } } },
    });
    expect(applyHaOriginalsEvent(states, { c: { [HALL]: { '+': { s: 'on', c: 'c4' } } } })).toMatchObject([
      { entityId: HALL, on: true, fresh: false, userId: null, userKnown: true },
    ]);
    expect(states.get(HALL)?.parentId).toBe('ctx_other');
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

describe('who turned it on, by Home Assistant’s logbook', () => {
  const started = {
    when: T0 / 1000 + 30,
    name: 'Home Assistant',
    message: 'started',
    domain: 'homeassistant',
  };
  const byPerson = { when: T0 / 1000 + 1, entity_id: HALL, state: 'on', context_user_id: 'usr_1' };
  const byNobody = { when: T0 / 1000, entity_id: HALL, state: 'on' };

  it('finds Home Assistant’s start, and counts it only shortly around the change', () => {
    expect(haStartsIn([started, byPerson, { ...started, message: 'stopped' }])).toEqual([T0 + 30_000]);
    expect(startedAround([T0 + 30_000], T0)).toBe(true);
    expect(startedAround([T0 + START_AFTER_MS + 1], T0)).toBe(false);
    expect(startedAround([T0 + 30_000], null)).toBe(false);
  });

  it('reads the user of the change’s own line, and says when it has none', () => {
    expect(turnedOnByInLogbook([byPerson], HALL, T0)).toBe('person');
    expect(turnedOnByInLogbook([byNobody], HALL, T0)).toBe('nobody');
    expect(turnedOnByInLogbook([{ ...byPerson, when: T0 / 1000 + 60 }], HALL, T0)).toBe('no_line');
    expect(turnedOnByInLogbook([{ ...byPerson, state: 'off' }], HALL, T0)).toBe('no_line');
    expect(turnedOnByInLogbook([started], HALL, T0)).toBe('no_line');
    // Not read (Home Assistant didn't answer), or no time to look at: nothing is known.
    expect(turnedOnByInLogbook(null, HALL, T0)).toBeNull();
    expect(turnedOnByInLogbook([byPerson], HALL, null)).toBeNull();
  });

  it('decides by the change itself, and never guesses “by itself”', () => {
    const fresh = { fresh: true, userId: null, userKnown: false };
    expect(turnedOnBy(fresh, 'person', false)).toBe('person');
    expect(turnedOnBy(fresh, 'nobody', false)).toBe('nobody');
    // No line: the state came as Home Assistant started, which turns one on only with `initial_state: true`.
    expect(turnedOnBy(fresh, 'no_line', true)).toBe('nobody');
    expect(turnedOnBy(fresh, 'no_line', false)).toBe('unknown');
    expect(turnedOnBy(fresh, null, true)).toBe('unknown');
    expect(turnedOnBy({ ...fresh, userId: 'usr_1', userKnown: true }, null, true)).toBe('person');
    // A live change's own context says it.
    expect(turnedOnBy({ fresh: false, userId: null, userKnown: true }, null, false)).toBe('nobody');
    expect(turnedOnBy({ fresh: false, userId: 'usr_1', userKnown: true }, null, false)).toBe('person');
  });

  it('keeps a person’s turn-on that a restart hid on: no initial_state, so it runs twice', () => {
    // Whombat was away; a person turned it on (their line is a minute earlier), then Home Assistant restarted and
    // gave it its state again with a bare context of its own.
    const states = new Map<string, HaOriginalLive>();
    const [seen] = applyHaOriginalsEvent(states, {
      a: { [HALL]: { s: 'on', a: {}, c: 'ctx_start', lc: T0 / 1000 } },
    });
    expect(seen).toMatchObject({ fresh: true, userId: null, userKnown: true });
    const lines = [{ ...byPerson, when: T0 / 1000 - 60 }, started];
    const inLogbook = turnedOnByInLogbook(lines, HALL, seen?.changedAtMs ?? null);
    const by = turnedOnBy(seen ?? { fresh: true, userId: null, userKnown: true }, inLogbook, false);
    expect(by).toBe('unknown');
    expect(originalStep(switchedOff(), live({ fresh: true, by, started: true }), T0, null)).toEqual({
      kind: 'runs_twice',
      why: 'unknown',
    });
  });
});

describe('what Whombat does when an original is seen', () => {
  it('switches one Home Assistant turned back on by itself off again, saying “restart” only when it started', () => {
    expect(originalStep(switchedOff(), live({ fresh: true, started: true }), T0, null)).toEqual({
      kind: 'switch_off',
      why: 'restart',
    });
    // A reconnect of Whombat's, or Home Assistant reloading its automations: no start, so no restart.
    expect(originalStep(switchedOff(), live({ fresh: true }), T0, null)).toEqual({
      kind: 'switch_off',
      why: 'itself',
    });
    expect(originalStep(switchedOff(), live(), T0, null)).toEqual({ kind: 'switch_off', why: 'itself' });
  });

  it('leaves one a person turned on, or one nobody can place, alone: both run', () => {
    expect(originalStep(switchedOff(), live({ by: 'person' }), T0, null)).toEqual({
      kind: 'runs_twice',
      why: 'person',
    });
    expect(originalStep(switchedOff(), live({ fresh: true, by: 'unknown' }), T0, null)).toEqual({
      kind: 'runs_twice',
      why: 'unknown',
    });
  });

  it('stops switching one a live change brings back within ten minutes', () => {
    expect(originalStep(switchedOff(), live(), T0, T0 - SWITCH_BACK_GUARD_MS + 1_000)).toEqual({
      kind: 'runs_twice',
      why: 'keeps_coming_back',
    });
    expect(originalStep(switchedOff(), live(), T0, T0 - SWITCH_BACK_GUARD_MS)).toEqual({
      kind: 'switch_off',
      why: 'itself',
    });
  });

  it('switches it off again after a second restart three minutes later: a fresh look is no loop', () => {
    const secondRestart = live({ fresh: true, started: true });
    expect(originalStep(switchedOff(), secondRestart, T0, T0 - 3 * 60_000)).toEqual({
      kind: 'switch_off',
      why: 'restart',
    });
  });

  it('only records what it sees while Whombat’s copy is off, or when the record knew it on', () => {
    expect(originalStep(switchedOff({ enabled: false }), live({ by: 'nobody' }), T0, null)).toEqual({
      kind: 'record',
    });
    const bothOn = switchedOff({ haEnabledLastSeen: true, haSwitchedOffAt: null, bothOnSince: new Date(T0) });
    expect(originalStep(bothOn, live(), T0, null)).toEqual({ kind: 'none' });
    expect(originalStep(bothOn, live({ on: false }), T0, null)).toEqual({ kind: 'record' });
    expect(originalStep(switchedOff(), live({ on: false }), T0, null)).toEqual({ kind: 'none' });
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

describe('what one check tells the owner', () => {
  const item = (n: number, over: Record<string, unknown> = {}) => ({
    whombatId: `aut_example${n}`,
    principalId: `prn_example${n}`,
    name: `Example ${n}`,
    why: 'restart' as const,
    turnsBackOn: false,
    ...over,
  });

  it('keeps the box’s day', () => {
    expect(noticeDay(new Date('2026-12-04T22:30:00Z'), 'Europe/Amsterdam')).toBe('2026-12-04');
    expect(noticeDay(new Date('2026-12-04T23:30:00Z'), 'Europe/Amsterdam')).toBe('2026-12-05');
  });

  it('names each automation once a day for each kind, and a new one later still', () => {
    const told = new Set(['switched_back:aut_example1']);
    const next = stillToTell('switched_back', [item(1), item(2), item(2)], told);
    expect(next.map((t) => t.whombatId)).toEqual(['aut_example2']);
    // Named as switched off, it is still news when both run.
    expect(stillToTell('runs_twice', [item(1)], told)).toHaveLength(1);
  });

  it('spells out five names at most', () => {
    expect(namesToShow(['a', 'b'])).toEqual({ shown: ['a', 'b'], more: 0 });
    const many = namesToShow(Array.from({ length: 18 }, (_, i) => `n${i}`));
    expect(many.shown).toHaveLength(5);
    expect(many.more).toBe(13);
  });

  it('says one by name, and many by how many and which, with the hint when Home Assistant starts them on', () => {
    const one = originalsNoticeText('en', 'switched_back', [item(1)]);
    expect(one).toContain('“Example 1”');
    expect(one).toContain('restart');
    expect(one).not.toContain('initial_state');

    const neutral = originalsNoticeText('en', 'switched_back', [item(1, { why: 'itself' })]);
    expect(neutral).not.toContain('restart');

    const eighteen = Array.from({ length: 18 }, (_, i) => item(i + 1, { turnsBackOn: i === 7 }));
    const many = originalsNoticeText('en', 'switched_back', eighteen);
    expect(many).toContain('18');
    expect(many).toContain('“Example 5”');
    expect(many).not.toContain('“Example 6”');
    expect(many).toContain('13');
    expect(many).toContain('initial_state: true');

    const nl = originalsNoticeText('nl', 'runs_twice', [
      item(1, { why: 'person' }),
      item(2, { why: 'person' }),
    ]);
    expect(nl).toContain('“Example 1” en “Example 2”');
    expect(nl).toContain('2');

    // One list style: no comma before “and”, whether all are named or some are counted.
    const three = originalsNoticeText('en-US', 'switched_back', [item(1), item(2), item(3)]);
    expect(three).toContain('“Example 1”, “Example 2” and “Example 3”');
    expect(many).toContain('“Example 5” and 13 more');
  });
});
