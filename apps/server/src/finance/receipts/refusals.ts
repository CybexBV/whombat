/**
 * The refusals of receipts and the own-money question, each with a `reason` the apps have words for (the web never
 * shows a server's own message; it picks its words by `details.reason`). The message stays for logs and other callers.
 */
import type { ErrorCode, JsonValue } from '@whombat/core';
import { ApiError } from '../../lib/errors';

const REFUSALS = {
  /** A typed receipt's amounts changed in the field editor: they belong to *Type receipt*. */
  receipt_typed: ['bad_request', 'This receipt was typed: change its amounts with Type receipt.'],
  /** The same file again, on a receipt that was typed, booked or is being paid. */
  already_in_finance: [
    'conflict',
    'This file is in Finance already, as a receipt that was typed or paid. Open it there, or pick it from the list above.',
  ],
  not_a_receipt: [
    'conflict',
    'This document isn’t a receipt. Change its kind first, or book it as an invoice.',
  ],
  /** *Looks right* on a receipt nobody typed: its VAT follows what the owner types. */
  untyped_receipt: ['conflict', 'Type this receipt first: what it shows decides its VAT.'],
  /** Another receipt holds the bank line already (its payment follows it once it is ready). */
  line_has_receipt: ['conflict', 'Another receipt is on this bank line already. Open that one first.'],
  /** The receipt was added to another bank line, or another line is paying it already. */
  receipt_on_other_line: [
    'conflict',
    'This receipt is on another bank line already. Open it from that line.',
  ],
  line_other_business: ['bad_request', 'That bank line is in another business.'],
  line_money_in: ['conflict', 'Only money going out pays a receipt.'],
  /** Saving drafted the receipt but not the line's payment of it. */
  no_payment: ['conflict', 'Whombat can’t make a booking from this line by itself.'],
  vat_over_total: ['bad_request', 'The VAT is more than the total allows. Check the amounts on the receipt.'],
  food_over_total: [
    'bad_request',
    'The food and drink is more than the whole bill. Check the amounts on the bill.',
  ],
  /** A hotel bill without its food and drink said (zero when there was none): never read as none. */
  food_needed: ['bad_request', 'Say what the food and drink on the bill came to, or that there was none.'],
  /** A hotel bill with a second VAT rate: the room has one, and the other is the meals'. */
  hotel_one_rate: [
    'bad_request',
    'A hotel room has one VAT rate. Put breakfast and other meals in food and drink.',
  ],
  /** A PDF Finance hasn't read yet: what it says of its shop decides its VAT. */
  still_reading: ['conflict', 'Whombat is still reading this file. Try again in a moment.'],
  /** Finance didn't read the receipt's currency and the owner didn't say it. */
  currency_needed: ['bad_request', 'Say which currency the receipt is printed in.'],
  /** A bank line of the amount may be the payment: it is paired with that line instead. */
  paid_by_line: [
    'conflict',
    'The bank shows a payment of this amount around that day. Pair it with that payment instead.',
  ],
  not_receipt_paid: ['conflict', 'Only a receipt with nothing paid on it can be taken back.'],
  form_other: [
    'conflict',
    'For this kind of business, ask your accountant how to book money you paid yourself.',
  ],
  no_own_money_account: [
    'conflict',
    'This business has no single account for money you put in. Set one in the chart first.',
  ],
  cash_box_closed: [
    'conflict',
    'This business has no single cash box open on that day. Set it in the chart first.',
  ],
} as const satisfies Record<string, readonly [ErrorCode, string]>;

export type ReceiptRefusalReason = keyof typeof REFUSALS;

/** A refusal with its reason (and any details the caller adds). */
export function receiptRefusal(
  reason: ReceiptRefusalReason,
  details: Record<string, JsonValue> = {},
): ApiError {
  const [code, message] = REFUSALS[reason];
  return new ApiError(code, message, { details: { ...details, reason } });
}
