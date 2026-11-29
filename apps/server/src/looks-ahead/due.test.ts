/**
 * A dated mail finding settles when its day is over in the Whombat's zone, never sooner than 48 hours after it was
 * told, whatever date it carries.
 */
import { describe, expect, it } from 'vitest';
import { findingDueEnd, MAIL_SETTLE_AFTER_MS, mailFindingEnd } from './commands';

const NOW = new Date('2026-11-29T10:00:00.000Z');
const TZ = 'Europe/Amsterdam';

describe('findingDueEnd', () => {
  it('ends at the start of the day after the report’s date, local time', () => {
    const end = findingDueEnd({ matter: { due: '2026-12-04' } } as never, null, TZ, NOW);
    expect(end?.toISOString()).toBe('2026-12-04T23:00:00.000Z');
  });

  it('takes the finding’s own date, for a mail that starts no matter', () => {
    const end = findingDueEnd({ due: '2026-12-28' } as never, null, TZ, NOW);
    expect(end?.toISOString()).toBe('2026-12-28T23:00:00.000Z');
  });

  it('takes the matter’s date when the report has none', () => {
    const end = findingDueEnd({} as never, { dueAt: new Date('2026-12-10T11:00:00.000Z') }, TZ, NOW);
    expect(end?.toISOString()).toBe('2026-12-10T23:00:00.000Z');
  });

  it('is null without a date, so the 48 hours apply', () => {
    expect(findingDueEnd({} as never, null, TZ, NOW)).toBeNull();
  });
});

describe('mailFindingEnd', () => {
  const least = NOW.getTime() + MAIL_SETTLE_AFTER_MS;

  it('keeps 48 hours without a date, and for a date already past', () => {
    expect(mailFindingEnd(null, NOW).getTime()).toBe(least);
    // An overdue matter's follow-up: its day ended yesterday.
    expect(mailFindingEnd(new Date('2026-11-28T23:00:00.000Z'), NOW).getTime()).toBe(least);
    // Its day ends tonight, sooner than 48 hours.
    expect(mailFindingEnd(new Date('2026-11-29T23:00:00.000Z'), NOW).getTime()).toBe(least);
  });

  it('stays until the end of a later day', () => {
    const end = new Date('2026-12-28T23:00:00.000Z');
    expect(mailFindingEnd(end, NOW)).toEqual(end);
  });
});
