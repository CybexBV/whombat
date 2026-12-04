/**
 * Dutch ICP listing (`Opgaaf intracommunautaire prestaties` / `Opgaaf ICP`): each box 3b line in the period of its
 * supply (goods by invoice date at the latest the 15th of the month after, services by when they were supplied),
 * credits of an earlier filing as corrections of that filing, and the filings and due dates of the cadence that
 * applied then (`@whombat/core/finance` `icp.ts` has the rules and the Belastingdienst pages, read 2026-12-04).
 */
import {
  type FinanceDate,
  type IcpFiling,
  type IcpReport,
  type PeriodKey,
  type QuarterKey,
  toCsv,
  type VatFiling,
} from '@whombat/core';
import {
  type AdminSettingChange,
  addDays,
  addMinor,
  addMonths,
  buildIcpListing,
  evaluateIcpCadence,
  type IcpSupplyLineInput,
  icpFilingContaining,
  icpGoodsCadenceDay,
  icpSupplyDay,
  minorToDecimal,
  periodKind,
  periodRange,
  previousQuartersOf,
  quarterOfDay,
  quarterOfPeriod,
  vatSchemeForRange,
} from '@whombat/core/finance';
import type { Db, Tx } from '../../db/client';
import { icpSettingsFor, loadSettingChanges } from '../dated-settings';
import { inSnapshot } from '../ledger/snapshot';
import { loadAdminVatSchemes } from '../vat-schemes';
import type { AdministrationRow } from '../views';
import { type EnrichedRevenueLine, loadEnrichedRevenueLines } from './revenue-lines';
import { requireEuroBooks, vatReturnWhole } from './vat';

type Reader = Db | Tx;

/** Months after a period still read for supplies of it invoiced later. */
const LATE_INVOICE_MONTHS = 3;

/** Reads the complete Dutch ICP listing for `admin` and `period` inside one repeatable-read snapshot. */
export async function icpReport(
  db: Reader,
  admin: AdministrationRow,
  period: PeriodKey,
  protocolMinor?: number,
): Promise<IcpReport> {
  requireEuroBooks(admin);
  return inSnapshot(db, (tx) => readIcpReport(tx, admin, period, protocolMinor));
}

/** Reads the Dutch ICP listing inside an existing snapshot transaction. */
export async function readIcpReport(
  tx: Reader,
  admin: AdministrationRow,
  period: PeriodKey,
  protocolMinor?: number,
  loaded?: { changes?: readonly AdminSettingChange[] },
): Promise<IcpReport> {
  requireEuroBooks(admin);
  const kind = periodKind(period);
  if (kind === null) throw new RangeError('not a period');
  const { from, to } = periodRange(period);
  const year = Number(period.slice(0, 4));
  const yearStart = `${String(year).padStart(4, '0')}-01-01`;
  const yearEnd = `${String(year).padStart(4, '0')}-12-31`;

  const firstTargetQuarter: QuarterKey = kind === 'year' ? `${year}-Q1` : quarterOfPeriod(period);
  const lookbackFrom = periodRange(previousQuartersOf(firstTargetQuarter)[0] as QuarterKey).from;
  // The months after the year too: a supply of the year invoiced later counts in it, for the listing and the permit.
  const queryTo = periodRange(addMonths(yearEnd.slice(0, 7) as PeriodKey, LATE_INVOICE_MONTHS)).to;
  const queryFrom = lookbackFrom < yearStart ? lookbackFrom : yearStart;

  const [{ report: vat }, allLines, schemes, changes] = await Promise.all([
    vatReturnWhole(tx, admin, period, protocolMinor),
    loadEnrichedRevenueLines(tx, [admin.id], queryFrom, queryTo, { withCredits: true }),
    loadAdminVatSchemes(tx, admin),
    loaded?.changes
      ? Promise.resolve(loaded.changes)
      : loadSettingChanges(tx, [admin.id]).then((m) => m.get(admin.id) ?? []),
  ]);
  const filing = (admin.vatFiling as VatFiling | null) ?? null;

  const box3bRow = vat.rubrics.find((r) => r.rubric === '3b');
  const box3bBase = box3bRow?.base ?? 0;
  const box3bWhole = box3bRow?.baseWhole ?? 0;

  const supplies: (IcpSupplyLineInput & { line: EnrichedRevenueLine })[] = [];
  const goodsByMonth = new Map<PeriodKey, number>();
  const turnoverByYear = new Map<number, number>();
  const euSuppliesByYear = new Map<number, number>();
  const add = (m: Map<number, number>, y: number, amount: number) =>
    m.set(y, addMinor(m.get(y) ?? 0, amount));
  /** Counts a line in the year totals and the goods per month; returns its ICP day when it is an EU supply. */
  const ingest = (line: EnrichedRevenueLine) => {
    const lineYear = Number(line.entryDate.slice(0, 4));
    // Interest, grants and what the owner says isn't a sale are no supplies (as the KOR reads them).
    const notASale =
      line.account?.sales === false && (line.vatCode === 'none' || line.vatCode === 'nl_exempt');
    if (
      line.vatCode !== null &&
      line.vatCode !== 'review' &&
      line.vatCode !== 'nl_private_use' &&
      !notASale
    ) {
      add(turnoverByYear, lineYear, line.amount);
    }
    if (line.vatCode !== 'eu_goods' && line.vatCode !== 'eu_services') return null;
    const supplyKind = line.vatCode === 'eu_goods' ? ('goods' as const) : ('services' as const);
    const at = icpSupplyDay({ kind: supplyKind, invoiceDate: line.invoiceDate, supplyDate: line.supplyDate });
    // The permit's €15,000 counts a supply in the year the listing puts it in (a December service invoiced in January).
    add(euSuppliesByYear, Number(at.day.slice(0, 4)), line.amount);
    if (supplyKind === 'goods') {
      // A correction counts against the filing it amends for the cadence, not the quarter it was booked in.
      const month = icpGoodsCadenceDay(line).slice(0, 7) as PeriodKey;
      goodsByMonth.set(month, addMinor(goodsByMonth.get(month) ?? 0, line.amount));
    }
    return { supplyKind, ...at };
  };
  for (const line of allLines) {
    const at = ingest(line);
    if (!at) continue;
    supplies.push({
      line,
      lineId: line.lineId,
      entryId: line.entryId,
      entryNumber: line.entryNumber,
      entryDate: line.entryDate,
      icpDate: at.day,
      datedByInvoice: at.datedByInvoice,
      kind: at.supplyKind,
      amount: line.amount,
      counterpartyId: line.counterpartyId,
      counterpartyName: line.counterpartyName,
      vatId: line.customerVatId,
      corrects: null,
    });
  }

  // A credit of a supply from before the loaded months needs that supply's quarter, the 4 before it and its year.
  let earliestOriginal: FinanceDate | null = null;
  for (const s of supplies) {
    if (s.amount >= 0 || !s.line.credits) continue;
    const day = icpSupplyDay({ kind: s.kind, ...s.line.credits }).day;
    if (earliestOriginal === null || day < earliestOriginal) earliestOriginal = day;
  }
  if (earliestOriginal !== null) {
    const lookback = periodRange(previousQuartersOf(quarterOfDay(earliestOriginal))[0] as QuarterKey).from;
    const originalYearStart = `${earliestOriginal.slice(0, 4)}-01-01`;
    const needFrom = lookback < originalYearStart ? lookback : originalYearStart;
    if (needFrom < queryFrom) {
      const older = await loadEnrichedRevenueLines(tx, [admin.id], needFrom, addDays(queryFrom, -1), {
        withCredits: true,
      });
      for (const line of older) ingest(line);
    }
  }

  const settingsFor = icpSettingsFor(admin, changes);
  const cadenceOf = (p: PeriodKey) => {
    const span = periodRange(p);
    const pYear = Number(p.slice(0, 4));
    return evaluateIcpCadence({
      period: p,
      settingsFor,
      yearlyThroughout: settingsFor.yearlyThroughout,
      vatYearlyThroughout: settingsFor.vatYearlyThroughout,
      periodScheme: vatSchemeForRange(schemes, span.from, span.to, filing, admin.startDate),
      goodsByMonth,
      yearlyTotalTurnover: turnoverByYear.get(pYear) ?? 0,
      yearlyEuSupplies: euSuppliesByYear.get(pYear) ?? 0,
    });
  };
  const cadence = cadenceOf(period);

  // A credit whose original was listed in an earlier filing corrects that filing.
  const filingsByQuarter = new Map<QuarterKey, readonly IcpFiling[]>();
  const filingOfDay = (day: FinanceDate): IcpFiling | null => {
    const q = quarterOfDay(day);
    let filings = filingsByQuarter.get(q);
    if (!filings) {
      filings = cadenceOf(q).filings;
      filingsByQuarter.set(q, filings);
    }
    return icpFilingContaining(filings, day);
  };
  for (const s of supplies) {
    if (s.amount >= 0 || !s.line.credits || s.icpDate < from || s.icpDate > to) continue;
    const originalDay = icpSupplyDay({ kind: s.kind, ...s.line.credits }).day;
    const original = filingOfDay(originalDay);
    const own = filingOfDay(s.icpDate);
    if (original && (!own || original.to < own.from)) s.corrects = { from: original.from, to: original.to };
  }

  const listing = buildIcpListing(supplies, { from, to }, box3bBase, box3bWhole);
  const hasSupplies =
    listing.goods.length > 0 ||
    listing.services.length > 0 ||
    listing.corrections.length > 0 ||
    listing.issues.length > 0 ||
    box3bBase !== 0;
  // An empty period files nothing in the filings that lie inside it, so it carries no date to file them by; a period
  // inside a larger filing keeps that filing's date, which other periods' supplies may need.
  const insideLarger = cadence.filings.some((f) => f.from < from || f.to > to);
  const shownCadence =
    hasSupplies || insideLarger
      ? cadence
      : {
          ...cadence,
          due: null,
          dueSource: null,
          filings: cadence.filings.map((f) => ({ ...f, due: null })),
        };

  return {
    administrationId: admin.id,
    period,
    from,
    to,
    closed: vat.closed,
    hasSupplies,
    vatFiling: filing,
    vatScheme: vatSchemeForRange(schemes, from, to, filing, admin.startDate),
    cadence: shownCadence,
    goods: listing.goods,
    services: listing.services,
    corrections: listing.corrections,
    issues: listing.issues,
    listedHere: listing.listedHere,
    listedElsewhere: listing.listedElsewhere,
    servicesDatedByInvoice: listing.servicesDatedByInvoice,
    box3b: listing.box3b,
    overPortalRowLimit: listing.overPortalRowLimit,
  };
}

/** The CSV's note on which filing these figures go in (the same headings for a month, a quarter and a year). */
function filingNote(report: IcpReport): string {
  const c = report.cadence;
  if (!report.hasSupplies)
    return 'No Opgaaf ICP needed: nothing was supplied to other EU countries in this period';
  if (c.filings.length === 0) return 'No Opgaaf ICP for this period (no VAT returns)';
  const when = (f: { due: string | null }) => (f.due ? `due ${f.due}` : 'enter the date on your permit');
  if (c.periodIsFiling) return `This period is one filing, ${when(c.filings[0] as { due: string | null })}`;
  if (c.yearlyPermit.hasPermit && !c.yearlyPermit.eligible && periodKind(report.period) === 'year') {
    return 'The conditions for the yearly filing are no longer met: tell the tax office in writing, and file per quarter';
  }
  return 'These figures are for checking: they go in the filings listed here';
}

/** Formats an `IcpReport` as CSV (English headers, plain decimal amounts, formula-neutralized via `toCsv`). */
export function formatIcpCsv(report: IcpReport, exp: number): string {
  const money = (n: number | null) => (n === null ? null : minorToDecimal(n, exp));
  const blank = (n: number) => Array.from({ length: n }, () => null);
  const rows: (string | number | null)[][] = [
    [
      'section',
      'country',
      'vat id',
      'vat number',
      'counterparty',
      'amount',
      'whole euros',
      'lines',
      'entry',
      'date',
      'note',
    ],
  ];

  // An empty period needs no filing, so it has no date to file by.
  rows.push(['filing', ...blank(8), report.hasSupplies ? report.cadence.due : null, filingNote(report)]);
  if (report.hasSupplies && !report.cadence.periodIsFiling) {
    for (const f of report.cadence.filings) {
      rows.push([
        'filing part',
        ...blank(8),
        f.due,
        `${f.kind} ${f.from} to ${f.to}${f.due ? `, due ${f.due}` : ', enter the date on your permit'}`,
      ]);
    }
  }

  const customer = (section: string, r: IcpReport['goods'][number], note: string | null = null) => [
    section,
    r.countryCode,
    r.vatId,
    r.vatNumber,
    r.counterpartyName,
    money(r.amount),
    r.amountWhole,
    r.lineCount,
    null,
    null,
    note,
  ];
  for (const r of report.goods) rows.push(customer('goods', r));
  for (const r of report.services) rows.push(customer('services', r));
  for (const r of report.corrections) {
    rows.push(
      customer(`correction ${r.kind}`, r, `corrects the filing for ${r.correctsFrom} to ${r.correctsTo}`),
    );
  }
  for (const i of report.issues) {
    rows.push([
      'issue',
      null,
      i.vatId,
      null,
      i.counterpartyName,
      money(i.amount),
      null,
      1,
      i.entryNumber,
      i.entryDate,
      `${i.kind}: ${i.reason}`,
    ]);
  }
  for (const l of report.listedHere) {
    rows.push([
      'listed here',
      null,
      null,
      null,
      l.counterpartyName,
      money(l.amount),
      null,
      1,
      l.entryNumber,
      l.icpDate,
      `${l.kind}, booked on ${l.entryDate}`,
    ]);
  }
  for (const l of report.listedElsewhere) {
    rows.push([
      'listed elsewhere',
      null,
      null,
      null,
      l.counterpartyName,
      money(l.amount),
      null,
      1,
      l.entryNumber,
      l.icpDate,
      `${l.kind}, booked on ${l.entryDate}`,
    ]);
  }
  if (report.servicesDatedByInvoice > 0) {
    rows.push([
      'to check',
      ...blank(6),
      report.servicesDatedByInvoice,
      null,
      null,
      'services dated by their invoice: the document doesn’t say when they were supplied',
    ]);
  }

  const b = report.box3b;
  rows.push([
    'total icp',
    ...blank(4),
    money(b.icpTotalBase),
    b.icpTotalWhole,
    report.goods.length + report.services.length,
    null,
    null,
    b.matchesBox3b ? 'Matches VAT return box 3b' : `Differs from box 3b by ${money(b.differenceCents)}`,
  ]);
  if (report.corrections.length > 0) {
    rows.push([
      'total corrections',
      ...blank(4),
      money(b.icpCorrectionsBase),
      null,
      report.corrections.length,
      null,
      null,
      null,
    ]);
  }
  rows.push(['vat return box 3b', ...blank(4), money(b.box3bBase), b.box3bWhole, null, null, null, null]);

  return toCsv(rows);
}
