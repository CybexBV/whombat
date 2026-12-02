import { describe, expect, it } from 'vitest';
import { dayIn, fiscalYearMonths, fiscalYearOf, monthRange } from './dates';

describe('days and months of the books', () => {
  it('knows a month’s first and last day', () => {
    expect(monthRange('2027-02')).toEqual({
      period: '2027-02',
      startsOn: '2027-02-01',
      endsOn: '2027-02-28',
    });
    expect(monthRange('2028-02').endsOn).toBe('2028-02-29');
    expect(monthRange('2027-12').endsOn).toBe('2027-12-31');
  });

  it('gives the twelve months of a fiscal year that starts mid-year', () => {
    const months = fiscalYearMonths(2027, 7).map((m) => m.period);
    expect(months).toHaveLength(12);
    expect([months[0], months[5], months[6], months[11]]).toEqual([
      '2027-07',
      '2027-12',
      '2028-01',
      '2028-06',
    ]);
    expect(fiscalYearOf('2028-03-15', 7)).toBe(2027);
    expect(fiscalYearOf('2027-07-01', 7)).toBe(2027);
    expect(fiscalYearOf('2027-03-01', 1)).toBe(2027);
  });

  it('says today on the box’s clock', () => {
    const late = new Date('2027-03-31T23:30:00Z');
    expect(dayIn(late, 'UTC')).toBe('2027-03-31');
    expect(dayIn(late, 'Europe/Amsterdam')).toBe('2027-04-01');
    expect(dayIn(late, 'Not/AZone')).toBe('2027-03-31');
  });
});
