/**
 * The national KOR (€20,000) basis shared by the thresholds report and the live `look` of sales drafts: which revenue
 * counts, one running total in date order over booked sales and pending drafts, the sale that crosses, and the draft
 * reasons it gives. The report and the live check use the same code, so they name the same crossing sale. Pure.
 *
 * Belastingdienst pages (read 2026-12-04):
 * - KOR voorwaarden (https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/kor-voorwaarden): turnover is
 *   everything taxed in the Netherlands at 21%, 9% or 0% (exports and EU supplies too), domestic reverse charge, and
 *   exempt supplies of property (rent), payment means and securities, and financial and insurance services. Left out:
 *   private use, selling business assets, reverse charge received, supplies taxed in another country.
 * - Afmelden KOR (https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/afmelden-kor): the sale that takes
 *   turnover past €20,000 carries VAT; KOR ends from that sale, and the business can't use it again for the rest of
 *   the year and the next calendar year.
 */
import type {
  FinanceDate,
  KorEndedNoVatReason,
  KorThresholdCrossedReason,
  ThresholdBooking,
  ThresholdBookings,
  VatCode,
  VatScheme,
  VatSchemePeriod,
} from '../domain/finance.js';
import { addMinor, sumMinor } from './money.js';
import { addDays } from './periods.js';
import { type VatAccountFacts, vatTreatment } from './vat-nl.js';
import { NL_KOR_TURNOVER_LIMIT_CENTS } from './vat-scheme.js';

/** Revenue VAT codes that always count towards Dutch KOR turnover (excl. VAT). */
export const NL_KOR_COUNTED_CODES: ReadonlySet<VatCode> = new Set([
  'nl_high',
  'nl_low',
  'nl_other',
  'nl_zero',
  'nl_reverse_charge',
  'eu_goods',
  'non_eu_goods',
]);

/** Revenue VAT codes that carry Dutch VAT due (a sale actually taxed with Dutch VAT). */
export const DUTCH_TAXED_SALE_CODES: ReadonlySet<VatCode> = new Set(['nl_high', 'nl_low', 'nl_other']);

/**
 * How one revenue line counts for KOR:
 * - `counted`: taxed in the Netherlands (21%, 9%, 0%, domestic reverse charge, EU goods, export), or no VAT on a KOR day;
 * - `exempt`: exempt, counted (rent and financial services count; other exempt sales such as care don't: to check);
 * - `needs_vat`: no VAT on or after the day KOR ended, counted (it needs VAT);
 * - `abroad`: taxed in another country or outside the EU, or private use, left out;
 * - `none_standard`: no VAT on a day outside KOR (interest, a grant), left out;
 * - `review`: no VAT code yet, left out and listed.
 * Selling a business asset is booked on its asset account, never a revenue line, so it stays out by itself.
 */
export type KorLineTreatment = 'counted' | 'exempt' | 'needs_vat' | 'abroad' | 'none_standard' | 'review';

export function korLineTreatment(input: {
  vatCode: VatCode | null;
  day: FinanceDate;
  schemeOnDay: VatScheme | null;
  /** The first day without KOR when KOR ended before `day` (`korEndedBefore`). */
  korEndedOn: FinanceDate | null;
  /** A qualifying EU distance sale whose VAT is due in the customer's country. */
  placedAbroad: boolean;
}): KorLineTreatment {
  const code = input.vatCode;
  if (code === null || code === 'review') return 'review';
  if (code === 'nl_private_use' || code === 'eu_services' || code === 'non_eu_services') return 'abroad';
  if (input.placedAbroad) return 'abroad';
  if (code === 'nl_exempt') return 'exempt';
  if (NL_KOR_COUNTED_CODES.has(code)) return 'counted';
  if (input.schemeOnDay === 'kor') return 'counted';
  if (input.korEndedOn !== null && input.day >= input.korEndedOn) return 'needs_vat';
  return 'none_standard';
}

export function korCounts(treatment: KorLineTreatment): boolean {
  return treatment === 'counted' || treatment === 'exempt' || treatment === 'needs_vat';
}

/**
 * The first day without KOR when a KOR period ended before `day`, in `day`'s year or the year before (the years in
 * which a business that left KOR can't use it again), and `day` itself isn't under KOR.
 */
export function korEndedBefore(
  schemes: readonly VatSchemePeriod[],
  day: FinanceDate,
  schemeOnDay: VatScheme | null,
): FinanceDate | null {
  if (schemeOnDay === 'kor') return null;
  let latest: FinanceDate | null = null;
  for (const p of schemes) {
    if (p.scheme !== 'kor' || p.endsOn === null || p.endsOn >= day) continue;
    if (latest === null || p.endsOn > latest) latest = p.endsOn;
  }
  if (latest === null) return null;
  const endedOn = addDays(latest, 1);
  return Number(endedOn.slice(0, 4)) >= Number(day.slice(0, 4)) - 1 ? endedOn : null;
}

/** One sale on a threshold's running total: a booked entry or a pending draft. */
export interface ThresholdTimelineItem {
  /** Entry id for a booked sale, proposal id for a draft. */
  id: string;
  posted: boolean;
  entryNumber: number | null;
  entryDate: FinanceDate;
  /** Order of pending drafts on the same day (their creation order). */
  seq: number;
  /** Counted amount, signed (a credit note lowers the total). */
  amount: number;
  taxed: boolean;
}

/** Date order; on one day booked entries first by number, then drafts in the order they were made. */
export function compareTimeline(a: ThresholdTimelineItem, b: ThresholdTimelineItem): number {
  return (
    a.entryDate.localeCompare(b.entryDate) ||
    (a.posted === b.posted ? 0 : a.posted ? -1 : 1) ||
    (a.posted ? (a.entryNumber ?? 0) - (b.entryNumber ?? 0) : a.seq - b.seq)
  );
}

/**
 * The sale that takes the running total over `limit`: the first, in date order, with the total before it at or
 * under the limit and after it over. None when the year as a whole stays at or under the limit (a credit note that
 * brings it back counts the same way as in the year's counter).
 */
export function findThresholdCrossing<T extends ThresholdTimelineItem>(
  items: readonly T[],
  limit: number,
): { item: T; before: number } | null {
  const ordered = [...items].sort(compareTimeline);
  if (sumMinor(ordered.map((i) => i.amount)) <= limit) return null;
  let running = 0;
  for (const item of ordered) {
    const next = addMinor(running, item.amount);
    if (running <= limit && next > limit && item.amount > 0) return { item, before: running };
    running = next;
  }
  return null;
}

/** The booked entries of a year's counted lines as timeline items; a reversal and what it reverses cancel out. */
export function timelineFromLines(
  lines: readonly {
    entryId: string;
    entryNumber: number;
    entryDate: FinanceDate;
    reversesEntryId: string | null;
    amount: number;
    taxed: boolean;
  }[],
): ThresholdTimelineItem[] {
  const present = new Set(lines.map((l) => l.entryId));
  const cancelled = new Set<string>();
  for (const l of lines) {
    if (l.reversesEntryId && present.has(l.reversesEntryId)) {
      cancelled.add(l.entryId);
      cancelled.add(l.reversesEntryId);
    }
  }
  const byEntry = new Map<string, ThresholdTimelineItem>();
  for (const l of lines) {
    if (cancelled.has(l.entryId)) continue;
    const prev = byEntry.get(l.entryId);
    if (prev) {
      prev.amount = addMinor(prev.amount, l.amount);
      prev.taxed = prev.taxed || l.taxed;
    } else {
      byEntry.set(l.entryId, {
        id: l.entryId,
        posted: true,
        entryNumber: l.entryNumber,
        entryDate: l.entryDate,
        seq: 0,
        amount: l.amount,
        taxed: l.taxed,
      });
    }
  }
  return [...byEntry.values()];
}

/** Bookings for a panel to list: per entry, by date, with the first 20 spelled out. */
export function thresholdBookings(
  lines: readonly { entryId: string; entryNumber: number; entryDate: FinanceDate; amount: number }[],
): ThresholdBookings {
  const byEntry = new Map<string, ThresholdBooking>();
  for (const l of lines) {
    const prev = byEntry.get(l.entryId);
    if (prev) prev.amount = addMinor(prev.amount, l.amount);
    else
      byEntry.set(l.entryId, {
        entryId: l.entryId,
        entryNumber: l.entryNumber,
        entryDate: l.entryDate,
        amount: l.amount,
      });
  }
  const entries = [...byEntry.values()].sort(
    (a, b) => a.entryDate.localeCompare(b.entryDate) || a.entryNumber - b.entryNumber,
  );
  return {
    count: entries.length,
    amount: sumMinor(entries.map((e) => e.amount)),
    entries: entries.slice(0, 20),
  };
}

/**
 * A draft's counted KOR amount on its day, whether it charges Dutch VAT, and its revenue without VAT (for a sale
 * after KOR ended).
 */
export function korDraftSaleStats<Line extends { vatCode: VatCode | null; debit: number; credit: number }>(
  lines: readonly Line[],
  accountOf: (line: Line) => VatAccountFacts | null | undefined,
  day: { day: FinanceDate; schemeOnDay: VatScheme | null; korEndedOn: FinanceDate | null },
): { saleAmount: number; taxed: boolean; noVatRevenue: number } {
  const amounts: number[] = [];
  const noVat: number[] = [];
  let taxed = false;
  for (const line of lines) {
    const account = accountOf(line);
    if (!account || account.role === 'bank') continue;
    if (account.role === 'vat_payable') {
      if (line.vatCode !== 'none' && (line.credit !== 0 || line.debit !== 0)) taxed = true;
      continue;
    }
    if (account.type !== 'revenue') continue;
    const code = line.vatCode;
    const amount = line.credit - line.debit;
    const treatment = korLineTreatment({
      vatCode: code,
      day: day.day,
      schemeOnDay: day.schemeOnDay,
      korEndedOn: day.korEndedOn,
      placedAbroad: false,
    });
    if (korCounts(treatment)) amounts.push(amount);
    if (code === 'none') noVat.push(amount);
    if (code !== null && code !== 'nl_private_use' && vatTreatment(code, 'sale').vatDue !== null)
      taxed = true;
  }
  return { saleAmount: sumMinor(amounts), taxed, noVatRevenue: sumMinor(noVat) };
}

/** A pending sales draft on the KOR running total. */
export interface KorDraftCandidate extends ThresholdTimelineItem {
  posted: false;
  /** Whether the draft's day is under KOR. */
  onKorDay: boolean;
}

/**
 * The `kor_threshold_crossed` reason of each KOR-day sales draft, from one running total over the year's booked sales
 * and pending drafts: the crossing draft (`this`), a draft after a crossing (`after`, pointing to the crossing's day),
 * or an earlier-dated draft that makes a later booked sale the crossing (`later`, naming that sale).
 */
export function classifyKorDrafts(input: {
  posted: readonly ThresholdTimelineItem[];
  drafts: readonly KorDraftCandidate[];
}): Map<string, KorThresholdCrossedReason> {
  const out = new Map<string, KorThresholdCrossedReason>();
  const limit = NL_KOR_TURNOVER_LIMIT_CENTS;
  const all: ThresholdTimelineItem[] = [...input.posted, ...input.drafts];
  const crossing = findThresholdCrossing(all, limit);
  if (!crossing) return out;
  const bookedCrossing = findThresholdCrossing(input.posted, limit);

  const before = new Map<string, number>();
  let running = 0;
  for (const item of [...all].sort(compareTimeline)) {
    before.set(item.id, running);
    running = addMinor(running, item.amount);
  }

  const c = crossing.item;
  for (const d of input.drafts) {
    if (!d.onKorDay || d.amount <= 0) continue;
    let kind: KorThresholdCrossedReason['crossing'] | null = null;
    if (c.id === d.id) kind = 'this';
    else if (compareTimeline(c, d) < 0) kind = 'after';
    else if (c.posted && bookedCrossing?.item.id !== c.id) kind = 'later';
    if (!kind) continue;
    out.set(d.id, {
      code: 'kor_threshold_crossed',
      turnoverBefore: before.get(d.id) ?? 0,
      saleAmount: d.amount,
      limit,
      effectiveFrom: c.entryDate,
      taxed: d.taxed,
      crossing: kind,
      ...(kind !== 'this' && c.posted && c.entryNumber !== null
        ? { crossingEntryNumber: c.entryNumber }
        : {}),
    });
  }
  return out;
}

/**
 * A sales draft with revenue without VAT on a day after KOR ended (`korEndedBefore`): it needs VAT, so *Book* and
 * *Book all* hold it until the owner adds the VAT.
 */
export function classifyKorEndedNoVat(input: {
  isSale: boolean;
  korEndedOn: FinanceDate | null;
  noVatRevenue: number;
  taxed: boolean;
}): KorEndedNoVatReason | null {
  if (!input.isSale || input.korEndedOn === null || input.taxed || input.noVatRevenue <= 0) return null;
  return { code: 'kor_ended_no_vat', endedOn: input.korEndedOn };
}

/** Whether a KOR reason holds a draft back from *Book* too (not only *Book all*): a sale from the crossing on without VAT. */
export function korReasonBlocksBook(reason: { code: string; taxed?: boolean; crossing?: string }): boolean {
  if (reason.code === 'kor_ended_no_vat') return true;
  return (
    reason.code === 'kor_threshold_crossed' &&
    reason.taxed === false &&
    (reason.crossing === 'this' || reason.crossing === 'after')
  );
}
