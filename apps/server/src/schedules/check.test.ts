import { describe, expect, it } from 'vitest';
import { CHECK_FAILURES_BEFORE_WAKE, type CheckReading, type CheckState, judge } from './check';

const now = new Date('2026-12-23T09:00:00Z');
const read = (value: unknown): CheckReading => ({ ok: true, value });
const failed = (final = false): CheckReading => ({ ok: false, message: 'Couldn’t reach it.', final });

/** Looks one after another, from the first: why each woke the agent, null for the quiet ones. */
function looks(check: Parameters<typeof judge>[0], readings: CheckReading[]) {
  let state: CheckState | null = null;
  return readings.map((reading) => {
    const out = judge(check, state, reading, now);
    state = out.state;
    return out.wake?.why ?? null;
  });
}

describe('judging a look (schedule-checks.md)', () => {
  it('a change wakes at each change, never at the first look or at the same value', () => {
    expect(looks({ wakeWhen: 'changes' }, [read('a'), read('a'), read('b'), read('b'), read('a')])).toEqual([
      null,
      null,
      'changed',
      null,
      'changed',
    ]);
    // An object with its fields in another order is the same answer; a value that went is a change.
    expect(
      looks({ wakeWhen: 'changes' }, [read({ a: 1, b: 2 }), read({ b: 2, a: 1 }), read(undefined)]),
    ).toEqual([null, null, 'changed']);
  });

  it('a condition wakes once when it comes to hold, and again only after it stopped', () => {
    const below = { wakeWhen: 'below' as const, value: 200 };
    expect(looks(below, [read(412), read(199), read(150), read(260), read(180)])).toEqual([
      null,
      'holds',
      null,
      null,
      'holds',
    ]);
    // Already so when it was made: the agent was told then.
    expect(looks(below, [read(150), read(140)])).toEqual([null, null]);
  });

  it('says once that it can’t be read, after a few looks, and compares with what it last saw', () => {
    const check = { wakeWhen: 'changes' as const };
    const down = Array.from({ length: CHECK_FAILURES_BEFORE_WAKE + 2 }, () => failed());
    const said = looks(check, [read('a'), ...down, read('a'), read('b')]);
    expect(said.filter((w) => w === 'unreadable')).toHaveLength(1);
    expect(said.indexOf('unreadable')).toBe(CHECK_FAILURES_BEFORE_WAKE);
    expect(said.slice(-2)).toEqual([null, 'changed']);
    // One bad look in between is nobody's business.
    expect(looks(check, [read('a'), failed(), read('a'), failed(), read('a')])).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it('says at once when trying again won’t help, or when the value is no number any more', () => {
    expect(looks({ wakeWhen: 'changes' }, [read('a'), failed(true), failed(true)])).toEqual([
      null,
      'unreadable',
      null,
    ]);
    const above = { wakeWhen: 'above' as const, value: 80 };
    const said = looks(above, [read(50), ...Array.from({ length: 4 }, () => read('n/a'))]);
    expect(said.filter(Boolean)).toEqual(['unreadable']);
  });

  it('keeps a long answer short but compares it whole', () => {
    const long = 'x'.repeat(5_000);
    const first = judge({ wakeWhen: 'changes' }, null, read(`${long}a`), now);
    expect(first.state.shown?.length).toBeLessThanOrEqual(300);
    expect(judge({ wakeWhen: 'changes' }, first.state, read(`${long}b`), now).wake?.why).toBe('changed');
  });
});
