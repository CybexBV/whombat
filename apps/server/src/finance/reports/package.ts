/**
 * Streamed period package for the accountant (`finance.exportsPackage`, session minor 46).
 *
 * Builds a single ZIP archive per quarter (`2027-Q1`) or year (`2027`) containing:
 * - `reports/`: profit & loss, trial balance, journal (streamed in pages), open items, VAT return (EUR),
 *   and comparison with the accountant's figures (EUR);
 * - `accountant/`: item 8's *For your accountant* list and all differences with owner explanations;
 * - `originals/`: archived originals by folder (`purchases`, `sales`, `receipts`, `other`, `imports`)
 *   with photo EXIF/metadata stripped on the packaged copy while archive originals stay byte-for-byte on disk,
 *   plus `originals/evidence.csv` linking every file to its dossiers, entries, imports and statements;
 * - `manifest.json` written last with every file's verified size, SHA-256, source, evidence links, omissions,
 *   and a reserved `vat_filing` section slot (plus extensible `PeriodPackageSection` contributors) for item 14.
 *
 * Snapshot & memory design:
 * - Reads report summaries, chart snapshot, `maxEntryNumber` and original metadata inside one short repeatable-read
 *   snapshot, then releases the database transaction before streaming files over the network.
 * - `reports/journal.csv` streams append-only entries (`number <= maxEntryNumber`) in pages of 1,000 lines using
 *   the snapshot's chart map, and each archive original streams from disk one file at a time through `streamZip`.
 */
import {
  csvField,
  type FinanceDate,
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
  vatPeriodOf,
} from '@whombat/core/finance';
import { and, asc, eq, gt, gte, inArray, lte, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeAccounts, financeDifferences, financeEntries, financeLines } from '../../db/schema/index';
import { ApiError, badRequest } from '../../lib/errors';
import type { FinanceArchive } from '../archive';
import { openItems } from '../booking/facts';
import type { AdministrationRow } from '../views';
import { accountantReport } from './accountant';
import { fiscalYearStart, inSnapshot, trialBalance } from './balances';
import { compareFigures, comparisonView, storedDifferences } from './comparison';
import {
  formatAccountantCsv,
  formatComparisonCsv,
  formatOpenItemsCsv,
  formatProfitLossCsv,
  formatTrialBalanceCsv,
  formatVatCsv,
  JOURNAL_CSV_HEADER,
  journalCsvRow,
} from './csv';
import { type ExifStripResult, streamForPackage } from './exif-strip';
import {
  formatEvidenceCsv,
  loadPackageOriginals,
  type PackagedOriginalOutcome,
  type PackagedOriginalPlan,
} from './package-originals';
import { vatReturnWhole } from './vat';
import { shouldStoreEntry, streamZip, utf8Source, type ZipStreamEntry } from './zip-stream';

/** How many journal lines are read per query page when streaming `reports/journal.csv`. */
const DEFAULT_JOURNAL_PAGE_ROWS = 1_000;

/** Context handed to extensible package sections (such as item 14's future `vat_filing` section). */
export interface PeriodPackageSectionContext {
  administration: AdministrationRow;
  period: PackagePeriodKey;
  periodKind: 'quarter' | 'year';
  from: FinanceDate;
  to: FinanceDate;
  today: FinanceDate;
  exp: number;
}

/**
 * Extension point for later Finance releases (specifically item 14: VAT return filed & settled) to add files
 * and manifest records to the period package without rewriting the streaming ZIP pipeline.
 */
export interface PeriodPackageSection {
  id: FinancePackageSectionId;
  note?: string;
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
  journalPageRows?: number;
  /** Additional package sections to include (room for item 14's `vat_filing` section). */
  extraSections?: readonly PeriodPackageSection[];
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
  /** `period` itself plus every quarter/month key overlapping `[from, to]` (for differences and imports). */
  subPeriods: string[];
}

/** Resolves a quarter (`2027-Q1`) or year (`2027`) into book dates, trial-balance spans and sub-period keys. */
export function packagePeriodBounds(
  admin: Pick<AdministrationRow, 'fiscalYearStartMonth'>,
  period: PackagePeriodKey,
): PackagePeriodBounds {
  const kind = periodKind(period);
  if (kind !== 'quarter' && kind !== 'year') {
    throw badRequest('A period package covers one quarter (for example 2027-Q1) or one year (2027).');
  }
  const range =
    kind === 'quarter' ? periodRange(period) : fiscalYearRange(Number(period), admin.fiscalYearStartMonth);

  const subSet = new Set<string>([period]);
  if (kind === 'quarter') {
    for (const m of monthsOfPeriod(period)) subSet.add(m);
  } else {
    const months = monthsOfFiscalYear(Number(period), admin.fiscalYearStartMonth);
    for (const m of months) {
      subSet.add(m);
      subSet.add(vatPeriodOf(`${m}-01`, 'quarter'));
    }
  }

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
    subPeriods: [...subSet],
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
  scope: 'account' | 'vat_rubric';
  key: string;
  name: string | null;
  ours: number;
  theirs: number | null;
  difference: number;
  status: 'open' | 'explained';
  explanation: string | null;
  explainedAt: string | null;
}

function formatDifferencesCsv(rows: readonly DifferenceExportRow[], exp: number): string {
  const money = (n: number | null) => (n === null ? null : minorToDecimal(n, exp));
  return toCsv([
    [
      'period',
      'scope',
      'key',
      'name',
      'whombat',
      'accountant',
      'difference',
      'status',
      'explanation',
      'explained at',
    ],
    ...rows.map((r) => [
      r.period,
      r.scope,
      r.key,
      r.name,
      money(r.ours),
      money(r.theirs),
      money(r.difference),
      r.status,
      r.explanation,
      r.explainedAt,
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
  const bounds = packagePeriodBounds(admin, period);
  const exp = currencyExponent(admin.baseCurrency);
  const now = options.now ?? new Date();
  const pageRows = options.journalPageRows ?? DEFAULT_JOURNAL_PAGE_ROWS;
  const extraSections = options.extraSections ?? [];
  const sectionCtx: PeriodPackageSectionContext = {
    administration: admin,
    period,
    periodKind: bounds.periodKind,
    from: bounds.from,
    to: bounds.to,
    today,
    exp,
  };

  // Phase 1: capture all report figures, chart snapshot, append-only journal cutoff and original metadata
  // in one short repeatable-read transaction, then release the connection before streaming bytes.
  const snapshot = await inSnapshot(db, async (tx) => {
    const accounts = await tx
      .select({ id: financeAccounts.id, code: financeAccounts.code, name: financeAccounts.name })
      .from(financeAccounts)
      .where(eq(financeAccounts.adminId, admin.id));
    const chartMap = new Map(accounts.map((a) => [a.id, { code: a.code, name: a.name }]));
    const nameByCode = new Map(accounts.map((a) => [a.code, a.name]));

    const [maxRow] = await tx
      .select({ max: sql<number>`coalesce(max(${financeEntries.number}), 0)::int` })
      .from(financeEntries)
      .where(eq(financeEntries.adminId, admin.id));
    const maxEntryNumber = Number(maxRow?.max ?? 0);

    const trialResults: {
      span: { from: FinanceDate; to: FinanceDate; suffix: string };
      tb: Awaited<ReturnType<typeof trialBalance>> | null;
      omissionReason?: 'no_retained_earnings' | 'too_large';
      omissionMessage?: string;
    }[] = [];

    for (const span of bounds.trialSpans) {
      try {
        const tb = await trialBalance(tx, admin, span.from, span.to);
        trialResults.push({ span, tb });
      } catch (err) {
        if (isFinanceCode(err, 'no_retained_earnings')) {
          trialResults.push({
            span,
            tb: null,
            omissionReason: 'no_retained_earnings',
            omissionMessage: 'No retained earnings account is configured for earlier fiscal years.',
          });
        } else if (isFinanceCode(err, 'too_large')) {
          trialResults.push({
            span,
            tb: null,
            omissionReason: 'too_large',
            omissionMessage: 'Balances add up past the exact range.',
          });
        } else {
          throw err;
        }
      }
    }

    const openItemsList = await openItems(tx, [admin.id], { at: bounds.to });

    let vatReportData: Awaited<ReturnType<typeof vatReturnWhole>> | null = null;
    let comparisonData: ReturnType<typeof comparisonView> | null = null;
    let vatOmittedReason: 'vat_not_eur' | null = null;

    if (admin.baseCurrency === 'EUR') {
      vatReportData = await vatReturnWhole(tx, admin, period);
      const compared = await compareFigures(tx, admin, period);
      const storedForPeriod = await storedDifferences(tx, admin.id, period);
      comparisonData = comparisonView(admin.id, period, compared, storedForPeriod);
    } else {
      vatOmittedReason = 'vat_not_eur';
    }

    const storedAllDiffs = await tx
      .select()
      .from(financeDifferences)
      .where(
        and(
          eq(financeDifferences.adminId, admin.id),
          inArray(financeDifferences.periodKey, bounds.subPeriods),
        ),
      )
      .orderBy(asc(financeDifferences.periodKey), asc(financeDifferences.scope), asc(financeDifferences.key));

    const accountantData = await accountantReport(tx, burrowId, admin, bounds.from, bounds.to, today);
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
      extraData.set(sec.id, await sec.readSnapshot(tx, sectionCtx));
    }

    return {
      chartMap,
      nameByCode,
      maxEntryNumber,
      trialResults,
      openItemsList,
      vatReportData,
      comparisonData,
      vatOmittedReason,
      storedAllDiffs,
      accountantData,
      originals,
      extraData,
    };
  });

  // Merge live comparison differences (for `period`) with stored differences (across `period` and sub-periods).
  const differenceRows: DifferenceExportRow[] = [];
  const diffSeen = new Set<string>();
  if (snapshot.comparisonData && !snapshot.comparisonData.waiting) {
    for (const r of snapshot.comparisonData.rows) {
      if (r.status !== 'open' && r.status !== 'explained') continue;
      const k = `${period}|${r.scope}|${r.key}`;
      diffSeen.add(k);
      differenceRows.push({
        period,
        scope: r.scope,
        key: r.key,
        name: r.name,
        ours: r.ours,
        theirs: r.theirs,
        difference: r.difference,
        status: r.status,
        explanation: r.explanation ?? null,
        explainedAt: r.explainedAt ?? null,
      });
    }
  }
  for (const d of snapshot.storedAllDiffs) {
    const k = `${d.periodKey}|${d.scope}|${d.key}`;
    if (diffSeen.has(k)) continue;
    diffSeen.add(k);
    differenceRows.push({
      period: d.periodKey,
      scope: d.scope,
      key: d.key,
      name: d.scope === 'account' ? (snapshot.nameByCode.get(d.key) ?? null) : null,
      ours: d.ours,
      theirs: d.theirs,
      difference: d.ours - d.theirs,
      status: d.status,
      explanation: d.explanation,
      explainedAt: d.explainedAt?.toISOString() ?? null,
    });
  }
  differenceRows.sort(
    (a, b) =>
      a.period.localeCompare(b.period) || a.scope.localeCompare(b.scope) || a.key.localeCompare(b.key),
  );

  // Phase 2: stream every entry into the ZIP, collecting exact sizes, SHA-256 digests and EXIF status for `manifest.json`.
  const manifestFiles: FinancePackageManifestFile[] = [];
  const omitted: FinancePackageOmission[] = [];
  const packagedOriginals: PackagedOriginalOutcome[] = [];
  let exifStrippedPhotos = 0;

  const recordFile = (file: FinancePackageManifestFile) => manifestFiles.push(file);
  const recordOmission = (item: FinancePackageOmission) => omitted.push(item);

  async function* packageEntries(): AsyncGenerator<ZipStreamEntry> {
    // 1. Profit & loss and Trial balance (one file each, or split across a broken fiscal-year boundary).
    for (const tr of snapshot.trialResults) {
      const plPath = `reports/profit-loss${tr.span.suffix}.csv`;
      const tbPath = `reports/trial-balance${tr.span.suffix}.csv`;
      if (!tr.tb) {
        const reason = tr.omissionReason ?? 'no_retained_earnings';
        const message = tr.omissionMessage ?? 'Unavailable for this period.';
        recordOmission({ path: plPath, section: 'reports', reason, message });
        recordOmission({ path: tbPath, section: 'reports', reason, message });
        continue;
      }
      const plCsv = formatProfitLossCsv(tr.tb, exp);
      yield {
        name: plPath,
        data: utf8Source(plCsv),
        method: 'deflate',
        onWritten: (s) =>
          recordFile({
            path: plPath,
            section: 'reports',
            mediaType: 'text/csv; charset=utf-8',
            size: s.size,
            sha256: s.sha256,
            source: { kind: 'report', report: 'profit_loss', from: tr.span.from, to: tr.span.to },
          }),
      };

      const tbCsv = formatTrialBalanceCsv(tr.tb, exp);
      yield {
        name: tbPath,
        data: utf8Source(tbCsv),
        method: 'deflate',
        onWritten: (s) =>
          recordFile({
            path: tbPath,
            section: 'reports',
            mediaType: 'text/csv; charset=utf-8',
            size: s.size,
            sha256: s.sha256,
            source: { kind: 'report', report: 'trial_balance', from: tr.span.from, to: tr.span.to },
          }),
      };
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
      method: 'deflate',
      onWritten: (s) =>
        recordFile({
          path: 'reports/journal.csv',
          section: 'reports',
          mediaType: 'text/csv; charset=utf-8',
          size: s.size,
          sha256: s.sha256,
          source: { kind: 'report', report: 'journal', from: bounds.from, to: bounds.to },
        }),
    };

    // 3. Open items as of period end.
    const openCsv = formatOpenItemsCsv(snapshot.openItemsList, exp);
    yield {
      name: 'reports/open-items.csv',
      data: utf8Source(openCsv),
      method: 'deflate',
      onWritten: (s) =>
        recordFile({
          path: 'reports/open-items.csv',
          section: 'reports',
          mediaType: 'text/csv; charset=utf-8',
          size: s.size,
          sha256: s.sha256,
          source: { kind: 'report', report: 'open_items', to: bounds.to },
        }),
    };

    // 4. VAT return & comparison (EUR books only; recorded in `omitted` otherwise).
    if (snapshot.vatOmittedReason === 'vat_not_eur') {
      const msg = 'Dutch VAT return and comparison apply only to books kept in EUR.';
      recordOmission({ path: 'reports/vat.csv', section: 'reports', reason: 'vat_not_eur', message: msg });
      recordOmission({
        path: 'reports/comparison.csv',
        section: 'reports',
        reason: 'vat_not_eur',
        message: msg,
      });
    } else if (snapshot.vatReportData && snapshot.comparisonData) {
      const filing = (admin.vatFiling as VatFiling | null) ?? null;
      const vatCsv = formatVatCsv(
        snapshot.vatReportData.report,
        snapshot.vatReportData.review,
        filing,
        admin.vatCashScheme,
        exp,
      );
      yield {
        name: 'reports/vat.csv',
        data: utf8Source(vatCsv),
        method: 'deflate',
        onWritten: (s) =>
          recordFile({
            path: 'reports/vat.csv',
            section: 'reports',
            mediaType: 'text/csv; charset=utf-8',
            size: s.size,
            sha256: s.sha256,
            source: { kind: 'report', report: 'vat', period },
          }),
      };

      const cmpCsv = formatComparisonCsv(snapshot.comparisonData, exp);
      yield {
        name: 'reports/comparison.csv',
        data: utf8Source(cmpCsv),
        method: 'deflate',
        onWritten: (s) =>
          recordFile({
            path: 'reports/comparison.csv',
            section: 'reports',
            mediaType: 'text/csv; charset=utf-8',
            size: s.size,
            sha256: s.sha256,
            source: { kind: 'report', report: 'comparison', period },
          }),
      };
    }

    // 5. Accountant section: Item 8's *For your accountant* list + differences and explanations.
    const acctCsv = formatAccountantCsv(snapshot.accountantData, exp);
    yield {
      name: 'accountant/for-your-accountant.csv',
      data: utf8Source(acctCsv),
      method: 'deflate',
      onWritten: (s) =>
        recordFile({
          path: 'accountant/for-your-accountant.csv',
          section: 'accountant',
          mediaType: 'text/csv; charset=utf-8',
          size: s.size,
          sha256: s.sha256,
          source: { kind: 'accountant_list', from: bounds.from, to: bounds.to },
        }),
    };

    const diffsCsv = formatDifferencesCsv(differenceRows, exp);
    yield {
      name: 'accountant/differences.csv',
      data: utf8Source(diffsCsv),
      method: 'deflate',
      onWritten: (s) =>
        recordFile({
          path: 'accountant/differences.csv',
          section: 'accountant',
          mediaType: 'text/csv; charset=utf-8',
          size: s.size,
          sha256: s.sha256,
          source: { kind: 'differences', period, subPeriods: bounds.subPeriods },
        }),
    };

    // 6. Archived originals by folder — streamed one file at a time with photo EXIF stripped on the packaged copy.
    for (const plan of snapshot.originals) {
      const diskSize = await archive.size(plan.archivePath);
      if (diskSize === null) {
        recordOmission({
          path: plan.packagePath,
          section: 'originals',
          reason: 'missing_file',
          documentId: plan.documentId,
          message: 'Original file is missing from the archive on disk.',
        });
        continue;
      }
      const stripResult: ExifStripResult = { stripped: false };
      yield {
        name: plan.packagePath,
        data: streamForPackage(
          plan.mediaType,
          async () => {
            const stream = await archive.open(plan.archivePath);
            if (!stream) return null;
            return stream as AsyncIterable<Uint8Array>;
          },
          stripResult,
        ),
        method: shouldStoreEntry(plan.mediaType) ? 'store' : 'deflate',
        mtime: new Date(plan.receivedAt),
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
    }

    // 7. Evidence index linking every packaged original to dossiers, entries, imports, statements and hashes.
    const evidenceCsv = formatEvidenceCsv(packagedOriginals);
    yield {
      name: 'originals/evidence.csv',
      data: utf8Source(evidenceCsv),
      method: 'deflate',
      onWritten: (s) =>
        recordFile({
          path: 'originals/evidence.csv',
          section: 'originals',
          mediaType: 'text/csv; charset=utf-8',
          size: s.size,
          sha256: s.sha256,
          source: { kind: 'evidence_index', from: bounds.from, to: bounds.to },
        }),
    };

    // 8. Extensible sections (room for item 14's `vat_filing` records).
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
          ? { note: 'Reserved for VAT return filing and settlement records.' }
          : {}),
      },
    };
    for (const sec of extraSections) {
      const n = countSection(sec.id);
      sections[sec.id] = { included: n > 0, fileCount: n, ...(sec.note ? { note: sec.note } : {}) };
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
        openDifferences: differenceRows.filter((d) => d.status === 'open').length,
        explainedDifferences: differenceRows.filter((d) => d.status === 'explained').length,
        omittedFiles: omitted.length,
      },
      files: manifestFiles,
      omitted,
    };

    yield {
      name: 'manifest.json',
      data: utf8Source(`${JSON.stringify(manifest, null, 2)}\n`),
      method: 'deflate',
    };
  }

  yield* streamZip(packageEntries(), { now, ...(options.signal ? { signal: options.signal } : {}) });
}

export type { PackagedOriginalPlan };
