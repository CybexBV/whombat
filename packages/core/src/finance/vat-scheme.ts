/**
 * Dated VAT schemes (`standard`, `kor`, `exempt`) for Dutch businesses: calendar-day resolution, range classification,
 * validation, syncing with `vatFiling`, reconstruction from historical `vatFiling` changes, gross purchase code
 * resolution, purchase booking classification for credit notes, and live `look` / ready-note classification. Pure.
 *
 * Dutch tax rules reflected here (verified on belastingdienst.nl on 2026-12-03):
 * - National KOR turnover limit: €20,000 per calendar year.
 * - Intra-community acquisitions of EU goods for KOR / wholly exempt businesses: €10,000 per calendar year
 *   (excluding VAT and excise); below that limit foreign VAT stays part of cost without an incidental return unless
 *   the business opted in to be taxed on EU acquisitions. New means of transport and excise goods from the EU always
 *   need an incidental VAT return.
 * - Reverse-charged services from abroad (EU and non-EU) and domestic reverse charge always need an incidental VAT
 *   return, with no input VAT deduction.
 */

import type {
  DossierKind,
  DraftLookReason,
  DraftReadyNote,
  FinanceDate,
  ProposalKind,
  VatCode,
  VatFiling,
  VatPeriodScheme,
  VatScheme,
  VatSchemePeriod,
} from '../domain/finance.js';
import {
  draftTouchesVatReturn,
  dutchRateCode,
  isPurchaseBaseAccount,
  isReverseCharge,
  learnedReverseChargeFits,
  type VatAccountFacts,
  vatTreatment,
} from './vat-nl.js';

/** Dutch national KOR calendar-year turnover threshold in euro cents (€20,000). */
export const NL_KOR_TURNOVER_LIMIT_CENTS = 2_000_000;

/** Dutch EU intra-community goods acquisition threshold for KOR/exempt businesses in euro cents (€10,000). */
export const NL_EU_GOODS_ACQUISITION_THRESHOLD_CENTS = 1_000_000;

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A rate above 0% (`21`, `9`, `19.5`). */
const positiveRate = (rate: string | null | undefined): boolean =>
  !!rate && /^\d{1,2}(\.\d{1,2})?$/.test(rate) && Number(rate) > 0;

/** Whether `day` is a real calendar date (`YYYY-MM-DD`, rejecting dates like `2026-02-30`). */
export function isValidFinanceDate(day: string): day is FinanceDate {
  const m = DATE_RE.exec(day);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const dom = Number(m[3]);
  const dt = new Date(Date.UTC(year, month - 1, dom));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === dom;
}

/** Shifts a valid calendar date `YYYY-MM-DD` by `deltaDays` (negative for earlier days). */
export function shiftFinanceDay(day: FinanceDate, deltaDays: number): FinanceDate {
  const m = DATE_RE.exec(day);
  if (!m) return day;
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays));
  const y = String(dt.getUTCFullYear()).padStart(4, '0');
  const mo = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const d = String(dt.getUTCDate()).padStart(2, '0');
  return `${y}-${mo}-${d}`;
}

/** Maps a scalar `VatFiling` to its dated `VatScheme` (`returns`, `mixed` and `unity` all use `standard`). */
export function vatSchemeOfFiling(filing: VatFiling | null | undefined): VatScheme | null {
  if (!filing) return null;
  if (filing === 'kor' || filing === 'exempt') return filing;
  return 'standard';
}

/** Whether a dated scheme or period scheme is a no-returns scheme (`kor` or `exempt`). */
export function isNoVatScheme(
  scheme: VatScheme | VatPeriodScheme | null | undefined,
): scheme is 'kor' | 'exempt' {
  return scheme === 'kor' || scheme === 'exempt';
}

/**
 * Scalar `VatFiling` corresponding to a current dated `VatScheme`, preserving `mixed` or `unity` when the scheme is
 * `standard`.
 */
export function vatFilingForScheme(
  scheme: VatScheme,
  previousFiling: VatFiling | null | undefined,
): VatFiling {
  if (scheme === 'kor' || scheme === 'exempt') return scheme;
  if (previousFiling === 'mixed' || previousFiling === 'unity') return previousFiling;
  return 'returns';
}

/**
 * The `vatFiling` the dated schemes give from today on, keeping `mixed` or `unity` for standard VAT. A scheme changes no
 * later than today (or the books' first day, for a business set up ahead of it), so the scheme of the last period (or
 * standard after a period that ended) is today's. Null while VAT filing isn't confirmed.
 */
export function vatFilingFromSchemes(
  filing: VatFiling | null | undefined,
  schemes: readonly VatSchemePeriod[] | null | undefined,
): VatFiling | null {
  if (!filing) return null;
  if (!schemes || schemes.length === 0) return filing;
  const last = [...schemes].sort((a, b) => a.startsOn.localeCompare(b.startsOn)).at(-1) as VatSchemePeriod;
  return vatFilingForScheme(last.endsOn === null ? last.scheme : 'standard', filing);
}

export type VatSchemesValidationError = 'invalid_date' | 'end_before_start' | 'overlap' | 'future';

/**
 * The day "today's scheme" is read on: today, or the books' first day when the business is set up ahead of it (its
 * first period may start on that day).
 */
export function vatSchemeRefDay(today: FinanceDate, startDate: FinanceDate | null | undefined): FinanceDate {
  return startDate && startDate > today ? startDate : today;
}

/**
 * Validates and orders a business's dated VAT scheme periods: every date must be a real calendar date, every non-null
 * `endsOn` must be on or after `startsOn`, and no two periods may overlap. With `bounds`, no scheme may change after
 * today (a start after today, or an end on or after today, which changes it tomorrow), as a change in Settings counts
 * from today or an earlier day; only a business set up ahead of its first day may start a period on that day. That
 * keeps today's scheme the scheme of every later day, so `vatFiling` never falls behind the dated schemes.
 */
export function validateVatSchemes(
  schemes: readonly VatSchemePeriod[],
  bounds?: { today: FinanceDate; startDate: FinanceDate | null | undefined },
): { ok: true; periods: VatSchemePeriod[] } | { ok: false; error: VatSchemesValidationError } {
  for (const p of schemes) {
    if (!isValidFinanceDate(p.startsOn)) return { ok: false, error: 'invalid_date' };
    if (p.endsOn !== null) {
      if (!isValidFinanceDate(p.endsOn)) return { ok: false, error: 'invalid_date' };
      if (p.endsOn < p.startsOn) return { ok: false, error: 'end_before_start' };
    }
  }
  const sorted = [...schemes].sort((a, b) => a.startsOn.localeCompare(b.startsOn));
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1] as VatSchemePeriod;
    const curr = sorted[i] as VatSchemePeriod;
    if (prev.endsOn === null || prev.endsOn >= curr.startsOn) {
      return { ok: false, error: 'overlap' };
    }
  }
  if (bounds) {
    const refDay = vatSchemeRefDay(bounds.today, bounds.startDate);
    for (const p of sorted) {
      if (p.startsOn > refDay) return { ok: false, error: 'future' };
      if (p.endsOn !== null && p.endsOn >= refDay) return { ok: false, error: 'future' };
    }
  }
  return { ok: true, periods: sorted };
}

/** Finds the dated VAT scheme period that covers `day`, or null when `day` lies outside listed periods. */
export function vatSchemePeriodOn(
  schemes: readonly VatSchemePeriod[] | null | undefined,
  day: FinanceDate,
): VatSchemePeriod | null {
  if (!schemes || schemes.length === 0) return null;
  for (const p of schemes) {
    if (p.startsOn <= day && (p.endsOn === null || p.endsOn >= day)) return p;
  }
  return null;
}

/**
 * The VAT scheme applying on `day`. When dated periods are present, days outside any listed period default to
 * `standard` (so an unrecorded earlier span before a KOR period keeps standard VAT). When no dated periods exist yet,
 * falls back to `fallbackFiling` (`null` while unconfirmed).
 */
export function vatSchemeOn(
  schemes: readonly VatSchemePeriod[] | null | undefined,
  day: FinanceDate,
  fallbackFiling?: VatFiling | null,
): VatScheme | null {
  if (!schemes || schemes.length === 0) return vatSchemeOfFiling(fallbackFiling);
  return vatSchemePeriodOn(schemes, day)?.scheme ?? 'standard';
}

/**
 * Collects the distinct VAT schemes that apply on at least one day in `[from, to]`, counting only the books' own days
 * when `booksStart` is given (days before the books started belong to no return of these books, so a range wholly
 * before them has no scheme).
 */
function schemesInRange(
  schemes: readonly VatSchemePeriod[] | null | undefined,
  from: FinanceDate,
  to: FinanceDate,
  fallbackFiling?: VatFiling | null,
  booksStart?: FinanceDate | null,
): Set<VatScheme> {
  const found = new Set<VatScheme>();
  const first = booksStart && booksStart > from ? booksStart : from;
  if (to < first) return found;
  if (!schemes || schemes.length === 0) {
    const fallback = vatSchemeOfFiling(fallbackFiling);
    if (fallback) found.add(fallback);
    return found;
  }
  const sorted = [...schemes].sort((a, b) => a.startsOn.localeCompare(b.startsOn));
  let cursor = first;
  for (const p of sorted) {
    if (p.endsOn !== null && p.endsOn < cursor) continue;
    if (p.startsOn > to) break;
    if (p.startsOn > cursor) {
      found.add('standard');
    }
    found.add(p.scheme);
    if (p.endsOn === null || p.endsOn >= to) {
      return found;
    }
    cursor = shiftFinanceDay(p.endsOn, 1);
  }
  if (cursor <= to) found.add('standard');
  return found;
}

/**
 * Which VAT scheme covers the multi-day range `[from, to]` (only the books' own days when `booksStart` is given): a
 * single scheme when every day shares it, `changed` when standard days and KOR or exempt days meet in it (a regular
 * return covers its standard days), or `null` when VAT filing is not confirmed yet or the range lies wholly before the
 * books' first day. A range that goes from KOR straight to exempt has no standard day and so no regular return: it
 * reads as the scheme of its last day.
 */
export function vatSchemeForRange(
  schemes: readonly VatSchemePeriod[] | null | undefined,
  from: FinanceDate,
  to: FinanceDate,
  fallbackFiling?: VatFiling | null,
  booksStart?: FinanceDate | null,
): VatPeriodScheme | null {
  const found = schemesInRange(schemes, from, to, fallbackFiling, booksStart);
  if (found.size === 0) return null;
  if (found.size === 1) return [...found][0] as VatScheme;
  if (found.has('standard')) return 'changed';
  return vatSchemeOn(schemes, to, fallbackFiling) === 'exempt' ? 'exempt' : 'kor';
}

/**
 * The spans of `[from, to]` under standard VAT by the dated periods, oldest first: the days of `standard` periods and
 * the days outside every period (which count as standard, as `vatSchemeOn` reads them). None without dated periods.
 */
export function standardVatSpans(
  schemes: readonly VatSchemePeriod[] | null | undefined,
  from: FinanceDate,
  to: FinanceDate,
): { from: FinanceDate; to: FinanceDate }[] {
  if (!schemes || schemes.length === 0 || to < from) return [];
  const out: { from: FinanceDate; to: FinanceDate }[] = [];
  const sorted = [...schemes].sort((a, b) => a.startsOn.localeCompare(b.startsOn));
  let cursor = from;
  for (const p of sorted) {
    if (cursor > to || p.startsOn > to) break;
    if (p.endsOn !== null && p.endsOn < cursor) continue;
    if (p.startsOn > cursor) out.push({ from: cursor, to: shiftFinanceDay(p.startsOn, -1) });
    const start = p.startsOn > cursor ? p.startsOn : cursor;
    const end = p.endsOn === null || p.endsOn > to ? to : p.endsOn;
    if (p.scheme === 'standard') out.push({ from: start, to: end });
    cursor = shiftFinanceDay(end, 1);
  }
  if (cursor <= to) out.push({ from: cursor, to });
  return out;
}

/** Whether a range's scheme has a regular VAT return (some standard days): `standard` or `changed`. */
export function rangeFilesRegularReturn(scheme: VatPeriodScheme | null | undefined): boolean {
  return scheme === 'standard' || scheme === 'changed';
}

/** Whether at least one day in `[from, to]` is covered by `target` (e.g. `'kor'` or `'exempt'`). */
export function rangeIncludesScheme(
  schemes: readonly VatSchemePeriod[] | null | undefined,
  from: FinanceDate,
  to: FinanceDate,
  target: VatScheme,
  fallbackFiling?: VatFiling | null,
  booksStart?: FinanceDate | null,
): boolean {
  return schemesInRange(schemes, from, to, fallbackFiling, booksStart).has(target);
}

/** Whether at least one day in `[from, to]` is under KOR. */
export function rangeIncludesKor(
  schemes: readonly VatSchemePeriod[] | null | undefined,
  from: FinanceDate,
  to: FinanceDate,
  fallbackFiling?: VatFiling | null,
  booksStart?: FinanceDate | null,
): boolean {
  return rangeIncludesScheme(schemes, from, to, 'kor', fallbackFiling, booksStart);
}

/**
 * Applies a scalar `vatFiling` confirmation or change taking effect on `effectiveFrom` to an existing list of dated
 * periods. Keeps earlier periods intact (closing the period running across `effectiveFrom` on the day before) and
 * merges adjacent periods that share the same scheme.
 */
export function applyVatSchemeChange(
  existing: readonly VatSchemePeriod[],
  options: {
    startDate: FinanceDate;
    nextScheme: VatScheme;
    effectiveFrom: FinanceDate;
    previousFiling?: VatFiling | null;
  },
): VatSchemePeriod[] {
  const { startDate, nextScheme, effectiveFrom, previousFiling } = options;
  let base: VatSchemePeriod[];
  if (existing.length > 0) {
    base = [...existing].sort((a, b) => a.startsOn.localeCompare(b.startsOn));
  } else if (effectiveFrom > startDate) {
    const priorScheme = vatSchemeOfFiling(previousFiling) ?? 'standard';
    base = [{ startsOn: startDate, endsOn: null, scheme: priorScheme }];
  } else {
    base = [];
  }

  const kept: VatSchemePeriod[] = [];
  const dayBefore = shiftFinanceDay(effectiveFrom, -1);
  for (const p of base) {
    if (p.startsOn >= effectiveFrom) continue;
    const endsOn = p.endsOn === null || p.endsOn >= effectiveFrom ? dayBefore : p.endsOn;
    if (endsOn >= p.startsOn) kept.push({ startsOn: p.startsOn, endsOn, scheme: p.scheme });
  }

  const prev = kept.at(-1);
  if (prev && prev.scheme === nextScheme && prev.endsOn === dayBefore) {
    kept[kept.length - 1] = { startsOn: prev.startsOn, endsOn: null, scheme: nextScheme };
  } else {
    kept.push({ startsOn: effectiveFrom, endsOn: null, scheme: nextScheme });
  }
  return kept;
}

export interface VatFilingChangeRecord {
  effectiveFrom: FinanceDate;
  oldFiling: VatFiling | null;
  newFiling: VatFiling | null;
  /** Whether a purchase document was already posted when this change was saved. */
  purchasePostedBefore?: boolean;
}

/**
 * Applies recorded `vatFiling` changes (oldest to newest) to dated periods:
 * - clearing `vatFiling` is a reset: the dated periods go with it, as the save that cleared it removed them;
 * - a change that keeps the scheme (`returns`, `mixed` and `unity` are all `standard`) leaves the periods alone;
 * - a first `kor` or `exempt` confirmation made before any purchase was posted covers every day from the books' first
 *   day, as the live rule did when the strip saved it with the day it was pressed;
 * - anything else changes the scheme from its effective day.
 */
export function applyVatFilingRecords(
  existing: readonly VatSchemePeriod[],
  startDate: FinanceDate,
  records: readonly VatFilingChangeRecord[],
): VatSchemePeriod[] {
  let periods: VatSchemePeriod[] = [...existing];
  for (const ch of records) {
    const nextScheme = vatSchemeOfFiling(ch.newFiling);
    if (!nextScheme) {
      periods = [];
      continue;
    }
    const oldScheme = vatSchemeOfFiling(ch.oldFiling);
    if (periods.length > 0 && oldScheme === nextScheme) continue;
    let effective = ch.effectiveFrom < startDate ? startDate : ch.effectiveFrom;
    if (periods.length === 0 && oldScheme) {
      if (oldScheme === nextScheme) {
        periods = [{ startsOn: startDate, endsOn: null, scheme: nextScheme }];
        continue;
      }
      periods = [{ startsOn: startDate, endsOn: null, scheme: oldScheme }];
    } else if (periods.length === 0 && isNoVatScheme(nextScheme) && !ch.purchasePostedBefore) {
      effective = startDate;
    }
    periods = applyVatSchemeChange(periods, {
      startDate,
      nextScheme,
      effectiveFrom: effective,
      previousFiling: ch.oldFiling,
    });
  }
  return periods;
}

/**
 * Reconstructs dated VAT scheme periods from a business's `startDate`, current `vatFiling`, and ordered `vatFiling`
 * change history (oldest to newest). Used for administrations written before dated schemes existed or updated by an
 * older runtime.
 */
export function reconstructVatSchemesFromChanges(
  startDate: FinanceDate,
  currentFiling: VatFiling | null,
  changes: readonly VatFilingChangeRecord[],
): VatSchemePeriod[] {
  if (!currentFiling) return [];
  let periods = applyVatFilingRecords([], startDate, changes);
  if (periods.length === 0) {
    const scheme = vatSchemeOfFiling(currentFiling);
    if (scheme) periods = [{ startsOn: startDate, endsOn: null, scheme }];
  }
  return periods;
}

/**
 * How a purchase invoice was booked in the ledger, read when drafting or checking a credit note against it: `no_vat`
 * when it carried no VAT at all (only `nl_exempt`, `nl_zero` or `none` with nothing on a VAT account).
 */
export type PurchaseBookingMode = 'gross' | 'standard' | 'reverse_charge_no_input' | 'no_vat' | 'unknown';

/** Purchase codes that carry no VAT to deduct and nothing for the return. */
const NO_VAT_CODES: ReadonlySet<VatCode | null> = new Set<VatCode | null>(['none', 'nl_exempt', 'nl_zero']);

/**
 * Classifies how a booked purchase entry was posted:
 * - `standard`: deducted input VAT on `vat_receivable`, or booked with a code that splits VAT;
 * - `reverse_charge_no_input`: booked reverse-charge VAT owed on `vat_reverse_charge` / `vat_payable` with no input VAT;
 * - `gross`: no VAT-account lines and a purchase base coded `none` (VAT folded into cost), also beside an `nl_exempt`
 *   or `nl_zero` part;
 * - `no_vat`: no VAT-account lines and purchase base coded only `nl_exempt` or `nl_zero`: no VAT was split off, so it
 *   isn't "split VAT".
 */
export function classifyPurchaseBooking<
  Line extends { vatCode: VatCode | null; debit: number; credit: number },
>(
  lines: readonly Line[],
  accountOf: (line: Line) => VatAccountFacts | null | undefined,
): 'gross' | 'standard' | 'reverse_charge_no_input' | 'no_vat' {
  let hasInputVat = false;
  let hasReverseChargeDue = false;
  let hasNonePurchaseBase = false;
  let hasNoVatPurchaseBase = false;
  let hasOtherCodedPurchaseBase = false;
  for (const line of lines) {
    const account = accountOf(line);
    if (!account || (line.debit === 0 && line.credit === 0)) continue;
    if (account.role === 'vat_receivable') {
      if (line.vatCode !== 'none') hasInputVat = true;
      continue;
    }
    if (account.role === 'vat_reverse_charge' || account.role === 'vat_payable') {
      if (isReverseCharge(line.vatCode)) hasReverseChargeDue = true;
      continue;
    }
    if (isPurchaseBaseAccount(account)) {
      if (line.vatCode === 'none') hasNonePurchaseBase = true;
      else if (NO_VAT_CODES.has(line.vatCode)) hasNoVatPurchaseBase = true;
      else if (line.vatCode !== null && line.vatCode !== 'review') hasOtherCodedPurchaseBase = true;
    }
  }
  if (hasInputVat) return 'standard';
  if (hasReverseChargeDue) return 'reverse_charge_no_input';
  if (hasOtherCodedPurchaseBase) return 'standard';
  // VAT folded into a `none` line beside a VAT-free part is still VAT booked as cost.
  if (hasNonePurchaseBase) return 'gross';
  if (hasNoVatPurchaseBase) return 'no_vat';
  return 'standard';
}

/**
 * Whether a purchase booking books reverse-charge VAT due (box 2a, 4a or 4b): a line on the VAT owed with a
 * reverse-charge code. A booking that deducted input VAT may still have booked it beside that VAT.
 */
export function booksReverseChargeDue<
  Line extends { vatCode: VatCode | null; debit: number; credit: number },
>(lines: readonly Line[], accountOf: (line: Line) => VatAccountFacts | null | undefined): boolean {
  return lines.some((line) => {
    const account = accountOf(line);
    return (
      !!account &&
      (line.debit !== 0 || line.credit !== 0) &&
      (account.role === 'vat_reverse_charge' || account.role === 'vat_payable') &&
      isReverseCharge(line.vatCode)
    );
  });
}

/** Whether a credit note of an invoice booked this way takes no input VAT back: the invoice deducted none. */
export function creditNoteTakesNoInputVat(mode: PurchaseBookingMode | null | undefined): boolean {
  return mode === 'gross' || mode === 'no_vat' || mode === 'reverse_charge_no_input';
}

/**
 * Whether a purchase draft's reverse charge books no input VAT: a credit note as the invoice it credits is booked now
 * (`creditedBooking`, when known), any other draft by the scheme of its own day.
 */
export function draftBooksNoInputVat(input: {
  creditedBooking?: PurchaseBookingMode | null | undefined;
  schemeOnDay: VatScheme | null | undefined;
}): boolean {
  if (input.creditedBooking && input.creditedBooking !== 'unknown')
    return creditNoteTakesNoInputVat(input.creditedBooking);
  return isNoVatScheme(input.schemeOnDay);
}

export type GrossPurchaseResolution =
  | { mode: 'gross' }
  | { mode: 'reverse_charge'; vatCode: VatCode }
  | { mode: 'review' };

/**
 * Dedicated VAT resolution for purchases drafted in a `kor` or `exempt` period (or credit notes of gross / no-input
 * reverse-charge invoices): folds the supplier's VAT into cost with code `none`, keeps reverse-charge groups so VAT
 * owed is booked without input VAT, and asks about a group without VAT that nothing places. As `resolveCode` does in a
 * standard period, a group without VAT is VAT-free only when the document says so with a Dutch VAT-free code, or the
 * supplier taught `none`, `nl_exempt` or `nl_zero`: an invoice from abroad that shows no VAT, or from a supplier
 * nothing places, may be reverse-charged, which always needs an incidental return.
 */
export function resolveGrossPurchaseCode(
  group: { vatCode: VatCode | null; rate: string | null; vat: number },
  options: {
    otherCountry: string | null;
    learnedVatCode: VatCode | null;
    purchaseMode: 'gross' | 'reverse_charge_no_input';
  },
): GrossPurchaseResolution {
  const posRate = positiveRate(group.rate);
  if (isReverseCharge(group.vatCode)) {
    // Reverse charge means the supplier charged no VAT: VAT on such an invoice is the owner's to decide.
    if (group.vat !== 0) return { mode: 'review' };
    return { mode: 'reverse_charge', vatCode: group.vatCode as VatCode };
  }
  const learned = options.learnedVatCode;
  // A group on review (reverse-charge words the reader couldn't place) takes only a reverse-charge code it was taught,
  // also when it names the Dutch rate the buyer charges itself (“btw 21% verlegd”), and only where the supplier is from
  // where that code fits (an EU code for a supplier elsewhere in the EU), as `resolveCode` reads it.
  const rateFits = !posRate || (group.vatCode === 'review' && dutchRateCode(group.rate) !== null);
  if (
    (group.vatCode === null || group.vatCode === 'review') &&
    isReverseCharge(learned) &&
    group.vat === 0 &&
    rateFits &&
    learnedReverseChargeFits(learned as VatCode, options.otherCountry, options.otherCountry === 'NL')
  ) {
    return { mode: 'reverse_charge', vatCode: learned as VatCode };
  }
  if (group.vatCode === 'review') return { mode: 'review' };
  if (options.purchaseMode === 'reverse_charge_no_input') {
    return { mode: 'review' };
  }
  if (group.vat === 0) {
    if (group.vatCode !== null)
      return NO_VAT_CODES.has(group.vatCode) ? { mode: 'gross' } : { mode: 'review' };
    // What the supplier taught fits only an invoice that names no rate above 0%, as `resolveCode` reads it.
    return learned !== null && NO_VAT_CODES.has(learned) && !posRate ? { mode: 'gross' } : { mode: 'review' };
  }
  // VAT on the invoice where its own code says there is none is the owner's to decide.
  if (group.vatCode !== null && NO_VAT_CODES.has(group.vatCode)) return { mode: 'review' };
  return { mode: 'gross' };
}

/**
 * Classifies a pending draft whose `entryDate` falls in a `kor` or `exempt` period into live `look` reasons and
 * non-blocking `readyNotes`.
 */
export function classifyNoReturnsVatDraft<
  Line extends { vatCode: VatCode | null; debit: number; credit: number; vatRate?: string | null },
>(input: {
  scheme: 'kor' | 'exempt';
  draftKind: ProposalKind;
  dossierKind: DossierKind | null;
  creditedBooking?: PurchaseBookingMode | null;
  lines: readonly Line[];
  accountOf: (line: Line) => VatAccountFacts | null | undefined;
  /** Non-null when this KOR/exempt period has an end date and the business is now back on `standard` returns. */
  periodEndedAt?: FinanceDate | null;
  currentScheme?: VatScheme | null;
}): { lookReasons: DraftLookReason[]; readyNotes: DraftReadyNote[] } {
  const { scheme, dossierKind, creditedBooking, lines, accountOf, periodEndedAt, currentScheme } = input;
  const lookReasons: DraftLookReason[] = [];
  const readyNotes: DraftReadyNote[] = [];

  // A purchase credit note in a KOR/exempt period is gross only when its credited invoice was booked gross; crediting
  // an invoice booked with VAT or an unknown/unbooked invoice lands in `look`. When neither the invoice nor the credit
  // note touches the return (an invoice booked gross or without any VAT), there is nothing to check.
  if (dossierKind === 'purchase_credit_note') {
    if (creditedBooking === 'gross' || creditedBooking === 'no_vat') {
      if (!draftTouchesVatReturn(lines, accountOf)) return { lookReasons, readyNotes };
    } else if (creditedBooking === 'standard') {
      lookReasons.push({ code: 'vat_credit_note_scheme', vatScheme: scheme, why: 'booked_with_vat' });
      return { lookReasons, readyNotes };
    } else if (creditedBooking === 'unknown' || creditedBooking === null || creditedBooking === undefined) {
      lookReasons.push({ code: 'vat_credit_note_scheme', vatScheme: scheme, why: 'unknown_invoice' });
      return { lookReasons, readyNotes };
    }
  }

  if (!draftTouchesVatReturn(lines, accountOf)) return { lookReasons, readyNotes };

  let hasInputVat = false;
  let hasSaleVat = false;
  let hasEuGoodsPurchase = false;
  let hasOtherReverseChargePurchase = false;
  let hasNonRcPurchaseVat = false;

  for (const line of lines) {
    const account = accountOf(line);
    if (!account || account.role === 'bank') continue;
    if (account.role === 'vat_receivable') {
      if (line.vatCode !== 'none') hasInputVat = true;
      continue;
    }
    if (account.role === 'vat_payable' || account.role === 'vat_reverse_charge') {
      if (line.vatCode === 'none') continue;
      if (isReverseCharge(line.vatCode)) {
        if (line.vatCode === 'eu_goods') hasEuGoodsPurchase = true;
        else hasOtherReverseChargePurchase = true;
      } else if (line.debit !== 0 || line.credit !== 0) {
        hasSaleVat = true;
      }
      continue;
    }
    if (account.type === 'revenue') {
      // Only VAT actually charged makes a sale one that shouldn't have been: a sale without VAT (no code yet, 0%, an
      // EU or export code) is checked as any other draft that touches the return.
      if (vatTreatment(line.vatCode, 'sale').vatDue !== null && positiveRate(line.vatRate)) hasSaleVat = true;
      continue;
    }
    if (
      line.vatCode !== null &&
      line.vatCode !== 'none' &&
      line.vatCode !== 'nl_exempt' &&
      line.vatCode !== 'nl_zero'
    ) {
      if (isReverseCharge(line.vatCode)) {
        if (line.vatCode === 'eu_goods') hasEuGoodsPurchase = true;
        else hasOtherReverseChargePurchase = true;
      } else {
        hasNonRcPurchaseVat = true;
      }
    }
  }

  // A left-over VAT draft from an ended KOR/exempt period after switching back to standard returns carries
  // `vat_before_returns` when it claims input VAT or splits non-RC VAT (while sales with VAT and EU goods keep their
  // specific reasons).
  const switchedBack = periodEndedAt !== null && periodEndedAt !== undefined && currentScheme === 'standard';
  if (hasSaleVat) {
    lookReasons.push({ code: 'vat_sale_in_no_returns', vatScheme: scheme });
    return { lookReasons, readyNotes };
  }
  if (hasInputVat || hasNonRcPurchaseVat) {
    if (switchedBack) {
      lookReasons.push({ code: 'vat_before_returns', effectiveFrom: shiftFinanceDay(periodEndedAt, 1) });
    } else {
      lookReasons.push({ code: 'vat_no_returns', vatFiling: scheme });
    }
    return { lookReasons, readyNotes };
  }
  if (hasEuGoodsPurchase) {
    lookReasons.push({ code: 'vat_eu_goods_threshold', vatScheme: scheme });
    return { lookReasons, readyNotes };
  }
  if (hasOtherReverseChargePurchase) {
    readyNotes.push({ code: 'incidental_vat_return', vatScheme: scheme, kind: 'reverse_charge' });
    return { lookReasons, readyNotes };
  }
  if (switchedBack) {
    lookReasons.push({ code: 'vat_before_returns', effectiveFrom: shiftFinanceDay(periodEndedAt, 1) });
  } else {
    lookReasons.push({ code: 'vat_no_returns', vatFiling: scheme });
  }
  return { lookReasons, readyNotes };
}

/** The VAT a document shows: its total VAT, else the sum of its groups (0 when it shows none). */
export function documentVatTotal(
  fields: { totalVat: number | null; vat: readonly { vat: number }[] } | null | undefined,
): number {
  if (!fields) return 0;
  if (fields.totalVat !== null && fields.totalVat !== 0) return fields.totalVat;
  return fields.vat.reduce((sum, g) => sum + g.vat, 0);
}

/**
 * Whether a purchase draft books the VAT its document shows as cost (gross, `none`), as drafts in a KOR or exempt
 * period do. On a standard day such a draft may lose deductible input VAT; whether it waits for a look depends on when
 * it was made (`vat-schemes.ts`), as foreign VAT or VAT on food and drink is cost on any day. A credit note of an
 * invoice booked gross follows that invoice, so it is gross on any day.
 */
export function isGrossDraftOfTaxedPurchase<
  Line extends { vatCode: VatCode | null; debit: number; credit: number },
>(input: {
  dossierKind: DossierKind | null;
  creditedBooking?: PurchaseBookingMode | null;
  documentVat: number;
  lines: readonly Line[];
  accountOf: (line: Line) => VatAccountFacts | null | undefined;
}): boolean {
  const { dossierKind, creditedBooking, documentVat, lines, accountOf } = input;
  if (
    dossierKind !== 'purchase_invoice' &&
    dossierKind !== 'receipt' &&
    dossierKind !== 'purchase_credit_note'
  )
    return false;
  if (dossierKind === 'purchase_credit_note' && creditedBooking === 'gross') return false;
  if (documentVat === 0 || draftTouchesVatReturn(lines, accountOf)) return false;
  return lines.some((line) => {
    const account = accountOf(line);
    return (
      !!account &&
      isPurchaseBaseAccount(account) &&
      line.vatCode === 'none' &&
      (line.debit !== 0 || line.credit !== 0)
    );
  });
}

/**
 * How a purchase credit note's VAT differs from how the invoice it credits is booked now, whatever the day's scheme:
 * `booked_without_vat` when the invoice deducted no input VAT (booked gross, without VAT, or under reverse charge
 * without input VAT) but the credit note takes input VAT back; `booked_with_vat` when the invoice deducted input VAT
 * but the credit note puts the VAT its document shows in the cost, or books reverse charge without input VAT; `vat_due`
 * when the credit note reduces reverse-charge VAT due the invoice never booked, or leaves out the VAT due the invoice did
 * book: an invoice that deducted no input VAT by its mode, one that deducted input VAT by `creditedReverseChargeDue`
 * (whether it booked VAT due beside it). Null when the two agree, when a line's VAT still waits for the owner, or when
 * the invoice isn't known (`unknown`).
 */
export function creditNoteBookingMisfit<
  Line extends { vatCode: VatCode | null; debit: number; credit: number },
>(input: {
  creditedBooking: PurchaseBookingMode | null | undefined;
  /** Whether the credited invoice booked reverse-charge VAT due; unknown leaves an invoice with input VAT unchecked. */
  creditedReverseChargeDue?: boolean | undefined;
  documentVat: number;
  lines: readonly Line[];
  accountOf: (line: Line) => VatAccountFacts | null | undefined;
}): 'booked_with_vat' | 'booked_without_vat' | 'vat_due' | null {
  const { creditedBooking, creditedReverseChargeDue, documentVat, lines, accountOf } = input;
  if (!creditedBooking || creditedBooking === 'unknown') return null;
  let takesInputVat = false;
  for (const line of lines) {
    const account = accountOf(line);
    if (!account || (line.debit === 0 && line.credit === 0)) continue;
    if (account.role === 'vat_receivable' && line.vatCode !== 'none') takesInputVat = true;
  }
  const reverseChargeDue = booksReverseChargeDue(lines, accountOf);
  if (creditedBooking !== 'standard') {
    if (takesInputVat) return 'booked_without_vat';
    // VAT due follows the invoice too: an invoice under reverse charge booked it, one gross or without VAT didn't. A
    // line still on review is the owner's to decide first.
    if (lines.some((l) => l.vatCode === 'review')) return null;
    const invoiceDue = creditedBooking === 'reverse_charge_no_input';
    return invoiceDue !== reverseChargeDue ? 'vat_due' : null;
  }
  if (takesInputVat) {
    // Both deduct input VAT: an invoice under reverse charge booked VAT due beside it, which its credit note takes back
    // too, and one with the supplier's VAT booked none.
    if (creditedReverseChargeDue === undefined || lines.some((l) => l.vatCode === 'review')) return null;
    return creditedReverseChargeDue !== reverseChargeDue ? 'vat_due' : null;
  }
  const gross = isGrossDraftOfTaxedPurchase({
    dossierKind: 'purchase_invoice',
    documentVat,
    lines,
    accountOf,
  });
  return gross || reverseChargeDue ? 'booked_with_vat' : null;
}
