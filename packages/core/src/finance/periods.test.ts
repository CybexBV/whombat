import { describe, expect, it } from 'vitest';
import {
  addDays,
  addMonths,
  fiscalYearOf,
  fiscalYearRange,
  isCalendarDate,
  isInClosedMonths,
  isInPeriod,
  monthEnds,
  monthsOfFiscalYear,
  monthsOfPeriod,
  parseDateText,
  parseMonthText,
  periodKind,
  periodRange,
  vatPeriodOf,
} from './periods.js';

describe('dates', () => {
  it('knows real calendar dates', () => {
    expect(isCalendarDate('2028-02-29')).toBe(true);
    expect(isCalendarDate('2027-02-29')).toBe(false);
    expect(isCalendarDate('2027-04-31')).toBe(false);
    expect(isCalendarDate('2027-13-01')).toBe(false);
    expect(isCalendarDate('27-01-01')).toBe(false);
  });

  it('counts days and months across year ends', () => {
    expect(addDays('2027-12-31', 1)).toBe('2028-01-01');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
    expect(addMonths('2027-12', 1)).toBe('2028-01');
    expect(addMonths('2027-01', -1)).toBe('2026-12');
  });
});

describe('fiscal years', () => {
  it('lists the months of a calendar fiscal year', () => {
    const months = monthsOfFiscalYear(2027);
    expect(months).toHaveLength(12);
    expect(months[0]).toBe('2027-01');
    expect(months[11]).toBe('2027-12');
  });

  it('lists the months of a fiscal year starting in July', () => {
    const months = monthsOfFiscalYear(2027, 7);
    expect(months[0]).toBe('2027-07');
    expect(months[11]).toBe('2028-06');
    expect(fiscalYearRange(2027, 7)).toEqual({ from: '2027-07-01', to: '2028-06-30' });
  });

  it('names a fiscal year by the year it starts in', () => {
    expect(fiscalYearOf('2028-03-01', 7)).toBe(2027);
    expect(fiscalYearOf('2027-07-01', 7)).toBe(2027);
    expect(fiscalYearOf('2027-03-01')).toBe(2027);
  });

  it('refuses a start month that isn’t one', () => {
    expect(() => monthsOfFiscalYear(2027, 13)).toThrow(RangeError);
  });
});

describe('VAT periods', () => {
  it('gives the month, quarter or year of a date', () => {
    expect(vatPeriodOf('2027-01-15', 'month')).toBe('2027-01');
    expect(vatPeriodOf('2027-05-15', 'quarter')).toBe('2027-Q2');
    expect(vatPeriodOf('2027-12-31', 'quarter')).toBe('2027-Q4');
    expect(vatPeriodOf('2027-05-15', 'year')).toBe('2027');
  });

  it('gives a period’s first and last day', () => {
    expect(periodRange('2028-02')).toEqual({ from: '2028-02-01', to: '2028-02-29' });
    expect(periodRange('2027-Q1')).toEqual({ from: '2027-01-01', to: '2027-03-31' });
    expect(periodRange('2027-Q4')).toEqual({ from: '2027-10-01', to: '2027-12-31' });
    expect(periodRange('2027')).toEqual({ from: '2027-01-01', to: '2027-12-31' });
  });

  it('lists the months of a period and tells its kind', () => {
    expect(monthsOfPeriod('2027-Q2')).toEqual(['2027-04', '2027-05', '2027-06']);
    expect(monthsOfPeriod('2027')).toHaveLength(12);
    expect(periodKind('2027-Q3')).toBe('quarter');
    expect(periodKind('2027-00')).toBeNull();
    expect(() => monthsOfPeriod('2027-Q5')).toThrow(RangeError);
  });

  it('tells whether a date falls in a period', () => {
    expect(isInPeriod('2027-03-31', '2027-Q1')).toBe(true);
    expect(isInPeriod('2027-04-01', '2027-Q1')).toBe(false);
  });
});

describe('closed months', () => {
  it('tells whether a date falls in a closed month', () => {
    const closed = ['2027-01', '2027-02'];
    expect(isInClosedMonths('2027-02-28', closed)).toBe(true);
    expect(isInClosedMonths('2027-03-01', closed)).toBe(false);
    expect(isInClosedMonths('2027-01-15', new Set(closed))).toBe(true);
  });

  it('lists month ends', () => {
    expect(monthEnds('2027-01-15', '2027-03-02')).toEqual(['2027-01-31', '2027-02-28', '2027-03-31']);
  });
});

describe('reading dates', () => {
  it.each([
    ['2027-01-12', '2027-01-12'],
    ['12-01-2027', '2027-01-12'],
    ['12/1/2027', '2027-01-12'],
    ['12.01.27', '2027-01-12'],
    ['12 januari 2027', '2027-01-12'],
    ['3 mrt 2027', '2027-03-03'],
    ['12 Jan. 2027', '2027-01-12'],
    ['05 May, 2026', '2026-05-05'],
    ['January 12, 2027', '2027-01-12'],
    ['1 mei 2027', '2027-05-01'],
    ['31 oktober 2027', '2027-10-31'],
  ])('%s', (text, date) => {
    expect(parseDateText(text)).toBe(date);
  });

  it('refuses what isn’t a date', () => {
    for (const text of ['31-02-2027', '2027-1-32', 'tomorrow', '12 smarch 2027', '']) {
      expect(parseDateText(text), text).toBeNull();
    }
  });

  it('reads months', () => {
    expect(parseMonthText('2027-01')).toBe('2027-01');
    expect(parseMonthText('202701')).toBe('2027-01');
    expect(parseMonthText('1/2027')).toBe('2027-01');
    expect(parseMonthText('februari 2027')).toBe('2027-02');
    expect(parseMonthText('2027-13')).toBeNull();
  });
});
