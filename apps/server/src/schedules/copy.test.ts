import { describe, expect, it } from 'vitest';
import { scheduleMessageText } from './commands';

describe('the schedule card’s words (RA-DS35)', () => {
  const now = new Date('2026-10-03T12:00:00Z');

  it('says when, in the schedule’s own zone', () => {
    expect(scheduleMessageText({ kind: 'every', minutes: 30 }, 'Europe/Amsterdam', now)).toContain(
      'every 30 minutes',
    );
    expect(
      scheduleMessageText({ kind: 'at', at: '2026-10-04T09:00:00+02:00' }, 'Europe/Amsterdam', now),
    ).toContain('Sun 4 Oct at 09:00');
    const cron = scheduleMessageText(
      { kind: 'cron', expr: '30 8 * * 1-5', zone: 'Europe/Amsterdam' },
      'UTC',
      now,
    );
    expect(cron).toContain('weekday at 08:30');
    expect(cron).toContain('Amsterdam');
  });

  it('speaks the turn’s language', () => {
    const nl = scheduleMessageText({ kind: 'every', minutes: 30 }, 'Europe/Amsterdam', now, 'nl-NL');
    expect(nl).toContain('30 minuten');
    expect(nl).not.toContain('come back');
  });
});
