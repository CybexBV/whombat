/**
 * Finance's receipts with their payment and own money (session minor 62, stage 1c): typing a receipt
 * (`finance.receiptType`, which can also draft a bank line's payment of it) and answering how an open receipt or invoice
 * was paid when the bank shows no payment (`finance.itemAnswer`; many at once with `finance.itemAnswers` from session
 * minor 108, a supplier's invoices from minor 113). Owner only; no assistant form. Part of `financeEndpoints`, kept in a file of its own so the Finance
 * contract stays under the file-size cap.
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
  ItemAnswerMany,
  NonNegativeAmount,
} from '../domain/finance.js';
import { FINANCE_RECEIPT_GROUP_MAX } from '../domain/finance-receipt-types.js';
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

/**
 * One answer for many open receipts at once (from session minor 108, the receipts' group card), or a supplier's invoices
 * (from session minor 113, the invoices' card, which also sends `later`): each as To do showed it, answered as
 * `finance.itemAnswer` answers one, against its item and open amount.
 */
export const FinanceItemAnswersBody = z.strictObject({
  answer: ItemAnswerMany,
  items: z
    .array(
      z.strictObject({
        administrationId: FinanceAdministrationId,
        dossierId: FinanceDossierId,
        itemRef: z.string().min(1).max(140),
        open: NonNegativeAmount,
      }),
    )
    .min(1)
    .max(FINANCE_RECEIPT_GROUP_MAX)
    .refine((list) => new Set(list.map((i) => i.dossierId)).size === list.length, 'Each document once.'),
});
export type FinanceItemAnswersBody = z.infer<typeof FinanceItemAnswersBody>;

/** A receipt or invoice the group's answer couldn't take, with why: it keeps its own row. */
export const FinanceItemAnswerRefusal = z.object({
  dossierId: FinanceDossierId,
  code: z.string().max(60),
  reason: z.string().max(80).nullable(),
});
export type FinanceItemAnswerRefusal = z.infer<typeof FinanceItemAnswerRefusal>;

export const FinanceItemAnswersDone = z.object({
  /** Receipts or invoices answered. */
  done: z.number().int().min(0),
  /** Of those, the payments drafted (*own money*, *cash*): *Book all* books them. */
  drafted: z.number().int().min(0),
  refused: z.array(FinanceItemAnswerRefusal).max(FINANCE_RECEIPT_GROUP_MAX),
});
export type FinanceItemAnswersDone = z.infer<typeof FinanceItemAnswersDone>;

export const financeReceiptEndpoints = {
  receiptType: endpoint({
    id: 'finance.receiptType',
    method: 'POST',
    path: `${P}/receipts`,
    summary:
      'Type a receipt: its fields, VAT and what was bought, drafted as the owner’s, optionally with a bank line’s payment of it (owner only, session minor 62).',
    params: B,
    body: FinanceReceiptTypeBody,
    response: FinanceReceiptTypeAnswer,
  }),
  itemAnswer: endpoint({
    id: 'finance.itemAnswer',
    method: 'POST',
    path: `${P}/items/answer`,
    summary:
      'Say how an open receipt or invoice was paid when the bank shows no payment: own money, the business’s cash, not a receipt, later, or (from session minor 108) the business’s card (owner only, session minor 62).',
    params: B,
    body: FinanceItemAnswerBody,
    response: FinanceItemAnswerAnswer,
  }),
  itemAnswers: endpoint({
    id: 'finance.itemAnswers',
    method: 'POST',
    path: `${P}/items/answers`,
    summary:
      'Say how many open receipts were paid at once: the business card, own money or the business’s cash, or (from session minor 113) how a supplier’s invoices were paid, or later; each is checked and answered as its own answer is, and one that refuses is named (owner only, session minor 108).',
    params: B,
    body: FinanceItemAnswersBody,
    response: FinanceItemAnswersDone,
  }),
} as const;
