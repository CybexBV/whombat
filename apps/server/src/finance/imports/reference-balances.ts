/**
 * The accountant's month-end balances an audit file gives (docs/architecture/finance.md, Imports): every account the
 * file has a balance on, under the code the file gives it, and what keeps the file from replacing the accountant's
 * figures. The preview says these and running the import refuses on them, from this one reading, so the rows the
 * preview counts are the rows that are kept.
 *
 * A reference balance is only ever compared by its exact code, so it keeps codes Whombat's own chart can't take
 * (`70/01`, `8000 A`): leaving one out would show the accountant's books without it. Only a code the comparison can't
 * name an account by is refused, before anything is replaced. Pure.
 */
import type { FinanceDate, ImportProblem } from '@whombat/core';
import { type XafFile, xafDateProblems, xafMonthEndBalances } from '../formats/xaf';

/** The longest account code the accountant's figures keep: the most a comparison row and a difference name one by. */
export const REFERENCE_CODE_MAX = 40;

/** Whether the accountant's figures can keep an account under this code as it is: not too long, nothing unprintable. */
export function referenceCodeFits(code: string): boolean {
  return code.length > 0 && code.length <= REFERENCE_CODE_MAX && !/\p{Cc}/u.test(code);
}

/** One account's balance at a month end (debit positive), as the accountant's figures keep it. */
export interface ReferenceBalanceRow {
  periodEnd: FinanceDate;
  accountCode: string;
  accountName: string | null;
  rgsCode: string | null;
  balance: number;
}

export interface ReferenceBalances {
  /** The year the file covers, which its import replaces whole; null when the file doesn't give it. */
  span: { from: FinanceDate; to: FinanceDate } | null;
  /** Every account's balance at every month end of the year, by month and then code. */
  rows: ReferenceBalanceRow[];
  /** The file's own problems and why its balances can't be kept as they are. */
  problems: ImportProblem[];
}

const byCode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function referenceBalances(file: XafFile): ReferenceBalances {
  const problems: ImportProblem[] = [...file.problems, ...xafDateProblems(file)];
  const { startDate, endDate } = file.header;
  // The import replaces the year the header gives: without both of its days there is nothing to replace.
  const months = startDate && endDate ? xafMonthEndBalances(file) : [];
  if (months.length === 0) problems.push({ code: 'missing_field', at: 'header dates', blocking: true });
  const codes = new Set(months.flatMap((m) => Object.keys(m.balances)));
  for (const code of [...codes].filter((c) => !referenceCodeFits(c)).sort(byCode))
    problems.push({ code: 'unreadable', at: `account ${code}`.slice(0, 80), blocking: true });
  const accounts = new Map(file.accounts.map((a) => [a.code, a]));
  const rows = months.flatMap(({ periodEnd, balances }) =>
    Object.entries(balances)
      .sort(([a], [b]) => byCode(a, b))
      .map(([accountCode, balance]) => ({
        periodEnd,
        accountCode,
        accountName: accounts.get(accountCode)?.name ?? null,
        rgsCode: accounts.get(accountCode)?.leadCode ?? null,
        balance,
      })),
  );
  const span = startDate && endDate && months.length > 0 ? { from: startDate, to: endDate } : null;
  return { span, rows, problems };
}
