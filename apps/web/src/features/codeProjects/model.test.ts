import { describe, expect, it } from 'vitest';
import { clockOf, countWord, whenOf } from './model';
import { validateProjectSearch, validProjectId } from './search';

describe('countWord', () => {
  it('says small counts as words and bigger ones as digits', () => {
    const numbers = 'No|One|Two|Three';
    expect(countWord(numbers, 0)).toBe('No');
    expect(countWord(numbers, 3)).toBe('Three');
    expect(countWord(numbers, 4)).toBe('4');
  });
});

describe('times in the person’s time zone', () => {
  const now = Date.parse('2026-12-15T13:00:00Z');

  it('gives the clock for today and the weekday for an earlier day', () => {
    expect(clockOf('2026-12-15T12:05:00Z', 'Europe/Amsterdam')).toBe('13:05');
    expect(whenOf('2026-12-15T08:30:00Z', 'Europe/Amsterdam', 'en-GB', now)).toBe('09:30');
    expect(whenOf('2026-12-14T08:30:00Z', 'Europe/Amsterdam', 'en-GB', now)).toMatch(/^Mon/);
  });

  it('counts the day where the person is, not where the clock is', () => {
    // 23:30 in UTC on the 14th is already the 15th in Amsterdam.
    expect(whenOf('2026-12-14T23:30:00Z', 'Europe/Amsterdam', 'en-GB', now)).toBe('00:30');
  });
});

describe('the project page’s address', () => {
  it('keeps a thread of the chat and the Start drawer, and drops anything else', () => {
    expect(validateProjectSearch({ thread: 'msg_abc', start: '1', focus: 1 })).toEqual({
      thread: 'msg_abc',
      start: 1,
    });
    expect(validateProjectSearch({ thread: 'javascript:alert(1)' })).toEqual({});
    expect(validProjectId('cdp_whombat')).toBe(true);
    expect(validProjectId('prj_whombat')).toBe(false);
  });
});
