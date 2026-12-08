/**
 * The VAT items of the list for the accountant (docs/architecture/finance.md, “For your accountant”): a balance on the
 * VAT accounts from before the first period filed, what a return's settlement put on suspense (as the posted entry holds
 * it, or as the draft of a return still marked filed says), a filed return that changed since (with the correction
 * rule), and purchase documents that arrived after their period. The accountant places them; Whombat corrects and files
 * nothing.
 */
import type { AccountantReportItem, FinanceDate } from '@whombat/core';
import { periodRange } from '@whombat/core/finance';
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  burrows,
  financeAccounts,
  financeEntries,
  financeLines,
  financeProposals,
  financeVatFilings,
} from '../../db/schema/index';
import { exactCents } from '../reports/balances';
import type { AdministrationRow } from '../views';
import { datingRules } from './arrival';
import { byFirstDay } from './cadence';
import { outstandingCorrection } from './corrections';
import { type DatingContext, filedRubricsNow, lateDocuments } from './documents';
import { closedMonths, filingChart, liveFilings, REVERSED_SQL } from './facts';
import { periodOn, periodVatMovement, vatCadence, vatOpeningBalance } from './movement';
import { settlementPart, toLateDocument } from './status';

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
  let dating: DatingContext | undefined;
  const datingOf = async () =>
    (dating ??= { timeZone, rules: await datingRules(db, admin, { cadenceOn, closed }) });
  const ordered = [...filings.values()].sort((a, b) => byFirstDay(a.periodKey, b.periodKey));

  // 1. What the VAT accounts held from before the first period filed, listed with that period.
  const first = ordered[0];
  if (first) {
    const start = periodRange(first.periodKey).from;
    if (start >= from && start <= to) {
      const movement = await periodVatMovement(db, admin.id, first.periodKey, chart, { cadenceOn });
      const opening = await vatOpeningBalance(db, admin.id, chart, first.periodKey, movement.settlements);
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

  // 2. What each return's settlement put on suspense, on the day it is booked. A posted one is listed as its entry holds
  // it while that entry stands, also after its return was marked not filed after all; a reversed one is gone. A draft
  // is listed only while its return is marked filed and the draft is still open.
  items.push(...(await settlementDifferences(db, admin.id, chart, filings, from, to)));

  // 3. A filed return that changed since: the correction rule, with the period or where the change was found. Only a
  // return a booking changed since it was filed is read again; the others keep the figures frozen with them.
  for (const filing of ordered) {
    if (periodRange(filing.periodKey).from > to || filing.changeFoundOn === null) continue;
    const now = await filedRubricsNow(db, admin, await datingOf(), filing);
    const correction = outstandingCorrection(filing, now, today, filings.values());
    if (!correction) continue;
    const foundIn = correction.foundOn !== null && correction.foundOn >= from && correction.foundOn <= to;
    if (!foundIn && !overlaps(filing.periodKey, from, to)) continue;
    items.push({ kind: 'vat_correction', period: filing.periodKey, filedOn: filing.filedOn, ...correction });
  }

  // 4. Purchase documents that arrived in `[from, to]` after their own period had ended, with the day they are booked on.
  for (const row of await lateDocuments(db, admin.id, await datingOf(), { arrived: { from, to } }))
    items.push({
      kind: 'vat_late_document',
      period: periodOn(row.issueDate, cadenceOn),
      ...toLateDocument(row),
    });

  return { items };
}

/** The differences the settlements put on suspense, dated in `[from, to]`. */
async function settlementDifferences(
  db: Reader,
  adminId: string,
  chart: Awaited<ReturnType<typeof filingChart>>,
  live: Map<string, { id: string }>,
  from: FinanceDate,
  to: FinanceDate,
): Promise<AccountantReportItem[]> {
  const filings = await db
    .select({
      id: financeVatFilings.id,
      periodKey: financeVatFilings.periodKey,
      filedOn: financeVatFilings.filedOn,
      proposalId: financeVatFilings.settlementProposalId,
    })
    .from(financeVatFilings)
    .where(and(eq(financeVatFilings.adminId, adminId), isNotNull(financeVatFilings.settlementProposalId)));
  if (filings.length === 0) return [];
  const proposals = await db
    .select({
      id: financeProposals.id,
      status: financeProposals.status,
      entryDate: financeProposals.entryDate,
      entryId: financeProposals.entryId,
      lines: financeProposals.lines,
    })
    .from(financeProposals)
    .where(
      inArray(
        financeProposals.id,
        filings.map((f) => f.proposalId as string),
      ),
    );
  const proposalOf = new Map(proposals.map((p) => [p.id, p]));
  const entryIds = proposals.flatMap((p) => (p.status === 'posted' && p.entryId ? [p.entryId] : []));
  const differenceIds = chart.filter((a) => settlementPart(chart, a.code) === 'difference').map((a) => a.id);
  const posted =
    entryIds.length > 0 && differenceIds.length > 0
      ? await db
          .select({
            entryId: financeEntries.id,
            entryNumber: financeEntries.number,
            entryDate: financeEntries.entryDate,
            accountCode: financeAccounts.code,
            signed: sql<string>`sum(${financeLines.debit} - ${financeLines.credit})::text`,
          })
          .from(financeLines)
          .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
          .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
          .where(
            and(
              inArray(financeLines.entryId, entryIds),
              inArray(financeLines.accountId, differenceIds),
              sql`not ${REVERSED_SQL}`,
            ),
          )
          .groupBy(financeEntries.id, financeEntries.number, financeEntries.entryDate, financeAccounts.code)
      : [];
  const postedOf = new Map<string, typeof posted>();
  for (const r of posted) postedOf.set(r.entryId, [...(postedOf.get(r.entryId) ?? []), r]);

  const items: AccountantReportItem[] = [];
  const listed = new Set<string>();
  const ordered = [...filings].sort((a, b) => byFirstDay(a.periodKey, b.periodKey));
  for (const filing of ordered) {
    const p = proposalOf.get(filing.proposalId as string);
    if (!p || listed.has(p.id)) continue;
    listed.add(p.id);
    if (p.status === 'posted') {
      for (const r of p.entryId ? (postedOf.get(p.entryId) ?? []) : []) {
        const difference = exactCents(r.signed);
        if (difference === 0 || r.entryDate < from || r.entryDate > to) continue;
        items.push({
          kind: 'vat_settlement_difference',
          period: filing.periodKey,
          filedOn: filing.filedOn,
          entryId: r.entryId,
          entryNumber: r.entryNumber,
          entryDate: r.entryDate,
          accountCode: r.accountCode,
          difference,
        });
      }
      continue;
    }
    if (p.status !== 'draft' && p.status !== 'approved') continue;
    if (live.get(filing.periodKey)?.id !== filing.id) continue;
    if (p.entryDate < from || p.entryDate > to) continue;
    for (const line of p.lines) {
      if (settlementPart(chart, line.accountCode) !== 'difference') continue;
      items.push({
        kind: 'vat_settlement_difference',
        period: filing.periodKey,
        filedOn: filing.filedOn,
        entryId: null,
        entryNumber: null,
        entryDate: p.entryDate,
        accountCode: line.accountCode,
        difference: line.debit - line.credit,
      });
    }
  }
  return items;
}
