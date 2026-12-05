/**
 * Who a purchase is from when its text doesn't say (session minor 98, Whombat finance.md “Who it is from”): the one-tap
 * suggestion Finance makes from the business's bank payment of the invoice or from the mail it came in, as To do's row
 * and the document's page show it. Kept in its own file so `domain/finance.ts` stays compact. Pure.
 */
import { z } from 'zod';
import {
  CurrencyCode,
  FinanceBankLineId,
  FinanceCounterpartyId,
  FinanceDate,
  MinorAmount,
} from './finance-types.js';

/** A supplier's name Finance suggests, and what it rests on. */
export const FinanceSupplierHint = z.object({
  /** The name a yes fills in. */
  name: z.string().min(1).max(200),
  /** The known supplier it names, when it names one. */
  counterpartyId: FinanceCounterpartyId.nullable(),
  /** What it rests on: the business's payment of this invoice, or the mail it came in (its sender's domain). */
  from: z.enum(['payment', 'mail']),
  /** For `payment`: the payment's day and amount (signed as the money moved), never its account. */
  payment: z
    .object({ bankLineId: FinanceBankLineId, day: FinanceDate, amount: MinorAmount, currency: CurrencyCode })
    .nullable(),
  /** For `mail`: the domain it came from, when that counts (`example.com`). */
  domain: z.string().max(253).nullable(),
});
export type FinanceSupplierHint = z.infer<typeof FinanceSupplierHint>;

/**
 * On a document that waits only because no supplier was read: Finance's suggestion (null when it has none), and
 * whether the supplier is all that is missing (To do then asks “Who is it from?”).
 */
export const FinanceWhoFrom = z.object({
  hint: FinanceSupplierHint.nullable(),
  onlySupplier: z.boolean(),
});
export type FinanceWhoFrom = z.infer<typeof FinanceWhoFrom>;
