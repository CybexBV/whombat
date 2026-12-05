/**
 * Dutch and EU VAT turnover thresholds on the server: the national KOR (€20,000), the EU-wide KOR (€100,000, with the
 * quarterly turnover report and its CSV), goods sent and digital services to private EU customers (€10,000) and EU
 * goods for the ICP cadence (€50,000 a quarter), plus the Overview and Inbox notes for many businesses at once. Each
 * period reads the settings that applied then (`../dated-settings`); the rules and their pages are in
 * `@whombat/core/finance` (`vat-thresholds.ts`, `kor-crossing.ts`, `icp.ts`, read 2026-12-04).
 */
import {
  type FinanceDate,
  type OverviewThresholdNote,
  type PeriodKey,
  type QuarterKey,
  toCsv,
  type VatFiling,
  type VatSchemePeriod,
  type VatThresholdsReport,
} from '@whombat/core';
import {
  type AdminSettingChange,
  addMinor,
  buildOverviewThresholdNotes,
  computeVatThresholds,
  EU_KOR_TERMINATION_DAYS,
  evaluateIcpCadence,
  icpGoodsCadenceDay,
  minorToDecimal,
  NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS,
  periodRange,
  previousQuartersOf,
  quarterOfDay,
  thresholdStatus,
  vatPeriodOf,
  vatSchemeForRange,
} from '@whombat/core/finance';
import type { Db, Tx } from '../../db/client';
import { icpSettingsFor, loadSettingChanges, thresholdSettingsFor } from '../dated-settings';
import { inSnapshot } from '../ledger/snapshot';
import { loadAdminVatSchemes } from '../vat-schemes';
import type { AdministrationRow } from '../views';
import { type EnrichedRevenueLine, loadEnrichedRevenueLines } from './revenue-lines';
import { requireEuroBooks } from './vat';

type Reader = Db | Tx;

const yearStr = (y: number) => String(y).padStart(4, '0');

/**
 * The first day to read for `year` and `quarter`: the two years before (each year's placement of goods sent abroad
 * reads the year before it) and the 4 quarters before.
 */
function readFrom(admin: AdministrationRow, year: number, quarter: QuarterKey): FinanceDate {
  const lookbackFrom = periodRange(previousQuartersOf(quarter)[0] as QuarterKey).from;
  const base =
    admin.startDate <= `${yearStr(year - 1)}-12-31` ? `${yearStr(year - 2)}-01-01` : `${yearStr(year)}-01-01`;
  return lookbackFrom < base ? lookbackFrom : base;
}

/**
 * EU goods per month by their ICP day (a correction on the day of the supply it amends), and the day each quarter
 * passed €50,000.
 */
function icpGoodsOf(lines: readonly EnrichedRevenueLine[]): {
  byMonth: Map<PeriodKey, number>;
  passedOn: Map<QuarterKey, FinanceDate>;
} {
  const goods = lines
    .filter((l) => l.vatCode === 'eu_goods')
    .map((l) => ({ day: icpGoodsCadenceDay(l), l }))
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.l.entryNumber - b.l.entryNumber));
  const byMonth = new Map<PeriodKey, number>();
  const running = new Map<QuarterKey, number>();
  const passedOn = new Map<QuarterKey, FinanceDate>();
  for (const { day, l } of goods) {
    const month = day.slice(0, 7) as PeriodKey;
    byMonth.set(month, addMinor(byMonth.get(month) ?? 0, l.amount));
    const q = quarterOfDay(day);
    const total = addMinor(running.get(q) ?? 0, l.amount);
    running.set(q, total);
    if (total > NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS && !passedOn.has(q)) passedOn.set(q, day);
  }
  return { byMonth, passedOn };
}

/** Everything the report and the notes need for one business, `year` and `quarter`. */
function thresholdsOf(input: {
  admin: AdministrationRow;
  lines: readonly EnrichedRevenueLine[];
  schemes: readonly VatSchemePeriod[];
  changes: readonly AdminSettingChange[];
  today: FinanceDate;
  year: number;
  quarter: QuarterKey;
}) {
  const { admin, lines, schemes, changes, today, year, quarter } = input;
  const filing = (admin.vatFiling as VatFiling | null) ?? null;
  const currPrefix = `${yearStr(year)}-`;
  const prevPrefix = `${yearStr(year - 1)}-`;
  const thisYearLines = lines.filter((l) => l.entryDate.startsWith(currPrefix));
  const previousYearLines = lines.filter((l) => l.entryDate.startsWith(prevPrefix));
  const twoYearsAgoLines = lines.filter((l) => l.entryDate.startsWith(`${yearStr(year - 2)}-`));

  const t = computeVatThresholds({
    year,
    quarter,
    today,
    startDate: admin.startDate,
    schemes,
    vatFiling: filing,
    korEndedOn: admin.korEndedOn,
    settings: thresholdSettingsFor(admin, changes, today, quarter),
    thisYearLines,
    previousYearLines,
    twoYearsAgoLines,
  });

  const goods = icpGoodsOf(lines);
  const qRange = periodRange(quarter);
  const settingsFor = icpSettingsFor(admin, changes);
  const cadence = evaluateIcpCadence({
    period: quarter,
    settingsFor,
    yearlyThroughout: settingsFor.yearlyThroughout,
    vatYearlyThroughout: settingsFor.vatYearlyThroughout,
    periodScheme: vatSchemeForRange(schemes, qRange.from, qRange.to, filing, admin.startDate),
    goodsByMonth: goods.byMonth,
    yearlyTotalTurnover: 0,
    yearlyEuSupplies: 0,
  });
  const history = cadence.quarterlyHistory;
  const current = history[history.length - 1];
  const previousQuarters = history.slice(0, -1).slice(-4);
  const currentQuarterTotal = current?.total ?? 0;
  // The day the quarter that set the €50,000 note off passed it: this quarter, else the latest earlier one over it.
  const trigger =
    currentQuarterTotal > NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS
      ? quarter
      : [...previousQuarters].reverse().find((q) => q.exceeded)?.quarter;
  return {
    ...t,
    filing,
    cadence,
    icpGoods: {
      limit: NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS,
      currentQuarter: quarter,
      currentQuarterTotal,
      previousQuarters,
      status: thresholdStatus(
        currentQuarterTotal,
        cadence.goodsMonthlyRequired,
        NL_ICP_GOODS_QUARTERLY_LIMIT_CENTS,
      ),
      crossingQuarter: cadence.crossingQuarter,
    },
    icpPassedOn: trigger ? (goods.passedOn.get(trigger) ?? null) : null,
  };
}

/** Reads the complete VAT thresholds report (KOR, EU-KOR and its quarter, distance sales, ICP goods) in one snapshot. */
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
  loaded?: { changes?: readonly AdminSettingChange[] },
): Promise<VatThresholdsReport> {
  requireEuroBooks(admin);
  const todayYear = Number(options.today.slice(0, 4));
  const year = options.quarter ? Number(options.quarter.slice(0, 4)) : (options.year ?? todayYear);
  const quarter: QuarterKey =
    options.quarter ??
    (year === todayYear ? (vatPeriodOf(options.today, 'quarter') as QuarterKey) : `${year}-Q4`);

  const [lines, schemes, changes] = await Promise.all([
    loadEnrichedRevenueLines(tx, [admin.id], readFrom(admin, year, quarter), `${yearStr(year)}-12-31`, {
      withCredits: true,
    }),
    loadAdminVatSchemes(tx, admin),
    loaded?.changes
      ? Promise.resolve(loaded.changes)
      : loadSettingChanges(tx, [admin.id]).then((m) => m.get(admin.id) ?? []),
  ]);
  const t = thresholdsOf({ admin, lines, schemes, changes, today: options.today, year, quarter });

  return {
    administrationId: admin.id,
    year,
    quarter,
    asOf: options.today,
    kor: t.kor,
    euKor: t.euKor,
    distanceSales: t.distanceSales,
    icpGoods: t.icpGoods,
  };
}

/**
 * The Overview's threshold notes for every EUR business in `admins`, from one revenue query and one settings query
 * across all of them.
 */
export async function overviewThresholdsForAdmins(
  db: Reader,
  admins: readonly AdministrationRow[],
  schemesByAdmin: ReadonlyMap<string, readonly VatSchemePeriod[]>,
  today: FinanceDate,
): Promise<Map<string, OverviewThresholdNote[]>> {
  // Stopped businesses raise no live threshold alarms in Overview or Inbox once their end day has passed.
  const eurAdmins = admins.filter((a) => a.baseCurrency === 'EUR' && !(a.endedOn && today > a.endedOn));
  const out = new Map<string, OverviewThresholdNote[]>();
  if (eurAdmins.length === 0) return out;

  const year = Number(today.slice(0, 4));
  const quarter = vatPeriodOf(today, 'quarter') as QuarterKey;
  const lookbackFrom = periodRange(previousQuartersOf(quarter)[0] as QuarterKey).from;
  const twoYearsAgo = `${yearStr(year - 2)}-01-01`;
  const from = lookbackFrom < twoYearsAgo ? lookbackFrom : twoYearsAgo;
  const ids = eurAdmins.map((a) => a.id);

  const [allLines, changesByAdmin] = await Promise.all([
    loadEnrichedRevenueLines(db, ids, from, `${yearStr(year)}-12-31`, { withCredits: true }),
    loadSettingChanges(db, ids),
  ]);
  const linesByAdmin = new Map<string, EnrichedRevenueLine[]>();
  for (const line of allLines) {
    const list = linesByAdmin.get(line.adminId);
    if (list) list.push(line);
    else linesByAdmin.set(line.adminId, [line]);
  }

  for (const admin of eurAdmins) {
    const t = thresholdsOf({
      admin,
      lines: linesByAdmin.get(admin.id) ?? [],
      schemes: schemesByAdmin.get(admin.id) ?? [],
      changes: changesByAdmin.get(admin.id) ?? [],
      today,
      year,
      quarter,
    });
    const notes = buildOverviewThresholdNotes({
      kor: t.kor,
      euKor: t.euKor,
      distanceSales: t.distanceSales,
      passedOn: t.passedOn,
      icpGoods: {
        currentQuarter: quarter,
        currentQuarterTotal: t.icpGoods.currentQuarterTotal,
        monthlyRequired: t.cadence.goodsMonthlyRequired,
        chosenCadence: t.cadence.chosen,
        previousQuarters: t.icpGoods.previousQuarters,
        passedOn: t.icpPassedOn,
      },
    });
    if (notes.length > 0) out.set(admin.id, notes);
  }
  return out;
}

/** Formats the quarter's EU-KOR turnover report (`Opgaaf kwartaalomzet EU-KOR`) as CSV. */
export function formatEuKorCsv(report: VatThresholdsReport, exp: number): string {
  const money = (n: number | null) => (n === null ? null : minorToDecimal(n, exp));
  const q = report.euKor.quarterReport;
  const rows: (string | number | null)[][] = [
    ['quarter', 'from', 'to', 'due', 'country', 'in eu-kor', 'amount', 'whole euros', 'lines', 'note'],
  ];
  const head = [q.quarter, q.from, q.to, q.required ? q.due : null];

  if (!q.required) {
    rows.push([
      ...head,
      null,
      null,
      null,
      null,
      null,
      'No quarterly report due: EU-KOR didn’t apply in this quarter',
    ]);
  }
  for (const r of q.rows) {
    rows.push([
      ...head,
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
      ...head,
      'UNKNOWN',
      'no',
      money(q.unknownCountryAmount),
      null,
      q.unknownCountryLines,
      'Country not clear from the books: check these sales',
    ]);
  }
  rows.push([
    ...head,
    'TOTAL QUARTER',
    null,
    money(q.total),
    q.totalWhole,
    null,
    `EU total for ${report.year}: ${money(report.euKor.thisYear)} of ${money(report.euKor.limit)}`,
  ]);
  if (report.euKor.enabled && report.euKor.startsOn) {
    rows.push([...head, 'NOTE', null, null, null, null, `EU-KOR applies from ${report.euKor.startsOn}`]);
  }
  if (report.euKor.enabled && report.euKor.thisYearExceeded) {
    rows.push([
      ...head,
      'NOTE',
      null,
      null,
      null,
      null,
      `EU turnover passed €100,000: report it within ${EU_KOR_TERMINATION_DAYS} days`,
    ]);
  }
  return toCsv(rows);
}
