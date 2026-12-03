/**
 * Domain schemas for Finance's ICP listing (Opgaaf ICP) and VAT threshold counters (KOR €20,000, EU-KOR €100,000 and
 * its quarterly turnover report, EU distance sales €10,000, and ICP goods €50,000/quarter). Kept in its own file so
 * `finance.ts` stays under the file-size cap. Pure.
 */
import { z } from 'zod';
import {
  CountryCode,
  FinanceAdministrationId,
  FinanceCounterpartyId,
  FinanceDate,
  FinanceEntryId,
  FinanceLineId,
  MinorAmount,
  PeriodKey,
  VatFiling,
  VatPeriod,
  VatPeriodScheme,
} from './finance-types.js';

const Text = (max: number) => z.string().max(max);

/** A calendar quarter (`2027-Q1`). */
export const QuarterKey = z.string().regex(/^\d{4}-Q[1-4]$/);
export type QuarterKey = z.infer<typeof QuarterKey>;

/** Threshold progress state against a Dutch/EU calendar-year or quarterly VAT threshold. */
export const VatThresholdStatus = z.enum(['ok', 'near', 'exceeded']);
export type VatThresholdStatus = z.infer<typeof VatThresholdStatus>;

/** Which VAT threshold a note on the Overview refers to. */
export const VatThresholdKind = z.enum(['kor', 'eu_kor', 'distance_sales', 'icp_goods']);
export type VatThresholdKind = z.infer<typeof VatThresholdKind>;

/**
 * Compact threshold alert shown on the Overview card when a business nears or passes a VAT threshold (omitted below
 * `FINANCE_ICP_MINOR`). Never sent to Inbox items or pushes (Inbox carries counts only).
 */
export const OverviewThresholdNote = z.object({
  kind: VatThresholdKind,
  status: z.enum(['near', 'exceeded']),
  /** Counted turnover in EUR cents for the active year or quarter. */
  amount: MinorAmount,
  /** Statutory limit in EUR cents (€20,000 / €100,000 / €10,000 / €50,000). */
  limit: MinorAmount,
  /** Calendar year for annual limits (KOR, EU-KOR, distance sales). */
  year: z.number().int().min(1900).max(2999).optional(),
  /** Calendar quarter for quarterly limits (ICP goods €50,000). */
  quarter: QuarterKey.optional(),
  /** True when the previous calendar year already exceeded this annual threshold. */
  previousYearExceeded: z.boolean().optional(),
  /** Date of the sale that pushed turnover past the limit, when crossed in the current year. */
  crossingDay: FinanceDate.optional(),
  /** Journal entry number of the crossing sale, when already posted. */
  crossingEntryNumber: z.number().int().min(1).optional(),
  /** Whether the posted crossing sale already charged VAT. */
  crossingTaxed: z.boolean().optional(),
  /** True when a dated KOR period is still open on or after the crossing day (owner can confirm ending KOR). */
  needsSchemeEnd: z.boolean().optional(),
});
export type OverviewThresholdNote = z.infer<typeof OverviewThresholdNote>;

// ---------------------------------------------------------------------------------------------------------------
// ICP listing (Opgaaf ICP)
// ---------------------------------------------------------------------------------------------------------------

export const IcpSupplyKind = z.enum(['goods', 'services']);
export type IcpSupplyKind = z.infer<typeof IcpSupplyKind>;

/** One EU customer row in the ICP listing (goods and services kept apart, grouped by normalized EU VAT id). */
export const IcpCustomerRow = z.object({
  /** Normalized EU customer VAT id (e.g. `DE123456789`, `EL123456789`, `XI123456789`). */
  vatId: Text(24),
  /** Two-letter VAT country prefix (`DE`, `BE`, `EL`, `XI`, …). */
  countryCode: z.string().regex(/^[A-Z]{2}$/),
  /** Customer VAT number without its two-letter country prefix (as entered beside the country code on the form). */
  vatNumber: Text(22),
  counterpartyId: FinanceCounterpartyId.nullable(),
  counterpartyName: Text(200).nullable(),
  kind: IcpSupplyKind,
  /** Exact net amount in EUR cents (credit notes reduce the total). */
  amount: MinorAmount,
  /** Rounded whole euros as reported on Opgaaf ICP. */
  amountWhole: z.number().int(),
  /** Number of journal lines combined into this customer row. */
  lineCount: z.number().int().min(1),
});
export type IcpCustomerRow = z.infer<typeof IcpCustomerRow>;

/** Why a box 3b line could not be placed on a customer row of the ICP listing. */
export const IcpIssueReason = z.enum(['missing_vat_id', 'invalid_eu_vat_id', 'xi_service_not_eu']);
export type IcpIssueReason = z.infer<typeof IcpIssueReason>;

export const IcpLineIssue = z.object({
  lineId: FinanceLineId,
  entryId: FinanceEntryId,
  entryNumber: z.number().int().min(1),
  entryDate: FinanceDate,
  kind: IcpSupplyKind,
  counterpartyId: FinanceCounterpartyId.nullable(),
  counterpartyName: Text(200).nullable(),
  vatId: Text(40).nullable(),
  amount: MinorAmount,
  reason: IcpIssueReason,
});
export type IcpLineIssue = z.infer<typeof IcpLineIssue>;

/** One filing in the crossing quarter when EU goods pass €50,000 (shown for guidance, never auto-split). */
export const IcpCrossingFiling = z.object({
  kind: z.enum(['month', 'two_months', 'quarter']),
  months: z.array(PeriodKey).min(1).max(3),
  due: FinanceDate,
});
export type IcpCrossingFiling = z.infer<typeof IcpCrossingFiling>;

/** Crossing-quarter rule when EU goods pass €50,000 in a quarter (Belastingdienst rule shown, not computed). */
export const IcpCrossingQuarter = z.object({
  quarter: QuarterKey,
  crossedInMonth: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  goodsTotal: MinorAmount,
  filings: z.array(IcpCrossingFiling).min(1).max(3),
});
export type IcpCrossingQuarter = z.infer<typeof IcpCrossingQuarter>;

/** One quarter's EU goods supply total in the €50,000 cadence window (current + 4 previous quarters). */
export const IcpQuarterGoods = z.object({
  quarter: QuarterKey,
  total: MinorAmount,
  exceeded: z.boolean(),
});
export type IcpQuarterGoods = z.infer<typeof IcpQuarterGoods>;

/** Quantitative checks for the Dutch Belastingdienst yearly ICP permit conditions. */
export const IcpYearlyPermitCheck = z.object({
  hasPermit: z.boolean(),
  vatYearly: z.boolean(),
  turnoverOk: z.boolean(),
  euSuppliesOk: z.boolean(),
  totalTurnover: MinorAmount,
  euSuppliesTotal: MinorAmount,
  /** True when the book-checkable conditions pass (yearly VAT, ≤ €200,000 turnover, ≤ €15,000 EU supplies). */
  eligible: z.boolean(),
});
export type IcpYearlyPermitCheck = z.infer<typeof IcpYearlyPermitCheck>;

/** Cadence, due date, €50,000 goods check and yearly-permit status for an ICP report period. */
export const IcpCadenceInfo = z.object({
  /** Configured cadence (`quarter` when unset). */
  chosen: VatPeriod,
  /** Effective cadence after applying the €50,000 goods rule and yearly permit requirement. */
  effective: VatPeriod,
  /** True when EU goods exceeded €50,000 in this quarter or any of the 4 previous quarters. */
  goodsMonthlyRequired: z.boolean(),
  /** Consecutive quarters at or below €50,000 still needed before quarterly goods ICP is allowed again (0 when allowed). */
  quartersUntilQuarterly: z.number().int().min(0).max(4),
  /** EU goods totals for the 4 previous quarters plus the target quarter(s), oldest first. */
  quarterlyHistory: z.array(IcpQuarterGoods).max(8),
  /** Non-null when this period lies in the quarter where EU goods first crossed €50,000 (shown, not computed). */
  crossingQuarter: IcpCrossingQuarter.nullable(),
  yearlyPermit: IcpYearlyPermitCheck,
  /** Filing due date for this period (null when the period does not fit the cadence or yearly has no permit). */
  due: FinanceDate.nullable(),
  /** Where the due date came from (`permit` = date entered from permit, `permit_default` = 31 Jan standard yearly). */
  dueSource: z.enum(['standard', 'permit', 'permit_default']).nullable(),
});
export type IcpCadenceInfo = z.infer<typeof IcpCadenceInfo>;

/** Reconciliation of the ICP listing against box 3b of the Dutch VAT return for the same period. */
export const IcpBox3bMatch = z.object({
  box3bBase: MinorAmount,
  box3bWhole: z.number().int(),
  icpGoodsBase: MinorAmount,
  icpServicesBase: MinorAmount,
  icpTotalBase: MinorAmount,
  icpTotalWhole: z.number().int(),
  unassignedBase: MinorAmount,
  /** `icpTotalBase - box3bBase` (0 when every box 3b line has a valid EU customer VAT id). */
  differenceCents: MinorAmount,
  /** `icpTotalWhole - box3bWhole` (whole-euro rounding difference, if any). */
  roundingDifferenceWhole: z.number().int(),
  matchesBox3b: z.boolean(),
});
export type IcpBox3bMatch = z.infer<typeof IcpBox3bMatch>;

/** Complete ICP listing report (`finance.reportsIcp`). */
export const IcpReport = z.object({
  administrationId: FinanceAdministrationId,
  period: PeriodKey,
  from: FinanceDate,
  to: FinanceDate,
  closed: z.boolean(),
  /** True when at least one EU supply or box 3b line exists in this period (no nil ICP filing is needed otherwise). */
  hasSupplies: z.boolean(),
  vatFiling: VatFiling.nullable(),
  vatScheme: VatPeriodScheme.nullable(),
  cadence: IcpCadenceInfo,
  goods: z.array(IcpCustomerRow),
  services: z.array(IcpCustomerRow),
  issues: z.array(IcpLineIssue),
  box3b: IcpBox3bMatch,
  /** True when goods or services exceed 100 rows (Mijn Belastingdienst Zakelijk portal limit per section). */
  overPortalRowLimit: z.boolean(),
});
export type IcpReport = z.infer<typeof IcpReport>;

// ---------------------------------------------------------------------------------------------------------------
// KOR (€20,000), EU-KOR (€100,000 + quarterly turnover report) & Distance sales (€10,000)
// ---------------------------------------------------------------------------------------------------------------

/** The posted sales entry that first pushed cumulative calendar-year turnover above a threshold. */
export const ThresholdCrossingSale = z.object({
  entryId: FinanceEntryId,
  entryNumber: z.number().int().min(1),
  entryDate: FinanceDate,
  amount: MinorAmount,
  /** Whether this posted crossing entry already charged VAT. */
  taxed: z.boolean(),
});
export type ThresholdCrossingSale = z.infer<typeof ThresholdCrossingSale>;

/** National KOR turnover counter (€20,000 per calendar year, this year and last). */
export const KorTurnoverSummary = z.object({
  year: z.number().int().min(1900).max(2999),
  limit: MinorAmount,
  thisYear: MinorAmount,
  /** Previous calendar year's counted KOR turnover; null when books started after the previous year ended. */
  previousYear: MinorAmount.nullable(),
  /** True when books cover the entire previous calendar year (`startDate <= (year-1)-01-01`). */
  previousYearComplete: z.boolean(),
  thisYearExceeded: z.boolean(),
  previousYearExceeded: z.boolean(),
  status: VatThresholdStatus,
  /** Exempt (`nl_exempt`) revenue excluded by default (real estate, financial and insurance still count — check). */
  exemptExcluded: MinorAmount,
  /** EU B2B services (`eu_services`) excluded from NL KOR (taxed in the customer's EU country). */
  foreignEuExcluded: MinorAmount,
  /** Non-EU services (`non_eu_services`) excluded from NL KOR. */
  outsideEuExcluded: MinorAmount,
  /** Revenue coded `none` on standard-VAT days (excluded; check used business assets vs taxable sales). */
  noneOnStandardExcluded: MinorAmount,
  /** Revenue lines in the year with `review` or missing VAT code. */
  toReviewCount: z.number().int().min(0),
  crossingSale: ThresholdCrossingSale.nullable(),
  /** True when the dated scheme on `crossingSale.entryDate` is still `kor` (owner needs to confirm ending KOR). */
  korActiveOnCrossing: z.boolean(),
  /** True when today's dated scheme is `kor`. */
  korActiveToday: z.boolean(),
});
export type KorTurnoverSummary = z.infer<typeof KorTurnoverSummary>;

/** One EU member state row in the EU-KOR quarterly turnover report (Opgaaf kwartaalomzet EU-KOR). */
export const EuKorCountryRow = z.object({
  country: CountryCode,
  /** True when this country is listed in the business's `euKorCountries` (or NL when national KOR is active). */
  inEuKor: z.boolean(),
  amount: MinorAmount,
  amountWhole: z.number().int(),
  lineCount: z.number().int().min(0),
});
export type EuKorCountryRow = z.infer<typeof EuKorCountryRow>;

/** Quarterly turnover report required for EU-KOR participants (even at €0; due within 1 month after the quarter). */
export const EuKorQuarterReport = z.object({
  quarter: QuarterKey,
  from: FinanceDate,
  to: FinanceDate,
  due: FinanceDate,
  total: MinorAmount,
  totalWhole: z.number().int(),
  rows: z.array(EuKorCountryRow),
  /** EU-coded revenue lines whose customer country could not be determined. */
  unknownCountryAmount: MinorAmount,
  unknownCountryLines: z.number().int().min(0),
});
export type EuKorQuarterReport = z.infer<typeof EuKorQuarterReport>;

/** EU-wide KOR summary (€100,000 across the EU since 1 Jan 2025, this year and last, plus quarterly turnover report). */
export const EuKorSummary = z.object({
  enabled: z.boolean(),
  countries: z.array(CountryCode),
  effectiveSince: FinanceDate,
  year: z.number().int().min(1900).max(2999),
  limit: MinorAmount,
  thisYear: MinorAmount,
  previousYear: MinorAmount.nullable(),
  previousYearComplete: z.boolean(),
  thisYearExceeded: z.boolean(),
  previousYearExceeded: z.boolean(),
  status: VatThresholdStatus,
  crossingSale: ThresholdCrossingSale.nullable(),
  quarterReport: EuKorQuarterReport,
});
export type EuKorSummary = z.infer<typeof EuKorSummary>;

/** One EU destination country row in the €10,000 EU distance-sales / digital-services counter. */
export const DistanceSalesCountryRow = z.object({
  country: CountryCode,
  amount: MinorAmount,
  lineCount: z.number().int().min(1),
});
export type DistanceSalesCountryRow = z.infer<typeof DistanceSalesCountryRow>;

/** EU €10,000 distance-sales and digital-services threshold summary (to non-VAT-filing EU customers). */
export const DistanceSalesSummary = z.object({
  optedForeign: z.boolean(),
  year: z.number().int().min(1900).max(2999),
  limit: MinorAmount,
  thisYear: MinorAmount,
  previousYear: MinorAmount.nullable(),
  previousYearComplete: z.boolean(),
  thisYearExceeded: z.boolean(),
  previousYearExceeded: z.boolean(),
  status: VatThresholdStatus,
  crossingSale: ThresholdCrossingSale.nullable(),
  byCountry: z.array(DistanceSalesCountryRow),
});
export type DistanceSalesSummary = z.infer<typeof DistanceSalesSummary>;

/** Combined VAT thresholds report (`finance.reportsThresholds`). */
export const VatThresholdsReport = z.object({
  administrationId: FinanceAdministrationId,
  year: z.number().int().min(1900).max(2999),
  quarter: QuarterKey,
  asOf: FinanceDate,
  kor: KorTurnoverSummary,
  euKor: EuKorSummary,
  distanceSales: DistanceSalesSummary,
  icpGoods: z.object({
    limit: MinorAmount,
    currentQuarter: QuarterKey,
    currentQuarterTotal: MinorAmount,
    previousQuarters: z.array(IcpQuarterGoods).max(4),
    status: VatThresholdStatus,
    crossingQuarter: IcpCrossingQuarter.nullable(),
  }),
});
export type VatThresholdsReport = z.infer<typeof VatThresholdsReport>;
