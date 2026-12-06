/**
 * Payments grouped by party and the owner's rules for them (Whombat finance.md, “Payment groups and rules”). Pure.
 *
 * - **The party** of a payment is its account (IBAN), else its name, as the same answer reads it (`sameWayParty`); a
 *   card payment without either is its shop's (`readCardPayment`). A payment a provider collected has none: its account
 *   and name are the provider's, which many shops share.
 * - **A group** is two or more waiting payments of one party in one business, direction and currency. The server only
 *   hands in payments that may take one answer together (no document or open invoice fits, not the tax office's).
 * - **A rule** answers new payments of its party, business and direction by itself, unless the payment waits: before
 *   the books' first day, in a closed month, a document fits it (pairing comes first), it is more than twice the largest
 *   payment the rule has answered, or its own words don't give the answer (a tax's period).
 * - **A likely invoice**: a payment to a supplier that sends invoices waits two weeks for one before it asks.
 * - **A customer's payment** whose invoice isn't in Whombat is split at the rate the owner names.
 */
import type { FinanceDate } from '../domain/finance.js';
import type {
  CustomerPaidVat,
  FinancePaymentRuleWait,
  PaymentDirection,
} from '../domain/finance-payment-rules.js';
import { bankLineName, readCardPayment } from './card-payments.js';
import { normalizeName } from './fields.js';
import { collectedByProvider } from './payment-pairs.js';
import { addDays } from './periods.js';
import { sameWayParty } from './sure-answers.js';

/** How long a payment to a supplier that sends invoices waits quietly for its invoice before it asks. */
export const INVOICE_WAIT_DAYS = 14;
/** A rule's payment more than this many times the largest it answered waits for the owner. */
export const RULE_AMOUNT_FACTOR = 2;
/** The fewest payments a group holds. */
export const PAYMENT_GROUP_MIN = 2;

/** What reading a payment's party needs of it. */
export interface PartyLine {
  counterpartyName: string | null;
  counterpartyIban: string | null;
  description: string | null;
}

/**
 * The key of a payment's party (`iban:NL…`, `name:…`), or null for a payment a provider collected or one that names no
 * one. A card payment without a name or account is its shop's.
 */
export function paymentPartyKey(line: PartyLine): string | null {
  const party = sameWayParty(line);
  if (party) return 'iban' in party ? `iban:${party.iban}` : `name:${party.name}`;
  if (collectedByProvider(line.counterpartyName)) return null;
  const shop = normalizeName(readCardPayment(line.description)?.merchant);
  return shop ? `name:${shop}` : null;
}

/** Whether a payment is money out or in. */
export function paymentDirection(amount: number): PaymentDirection {
  return amount < 0 ? 'out' : 'in';
}

/** A waiting payment, as grouping reads it. */
export interface GroupableLine extends PartyLine {
  id: string;
  administrationId: string;
  amount: number;
  currency: string;
  bookingDate: FinanceDate;
}

/** A party's waiting payments in one business, direction and currency. */
export interface PaymentGroupOf<L extends GroupableLine> {
  key: string;
  administrationId: string;
  direction: PaymentDirection;
  currency: string;
  /** The party's name as its newest payment gives it (the shop, for a card payment); null when none does. */
  name: string | null;
  /** Oldest first. */
  lines: L[];
  /** Their amounts summed, signed. */
  total: number;
}

/** The key of the group a payment would be in, or null when it can't be in one. */
export function paymentGroupKey(line: GroupableLine): string | null {
  const party = paymentPartyKey(line);
  if (!party || line.amount === 0) return null;
  return `${line.administrationId}|${paymentDirection(line.amount)}|${line.currency}|${party}`;
}

/**
 * The groups `lines` make: two or more (`min`) of one party in one business, direction and currency, the ones with the
 * most payments first (then the largest sum, then by key, so the order holds still), each oldest first.
 */
export function paymentGroups<L extends GroupableLine>(
  lines: readonly L[],
  min = PAYMENT_GROUP_MIN,
): PaymentGroupOf<L>[] {
  const byKey = new Map<string, L[]>();
  for (const line of lines) {
    const key = paymentGroupKey(line);
    if (!key) continue;
    byKey.set(key, [...(byKey.get(key) ?? []), line]);
  }
  const groups: PaymentGroupOf<L>[] = [];
  for (const [key, members] of byKey) {
    if (members.length < min) continue;
    const sorted = [...members].sort(
      (a, b) => a.bookingDate.localeCompare(b.bookingDate) || a.id.localeCompare(b.id),
    );
    const first = sorted[0] as L;
    const newest = sorted[sorted.length - 1] as L;
    groups.push({
      key,
      administrationId: first.administrationId,
      direction: paymentDirection(first.amount),
      currency: first.currency,
      name: bankLineName(newest)?.trim().slice(0, 200) || null,
      lines: sorted,
      total: sorted.reduce((sum, l) => sum + l.amount, 0),
    });
  }
  return groups.sort(
    (a, b) =>
      b.lines.length - a.lines.length ||
      Math.abs(b.total) - Math.abs(a.total) ||
      a.key.localeCompare(b.key),
  );
}

/** A rule as fitting reads it. */
export interface RuleFacts {
  administrationId: string;
  partyKey: string;
  direction: PaymentDirection;
  currency: string;
  /** The largest payment it answered, positive. */
  largest: number;
  stopped: boolean;
}

/** The party's active rule for a payment: the same business, party, direction and currency; null when none. */
export function ruleFor<R extends RuleFacts>(rules: readonly R[], line: GroupableLine): R | null {
  const party = paymentPartyKey(line);
  if (!party || line.amount === 0) return null;
  const direction = paymentDirection(line.amount);
  return (
    rules.find(
      (r) =>
        !r.stopped &&
        r.administrationId === line.administrationId &&
        r.partyKey === party &&
        r.direction === direction &&
        r.currency === line.currency,
    ) ?? null
  );
}

/** Whether a payment's size is within what the rule has seen: at most `RULE_AMOUNT_FACTOR` times its largest. */
export function ruleAmountFits(largest: number, amount: number): boolean {
  return largest > 0 && Math.abs(amount) <= RULE_AMOUNT_FACTOR * largest;
}

/** What decides whether a rule's payment books by itself. */
export interface RuleWaitFacts {
  /** The day is before the books' first day, or in a closed month. */
  blocked: 'before_start' | 'closed_period' | null;
  /** A document or an open invoice fits the payment. */
  documentFits: boolean;
  /** The payment is within what the rule has seen. */
  amountFits: boolean;
  /** Its own words give the answer (a tax's period, a salary's month). */
  answerReads: boolean;
}

/** Why a rule's payment waits for the owner (the first that holds), or null when the rule books it by itself. */
export function ruleWaits(facts: RuleWaitFacts): FinancePaymentRuleWait | null {
  if (facts.blocked) return facts.blocked;
  if (facts.documentFits) return 'document';
  if (!facts.amountFits) return 'amount';
  if (!facts.answerReads) return 'answer';
  return null;
}

/** The day a payment that waits for its invoice starts to ask: two weeks after it. */
export function invoiceAsksOn(bookingDate: FinanceDate): FinanceDate {
  return addDays(bookingDate, INVOICE_WAIT_DAYS);
}

/** Whether a payment still waits quietly for its invoice on `today`. */
export function waitsForInvoice(bookingDate: FinanceDate, today: FinanceDate): boolean {
  return today < invoiceAsksOn(bookingDate);
}

/**
 * A customer's payment split into turnover and VAT at the rate the owner named: the payment is the total with VAT, so
 * at 21% the turnover is 100/121 of it, rounded to the cent, and the VAT the rest. At 0% it is all turnover.
 */
export function customerPaidSplit(
  gross: number,
  rate: Exclude<CustomerPaidVat, 'unknown'>,
): { base: number; vat: number } {
  const r = Number(rate);
  if (r === 0) return { base: gross, vat: 0 };
  const sign = gross < 0 ? -1 : 1;
  const base = sign * Math.round((Math.abs(gross) * 100) / (100 + r));
  return { base, vat: gross - base };
}
