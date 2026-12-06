/**
 * Finance quick answers and the "For your accountant" report contracts (session minor 40, release C1):
 * - `FinanceBankAnswerBody` (extends release B's `own_transfer` with `vat`, `vpb`, `payroll`, `current_account`,
 *   `for_accountant` and `decide_later`; owner only, no assistant form);
 * - `finance.bankAnswers` (ordered quick-answer choices, period pickers, payroll rooms and current-account preview);
 * - `finance.reportsAccountant` (the "For your accountant" list for a period).
 */
import { z } from 'zod';
import {
  AccountCode,
  FinanceAdministrationId,
  FinanceBankLineId,
  FinanceDate,
  FinanceProposalId,
  PayrollPart,
  PayrollPeriod,
  PeriodKey,
} from '../domain/finance.js';
import { FinanceAccountantReport, FinanceBankAnswers } from '../domain/finance-answers.js';
import { CustomerPaidVat } from '../domain/finance-payment-rules.js';
import { isCalendarDate } from '../finance/periods.js';
import { BurrowParam, endpoint } from './endpoint.js';

const B = z.object({ burrow: BurrowParam });
const P = '/burrows/:burrow/finance';
const ExpectedVersion = z.number().int().min(1);
const ExpectedDraft = z.strictObject({ id: FinanceProposalId, version: ExpectedVersion }).nullable();

const FiscalYearSpan = z
  .strictObject({ from: FinanceDate, to: FinanceDate })
  .refine(
    (fy) => isCalendarDate(fy.from) && isCalendarDate(fy.to) && fy.from <= fy.to,
    'Fiscal year end must be a valid date on or after its start',
  );

/**
 * Quick answers on a bank line (from FINANCE_FORMS_MINOR for `own_transfer`; extended at FINANCE_ANSWERS_MINOR with
 * `vat`, `vpb`, `payroll`, `current_account`, `for_accountant` and `decide_later`, at FINANCE_EENMANSZAAK_MINOR with
 * `money_to_you` and `money_from_you`, and at FINANCE_COST_ANSWERS_MINOR with `receipt_lost` and `no_receipt_kind`).
 * Owner only; no assistant form.
 */
export const FinanceBankAnswerBody = z.discriminatedUnion('answer', [
  z.strictObject({
    answer: z.literal('own_transfer'),
    expectedDraft: ExpectedDraft,
  }),
  z.strictObject({
    answer: z.literal('vat'),
    vatPeriod: PeriodKey,
    expectedDraft: ExpectedDraft,
  }),
  z.strictObject({
    answer: z.literal('vpb'),
    fiscalYear: FiscalYearSpan,
    expectedDraft: ExpectedDraft,
  }),
  z.strictObject({
    answer: z.literal('payroll'),
    part: PayrollPart,
    period: PayrollPeriod,
    expectedDraft: ExpectedDraft,
  }),
  z.strictObject({
    answer: z.literal('money_to_you'),
    expectedDraft: ExpectedDraft,
  }),
  z.strictObject({
    answer: z.literal('money_from_you'),
    expectedDraft: ExpectedDraft,
  }),
  z.strictObject({
    answer: z.literal('current_account'),
    expectedDraft: ExpectedDraft,
  }),
  z.strictObject({
    answer: z.literal('for_accountant'),
    expectedDraft: ExpectedDraft,
  }),
  z.strictObject({
    answer: z.literal('decide_later'),
    expectedDraft: ExpectedDraft,
  }),
  // From session minor 68: the payment was a cost without a receipt. Without `accountCode`, the account this party's
  // bookings usually go to.
  z.strictObject({
    answer: z.literal('receipt_lost'),
    accountCode: AccountCode.optional(),
    expectedDraft: ExpectedDraft,
  }),
  z.strictObject({
    answer: z.literal('no_receipt_kind'),
    accountCode: AccountCode.optional(),
    expectedDraft: ExpectedDraft,
  }),
  // From session minor 107: money in. A customer paid an invoice that isn't in Whombat, at the VAT rate the owner names
  // (`unknown` goes to the accountant), or a supplier refunded, back on a cost category without VAT.
  z.strictObject({
    answer: z.literal('customer_paid'),
    vatRate: CustomerPaidVat,
    expectedDraft: ExpectedDraft,
  }),
  z.strictObject({
    answer: z.literal('supplier_refund'),
    accountCode: AccountCode.optional(),
    expectedDraft: ExpectedDraft,
  }),
]);
export type FinanceBankAnswerBody = z.infer<typeof FinanceBankAnswerBody>;

export const FinanceAccountantReportQuery = z.object({
  administrationId: FinanceAdministrationId,
  from: FinanceDate,
  to: FinanceDate,
});
export type FinanceAccountantReportQuery = z.infer<typeof FinanceAccountantReportQuery>;

export const financeAnswerEndpoints = {
  bankAnswers: endpoint({
    id: 'finance.bankAnswers',
    method: 'GET',
    path: `${P}/bank/lines/:bankLineId/answers`,
    summary:
      'Ordered quick answers for a bank line with period pickers, payroll rooms and current-account balance preview (session minor 40).',
    params: B.extend({ bankLineId: FinanceBankLineId }),
    response: FinanceBankAnswers,
  }),
  reportsAccountant: endpoint({
    id: 'finance.reportsAccountant',
    method: 'GET',
    path: `${P}/reports/accountant`,
    summary:
      'The list for your accountant over a period: open suspense lines, tax, payroll and current-account answers, look-alikes, anomalies and gaps (session minor 40).',
    params: B,
    query: FinanceAccountantReportQuery,
    response: FinanceAccountantReport,
  }),
} as const;
