import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parsePayrollCsv } from './payroll-csv';

const fixture = readFileSync(new URL('./fixtures/payroll.csv', import.meta.url));
const codes = (problems: { code: string; at: string | null }[]) => problems.map((p) => `${p.code} @ ${p.at}`);

describe('a payroll journal as CSV', () => {
  it('groups lines per run, each in its period and balanced', () => {
    const csv = parsePayrollCsv(fixture, 'EUR');
    expect(csv.runs.map((r) => [r.runRef, r.period, r.lines.length, r.totals.debit, r.balanced])).toEqual([
      ['LR2026/01', '2026-01', 4, 480000, true],
      ['LR2026/02', '2026-02', 2, 400000, true],
    ]);
    expect(csv.runs[0]?.lines[3]).toEqual({
      line: 5,
      accountCode: '1610',
      description: 'Netto lonen',
      debit: 0,
      credit: 350000,
      employeeRef: 'E001',
    });
    expect(csv.problems).toEqual([]);
  });

  it('reads English headers and notation', () => {
    const csv = parsePayrollCsv(
      'run reference,period,account,description,debit,credit\nR1,Jan 2026,4000,Gross wages,"1,000.00",\nR1,Jan 2026,1610,Net wages,,1000.00\n',
      'EUR',
    );
    expect(csv.runs).toMatchObject([
      { runRef: 'R1', period: '2026-01', totals: { debit: 100000, credit: 100000 } },
    ]);
  });

  it('keeps runs whose references differ only past what is stored as one run', () => {
    const long = 'R'.repeat(80);
    const csv = parsePayrollCsv(
      `run;periode;rekening;omschrijving;debet;credit\n${long}1;2026-01;4000;Lonen;100,00;\n${long}2;2026-01;1610;Netto;;100,00\n`,
      'EUR',
    );
    expect(csv.runs.map((r) => [r.runRef, r.lines.length, r.balanced])).toEqual([[long, 2, true]]);
  });

  it('says when a run doesn’t balance or spans two periods', () => {
    const csv = parsePayrollCsv(
      'run;periode;rekening;omschrijving;debet;credit\nR1;2026-01;4000;Lonen;100,00;\nR1;2026-01;1610;Netto;;90,00\nR1;2026-02;1610;Netto;;10,00\n',
      'EUR',
    );
    expect(codes(csv.problems)).toEqual(['wrong_format @ line 4', 'unbalanced @ line 2']);
    expect(csv.runs[0]?.balanced).toBe(false);
  });

  it('says which rows lack a field or can’t be read', () => {
    const csv = parsePayrollCsv(
      'run;periode;rekening;omschrijving;debet;credit\nR1;;4000;Lonen;100,00;\nR1;13-2026;4000;Lonen;100,00;\nR1;2026-01;4000;Lonen;honderd;\n',
      'EUR',
    );
    expect(codes(csv.problems)).toEqual([
      'missing_field @ line 2',
      'unreadable @ line 3',
      'unreadable @ line 4',
    ]);
  });
});
