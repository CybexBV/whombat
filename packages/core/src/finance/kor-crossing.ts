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
import { type RevenueAccountKind, UNTOLD_SALES_ACCOUNT } from './revenue-accounts.js';
import type { VatAccountFacts } from './vat-nl.js';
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

/**
 * How one revenue line counts for KOR:
 * - `counted`: taxed in the Netherlands (21%, 9%, 0%, domestic reverse charge, EU goods, export), or no VAT (`none` or
 *   no code at all) on a KOR day;
 * - `exempt`: exempt of a kind the KOR counts (rent of property, financial and insurance services), counted;
 * - `exempt_check`: exempt of a kind the books can't tell (care and lessons don't count), listed to check, not counted;
 * - `needs_vat`: no VAT on a standard VAT day after KOR ended, counted (it needs VAT);
 * - `abroad`: taxed in another country or outside the EU, or private use, left out;
 * - `not_sale`: no VAT or exempt on an account that doesn't hold sales (interest, a grant), left out;
 * - `sale_check`: no VAT or exempt on an account that may not hold sales and doesn't say (the template's other income
 *   without the owner's choice), listed to check, neither counted nor held;
 * - `none_standard`: no VAT on a day outside KOR, left out;
 * - `review`: marked to review, or no VAT code on a day outside KOR, left out and listed.
 * Selling a business asset is booked on its asset account, never a revenue line, so it stays out by itself.
 */
export type KorLineTreatment =
  | 'counted'
  | 'exempt'
  | 'exempt_check'
  | 'needs_vat'
  | 'abroad'
  | 'not_sale'
  | 'sale_check'
  | 'none_standard'
  | 'review';

export function korLineTreatment(input: {
  vatCode: VatCode | null;
  day: FinanceDate;
  schemeOnDay: VatScheme | null;
  /** The first day without KOR when KOR ended before `day` (`korEndedBefore`). */
  korEndedOn: FinanceDate | null;
  /** A qualifying EU distance sale whose VAT is due in the customer's country. */
  placedAbroad: boolean;
  /** What its account tells (`revenueAccountKind`); a sales account that tells nothing more when absent. */
  account?: RevenueAccountKind | undefined;
}): KorLineTreatment {
  const code = input.vatCode;
  const account = input.account ?? UNTOLD_SALES_ACCOUNT;
  if (code === 'review') return 'review';
  const noVat = code === null || code === 'none' || code === 'nl_exempt';
  if (!account.sales && noVat) return 'not_sale';
  if (account.unclear && noVat) return 'sale_check';
  if (code === 'nl_private_use' || code === 'eu_services' || code === 'non_eu_services') return 'abroad';
  if (input.placedAbroad) return 'abroad';
  if (code === 'nl_exempt') return account.exemptCounts ? 'exempt' : 'exempt_check';
  if (code !== null && NL_KOR_COUNTED_CODES.has(code)) return 'counted';
  // No VAT, or no code at all: a sale under KOR, or one that needs VAT after KOR ended.
  if (input.schemeOnDay === 'kor') return 'counted';
  if (input.korEndedOn !== null && input.day >= input.korEndedOn) return 'needs_vat';
  return code === null ? 'review' : 'none_standard';
}

export function korCounts(treatment: KorLineTreatment): boolean {
  return treatment === 'counted' || treatment === 'exempt' || treatment === 'needs_vat';
}

/**
 * Whether a sales line has its VAT treatment under the normal rules: VAT, 0%, reverse charge, EU goods, export, an
 * exemption, or taxed abroad. A line without VAT (`none`), without a code or still to review doesn't, so a sale with
 * one of those from the KOR crossing on is held, whatever its other lines carry.
 */
export function korLineHasTreatment(code: VatCode | null): boolean {
  return code !== null && code !== 'none' && code !== 'review';
}

/**
 * The first day without KOR when KOR ended on or before `day`, in `day`'s year or the year before (the years in which a
 * business that left KOR can't use it again), and `day` is a standard VAT day: a KOR period that ended before it, or
 * the day End KOR was confirmed from (`endedByCrossing`), kept even when the crossing was on KOR's first day and no KOR
 * day is left. On a KOR, exempt or unconfirmed day a sale without VAT is no sale that needs VAT.
 */
export function korEndedBefore(
  schemes: readonly VatSchemePeriod[],
  day: FinanceDate,
  schemeOnDay: VatScheme | null,
  endedByCrossing: FinanceDate | null = null,
): FinanceDate | null {
  if (schemeOnDay !== 'standard') return null;
  let endedOn: FinanceDate | null =
    endedByCrossing !== null && endedByCrossing <= day ? endedByCrossing : null;
  for (const p of schemes) {
    if (p.scheme !== 'kor' || p.endsOn === null || p.endsOn >= day) continue;
    const next = addDays(p.endsOn, 1);
    if (endedOn === null || next > endedOn) endedOn = next;
  }
  if (endedOn === null) return null;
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
  if (sumMinor(items.map((i) => i.amount)) <= limit) return null;
  return firstThresholdCrossing(items, limit);
}

/**
 * The first sale, in date order, that takes the running total over `limit`, kept when a later credit brings the year
 * back under it: where a sale is taxed is settled when it is made.
 */
export function firstThresholdCrossing<T extends ThresholdTimelineItem>(
  items: readonly T[],
  limit: number,
): { item: T; before: number } | null {
  const ordered = [...items].sort(compareTimeline);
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
      prev.taxed = prev.taxed && l.taxed;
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

/**
 * Bookings for a panel to list: per entry, by date, with the first 20 spelled out, and the accounts whose choice in
 * Settings → Accounts would settle them (`nameAccount`).
 */
export function thresholdBookings<
  L extends {
    entryId: string;
    entryNumber: number;
    entryDate: FinanceDate;
    amount: number;
    account?: RevenueAccountKind | undefined;
  },
>(lines: readonly L[], nameAccount: (line: L) => boolean = () => false): ThresholdBookings {
  const accounts = new Map<string, { code: string; name: string }>();
  for (const l of lines) {
    const label = l.account?.label;
    if (label && nameAccount(l)) accounts.set(label.code, { code: label.code, name: label.name });
  }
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
    ...(accounts.size > 0
      ? { accounts: [...accounts.values()].sort((a, b) => a.code.localeCompare(b.code)).slice(0, 20) }
      : {}),
  };
}

/**
 * A draft's counted KOR amount on its day, whether every sales line has its VAT treatment under the normal rules
 * (`korLineHasTreatment`), and its sales revenue without one (held from the crossing on and after KOR ended). Lines on
 * accounts that don't hold sales (interest, a grant), and sales the €10,000 places in the customer's country (taxed
 * there), are neither counted nor held.
 */
export function korDraftSaleStats<Line extends { vatCode: VatCode | null; debit: number; credit: number }>(
  lines: readonly Line[],
  accountOf: (line: Line) => (VatAccountFacts & { kind?: RevenueAccountKind | undefined }) | null | undefined,
  day: { day: FinanceDate; schemeOnDay: VatScheme | null; korEndedOn: FinanceDate | null },
  placedAbroad: (line: Line) => boolean = () => false,
): { saleAmount: number; taxed: boolean; noVatRevenue: number } {
  const amounts: number[] = [];
  const noVat: number[] = [];
  for (const line of lines) {
    const account = accountOf(line);
    if (!account || account.role === 'bank' || account.type !== 'revenue') continue;
    const code = line.vatCode;
    const amount = line.credit - line.debit;
    const treatment = korLineTreatment({
      vatCode: code,
      day: day.day,
      schemeOnDay: day.schemeOnDay,
      korEndedOn: day.korEndedOn,
      placedAbroad: placedAbroad(line),
      account: account.kind,
    });
    if (treatment === 'not_sale' || treatment === 'sale_check' || treatment === 'abroad') continue;
    if (korCounts(treatment)) amounts.push(amount);
    if (!korLineHasTreatment(code) && amount !== 0) noVat.push(amount);
  }
  const noVatRevenue = sumMinor(noVat);
  return { saleAmount: sumMinor(amounts), taxed: noVat.length === 0, noVatRevenue };
}

/** The VAT accounts a settlement moves VAT off. */
const SETTLED_VAT_ROLES: ReadonlySet<string> = new Set([
  'vat_payable',
  'vat_receivable',
  'vat_reverse_charge',
]);

/**
 * Whether a booking settles VAT, as the VAT return counts one: it moves VAT off the VAT accounts with lines coded
 * `none` and touches no bank account. Such a booking is no sale, whatever account its rounding is on, so it never
 * counts towards €20,000 and is never held for VAT.
 */
export function settlesVat<Line extends { vatCode: VatCode | null }>(
  lines: readonly Line[],
  accountOf: (line: Line) => { role: string | null } | null | undefined,
): boolean {
  let movesVat = false;
  for (const line of lines) {
    const role = accountOf(line)?.role ?? null;
    if (role === 'bank') return false;
    if (line.vatCode === 'none' && role !== null && SETTLED_VAT_ROLES.has(role)) movesVat = true;
  }
  return movesVat;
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
 * A draft that credits a sales account without its VAT treatment on a standard day after KOR ended (`korEndedBefore`),
 * whatever its kind (an invoice, a cash sale as a memorial, a receipt booked straight to revenue): *Book* and *Book
 * all* hold it until each such line has its VAT, reverse charge, 0% or exemption, whatever its other lines carry.
 */
export function classifyKorEndedNoVat(input: {
  isSale: boolean;
  korEndedOn: FinanceDate | null;
  noVatRevenue: number;
}): KorEndedNoVatReason | null {
  if (!input.isSale || input.korEndedOn === null || input.noVatRevenue <= 0) return null;
  return { code: 'kor_ended_no_vat', endedOn: input.korEndedOn };
}

/**
 * Whether a KOR reason holds a draft back from *Book* too (not only *Book all*): a sale from the crossing on with a
 * sales line without its VAT treatment.
 */
export function korReasonBlocksBook(reason: { code: string; taxed?: boolean; crossing?: string }): boolean {
  if (reason.code === 'kor_ended_no_vat') return true;
  return (
    reason.code === 'kor_threshold_crossed' &&
    reason.taxed === false &&
    (reason.crossing === 'this' || reason.crossing === 'after')
  );
}
