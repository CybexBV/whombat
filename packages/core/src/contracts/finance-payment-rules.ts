/**
 * Payments grouped by party, the owner's rules and the missing invoices (session minor 107,
 * `FINANCE_PAYMENT_RULES_MINOR`; Whombat finance.md, “Payment groups and rules”):
 * - To do's first page carries `paymentGroups` (a party's waiting payments, answered together with
 *   `finance.bankAnswerGroup`), `invoiceWaits` (payments to a supplier that sends invoices, waiting quietly for theirs)
 *   and `ruleBooked` (what the owner's rules booked lately);
 * - `finance.bankAnswerGroup`: one answer for the group's payments the owner kept ticked, each answered as alone, and
 *   with `remember` the owner's rule for new ones;
 * - `finance.bankRules`, `finance.bankRuleAdd`, `finance.bankRuleStop`: the rules (owner only, no assistant form);
 * - `finance.bankRuleBooked` and `finance.bankRuleUndo`: what the rules booked, and taking one back;
 * - `finance.missingInvoices`: payments to suppliers that send invoices with no invoice for them, for the accountant.
 * Part of `financeEndpoints`, kept in its own file so `contracts/finance.ts` stays under the file-size cap.
 */
import { z } from 'zod';
import { Count, Cursor, Timestamp } from '../domain/common.js';
import {
  CurrencyCode,
  FinanceAdministrationId,
  FinanceBankLine,
  FinanceBankLineId,
  FinanceDate,
  FinanceEntryId,
  FinanceProposalId,
  MinorAmount,
} from '../domain/finance.js';
import {
  FINANCE_BANK_RULES_MAX,
  FinanceBankRule,
  FinanceMissingInvoice,
  FinancePaymentHint,
  PaymentDirection,
} from '../domain/finance-payment-rules.js';
import { FINANCE_SAME_WAY_MAX, FinanceSameWayAnswer, FinanceSureAnswer } from '../domain/finance-same-way.js';
import { FinanceBankRuleId } from '../domain/finance-types.js';
import { BurrowParam, endpoint } from './endpoint.js';
import { FinanceBankAnswerBody } from './finance-answers.js';
import { FinanceSameWayRefusal } from './finance-same-way.js';

const B = z.object({ burrow: BurrowParam });
const P = '/burrows/:burrow/finance';
/** The same as Finance's own attempt key: one per press, so a press sent twice undoes once. */
const AttemptKey = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);

/** The most groups To do lists, most payments first. */
export const FINANCE_PAYMENT_GROUPS_MAX = 50;
/** The most payments To do lists as waiting for their invoice; `waiting` counts them all. */
export const FINANCE_INVOICE_WAITS_MAX = 50;
/** The most bookings Whombat made by itself one list gives, newest first. */
export const FINANCE_RULE_BOOKED_MAX = 200;

/** One payment of a group, as the group's list shows it. */
export const FinancePaymentGroupLine = z.object({
  id: FinanceBankLineId,
  bookingDate: FinanceDate,
  amount: MinorAmount,
  /** The bank's words, short. */
  description: z.string().max(140),
});
export type FinancePaymentGroupLine = z.infer<typeof FinancePaymentGroupLine>;

/**
 * A party's payments that wait for “What was this for?” in one business and direction (two or more), none a payment
 * provider's, none a document or open invoice fits, none the tax office's. One answer answers them all.
 */
export const FinancePaymentGroup = z.object({
  /** What the group is: its business, direction and party. */
  key: z.string().min(1).max(400),
  administrationId: FinanceAdministrationId,
  /** The party as the newest payment names it (the shop, for a card payment); null when none does. */
  name: z.string().max(200).nullable(),
  direction: PaymentDirection,
  currency: CurrencyCode,
  /** How many it holds (`lines`): its one answer reaches each; older ones past the bound wait as rows of their own. */
  waiting: Count,
  /** Their amounts summed, signed as the bank wrote them. */
  total: MinorAmount,
  from: FinanceDate,
  to: FinanceDate,
  /** The newest of them: the answers are read from it, and it is answered first. */
  line: FinanceBankLine,
  /** Oldest first, the newest `FINANCE_SAME_WAY_MAX` at most. */
  lines: z.array(FinancePaymentGroupLine).min(1).max(FINANCE_SAME_WAY_MAX),
  /** What Whombat knows of the party: its last answer, a rule's, whether it sends invoices. */
  hint: FinancePaymentHint,
});
export type FinancePaymentGroup = z.infer<typeof FinancePaymentGroup>;

/** A payment to a supplier that sends invoices, waiting quietly for its invoice until the day it asks. */
export const FinanceInvoiceWait = z.object({
  bankLine: FinanceBankLine,
  name: z.string().max(200),
  asksOn: FinanceDate,
});
export type FinanceInvoiceWait = z.infer<typeof FinanceInvoiceWait>;

/** To do's payments waiting for their invoice: how many, and the newest. */
export const FinanceInvoiceWaits = z.object({
  waiting: Count,
  lines: z.array(FinanceInvoiceWait).max(FINANCE_INVOICE_WAITS_MAX),
});
export type FinanceInvoiceWaits = z.infer<typeof FinanceInvoiceWaits>;

/** The owner's answer for a group: the answer for the line in the path, and the others of the group kept ticked. */
export const FinanceBankAnswerGroupBody = z.strictObject({
  body: FinanceBankAnswerBody,
  bankLineIds: z
    .array(FinanceBankLineId)
    .max(FINANCE_SAME_WAY_MAX)
    .refine((list) => new Set(list).size === list.length, 'Each payment once.'),
  /** “Also for new payments from {party}”: store the owner's rule. */
  remember: z.boolean().optional(),
});
export type FinanceBankAnswerGroupBody = z.infer<typeof FinanceBankAnswerGroupBody>;

/** What a group's answer did: answered now, the refused ones with why, and the rule when one was stored. */
export const FinanceBankAnswerGroupDone = z.object({
  done: Count,
  refused: z.array(FinanceSameWayRefusal).max(FINANCE_SAME_WAY_MAX),
  rule: FinanceBankRule.nullable(),
});
export type FinanceBankAnswerGroupDone = z.infer<typeof FinanceBankAnswerGroupDone>;

/** “Also for new payments from {party}” after answering one payment: its party and the answer it got. */
export const FinanceBankRuleAddBody = z.strictObject({
  bankLineId: FinanceBankLineId,
  answer: FinanceSameWayAnswer,
});
export type FinanceBankRuleAddBody = z.infer<typeof FinanceBankRuleAddBody>;

export const FinanceBankRulesQuery = z.object({ administrationId: FinanceAdministrationId.optional() });
export const FinanceBankRules = z.object({ rules: z.array(FinanceBankRule).max(FINANCE_BANK_RULES_MAX) });
export type FinanceBankRules = z.infer<typeof FinanceBankRules>;

/**
 * One payment Whombat booked by itself: by the owner's rule (`ruleId`, `answer`), or (from FINANCE_SURE_PAIRS_MINOR,
 * only then) paired with its invoice because it surely pays it (`paired`, with neither of those), or (from
 * FINANCE_SURE_TAXES_MINOR, only then) a tax payment answered as its own words make sure of (`sure`, with `answer` and
 * no `ruleId`).
 */
export const FinanceRuleBooking = z.object({
  proposalId: FinanceProposalId,
  entryId: FinanceEntryId,
  ruleId: FinanceBankRuleId.optional(),
  bankLine: FinanceBankLine,
  answer: FinanceSameWayAnswer.optional(),
  /** Paired with its invoice: the invoice's number when it has one. */
  paired: z.object({ invoiceNumber: z.string().max(140).nullable() }).optional(),
  /** A tax payment Whombat answered by itself: the sure answer it was booked as, with its period. */
  sure: FinanceSureAnswer.optional(),
  accountName: z.string().max(200).nullable(),
  bookedAt: Timestamp,
  /** Taken back since (a reversal), and whether *Undo* can still (its month open). */
  undone: z.boolean(),
  canUndo: z.boolean(),
});
export type FinanceRuleBooking = z.infer<typeof FinanceRuleBooking>;

export const FinanceRuleBookedQuery = z.object({
  administrationId: FinanceAdministrationId.optional(),
  /**
   * Booked on or after this day (the box's calendar); absent: every booking, however long ago, so each one *Undo* can
   * still take back is in the list.
   */
  since: FinanceDate.optional(),
  /** The page after this one (`nextCursor` of the page before). */
  cursor: Cursor.optional(),
});
export const FinanceRuleBookedList = z.object({
  bookings: z.array(FinanceRuleBooking).max(FINANCE_RULE_BOOKED_MAX),
  /** The next page's cursor; null on the last page (absent from a box before paging, which sent one page). */
  nextCursor: Cursor.nullable().optional(),
});
export type FinanceRuleBookedList = z.infer<typeof FinanceRuleBookedList>;

export const FinanceBankRuleUndoBody = z.strictObject({ idempotencyKey: AttemptKey });
export type FinanceBankRuleUndoBody = z.infer<typeof FinanceBankRuleUndoBody>;

export const FinanceMissingInvoicesQuery = z.object({
  administrationId: FinanceAdministrationId,
  from: FinanceDate,
  to: FinanceDate,
});
export const FinanceMissingInvoices = z.object({ invoices: z.array(FinanceMissingInvoice).max(2000) });
export type FinanceMissingInvoices = z.infer<typeof FinanceMissingInvoices>;

export const financePaymentRuleEndpoints = {
  bankAnswerGroup: endpoint({
    id: 'finance.bankAnswerGroup',
    method: 'POST',
    path: `${P}/bank/lines/:bankLineId/group-answer`,
    summary:
      'Answer a group of one party’s waiting payments at once: this one with the answer, the others kept ticked as each would be answered alone, and with `remember` the owner’s rule for new ones (owner only, session minor 107).',
    params: B.extend({ bankLineId: FinanceBankLineId }),
    body: FinanceBankAnswerGroupBody,
    response: FinanceBankAnswerGroupDone,
  }),
  bankRules: endpoint({
    id: 'finance.bankRules',
    method: 'GET',
    path: `${P}/bank/rules`,
    summary:
      'The owner’s rules for parties’ payments, with how often and when last each booked one (session minor 107).',
    params: B,
    query: FinanceBankRulesQuery,
    response: FinanceBankRules,
  }),
  bankRuleAdd: endpoint({
    id: 'finance.bankRuleAdd',
    method: 'POST',
    path: `${P}/bank/rules`,
    summary:
      'Remember the answer a payment got for its party’s new payments in that business and direction (owner only, session minor 107).',
    params: B,
    body: FinanceBankRuleAddBody,
    response: FinanceBankRule,
  }),
  bankRuleStop: endpoint({
    id: 'finance.bankRuleStop',
    method: 'POST',
    path: `${P}/bank/rules/:ruleId/stop`,
    summary:
      'Stop a rule: new payments ask again; what it booked stays booked (owner only, session minor 107).',
    params: B.extend({ ruleId: FinanceBankRuleId }),
    response: FinanceBankRule,
  }),
  bankRuleBooked: endpoint({
    id: 'finance.bankRuleBooked',
    method: 'GET',
    path: `${P}/bank/rules/booked`,
    summary:
      'The payments the owner’s rules booked by themselves since a day, newest first, a page at a time (session minor 107), from session minor 112 the payments Whombat paired with their invoice by itself, and from 116 the tax payments it booked on their sure answer.',
    params: B,
    query: FinanceRuleBookedQuery,
    response: FinanceRuleBookedList,
  }),
  bankRuleUndo: endpoint({
    id: 'finance.bankRuleUndo',
    method: 'POST',
    path: `${P}/bank/rules/booked/:proposalId/undo`,
    summary:
      'Take back a payment a rule booked, or one Whombat paired with its invoice or booked on its sure answer by itself: its booking reversed while its month is open, the payment back in To do, never booked by itself again (owner only, session minor 107).',
    params: B.extend({ proposalId: FinanceProposalId }),
    body: FinanceBankRuleUndoBody,
    response: z.object({ bankLine: FinanceBankLine }),
  }),
  missingInvoices: endpoint({
    id: 'finance.missingInvoices',
    method: 'GET',
    path: `${P}/reports/missing-invoices`,
    summary:
      'Payments to suppliers that send invoices with no invoice for them after two weeks, for the accountant (session minor 107).',
    params: B,
    query: FinanceMissingInvoicesQuery,
    response: FinanceMissingInvoices,
  }),
} as const;
