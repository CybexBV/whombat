/**
 * What an import would do, read outside any transaction (docs/architecture/finance.md, Imports): counts, the period,
 * totals and the problems, in summary form, with what the preview read that running it needs unchanged (the bank
 * accounts a statement goes to, the opening a file is compared with). Nothing is written here;
 * `finance_store_import_preview` keeps the answer.
 */
import type { ImportKind, ImportPreview, ImportProblem } from '@whombat/core';
import { MoneyRangeError, periodRange, sumMinor } from '@whombat/core/finance';
import type { Db, Tx } from '../../db/client';
import { previewCamt, type StatementFiles } from '../bank/camt';
import { parsePayrollCsv } from '../formats/payroll-csv';
import { parseReferenceVatCsv } from '../formats/reference-vat-csv';
import { inClosedPeriod } from '../ledger/problems';
import type { AdministrationRow } from '../views';
import { payrollChanges } from './apply';
import { chartOf } from './chart';
import { uploadProblems } from './document';
import { balanceLines, itemFigures, itemLines, sortedBalances } from './opening';
import { openingDatesRevision } from './opening-dates';
import { payrollProposal } from './payroll';
import { changedRunProblem, oversizedRuns, runProblem, shownRuns } from './payroll-said';
import { openingRevision, postedBalances, postedItems } from './posted';
import {
  businessIdentity,
  factsKey,
  knownCounterparties,
  payrollCompanyProblems,
  readOpening,
  readXafReference,
} from './read';
import { referenceVatFileProblems, referenceVatPeriodProblems } from './reference-vat';
import { CHUNK_ROWS } from './sizes';
import { type ImportDepends, PROBLEMS_MAX, previewOf, shownProblems } from './work';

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
  /** The archived document: a file that names no business must have been uploaded for this one. */
  documentId: string;
  bytes: Uint8Array;
  period: string | null;
  /** The import an earlier preview of the same file made, if any: its own opening entries are what it replaces. */
  importId: string | null;
  /** Earlier bank statements' files, read again to know every line they hold. */
  files?: StatementFiles;
}

/** A preview, and what it read that running the import needs unchanged. */
export interface PreviewRead {
  preview: ImportPreview;
  depends: ImportDepends;
  /** Each warning running the import relies on having shown, with the full reference of the payroll run it is about. */
  said?: ReadonlyMap<ImportProblem, string>;
}

export async function previewImport(db: Db, request: PreviewRequest): Promise<PreviewRead> {
  try {
    const read = await previewOfKind(db, request);
    const upload = await uploadProblems(db, request.kind, request.documentId, request.admin.id);
    const preview =
      upload.length > 0
        ? { ...read.preview, problems: shownProblems([...upload, ...read.preview.problems]) }
        : read.preview;
    // Running it skips a changed payroll run only when the list shows that run's own warning: kept by the run's full
    // reference, never one the list had no room for.
    const depends = read.said
      ? { ...read.depends, payrollSaid: shownRuns(read.said, preview.problems) }
      : read.depends;
    return { preview, depends };
  } catch (error) {
    // Amounts whose sum passes what a cent count can hold exactly: the file is refused, not the request.
    if (error instanceof MoneyRangeError)
      return {
        preview: previewOf({ problems: [{ code: 'unreadable', at: 'amounts', blocking: true }] }),
        depends: {},
      };
    throw error;
  }
}

async function previewOfKind(db: Db, request: PreviewRequest): Promise<PreviewRead> {
  const { admin, kind, target, bytes } = request;
  const only = async (preview: Promise<ImportPreview>) => ({ preview: await preview, depends: {} });
  if (!kindFits(kind, target))
    return only(
      Promise.resolve(previewOf({ problems: [{ code: 'wrong_format', at: 'target', blocking: true }] })),
    );
  switch (kind) {
    case 'opening_csv':
      return previewOpening(db, admin, kind, bytes, request.importId);
    case 'xaf':
      return target === 'books'
        ? previewOpening(db, admin, kind, bytes, request.importId)
        : only(previewXafReference(db, admin, bytes));
    case 'camt053': {
      const read = await previewCamt(
        db,
        request.burrowId,
        admin.id,
        request.documentId,
        bytes,
        request.files,
      );
      // Its run cuts the statements in the order this preview read them in.
      return {
        preview: read.preview,
        depends: { bankAccounts: read.bankAccounts, statementOrder: 'times' },
      };
    }
    case 'payroll_csv':
      return previewPayroll(db, admin, bytes);
    case 'reference_vat_csv':
      return only(previewReferenceVat(db, admin, bytes, request.period));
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
  importId: string | null,
): Promise<PreviewRead> {
  const read = await readOpening(db, admin, kind, bytes);
  if (!('file' in read)) return { preview: previewOf({ problems: read.problems }), depends: {} };
  const { file, date, chart, toAdd } = read;
  // Read before what was posted: an opening that comes in between makes the import stale, never silently other.
  const opening = {
    date,
    revision: await openingRevision(db, admin.id, date, importId),
    dates: await openingDatesRevision(db, admin.id, importId),
  };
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
  const preview = previewOf({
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
  return { preview, depends: { opening } };
}

/** The accountant's balances an audit file gives: its rows and problems are the very ones running it keeps or refuses. */
async function previewXafReference(
  db: Db,
  admin: AdministrationRow,
  bytes: Uint8Array,
): Promise<ImportPreview> {
  const read = await readXafReference(db, admin, bytes);
  if (!('reference' in read)) return previewOf({ problems: read.problems });
  return previewOf({
    from: read.file.header.startDate,
    to: read.file.header.endDate,
    counts: { accounts: read.file.accounts.length, lines: read.reference.rows.length },
    totals: { debit: read.file.totals.debit, credit: read.file.totals.credit },
    problems: read.problems,
  });
}

async function previewPayroll(db: Db, admin: AdministrationRow, bytes: Uint8Array): Promise<PreviewRead> {
  const parsed = parsePayrollCsv(bytes, admin.baseCurrency);
  const problems: ImportProblem[] = [
    ...parsed.problems,
    ...oversizedRuns(parsed.runs),
    ...(await payrollCompanyProblems(db, admin, parsed)),
  ];
  if (parsed.runs.length === 0 && !problems.some((p) => p.blocking))
    problems.push({ code: 'missing_field', at: 'payroll runs', blocking: true });
  const chart = await chartOf(db, admin.id);
  // A run imported before is skipped; one whose period or lines changed since is said, not passed off as a repeat.
  const { known, changed } = await payrollChanges(db as Tx, admin.id, parsed.runs);
  const said = new Map<ImportProblem, string>();
  let lines = 0;
  for (const run of parsed.runs) {
    const proposal = payrollProposal(run, chart.accounts, null);
    if (!proposal) {
      problems.push({ code: 'missing_field', at: 'payroll accounts', blocking: true });
      continue;
    }
    if (changed.has(run.runRef)) said.set(changedRunProblem(run, false), run.runRef);
    if (known.has(run.runRef)) continue;
    lines += proposal.lines.length;
    if (proposal.unplaced > 0) problems.push(runProblem('unknown_account', run, false));
    if (proposal.entryDate < admin.startDate) problems.push(runProblem('before_start', run, false));
    // `inClosedPeriod` only selects, so it reads the same outside a transaction.
    else if (await inClosedPeriod(db as Tx, admin.id, proposal.entryDate))
      problems.push(runProblem('closed_period', run, false));
  }
  // Running it leaves each changed run as it was, so the list says every one of them, right after the blocking
  // problems and before the routine warnings. A file with more than the list holds is refused as too large: a smaller
  // file shows them all.
  if (problems.filter((p) => p.blocking).length + said.size > PROBLEMS_MAX)
    problems.unshift({ code: 'too_large', at: 'payroll runs changed', blocking: true });
  const periods = parsed.runs.map((r) => r.period).sort();
  return {
    preview: previewOf({
      from: periods[0] ? periodRange(periods[0]).from : null,
      to: periods.at(-1) ? periodRange(periods.at(-1) as string).to : null,
      counts: { payrollRuns: parsed.runs.length, lines },
      totals: {
        debit: sumMinor(parsed.runs.map((r) => r.totals.debit)),
        credit: sumMinor(parsed.runs.map((r) => r.totals.credit)),
      },
      problems,
      said: [...said.keys()],
    }),
    depends: {},
    // `previewImport` keeps the runs whose warning the whole list shows.
    said,
  };
}

async function previewReferenceVat(
  db: Db,
  admin: AdministrationRow,
  bytes: Uint8Array,
  period: string | null,
): Promise<ImportPreview> {
  const parsed = parseReferenceVatCsv(bytes);
  const problems: ImportProblem[] = [...referenceVatPeriodProblems(admin, period), ...parsed.problems];
  if (period) problems.push(...referenceVatFileProblems(parsed, period, await businessIdentity(db, admin)));
  const range = period ? periodRange(period) : null;
  return previewOf({
    from: range?.from ?? null,
    to: range?.to ?? null,
    counts: { lines: parsed.rows.length },
    problems,
  });
}
