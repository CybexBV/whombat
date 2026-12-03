/**
 * Dutch & EU VAT turnover thresholds on the server: national KOR (€20,000), EU-wide KOR (€100,000 + quarterly
 * turnover report & CSV), EU B2C distance sales & digital services (€10,000), and batched Overview / Inbox
 * threshold notes across all EUR businesses in one query set.
 *
 * Official Belastingdienst rules verified on 2026-12-03:
 * - https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/kor-voorwaarden
 * - https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/afmelden-kor
 * - https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/kleineondernemersregeling-in-de-europese-unie-eu-kor
 * - https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/omzet-die-meetelt-voor-de-eu-kor
 * - https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/opgaaf-kwartaalomzet
 * - https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/beeindigen-van-de-eu-kor
 * - https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/btw-goederen-eu-particulieren
 * - https://www.belastingdienst.nl/wps/wcm/connect/nl/btw/content/btw-diensten-particulieren
 */
import {
  type FinanceDate,
  type OverviewThresholdNote,
  type PeriodKey,
  type QuarterKey,
  toCsv,
  type VatFiling,
  type VatPeriod,
  type VatSchemePeriod,
  type VatThresholdsReport,
} from '@whombat/core';
import {
  addMinor,
  buildOverviewThresholdNotes,
  computeDistanceSalesSummary,
  computeEuKorSummary,
  computeKorTurnover,
  EU_KOR_TERMINATION_DAYS,
  evaluateIcpCadence,
  minorToDecimal,
  NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS,
  periodRange,
  previousQuartersOf,
  rangeIncludesKor,
  thresholdStatus,
  vatPeriodOf,
  vatSchemeForRange,
  vatSchemeOn,
  vatSchemeRefDay,
} from '@whombat/core/finance';
import type { Db, Tx } from '../../db/client';
import { inSnapshot } from '../ledger/snapshot';
import { loadAdminVatSchemes } from '../vat-schemes';
import type { AdministrationRow } from '../views';
import { type EnrichedRevenueLine, loadEnrichedRevenueLines } from './icp';
import { requireEuroBooks } from './vat';

type Reader = Db | Tx;

function splitYearLines(
  lines: readonly EnrichedRevenueLine[],
  year: number,
): { thisYear: EnrichedRevenueLine[]; prevYear: EnrichedRevenueLine[] } {
  const currPrefix = `${String(year).padStart(4, '0')}-`;
  const prevPrefix = `${String(year - 1).padStart(4, '0')}-`;
  const thisYear: EnrichedRevenueLine[] = [];
  const prevYear: EnrichedRevenueLine[] = [];
  for (const l of lines) {
    if (l.entryDate.startsWith(currPrefix)) thisYear.push(l);
    else if (l.entryDate.startsWith(prevPrefix)) prevYear.push(l);
  }
  return { thisYear, prevYear };
}

/** Reads the complete VAT thresholds report (KOR, EU-KOR + quarterly report, distance sales) in one snapshot. */
export async function vatThresholdsReport(
  db: Reader,
  admin: AdministrationRow,
  options: { year?: number; quarter?: QuarterKey; today: FinanceDate },
): Promise<VatThresholdsReport> {
  requireEuroBooks(admin);
  return inSnapshot(db, (tx) => readVatThresholdsReport(tx, admin, options));
}

/** Reads the VAT thresholds report inside an existing snapshot transaction. */
export async function readVatThresholdsReport(
  tx: Reader,
  admin: AdministrationRow,
  options: { year?: number; quarter?: QuarterKey; today: FinanceDate },
): Promise<VatThresholdsReport> {
  requireEuroBooks(admin);
  const todayYear = Number(options.today.slice(0, 4));
  const year = options.quarter ? Number(options.quarter.slice(0, 4)) : (options.year ?? todayYear);
  const quarter: QuarterKey =
    options.quarter ??
    (year === todayYear ? (vatPeriodOf(options.today, 'quarter') as QuarterKey) : `${year}-Q4`);

  const prevYearStart = `${String(year - 1).padStart(4, '0')}-01-01`;
  const currYearStart = `${String(year).padStart(4, '0')}-01-01`;
  const currYearEnd = `${String(year).padStart(4, '0')}-12-31`;
  const lookbackQuarters = previousQuartersOf(quarter);
  const lookbackFrom = periodRange(lookbackQuarters[0] as QuarterKey).from;
  const baseFrom =
    admin.startDate <= `${String(year - 1).padStart(4, '0')}-12-31` ? prevYearStart : currYearStart;
  const from = lookbackFrom < baseFrom ? lookbackFrom : baseFrom;

  const [lines, schemes] = await Promise.all([
    loadEnrichedRevenueLines(tx, [admin.id], from, currYearEnd),
    loadAdminVatSchemes(tx, admin),
  ]);

  const { thisYear, prevYear } = splitYearLines(lines, year);
  const filing = (admin.vatFiling as VatFiling | null) ?? null;

  const kor = computeKorTurnover({
    year,
    today: options.today,
    startDate: admin.startDate,
    schemes,
    vatFiling: filing,
    thisYearLines: thisYear,
    previousYearLines: prevYear,
  });

  const distanceSales = computeDistanceSalesSummary({
    year,
    startDate: admin.startDate,
    optedForeign: admin.distanceSalesOptedForeign ?? false,
    thisYearLines: thisYear,
    previousYearLines: prevYear,
  });

  const optedForeign = admin.distanceSalesOptedForeign ?? false;
  const distanceSalesForeignThisYear =
    optedForeign || distanceSales.thisYearExceeded || distanceSales.previousYearExceeded;
  const distanceSalesForeignPrevYear = optedForeign || distanceSales.previousYearExceeded;

  const qRange = periodRange(quarter);
  const quarterLines = thisYear.filter((l) => l.entryDate >= qRange.from && l.entryDate <= qRange.to);

  const euKor = computeEuKorSummary({
    enabled: admin.euKor ?? false,
    countries: admin.euKorCountries ?? [],
    year,
    quarter,
    startDate: admin.startDate,
    schemes,
    vatFiling: filing,
    distanceSalesForeignThisYear,
    distanceSalesForeignPrevYear,
    thisYearLines: thisYear,
    previousYearLines: prevYear,
    quarterLines,
  });

  const goodsByMonth = new Map<PeriodKey, number>();
  let currentQuarterTotal = 0;
  for (const line of lines) {
    if (line.vatCode !== 'eu_goods') continue;
    const month = line.entryDate.slice(0, 7) as PeriodKey;
    goodsByMonth.set(month, addMinor(goodsByMonth.get(month) ?? 0, line.amount));
    if (line.entryDate >= qRange.from && line.entryDate <= qRange.to) {
      currentQuarterTotal = addMinor(currentQuarterTotal, line.amount);
    }
  }
  const periodScheme = vatSchemeForRange(schemes, qRange.from, qRange.to, filing, admin.startDate);
  const icpCadence = evaluateIcpCadence({
    period: quarter,
    chosenCadence: (admin.icpPeriod as VatPeriod | null) ?? null,
    vatPeriod: admin.vatPeriod,
    yearlyPermit: admin.icpYearlyPermit ?? false,
    yearlyPermitDue: admin.icpYearlyPermitDue ?? null,
    periodScheme,
    goodsByMonth,
    yearlyTotalTurnover: 0,
    yearlyEuSupplies: 0,
  });

  return {
    administrationId: admin.id,
    year,
    quarter,
    asOf: options.today,
    kor,
    euKor,
    distanceSales,
    icpGoods: {
      limit: NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS,
      currentQuarter: quarter,
      currentQuarterTotal,
      previousQuarters: icpCadence.quarterlyHistory.slice(0, 4),
      status: thresholdStatus(
        currentQuarterTotal,
        icpCadence.goodsMonthlyRequired,
        NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS,
      ),
      crossingQuarter: icpCadence.crossingQuarter,
    },
  };
}

/**
 * Batch-computes Overview threshold notes for every EUR administration in `admins` using a single revenue query
 * across `[min(prevYear-01-01, 4-quarter-lookback), year-12-31]`. Zero N+1 queries.
 */
export async function overviewThresholdsForAdmins(
  db: Reader,
  admins: readonly AdministrationRow[],
  schemesByAdmin: ReadonlyMap<string, readonly VatSchemePeriod[]>,
  today: FinanceDate,
): Promise<Map<string, OverviewThresholdNote[]>> {
  const eurAdmins = admins.filter((a) => a.baseCurrency === 'EUR');
  const out = new Map<string, OverviewThresholdNote[]>();
  if (eurAdmins.length === 0) return out;

  const year = Number(today.slice(0, 4));
  const currentQuarter = vatPeriodOf(today, 'quarter') as QuarterKey;
  const lookbackQuarters = previousQuartersOf(currentQuarter);
  const lookbackFrom = periodRange(lookbackQuarters[0] as QuarterKey).from;
  const prevYearStart = `${String(year - 1).padStart(4, '0')}-01-01`;
  const from = lookbackFrom < prevYearStart ? lookbackFrom : prevYearStart;
  const to = `${String(year).padStart(4, '0')}-12-31`;

  const allLines = await loadEnrichedRevenueLines(
    db,
    eurAdmins.map((a) => a.id),
    from,
    to,
  );
  const linesByAdmin = new Map<string, EnrichedRevenueLine[]>();
  for (const line of allLines) {
    const list = linesByAdmin.get(line.adminId);
    if (list) list.push(line);
    else linesByAdmin.set(line.adminId, [line]);
  }

  const qRange = periodRange(currentQuarter);

  for (const admin of eurAdmins) {
    const lines = linesByAdmin.get(admin.id) ?? [];
    const schemes = schemesByAdmin.get(admin.id) ?? [];
    const filing = (admin.vatFiling as VatFiling | null) ?? null;
    const { thisYear, prevYear } = splitYearLines(lines, year);

    const kor = computeKorTurnover({
      year,
      today,
      startDate: admin.startDate,
      schemes,
      vatFiling: filing,
      thisYearLines: thisYear,
      previousYearLines: prevYear,
    });

    const refDay = vatSchemeRefDay(today, admin.startDate);
    const korRelevant =
      vatSchemeOn(schemes, refDay, filing) === 'kor' ||
      rangeIncludesKor(schemes, `${year}-01-01`, `${year}-12-31`, filing, admin.startDate) ||
      filing === 'kor';

    const distanceSales = computeDistanceSalesSummary({
      year,
      startDate: admin.startDate,
      optedForeign: admin.distanceSalesOptedForeign ?? false,
      thisYearLines: thisYear,
      previousYearLines: prevYear,
    });

    const optedForeign = admin.distanceSalesOptedForeign ?? false;
    const quarterLines = thisYear.filter((l) => l.entryDate >= qRange.from && l.entryDate <= qRange.to);
    const euKor = computeEuKorSummary({
      enabled: admin.euKor ?? false,
      countries: admin.euKorCountries ?? [],
      year,
      quarter: currentQuarter,
      startDate: admin.startDate,
      schemes,
      vatFiling: filing,
      distanceSalesForeignThisYear:
        optedForeign || distanceSales.thisYearExceeded || distanceSales.previousYearExceeded,
      distanceSalesForeignPrevYear: optedForeign || distanceSales.previousYearExceeded,
      thisYearLines: thisYear,
      previousYearLines: prevYear,
      quarterLines,
    });

    const goodsByMonth = new Map<PeriodKey, number>();
    let currentQuarterTotal = 0;
    for (const line of lines) {
      if (line.vatCode !== 'eu_goods') continue;
      const month = line.entryDate.slice(0, 7) as PeriodKey;
      goodsByMonth.set(month, addMinor(goodsByMonth.get(month) ?? 0, line.amount));
      if (line.entryDate >= qRange.from && line.entryDate <= qRange.to) {
        currentQuarterTotal = addMinor(currentQuarterTotal, line.amount);
      }
    }

    const periodScheme = vatSchemeForRange(schemes, qRange.from, qRange.to, filing, admin.startDate);
    const icpCadence = evaluateIcpCadence({
      period: currentQuarter,
      chosenCadence: (admin.icpPeriod as VatPeriod | null) ?? null,
      vatPeriod: admin.vatPeriod,
      yearlyPermit: admin.icpYearlyPermit ?? false,
      yearlyPermitDue: admin.icpYearlyPermitDue ?? null,
      periodScheme,
      goodsByMonth,
      yearlyTotalTurnover: 0,
      yearlyEuSupplies: 0,
    });

    const notes = buildOverviewThresholdNotes({
      kor,
      korRelevant,
      euKor,
      distanceSales,
      icpGoods: {
        currentQuarter,
        currentQuarterTotal,
        monthlyRequired: icpCadence.goodsMonthlyRequired,
        chosenCadence: icpCadence.chosen,
        crossingQuarter: icpCadence.crossingQuarter,
      },
    });
    if (notes.length > 0) out.set(admin.id, notes);
  }

  return out;
}

/** Formats the quarterly EU-KOR turnover report (`Opgaaf kwartaalomzet EU-KOR`) as CSV. */
export function formatEuKorCsv(report: VatThresholdsReport, exp: number): string {
  const money = (n: number | null) => (n === null ? null : minorToDecimal(n, exp));
  const q = report.euKor.quarterReport;
  const rows: (string | number | null)[][] = [
    ['quarter', 'from', 'to', 'due', 'country', 'in eu-kor', 'amount', 'whole euros', 'lines', 'note'],
  ];

  for (const r of q.rows) {
    rows.push([
      q.quarter,
      q.from,
      q.to,
      q.due,
      r.country,
      r.inEuKor ? 'yes' : 'no',
      money(r.amount),
      r.amountWhole,
      r.lineCount,
      null,
    ]);
  }
  if (q.unknownCountryLines > 0) {
    rows.push([
      q.quarter,
      q.from,
      q.to,
      q.due,
      'UNKNOWN',
      'no',
      money(q.unknownCountryAmount),
      null,
      q.unknownCountryLines,
      'EU revenue lines without a customer country',
    ]);
  }

  rows.push([
    q.quarter,
    q.from,
    q.to,
    q.due,
    'TOTAL QUARTER',
    null,
    money(q.total),
    q.totalWhole,
    null,
    `EU-wide calendar-year total (${report.year}): ${money(report.euKor.thisYear)} / ${money(report.euKor.limit)}`,
  ]);

  if (report.euKor.thisYearExceeded) {
    rows.push([
      q.quarter,
      q.from,
      q.to,
      q.due,
      'NOTE',
      null,
      null,
      null,
      null,
      `EU-wide turnover passed €100,000; submit the EU-KOR termination form within ${EU_KOR_TERMINATION_DAYS} days.`,
    ]);
  }

  return toCsv(rows);
}
