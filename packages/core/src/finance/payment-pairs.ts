/**
 * Payments that fit one invoice (docs/architecture/finance.md, To do): a bank line that waits and an invoice, booked or
 * not, that fit each other and nothing else, so To do can offer to book the two together in one tap.
 *
 * A line *fits* an invoice when the money is exactly what the invoice comes to (once booked, what is still open on it),
 * the right way and in the same currency; the line is dated from 14 days before to 60 days after the invoice's date
 * (C1's document window; a card payment by the card's own day); and the double check on costs calls the two the same
 * party (`pairParties`: the line's account is the party's, the line names the invoice's number or payment reference in
 * full, else the names match, a card payment's shop standing in for its name). A
 * line of one business fits only that business's invoices; an invoice in no business yet (one that waits for “Which
 * business?”) fits a line of any business, which then tells whose it is. A *pair* is a line and an invoice that each
 * fit only the other: two invoices of the same price, or two payments that could be the one, pair with nothing.
 *
 * A payment *names an invoice apart* when it names the invoice's number or payment reference in full (as `pairParties`
 * reads them) and every other invoice weighed with it has its own value in that field, which the payment doesn't name: a
 * customer number on one bill only, or on all of them, sets none apart; nor does a value that names nothing (“nvt”). Among the invoices a payment fits it takes the
 * one it names apart, and an invoice several payments fit takes the one payment that names it.
 *
 * One supplier's bills of the same amount (a subscription, a monthly fee) recur: when its party has another bill of
 * that amount in the payment's business (as billed, before part payments), open or paid, at any date, a payment pairs
 * with it only when it names it apart from those. Without such a name they stay unpaired: a bill skipped, missing or
 * paid twice would shift every guess by one. A bill whose party isn't known, in the same business, could be any
 * party's and counts for each.
 *
 * A payment that names another of its party's invoices (a part payment of a bigger one, a bill of another month, one
 * paid already) pays that one, whatever else fits: it pairs with nothing; so does one that names two of the invoices it
 * fits. One whose name is another known party's (exactly, else as bank lines compare names, also when it matches the
 * invoice party's as well), or the name of several, never fits on a number or a name alone, only on the account:
 * invoice numbers repeat between suppliers, names contain each other (“Voorbeeld Print Holding” and “Voorbeeld
 * Print”), and two firms can share a name. An account several parties hold (a factoring firm's) never fits by itself.
 * On a payment a provider collected (“Allekabels B.V. via Stichting Mollie Payments”) only the name before “via”
 * counts, and the account, the provider's, says nothing.
 *
 * Receipts never pair: one may have been paid in cash or privately, and a receipt finds its payment its own way. Pure.
 */
import type { DossierKind, FinanceDate } from '../domain/finance.js';
import { DOCUMENT_FIT_AFTER_DAYS, DOCUMENT_FIT_BEFORE_DAYS } from './answers.js';
import { isStrongReference, mentionsReference } from './booking.js';
import { bankLinePaidOn } from './card-payments.js';
import { normalizeIban, normalizeInvoiceNumber } from './fields.js';
import { type PairLineFacts, pairParties } from './pairs.js';
import { addDays, isCalendarDate } from './periods.js';

/** The kinds of invoice a payment pairs with. */
export type PaymentPairKind =
  | 'purchase_invoice'
  | 'purchase_credit_note'
  | 'sales_invoice'
  | 'sales_credit_note';

/** The way the money of an invoice of this kind that comes to more than nothing moves: out (−1) or in (1). */
const PAYMENT_SIGN: Readonly<Record<PaymentPairKind, -1 | 1>> = {
  purchase_invoice: -1,
  purchase_credit_note: 1,
  sales_invoice: 1,
  sales_credit_note: -1,
};

export function isPaymentPairKind(kind: DossierKind | string): kind is PaymentPairKind {
  return Object.hasOwn(PAYMENT_SIGN, kind);
}

/** A payment that waits: a bank line `new` without a draft, on a day the books take, not to an own account. */
export interface PairPaymentFacts extends PairLineFacts {
  id: string;
  administrationId: string;
  /** The counterparties whose name is exactly the line's, as their rows keep names (none when nobody has it). */
  nameHolderIds?: readonly string[];
  /**
   * The counterparties whose name matches the line's as bank lines compare names (the same name, or one containing the
   * other: `counterpartyNamesMatch`); `nameHolderIds` when not given.
   */
  nameMatchIds?: readonly string[];
}

/** An invoice a payment may be for: a document not booked yet, or what is open on one once it is. */
export interface PairInvoiceFacts {
  id: string;
  /** Its business; null while it waits for “Which business?”. */
  administrationId: string | null;
  kind: DossierKind | string;
  /**
   * What the payment must be, in `currency`: a document's total (a credit note's as a positive amount), or once booked
   * what is still open on it the way it is owed. Less than nothing turns the payment around.
   */
  amount: number | null;
  currency: string | null;
  /** The invoice's own date (else the day it was booked). */
  date: FinanceDate | null;
  counterpartyId: string | null;
  counterpartyName: string | null;
  counterpartyIbans: readonly string[];
  invoiceNumber: string | null;
  paymentReference: string | null;
  /**
   * Paid already: it never pairs, but its amount and references count as its party's (a bill that recurs, a payment that
   * names it).
   */
  paid?: boolean;
  /** What the bill came to before part payments, when `amount` is what is left of it: bills recur by this. */
  billed?: number | null;
}

/** Whether `line` is a payment of exactly `invoice`, as the header says. Pure. */
export function paymentFits(line: PairPaymentFacts, invoice: PairInvoiceFacts): boolean {
  if (invoice.paid || !isPaymentPairKind(invoice.kind) || !invoice.amount || !invoice.currency) return false;
  // A credit note's amounts are positive; one read below zero says nothing sure about which way its money goes.
  if (invoice.amount < 0 && (invoice.kind === 'purchase_credit_note' || invoice.kind === 'sales_credit_note'))
    return false;
  if (invoice.administrationId !== null && invoice.administrationId !== line.administrationId) return false;
  if (invoice.currency.toUpperCase() !== line.currency.toUpperCase()) return false;
  if (line.amount !== PAYMENT_SIGN[invoice.kind] * invoice.amount) return false;
  if (!invoice.date || !isCalendarDate(invoice.date) || !isCalendarDate(line.bookingDate)) return false;
  // A card payment is dated by the card's own day, which its words give; the bank books it a day or two later.
  const paidOn = bankLinePaidOn(line);
  if (paidOn < addDays(invoice.date, -DOCUMENT_FIT_BEFORE_DAYS)) return false;
  if (paidOn > addDays(invoice.date, DOCUMENT_FIT_AFTER_DAYS)) return false;
  // On a payment a provider collected (“… via Stichting Mollie Payments”) the account and the name after “via” are the
  // provider's, which many shops share: only the shop's name before it says whom the payment is for.
  const payee = payeeName(line.counterpartyName);
  const ibans = payee === line.counterpartyName ? invoice.counterpartyIbans : [];
  const party = pairParties(
    { ...line, counterpartyName: payee },
    {
      kind: invoice.kind,
      totalGross: invoice.amount,
      currency: invoice.currency,
      date: invoice.date,
      counterpartyId: invoice.counterpartyId,
      counterpartyName: invoice.counterpartyName,
      counterpartyIbans: ibans,
      invoiceNumber: invoice.invoiceNumber,
      paymentReference: invoice.paymentReference,
    },
  );
  if (party !== 'same') return false;
  // An account several parties hold (a factoring firm's) says nothing by itself: the name or a reference must.
  if ((line.ibanHolderIds ?? []).length > 1) {
    const unshared = pairParties(
      { ...line, counterpartyName: payee, counterpartyIban: null, ibanHolderIds: [] },
      {
        kind: invoice.kind,
        totalGross: invoice.amount,
        currency: invoice.currency,
        date: invoice.date,
        counterpartyId: invoice.counterpartyId,
        counterpartyName: invoice.counterpartyName,
        counterpartyIbans: [],
        invoiceNumber: invoice.invoiceNumber,
        paymentReference: invoice.paymentReference,
      },
    );
    if (unshared !== 'same') return false;
  }
  // Another known party's name, or a name several parties have: only the invoice party's own account says it paid this
  // one. The exact name decides when someone has it (“Voorbeeld Print Holding” is the holding's, though it contains
  // “Voorbeeld Print”); else any other party whose name matches as bank lines compare them leaves doubt.
  const exact = line.nameHolderIds ?? [];
  const matches = line.nameMatchIds ?? exact;
  const another =
    exact.length > 0
      ? invoice.counterpartyId === null || !exact.includes(invoice.counterpartyId)
      : matches.some((id) => id !== invoice.counterpartyId);
  if (!another && exact.length <= 1) return true;
  const iban = normalizeIban(line.counterpartyIban);
  return iban !== null && ibans.some((i) => normalizeIban(i) === iban);
}

/** The pairs among waiting payments and invoices: each way, by id. */
export interface PaymentPairs {
  /** By payment id: the one invoice it pays. */
  invoiceOf: ReadonlyMap<string, string>;
  /** By invoice id: the one payment of it. */
  paymentOf: ReadonlyMap<string, string>;
}

const amountKey = (amount: number, currency: string) => `${Math.abs(amount)}|${currency.toUpperCase()}`;

const REFERENCE_FIELDS = [
  ['invoiceNumber', 5],
  ['paymentReference', 6],
] as const;

/** Whether `line` names `ref` in full, as strongly as `pairParties` needs (the exact amount backing it). */
function names(line: PairPaymentFacts, ref: string | null, minLength: number): boolean {
  return (
    mentionsReference(`${line.description} ${line.endToEndId ?? ''}`, ref, minLength) &&
    isStrongReference(ref, { iban: false, exactAmount: true })
  );
}

/** Whether `ref` is a reference a payment could name, as `names` reads one: not a word like “nvt” or a blank. */
function nameable(ref: string | null, minLength: number): boolean {
  const key = normalizeInvoiceNumber(ref);
  return (
    key !== null && key.length >= minLength && isStrongReference(ref, { iban: false, exactAmount: true })
  );
}

/** Whether `line` names `invoice` apart from `others` (see the header). */
function namesApart(
  line: PairPaymentFacts,
  invoice: PairInvoiceFacts,
  others: readonly PairInvoiceFacts[],
): boolean {
  return REFERENCE_FIELDS.some(
    ([field, min]) =>
      names(line, invoice[field], min) &&
      others.every((o) => o === invoice || (nameable(o[field], min) && !names(line, o[field], min))),
  );
}

/** Whether `line` names `other` by a reference that isn't also `invoice`'s own. */
function namesOther(line: PairPaymentFacts, invoice: PairInvoiceFacts, other: PairInvoiceFacts): boolean {
  const own = new Set([invoice.invoiceNumber, invoice.paymentReference].map(normalizeInvoiceNumber));
  return REFERENCE_FIELDS.some(([field, min]) => {
    const key = normalizeInvoiceNumber(other[field]);
    return key !== null && !own.has(key) && names(line, other[field], min);
  });
}

/** Whether `line` names `invoice` by its number or payment reference, whatever else it names. */
const namesAny = (line: PairPaymentFacts, invoice: PairInvoiceFacts) =>
  REFERENCE_FIELDS.some(([field, min]) => names(line, invoice[field], min));

/**
 * The sizes a bill recurs at: what is open of it and what it came to. Nothing (a zero, an unknown total) is no size,
 * so a credit note's empty item never holds back another's refund.
 */
const sizesOf = (i: PairInvoiceFacts): string[] => {
  if (!i.currency) return [];
  const currency = i.currency;
  return [i.amount, i.billed].flatMap((size) => (size ? [amountKey(size, currency)] : []));
};

/** Adds `value` to the list at `key`, in place. */
function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** Of `fits`, the one `isNamed` picks when it picks exactly one, else all of them. */
function narrowed<T>(fits: readonly T[], isNamed: (fit: T) => boolean): readonly T[] {
  if (fits.length < 2) return fits;
  const named = fits.filter(isNamed);
  return named.length === 1 ? named : fits;
}

/** The payments and invoices that fit each other and nothing else (`paymentFits`, narrowed by name). Pure. */
export function paymentPairs(
  payments: readonly PairPaymentFacts[],
  invoices: readonly PairInvoiceFacts[],
): PaymentPairs {
  // Only an exact amount fits, so each payment is weighed against the invoices of its amount alone.
  const byAmount = new Map<string, PairInvoiceFacts[]>();
  // A party's invoices of any amount, paid ones too: what recurs, and what a payment may name instead.
  const ofParty = new Map<string, PairInvoiceFacts[]>();
  // By business: the bills nobody is known to have sent, which could be any party's.
  const ofNobody = new Map<string | null, PairInvoiceFacts[]>();
  for (const invoice of invoices) {
    if (invoice.counterpartyId) pushTo(ofParty, invoice.counterpartyId, invoice);
    else pushTo(ofNobody, invoice.administrationId, invoice);
    if (invoice.paid || !invoice.amount || !invoice.currency || !isPaymentPairKind(invoice.kind)) continue;
    const key = amountKey(invoice.amount, invoice.currency);
    pushTo(byAmount, key, invoice);
  }
  const fitsOf = new Map<PairPaymentFacts, PairInvoiceFacts[]>();
  const paymentsOf = new Map<PairInvoiceFacts, PairPaymentFacts[]>();
  for (const line of payments) {
    const fits = (byAmount.get(amountKey(line.amount, line.currency)) ?? []).filter((invoice) =>
      paymentFits(line, invoice),
    );
    fitsOf.set(line, fits);
    for (const invoice of fits) pushTo(paymentsOf, invoice, line);
  }
  const invoiceOf = new Map<string, string>();
  const paymentOf = new Map<string, string>();
  for (const [line, fits] of fitsOf) {
    if (fits.filter((invoice) => namesAny(line, invoice)).length > 1) continue;
    const mine = narrowed(fits, (invoice) => namesApart(line, invoice, fits));
    const [invoice] = mine;
    if (mine.length !== 1 || !invoice?.amount || !invoice.currency) continue;
    const theirs = narrowed(paymentsOf.get(invoice) ?? [], (other) => namesApart(other, invoice, []));
    if (theirs.length !== 1 || theirs[0] !== line) continue;
    const party = (invoice.counterpartyId && ofParty.get(invoice.counterpartyId)) || [];
    if (party.some((other) => other !== invoice && namesOther(line, invoice, other))) continue;
    // Bills nobody is known to have sent, in the payment's business or in none yet, could be this party's too.
    const unknown = [...(ofNobody.get(line.administrationId) ?? []), ...(ofNobody.get(null) ?? [])];
    const sizes = new Set(sizesOf(invoice));
    // Another business's bills are no doubt here: a payment of this business pays this business's bills.
    const ours = party.filter(
      (o) => o.administrationId === null || o.administrationId === line.administrationId,
    );
    const recurs = [...ours, ...unknown].filter(
      (other) => other !== invoice && sizesOf(other).some((size) => sizes.has(size)),
    );
    if (recurs.length > 0 && !namesApart(line, invoice, recurs)) continue;
    invoiceOf.set(line.id, invoice.id);
    paymentOf.set(invoice.id, line.id);
  }
  return { invoiceOf, paymentOf };
}

/**
 * Words on a bank line that say a payment provider collected it for the shop (“Allekabels B.V. via Stichting Mollie
 * Payments”, “Secretlab EU via Stripe Technology Europe”): its account is the provider's, which many shops share.
 */
const PROVIDER_WORDS =
  /\bvia\b|\b(mollie|stripe|adyen|paypal|buckaroo|multisafepay|pay\.nl|ccv|worldline|worldpay|klarna|riverty|afterpay|billie|ingenico|sisow|targetpay|icepay|ogone|globalcollect|paddle|lemon ?squeezy|chargebee|gocardless|tikkie|sumup|zettle|mangopay|cm\.com|cm payments|derdengelden|online ?betaalplatform)\b/i;

/** Whether a bank line's party is a payment provider collecting for someone else, as its name says. Pure. */
export function collectedByProvider(counterpartyName: string | null | undefined): boolean {
  return Boolean(counterpartyName && PROVIDER_WORDS.test(counterpartyName));
}

/**
 * Whom a payment is for, as its name says: on one a provider collected (“Allekabels B.V. via Stichting Mollie
 * Payments”) the shop's name before “via”, else the whole name. Pure.
 */
export function payeeName(counterpartyName: string | null): string | null {
  const via = counterpartyName?.search(/\bvia\b/i) ?? -1;
  return (via > 0 && counterpartyName?.slice(0, via).trim()) || counterpartyName;
}
