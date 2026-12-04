/**
 * Dutch ICP listing (Opgaaf intracommunautaire prestaties / Opgaaf ICP): EU customer VAT ids, goods and services
 * apart and matched to VAT return box 3b, the period each supply belongs to, the filings and their due dates (with
 * the €50,000 quarterly EU goods threshold and its crossing quarter), corrections of earlier filings, and the yearly
 * permit. Pure.
 *
 * Belastingdienst pages (read 2026-12-04):
 * - Opgaaf ICP: https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/zakendoen_met_het_buitenland/goederen_en_diensten_naar_andere_eu_landen/opgaaf_icp/opgaaf_icp
 *   “Intracommunautaire leveringen geeft u aan in het tijdvak van de factuurdatum.” “Intracommunautaire diensten
 *   geeft u aan in het tijdvak waarin u de dienst hebt geleverd.” A mistake in an earlier filing is corrected in a
 *   later one, with the period it concerns. No filing is needed for a period without EU supplies.
 * - Facturen maken: the invoice for a supply to another EU country goes out at the latest on the 15th day of the month
 *   after the supply, so a goods supply counts in the period of its invoice date, at the latest that 15th.
 * - Tijdvak opgaaf ICP: https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/zakendoen_met_het_buitenland/goederen_en_diensten_naar_andere_eu_landen/opgaaf_icp/tijdvak_opgaaf_icp/tijdvak_opgaaf_icp
 *   Monthly is always allowed. Quarterly for goods only when EU goods stayed at or below €50,000 in this quarter and
 *   each of the 4 before it. Passing €50,000 in month 1: three monthly filings; in month 2: months 1 and 2 together,
 *   then month 3; in month 3: the whole quarter, then monthly. Quarterly again after 4 quarters in a row at or below
 *   €50,000. Services have no threshold; a filing with goods and services follows the goods rules. Each filing is due
 *   within a month after its period.
 * - Toestemming jaaropgaaf ICP: https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/zakendoen_met_het_buitenland/goederen_en_diensten_naar_andere_eu_landen/opgaaf_icp/tijdvak_opgaaf_icp/toestemming_aanvragen_voor_jaaropgaaf_icp
 *   A written permit; yearly VAT return; turnover ≤ €200,000; EU goods and services ≤ €15,000 a year; no new means of
 *   transport to other EU countries; no sign of VAT fraud. A business that no longer meets them tells the tax office
 *   in writing. The permit names its filing date; it applies from the year it is granted for.
 * - Northern Ireland (`XI`) counts as EU for goods only; Greece uses `EL`. Mijn Belastingdienst Zakelijk accepts at
 *   most 100 rows per section (Toelichting ICP 2026, read 2026-12-03).
 */
import type {
  FinanceDate,
  IcpBox3bMatch,
  IcpCadenceInfo,
  IcpCorrectionRow,
  IcpCrossingFiling,
  IcpCrossingQuarter,
  IcpCustomerRow,
  IcpFiling,
  IcpIssueReason,
  IcpLineIssue,
  IcpQuarterGoods,
  IcpSupplyKind,
  IcpTimingLine,
  IcpYearlyPermitCheck,
  PeriodKey,
  QuarterKey,
  VatPeriod,
  VatPeriodScheme,
} from '../domain/finance.js';
import { addMinor, sumMinor } from './money.js';
import { addMonths, dateOf, monthsOfPeriod, periodKind, periodRange } from './periods.js';
import { hasVatNumberFormat } from './vat-id-format.js';
import { isNoVatScheme } from './vat-scheme.js';

/** Quarterly EU goods supply limit (€50,000) above which monthly ICP is required (belastingdienst.nl, read 2026-12-04). */
export const NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS = 5_000_000;

/** Yearly ICP permit total turnover limit (€200,000 excl. VAT; belastingdienst.nl, read 2026-12-04). */
export const NL_ICP_YEARLY_TOTAL_TURNOVER_LIMIT_CENTS = 20_000_000;

/** Yearly ICP permit EU goods + services limit (€15,000 excl. VAT; belastingdienst.nl, read 2026-12-04). */
export const NL_ICP_YEARLY_EU_SUPPLIES_LIMIT_CENTS = 1_500_000;

/** Maximum rows per section in Mijn Belastingdienst Zakelijk's ICP form (Toelichting ICP 2026 p. 4, read 2026-12-03). */
export const NL_ICP_PORTAL_MAX_ROWS = 100;

/** Number of previous quarters checked for the €50,000 EU goods cadence rule (belastingdienst.nl, read 2026-12-04). */
export const NL_ICP_LOOKBACK_QUARTERS = 4;

/** Day of the month after a supply by which its invoice must be issued (belastingdienst.nl, read 2026-12-04). */
export const NL_EU_INVOICE_LATEST_DAY = 15;

/** Timing lines a report lists at most in each direction. */
const MAX_TIMING_LINES = 100;

/**
 * Valid EU VAT id two-letter prefixes for other EU member states (excluding `NL`; Greece uses `EL`).
 * Northern Ireland (`XI`) is valid for goods only and handled separately.
 */
export const OTHER_EU_VAT_PREFIXES: ReadonlySet<string> = new Set([
  'AT',
  'BE',
  'BG',
  'CY',
  'CZ',
  'DE',
  'DK',
  'EE',
  'EL',
  'ES',
  'FI',
  'FR',
  'HR',
  'HU',
  'IE',
  'IT',
  'LT',
  'LU',
  'LV',
  'MT',
  'PL',
  'PT',
  'RO',
  'SE',
  'SI',
  'SK',
]);

/** Normalizes a VAT id for ICP grouping: uppercase, without spaces, dots or dashes. */
export function normalizeEuVatId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.toUpperCase().replace(/[\s.-]/g, '');
  return cleaned.length > 0 ? cleaned : null;
}

export type IcpVatIdCheck =
  | { ok: true; vatId: string; countryCode: string; vatNumber: string }
  | { ok: false; reason: IcpIssueReason; vatId: string | null };

/**
 * Whether a customer VAT id can appear on a Dutch Opgaaf ICP row for `kind`: another EU member state's prefix (`XI`
 * for goods only) with that country's national format. It checks the format, not whether the number is registered.
 */
export function checkIcpCustomerVatId(raw: string | null | undefined, kind: IcpSupplyKind): IcpVatIdCheck {
  const vatId = normalizeEuVatId(raw);
  if (!vatId) return { ok: false, reason: 'missing_vat_id', vatId: null };
  const countryCode = vatId.slice(0, 2);
  const vatNumber = vatId.slice(2);
  if (countryCode === 'XI' && kind === 'services') return { ok: false, reason: 'xi_service_not_eu', vatId };
  if (countryCode !== 'XI' && !OTHER_EU_VAT_PREFIXES.has(countryCode)) {
    return { ok: false, reason: 'invalid_eu_vat_id', vatId };
  }
  if (!hasVatNumberFormat(countryCode, vatNumber)) return { ok: false, reason: 'invalid_eu_vat_id', vatId };
  return { ok: true, vatId, countryCode, vatNumber };
}

/** Whether a VAT id has the format of another EU member state's VAT id (a business customer, not a private one). */
export function isOtherEuVatId(raw: string | null | undefined): boolean {
  return checkIcpCustomerVatId(raw, 'goods').ok;
}

/** Rounds cents to whole euros half-away-from-zero (symmetrical for credit notes, avoiding `-0`). */
export function roundIcpWholeEuros(cents: number): number {
  const rounded = cents < 0 ? -Math.round(-cents / 100) : Math.round(cents / 100);
  return rounded === 0 ? 0 : rounded;
}

/** Shifts a quarter key `YYYY-Q[1-4]` by `delta` quarters (negative for earlier quarters). */
export function shiftQuarter(quarter: QuarterKey, delta: number): QuarterKey {
  const m = /^(\d{4})-Q([1-4])$/.exec(quarter);
  if (!m) throw new RangeError('not a quarter');
  const index = Number(m[1]) * 4 + (Number(m[2]) - 1) + delta;
  const year = Math.floor(index / 4);
  const q = (index % 4) + 1;
  return `${String(year).padStart(4, '0')}-Q${q}`;
}

/** The `count` quarters immediately preceding `quarter`, oldest first. */
export function previousQuartersOf(quarter: QuarterKey, count = NL_ICP_LOOKBACK_QUARTERS): QuarterKey[] {
  const out: QuarterKey[] = [];
  for (let i = count; i >= 1; i -= 1) out.push(shiftQuarter(quarter, -i));
  return out;
}

/** The quarter a month or quarter key belongs to (for a year key, its fourth quarter). */
export function quarterOfPeriod(period: PeriodKey): QuarterKey {
  const kind = periodKind(period);
  if (kind === 'quarter') return period as QuarterKey;
  if (kind === 'month') {
    const year = period.slice(0, 4);
    const month = Number(period.slice(5, 7));
    return `${year}-Q${Math.ceil(month / 3)}`;
  }
  if (kind === 'year') return `${period}-Q4`;
  throw new RangeError('not a period');
}

/** The quarter a day falls in. */
export function quarterOfDay(day: FinanceDate): QuarterKey {
  return quarterOfPeriod(day.slice(0, 7) as PeriodKey);
}

/** Last day of the calendar month immediately after `month` (`YYYY-MM`). */
function endOfMonthAfter(month: PeriodKey): FinanceDate {
  return periodRange(addMonths(month, 1)).to;
}

/**
 * The last day to file a monthly, two-monthly or quarterly Opgaaf ICP: the last day of the month after its last
 * month. A yearly filing has no standard date: its permit names it (`icpPermitDueFor`).
 */
export function icpDueDate(period: PeriodKey): FinanceDate | null {
  const kind = periodKind(period);
  if (kind === null) throw new RangeError('not a period');
  if (kind === 'year') return null;
  return endOfMonthAfter(periodRange(period).to.slice(0, 7) as PeriodKey);
}

/**
 * The yearly filing's date for `year`, from the dates entered from the permit (in the order they were entered): the
 * latest one in the year after `year` belongs to it, whenever it was entered (Whombat never moves an entered date to
 * another year, nor makes one up).
 */
export function icpPermitDueFor(
  year: number,
  entered: FinanceDate | null | readonly (FinanceDate | null)[],
): FinanceDate | null {
  const list = Array.isArray(entered) ? entered : [entered];
  let out: FinanceDate | null = null;
  for (const d of list) if (d && Number(d.slice(0, 4)) === year + 1) out = d;
  return out;
}

/**
 * The day an EU goods line counts on for the €50,000 cadence: its own ICP day, or for a credit of a supply the day of
 * that supply, so a correction counts against the filing it amends and never hides a monthly filing (the listing still
 * shows it in the period it was booked, box 3b too).
 */
export function icpGoodsCadenceDay(line: {
  amount: number;
  invoiceDate: FinanceDate;
  supplyDate: FinanceDate | null;
  credits: { invoiceDate: FinanceDate; supplyDate: FinanceDate | null } | null;
}): FinanceDate {
  const source = line.amount < 0 && line.credits ? line.credits : line;
  return icpSupplyDay({ kind: 'goods', invoiceDate: source.invoiceDate, supplyDate: source.supplyDate }).day;
}

/**
 * The day that decides a supply's ICP period (belastingdienst.nl, read 2026-12-04): goods go by the invoice date, at
 * the latest the 15th of the month after the supply; services by the day they were supplied. A service whose document
 * doesn't say when it was supplied goes by its invoice date and is counted for the owner to check.
 */
export function icpSupplyDay(input: {
  kind: IcpSupplyKind;
  invoiceDate: FinanceDate;
  supplyDate: FinanceDate | null;
}): { day: FinanceDate; datedByInvoice: boolean } {
  if (input.kind === 'services') {
    return input.supplyDate
      ? { day: input.supplyDate, datedByInvoice: false }
      : { day: input.invoiceDate, datedByInvoice: true };
  }
  if (!input.supplyDate) return { day: input.invoiceDate, datedByInvoice: false };
  const next = addMonths(input.supplyDate.slice(0, 7) as PeriodKey, 1);
  const latest = dateOf(Number(next.slice(0, 4)), Number(next.slice(5, 7)), NL_EU_INVOICE_LATEST_DAY);
  const day = latest && input.invoiceDate > latest ? latest : input.invoiceDate;
  return { day, datedByInvoice: false };
}

/**
 * The crossing quarter's filings when EU goods pass €50,000 in a quarter (belastingdienst.nl, read 2026-12-04), or
 * null when the quarter stays at or below it.
 */
export function crossingQuarterFilings(
  quarter: QuarterKey,
  monthlyTotals: readonly [number, number, number],
): IcpCrossingQuarter | null {
  const months = monthsOfPeriod(quarter) as [PeriodKey, PeriodKey, PeriodKey];
  const [m1, m2, m3] = monthlyTotals;
  const total = sumMinor([m1, m2, m3]);
  if (total <= NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS) return null;

  let crossedInMonth: 1 | 2 | 3;
  let filings: IcpCrossingFiling[];
  if (m1 > NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS) {
    crossedInMonth = 1;
    filings = months.map((m) => ({ kind: 'month' as const, months: [m], due: endOfMonthAfter(m) }));
  } else if (addMinor(m1, m2) > NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS) {
    crossedInMonth = 2;
    filings = [
      { kind: 'two_months', months: [months[0], months[1]], due: endOfMonthAfter(months[1]) },
      { kind: 'month', months: [months[2]], due: endOfMonthAfter(months[2]) },
    ];
  } else {
    crossedInMonth = 3;
    filings = [
      { kind: 'quarter', months: [months[0], months[1], months[2]], due: endOfMonthAfter(months[2]) },
    ];
  }

  return { quarter, crossedInMonth, goodsTotal: total, filings };
}

/**
 * The ICP settings that applied in a quarter, read on its first day from the dated history: a change takes effect
 * from the start of a filing period.
 */
export interface IcpQuarterSettings {
  chosen: VatPeriod | null;
  vatPeriod: VatPeriod;
  yearlyPermit: boolean;
  yearlyPermitDue: FinanceDate | null;
  /** Every filing date entered from the permit, in the order entered (the one for a year is found among them). */
  yearlyPermitDuesEntered?: readonly FinanceDate[] | undefined;
  /** The day the permit counts from (null when it applied from the start). */
  yearlyPermitFrom: FinanceDate | null;
}

export interface IcpCadenceInput {
  period: PeriodKey;
  /** The settings of each quarter. */
  settingsFor: (quarter: QuarterKey) => IcpQuarterSettings;
  periodScheme: VatPeriodScheme | null;
  /** EU goods supplies (cents) per calendar month `YYYY-MM` by ICP day, covering the target quarter(s) and 4 before. */
  goodsByMonth: ReadonlyMap<PeriodKey, number>;
  /** Total calendar-year turnover excl. VAT (cents) for the period's year, for the €200,000 yearly-permit check. */
  yearlyTotalTurnover: number;
  /** Total calendar-year EU goods + services (cents) for the period's year, for the €15,000 yearly-permit check. */
  yearlyEuSupplies: number;
  /**
   * Whether the yearly choice and the permit hold on every day of `year` (a permit covers a whole year or nothing);
   * by default, on the first day of each of its quarters.
   */
  yearlyThroughout?: ((year: number) => boolean) | undefined;
  /** Whether the VAT returns are yearly on every day of `year`; by default, on the first day of each of its quarters. */
  vatYearlyThroughout?: ((year: number) => boolean) | undefined;
}

function filingOf(kind: IcpFiling['kind'], months: readonly PeriodKey[], due: FinanceDate | null): IcpFiling {
  const first = months[0] as PeriodKey;
  const last = months[months.length - 1] as PeriodKey;
  return { kind, from: periodRange(first).from, to: periodRange(last).to, due };
}

/**
 * Evaluates the ICP cadence of a month, quarter or year: the €50,000 goods lookback, the crossing quarter, the yearly
 * permit, and the filings the period's figures go in. A period that is one filing gets that filing's due date; a
 * month inside a quarterly filing (or a quarter filed in parts) shows its figures for checking and names its filings.
 */
export function evaluateIcpCadence(input: IcpCadenceInput): IcpCadenceInfo {
  const kind = periodKind(input.period);
  if (kind === null) throw new RangeError('not a period');
  const { from, to } = periodRange(input.period);
  const year = Number(input.period.slice(0, 4));

  const targetQuarters: QuarterKey[] =
    kind === 'year'
      ? (['Q1', 'Q2', 'Q3', 'Q4'].map((q) => `${input.period}-${q}`) as QuarterKey[])
      : [quarterOfPeriod(input.period)];
  const firstTarget = targetQuarters[0] as QuarterKey;
  const lastTarget = targetQuarters[targetQuarters.length - 1] as QuarterKey;
  const allQuarters: QuarterKey[] = [
    ...previousQuartersOf(firstTarget, NL_ICP_LOOKBACK_QUARTERS),
    ...targetQuarters,
  ];

  const monthlyOf = (q: QuarterKey): [number, number, number] => {
    const ms = monthsOfPeriod(q) as [PeriodKey, PeriodKey, PeriodKey];
    return [
      input.goodsByMonth.get(ms[0]) ?? 0,
      input.goodsByMonth.get(ms[1]) ?? 0,
      input.goodsByMonth.get(ms[2]) ?? 0,
    ];
  };
  const quarterlyHistory: IcpQuarterGoods[] = allQuarters.map((q) => {
    const total = sumMinor(monthlyOf(q));
    return { quarter: q, total, exceeded: total > NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS };
  });
  const exceeded = new Map(quarterlyHistory.map((q) => [q.quarter, q.exceeded]));
  // Monthly from the quarter after one that passed €50,000, until 4 quarters in a row stay at or below it.
  const monthlyBecauseEarlier = (q: QuarterKey) =>
    previousQuartersOf(q, NL_ICP_LOOKBACK_QUARTERS).some((p) => exceeded.get(p) === true);

  const lookbackExceeded = monthlyBecauseEarlier(firstTarget);
  const goodsMonthlyRequired = lookbackExceeded || targetQuarters.some((q) => exceeded.get(q) === true);

  let crossingQuarter: IcpCrossingQuarter | null = null;
  for (const q of targetQuarters) {
    if (exceeded.get(q) && !monthlyBecauseEarlier(q)) {
      crossingQuarter = crossingQuarterFilings(q, monthlyOf(q));
      break;
    }
  }

  let quartersUntilQuarterly = 0;
  if (goodsMonthlyRequired) {
    let lastExceededIdx = -1;
    for (let i = 0; i < quarterlyHistory.length; i += 1) {
      if (quarterlyHistory[i]?.exceeded) lastExceededIdx = i;
    }
    const consecutiveUnder = lastExceededIdx >= 0 ? quarterlyHistory.length - 1 - lastExceededIdx : 0;
    quartersUntilQuarterly = Math.max(0, NL_ICP_LOOKBACK_QUARTERS - consecutiveUnder);
  }

  // The yearly permit is read as it stood at the end of the period's year (or of the period). Whether the year may be
  // filed as one is decided once for the whole year, so every period of it reads the same answer.
  const yearSettings = input.settingsFor(kind === 'year' ? `${input.period}-Q4` : lastTarget);
  const yearQuarters = (['Q1', 'Q2', 'Q3', 'Q4'] as const).map((q) => `${year}-${q}` as QuarterKey);
  const vatYearly = input.vatYearlyThroughout
    ? input.vatYearlyThroughout(year)
    : yearQuarters.every((q) => input.settingsFor(q).vatPeriod === 'year');
  const turnoverOk = input.yearlyTotalTurnover <= NL_ICP_YEARLY_TOTAL_TURNOVER_LIMIT_CENTS;
  const euSuppliesOk = input.yearlyEuSupplies <= NL_ICP_YEARLY_EU_SUPPLIES_LIMIT_CENTS;
  const eligible = vatYearly && turnoverOk && euSuppliesOk;
  const permitDue = icpPermitDueFor(
    year,
    yearSettings.yearlyPermitDuesEntered ?? [yearSettings.yearlyPermitDue],
  );

  // Whether a quarter is filed in the year's filing: a yearly choice with the permit all year, the conditions met.
  // A year is filed as one or not at all, so its quarters' files never overlap a yearly one.
  const throughout = input.yearlyThroughout
    ? input.yearlyThroughout(year)
    : yearQuarters.every((q) => {
        const s = input.settingsFor(q);
        return s.chosen === 'year' && s.yearlyPermit;
      });
  const yearlyApplies = (q: QuarterKey) => throughout && eligible && Number(q.slice(0, 4)) === year;
  const yearlyQuarters = yearQuarters.filter(yearlyApplies);
  const yearFiling: IcpFiling | null =
    yearlyQuarters.length > 0
      ? {
          kind: 'year',
          from: periodRange(yearlyQuarters[0] as QuarterKey).from,
          to: periodRange(`${year}-Q4`).to,
          due: permitDue,
        }
      : null;

  const filingsOfQuarter = (q: QuarterKey): IcpFiling[] => {
    if (yearFiling && yearlyApplies(q)) return [yearFiling];
    const months = monthsOfPeriod(q);
    const chosen = input.settingsFor(q).chosen;
    if (chosen === 'month' || monthlyBecauseEarlier(q)) {
      return months.map((m) => filingOf('month', [m], endOfMonthAfter(m)));
    }
    const crossing = exceeded.get(q) ? crossingQuarterFilings(q, monthlyOf(q)) : null;
    if (crossing) {
      return crossing.filings.map((f) => filingOf(f.kind, f.months, f.due));
    }
    return [filingOf('quarter', months, icpDueDate(q))];
  };

  let filings: IcpFiling[] = [];
  if (!isNoVatScheme(input.periodScheme)) {
    const seen = new Set<string>();
    for (const q of targetQuarters) {
      for (const f of filingsOfQuarter(q)) {
        const key = `${f.from}|${f.to}`;
        if (seen.has(key)) continue;
        seen.add(key);
        filings.push(f);
      }
    }
    if (kind === 'month') filings = filings.filter((f) => f.from <= from && f.to >= to);
  }

  const periodIsFiling = filings.length === 1 && filings[0]?.from === from && filings[0]?.to === to;
  const single = periodIsFiling ? (filings[0] as IcpFiling) : null;
  const due = single?.due ?? null;
  const chosen: VatPeriod = input.settingsFor(firstTarget).chosen ?? 'quarter';
  const effective: VatPeriod = yearlyApplies(firstTarget)
    ? 'year'
    : goodsMonthlyRequired || chosen === 'month'
      ? 'month'
      : 'quarter';

  const yearlyPermit: IcpYearlyPermitCheck = {
    hasPermit: yearSettings.yearlyPermit,
    from: yearSettings.yearlyPermit ? yearSettings.yearlyPermitFrom : null,
    vatYearly,
    turnoverOk,
    euSuppliesOk,
    totalTurnover: input.yearlyTotalTurnover,
    euSuppliesTotal: input.yearlyEuSupplies,
    eligible,
    due: yearSettings.yearlyPermit ? permitDue : null,
    dateMissing: yearFiling !== null && permitDue === null,
  };

  return {
    chosen,
    effective,
    goodsMonthlyRequired,
    quartersUntilQuarterly,
    quarterlyHistory,
    crossingQuarter,
    yearlyPermit,
    filings,
    periodIsFiling,
    due,
    dueSource: due === null ? null : single?.kind === 'year' ? 'permit' : 'standard',
  };
}

/** The filing (first and last day) a day's supply belongs to, from the filings of its quarter. */
export function icpFilingContaining(filings: readonly IcpFiling[], day: FinanceDate): IcpFiling | null {
  return filings.find((f) => f.from <= day && f.to >= day) ?? null;
}

export interface IcpSupplyLineInput {
  lineId: string;
  entryId: string;
  entryNumber: number;
  /** The booking day (what box 3b counts by). */
  entryDate: FinanceDate;
  /** The day that decides its ICP period (`icpSupplyDay`). */
  icpDate: FinanceDate;
  /** A service dated by its invoice because its document doesn't say when it was supplied. */
  datedByInvoice: boolean;
  kind: IcpSupplyKind;
  /** Signed cents (positive for sales, negative for credit notes). */
  amount: number;
  counterpartyId: string | null;
  counterpartyName: string | null;
  vatId: string | null;
  /** For a credit of a supply listed in an earlier filing: that filing's first and last day. */
  corrects: { from: FinanceDate; to: FinanceDate } | null;
}

interface Bucket {
  vatId: string;
  countryCode: string;
  vatNumber: string;
  counterpartyId: string | null;
  counterpartyName: string | null;
  kind: IcpSupplyKind;
  amounts: number[];
  corrects: { from: FinanceDate; to: FinanceDate } | null;
}

function toRow(b: Bucket): IcpCustomerRow {
  const amount = sumMinor(b.amounts);
  return {
    vatId: b.vatId,
    countryCode: b.countryCode,
    vatNumber: b.vatNumber,
    counterpartyId: b.counterpartyId,
    counterpartyName: b.counterpartyName,
    kind: b.kind,
    amount,
    amountWhole: roundIcpWholeEuros(amount),
    lineCount: b.amounts.length,
  };
}

const byCountryAndId = (a: IcpCustomerRow, b: IcpCustomerRow) =>
  a.countryCode.localeCompare(b.countryCode) || a.vatId.localeCompare(b.vatId);

function timingLine(line: IcpSupplyLineInput): IcpTimingLine {
  return {
    lineId: line.lineId,
    entryId: line.entryId,
    entryNumber: line.entryNumber,
    entryDate: line.entryDate,
    icpDate: line.icpDate,
    kind: line.kind,
    counterpartyName: line.counterpartyName,
    amount: line.amount,
  };
}

/**
 * The ICP listing of one period from box 3b lines: lines whose ICP day falls in it go on customer rows (goods and
 * services apart, per EU VAT id), credits of an earlier filing's supplies go apart as corrections of that filing, lines
 * without a valid EU VAT id are issues, and lines whose ICP day and booking day fall in different periods are listed
 * so box 3b (counted by booking day) can be compared over the same period.
 */
export function buildIcpListing(
  lines: readonly IcpSupplyLineInput[],
  range: { from: FinanceDate; to: FinanceDate },
  box3bBase: number,
  box3bWhole: number,
): {
  goods: IcpCustomerRow[];
  services: IcpCustomerRow[];
  corrections: IcpCorrectionRow[];
  issues: IcpLineIssue[];
  listedHere: IcpTimingLine[];
  listedElsewhere: IcpTimingLine[];
  servicesDatedByInvoice: number;
  box3b: IcpBox3bMatch;
  overPortalRowLimit: boolean;
} {
  const inRange = (d: FinanceDate) => d >= range.from && d <= range.to;
  const goodsMap = new Map<string, Bucket>();
  const servicesMap = new Map<string, Bucket>();
  const correctionMap = new Map<string, Bucket>();
  const issues: IcpLineIssue[] = [];
  const unassignedAmounts: number[] = [];
  const hereAmounts: number[] = [];
  const elsewhereAmounts: number[] = [];
  const listedHere: IcpTimingLine[] = [];
  const listedElsewhere: IcpTimingLine[] = [];
  let servicesDatedByInvoice = 0;

  for (const line of lines) {
    const listed = inRange(line.icpDate);
    const booked = inRange(line.entryDate);
    if (!listed) {
      if (booked) {
        elsewhereAmounts.push(line.amount);
        if (listedElsewhere.length < MAX_TIMING_LINES) listedElsewhere.push(timingLine(line));
      }
      continue;
    }
    if (!booked) {
      hereAmounts.push(line.amount);
      if (listedHere.length < MAX_TIMING_LINES) listedHere.push(timingLine(line));
    }
    if (line.kind === 'services' && line.datedByInvoice) servicesDatedByInvoice += 1;

    const check = checkIcpCustomerVatId(line.vatId, line.kind);
    if (!check.ok) {
      issues.push({
        lineId: line.lineId,
        entryId: line.entryId,
        entryNumber: line.entryNumber,
        entryDate: line.entryDate,
        kind: line.kind,
        counterpartyId: line.counterpartyId,
        counterpartyName: line.counterpartyName,
        vatId: check.vatId,
        amount: line.amount,
        reason: check.reason,
      });
      unassignedAmounts.push(line.amount);
      continue;
    }
    const target = line.corrects ? correctionMap : line.kind === 'goods' ? goodsMap : servicesMap;
    const key = line.corrects
      ? `${line.corrects.from}|${line.kind}|${check.vatId}`
      : `${line.kind}|${check.vatId}`;
    const existing = target.get(key);
    if (existing) {
      existing.amounts.push(line.amount);
      if (!existing.counterpartyName && line.counterpartyName)
        existing.counterpartyName = line.counterpartyName;
      if (!existing.counterpartyId && line.counterpartyId) existing.counterpartyId = line.counterpartyId;
    } else {
      target.set(key, {
        vatId: check.vatId,
        countryCode: check.countryCode,
        vatNumber: check.vatNumber,
        counterpartyId: line.counterpartyId,
        counterpartyName: line.counterpartyName,
        kind: line.kind,
        amounts: [line.amount],
        corrects: line.corrects,
      });
    }
  }

  const rows = (map: Map<string, Bucket>) =>
    [...map.values()]
      .map(toRow)
      .filter((r) => r.amount !== 0)
      .sort(byCountryAndId);
  const goods = rows(goodsMap);
  const services = rows(servicesMap);
  const corrections: IcpCorrectionRow[] = [...correctionMap.values()]
    .map((b) => ({
      ...toRow(b),
      correctsFrom: (b.corrects as { from: FinanceDate }).from,
      correctsTo: (b.corrects as { to: FinanceDate }).to,
    }))
    .filter((r) => r.amount !== 0)
    .sort((a, b) => a.correctsFrom.localeCompare(b.correctsFrom) || byCountryAndId(a, b));

  const icpGoodsBase = sumMinor(goods.map((r) => r.amount));
  const icpServicesBase = sumMinor(services.map((r) => r.amount));
  const icpTotalBase = addMinor(icpGoodsBase, icpServicesBase);
  const icpCorrectionsBase = sumMinor(corrections.map((r) => r.amount));
  const icpTotalWhole = [...goods, ...services].reduce((s, r) => s + r.amountWhole, 0);
  const differenceCents = addMinor(addMinor(icpTotalBase, icpCorrectionsBase), -box3bBase);

  return {
    goods,
    services,
    corrections,
    issues,
    listedHere,
    listedElsewhere,
    servicesDatedByInvoice,
    box3b: {
      box3bBase,
      box3bWhole,
      icpGoodsBase,
      icpServicesBase,
      icpTotalBase,
      icpTotalWhole,
      icpCorrectionsBase,
      unassignedBase: sumMinor(unassignedAmounts),
      timingBase: addMinor(sumMinor(hereAmounts), -sumMinor(elsewhereAmounts)),
      differenceCents,
      roundingDifferenceWhole: icpTotalWhole - box3bWhole,
      matchesBox3b: differenceCents === 0 && issues.length === 0,
    },
    overPortalRowLimit: goods.length > NL_ICP_PORTAL_MAX_ROWS || services.length > NL_ICP_PORTAL_MAX_ROWS,
  };
}
