/**
 * The owner's rules for a party's payments and what Whombat knows of a waiting payment (session minor 107,
 * `FINANCE_PAYMENT_RULES_MINOR`; Whombat finance.md, “Payment groups and rules”). Kept in its own file so
 * `domain/finance.ts` stays compact. Pure.
 * - `FinanceBankRule`: “Also for new payments from {party}”: new payments of that party in that business, in that
 *   direction, take the answer and are booked by themselves, unless something says to wait.
 * - `FinancePaymentHint`: on a waiting payment, its party's last answer, an active rule's answer and why it waits, and
 *   the invoice it probably pays.
 */
import { z } from 'zod';
import { Count, Timestamp } from './common.js';
import { FinanceSameWayAnswer } from './finance-same-way.js';
import {
  CurrencyCode,
  FinanceAdministrationId,
  FinanceBankLineId,
  FinanceBankRuleId,
  FinanceDate,
  MinorAmount,
} from './finance-types.js';

const Name = z.string().max(200);

/** Money out (a payment the business made) or in (one it received). */
export const PaymentDirection = z.enum(['out', 'in']);
export type PaymentDirection = z.infer<typeof PaymentDirection>;

/** The most rules a box lists. */
export const FINANCE_BANK_RULES_MAX = 500;

/**
 * The owner's rule: new payments of one party (its account, else its name, as `sameWayParty` reads it) in one business
 * and direction take `answer` and are booked by themselves. Made only by the owner's own yes; stopping it never undoes
 * what it booked.
 */
export const FinanceBankRule = z.object({
  id: FinanceBankRuleId,
  administrationId: FinanceAdministrationId,
  /** The account the party pays from or is paid on, when its payments carry one. */
  partyIban: z.string().max(34).nullable(),
  /** The party's name as its payments write it. */
  name: Name.nullable(),
  direction: PaymentDirection,
  currency: CurrencyCode,
  answer: FinanceSameWayAnswer,
  /** A cost answer's category, by name. */
  accountName: Name.nullable(),
  /**
   * The largest payment the owner answered for it, positive (never one it booked itself): one more than twice as large
   * waits for the owner.
   */
  largest: MinorAmount,
  madeAt: Timestamp,
  /** How many payments it booked, and the last time it did. */
  uses: Count,
  lastUsedAt: Timestamp.nullable(),
  stoppedAt: Timestamp.nullable(),
});
export type FinanceBankRule = z.infer<typeof FinanceBankRule>;

/**
 * Why a rule's payment waits for the owner instead of booking by itself: a document fits it (pairing first), it is far
 * larger than the rule has seen, its month is closed, it is before the books' first day, its own words don't give the
 * answer (a tax's period that doesn't read), or it came before the rule (or the owner took the rule's booking back).
 */
export const FinancePaymentRuleWait = z.enum([
  'document',
  'amount',
  'closed_period',
  'before_start',
  'answer',
  'earlier',
]);
export type FinancePaymentRuleWait = z.infer<typeof FinancePaymentRuleWait>;

/** What Whombat knows of a waiting payment, for its row. */
export const FinancePaymentHint = z.object({
  bankLineId: FinanceBankLineId,
  /** The party's last answered payment in this business and direction: its answer and the day of that payment. */
  last: z.object({ answer: FinanceSameWayAnswer, accountName: Name.nullable(), on: FinanceDate }).nullable(),
  /** The party's active rule, whose answer comes first, and why this payment waits for the owner. */
  rule: z
    .object({
      id: FinanceBankRuleId,
      answer: FinanceSameWayAnswer,
      accountName: Name.nullable(),
      waits: FinancePaymentRuleWait,
    })
    .nullable(),
  /**
   * The party sends invoices Whombat has, and none fits this payment: “Probably a {name} invoice”. Until `asksOn` (two
   * weeks after the payment) it waits quietly for the invoice; from then on it asks.
   */
  invoice: z.object({ name: Name, asksOn: FinanceDate }).nullable(),
});
export type FinancePaymentHint = z.infer<typeof FinancePaymentHint>;

/**
 * How many payments Whombat booked by itself lately, and the day of the first of them (To do's quiet line): the owner's
 * rules' bookings, from FINANCE_SURE_PAIRS_MINOR the payments it paired with their invoice, `paired` of `count`, and
 * from FINANCE_SURE_TAXES_MINOR the tax payments it booked on their sure answer, `sure` of `count`.
 */
export const FinanceRuleBooked = z.object({
  count: Count,
  since: FinanceDate,
  paired: Count.optional(),
  sure: Count.optional(),
});
export type FinanceRuleBooked = z.infer<typeof FinanceRuleBooked>;

/** The VAT rate the owner names for a customer's payment whose invoice isn't in Whombat, or that they don't know. */
export const CustomerPaidVat = z.enum(['21', '9', '0', 'unknown']);
export type CustomerPaidVat = z.infer<typeof CustomerPaidVat>;

/** A payment to a supplier that sends invoices, with no invoice for it (the accountant's package lists them). */
export const FinanceMissingInvoice = z.object({
  bankLineId: FinanceBankLineId,
  administrationId: FinanceAdministrationId,
  bookingDate: FinanceDate,
  amount: MinorAmount,
  currency: CurrencyCode,
  name: Name,
  /**
   * `waiting`: still in To do; `no_invoice`: the owner said there is none; `for_accountant`: set aside on suspense (*For
   * my accountant*, or *Decide later* where the owner keeps the books).
   */
  state: z.enum(['waiting', 'no_invoice', 'for_accountant']),
});
export type FinanceMissingInvoice = z.infer<typeof FinanceMissingInvoice>;

const ChoiceAccount = z.object({ code: z.string().regex(/^[A-Za-z0-9._-]{1,20}$/), name: Name });

/**
 * *A customer paid (the invoice isn't in Whombat)* among `finance.bankAnswers`'s choices, on money in (minor 107): the
 * owner names the VAT rate, or leaves it to the accountant.
 */
export const CustomerPaidChoice = z.object({
  answer: z.literal('customer_paid'),
  available: z.boolean(),
  /** The account turnover goes to at each rate, by name, when the chart has one. */
  accountName: Name.nullable(),
});
export type CustomerPaidChoice = z.infer<typeof CustomerPaidChoice>;

/**
 * *A refund from a supplier* on money in (minor 107): booked back on a cost category without VAT, starting at the one
 * this party's bookings usually go to.
 */
export const SupplierRefundChoice = z.object({
  answer: z.literal('supplier_refund'),
  available: z.boolean(),
  accountCode: ChoiceAccount.shape.code.nullable(),
  accountName: Name.nullable(),
  accounts: z.array(ChoiceAccount).max(5000),
});
export type SupplierRefundChoice = z.infer<typeof SupplierRefundChoice>;
