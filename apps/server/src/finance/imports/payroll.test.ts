import { readFileSync } from 'node:fs';
import { chartTemplate } from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import { parsePayrollCsv } from '../formats/payroll-csv';
import { type PayrollAccount, payrollPart, payrollProposal } from './payroll';

const fixture = readFileSync(new URL('../formats/fixtures/payroll.csv', import.meta.url));
const template: PayrollAccount[] = chartTemplate('nl_small_business').map((a) => ({
  code: a.code,
  name: a.name,
  role: a.role,
  activeFrom: null,
  activeUntil: null,
}));
const short = (lines: { accountCode: string; debit: number; credit: number }[]) =>
  lines.map((l) => [l.accountCode, l.debit - l.credit]);

describe('a payroll run as a booking', () => {
  it('tells the parts of a payroll journal by their words and side', () => {
    expect(payrollPart('Brutolonen', true)).toBe('gross_wages');
    expect(payrollPart('Af te dragen loonheffing', false)).toBe('wage_tax');
    expect(payrollPart('Netto lonen', false)).toBe('net_wages');
    expect(payrollPart('Werkgeverslasten', true)).toBe('employer_charges');
    expect(payrollPart('Pensioenpremie', true)).toBe('pension_cost');
    expect(payrollPart('Pensioenpremie', false)).toBe('pension_payable');
    expect(payrollPart('Something else', false)).toBe('unknown');
  });

  it('places the provider’s lines on the administration’s own accounts, one line per account', () => {
    const [january, february] = parsePayrollCsv(fixture, 'EUR').runs;
    if (!january || !february) throw new Error('fixture runs missing');
    const proposal = payrollProposal(january, template, 'doc');
    expect(proposal?.entryDate).toBe('2026-01-31');
    expect(proposal?.unplaced).toBe(0);
    expect(short(proposal?.lines ?? [])).toEqual([
      ['1750', -350000],
      ['1760', -130000],
      ['4000', 400000],
      ['4010', 80000],
    ]);
    // Per employee lines on the same account add up to one.
    const twice = payrollProposal(
      { ...february, lines: [...february.lines, ...february.lines] },
      template,
      null,
    );
    expect(short(twice?.lines ?? [])).toEqual([
      ['1750', -800000],
      ['4000', 800000],
    ]);
  });

  it('places by the account’s role first, then by the template’s code, then on suspense', () => {
    const [january] = parsePayrollCsv(fixture, 'EUR').runs;
    if (!january) throw new Error('fixture run missing');
    const account = (code: string, role: string | null): PayrollAccount => ({
      code,
      name: `Account ${code}`,
      role,
      activeFrom: null,
      activeUntil: null,
    });
    // Another chart's codes, with the roles on its own accounts.
    const own = [
      account('2100', 'payroll_payable'),
      account('2110', 'wage_tax_payable'),
      account('6000', 'wages'),
      account('6010', 'employer_charges'),
      account('9999', 'suspense'),
    ];
    expect(short(payrollProposal(january, own, null)?.lines ?? [])).toEqual([
      ['2100', -350000],
      ['2110', -130000],
      ['6000', 400000],
      ['6010', 80000],
    ]);
    // A role wins over the template's code; a chart with neither sends the line to suspense.
    const mixed = [
      account('1750', 'payroll_payable'),
      account('1760', null),
      account('2110', 'wage_tax_payable'),
      account('6000', 'wages'),
      account('9999', 'suspense'),
    ];
    const placed = payrollProposal(january, mixed, null);
    expect(short(placed?.lines ?? [])).toEqual([
      ['1750', -350000],
      ['2110', -130000],
      ['6000', 480000],
    ]);
    expect(placed?.unplaced).toBe(0);
    const bare = [account('1750', 'payroll_payable'), account('9999', 'suspense')];
    expect(payrollProposal(january, bare, null)?.unplaced).toBe(3);
  });

  it('puts a line it can’t place on the suspense account, and gives up without one', () => {
    const run = {
      runRef: 'R1',
      period: '2026-03',
      lines: [
        { description: 'Brutolonen', debit: 1000, credit: 0 },
        { description: 'Mystery', debit: 0, credit: 1000 },
      ],
    };
    const proposal = payrollProposal(run, template, null);
    expect(proposal?.unplaced).toBe(1);
    expect(short(proposal?.lines ?? [])).toEqual([
      ['1990', -1000],
      ['4000', 1000],
    ]);
    // What went to suspense waits for the owner to choose its account before the run can be booked.
    expect(proposal?.lines.map((l) => !!l.placeholder)).toEqual([true, false]);
    expect(
      payrollProposal(
        run,
        template.filter((a) => a.role !== 'suspense'),
        null,
      ),
    ).toBeNull();
  });
});
