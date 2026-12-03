/**
 * Dutch & EU VAT turnover thresholds: national KOR (€20,000 this year & last, crossing sale), EU-wide KOR (€100,000
 * across the EU since 1 Jan 2025 + quarterly turnover report), EU distance sales & digital services (€10,000 combined),
 * live `look` classification for KOR crossing sales, and Overview threshold notes. Pure.
 *
 * Official Dutch Belastingdienst rules verified on 2026-12-03:
 * - KOR conditions & what counts:
 *   https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/kor-voorwaarden
 * - KOR deregistration, crossing sale taxed & exclusion window (rest of current year + next calendar year):
 *   https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/afmelden-kor
 * - EU-KOR overview (€100,000 EU-wide limit, current & previous calendar year):
 *   https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/kleineondernemersregeling-in-de-europese-unie-eu-kor
 * - EU-KOR turnover calculation (NL vs other EU countries, distance sales <= / > €10,000):
 *   https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/omzet-die-meetelt-voor-de-eu-kor
 * - EU-KOR quarterly turnover report (within 1 month after quarter, even at €0):
 *   https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/opgaaf-kwartaalomzet
 * - EU-KOR termination on crossing €100,000 (crossing sale taxed, submit form within 15 days):
 *   https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/beeindigen-van-de-eu-kor
 * - EU distance sales & digital services €10,000 combined threshold (current & previous year, crossing sale, OSS, 2-year opt-in):
 *   https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/btw-goederen-eu-particulieren
 *   https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/btw-diensten-particulieren
 */
import type {
  DistanceSalesCountryRow,
  DistanceSalesSummary,
  DraftLookReason,
  EuKorCountryRow,
  EuKorQuarterReport,
  EuKorSummary,
  FinanceDate,
  IcpCrossingQuarter,
  KorTurnoverSummary,
  OverviewThresholdNote,
  QuarterKey,
  ThresholdCrossingSale,
  VatCode,
  VatFiling,
  VatSchemePeriod,
  VatThresholdStatus,
} from '../domain/finance.js';
import { isOtherEuVatId, NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS, roundIcpWholeEuros } from './icp.js';
import { addMinor, sumMinor } from './money.js';
import { addMonths, periodRange } from './periods.js';
import { isEuCountry, type VatAccountFacts, vatTreatment } from './vat-nl.js';
import { NL_KOR_TURNOVER_LIMIT_CENTS, vatSchemeOn, vatSchemeRefDay } from './vat-scheme.js';

/** EU-wide KOR calendar-year turnover limit across all EU member states (€100,000; belastingdienst.nl, read 2026-12-03). */
export const EU_KOR_TURNOVER_LIMIT_CENTS = 10_000_000;

/** Date EU-wide KOR took effect across the EU (1 January 2025; belastingdienst.nl, read 2026-12-03). */
export const EU_KOR_EFFECTIVE_DATE: FinanceDate = '2025-01-01';

/** Days to submit the EU-KOR termination form after passing €100,000 (belastingdienst.nl, read 2026-12-03). */
export const EU_KOR_TERMINATION_DAYS = 15;

/** Combined EU distance sales + digital services to non-VAT customers limit (€10,000/yr; belastingdienst.nl, read 2026-12-03). */
export const EU_DISTANCE_SALES_LIMIT_CENTS = 1_000_000;

/** Minimum binding years when voluntarily opting into foreign EU VAT below €10,000 (belastingdienst.nl, read 2026-12-03). */
export const EU_DISTANCE_SALES_OPT_IN_MIN_YEARS = 2;

/** Fraction of a VAT threshold at which Whombat shows a calm "nearing threshold" note on the Overview (80%). */
export const VAT_THRESHOLD_NEAR_RATIO = 0.8;

/** Revenue VAT codes that always count towards Dutch national KOR turnover (excl. VAT). */
const NL_KOR_ALWAYS_COUNTED_CODES: ReadonlySet<VatCode> = new Set([
  'nl_high',
  'nl_low',
  'nl_other',
  'nl_zero',
  'nl_reverse_charge',
  'eu_goods',
  'non_eu_goods',
]);

/** Revenue VAT codes that carry Dutch VAT due (indicating a sale was actually taxed with Dutch VAT). */
const DUTCH_TAXED_SALE_CODES: ReadonlySet<VatCode> = new Set(['nl_high', 'nl_low', 'nl_other']);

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
}

/** Due date for the quarterly EU-KOR turnover report: last day of the month after the quarter (belastingdienst.nl, read 2026-12-03). */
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

/** Returns entry ids of reversal pairs that cancel completely within `lines` (so a reversed mistake never triggers a crossing). */
function cancelledEntryIds(lines: readonly RevenueThresholdLine[]): Set<string> {
  const present = new Set(lines.map((l) => l.entryId));
  const cancelled = new Set<string>();
  for (const l of lines) {
    if (l.reversesEntryId && present.has(l.reversesEntryId)) {
      cancelled.add(l.entryId);
      cancelled.add(l.reversesEntryId);
    }
  }
  return cancelled;
}

/** Finds the first chronological non-cancelled entry whose cumulative counted amount crosses strictly above `limit`. */
function findCrossingSale(
  entries: ReadonlyMap<
    string,
    { entryId: string; entryNumber: number; entryDate: FinanceDate; amount: number; taxed: boolean }
  >,
  limit: number,
): ThresholdCrossingSale | null {
  const ordered = [...entries.values()].sort(
    (a, b) => a.entryDate.localeCompare(b.entryDate) || a.entryNumber - b.entryNumber,
  );
  let running = 0;
  for (const e of ordered) {
    const next = addMinor(running, e.amount);
    if (running <= limit && next > limit && e.amount > 0) {
      return {
        entryId: e.entryId,
        entryNumber: e.entryNumber,
        entryDate: e.entryDate,
        amount: e.amount,
        taxed: e.taxed,
      };
    }
    running = next;
  }
  return null;
}

/**
 * Counts one calendar year's Dutch KOR turnover according to Belastingdienst rules (`kor-voorwaarden`, read 2026-12-03):
 * - Counts: 21%, 9%, other NL rate, 0%, domestic reverse charge, EU goods (0%), export goods (0%), and `none` revenue
 *   booked on `kor` days (where no VAT is charged under KOR).
 * - Excludes: private use (`nl_private_use`), EU B2B services (`eu_services`, taxed abroad), non-EU services
 *   (`non_eu_services`), ordinary exempt revenue (`nl_exempt` — tracked apart because real-estate, financial and
 *   insurance exempt revenue DO count), and `none` revenue on standard-VAT days.
 * - Flags `review`/null VAT codes in `toReviewCount`.
 */
function countKorYear(
  lines: readonly RevenueThresholdLine[],
  schemes: readonly VatSchemePeriod[],
  vatFiling: VatFiling | null,
): {
  counted: number;
  exemptExcluded: number;
  foreignEuExcluded: number;
  outsideEuExcluded: number;
  noneOnStandardExcluded: number;
  toReviewCount: number;
  crossingSale: ThresholdCrossingSale | null;
} {
  const cancelled = cancelledEntryIds(lines);
  const countedAmounts: number[] = [];
  const exemptAmounts: number[] = [];
  const foreignEuAmounts: number[] = [];
  const outsideEuAmounts: number[] = [];
  const noneStandardAmounts: number[] = [];
  let toReviewCount = 0;

  const perEntry = new Map<
    string,
    { entryId: string; entryNumber: number; entryDate: FinanceDate; amount: number; taxed: boolean }
  >();

  for (const line of lines) {
    const code = line.vatCode;
    if (code === null || code === 'review') {
      if (!cancelled.has(line.entryId)) toReviewCount += 1;
      continue;
    }
    if (code === 'nl_private_use') continue;
    if (code === 'nl_exempt') {
      exemptAmounts.push(line.amount);
      continue;
    }
    if (code === 'eu_services') {
      foreignEuAmounts.push(line.amount);
      continue;
    }
    if (code === 'non_eu_services') {
      outsideEuAmounts.push(line.amount);
      continue;
    }
    const schemeOnDay = vatSchemeOn(schemes, line.entryDate, vatFiling);
    const counts = NL_KOR_ALWAYS_COUNTED_CODES.has(code) || (code === 'none' && schemeOnDay === 'kor');
    if (!counts) {
      if (code === 'none') noneStandardAmounts.push(line.amount);
      continue;
    }
    countedAmounts.push(line.amount);
    if (!cancelled.has(line.entryId)) {
      const prev = perEntry.get(line.entryId);
      const lineTaxed = line.entryChargesVat || DUTCH_TAXED_SALE_CODES.has(code);
      if (prev) {
        prev.amount = addMinor(prev.amount, line.amount);
        prev.taxed = prev.taxed || lineTaxed;
      } else {
        perEntry.set(line.entryId, {
          entryId: line.entryId,
          entryNumber: line.entryNumber,
          entryDate: line.entryDate,
          amount: line.amount,
          taxed: lineTaxed,
        });
      }
    }
  }

  return {
    counted: sumMinor(countedAmounts),
    exemptExcluded: sumMinor(exemptAmounts),
    foreignEuExcluded: sumMinor(foreignEuAmounts),
    outsideEuExcluded: sumMinor(outsideEuAmounts),
    noneOnStandardExcluded: sumMinor(noneStandardAmounts),
    toReviewCount,
    crossingSale: findCrossingSale(perEntry, NL_KOR_TURNOVER_LIMIT_CENTS),
  };
}

/** Computes the complete national KOR (€20,000) summary for `year` and `year - 1`. */
export function computeKorTurnover(input: {
  year: number;
  today: FinanceDate;
  startDate: FinanceDate;
  schemes: readonly VatSchemePeriod[];
  vatFiling: VatFiling | null;
  thisYearLines: readonly RevenueThresholdLine[];
  previousYearLines: readonly RevenueThresholdLine[];
}): KorTurnoverSummary {
  const prevYear = input.year - 1;
  const prevYearEnd = `${String(prevYear).padStart(4, '0')}-12-31`;
  const prevYearStart = `${String(prevYear).padStart(4, '0')}-01-01`;
  const hasPreviousYear = input.startDate <= prevYearEnd;
  const previousYearComplete = input.startDate <= prevYearStart;

  const curr = countKorYear(input.thisYearLines, input.schemes, input.vatFiling);
  const prev = hasPreviousYear ? countKorYear(input.previousYearLines, input.schemes, input.vatFiling) : null;
  const thisYearExceeded = curr.counted > NL_KOR_TURNOVER_LIMIT_CENTS;
  const previousYearExceeded = prev !== null && prev.counted > NL_KOR_TURNOVER_LIMIT_CENTS;

  const refDay = vatSchemeRefDay(input.today, input.startDate);
  const korActiveToday = vatSchemeOn(input.schemes, refDay, input.vatFiling) === 'kor';
  const korActiveOnCrossing =
    curr.crossingSale !== null &&
    vatSchemeOn(input.schemes, curr.crossingSale.entryDate, input.vatFiling) === 'kor';

  return {
    year: input.year,
    limit: NL_KOR_TURNOVER_LIMIT_CENTS,
    thisYear: curr.counted,
    previousYear: prev ? prev.counted : null,
    previousYearComplete,
    thisYearExceeded,
    previousYearExceeded,
    status: thresholdStatus(curr.counted, previousYearExceeded, NL_KOR_TURNOVER_LIMIT_CENTS),
    exemptExcluded: curr.exemptExcluded,
    foreignEuExcluded: curr.foreignEuExcluded,
    outsideEuExcluded: curr.outsideEuExcluded,
    noneOnStandardExcluded: curr.noneOnStandardExcluded,
    toReviewCount: curr.toReviewCount,
    crossingSale: curr.crossingSale,
    korActiveOnCrossing,
    korActiveToday,
  };
}

/** Whether a revenue line is an EU B2C distance sale / digital service to a non-VAT-filing customer in another EU state. */
export function isDistanceSaleLine(line: RevenueThresholdLine): boolean {
  if (!line.customerCountry || line.customerCountry === 'NL' || !isEuCountry(line.customerCountry)) {
    return false;
  }
  if (isOtherEuVatId(line.customerVatId)) return false;
  const code = line.vatCode;
  if (
    code === null ||
    code === 'review' ||
    code === 'eu_goods' ||
    code === 'eu_services' ||
    code === 'non_eu_goods' ||
    code === 'non_eu_services' ||
    code === 'nl_private_use' ||
    code === 'nl_exempt'
  ) {
    return false;
  }
  return true;
}

function countDistanceSalesYear(lines: readonly RevenueThresholdLine[]): {
  total: number;
  byCountry: DistanceSalesCountryRow[];
  crossingSale: ThresholdCrossingSale | null;
} {
  const cancelled = cancelledEntryIds(lines);
  const perCountry = new Map<string, number[]>();
  const perEntry = new Map<
    string,
    { entryId: string; entryNumber: number; entryDate: FinanceDate; amount: number; taxed: boolean }
  >();

  for (const line of lines) {
    if (!isDistanceSaleLine(line)) continue;
    const country = line.customerCountry as string;
    const list = perCountry.get(country);
    if (list) list.push(line.amount);
    else perCountry.set(country, [line.amount]);

    if (!cancelled.has(line.entryId)) {
      const prev = perEntry.get(line.entryId);
      const taxed =
        line.entryChargesVat || (line.vatCode !== null && DUTCH_TAXED_SALE_CODES.has(line.vatCode));
      if (prev) {
        prev.amount = addMinor(prev.amount, line.amount);
        prev.taxed = prev.taxed || taxed;
      } else {
        perEntry.set(line.entryId, {
          entryId: line.entryId,
          entryNumber: line.entryNumber,
          entryDate: line.entryDate,
          amount: line.amount,
          taxed,
        });
      }
    }
  }

  const byCountry: DistanceSalesCountryRow[] = [...perCountry.entries()]
    .map(([country, amounts]) => ({ country, amount: sumMinor(amounts), lineCount: amounts.length }))
    .filter((r) => r.amount !== 0)
    .sort((a, b) => a.country.localeCompare(b.country));

  return {
    total: sumMinor(byCountry.map((r) => r.amount)),
    byCountry,
    crossingSale: findCrossingSale(perEntry, EU_DISTANCE_SALES_LIMIT_CENTS),
  };
}

/** Computes the EU €10,000 distance-sales and digital-services threshold summary for `year` and `year - 1`. */
export function computeDistanceSalesSummary(input: {
  year: number;
  startDate: FinanceDate;
  optedForeign: boolean;
  thisYearLines: readonly RevenueThresholdLine[];
  previousYearLines: readonly RevenueThresholdLine[];
}): DistanceSalesSummary {
  const prevYear = input.year - 1;
  const prevYearEnd = `${String(prevYear).padStart(4, '0')}-12-31`;
  const prevYearStart = `${String(prevYear).padStart(4, '0')}-01-01`;
  const hasPreviousYear = input.startDate <= prevYearEnd;
  const previousYearComplete = input.startDate <= prevYearStart;

  const curr = countDistanceSalesYear(input.thisYearLines);
  const prev = hasPreviousYear ? countDistanceSalesYear(input.previousYearLines) : null;
  const thisYearExceeded = curr.total > EU_DISTANCE_SALES_LIMIT_CENTS;
  const previousYearExceeded = prev !== null && prev.total > EU_DISTANCE_SALES_LIMIT_CENTS;

  return {
    optedForeign: input.optedForeign,
    year: input.year,
    limit: EU_DISTANCE_SALES_LIMIT_CENTS,
    thisYear: curr.total,
    previousYear: prev ? prev.total : null,
    previousYearComplete,
    thisYearExceeded,
    previousYearExceeded,
    status: input.optedForeign
      ? 'ok'
      : thresholdStatus(curr.total, previousYearExceeded, EU_DISTANCE_SALES_LIMIT_CENTS),
    crossingSale: curr.crossingSale,
    byCountry: curr.byCountry,
  };
}

/**
 * Attributes one revenue line to an EU member state for EU-KOR turnover (`omzet-die-meetelt-voor-de-eu-kor`,
 * read 2026-12-03): returns an ISO EU country code, `'UNKNOWN'` when EU-coded without a known country, or `null`
 * when excluded from EU-KOR turnover.
 */
function euKorCountryOfLine(
  line: RevenueThresholdLine,
  options: {
    schemes: readonly VatSchemePeriod[];
    vatFiling: VatFiling | null;
    euKorEnabled: boolean;
    distanceSalesForeign: boolean;
  },
): string | 'UNKNOWN' | null {
  const code = line.vatCode;
  if (
    code === null ||
    code === 'review' ||
    code === 'nl_private_use' ||
    code === 'nl_exempt' ||
    code === 'non_eu_services'
  ) {
    return null;
  }
  // Per Belastingdienst (`omzet-die-meetelt-voor-de-eu-kor`): distance sales <= €10,000 count as NL turnover;
  // above €10,000 (or opted foreign) they count as turnover in the destination EU country.
  if (isDistanceSaleLine(line)) {
    return options.distanceSalesForeign ? (line.customerCountry as string) : 'NL';
  }
  if (code === 'eu_services') {
    if (line.customerCountry && isEuCountry(line.customerCountry) && line.customerCountry !== 'NL') {
      return line.customerCountry;
    }
    return 'UNKNOWN';
  }
  if (NL_KOR_ALWAYS_COUNTED_CODES.has(code)) return 'NL';
  if (code === 'none') {
    if (
      line.customerCountry &&
      isEuCountry(line.customerCountry) &&
      line.customerCountry !== 'NL' &&
      (options.euKorEnabled || vatSchemeOn(options.schemes, line.entryDate, options.vatFiling) === 'kor')
    ) {
      return line.customerCountry;
    }
    if (vatSchemeOn(options.schemes, line.entryDate, options.vatFiling) === 'kor') return 'NL';
  }
  return null;
}

function countEuKorYear(
  lines: readonly RevenueThresholdLine[],
  options: {
    schemes: readonly VatSchemePeriod[];
    vatFiling: VatFiling | null;
    euKorEnabled: boolean;
    distanceSalesForeign: boolean;
  },
): {
  total: number;
  crossingSale: ThresholdCrossingSale | null;
} {
  const cancelled = cancelledEntryIds(lines);
  const amounts: number[] = [];
  const perEntry = new Map<
    string,
    { entryId: string; entryNumber: number; entryDate: FinanceDate; amount: number; taxed: boolean }
  >();
  for (const line of lines) {
    const country = euKorCountryOfLine(line, options);
    if (!country) continue;
    amounts.push(line.amount);
    if (!cancelled.has(line.entryId)) {
      const prev = perEntry.get(line.entryId);
      const taxed =
        line.entryChargesVat || (line.vatCode !== null && DUTCH_TAXED_SALE_CODES.has(line.vatCode));
      if (prev) {
        prev.amount = addMinor(prev.amount, line.amount);
        prev.taxed = prev.taxed || taxed;
      } else {
        perEntry.set(line.entryId, {
          entryId: line.entryId,
          entryNumber: line.entryNumber,
          entryDate: line.entryDate,
          amount: line.amount,
          taxed,
        });
      }
    }
  }
  return {
    total: sumMinor(amounts),
    crossingSale: findCrossingSale(perEntry, EU_KOR_TURNOVER_LIMIT_CENTS),
  };
}

/** Builds the quarterly EU-KOR turnover report (`Opgaaf kwartaalomzet EU-KOR`) for `quarter`. */
export function buildEuKorQuarterReport(input: {
  quarter: QuarterKey;
  lines: readonly RevenueThresholdLine[];
  schemes: readonly VatSchemePeriod[];
  vatFiling: VatFiling | null;
  euKorEnabled: boolean;
  euKorCountries: readonly string[];
  distanceSalesForeign: boolean;
}): EuKorQuarterReport {
  const { from, to } = periodRange(input.quarter);
  const due = euKorQuarterDueDate(input.quarter);
  const euKorSet = new Set(input.euKorCountries.map((c) => c.toUpperCase()));
  const buckets = new Map<string, number[]>();
  const unknownAmounts: number[] = [];

  // Always include NL and every configured EU-KOR country (nil/€0 rows are reported every quarter).
  buckets.set('NL', []);
  for (const c of euKorSet) {
    if (!buckets.has(c)) buckets.set(c, []);
  }

  for (const line of input.lines) {
    if (line.entryDate < from || line.entryDate > to) continue;
    const country = euKorCountryOfLine(line, {
      schemes: input.schemes,
      vatFiling: input.vatFiling,
      euKorEnabled: input.euKorEnabled,
      distanceSalesForeign: input.distanceSalesForeign,
    });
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
    due,
    total,
    totalWhole: roundIcpWholeEuros(total),
    rows,
    unknownCountryAmount,
    unknownCountryLines: unknownAmounts.length,
  };
}

/** Computes the complete EU-wide KOR (€100,000 + quarterly report) summary for `year`, `year - 1` and `quarter`. */
export function computeEuKorSummary(input: {
  enabled: boolean;
  countries: readonly string[];
  year: number;
  quarter: QuarterKey;
  startDate: FinanceDate;
  schemes: readonly VatSchemePeriod[];
  vatFiling: VatFiling | null;
  distanceSalesForeignThisYear: boolean;
  distanceSalesForeignPrevYear: boolean;
  thisYearLines: readonly RevenueThresholdLine[];
  previousYearLines: readonly RevenueThresholdLine[];
  quarterLines: readonly RevenueThresholdLine[];
}): EuKorSummary {
  const prevYear = input.year - 1;
  const prevYearEnd = `${String(prevYear).padStart(4, '0')}-12-31`;
  const prevYearStart = `${String(prevYear).padStart(4, '0')}-01-01`;
  const hasPreviousYear = input.startDate <= prevYearEnd;
  const previousYearComplete = input.startDate <= prevYearStart;

  const curr = countEuKorYear(input.thisYearLines, {
    schemes: input.schemes,
    vatFiling: input.vatFiling,
    euKorEnabled: input.enabled,
    distanceSalesForeign: input.distanceSalesForeignThisYear,
  });
  const prev = hasPreviousYear
    ? countEuKorYear(input.previousYearLines, {
        schemes: input.schemes,
        vatFiling: input.vatFiling,
        euKorEnabled: input.enabled,
        distanceSalesForeign: input.distanceSalesForeignPrevYear,
      })
    : null;
  const thisYearExceeded = curr.total > EU_KOR_TURNOVER_LIMIT_CENTS;
  const previousYearExceeded = prev !== null && prev.total > EU_KOR_TURNOVER_LIMIT_CENTS;

  const quarterReport = buildEuKorQuarterReport({
    quarter: input.quarter,
    lines: input.quarterLines,
    schemes: input.schemes,
    vatFiling: input.vatFiling,
    euKorEnabled: input.enabled,
    euKorCountries: input.countries,
    distanceSalesForeign: input.distanceSalesForeignThisYear,
  });

  return {
    enabled: input.enabled,
    countries: [...input.countries].sort(),
    effectiveSince: EU_KOR_EFFECTIVE_DATE,
    year: input.year,
    limit: EU_KOR_TURNOVER_LIMIT_CENTS,
    thisYear: curr.total,
    previousYear: prev ? prev.total : null,
    previousYearComplete,
    thisYearExceeded,
    previousYearExceeded,
    status: thresholdStatus(curr.total, previousYearExceeded, EU_KOR_TURNOVER_LIMIT_CENTS),
    crossingSale: curr.crossingSale,
    quarterReport,
  };
}

/**
 * Computes the net KOR-countable revenue amount of one pending draft on a `kor` day, and whether the draft already
 * charges Dutch VAT. Used by live `look` to catch the sale that pushes calendar-year KOR turnover above €20,000.
 */
export function korDraftSaleStats<
  Line extends { vatCode: VatCode | null; debit: number; credit: number; vatRate?: string | null },
>(
  lines: readonly Line[],
  accountOf: (line: Line) => VatAccountFacts | null | undefined,
): { saleAmount: number; taxed: boolean } {
  const amounts: number[] = [];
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
    if (code === null || code === 'review') continue;
    if (NL_KOR_ALWAYS_COUNTED_CODES.has(code) || code === 'none') {
      amounts.push(line.credit - line.debit);
    }
    if (vatTreatment(code, 'sale').vatDue !== null && code !== 'nl_private_use') {
      taxed = true;
    }
  }
  return { saleAmount: sumMinor(amounts), taxed };
}

/**
 * Live `look` check for a pending sales draft on a `kor` day: returns `{ code: 'kor_threshold_crossed', ... }` when
 * this draft pushes calendar-year KOR turnover strictly above €20,000 (the crossing sale itself must be taxed with
 * VAT and the dated KOR scheme ended on the day before, with the owner confirming).
 */
export function classifyKorCrossingDraft<
  Line extends { vatCode: VatCode | null; debit: number; credit: number; vatRate?: string | null },
>(input: {
  entryDate: FinanceDate;
  lines: readonly Line[];
  accountOf: (line: Line) => VatAccountFacts | null | undefined;
  /** Posted + earlier pending KOR turnover in `entryDate`'s calendar year before this draft. */
  turnoverBefore: number;
}): Extract<DraftLookReason, { code: 'kor_threshold_crossed' }> | null {
  const { saleAmount, taxed } = korDraftSaleStats(input.lines, input.accountOf);
  if (saleAmount <= 0) return null;
  const after = addMinor(input.turnoverBefore, saleAmount);
  if (after <= NL_KOR_TURNOVER_LIMIT_CENTS) return null;
  return {
    code: 'kor_threshold_crossed',
    turnoverBefore: input.turnoverBefore,
    saleAmount,
    limit: NL_KOR_TURNOVER_LIMIT_CENTS,
    effectiveFrom: input.entryDate,
    taxed,
  };
}

/**
 * Builds the calm Overview threshold notes for one EUR business: only thresholds that are relevant AND near (≥ 80%)
 * or exceeded appear, so businesses well within limits see no extra noise.
 */
export function buildOverviewThresholdNotes(input: {
  kor: KorTurnoverSummary;
  korRelevant: boolean;
  euKor: EuKorSummary;
  distanceSales: DistanceSalesSummary;
  icpGoods: {
    currentQuarter: QuarterKey;
    currentQuarterTotal: number;
    monthlyRequired: boolean;
    chosenCadence: 'month' | 'quarter' | 'year';
    crossingQuarter: IcpCrossingQuarter | null;
  };
}): OverviewThresholdNote[] {
  const notes: OverviewThresholdNote[] = [];

  if (input.korRelevant && input.kor.status !== 'ok') {
    notes.push({
      kind: 'kor',
      status: input.kor.status,
      amount: input.kor.thisYear,
      limit: input.kor.limit,
      year: input.kor.year,
      ...(input.kor.previousYearExceeded ? { previousYearExceeded: true } : {}),
      ...(input.kor.crossingSale
        ? {
            crossingDay: input.kor.crossingSale.entryDate,
            crossingEntryNumber: input.kor.crossingSale.entryNumber,
            crossingTaxed: input.kor.crossingSale.taxed,
          }
        : {}),
      ...(input.kor.korActiveOnCrossing ||
      (input.kor.korActiveToday && (input.kor.thisYearExceeded || input.kor.previousYearExceeded))
        ? { needsSchemeEnd: true }
        : {}),
    });
  }

  if (input.euKor.enabled && input.euKor.status !== 'ok') {
    notes.push({
      kind: 'eu_kor',
      status: input.euKor.status,
      amount: input.euKor.thisYear,
      limit: input.euKor.limit,
      year: input.euKor.year,
      ...(input.euKor.previousYearExceeded ? { previousYearExceeded: true } : {}),
      ...(input.euKor.crossingSale
        ? {
            crossingDay: input.euKor.crossingSale.entryDate,
            crossingEntryNumber: input.euKor.crossingSale.entryNumber,
            crossingTaxed: input.euKor.crossingSale.taxed,
          }
        : {}),
    });
  }

  if (!input.distanceSales.optedForeign && input.distanceSales.status !== 'ok') {
    notes.push({
      kind: 'distance_sales',
      status: input.distanceSales.status,
      amount: input.distanceSales.thisYear,
      limit: input.distanceSales.limit,
      year: input.distanceSales.year,
      ...(input.distanceSales.previousYearExceeded ? { previousYearExceeded: true } : {}),
      ...(input.distanceSales.crossingSale
        ? {
            crossingDay: input.distanceSales.crossingSale.entryDate,
            crossingEntryNumber: input.distanceSales.crossingSale.entryNumber,
            crossingTaxed: input.distanceSales.crossingSale.taxed,
          }
        : {}),
    });
  }

  if (input.icpGoods.chosenCadence !== 'month') {
    const icpStatus = thresholdStatus(
      input.icpGoods.currentQuarterTotal,
      input.icpGoods.monthlyRequired,
      NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS,
    );
    if (icpStatus !== 'ok') {
      notes.push({
        kind: 'icp_goods',
        status: icpStatus,
        amount: input.icpGoods.currentQuarterTotal,
        limit: NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS,
        quarter: input.icpGoods.currentQuarter,
      });
    }
  }

  return notes;
}

/**
 * Counts how many VAT thresholds are currently EXCEEDED and still unaddressed in the business's settings (for
 * Finance's Inbox alert — count only, never amounts).
 */
export function unaddressedExceededThresholdCount(notes: readonly OverviewThresholdNote[]): number {
  let count = 0;
  for (const n of notes) {
    if (n.status !== 'exceeded') continue;
    if (n.kind === 'kor' && !n.needsSchemeEnd) continue;
    count += 1;
  }
  return count;
}
