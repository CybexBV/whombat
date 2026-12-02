import { readFileSync } from 'node:fs';
import { chartTemplate } from '@whombat/core/finance';
import { describe, expect, it } from 'vitest';
import { parsePayrollCsv } from '../formats/payroll-csv';
import { type PayrollAccount, payrollPart, payrollProposal, payrollRunHash } from './payroll';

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

  it('places a cost it can’t name on suspense, not on wages, each of the provider’s accounts apart', () => {
    expect(payrollPart('Mystery', true)).toBe('unknown');
    const run = {
      runRef: 'R2',
      period: '2026-03',
      lines: [
        { description: 'Brutolonen', debit: 1000, credit: 0 },
        { accountCode: '4321', description: 'Lease auto', debit: 300, credit: 0 },
        { accountCode: '4322', description: 'Opleiding', debit: 200, credit: 0 },
        { accountCode: '4322', description: 'Opleiding', debit: 100, credit: 0 },
        { description: 'Netto lonen', debit: 0, credit: 1600 },
      ],
    };
    const proposal = payrollProposal(run, template, null);
    expect(proposal?.unplaced).toBe(3);
    expect(proposal?.lines.map((l) => [l.accountCode, l.debit - l.credit, l.description])).toEqual([
      ['1750', -1600, 'Te betalen nettolonen'],
      ['1990', 300, '4321 · Vraagposten'],
      ['1990', 300, '4322 · Vraagposten'],
      ['4000', 1000, 'Lonen en salarissen'],
    ]);
  });

  it('takes the template’s code for a part only while that account is still the template’s', () => {
    // A chart made before the roles: only net wages to pay and suspense have one.
    const noRoles = template.map((a) =>
      a.role === 'suspense' || a.role === 'payroll_payable' ? a : { ...a, role: null },
    );
    const run = {
      runRef: 'R3',
      period: '2026-03',
      lines: [
        { description: 'Brutolonen', debit: 1000, credit: 0 },
        { description: 'Netto lonen', debit: 0, credit: 1000 },
      ],
    };
    expect(short(payrollProposal(run, noRoles, null)?.lines ?? [])).toEqual([
      ['1750', -1000],
      ['4000', 1000],
    ]);
    // The same code used for something else in this chart is not the wages account.
    const renamed = noRoles.map((a) => (a.code === '4000' ? { ...a, name: 'Huur bedrijfspand' } : a));
    const placed = payrollProposal(run, renamed, null);
    expect(short(placed?.lines ?? [])).toEqual([
      ['1750', -1000],
      ['1990', 1000],
    ]);
    expect(placed?.unplaced).toBe(1);
  });

  it('knows a run sent again by what it says, in any order, and a corrected one apart', () => {
    const [january] = parsePayrollCsv(fixture, 'EUR').runs;
    if (!january) throw new Error('fixture run missing');
    const same = { ...january, lines: [...january.lines].reverse() };
    expect(payrollRunHash(same)).toBe(payrollRunHash(january));
    const corrected = {
      ...january,
      lines: january.lines.map((l, i) => (i === 0 ? { ...l, debit: l.debit + 100 } : l)),
    };
    expect(payrollRunHash(corrected)).not.toBe(payrollRunHash(january));
    expect(payrollRunHash({ ...january, period: '2026-02' })).not.toBe(payrollRunHash(january));
  });
});
