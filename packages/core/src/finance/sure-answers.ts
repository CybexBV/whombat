/**
 * The obvious answer to a bank line, and the same answer for the rest (Whombat finance.md, “Quick answers”). Pure.
 *
 * - What a payment's own words say beyond doubt: the tax office's payment reference read by its own layout
 *   (`readTaxPaymentReference`), a VAT refund's text (“TERUGGAAF NR. … OB.2EKWART26”), a dividend tax return's number
 *   (“…DIB26011001”), a salary's month (“Salaris mei 2026”), and a payment between the business and an account of its
 *   own that isn't in Finance (`readOwnAccountOutside`: its own name with its legal form, or a bank's savings product
 *   without an account number). Never the amount.
 * - `sureAnswerReading` turns that into the answer it is (VAT of a quarter, payroll tax of a month, an own transfer, …)
 *   for To do's first button; the server fills it in only when the business can draft it now, and gives dividend tax,
 *   and payroll tax and net salary no payroll run covers, to the accountant. Whombat books a tax's sure answer, a net
 *   salary for the accountant and an own transfer by itself (`booksByItself`); *Decide later* and a salary a payroll
 *   run in Whombat may pay wait for the owner's press.
 * - The rules of “Answer the other {n} the same way?”: the party a line is from (its account, else its name, never a
 *   payment provider's), and each other line's own answer with its own period.
 *
 * Facts read on 2026-12-05:
 * - A dividend tax return's number, which is its payment reference: the RSIN (nine digits), `DIB`, the year and month
 *   the dividend was made available and a sequence number; digital returns write the year in two digits followed by
 *   `1` and three digits (AFAS Profit's help, “Dividendbelasting”, https://help.afas.nl/help/NL/SE/Tax_DivTax.htm),
 *   paper ones the year in four digits and two (the tax office's form, as accountants publish it). Since 1 May 2026 it
 *   is paid to the tax office's dividend tax account NL04RABO0200181890, before that NL26INGB0000441290
 *   (https://www.jortt.nl/uitleg/belastingdienst/formulier-dividendbelasting-invullen/).
 * - Dividend tax is withheld from the shareholder's dividend; the quick answers send it to the accountant (“Interest, a
 *   fine or dividend tax: For my accountant”).
 *
 * Facts read on 2026-12-07:
 * - A bank names a transfer between one customer's own accounts by the other account's product name and often without
 *   its account number: the business's savings accounts (ING's Zakelijke Oranje Spaarrekening and Zakelijke Kwartaal
 *   Spaarrekening, Rabobank's BedrijfsSpaarRekening, as the banks and comparison sites name them, e.g.
 *   https://www.onderneming.nl/zakelijke-rekening/spaarrekening/), a private banking savings account, an investment or
 *   deposit account. Another account of the business at another bank shows the business's own name with its legal form.
 */
import type { FinanceBankAnswerBody } from '../contracts/finance-answers.js';
import type { DraftOrigin, FinanceDate, FormKind, OfficialFiler, PeriodKey } from '../domain/finance.js';
import type { FinanceLineTax, FinanceSameWayAnswer, FinanceSureAnswer } from '../domain/finance-same-way.js';
import { isTaxOfficeIban, suspenseAnswerFor } from './answers.js';
import { legalFormOf, normalizeIban, normalizeName } from './fields.js';
import { collectedByProvider } from './payment-pairs.js';
import { addMonths, fiscalYearRange, monthOf, periodRange } from './periods.js';
import {
  assessmentYearFromReference,
  payrollPeriodFromReference,
  readTaxPaymentReference,
  vatPeriodFromReference,
} from './vat-filing.js';

/** The tax office's accounts for dividend tax, which the other taxes' list leaves out. */
export const DUTCH_DIVIDEND_TAX_IBANS: readonly string[] = [
  'NL04RABO0200181890', // From 1 May 2026
  'NL26INGB0000441290', // Until 1 May 2026
];

const DIVIDEND_IBAN_SET: ReadonlySet<string> = new Set(DUTCH_DIVIDEND_TAX_IBANS);

/** What reading a line needs of it. */
export interface SureAnswerLine {
  /** Signed: positive is money in. */
  amount: number;
  bookingDate: FinanceDate;
  description: string;
  endToEndId?: string | null | undefined;
  counterpartyName?: string | null | undefined;
  counterpartyIban?: string | null | undefined;
}

/** Whether a line is the tax office's: one of its accounts, or for dividend tax its name with a return's number. */
export function isTaxOfficeLine(
  line: Pick<SureAnswerLine, 'counterpartyIban' | 'counterpartyName'>,
): boolean {
  const iban = normalizeIban(line.counterpartyIban);
  return isTaxOfficeIban(iban) || (iban !== null && DIVIDEND_IBAN_SET.has(iban));
}

/** Whether a line names the tax office, by its account or by its name. */
function namesTaxOffice(line: Pick<SureAnswerLine, 'counterpartyIban' | 'counterpartyName'>): boolean {
  return isTaxOfficeLine(line) || /\bbelastingdienst\b/i.test(line.counterpartyName ?? '');
}

const lastDay = (period: PeriodKey): FinanceDate => periodRange(period).to;

/**
 * A VAT refund's quarter from its text (“TERUGGAAF NR. … OB.2EKWART26”: OB for VAT, the quarter and the year), or null.
 * Only a quarter: a month's or a year's refund text isn't read.
 */
export function readVatRefundQuarter(text: string): PeriodKey | null {
  if (!/\bteruggaaf\b/i.test(text)) return null;
  const all = [...text.matchAll(/\bOB\.?\s*([1-4])\s*E\s*KW(?:ART(?:AAL)?)?\.?\s*'?(\d{4}|\d{2})\b/gi)];
  const keys = new Set(
    all.map((m) => {
      const year = (m[2] as string).length === 2 ? `20${m[2]}` : (m[2] as string);
      return `${year}-Q${m[1]}`;
    }),
  );
  return keys.size === 1 ? ([...keys][0] as PeriodKey) : null;
}

/**
 * The month a dividend tax return's number names (the month the dividend was made available), or null. Read in its
 * digital form (RSIN, `DIB`, two-digit year, month, `1`, three digits) and its paper form (four-digit year, month,
 * two digits); a number both forms read differently, or one naming a month after the payment, reads as nothing.
 */
export function readDividendTaxMonth(text: string, day: FinanceDate): string | null {
  const found = new Set<string>();
  for (const m of text.matchAll(/(?<![A-Z0-9])\d{9}DIB(\d{8})(?![A-Z0-9])/gi)) {
    const rest = m[1] as string;
    const digital = /^(\d{2})(0[1-9]|1[0-2])1\d{3}$/.exec(rest);
    const paper = /^(20\d{2})(0[1-9]|1[0-2])\d{2}$/.exec(rest);
    const reads = [digital ? `20${digital[1]}-${digital[2]}` : null, paper ? `${paper[1]}-${paper[2]}` : null]
      .filter((month): month is string => month !== null && `${month}-01` <= day)
      .filter((month) => month >= addMonths(monthOf(day), -60));
    if (new Set(reads).size === 1) found.add(reads[0] as string);
    else if (reads.length > 1) return null;
  }
  return found.size === 1 ? ([...found][0] as string) : null;
}

const MONTHS: Record<string, number> = {
  januari: 1,
  january: 1,
  jan: 1,
  februari: 2,
  february: 2,
  feb: 2,
  maart: 3,
  march: 3,
  mrt: 3,
  mar: 3,
  april: 4,
  apr: 4,
  mei: 5,
  may: 5,
  juni: 6,
  june: 6,
  jun: 6,
  juli: 7,
  july: 7,
  jul: 7,
  augustus: 8,
  august: 8,
  aug: 8,
  september: 9,
  sept: 9,
  sep: 9,
  oktober: 10,
  october: 10,
  okt: 10,
  oct: 10,
  november: 11,
  nov: 11,
  december: 12,
  dec: 12,
};

const SALARY_WORDS = /\b(salaris|salary|nettoloon|netto\s+loon|loon|wages?)\b/gi;

/** The words of a name as `normalizeName` compares them, one by one. */
const wordsOf = (name: string | null | undefined): Set<string> =>
  new Set((normalizeName(name) ?? '').split(' ').filter(Boolean));

/**
 * Whether a text holds a salary word that isn't a word of the party's own name: a supplier called “Van Loon” makes no
 * payment of theirs a salary.
 */
function namesSalary(text: string, counterpartyName: string | null | undefined): boolean {
  const name = wordsOf(counterpartyName);
  for (const m of text.matchAll(SALARY_WORDS)) {
    const words = (m[1] as string).toLowerCase().split(/\s+/);
    if (!words.every((w) => name.has(w))) return true;
  }
  return false;
}

/**
 * The month a salary payment's own text names (“Salaris mei 2026”, “Salary 05-2026”), or null: a salary word and one
 * month, its year read or, without one, the year that puts it within a year before or a month after the payment. A
 * salary word that is a word of the party's name (`counterpartyName`, “Van Loon”) doesn't count.
 */
export function readSalaryMonth(
  text: string,
  day: FinanceDate,
  counterpartyName?: string | null,
): string | null {
  if (!namesSalary(text, counterpartyName)) return null;
  const paid = monthOf(day);
  const months = new Set<string>();
  const within = (month: string) => month >= addMonths(paid, -24) && month <= addMonths(paid, 1);
  const named = (n: number, year: string | undefined): string | null => {
    const mm = String(n).padStart(2, '0');
    if (year) {
      const month = `${year.length === 2 ? `20${year}` : year}-${mm}`;
      return within(month) ? month : null;
    }
    // The year that puts the month within a year before the payment or the month after it.
    const thisYear = Number(paid.slice(0, 4));
    for (const y of [thisYear + 1, thisYear, thisYear - 1]) {
      const month = `${y}-${mm}`;
      if (month <= addMonths(paid, 1) && month > addMonths(paid, -12)) return month;
    }
    return null;
  };
  for (const m of text.matchAll(/\b([a-z]{3,9})\.?(?:\s+'?(\d{4}|\d{2})\b)?/gi)) {
    const n = MONTHS[(m[1] as string).toLowerCase()];
    if (!n) continue;
    const month = named(n, m[2]);
    if (month) months.add(month);
  }
  for (const m of text.matchAll(/\b(0?[1-9]|1[0-2])[-/](\d{4})\b|\b(\d{4})[-/](0[1-9]|1[0-2])\b/g)) {
    const month = m[1] ? named(Number(m[1]), m[2]) : named(Number(m[4]), m[3]);
    if (month) months.add(month);
  }
  return months.size === 1 ? ([...months][0] as string) : null;
}

/**
 * The month a net salary payment names: money out, not the tax office's nor a payment provider's, with a salary word
 * that isn't the party's own name and one month (`readSalaryMonth`); null when it isn't one.
 */
export function readNetSalaryMonth(line: SureAnswerLine): string | null {
  if (namesTaxOffice(line) || line.amount >= 0 || collectedByProvider(line.counterpartyName)) return null;
  return readSalaryMonth(line.description, line.bookingDate, line.counterpartyName);
}

/**
 * A bank's name for a savings, investment or deposit account of its customer's own (“Zakelijke Oranje
 * Spaarrekening”, “Rabo BedrijfsSpaarRekening”, “Savings account”): the product's word ends a word of the name. Kept
 * to the products' own words, so a shop or a person never reads as one.
 */
const SAVINGS_PRODUCT =
  /(spaarrekening|beleggingsrekening|depositorekening|savings\s+account|investment\s+account|deposit\s+account)(?![a-z])/i;

/** Whether a name is a bank's name for a savings, investment or deposit account (see `SAVINGS_PRODUCT`). */
export function isSavingsProductName(name: string | null | undefined): boolean {
  return Boolean(name && SAVINGS_PRODUCT.test(name));
}

/** What telling a business's own accounts outside Finance apart needs of it. */
export interface OwnAccountBusiness {
  name: string;
  legalName: string | null;
  formKind: FormKind | null;
  /** Its own bank accounts in Finance, as `normalizeIban` writes them. */
  ownIbans: ReadonlySet<string>;
  /** The bank accounts of the other businesses on this Whombat. */
  otherBusinessIbans: ReadonlySet<string>;
}

/**
 * Whether a payment moves money between the business and an account of its own that isn't in Finance (an investment
 * or savings account, an account at another bank): the party is the business itself, by its own name with a legal form
 * (`Voorbeeld B.V.` for the business `Voorbeeld`; the form, when its legal name has one, the same), or, without an
 * account number, a bank's savings or investment product (`isSavingsProductName`). Money between one company's own
 * accounts is a transfer whatever the words say. Never for an eenmanszaak (its owner's private accounts are in the
 * same name), the tax office or a payment provider; a line naming one of the business's own accounts in Finance keeps
 * its own-account handling, and one naming another business's account on this Whombat is that business's.
 */
export function readOwnAccountOutside(
  line: Pick<SureAnswerLine, 'counterpartyName' | 'counterpartyIban'>,
  business: OwnAccountBusiness,
): boolean {
  if (business.formKind === 'eenmanszaak') return false;
  const iban = normalizeIban(line.counterpartyIban);
  if (iban && (business.ownIbans.has(iban) || business.otherBusinessIbans.has(iban))) return false;
  if (namesTaxOffice(line) || collectedByProvider(line.counterpartyName)) return false;
  const form = legalFormOf(line.counterpartyName);
  if (form !== null) {
    const name = normalizeName(line.counterpartyName);
    const own = [business.legalName, business.name].some((n) => n && normalizeName(n) === name);
    const ownForm = legalFormOf(business.legalName);
    if (name && own && (ownForm === null || ownForm === form)) return true;
  }
  return iban === null && isSavingsProductName(line.counterpartyName);
}

/**
 * What a tax office line's own words say, read strictly enough to answer it: the tax, and its period when the answer
 * takes one. `period` is a VAT period (one of the business's own, ended before the payment), a payroll-tax return period
 * (a month started by the payment day, or four weeks), a year (`2026`) for corporate tax, income tax and Zvw, or the
 * month of a dividend; null when it can't be read surely. Null for a line that isn't the tax office's or whose words
 * don't read.
 */
export interface BankLineTaxReading {
  tax: FinanceLineTax;
  period: string | null;
  /** A VAT refund (money in, read from its text). */
  refund: boolean;
}

export function readBankLineTax(
  line: SureAnswerLine,
  isVatPeriod: (period: PeriodKey) => boolean,
): BankLineTaxReading | null {
  if (!namesTaxOffice(line)) return null;
  const text = [line.description, line.endToEndId ?? ''].join(' ');
  const dividend = readDividendTaxMonth(text, line.bookingDate);
  if (dividend) return line.amount < 0 ? { tax: 'dividend_tax', period: dividend, refund: false } : null;
  // The other taxes come only from the tax office's own accounts.
  if (!isTaxOfficeIban(line.counterpartyIban)) return null;
  const refund = readVatRefundQuarter(line.description);
  if (refund) {
    if (line.amount <= 0) return null;
    const own = isVatPeriod(refund) && lastDay(refund) < line.bookingDate;
    return { tax: 'vat', period: own ? refund : null, refund: true };
  }
  const reading = readTaxPaymentReference(firstSixteenDigits(text));
  if (!reading) return null;
  switch (reading.tax) {
    case 'vat': {
      if (line.amount >= 0) return null;
      const period = vatPeriodFromReference(reading, line.bookingDate);
      const own = period !== null && isVatPeriod(period) && lastDay(period) < line.bookingDate;
      return { tax: 'vat', period: own ? period : null, refund: false };
    }
    case 'payroll_tax': {
      if (line.amount >= 0) return null;
      // A month counts once it has started: a small business often pays the month's payroll tax with its salaries,
      // before the month ends. The reading never names a month that starts after the payment.
      return {
        tax: 'payroll_tax',
        period: payrollPeriodFromReference(reading, line.bookingDate),
        refund: false,
      };
    }
    default:
      return {
        tax: reading.tax,
        period: String(assessmentYearFromReference(reading, line.bookingDate)),
        refund: false,
      };
  }
}

/** The first sixteen digits in a row (spaces, dots or dashes between groups of four allowed), or null. */
function firstSixteenDigits(text: string): string | null {
  const m = /(?<![A-Z0-9])(\d{4})[\s.-]?(\d{4})[\s.-]?(\d{4})[\s.-]?(\d{4})(?![A-Z0-9])/i.exec(text);
  return m ? `${m[1]}${m[2]}${m[3]}${m[4]}` : null;
}

/** What a line's own words make sure of, before it is checked that the business can draft it now. */
export type SureReading =
  | { answer: 'vat'; vatPeriod: PeriodKey; refund: boolean }
  | { answer: 'payroll'; part: 'payroll_tax' | 'net_salary'; period: string }
  | { answer: 'vpb'; year: number }
  | { answer: 'dividend_tax'; period: string }
  | { answer: 'own_transfer' };

/**
 * The answer a line's own words name beyond doubt: VAT of a period (paid or refunded), payroll tax of a return period,
 * corporate tax of a year (a BV), dividend tax of a month, an own transfer with an account of the business's own outside
 * Finance (with `ownAccount`, `readOwnAccountOutside`), or net salary of the month a salary word names. Income tax and
 * Zvw only order the answers (they may be the owner's or someone else's), and a provider's collection never names a
 * salary. Null when nothing is sure.
 */
export function sureAnswerReading(
  line: SureAnswerLine,
  setup: {
    isVatPeriod: (period: PeriodKey) => boolean;
    formKind: FormKind | null;
    ownAccount?: OwnAccountBusiness;
  },
): SureReading | null {
  const tax = readBankLineTax(line, setup.isVatPeriod);
  if (tax) {
    if (tax.period === null) return null;
    switch (tax.tax) {
      case 'vat':
        return { answer: 'vat', vatPeriod: tax.period, refund: tax.refund };
      case 'payroll_tax':
        return { answer: 'payroll', part: 'payroll_tax', period: tax.period };
      case 'vpb':
        return setup.formKind === 'bv' ? { answer: 'vpb', year: Number(tax.period) } : null;
      case 'dividend_tax':
        return setup.formKind === 'bv' ? { answer: 'dividend_tax', period: tax.period } : null;
      default:
        return null;
    }
  }
  if (setup.ownAccount && readOwnAccountOutside(line, setup.ownAccount)) return { answer: 'own_transfer' };
  const month = readNetSalaryMonth(line);
  return month ? { answer: 'payroll', part: 'net_salary', period: month } : null;
}

/** What the business can draft now, for each answer a reading may name. */
export interface SureAnswerCan {
  vat: boolean;
  /** Corporate tax: a BV with a calendar fiscal year and the role set. */
  vpb: boolean;
  /** The payroll answer's payroll tax: a run booked that still owes the payment. Else the suspense answer takes it. */
  payrollTax: boolean;
  /** The payroll answer's net salary: a run booked that still owes the payment. */
  netSalary: boolean;
  /**
   * Whether the business runs its payroll in Whombat (a payroll liability credited in the 13 months before): then a
   * salary the payroll answer can't take waits for its run, else the accountant books it (the suspense answer).
   */
  payrollInWhombat: boolean;
  /** The own transfer: its transit account is set and open. */
  ownTransfer: boolean;
  /** The suspense answer and whether its account is set. */
  suspense: boolean;
  officialFiler: OfficialFiler;
  fiscalYearStartMonth: number;
}

/**
 * The first button's answer, filled in, when the reading's answer can be drafted now; else null. Payroll tax the
 * payroll answer can't take (no run in Whombat covers it), a net salary where no payroll runs in Whombat and dividend
 * tax go to the suspense answer with their tax (or part) and period.
 */
export function sureAnswerFor(reading: SureReading | null, can: SureAnswerCan): FinanceSureAnswer | null {
  if (!reading) return null;
  switch (reading.answer) {
    case 'vat':
      return can.vat ? { answer: 'vat', vatPeriod: reading.vatPeriod, refund: reading.refund } : null;
    case 'payroll': {
      const ok = reading.part === 'payroll_tax' ? can.payrollTax : can.netSalary;
      if (ok) return { answer: 'payroll', part: reading.part, period: reading.period };
      // Payroll tax the books can't pay off (no payroll run in Whombat covers it) is still payroll tax of that period:
      // the accountant books it, as dividend tax. So is a salary where the payroll isn't run in Whombat at all (the
      // accountant runs it); where it is, the salary waits for its month's run.
      const toAccountant = reading.part === 'payroll_tax' || !can.payrollInWhombat;
      return toAccountant && can.suspense
        ? { answer: suspenseAnswerFor(can.officialFiler), tax: reading.part, period: reading.period }
        : null;
    }
    case 'vpb':
      return can.vpb && can.fiscalYearStartMonth === 1
        ? { answer: 'vpb', fiscalYear: fiscalYearRange(reading.year, 1) }
        : null;
    case 'dividend_tax':
      return can.suspense
        ? { answer: suspenseAnswerFor(can.officialFiler), tax: 'dividend_tax', period: reading.period }
        : null;
    case 'own_transfer':
      return can.ownTransfer ? { answer: 'own_transfer' } : null;
  }
}

/** What the accountant books for a payment its own words name: a tax or a net salary, and its period. */
type SuspenseReading = { tax: 'dividend_tax' | 'payroll_tax' | 'net_salary'; period: string };

const SUSPENSE_WORDS: Record<SuspenseReading['tax'], string> = {
  dividend_tax: 'Dividend tax',
  payroll_tax: 'Payroll tax',
  net_salary: 'Net salary',
};

/**
 * What a payment for the accountant is, and its period, as its own words name them: dividend tax, payroll tax or a net
 * salary.
 */
export function suspenseTaxReading(line: SureAnswerLine): SuspenseReading | null {
  const dividend = readDividendTaxMonth(
    [line.description, line.endToEndId ?? ''].join(' '),
    line.bookingDate,
  );
  if (dividend) return { tax: 'dividend_tax', period: dividend };
  // Only the payroll tax reading is used: VAT's period needs the business's own periods, which this doesn't know.
  const tax = readBankLineTax(line, () => false);
  if (tax) return tax.tax === 'payroll_tax' && tax.period ? { tax: 'payroll_tax', period: tax.period } : null;
  const salary = readNetSalaryMonth(line);
  return salary ? { tax: 'net_salary', period: salary } : null;
}

/**
 * What a payment answered for the accountant is drafted as when its own words name dividend tax, payroll tax or a net
 * salary with its period (“Dividend tax · 2026-05”, “Payroll tax · 2026-06”, “Net salary · 2026-06”): never its payment
 * reference, which holds the RSIN, nor a salary's own words. Null when they don't.
 */
export function suspenseTaxDescription(line: SureAnswerLine): string | null {
  const reading = suspenseTaxReading(line);
  if (!reading) return null;
  return `${SUSPENSE_WORDS[reading.tax]} · ${reading.period}`;
}

/**
 * Whether Whombat books a sure answer by itself, without the owner's press: a tax paid or refunded whose own words say
 * which and for when (VAT of its period, corporate tax of its year, payroll tax a payroll run covers), what the
 * accountant books (dividend tax, payroll tax no run covers, a net salary where no payroll runs in Whombat), and a
 * transfer with the business's own account outside Finance. *Decide later* puts a payment off rather than answering
 * it, and a net salary a payroll run pays off is the owner's to match with its run: both wait for the press.
 */
export function booksByItself(sure: FinanceSureAnswer): boolean {
  switch (sure.answer) {
    case 'vat':
    case 'vpb':
    case 'for_accountant':
    case 'own_transfer':
      return true;
    case 'payroll':
      return sure.part === 'payroll_tax';
    case 'decide_later':
      return false;
  }
}

/**
 * The sure answer a payment Whombat answered by itself was booked as, read back from its draft's origin and the
 * payment's own words (a VAT refund is money in; a tax for the accountant names its tax and period only in its words);
 * null when they don't say.
 */
export function sureAnswerOfBooking(
  origin: DraftOrigin | null | undefined,
  line: SureAnswerLine,
): FinanceSureAnswer | null {
  if (origin?.kind !== 'answer') return null;
  switch (origin.answer) {
    case 'vat':
      return origin.vatPeriod
        ? { answer: 'vat', vatPeriod: origin.vatPeriod, refund: line.amount > 0 }
        : null;
    case 'vpb':
      return origin.fiscalYear ? { answer: 'vpb', fiscalYear: origin.fiscalYear } : null;
    case 'payroll':
      return origin.payroll && origin.payroll.part !== 'pension'
        ? { answer: 'payroll', part: origin.payroll.part, period: origin.payroll.period }
        : null;
    case 'for_accountant':
    case 'decide_later': {
      const reading = suspenseTaxReading(line);
      return reading ? { answer: origin.answer, ...reading } : null;
    }
    case 'own_transfer':
      return { answer: 'own_transfer' };
    default:
      return null;
  }
}

/** The body `finance.bankAnswer` takes for a sure answer, on a line with no draft. */
export function sureAnswerBody(sure: FinanceSureAnswer): FinanceBankAnswerBody {
  switch (sure.answer) {
    case 'vat':
      return { answer: 'vat', vatPeriod: sure.vatPeriod, expectedDraft: null };
    case 'payroll':
      return { answer: 'payroll', part: sure.part, period: sure.period, expectedDraft: null };
    case 'vpb':
      return { answer: 'vpb', fiscalYear: sure.fiscalYear, expectedDraft: null };
    default:
      return { answer: sure.answer, expectedDraft: null };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// “Answer the other {n} the same way?”
// ---------------------------------------------------------------------------------------------------------------

/**
 * Whom a line is from or to, for the same answer: its account (IBAN), else its name as names compare; null for a line
 * a payment provider collected (its account and name are the provider's, which many shops share) or one with neither.
 */
export function sameWayParty(
  line: Pick<SureAnswerLine, 'counterpartyIban' | 'counterpartyName'>,
): { iban: string } | { name: string } | null {
  if (collectedByProvider(line.counterpartyName)) return null;
  const iban = normalizeIban(line.counterpartyIban);
  if (iban) return { iban };
  const name = normalizeName(line.counterpartyName);
  return name ? { name } : null;
}

/** Whether two lines are of the same party by `sameWayParty`. */
export function sameParty(
  a: Pick<SureAnswerLine, 'counterpartyIban' | 'counterpartyName'>,
  b: Pick<SureAnswerLine, 'counterpartyIban' | 'counterpartyName'>,
): boolean {
  const pa = sameWayParty(a);
  const pb = sameWayParty(b);
  if (!pa || !pb) return false;
  if ('iban' in pa) return 'iban' in pb && pa.iban === pb.iban;
  return 'name' in pb && pa.name === pb.name;
}

/** The answer one line got, as the others take it: its period left out; null for an answer that isn't offered. */
export function sameWayAnswerOf(body: FinanceBankAnswerBody): FinanceSameWayAnswer | null {
  switch (body.answer) {
    case 'vat':
    case 'vpb':
      return { answer: body.answer };
    case 'payroll':
      return body.part === 'pension' ? null : { answer: 'payroll', part: body.part };
    case 'receipt_lost':
    case 'no_receipt_kind':
      return body.accountCode ? { answer: body.answer, accountCode: body.accountCode } : null;
    // Money in that needs its invoice, or the accountant's check, is never offered for the others or remembered.
    case 'customer_paid':
    case 'supplier_refund':
      return null;
    default:
      return { answer: body.answer };
  }
}

/**
 * The body one more line takes for the same answer, with its own period, or null when it can't take it: a tax office
 * line only for the same tax with a period its own words read, a salary only with its own month, corporate tax only in a
 * calendar fiscal year. `sourceTax` is the answered line's tax (null when it isn't the tax office's).
 */
export function sameWayBody(
  answer: FinanceSameWayAnswer,
  line: SureAnswerLine,
  ctx: {
    sourceTax: FinanceLineTax | null;
    isVatPeriod: (period: PeriodKey) => boolean;
    fiscalYearStartMonth: number;
  },
): FinanceBankAnswerBody | null {
  const reading = readBankLineTax(line, ctx.isVatPeriod);
  if (ctx.sourceTax !== null || reading !== null) {
    if (!reading || reading.tax !== ctx.sourceTax) return null;
  }
  switch (answer.answer) {
    case 'vat':
      return reading?.tax === 'vat' && reading.period
        ? { answer: 'vat', vatPeriod: reading.period, expectedDraft: null }
        : null;
    case 'vpb':
      return reading?.tax === 'vpb' && reading.period && ctx.fiscalYearStartMonth === 1
        ? { answer: 'vpb', fiscalYear: fiscalYearRange(Number(reading.period), 1), expectedDraft: null }
        : null;
    case 'payroll': {
      if (answer.part === 'payroll_tax')
        return reading?.tax === 'payroll_tax' && reading.period
          ? { answer: 'payroll', part: 'payroll_tax', period: reading.period, expectedDraft: null }
          : null;
      if (reading) return null;
      const month = readSalaryMonth(line.description, line.bookingDate, line.counterpartyName);
      return month ? { answer: 'payroll', part: 'net_salary', period: month, expectedDraft: null } : null;
    }
    case 'receipt_lost':
    case 'no_receipt_kind':
      return { answer: answer.answer, accountCode: answer.accountCode, expectedDraft: null };
    default:
      return { answer: answer.answer, expectedDraft: null };
  }
}
