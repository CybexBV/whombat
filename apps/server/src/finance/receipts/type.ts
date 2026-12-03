/**
 * Typing a receipt (`finance.receiptType`, owner only, no assistant form): what the receipt prints becomes the
 * dossier's fields as the owner's, its VAT decided by the rules in `@whombat/core/finance` `receipts.ts`, and it is
 * drafted in the same command as any document (Finance's own draft). With a bank line, the line's payment of the
 * receipt is drafted too, as the owner's *Pays an invoice* (docs/decisions/finance.md, receipts with their payment).
 */
import {
  type FieldEvidence,
  type FinanceReceiptFacts,
  FinanceReceiptTypeBody,
  type ProposalLine,
} from '@whombat/core';
import {
  buildPaymentProposal,
  emptyInvoiceFields,
  normalizeInvoiceNumber,
  type OpenItemFacts,
  openReceiptDay,
  RECEIPT_FIELD_PATHS,
  receiptDecision,
  receiptFields,
  receiptParts,
  receiptVatGroups,
  withoutAiSuggestions,
} from '@whombat/core/finance';
import { and, asc, eq } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import { financeDocuments, financeDossierDocuments, financeDossiers } from '../../db/schema/index';
import { badRequest, conflict, notFound } from '../../lib/errors';
import { bankLineFacts } from '../booking/bank-lines';
import { draftFromDossier } from '../booking/dossiers';
import { bookingChart, postingBounds } from '../booking/facts';
import { lockPaysItemLine, storeLinePayment } from '../booking/pays-item';
import { dayIn } from '../dates';
import { expectVersion, letDraftGo, lockDossier } from '../documents/commands';
import { attach } from '../documents/intake';
import { counterpartyFor, linkWaitingCreditNotes } from '../documents/plan';
import { newDossierRow, saveDossier } from '../documents/save';
import type { DossierRow } from '../documents/views';
import { financeCommand, financeError, publishFinanceChanged } from '../module';
import type { ProposalRow } from '../views';
import { ensureReceiptAccount } from './accounts';
import { placedByOwner } from './intake';

const PARTS_REFUSED = {
  vat_over_total: 'The VAT is more than the total allows. Check the amounts on the receipt.',
  food_over_total: 'The food and drink is more than the whole bill. Check the amounts on the bill.',
} as const;

/** The dossier a typed receipt goes on: the one named, the one its document is in, or a new one for the document. */
async function receiptDossier(
  tx: Tx,
  ctx: ApplyContext,
  input: FinanceReceiptTypeBody,
): Promise<{ row: DossierRow; create: boolean; documentId: string | null }> {
  if (input.dossierId) {
    const row = await lockDossier(tx, ctx, input.dossierId);
    await expectVersion(tx, row, input.expectedVersion as number);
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
  if (inDossier) return { row: await lockDossier(tx, ctx, inDossier.id), create: false, documentId: doc.id };
  // Typed before Finance read it: the dossier is made here, and reading it later finds it in one and leaves it.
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
    if (!create) await letDraftGo(tx, ctx, row, ownerId);

    const typed = { ...input.receipt, shop: input.receipt.shop.trim() };
    const parts = receiptParts(typed);
    if (!parts.ok) throw badRequest(PARTS_REFUSED[parts.reason]);
    const decision = receiptDecision(typed, chart.administration.vatFiling ?? null);
    const fields = receiptFields(
      row.fields,
      typed,
      receiptVatGroups(parts.parts, decision.deductible),
      chart.administration.baseCurrency,
    );
    const bounds = (await postingBounds(tx, [adminId])).get(adminId);
    const late = openReceiptDay(typed.date, bounds?.closedMonths ?? new Set()) !== typed.date;
    const receipt: FinanceReceiptFacts = {
      ...typed,
      deductible: decision.deductible,
      checks: late ? [...decision.checks, 'late_month'] : decision.checks,
    };

    if (await ensureReceiptAccount(tx, ctx, chart, typed)) {
      await ctx.emit({
        type: 'finance.account_saved',
        kind: 'System',
        text: null,
        where: null,
        payload: { administrationId: adminId, version: chart.administration.version, added: 1, changed: 0 },
      });
      publishFinanceChanged(ctx, ownerId, adminId, ['accounts']);
      chart = await bookingChart(tx, ctx.burrow.id, adminId);
    }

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

    let proposal: ProposalRow | null = null;
    if (saved.row.status === 'ready') {
      const out = await draftFromDossier(tx, ctx, saved.row, 'rule');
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

    // A receipt that can't be drafted yet (it waits for a question) is kept; its payment is added once it can be.
    const payment =
      input.bankLineId && proposal
        ? await payReceipt(tx, ctx, {
            bankLineId: input.bankLineId,
            expectedDraft: input.expectedDraft ?? null,
            adminId,
            receipt: proposal,
            shop: typed.shop,
            total: typed.total,
            date: typed.date,
            ownerId,
          })
        : null;

    const [now] = await tx.select().from(financeDossiers).where(eq(financeDossiers.id, saved.row.id));
    return { dossier: now ?? saved.row, proposal, payment };
  },
});

/** The bank line's payment of a receipt just drafted: its item isn't in the journal until the receipt is booked. */
async function payReceipt(
  tx: Tx,
  ctx: ApplyContext,
  input: {
    bankLineId: string;
    expectedDraft: { id: string; version: number } | null;
    adminId: string;
    receipt: ProposalRow;
    shop: string;
    total: number;
    date: string;
    ownerId: string;
  },
): Promise<ProposalRow> {
  const { line, chart, bankAccountCode } = await lockPaysItemLine(
    tx,
    ctx,
    input.bankLineId,
    input.expectedDraft,
  );
  if (line.adminId !== input.adminId) throw badRequest('That bank line is in another business.');
  if (line.amount >= 0) throw conflict('Only money going out pays a receipt.');
  const payable = (l: ProposalLine) =>
    l.itemRef !== null && chart.byCode.get(l.accountCode)?.role === 'payables';
  const itemRef = input.receipt.lines.find(payable)?.itemRef;
  if (!itemRef) throw financeError('not_ready', 'This receipt has no open amount to pay.');
  const item: OpenItemFacts = {
    itemRef,
    side: 'payable',
    counterpartyId: input.receipt.counterpartyId,
    counterpartyName: input.shop,
    invoiceNumber: input.receipt.invoiceNumber,
    open: input.total,
    currency: chart.administration.baseCurrency,
    documentKind: 'receipt',
    documentDate: input.date,
  };
  const built = buildPaymentProposal({
    bankLine: bankLineFacts(line),
    bankAccountCode,
    item,
    accounts: chart.booking,
    baseCurrency: chart.administration.baseCurrency,
    fx: null,
  });
  if (!built.ok)
    throw financeError('proposal_problems', 'Whombat can’t make a booking from this line by itself.', {
      problems: [],
      missing: built.missing,
    });
  return (await storeLinePayment(tx, ctx, line, built, input.ownerId)).proposal;
}
