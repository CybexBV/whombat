/**
 * Dutch & EU VAT turnover thresholds: national KOR (€20,000 this year and last, the crossing sale), EU-wide KOR
 * (€100,000 across the EU since 1 January 2025, and its quarterly turnover report), and the EU €10,000 for goods sent
 * to private customers in other EU countries. Each sale is placed by its own place of supply. Pure.
 *
 * Belastingdienst pages (read 2026-12-04):
 * - KOR voorwaarden: https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/kor-voorwaarden (`./kor-crossing`)
 * - EU-KOR: https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/kleineondernemersregeling-in-de-europese-unie-eu-kor
 *   (€100,000 across the EU, this year and last; from 1 January 2025).
 * - Omzet die meetelt voor de EU-KOR: https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/omzet-die-meetelt-voor-de-eu-kor
 *   Turnover counts in the country whose VAT applies: Dutch 21%, 9%, 0% and domestic reverse charge in the
 *   Netherlands; services to a business elsewhere in the EU in that country; goods sent to private customers in the
 *   Netherlands up to €10,000 and in the customer's country above it; exempt rent and financial services count,
 *   other exempt sales and selling business assets don't.
 * - Opgaaf kwartaalomzet: https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/opgaaf-kwartaalomzet
 *   (within a month after each quarter, also at €0).
 * - Beëindigen EU-KOR: https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/beeindigen-van-de-eu-kor
 *   (past €100,000: tell the tax office within 15 days).
 * - Goederen aan particulieren in de EU: https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/btw-goederen-eu-particulieren
 *   Goods sent to private customers in other EU countries, and digital services, together up to €10,000 a year (this
 *   year and last) carry Dutch VAT; from the sale that passes it, the customer's country's VAT; back to Dutch VAT
 *   after a whole year at or under it. Choosing the customer's VAT below €10,000 lasts at least 2 years.
 */
import type {
  DistanceSalesCountryRow,
  DistanceSalesSummary,
  EuKorCountryRow,
  EuKorQuarterReport,
  EuKorSummary,
  FinanceDate,
  KorTurnoverSummary,
  QuarterKey,
  ThresholdCrossingSale,
  VatCode,
  VatFiling,
  VatSchemePeriod,
  VatThresholdStatus,
} from '../domain/finance.js';
import { checkIcpCustomerVatId, isOtherEuVatId, roundIcpWholeEuros } from './icp.js';
import {
  findThresholdCrossing,
  firstThresholdCrossing,
  korCounts,
  korEndedBefore,
  korLineHasTreatment,
  korLineTreatment,
  NL_KOR_COUNTED_CODES,
  type ThresholdTimelineItem,
  thresholdBookings,
  timelineFromLines,
} from './kor-crossing.js';
import { addMinor, sumMinor } from './money.js';
import { addDays, addMonths, periodRange } from './periods.js';
import { type RevenueAccountKind, UNTOLD_SALES_ACCOUNT } from './revenue-accounts.js';
import { isEuCountry } from './vat-nl.js';
import { NL_KOR_TURNOVER_LIMIT_CENTS, vatSchemeOn, vatSchemeRefDay } from './vat-scheme.js';

/** EU-wide KOR calendar-year turnover limit across all EU member states (€100,000; belastingdienst.nl, read 2026-12-04). */
export const EU_KOR_TURNOVER_LIMIT_CENTS = 10_000_000;

/** Date EU-wide KOR took effect across the EU (1 January 2025; belastingdienst.nl, read 2026-12-04). */
export const EU_KOR_EFFECTIVE_DATE: FinanceDate = '2025-01-01';

/** Days to tell the tax office after passing €100,000 under EU-KOR (belastingdienst.nl, read 2026-12-04). */
export const EU_KOR_TERMINATION_DAYS = 15;

/** EU limit for goods sent to and digital services for private customers in other EU countries (€10,000; read 2026-12-04). */
export const EU_DISTANCE_SALES_LIMIT_CENTS = 1_000_000;

/** Minimum years a choice for the customer's country's VAT below €10,000 lasts (belastingdienst.nl, read 2026-12-04). */
export const EU_DISTANCE_SALES_OPT_IN_MIN_YEARS = 2;

/** Fraction of a VAT threshold at which Whombat shows a calm "nearing threshold" note on the Overview (80%). */
export const VAT_THRESHOLD_NEAR_RATIO = 0.8;

/** Revenue line input for pure KOR, EU-KOR and distance-sales turnover computations. */
export interface RevenueThresholdLine {
  entryId: string;
  entryNumber: number;
  entryDate: FinanceDate;
  reversesEntryId: string | null;
  vatCode: VatCode | null;
  /** Signed revenue amount in EUR cents (`credit - debit`, positive for sales, negative for credit notes). */
  amount: number;
  /** True when this entry has any positive Dutch VAT due line (for knowing whether a crossing sale was taxed). */
  entryChargesVat: boolean;
  /** Customer ISO country code from VAT id or address (`GR` for Greece), or null when unknown. */
  customerCountry: string | null;
  /** Normalized or raw customer VAT id, if known. */
  customerVatId: string | null;
  /** What its revenue account tells (`revenueAccountKind`); a sales account that tells nothing more when absent. */
  account?: RevenueAccountKind | undefined;
  /** For a reversal or a credit note linked to its sale: the entry of that sale (it is placed where that sale was). */
  creditsEntryId?: string | null | undefined;
}

/** Due date for the quarterly EU-KOR turnover report: last day of the month after the quarter (belastingdienst.nl, read 2026-12-04). */
export function euKorQuarterDueDate(quarter: QuarterKey): FinanceDate {
  const lastMonth = periodRange(quarter).to.slice(0, 7);
  return periodRange(addMonths(lastMonth, 1)).to;
}

/** Threshold status against `limit` (`exceeded` strictly above `limit` this year or last; `near` at ≥ 80%). */
export function thresholdStatus(
  thisYear: number,
  previousYearExceeded: boolean,
  limit: number,
): VatThresholdStatus {
  if (thisYear > limit || previousYearExceeded) return 'exceeded';
  if (thisYear >= Math.round(limit * VAT_THRESHOLD_NEAR_RATIO)) return 'near';
  return 'ok';
}

/** Whether a counted line has its VAT treatment under the normal rules (`korLineHasTreatment`). */
const taxedLine = (line: RevenueThresholdLine) => korLineHasTreatment(line.vatCode);

function crossingSaleOf(item: ThresholdTimelineItem | undefined): ThresholdCrossingSale | null {
  if (!item?.posted || item.entryNumber === null) return null;
  return {
    entryId: item.id,
    entryNumber: item.entryNumber,
    entryDate: item.entryDate,
    amount: item.amount,
    taxed: item.taxed,
  };
}

function yearCoverage(year: number, startDate: FinanceDate) {
  const prevYear = String(year - 1).padStart(4, '0');
  return {
    hasPreviousYear: startDate <= `${prevYear}-12-31`,
    previousYearComplete: startDate <= `${prevYear}-01-01`,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// EU distance sales (€10,000)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Whether a sale to a customer in another EU country without a VAT id counts towards the €10,000 by its evidence,
 * whatever its VAT code (`qualifying`: its account holds goods or digital services), is one the books can't place
 * (`to_check`: an EU goods or services supply without a valid VAT id, which is a business invoice missing its id or a
 * sale booked as one; a sale without a VAT code yet), is on an account that doesn't say what it holds
 * (`account_check`: listed to check, and Dutch turnover meanwhile), or is neither (a business, the Netherlands, outside
 * the EU, other services, reverse charge, exempt, not a sale).
 */
export function distanceSaleClass(
  line: RevenueThresholdLine,
): 'qualifying' | 'to_check' | 'account_check' | null {
  const country = line.customerCountry;
  if (!country || country === 'NL' || !isEuCountry(country)) return null;
  if (isOtherEuVatId(line.customerVatId)) return null;
  const code = line.vatCode;
  const account = line.account ?? UNTOLD_SALES_ACCOUNT;
  // Not a sale, or maybe not one (KOR lists that): never counted here.
  if ((!account.sales || account.unclear) && (code === null || code === 'none' || code === 'nl_exempt'))
    return null;
  if (
    code === 'nl_reverse_charge' ||
    code === 'nl_exempt' ||
    code === 'nl_private_use' ||
    code === 'non_eu_goods' ||
    code === 'non_eu_services'
  ) {
    return null;
  }
  if (code === null || code === 'review' || code === 'eu_goods' || code === 'eu_services') return 'to_check';
  if (account.supply === 'goods' || account.supply === 'digital') return 'qualifying';
  // Other services to private customers are taxed in the Netherlands.
  if (account.supply === 'services') return null;
  return 'account_check';
}

const listedToCheck = (line: RevenueThresholdLine) => {
  const c = distanceSaleClass(line);
  return c === 'to_check' || c === 'account_check';
};

/** Where a year's qualifying distance sales are taxed, and the year's €10,000 counter. */
export interface DistancePlacement {
  total: number;
  byCountry: DistanceSalesCountryRow[];
  crossingSale: ThresholdCrossingSale | null;
  toCheck: ReturnType<typeof thresholdBookings>;
  /** Whether a qualifying sale's VAT is due in the customer's country (a credit follows the sale it credits). */
  isAbroad: (line: RevenueThresholdLine) => boolean;
  /** Where the sale booked as `entryId` was placed, when it is one of this year's qualifying sales. */
  abroadOfEntry: (entryId: string) => boolean | undefined;
}

/** Whether a year's qualifying sales passed €10,000 (the total doesn't depend on where they are placed). */
export function distanceSalesExceeded(lines: readonly RevenueThresholdLine[]): boolean {
  return (
    sumMinor(lines.filter((l) => distanceSaleClass(l) === 'qualifying').map((l) => l.amount)) >
    EU_DISTANCE_SALES_LIMIT_CENTS
  );
}

/**
 * Places each qualifying sale of one year: in the Netherlands before the sale that passes €10,000, in the customer's
 * country from it on (also when a later credit brings the year back under it); all year when last year passed €10,000; from its start day when the owner charges the
 * customer's country's VAT (by choice or after passing the limit). A reversal or credit note linked to its sale is
 * placed where that sale was, this year or (through `originalAbroad`) last year.
 */
export function placeDistanceSales(
  lines: readonly RevenueThresholdLine[],
  options: {
    previousYearExceeded: boolean;
    chosenAbroadOn: (day: FinanceDate) => boolean;
    originalAbroad?: ((entryId: string) => boolean | undefined) | undefined;
  },
): DistancePlacement {
  const qualifying = lines.filter((l) => distanceSaleClass(l) === 'qualifying');
  const perCountry = new Map<string, number[]>();
  for (const line of qualifying) {
    const list = perCountry.get(line.customerCountry as string);
    if (list) list.push(line.amount);
    else perCountry.set(line.customerCountry as string, [line.amount]);
  }
  const byCountry = [...perCountry.entries()]
    .map(([country, amounts]) => ({ country, amount: sumMinor(amounts), lineCount: amounts.length }))
    .filter((r) => r.amount !== 0)
    .sort((a, b) => a.country.localeCompare(b.country));
  const timeline = timelineFromLines(qualifying.map((l) => ({ ...l, taxed: taxedLine(l) })));
  // The sale that passed €10,000 stays abroad, and the sales after it, when a later credit brings the year back under
  // it (the credit follows the sale it credits); the counter shows the year's net.
  const c = firstThresholdCrossing(timeline, EU_DISTANCE_SALES_LIMIT_CENTS)?.item;
  const byOwnDay = (line: RevenueThresholdLine) =>
    options.previousYearExceeded ||
    options.chosenAbroadOn(line.entryDate) ||
    (c !== undefined &&
      (line.entryDate > c.entryDate ||
        (line.entryDate === c.entryDate && line.entryNumber >= (c.entryNumber ?? 0))));
  const ownEntry = new Map<string, boolean>();
  for (const line of qualifying) {
    if (line.amount > 0 && !line.creditsEntryId && !ownEntry.has(line.entryId))
      ownEntry.set(line.entryId, byOwnDay(line));
  }
  const abroadOfEntry = (entryId: string) => ownEntry.get(entryId);
  return {
    total: sumMinor(qualifying.map((l) => l.amount)),
    byCountry,
    crossingSale: crossingSaleOf(findThresholdCrossing(timeline, EU_DISTANCE_SALES_LIMIT_CENTS)?.item),
    toCheck: thresholdBookings(lines.filter(listedToCheck), (l) => distanceSaleClass(l) === 'account_check'),
    isAbroad: (line) => {
      if (distanceSaleClass(line) !== 'qualifying') return false;
      const original = line.creditsEntryId
        ? (ownEntry.get(line.creditsEntryId) ?? options.originalAbroad?.(line.creditsEntryId))
        : undefined;
      return original ?? byOwnDay(line);
    },
    abroadOfEntry,
  };
}

/**
 * The placement of `year`'s and the year before's distance sales: each year's placement reads the year before it, so a
 * year after one that passed €10,000 starts abroad.
 */
export function placeDistanceSalesYears(input: {
  thisYearLines: readonly RevenueThresholdLine[];
  previousYearLines: readonly RevenueThresholdLine[];
  /** The year before the previous one, for where the previous year's sales were placed. */
  twoYearsAgoLines: readonly RevenueThresholdLine[];
  hasPreviousYear: boolean;
  chosenAbroadOn: (day: FinanceDate) => boolean;
}): { placement: DistancePlacement; prevPlacement: DistancePlacement | null; previousYearExceeded: boolean } {
  const prevPlacement = input.hasPreviousYear
    ? placeDistanceSales(input.previousYearLines, {
        previousYearExceeded: distanceSalesExceeded(input.twoYearsAgoLines),
        chosenAbroadOn: input.chosenAbroadOn,
      })
    : null;
  const previousYearExceeded = prevPlacement !== null && prevPlacement.total > EU_DISTANCE_SALES_LIMIT_CENTS;
  const placement = placeDistanceSales(input.thisYearLines, {
    previousYearExceeded,
    chosenAbroadOn: input.chosenAbroadOn,
    originalAbroad: prevPlacement?.abroadOfEntry,
  });
  return { placement, prevPlacement, previousYearExceeded };
}

// ---------------------------------------------------------------------------------------------------------------
// National KOR (€20,000)
// ---------------------------------------------------------------------------------------------------------------

/** A business's dated schemes as the KOR reads them, with the day End KOR was confirmed from. */
export interface KorSchemes {
  schemes: readonly VatSchemePeriod[];
  vatFiling: VatFiling | null;
  /** The day KOR ended from the sale that passed €20,000 (End KOR), when it did. */
  korEndedOn?: FinanceDate | null | undefined;
}

function korTreatmentOf(
  line: RevenueThresholdLine,
  k: KorSchemes,
  isAbroad: (line: RevenueThresholdLine) => boolean,
) {
  const schemeOnDay = vatSchemeOn(k.schemes, line.entryDate, k.vatFiling);
  return korLineTreatment({
    vatCode: line.vatCode,
    day: line.entryDate,
    schemeOnDay,
    korEndedOn: korEndedBefore(k.schemes, line.entryDate, schemeOnDay, k.korEndedOn ?? null),
    placedAbroad: isAbroad(line),
    account: line.account,
  });
}

/** Counts one calendar year's KOR turnover (`./kor-crossing` says what counts). */
function countKorYear(
  lines: readonly RevenueThresholdLine[],
  k: KorSchemes,
  isAbroad: (line: RevenueThresholdLine) => boolean,
) {
  const counted: RevenueThresholdLine[] = [];
  const exempt: RevenueThresholdLine[] = [];
  const exemptCheck: RevenueThresholdLine[] = [];
  const saleCheck: RevenueThresholdLine[] = [];
  const needsVat: RevenueThresholdLine[] = [];
  const review: RevenueThresholdLine[] = [];
  const abroad: number[] = [];
  const noneStandard: number[] = [];
  for (const line of lines) {
    const treatment = korTreatmentOf(line, k, isAbroad);
    if (korCounts(treatment)) counted.push(line);
    if (treatment === 'exempt') exempt.push(line);
    else if (treatment === 'exempt_check') exemptCheck.push(line);
    else if (treatment === 'sale_check') saleCheck.push(line);
    else if (treatment === 'needs_vat') needsVat.push(line);
    else if (treatment === 'review') review.push(line);
    else if (treatment === 'abroad') abroad.push(line.amount);
    else if (treatment === 'none_standard' || treatment === 'not_sale') noneStandard.push(line.amount);
  }
  const crossing = findThresholdCrossing(
    timelineFromLines(counted.map((l) => ({ ...l, taxed: taxedLine(l) }))),
    NL_KOR_TURNOVER_LIMIT_CENTS,
  );
  return {
    counted: sumMinor(counted.map((l) => l.amount)),
    exemptCounted: thresholdBookings(exempt),
    exemptToCheck: thresholdBookings(exemptCheck, () => true),
    incomeToCheck: thresholdBookings(saleCheck, () => true),
    needsVat: thresholdBookings(needsVat),
    toReview: thresholdBookings(review),
    abroadExcluded: sumMinor(abroad),
    noneOnStandardExcluded: sumMinor(noneStandard),
    crossingSale: crossingSaleOf(crossing?.item),
  };
}

/** The first day without KOR when KOR ended in `year` or the year before (a KOR period's end, or End KOR's day). */
function korEndedIn(k: KorSchemes, year: number): FinanceDate | null {
  const inYears = (day: FinanceDate) => {
    const y = Number(day.slice(0, 4));
    return y >= year - 1 && y <= year;
  };
  let out: FinanceDate | null = k.korEndedOn && inYears(k.korEndedOn) ? k.korEndedOn : null;
  for (const p of k.schemes) {
    if (p.scheme !== 'kor' || p.endsOn === null) continue;
    const next = addDays(p.endsOn, 1);
    if (!inYears(p.endsOn) || (out !== null && next <= out)) continue;
    out = next;
  }
  return out;
}

type KorTurnoverInput = KorSchemes & {
  year: number;
  today: FinanceDate;
  startDate: FinanceDate;
  thisYearLines: readonly RevenueThresholdLine[];
  previousYearLines: readonly RevenueThresholdLine[];
  /** Qualifying EU distance sales taxed in the customer's country, left out of KOR. */
  isAbroad?: (line: RevenueThresholdLine) => boolean;
  isAbroadPreviousYear?: (line: RevenueThresholdLine) => boolean;
};

/** Computes the complete national KOR (€20,000) summary for `year` and `year - 1`. */
export function computeKorTurnover(input: KorTurnoverInput): KorTurnoverSummary {
  return korTurnover(input).summary;
}

function korTurnover(input: KorTurnoverInput): {
  summary: KorTurnoverSummary;
  previousCrossingDay: FinanceDate | null;
} {
  const { hasPreviousYear, previousYearComplete } = yearCoverage(input.year, input.startDate);
  const never = () => false;
  const curr = countKorYear(input.thisYearLines, input, input.isAbroad ?? never);
  const prev = hasPreviousYear
    ? countKorYear(input.previousYearLines, input, input.isAbroadPreviousYear ?? never)
    : null;
  const thisYearExceeded = curr.counted > NL_KOR_TURNOVER_LIMIT_CENTS;
  const previousYearExceeded = prev !== null && prev.counted > NL_KOR_TURNOVER_LIMIT_CENTS;

  const refDay = vatSchemeRefDay(input.today, input.startDate);
  const korActiveToday = vatSchemeOn(input.schemes, refDay, input.vatFiling) === 'kor';
  const korActiveOnCrossing =
    curr.crossingSale !== null &&
    vatSchemeOn(input.schemes, curr.crossingSale.entryDate, input.vatFiling) === 'kor';

  const summary: KorTurnoverSummary = {
    year: input.year,
    limit: NL_KOR_TURNOVER_LIMIT_CENTS,
    thisYear: curr.counted,
    previousYear: prev ? prev.counted : null,
    previousYearComplete,
    thisYearExceeded,
    previousYearExceeded,
    status: thresholdStatus(curr.counted, previousYearExceeded, NL_KOR_TURNOVER_LIMIT_CENTS),
    exemptCounted: curr.exemptCounted,
    exemptToCheck: curr.exemptToCheck,
    incomeToCheck: curr.incomeToCheck,
    abroadExcluded: curr.abroadExcluded,
    noneOnStandardExcluded: curr.noneOnStandardExcluded,
    needsVat: curr.needsVat,
    toReview: curr.toReview,
    crossingSale: curr.crossingSale,
    korActiveOnCrossing,
    korActiveToday,
    korEndedOn: korEndedIn(input, input.year),
  };
  return { summary, previousCrossingDay: prev?.crossingSale?.entryDate ?? null };
}

/**
 * The sales that count for KOR in `year` as running-total items, on the same basis as the year's counter: the booked
 * lines, placed with `extraLines` (pending drafts, placed by the same €10,000 rule as when booked). The live check of
 * sales drafts adds the pending drafts to these and finds one crossing over both.
 */
export function korCountedTimeline(
  input: KorSchemes & {
    year: number;
    startDate: FinanceDate;
    chosenAbroadOn: (day: FinanceDate) => boolean;
    thisYearLines: readonly RevenueThresholdLine[];
    previousYearLines: readonly RevenueThresholdLine[];
    twoYearsAgoLines: readonly RevenueThresholdLine[];
    /** Lines of pending drafts, placed together with the booked ones. */
    extraLines?: readonly RevenueThresholdLine[];
  },
): { posted: ThresholdTimelineItem[]; isAbroad: (line: RevenueThresholdLine) => boolean } {
  const { hasPreviousYear } = yearCoverage(input.year, input.startDate);
  const { placement } = placeDistanceSalesYears({
    thisYearLines: [...input.thisYearLines, ...(input.extraLines ?? [])],
    previousYearLines: input.previousYearLines,
    twoYearsAgoLines: input.twoYearsAgoLines,
    hasPreviousYear,
    chosenAbroadOn: input.chosenAbroadOn,
  });
  const counted = input.thisYearLines.filter((line) =>
    korCounts(korTreatmentOf(line, input, placement.isAbroad)),
  );
  return {
    posted: timelineFromLines(counted.map((l) => ({ ...l, taxed: taxedLine(l) }))),
    isAbroad: placement.isAbroad,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// EU-wide KOR (€100,000) and its quarterly turnover report
// ---------------------------------------------------------------------------------------------------------------

/** Country of an EU VAT id's prefix (`EL` is Greece, `GR`). */
function countryOfVatId(vatId: string): string {
  const prefix = vatId.slice(0, 2);
  return prefix === 'EL' ? 'GR' : prefix;
}

/**
 * The EU member state one revenue line's turnover counts in for EU-KOR (read 2026-12-04), or null when it doesn't
 * count: `'UNKNOWN'` where Whombat can't tell the place (a service to an EU customer without a valid VAT id, a goods
 * supply to another EU country without one, a sale on the €10,000 list to check), never the Netherlands by default.
 * Exempt sales count only when the KOR counts their kind; interest and grants aren't turnover.
 */
export function euKorCountryOfLine(
  line: RevenueThresholdLine,
  options: KorSchemes & { isAbroad: (line: RevenueThresholdLine) => boolean },
): string | 'UNKNOWN' | null {
  const code = line.vatCode;
  const account = line.account ?? UNTOLD_SALES_ACCOUNT;
  if (code === 'review' || code === 'nl_private_use' || code === 'non_eu_services') return null;
  // Not a sale, or maybe not one (KOR lists that).
  if ((!account.sales || account.unclear) && (code === null || code === 'none' || code === 'nl_exempt'))
    return null;
  if (code === 'eu_services') {
    const check = checkIcpCustomerVatId(line.customerVatId, 'services');
    return check.ok ? countryOfVatId(check.vatId) : 'UNKNOWN';
  }
  if (code === 'nl_exempt') return account.exemptCounts ? 'NL' : null;
  if (distanceSaleClass(line) === 'to_check') return 'UNKNOWN';
  if (code === 'eu_goods' && !isOtherEuVatId(line.customerVatId)) return 'UNKNOWN';
  if (options.isAbroad(line)) return line.customerCountry as string;
  if (code !== null && NL_KOR_COUNTED_CODES.has(code)) return 'NL';
  // No VAT, or no code at all: Dutch turnover on a KOR day or after KOR ended (it needs VAT); otherwise not turnover.
  const schemeOnDay = vatSchemeOn(options.schemes, line.entryDate, options.vatFiling);
  if (
    schemeOnDay === 'kor' ||
    korEndedBefore(options.schemes, line.entryDate, schemeOnDay, options.korEndedOn ?? null) !== null
  ) {
    return 'NL';
  }
  return null;
}

function countEuKorYear(
  lines: readonly RevenueThresholdLine[],
  options: Parameters<typeof euKorCountryOfLine>[1],
): { total: number; crossingSale: ThresholdCrossingSale | null } {
  const counted = lines.filter((l) => euKorCountryOfLine(l, options) !== null);
  const crossing = findThresholdCrossing(
    timelineFromLines(counted.map((l) => ({ ...l, taxed: taxedLine(l) }))),
    EU_KOR_TURNOVER_LIMIT_CENTS,
  );
  return { total: sumMinor(counted.map((l) => l.amount)), crossingSale: crossingSaleOf(crossing?.item) };
}

/** Builds the quarterly EU-KOR turnover report (`Opgaaf kwartaalomzet EU-KOR`) for `quarter`. */
export function buildEuKorQuarterReport(
  input: KorSchemes & {
    quarter: QuarterKey;
    lines: readonly RevenueThresholdLine[];
    /** Whether EU-KOR applied on some day of the quarter. */
    required: boolean;
    /** The countries EU-KOR was used in during the quarter. */
    euKorCountries: readonly string[];
    isAbroad: (line: RevenueThresholdLine) => boolean;
  },
): EuKorQuarterReport {
  const { from, to } = periodRange(input.quarter);
  const euKorSet = new Set(input.euKorCountries.map((c) => c.toUpperCase()));
  const buckets = new Map<string, number[]>([['NL', []]]);
  for (const c of euKorSet) if (!buckets.has(c)) buckets.set(c, []);
  const unknownAmounts: number[] = [];

  for (const line of input.lines) {
    if (line.entryDate < from || line.entryDate > to) continue;
    const country = euKorCountryOfLine(line, input);
    if (!country) continue;
    if (country === 'UNKNOWN') {
      unknownAmounts.push(line.amount);
      continue;
    }
    const list = buckets.get(country);
    if (list) list.push(line.amount);
    else buckets.set(country, [line.amount]);
  }

  const nlKorInQuarter =
    vatSchemeOn(input.schemes, to, input.vatFiling) === 'kor' ||
    vatSchemeOn(input.schemes, from, input.vatFiling) === 'kor';

  const rows: EuKorCountryRow[] = [...buckets.entries()]
    .map(([country, amounts]) => {
      const amount = sumMinor(amounts);
      return {
        country,
        inEuKor: country === 'NL' ? nlKorInQuarter : euKorSet.has(country),
        amount,
        amountWhole: roundIcpWholeEuros(amount),
        lineCount: amounts.length,
      };
    })
    .filter((r) => r.country === 'NL' || euKorSet.has(r.country) || r.amount !== 0)
    .sort((a, b) => (a.country === 'NL' ? -1 : b.country === 'NL' ? 1 : a.country.localeCompare(b.country)));

  const unknownCountryAmount = sumMinor(unknownAmounts);
  const total = addMinor(sumMinor(rows.map((r) => r.amount)), unknownCountryAmount);

  return {
    quarter: input.quarter,
    from,
    to,
    due: euKorQuarterDueDate(input.quarter),
    required: input.required,
    total,
    totalWhole: roundIcpWholeEuros(total),
    rows,
    unknownCountryAmount,
    unknownCountryLines: unknownAmounts.length,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// All thresholds of one business for one year
// ---------------------------------------------------------------------------------------------------------------

/** The dated settings the thresholds read, as they stood (`./dated-settings`). */
export interface VatThresholdSettings {
  /** “I charge the customer's country's VAT” or the choice below €10,000, on a day. */
  chosenAbroadOn: (day: FinanceDate) => boolean;
  foreignVatToday: boolean;
  optedToday: boolean;
  optedFrom: FinanceDate | null;
  euKorToday: boolean;
  /** The day EU-KOR applies from (never before 1 January 2025), null when it isn't on. */
  euKorStartsOn: FinanceDate | null;
  euKorCountriesToday: readonly string[];
  /** Whether EU-KOR applied on some day of the report's quarter, and in which countries. */
  euKorInQuarter: boolean;
  euKorCountriesInQuarter: readonly string[];
  /** The quarters of the report's year EU-KOR applied on some day of (their reports stay reachable after it ends). */
  euKorQuartersOfYear: readonly QuarterKey[];
}

/** KOR, EU-KOR (with the quarter's turnover report) and distance sales for one business, `year` and the year before. */
export function computeVatThresholds(
  input: KorSchemes & {
    year: number;
    quarter: QuarterKey;
    today: FinanceDate;
    startDate: FinanceDate;
    settings: VatThresholdSettings;
    thisYearLines: readonly RevenueThresholdLine[];
    previousYearLines: readonly RevenueThresholdLine[];
    /** The year before the previous one, for where the previous year's goods sent abroad were placed. */
    twoYearsAgoLines?: readonly RevenueThresholdLine[];
  },
): {
  kor: KorTurnoverSummary;
  euKor: EuKorSummary;
  distanceSales: DistanceSalesSummary;
  /** When each threshold was passed: this year's crossing sale, else last year's. */
  passedOn: { kor: FinanceDate | null; euKor: FinanceDate | null; distanceSales: FinanceDate | null };
} {
  const { hasPreviousYear, previousYearComplete } = yearCoverage(input.year, input.startDate);
  const s = input.settings;

  const {
    placement,
    prevPlacement,
    previousYearExceeded: distancePrevExceeded,
  } = placeDistanceSalesYears({
    thisYearLines: input.thisYearLines,
    previousYearLines: input.previousYearLines,
    twoYearsAgoLines: input.twoYearsAgoLines ?? [],
    hasPreviousYear,
    chosenAbroadOn: s.chosenAbroadOn,
  });
  const distanceExceeded = placement.total > EU_DISTANCE_SALES_LIMIT_CENTS;
  const distanceSales: DistanceSalesSummary = {
    foreignVat: s.foreignVatToday,
    optedForeign: s.optedToday,
    optedFrom: s.optedToday ? s.optedFrom : null,
    year: input.year,
    limit: EU_DISTANCE_SALES_LIMIT_CENTS,
    thisYear: placement.total,
    previousYear: prevPlacement ? prevPlacement.total : null,
    previousYearComplete,
    thisYearExceeded: distanceExceeded,
    previousYearExceeded: distancePrevExceeded,
    status:
      s.foreignVatToday || s.optedToday
        ? 'ok'
        : thresholdStatus(placement.total, distancePrevExceeded, EU_DISTANCE_SALES_LIMIT_CENTS),
    crossingSale: placement.crossingSale,
    byCountry: placement.byCountry,
    toCheck: placement.toCheck,
  };

  const korResult = korTurnover({
    year: input.year,
    today: input.today,
    startDate: input.startDate,
    schemes: input.schemes,
    vatFiling: input.vatFiling,
    korEndedOn: input.korEndedOn ?? null,
    thisYearLines: input.thisYearLines,
    previousYearLines: input.previousYearLines,
    isAbroad: placement.isAbroad,
    ...(prevPlacement ? { isAbroadPreviousYear: prevPlacement.isAbroad } : {}),
  });
  const kor = korResult.summary;

  const euOptions = {
    schemes: input.schemes,
    vatFiling: input.vatFiling,
    korEndedOn: input.korEndedOn ?? null,
  };
  const euCurr = countEuKorYear(input.thisYearLines, { ...euOptions, isAbroad: placement.isAbroad });
  const euPrev = prevPlacement
    ? countEuKorYear(input.previousYearLines, { ...euOptions, isAbroad: prevPlacement.isAbroad })
    : null;
  const euPrevExceeded = euPrev !== null && euPrev.total > EU_KOR_TURNOVER_LIMIT_CENTS;
  const euKor: EuKorSummary = {
    enabled: s.euKorToday,
    countries: [...s.euKorCountriesToday].sort(),
    effectiveSince: EU_KOR_EFFECTIVE_DATE,
    startsOn: s.euKorToday ? s.euKorStartsOn : null,
    year: input.year,
    limit: EU_KOR_TURNOVER_LIMIT_CENTS,
    thisYear: euCurr.total,
    previousYear: euPrev ? euPrev.total : null,
    previousYearComplete,
    thisYearExceeded: euCurr.total > EU_KOR_TURNOVER_LIMIT_CENTS,
    previousYearExceeded: euPrevExceeded,
    status: thresholdStatus(euCurr.total, euPrevExceeded, EU_KOR_TURNOVER_LIMIT_CENTS),
    crossingSale: euCurr.crossingSale,
    appliedQuarters: [...s.euKorQuartersOfYear],
    quarterReport: buildEuKorQuarterReport({
      quarter: input.quarter,
      lines: input.thisYearLines,
      ...euOptions,
      required: s.euKorInQuarter,
      euKorCountries: s.euKorCountriesInQuarter,
      isAbroad: placement.isAbroad,
    }),
  };

  const passed = (thisYear: ThresholdCrossingSale | null, last: FinanceDate | null, lastExceeded: boolean) =>
    thisYear?.entryDate ?? (lastExceeded ? last : null);
  return {
    kor,
    euKor,
    distanceSales,
    passedOn: {
      kor: passed(kor.crossingSale, korResult.previousCrossingDay, kor.previousYearExceeded),
      euKor: passed(euKor.crossingSale, euPrev?.crossingSale?.entryDate ?? null, euPrevExceeded),
      distanceSales: passed(
        placement.crossingSale,
        prevPlacement?.crossingSale?.entryDate ?? null,
        distancePrevExceeded,
      ),
    },
  };
}
