/**
 * VAT turnover thresholds panel shown under Reports → VAT return (`finance.reportsThresholds`, item 16 part 2):
 * - National KOR (€20,000 this year and last, excluded categories, crossing sale, and owner-confirmed End KOR action)
 * - EU-wide KOR (€100,000 across the EU + quarterly Opgaaf kwartaalomzet table & CSV export)
 * - EU distance sales & digital services (€10,000 combined to non-VAT-filing EU customers)
 */
import { useFinanceChange, useFinanceCsv, useFinanceThresholdsReport } from '@whombat/client/finance/react';
import type { FinanceAdministration, QuarterKey } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { quarterOfPeriod, shiftFinanceDay } from '@whombat/core/finance';
import { useState } from 'react';
import { cx } from '../../components/cx';
import { saveBlob } from '../../lib/saveBlob';
import type { FinanceFormat } from './format';
import { Dot, FinanceModal, fin, Refusal, today } from './parts';

const f = api.finance;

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
  const year = Number(period.slice(0, 4));
  const quarter: QuarterKey = quarterOfPeriod(period);
  const query = useFinanceThresholdsReport({
    params: { burrow },
    query: { administrationId: admin.id, year, quarter },
  });
  const update = useFinanceChange(burrow, f.administrationsUpdate);
  const csv = useFinanceCsv(burrow);
  const [confirmEndDay, setConfirmEndDay] = useState<string | null>(null);
  const [endedNotice, setEndedNotice] = useState<{ dayBefore: string; date: string } | null>(null);
  const [csvFailed, setCsvFailed] = useState(false);

  const report = query.data;
  if (!report) return null;

  const { kor, euKor, distanceSales } = report;
  const cur = admin.baseCurrency;
  const prevYear = report.year - 1;
  const day = today();

  const excludedParts: string[] = [];
  if (kor.exemptExcluded !== 0) excludedParts.push(t('fin.thr.kor.exExempt', { amount: fmt.money(kor.exemptExcluded, cur) }));
  if (kor.foreignEuExcluded !== 0) excludedParts.push(t('fin.thr.kor.exForeignEu', { amount: fmt.money(kor.foreignEuExcluded, cur) }));
  if (kor.outsideEuExcluded !== 0) excludedParts.push(t('fin.thr.kor.exOutsideEu', { amount: fmt.money(kor.outsideEuExcluded, cur) }));
  if (kor.noneOnStandardExcluded !== 0) {
    excludedParts.push(t('fin.thr.kor.exNoneStandard', { amount: fmt.money(kor.noneOnStandardExcluded, cur) }));
  }

  const exportEuKorCsv = async () => {
    setCsvFailed(false);
    try {
      const text = await csv({
        administrationId: admin.id,
        report: 'eu_kor',
        period: euKor.quarterReport.quarter,
      });
      saveBlob(
        new Blob([text], { type: 'text/csv;charset=utf-8' }),
        `${admin.name}-eu-kor-${euKor.quarterReport.quarter}.csv`,
      );
    } catch {
      setCsvFailed(true);
    }
  };

  const confirmEndKor = () => {
    if (!confirmEndDay) return;
    const effectiveFrom = confirmEndDay;
    const dayBefore = shiftFinanceDay(effectiveFrom, -1);
    update.mutate(
      {
        params: { administrationId: admin.id },
        body: {
          expectedVersion: admin.version,
          changes: { vatFiling: 'returns' },
          effectiveFrom,
        },
      },
      {
        onSuccess: () => {
          setConfirmEndDay(null);
          setEndedNotice({ dayBefore, date: effectiveFrom });
        },
      },
    );
  };

  const crossing = kor.crossingSale;
  const canEndKorNow = kor.korActiveOnCrossing && crossing !== null && crossing.entryDate <= day;

  return (
    <section className={fin.card} data-vat-thresholds={report.year}>
      <div className={fin.ch}>
        <div>
          <h3>{t('fin.thr.title', { year: report.year })}</h3>
          <small>{t('fin.thr.sub')}</small>
        </div>
      </div>

      {/* National KOR (€20,000) */}
      <div className={fin.row} data-threshold-kor={kor.status}>
        <div className={fin.tx}>
          <b className={fin.stateLine}>
            <Dot tone={kor.status === 'ok' ? 'ok' : 'warn'} />
            <span>{t('fin.thr.kor.title')}</span>
          </b>
          <small>
            {t('fin.thr.kor.thisYear', { year: report.year })}: {fmt.money(kor.thisYear, cur)} /{' '}
            {fmt.money(kor.limit, cur)} ·{' '}
            {kor.previousYear !== null
              ? `${t('fin.thr.kor.prevYear', { year: prevYear })}: ${fmt.money(kor.previousYear, cur)}${
                  kor.previousYearComplete ? '' : ` (${t('fin.thr.kor.prevPartial')})`
                }`
              : t('fin.thr.kor.prevNone', { year: prevYear })}
          </small>
          {excludedParts.length > 0 ? (
            <small>{t('fin.thr.kor.excluded', { items: excludedParts.join(', ') })}</small>
          ) : null}
          {kor.toReviewCount > 0 ? (
            <small className={fin.warnText}>{fmt.tp('fin.thr.kor.toReview', kor.toReviewCount)}</small>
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
          {endedNotice ? (
            <small className={fin.okText} data-kor-ended="">
              {t('fin.thr.kor.endDone', {
                dayBefore: fmt.day(endedNotice.dayBefore),
                date: fmt.day(endedNotice.date),
              })}
            </small>
          ) : null}
          <Refusal error={update.error} />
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

      {/* EU-wide KOR (€100,000 + quarterly Opgaaf kwartaalomzet) */}
      <div className={fin.row} data-threshold-eu-kor={euKor.enabled ? euKor.status : 'off'}>
        <div className={fin.tx}>
          <b className={fin.stateLine}>
            <Dot tone={!euKor.enabled ? 'off' : euKor.status === 'ok' ? 'ok' : 'warn'} />
            <span>{t('fin.thr.euKor.title')}</span>
          </b>
          {!euKor.enabled ? (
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
              {euKor.thisYearExceeded || euKor.previousYearExceeded ? (
                <small className={fin.warnText}>{t('fin.thr.euKor.exceeded')}</small>
              ) : null}
              <small>
                {t('fin.thr.euKor.quarterTitle', {
                  quarter: fmt.period(euKor.quarterReport.quarter),
                  due: fmt.day(euKor.quarterReport.due),
                })}{' '}
                — {t('fin.thr.euKor.quarterNote')}
              </small>
              {euKor.quarterReport.unknownCountryLines > 0 ? (
                <small className={fin.warnText}>
                  {t('fin.thr.euKor.unknown', {
                    count: euKor.quarterReport.unknownCountryLines,
                    amount: fmt.money(euKor.quarterReport.unknownCountryAmount, cur),
                  })}
                </small>
              ) : null}
              {csvFailed ? <small className={fin.warnText}>{t('fin.rep.exportFailed')}</small> : null}
            </>
          )}
        </div>
        {euKor.enabled ? (
          <div className={fin.fg}>
            <button
              type="button"
              className={cx(fin.btn, fin.small)}
              data-eu-kor-csv=""
              onClick={() => void exportEuKorCsv()}
            >
              {t('fin.thr.euKor.exportCsv')}
            </button>
          </div>
        ) : null}
      </div>

      {euKor.enabled ? (
        <div className={fin.tableWrap} data-eu-kor-quarter-table={euKor.quarterReport.quarter}>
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
              {euKor.quarterReport.rows.map((r) => (
                <tr key={r.country} data-eu-kor-country={r.country}>
                  <td className={cx(fin.code, fin.codeInk)}>{r.country}</td>
                  <td>{t(r.inEuKor ? 'fin.thr.euKor.yes' : 'fin.thr.euKor.no')}</td>
                  <td className={fin.num}>{r.lineCount}</td>
                  <td className={fin.num}>{fmt.money(r.amount, cur)}</td>
                  <td className={fin.num}>{fmt.whole(r.amountWhole)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {/* EU Distance Sales & Digital Services (€10,000) */}
      <div className={fin.row} data-threshold-distance-sales={distanceSales.status}>
        <div className={fin.tx}>
          <b className={fin.stateLine}>
            <Dot tone={distanceSales.status === 'ok' ? 'ok' : 'warn'} />
            <span>{t('fin.thr.dist.title')}</span>
          </b>
          <small>
            {t('fin.thr.kor.thisYear', { year: report.year })}: {fmt.money(distanceSales.thisYear, cur)} /{' '}
            {fmt.money(distanceSales.limit, cur)}
            {distanceSales.previousYear !== null
              ? ` · ${t('fin.thr.kor.prevYear', { year: prevYear })}: ${fmt.money(distanceSales.previousYear, cur)}`
              : ''}
          </small>
          <small className={distanceSales.status === 'ok' ? undefined : fin.warnText}>
            {distanceSales.optedForeign
              ? t('fin.thr.dist.opted')
              : distanceSales.status === 'exceeded'
                ? t('fin.thr.dist.exceeded')
                : distanceSales.status === 'near'
                  ? t('fin.thr.dist.near')
                  : distanceSales.thisYear === 0
                    ? t('fin.thr.dist.none', { year: report.year })
                    : t('fin.thr.dist.ok')}
          </small>
          {distanceSales.byCountry.length > 0 ? (
            <small>
              {distanceSales.byCountry
                .map((c) => `${c.country}: ${fmt.money(c.amount, cur)}`)
                .join(' · ')}
            </small>
          ) : null}
        </div>
      </div>

      {confirmEndDay ? (
        <FinanceModal
          title={t('fin.thr.kor.endConfirmTitle', { date: fmt.day(confirmEndDay) })}
          onClose={() => setConfirmEndDay(null)}
        >
          <p className={fin.txt}>
            {t('fin.thr.kor.endConfirmBody', {
              dayBefore: fmt.day(shiftFinanceDay(confirmEndDay, -1)),
              date: fmt.day(confirmEndDay),
            })}
          </p>
          <Refusal error={update.error} />
          <div className={fin.acts}>
            <button
              type="button"
              className={cx(fin.btn, fin.primary)}
              data-kor-end-confirm=""
              disabled={update.isPending}
              onClick={confirmEndKor}
            >
              {t('fin.thr.kor.endConfirmYes')}
            </button>
            <button type="button" className={fin.btn} onClick={() => setConfirmEndDay(null)}>
              {t('fin.cancel')}
            </button>
          </div>
        </FinanceModal>
      ) : null}
    </section>
  );
}
