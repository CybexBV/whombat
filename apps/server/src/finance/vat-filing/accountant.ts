/**
 * The VAT items of the list for the accountant (docs/architecture/finance.md, “For your accountant”): a balance on the
 * VAT accounts from before the first period filed, what a filed return's settlement put on suspense, a filed return
 * that changed since (with the correction rule), and purchase documents that arrived after their period. The
 * accountant places them; Whombat corrects and files nothing.
 */
import type { AccountantReportItem, FinanceDate } from '@whombat/core';
import { periodRange } from '@whombat/core/finance';
import { eq, inArray } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { burrows, financeEntries, financeProposals } from '../../db/schema/index';
import { vatReturnWhole } from '../reports/vat';
import type { AdministrationRow } from '../views';
import { lateDocuments } from './documents';
import { closedMonths, filingChart, liveFilings } from './facts';
import { periodOn, periodVatMovement, vatCadence, vatOpeningBalance } from './movement';
import { filingCorrection, settlementPart, toLateDocument } from './status';

type Reader = Db | Tx;

const overlaps = (period: string, from: FinanceDate, to: FinanceDate) => {
  const span = periodRange(period);
  return span.from <= to && span.to >= from;
};

/**
 * The VAT items dated in `[from, to]`. A filed return's settlement lists what it put on suspense here as its difference;
 * it takes no part in suspense pairing (`booking/suspense-clearing.ts`).
 */
export async function vatAccountantItems(
  db: Reader,
  burrowId: string,
  admin: AdministrationRow,
  from: FinanceDate,
  to: FinanceDate,
  today: FinanceDate,
): Promise<{ items: AccountantReportItem[] }> {
  const items: AccountantReportItem[] = [];
  if (admin.baseCurrency !== 'EUR') return { items };
  const [filings, chart, zone, cadenceOn, closed] = await Promise.all([
    liveFilings(db, admin.id),
    filingChart(db, admin.id),
    db.select({ timeZone: burrows.timeZone }).from(burrows).where(eq(burrows.id, burrowId)),
    vatCadence(db, admin),
    closedMonths(db, admin.id),
  ]);
  const timeZone = zone[0]?.timeZone ?? 'UTC';
  const ordered = [...filings.values()].sort((a, b) =>
    periodRange(a.periodKey).from < periodRange(b.periodKey).from ? -1 : 1,
  );

  // 1. What the VAT accounts held from before the first period filed, listed with that period.
  const first = ordered[0];
  if (first) {
    const start = periodRange(first.periodKey).from;
    if (start >= from && start <= to) {
      const movement = await periodVatMovement(db, admin.id, first.periodKey, chart, { cadenceOn });
      const opening = await vatOpeningBalance(db, admin.id, chart, first.periodKey, movement);
      // Listed whenever any VAT account holds something, each on its own: they can cancel out in the total.
      if (opening.accounts.length > 0)
        items.push({
          kind: 'vat_opening_balance',
          accountCodes: opening.accounts.map((a) => a.accountCode).slice(0, 20),
          asOf: start,
          balance: opening.balance,
          accounts: opening.accounts.slice(0, 20),
        });
    }
  }

  // 2. What each filed return's settlement put on suspense, on the day it is booked.
  const proposalIds = ordered.flatMap((f) => (f.settlementProposalId ? [f.settlementProposalId] : []));
  const proposals =
    proposalIds.length > 0
      ? await db
          .select({
            id: financeProposals.id,
            status: financeProposals.status,
            entryDate: financeProposals.entryDate,
            entryId: financeProposals.entryId,
            lines: financeProposals.lines,
            entryNumber: financeEntries.number,
          })
          .from(financeProposals)
          .leftJoin(financeEntries, eq(financeEntries.id, financeProposals.entryId))
          .where(inArray(financeProposals.id, proposalIds))
      : [];
  const proposalOf = new Map(proposals.map((p) => [p.id, p]));
  for (const filing of ordered) {
    const p = filing.settlementProposalId ? proposalOf.get(filing.settlementProposalId) : undefined;
    if (!p || p.status === 'rejected' || p.status === 'superseded') continue;
    if (p.entryDate < from || p.entryDate > to) continue;
    for (const line of p.lines) {
      if (settlementPart(chart, line.accountCode) !== 'difference') continue;
      items.push({
        kind: 'vat_settlement_difference',
        period: filing.periodKey,
        filedOn: filing.filedOn,
        entryId: p.status === 'posted' ? p.entryId : null,
        entryNumber: p.status === 'posted' ? (p.entryNumber ?? null) : null,
        entryDate: p.entryDate,
        accountCode: line.accountCode,
        difference: line.debit - line.credit,
      });
    }
  }

  // 3. A filed return that changed since: the correction rule, with the period or where the change was found. Only a
  // return a booking changed since it was filed is read again; the others keep the figures frozen with them.
  for (const filing of ordered) {
    if (periodRange(filing.periodKey).from > to || filing.changeFoundOn === null) continue;
    const { report } = await vatReturnWhole(db, admin, filing.periodKey);
    const live = report.rubrics.find((r) => r.rubric === '5g')?.vatWhole ?? null;
    const correction = filingCorrection(filing, live, today);
    if (!correction) continue;
    const foundIn = correction.foundOn !== null && correction.foundOn >= from && correction.foundOn <= to;
    if (!foundIn && !overlaps(filing.periodKey, from, to)) continue;
    items.push({ kind: 'vat_correction', period: filing.periodKey, filedOn: filing.filedOn, ...correction });
  }

  // 4. Purchase documents that arrived in `[from, to]` after their own period had ended, with the day they are booked on.
  for (const row of await lateDocuments(
    db,
    admin.id,
    { timeZone, cadenceOn, closed },
    { arrived: { from, to } },
  ))
    items.push({
      kind: 'vat_late_document',
      period: periodOn(row.issueDate, cadenceOn),
      ...toLateDocument(row),
    });

  return { items };
}
