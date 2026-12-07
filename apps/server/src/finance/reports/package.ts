/**
 * The period package for the accountant (`finance.exportsPackage`): one ZIP per quarter (`2027-Q1`) or fiscal year
 * (`2027`; with `vatYear` the calendar year of a yearly VAT return), streamed, with:
 * - `reports/`: profit & loss, trial balance, the journal (read in pages), open items, and for books in EUR the VAT
 *   return and the comparison with the accountant's figures;
 * - `accountant/`: the *For your accountant* list, and the differences with the accountant's figures with the owner's
 *   explanations, as Compare shows them now;
 * - `originals/`: the period's originals by folder as Files places them, a photo's copy without its metadata (the
 *   archive's original stays as it is), and `originals/evidence.csv` linking each file to its dossiers, entries,
 *   imports and statements;
 * - `manifest.json`, last, with every file's size, SHA-256, dates and source, what was left out and why, and room for
 *   later sections (`PeriodPackageSection`).
 *
 * Every file covers the package's dates. The ledger CSVs (one account's lines) aren't in it: the journal holds every
 * line with its account, so an accountant can make any of them.
 *
 * Its figures and the list of originals are read in one short snapshot before the first byte goes out; the journal
 * then streams entries up to the snapshot's last number, and each original streams from disk one at a time.
 */
import {
  csvField,
  type FinanceComparison,
  type FinanceDate,
  type FinancePackageFileSource,
  type FinancePackageManifest,
  type FinancePackageManifestFile,
  type FinancePackageOmission,
  type FinancePackageSectionId,
  type FinancePackageSectionSummary,
  type PackagePeriodKey,
  toCsv,
  type VatFiling,
} from '@whombat/core';
import {
  addDays,
  currencyExponent,
  fiscalYearOf,
  fiscalYearRange,
  minorToDecimal,
  monthsOfFiscalYear,
  monthsOfPeriod,
  periodKind,
  periodRange,
  rangeIncludesKor,
  vatPeriodOf,
  vatSchemeForRange,
} from '@whombat/core/finance';
import { and, asc, eq, gt, gte, inArray, lte, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeDifferences,
  financeEntries,
  financeLines,
  financeReferenceBalances,
  financeReferenceVat,
} from '../../db/schema/index';
import { tServer } from '../../i18n/catalog';
import { ApiError, badRequest } from '../../lib/errors';
import type { FinanceArchive } from '../archive';
import { openItems } from '../booking/facts';
import { vatGuessCount } from '../booking/suspense-clearing';
import { loadAdminVatSchemes } from '../vat-schemes';
import type { AdministrationRow } from '../views';
import { accountantReport } from './accountant';
import { fiscalYearStart, inSnapshot, trialBalance } from './balances';
import {
  type Compared,
  compareFigures,
  comparisonView,
  type DifferenceRow,
  referenceImportUnderway,
} from './comparison';
import {
  formatAccountantCsv,
  formatComparisonCsv,
  formatOpenItemsCsv,
  formatProfitLossCsv,
  formatTrialBalanceCsv,
  formatVatCsv,
  JOURNAL_CSV_HEADER,
  journalCsvRow,
  type VatCsvScheme,
} from './csv';
import { type ExifStripResult, preparePackageCopy } from './exif-strip';
import {
  formatMissingInvoicesCsv,
  type MissingInvoicePackageRow,
  type MissingInvoicesReader,
} from './missing-invoices-package';
import {
  formatEvidenceCsv,
  loadPackageOriginals,
  type PackagedOriginalOutcome,
  type PackagedOriginalPlan,
} from './package-originals';
import { vatReturnWhole } from './vat';
import { alreadyCompressed, mayNeedZip64, streamZip, utf8Source, type ZipStreamEntry } from './zip-stream';

/** How many journal lines are read per query page when streaming `reports/journal.csv`. */
const DEFAULT_JOURNAL_PAGE_ROWS = 1_000;

/**
 * Context handed to the package's extra sections (the filed VAT returns, `vat-filing/package.ts`, and the ICP listing,
 * `reports/icp-package.ts`).
 */
export interface PeriodPackageSectionContext {
  administration: AdministrationRow;
  period: PackagePeriodKey;
  periodKind: 'quarter' | 'year';
  from: FinanceDate;
  to: FinanceDate;
  today: FinanceDate;
  /** The box's, for the day a document arrived. */
  timeZone: string;
  exp: number;
  /** The box's language, for the words a section writes in the manifest. */
  locale: string;
}

/**
 * A section another part of Finance adds to the period package (the filed VAT returns, `vat-filing/package.ts`, and the
 * ICP listing, `reports/icp-package.ts`): its files and manifest records, without rewriting the streaming ZIP pipeline.
 */
export interface PeriodPackageSection {
  id: FinancePackageSectionId;
  note?: string;
  sectionNote?(snapshotData: unknown, ctx: PeriodPackageSectionContext): string | undefined;
  readSnapshot(tx: Db | Tx, ctx: PeriodPackageSectionContext): Promise<unknown>;
  entries(
    snapshotData: unknown,
    ctx: PeriodPackageSectionContext,
    record: (file: FinancePackageManifestFile) => void,
    omit: (omission: FinancePackageOmission) => void,
  ): AsyncIterable<ZipStreamEntry>;
}

export interface PeriodPackageOptions {
  now?: Date;
  signal?: AbortSignal;
  /** Locale for human-readable omission messages in `manifest.json` (defaults to English). */
  locale?: string;
  /** The size of the pieces the ZIP is sent in (see `streamZip`). */
  pieceBytes?: number;
  journalPageRows?: number;
  /** Additional package sections to include (the download passes the filed VAT returns' `vat_filing` and the `icp`). */
  extraSections?: readonly PeriodPackageSection[];
  /** The payments with no invoice (`readPackageMissingInvoices`): when it finds any, adds `accountant/missing-invoices.csv`. */
  readMissingInvoices?: MissingInvoicesReader;
  /** A year is the calendar year of a yearly VAT return, not the fiscal year (`packagePeriodBounds`). */
  vatYear?: boolean;
}

/** One VAT return (and comparison) in the package, with its dates. */
export interface PackageVatPeriod {
  period: string;
  from: FinanceDate;
  to: FinanceDate;
}

export interface PackagePeriodBounds {
  periodKind: 'quarter' | 'year';
  from: FinanceDate;
  to: FinanceDate;
  /**
   * One span in the normal case; two spans if a calendar quarter crosses a non-quarter-aligned fiscal year
   * start (e.g. `fiscalYearStartMonth = 2`), so trial balance and P&L never fail across the boundary.
   */
  trialSpans: { from: FinanceDate; to: FinanceDate; suffix: string }[];
  /**
   * The VAT returns and comparisons in the package, which together cover `[from, to]` exactly. VAT runs by calendar,
   * so a fiscal year starting in July is its four quarters (its twelve months when the business files monthly or its
   * year doesn't start on a quarter), never the calendar year of the same number.
   */
  vatPeriods: PackageVatPeriod[];
  /** Every month, quarter and calendar year lying wholly inside `[from, to]`: whose differences and imports belong. */
  subPeriods: string[];
}

/**
 * Resolves a quarter (`2027-Q1`) or fiscal year (`2027`) into its dates, trial-balance spans and periods; with
 * `vatYear`, a year is the calendar year a yearly VAT return counts, which a fiscal year from May cuts in two.
 */
export function packagePeriodBounds(
  admin: Pick<AdministrationRow, 'fiscalYearStartMonth' | 'vatPeriod'>,
  period: PackagePeriodKey,
  vatYear = false,
): PackagePeriodBounds {
  const kind = periodKind(period);
  if (kind !== 'quarter' && kind !== 'year') {
    throw badRequest('A period package covers one quarter (for example 2027-Q1) or one year (2027).');
  }
  const byCalendar = kind === 'quarter' || vatYear;
  const range = byCalendar
    ? periodRange(period)
    : fiscalYearRange(Number(period), admin.fiscalYearStartMonth);
  const months = byCalendar
    ? monthsOfPeriod(period)
    : monthsOfFiscalYear(Number(period), admin.fiscalYearStartMonth);

  const inside = (key: string) => {
    const r = periodRange(key);
    return r.from >= range.from && r.to <= range.to;
  };
  const candidates = new Set<string>();
  for (const m of months) {
    candidates.add(m);
    candidates.add(vatPeriodOf(`${m}-01`, 'quarter'));
    candidates.add(vatPeriodOf(`${m}-01`, 'year'));
  }
  const subPeriods = [...candidates].filter(inside).sort();
  const quarters = subPeriods.filter((k) => periodKind(k) === 'quarter');
  const vatKeys = subPeriods.includes(period)
    ? [period]
    : admin.vatPeriod !== 'month' && quarters.length * 3 === months.length
      ? quarters
      : months;

  const fromFy = fiscalYearOf(range.from, admin.fiscalYearStartMonth);
  const toFy = fiscalYearOf(range.to, admin.fiscalYearStartMonth);
  let trialSpans: { from: FinanceDate; to: FinanceDate; suffix: string }[];
  if (fromFy === toFy) {
    trialSpans = [{ from: range.from, to: range.to, suffix: '' }];
  } else {
    const splitAt = fiscalYearStart(range.to, admin.fiscalYearStartMonth);
    const dayBefore = addDays(splitAt, -1);
    trialSpans = [
      { from: range.from, to: dayBefore, suffix: `-${range.from}_${dayBefore}` },
      { from: splitAt, to: range.to, suffix: `-${splitAt}_${range.to}` },
    ];
  }

  return {
    periodKind: kind,
    from: range.from,
    to: range.to,
    trialSpans,
    vatPeriods: vatKeys.map((key) => ({ period: key, ...periodRange(key) })),
    subPeriods,
  };
}

/** Clean ASCII ZIP download filename for an administration and period. */
export function packageFileName(admin: Pick<AdministrationRow, 'name'>, period: PackagePeriodKey): string {
  const slug =
    admin.name
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'business';
  return `finance-package-${slug}-${period}.zip`;
}

interface DifferenceExportRow {
  period: string;
  from: FinanceDate;
  to: FinanceDate;
  scope: 'account' | 'vat_rubric' | null;
  key: string | null;
  name: string | null;
  ours: number | null;
  theirs: number | null;
  difference: number | null;
  status: 'open' | 'explained' | 'waiting';
  /** The owner's explanation of these figures. */
  explanation: string | null;
  explainedAt: string | null;
  /** An explanation the owner gave before the figures changed, with the figures it was for when they're known. */
  earlierExplanation: string | null;
  earlierOurs: number | null;
  earlierTheirs: number | null;
}

/** Compare's view of each period that has figures to compare, with the stored differences it was made from. */
interface LiveComparisons {
  views: Map<string, FinanceComparison>;
  /** The stored difference behind each row of a period's view (`<scope> <key>`). */
  behind: Map<string, Map<string, DifferenceRow>>;
  /** Each closing day whose account balances the package lists, and the period it lists them under. */
  balanceOwner: Map<string, string>;
}

/** The month, quarter and calendar year that end on `day`. */
function keysEndingOn(day: FinanceDate): string[] {
  return (['month', 'quarter', 'year'] as const)
    .map((kind) => vatPeriodOf(day, kind))
    .filter((key) => periodRange(key).to === day);
}

/**
 * Whether an explanation was given for exactly these figures, read from the figures saved with it: Compare reopens a
 * difference whose figures move and keeps its words, so the figures can come back to what was explained.
 */
const explainsFigures = (d: DifferenceRow, f: Compared): boolean =>
  Boolean(d.explanation) && d.explainedOurs === f.ours && d.explainedTheirs === f.theirs;

/**
 * The stored difference shown beside an account's balance on a closing day, whatever period Compare stored it under
 * (a business that changed how often it files, an annual filer's year beside its fourth quarter): one whose
 * explanation was given for exactly these figures; else an explanation of earlier figures, this period's own first and
 * then the latest, with the figures it was given for; else this period's own open difference.
 */
function storedForBalance(
  candidates: readonly DifferenceRow[],
  f: Compared,
  period: string,
): DifferenceRow | undefined {
  const same = candidates.filter((d) => d.key === f.key);
  const theirs = f.theirs;
  const now = theirs === null ? undefined : same.find((d) => explainsFigures(d, f));
  // Shown as explained in both CSVs, however Compare left its status and figures.
  if (now && theirs !== null) return { ...now, status: 'explained', ours: f.ours, theirs };
  const earlier = same
    .filter((d) => d.explanation)
    .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  return (
    earlier.find((d) => d.periodKey === period) ?? earlier[0] ?? same.find((d) => d.periodKey === period)
  );
}

/**
 * Reads Compare's view of each of the package's periods (`subPeriods`) as Compare would show it now, without writing.
 *
 * Account balances are compared on closing days, not per period: the package lists them on the days Compare compares
 * them for the business (its VAT periods' last days, and for a yearly filer the last days of the VAT periods its year
 * package has), and on any day an earlier difference was stored for, under one period per day. A balance difference
 * is matched with what was stored for its day and account under any period, so an explanation stays with its balance
 * when the business files more or less often, and an annual filer's year explanation shows in its fourth quarter.
 * Other days' balances are left out, in `comparison.csv` too: an annual filer's quarter package lists the balances
 * its year package would for those days.
 *
 * VAT figures stay per period: every VAT period is compared for its own `comparison.csv`, and so is a period with VAT
 * figures or differences stored on it.
 */
async function liveComparisons(
  tx: Db | Tx,
  admin: AdministrationRow,
  bounds: PackagePeriodBounds,
  stop: () => void,
): Promise<LiveComparisons> {
  const covered = bounds.subPeriods;
  const ends = [...new Set(covered.map((k) => periodRange(k).to))];
  const endingOn = [...new Set(ends.flatMap(keysEndingOn))];
  const storedRows = await tx
    .select()
    .from(financeDifferences)
    .where(and(eq(financeDifferences.adminId, admin.id), inArray(financeDifferences.periodKey, endingOn)))
    .orderBy(asc(financeDifferences.periodKey), asc(financeDifferences.scope), asc(financeDifferences.key));
  const refVat = await tx
    .selectDistinct({ period: financeReferenceVat.periodKey })
    .from(financeReferenceVat)
    .where(and(eq(financeReferenceVat.adminId, admin.id), inArray(financeReferenceVat.periodKey, covered)));
  const refEnds = await tx
    .selectDistinct({ end: financeReferenceBalances.periodEnd })
    .from(financeReferenceBalances)
    .where(
      and(eq(financeReferenceBalances.adminId, admin.id), inArray(financeReferenceBalances.periodEnd, ends)),
    );
  const coveredSet = new Set(covered);
  // What is stored on each covered period, and each day's account differences under any period ending then.
  const stored = new Map<string, DifferenceRow[]>();
  const balancesStored = new Map<string, DifferenceRow[]>();
  for (const d of storedRows) {
    if (coveredSet.has(d.periodKey)) stored.set(d.periodKey, [...(stored.get(d.periodKey) ?? []), d]);
    if (d.scope !== 'account') continue;
    const day = periodRange(d.periodKey).to;
    balancesStored.set(day, [...(balancesStored.get(day) ?? []), d]);
  }
  const withVat = new Set(refVat.map((r) => r.period));
  const withBalances = new Set(refEnds.map((r) => String(r.end)));
  const vatKeys = new Set(bounds.vatPeriods.map((v) => v.period));

  // Compare's cadence: the business's VAT periods, and for a yearly filer the VAT periods of its year's package.
  const yearVat = new Map<number, Set<string>>();
  const yearVatKeys = (day: FinanceDate) => {
    const fy = fiscalYearOf(day, admin.fiscalYearStartMonth);
    let keys = yearVat.get(fy);
    if (!keys) {
      keys = new Set(packagePeriodBounds(admin, String(fy)).vatPeriods.map((v) => v.period));
      yearVat.set(fy, keys);
    }
    return keys;
  };
  const atCadence = (key: string) =>
    periodKind(key) === admin.vatPeriod ||
    (admin.vatPeriod === 'year' && yearVatKeys(periodRange(key).to).has(key));
  const balanceOwner = new Map<string, string>();
  for (const day of ends) {
    if (!keysEndingOn(day).some(atCadence) && !balancesStored.has(day)) continue;
    const keys = covered.filter((k) => periodRange(k).to === day);
    const owner =
      keys.find(atCadence) ??
      keys.find((k) => stored.get(k)?.some((d) => d.scope === 'account')) ??
      keys.find((k) => vatKeys.has(k)) ??
      keys[0];
    if (owner) balanceOwner.set(day, owner);
  }
  const waitingByEnd = new Map<string, boolean>();
  const isWaiting = async (end: string): Promise<boolean> => {
    const cached = waitingByEnd.get(end);
    if (cached !== undefined) return cached;
    const underway = (await referenceImportUnderway(tx, admin.id, end)) !== null;
    waitingByEnd.set(end, underway);
    return underway;
  };

  const views = new Map<string, FinanceComparison>();
  const behind = new Map<string, Map<string, DifferenceRow>>();
  for (const key of covered) {
    stop();
    const end = periodRange(key).to;
    const compared =
      vatKeys.has(key) ||
      stored.has(key) ||
      withVat.has(key) ||
      (balanceOwner.get(end) === key &&
        (withBalances.has(end) || balancesStored.has(end) || (await isWaiting(end))));
    if (!compared) continue;
    const figures = await compareFigures(tx, admin, key);
    const shown = balanceOwner.has(end)
      ? figures
      : { ...figures, rows: figures.rows.filter((f) => f.scope !== 'account') };
    const rows = new Map<string, DifferenceRow>();
    for (const d of stored.get(key) ?? []) if (d.scope !== 'account') rows.set(`${d.scope} ${d.key}`, d);
    for (const f of shown.rows) {
      if (f.scope !== 'account') continue;
      const d = storedForBalance(balancesStored.get(end) ?? [], f, key);
      if (d) rows.set(`${f.scope} ${f.key}`, d);
    }
    behind.set(key, rows);
    views.set(key, comparisonView(admin.id, key, shown, [...rows.values()]));
  }
  return { views, behind, balanceOwner };
}

/**
 * The rows of `accountant/differences.csv`: what Compare shows open or explained now for each period, and a period
 * whose accountant's figures are half imported as waiting (its figures aren't compared until the import is done). A
 * difference that went away or was resolved isn't there; an explanation stays beside the figures it was given for;
 * account rows appear once per closing day under the period `liveComparisons` lists them under, and a waiting row once
 * per closing day (under that period when it waits, else the first that does).
 */
function differenceRows(live: LiveComparisons): DifferenceExportRow[] {
  const ordered = [...live.views].sort(([a], [b]) => a.localeCompare(b));
  const waitingOwner = new Map<string, string>();
  for (const [period, view] of ordered) {
    if (!view.waiting) continue;
    const { to } = periodRange(period);
    const owner = live.balanceOwner.get(to);
    if (owner && live.views.get(owner)?.waiting) waitingOwner.set(to, owner);
    else if (!waitingOwner.has(to)) waitingOwner.set(to, period);
  }

  const rows: DifferenceExportRow[] = [];
  for (const [period, view] of ordered) {
    const { from, to } = periodRange(period);
    const none = { explanation: null, explainedAt: null, earlierExplanation: null, earlierOurs: null };
    if (view.waiting) {
      if (waitingOwner.get(to) !== period) continue;
      rows.push({
        period,
        from,
        to,
        scope: null,
        key: null,
        name: null,
        ours: null,
        theirs: null,
        difference: null,
        status: 'waiting',
        ...none,
        earlierTheirs: null,
      });
      continue;
    }
    const ownsAccounts = live.balanceOwner.get(to) === period;
    const stored = live.behind.get(period) ?? new Map<string, DifferenceRow>();
    for (const r of view.rows) {
      if (r.status !== 'open' && r.status !== 'explained') continue;
      if (r.scope === 'account' && !ownsAccounts) continue;
      const d = stored.get(`${r.scope} ${r.key}`);
      const base = {
        period,
        from,
        to,
        scope: r.scope,
        key: r.key,
        name: r.name,
        ours: r.ours,
        theirs: r.theirs,
        difference: r.difference,
      };
      if (r.status === 'explained') {
        rows.push({
          ...base,
          status: 'explained',
          ...none,
          explanation: d?.explanation ?? null,
          explainedAt: d?.explainedAt?.toISOString() ?? null,
          earlierTheirs: null,
        });
        continue;
      }
      // An explanation of figures that changed since: read the figures saved with the explanation itself,
      // never the row's current `ours`/`theirs` which Compare overwrites when amounts move or agree.
      const hasEarlier = Boolean(d?.explanation);
      rows.push({
        ...base,
        status: 'open',
        ...none,
        explainedAt: hasEarlier ? (d?.explainedAt?.toISOString() ?? null) : null,
        earlierExplanation: d?.explanation ?? null,
        earlierOurs: hasEarlier ? (d?.explainedOurs ?? null) : null,
        earlierTheirs: hasEarlier ? (d?.explainedTheirs ?? null) : null,
      });
    }
  }
  return rows;
}

function formatDifferencesCsv(rows: readonly DifferenceExportRow[], exp: number): string {
  const money = (n: number | null) => (n === null ? null : minorToDecimal(n, exp));
  return toCsv([
    [
      'period',
      'from',
      'to',
      'scope',
      'key',
      'name',
      'whombat',
      'accountant',
      'difference',
      'status',
      'explanation',
      'explained at',
      'earlier explanation',
      'earlier whombat',
      'earlier accountant',
    ],
    ...rows.map((r) => [
      r.period,
      r.from,
      r.to,
      r.scope,
      r.key,
      r.name,
      money(r.ours),
      money(r.theirs),
      money(r.difference),
      r.status,
      r.explanation,
      r.explainedAt,
      r.earlierExplanation,
      money(r.earlierOurs),
      money(r.earlierTheirs),
    ]),
  ]);
}

/** Streams `reports/journal.csv` page by page using keyset pagination on `(entry.number, line.lineNo)`. */
async function* streamJournalCsv(
  db: Db,
  adminId: string,
  from: FinanceDate,
  to: FinanceDate,
  maxEntryNumber: number,
  chartMap: ReadonlyMap<string, { code: string; name: string }>,
  exp: number,
  pageRows: number,
  signal?: AbortSignal,
): AsyncGenerator<Uint8Array> {
  yield Buffer.from(`${JOURNAL_CSV_HEADER.map(csvField).join(',')}\r\n`, 'utf8');
  if (maxEntryNumber <= 0) return;

  let lastEntryNum = 0;
  let lastLineNo = 0;
  for (;;) {
    if (signal?.aborted) throw new Error('Period package stream aborted');
    const afterClause =
      lastEntryNum > 0
        ? or(
            gt(financeEntries.number, lastEntryNum),
            and(eq(financeEntries.number, lastEntryNum), gt(financeLines.lineNo, lastLineNo)),
          )
        : undefined;

    const page = await db
      .select({
        number: financeEntries.number,
        date: financeEntries.entryDate,
        kind: financeEntries.kind,
        entry: financeEntries.description,
        lineNo: financeLines.lineNo,
        accountId: financeLines.accountId,
        description: financeLines.description,
        debit: financeLines.debit,
        credit: financeLines.credit,
        vatCode: financeLines.vatCode,
        vatRate: financeLines.vatRate,
        vatBase: financeLines.vatBase,
        itemRef: financeLines.itemRef,
        documentId: financeLines.documentId,
        bankLineId: financeLines.bankLineId,
        entryId: financeEntries.id,
        reverses: financeEntries.reversesEntryId,
      })
      .from(financeLines)
      .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
      .where(
        and(
          eq(financeLines.adminId, adminId),
          gte(financeEntries.entryDate, from),
          lte(financeEntries.entryDate, to),
          lte(financeEntries.number, maxEntryNumber),
          ...(afterClause ? [afterClause] : []),
        ),
      )
      .orderBy(asc(financeEntries.number), asc(financeLines.lineNo))
      .limit(pageRows);

    if (page.length === 0) break;
    let chunkText = '';
    for (const row of page) {
      const acc = chartMap.get(row.accountId) ?? { code: row.accountId, name: '' };
      const cells = journalCsvRow(
        {
          number: row.number,
          date: row.date,
          kind: row.kind,
          entry: row.entry,
          lineNo: row.lineNo,
          code: acc.code,
          account: acc.name,
          description: row.description,
          debit: row.debit,
          credit: row.credit,
          vatCode: row.vatCode,
          vatRate: row.vatRate,
          vatBase: row.vatBase,
          itemRef: row.itemRef,
          documentId: row.documentId,
          bankLineId: row.bankLineId,
          entryId: row.entryId,
          reverses: row.reverses,
        },
        exp,
      );
      chunkText += `${cells.map(csvField).join(',')}\r\n`;
      lastEntryNum = row.number;
      lastLineNo = row.lineNo;
    }
    yield Buffer.from(chunkText, 'utf8');
    if (page.length < pageRows) break;
  }
}

function isFinanceCode(err: unknown, code: string): boolean {
  if (!(err instanceof ApiError)) return false;
  const details = err.extra?.details as { code?: unknown } | undefined;
  return details?.code === code;
}

const CSV = 'text/csv; charset=utf-8';

/** Why a file is left out, in the box's language, for `manifest.json`. */
function leftOutMessage(locale: string, reason: FinancePackageOmission['reason']): string {
  return tServer(locale, `finance.package.omitted.${reason}`);
}

/**
 * Streams a complete accountant period package ZIP for `admin` and `period` (`YYYY-Q[1-4]` or `YYYY`).
 * Never buffers the whole archive or any individual file in memory.
 */
export async function* streamPeriodPackage(
  db: Db,
  archive: FinanceArchive,
  burrowId: string,
  admin: AdministrationRow,
  period: PackagePeriodKey,
  today: FinanceDate,
  timeZone: string,
  options: PeriodPackageOptions = {},
): AsyncGenerator<Uint8Array> {
  const bounds = packagePeriodBounds(admin, period, options.vatYear);
  const exp = currencyExponent(admin.baseCurrency);
  const now = options.now ?? new Date();
  const locale = options.locale ?? 'en';
  const pageRows = options.journalPageRows ?? DEFAULT_JOURNAL_PAGE_ROWS;
  const extraSections = options.extraSections ?? [];
  const sectionCtx: PeriodPackageSectionContext = {
    administration: admin,
    period,
    periodKind: bounds.periodKind,
    from: bounds.from,
    to: bounds.to,
    today,
    timeZone,
    exp,
    locale,
  };
  const stop = () => {
    if (options.signal?.aborted) throw new Error('Period package stream aborted');
  };

  // Phase 1: capture all report figures, chart snapshot, append-only journal cutoff and original metadata
  // in one short repeatable-read transaction, then release the connection before streaming bytes.
  const snapshot = await inSnapshot(db, async (tx) => {
    const accounts = await tx
      .select({ id: financeAccounts.id, code: financeAccounts.code, name: financeAccounts.name })
      .from(financeAccounts)
      .where(eq(financeAccounts.adminId, admin.id));
    const chartMap = new Map(accounts.map((a) => [a.id, { code: a.code, name: a.name }]));

    const [maxRow] = await tx
      .select({ max: sql<number>`coalesce(max(${financeEntries.number}), 0)::int` })
      .from(financeEntries)
      .where(eq(financeEntries.adminId, admin.id));
    const maxEntryNumber = Number(maxRow?.max ?? 0);

    const trialResults: {
      span: { from: FinanceDate; to: FinanceDate; suffix: string };
      tb: Awaited<ReturnType<typeof trialBalance>> | null;
      omissionReason?: 'no_retained_earnings' | 'too_large';
    }[] = [];

    for (const span of bounds.trialSpans) {
      stop();
      try {
        const tb = await trialBalance(tx, admin, span.from, span.to);
        trialResults.push({ span, tb });
      } catch (err) {
        if (isFinanceCode(err, 'no_retained_earnings')) {
          trialResults.push({
            span,
            tb: null,
            omissionReason: 'no_retained_earnings',
          });
        } else if (isFinanceCode(err, 'too_large')) {
          trialResults.push({
            span,
            tb: null,
            omissionReason: 'too_large',
          });
        } else {
          throw err;
        }
      }
    }

    stop();
    const openItemsList = await openItems(tx, [admin.id], { at: bounds.to });

    const vatReturns: {
      vat: PackageVatPeriod;
      data: Awaited<ReturnType<typeof vatReturnWhole>>;
      comparison: FinanceComparison;
      scheme: VatCsvScheme;
      vatGuesses: number;
    }[] = [];
    let differences: DifferenceExportRow[] = [];
    let waitingPeriods: string[] = [];
    if (admin.baseCurrency === 'EUR') {
      const live = await liveComparisons(tx, admin, bounds, stop);
      const schemes = await loadAdminVatSchemes(tx, admin);
      const filing = (admin.vatFiling as VatFiling | null) ?? null;
      for (const vat of bounds.vatPeriods) {
        stop();
        const comparison = live.views.get(vat.period);
        if (!comparison) throw new Error(`No comparison read for ${vat.period}.`);
        // The package's VAT file says what the CSV export says: the scheme over that period, not today's filing.
        const scheme: VatCsvScheme = {
          periodScheme: vatSchemeForRange(schemes, vat.from, vat.to, filing, admin.startDate),
          includesKor: rangeIncludesKor(schemes, vat.from, vat.to, filing, admin.startDate),
        };
        const data = await vatReturnWhole(tx, admin, vat.period);
        const vatGuesses = await vatGuessCount(tx, admin.id, data.report.from, data.report.to);
        vatReturns.push({ vat, data, comparison, scheme, vatGuesses });
      }
      differences = differenceRows(live);
      waitingPeriods = differences.filter((d) => d.status === 'waiting').map((d) => d.period);
    }

    stop();
    const accountantData = await accountantReport(tx, burrowId, admin, bounds.from, bounds.to, today);
    stop();
    const originals = await loadPackageOriginals(
      tx,
      burrowId,
      admin,
      bounds.from,
      bounds.to,
      bounds.subPeriods,
      timeZone,
    );

    const extraData = new Map<string, unknown>();
    for (const sec of extraSections) {
      stop();
      extraData.set(sec.id, await sec.readSnapshot(tx, sectionCtx));
    }

    let missingInvoices: readonly MissingInvoicePackageRow[] = [];
    if (options.readMissingInvoices) {
      stop();
      missingInvoices = await options.readMissingInvoices(tx, sectionCtx);
    }

    return {
      chartMap,
      maxEntryNumber,
      trialResults,
      openItemsList,
      vatReturns,
      differences,
      waitingPeriods,
      accountantData,
      originals,
      extraData,
      missingInvoices,
    };
  });

  // Phase 2: stream every entry into the ZIP, collecting exact sizes, SHA-256 digests and EXIF status for `manifest.json`.
  const manifestFiles: FinancePackageManifestFile[] = [];
  const omitted: FinancePackageOmission[] = [];
  const packagedOriginals: PackagedOriginalOutcome[] = [];
  let exifStrippedPhotos = 0;

  const recordFile = (file: FinancePackageManifestFile) => manifestFiles.push(file);
  const recordOmission = (item: FinancePackageOmission) => omitted.push(item);
  const csvEntry = (
    path: string,
    section: FinancePackageSectionId,
    text: string,
    source: FinancePackageFileSource,
  ): ZipStreamEntry => ({
    name: path,
    data: utf8Source(text),
    onWritten: (s) => recordFile({ path, section, mediaType: CSV, size: s.size, sha256: s.sha256, source }),
  });

  async function* packageEntries(): AsyncGenerator<ZipStreamEntry> {
    // 1. Profit & loss and Trial balance (one file each, or split across a broken fiscal-year boundary).
    for (const tr of snapshot.trialResults) {
      const plPath = `reports/profit-loss${tr.span.suffix}.csv`;
      const tbPath = `reports/trial-balance${tr.span.suffix}.csv`;
      if (!tr.tb) {
        const reason = tr.omissionReason ?? 'no_retained_earnings';
        const message = leftOutMessage(locale, reason);
        recordOmission({ path: plPath, section: 'reports', reason, message });
        recordOmission({ path: tbPath, section: 'reports', reason, message });
        continue;
      }
      const span = { from: tr.span.from, to: tr.span.to };
      yield csvEntry(plPath, 'reports', formatProfitLossCsv(tr.tb, exp), {
        kind: 'report',
        report: 'profit_loss',
        ...span,
      });
      yield csvEntry(tbPath, 'reports', formatTrialBalanceCsv(tr.tb, exp), {
        kind: 'report',
        report: 'trial_balance',
        ...span,
      });
    }

    // 2. Journal CSV — streamed page by page using the append-only entry cutoff from the snapshot.
    yield {
      name: 'reports/journal.csv',
      data: streamJournalCsv(
        db,
        admin.id,
        bounds.from,
        bounds.to,
        snapshot.maxEntryNumber,
        snapshot.chartMap,
        exp,
        pageRows,
        options.signal,
      ),
      onWritten: (s) =>
        recordFile({
          path: 'reports/journal.csv',
          section: 'reports',
          mediaType: CSV,
          size: s.size,
          sha256: s.sha256,
          source: { kind: 'report', report: 'journal', from: bounds.from, to: bounds.to },
        }),
    };

    // 3. Open items as of period end.
    yield csvEntry('reports/open-items.csv', 'reports', formatOpenItemsCsv(snapshot.openItemsList, exp), {
      kind: 'report',
      report: 'open_items',
      to: bounds.to,
    });

    // 4. VAT returns and comparisons (EUR books only; recorded in `omitted` otherwise), one per VAT period, each
    // named after its period when there are more.
    if (admin.baseCurrency !== 'EUR') {
      const msg = leftOutMessage(locale, 'vat_not_eur');
      recordOmission({ path: 'reports/vat.csv', section: 'reports', reason: 'vat_not_eur', message: msg });
      recordOmission({
        path: 'reports/comparison.csv',
        section: 'reports',
        reason: 'vat_not_eur',
        message: msg,
      });
    } else {
      const filing = (admin.vatFiling as VatFiling | null) ?? null;
      const several = snapshot.vatReturns.length > 1;
      for (const { vat, data, comparison, scheme, vatGuesses } of snapshot.vatReturns) {
        const suffix = several ? `-${vat.period}` : '';
        const dates = { period: vat.period, from: vat.from, to: vat.to };
        const vatCsv = formatVatCsv(
          data.report,
          data.review,
          filing,
          admin.vatCashScheme,
          exp,
          scheme,
          vatGuesses,
        );
        yield csvEntry(`reports/vat${suffix}.csv`, 'reports', vatCsv, {
          kind: 'report',
          report: 'vat',
          ...dates,
        });
        yield csvEntry(`reports/comparison${suffix}.csv`, 'reports', formatComparisonCsv(comparison, exp), {
          kind: 'report',
          report: 'comparison',
          ...dates,
        });
      }
    }

    // 5. Accountant section: the *For your accountant* list, and the differences with their explanations.
    yield csvEntry(
      'accountant/for-your-accountant.csv',
      'accountant',
      formatAccountantCsv(snapshot.accountantData, exp),
      { kind: 'accountant_list', from: bounds.from, to: bounds.to },
    );
    yield csvEntry(
      'accountant/differences.csv',
      'accountant',
      formatDifferencesCsv(snapshot.differences, exp),
      {
        kind: 'differences',
        period,
        subPeriods: bounds.subPeriods,
        ...(snapshot.waitingPeriods.length > 0 ? { waitingPeriods: snapshot.waitingPeriods } : {}),
      },
    );
    if (snapshot.missingInvoices.length > 0) {
      yield csvEntry(
        'accountant/missing-invoices.csv',
        'accountant',
        formatMissingInvoicesCsv(snapshot.missingInvoices, exp),
        { kind: 'missing_invoices', from: bounds.from, to: bounds.to },
      );
    }

    // 6. The originals by folder, one at a time: each is opened (and a photo checked) before its entry starts, so a
    // file that can't be read or cleaned is listed as left out rather than written empty or with its metadata.
    for (const plan of snapshot.originals) {
      stop();
      const copy = await preparePackageCopy(
        plan.mediaType,
        async (signal) => {
          if (signal?.aborted) throw new Error('Period package stream aborted');
          const stream = await archive.open(plan.archivePath);
          if (!stream) return null;
          if (signal?.aborted) {
            if (typeof stream.destroy === 'function') stream.destroy();
            throw new Error('Period package stream aborted');
          }
          return stream as AsyncIterable<Uint8Array>;
        },
        {
          expectedSize: plan.originalSize,
          statSize: () => archive.size(plan.archivePath),
          signal: options.signal,
        },
      );
      if (!copy.ok) {
        recordOmission({
          path: plan.packagePath,
          section: 'originals',
          reason: copy.reason,
          documentId: plan.documentId,
          message: leftOutMessage(locale, copy.reason),
        });
        continue;
      }
      const stripResult: ExifStripResult = { stripped: false };
      try {
        yield {
          name: plan.packagePath,
          data: copy.data(stripResult),
          compress: !alreadyCompressed(plan.mediaType),
          zip64: mayNeedZip64(plan.originalSize),
          mtime: plan.receivedAt ? new Date(plan.receivedAt) : now,
          onWritten: (s) => {
            if (stripResult.stripped) exifStrippedPhotos += 1;
            packagedOriginals.push({
              plan,
              packagedSha256: s.sha256,
              packagedSize: s.size,
              exifStripped: stripResult.stripped,
            });
            recordFile({
              path: plan.packagePath,
              section: 'originals',
              mediaType: plan.mediaType,
              size: s.size,
              sha256: s.sha256,
              source: {
                kind: 'archive_document',
                documentId: plan.documentId,
                originalName: plan.originalName,
                folder: plan.folder,
                day: plan.day,
                firstSource: plan.firstSource,
                receivedAt: plan.receivedAt,
                sources: plan.sources,
              },
              originalSha256: plan.originalSha256,
              exifStripped: stripResult.stripped,
              evidence: plan.evidence,
            });
          },
        };
      } finally {
        await copy.close();
      }
    }

    // 7. Evidence index linking every packaged original to dossiers, entries, imports, statements and hashes.
    yield csvEntry('originals/evidence.csv', 'originals', formatEvidenceCsv(packagedOriginals), {
      kind: 'evidence_index',
      from: bounds.from,
      to: bounds.to,
    });

    // 8. Extra sections (the filed VAT returns' `vat_filing` records, the ICP listings).
    for (const sec of extraSections) {
      yield* sec.entries(snapshot.extraData.get(sec.id), sectionCtx, recordFile, recordOmission);
    }

    // 9. `manifest.json` written last so every file's verified byte size, SHA-256 and EXIF status are exact.
    const countSection = (id: string) => manifestFiles.filter((f) => f.section === id).length;
    const sections: Record<string, FinancePackageSectionSummary> = {
      reports: { included: countSection('reports') > 0, fileCount: countSection('reports') },
      accountant: { included: countSection('accountant') > 0, fileCount: countSection('accountant') },
      originals: { included: countSection('originals') > 0, fileCount: countSection('originals') },
      vat_filing: {
        included: countSection('vat_filing') > 0,
        fileCount: countSection('vat_filing'),
        ...(countSection('vat_filing') === 0
          ? { note: tServer(locale, 'finance.package.vatFilingNone') }
          : {}),
      },
    };
    for (const sec of extraSections) {
      const n = countSection(sec.id);
      // A section's note says why it is empty; a section may word it from what it read.
      const note =
        sec.sectionNote?.(snapshot.extraData.get(sec.id), sectionCtx) ?? (n === 0 ? sec.note : undefined);
      sections[sec.id] = { included: n > 0, fileCount: n, ...(note ? { note } : {}) };
    }

    const manifest: FinancePackageManifest = {
      schemaVersion: 1,
      generatedAt: now.toISOString(),
      period,
      periodKind: bounds.periodKind,
      range: { from: bounds.from, to: bounds.to },
      asOf: today,
      partial: today < bounds.to,
      administration: {
        id: admin.id,
        name: admin.name,
        legalName: admin.legalName,
        legalForm: admin.legalForm,
        formKind: admin.formKind,
        vatFiling: admin.vatFiling,
        vatCashScheme: admin.vatCashScheme,
        baseCurrency: admin.baseCurrency,
        fiscalYearStartMonth: admin.fiscalYearStartMonth,
        startDate: admin.startDate,
        vatPeriod: admin.vatPeriod,
        officialFiler: admin.officialFiler,
      },
      sections,
      summary: {
        files: manifestFiles.length,
        originals: packagedOriginals.length,
        exifStrippedPhotos,
        accountantItems: snapshot.accountantData.items.length,
        openDifferences: snapshot.differences.filter((d) => d.status === 'open').length,
        explainedDifferences: snapshot.differences.filter((d) => d.status === 'explained').length,
        omittedFiles: omitted.length,
      },
      files: manifestFiles,
      omitted,
    };

    yield { name: 'manifest.json', data: utf8Source(`${JSON.stringify(manifest, null, 2)}\n`) };
  }

  yield* streamZip(packageEntries(), {
    now,
    timeZone,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.pieceBytes ? { pieceBytes: options.pieceBytes } : {}),
  });
}

export type { PackagedOriginalPlan };
