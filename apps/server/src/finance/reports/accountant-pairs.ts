/**
 * *For your accountant*'s part of the double check on costs (from session minor 67), by the cost booking's day:
 *
 * - every pair the check holds now (a cost booking, pending or posted, and a document of the same party with exactly
 *   its amount, one of the two still a draft) and every such pair booked on both sides without the owner's
 *   *Different purchase* for that cost booking and those facts (`possibly_same_purchase`, `partyMatch` true, `held`
 *   while a draft waits);
 * - a posted cost booking and a booked document with only the amount in common (`partyMatch` false, a note that never
 *   held anything; `partiesDiffer` when their parties are known to differ, rather than unknown);
 * - each payment booked as a cost without a receipt and posted (`cost_answer`), found by its origin whatever the owner
 *   made of it (a split across costs, part of it on a loan), with every line of its posting but the bank's; `edited`
 *   when it was posted from a later version, changed by hand or corrected after posting, as `accountant.ts` reads
 *   unedited. So is each refund from a supplier booked back on a cost (*A refund from a supplier*): booked without VAT,
 *   its credit note's VAT is the accountant's to check.
 *
 * A cost booking is any posting or draft that carries its bank line and books it on costs, whatever its kind. A booking
 * that carries the document itself is that document's booking, never a pair with it, and a booked document whose
 * payment another line made holds nothing and isn't listed against a cost.
 */
import type { AccountantReportItem, DraftOrigin, FinanceDate } from '@whombat/core';
import { isCostAnswer, pairParties, purchasePairOf } from '@whombat/core/finance';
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
  clearedPairs,
  costAnswerFacts,
  costShapeOf,
  ibanHoldersOf,
  isCleared,
  loadPairCharts,
  paidDocuments,
  pairDocumentsByAmount,
  pairLineFacts,
} from '../booking/pairs';

const PENDING = ['draft', 'approved'] as const;

const lineCols = {
  id: financeBankLines.id,
  burrowId: financeBankLines.burrowId,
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
          gte(financeProposals.entryDate, from),
          lte(financeProposals.entryDate, to),
        ),
      )
      .orderBy(asc(financeProposals.entryDate), asc(financeProposals.id)),
  ]);
  if (posted.length === 0 && pending.length === 0) return [];
  const charts = await loadPairCharts(db, [adminId]);
  // Costs without a receipt, by their origin: whatever the owner split them into, apart from the pairs' cost shape.
  const answers = posted.flatMap((r) => {
    const origin = r.origin as DraftOrigin | null;
    return origin?.kind === 'answer' && (isCostAnswer(origin.answer) || origin.answer === 'supplier_refund')
      ? [{ ...r, answer: origin.answer }]
      : [];
  });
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
  if (costs.length === 0 && answers.length === 0) return [];

  const [found, names, holders] = await Promise.all([
    costs.length > 0
      ? pairDocumentsByAmount(db, [adminId], [...new Set(costs.map((c) => c.line.amount))])
      : [],
    db
      .select({ code: financeAccounts.code, name: financeAccounts.name })
      .from(financeAccounts)
      .where(eq(financeAccounts.adminId, adminId)),
    ibanHoldersOf(
      db,
      costs.map((c) => c.line),
    ),
  ]);
  // A booked document whose payment another line made has its payment: not this cost.
  const { paid } = await paidDocuments(db, found);
  const docs = found.filter((d) => !paid.has(d.id));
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

  const items: AccountantReportItem[] = [];
  for (const c of costs) {
    const facts = pairLineFacts(c.line, holders);
    const answered = { proposalId: c.proposalId, answerFacts: costAnswerFacts(c.lines) };
    for (const doc of docs) {
      if (doc.id === c.dossierId || isCleared(cleared, doc, c.line.id, answered)) continue;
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
        partiesDiffer: pair === 'amount' && pairParties(facts, doc.facts) === 'different',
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
  }
  for (const c of answers) {
    // The whole posting but the payment's own bank line: every cost, and whatever else the owner split it into.
    const bankCode = charts.bankCodeOf.get(c.line.bankAccountId);
    const lines = c.lines.flatMap((l) =>
      l.accountCode === bankCode
        ? []
        : [
            {
              accountCode: l.accountCode,
              accountName: (nameOf.get(l.accountCode) ?? l.accountCode).slice(0, 200),
              debit: l.debit,
              credit: l.credit,
            },
          ],
    );
    if (lines.length === 0) continue;
    // Listed also when the owner changed it (VAT added, another account, a split), marked as changed: unedited as the
    // rest of the report reads it is posted at its first version and never edited.
    const unedited = c.postingVersion === 1 && !c.edited;
    items.push({
      kind: 'cost_answer',
      answer: c.answer,
      edited: !unedited,
      entryId: c.entryId,
      entryNumber: c.entryNumber,
      entryDate: c.entryDate,
      bankLineId: c.line.id,
      lines: lines.slice(0, 500),
      counterpartyName: c.line.counterpartyName?.slice(0, 200) ?? null,
      description: (c.line.description || '').slice(0, 200),
    });
  }
  return items;
}
