import { describe, expect, it } from 'vitest';
import { packageFileName, packagePeriodBounds } from './package';
import { sanitizeFileName } from './package-originals';

describe('period package helpers', () => {
  it('resolves quarters and calendar years into single trial-balance spans and sub-periods', () => {
    const q1 = packagePeriodBounds({ fiscalYearStartMonth: 1 }, '2027-Q1');
    expect(q1.periodKind).toBe('quarter');
    expect(q1.from).toBe('2027-01-01');
    expect(q1.to).toBe('2027-03-31');
    expect(q1.trialSpans).toEqual([{ from: '2027-01-01', to: '2027-03-31', suffix: '' }]);
    expect(q1.subPeriods).toEqual(['2027-Q1', '2027-01', '2027-02', '2027-03']);

    const y = packagePeriodBounds({ fiscalYearStartMonth: 1 }, '2027');
    expect(y.periodKind).toBe('year');
    expect(y.from).toBe('2027-01-01');
    expect(y.to).toBe('2027-12-31');
    expect(y.trialSpans).toEqual([{ from: '2027-01-01', to: '2027-12-31', suffix: '' }]);
    expect(y.subPeriods).toContain('2027-Q1');
    expect(y.subPeriods).toContain('2027-Q4');
    expect(y.subPeriods).toContain('2027-12');
  });

  it('handles broken fiscal years cleanly, splitting a crossing quarter at the fiscal year boundary', () => {
    const julyFy = packagePeriodBounds({ fiscalYearStartMonth: 7 }, '2027');
    expect(julyFy.from).toBe('2027-07-01');
    expect(julyFy.to).toBe('2028-06-30');
    expect(julyFy.trialSpans).toEqual([{ from: '2027-07-01', to: '2028-06-30', suffix: '' }]);
    expect(julyFy.subPeriods).toContain('2027-Q3');
    expect(julyFy.subPeriods).toContain('2028-Q2');

    // Fiscal year starts in February: Q1 (Jan-Mar) crosses the Feb 1 boundary and splits cleanly.
    const febCrossing = packagePeriodBounds({ fiscalYearStartMonth: 2 }, '2027-Q1');
    expect(febCrossing.trialSpans).toEqual([
      { from: '2027-01-01', to: '2027-01-31', suffix: '-2027-01-01_2027-01-31' },
      { from: '2027-02-01', to: '2027-03-31', suffix: '-2027-02-01_2027-03-31' },
    ]);
  });

  it('refuses monthly period keys', () => {
    expect(() => packagePeriodBounds({ fiscalYearStartMonth: 1 }, '2027-01')).toThrow();
  });

  it('produces clean ASCII download names and safe ZIP file segments', () => {
    expect(packageFileName({ name: 'Café & Co. B.V.' }, '2027-Q1')).toBe(
      'finance-package-cafe-co-b-v-2027-Q1.zip',
    );
    expect(packageFileName({ name: '!!!' }, '2027')).toBe('finance-package-business-2027.zip');
    expect(sanitizeFileName('../../evil/invoice:1?.pdf')).toBe('invoice_1_.pdf');
    expect(sanitizeFileName('...hidden.jpg')).toBe('hidden.jpg');
    expect(sanitizeFileName('')).toBe('document');
  });
});
