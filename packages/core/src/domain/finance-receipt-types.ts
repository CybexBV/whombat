/**
 * Finance's receipts with their payment and own money (stage 1c, session minor 62): what the owner types from a
 * receipt, what Finance keeps of it on the dossier, and the question an open receipt or invoice item asks once the
 * bank's statements show it wasn't paid from the bank. Kept in a file of its own (imported by `finance.ts`) so the main
 * Finance contract stays under the file-size cap.
 */
import { z } from 'zod';
import {
  CurrencyCode,
  FinanceBankLineId,
  FinanceCounterpartyId,
  FinanceDate,
  FinanceDossierId,
  MinorAmount,
  NonNegativeAmount,
} from './finance-types.js';

const Text = (max: number) => z.string().max(max);
const AccountCodeText = z.string().regex(/^[A-Za-z0-9._-]{1,20}$/);

/** What a receipt was for: it sets the account the receipt books on and its VAT default. */
export const ReceiptBought = z.enum(['fuel', 'food_drink', 'hotel', 'travel', 'gift', 'office', 'other']);
export type ReceiptBought = z.infer<typeof ReceiptBought>;

/** The Dutch rates a receipt can print (21% and 9%). */
export const ReceiptRate = z.enum(['21', '9']);
export type ReceiptRate = z.infer<typeof ReceiptRate>;

/**
 * The VAT a receipt prints: per rate the VAT amount (at most two rates, each once), only the rate, or *No deductible
 * VAT* (none printed, or the owner doesn't deduct it).
 */
export const ReceiptVat = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('amounts'),
    parts: z
      .array(z.object({ rate: ReceiptRate, vat: NonNegativeAmount }))
      .min(1)
      .max(2)
      .refine((parts) => new Set(parts.map((p) => p.rate)).size === parts.length, {
        message: 'Each rate once',
      }),
  }),
  z.object({ kind: z.literal('rate'), rate: ReceiptRate }),
  z.object({ kind: z.literal('none') }),
]);
export type ReceiptVat = z.infer<typeof ReceiptVat>;

/**
 * What the owner types from a receipt (`finance.receiptType`). Amounts in the receipt's currency, in its own minor units
 * (none for yen, three for dinars); a currency other than the books' is booked with its rate as any such document.
 */
export const FinanceReceiptTyped = z.object({
  /** The shop's name as printed: its supplier is found or made by it. */
  shop: z.string().trim().min(1).max(200),
  date: FinanceDate,
  /**
   * The currency the receipt is printed in, as the owner confirmed or picked it. Left out, the one Finance read on its
   * document; with neither, the receipt is refused (`currency_needed`): a currency is never guessed.
   */
  currency: CurrencyCode.optional(),
  /** What it comes to, VAT included. */
  total: MinorAmount.min(1),
  vat: ReceiptVat,
  bought: ReceiptBought,
  /** Food and drink: had in a restaurant, café or hotel (never deductible). */
  horeca: z.boolean().optional(),
  /** A gift: for a business relation or for staff. */
  giftFor: z.enum(['relation', 'staff']).optional(),
  /**
   * A hotel bill: its food and drink, VAT included (zero when there was none); the rest is the room. Required for a
   * hotel bill: left out, typing it is refused (`food_needed`).
   */
  hotelFood: NonNegativeAmount.optional(),
  /** A hotel bill: whose stay it was. */
  stay: z.enum(['own', 'staff']).optional(),
  /** The receipt shows the shop's address (a simplified invoice needs it). */
  shopAddress: z.boolean(),
  /** The shop is outside the Netherlands: its VAT is never in the Dutch return. */
  abroad: z.boolean(),
  /** Deduct the VAT where the default is not to but the owner may (food and drink elsewhere, gifts). */
  deduct: z.boolean().optional(),
  /** Seconds the typing form was open until it was saved (counts only). */
  typingSeconds: z.number().int().min(0).max(3600),
  /** The form opened with what AI read filled in: its seconds were spent checking that, not typing. */
  aiPrefilled: z.boolean().optional(),
  /**
   * How it was paid, when the owner knew it while typing (from session minor 108): *Business card* waits for the card
   * payment in the bank as that answer does; *My own money* and *Cash* ask straight away with that answer ready, also
   * before the bank's statements cover the day. Left out, the bank's statements decide whether it asks.
   */
  paidWith: z.enum(['card', 'own_money', 'cash']).optional(),
});
export type FinanceReceiptTyped = z.infer<typeof FinanceReceiptTyped>;

/** How the owner said a receipt was paid, on its form or with *Business card* (`FinanceReceiptTyped.paidWith`). */
export type ReceiptPaidWith = NonNullable<FinanceReceiptTyped['paidWith']>;

/** A case the receipt row leaves to the accountant (listed on *For your accountant*). */
export const ReceiptCheck = z.enum([
  'over_100',
  'staff_stay',
  'gift_threshold',
  'staff_provision',
  'mixed_split',
  'late_month',
  'vat_kept_own_money',
]);
export type ReceiptCheck = z.infer<typeof ReceiptCheck>;

/**
 * What Finance keeps of a typed receipt on its dossier: what was typed, whether its VAT is deducted, and its checks.
 * Kept only while the dossier is a receipt; its date, shop and total are read from the dossier's own fields.
 */
export const FinanceReceiptFacts = FinanceReceiptTyped.extend({
  /** Whether the booking deducts the VAT (else the VAT is cost, code `none`). */
  deductible: z.boolean(),
  checks: z.array(ReceiptCheck).max(10),
  /** The bank line the owner added it to (*Add receipt*): its payment follows the receipt's draft. */
  bankLineId: FinanceBankLineId.optional(),
});
export type FinanceReceiptFacts = z.infer<typeof FinanceReceiptFacts>;

/**
 * How an open receipt or invoice was paid, when the bank shows no payment (`finance.itemAnswer`). `card` (from session
 * minor 108): the business's card paid it, so it waits for the card payment in the bank and points to it once it fits.
 */
export const ItemAnswer = z.enum(['own_money', 'cash', 'not_receipt', 'later', 'card']);
export type ItemAnswer = z.infer<typeof ItemAnswer>;

/** How the owner said an open item was paid (`FinanceItemAsk.said`, from session minor 108). */
export const ItemPaidWith = z.enum(['card', 'own_money', 'cash']);
export type ItemPaidWith = z.infer<typeof ItemPaidWith>;

/**
 * The answers one press gives many receipts or invoices at once (`finance.itemAnswers`, from session minor 108). `later`
 * (from session minor 113): puts each off as its own *Later* would, for a supplier's invoices.
 */
export const ItemAnswerMany = z.enum([...ItemPaidWith.options, 'later']);
export type ItemAnswerMany = z.infer<typeof ItemAnswerMany>;

/** Why *Paid with my own money* can't be given yet. */
export const OwnMoneyBlocked = z.enum(['form_unconfirmed', 'form_other', 'no_account']);
export type OwnMoneyBlocked = z.infer<typeof OwnMoneyBlocked>;

/** A bank line that may pay an open item (`FinanceItemAsk.paidBy`): what *Add receipt* on it needs. */
export const FinanceItemPaidBy = z.object({
  id: FinanceBankLineId,
  administrationId: z.string(),
  bookingDate: FinanceDate,
  amount: MinorAmount,
  currency: CurrencyCode,
  counterpartyName: Text(200).nullable(),
  description: Text(500).nullable(),
});
export type FinanceItemPaidBy = z.infer<typeof FinanceItemPaidBy>;

/**
 * An open receipt or purchase invoice the bank's statements show no payment of (To do kind `item`): what the row names
 * and which answers it offers.
 */
export const FinanceItemAsk = z.object({
  itemRef: Text(140),
  dossierId: FinanceDossierId,
  documentKind: z.enum(['receipt', 'purchase_invoice']),
  counterpartyName: Text(200).nullable(),
  invoiceNumber: Text(80).nullable(),
  documentDate: FinanceDate.nullable(),
  dueDate: FinanceDate.nullable(),
  /** What is open after pending drafts, in the books' currency. */
  open: NonNegativeAmount,
  currency: CurrencyCode,
  /** The account *Paid with my own money* books on (null with `ownMoneyBlocked`). */
  ownMoney: z
    .object({
      role: z.enum(['current_account', 'private_deposits']),
      accountCode: AccountCodeText,
      accountName: Text(200),
    })
    .nullable(),
  ownMoneyBlocked: OwnMoneyBlocked.nullable(),
  /** The account with the `cash` role (null: the first *Paid from the business's cash* adds it). */
  cashAccount: z.object({ accountCode: AccountCodeText, accountName: Text(200) }).nullable(),
  /** *Not a receipt* is offered: a receipt with nothing but its own booking on its item. */
  canNotReceipt: z.boolean(),
  /** Fuel whose booking deducted VAT: *Paid with my own money* takes it out unless the owner keeps it. */
  fuelVat: MinorAmount.nullable(),
  /** It was put off once and asks again. */
  putOff: z.boolean(),
  /**
   * A money-out bank line of exactly the open amount, not paired with anything, from the document's day to the day the
   * question would ask: it may be the payment, so the row points to it instead of asking.
   */
  paidBy: FinanceItemPaidBy.nullable().optional(),
  /**
   * How the owner said it was paid (from session minor 108): on the receipt's form, or *Business card* whose payment
   * didn't come by the day it waited for. The row offers that answer first.
   */
  said: ItemPaidWith.optional(),
  /**
   * The last day the business's bank statements cover from the document's day, when it has statements (from session
   * minor 114): the page and the phone say Whombat looked for the payment up to that day.
   */
  statementsThrough: FinanceDate.optional(),
});
export type FinanceItemAsk = z.infer<typeof FinanceItemAsk>;

/** The most receipts one group card lists: more stay rows of their own until the first are answered. */
export const FINANCE_RECEIPT_GROUP_MAX = 100;

/**
 * The receipts of one business that ask how they were paid, answered together (To do's `receiptGroups`, from session
 * minor 108): their rows are left out of the list and its counts while the group shows them, oldest first.
 */
export const FinanceReceiptGroup = z.object({
  administrationId: z.string(),
  /** How many receipts it lists: those past the bound stay rows of their own, counted there. */
  count: z.number().int().min(2),
  receipts: z.array(FinanceItemAsk).min(2).max(FINANCE_RECEIPT_GROUP_MAX),
});
export type FinanceReceiptGroup = z.infer<typeof FinanceReceiptGroup>;

/** The most suppliers' invoice cards To do carries: the invoices of the suppliers past it stay rows of their own. */
export const FINANCE_INVOICE_GROUPS_MAX = 100;

/**
 * One supplier's booked purchase invoices in one business that ask how they were paid, none of which a payment in the
 * bank's statements may pay, answered together (To do's `invoiceGroups`, from session minor 113): their rows are left
 * out of the list and its counts while the card shows them, oldest first.
 */
export const FinanceInvoiceGroup = z.object({
  administrationId: z.string(),
  counterpartyId: FinanceCounterpartyId,
  /** The supplier as its invoices name it. */
  name: Text(200).nullable(),
  /** How many invoices it lists: those past the bound stay rows of their own, counted there. */
  count: z.number().int().min(2),
  invoices: z.array(FinanceItemAsk).min(2).max(FINANCE_RECEIPT_GROUP_MAX),
});
export type FinanceInvoiceGroup = z.infer<typeof FinanceInvoiceGroup>;

/** A *Later* put-off of an item's question, until statements cover `until`. */
export const FinanceItemWait = z.object({ itemRef: Text(140), until: FinanceDate });
export type FinanceItemWait = z.infer<typeof FinanceItemWait>;

/** The typing minutes of receipts per business and month, counts only (the root socket's `/finance/receipt-typing`). */
export const FinanceReceiptTyping = z.object({
  administrationId: z.string(),
  month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
  /** Receipts typed without AI's help, and the seconds their forms were open. */
  receipts: z.number().int().min(0),
  seconds: z.number().int().min(0),
  /** Receipts whose form opened with what AI read, and the seconds spent checking it (counted apart). */
  checkedAi: z.object({ receipts: z.number().int().min(0), seconds: z.number().int().min(0) }).optional(),
});
export type FinanceReceiptTyping = z.infer<typeof FinanceReceiptTyping>;
