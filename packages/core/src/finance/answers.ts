/**
 * Pure rules and tables for Finance quick answers on bank lines (docs/architecture/finance.md, release C1):
 * - Dutch tax office (Belastingdienst) IBAN list and detector;
 * - BV current-account excessive-borrowing limit table and interest-note threshold;
 * - Payment reference (betalingskenmerk) extraction and privacy-preserving masking;
 * - Document-to-bank-line fit rule (shared by unbooked/booked draft look checks and the accountant's list);
 * - Declarative quick-answer table (BV, eenmanszaak and form-neutral answers) and ordering;
 * - Period helpers for VAT, VPB fiscal years (including broken/long years) and payroll months.
 *
 * Pure: zero I/O, shared by server, web and client.
 */
import type {
  AccountRole,
  DraftAnswer,
  FinanceDate,
  FormKind,
  OfficialFiler,
  PayrollPart,
  PayrollPeriod,
  PeriodKey,
  VatPeriod,
} from '../domain/finance.js';
import { type BankLineFacts, type OpenItemFacts, scoreBankMatch } from './booking.js';
import { normalizeIban } from './fields.js';
import type { PaymentPartyKind } from './payment-party.js';
import {
  addDays,
  addMonths,
  fiscalYearOf,
  fiscalYearRange,
  isCalendarDate,
  monthOf,
  periodRange,
  vatPeriodOf,
} from './periods.js';
import type { OwnAccountIbans, TodoInvoiceFacts, TodoPaymentFacts } from './todo.js';

// ---------------------------------------------------------------------------------------------------------------
// Dutch tax office (Belastingdienst) IBANs
// ---------------------------------------------------------------------------------------------------------------

/**
 * Dutch tax office (Belastingdienst) IBANs for VAT (omzetbelasting), payroll tax (loonheffingen), corporate tax
 * (vennootschapsbelasting) and income tax (inkomstenbelasting), including refunds (teruggaven).
 * Dividend tax's own IBAN (`NL04RABO0200181890` / `NL26INGB0000441290`) is deliberately excluded.
 *
 * Verified on 2026-12-03 from belastingdienst.nl:
 * - https://www.belastingdienst.nl/wps/wcm/connect/nl/betalenenontvangen/content/betaalgegevens-zakelijke-belastingen
 * - https://www.belastingdienst.nl/wps/wcm/connect/nl/betalenenontvangen/content/wat-is-rekeningnummer-belastingdienst
 * - https://www.belastingdienst.nl/wps/wcm/connect/nl/nieuwe-huisbank/content-nieuwe-huisbank/van-welk-rekeningnummer-teruggaaf
 * - https://www.belastingdienst.nl/wps/wcm/connect/nl/contact/content/alle-rekeningnummers-van-de-belastingdienst
 *
 * Check yearly (the tax office moved from ING to Rabobank on 1 May 2026).
 */
export const DUTCH_TAX_OFFICE_IBANS_VERIFIED_ON: FinanceDate = '2026-12-03';

export const DUTCH_TAX_OFFICE_IBANS: readonly string[] = [
  'NL04RABO0200112244', // Current (from 1 May 2026): VAT, payroll tax, VPB, income tax and refunds
  'NL86INGB0002445588', // Earlier (until 1 May 2026): VAT, payroll tax, VPB and income tax
  'NL36INGB0003445588', // Earlier (until 1 May 2026): tax refunds (teruggaven)
];

const TAX_OFFICE_IBAN_SET: ReadonlySet<string> = new Set(DUTCH_TAX_OFFICE_IBANS);

/** Whether `iban` is one of the Dutch tax office's IBANs for VAT, payroll tax, VPB or income tax. */
export function isTaxOfficeIban(iban: string | null | undefined): boolean {
  const norm = normalizeIban(iban);
  return norm !== null && TAX_OFFICE_IBAN_SET.has(norm);
}

// ---------------------------------------------------------------------------------------------------------------
// BV current-account limits (Wet excessief lenen & customary interest threshold)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Standard excessive-borrowing limit per calendar year in euro cents (Wet excessief lenen bij eigen vennootschap),
 * measured on 31 December. Years not yet listed read the latest year in the table. Check yearly alongside the tax
 * office IBANs. Read on belastingdienst.nl on 2026-12-03 (prive/werk_en_inkomen/bijzondere_situaties/
 * geld_lenen_van_uw_bv/excessief-lenen-van-bv-beperkt: “De drempel voor een lening van uw bv is € 500.000 (2023:
 * € 700.000)”; fisin2026 “Aanmerkelijk belang” for 2026).
 */
export const CURRENT_ACCOUNT_LIMIT_CENTS: Readonly<Record<number, number>> = {
  2023: 70_000_000, // €700,000
  2024: 50_000_000, // €500,000
  2025: 50_000_000, // €500,000
  2026: 50_000_000, // €500,000
};

/**
 * Above €17,500 either way on a BV's current account, the tax office expects interest for the whole year. Read on
 * belastingdienst.nl on 2026-12-03 (…/geld_lenen_van_uw_bv/voorwaarden_bij_de_rekening_courant: “Bij bedragen tot
 * € 17.500 hoeft geen rente te worden berekend … Er mag het hele jaar nooit meer dan € 17.500 op de rekening-courant
 * staan”, either way, and not for a loan).
 */
export const CURRENT_ACCOUNT_INTEREST_NOTE_CENTS = 1_750_000;

/** The standard excessive-borrowing limit (in euro cents) for `year`, falling back to the latest year in the table. */
export function currentAccountLimitForYear(year: number): number {
  const direct = CURRENT_ACCOUNT_LIMIT_CENTS[year];
  if (direct !== undefined) return direct;
  const years = Object.keys(CURRENT_ACCOUNT_LIMIT_CENTS)
    .map(Number)
    .sort((a, b) => a - b);
  const latest = years.at(-1) ?? 2026;
  return CURRENT_ACCOUNT_LIMIT_CENTS[latest] ?? 50_000_000;
}

/** Nine-tenths of the excessive-borrowing limit for `year`, in euro cents (€450,000 for €500,000). */
export function currentAccountLimitTriggerCents(year: number): number {
  return Math.round((currentAccountLimitForYear(year) * 9) / 10);
}

// ---------------------------------------------------------------------------------------------------------------
// Payment reference (betalingskenmerk) extraction and masking
// ---------------------------------------------------------------------------------------------------------------

const SIXTEEN_DIGITS = /(?<![A-Z0-9])(\d{4})[\s.-]?(\d{4})[\s.-]?(\d{4})[\s.-]?(\d{4})(?![A-Z0-9])/;
const LABELED_REF =
  /\b(?:betalingskenmerk|kenmerk|aanslagnummer)\s*[:#]?\s*([A-Z0-9][A-Z0-9.\-\s]{5,27}[A-Z0-9])/i;

/**
 * Extracts a Dutch tax payment reference (betalingskenmerk) from a bank line's description or end-to-end id,
 * formatted cleanly for display on the draft's own row. Returns null when none is present.
 * Never store this in a journal entry description or `origin`: it embeds the BSN or RSIN.
 */
export function extractTaxPaymentReference(line: {
  description: string;
  endToEndId?: string | null | undefined;
}): string | null {
  const fromDesc = SIXTEEN_DIGITS.exec(line.description);
  if (fromDesc) return `${fromDesc[1]} ${fromDesc[2]} ${fromDesc[3]} ${fromDesc[4]}`;
  if (line.endToEndId && !/^(?:NOTPROVIDED|NONREF)$/i.test(line.endToEndId.trim())) {
    const fromE2e = SIXTEEN_DIGITS.exec(line.endToEndId);
    if (fromE2e) return `${fromE2e[1]} ${fromE2e[2]} ${fromE2e[3]} ${fromE2e[4]}`;
  }
  const labeled = LABELED_REF.exec(line.description);
  if (labeled?.[1]) {
    const cleaned = labeled[1].trim().replace(/\s+/g, ' ');
    const digitsOnly = cleaned.replace(/[\s.-]/g, '');
    if (/^\d{16}$/.test(digitsOnly)) {
      return `${digitsOnly.slice(0, 4)} ${digitsOnly.slice(4, 8)} ${digitsOnly.slice(8, 12)} ${digitsOnly.slice(12, 16)}`;
    }
    return cleaned.slice(0, 32);
  }
  return null;
}

/**
 * Masks a tax payment reference down to its last four characters (`•••• 3456`) so the accountant's list and CSV
 * identify the transfer without carrying a BSN or RSIN.
 */
export function maskPaymentReference(ref: string | null | undefined): string | null {
  if (!ref) return null;
  const compact = ref.replace(/[\s.-]/g, '');
  if (compact.length < 4) return '••••';
  return `•••• ${compact.slice(-4)}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Document-to-bank-line fit rule (both ways: unbooked drafts, booked open items, accountant's list)
// ---------------------------------------------------------------------------------------------------------------

/** Date window (in days relative to the document's date) for party + exact-amount document matches without a reference. */
export const DOCUMENT_FIT_BEFORE_DAYS = 14;
export const DOCUMENT_FIT_AFTER_DAYS = 60;

const DOC_SIDE: Partial<Record<TodoInvoiceFacts['kind'], { side: OpenItemFacts['side']; sign: 1 | -1 }>> = {
  sales_invoice: { side: 'receivable', sign: 1 },
  sales_credit_note: { side: 'receivable', sign: -1 },
  purchase_invoice: { side: 'payable', sign: 1 },
  purchase_credit_note: { side: 'payable', sign: -1 },
  receipt: { side: 'payable', sign: 1 },
};

function lineNamesOwnAccount(
  line: Pick<TodoPaymentFacts, 'counterpartyIban' | 'bankAccountId'>,
  ownIbans?: OwnAccountIbans,
): boolean {
  if (!ownIbans) return false;
  const lineIban = normalizeIban(line.counterpartyIban);
  if (!lineIban) return false;
  if ('get' in ownIbans && typeof ownIbans.get === 'function') {
    for (const [accountId, iban] of ownIbans as ReadonlyMap<string, string | null | undefined>) {
      if (line.bankAccountId && accountId === line.bankAccountId) continue;
      if (normalizeIban(iban) === lineIban) return true;
    }
    return false;
  }
  for (const iban of ownIbans as Iterable<string | null | undefined>) {
    if (normalizeIban(iban) === lineIban) return true;
  }
  return false;
}

export interface DocumentFitLine extends TodoPaymentFacts {
  bookingDate: FinanceDate;
}

export interface DocumentFitDoc extends TodoInvoiceFacts {
  issueDate?: FinanceDate | null | undefined;
  entryDate?: FinanceDate | null | undefined;
  createdAt?: string | null | undefined;
}

/**
 * Whether `doc` (unbooked or, with `allowBooked`, booked) fits `line` under C1's document rule:
 * - Never matches a line naming another of the business's own bank accounts;
 * - Exact amount in the right direction and currency;
 * - Either a strong reference in the line (invoice number or payment reference under A1's short-reference rule),
 *   OR (for non-receipts only) a party match (IBAN or name) with `line.bookingDate` within 14 days before to 60 days
 *   after the document's date.
 */
export function documentFitsBankLine(
  line: DocumentFitLine,
  doc: DocumentFitDoc,
  options: { ownIbans?: OwnAccountIbans | undefined; allowBooked?: boolean | undefined } = {},
): boolean {
  if (lineNamesOwnAccount(line, options.ownIbans)) return false;
  const side = DOC_SIDE[doc.kind];
  if (!side || doc.totalGross === null || doc.totalGross === 0 || !doc.currency) return false;
  if (doc.administrationId !== line.administrationId || doc.setAside) return false;
  if (doc.status === 'duplicate' || doc.status === 'not_invoice') return false;
  if (!options.allowBooked && doc.status === 'booked') return false;

  const lineFacts: BankLineFacts = {
    id: line.id,
    bookingDate: line.bookingDate,
    amount: line.amount,
    currency: line.currency,
    counterpartyName: line.counterpartyName,
    counterpartyIban: line.counterpartyIban,
    description: line.description,
    endToEndId: line.endToEndId,
  };
  const match = scoreBankMatch(lineFacts, {
    itemRef: doc.id,
    side: side.side,
    counterpartyId: null,
    counterpartyName: doc.counterpartyName,
    invoiceNumber: doc.invoiceNumber,
    open: side.sign * Math.abs(doc.totalGross),
    currency: doc.currency,
    paymentReference: doc.paymentReference ?? null,
    counterpartyIbans: doc.counterpartyIbans ?? [],
    documentKind: doc.kind,
  });

  const has = (s: (typeof match.signals)[number]) => match.signals.includes(s);
  if (!has('amount_exact')) return false;

  const hasStrongReference =
    match.strength === 'strong' && (has('invoice_number') || has('payment_reference'));
  if (hasStrongReference) return true;

  // Receipts never match on party and amount alone.
  if (doc.kind === 'receipt') return false;

  const hasParty = has('iban') || has('name');
  if (!hasParty) return false;

  const docDate =
    (doc.issueDate && isCalendarDate(doc.issueDate) ? doc.issueDate : null) ??
    (doc.entryDate && isCalendarDate(doc.entryDate) ? doc.entryDate : null) ??
    (doc.createdAt && isCalendarDate(doc.createdAt.slice(0, 10)) ? doc.createdAt.slice(0, 10) : null);
  if (!docDate || !isCalendarDate(line.bookingDate)) return false;

  const earliest = addDays(docDate, -DOCUMENT_FIT_BEFORE_DAYS);
  const latest = addDays(docDate, DOCUMENT_FIT_AFTER_DAYS);
  return line.bookingDate >= earliest && line.bookingDate <= latest;
}

// ---------------------------------------------------------------------------------------------------------------
// Declarative quick-answer table & ordering
// ---------------------------------------------------------------------------------------------------------------

/**
 * Specification for every quick answer, keeping form, direction and role rules in one table.
 */
export interface BankAnswerSpec {
  answer: DraftAnswer;
  direction: 'both' | 'out' | 'in';
  /** Legal forms that offer this answer; `'all'` means form-neutral (offered even before `formKind` is confirmed). */
  forms: 'all' | readonly FormKind[];
  /**
   * Chart role the answer books to (`null` for `payroll`, which resolves per part via `payrollAccount`, and for the cost
   * answers, which book on the account the owner picks).
   */
  role: AccountRole | null;
  /** Whether the answer is shipped in this release. */
  enabled: boolean;
}

export const BANK_ANSWER_SPECS: readonly BankAnswerSpec[] = [
  { answer: 'own_transfer', direction: 'both', forms: 'all', role: 'transit', enabled: true },
  { answer: 'vat', direction: 'both', forms: 'all', role: 'vat_settlement', enabled: true },
  { answer: 'vpb', direction: 'both', forms: ['bv'], role: 'vpb_payable', enabled: true },
  { answer: 'payroll', direction: 'out', forms: 'all', role: null, enabled: true },
  {
    answer: 'money_to_you',
    direction: 'out',
    forms: ['eenmanszaak'],
    role: 'private_withdrawals',
    enabled: true,
  },
  {
    answer: 'money_from_you',
    direction: 'in',
    forms: ['eenmanszaak'],
    role: 'private_deposits',
    enabled: true,
  },
  { answer: 'current_account', direction: 'both', forms: ['bv'], role: 'current_account', enabled: true },
  // A payment booked as a cost without a receipt (from release C2's answers): on the account the owner picks.
  { answer: 'receipt_lost', direction: 'out', forms: 'all', role: null, enabled: true },
  { answer: 'no_receipt_kind', direction: 'out', forms: 'all', role: null, enabled: true },
  { answer: 'for_accountant', direction: 'both', forms: 'all', role: 'suspense', enabled: true },
  { answer: 'decide_later', direction: 'both', forms: 'all', role: 'suspense', enabled: true },
];

/** The suspense answer value for a business (`for_accountant` when an accountant files, else `decide_later`). */
export function suspenseAnswerFor(officialFiler: OfficialFiler): 'for_accountant' | 'decide_later' {
  return officialFiler === 'accountant' ? 'for_accountant' : 'decide_later';
}

export interface OrderBankAnswersInput {
  amount: number;
  formKind: FormKind | null;
  officialFiler: OfficialFiler;
  isOwnAccount: boolean;
  isOtherBusiness: boolean;
  isTaxOffice: boolean;
  hasPayroll: boolean;
  vat5gMatched: boolean;
  payrollRoomMatched: boolean;
  /**
   * Whether the cost answers (*Receipt lost*, *No receipt for this kind*) may be offered: the session reads them and the
   * release the box would go back to knows the double check on costs. Off when left out.
   */
  costAnswers?: boolean;
  /**
   * What the payment's party is (`paymentPartyKind`): money out to a company puts the cost answers first, to what is
   * usually private the owner's own money first. Left out, or null, keeps the order below.
   */
  party?: PaymentPartyKind | null;
}

/**
 * Returns the quick answers offered for a bank line, in the exact display order specified by the plan:
 * - Own-account transfer: *Own transfer*, then *For my accountant* / *Decide later* (*Not to book* is placed beside
 *   them by the screen, first when already booked).
 * - Other lines: form-neutral answers always; BV adds *Corporate tax (VPB)* and *Current account with you*;
 *   eenmanszaak adds *Money to you* (out) and *Money from you* (in); *Payroll* only for money out when the business
 *   has a posted payroll liability credit in the last 13 months; *Own transfer* excluded when naming another business
 *   on the box.
 * - Order boosts: exact 5g match puts *VAT* first; payroll-room match puts *Payroll* first; tax-office IBAN puts
 *   *Money to you* / *Money from you* first for an eenmanszaak (then the tax answers), and tax answers first (with
 *   *Current account with you* beside them) for a BV.
 * - *Receipt lost* and *No receipt for this kind* (money out, with `costAnswers`, never to the tax office or another
 *   business on the box) come right before *For my accountant* / *Decide later*; for money out to a company (`party`)
 *   they come first instead, after only an exact match above. Money out to what is usually private puts *Money to you*
 *   (eenmanszaak) or *Current account with you* (BV) first the same way.
 */
export function orderBankAnswers(input: OrderBankAnswersInput): DraftAnswer[] {
  const suspense = suspenseAnswerFor(input.officialFiler);
  if (input.isOwnAccount) {
    return ['own_transfer', suspense];
  }
  const direction = input.amount < 0 ? 'out' : 'in';
  const eligible = new Set<DraftAnswer>();
  for (const spec of BANK_ANSWER_SPECS) {
    if (!spec.enabled) continue;
    if (spec.answer === 'for_accountant' && suspense !== 'for_accountant') continue;
    if (spec.answer === 'decide_later' && suspense !== 'decide_later') continue;
    if (spec.answer === 'own_transfer' && input.isOtherBusiness) continue;
    if (spec.answer === 'payroll' && !input.hasPayroll) continue;
    // A payment to the tax office is a tax, and money to another of the owner's businesses goes to the accountant:
    // neither is a cost without a receipt.
    if (
      (spec.answer === 'receipt_lost' || spec.answer === 'no_receipt_kind') &&
      (!input.costAnswers || input.isTaxOffice || input.isOtherBusiness)
    )
      continue;
    if (spec.direction !== 'both' && spec.direction !== direction) continue;
    if (spec.forms !== 'all' && (!input.formKind || !spec.forms.includes(input.formKind))) continue;
    eligible.add(spec.answer);
  }

  const ordered: DraftAnswer[] = [];
  const push = (a: DraftAnswer) => {
    if (eligible.has(a) && !ordered.includes(a)) ordered.push(a);
  };

  if (input.vat5gMatched) push('vat');
  if (input.payrollRoomMatched) push('payroll');

  if (input.isTaxOffice) {
    if (input.formKind === 'eenmanszaak') {
      push('money_to_you');
      push('money_from_you');
    }
    push('vat');
    push('vpb');
    push('payroll');
    if (input.formKind === 'bv') push('current_account');
    push('own_transfer');
    push(suspense);
  } else {
    // A payment to a company is what it bought: asking first whether it was an own transfer or a tax confuses.
    if (direction === 'out' && input.party === 'company') {
      push('receipt_lost');
      push('no_receipt_kind');
    }
    if (direction === 'out' && input.party === 'private') {
      push('money_to_you');
      push('current_account');
    }
    push('own_transfer');
    push('vat');
    push('vpb');
    push('payroll');
    push('money_to_you');
    push('money_from_you');
    push('current_account');
    push('receipt_lost');
    push('no_receipt_kind');
    push(suspense);
  }

  return ordered;
}

// ---------------------------------------------------------------------------------------------------------------
// Period helpers (VAT periods, VPB fiscal years incl. broken/long years, payroll months)
// ---------------------------------------------------------------------------------------------------------------

/** Returns the VAT period immediately preceding `period`. */
export function previousVatPeriod(period: PeriodKey): PeriodKey {
  if (/^\d{4}$/.test(period)) return String(Number(period) - 1);
  if (/^\d{4}-Q([1-4])$/.test(period)) {
    const year = Number(period.slice(0, 4));
    const q = Number(period.slice(6));
    return q === 1 ? `${year - 1}-Q4` : `${year}-Q${q - 1}`;
  }
  return addMonths(period, -1);
}

/** The last ended VAT period relative to `today` for `cadence`. */
export function lastEndedVatPeriod(today: FinanceDate, cadence: VatPeriod): PeriodKey {
  return previousVatPeriod(vatPeriodOf(today, cadence));
}

/**
 * VAT periods to offer in the *VAT* answer picker: current period back to `max(3 years before today, 2 years before
 * startDate)`, newest first, including earlier periods before the business's first day.
 */
export function vatAnswerPeriodChoices(
  today: FinanceDate,
  cadence: VatPeriod,
  startDate: FinanceDate,
): PeriodKey[] {
  const current = vatPeriodOf(today, cadence);
  const count = cadence === 'month' ? 36 : cadence === 'quarter' ? 16 : 6;
  const earliestFloor = addDays(startDate < today ? startDate : today, -730);
  const out: PeriodKey[] = [];
  let cursor = current;
  for (let i = 0; i < count; i += 1) {
    out.push(cursor);
    const { from } = periodRange(cursor);
    if (i >= 4 && from < earliestFloor) break;
    cursor = previousVatPeriod(cursor);
  }
  return out;
}

/** Fiscal year choices for the *Corporate tax (VPB)* picker (standard years; owner may also enter broken/long dates). */
export function vpbFiscalYearChoices(
  today: FinanceDate,
  fiscalYearStartMonth: number,
  startDate: FinanceDate,
): { from: FinanceDate; to: FinanceDate }[] {
  const currentYear = fiscalYearOf(today, fiscalYearStartMonth);
  const startYear = Math.min(fiscalYearOf(startDate, fiscalYearStartMonth), currentYear) - 2;
  const out: { from: FinanceDate; to: FinanceDate }[] = [];
  for (let y = currentYear; y >= Math.max(startYear, currentYear - 6); y -= 1) {
    out.push(fiscalYearRange(y, fiscalYearStartMonth));
  }
  return out;
}

/** Formats a VPB fiscal year cleanly (`2026` for a full calendar year, else `2025-07-01 – 2026-06-30`). */
export function formatFiscalYearLabel(fy: { from: FinanceDate; to: FinanceDate }): string {
  if (fy.from.endsWith('-01-01') && fy.to.endsWith('-12-31') && fy.from.slice(0, 4) === fy.to.slice(0, 4)) {
    return fy.from.slice(0, 4);
  }
  return `${fy.from} – ${fy.to}`;
}

/** Default payroll period (`YYYY-MM`) for a bank line: line's month for net salary, month before for tax and pension. */
export function defaultPayrollPeriod(bookingDate: FinanceDate, part: PayrollPart): PayrollPeriod {
  const lineMonth = monthOf(bookingDate);
  return part === 'net_salary' ? lineMonth : addMonths(lineMonth, -1);
}

/** Monthly payroll period choices (`YYYY-MM`) around `bookingDate`, newest first (four-week choice not shipped in C1). */
export function payrollMonthChoices(bookingDate: FinanceDate, monthsBack = 18): PayrollPeriod[] {
  const lineMonth = monthOf(bookingDate);
  const nextMonth = addMonths(lineMonth, 1);
  const out: PayrollPeriod[] = [nextMonth];
  let cursor = lineMonth;
  for (let i = 0; i < monthsBack; i += 1) {
    out.push(cursor);
    cursor = addMonths(cursor, -1);
  }
  return out;
}

/** Date range (`{ from, to }`) of a monthly `PayrollPeriod` (`YYYY-MM`). Four-weekly periods return null. */
export function payrollMonthRange(period: PayrollPeriod): { from: FinanceDate; to: FinanceDate } | null {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) return null;
  return periodRange(period);
}
