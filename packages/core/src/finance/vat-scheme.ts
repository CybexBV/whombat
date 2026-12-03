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
  isPurchaseBaseAccount,
  isReverseCharge,
  type VatAccountFacts,
} from './vat-nl.js';

/** Dutch national KOR calendar-year turnover threshold in euro cents (€20,000). */
export const NL_KOR_TURNOVER_LIMIT_CENTS = 2_000_000;

/** Dutch EU intra-community goods acquisition threshold for KOR/exempt businesses in euro cents (€10,000). */
export const NL_EU_GOODS_ACQUISITION_THRESHOLD_CENTS = 1_000_000;

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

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

export type VatSchemesValidationError = 'invalid_date' | 'end_before_start' | 'overlap';

/**
 * Validates and orders a business's dated VAT scheme periods: every date must be a real calendar date, every non-null
 * `endsOn` must be on or after `startsOn`, and no two periods may overlap.
 */
export function validateVatSchemes(
  schemes: readonly VatSchemePeriod[],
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

/** Collects the distinct VAT schemes that apply on at least one day in `[from, to]`. */
function schemesInRange(
  schemes: readonly VatSchemePeriod[] | null | undefined,
  from: FinanceDate,
  to: FinanceDate,
  fallbackFiling?: VatFiling | null,
): Set<VatScheme> {
  const found = new Set<VatScheme>();
  if (to < from) return found;
  if (!schemes || schemes.length === 0) {
    const fallback = vatSchemeOfFiling(fallbackFiling);
    if (fallback) found.add(fallback);
    return found;
  }
  const sorted = [...schemes].sort((a, b) => a.startsOn.localeCompare(b.startsOn));
  let cursor = from;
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
 * Which VAT scheme covers the multi-day range `[from, to]`: a single scheme when every day shares it, `mixed` when the
 * range crosses a scheme transition, or `null` when VAT filing is not confirmed yet.
 */
export function vatSchemeForRange(
  schemes: readonly VatSchemePeriod[] | null | undefined,
  from: FinanceDate,
  to: FinanceDate,
  fallbackFiling?: VatFiling | null,
): VatPeriodScheme | null {
  const found = schemesInRange(schemes, from, to, fallbackFiling);
  if (found.size === 0) return null;
  if (found.size === 1) return [...found][0] as VatScheme;
  return 'mixed';
}

/** Whether at least one day in `[from, to]` is covered by `target` (e.g. `'kor'` or `'exempt'`). */
export function rangeIncludesScheme(
  schemes: readonly VatSchemePeriod[] | null | undefined,
  from: FinanceDate,
  to: FinanceDate,
  target: VatScheme,
  fallbackFiling?: VatFiling | null,
): boolean {
  return schemesInRange(schemes, from, to, fallbackFiling).has(target);
}

/** Whether at least one day in `[from, to]` is under KOR. */
export function rangeIncludesKor(
  schemes: readonly VatSchemePeriod[] | null | undefined,
  from: FinanceDate,
  to: FinanceDate,
  fallbackFiling?: VatFiling | null,
): boolean {
  return rangeIncludesScheme(schemes, from, to, 'kor', fallbackFiling);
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
  let periods: VatSchemePeriod[] = [];
  for (const ch of changes) {
    const nextScheme = vatSchemeOfFiling(ch.newFiling);
    if (!nextScheme) continue;
    if (periods.length === 0 && ch.oldFiling) {
      const oldScheme = vatSchemeOfFiling(ch.oldFiling);
      if (oldScheme) periods = [{ startsOn: startDate, endsOn: null, scheme: oldScheme }];
    }
    const effective = ch.effectiveFrom < startDate ? startDate : ch.effectiveFrom;
    periods = applyVatSchemeChange(periods, {
      startDate,
      nextScheme,
      effectiveFrom: effective,
      previousFiling: ch.oldFiling,
    });
  }
  if (periods.length === 0 && currentFiling) {
    const scheme = vatSchemeOfFiling(currentFiling);
    if (scheme) periods = [{ startsOn: startDate, endsOn: null, scheme }];
  }
  return periods;
}

/** How a purchase invoice was booked in the ledger, read when drafting or checking a credit note against it. */
export type PurchaseBookingMode = 'gross' | 'standard' | 'reverse_charge_no_input' | 'unknown';

/**
 * Classifies how a booked purchase entry was posted:
 * - `standard`: deducted input VAT on `vat_receivable` or booked with a standard/exempt/zero purchase VAT code;
 * - `reverse_charge_no_input`: booked reverse-charge VAT owed on `vat_reverse_charge` / `vat_payable` with no input VAT;
 * - `gross`: no VAT-account lines and purchase base coded `none` (VAT folded into cost).
 */
export function classifyPurchaseBooking<
  Line extends { vatCode: VatCode | null; debit: number; credit: number },
>(
  lines: readonly Line[],
  accountOf: (line: Line) => VatAccountFacts | null | undefined,
): 'gross' | 'standard' | 'reverse_charge_no_input' {
  let hasInputVat = false;
  let hasReverseChargeDue = false;
  let hasNonePurchaseBase = false;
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
      else if (line.vatCode !== null && line.vatCode !== 'review') hasOtherCodedPurchaseBase = true;
    }
  }
  if (hasInputVat) return 'standard';
  if (hasReverseChargeDue) return 'reverse_charge_no_input';
  if (hasNonePurchaseBase && !hasOtherCodedPurchaseBase) return 'gross';
  return 'standard';
}

export type GrossPurchaseResolution =
  | { mode: 'gross' }
  | { mode: 'reverse_charge'; vatCode: VatCode }
  | { mode: 'review' };

/**
 * Dedicated VAT resolution for purchases drafted in a `kor` or `exempt` period (or credit notes of gross / no-input
 * reverse-charge invoices): folds ordinary supplier VAT into cost with code `none`, preserves reverse-charge groups so
 * VAT owed is booked without input VAT, and leaves 0%-VAT foreign B2B invoices without a learned non-RC code for review
 * so an incidental return isn't silently missed.
 */
export function resolveGrossPurchaseCode(
  group: { vatCode: VatCode | null; rate: string | null; vat: number },
  options: {
    kind: DossierKind;
    otherCountry: string | null;
    learnedVatCode: VatCode | null;
    purchaseMode: 'gross' | 'reverse_charge_no_input';
    hasExplicitZeroVat: boolean;
  },
): GrossPurchaseResolution {
  if (group.vatCode === 'review') return { mode: 'review' };
  const posRate = !!group.rate && /^\d{1,2}(\.\d{1,2})?$/.test(group.rate) && Number(group.rate) > 0;
  if (isReverseCharge(group.vatCode)) {
    if (group.vat !== 0) return { mode: 'review' };
    return { mode: 'reverse_charge', vatCode: group.vatCode as VatCode };
  }
  const learned = options.learnedVatCode;
  if (
    group.vatCode === null &&
    isReverseCharge(learned) &&
    group.vat === 0 &&
    !posRate &&
    (learned !== 'nl_reverse_charge' || options.otherCountry === 'NL')
  ) {
    return { mode: 'reverse_charge', vatCode: learned as VatCode };
  }
  if (options.purchaseMode === 'reverse_charge_no_input') {
    return { mode: 'review' };
  }
  if (
    group.vatCode === null &&
    options.kind === 'purchase_invoice' &&
    options.otherCountry !== null &&
    options.otherCountry !== 'NL' &&
    group.vat === 0 &&
    !posRate &&
    options.hasExplicitZeroVat &&
    learned !== 'nl_exempt' &&
    learned !== 'nl_zero' &&
    learned !== 'none'
  ) {
    return { mode: 'review' };
  }
  return { mode: 'gross' };
}

/**
 * Classifies a pending draft whose `entryDate` falls in a `kor` or `exempt` period into live `look` reasons and
 * non-blocking `readyNotes`.
 */
export function classifyNoReturnsVatDraft<
  Line extends { vatCode: VatCode | null; debit: number; credit: number },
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
  // an invoice booked with VAT or an unknown/unbooked invoice lands in `look`.
  if (dossierKind === 'purchase_credit_note') {
    if (creditedBooking === 'gross') {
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
      } else {
        hasSaleVat = true;
      }
      continue;
    }
    if (account.type === 'revenue') {
      if (line.vatCode !== 'none' && line.vatCode !== 'nl_exempt') hasSaleVat = true;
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
