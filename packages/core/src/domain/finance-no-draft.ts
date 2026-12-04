/**
 * Why a `ready` dossier in Finance's To do has no draft booking yet (session minor 75): kept in its own file so
 * `domain/finance.ts` stays compact. Pure.
 */
import { z } from 'zod';
import { CurrencyCode } from './finance-types.js';

/** The account roles booking needs to draft an invoice, credit note or receipt. */
export const BookingAccountRole = z.enum([
  'receivables',
  'payables',
  'vat_payable',
  'vat_receivable',
  'vat_reverse_charge',
  'suspense',
]);
export type BookingAccountRole = z.infer<typeof BookingAccountRole>;

/**
 * Why a `ready` dossier in To do has no draft yet:
 * - `fx_rate`: the document is in another currency than the books' and needs an exchange rate (`wantsEcb` when waiting
 *   for the ECB's rate; `rateProblem` when the automatic rate made amounts too small or too large to book);
 * - `missing_role`: the business's chart lacks an account playing the role booking needs;
 * - `rejected`: the owner rejected the last draft and booking waits for them to propose a new one;
 * - `reversed`: the entry that booked this document was reversed;
 * - `credit_link`: a credit note's link to its invoice no longer fits;
 * - `kind`: the document's kind is still `other`;
 * - `amounts`: amounts are missing or negative on a credit note;
 * - `issue_date`: the document has no invoice date;
 * - `ai_unconfirmed`: AI-read suggestions still wait for confirmation;
 * - `drafting`: nothing stands in the way — the draft hasn't been made yet.
 */
export const FinanceNoDraftReason = z.discriminatedUnion('code', [
  z.object({
    code: z.literal('fx_rate'),
    currency: CurrencyCode,
    baseCurrency: CurrencyCode,
    wantsEcb: z.boolean().optional(),
    rateProblem: z.enum(['too_large', 'too_small']).optional(),
  }),
  z.object({
    code: z.literal('missing_role'),
    role: BookingAccountRole,
  }),
  z.object({ code: z.literal('rejected') }),
  z.object({ code: z.literal('reversed') }),
  z.object({ code: z.literal('credit_link') }),
  z.object({ code: z.literal('kind') }),
  z.object({ code: z.literal('amounts') }),
  z.object({ code: z.literal('issue_date') }),
  z.object({ code: z.literal('ai_unconfirmed') }),
  z.object({ code: z.literal('drafting') }),
]);
export type FinanceNoDraftReason = z.infer<typeof FinanceNoDraftReason>;
