/**
 * The filed returns in the period package for the accountant (`vat_filing` section): for each VAT period inside the
 * package's dates marked *Filed*, its figures as filed, the journal's cut-off, its settlement and payment, and the
 * correction rule when it changed since. One JSON record per return and a CSV summary of them all.
 */
import { toCsv, type VatFilingCorrection, type VatFilingRecord } from '@whombat/core';
import { minorToDecimal, periodRange } from '@whombat/core/finance';
import type { Db, Tx } from '../../db/client';
import { tServer } from '../../i18n/catalog';
import type { PeriodPackageSection } from '../reports/package';
import { utf8Source } from '../reports/zip-stream';
import { datingRules } from './arrival';
import { byFirstDay } from './cadence';
import { outstandingCorrection } from './corrections';
import { filedRubricsNow } from './documents';
import { closedMonths, type FilingRow, filingChart, liveFilings, paidOnPeriod } from './facts';
import { vatCadence } from './movement';
import { filedSettlementPlan } from './plan';
import { filingRecord } from './view';

interface FiledReturn {
  period: string;
  record: VatFilingRecord;
  correction: VatFilingCorrection | null;
}

async function filedReturns(
  tx: Db | Tx,
  admin: Parameters<PeriodPackageSection['readSnapshot']>[1]['administration'],
  from: string,
  to: string,
  today: string,
  timeZone: string,
): Promise<FiledReturn[]> {
  if (admin.baseCurrency !== 'EUR') return [];
  // Every live filing, also outside the dates: a later return may have taken in an earlier one's correction.
  const all = await liveFilings(tx, admin.id);
  const filings = [...all.values()].filter((f: FilingRow) => {
    const span = periodRange(f.periodKey);
    return span.from >= from && span.to <= to;
  });
  if (filings.length === 0) return [];
  const [chart, cadenceOn, closed] = await Promise.all([
    filingChart(tx, admin.id),
    vatCadence(tx, admin),
    closedMonths(tx, admin.id),
  ]);
  const dating = { timeZone, rules: await datingRules(tx, admin, { cadenceOn, closed }) };
  const paid = await paidOnPeriod(
    tx,
    admin.id,
    chart,
    filings.map((f) => f.periodKey),
  );
  const out: FiledReturn[] = [];
  for (const f of filings.sort((a, b) => byFirstDay(a.periodKey, b.periodKey))) {
    // Only a return a booking changed since it was filed is read again; the others keep their frozen figures.
    const now = f.changeFoundOn === null ? f.rubrics : await filedRubricsNow(tx, admin, dating, f);
    const { plan } = await filedSettlementPlan(tx, admin.id, f, chart, cadenceOn, closed);
    out.push({
      period: f.periodKey,
      record: await filingRecord(
        tx,
        chart,
        f,
        paid.get(f.periodKey) ?? 0,
        f.fiveG !== null && plan.kind === 'nothing',
      ),
      correction: outstandingCorrection(f, now, today, all.values()),
    });
  }
  return out;
}

/** The section, its note when no return in the dates is marked filed in the package's language. */
export function vatFilingPackageSection(locale: string | undefined): PeriodPackageSection {
  return {
    id: 'vat_filing',
    note: tServer(locale, 'finance.package.vatFilingNone'),
    readSnapshot: (tx, ctx) =>
      filedReturns(tx, ctx.administration, ctx.from, ctx.to, ctx.today, ctx.timeZone),
    async *entries(data, ctx, record) {
      const returns = (data as FiledReturn[] | undefined) ?? [];
      if (returns.length === 0) return;
      const money = (n: number | null) => (n === null ? null : minorToDecimal(n, ctx.exp));
      for (const r of returns) {
        const path = `vat-filing/${r.period}.json`;
        const text = `${JSON.stringify({ period: r.period, ...r.record, correction: r.correction }, null, 2)}\n`;
        yield {
          name: path,
          data: utf8Source(text),
          onWritten: (s) =>
            record({
              path,
              section: 'vat_filing',
              mediaType: 'application/json',
              size: s.size,
              sha256: s.sha256,
              source: { kind: 'vat_filing', period: r.period },
            }),
        };
      }
      const summary = toCsv([
        [
          'period',
          'filed on',
          'filed by',
          '5g filed',
          '5g computed',
          'cut-off entry',
          'settlement',
          'paid',
          'payment',
          'correction',
        ],
        ...returns.map((r) => [
          r.period,
          r.record.filedOn,
          r.record.filedBy,
          money(r.record.fiveG),
          money(r.record.computedFiveG),
          r.record.cutoffEntryNumber,
          r.record.settlement.state,
          money(r.record.paid),
          r.record.payment,
          r.correction ? `${r.correction.rule} (${money(r.correction.difference)})` : null,
        ]),
      ]);
      const path = 'vat-filing/filed-returns.csv';
      yield {
        name: path,
        data: utf8Source(summary),
        onWritten: (s) =>
          record({
            path,
            section: 'vat_filing',
            mediaType: 'text/csv',
            size: s.size,
            sha256: s.sha256,
            source: { kind: 'vat_filing', period: ctx.period },
          }),
      };
    },
  };
}
