/**
 * Finance's receipts with their payment and own money (session minor 61, stage 1c): typing a receipt
 * (`finance.receiptType`, which can also draft a bank line's payment of it) and answering how an open receipt or invoice
 * was paid when the bank shows no payment (`finance.itemAnswer`). Owner only; no assistant form. Part of
 * `financeEndpoints`, kept in a file of its own so the Finance contract stays under the file-size cap.
 */
import { z } from 'zod';
import {
  FinanceAdministrationId,
  FinanceBankLineId,
  FinanceDocumentId,
  FinanceDossier,
  FinanceDossierId,
  FinanceProposal,
  FinanceProposalId,
  FinanceReceiptTyped,
  ItemAnswer,
  NonNegativeAmount,
} from '../domain/finance.js';
import { BurrowParam, endpoint } from './endpoint.js';

const B = z.object({ burrow: BurrowParam });
const P = '/burrows/:burrow/finance';
const ExpectedVersion = z.number().int().min(1);

/**
 * A typed receipt: on a receipt dossier (`dossierId` with `expectedVersion`) or on a document just uploaded
 * (`documentId`, its dossier made when intake hasn't yet). With `bankLineId` the line's payment of the receipt is
 * drafted in the same command, replacing the line's draft as read (`expectedDraft`).
 */
export const FinanceReceiptTypeBody = z
  .strictObject({
    administrationId: FinanceAdministrationId,
    dossierId: FinanceDossierId.optional(),
    expectedVersion: ExpectedVersion.optional(),
    documentId: FinanceDocumentId.optional(),
    receipt: FinanceReceiptTyped,
    bankLineId: FinanceBankLineId.optional(),
    expectedDraft: z.strictObject({ id: FinanceProposalId, version: ExpectedVersion }).nullable().optional(),
  })
  .refine((b) => (b.dossierId ? b.expectedVersion !== undefined && !b.documentId : !!b.documentId), {
    message: 'Name either a dossier with its version or a document',
  });
export type FinanceReceiptTypeBody = z.infer<typeof FinanceReceiptTypeBody>;

export const FinanceReceiptTypeAnswer = z.object({
  dossier: FinanceDossier,
  /** The receipt's draft, when it could be made. */
  proposal: FinanceProposal.nullable(),
  /** The bank line's payment of the receipt, with `bankLineId`. */
  payment: FinanceProposal.nullable(),
});
export type FinanceReceiptTypeAnswer = z.infer<typeof FinanceReceiptTypeAnswer>;

/**
 * How an open receipt or invoice was paid (To do kind `item`): echoes the item and the open amount the row showed, so
 * the command refuses (`stale`) when either changed.
 */
export const FinanceItemAnswerBody = z.strictObject({
  administrationId: FinanceAdministrationId,
  dossierId: FinanceDossierId,
  itemRef: z.string().min(1).max(140),
  answer: ItemAnswer,
  open: NonNegativeAmount,
  /** Fuel paid with own money: keep the receipt's VAT in the return. */
  keepVat: z.boolean().optional(),
});
export type FinanceItemAnswerBody = z.infer<typeof FinanceItemAnswerBody>;

export const FinanceItemAnswerAnswer = z.object({
  /** The payment draft (*own money*, *cash*); null for *Not a receipt* and *Later*. */
  proposal: FinanceProposal.nullable(),
});
export type FinanceItemAnswerAnswer = z.infer<typeof FinanceItemAnswerAnswer>;

export const financeReceiptEndpoints = {
  receiptType: endpoint({
    id: 'finance.receiptType',
    method: 'POST',
    path: `${P}/receipts`,
    summary:
      'Type a receipt: its fields, VAT and what was bought, drafted as the owner’s, optionally with a bank line’s payment of it (owner only, session minor 61).',
    params: B,
    body: FinanceReceiptTypeBody,
    response: FinanceReceiptTypeAnswer,
  }),
  itemAnswer: endpoint({
    id: 'finance.itemAnswer',
    method: 'POST',
    path: `${P}/items/answer`,
    summary:
      'Say how an open receipt or invoice was paid when the bank shows no payment: own money, the business’s cash, not a receipt, or later (owner only, session minor 61).',
    params: B,
    body: FinanceItemAnswerBody,
    response: FinanceItemAnswerAnswer,
  }),
} as const;
