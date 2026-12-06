/**
 * Finance's reports as CSV (`finance.exportsCsv`, docs/architecture/finance.md): profit and loss, the journal, one
 * account's ledger, the trial balance, open items, the VAT return and the comparison with the accountant's figures. A file is a record
 * for the accountant or a spreadsheet: English column names whatever the owner's language, amounts as plain decimals
 * with a point (`-1234.50`), dates as `YYYY-MM-DD`, and spreadsheet formulas neutralised (`toCsv`). Reads only: the
 * comparison shows the differences as last kept, or one line saying it waits for the accountant's figures to finish
 * coming in.
 *
 * A file is whole or refused: everything in it is read in one snapshot (a booking that lands meanwhile is in all of it
 * or in none), a ledger is read page after page to its end, the VAT return holds every line it waits on, and a file
 * with more lines than one file holds is refused (`too_large`) rather than cut off.
 */
import {
  type AccountantReportItem,
  type FinanceAccountantReport,
  type FinanceComparison,
  type OpenItem,
  type PeriodKey,
  type TrialBalance,
  toCsv,
  type VatFiling,
  type VatPeriodScheme,
  type VatReport,
} from '@whombat/core';
import {
  currencyExponent,
  formatFiscalYearLabel,
  isDossierItemRef,
  minorToDecimal,
  periodKind,
  periodRange,
  profitAndLoss,
  rangeIncludesKor,
  vatSchemeForRange,
} from '@whombat/core/finance';
import { and, asc, eq, gte, lte } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeAccounts, financeEntries, financeLines } from '../../db/schema/index';
import { badRequest, notFound } from '../../lib/errors';
import { openItems } from '../booking/facts';
import { vatGuessCount } from '../booking/suspense-clearing';
import { financeError } from '../module';
import { vatAccountantCsvRow } from '../vat-filing/csv';
import { loadAdminVatSchemes } from '../vat-schemes';
import { type AdministrationRow, readsFinanceYearEnd } from '../views';
import { accountantReport } from './accountant';
import { generalLedger, inSnapshot, type LedgerPage, trialBalance } from './balances';
import { compareFigures, comparisonView, storedDifferences } from './comparison';
import { formatIcpCsv, readIcpReport } from './icp';
import { formatEuKorCsv, readVatThresholdsReport } from './thresholds';
import { vatReturnWhole } from './vat';
import { yearEndCsvRows } from './year-end';

/** Said wherever KOR applies, in words that need no screen an older app may lack. */
const KOR_NOTE =
  'KOR ends with the sale that takes this year’s turnover, as the tax office counts it, past €20,000. That sale and every later one need VAT.';

export type FinanceCsvReport =
  | 'profit_loss'
  | 'journal'
  | 'ledger'
  | 'trial_balance'
  | 'open_items'
  | 'vat'
  | 'comparison'
  | 'accountant'
  | 'icp'
  | 'eu_kor';

export interface CsvQuery {
  report: FinanceCsvReport;
  from?: string;
  to?: string;
  period?: PeriodKey;
  accountCode?: string;
}

export type CsvCell = string | number | null;
type Cell = CsvCell;

export interface JournalCsvLineInput {
  number: number;
  date: string;
  kind: string;
  entry: string;
  lineNo: number;
  code: string;
  account: string;
  description: string;
  debit: number;
  credit: number;
  vatCode: string | null;
  vatRate: string | null;
  vatBase: number | null;
  itemRef: string | null;
  documentId: string | null;
  bankLineId: string | null;
  entryId: string;
  reverses: string | null;
}

export const JOURNAL_CSV_HEADER: readonly CsvCell[] = [
  'entry',
  'date',
  'kind',
  'entry description',
  'line',
  'account',
  'account name',
  'description',
  'debit',
  'credit',
  'vat code',
  'vat rate',
  'vat base',
  'open item',
  'document id',
  'bank line id',
  'entry id',
  'reverses entry id',
];

export function journalCsvRow(l: JournalCsvLineInput, exp: number): CsvCell[] {
  const money = (n: number | null) => (n === null ? null : minorToDecimal(n, exp));
  return [
    l.number,
    l.date,
    l.kind,
    l.entry,
    l.lineNo,
    l.code,
    l.account,
    l.description,
    money(l.debit),
    money(l.credit),
    l.vatCode,
    l.vatRate,
    money(l.vatBase),
    l.itemRef,
    l.documentId,
    l.bankLineId,
    l.entryId,
    l.reverses,
  ];
}

export function formatProfitLossCsv(tb: TrialBalance, exp: number): string {
  const money = (n: number | null) => (n === null ? null : minorToDecimal(n, exp));
  const pl = profitAndLoss(tb);
  return toCsv([
    ['account', 'name', 'type', 'amount'],
    ...[...pl.revenue, ...pl.expenses].map((r) => [r.code, r.name, r.type, money(r.amount)]),
    ['total revenue', null, 'revenue', money(pl.totalRevenue)],
    ['total expenses', null, 'expense', money(pl.totalExpenses)],
    ['result', null, null, money(pl.result)],
  ]);
}

export function formatTrialBalanceCsv(tb: TrialBalance, exp: number): string {
  const money = (n: number | null) => (n === null ? null : minorToDecimal(n, exp));
  return toCsv([
    ['account', 'name', 'type', 'rgs code', 'opening', 'debit', 'credit', 'closing'],
    ...tb.rows.map((r) => [
      r.code,
      r.name,
      r.type,
      r.rgsCode,
      money(r.opening),
      money(r.debit),
      money(r.credit),
      money(r.closing),
    ]),
    ['total', null, null, null, null, money(tb.totals.debit), money(tb.totals.credit), null],
  ]);
}

export function formatOpenItemsCsv(items: readonly OpenItem[], exp: number): string {
  const money = (n: number | null) => (n === null ? null : minorToDecimal(n, exp));
  const ordered = [
    ...items.filter((i) => i.documentKind !== 'receipt'),
    ...items.filter((i) => i.documentKind === 'receipt'),
  ];
  return toCsv([
    [
      'section',
      'side',
      'document kind',
      'counterparty',
      'invoice number',
      'document',
      'date',
      'original',
      'open',
      'open item',
      'dossier id',
    ],
    ...ordered.map((i) => {
      const docDate = i.documentDate ?? i.entryDate;
      const kindLabel = i.documentKind ? (CSV_DOCUMENT_KIND[i.documentKind] ?? 'Document') : null;
      const document = i.invoiceNumber ?? [kindLabel, docDate].filter(Boolean).join(' · ');
      const section =
        i.documentKind === 'receipt'
          ? 'receipts without a payment yet'
          : i.side === 'receivable'
            ? 'owed to you'
            : 'you owe';
      return [
        section,
        i.side,
        i.documentKind,
        i.counterpartyName,
        i.invoiceNumber,
        document,
        docDate,
        money(i.original),
        money(i.open),
        isDossierItemRef(i.itemRef) ? null : i.itemRef,
        i.dossierId,
      ];
    }),
  ]);
}

/** The dated VAT scheme over a return's period, as `vatSchemeForRange` and `rangeIncludesKor` read it. */
export type VatCsvScheme = { periodScheme: VatPeriodScheme | null; includesKor: boolean };

/** The line the VAT and accountant files carry for bookings whose VAT is a guess, as the screens say it. */
export function vatGuessesNote(count: number): string {
  return `${count} ${count === 1 ? 'booking has' : 'bookings have'} VAT that is a guess: please check ${count === 1 ? 'it' : 'them'}.`;
}

export function formatVatCsv(
  vat: Pick<VatReport, 'rubrics'>,
  review: readonly { reason: string; lineId: string }[],
  filing: VatFiling | null,
  cashScheme: boolean | null,
  exp: number,
  scheme?: VatCsvScheme,
  /** Bookings in the period whose VAT is a guess for the accountant to check (`vatGuessCount`). */
  vatGuesses = 0,
): string {
  const money = (n: number | null) => (n === null ? null : minorToDecimal(n, exp));
  const periodScheme = scheme?.periodScheme;
  const deducts = (vat.rubrics.find((r) => r.rubric === '5b')?.vat ?? 0) !== 0;
  const filingNote = vatFilingReportNote(filing, cashScheme, periodScheme, scheme?.includesKor, deducts);
  const label =
    periodScheme === 'kor' || periodScheme === 'exempt' || periodScheme === 'changed'
      ? periodScheme
      : (filing ?? null);
  const filingRow: Cell[][] = filingNote ? [['vat filing', label, null, null, null, null, filingNote]] : [];
  const guessRow: Cell[][] =
    vatGuesses > 0 ? [['vat guesses', null, null, null, null, vatGuesses, vatGuessesNote(vatGuesses)]] : [];
  return toCsv([
    ['rubric', 'base', 'vat', 'base whole euros', 'vat whole euros', 'lines', 'coverage'],
    ...filingRow,
    ...guessRow,
    ...vat.rubrics.map((r) => [
      r.rubric,
      money(r.base),
      money(r.vat),
      r.baseWhole,
      r.vatWhole,
      r.lineCount,
      r.coverage ?? null,
    ]),
    ...review.map((r) => ['to review', null, null, null, null, null, `${r.reason} ${r.lineId}`]),
  ]);
}

export function formatComparisonCsv(view: FinanceComparison, exp: number): string {
  const money = (n: number | null) => (n === null ? null : minorToDecimal(n, exp));
  // While the accountant's figures are half imported the file says so, rather than compare with half of them.
  const waiting = view.waiting
    ? [['import', view.waiting.importId, null, null, null, null, `import_${view.waiting.status}`]]
    : [];
  return toCsv([
    ['scope', 'key', 'name', 'whombat', 'accountant', 'difference', 'status'],
    ...waiting,
    ...view.rows.map((r) => [
      r.scope,
      r.key,
      r.name,
      money(r.ours),
      money(r.theirs),
      money(r.difference),
      r.status,
    ]),
  ]);
}

export function formatAccountantCsv(
  rep: FinanceAccountantReport,
  exp: number,
  /** Rows that follow the report's own: the year-end checklists, for an app that shows them. */
  yearEnd: readonly Cell[][] = [],
): string {
  const money = (n: number | null) => (n === null ? null : minorToDecimal(n, exp));
  const header: Cell[] = [
    'section',
    'date',
    'entry',
    'account',
    'period',
    'debit',
    'credit',
    'amount',
    'reference',
    'description',
    'note',
  ];
  const noteRows: Cell[][] = [];
  if (rep.suspenseZeroHint) {
    noteRows.push([
      'note',
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      'Suspense is zero: check that these lines are cleared.',
    ]);
  }
  if (rep.suspensePairedByAmount) {
    noteRows.push([
      'note',
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      'Cleared suspense lines are paired by amount.',
    ]);
  }
  if (rep.korTurnoverNote) {
    noteRows.push(['note', null, null, null, null, null, null, null, null, null, KOR_NOTE]);
  }
  if ((rep.vatGuesses ?? 0) > 0) {
    noteRows.push([
      'note',
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      vatGuessesNote(rep.vatGuesses ?? 0),
    ]);
  }
  return toCsv([
    header,
    ...noteRows,
    ...rep.items.flatMap((item) =>
      item.kind === 'cost_answer' ? costAnswerCsvRows(item, money) : [accountantItemCsvRow(item, money)],
    ),
    ...yearEnd,
  ]);
}

/** How a file is read: the lines of a ledger page, and the most lines a journal or ledger file holds. */
export interface CsvLimits {
  pageRows: number;
  maxRows: number;
}

/** English document names for numberless open-item rows in the open-items CSV. */
const CSV_DOCUMENT_KIND: Record<string, string> = {
  purchase_invoice: 'Purchase invoice',
  sales_invoice: 'Sales invoice',
  purchase_credit_note: 'Purchase credit note',
  sales_credit_note: 'Sales credit note',
  receipt: 'Receipt',
  other: 'Document',
};

/** A ledger is read in pages of this many lines; a file holds at most this many (some tens of megabytes). */
const LIMITS: CsvLimits = { pageRows: 10_000, maxRows: 250_000 };

function tooManyLines(): never {
  throw financeError('too_large', 'This has more lines than one file holds. Export a shorter span.');
}

/** Plain-English VAT filing note shared by the VAT CSV export and the assistant's `finance_report` (`vat`) read. */
export function vatFilingReportNote(
  vatFiling: VatFiling | null | undefined,
  vatCashScheme: boolean | null | undefined,
  periodScheme?: VatPeriodScheme | null,
  includesKor?: boolean,
  /** Whether the period's bookings deduct input VAT (5b isn't 0). */
  deductsVat?: boolean,
): string | null {
  const parts: string[] = [];
  const effectiveScheme =
    periodScheme !== undefined
      ? periodScheme
      : vatFiling === 'kor' || vatFiling === 'exempt'
        ? vatFiling
        : null;
  if (effectiveScheme === 'kor' || effectiveScheme === 'exempt') {
    // Bookings that deduct input VAT all the same (made before the dates were corrected) are said, not denied.
    parts.push(
      deductsVat
        ? 'Purchases in this period are drafted gross with no input VAT, but some bookings deduct VAT although the business didn’t file returns then: check them with your accountant.'
        : 'Purchases in this period are booked gross with no input VAT.',
      'Reverse-charged services from abroad and domestic reverse charge still need an incidental VAT return (EU goods only above €10,000 a year unless opted in, or always for new means of transport and excise goods). Sales with VAT are flagged for your look.',
    );
    // Any KOR day in the period brings the turnover limit, also in a quarter that goes on wholly exempt.
    if (effectiveScheme === 'kor' || includesKor) {
      parts.push(KOR_NOTE);
    }
  } else if (effectiveScheme === 'changed') {
    parts.push(
      'This period crosses a VAT scheme change: check the split between standard returns and KOR or exempt days with your accountant.',
    );
    if (includesKor) {
      parts.push(KOR_NOTE);
    }
  } else if (vatFiling === 'unity') {
    parts.push('The fiscal unity files VAT for this business.');
  } else if (vatFiling === 'mixed') {
    parts.push(
      'Part of this business’s sales are exempt: input VAT is shown in full and your accountant applies the split.',
    );
  }
  if (vatCashScheme && effectiveScheme !== 'kor' && effectiveScheme !== 'exempt') {
    parts.push('VAT is counted by invoice date, not payment date (cash scheme).');
  }
  return parts.length > 0 ? parts.join(' ') : null;
}

export async function financeCsv(
  db: Db,
  administration: AdministrationRow,
  query: CsvQuery,
  today: string,
  limits: CsvLimits = LIMITS,
  /** The asking app's session minor: an app from before a part of the file (the year-end checklist) gets it without. */
  protocolMinor?: number,
): Promise<{ csv: string; fileName: string }> {
  return inSnapshot(db, (tx) => csvOf(tx, administration, query, today, limits, protocolMinor));
}

/** Every line of one account's ledger in the span, page after page, or refused past `maxRows`. */
async function wholeLedger(
  db: Db | Tx,
  administration: AdministrationRow,
  account: typeof financeAccounts.$inferSelect,
  span: { from: string; to: string },
  limits: CsvLimits,
): Promise<Pick<LedgerPage, 'opening' | 'rows'>> {
  const noDossiers = async () => new Map<string, string>();
  let page = await generalLedger(
    db,
    administration,
    account,
    { ...span, limit: limits.pageRows },
    noDossiers,
  );
  const opening = page.opening;
  const rows = [...page.rows];
  while (page.nextCursor) {
    if (rows.length >= limits.maxRows) tooManyLines();
    page = await generalLedger(
      db,
      administration,
      account,
      {
        ...span,
        cursor: page.nextCursor,
        limit: Math.min(limits.pageRows, limits.maxRows - rows.length + 1),
      },
      noDossiers,
    );
    rows.push(...page.rows);
  }
  if (rows.length > limits.maxRows) tooManyLines();
  return { opening, rows };
}

async function csvOf(
  db: Db | Tx,
  administration: AdministrationRow,
  query: CsvQuery,
  today: string,
  limits: CsvLimits,
  protocolMinor: number | undefined,
): Promise<{ csv: string; fileName: string }> {
  const exp = currencyExponent(administration.baseCurrency);
  const money = (n: number | null) => (n === null ? null : minorToDecimal(n, exp));
  const from = query.from ?? administration.startDate;
  const to = query.to ?? today;
  const span = `${from}_${to}`;
  const needPeriod = (): PeriodKey => {
    if (!query.period) throw badRequest('Say which period.');
    return query.period;
  };
  let rows: Cell[][];
  let name: string;

  switch (query.report) {
    case 'profit_loss': {
      // The trial balance's days and figures, so the two files always agree.
      return {
        csv: formatProfitLossCsv(await trialBalance(db, administration, from, to), exp),
        fileName: `finance-profit-loss-${span}.csv`,
      };
    }
    case 'journal': {
      const lines = await db
        .select({
          number: financeEntries.number,
          date: financeEntries.entryDate,
          kind: financeEntries.kind,
          entry: financeEntries.description,
          lineNo: financeLines.lineNo,
          code: financeAccounts.code,
          account: financeAccounts.name,
          description: financeLines.description,
          debit: financeLines.debit,
          credit: financeLines.credit,
          vatCode: financeLines.vatCode,
          vatRate: financeLines.vatRate,
          vatBase: financeLines.vatBase,
          itemRef: financeLines.itemRef,
          documentId: financeLines.documentId,
          bankLineId: financeLines.bankLineId,
          entryId: financeEntries.id,
          reverses: financeEntries.reversesEntryId,
        })
        .from(financeLines)
        .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
        .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
        .where(
          and(
            eq(financeLines.adminId, administration.id),
            gte(financeEntries.entryDate, from),
            lte(financeEntries.entryDate, to),
          ),
        )
        .orderBy(asc(financeEntries.number), asc(financeLines.lineNo))
        .limit(limits.maxRows + 1);
      if (lines.length > limits.maxRows) tooManyLines();
      rows = [[...JOURNAL_CSV_HEADER], ...lines.map((l) => journalCsvRow(l, exp))];
      name = `journal-${span}`;
      break;
    }
    case 'ledger': {
      if (!query.accountCode) throw badRequest('Say which account.');
      const [account] = await db
        .select()
        .from(financeAccounts)
        .where(
          and(eq(financeAccounts.adminId, administration.id), eq(financeAccounts.code, query.accountCode)),
        );
      if (!account) throw notFound('Account');
      const page = await wholeLedger(db, administration, account, { from, to }, limits);
      rows = [
        ['date', 'entry', 'description', 'debit', 'credit', 'balance', 'document id', 'bank line id'],
        [from, null, 'opening balance', null, null, money(page.opening), null, null],
        ...page.rows.map((r) => [
          r.entryDate,
          r.entryNumber,
          r.description,
          money(r.debit),
          money(r.credit),
          money(r.balance),
          r.documentId,
          r.bankLineId,
        ]),
      ];
      name = `ledger-${account.code}-${span}`;
      break;
    }
    case 'trial_balance': {
      return {
        csv: formatTrialBalanceCsv(await trialBalance(db, administration, from, to), exp),
        fileName: `finance-trial-balance-${span}.csv`,
      };
    }
    case 'open_items': {
      return {
        csv: formatOpenItemsCsv(await openItems(db, [administration.id], { at: to }), exp),
        fileName: `finance-open-items-${to}.csv`,
      };
    }
    case 'vat': {
      const period = needPeriod();
      // Every line the return waits on, not the first page the screen shows: a file that left some out would read as
      // a return with fewer to decide.
      const [{ report: vat, review }, schemes] = await Promise.all([
        vatReturnWhole(db, administration, period),
        loadAdminVatSchemes(db, administration),
      ]);
      // The bookings whose VAT is a guess, counted as the VAT return on screen counts them.
      const guesses = await vatGuessCount(db, administration.id, vat.from, vat.to);
      if (review.length > limits.maxRows) tooManyLines();
      const filing = (administration.vatFiling as VatFiling | null) ?? null;
      const scheme: VatCsvScheme = {
        periodScheme: vatSchemeForRange(schemes, vat.from, vat.to, filing, administration.startDate),
        includesKor: rangeIncludesKor(schemes, vat.from, vat.to, filing, administration.startDate),
      };
      return {
        csv: formatVatCsv(vat, review, filing, administration.vatCashScheme, exp, scheme, guesses),
        fileName: `finance-vat-${period}.csv`,
      };
    }
    case 'comparison': {
      const period = needPeriod();
      const view = comparisonView(
        administration.id,
        period,
        await compareFigures(db, administration, period),
        await storedDifferences(db, administration.id, period),
      );
      return {
        csv: formatComparisonCsv(view, exp),
        fileName: `finance-comparison-${period}.csv`,
      };
    }
    case 'accountant': {
      const range = query.period ? periodRange(query.period) : { from, to };
      const rep = await accountantReport(
        db,
        administration.burrowId,
        administration,
        range.from,
        range.to,
        today,
      );
      // The year-end checklists the report shows follow the list, for an app that shows them: an older one's screen
      // has no checklist, so neither has its file.
      const yearEnd = readsFinanceYearEnd(protocolMinor)
        ? await yearEndCsvRows(db, administration, range.from, range.to, today, money)
        : [];
      return {
        csv: formatAccountantCsv(rep, exp, yearEnd),
        fileName: `finance-for-your-accountant-${range.from}_${range.to}.csv`,
      };
    }
    case 'icp': {
      const period = needPeriod();
      const rep = await readIcpReport(db, administration, period);
      return {
        csv: formatIcpCsv(rep, exp),
        fileName: `finance-icp-${period}.csv`,
      };
    }
    case 'eu_kor': {
      const period = needPeriod();
      if (periodKind(period) !== 'quarter') {
        throw badRequest('The EU-KOR turnover report covers one quarter (for example 2026-Q1).');
      }
      const rep = await readVatThresholdsReport(db, administration, { quarter: period, today });
      return {
        csv: formatEuKorCsv(rep, exp),
        fileName: `finance-eu-kor-${period}.csv`,
      };
    }
  }
  return { csv: toCsv(rows), fileName: `finance-${name}.csv` };
}

/** What a cost booked without a document is called in the file, and what the accountant should know of it. */
const COST_ANSWER_CSV: Record<
  Extract<AccountantReportItem, { kind: 'cost_answer' }>['answer'],
  { section: string; words: string }
> = {
  receipt_lost: { section: 'cost without receipt (lost)', words: 'Booked as a cost: the receipt is lost.' },
  no_receipt_kind: {
    section: 'cost without receipt (none given)',
    words: 'Booked as a cost: this kind of payment comes without a receipt.',
  },
  supplier_refund: {
    section: 'refund from a supplier',
    words: 'Booked back on a cost without VAT: check the VAT on its credit note.',
  },
};

/** A cost without a receipt, or a supplier's refund booked back on one: a row for each line of its posting but the bank's. */
function costAnswerCsvRows(
  item: Extract<AccountantReportItem, { kind: 'cost_answer' }>,
  money: (n: number | null) => string | null,
): Cell[][] {
  const { section, words: said } = COST_ANSWER_CSV[item.answer];
  const words = `${said}${item.edited ? ' Changed by hand.' : ''}`;
  return item.lines.map((line) => [
    section,
    item.entryDate,
    item.entryNumber,
    `${line.accountCode} ${line.accountName}`,
    null,
    money(line.debit),
    money(line.credit),
    null,
    null,
    item.counterpartyName ?? item.description,
    words,
  ]);
}

function accountantItemCsvRow(
  item: Exclude<AccountantReportItem, { kind: 'cost_answer' }>,
  money: (n: number | null) => string | null,
): Cell[] {
  switch (item.kind) {
    case 'suspense_open':
      return [
        'open suspense',
        item.entryDate,
        item.entryNumber,
        `${item.accountCode} ${item.accountName}`,
        null,
        money(item.debit),
        money(item.credit),
        null,
        null,
        item.description,
        `${item.isFallback ? 'Fallback suspense line' : 'Waiting for your accountant or for you'}${
          item.vatGuess ? '. VAT is a guess: please check.' : ''
        }`,
      ];
    case 'suspense_unpaired_memorial':
      return [
        'unpaired clearing memorial',
        item.entryDate,
        item.entryNumber,
        `${item.accountCode} ${item.accountName}`,
        null,
        money(item.debit),
        money(item.credit),
        null,
        null,
        item.description,
        'This booking of your accountant clears a payment that isn’t on suspense: check it.',
      ];
    case 'answer_fits_document':
      return [
        item.isBankFee ? 'bank fee fits invoice' : 'answer fits invoice',
        item.entryDate,
        item.entryNumber,
        null,
        null,
        null,
        null,
        money(item.amount),
        item.invoiceNumber,
        item.description,
        'Reverse the answer, then Pays an invoice.',
      ];
    case 'tax_answer':
      return [
        item.tax === 'vat' ? 'vat' : 'corporate tax (vpb)',
        item.entryDate,
        item.entryNumber,
        `${item.accountCode} ${item.accountName}`,
        item.tax === 'vat' ? item.vatPeriod : item.fiscalYear ? formatFiscalYearLabel(item.fiscalYear) : null,
        money(item.debit),
        money(item.credit),
        null,
        item.maskedReference,
        item.description,
        null,
      ];
    case 'current_account':
      return [
        'current account',
        item.entryDate,
        item.entryNumber,
        `${item.accountCode} ${item.accountName}`,
        null,
        money(item.debit),
        money(item.credit),
        null,
        null,
        item.description,
        null,
      ];
    case 'private_movement':
      return [
        item.direction === 'to_you' ? 'private withdrawal' : 'private deposit',
        item.entryDate,
        item.entryNumber,
        `${item.accountCode} ${item.accountName}`,
        null,
        money(item.debit),
        money(item.credit),
        null,
        null,
        item.description,
        null,
      ];
    case 'payroll_answer':
      return [
        `payroll (${item.part})`,
        item.entryDate,
        item.entryNumber,
        `${item.accountCode} ${item.accountName}`,
        item.period,
        money(item.debit),
        money(item.credit),
        null,
        item.maskedReference,
        item.description,
        null,
      ];
    case 'payroll_debit_balance':
      return [
        'payroll payable debit balance',
        item.monthEnd,
        null,
        `${item.accountCode} ${item.accountName}`,
        null,
        null,
        null,
        money(item.balance),
        null,
        item.part,
        'Paid more than the payroll runs booked.',
      ];
    case 'tax_debit_balance':
      return [
        item.tax === 'vat' ? 'vat debit balance' : 'vpb debit balance',
        item.asOf,
        null,
        item.accountCodes.join(', '),
        null,
        null,
        null,
        money(item.balance),
        null,
        null,
        'Paid ahead or a refund to come: your accountant settles it.',
      ];
    case 'left_behind_balance':
      return [
        item.reason === 'role_moved' ? 'left-behind balance' : 'bv account on eenmanszaak',
        item.asOf,
        null,
        `${item.accountCode} ${item.accountName}`,
        null,
        null,
        null,
        money(item.balance),
        null,
        null,
        item.reason === 'role_moved'
          ? `Role ${item.role ?? ''} moved off this account with a balance left behind.`
          : 'BV chart account still holds a balance or posting on an eenmanszaak.',
      ];
    case 'transit_unpaired':
      return [
        'unpaired own transfer',
        item.entryDate,
        item.entryNumber,
        null,
        null,
        null,
        null,
        money(item.amount),
        item.iban,
        item.description ?? item.bankAccountName,
        item.grouped
          ? `${item.legCount} legs without a partner`
          : 'Transfer leg older than 5 days without partner.',
      ];
    case 'transit_non_bank':
      return [
        'non-bank transit entry',
        item.entryDate,
        item.entryNumber,
        `${item.accountCode} ${item.accountName}`,
        null,
        money(item.debit),
        money(item.credit),
        null,
        null,
        item.description,
        'Transit amount not made by a bank line.',
      ];
    case 'ignored_own_uncovered':
      return [
        'uncovered ignored own transfer',
        item.bookingDate,
        null,
        null,
        null,
        null,
        null,
        money(item.amount),
        null,
        item.description,
        `Set aside, but no booking on ${item.otherAccountName} covers it: restore it.`,
      ];
    case 'lookalike_documents':
      return [
        item.pairKind === 'numberless_pair' ? 'look-alike numberless documents' : 'look-alike documents',
        item.dateA,
        null,
        null,
        null,
        null,
        null,
        money(item.amount),
        item.invoiceNumber,
        item.counterpartyName,
        `Dossiers ${item.dossierAId} and ${item.dossierBId} (${item.dateA ?? ''} / ${item.dateB ?? ''}).`,
      ];
    case 'open_item_anomaly':
      return [
        `open item (${item.anomaly})`,
        item.entryDate,
        null,
        null,
        null,
        null,
        null,
        money(item.open),
        item.invoiceNumber ?? item.itemRef,
        item.counterpartyName,
        item.anomaly === 'unpaid_receipt'
          ? 'Receipt without a payment older than a month.'
          : item.anomaly === 'wrong_way'
            ? 'Item open the wrong way older than a month.'
            : 'Payment with no live document older than a month.',
      ];
    case 'statement_gap':
      return [
        'statement balance gap',
        item.fromDate,
        null,
        item.bankAccountName,
        null,
        null,
        null,
        money(item.gap),
        null,
        `After ${item.after}`,
        'Statement opening balance differs from the previous closing balance.',
      ];
    case 'closed_month_new_line':
      return [
        'unbooked line in closed month',
        item.bookingDate,
        null,
        null,
        null,
        null,
        null,
        money(item.amount),
        null,
        item.description,
        'Not booked, month closed: reopen the month to answer it.',
      ];
    case 'vat_opening_balance':
    case 'vat_settlement_difference':
    case 'vat_correction':
    case 'vat_late_document':
      return vatAccountantCsvRow(item, money);
    case 'foreign_new_line':
      return [
        'unbooked foreign-currency line',
        item.bookingDate,
        null,
        null,
        null,
        null,
        null,
        money(item.amount),
        item.currency,
        item.description,
        'Not booked, in another currency: book it with its rate.',
      ];
    case 'receipt_check':
      return [
        'receipt to check',
        item.entryDate,
        item.entryNumber,
        null,
        null,
        null,
        null,
        money(item.total),
        item.date,
        item.shop,
        `Check: ${item.checks.join(', ')}.`,
      ];
    case 'possibly_same_purchase':
      return [
        item.partyMatch ? 'possibly the same purchase' : 'same amount as a purchase',
        item.entryDate,
        item.entryNumber,
        null,
        null,
        null,
        null,
        money(item.amount),
        item.invoiceNumber,
        item.counterpartyName ?? item.lineCounterpartyName,
        item.partyMatch
          ? item.held
            ? 'Held until the owner says whether it is the same purchase.'
            : 'Booked as a cost and as a document of the same supplier: check it isn’t counted twice.'
          : item.partiesDiffer
            ? 'A cost with exactly the amount of a document of another supplier.'
            : 'Only the amount is the same as a document’s: check whether it is one purchase.',
      ];
  }
}
