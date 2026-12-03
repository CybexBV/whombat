/**
 * *For your accountant*'s part of the double check on costs (from session minor 51), by the cost booking's day:
 *
 * - every pair the check holds now (a cost booking, pending or posted, and a document of the same party with exactly
 *   its amount, one of the two still a draft) and every such pair booked on both sides without the owner's
 *   *Different purchase* for that cost booking (`possibly_same_purchase`, `partyMatch` true, `held` while a draft
 *   waits);
 * - a posted cost booking and a booked document with only the amount in common (`partyMatch` false, a note that never
 *   held anything);
 * - each payment booked as a cost without a receipt and posted unedited, as `accountant.ts` reads unedited
 *   (`cost_answer`).
 *
 * A booking that carries the document itself is that document's booking, never a pair with it.
 */
import type { AccountantReportItem, DraftOrigin, FinanceDate } from '@whombat/core';
import { isCostAnswer, purchasePairOf } from '@whombat/core/finance';
import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeBankLines,
  financeEntries,
  financePostings,
  financeProposals,
} from '../../db/schema/index';
import {
  clearedKey,
  clearedPairs,
  costShapeOf,
  loadPairCharts,
  pairDocumentsByAmount,
  pairLineFacts,
} from '../booking/pairs';

const PENDING = ['draft', 'approved'] as const;

const lineCols = {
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
};

/** The pair and cost-answer items of one business over `[from, to]`, by their booking's day. */
export async function purchasePairItems(
  db: Db | Tx,
  adminId: string,
  from: FinanceDate,
  to: FinanceDate,
): Promise<AccountantReportItem[]> {
  const [posted, pending] = await Promise.all([
    db
      .select({
        proposalId: financeProposals.id,
        adminId: financeProposals.adminId,
        dossierId: financeProposals.dossierId,
        origin: financeProposals.origin,
        edited: financeProposals.edited,
        postingVersion: financePostings.proposalVersion,
        lines: financeProposals.lines,
        entryId: financeEntries.id,
        entryNumber: financeEntries.number,
        entryDate: financeEntries.entryDate,
        line: lineCols,
      })
      .from(financeProposals)
      .innerJoin(financeEntries, eq(financeEntries.id, financeProposals.entryId))
      .leftJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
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
      .orderBy(asc(financeEntries.entryDate), asc(financeEntries.number)),
    db
      .select({
        proposalId: financeProposals.id,
        adminId: financeProposals.adminId,
        dossierId: financeProposals.dossierId,
        lines: financeProposals.lines,
        entryDate: financeProposals.entryDate,
        line: lineCols,
      })
      .from(financeProposals)
      .innerJoin(financeBankLines, eq(financeBankLines.id, financeProposals.bankLineId))
      .where(
        and(
          eq(financeProposals.adminId, adminId),
          inArray(financeProposals.status, [...PENDING]),
          eq(financeProposals.kind, 'bank'),
          gte(financeProposals.entryDate, from),
          lte(financeProposals.entryDate, to),
        ),
      )
      .orderBy(asc(financeProposals.entryDate), asc(financeProposals.id)),
  ]);
  if (posted.length === 0 && pending.length === 0) return [];
  const charts = await loadPairCharts(db, [adminId]);
  const costs = [
    ...posted.map((r) => ({ ...r, isPosted: true as const })),
    ...pending.map((r) => ({
      ...r,
      isPosted: false as const,
      entryId: null,
      entryNumber: null,
      origin: null,
      edited: false,
      postingVersion: null,
    })),
  ].filter((r) => costShapeOf(r, r.line, charts));
  if (costs.length === 0) return [];

  const [docs, names] = await Promise.all([
    pairDocumentsByAmount(db, [adminId], [...new Set(costs.map((c) => c.line.amount))]),
    db
      .select({ code: financeAccounts.code, name: financeAccounts.name })
      .from(financeAccounts)
      .where(eq(financeAccounts.adminId, adminId)),
  ]);
  // Documents whose draft waits: held while a posted cost booking pairs with them.
  const waiting =
    docs.length > 0
      ? new Set(
          (
            await db
              .select({ dossierId: financeProposals.dossierId })
              .from(financeProposals)
              .where(
                and(
                  inArray(
                    financeProposals.dossierId,
                    docs.map((d) => d.id),
                  ),
                  isNotNull(financeProposals.dossierId),
                  inArray(financeProposals.status, [...PENDING]),
                ),
              )
          ).flatMap((r) => (r.dossierId ? [r.dossierId] : [])),
        )
      : new Set<string>();
  const cleared = await clearedPairs(
    db,
    docs.map((d) => d.id),
    costs.map((c) => c.line.id),
  );
  const nameOf = new Map(names.map((n) => [n.code, n.name]));
  const bankCodes = charts.bankLedgerCodes.get(adminId) ?? new Set<string>();

  const items: AccountantReportItem[] = [];
  for (const c of costs) {
    const facts = pairLineFacts(c.line);
    for (const doc of docs) {
      if (doc.id === c.dossierId || cleared.has(clearedKey(doc.id, c.line.id, c.proposalId))) continue;
      const pair = purchasePairOf(facts, doc.facts);
      if (!pair) continue;
      const documentBooked = doc.status === 'booked';
      // As the check holds: a cost draft against any live document, a document's draft against a posted cost.
      const held = !c.isPosted || (!documentBooked && waiting.has(doc.id));
      if (!held && !(c.isPosted && documentBooked)) continue;
      // An amount alone is a note on what both sides booked, never on a draft.
      if (pair === 'amount' && held) continue;
      items.push({
        kind: 'possibly_same_purchase',
        partyMatch: pair === 'party',
        held,
        entryId: c.entryId,
        entryNumber: c.entryNumber,
        entryDate: c.entryDate,
        bankLineId: c.line.id,
        amount: c.line.amount,
        lineCounterpartyName: c.line.counterpartyName?.slice(0, 200) ?? null,
        dossierId: doc.id,
        documentKind: doc.kind,
        documentBooked,
        counterpartyName: doc.facts.counterpartyName?.slice(0, 200) ?? null,
        invoiceNumber: doc.facts.invoiceNumber?.slice(0, 80) ?? null,
        documentDate: doc.facts.date,
      });
    }
    if (!c.isPosted) continue;
    const origin = c.origin as DraftOrigin | null;
    // Unedited as the rest of the report reads it: posted at its first version, never edited.
    const unedited = c.postingVersion === 1 && !c.edited;
    if (origin?.kind !== 'answer' || !isCostAnswer(origin.answer) || !unedited) continue;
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
