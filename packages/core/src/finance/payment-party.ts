/**
 * Who a payment went to, as far as Whombat can tell without asking (Whombat finance.md, “Quick answers”): what decides
 * which answers *What was this for?* offers first, and the cost category it starts at. Pure.
 */
import { readCardPayment } from './card-payments.js';
import { hasLegalForm } from './fields.js';
import { type KnownSupplier, knownSupplierOf } from './known-suppliers.js';
import { collectedByProvider, payeeName } from './payment-pairs.js';
import { isPlainSupplierChoice, type PlainSupplierChoice } from './supplier-choice.js';

/** A bank line as its party is read. */
export interface PartyWords {
  counterpartyName: string | null;
  description: string | null;
}

/**
 * The supplier on Whombat's own list a payment went to: by the name the bank gave (the shop before “via” when a payment
 * provider collected it) and a card payment's shop. A provider's own name says nothing of what was bought: it collects
 * for many shops.
 */
export function knownSupplierOfLine(line: PartyWords): KnownSupplier | null {
  const named = payeeName(line.counterpartyName?.trim() || null);
  const shop = readCardPayment(line.description)?.merchant ?? null;
  const names = [collectedByProvider(named) ? null : named, shop];
  return knownSupplierOf({ names, vatIds: [], emails: [] })?.supplier ?? null;
}

/** The cost category Whombat's list gives a payment's supplier; null for none, or one that is usually private. */
export function likelyCostOf(line: PartyWords): PlainSupplierChoice | null {
  const choice = knownSupplierOfLine(line)?.choice;
  return choice && isPlainSupplierChoice(choice) ? choice : null;
}

/**
 * What a payment's party is: `company`, a business the payment bought from (its bookings here go to a cost, it is on
 * Whombat's list, a card paid it as a shop, or its name carries a legal form); `private`, what Whombat's list says is
 * usually private (a supermarket, streaming); null for anyone else, such as a person, who may be the owner.
 */
export type PaymentPartyKind = 'company' | 'private';

export function paymentPartyKind(
  line: PartyWords,
  /** Whether this party's bookings in the business usually go to a cost account: the owner's own word comes first. */
  usualCost: boolean,
): PaymentPartyKind | null {
  if (usualCost) return 'company';
  const known = knownSupplierOfLine(line);
  if (known) return known.choice === 'private' ? 'private' : 'company';
  if (readCardPayment(line.description)) return 'company';
  return hasLegalForm(payeeName(line.counterpartyName?.trim() || null)) ? 'company' : null;
}
