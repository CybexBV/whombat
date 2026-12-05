/**
 * Payments that fit one invoice (docs/architecture/finance.md, To do): a bank line that waits and an invoice, booked or
 * not, that fit each other and nothing else, so To do can offer to book the two together in one tap.
 *
 * A line *fits* an invoice when the money is exactly what the invoice comes to (once booked, what is still open on it),
 * the right way and in the same currency; the line is dated from 14 days before to 60 days after the invoice's date
 * (C1's document window); and the double check on costs calls the two the same party (`pairParties`: the line's
 * account is the party's, the line names the invoice's number or payment reference in full, else the names match). A
 * line of one business fits only that business's invoices; an invoice in no business yet (one that waits for “Which
 * business?”) fits a line of any business, which then tells whose it is. A *pair* is a line and an invoice that each
 * fit only the other: two invoices of the same price, or two payments that could be the one, pair with nothing.
 *
 * One supplier's bills of the same amount (a subscription, a monthly fee) fit each other's payments too. When such a
 * group of lines and invoices fit only among themselves, hold as many payments as invoices, all of one supplier and one
 * business, and the oldest payment fits the oldest invoice, the next the next, and so on, they pair in that order: bills
 * are paid in the order they come.
 *
 * Receipts never pair: one may have been paid in cash or privately, and a receipt finds its payment its own way. Pure.
 */
import type { DossierKind, FinanceDate } from '../domain/finance.js';
import { DOCUMENT_FIT_AFTER_DAYS, DOCUMENT_FIT_BEFORE_DAYS } from './answers.js';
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
}

/** Whether `line` is a payment of exactly `invoice`, as the header says. Pure. */
export function paymentFits(line: PairPaymentFacts, invoice: PairInvoiceFacts): boolean {
  if (!isPaymentPairKind(invoice.kind) || !invoice.amount || !invoice.currency) return false;
  if (invoice.administrationId !== null && invoice.administrationId !== line.administrationId) return false;
  if (invoice.currency.toUpperCase() !== line.currency.toUpperCase()) return false;
  if (line.amount !== PAYMENT_SIGN[invoice.kind] * invoice.amount) return false;
  if (!invoice.date || !isCalendarDate(invoice.date) || !isCalendarDate(line.bookingDate)) return false;
  if (line.bookingDate < addDays(invoice.date, -DOCUMENT_FIT_BEFORE_DAYS)) return false;
  if (line.bookingDate > addDays(invoice.date, DOCUMENT_FIT_AFTER_DAYS)) return false;
  const party = pairParties(line, {
    kind: invoice.kind,
    totalGross: invoice.amount,
    currency: invoice.currency,
    date: invoice.date,
    counterpartyId: invoice.counterpartyId,
    counterpartyName: invoice.counterpartyName,
    counterpartyIbans: invoice.counterpartyIbans,
    invoiceNumber: invoice.invoiceNumber,
    paymentReference: invoice.paymentReference,
  });
  return party === 'same';
}

/** The pairs among waiting payments and invoices: each way, by id. */
export interface PaymentPairs {
  /** By payment id: the one invoice it pays. */
  invoiceOf: ReadonlyMap<string, string>;
  /** By invoice id: the one payment of it. */
  paymentOf: ReadonlyMap<string, string>;
}

const amountKey = (amount: number, currency: string) => `${Math.abs(amount)}|${currency.toUpperCase()}`;

/** The payments and invoices that fit each other and nothing else (`paymentFits`). Pure. */
export function paymentPairs(
  payments: readonly PairPaymentFacts[],
  invoices: readonly PairInvoiceFacts[],
): PaymentPairs {
  // Only an exact amount fits, so each payment is weighed against the invoices of its amount alone.
  const byAmount = new Map<string, PairInvoiceFacts[]>();
  for (const invoice of invoices) {
    if (!invoice.amount || !invoice.currency || !isPaymentPairKind(invoice.kind)) continue;
    const key = amountKey(invoice.amount, invoice.currency);
    byAmount.set(key, [...(byAmount.get(key) ?? []), invoice]);
  }
  const fitsOf = new Map<string, string[]>();
  const paymentsOf = new Map<string, string[]>();
  for (const line of payments) {
    const fits = (byAmount.get(amountKey(line.amount, line.currency)) ?? []).filter((invoice) =>
      paymentFits(line, invoice),
    );
    fitsOf.set(
      line.id,
      fits.map((f) => f.id),
    );
    for (const invoice of fits) paymentsOf.set(invoice.id, [...(paymentsOf.get(invoice.id) ?? []), line.id]);
  }
  const invoiceOf = new Map<string, string>();
  const paymentOf = new Map<string, string>();
  for (const [lineId, fits] of fitsOf) {
    const [invoiceId] = fits;
    if (fits.length !== 1 || !invoiceId) continue;
    const lines = paymentsOf.get(invoiceId) ?? [];
    if (lines.length !== 1) continue;
    invoiceOf.set(lineId, invoiceId);
    paymentOf.set(invoiceId, lineId);
  }
  const lineById = new Map(payments.map((p) => [p.id, p]));
  const invoiceById = new Map(invoices.map((i) => [i.id, i]));
  for (const group of fitGroups(fitsOf, paymentsOf, invoiceOf)) {
    const order = inDateOrder(group, lineById, invoiceById, fitsOf);
    for (const [lineId, invoiceId] of order) {
      invoiceOf.set(lineId, invoiceId);
      paymentOf.set(invoiceId, lineId);
    }
  }
  return { invoiceOf, paymentOf };
}

/** The lines and invoices that fit one another, directly or through others: each group once, without the pairs made. */
function fitGroups(
  fitsOf: ReadonlyMap<string, readonly string[]>,
  paymentsOf: ReadonlyMap<string, readonly string[]>,
  paired: ReadonlyMap<string, string>,
): { lines: string[]; invoices: string[] }[] {
  const seenLines = new Set<string>(paired.keys());
  const seenInvoices = new Set<string>();
  const groups: { lines: string[]; invoices: string[] }[] = [];
  for (const [start, fits] of fitsOf) {
    if (seenLines.has(start) || fits.length === 0) continue;
    const group = { lines: [] as string[], invoices: [] as string[] };
    const lines = [start];
    seenLines.add(start);
    for (let lineId = lines.pop(); lineId !== undefined; lineId = lines.pop()) {
      group.lines.push(lineId);
      for (const invoiceId of fitsOf.get(lineId) ?? []) {
        if (seenInvoices.has(invoiceId)) continue;
        seenInvoices.add(invoiceId);
        group.invoices.push(invoiceId);
        for (const other of paymentsOf.get(invoiceId) ?? []) {
          if (seenLines.has(other)) continue;
          seenLines.add(other);
          lines.push(other);
        }
      }
    }
    if (group.lines.length > 1) groups.push(group);
  }
  return groups;
}

/**
 * A group's pairs in date order (see the header): none unless it holds as many payments as invoices, of one supplier
 * and one business, and each payment fits the invoice at its place.
 */
function inDateOrder(
  group: { lines: string[]; invoices: string[] },
  lineById: ReadonlyMap<string, PairPaymentFacts>,
  invoiceById: ReadonlyMap<string, PairInvoiceFacts>,
  fitsOf: ReadonlyMap<string, readonly string[]>,
): [string, string][] {
  if (group.lines.length !== group.invoices.length) return [];
  const lines = group.lines.flatMap((id) => lineById.get(id) ?? []);
  const invoices = group.invoices.flatMap((id) => invoiceById.get(id) ?? []);
  if (lines.length !== group.lines.length || invoices.length !== group.invoices.length) return [];
  const [first] = invoices;
  if (!first?.counterpartyId) return [];
  if (
    invoices.some(
      (i) => i.counterpartyId !== first.counterpartyId || i.administrationId !== first.administrationId,
    )
  )
    return [];
  if (lines.some((l) => l.administrationId !== lines[0]?.administrationId)) return [];
  lines.sort((a, b) => a.bookingDate.localeCompare(b.bookingDate) || a.id.localeCompare(b.id));
  invoices.sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '') || a.id.localeCompare(b.id));
  const order: [string, string][] = [];
  for (const [k, line] of lines.entries()) {
    const invoice = invoices[k];
    if (!invoice || !(fitsOf.get(line.id) ?? []).includes(invoice.id)) return [];
    order.push([line.id, invoice.id]);
  }
  return order;
}

/**
 * Words on a bank line that say a payment provider collected it for the shop (“Allekabels B.V. via Stichting Mollie
 * Payments”, “Secretlab EU via Stripe Technology Europe”): its account is the provider's, which many shops share.
 */
const PROVIDER_WORDS =
  /\bvia\b|\b(mollie|stripe|adyen|paypal|buckaroo|multisafepay|pay\.nl|ccv|worldline|klarna|riverty|afterpay|ingenico|sisow|targetpay|icepay|ogone|globalcollect|paddle|lemon ?squeezy|chargebee|gocardless|tikkie)\b/i;

/** Whether a bank line's party is a payment provider collecting for someone else, as its name says. Pure. */
export function collectedByProvider(counterpartyName: string | null | undefined): boolean {
  return Boolean(counterpartyName && PROVIDER_WORDS.test(counterpartyName));
}
