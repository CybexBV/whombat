/**
 * Typing a receipt (`finance.receiptType`, owner only, no assistant form): what the receipt prints becomes the
 * dossier's fields as the owner's, its VAT decided by the rules in `@whombat/core/finance` `receipts.ts`, and it is
 * drafted in the same command as any document (Finance's own draft). With a bank line, the line is saved on the
 * receipt's facts and its payment of the receipt follows the receipt's draft (`follow.ts`), as the owner's *Pays an
 * invoice* (docs/decisions/finance.md, receipts with their payment).
 */
import {
  type FieldEvidence,
  type FinanceReceiptFacts,
  FinanceReceiptTypeBody,
  type VatFiling,
} from '@whombat/core';
import {
  emptyInvoiceFields,
  normalizeInvoiceNumber,
  openReceiptDay,
  RECEIPT_FIELD_PATHS,
  receiptDecision,
  receiptFields,
  receiptParts,
  receiptShopCountry,
  receiptVatFiling,
  receiptVatGroups,
  shopAbroadByEvidence,
  withoutAiSuggestions,
} from '@whombat/core/finance';
import { and, asc, eq } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import { financeDocuments, financeDossierDocuments, financeDossiers } from '../../db/schema/index';
import { notFound } from '../../lib/errors';
import { draftFromDossier } from '../booking/dossiers';
import { bookingChart, postingBounds } from '../booking/facts';
import { lockPaysItemLine } from '../booking/pays-item';
import { dayIn } from '../dates';
import { expectVersion, letDraftGo, lockDossier } from '../documents/commands';
import { attach } from '../documents/intake';
import { counterpartyFor, linkWaitingCreditNotes } from '../documents/plan';
import { documentFormat } from '../documents/read';
import { newDossierRow, saveDossier } from '../documents/save';
import type { DossierRow } from '../documents/views';
import { financeCommand, publishFinanceChanged } from '../module';
import { receiptArrival } from '../vat-filing/late';
import { loadAdminVatSchemes } from '../vat-schemes';
import type { ProposalRow } from '../views';
import { ensureReceiptAccount } from './accounts';
import { followReceiptPayment, paymentWaitsOn } from './follow';
import { heldRefusal, lineHolder, lineStillOpen } from './holds';
import { placedByOwner } from './intake';
import { receiptRefusal } from './refusals';

/** Whether the document is a PDF Finance hasn't read yet (not in a dossier, its text not kept). */
export async function unreadPdf(
  db: Pick<Tx, 'select'>,
  burrowId: string,
  documentId: string,
): Promise<boolean> {
  const [doc] = await db
    .select({
      mediaType: financeDocuments.mediaType,
      originalName: financeDocuments.originalName,
      textExtracted: financeDocuments.textExtracted,
    })
    .from(financeDocuments)
    .where(and(eq(financeDocuments.id, documentId), eq(financeDocuments.burrowId, burrowId)));
  return !!doc && !doc.textExtracted && documentFormat(doc) === 'pdf';
}

/** The dossier a typed receipt goes on: the one named, the one its document is in, or a new one for the document. */
async function receiptDossier(
  tx: Tx,
  ctx: ApplyContext,
  input: FinanceReceiptTypeBody,
): Promise<{ row: DossierRow; create: boolean; documentId: string | null }> {
  if (input.dossierId) {
    const row = await lockDossier(tx, ctx, input.dossierId);
    await expectVersion(tx, row, input.expectedVersion as number);
    if (row.kind !== 'receipt') throw receiptRefusal('not_a_receipt');
    const [doc] = await tx
      .select({ id: financeDossierDocuments.documentId })
      .from(financeDossierDocuments)
      .where(eq(financeDossierDocuments.dossierId, row.id))
      .orderBy(asc(financeDossierDocuments.createdAt))
      .limit(1);
    return { row, create: false, documentId: doc?.id ?? null };
  }
  const documentId = input.documentId as string;
  const [doc] = await tx
    .select({ id: financeDocuments.id })
    .from(financeDocuments)
    .where(and(eq(financeDocuments.id, documentId), eq(financeDocuments.burrowId, ctx.burrow.id)))
    .for('update');
  if (!doc) throw notFound('Document');
  const [inDossier] = await tx
    .select({ id: financeDossierDocuments.dossierId })
    .from(financeDossierDocuments)
    .where(eq(financeDossierDocuments.documentId, doc.id))
    .limit(1);
  if (inDossier) {
    // The same file uploaded again lands on the document Finance has. Its dossier is taken only while nobody typed,
    // booked or paid it yet; else this would type over a receipt another line pays.
    const row = await lockDossier(tx, ctx, inDossier.id);
    if (
      row.kind !== 'receipt' ||
      row.receipt !== null ||
      row.status === 'booked' ||
      (await paymentWaitsOn(tx, ctx.burrow.id, row))
    )
      throw receiptRefusal('already_in_finance');
    return { row, create: false, documentId: doc.id };
  }
  // A PDF is typed once it was read (the route reads it first): what it says of its shop decides its VAT, and
  // reading finds a document in a dossier only to keep its text. A photo has nothing to read: its dossier is made here.
  if (await unreadPdf(tx, ctx.burrow.id, doc.id)) throw receiptRefusal('still_reading');
  return {
    row: newDossierRow(ctx, { kind: 'receipt', fields: emptyInvoiceFields() }),
    create: true,
    documentId: doc.id,
  };
}

export const financeReceiptType = financeCommand({
  name: 'finance_receipt_type',
  schema: FinanceReceiptTypeBody,
  async apply(
    tx,
    ctx,
    input,
    { ownerId },
  ): Promise<{ dossier: DossierRow; proposal: ProposalRow | null; payment: ProposalRow | null }> {
    const adminId = input.administrationId;
    let chart = await bookingChart(tx, ctx.burrow.id, adminId);
    const { row, create, documentId } = await receiptDossier(tx, ctx, input);
    if (input.bankLineId) {
      // The line is checked now, under the write lock: a tab that showed another draft on it is refused as stale.
      const { line } = await lockPaysItemLine(tx, ctx, input.bankLineId, input.expectedDraft ?? null);
      if (line.adminId !== adminId) throw receiptRefusal('line_other_business');
      if (line.amount >= 0) throw receiptRefusal('line_money_in');
      // One line, one receipt: a live receipt saved on it keeps it, also while its payment waits for its draft.
      const holder = await lineHolder(tx, ctx.burrow.id, line.id, row.id);
      if (holder) throw heldRefusal(holder);
      // A receipt added to another line that can still pay it, or another line is paying already, stays with it.
      const other = row.receipt?.bankLineId;
      if (
        !create &&
        other !== line.id &&
        ((other && (await lineStillOpen(tx, other))) || (await paymentWaitsOn(tx, ctx.burrow.id, row)))
      )
        throw receiptRefusal('receipt_on_other_line');
    }
    if (!create) await letDraftGo(tx, ctx, row, ownerId);

    // The currency is the one the owner confirmed or picked, else the one reading found on the receipt; never guessed.
    // A receipt in another currency stays in it: its amounts are typed in it (with its own decimals), its VAT is never
    // deducted here, and its rate is given where every other document's is (its page, *Propose booking*).
    const currency = input.receipt.currency ?? row.fields.currency ?? null;
    if (!currency) throw receiptRefusal('currency_needed');
    const typed = { ...input.receipt, shop: input.receipt.shop.trim(), currency };
    const parts = receiptParts(typed);
    if (!parts.ok) throw receiptRefusal(parts.reason);
    const base = chart.administration.baseCurrency;
    // A shop the receipt itself places abroad (its VAT id or address) charged no Dutch VAT, whatever was ticked; the
    // owner corrects what was read on the receipt's page when that is wrong.
    const abroad = currency !== base || shopAbroadByEvidence(receiptShopCountry(row.fields));
    // Its VAT follows the business's VAT scheme on the receipt's own day: none is deducted on a KOR or exempt day.
    const filing = receiptVatFiling(
      await loadAdminVatSchemes(tx, chart.administration),
      typed.date,
      (chart.administration.vatFiling as VatFiling | null) ?? null,
    );
    const decision = receiptDecision(typed, filing, abroad);
    const fields = receiptFields(
      row.fields,
      typed,
      receiptVatGroups(parts.parts, decision.deductible),
      currency,
    );
    const bounds = (await postingBounds(tx, [adminId])).get(adminId);
    const day = openReceiptDay(typed.date, bounds?.closedMonths ?? new Set());
    // A retyped receipt keeps the line it was added to; *Add receipt* names its line.
    const bankLineId = input.bankLineId ?? (row.kind === 'receipt' ? row.receipt?.bankLineId : undefined);
    const receipt: FinanceReceiptFacts = {
      ...typed,
      deductible: decision.deductible,
      checks: day !== typed.date ? [...decision.checks, 'late_month'] : decision.checks,
      ...(bankLineId ? { bankLineId } : {}),
    };

    if (await ensureReceiptAccount(tx, ctx, chart, typed, day, ownerId))
      chart = await bookingChart(tx, ctx.burrow.id, adminId);

    // The receipt's lines and VAT are what the owner typed; what reading found of them goes.
    const evidence: Record<string, FieldEvidence> = Object.fromEntries(
      Object.entries(row.evidence).filter(
        ([path]) => !/^(lines|vat\.|dueDate|creditedInvoiceNumber)/.test(path),
      ),
    );
    for (const path of RECEIPT_FIELD_PATHS)
      evidence[path] = { source: 'person', documentId, page: null, path: null, text: null };

    const next: DossierRow = {
      ...row,
      kind: 'receipt',
      fields,
      evidence,
      counterpartyId: await counterpartyFor(tx, ctx, 'receipt', fields),
      invoiceNumberNorm: normalizeInvoiceNumber(fields.invoiceNumber),
      adminId,
      routing: placedByOwner(adminId),
      problem: null,
      receipt,
      // What AI suggested is settled: the owner typed the receipt with it in view.
      aiRead: row.aiRead ? withoutAiSuggestions(row.aiRead) : null,
      version: create ? 1 : row.version + 1,
    };
    const saved = await saveDossier(tx, ctx, next, {
      ownerId,
      plan: { today: dayIn(ctx.now, ctx.burrow.timeZone), promote: true, duplicates: 'recheck' },
      settled: { by: ctx.actor.id, answer: { fields: true } },
      ...(create ? { create: true } : { from: row.adminId }),
    });
    if (create && documentId) await attach(tx, ctx, saved.row.id, documentId, 'original');
    await linkWaitingCreditNotes(tx, ctx, saved.row);
    // Typed only after the VAT return of the day it books on was marked filed, it reached the books today and is booked
    // as a late purchase, leaving that return as filed.
    const arrivedOn = await receiptArrival(
      tx,
      adminId,
      day,
      dayIn(ctx.now, ctx.burrow.timeZone),
      saved.row.arrivedOn,
    );
    const typedRow =
      arrivedOn === saved.row.arrivedOn
        ? saved.row
        : ((
            await tx
              .update(financeDossiers)
              .set({ arrivedOn })
              .where(eq(financeDossiers.id, saved.row.id))
              .returning()
          )[0] ?? saved.row);

    let proposal: ProposalRow | null = null;
    if (typedRow.status === 'ready') {
      const out = await draftFromDossier(tx, ctx, typedRow, 'rule');
      if ('proposal' in out) {
        proposal = out.proposal;
        await ctx.emit({
          type: 'finance.drafts_made',
          kind: 'System',
          text: null,
          where: null,
          payload: {
            source: 'dossiers',
            administrationIds: [adminId],
            proposalIds: [proposal.id],
            drafts: 1,
            skipped: 0,
          },
        });
        publishFinanceChanged(ctx, ownerId, adminId, ['proposals', 'dossiers']);
      }
    }

    // The line's payment follows the receipt's draft: drafted now when the receipt was, else once it is (a question
    // answered, a rate given), by the same step (`follow.ts`).
    let payment: ProposalRow | null = null;
    if (bankLineId) {
      payment = await followReceiptPayment(tx, ctx, saved.row.id, ownerId, input.expectedDraft?.id ?? null);
      if (proposal && input.bankLineId && !payment)
        throw receiptRefusal('no_payment', { problems: [], missing: [] });
      publishFinanceChanged(ctx, ownerId, adminId, ['bank', 'proposals']);
    }

    const [now] = await tx.select().from(financeDossiers).where(eq(financeDossiers.id, saved.row.id));
    return { dossier: now ?? saved.row, proposal, payment };
  },
});
