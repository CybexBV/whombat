/**
 * The period package's `icp` section (`PeriodPackageSection`): the Opgaaf ICP files of the filings the period's
 * quarters go in, and the EU-KOR quarterly turnover reports. Added to the package from `FINANCE_ICP_MINOR`.
 */
import type {
  FinancePackageManifestFile,
  FinancePackageOmission,
  IcpReport,
  PeriodKey,
  QuarterKey,
} from '@whombat/core';
import { monthsOfPeriod, periodRange } from '@whombat/core/finance';
import type { Db, Tx } from '../../db/client';
import { tServer } from '../../i18n/catalog';
import { loadSettingChanges } from '../dated-settings';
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

/** Every calendar quarter that has a day inside `[from, to]` (a broken fiscal year's quarters are taken in full). */
function quartersOverlapping(from: string, to: string): QuarterKey[] {
  const out: QuarterKey[] = [];
  for (let year = Number(from.slice(0, 4)); year <= Number(to.slice(0, 4)); year += 1) {
    for (const q of ['Q1', 'Q2', 'Q3', 'Q4'] as const) {
      const key = `${year}-${q}` as QuarterKey;
      const r = periodRange(key);
      if (r.to >= from && r.from <= to) out.push(key);
    }
  }
  return out;
}

export const icpPackageSection: PeriodPackageSection = {
  id: 'icp',

  sectionNote(snapshotData, ctx) {
    const snap = snapshotData as IcpPackageSnapshot | undefined;
    if (!snap?.eur) return undefined;
    if (snap.icpFiles.length === 0 && snap.euKorFiles.length === 0)
      return tServer(ctx.locale, 'finance.package.icp.none');
    return undefined;
  },

  async readSnapshot(tx: Db | Tx, ctx: PeriodPackageSectionContext): Promise<IcpPackageSnapshot> {
    const admin = ctx.administration;
    if (admin.baseCurrency !== 'EUR') {
      return { eur: false, icpFiles: [], euKorFiles: [] };
    }
    const changes = (await loadSettingChanges(tx, [admin.id])).get(admin.id) ?? [];
    const loaded = { changes };

    // Each period's report is read once, whichever quarter asks for it.
    const reports = new Map<PeriodKey, Promise<IcpReport>>();
    const reportOf = (p: PeriodKey) => {
      let rep = reports.get(p);
      if (!rep) {
        rep = readIcpReport(tx, admin, p, undefined, loaded);
        reports.set(p, rep);
      }
      return rep;
    };

    // The same choice for a quarter and a year package: a quarter that is one filing is its own file; a quarter
    // inside a yearly filing goes in the year's file; a quarter filed per month (or in parts as it passes €50,000)
    // gives a file per month, each naming the filing it goes in.
    const quarters = quartersOverlapping(ctx.from, ctx.to);
    const chosen: PeriodKey[] = [];
    for (const q of quarters) {
      const qRep = await reportOf(q);
      const filings = qRep.cadence.filings;
      if (qRep.cadence.periodIsFiling) chosen.push(q);
      else if (filings.length > 0 && filings.every((f) => f.kind === 'year'))
        chosen.push(q.slice(0, 4) as PeriodKey);
      else if (filings.length > 0) chosen.push(...(monthsOfPeriod(q) as PeriodKey[]));
    }
    const picked: IcpReport[] = [];
    for (const p of [...new Set(chosen)]) {
      const rep = await reportOf(p);
      if (rep.hasSupplies) picked.push(rep);
    }

    const single = picked.length === 1 && picked[0]?.period === ctx.period;
    const icpFiles = picked.map((rep) => ({
      path: single ? 'icp/icp.csv' : `icp/icp-${rep.period}.csv`,
      period: rep.period,
      from: rep.from,
      to: rep.to,
      csv: formatIcpCsv(rep, ctx.exp),
    }));

    // The EU-KOR quarterly report is due for every quarter EU-KOR applied in (even at €0), each quarter in full; its
    // bounds are in the manifest when the package's year cuts it.
    const euKorFiles: IcpPackageSnapshot['euKorFiles'] = [];
    const euKorQuarters: {
      quarter: QuarterKey;
      report: Awaited<ReturnType<typeof readVatThresholdsReport>>;
    }[] = [];
    for (const quarter of quarters) {
      const report = await readVatThresholdsReport(tx, admin, { quarter, today: ctx.today }, loaded);
      if (report.euKor.quarterReport.required) euKorQuarters.push({ quarter, report });
    }
    for (const { quarter, report } of euKorQuarters) {
      const qr = report.euKor.quarterReport;
      euKorFiles.push({
        path: euKorQuarters.length > 1 ? `icp/eu-kor-${quarter}.csv` : 'icp/eu-kor.csv',
        quarter,
        from: qr.from,
        to: qr.to,
        csv: formatEuKorCsv(report, ctx.exp),
      });
    }

    return { eur: true, icpFiles, euKorFiles };
  },

  async *entries(
    snapshotData: unknown,
    ctx: PeriodPackageSectionContext,
    record: (file: FinancePackageManifestFile) => void,
    omit: (omission: FinancePackageOmission) => void,
  ): AsyncIterable<ZipStreamEntry> {
    const snap = snapshotData as IcpPackageSnapshot;
    if (!snap.eur) {
      omit({
        path: 'icp/icp.csv',
        section: 'icp',
        reason: 'vat_not_eur',
        message: tServer(ctx.locale, 'finance.package.icp.notEur'),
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
