/**
 * Where a Finance document stands (session minor 114, `FINANCE_DOCUMENT_STANDING_MINOR`): what its page says in one plain
 * sentence at the top, from facts the box knows exactly. `item` on `finance.dossiersGet` is a booked invoice's or
 * receipt's money: what is still open on it, how and when it was paid, the question how it was paid while it asks (as
 * To do's row asks it) and the payment one press books with it. Part of `financeEndpoints`' answers, kept in its own
 * file so `contracts/finance.ts` stays under the file-size cap.
 */
import { z } from 'zod';
import { CurrencyCode, FinanceDate, FinanceTodoPair, NonNegativeAmount } from '../domain/finance.js';
import { FinanceItemAsk } from '../domain/finance-receipt-types.js';

/** How a paid document's last payment was booked: from the bank, the owner's own money, the cash box, or otherwise. */
export const FinanceDossierPaidBy = z.enum(['bank', 'own_money', 'cash', 'other']);
export type FinanceDossierPaidBy = z.infer<typeof FinanceDossierPaidBy>;

/** A booked invoice's or receipt's money, as its page says it (`finance.dossiersGet`'s `item`, from minor 114). */
export const FinanceDossierItem = z.object({
  /** Who pays whom: the business is owed it (a sale) or owes it (a purchase, a receipt). */
  side: z.enum(['receivable', 'payable']),
  /** What is still open on it after the payments waiting as drafts, in the books' currency: 0 once nothing is left. */
  open: NonNegativeAmount,
  currency: CurrencyCode,
  /** Whether a payment of what is open waits as a draft (in To do's *Ready*, or one *Book all* books). */
  paymentDrafted: z.boolean(),
  /** Paid in full: the day its last payment went (a card payment's own day) and how it was booked. Null while open. */
  paid: z.object({ on: FinanceDate, by: FinanceDossierPaidBy }).nullable(),
  /** While it asks how it was paid: the question as To do's row asks it, with its answers and a payment that may be it. */
  ask: FinanceItemAsk.nullable(),
  /** The payment one press books with it, when the two fit only each other (as To do's row offers it). */
  pair: FinanceTodoPair.nullable(),
});
export type FinanceDossierItem = z.infer<typeof FinanceDossierItem>;
