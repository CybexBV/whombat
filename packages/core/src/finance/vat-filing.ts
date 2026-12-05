/**
 * A VAT return the owner or the accountant filed (Whombat finance.md, “VAT return: filed, settled, paid”): the pure
 * rules beside the server's reads. Whombat files nothing; *Filed* records that someone did, freezes the figures and
 * drafts the settlement the owner approves. Here: reading the tax office's payment reference (betalingskenmerk), the
 * settlement's lines, the correction rule for a return that changed after it was filed, the day a settlement or a late
 * purchase invoice is booked on and the day a purchase document arrived.
 *
 * Facts from the tax office, read on 2026-12-03 and again on 2026-12-04:
 * - The payment reference's layout and its check digit: the Belastingdienst's own “Betalingskenmerk bepaling” v1.5
 *   (https://odb.belastingdienst.nl/wp-content/uploads/2025/07/Specificatie-Betalingskenmerk_bepaling_1.5.pdf) and the
 *   period codes and check-digit weights of its lookup tool
 *   (https://www.belastingdienst.nl/rekenhulpen/betalingskenmerk/, script `common/js/iah/betalingskenmerk.js`).
 * - Corrections: up to €1,000 too much or too little goes in the next return; above it a correction form (suppletie)
 *   within 8 weeks of finding the mistake (“binnen 8 weken nadat u de fout ontdekte”); corrections reach back 5 years
 *   after the year they are about; VAT owed through a correction is paid once the tax office sends its additional
 *   assessment (“Wacht met betalen tot u van ons een naheffingsaanslag krijgt”), read 2026-12-04
 *   (https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/btw_aangifte_doen_en_betalen/aangifte_corrigeren/aangifte_corrigeren).
 * - Input VAT is deducted from the invoices received in the period the return is for; the VAT can't be deducted before
 *   the invoice is received, also when the supplier sends it late (“U kunt de btw pas aftrekken als u de factuur hebt
 *   ontvangen, ook als de leverancier u de factuur te laat stuurt”), read 2026-12-04
 *   (https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/btw_aangifte_doen_en_betalen/bereken_het_bedrag/hoe_berekent_u_het_btw_bedrag/factuurstelsel).
 * - Under the cash scheme (kasstelsel) the VAT on sales counts once the money is in; input VAT still follows the
 *   invoices received (“De factuurdatum bepaalt in welk tijdvak u de btw aftrekt”), read 2026-12-04
 *   (https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/btw_aangifte_doen_en_betalen/bereken_het_bedrag/hoe_berekent_u_het_btw_bedrag/kasstelsel).
 */
import type { FinanceDate, PeriodKey, VatPeriod } from '../domain/finance.js';
import { addDays, addMonths, monthOf, periodKind, periodRange, vatPeriodOf } from './periods.js';

/** When the tax office's pages behind this file were read. */
export const VAT_FILING_FACTS_READ_ON: FinanceDate = '2026-12-03';

// ---------------------------------------------------------------------------------------------------------------
// The payment reference (betalingskenmerk)
// ---------------------------------------------------------------------------------------------------------------

/** The taxes a payment reference names that the quick answers know. */
export type TaxReferenceTax = 'vat' | 'payroll_tax' | 'vpb' | 'income_tax' | 'zvw';

/**
 * What a payment reference says, read by the tax office's own layout: the tax, whether it is a return (aangifte), an
 * additional assessment (naheffingsaanslag) or another assessment (a provisional or final one), the last digit of its
 * year, and for a return or additional assessment the period code (tijdvak).
 */
export interface TaxReferenceReading {
  tax: TaxReferenceTax;
  kind: 'return' | 'additional_assessment' | 'assessment';
  yearDigit: number;
  /** Two digits: `01`–`12` a month, `21`/`24`/`27`/`30` a calendar quarter, `40` a year, `71`–`83` four weeks. */
  periodCode: string | null;
}

/** The check digit's weights, from the right of the fifteen digits after it (the tax office's lookup tool). */
const CHECK_WEIGHTS = [2, 4, 8, 5, 10, 9, 7, 3, 6, 1, 2, 4, 8, 5, 10] as const;

/** The check digit (the first of sixteen) the tax office's modulus-11 rule gives the fifteen digits after it. */
export function betalingskenmerkCheckDigit(fifteen: string): number {
  if (!/^\d{15}$/.test(fifteen)) throw new RangeError('fifteen digits');
  let sum = 0;
  for (let n = 0; n <= 14; n++) sum += Number(fifteen.charAt(14 - n)) * (CHECK_WEIGHTS[n] as number);
  const digit = 11 - (sum % 11);
  return digit === 10 ? 1 : digit === 11 ? 0 : digit;
}

/** Corporate tax's two-digit codes: 74 for an RSIN starting 00, 80–84 as they are, 85–89 as 92–96. */
const VPB_CODES: ReadonlySet<string> = new Set([
  '74',
  '80',
  '81',
  '82',
  '83',
  '84',
  '92',
  '93',
  '94',
  '95',
  '96',
]);

/**
 * Reads a payment reference by the tax office's layout, or null when it isn't one Whombat reads: sixteen digits whose
 * check digit fits, naming VAT (aangifte or naheffing omzetbelasting), payroll tax (loonheffingen), corporate tax,
 * income tax or Zvw. The tax office also hands out references made at random, which no formula reads; one of those
 * can look like another tax's, so a reading only orders and pre-picks the answers, never decides one. The person's
 * BSN or RSIN inside it is never returned.
 */
export function readTaxPaymentReference(reference: string | null | undefined): TaxReferenceReading | null {
  const digits = reference?.replace(/[\s.-]/g, '') ?? '';
  if (!/^\d{16}$/.test(digits)) return null;
  if (betalingskenmerkCheckDigit(digits.slice(1)) !== Number(digits[0])) return null;
  // Position 10 (one digit) for VAT and payroll tax; positions 10–11 for the rest.
  const one = digits.charAt(9);
  const single: Partial<Record<string, Pick<TaxReferenceReading, 'tax' | 'kind'>>> = {
    '1': { tax: 'vat', kind: 'return' },
    '5': { tax: 'vat', kind: 'additional_assessment' },
    '6': { tax: 'payroll_tax', kind: 'return' },
    '0': { tax: 'payroll_tax', kind: 'additional_assessment' },
  };
  const read = single[one];
  if (read) {
    // Position 11 the year's last digit, 12–13 a sub number, 14–15 the period, 16 a sequence digit.
    return { ...read, yearDigit: Number(digits.charAt(10)), periodCode: digits.slice(13, 15) };
  }
  const two = digits.slice(9, 11);
  // Corporate tax: position 8 the year's last digit, 9 what kind of assessment, 12–15 a sequence number.
  if (VPB_CODES.has(two))
    return { tax: 'vpb', kind: 'assessment', yearDigit: Number(digits.charAt(7)), periodCode: null };
  // Income tax (70, 73 for conscientious objectors) and Zvw (75): position 12 the year's last digit.
  if (two === '70' || two === '73')
    return { tax: 'income_tax', kind: 'assessment', yearDigit: Number(digits.charAt(11)), periodCode: null };
  if (two === '75')
    return { tax: 'zvw', kind: 'assessment', yearDigit: Number(digits.charAt(11)), periodCode: null };
  return null;
}

/** The latest year ending in `digit` that is no later than `latest`. */
function yearEndingIn(digit: number, latest: number): number {
  return latest - ((((latest - digit) % 10) + 10) % 10);
}

/**
 * The VAT period a VAT reference names, as Whombat's period key, read against the day the money moved: a month, a
 * calendar quarter or a year, in the latest year ending in its digit whose period started by then. Null for a period
 * Whombat's calendar periods can't name (a quarter that starts in a fiscal year's second or third month) or that
 * starts after the day.
 */
export function vatPeriodFromReference(reading: TaxReferenceReading, day: FinanceDate): PeriodKey | null {
  if (reading.tax !== 'vat' || reading.periodCode === null) return null;
  const code = Number(reading.periodCode);
  const year = yearEndingIn(reading.yearDigit, Number(day.slice(0, 4)));
  let key: PeriodKey | null = null;
  if (code >= 1 && code <= 12) key = `${year}-${String(code).padStart(2, '0')}`;
  else if (code === 21 || code === 24 || code === 27 || code === 30) key = `${year}-Q${(code - 18) / 3}`;
  else if (code === 40) key = String(year);
  if (key === null || periodRange(key).from > day) return null;
  return key;
}

/** The payroll-tax return period a payroll reference names: a month (`2027-03`) or four weeks (`2027-P01`). */
export function payrollPeriodFromReference(reading: TaxReferenceReading, day: FinanceDate): string | null {
  if (reading.tax !== 'payroll_tax' || reading.periodCode === null) return null;
  const code = Number(reading.periodCode);
  const year = yearEndingIn(reading.yearDigit, Number(day.slice(0, 4)));
  if (code >= 1 && code <= 12) {
    const month = `${year}-${String(code).padStart(2, '0')}`;
    return `${month}-01` > day ? null : month;
  }
  if (code >= 71 && code <= 83) return `${year}-P${String(code - 70).padStart(2, '0')}`;
  return null;
}

/** The year a corporate-tax or income-tax reference names: the latest year ending in its digit, up to next year. */
export function assessmentYearFromReference(reading: TaxReferenceReading, day: FinanceDate): number {
  return yearEndingIn(reading.yearDigit, Number(day.slice(0, 4)) + 1);
}

/**
 * What a VAT payment pays by its reference: the return of `period` or an additional assessment of it (naheffing). Null
 * when the reference doesn't read as one for that period. The reference itself is never kept.
 */
export function vatPaymentFor(
  reference: string | null | undefined,
  day: FinanceDate,
  period: PeriodKey,
): 'return' | 'additional_assessment' | null {
  const reading = readTaxPaymentReference(reference);
  if (reading?.tax !== 'vat' || vatPeriodFromReference(reading, day) !== period) return null;
  return reading.kind === 'additional_assessment' ? 'additional_assessment' : 'return';
}

/** What a payment reference to the tax office pre-picks among the quick answers. */
export interface TaxReferencePick {
  tax: TaxReferenceTax;
  /** The answer to put first, when the business offers it. */
  first: 'vat' | 'payroll' | 'vpb' | 'current_account' | null;
  /** The VAT period it names, when it is one of the business's own (its cadence). */
  vatPeriod: PeriodKey | null;
  /** The payroll-tax return period it names. */
  payrollPeriod: string | null;
  /** For corporate tax, income tax and Zvw: the year it names. */
  year: number | null;
}

/**
 * Reads a payment reference to pre-pick the tax and its period (deterministic: the tax office's own layout, never a
 * guess from the amount or the words). `cadence` says which VAT periods are the business's own: a cadence, or a test
 * of the period itself (the cadence each of its days had, a return marked filed), so a quarter filed before a switch to
 * months still reads. VAT puts *VAT* first with its period; payroll tax *Payroll* with its period;
 * corporate tax *Corporate tax (VPB)* with its year; the owner's own income tax or Zvw paid by a BV *Current account
 * with you*. Null when the reference doesn't read.
 */
export function taxReferencePick(
  reference: string | null | undefined,
  day: FinanceDate,
  cadence: VatPeriod | ((period: PeriodKey) => boolean),
  formKind: 'bv' | 'eenmanszaak' | 'other' | null,
): TaxReferencePick | null {
  const reading = readTaxPaymentReference(reference);
  if (!reading) return null;
  const none = { vatPeriod: null, payrollPeriod: null, year: null };
  switch (reading.tax) {
    case 'vat': {
      const period = vatPeriodFromReference(reading, day);
      return {
        ...none,
        tax: 'vat',
        first: 'vat',
        vatPeriod:
          period && (typeof cadence === 'function' ? cadence(period) : isVatPeriodOf(period, cadence))
            ? period
            : null,
      };
    }
    case 'payroll_tax':
      return {
        ...none,
        tax: 'payroll_tax',
        first: 'payroll',
        payrollPeriod: payrollPeriodFromReference(reading, day),
      };
    case 'vpb':
      return {
        ...none,
        tax: 'vpb',
        first: formKind === 'bv' ? 'vpb' : null,
        year: assessmentYearFromReference(reading, day),
      };
    default:
      return {
        ...none,
        tax: reading.tax,
        first: formKind === 'bv' ? 'current_account' : null,
        year: assessmentYearFromReference(reading, day),
      };
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The settlement
// ---------------------------------------------------------------------------------------------------------------

/** One of the three VAT accounts: the period's movement as the return reads it, and what settlements already moved. */
export interface VatSettlementAccount {
  code: string;
  /** Signed, debit positive: the period's lines the return counts (not `none`, not an imported opening balance). */
  movement: number;
  /** Signed: what settlements already in the books moved on it for this period (lines coded `none`). */
  settled: number;
}

export interface VatSettlementInput {
  vatAccounts: readonly VatSettlementAccount[];
  /** The account with the `vat_settlement` role, or null when the chart has none. */
  settlementCode: string | null;
  /** Signed: what settlements already in the books put on `vat_settlement` for this period. */
  settlementSettled: number;
  /** The open account with the `rounding` role, or null. */
  roundingCode: string | null;
  /** Signed: what settlements already in the books put on the rounding account. */
  roundingSettled: number;
  /** The open account with the `suspense` role, or null. */
  suspenseCode: string | null;
  /** The return's 5g in cents and in whole euros, as computed from the books. */
  computedCents: number;
  computedWhole: number;
  /** The 5g as filed, in cents (whole euros): positive to pay, negative to get back. */
  filedCents: number;
}

export interface VatSettlementLine {
  accountCode: string;
  debit: number;
  credit: number;
  part: 'vat' | 'settlement' | 'rounding' | 'difference';
}

export type VatSettlementPlan =
  | { kind: 'nothing' }
  | { kind: 'missing'; role: 'vat_settlement' | 'suspense' | 'rounding' }
  | {
      kind: 'lines';
      lines: VatSettlementLine[];
      /** Signed, debit positive: on the rounding account. */
      rounding: number;
      /** Signed, debit positive: on suspense, for the accountant (manual boxes, corrections, a different 5g). */
      difference: number;
    };

const signedLine = (
  accountCode: string,
  signed: number,
  part: VatSettlementLine['part'],
): VatSettlementLine => ({
  accountCode,
  debit: signed > 0 ? signed : 0,
  credit: signed < 0 ? -signed : 0,
  part,
});

/**
 * The settlement of a filed return, coded `none` so no return counts it again: each VAT account's movement in the
 * period, less what settlements already in the books moved, brought to zero; `vat_settlement` takes the filed 5g
 * (less what those settlements put there); the computed whole-euro difference goes to rounding (less what they put
 * there); whatever else is left (manual boxes, a 5g that differs) goes to suspense for the accountant. Rounding and the
 * difference are each drafted on their own line, also when they cancel out, so the accountant sees both. Nothing when
 * the VAT accounts and `vat_settlement` are settled already, so filing a second time, or a nil return after a
 * settlement by hand, drafts nothing.
 */
export function vatSettlementPlan(input: VatSettlementInput): VatSettlementPlan {
  const vat = input.vatAccounts.map((a) => ({ code: a.code, signed: -(a.movement + a.settled) }));
  const settlement = -input.filedCents - input.settlementSettled;
  if (vat.every((a) => a.signed === 0) && settlement === 0) return { kind: 'nothing' };
  const placed = vat.reduce((sum, a) => sum + a.signed, 0) + settlement;
  const needed = -placed;
  const rounding = input.computedWhole * 100 - input.computedCents - input.roundingSettled;
  const difference = needed - rounding;
  if (settlement !== 0 && input.settlementCode === null) return { kind: 'missing', role: 'vat_settlement' };
  if (rounding !== 0 && input.roundingCode === null) return { kind: 'missing', role: 'rounding' };
  if (difference !== 0 && input.suspenseCode === null) return { kind: 'missing', role: 'suspense' };
  const lines = vat.filter((a) => a.signed !== 0).map((a) => signedLine(a.code, a.signed, 'vat'));
  if (settlement !== 0 && input.settlementCode !== null)
    lines.push(signedLine(input.settlementCode, settlement, 'settlement'));
  if (rounding !== 0 && input.roundingCode !== null)
    lines.push(signedLine(input.roundingCode, rounding, 'rounding'));
  if (difference !== 0 && input.suspenseCode !== null)
    lines.push(signedLine(input.suspenseCode, difference, 'difference'));
  if (lines.length < 2) return { kind: 'nothing' };
  return { kind: 'lines', lines, rounding, difference };
}

/** Whether two settlements book the same lines on the same day (in any order). */
export function sameSettlement(
  a: {
    entryDate: FinanceDate;
    lines: readonly Pick<VatSettlementLine, 'accountCode' | 'debit' | 'credit'>[];
  },
  b: {
    entryDate: FinanceDate;
    lines: readonly Pick<VatSettlementLine, 'accountCode' | 'debit' | 'credit'>[];
  },
): boolean {
  if (a.entryDate !== b.entryDate || a.lines.length !== b.lines.length) return false;
  const key = (l: Pick<VatSettlementLine, 'accountCode' | 'debit' | 'credit'>) =>
    `${l.accountCode}:${l.debit}:${l.credit}`;
  const left = a.lines.map(key).sort();
  const right = b.lines.map(key).sort();
  return left.every((k, i) => k === right[i]);
}

/**
 * The day the settlement is booked on: the period's last day, or, when that month is closed, the first day of the
 * first open month after it. Closing months stays the owner's act, before or after *Filed*.
 */
export function vatSettlementDay(periodTo: FinanceDate, closedMonths: ReadonlySet<PeriodKey>): FinanceDate {
  if (!closedMonths.has(monthOf(periodTo))) return periodTo;
  let month = addMonths(monthOf(periodTo), 1);
  while (closedMonths.has(month)) month = addMonths(month, 1);
  return `${month}-01`;
}

// ---------------------------------------------------------------------------------------------------------------
// Corrections after filing
// ---------------------------------------------------------------------------------------------------------------

/** Up to €1,000 too much or too little, net, goes in the next return (in cents). */
export const VAT_CORRECTION_NEXT_RETURN_MAX_CENTS = 100_000;
/** Above it, the correction form (suppletie) goes within 8 weeks of finding the mistake. */
export const VAT_SUPPLETIE_DAYS = 56;
/** Corrections reach back 5 years after the year they are about. */
export const VAT_CORRECTION_YEARS = 5;

export interface VatCorrection {
  /** `next_return`: in the next return; `suppletie`: the correction form; `too_late`: past the five years. */
  rule: 'next_return' | 'suppletie' | 'too_late';
  /** For a suppletie: 8 weeks after the change was found; null when that day isn't known. */
  deadline: FinanceDate | null;
  /** The last day the period can still be corrected (the end of the fifth year after it). */
  lastDay: FinanceDate;
}

/**
 * What a filed return that changed since needs, by the tax office's rule: `difference` is the change in its 5g, in
 * cents, either way; `foundOn` the day the first booking that changed it was made (null when no booking explains it,
 * and then no deadline is guessed).
 */
export function vatCorrection(
  period: PeriodKey,
  difference: number,
  foundOn: FinanceDate | null,
  today: FinanceDate,
): VatCorrection {
  const lastDay = `${Number(periodRange(period).to.slice(0, 4)) + VAT_CORRECTION_YEARS}-12-31`;
  if (today > lastDay) return { rule: 'too_late', deadline: null, lastDay };
  if (Math.abs(difference) <= VAT_CORRECTION_NEXT_RETURN_MAX_CENTS)
    return { rule: 'next_return', deadline: null, lastDay };
  return {
    rule: 'suppletie',
    deadline: foundOn === null ? null : addDays(foundOn, VAT_SUPPLETIE_DAYS),
    lastDay,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// A purchase invoice that arrives after its period
// ---------------------------------------------------------------------------------------------------------------

/**
 * The day a purchase document reached the business, as far as Whombat can tell, against the end of the VAT period its
 * invoice date falls in (`periodEnd`, null without an invoice date):
 * - `ownerDay`: the day the owner gave on the document's page;
 * - `mailDays`: the days the mails it came in were received (the mailbox's own date, backfilled mail too);
 * - `storedDays`: the days Whombat stored it by any other way (an upload, a photo, an import), which the business can
 *   have received earlier;
 * - `mailStoredDays`: the days Whombat stored it from a mail whose own date it doesn't know: it had come in by then, but
 *   that day says nothing more of when;
 * - `lookingUp`: a mail it came in still has its own date looked up in the mailbox.
 *
 * `on_time` when it was in by the period's end; `late` with the day it arrived (a mail's own day counts only when it isn't
 * after the first day Whombat had the document); `looking_up` when only the mailbox can
 * say whether it came in after the period, and it is still asked; `ask` when it was stored only after the period ended
 * and nothing says when it came in: the owner is asked, `suggested` being a day that says when they had it (the day an
 * upload was stored), null when nothing does. `latest` is the first day Whombat had it: it came in by then. A document
 * is never booked on the day Whombat happened to store it.
 */
export type DocumentArrival =
  | { kind: 'on_time'; day: FinanceDate }
  | { kind: 'late'; day: FinanceDate }
  | { kind: 'looking_up'; latest: FinanceDate }
  | { kind: 'ask'; suggested: FinanceDate | null; latest: FinanceDate };

export function documentArrival(input: {
  periodEnd: FinanceDate | null;
  ownerDay: FinanceDate | null;
  mailDays: readonly FinanceDate[];
  storedDays: readonly FinanceDate[];
  mailStoredDays?: readonly FinanceDate[];
  lookingUp?: boolean;
}): DocumentArrival | null {
  const min = (days: readonly FinanceDate[]) =>
    days.length === 0 ? null : days.reduce((a, b) => (b < a ? b : a));
  const mail = min(input.mailDays);
  const stored = min(input.storedDays);
  if (input.ownerDay !== null) {
    const late = input.periodEnd !== null && input.ownerDay > input.periodEnd;
    return { kind: late ? 'late' : 'on_time', day: input.ownerDay };
  }
  const first = min([...(mail ? [mail] : []), ...(stored ? [stored] : []), ...(input.mailStoredDays ?? [])]);
  if (first === null) return null;
  if (input.periodEnd === null || first <= input.periodEnd) return { kind: 'on_time', day: first };
  // A mail says the day it came in, unless Whombat had the document before it: stored any other way first, the
  // business may have had it before, and stored first from a mail whose own date is still unknown, it had come in by
  // that day, which a copy received later doesn't change.
  if (mail !== null && mail === first) return { kind: 'late', day: mail };
  // The mailbox may still say it came in on time: nobody is asked until it has.
  if (input.lookingUp) return { kind: 'looking_up', latest: first };
  return { kind: 'ask', suggested: stored, latest: first };
}

/** Whether a document arrived after the VAT period its invoice date falls in had ended. */
export function arrivedAfterItsPeriod(
  issueDate: FinanceDate,
  arrivedOn: FinanceDate,
  cadence: VatPeriod,
): boolean {
  return arrivedOn > periodRange(vatPeriodOf(issueDate, cadence)).to;
}

/**
 * The day a purchase invoice is booked on when it arrived after the VAT period of its invoice date: the day it
 * arrived, or the first day of the first open month after it when that month is closed, so its input VAT counts in the
 * return of the period it was received in, whether or not the earlier return is marked filed yet.
 */
export function lateInvoiceDay(arrivedOn: FinanceDate, closedMonths: ReadonlySet<PeriodKey>): FinanceDate {
  if (!closedMonths.has(monthOf(arrivedOn))) return arrivedOn;
  let month = addMonths(monthOf(arrivedOn), 1);
  while (closedMonths.has(month)) month = addMonths(month, 1);
  return `${month}-01`;
}

/** Whether `period` is a whole VAT period of `cadence` (the key's own kind). */
export function isVatPeriodOf(period: PeriodKey, cadence: VatPeriod): boolean {
  return periodKind(period) === cadence;
}
