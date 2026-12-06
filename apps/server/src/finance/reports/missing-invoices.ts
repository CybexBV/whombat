/**
 * “Missing invoices” (docs/architecture/finance.md, “Payment groups and rules”): payments to suppliers that send
 * invoices, in a business over a span, that have no invoice. One still waiting past its two weeks, one the owner said
 * has none (*There is no invoice*, a cost answer) and one set aside on suspense (*For my accountant*, or *Decide later*
 * where the owner keeps the books). The accountant's package reads it; a payment still inside its two weeks isn't
 * missing yet.
 */
import type { FinanceDate, FinanceMissingInvoice } from '@whombat/core';
import { invoiceAsksOn, isCostAnswer } from '@whombat/core/finance';
import { and, asc, eq, gte, inArray, lt, lte } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeBankLines, financeProposals } from '../../db/schema/index';
import { invoiceSenderFor, invoiceSendersOf } from '../booking/payment-facts';
import { answerFacts } from '../booking/same-way';

type Reader = Db | Tx;

/** The most a list carries. */
const MISSING_MAX = 2000;

export async function missingInvoices(
  db: Reader,
  burrowId: string,
  administrationId: string,
  from: FinanceDate,
  to: FinanceDate,
  today: FinanceDate,
): Promise<FinanceMissingInvoice[]> {
  const senders = await invoiceSendersOf(db, burrowId, [administrationId]);
  if (senders.length === 0) return [];
  const rows = await db
    .select({ line: financeBankLines, origin: financeProposals.origin, status: financeProposals.status })
    .from(financeBankLines)
    .leftJoin(financeProposals, eq(financeProposals.id, financeBankLines.proposalId))
    .where(
      and(
        eq(financeBankLines.burrowId, burrowId),
        eq(financeBankLines.adminId, administrationId),
        inArray(financeBankLines.status, ['new', 'proposed', 'booked']),
        lt(financeBankLines.amount, 0),
        gte(financeBankLines.bookingDate, from),
        lte(financeBankLines.bookingDate, to),
      ),
    )
    .orderBy(asc(financeBankLines.bookingDate), asc(financeBankLines.id));
  const theirs = rows.flatMap((r) => {
    const sender = invoiceSenderFor(senders, r.line);
    return sender ? [{ ...r, sender }] : [];
  });
  const waiting = theirs.filter((r) => r.line.status === 'new' && invoiceAsksOn(r.line.bookingDate) <= today);
  const fits = await answerFacts(
    db,
    burrowId,
    administrationId,
    waiting.map((r) => r.line),
  );
  const out: FinanceMissingInvoice[] = [];
  for (const r of theirs) {
    let state: FinanceMissingInvoice['state'] | null = null;
    if (r.line.status === 'new') {
      if (invoiceAsksOn(r.line.bookingDate) <= today && !fits.get(r.line.id)?.documentFits) state = 'waiting';
    } else if (r.origin?.kind === 'answer' && r.status !== 'superseded' && r.status !== 'rejected') {
      if (isCostAnswer(r.origin.answer)) state = 'no_invoice';
      else if (r.origin.answer === 'for_accountant' || r.origin.answer === 'decide_later')
        state = 'for_accountant';
    }
    if (!state) continue;
    out.push({
      bankLineId: r.line.id,
      administrationId,
      bookingDate: r.line.bookingDate,
      amount: r.line.amount,
      currency: r.line.currency,
      name: r.sender.name.slice(0, 200),
      state,
    });
    if (out.length >= MISSING_MAX) break;
  }
  return out;
}
