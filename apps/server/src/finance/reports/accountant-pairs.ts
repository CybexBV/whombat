/**
 * *For your accountant*'s part of the double check on costs (from session minor 51): each posted cost booking of a
 * payment in the period that a booked purchase document matches with exactly its amount within the document window,
 * unless the owner answered that pair (`possibly_same_purchase`; `partyMatch` false when only the amount matches, a
 * note that never held anything), and each payment booked as a cost without a receipt (`cost_answer`).
 */
import type { AccountantReportItem, DraftOrigin, FinanceDate } from '@whombat/core';
import { isCostAnswer, purchasePairOf } from '@whombat/core/finance';
import { and, asc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeBankLines,
  financeEntries,
  financeProposals,
  financePurchasePairs,
} from '../../db/schema/index';
import { costShapeOf, loadPairCharts, pairDocumentsByAmount, pairKey, pairLineFacts } from '../booking/pairs';

/** The pair and cost-answer items of one business over `[from, to]`, by their booking's day. */
export async function purchasePairItems(
  db: Db | Tx,
  adminId: string,
  from: FinanceDate,
  to: FinanceDate,
): Promise<AccountantReportItem[]> {
  const rows = await db
    .select({
      proposalId: financeProposals.id,
      adminId: financeProposals.adminId,
      origin: financeProposals.origin,
      edited: financeProposals.edited,
      lines: financeProposals.lines,
      entryId: financeEntries.id,
      entryNumber: financeEntries.number,
      entryDate: financeEntries.entryDate,
      line: {
        id: financeBankLines.id,
        adminId: financeBankLines.adminId,
        bankAccountId: financeBankLines.bankAccountId,
        bookingDate: financeBankLines.bookingDate,
        amount: financeBankLines.amount,
        currency: financeBankLines.currency,
        counterpartyName: financeBankLines.counterpartyName,
        counterpartyIban: financeBankLines.counterpartyIban,
        description: financeBankLines.description,
        endToEndId: financeBankLines.endToEndId,
        status: financeBankLines.status,
      },
    })
    .from(financeProposals)
    .innerJoin(financeEntries, eq(financeEntries.id, financeProposals.entryId))
    .innerJoin(financeBankLines, eq(financeBankLines.id, financeProposals.bankLineId))
    .where(
      and(
        eq(financeProposals.adminId, adminId),
        eq(financeProposals.status, 'posted'),
        eq(financeProposals.kind, 'bank'),
        isNull(financeEntries.reversesEntryId),
        sql`not exists (select 1 from finance_entries rev where rev.reverses_entry_id = ${financeEntries.id})`,
        gte(financeEntries.entryDate, from),
        lte(financeEntries.entryDate, to),
      ),
    )
    .orderBy(asc(financeEntries.entryDate), asc(financeEntries.number));
  if (rows.length === 0) return [];
  const charts = await loadPairCharts(db, [adminId]);
  const costs = rows.filter((r) => costShapeOf(r, r.line, charts));
  if (costs.length === 0) return [];

  const [docs, names] = await Promise.all([
    pairDocumentsByAmount(db, [adminId], [...new Set(costs.map((c) => c.line.amount))]).then((all) =>
      all.filter((d) => d.status === 'booked'),
    ),
    db
      .select({ code: financeAccounts.code, name: financeAccounts.name })
      .from(financeAccounts)
      .where(eq(financeAccounts.adminId, adminId)),
  ]);
  const answered =
    docs.length > 0
      ? new Set(
          (
            await db
              .select({
                dossierId: financePurchasePairs.dossierId,
                bankLineId: financePurchasePairs.bankLineId,
              })
              .from(financePurchasePairs)
              .where(
                and(
                  inArray(
                    financePurchasePairs.dossierId,
                    docs.map((d) => d.id),
                  ),
                  inArray(
                    financePurchasePairs.bankLineId,
                    costs.map((c) => c.line.id),
                  ),
                ),
              )
          ).map((r) => pairKey(r.dossierId, r.bankLineId)),
        )
      : new Set<string>();
  const nameOf = new Map(names.map((n) => [n.code, n.name]));
  const bankCodes = charts.bankLedgerCodes.get(adminId) ?? new Set<string>();

  const items: AccountantReportItem[] = [];
  for (const c of costs) {
    const facts = pairLineFacts(c.line);
    for (const doc of docs) {
      if (answered.has(pairKey(doc.id, c.line.id))) continue;
      const pair = purchasePairOf(facts, doc.facts);
      if (!pair) continue;
      items.push({
        kind: 'possibly_same_purchase',
        partyMatch: pair === 'party',
        entryId: c.entryId,
        entryNumber: c.entryNumber,
        entryDate: c.entryDate,
        bankLineId: c.line.id,
        amount: c.line.amount,
        lineCounterpartyName: c.line.counterpartyName?.slice(0, 200) ?? null,
        dossierId: doc.id,
        documentKind: doc.kind,
        counterpartyName: doc.facts.counterpartyName?.slice(0, 200) ?? null,
        invoiceNumber: doc.facts.invoiceNumber?.slice(0, 80) ?? null,
        documentDate: doc.facts.date,
      });
    }
    const origin = c.origin as DraftOrigin | null;
    if (origin?.kind !== 'answer' || !isCostAnswer(origin.answer) || c.edited) continue;
    const chart = charts.accounts.get(adminId);
    const costLine = c.lines.find((l) => {
      const account = chart?.get(l.accountCode);
      return !bankCodes.has(l.accountCode) && (account?.type === 'expense' || account?.type === 'asset');
    });
    if (!costLine) continue;
    items.push({
      kind: 'cost_answer',
      answer: origin.answer,
      entryId: c.entryId,
      entryNumber: c.entryNumber,
      entryDate: c.entryDate,
      bankLineId: c.line.id,
      accountCode: costLine.accountCode,
      accountName: (nameOf.get(costLine.accountCode) ?? costLine.accountCode).slice(0, 200),
      debit: costLine.debit,
      credit: costLine.credit,
      counterpartyName: c.line.counterpartyName?.slice(0, 200) ?? null,
      description: (c.line.description || '').slice(0, 200),
    });
  }
  return items;
}
