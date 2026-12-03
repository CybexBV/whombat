/**
 * Dutch ICP listing (Opgaaf intracommunautaire prestaties / Opgaaf ICP): EU customer VAT id validation, goods vs
 * services grouping matched to VAT return box 3b, cadence and due dates, the €50,000 quarterly EU goods threshold
 * (including the crossing quarter's filing schedule shown, not auto-split), and yearly ICP permit checks. Pure.
 *
 * Official Dutch Belastingdienst rules verified on 2026-12-03:
 * - https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/zakendoen_met_het_buitenland/goederen_en_diensten_naar_andere_eu_landen/opgaaf_icp/opgaaf_icp
 * - https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/zakendoen_met_het_buitenland/goederen_en_diensten_naar_andere_eu_landen/opgaaf_icp/tijdvak_opgaaf_icp/tijdvak_opgaaf_icp
 * - https://www.belastingdienst.nl/wps/wcm/connect/bldcontentnl/belastingdienst/zakelijk/btw/zakendoen_met_het_buitenland/goederen_en_diensten_naar_andere_eu_landen/opgaaf_icp/tijdvak_opgaaf_icp/toestemming_aanvragen_voor_jaaropgaaf_icp
 * - https://download.belastingdienst.nl/belastingdienst/docs/toelichting-digitale-opgaaf-intracomm-pres-ob1291t62fd.pdf (Juni 2026)
 *
 * Key rules reflected here (read 2026-12-03):
 * - Due date: within 1 month after the period ends (last day of the month following a month, two-month or quarter
 *   period; 31 January of the following year for a yearly permit, or the date the permit names).
 * - Goods threshold: €50,000 per quarter. Quarterly ICP for goods is allowed only when EU goods supplies stayed at or
 *   below €50,000 in the current quarter AND in each of the 4 previous quarters. Passing €50,000 requires monthly ICP
 *   from that quarter:
 *   - crossed in month 1: 3 separate monthly filings;
 *   - crossed in month 2: 2 filings (months 1+2 combined due end of month 3, then month 3 due end of next month);
 *   - crossed in month 3: 1 filing for the whole quarter, then monthly from the next quarter.
 *   Returning to quarterly requires 4 consecutive quarters at or below €50,000 (quarterly again from the 5th quarter).
 * - Services have no €50,000 threshold (quarterly or monthly; combined goods+services filings follow the goods rules).
 * - Yearly ICP requires a written Belastingdienst permit (requested before 1 May for the current calendar year, else
 *   next year), yearly VAT return, total yearly turnover ≤ €200,000 excl. VAT, EU goods+services ≤ €15,000 excl. VAT,
 *   no new means of transport supplied to other EU countries, and no VAT fraud risk.
 * - Northern Ireland (`XI`) counts as EU for goods only, not for services.
 * - Greece uses VAT prefix `EL`.
 * - No ICP filing is required for a period with no EU supplies.
 * - Mijn Belastingdienst Zakelijk accepts at most 100 rows per section (more requires software or a tax advisor).
 */
import type {
  FinanceDate,
  IcpBox3bMatch,
  IcpCadenceInfo,
  IcpCrossingFiling,
  IcpCrossingQuarter,
  IcpCustomerRow,
  IcpIssueReason,
  IcpLineIssue,
  IcpQuarterGoods,
  IcpSupplyKind,
  IcpYearlyPermitCheck,
  PeriodKey,
  QuarterKey,
  VatPeriod,
  VatPeriodScheme,
} from '../domain/finance.js';
import { addMinor, sumMinor } from './money.js';
import { addMonths, dateOf, monthsOfPeriod, periodKind, periodRange } from './periods.js';
import { isNoVatScheme } from './vat-scheme.js';

/** Quarterly EU goods supply limit (€50,000) above which monthly ICP is required (belastingdienst.nl, read 2026-12-03). */
export const NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS = 5_000_000;

/** Yearly ICP permit total turnover limit (€200,000 excl. VAT; belastingdienst.nl, read 2026-12-03). */
export const NL_ICP_YEARLY_TOTAL_TURNOVER_LIMIT_CENTS = 20_000_000;

/** Yearly ICP permit EU goods + services limit (€15,000 excl. VAT; belastingdienst.nl, read 2026-12-03). */
export const NL_ICP_YEARLY_EU_SUPPLIES_LIMIT_CENTS = 1_500_000;

/** Maximum rows per section in Mijn Belastingdienst Zakelijk's ICP form (Toelichting ICP 2026 p. 4, read 2026-12-03). */
export const NL_ICP_PORTAL_MAX_ROWS = 100;

/** Number of previous quarters checked for the €50,000 EU goods cadence rule (belastingdienst.nl, read 2026-12-03). */
export const NL_ICP_LOOKBACK_QUARTERS = 4;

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
 * Validates whether a customer VAT id can appear on a Dutch Opgaaf ICP row for `kind` (`goods` or `services`).
 * Northern Ireland (`XI`) is valid for goods only; Dutch (`NL`), British (`GB`) and non-EU VAT ids are refused.
 */
export function checkIcpCustomerVatId(raw: string | null | undefined, kind: IcpSupplyKind): IcpVatIdCheck {
  const vatId = normalizeEuVatId(raw);
  if (!vatId) return { ok: false, reason: 'missing_vat_id', vatId: null };
  if (vatId.length < 4 || vatId.length > 20) return { ok: false, reason: 'invalid_eu_vat_id', vatId };
  const countryCode = vatId.slice(0, 2);
  const vatNumber = vatId.slice(2);
  if (!/^[A-Z]{2}$/.test(countryCode) || !/^[A-Z0-9]{2,18}$/.test(vatNumber)) {
    return { ok: false, reason: 'invalid_eu_vat_id', vatId };
  }
  if (countryCode === 'XI') {
    if (kind === 'services') return { ok: false, reason: 'xi_service_not_eu', vatId };
    return { ok: true, vatId, countryCode, vatNumber };
  }
  if (!OTHER_EU_VAT_PREFIXES.has(countryCode)) {
    return { ok: false, reason: 'invalid_eu_vat_id', vatId };
  }
  return { ok: true, vatId, countryCode, vatNumber };
}

/** Whether a VAT id is a valid EU VAT id of another member state (for distinguishing B2B from B2C). */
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

/** Last day of the calendar month immediately after `month` (`YYYY-MM`). */
function endOfMonthAfter(month: PeriodKey): FinanceDate {
  return periodRange(addMonths(month, 1)).to;
}

/**
 * The last day to file a Dutch Opgaaf ICP for `period` (belastingdienst.nl, Toelichting ICP 2026 p. 5–6, read
 * 2026-12-03):
 * - Monthly or quarterly: last day of the month following the period.
 * - Yearly: only with a written Belastingdienst permit, on the date named on the permit (falling back to the
 *   Belastingdienst standard 31 January of the following year when the permit flag is on without a custom date).
 */
export function icpDueDate(
  period: PeriodKey,
  options: { yearlyPermit?: boolean; yearlyPermitDue?: FinanceDate | null } = {},
): { due: FinanceDate | null; dueSource: 'standard' | 'permit' | 'permit_default' | null } {
  const kind = periodKind(period);
  if (kind === null) throw new RangeError('not a period');
  if (kind === 'month' || kind === 'quarter') {
    const lastMonth = periodRange(period).to.slice(0, 7) as PeriodKey;
    return { due: endOfMonthAfter(lastMonth), dueSource: 'standard' };
  }
  if (!options.yearlyPermit) return { due: null, dueSource: null };
  const filingYear = Number(period) + 1;
  if (options.yearlyPermitDue) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(options.yearlyPermitDue);
    if (m) {
      const month = Number(m[2]);
      const day = Number(m[3]);
      // Use the permit's exact date in the filing year (clamping 29 Feb to 28 Feb in non-leap years).
      const resolved = dateOf(filingYear, month, day) ?? (dateOf(filingYear, month, day - 1) as FinanceDate);
      return { due: resolved, dueSource: 'permit' };
    }
  }
  return { due: `${String(filingYear).padStart(4, '0')}-01-31`, dueSource: 'permit_default' };
}

/**
 * Computes the crossing-quarter filing schedule when EU goods exceed €50,000 in a quarter for the first time after
 * 4 quarters at or below €50,000 (belastingdienst.nl, Toelichting ICP 2026 p. 5–6, read 2026-12-03).
 * Shown for guidance; Whombat does not auto-compute split 2-month filings.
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
    filings = [
      { kind: 'month', months: [months[0]], due: endOfMonthAfter(months[0]) },
      { kind: 'month', months: [months[1]], due: endOfMonthAfter(months[1]) },
      { kind: 'month', months: [months[2]], due: endOfMonthAfter(months[2]) },
    ];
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

export interface IcpCadenceInput {
  period: PeriodKey;
  chosenCadence: VatPeriod | null;
  vatPeriod: VatPeriod;
  yearlyPermit: boolean;
  yearlyPermitDue: FinanceDate | null;
  periodScheme: VatPeriodScheme | null;
  /** EU goods supplies (cents) per calendar month `YYYY-MM`, covering target quarter(s) and 4 prior quarters. */
  goodsByMonth: ReadonlyMap<PeriodKey, number>;
  /** Total calendar-year turnover excl. VAT (cents) for the period's year, for the €200,000 yearly-permit check. */
  yearlyTotalTurnover: number;
  /** Total calendar-year EU goods + services (cents) for the period's year, for the €15,000 yearly-permit check. */
  yearlyEuSupplies: number;
}

/** Evaluates ICP cadence, €50,000 goods lookback, crossing quarter schedule, yearly permit check and due date. */
export function evaluateIcpCadence(input: IcpCadenceInput): IcpCadenceInfo {
  const kind = periodKind(input.period);
  if (kind === null) throw new RangeError('not a period');
  const chosen: VatPeriod = input.chosenCadence ?? 'quarter';

  const targetQuarters: QuarterKey[] =
    kind === 'year'
      ? (['Q1', 'Q2', 'Q3', 'Q4'].map((q) => `${input.period}-${q}`) as QuarterKey[])
      : [quarterOfPeriod(input.period)];
  const firstTarget = targetQuarters[0] as QuarterKey;
  const lookbackQuarters = previousQuartersOf(firstTarget, NL_ICP_LOOKBACK_QUARTERS);
  const allQuarters: QuarterKey[] = [...lookbackQuarters, ...targetQuarters];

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

  // For a month/quarter period, check the 4 preceding quarters + this quarter.
  // For a year period, check if any quarter of the year or its 4 preceding quarters breached €50,000.
  const lookbackExceeded = quarterlyHistory.slice(0, NL_ICP_LOOKBACK_QUARTERS).some((q) => q.exceeded);
  const targetExceededIndex = quarterlyHistory.slice(NL_ICP_LOOKBACK_QUARTERS).findIndex((q) => q.exceeded);
  const goodsMonthlyRequired = lookbackExceeded || targetExceededIndex >= 0;

  // Crossing quarter: the FIRST target quarter to cross €50,000 when none of its 4 preceding quarters did.
  let crossingQuarter: IcpCrossingQuarter | null = null;
  for (let i = NL_ICP_LOOKBACK_QUARTERS; i < quarterlyHistory.length; i += 1) {
    const row = quarterlyHistory[i] as IcpQuarterGoods;
    if (!row.exceeded) continue;
    const prior4Exceeded = quarterlyHistory.slice(i - NL_ICP_LOOKBACK_QUARTERS, i).some((q) => q.exceeded);
    if (!prior4Exceeded) {
      crossingQuarter = crossingQuarterFilings(row.quarter, monthlyOf(row.quarter));
      break;
    }
  }

  // Quarters left until quarterly goods ICP is permitted again (needs 4 consecutive quarters ≤ €50,000).
  let quartersUntilQuarterly = 0;
  if (goodsMonthlyRequired) {
    let lastExceededIdx = -1;
    for (let i = 0; i < quarterlyHistory.length; i += 1) {
      if (quarterlyHistory[i]?.exceeded) lastExceededIdx = i;
    }
    const consecutiveUnder = lastExceededIdx >= 0 ? quarterlyHistory.length - 1 - lastExceededIdx : 0;
    quartersUntilQuarterly = Math.max(0, NL_ICP_LOOKBACK_QUARTERS - consecutiveUnder);
  }

  const yearlyPermit: IcpYearlyPermitCheck = {
    hasPermit: input.yearlyPermit,
    vatYearly: input.vatPeriod === 'year',
    turnoverOk: input.yearlyTotalTurnover <= NL_ICP_YEARLY_TOTAL_TURNOVER_LIMIT_CENTS,
    euSuppliesOk: input.yearlyEuSupplies <= NL_ICP_YEARLY_EU_SUPPLIES_LIMIT_CENTS,
    totalTurnover: input.yearlyTotalTurnover,
    euSuppliesTotal: input.yearlyEuSupplies,
    eligible:
      input.vatPeriod === 'year' &&
      input.yearlyTotalTurnover <= NL_ICP_YEARLY_TOTAL_TURNOVER_LIMIT_CENTS &&
      input.yearlyEuSupplies <= NL_ICP_YEARLY_EU_SUPPLIES_LIMIT_CENTS,
  };

  let effective: VatPeriod;
  if (goodsMonthlyRequired) {
    effective = 'month';
  } else if (chosen === 'year') {
    effective = input.yearlyPermit ? 'year' : 'quarter';
  } else {
    effective = chosen;
  }

  // Due date applies only when the viewed period matches the effective cadence (or for a monthly view when chosen
  // monthly, or quarterly when allowed) and the period is not wholly under KOR/exempt.
  const cadenceMatchesPeriod =
    !isNoVatScheme(input.periodScheme) &&
    (kind === effective || (kind === 'month' && effective === 'quarter' && chosen === 'month'));
  const resolvedDue = cadenceMatchesPeriod
    ? icpDueDate(input.period, {
        yearlyPermit: input.yearlyPermit,
        yearlyPermitDue: input.yearlyPermitDue,
      })
    : { due: null, dueSource: null };

  return {
    chosen,
    effective,
    goodsMonthlyRequired,
    quartersUntilQuarterly,
    quarterlyHistory,
    crossingQuarter,
    yearlyPermit,
    due: resolvedDue.due,
    dueSource: resolvedDue.dueSource,
  };
}

export interface IcpSupplyLineInput {
  lineId: string;
  entryId: string;
  entryNumber: number;
  entryDate: FinanceDate;
  kind: IcpSupplyKind;
  /** Signed cents (positive for sales, negative for credit notes). */
  amount: number;
  counterpartyId: string | null;
  counterpartyName: string | null;
  vatId: string | null;
}

/**
 * Aggregates box 3b revenue lines into goods and services tables grouped per EU customer VAT id, collects lines
 * missing a valid EU VAT id as issues, and reconciles the totals against VAT return box 3b.
 */
export function buildIcpListing(
  lines: readonly IcpSupplyLineInput[],
  box3bBase: number,
  box3bWhole: number,
): {
  goods: IcpCustomerRow[];
  services: IcpCustomerRow[];
  issues: IcpLineIssue[];
  box3b: IcpBox3bMatch;
  overPortalRowLimit: boolean;
} {
  interface Bucket {
    vatId: string;
    countryCode: string;
    vatNumber: string;
    counterpartyId: string | null;
    counterpartyName: string | null;
    kind: IcpSupplyKind;
    amounts: number[];
  }
  const goodsMap = new Map<string, Bucket>();
  const servicesMap = new Map<string, Bucket>();
  const issues: IcpLineIssue[] = [];
  const unassignedAmounts: number[] = [];

  for (const line of lines) {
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
    const target = line.kind === 'goods' ? goodsMap : servicesMap;
    const existing = target.get(check.vatId);
    if (existing) {
      existing.amounts.push(line.amount);
      if (!existing.counterpartyName && line.counterpartyName)
        existing.counterpartyName = line.counterpartyName;
      if (!existing.counterpartyId && line.counterpartyId) existing.counterpartyId = line.counterpartyId;
    } else {
      target.set(check.vatId, {
        vatId: check.vatId,
        countryCode: check.countryCode,
        vatNumber: check.vatNumber,
        counterpartyId: line.counterpartyId,
        counterpartyName: line.counterpartyName,
        kind: line.kind,
        amounts: [line.amount],
      });
    }
  }

  const toRows = (map: Map<string, Bucket>): IcpCustomerRow[] =>
    [...map.values()]
      .map((b) => {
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
      })
      .filter((r) => r.amount !== 0)
      .sort((a, b) => a.countryCode.localeCompare(b.countryCode) || a.vatId.localeCompare(b.vatId));

  const goods = toRows(goodsMap);
  const services = toRows(servicesMap);
  const icpGoodsBase = sumMinor(goods.map((r) => r.amount));
  const icpServicesBase = sumMinor(services.map((r) => r.amount));
  const icpTotalBase = addMinor(icpGoodsBase, icpServicesBase);
  const icpTotalWhole = [...goods, ...services].reduce((s, r) => s + r.amountWhole, 0);
  const unassignedBase = sumMinor(unassignedAmounts);
  const differenceCents = addMinor(icpTotalBase, -box3bBase);
  const roundingDifferenceWhole = icpTotalWhole - box3bWhole;

  return {
    goods,
    services,
    issues,
    box3b: {
      box3bBase,
      box3bWhole,
      icpGoodsBase,
      icpServicesBase,
      icpTotalBase,
      icpTotalWhole,
      unassignedBase,
      differenceCents,
      roundingDifferenceWhole,
      matchesBox3b: differenceCents === 0 && issues.length === 0,
    },
    overPortalRowLimit: goods.length > NL_ICP_PORTAL_MAX_ROWS || services.length > NL_ICP_PORTAL_MAX_ROWS,
  };
}
