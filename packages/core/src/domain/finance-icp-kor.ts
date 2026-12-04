/**
 * Domain schemas for Finance's ICP listing (Opgaaf ICP) and VAT threshold counters (KOR €20,000, EU-KOR €100,000 and
 * its quarterly turnover report, EU distance sales €10,000, and ICP goods €50,000/quarter), with the live `look`
 * reasons of a KOR crossing. Kept in its own file so `finance.ts` stays under the file-size cap. Pure.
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

/**
 * What a revenue account holds, as the owner says in Settings → Accounts. It tells the VAT limits which turnover counts
 * (goods and digital services towards €10,000 for private customers elsewhere in the EU; rent and financial or insurance
 * services count for KOR when exempt) and what isn't a sale (interest, grants). Not said: the account's reference code
 * (RGS) tells what it can.
 */
export const RevenueKind = z.enum(['goods', 'services', 'digital_services', 'rent', 'financial', 'not_sale']);
export type RevenueKind = z.infer<typeof RevenueKind>;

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
  /** For ICP goods: the latest earlier quarter that passed €50,000, when that (not this quarter) set the note off. */
  exceededQuarter: QuarterKey.optional(),
  /** When the threshold was passed (this year's crossing sale, or last year's or an earlier quarter's). */
  passedOn: FinanceDate.optional(),
  /** Date of the sale that pushed turnover past the limit, when crossed in the current year. */
  crossingDay: FinanceDate.optional(),
  /** Journal entry number of the crossing sale, when already posted. */
  crossingEntryNumber: z.number().int().min(1).optional(),
  /** Whether every sales line of the posted crossing sale has its VAT treatment (VAT, 0%, reverse charge, exempt). */
  crossingTaxed: z.boolean().optional(),
  /** True when a dated KOR period is still open on or after the crossing day (owner can confirm ending KOR). */
  needsSchemeEnd: z.boolean().optional(),
});
export type OverviewThresholdNote = z.infer<typeof OverviewThresholdNote>;

// ---------------------------------------------------------------------------------------------------------------
// Live `look` reasons of a KOR crossing (from FINANCE_ICP_MINOR; part of `DraftLookReason`)
// ---------------------------------------------------------------------------------------------------------------

/**
 * A sales draft on a KOR day in the year KOR turnover passes €20,000: the crossing sale itself (`this`), a sale after
 * it (`after`), or an earlier-dated sale that makes a later booked sale the crossing (`later`). From the crossing sale
 * on, sales carry VAT: an untaxed `this` or `after` is never booked.
 */
export const KorThresholdCrossedReason = z.object({
  code: z.literal('kor_threshold_crossed'),
  /** Counted KOR turnover of the year before this draft, in date order. */
  turnoverBefore: MinorAmount,
  saleAmount: MinorAmount,
  limit: MinorAmount,
  /** The crossing sale's day: KOR ends the day before. */
  effectiveFrom: FinanceDate,
  /**
   * Whether every sales line of this draft has its VAT treatment under the normal rules (VAT, 0%, reverse charge, EU
   * goods, export, an exemption): such a sale can end KOR. One line without VAT holds the draft.
   */
  taxed: z.boolean(),
  crossing: z.enum(['this', 'after', 'later']),
  /** Journal entry number of the crossing sale when it is booked already (`after`, `later`). */
  crossingEntryNumber: z.number().int().min(1).optional(),
});
export type KorThresholdCrossedReason = z.infer<typeof KorThresholdCrossedReason>;

/**
 * A sales draft with a sales line without its VAT treatment dated on a standard VAT day on or after the day KOR ended:
 * that line needs its VAT, reverse charge, 0% or exemption before the draft can be booked.
 */
export const KorEndedNoVatReason = z.object({
  code: z.literal('kor_ended_no_vat'),
  /** The first day without KOR. */
  endedOn: FinanceDate,
});
export type KorEndedNoVatReason = z.infer<typeof KorEndedNoVatReason>;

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
  /** Exact net amount in EUR cents (credit notes within the same filing reduce it). */
  amount: MinorAmount,
  /** Rounded whole euros as reported on Opgaaf ICP. */
  amountWhole: z.number().int(),
  /** Number of journal lines combined into this customer row. */
  lineCount: z.number().int().min(1),
});
export type IcpCustomerRow = z.infer<typeof IcpCustomerRow>;

/** A credit for a supply listed in an earlier filing: reported as a correction of that filing's period. */
export const IcpCorrectionRow = IcpCustomerRow.extend({
  /** First and last day of the earlier filing it corrects. */
  correctsFrom: FinanceDate,
  correctsTo: FinanceDate,
});
export type IcpCorrectionRow = z.infer<typeof IcpCorrectionRow>;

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

/**
 * A box 3b line whose ICP day falls in another period than its booking day: goods go by the invoice date (at the
 * latest the 15th of the month after the supply), services by the day they were supplied.
 */
export const IcpTimingLine = z.object({
  lineId: FinanceLineId,
  entryId: FinanceEntryId,
  entryNumber: z.number().int().min(1),
  entryDate: FinanceDate,
  /** The day that decides its ICP period. */
  icpDate: FinanceDate,
  kind: IcpSupplyKind,
  counterpartyName: Text(200).nullable(),
  amount: MinorAmount,
});
export type IcpTimingLine = z.infer<typeof IcpTimingLine>;

/** One filing of the Opgaaf ICP: its first and last day and its due date. */
export const IcpFiling = z.object({
  kind: z.enum(['month', 'two_months', 'quarter', 'year']),
  from: FinanceDate,
  to: FinanceDate,
  /** Last day to file; null for a yearly filing whose permit date isn't entered yet. */
  due: FinanceDate.nullable(),
});
export type IcpFiling = z.infer<typeof IcpFiling>;

/** One filing in the crossing quarter when EU goods pass €50,000. */
export const IcpCrossingFiling = z.object({
  kind: z.enum(['month', 'two_months', 'quarter']),
  months: z.array(PeriodKey).min(1).max(3),
  due: FinanceDate,
});
export type IcpCrossingFiling = z.infer<typeof IcpCrossingFiling>;

/** Crossing-quarter schedule when EU goods pass €50,000 in a quarter. */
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

/** The yearly ICP permit for the period's year: the conditions the books show, and the date entered from it. */
export const IcpYearlyPermitCheck = z.object({
  hasPermit: z.boolean(),
  /** The day the permit counts from (null without one). */
  from: FinanceDate.nullable(),
  vatYearly: z.boolean(),
  turnoverOk: z.boolean(),
  euSuppliesOk: z.boolean(),
  totalTurnover: MinorAmount,
  euSuppliesTotal: MinorAmount,
  /** True when the conditions the books show pass (yearly VAT, ≤ €200,000 turnover, ≤ €15,000 EU supplies). */
  eligible: z.boolean(),
  /** The filing date entered from the permit, when it belongs to this period's year. */
  due: FinanceDate.nullable(),
  /** True when the permit applies to this year but no filing date for it was entered. */
  dateMissing: z.boolean(),
});
export type IcpYearlyPermitCheck = z.infer<typeof IcpYearlyPermitCheck>;

/** Cadence, filings, €50,000 goods check and yearly-permit status for an ICP report period. */
export const IcpCadenceInfo = z.object({
  /** Cadence chosen for this period (`quarter` when unset). */
  chosen: VatPeriod,
  /** Cadence that applies after the €50,000 goods rule and the yearly permit's conditions. */
  effective: VatPeriod,
  /** True when EU goods exceeded €50,000 in this quarter or any of the 4 previous quarters. */
  goodsMonthlyRequired: z.boolean(),
  /** Consecutive quarters at or below €50,000 still needed before quarterly goods ICP is allowed again (0 when allowed). */
  quartersUntilQuarterly: z.number().int().min(0).max(4),
  /** EU goods totals for the 4 previous quarters plus the target quarter(s), oldest first. */
  quarterlyHistory: z.array(IcpQuarterGoods).max(8),
  /** Non-null when this period lies in the quarter where EU goods first crossed €50,000. */
  crossingQuarter: IcpCrossingQuarter.nullable(),
  yearlyPermit: IcpYearlyPermitCheck,
  /** The filings this period's figures go in, in date order (empty when no ICP is filed for it, as under KOR). */
  filings: z.array(IcpFiling).max(12),
  /** True when this period is exactly one filing; false when its figures are for checking and go in `filings`. */
  periodIsFiling: z.boolean(),
  /** Due date when this period is one filing. */
  due: FinanceDate.nullable(),
  /** Where the due date comes from (`permit` = the date entered from the yearly permit). */
  dueSource: z.enum(['standard', 'permit']).nullable(),
});
export type IcpCadenceInfo = z.infer<typeof IcpCadenceInfo>;

/** Reconciliation of the ICP listing against box 3b of the Dutch VAT return for the same period. */
export const IcpBox3bMatch = z.object({
  box3bBase: MinorAmount,
  box3bWhole: z.number().int(),
  icpGoodsBase: MinorAmount,
  icpServicesBase: MinorAmount,
  /** Goods and services of this period (corrections apart). */
  icpTotalBase: MinorAmount,
  icpTotalWhole: z.number().int(),
  /** Corrections of earlier filings, signed. */
  icpCorrectionsBase: MinorAmount,
  unassignedBase: MinorAmount,
  /** Lines listed here but booked in another period, less lines booked here but listed in another period. */
  timingBase: MinorAmount,
  /** `icpTotalBase + icpCorrectionsBase - box3bBase`. */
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
  /** True when at least one EU supply or box 3b line exists in this period (no ICP filing is needed otherwise). */
  hasSupplies: z.boolean(),
  vatFiling: VatFiling.nullable(),
  vatScheme: VatPeriodScheme.nullable(),
  cadence: IcpCadenceInfo,
  goods: z.array(IcpCustomerRow),
  services: z.array(IcpCustomerRow),
  corrections: z.array(IcpCorrectionRow),
  issues: z.array(IcpLineIssue),
  /** Lines listed in this period though booked in another one. */
  listedHere: z.array(IcpTimingLine).max(100),
  /** Lines booked in this period but listed in another one. */
  listedElsewhere: z.array(IcpTimingLine).max(100),
  /** Service lines dated by their invoice because the document doesn't say when the service was supplied. */
  servicesDatedByInvoice: z.number().int().min(0),
  box3b: IcpBox3bMatch,
  /** True when goods or services exceed 100 rows (Mijn Belastingdienst Zakelijk portal limit per section). */
  overPortalRowLimit: z.boolean(),
});
export type IcpReport = z.infer<typeof IcpReport>;

// ---------------------------------------------------------------------------------------------------------------
// KOR (€20,000), EU-KOR (€100,000 + quarterly turnover report) & Distance sales (€10,000)
// ---------------------------------------------------------------------------------------------------------------

/** The booked sale that first pushed the year's counted turnover above a threshold. */
export const ThresholdCrossingSale = z.object({
  entryId: FinanceEntryId,
  entryNumber: z.number().int().min(1),
  entryDate: FinanceDate,
  amount: MinorAmount,
  /** Whether every sales line of this booked crossing sale has its VAT treatment (VAT, 0%, reverse charge, exempt). */
  taxed: z.boolean(),
});
export type ThresholdCrossingSale = z.infer<typeof ThresholdCrossingSale>;

/** One booking a threshold panel asks the owner to check. */
export const ThresholdBooking = z.object({
  entryId: FinanceEntryId,
  entryNumber: z.number().int().min(1),
  entryDate: FinanceDate,
  amount: MinorAmount,
});
export type ThresholdBooking = z.infer<typeof ThresholdBooking>;

/** Bookings a threshold panel lists for the owner: how many, their total, and the first 20 by date. */
export const ThresholdBookings = z.object({
  count: z.number().int().min(0),
  amount: MinorAmount,
  entries: z.array(ThresholdBooking).max(20),
  /** The accounts whose choice in Settings → Accounts (what the account holds) would settle these bookings. */
  accounts: z
    .array(z.object({ code: Text(20), name: Text(200) }))
    .max(20)
    .optional(),
});
export type ThresholdBookings = z.infer<typeof ThresholdBookings>;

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
  /** Exempt sales the books show are rent of property or financial or insurance services (`revenueAccountKind`), counted. */
  exemptCounted: ThresholdBookings,
  /**
   * Exempt sales whose kind the books can't tell, listed to check and not counted: rent of property and financial and
   * insurance services count, other exempt sales (care, lessons) don't. They never make a crossing on their own.
   */
  exemptToCheck: ThresholdBookings,
  /**
   * Income without VAT on an account that may not hold sales and doesn't say (a grant on other income), listed to
   * check: neither counted nor held for VAT.
   */
  incomeToCheck: ThresholdBookings,
  /** Sales taxed in another EU country or outside the EU (and private use), left out. */
  abroadExcluded: MinorAmount,
  /** Revenue without VAT that isn't a sale (on a day outside KOR, or interest and grants), left out. */
  noneOnStandardExcluded: MinorAmount,
  /** Sales without VAT on a standard VAT day on or after the day KOR ended: counted, and they need VAT. */
  needsVat: ThresholdBookings,
  /** Revenue lines without a VAT code, or marked to review. */
  toReview: ThresholdBookings,
  crossingSale: ThresholdCrossingSale.nullable(),
  /** True when the dated scheme on `crossingSale.entryDate` is still `kor` (owner needs to confirm ending KOR). */
  korActiveOnCrossing: z.boolean(),
  /** True when today's dated scheme is `kor`. */
  korActiveToday: z.boolean(),
  /** The first day without KOR, when a KOR period ended this year or last. */
  korEndedOn: FinanceDate.nullable(),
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
  /** True when EU-KOR applied on some day of this quarter (from its start date, never before 1 January 2025). */
  required: z.boolean(),
  total: MinorAmount,
  totalWhole: z.number().int(),
  rows: z.array(EuKorCountryRow),
  /** EU revenue lines Whombat can't place in a country (a service to an EU customer without a valid VAT id). */
  unknownCountryAmount: MinorAmount,
  unknownCountryLines: z.number().int().min(0),
});
export type EuKorQuarterReport = z.infer<typeof EuKorQuarterReport>;

/** EU-wide KOR summary (€100,000 across the EU since 1 Jan 2025, this year and last, plus quarterly turnover report). */
export const EuKorSummary = z.object({
  enabled: z.boolean(),
  countries: z.array(CountryCode),
  effectiveSince: FinanceDate,
  /** The day EU-KOR applies from for this business (never before 1 January 2025); null when it isn't on. */
  startsOn: FinanceDate.nullable(),
  year: z.number().int().min(1900).max(2999),
  limit: MinorAmount,
  thisYear: MinorAmount,
  previousYear: MinorAmount.nullable(),
  previousYearComplete: z.boolean(),
  thisYearExceeded: z.boolean(),
  previousYearExceeded: z.boolean(),
  status: VatThresholdStatus,
  crossingSale: ThresholdCrossingSale.nullable(),
  /** The quarters of `year` EU-KOR applied on some day of; their reports stay reachable after it ends. */
  appliedQuarters: z.array(QuarterKey).max(4),
  quarterReport: EuKorQuarterReport,
});
export type EuKorSummary = z.infer<typeof EuKorSummary>;

/** One EU destination country row in the €10,000 EU distance-sales counter. */
export const DistanceSalesCountryRow = z.object({
  country: CountryCode,
  amount: MinorAmount,
  lineCount: z.number().int().min(1),
});
export type DistanceSalesCountryRow = z.infer<typeof DistanceSalesCountryRow>;

/**
 * EU €10,000 counter: sales to private customers in other EU countries (a customer elsewhere in the EU without a VAT
 * id, whatever the VAT code). Sales the books can't place (an EU supply missing its VAT id, a service that counts only
 * when digital) are listed to check.
 */
export const DistanceSalesSummary = z.object({
  /** “I charge the customer's country's VAT” (today). */
  foreignVat: z.boolean(),
  /** “I chose that below €10,000” (today); a choice that lasts at least two years. */
  optedForeign: z.boolean(),
  /** The day that choice counts from, when it is on. */
  optedFrom: FinanceDate.nullable(),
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
  /** Sales to customers in another EU country without a VAT id that the books can't place: to check, not counted. */
  toCheck: ThresholdBookings,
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
