/**
 * The VAT return as Whombat's books give it (docs/architecture/finance.md): every journal line of the period counted
 * by core's Dutch rules (`vat-nl.ts`): input VAT on the VAT receivable account, VAT due on the VAT payable and
 * reverse-charge accounts, turnover on revenue lines and the base of a purchase on expense and asset lines with a VAT
 * code. Cents are added up, then shown in whole euros the way the return takes them (what is owed rounded down, what
 * is claimed back rounded up). Each rubric says how much of it the books cover; a line Whombat can't place is listed
 * to review and counts nowhere, so the return isn't complete while any stay. Opening balances and settlements (lines
 * on the VAT accounts marked `none`) carry VAT an earlier return counted, so they stay out.
 */
import type { AccountRole, PeriodKey, VatReport } from '@whombat/core';
import {
  MoneyRangeError,
  monthsOfPeriod,
  periodRange,
  vatItemFromLedgerLine,
  vatReturn,
} from '@whombat/core/finance';
import { and, eq, gte, inArray, lte, ne } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeAccounts, financeEntries, financeLines, financePeriods } from '../../db/schema/index';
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

export async function vatReport(
  db: Reader,
  administration: Pick<AdministrationRow, 'id' | 'baseCurrency'>,
  period: PeriodKey,
): Promise<VatReport> {
  requireEuroBooks(administration);
  const { from, to } = periodRange(period);
  const lines = await db
    .select({
      lineId: financeLines.id,
      entryId: financeLines.entryId,
      vatCode: financeLines.vatCode,
      debit: financeLines.debit,
      credit: financeLines.credit,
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
        // An opening balance carries what earlier returns already counted.
        ne(financeEntries.kind, 'opening'),
      ),
    );
  const entryOf = new Map(lines.map((l) => [l.lineId, l.entryId]));
  const items = lines.flatMap((l) => {
    const item = vatItemFromLedgerLine(
      { ref: l.lineId, vatCode: l.vatCode, debit: l.debit, credit: l.credit },
      { type: l.type, role: l.role as AccountRole | null },
    );
    return item ? [item] : [];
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
