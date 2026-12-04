/**
 * Finance's *Set aside* figure on the Overview (session minor `FINANCE_VAT_FILED_MINOR`): the VAT owed and the
 * provisional assessments the owner entered, less what was paid on them. It is money that belongs to the tax office,
 * never money that is free to spend. Kept in a file of its own, on the primitives only, so `domain/finance.ts` can name
 * it on the business figures without growing.
 */
import { z } from 'zod';
import { FinanceDate, MinorAmount, NonNegativeAmount } from './finance-types.js';

/** The assessments the owner can enter: corporate tax (a BV) or income tax (an eenmanszaak's owner). */
export const FinanceTaxAssessmentKind = z.enum(['vpb', 'income_tax']);
export type FinanceTaxAssessmentKind = z.infer<typeof FinanceTaxAssessmentKind>;

/**
 * What to set aside for one business, in the books' currency. Every part is what is still owed: what was paid already
 * is taken off, and a part paid in full (or a refund to come) counts as nothing.
 */
export const FinanceSetAside = z.object({
  /** The sum of the parts below: never negative. */
  amount: NonNegativeAmount,
  /** The VAT the books owe the tax office today, net of what was paid; null when VAT isn't counted for this business. */
  vat: NonNegativeAmount.nullable(),
  /** VAT to get back today (a refund the tax office still owes); not taken off the rest. */
  vatRefund: NonNegativeAmount,
  /** The provisional assessments the owner entered that aren't paid in full. */
  assessments: z
    .array(
      z.object({
        kind: FinanceTaxAssessmentKind,
        from: FinanceDate,
        to: FinanceDate,
        /** The assessment's amount as the owner entered it. */
        amount: MinorAmount,
        /** Paid on it: from the books' answers for corporate tax, as the owner entered it for income tax. */
        paid: MinorAmount,
        /** What is left to pay (never negative). */
        open: NonNegativeAmount,
      }),
    )
    .max(40),
});
export type FinanceSetAside = z.infer<typeof FinanceSetAside>;
