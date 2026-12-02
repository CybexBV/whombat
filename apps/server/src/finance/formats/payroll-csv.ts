/**
 * A payroll journal as CSV, the summary a payroll provider exports per run: run reference; period; account code;
 * description; debit; credit; and an optional employee reference. Lines are grouped per run; each run must balance
 * and stay in one period. A file with a header may also name the employer (a company column: name, VAT id, KVK
 * number), which the import checks against the business.
 */

import type { ImportProblem, PeriodKey } from '@whombat/core';
import { parseMonthText, sumMinor } from '@whombat/core/finance';
import {
  amountTexts,
  COMPANY_COLUMNS,
  type CsvCompany,
  cell,
  csvAmounts,
  csvCompany,
  csvMoney,
  headerColumns,
  ProblemList,
  readCsv,
} from './csv-common';

export interface PayrollLine {
  line: number;
  accountCode: string;
  description: string;
  debit: number;
  credit: number;
  employeeRef: string | null;
}

export interface PayrollRunCsv {
  runRef: string;
  /** The line of the file the run starts on: no other run shares it, so it tells apart two runs whose references don't fit. */
  line: number;
  period: PeriodKey;
  lines: PayrollLine[];
  totals: { debit: number; credit: number };
  balanced: boolean;
}

export interface PayrollCsv {
  runs: PayrollRunCsv[];
  /** The employer the file's own columns name, when they name one. */
  company: CsvCompany | null;
  problems: ImportProblem[];
}

const COLUMNS = {
  run: [
    'run',
    'run reference',
    'run ref',
    'run id',
    'reference',
    'referentie',
    'verloning',
    'loonrun',
    'boekstuk',
  ],
  period: ['period', 'periode', 'month', 'maand'],
  account: ['account', 'account code', 'accountcode', 'rekening', 'grootboekrekening', 'grootboek', 'code'],
  description: ['description', 'omschrijving'],
  debit: ['debit', 'debet'],
  credit: ['credit'],
  employee: [
    'employee',
    'employee reference',
    'employee ref',
    'werknemer',
    'medewerker',
    'personeelsnummer',
    'personeelsnr',
  ],
  ...COMPANY_COLUMNS,
} as const;

/**
 * Read a payroll journal in the books' base currency (`currency`; a currency the file names must be that one). A run
 * that doesn't balance or spans two periods is a blocking problem.
 */
export function parsePayrollCsv(input: string | Uint8Array, currency: string): PayrollCsv {
  const problems = new ProblemList();
  const money = csvMoney(currency);
  const csv = readCsv(input, problems);
  if (!csv) return { runs: [], company: null, problems: problems.list };
  const mapped =
    headerColumns(csv.rows, COLUMNS, ['run', 'period', 'account', 'debit', 'credit'], money, problems) ??
    ((csv.rows[0]?.cells.length ?? 0) >= 6
      ? {
          columns: { run: 0, period: 1, account: 2, description: 3, debit: 4, credit: 5, employee: 6 },
          data: csv.rows,
        }
      : null);
  if (!mapped) {
    problems.add('wrong_format', null);
    return { runs: [], company: null, problems: problems.list };
  }
  const { columns, data } = mapped as {
    columns: Partial<Record<keyof typeof COLUMNS | 'currency', number>>;
    data: typeof csv.rows;
  };
  const company = csvCompany(data, columns, problems);
  const amounts = csvAmounts(amountTexts(data, [columns.debit, columns.credit]), money, problems);
  if (!amounts) return { runs: [], company, problems: problems.list };
  const runs = new Map<string, PayrollRunCsv>();
  for (const { line, cells } of data) {
    const at = `line ${line}`;
    const runRef = cell(cells, columns.run);
    const accountCode = cell(cells, columns.account);
    const periodText = cell(cells, columns.period);
    if (!runRef || !accountCode || !periodText) {
      problems.add('missing_field', at);
      continue;
    }
    const period = parseMonthText(periodText);
    const debit = amounts.read(cell(cells, columns.debit));
    const credit = amounts.read(cell(cells, columns.credit));
    if (
      debit === 'other_currency' ||
      credit === 'other_currency' ||
      !amounts.rowCurrencyFits(cell(cells, columns.currency))
    ) {
      problems.add('other_currency', at);
      continue;
    }
    if (!period || typeof debit === 'string' || typeof credit === 'string') {
      problems.add('unreadable', at);
      continue;
    }
    const net = (debit ?? 0) - (credit ?? 0);
    if (net === 0) continue;
    // A run is kept under the reference as stored, so two that differ only past it are one run here too.
    const ref = runRef.slice(0, 80);
    let run = runs.get(ref);
    if (!run) {
      run = {
        runRef: ref,
        line,
        period,
        lines: [],
        totals: { debit: 0, credit: 0 },
        balanced: true,
      };
      runs.set(ref, run);
    } else if (run.period !== period) {
      problems.add('wrong_format', at);
      continue;
    }
    run.lines.push({
      line,
      accountCode: accountCode.slice(0, 20),
      description: cell(cells, columns.description).slice(0, 200),
      debit: Math.max(net, 0),
      credit: Math.max(-net, 0),
      employeeRef: cell(cells, columns.employee).slice(0, 80) || null,
    });
  }
  const result: PayrollRunCsv[] = [];
  for (const run of runs.values()) {
    run.totals = {
      debit: sumMinor(run.lines.map((l) => l.debit)),
      credit: sumMinor(run.lines.map((l) => l.credit)),
    };
    run.balanced = run.totals.debit === run.totals.credit;
    if (!run.balanced) problems.add('unbalanced', `line ${run.line}`);
    result.push(run);
  }
  return { runs: result, company, problems: problems.list };
}
