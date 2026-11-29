import { describe, expect, it } from 'vitest';
import { overviewWords } from './tabs';
import { readingsMoment, readingTime } from './time';

const TZ = 'Europe/Amsterdam';
const NOW = Date.parse('2026-09-23T12:05:00Z'); // 14:05 in Amsterdam

describe('reading times (overview-server-connection-final.md)', () => {
  it('says how old each server’s own report is, or that its time is unknown', () => {
    expect(readingTime('2026-09-23T11:53:00Z', NOW, TZ)).toMatchObject({
      text: 'Read 12 min ago',
      known: true,
    });
    expect(readingTime('2026-09-23T11:53:00Z', NOW, TZ).exact).toContain('13:53');
    expect(readingTime(null, NOW, TZ)).toMatchObject({ text: 'Reading time unknown', known: false });
    expect(readingTime('not a time', NOW, TZ).known).toBe(false);
  });

  it('says the saved readings’ moment with its day', () => {
    expect(readingsMoment('2026-09-23T12:00:00Z', TZ)).toMatch(/^14:00 on 23 Sept?$/);
    expect(overviewWords().savedFrom(readingsMoment('2026-09-23T12:00:00Z', TZ))).toContain('14:00');
  });
});
