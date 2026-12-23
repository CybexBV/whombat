import { describe, expect, it } from 'vitest';
import {
  scheduleCheckHolds,
  scheduleCheckProblems,
  scheduleCheckText,
  scheduleCheckValue,
} from './schedule-check.js';

const every = { kind: 'every', minutes: 5 } as const;

describe('a check’s value', () => {
  const answer = { document: { usb: { connected: false }, disks: [{ freeGb: 412 }] }, text: '{"usb":…}' };

  it('is what its pointer names, the whole text without one', () => {
    expect(scheduleCheckValue({ path: '/usb/connected' }, answer)).toBe(false);
    expect(scheduleCheckValue({ path: '/disks/0/freeGb' }, answer)).toBe(412);
    expect(scheduleCheckValue({}, answer)).toBe(answer.text);
  });

  it('is nothing where the answer has nothing, or isn’t JSON', () => {
    expect(scheduleCheckValue({ path: '/gone' }, answer)).toBeUndefined();
    expect(scheduleCheckValue({ path: '/usb' }, { document: null, text: 'plain words' })).toBeUndefined();
    expect(scheduleCheckText(undefined)).toBe('(not there)');
  });
});

describe('a check’s condition', () => {
  it.each([
    ['is', true, true, true],
    ['is', true, false, false],
    // A service may write its numbers and yeses as text.
    ['is', 'online', 'online', true],
    ['is', true, 'true', true],
    ['is_not', 'online', undefined, true],
    ['below', 200, 199.5, true],
    ['below', 200, '412', false],
    ['above', 80, 81, true],
    ['contains', 'error', 'an error came up', true],
    ['contains', 'error', 'all well', false],
  ] as const)('%s %s, given %s: %s', (wakeWhen, value, given, holds) => {
    expect(scheduleCheckHolds({ wakeWhen, value }, given)).toBe(holds);
  });

  it('can’t be told for a number that isn’t there', () => {
    expect(scheduleCheckHolds({ wakeWhen: 'below', value: 200 }, undefined)).toBeNull();
    expect(scheduleCheckHolds({ wakeWhen: 'above', value: 200 }, 'n/a')).toBeNull();
    // An empty text is no number either, though JavaScript reads it as 0.
    expect(scheduleCheckHolds({ wakeWhen: 'below', value: 200 }, '')).toBeNull();
  });
});

describe('what is wrong with a check', () => {
  it('nothing, when it says what it watches and for what', () => {
    expect(scheduleCheckProblems({ path: '/a', wakeWhen: 'changes' }, every, false)).toEqual([]);
    expect(scheduleCheckProblems({ path: '/a', wakeWhen: 'below', value: 200 }, every, false)).toEqual([]);
  });

  it.each([
    [{ wakeWhen: 'changes' as const, value: 1 }, every, false],
    [{ wakeWhen: 'is' as const }, every, false],
    [{ wakeWhen: 'below' as const, value: '200' }, every, false],
    [{ wakeWhen: 'contains' as const, value: 3 }, every, false],
    [{ wakeWhen: 'changes' as const, path: 'usb/connected' }, every, false],
    [{ wakeWhen: 'changes' as const }, { kind: 'at' as const, at: '2026-12-24T09:00:00+01:00' }, false],
    [{ wakeWhen: 'changes' as const }, every, true],
  ])('says so: %j', (check, when, report) => {
    expect(scheduleCheckProblems(check, when, report)).toHaveLength(1);
  });
});
