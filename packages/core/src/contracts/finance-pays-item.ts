/**
 * Finance's *Pays an invoice* picker and tap (`finance.bankPayItems`, `finance.bankPayItem`, session minor 37). Part
 * of `financeEndpoints`, kept in a file of its own so the Finance contract stays readable.
 */
import { z } from 'zod';
import { Count } from '../domain/common.js';
import {
  BankPayItemChoice,
  CurrencyCode,
  FinanceBankLine,
  FinanceBankLineId,
  FinanceDossierId,
  FinanceProposal,
  FinanceProposalId,
  MinorAmount,
} from '../domain/finance.js';
import { BurrowParam, endpoint, QueryBool } from './endpoint.js';

const B = z.object({ burrow: BurrowParam });
const P = '/burrows/:burrow/finance';
const ExpectedVersion = z.number().int().min(1);
const SEARCH_MAX = 100;

/**
 * Search query for the *Pays an invoice* picker (`finance.bankPayItems`, session minor 37). `receipts` (from
 * FINANCE_RECEIPTS_MINOR): only open receipt items whose open amount after pending drafts is what the line pays, for
 * *Add receipt*. `itemRef` (from FINANCE_RECEIPTS_MINOR): the item the owner came for (To do's invoice), listed first
 * whatever its rank while it can be picked.
 */
export const FinanceBankPayItemsQuery = z.object({
  q: z.string().trim().max(SEARCH_MAX).optional(),
  receipts: QueryBool.optional(),
  itemRef: z.string().min(1).max(140).optional(),
});
export type FinanceBankPayItemsQuery = z.infer<typeof FinanceBankPayItemsQuery>;

/** Open items the bank line moves toward zero, up to 20, ranked by matcher score, exact amount, due date. */
export const FinanceBankPayItems = z.object({
  bankLineId: FinanceBankLineId,
  /** The business's base currency that all amounts on the choices are in. */
  currency: CurrencyCode,
  /** The replaceable draft on the line as read, or null when the line has none; echoed back as `replacesDraft`. */
  currentDraft: z.object({ id: FinanceProposalId, version: ExpectedVersion }).nullable(),
  items: z.array(BankPayItemChoice).max(20),
  /** Total matching items before the 20-row cap. */
  total: Count,
});
export type FinanceBankPayItems = z.infer<typeof FinanceBankPayItems>;

/**
 * One tap in *Pays an invoice* (`finance.bankPayItem`, session minor 37, owner only): echoes what the picker showed so
 * the command verifies every fact inside the write lock and refuses when any changed rather than making a different
 * split silently.
 */
export const FinanceBankPayItemBody = z.strictObject({
  itemRef: z.string().min(1).max(140),
  side: z.enum(['receivable', 'payable']),
  dossierId: FinanceDossierId.nullable(),
  applied: MinorAmount,
  open: MinorAmount,
  replacesDraft: z.strictObject({ id: FinanceProposalId, version: ExpectedVersion }).nullable(),
});
export type FinanceBankPayItemBody = z.infer<typeof FinanceBankPayItemBody>;

export const FinanceBankPayItemAnswer = z.object({
  line: FinanceBankLine,
  proposal: FinanceProposal,
});
export type FinanceBankPayItemAnswer = z.infer<typeof FinanceBankPayItemAnswer>;

export const financePaysItemEndpoints = {
  bankPayItems: endpoint({
    id: 'finance.bankPayItems',
    method: 'GET',
    path: `${P}/bank/lines/:bankLineId/pay-items`,
    summary:
      'Open items a bank line can pay (credit notes waiting for a refund and receipts included), ranked for *Pays an invoice* (session minor 37).',
    params: B.extend({ bankLineId: FinanceBankLineId }),
    query: FinanceBankPayItemsQuery,
    response: FinanceBankPayItems,
  }),
  bankPayItem: endpoint({
    id: 'finance.bankPayItem',
    method: 'POST',
    path: `${P}/bank/lines/:bankLineId/pay-item`,
    summary:
      'Draft a bank-line payment against one open item (*Pays an invoice*, session minor 37), checking item, amounts and any replaced draft inside the write lock.',
    params: B.extend({ bankLineId: FinanceBankLineId }),
    body: FinanceBankPayItemBody,
    response: FinanceBankPayItemAnswer,
  }),
} as const;
