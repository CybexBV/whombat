/**
 * Finance's double check on costs (docs/architecture/finance.md, release C2's check): a payment booked as a cost and a
 * purchase document with exactly the same amount may be one purchase counted twice.
 *
 * - A *pair* is a bank line and a purchase document (a purchase invoice or receipt, a purchase credit note) of the same
 *   business, in the same currency, with exactly the same amount the right way round (money out for an invoice or
 *   receipt, money in for a credit note or for an invoice that comes to less than nothing), the payment dated from 14
 *   days before to 60 days after the document's date (C1's document window). When line and document are of the same
 *   party (the line's IBAN among the party's when both are known, else the same name as matching compares names, and
 *   only when neither tells, the document's number or payment reference named in the line) Whombat holds the cost
 *   draft until the owner answers; otherwise it is a note on the accountant's list.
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
 * Whether a cost answer may book on `account` on `day`: an expense account without a role or with the bank's costs, or
 * an asset without a role that holds no bank account (a purchase kept as an asset), open that day. Accounts with
 * another role (wages, rounding, VAT, items, suspense) are where their own bookings go, never a lost receipt. Pure.
 */
export function isCostAnswerAccount(
  account: CostAnswerChartAccount,
  day: FinanceDate,
  bankLedgerCodes: ReadonlySet<string>,
): boolean {
  const open =
    (account.activeFrom === null || account.activeFrom <= day) &&
    (account.activeUntil === null || account.activeUntil >= day);
  if (!open) return false;
  if (account.type === 'expense') return account.role === null || account.role === 'bank_costs';
  return account.type === 'asset' && account.role === null && !bankLedgerCodes.has(account.code);
}

/** The accounts a cost answer offers on `day`, by code. Pure. */
export function costAnswerAccounts<A extends CostAnswerChartAccount>(
  chart: readonly A[],
  day: FinanceDate,
  bankLedgerCodes: ReadonlySet<string>,
): A[] {
  return chart
    .filter((a) => isCostAnswerAccount(a, day, bankLedgerCodes))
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

/** The bank line side of a pair. */
export interface PairLineFacts {
  amount: number;
  currency: string;
  bookingDate: FinanceDate;
  counterpartyName: string | null;
  counterpartyIban: string | null;
  description: string;
  endToEndId: string | null;
}

/** The document side of a pair: what its fields say, with its party's known IBANs. */
export interface PairDocumentFacts {
  kind: DossierKind | string;
  /** What it comes to, in `currency` (a credit note's as a positive amount). */
  totalGross: number | null;
  currency: string | null;
  /** The document's own date, else the day it arrived. */
  date: FinanceDate | null;
  counterpartyName: string | null;
  counterpartyIbans: readonly string[];
  invoiceNumber: string | null;
  paymentReference: string | null;
}

/**
 * Whether line and document are of the same party: by IBAN when the line has one and the document's party has known
 * IBANs, else by name when both have one; only when neither tells does a strong reference named in the line count.
 * A reference never joins two parties known to differ: invoice numbers are only unique per supplier. Pure.
 */
export function isSamePairParty(line: PairLineFacts, doc: PairDocumentFacts): boolean {
  const iban = normalizeIban(line.counterpartyIban);
  const docIbans = doc.counterpartyIbans.flatMap((i) => normalizeIban(i) ?? []);
  if (iban && docIbans.length > 0) return docIbans.includes(iban);
  if (line.counterpartyName?.trim() && doc.counterpartyName?.trim()) {
    return counterpartyNamesMatch(line.counterpartyName, doc.counterpartyName);
  }
  const text = `${line.description} ${line.endToEndId ?? ''}`;
  // The exact amount backs the reference, so a number counts from 5 characters (A1's rule without an IBAN).
  const named = (ref: string | null, minLength: number) =>
    mentionsReference(text, ref, minLength) && isStrongReference(ref, { iban: false, exactAmount: true });
  return named(doc.invoiceNumber, 5) || named(doc.paymentReference, 6);
}

/** Whether the line and the document are a pair, and whether by the same party or by the amount alone. Pure. */
export function purchasePairOf(line: PairLineFacts, doc: PairDocumentFacts): 'party' | 'amount' | null {
  if (!isPurchasePairKind(doc.kind)) return null;
  if (doc.totalGross === null || doc.totalGross === 0 || !doc.currency) return null;
  if (doc.currency.toUpperCase() !== line.currency.toUpperCase()) return null;
  // An invoice that comes to less than nothing is money coming back, as a credit note is.
  if (Math.sign(line.amount) !== PAIR_SIGN[doc.kind] * Math.sign(doc.totalGross)) return null;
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
