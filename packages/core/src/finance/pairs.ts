/**
 * Finance's double check on costs (docs/architecture/finance.md, release C2's check): a payment booked as a cost and a
 * purchase document with exactly the same amount may be one purchase counted twice.
 *
 * - A *pair* is a bank line and a purchase document (a purchase invoice or receipt, a purchase credit note) of the same
 *   business, in the same currency, with exactly the same amount the right way round (money out for an invoice or
 *   receipt, money in for a credit note or for an invoice that comes to less than nothing), the payment dated from 14
 *   days before to 60 days after the document's date (C1's document window). When line and document are of the same
 *   party (`pairParties`: the line's IBAN among the party's, else the document's number or payment reference named in
 *   full unless another supplier is known to hold the line's IBAN, else the same name as matching compares names)
 *   Whombat holds the cost draft until the owner answers; otherwise it is a note on the accountant's list.
 * - A *cost booking* of a line books the line on expense (or asset) accounts, with VAT lines at most, and no open item.
 *   *Same purchase* can undo it only when it is *simple*: the bank's line, one cost line and at most one VAT line, in
 *   the books' currency.
 *
 * Pure: shared by the server's `look`, approval, accountant's list and the apps.
 */
import type {
  AccountRole,
  AccountType,
  DossierKind,
  DraftAnswer,
  FinanceDate,
  ProposalLine,
  PurchasePairDocumentKind,
} from '../domain/finance.js';
import { DOCUMENT_FIT_AFTER_DAYS, DOCUMENT_FIT_BEFORE_DAYS } from './answers.js';
import { counterpartyNamesMatch, isStrongReference, mentionsReference } from './booking.js';
import { readCardPayment } from './card-payments.js';
import { normalizeIban } from './fields.js';
import { addDays, isCalendarDate } from './periods.js';

/** The answers that book a payment as a cost without a receipt (offered from release C2's answers). */
export const COST_ANSWERS = ['receipt_lost', 'no_receipt_kind'] as const satisfies readonly DraftAnswer[];
export type CostAnswer = (typeof COST_ANSWERS)[number];

export function isCostAnswer(answer: DraftAnswer | string | null | undefined): answer is CostAnswer {
  return answer === 'receipt_lost' || answer === 'no_receipt_kind';
}

/** An account of the chart as a cost answer looks at it. */
export interface CostAnswerChartAccount {
  code: string;
  name: string;
  type: AccountType;
  role: AccountRole | string | null;
  activeFrom: FinanceDate | null;
  activeUntil: FinanceDate | null;
}

/**
 * Whether a cost answer may book on `account` on `day`: a cost account (an expense without a role, or with the bank's
 * costs) open that day. A balance account never is, though most have no role: cash, accumulated depreciation, prepaid
 * or accrued amounts and fixed assets are the accountant's to book, and an account with another role (wages, rounding)
 * is where its own bookings go. Pure.
 */
export function isCostAnswerAccount(account: CostAnswerChartAccount, day: FinanceDate): boolean {
  const open =
    (account.activeFrom === null || account.activeFrom <= day) &&
    (account.activeUntil === null || account.activeUntil >= day);
  return open && account.type === 'expense' && (account.role === null || account.role === 'bank_costs');
}

/** The accounts a cost answer offers on `day`, by code. Pure. */
export function costAnswerAccounts<A extends CostAnswerChartAccount>(
  chart: readonly A[],
  day: FinanceDate,
): A[] {
  return chart
    .filter((a) => isCostAnswerAccount(a, day))
    .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
}

/** The way money moves for a document of this kind that comes to more than nothing. */
const PAIR_SIGN: Readonly<Record<PurchasePairDocumentKind, -1 | 1>> = {
  purchase_invoice: -1,
  receipt: -1,
  purchase_credit_note: 1,
};

export function isPurchasePairKind(kind: DossierKind | string): kind is PurchasePairDocumentKind {
  return kind === 'purchase_invoice' || kind === 'receipt' || kind === 'purchase_credit_note';
}

/**
 * The way the money of a document's payment moves: out (−1) for an invoice or receipt, in (1) for a credit note or an
 * invoice that comes to less than nothing; 0 for nothing or another kind. Pure.
 */
export function pairPaymentSign(doc: Pick<PairDocumentFacts, 'kind' | 'totalGross'>): -1 | 0 | 1 {
  if (!isPurchasePairKind(doc.kind) || !doc.totalGross) return 0;
  return (PAIR_SIGN[doc.kind] * Math.sign(doc.totalGross)) as -1 | 1;
}

/** The bank line side of a pair. */
export interface PairLineFacts {
  amount: number;
  currency: string;
  bookingDate: FinanceDate;
  counterpartyName: string | null;
  counterpartyIban: string | null;
  description: string;
  endToEndId: string | null;
  /** The counterparties known to hold the line's IBAN (none when it has none or nobody holds it). */
  ibanHolderIds?: readonly string[];
}

/** The document side of a pair: what its fields say, with its party's known IBANs. */
export interface PairDocumentFacts {
  kind: DossierKind | string;
  /** What it comes to, in `currency` (a credit note's as a positive amount): its total, else its amount due. */
  totalGross: number | null;
  currency: string | null;
  /** The document's own date, else the day it arrived. */
  date: FinanceDate | null;
  /** Its counterparty in the books, when it has one. */
  counterpartyId?: string | null;
  counterpartyName: string | null;
  counterpartyIbans: readonly string[];
  invoiceNumber: string | null;
  paymentReference: string | null;
}

/** What line and document say of their parties: the same, known to differ, or nothing either way. */
export type PairParties = 'same' | 'different' | 'unknown';

/**
 * Whether line and document are of the same party, in this order:
 * - the line's IBAN is one the document's party is known by: the same;
 * - another counterparty is known to hold the line's IBAN: another supplier was paid, whatever the words say;
 * - the line names the document's number or payment reference in full, as strongly as the matcher needs (A1's
 *   lengths, the exact amount backing it): the same, whatever name it carries, since payment providers (Mollie, Adyen,
 *   PayPal, Stripe) collect under their own name and IBAN with the shop's invoice number in the words;
 * - both IBANs known and different, or both names known and not matching as bank matching compares them: different;
 * - names that match: the same; a card payment without a name whose shop (`readCardPayment`) matches: the same;
 *   otherwise nothing tells.
 * Invoice numbers are only unique per supplier, so a reference never joins a line to a document when the line's IBAN
 * is known to be another supplier's. Pure.
 */
export function pairParties(line: PairLineFacts, doc: PairDocumentFacts): PairParties {
  const iban = normalizeIban(line.counterpartyIban);
  const docIbans = doc.counterpartyIbans.flatMap((i) => normalizeIban(i) ?? []);
  if (iban && docIbans.includes(iban)) return 'same';
  if (iban && (line.ibanHolderIds ?? []).some((id) => id !== doc.counterpartyId)) return 'different';
  const text = `${line.description} ${line.endToEndId ?? ''}`;
  // The exact amount backs the reference, so a number counts from 5 characters (A1's rule without an IBAN).
  const named = (ref: string | null, minLength: number) =>
    mentionsReference(text, ref, minLength) && isStrongReference(ref, { iban: false, exactAmount: true });
  if (named(doc.invoiceNumber, 5) || named(doc.paymentReference, 6)) return 'same';
  if (iban && docIbans.length > 0) return 'different';
  if (line.counterpartyName?.trim() && doc.counterpartyName?.trim()) {
    return counterpartyNamesMatch(line.counterpartyName, doc.counterpartyName) ? 'same' : 'different';
  }
  // A card payment has no name, but its words name the shop: one that matches tells; a shop's card name often isn't its
  // legal one, so one that doesn't says nothing.
  const shop = line.counterpartyName?.trim() ? null : readCardPayment(line.description)?.merchant;
  if (shop && doc.counterpartyName?.trim() && counterpartyNamesMatch(shop, doc.counterpartyName))
    return 'same';
  return 'unknown';
}

/** Whether line and document are of the same party (`pairParties`). Pure. */
export function isSamePairParty(line: PairLineFacts, doc: PairDocumentFacts): boolean {
  return pairParties(line, doc) === 'same';
}

/** Whether the line and the document are a pair, and whether by the same party or by the amount alone. Pure. */
export function purchasePairOf(line: PairLineFacts, doc: PairDocumentFacts): 'party' | 'amount' | null {
  if (!isPurchasePairKind(doc.kind)) return null;
  if (doc.totalGross === null || doc.totalGross === 0 || !doc.currency) return null;
  if (doc.currency.toUpperCase() !== line.currency.toUpperCase()) return null;
  // An invoice that comes to less than nothing is money coming back, as a credit note is.
  if (Math.sign(line.amount) !== pairPaymentSign(doc)) return null;
  if (Math.abs(line.amount) !== Math.abs(doc.totalGross)) return null;
  if (!doc.date || !isCalendarDate(doc.date) || !isCalendarDate(line.bookingDate)) return null;
  if (line.bookingDate < addDays(doc.date, -DOCUMENT_FIT_BEFORE_DAYS)) return null;
  if (line.bookingDate > addDays(doc.date, DOCUMENT_FIT_AFTER_DAYS)) return null;
  return isSamePairParty(line, doc) ? 'party' : 'amount';
}

/** What `costBookingOf` needs of an account. */
export interface CostBookingAccount {
  code: string;
  type: AccountType;
  role: AccountRole | string | null;
}

const VAT_ROLES: ReadonlySet<string> = new Set(['vat_receivable', 'vat_payable', 'vat_reverse_charge']);

/** Why *Same purchase* can't undo a cost booking by itself: more than one cost line, a second VAT line, another currency. */
export type CostBookingSnag = 'costs' | 'vat' | 'currency';

/**
 * Whether a bank draft's lines book its line as a cost: the line's bank account once, and otherwise only accounts of
 * expense (or a role-less asset that holds no bank account) and VAT, with no open item and no placeholder. `simple`
 * when it is the bank's line, one cost line and at most one VAT line in the books' currency; `snag` says what keeps it
 * from being simple. Null when it is no cost booking. Pure.
 */
export function costBookingOf(
  lines: readonly Pick<ProposalLine, 'accountCode' | 'itemRef' | 'placeholder' | 'sourceCurrency'>[],
  bankAccountCode: string,
  accounts: ReadonlyMap<string, CostBookingAccount>,
  bankLedgerCodes: ReadonlySet<string>,
): { simple: boolean; snag: CostBookingSnag | null } | null {
  let bank = 0;
  let cost = 0;
  let vat = 0;
  for (const l of lines) {
    if (l.itemRef || l.placeholder) return null;
    if (l.accountCode === bankAccountCode) {
      bank += 1;
      continue;
    }
    const account = accounts.get(l.accountCode);
    if (!account) return null;
    if (account.role && VAT_ROLES.has(account.role)) {
      vat += 1;
      continue;
    }
    const isCost =
      account.type === 'expense' ||
      (account.type === 'asset' && account.role === null && !bankLedgerCodes.has(account.code));
    if (!isCost) return null;
    cost += 1;
  }
  if (bank !== 1 || cost === 0) return null;
  const snag: CostBookingSnag | null = lines.some((l) => l.sourceCurrency)
    ? 'currency'
    : cost > 1
      ? 'costs'
      : vat > 1
        ? 'vat'
        : null;
  return { simple: snag === null, snag };
}
