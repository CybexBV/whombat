/** A dated mail finding settles when its day is over in the Whombat's zone, not 48 hours after it was told. */
import { describe, expect, it } from 'vitest';
import { findingDueEnd } from './commands';

const NOW = new Date('2026-11-29T10:00:00.000Z');
const TZ = 'Europe/Amsterdam';

describe('findingDueEnd', () => {
  it('ends at the start of the day after the report’s date, local time', () => {
    const end = findingDueEnd({ matter: { due: '2026-12-04' } } as never, null, TZ, NOW);
    expect(end?.toISOString()).toBe('2026-12-04T23:00:00.000Z');
  });

  it('takes the matter’s date when the report has none', () => {
    const end = findingDueEnd({} as never, { dueAt: new Date('2026-12-10T11:00:00.000Z') }, TZ, NOW);
    expect(end?.toISOString()).toBe('2026-12-10T23:00:00.000Z');
  });

  it('is null without a date, so the 48 hours apply', () => {
    expect(findingDueEnd({} as never, null, TZ, NOW)).toBeNull();
  });
});
