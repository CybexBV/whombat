import { describe, expect, it } from 'vitest';
import type { TrialBalanceRow } from '../domain/finance-ledger.js';
import { profitAndLoss, vatDueDate } from './overview.js';

const row = (
  code: string,
  type: TrialBalanceRow['type'],
  debit: number,
  credit: number,
): TrialBalanceRow => ({
  accountId: `fac_${code.padStart(8, '0')}` as TrialBalanceRow['accountId'],
  code,
  name: `Account ${code}`,
  type,
  rgsCode: null,
  opening: 5_000,
  debit,
  credit,
  closing: 5_000 + debit - credit,
});

describe('profitAndLoss', () => {
  it('counts what moved in the period: revenue up, expenses down, balance accounts left out', () => {
    const pl = profitAndLoss({
      rows: [
        row('1100', 'asset', 90_000, 10_000),
        row('8000', 'revenue', 0, 1_200_000),
        row('8100', 'revenue', 10_000, 0),
        row('4300', 'expense', 115_000, 0),
        row('4500', 'expense', 36_300, 6_300),
        row('4550', 'expense', 30_000, 30_000),
        row('4600', 'expense', 0, 0),
      ],
    });
    expect(pl.revenue.map((r) => [r.code, r.amount])).toEqual([
      ['8000', 1_200_000],
      ['8100', -10_000],
    ]);
    expect(pl.expenses.map((r) => [r.code, r.amount])).toEqual([
      ['4300', 115_000],
      ['4500', 30_000],
    ]);
    expect(pl.totalRevenue).toBe(1_190_000);
    expect(pl.totalExpenses).toBe(145_000);
    expect(pl.result).toBe(1_045_000);
  });
});

describe('vatDueDate', () => {
  it('is the last day of the month after a month or a quarter', () => {
    expect(vatDueDate('2027-01')).toBe('2027-02-28');
    expect(vatDueDate('2026-Q3')).toBe('2026-10-31');
    expect(vatDueDate('2026-Q4')).toBe('2027-01-31');
    expect(vatDueDate('2028-Q1')).toBe('2028-04-30');
  });

  it('is 31 March after a year', () => {
    expect(vatDueDate('2026')).toBe('2027-03-31');
  });
});
