import { describe, expect, it } from 'vitest';
import { referenceVatPeriodProblems } from './reference-vat';

const monthly = { baseCurrency: 'EUR', startDate: '2025-01-01', vatPeriod: 'month' as const };
// Quarterly until August 2026, monthly from then on.
const cadenceOn = (day: string) => (day < '2026-08-01' ? ('quarter' as const) : ('month' as const));

describe('referenceVatPeriodProblems', () => {
  it('takes a period of the cadence the business had then', () => {
    expect(referenceVatPeriodProblems(monthly, '2026-Q2', cadenceOn)).toEqual([]);
    expect(referenceVatPeriodProblems(monthly, '2026-09', cadenceOn)).toEqual([]);
    expect(referenceVatPeriodProblems(monthly, '2026-05', cadenceOn).map((p) => p.code)).toEqual([
      'wrong_format',
    ]);
    expect(referenceVatPeriodProblems(monthly, '2026-Q3', cadenceOn).map((p) => p.code)).toEqual([
      'wrong_format',
    ]);
  });

  it('takes only the cadence the business has now without its history', () => {
    expect(referenceVatPeriodProblems(monthly, '2026-Q2').map((p) => p.code)).toEqual(['wrong_format']);
    expect(referenceVatPeriodProblems(monthly, '2026-09')).toEqual([]);
  });
});
