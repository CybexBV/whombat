/** Finance's contract rules a schema's types alone don't say: a filed return's figures and a period package's period. */
import { describe, expect, it } from 'vitest';
import { FinanceVatFileBody } from '../domain/finance-vat-filing.js';
import { newId } from '../ids.js';
import { PackagePeriodKey } from './finance-package.js';
import { MCP_TOOLS } from './index.js';

describe('Finance contracts', () => {
  it('files 5g only in whole euros, and one figure per box', () => {
    const body = {
      administrationId: newId('financeAdministration'),
      period: '2027-Q1',
      filedOn: '2027-04-20',
      filedBy: 'owner',
      fiveG: 1_800,
      manual: [],
      figuresKey: 'a'.repeat(32),
    };
    expect(FinanceVatFileBody.safeParse(body).success).toBe(true);
    expect(FinanceVatFileBody.safeParse({ ...body, fiveG: 1_850 }).success).toBe(false);
    const twice = [
      { rubric: '5d', amount: 100 },
      { rubric: '5d', amount: 200 },
    ];
    expect(FinanceVatFileBody.safeParse({ ...body, manual: twice }).success).toBe(false);
  });

  it('packs a quarter or a year, and never for the assistant', () => {
    for (const period of ['2027-Q1', '2027-Q4', '2027'])
      expect(PackagePeriodKey.safeParse(period).success).toBe(true);
    for (const period of ['2027-01', '2027-Q5', '2027-Q0'])
      expect(PackagePeriodKey.safeParse(period).success).toBe(false);
    // The package's files belong to the owner's own download, not to a report the assistant reads.
    const report = { administrationId: newId('financeAdministration'), report: 'package' };
    expect(MCP_TOOLS.finance_report.input.safeParse(report).success).toBe(false);
  });
});
