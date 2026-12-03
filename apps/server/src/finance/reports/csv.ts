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
import { type PeriodKey, toCsv, type VatFiling } from '@whombat/core';
import { currencyExponent, isDossierItemRef, minorToDecimal, profitAndLoss } from '@whombat/core/finance';
import { and, asc, eq, gte, lte } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeAccounts, financeEntries, financeLines } from '../../db/schema/index';
import { badRequest, notFound } from '../../lib/errors';
import { openItems } from '../booking/facts';
import { financeError } from '../module';
import type { AdministrationRow } from '../views';
import { generalLedger, inSnapshot, type LedgerPage, trialBalance } from './balances';
import { compareFigures, comparisonView, storedDifferences } from './comparison';
import { vatReturnWhole } from './vat';

export type FinanceCsvReport =
  | 'profit_loss'
  | 'journal'
  | 'ledger'
  | 'trial_balance'
  | 'open_items'
  | 'vat'
  | 'comparison';

export interface CsvQuery {
  report: FinanceCsvReport;
  from?: string;
  to?: string;
  period?: PeriodKey;
  accountCode?: string;
}

type Cell = string | number | null;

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
): string | null {
  const parts: string[] = [];
  if (vatFiling === 'kor' || vatFiling === 'exempt') {
    parts.push(
      'Drafts that split off VAT wait for you, since this business can’t deduct it. A purchase from abroad can still need an occasional return, EU supplies and their listing aren’t covered, and a period before KOR or the exemption may still need its return: your accountant handles these until Whombat does.',
    );
    if (vatFiling === 'kor') {
      parts.push(
        'KOR ends when this year’s turnover, as the tax office counts it, passes €20,000. Whombat doesn’t count that yet: keep an eye on it and tell your accountant.',
      );
    }
  } else if (vatFiling === 'unity') {
    parts.push('The fiscal unity files VAT for this business.');
  } else if (vatFiling === 'mixed') {
    parts.push(
      'Part of this business’s sales are exempt: input VAT is shown in full and your accountant applies the split.',
    );
  }
  if (vatCashScheme) {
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
): Promise<{ csv: string; fileName: string }> {
  return inSnapshot(db, (tx) => csvOf(tx, administration, query, today, limits));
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
      const pl = profitAndLoss(await trialBalance(db, administration, from, to));
      rows = [
        ['account', 'name', 'type', 'amount'],
        ...[...pl.revenue, ...pl.expenses].map((r) => [r.code, r.name, r.type, money(r.amount)]),
        ['total revenue', null, 'revenue', money(pl.totalRevenue)],
        ['total expenses', null, 'expense', money(pl.totalExpenses)],
        ['result', null, null, money(pl.result)],
      ];
      name = `profit-loss-${span}`;
      break;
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
      rows = [
        [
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
        ],
        ...lines.map((l) => [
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
        ]),
      ];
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
      const tb = await trialBalance(db, administration, from, to);
      rows = [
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
      ];
      name = `trial-balance-${span}`;
      break;
    }
    case 'open_items': {
      const items = await openItems(db, [administration.id], { at: to });
      const ordered = [
        ...items.filter((i) => i.documentKind !== 'receipt'),
        ...items.filter((i) => i.documentKind === 'receipt'),
      ];
      rows = [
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
      ];
      name = `open-items-${to}`;
      break;
    }
    case 'vat': {
      const period = needPeriod();
      // Every line the return waits on, not the first page the screen shows: a file that left some out would read as
      // a return with fewer to decide.
      const { report: vat, review } = await vatReturnWhole(db, administration, period);
      if (review.length > limits.maxRows) tooManyLines();
      const filing = (administration.vatFiling as VatFiling | null) ?? null;
      const filingNote = vatFilingReportNote(filing, administration.vatCashScheme);
      const filingRow: Cell[][] = filingNote
        ? [['vat filing', filing ?? null, null, null, null, null, filingNote]]
        : [];
      rows = [
        ['rubric', 'base', 'vat', 'base whole euros', 'vat whole euros', 'lines', 'coverage'],
        ...filingRow,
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
      ];
      name = `vat-${period}`;
      break;
    }
    case 'comparison': {
      const period = needPeriod();
      const view = comparisonView(
        administration.id,
        period,
        await compareFigures(db, administration, period),
        await storedDifferences(db, administration.id, period),
      );
      // While the accountant's figures are half imported the file says so, rather than compare with half of them.
      const waiting = view.waiting
        ? [['import', view.waiting.importId, null, null, null, null, `import_${view.waiting.status}`]]
        : [];
      rows = [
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
      ];
      name = `comparison-${period}`;
      break;
    }
  }
  return { csv: toCsv(rows), fileName: `finance-${name}.csv` };
}
