/**
 * Finance's double check on costs (docs/architecture/finance.md, release C2's check): a payment booked as a cost and a
 * purchase document with exactly the same amount may be one purchase counted twice.
 *
 * - A *pair* is a bank line and a purchase document (a purchase invoice or receipt for money out, a purchase credit
 *   note for money in) of the same business, in the books' currency, with exactly the same amount, the payment dated
 *   within C1's document window (14 days before to 60 days after the document's date). With the same party (the line's
 *   IBAN among the party's, the same name as matching compares names, or the document's number or payment reference
 *   named in the line) Whombat holds the cost draft until the owner answers; with the amount alone it is a note on the
 *   accountant's list.
 * - A *cost booking* of a line books the line on expense (or asset) accounts, with VAT lines at most, and no open item.
 *   *Same purchase* can undo it only when it is *simple*: the bank's line, one cost line and at most one VAT line.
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

/** Whether the line and the document are a pair, and whether by the same party or by the amount alone. Pure. */
export function purchasePairOf(line: PairLineFacts, doc: PairDocumentFacts): 'party' | 'amount' | null {
  if (!isPurchasePairKind(doc.kind)) return null;
  if (doc.totalGross === null || doc.totalGross === 0 || !doc.currency) return null;
  if (doc.currency.toUpperCase() !== line.currency.toUpperCase()) return null;
  if (Math.sign(line.amount) !== PAIR_SIGN[doc.kind]) return null;
  if (Math.abs(line.amount) !== Math.abs(doc.totalGross)) return null;
  if (!doc.date || !isCalendarDate(doc.date) || !isCalendarDate(line.bookingDate)) return null;
  if (line.bookingDate < addDays(doc.date, -DOCUMENT_FIT_BEFORE_DAYS)) return null;
  if (line.bookingDate > addDays(doc.date, DOCUMENT_FIT_AFTER_DAYS)) return null;
  const iban = normalizeIban(line.counterpartyIban);
  const text = `${line.description} ${line.endToEndId ?? ''}`;
  const named = (ref: string | null, minLength: number) =>
    mentionsReference(text, ref, minLength) && isStrongReference(ref, { iban: false, exactAmount: true });
  const sameParty =
    (iban !== null && doc.counterpartyIbans.some((i) => normalizeIban(i) === iban)) ||
    counterpartyNamesMatch(line.counterpartyName, doc.counterpartyName) ||
    named(doc.invoiceNumber, 4) ||
    named(doc.paymentReference, 6);
  return sameParty ? 'party' : 'amount';
}

/** What `costBookingOf` needs of an account. */
export interface CostBookingAccount {
  code: string;
  type: AccountType;
  role: AccountRole | string | null;
}

const VAT_ROLES: ReadonlySet<string> = new Set(['vat_receivable', 'vat_payable', 'vat_reverse_charge']);

/**
 * Whether a bank draft's lines book its line as a cost: the line's bank account once, and otherwise only accounts of
 * expense (or a role-less asset that holds no bank account) and VAT, with no open item and no placeholder. `simple`
 * when it is the bank's line, one cost line and at most one VAT line. Null when it is no cost booking. Pure.
 */
export function costBookingOf(
  lines: readonly Pick<ProposalLine, 'accountCode' | 'itemRef' | 'placeholder' | 'sourceCurrency'>[],
  bankAccountCode: string,
  accounts: ReadonlyMap<string, CostBookingAccount>,
  bankLedgerCodes: ReadonlySet<string>,
): { simple: boolean } | null {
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
  const foreign = lines.some((l) => l.sourceCurrency);
  return { simple: cost === 1 && vat <= 1 && !foreign };
}
