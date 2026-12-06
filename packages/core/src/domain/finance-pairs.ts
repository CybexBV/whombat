/**
 * Finance's double check on costs (session minor 67, release C2's check): a payment booked as a cost and a purchase
 * document of the same party with exactly the same amount may be one purchase counted twice. Whombat holds the draft on
 * either side until the owner says *Different purchase* or *Same purchase*; an amount-only pair is a note on the
 * accountant's list, never a hold. Kept in a file of its own (imported by `finance.ts` and `finance-answers.ts`) so the
 * main Finance contract stays under the file-size cap.
 */
import { z } from 'zod';
import {
  CurrencyCode,
  FinanceBankLineId,
  FinanceDate,
  FinanceDossierId,
  FinanceEntryId,
  FinanceProposalId,
  MinorAmount,
  NonNegativeAmount,
} from './finance-types.js';

const Text = (max: number) => z.string().max(max);
const AccountCodeText = z.string().regex(/^[A-Za-z0-9._-]{1,20}$/);
const Version = z.number().int().min(1);

/** The purchase documents the check compares with a cost booking. */
export const PurchasePairDocumentKind = z.enum(['purchase_invoice', 'receipt', 'purchase_credit_note']);
export type PurchasePairDocumentKind = z.infer<typeof PurchasePairDocumentKind>;

/** What the owner said of a pair: two purchases, or one purchase booked twice. */
export const PurchasePairAnswer = z.enum(['different', 'same']);
export type PurchasePairAnswer = z.infer<typeof PurchasePairAnswer>;

/**
 * The live `look` reason on a draft the check holds: the pair's document and its bank line's cost booking, with the
 * versions the owner's answer is confirmed against. A refusal: approval refuses the draft (`same_purchase`) until the
 * owner answers.
 */
export const SamePurchaseReason = z.object({
  code: z.literal('same_purchase'),
  dossierId: FinanceDossierId,
  dossierVersion: Version,
  documentKind: PurchasePairDocumentKind,
  counterpartyName: Text(200).nullable(),
  invoiceNumber: Text(80).nullable(),
  documentDate: FinanceDate.nullable(),
  /** The document is booked already; otherwise its draft waits too. */
  documentBooked: z.boolean(),
  bankLineId: FinanceBankLineId,
  lineDate: FinanceDate,
  /** The bank line's amount, signed as the money moved. */
  amount: MinorAmount,
  currency: CurrencyCode,
  /** The cost booking of the bank line: its draft, or the draft it was posted from. */
  costProposalId: FinanceProposalId,
  costVersion: Version,
  costPosted: z.boolean(),
  /** *Same purchase* can undo the cost booking here: one simple standalone cost booking in an open month. */
  canSame: z.boolean(),
});
export type SamePurchaseReason = z.infer<typeof SamePurchaseReason>;

/**
 * On the accountant's list: a cost booking and a purchase document with exactly the same amount, the payment dated
 * within the document's window. With `partyMatch` it is a pair the check holds while a draft on either side waits
 * (`held`), or one booked on both sides without the owner's *Different purchase*; without it, an amount-only pair of a
 * posted cost and a booked document (a note, never a hold).
 */
export const PossiblySamePurchaseItem = z.object({
  kind: z.literal('possibly_same_purchase'),
  partyMatch: z.boolean(),
  /**
   * Without `partyMatch`: the line's and the document's parties are known to differ (another IBAN or name), rather
   * than unknown (a card payment without a name, a receipt whose shop wasn't read).
   */
  partiesDiffer: z.boolean(),
  /** A draft on either side waits in To do for the owner's answer. */
  held: z.boolean(),
  /** The cost booking's entry; null while the cost booking is a draft. */
  entryId: FinanceEntryId.nullable(),
  entryNumber: z.number().int().min(1).nullable(),
  /** The cost booking's day. */
  entryDate: FinanceDate,
  bankLineId: FinanceBankLineId,
  amount: MinorAmount,
  lineCounterpartyName: Text(200).nullable(),
  dossierId: FinanceDossierId,
  documentKind: PurchasePairDocumentKind,
  /** The document is booked; otherwise its draft waits. */
  documentBooked: z.boolean(),
  counterpartyName: Text(200).nullable(),
  invoiceNumber: Text(80).nullable(),
  documentDate: FinanceDate.nullable(),
});
export type PossiblySamePurchaseItem = z.infer<typeof PossiblySamePurchaseItem>;

/** A line of a cost answer's posting other than the bank's: a cost, or what else the owner split the payment into. */
export const CostAnswerLine = z.object({
  accountCode: AccountCodeText,
  accountName: z.string().trim().min(1).max(200),
  debit: NonNegativeAmount,
  credit: NonNegativeAmount,
});
export type CostAnswerLine = z.infer<typeof CostAnswerLine>;

/**
 * On the accountant's list: a payment the owner booked as a cost without a receipt (*Receipt lost*, *No receipt for this
 * kind*), the whole posting, also when the owner changed it before posting or corrected its VAT after (`edited`: VAT
 * added, another account, a split, other words). Also money in booked back on a cost as *A refund from a supplier*
 * (`supplier_refund`, from session minor 107): booked without VAT, so its credit note's VAT is the accountant's to check.
 */
export const CostAnswerItem = z.object({
  kind: z.literal('cost_answer'),
  answer: z.enum(['receipt_lost', 'no_receipt_kind', 'supplier_refund']),
  /** Posted from a later version than Whombat's answer, changed by hand, or corrected after posting. */
  edited: z.boolean(),
  entryId: FinanceEntryId,
  entryNumber: z.number().int().min(1),
  entryDate: FinanceDate,
  bankLineId: FinanceBankLineId.nullable(),
  /** Every line of the posting but the bank's. */
  lines: z.array(CostAnswerLine).min(1).max(500),
  counterpartyName: Text(200).nullable(),
  description: Text(200),
});
export type CostAnswerItem = z.infer<typeof CostAnswerItem>;

/** An account a cost answer may book on (from session minor 68). */
export const CostAnswerAccount = z.object({ code: AccountCodeText, name: Text(200) });
export type CostAnswerAccount = z.infer<typeof CostAnswerAccount>;

/** The most accounts a cost answer's choice carries: more than any chart has cost accounts. */
export const COST_ANSWER_ACCOUNTS_MAX = 5000;

/**
 * *Receipt lost* or *No receipt for this kind* among `finance.bankAnswers`'s choices (from session minor 68): every
 * account the owner may pick, and the one to start with (where this party's bookings usually go, always among them), or
 * none.
 */
function costAnswerChoice<const A extends 'receipt_lost' | 'no_receipt_kind'>(answer: A) {
  return z.object({
    answer: z.literal(answer),
    available: z.boolean(),
    accountCode: AccountCodeText.nullable(),
    accountName: Text(200).nullable(),
    accounts: z.array(CostAnswerAccount).max(COST_ANSWER_ACCOUNTS_MAX),
  });
}
export const ReceiptLostChoice = costAnswerChoice('receipt_lost');
export const NoReceiptKindChoice = costAnswerChoice('no_receipt_kind');
