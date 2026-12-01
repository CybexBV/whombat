/**
 * What an import would do, read outside any transaction (docs/architecture/finance.md, Imports): counts, the period,
 * totals and the problems, in summary form. Nothing is written here; `finance_store_import_preview` keeps the answer.
 */
import type { ImportKind, ImportPreview, ImportProblem } from '@whombat/core';
import { MoneyRangeError, periodRange, sumMinor } from '@whombat/core/finance';
import { and, eq, inArray } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financePayrollRuns } from '../../db/schema/index';
import { previewCamt } from '../bank/camt';
import { parsePayrollCsv } from '../formats/payroll-csv';
import { parseReferenceVatCsv } from '../formats/reference-vat-csv';
import { xafDateProblems, xafMonthEndBalances } from '../formats/xaf';
import { inClosedPeriod } from '../ledger/problems';
import type { AdministrationRow } from '../views';
import { chartOf } from './chart';
import { balanceLines, itemFigures, itemLines, sortedBalances } from './opening';
import { payrollProposal } from './payroll';
import { postedBalances, postedItems } from './posted';
import { factsKey, knownCounterparties, readOpening, readXaf, xafCompanyProblems } from './read';
import { CHUNK_ROWS, PAYROLL_PROVIDER } from './sizes';
import { previewOf } from './work';

/** Which kinds go where: an audit file either way, a VAT return only as the accountant's figures, the rest into the books. */
export function kindFits(kind: ImportKind, target: 'books' | 'reference'): boolean {
  if (kind === 'xaf') return true;
  if (kind === 'reference_vat_csv') return target === 'reference';
  return target === 'books';
}

export interface PreviewRequest {
  burrowId: string;
  admin: AdministrationRow;
  kind: ImportKind;
  target: 'books' | 'reference';
  bytes: Uint8Array;
  period: string | null;
}

export async function previewImport(db: Db, request: PreviewRequest): Promise<ImportPreview> {
  try {
    return await previewOfKind(db, request);
  } catch (error) {
    // Amounts whose sum passes what a cent count can hold exactly: the file is refused, not the request.
    if (error instanceof MoneyRangeError)
      return previewOf({ problems: [{ code: 'unreadable', at: 'amounts', blocking: true }] });
    throw error;
  }
}

async function previewOfKind(db: Db, request: PreviewRequest): Promise<ImportPreview> {
  const { admin, kind, target, bytes } = request;
  if (!kindFits(kind, target))
    return previewOf({ problems: [{ code: 'wrong_format', at: 'target', blocking: true }] });
  switch (kind) {
    case 'opening_csv':
      return previewOpening(db, admin, kind, bytes);
    case 'xaf':
      return target === 'books'
        ? previewOpening(db, admin, kind, bytes)
        : previewXafReference(db, admin, bytes);
    case 'camt053':
      return previewCamt(db, request.burrowId, admin.id, bytes);
    case 'payroll_csv':
      return previewPayroll(db, admin, bytes);
    case 'reference_vat_csv':
      return previewReferenceVat(bytes, request.period);
  }
}

/** How many entries an opening balance's chunks post when anything differs. */
function openingEntries(balanceKeys: number, itemKeys: number, size: number): number {
  if (balanceKeys + itemKeys <= size) return 1;
  return Math.ceil(balanceKeys / size) + Math.ceil(itemKeys / size);
}

async function previewOpening(
  db: Db,
  admin: AdministrationRow,
  kind: ImportKind,
  bytes: Uint8Array,
): Promise<ImportPreview> {
  const read = await readOpening(db, admin, kind, bytes);
  if (!('file' in read)) return previewOf({ problems: read.problems });
  const { file, date, chart, toAdd } = read;
  const problems: ImportProblem[] = [...read.problems];
  let lines = 0;
  let balanceKeys = 0;
  if (file.balances && chart.opening) {
    const balances = sortedBalances(file.balances, chart.opening.code);
    balanceKeys = balances.length;
    const posted = await postedBalances(db, admin.id, date, chart.opening.id, { lo: null, hi: null });
    lines += balanceLines(balances, posted, chart.opening.code, null).length;
  }
  let itemKeys = 0;
  if (file.items) {
    const known = await knownCounterparties(
      db,
      admin.burrowId,
      file.items.map((i) => i.counterparty),
    );
    const items = itemFigures(
      file.items,
      { receivables: chart.receivables?.code ?? null, payables: chart.payables?.code ?? null },
      (f) => known.get(factsKey(f)) ?? null,
    );
    problems.push(...items.problems);
    const posted = await postedItems(db, admin.id, date, { lo: null, hi: null });
    const changed = itemLines(items.figures, posted, null);
    // An item of a counterparty Whombat doesn't know yet is new: a line of its own, and its account's line back.
    lines += changed.length + items.unresolved + (items.unresolved > 0 && changed.length === 0 ? 1 : 0);
    itemKeys = items.figures.length + items.unresolved;
  }
  return previewOf({
    from: date,
    to: date,
    counts: {
      accounts: file.chart?.length ?? file.balances?.length ?? 0,
      accountsNew: toAdd.length,
      entries: lines === 0 ? 0 : openingEntries(balanceKeys, itemKeys, CHUNK_ROWS.opening),
      lines,
      openItems: file.items?.length ?? 0,
    },
    totals: file.totals,
    problems,
  });
}

async function previewXafReference(
  db: Db,
  admin: AdministrationRow,
  bytes: Uint8Array,
): Promise<ImportPreview> {
  const read = readXaf(bytes);
  if (!read.file) return previewOf({ problems: read.problems });
  const company = await xafCompanyProblems(db, admin, read.file);
  const months = xafMonthEndBalances(read.file);
  return previewOf({
    from: read.file.header.startDate,
    to: read.file.header.endDate,
    counts: {
      accounts: read.file.accounts.length,
      lines: months.reduce((n, m) => n + Object.keys(m.balances).length, 0),
    },
    totals: { debit: read.file.totals.debit, credit: read.file.totals.credit },
    problems: [
      ...company,
      ...read.file.problems,
      ...xafDateProblems(read.file),
      ...(months.length === 0
        ? [{ code: 'missing_field' as const, at: 'header dates', blocking: true }]
        : []),
    ],
  });
}

async function previewPayroll(db: Db, admin: AdministrationRow, bytes: Uint8Array): Promise<ImportPreview> {
  const parsed = parsePayrollCsv(bytes, admin.baseCurrency);
  const problems: ImportProblem[] = [...parsed.problems];
  if (parsed.runs.length === 0 && !problems.some((p) => p.blocking))
    problems.push({ code: 'missing_field', at: 'payroll runs', blocking: true });
  const chart = await chartOf(db, admin.id);
  const refs = parsed.runs.map((r) => r.runRef);
  const known =
    refs.length === 0
      ? []
      : await db
          .select({ runRef: financePayrollRuns.runRef })
          .from(financePayrollRuns)
          .where(
            and(
              eq(financePayrollRuns.adminId, admin.id),
              eq(financePayrollRuns.provider, PAYROLL_PROVIDER),
              inArray(financePayrollRuns.runRef, refs),
            ),
          );
  const there = new Set(known.map((k) => k.runRef));
  let lines = 0;
  for (const run of parsed.runs) {
    const at = `run ${run.runRef}`.slice(0, 80);
    const proposal = payrollProposal(run, chart.accounts, null);
    if (!proposal) {
      problems.push({ code: 'missing_field', at: 'payroll accounts', blocking: true });
      continue;
    }
    if (there.has(run.runRef)) continue;
    lines += proposal.lines.length;
    if (proposal.unplaced > 0) problems.push({ code: 'unknown_account', at, blocking: false });
    if (proposal.entryDate < admin.startDate) problems.push({ code: 'before_start', at, blocking: false });
    // `inClosedPeriod` only selects, so it reads the same outside a transaction.
    else if (await inClosedPeriod(db as Tx, admin.id, proposal.entryDate))
      problems.push({ code: 'closed_period', at, blocking: false });
  }
  const periods = parsed.runs.map((r) => r.period).sort();
  return previewOf({
    from: periods[0] ? periodRange(periods[0]).from : null,
    to: periods.at(-1) ? periodRange(periods.at(-1) as string).to : null,
    counts: { payrollRuns: parsed.runs.length, lines },
    totals: {
      debit: sumMinor(parsed.runs.map((r) => r.totals.debit)),
      credit: sumMinor(parsed.runs.map((r) => r.totals.credit)),
    },
    problems,
  });
}

function previewReferenceVat(bytes: Uint8Array, period: string | null): ImportPreview {
  const parsed = parseReferenceVatCsv(bytes);
  const problems: ImportProblem[] = [...parsed.problems];
  if (!period) problems.push({ code: 'missing_field', at: 'period', blocking: true });
  const range = period ? periodRange(period) : null;
  return previewOf({
    from: range?.from ?? null,
    to: range?.to ?? null,
    counts: { lines: parsed.rows.length },
    problems,
  });
}
