import type { CodeDustyDid, CodeSettled } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { clockOf, countWord, didRows, whenOf } from './model';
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

describe('What Dusty did', () => {
  const thread = { title: 'A thread', codeProjectId: null };
  const settled = (threadId: string, why: CodeSettled['why'], at: string): CodeSettled => ({
    ...thread,
    threadId,
    origin: 'person',
    why,
    at,
  });
  const log = [
    settled('t1', 'merged', '2026-12-15T10:00:00Z'),
    settled('t2', 'person', '2026-12-15T11:00:00Z'),
  ];

  it('lists every thread settled today while the Whombat sends no list of its own', () => {
    expect(didRows({ log }).map((r) => r.entry.threadId)).toEqual(['t1', 't2']);
  });

  it('lists what it did in place of the log once the Whombat says', () => {
    const did: CodeDustyDid[] = [
      { ...thread, kind: 'sent', threadId: 't3', at: '2026-12-15T12:00:00Z', intent: 'go_on' },
      {
        ...thread,
        kind: 'settled',
        threadId: 't1',
        at: '2026-12-15T10:00:00Z',
        origin: 'person',
        why: 'merged',
      },
    ];
    expect(didRows({ log, did }).map((r) => `${r.kind}:${r.entry.threadId}`)).toEqual(['did:t3', 'did:t1']);
  });
});
