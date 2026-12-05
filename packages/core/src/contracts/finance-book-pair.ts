/**
 * An invoice and its payment booked in one tap (`finance.bookPair`, session minor 86, `FINANCE_PAYMENT_PAIRS_MINOR`,
 * owner only). To do offers it where a waiting payment and an invoice fit each other only (`FinanceTodoItem.pair`):
 * - with the invoice's draft (`proposal`), the invoice is booked as *Book* books it, then the payment against the open
 *   item that booking made, as *Pays an invoice* drafts it and *Book* books it;
 * - with an invoice booked already (`item`), only the payment.
 * One transaction: when any part refuses, nothing is booked. Part of `financeEndpoints`, kept in its own file so
 * `contracts/finance.ts` stays under the file-size cap.
 */
import { z } from 'zod';
import {
  FinanceBankLine,
  FinanceBankLineId,
  FinanceProposal,
  FinanceProposalId,
  MinorAmount,
} from '../domain/finance.js';
import { BurrowParam, endpoint } from './endpoint.js';

const B = z.object({ burrow: BurrowParam });
const P = '/burrows/:burrow/finance';

/** What the row showed, so the box books exactly that or refuses (`stale`). Give `proposal` or `item`, not both. */
export const FinanceBookPairBody = z.strictObject({
  /** The invoice's draft, while it isn't booked. */
  proposal: z.strictObject({ id: FinanceProposalId, expectedVersion: z.number().int().min(1) }).nullable(),
  /** Or the open item of an invoice booked already, with what was open on it. */
  item: z
    .strictObject({
      itemRef: z.string().min(1).max(140),
      side: z.enum(['receivable', 'payable']),
      open: MinorAmount,
    })
    .nullable(),
  /** One per tap: the same key again answers the first booking and books nothing more. */
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_-]{16,60}$/),
});
export type FinanceBookPairBody = z.infer<typeof FinanceBookPairBody>;

/** What the tap booked: the invoice (none when it was booked already) and its payment, and the bank line now. */
export const FinanceBookPairAnswer = z.object({
  invoice: FinanceProposal.nullable(),
  payment: FinanceProposal,
  line: FinanceBankLine,
});
export type FinanceBookPairAnswer = z.infer<typeof FinanceBookPairAnswer>;

export const financeBookPairEndpoints = {
  bookPair: endpoint({
    id: 'finance.bookPair',
    method: 'POST',
    path: `${P}/bank/lines/:bankLineId/book-pair`,
    summary:
      'Book a payment and the one invoice it pays in one step (owner only): the invoice’s draft first when it isn’t booked, then the payment; nothing when any part refuses.',
    params: B.extend({ bankLineId: FinanceBankLineId }),
    body: FinanceBookPairBody,
    response: FinanceBookPairAnswer,
  }),
} as const;
