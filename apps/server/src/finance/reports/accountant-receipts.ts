/**
 * *For your accountant*'s receipts (from session minor 45): each posted receipt in the period whose typed facts leave
 * a case to the accountant (over €100, a staff stay, gifts and staff provisions under the €227 rule, a mixed
 * business's split, a receipt drafted in a later month, fuel VAT kept for own money), whatever VAT the owner deducted.
 * Its amount is what the booking holds, in the books' currency (a receipt in pounds at its rate), as the list and its
 * CSV both say it.
 */
import type { AccountantReportItem, FinanceDate } from '@whombat/core';
import { and, asc, eq, gte, isNotNull, isNull, lte, notExists, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeDossiers,
  financeEntries,
  financeLines,
  financePostings,
  financeProposals,
} from '../../db/schema/index';

/** The receipt items of one business over `[from, to]`, by their booking's day. */
export async function receiptCheckItems(
  db: Db | Tx,
  adminId: string,
  from: FinanceDate,
  to: FinanceDate,
): Promise<AccountantReportItem[]> {
  const rows = await db
    .select({
      dossierId: financeDossiers.id,
      receipt: financeDossiers.receipt,
      fields: financeDossiers.fields,
      entryId: financeEntries.id,
      entryNumber: financeEntries.number,
      entryDate: financeEntries.entryDate,
      booked: sql<string>`(select coalesce(sum(${financeLines.debit}), 0) from ${financeLines} where ${financeLines.entryId} = ${financeEntries.id})`,
    })
    .from(financeDossiers)
    .innerJoin(financeProposals, eq(financeProposals.dossierId, financeDossiers.id))
    .innerJoin(financePostings, eq(financePostings.proposalId, financeProposals.id))
    .innerJoin(financeEntries, eq(financeEntries.postingId, financePostings.id))
    .where(
      and(
        eq(financeDossiers.adminId, adminId),
        eq(financeDossiers.status, 'booked'),
        // The typed facts count only while the dossier is a receipt.
        eq(financeDossiers.kind, 'receipt'),
        isNotNull(financeDossiers.receipt),
        sql`jsonb_array_length(${financeDossiers.receipt} -> 'checks') > 0`,
        isNull(financeEntries.reversesEntryId),
        notExists(
          db
            .select({ one: sql`1` })
            .from(sql`finance_entries rev`)
            .where(sql`rev.reverses_entry_id = ${financeEntries.id}`),
        ),
        gte(financeEntries.entryDate, from),
        lte(financeEntries.entryDate, to),
      ),
    )
    .orderBy(asc(financeEntries.entryDate), asc(financeEntries.number));
  const seen = new Set<string>();
  const items: AccountantReportItem[] = [];
  for (const r of rows) {
    if (!r.receipt || seen.has(r.dossierId) || r.receipt.checks.length === 0) continue;
    seen.add(r.dossierId);
    items.push({
      kind: 'receipt_check',
      dossierId: r.dossierId,
      entryId: r.entryId,
      entryNumber: r.entryNumber,
      entryDate: r.entryDate,
      // The dossier's own day and shop: a field edit moves them.
      shop: r.fields.supplier.name?.trim() || r.receipt.shop,
      date: r.fields.issueDate ?? r.receipt.date,
      total: Number(r.booked),
      checks: [...new Set(r.receipt.checks)],
    });
  }
  return items;
}
