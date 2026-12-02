/**
 * The VAT return as Whombat's books give it (docs/architecture/finance.md): every journal line of the period counted
 * by core's Dutch rules (`vat-nl.ts`): input VAT on the VAT receivable account, VAT due on the VAT payable and
 * reverse-charge accounts, turnover on revenue lines and the base of a purchase on expense and asset lines with a VAT
 * code. An account a bank account books on is the bank, which counts nowhere. Cents are added up, then shown in whole
 * euros the way the return takes them (what is owed rounded down, what is claimed back rounded up). Each rubric says
 * how much of it the books cover; a line Whombat can't place is listed to review and counts nowhere, so the return
 * isn't complete while any stay. Opening balances an import brought forward and settlements (lines on the VAT accounts
 * marked `none`) carry VAT an earlier return counted, so they stay out; what makes an entry an opening balance is the
 * import that posted it, never the label alone.
 */
import type { AccountRole, PeriodKey, VatReport } from '@whombat/core';
import {
  dutchVatMisfits,
  MoneyRangeError,
  monthsOfPeriod,
  periodRange,
  type VatAccountFacts,
  type VatReturnItem,
  vatItemFromLedgerLine,
  vatLineMisfits,
  vatReturn,
} from '@whombat/core/finance';
import { and, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeAccounts, financeEntries, financeLines, financePeriods } from '../../db/schema/index';
import { bankLedgerAccountIds, checkedRole } from '../ledger/bank-accounts';
import { entryInvoiceLines, type InvoiceLines } from '../ledger/invoice-lines';
import { inSnapshot } from '../ledger/snapshot';
import { financeError } from '../module';
import type { AdministrationRow } from '../views';

type Reader = Db | Tx;

/** The most lines the report lists to review; the count beyond that shows in the rubrics' figures staying open. */
const REVIEW_MAX = 500;

/** The return, refused rather than rounded when its sums pass what a number holds to the cent. */
function exactReturn<T>(work: () => T): T {
  try {
    return work();
  } catch (err) {
    if (err instanceof MoneyRangeError)
      throw financeError('too_large', 'These figures add up past what Whombat counts to the cent.');
    throw err;
  }
}

/**
 * The Dutch return is in euros, and its figures are the journal's cents as they are: books kept in another currency
 * would give a return in that currency read as euros, so it is refused, with the comparison and the exports built on it.
 */
export function requireEuroBooks(administration: Pick<AdministrationRow, 'baseCurrency'>): void {
  if (administration.baseCurrency !== 'EUR')
    throw financeError(
      'vat_not_eur',
      'The VAT return is in euros, and this business keeps its books in another currency.',
    );
}

/**
 * How reversals count in one return's list of entries to look at. A reversal and the entry it undoes cancel out only
 * when the return holds both, and then neither is listed. When the return holds only one of them, that one is judged
 * on its own: an earlier quarter keeps its warning when the reversal lands in a later one, and the reversal is listed
 * where it lands when what it undoes didn't fit. A reversal copies its original's lines, codes and currencies one for
 * one but books no invoice of its own, so its rounding is measured by the original's invoice (`evidence`): undoing an
 * invoice whose lines were each rounded is no misfit either.
 */
export function reversalPairs<Entry>(
  entries: ReadonlyMap<string, Entry>,
  reverses: (entry: Entry) => string | null,
): { cancelled: Set<string>; evidence: (entryId: string) => string } {
  const cancelled = new Set<string>();
  for (const [entryId, entry] of entries) {
    const original = reverses(entry);
    if (original === null || !entries.has(original)) continue;
    cancelled.add(entryId);
    cancelled.add(original);
  }
  const evidence = (entryId: string) => {
    const entry = entries.get(entryId);
    return (entry === undefined ? null : reverses(entry)) ?? entryId;
  };
  return { cancelled, evidence };
}

/**
 * The return for a period, read in one snapshot: its figures and whether its months are closed come from the same
 * moment, so a posting between the two reads can't make an open figure look final.
 */
export async function vatReport(
  db: Reader,
  administration: Pick<AdministrationRow, 'id' | 'baseCurrency'>,
  period: PeriodKey,
): Promise<VatReport> {
  requireEuroBooks(administration);
  return inSnapshot(db, (snapshot) => readVatReport(snapshot, administration, period));
}

async function readVatReport(
  db: Reader,
  administration: Pick<AdministrationRow, 'id' | 'baseCurrency'>,
  period: PeriodKey,
): Promise<VatReport> {
  const { from, to } = periodRange(period);
  const lines = await db
    .select({
      lineId: financeLines.id,
      entryId: financeLines.entryId,
      vatCode: financeLines.vatCode,
      debit: financeLines.debit,
      credit: financeLines.credit,
      sourceCurrency: financeLines.sourceCurrency,
      reverses: financeEntries.reversesEntryId,
      accountId: financeAccounts.id,
      type: financeAccounts.type,
      role: financeAccounts.role,
    })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .where(
      and(
        eq(financeLines.adminId, administration.id),
        gte(financeEntries.entryDate, from),
        lte(financeEntries.entryDate, to),
        // An opening balance an import posted, or its reversal, carries what earlier returns already counted; an entry
        // merely called one is booked like any other.
        sql`not (${financeEntries.kind} = 'opening' and (${financeEntries.importId} is not null or exists (
          select 1 from finance_entries brought where brought.id = ${financeEntries.reversesEntryId}
            and brought.import_id is not null)))`,
      ),
    )
    // In the journal's order, so the lines to review are listed as the journal has them.
    .orderBy(financeEntries.entryDate, financeEntries.number, financeLines.lineNo);
  // A bank account's ledger account is the bank, whatever role the chart gives it: its lines are never a purchase.
  const bank = await bankLedgerAccountIds(db, [administration.id]);
  const entryOf = new Map(lines.map((l) => [l.lineId, l.entryId]));
  const byEntry = new Map<string, typeof lines>();
  for (const l of lines) byEntry.set(l.entryId, [...(byEntry.get(l.entryId) ?? []), l]);
  const accountOf = (l: (typeof lines)[number]): VatAccountFacts => ({
    type: l.type,
    role: checkedRole({ id: l.accountId, role: l.role as AccountRole | null }, bank),
  });
  // A sale or a purchase at 21% or 9% whose VAT isn't that share of what it is on (as posting tells a sale's) counts as
  // booked and is listed to look at. A seller may round each line of its invoice, so an entry that doesn't fit by its
  // own lines is measured again by the lines of the invoice it books.
  const { cancelled, evidence } = reversalPairs(byEntry, (entry) => entry[0]?.reverses ?? null);
  const mismatched = (entryId: string, entry: typeof lines, invoiceLines?: InvoiceLines) =>
    cancelled.has(entryId)
      ? []
      : [
          ...dutchVatMisfits(entry, accountOf, 'sale', invoiceLines),
          ...dutchVatMisfits(entry, accountOf, 'purchase', invoiceLines),
        ];
  const unfit = [...byEntry.entries()].filter(([entryId, entry]) => mismatched(entryId, entry).length > 0);
  const invoiceLines = await entryInvoiceLines(
    db,
    unfit.map(([entryId]) => evidence(entryId)),
  );
  const looks = new Map(
    unfit.map(([entryId, entry]) => [
      entryId,
      new Set(mismatched(entryId, entry, invoiceLines.get(evidence(entryId)))),
    ]),
  );
  // A line whose code doesn't fit where it stands (as posting tells it) is listed for review and counted nowhere.
  const items = [...byEntry.values()].flatMap((entry) => {
    const misfits = new Set(vatLineMisfits(entry, accountOf));
    const look = looks.get(entry[0]?.entryId ?? '');
    return entry.flatMap((l, i): VatReturnItem<string>[] => {
      const line = { ref: l.lineId, vatCode: l.vatCode, debit: l.debit, credit: l.credit };
      if (misfits.has(i))
        return [{ ...line, side: 'sale', part: 'base', amount: 0, review: 'unexpected_vat' }];
      const item = vatItemFromLedgerLine(line, accountOf(l));
      if (!item) return [];
      return [look?.has(i) ? { ...item, look: 'vat_mismatch' } : item];
    });
  });
  const result = exactReturn(() => vatReturn(items));
  const months = monthsOfPeriod(period);
  const closed = await db
    .select({ startsOn: financePeriods.startsOn })
    .from(financePeriods)
    .where(
      and(
        eq(financePeriods.adminId, administration.id),
        eq(financePeriods.status, 'closed'),
        inArray(
          financePeriods.startsOn,
          months.map((m) => `${m}-01`),
        ),
      ),
    );
  return {
    administrationId: administration.id,
    period,
    from,
    to,
    rubrics: result.rubrics,
    toReview: result.toReview
      .flatMap((r) => {
        const entryId = r.ref ? entryOf.get(r.ref) : undefined;
        return r.ref && entryId ? [{ lineId: r.ref, entryId, reason: r.reason }] : [];
      })
      .slice(0, REVIEW_MAX),
    closed: closed.length === months.length,
  };
}
