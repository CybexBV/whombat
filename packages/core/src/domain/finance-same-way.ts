/**
 * The obvious answer to a bank line and the same answer for the rest (session minor 100,
 * `FINANCE_SAME_WAY_MINOR`; Whombat finance.md, “Quick answers”). Kept in its own file so `domain/finance.ts` stays
 * compact. Pure.
 * - `FinanceSureAnswer`: what a payment's own words say beyond doubt (the tax office's reference, a refund's text, a
 *   salary month, the business's own account outside Finance), filled in, for To do's first button. A tax's answer
 *   Whombat books by itself (from `FINANCE_SURE_TAXES_MINOR`), and a net salary for the accountant and an own transfer
 *   (from `FINANCE_SALARY_TRANSFER_SURE_MINOR`); *Decide later*, a net salary a payroll run pays and a payment Whombat
 *   left wait for the owner's press. What the accountant books (dividend tax, payroll tax or a net salary without a
 *   payroll run) is the suspense answer with its tax or part and period.
 * - `FinanceSameWay`: after the owner answered one line, the other lines of that party that wait and may take the same
 *   answer, each with what its own words say (a tax's period).
 */
import { z } from 'zod';
import { FinanceBankLineId, FinanceDate, PeriodKey } from './finance-types.js';

const Month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
/** A payroll-tax return period: a month (`2027-03`) or four weeks (`2027-P01`). */
const PayrollReturnPeriod = z.string().regex(/^\d{4}-(0[1-9]|1[0-2]|P(0[1-9]|1[0-3]))$/);
const Code = z.string().regex(/^[A-Za-z0-9._-]{1,20}$/);

/**
 * A quick answer filled in from the line's own words, ready for `finance.bankAnswer`:
 * - `vat`: the VAT return of `vatPeriod`, paid or (`refund`) refunded;
 * - `payroll`: payroll tax of a return period read from the reference, or net salary of the month the line names;
 * - `vpb`: corporate tax of the fiscal year its reference names;
 * - `for_accountant` / `decide_later` with what the accountant books (`tax`) and its `period`: dividend tax withheld in
 *   a month, (from `FINANCE_PAYROLL_TAX_SURE_MINOR` 115) payroll tax of a return period that no payroll run in Whombat
 *   covers, or (from `FINANCE_SALARY_TRANSFER_SURE_MINOR` 118) the net salary of a month where no payroll runs in
 *   Whombat (`net_salary`, the part of the payroll it is, as the accountant books it with the wages). An app below
 *   those minors is sent no sure answer for such a line;
 * - `own_transfer` (from `FINANCE_SALARY_TRANSFER_SURE_MINOR` 118): money between the business and an account of its own
 *   that isn't in Finance, by the business's own name or a bank's savings product. Below that minor such a line gets no
 *   sure answer.
 */
export const FinanceSureAnswer = z.discriminatedUnion('answer', [
  z.object({ answer: z.literal('vat'), vatPeriod: PeriodKey, refund: z.boolean() }),
  z.object({
    answer: z.literal('payroll'),
    part: z.enum(['payroll_tax', 'net_salary']),
    period: PayrollReturnPeriod,
  }),
  z.object({ answer: z.literal('vpb'), fiscalYear: z.object({ from: FinanceDate, to: FinanceDate }) }),
  z
    .object({
      answer: z.enum(['for_accountant', 'decide_later']),
      tax: z.enum(['dividend_tax', 'payroll_tax', 'net_salary']),
      period: PayrollReturnPeriod,
    })
    // Dividend tax and a salary are a month's; payroll tax may be four weeks too.
    .refine((v) => v.tax === 'payroll_tax' || Month.safeParse(v.period).success, {
      path: ['period'],
      message: 'Only payroll tax may be four weeks.',
    }),
  z.object({ answer: z.literal('own_transfer') }),
]);
export type FinanceSureAnswer = z.infer<typeof FinanceSureAnswer>;

/**
 * The answer the owner gave one line, as the others take it. A tax's period and a salary's month aren't in it: each line
 * takes the one its own words name. The cost answers keep the account the owner picked.
 */
export const FinanceSameWayAnswer = z.discriminatedUnion('answer', [
  z.strictObject({ answer: z.literal('vat') }),
  z.strictObject({ answer: z.literal('vpb') }),
  z.strictObject({ answer: z.literal('payroll'), part: z.enum(['payroll_tax', 'net_salary']) }),
  z.strictObject({ answer: z.literal('own_transfer') }),
  z.strictObject({ answer: z.literal('money_to_you') }),
  z.strictObject({ answer: z.literal('money_from_you') }),
  z.strictObject({ answer: z.literal('current_account') }),
  z.strictObject({ answer: z.literal('for_accountant') }),
  z.strictObject({ answer: z.literal('decide_later') }),
  z.strictObject({ answer: z.literal('receipt_lost'), accountCode: Code }),
  z.strictObject({ answer: z.literal('no_receipt_kind'), accountCode: Code }),
]);
export type FinanceSameWayAnswer = z.infer<typeof FinanceSameWayAnswer>;

/** The most lines one offer lists and one yes answers; the rest wait for the next yes. */
export const FINANCE_SAME_WAY_MAX = 200;

/** The tax a tax office line is about, as its own words say: only lines of the same tax take the same answer. */
export const FinanceLineTax = z.enum(['vat', 'payroll_tax', 'vpb', 'income_tax', 'zvw', 'dividend_tax']);
export type FinanceLineTax = z.infer<typeof FinanceLineTax>;

/**
 * After the owner's answer to one bank line: the other lines of the same business, the same party (its account, else
 * its name) and the same direction that wait with no draft and may take that answer. Only when at least one waits.
 */
export const FinanceSameWay = z.object({
  /** The line the owner answered. */
  bankLineId: FinanceBankLineId,
  /** The party's name as the bank wrote it; null when it has none. */
  name: z.string().max(200).nullable(),
  /** The answer the owner gave, which a yes gives the others. */
  answer: FinanceSameWayAnswer,
  /** For a tax office line: the tax, which every listed line names too. */
  tax: FinanceLineTax.nullable(),
  /** The ones a yes answers, oldest first, at most `FINANCE_SAME_WAY_MAX`. */
  bankLineIds: z.array(FinanceBankLineId).min(1).max(FINANCE_SAME_WAY_MAX),
  /** How many wait in all: more than `bankLineIds` holds when past the bound. */
  waiting: z.number().int().min(1),
});
export type FinanceSameWay = z.infer<typeof FinanceSameWay>;
