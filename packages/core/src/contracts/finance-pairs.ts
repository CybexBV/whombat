/**
 * Finance's double check on costs (`finance.purchasePair`, session minor 67, release C2's check): the owner's answer to
 * a held pair of a cost booking and a purchase document with the same party and amount. *Different purchase* records
 * the pair with the facts it answered, so neither draft waits on it while those stay; *Same purchase* undoes the one
 * simple standalone cost booking (its draft is put aside, or its posted entry reversed in an open month) and drafts the
 * line's payment of the document when the document is booked and still open, or once it is booked. Owner only; no assistant form. Part of `financeEndpoints`, kept in a file
 * of its own so the Finance contract stays under the file-size cap.
 */
import { z } from 'zod';
import {
  FinanceAdministrationId,
  FinanceBankLineId,
  FinanceDossierId,
  FinanceEntryId,
  FinanceProposal,
  FinanceProposalId,
  PurchasePairAnswer,
} from '../domain/finance.js';
import { BurrowParam, endpoint } from './endpoint.js';

const B = z.object({ burrow: BurrowParam });
const P = '/burrows/:burrow/finance';
const ExpectedVersion = z.number().int().min(1);

/**
 * The owner's answer to a held pair, echoing the versions the row showed (the document's and its bank line's cost
 * booking's), so the command refuses (`stale`) when either changed.
 */
export const FinancePurchasePairBody = z.strictObject({
  administrationId: FinanceAdministrationId,
  dossierId: FinanceDossierId,
  dossierVersion: ExpectedVersion,
  bankLineId: FinanceBankLineId,
  cost: z.strictObject({ proposalId: FinanceProposalId, version: ExpectedVersion }),
  answer: PurchasePairAnswer,
});
export type FinancePurchasePairBody = z.infer<typeof FinancePurchasePairBody>;

export const FinancePurchasePairResult = z.object({
  /** *Same purchase*: the line's payment of the document, when the document is booked and still open. */
  payment: FinanceProposal.nullable(),
  /** *Same purchase* on a posted cost booking: the reversal's entry. */
  reversalEntryId: FinanceEntryId.nullable(),
  /**
   * *Same purchase* with a booked document that has nothing open for this payment (nothing at all, less than it, or
   * the other way): no payment is drafted, and the line waits for the owner.
   */
  paymentWaits: z.boolean().optional(),
  /**
   * *Same purchase* with a document not booked yet: the answer is kept, and when the document is booked the line's
   * payment of it is drafted (when it still waits and what is open takes it).
   */
  paymentWhenBooked: z.boolean().optional(),
});
export type FinancePurchasePairResult = z.infer<typeof FinancePurchasePairResult>;

export const financePairEndpoints = {
  purchasePair: endpoint({
    id: 'finance.purchasePair',
    method: 'POST',
    path: `${P}/purchase-pairs`,
    summary:
      'Say whether a payment booked as a cost and a document of the same supplier and amount are the same purchase (owner only, session minor 67).',
    params: B,
    body: FinancePurchasePairBody,
    response: FinancePurchasePairResult,
  }),
} as const;
