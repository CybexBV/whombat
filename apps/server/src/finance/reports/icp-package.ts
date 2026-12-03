/**
 * Extensible period-package section (`PeriodPackageSection`, item 10 FIN-1925) for item 17 (Opgaaf ICP) and item 16
 * part 2 (quarterly EU-KOR turnover report). Added to the period package ZIP at `FINANCE_ICP_MINOR+`.
 */
import type { FinancePackageManifestFile, FinancePackageOmission, PeriodKey, QuarterKey } from '@whombat/core';
import { monthsOfPeriod, periodKind, periodRange, vatPeriodOf } from '@whombat/core/finance';
import type { Db, Tx } from '../../db/client';
import { formatIcpCsv, readIcpReport } from './icp';
import type { PeriodPackageSection, PeriodPackageSectionContext } from './package';
import { formatEuKorCsv, readVatThresholdsReport } from './thresholds';
import { utf8Source, type ZipStreamEntry } from './zip-stream';

const CSV = 'text/csv; charset=utf-8';

interface IcpPackageSnapshot {
  eur: boolean;
  icpFiles: {
    path: string;
    period: PeriodKey;
    from: string;
    to: string;
    csv: string;
  }[];
  euKorFiles: {
    path: string;
    quarter: QuarterKey;
    from: string;
    to: string;
    csv: string;
  }[];
}

/** Collects every calendar quarter lying wholly inside `[from, to]`. */
function quartersInBounds(from: string, to: string): QuarterKey[] {
  const out = new Set<QuarterKey>();
  let year = Number(from.slice(0, 4));
  const endYear = Number(to.slice(0, 4));
  while (year <= endYear) {
    for (const q of ['Q1', 'Q2', 'Q3', 'Q4'] as const) {
      const key = `${year}-${q}` as QuarterKey;
      const r = periodRange(key);
      if (r.from >= from && r.to <= to) out.add(key);
    }
    year += 1;
  }
  return [...out].sort();
}

/** Collects every calendar month lying inside `[from, to]`. */
function monthsInBounds(from: string, to: string): PeriodKey[] {
  const out: PeriodKey[] = [];
  let year = Number(from.slice(0, 4));
  let month = Number(from.slice(5, 7));
  const endYm = to.slice(0, 7);
  while (`${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}` <= endYm) {
    out.push(`${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}` as PeriodKey);
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return out;
}

export const icpPackageSection: PeriodPackageSection = {
  id: 'icp',

  sectionNote(snapshotData) {
    const snap = snapshotData as IcpPackageSnapshot | undefined;
    if (!snap || !snap.eur) return undefined;
    if (snap.icpFiles.length === 0 && snap.euKorFiles.length === 0) {
      return 'No intra-Community EU supplies in this period.';
    }
    return undefined;
  },

  async readSnapshot(tx: Db | Tx, ctx: PeriodPackageSectionContext): Promise<IcpPackageSnapshot> {
    const admin = ctx.administration;
    if (admin.baseCurrency !== 'EUR') {
      return { eur: false, icpFiles: [], euKorFiles: [] };
    }

    // Decide which ICP period(s) cover the package's bounds:
    // - Quarter package: read the quarter report; if effective cadence is already monthly (not a crossing quarter),
    //   also keep the monthly breakdown when supplies exist, otherwise keep the single quarter ICP file.
    // - Year package: single calendar-year file if aligned and permitted yearly, else quarterly (or monthly if chosen).
    const icpPeriods: PeriodKey[] = [];
    if (ctx.periodKind === 'quarter') {
      const qRep = await readIcpReport(tx, admin, ctx.period);
      if (qRep.cadence.effective === 'month' && !qRep.cadence.crossingQuarter && qRep.hasSupplies) {
        icpPeriods.push(...monthsOfPeriod(ctx.period));
      } else {
        icpPeriods.push(ctx.period);
      }
    } else {
      const calendarYearAligned =
        ctx.from === `${ctx.period}-01-01` && ctx.to === `${ctx.period}-12-31`;
      if (calendarYearAligned && admin.icpPeriod === 'year' && admin.icpYearlyPermit) {
        const yRep = await readIcpReport(tx, admin, ctx.period);
        if (!yRep.cadence.goodsMonthlyRequired) {
          icpPeriods.push(ctx.period);
        } else {
          icpPeriods.push(...monthsInBounds(ctx.from, ctx.to));
        }
      } else if (admin.icpPeriod === 'month') {
        icpPeriods.push(...monthsInBounds(ctx.from, ctx.to));
      } else {
        const quarters = quartersInBounds(ctx.from, ctx.to);
        icpPeriods.push(...(quarters.length * 3 === monthsInBounds(ctx.from, ctx.to).length ? quarters : monthsInBounds(ctx.from, ctx.to)));
      }
    }

    const reports = [];
    for (const p of icpPeriods) {
      const rep = await readIcpReport(tx, admin, p);
      if (rep.hasSupplies) reports.push(rep);
    }

    const singleIcp = reports.length === 1 && periodKind(reports[0]?.period ?? '') === ctx.periodKind;
    const icpFiles = reports.map((rep) => ({
      path: singleIcp ? 'icp/icp.csv' : `icp/icp-${rep.period}.csv`,
      period: rep.period,
      from: rep.from,
      to: rep.to,
      csv: formatIcpCsv(rep, ctx.exp),
    }));

    // EU-KOR quarterly turnover report is required every quarter (even at €0) when EU-KOR is enabled.
    const euKorFiles: IcpPackageSnapshot['euKorFiles'] = [];
    if (admin.euKor) {
      const quarters =
        ctx.periodKind === 'quarter'
          ? [ctx.period as QuarterKey]
          : quartersInBounds(ctx.from, ctx.to);
      if (quarters.length === 0) {
        const q = vatPeriodOf(ctx.from, 'quarter') as QuarterKey;
        quarters.push(q);
      }
      const several = quarters.length > 1;
      for (const quarter of quarters) {
        const thresh = await readVatThresholdsReport(tx, admin, { quarter, today: ctx.today });
        const qr = thresh.euKor.quarterReport;
        euKorFiles.push({
          path: several ? `icp/eu-kor-${quarter}.csv` : 'icp/eu-kor.csv',
          quarter,
          from: qr.from,
          to: qr.to,
          csv: formatEuKorCsv(thresh, ctx.exp),
        });
      }
    }

    return { eur: true, icpFiles, euKorFiles };
  },

  async *entries(
    snapshotData: unknown,
    _ctx: PeriodPackageSectionContext,
    record: (file: FinancePackageManifestFile) => void,
    omit: (omission: FinancePackageOmission) => void,
  ): AsyncIterable<ZipStreamEntry> {
    const snap = snapshotData as IcpPackageSnapshot;
    if (!snap.eur) {
      omit({
        path: 'icp/icp.csv',
        section: 'icp',
        reason: 'vat_not_eur',
        message: 'Dutch Opgaaf ICP and EU-KOR apply only to books kept in EUR.',
      });
      return;
    }

    for (const f of snap.icpFiles) {
      yield {
        name: f.path,
        data: utf8Source(f.csv),
        onWritten: (s) =>
          record({
            path: f.path,
            section: 'icp',
            mediaType: CSV,
            size: s.size,
            sha256: s.sha256,
            source: { kind: 'icp', period: f.period, from: f.from, to: f.to },
          }),
      };
    }

    for (const f of snap.euKorFiles) {
      yield {
        name: f.path,
        data: utf8Source(f.csv),
        onWritten: (s) =>
          record({
            path: f.path,
            section: 'icp',
            mediaType: CSV,
            size: s.size,
            sha256: s.sha256,
            source: { kind: 'eu_kor', period: f.quarter, from: f.from, to: f.to },
          }),
      };
    }
  },
};
