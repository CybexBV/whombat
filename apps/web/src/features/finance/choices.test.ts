/** The choices Finance's screens offer from an administration's dates: its fiscal years and its VAT periods. */
import { describe, expect, it } from 'vitest';
import { bookYears } from './FinanceSettingsPage';
import { filedPeriods } from './ImportTab';

describe('the fiscal years to pick a month from', () => {
  it('runs from the year the books start in to the one today is in, newest first', () => {
    expect(bookYears({ startDate: '2025-03-01', fiscalYearStartMonth: 1 }, '2027-02-10')).toEqual([
      2027, 2026, 2025,
    ]);
    // A fiscal year from July: February 2027 is still in the one that started in 2026.
    expect(bookYears({ startDate: '2025-07-01', fiscalYearStartMonth: 7 }, '2027-02-10')).toEqual([
      2026, 2025,
    ]);
    // Books that start later than today show their first year only.
    expect(bookYears({ startDate: '2027-01-01', fiscalYearStartMonth: 1 }, '2026-12-01')).toEqual([2027]);
    // A business that stopped ends at its stop day's fiscal year.
    expect(
      bookYears({ startDate: '2024-01-01', fiscalYearStartMonth: 1, endedOn: '2025-12-31' }, '2027-02-10'),
    ).toEqual([2025, 2024]);
  });
});

describe('the periods an accountant’s VAT return can be for', () => {
  it('lists this period and those before it, back to the books’ first day', () => {
    expect(filedPeriods({ vatPeriod: 'quarter', startDate: '2026-04-01' }, '2027-02-10')).toEqual([
      '2027-Q1',
      '2026-Q4',
      '2026-Q3',
      '2026-Q2',
    ]);
    expect(filedPeriods({ vatPeriod: 'month', startDate: '2026-12-15' }, '2027-02-10')).toEqual([
      '2027-02',
      '2027-01',
      '2026-12',
    ]);
    // Books kept for years reach their first quarter, however long ago.
    const years = filedPeriods({ vatPeriod: 'quarter', startDate: '2023-01-01' }, '2026-12-02');
    expect(years).toHaveLength(16);
    expect(years.at(-1)).toBe('2023-Q1');
    // Books that start after today still offer the period they start in.
    expect(filedPeriods({ vatPeriod: 'quarter', startDate: '2027-01-01' }, '2026-12-01')).toEqual([
      '2026-Q4',
    ]);
  });
});
