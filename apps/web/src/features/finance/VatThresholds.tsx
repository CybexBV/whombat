/**
 * The VAT limits panel under Reports → VAT return (`finance.reportsThresholds`):
 * - KOR (€20,000 this year and last, counted as the tax office counts turnover, the bookings to check, the sale that
 *   passes it and End KOR from that sale)
 * - EU-KOR (€100,000 in the EU, and the quarterly turnover report of the quarter picked here, with its CSV)
 * - goods sent to private customers in other EU countries (€10,000), and sales abroad without a VAT id to check
 */
import { useFinanceCsv, useFinanceThresholdsReport } from '@whombat/client/finance/react';
import type { FinanceAdministration, QuarterKey, ThresholdBookings } from '@whombat/core';
import { monthOf, periodKind, quarterOfPeriod, visibleVatThresholds } from '@whombat/core/finance';
import { useState } from 'react';
import { cx } from '../../components/cx';
import { saveBlob } from '../../lib/saveBlob';
import { useAccountLabel } from './accountNames';
import { EndKorDialog, type KorEnded } from './EndKor';
import type { FinanceFormat } from './format';
import { Dot, fin, PlainSelect, TabLink, today } from './parts';

export function VatThresholds({
  burrow,
  admin,
  period,
  fmt,
}: {
  burrow: string;
  admin: FinanceAdministration;
  period: string;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const day = today();
  const year = Number(period.slice(0, 4));
  // The EU-KOR report has a quarter of its own, picked here; it starts at the VAT period's quarter.
  const [picked, setPicked] = useState<QuarterKey | null>(null);
  const quarter: QuarterKey = picked?.startsWith(`${year}-`) ? picked : euKorFirstQuarter(period, day);
  const query = useFinanceThresholdsReport({
    params: { burrow },
    query: { administrationId: admin.id, year, quarter },
  });
  const csv = useFinanceCsv(burrow);
  const [confirmEndDay, setConfirmEndDay] = useState<string | null>(null);
  const [ended, setEnded] = useState<KorEnded | null>(null);
  const [csvFailed, setCsvFailed] = useState(false);
  const label = useAccountLabel();

  const report = query.data;
  if (!report) return null;

  // Only show threshold cards once turnover reaches 70 % of a limit, once crossed, or when active/flagged to check.
  const vis = visibleVatThresholds(report, { korJustEnded: ended !== null });
  if (!vis.any) return null;

  const { kor, euKor, distanceSales } = report;
  const cur = admin.baseCurrency;
  const prevYear = report.year - 1;
  const quarterReport = euKor.quarterReport;
  // EU-KOR shows while it applies and, after it ends, for the quarters it applied in: their reports stay reachable.
  const euKorShown = euKor.enabled || euKor.appliedQuarters.length > 0;
  // The quarters of this year it applied in, up to today's.
  const quarters = euKor.appliedQuarters.filter((q) => q <= quarterOfPeriod(monthOf(day)) || q === quarter);
  if (!quarters.includes(quarter)) quarters.push(quarter);
  quarters.sort();

  const excludedParts: string[] = [];
  if (kor.abroadExcluded !== 0)
    excludedParts.push(t('fin.thr.kor.exAbroad', { amount: fmt.money(kor.abroadExcluded, cur) }));
  if (kor.noneOnStandardExcluded !== 0) {
    excludedParts.push(
      t('fin.thr.kor.exNoneStandard', { amount: fmt.money(kor.noneOnStandardExcluded, cur) }),
    );
  }

  const exportEuKorCsv = async () => {
    setCsvFailed(false);
    try {
      const text = await csv({ administrationId: admin.id, report: 'eu_kor', period: quarterReport.quarter });
      saveBlob(
        new Blob([text], { type: 'text/csv;charset=utf-8' }),
        `${admin.name}-eu-kor-${quarterReport.quarter}.csv`,
      );
    } catch {
      setCsvFailed(true);
    }
  };

  // “None sold” only when nothing waits on the list to check either.
  const distanceNote =
    distanceSales.optedForeign && distanceSales.optedFrom
      ? 'opted'
      : distanceSales.foreignVat
        ? 'foreignVat'
        : distanceSales.status !== 'ok'
          ? distanceSales.status
          : distanceSales.thisYear === 0 && distanceSales.toCheck.count === 0
            ? 'none'
            : 'ok';

  const crossing = kor.crossingSale;
  const canEndKorNow = kor.korActiveOnCrossing && crossing !== null && crossing.entryDate <= day;
  // A list about accounts names them and says where to tell what they hold.
  const counted = (key: string, b: ThresholdBookings) => {
    const text = fmt.tp(key as never, b.count, { amount: fmt.money(b.amount, cur) });
    const accounts = b.accounts ?? [];
    if (accounts.length === 0) return text;
    const names = accounts.map((a) => label(a)).join(', ');
    return `${text} ${fmt.tp('fin.thr.setAccounts', accounts.length, { accounts: names })}`;
  };

  return (
    <section className={fin.card} data-vat-thresholds={report.year}>
      <div className={fin.ch}>
        <div>
          <h3>{t('fin.thr.title', { year: report.year })}</h3>
          <small>{t('fin.thr.sub')}</small>
        </div>
      </div>

      {/* KOR (€20,000) */}
      {vis.kor ? (
        <div className={cx(fin.row, fin.rowWrapNarrow)} data-threshold-kor={kor.status}>
          <div className={fin.tx}>
            <div className={fin.stateLine}>
              <Dot tone={kor.status === 'ok' ? 'ok' : 'warn'} />
              <b>{t('fin.thr.kor.title')}</b>
            </div>
            <small>
              {t('fin.thr.kor.thisYear', { year: report.year })}: {fmt.money(kor.thisYear, cur)} /{' '}
              {fmt.money(kor.limit, cur)} ·{' '}
              {kor.previousYear !== null
                ? `${t('fin.thr.kor.prevYear', { year: prevYear })}: ${fmt.money(kor.previousYear, cur)}${
                    kor.previousYearComplete ? '' : ` (${t('fin.thr.kor.prevPartial')})`
                  }`
                : t('fin.thr.kor.prevNone', { year: prevYear })}
            </small>
            {kor.exemptCounted.count > 0 ? (
              <>
                <small data-kor-exempt-counted={kor.exemptCounted.count}>
                  {counted('fin.thr.kor.exemptCounted', kor.exemptCounted)}
                </small>
                <BookingLinks admin={admin} bookings={kor.exemptCounted} fmt={fmt} />
              </>
            ) : null}
            {kor.exemptToCheck.count > 0 ? (
              <>
                <small className={fin.warnText} data-kor-exempt-to-check={kor.exemptToCheck.count}>
                  {counted('fin.thr.kor.exemptToCheck', kor.exemptToCheck)}
                </small>
                <BookingLinks admin={admin} bookings={kor.exemptToCheck} fmt={fmt} />
              </>
            ) : null}
            {kor.incomeToCheck.count > 0 ? (
              <>
                <small className={fin.warnText} data-kor-income-to-check={kor.incomeToCheck.count}>
                  {counted('fin.thr.kor.incomeToCheck', kor.incomeToCheck)}
                </small>
                <BookingLinks admin={admin} bookings={kor.incomeToCheck} fmt={fmt} />
              </>
            ) : null}
            {excludedParts.length > 0 ? (
              <small>{t('fin.thr.kor.excluded', { items: excludedParts.join(', ') })}</small>
            ) : null}
            {kor.needsVat.count > 0 ? (
              <>
                <small className={fin.warnText} data-kor-needs-vat={kor.needsVat.count}>
                  {counted('fin.thr.kor.needsVat', kor.needsVat)}
                </small>
                <BookingLinks admin={admin} bookings={kor.needsVat} fmt={fmt} />
              </>
            ) : null}
            {kor.toReview.count > 0 ? (
              <small className={fin.warnText}>{fmt.tp('fin.thr.kor.toReview', kor.toReview.count)}</small>
            ) : null}
            {crossing ? (
              <small className={fin.warnText} data-kor-crossing={crossing.entryNumber}>
                {t('fin.thr.kor.crossing', {
                  entry: crossing.entryNumber,
                  date: fmt.day(crossing.entryDate),
                  amount: fmt.money(crossing.amount, cur),
                  year: report.year,
                })}
                {!crossing.taxed ? ` ${t('fin.thr.kor.crossingUntaxed')}` : ''}
              </small>
            ) : null}
            {kor.korActiveOnCrossing && crossing && crossing.entryDate > day ? (
              <small>{t('fin.thr.kor.endFuture', { date: fmt.day(crossing.entryDate) })}</small>
            ) : null}
            {ended ? (
              <small className={fin.okText} data-kor-ended="">
                {t('fin.thr.kor.endDone', { dayBefore: fmt.day(ended.dayBefore), date: fmt.day(ended.date) })}
                {ended.redrafted > 0 ? ` ${fmt.tp('fin.thr.kor.endRedrafted', ended.redrafted)}` : ''}
              </small>
            ) : kor.korEndedOn && !kor.korActiveToday ? (
              <small data-kor-ended-on={kor.korEndedOn}>
                {t('fin.thr.kor.ended', { date: fmt.day(kor.korEndedOn) })}
              </small>
            ) : null}
          </div>
          <div className={fin.fg}>
            <b className={kor.status === 'ok' ? fin.okText : fin.warnText}>
              {t(
                kor.status === 'exceeded'
                  ? 'fin.thr.kor.statusExceeded'
                  : kor.status === 'near'
                    ? 'fin.thr.kor.statusNear'
                    : 'fin.thr.kor.statusOk',
              )}
            </b>
            {canEndKorNow && crossing ? (
              <button
                type="button"
                className={cx(fin.btn, fin.small, fin.primary)}
                data-kor-end-btn=""
                onClick={() => setConfirmEndDay(crossing.entryDate)}
              >
                {t('fin.thr.kor.endBtn', { date: fmt.dayShort(crossing.entryDate) })}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* EU-KOR (€100,000) and the quarterly turnover report */}
      {vis.euKor ? (
        <>
          <div
            className={cx(fin.row, fin.rowWrapNarrow)}
            data-threshold-eu-kor={euKorShown ? euKor.status : 'off'}
          >
            <div className={fin.tx}>
              <div className={fin.stateLine}>
                <Dot tone={!euKorShown ? 'off' : euKor.status === 'ok' ? 'ok' : 'warn'} />
                <b>{t('fin.thr.euKor.title')}</b>
              </div>
              {!euKorShown ? (
                <small>{t('fin.thr.euKor.off')}</small>
              ) : (
                <>
                  <small>
                    {t('fin.thr.kor.thisYear', { year: report.year })}: {fmt.money(euKor.thisYear, cur)} /{' '}
                    {fmt.money(euKor.limit, cur)}
                    {euKor.previousYear !== null
                      ? ` · ${t('fin.thr.kor.prevYear', { year: prevYear })}: ${fmt.money(euKor.previousYear, cur)}`
                      : ''}
                  </small>
                  {!euKor.enabled ? (
                    <small data-eu-kor-ended="">{t('fin.thr.euKor.endedNote')}</small>
                  ) : euKor.startsOn ? (
                    <small>{t('fin.thr.euKor.startsOn', { date: fmt.day(euKor.startsOn) })}</small>
                  ) : null}
                  {euKor.thisYearExceeded || euKor.previousYearExceeded ? (
                    <small className={fin.warnText}>{t('fin.thr.euKor.exceeded')}</small>
                  ) : null}
                  {quarterReport.required ? (
                    <small>
                      {t('fin.thr.euKor.quarterTitle', {
                        quarter: fmt.period(quarterReport.quarter),
                        due: fmt.day(quarterReport.due),
                      })}
                      . {t('fin.thr.euKor.quarterNote')}
                    </small>
                  ) : (
                    <small data-eu-kor-not-required="">
                      {t('fin.thr.euKor.notRequired', { quarter: fmt.period(quarterReport.quarter) })}
                    </small>
                  )}
                  {quarterReport.unknownCountryLines > 0 ? (
                    <small className={fin.warnText}>
                      {fmt.tp('fin.thr.euKor.unknown', quarterReport.unknownCountryLines, {
                        amount: fmt.money(quarterReport.unknownCountryAmount, cur),
                      })}
                    </small>
                  ) : null}
                  {csvFailed ? <small className={fin.warnText}>{t('fin.rep.exportFailed')}</small> : null}
                </>
              )}
            </div>
            {euKorShown ? (
              <div className={cx(fin.fg, fin.inline)}>
                <span data-eu-kor-quarter="">
                  <PlainSelect
                    label={t('fin.thr.euKor.quarter')}
                    value={quarter}
                    onChange={(next) => setPicked(next as QuarterKey)}
                    options={quarters.map((q) => ({ value: q, label: fmt.period(q) }))}
                  />
                </span>
                {quarterReport.required ? (
                  <button
                    type="button"
                    className={cx(fin.btn, fin.small)}
                    data-eu-kor-csv=""
                    onClick={() => void exportEuKorCsv()}
                  >
                    {t('fin.thr.euKor.exportCsv')}
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>

          {euKorShown && quarterReport.required ? (
            <div className={fin.tableWrap} data-eu-kor-quarter-table={quarterReport.quarter}>
              <table className={fin.tbl}>
                <thead>
                  <tr>
                    <th>{t('fin.thr.euKor.colCountry')}</th>
                    <th>{t('fin.thr.euKor.colInScheme')}</th>
                    <th className={fin.num}>{t('fin.icp.col.lines')}</th>
                    <th className={fin.num}>{t('fin.icp.col.amount')}</th>
                    <th className={fin.num}>{t('fin.icp.col.whole')}</th>
                  </tr>
                </thead>
                <tbody>
                  {quarterReport.rows.map((r) => (
                    <tr key={r.country} data-eu-kor-country={r.country}>
                      <td className={cx(fin.code, fin.codeInk)}>{r.country}</td>
                      <td>{t(r.inEuKor ? 'fin.thr.euKor.yes' : 'fin.thr.euKor.no')}</td>
                      <td className={fin.num}>{fmt.count(r.lineCount)}</td>
                      <td className={fin.num}>{fmt.money(r.amount, cur)}</td>
                      <td className={fin.num}>{fmt.whole(r.amountWhole)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </>
      ) : null}

      {/* Goods sent and digital services sold to private customers in other EU countries (€10,000) */}
      {vis.distanceSales ? (
        <div className={cx(fin.row, fin.rowWrapNarrow)} data-threshold-distance-sales={distanceSales.status}>
          <div className={fin.tx}>
            <div className={fin.stateLine}>
              <Dot tone={distanceSales.status === 'ok' ? 'ok' : 'warn'} />
              <b>{t('fin.thr.dist.title')}</b>
            </div>
            <small>
              {t('fin.thr.kor.thisYear', { year: report.year })}: {fmt.money(distanceSales.thisYear, cur)} /{' '}
              {fmt.money(distanceSales.limit, cur)}
              {distanceSales.previousYear !== null
                ? ` · ${t('fin.thr.kor.prevYear', { year: prevYear })}: ${fmt.money(distanceSales.previousYear, cur)}`
                : ''}
            </small>
            <small
              className={distanceSales.status === 'ok' ? undefined : fin.warnText}
              data-distance-note={distanceNote}
            >
              {distanceNote === 'opted'
                ? t('fin.thr.dist.opted', { date: fmt.day(distanceSales.optedFrom ?? '') })
                : distanceNote === 'none'
                  ? t('fin.thr.dist.none', { year: report.year })
                  : t(`fin.thr.dist.${distanceNote}`)}
            </small>
            {distanceSales.byCountry.length > 0 ? (
              <small>
                {distanceSales.byCountry.map((c) => `${c.country}: ${fmt.money(c.amount, cur)}`).join(' · ')}
              </small>
            ) : null}
            {distanceSales.toCheck.count > 0 ? (
              <>
                <small className={fin.warnText} data-distance-to-check={distanceSales.toCheck.count}>
                  {counted('fin.thr.dist.toCheck', distanceSales.toCheck)}
                </small>
                <BookingLinks admin={admin} bookings={distanceSales.toCheck} fmt={fmt} />
              </>
            ) : null}
          </div>
        </div>
      ) : null}

      {confirmEndDay ? (
        <EndKorDialog
          burrow={burrow}
          admin={admin}
          day={confirmEndDay}
          fmt={fmt}
          onClose={() => setConfirmEndDay(null)}
          onEnded={setEnded}
        />
      ) : null}
    </section>
  );
}

/**
 * The quarter the EU-KOR report opens on: the VAT period's. For a year (a yearly filer), the latest quarter of it that
 * has ended by today: Q1 while none has, Q4 for a past year.
 */
export function euKorFirstQuarter(period: string, day: string): QuarterKey {
  if (periodKind(period) !== 'year') return quarterOfPeriod(period);
  const today = quarterOfPeriod(monthOf(day));
  if (today.slice(0, 4) < period) return `${period}-Q1` as QuarterKey;
  if (today.slice(0, 4) > period) return quarterOfPeriod(period);
  const n = Number(today.slice(-1));
  return `${period}-Q${Math.max(1, n - 1)}` as QuarterKey;
}

/** The bookings a limit asks the owner to check, each opening its month in All bookings. */
function BookingLinks({
  admin,
  bookings,
  fmt,
}: {
  admin: FinanceAdministration;
  bookings: ThresholdBookings;
  fmt: FinanceFormat;
}) {
  if (bookings.entries.length === 0) return null;
  return (
    <div className={fin.inline}>
      {bookings.entries.map((e) => (
        <TabLink
          key={e.entryId}
          tab="reports"
          search={{ admin: admin.id, report: 'bookings', period: monthOf(e.entryDate) }}
          className={fin.linkish}
        >
          #{e.entryNumber} · {fmt.dayShort(e.entryDate)} · {fmt.money(e.amount, admin.baseCurrency)}
        </TabLink>
      ))}
    </div>
  );
}
