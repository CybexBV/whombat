/**
 * Reports → Opgaaf ICP (`finance.reportsIcp`, item 17): EU goods and EU services grouped per EU customer VAT id,
 * matched to VAT return box 3b, with filing cadence, due dates, the €50,000 quarterly EU goods lookback (showing the
 * crossing quarter's Belastingdienst filing schedule without auto-splitting) and yearly ICP permit checks.
 */
import { useFinanceIcpReport } from '@whombat/client/finance/react';
import type { FinanceAdministration, IcpCustomerRow, IcpLineIssue } from '@whombat/core';
import { isNoVatScheme, monthOf } from '@whombat/core/finance';
import { AlertCircle, Info } from 'lucide-react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import pg from './FinancePages.module.css';
import type { FinanceFormat } from './format';
import { Dot, EmptyCard, fin, Notice, TabLink, useRefusalWords } from './parts';
import { notEuro } from './VatReturn';

export function IcpReport({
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
  const refused = useRefusalWords();
  const query = useFinanceIcpReport({
    params: { burrow },
    query: { administrationId: admin.id, period },
  });

  if (query.error && !query.data) {
    return <EmptyCard title={notEuro(query.error) ? refused(query.error) : t('fin.loadFailed')} />;
  }
  const report = query.data;
  if (!report) return null;

  const { cadence, box3b } = report;
  const dueText = !report.hasSupplies
    ? t('fin.icp.hero.noFilingNeeded')
    : cadence.due
      ? t(cadence.dueSource === 'standard' ? 'fin.icp.hero.due' : 'fin.icp.hero.duePermit', {
          date: fmt.dayShort(cadence.due),
        })
      : t('fin.icp.hero.noRegularDue');

  return (
    <>
      {isNoVatScheme(report.vatScheme) ? (
        <Notice>
          <span data-icp-kor-note="">{t('fin.icp.hintKor')}</span>
        </Notice>
      ) : null}

      {report.overPortalRowLimit ? (
        <Notice warn>
          <span data-icp-portal-limit="">{t('fin.icp.portalLimit')}</span>
        </Notice>
      ) : null}

      <section className={cx(fin.card, pg.hero)} data-icp-hero={box3b.icpTotalBase}>
        <div>
          <div className={fin.label}>{t('fin.icp.hero.total')}</div>
          <div className={pg.big}>{fmt.whole(box3b.icpTotalWhole)}</div>
          <div className={pg.heroSub} data-icp-due={cadence.due ?? ''}>
            {dueText}
          </div>
          <div
            className={cx(pg.heroSub, box3b.matchesBox3b ? fin.okText : fin.warnText)}
            data-icp-box3b-match={box3b.matchesBox3b ? 'yes' : 'no'}
          >
            {box3b.matchesBox3b
              ? t('fin.icp.hero.box3bMatch', { amount: fmt.money(box3b.box3bBase, admin.baseCurrency) })
              : t('fin.icp.hero.box3bDiff', {
                  box3b: fmt.money(box3b.box3bBase, admin.baseCurrency),
                  diff: fmt.money(Math.abs(box3b.differenceCents), admin.baseCurrency),
                })}
          </div>
          {box3b.matchesBox3b && box3b.roundingDifferenceWhole !== 0 ? (
            <div className={pg.heroSub}>
              {t('fin.icp.hero.box3bRounding', { diff: fmt.whole(box3b.roundingDifferenceWhole) })}
            </div>
          ) : null}
        </div>
        <div>
          <div className={fin.label}>{t('fin.icp.hero.goods')}</div>
          <div className={pg.heroValue}>{fmt.money(box3b.icpGoodsBase, admin.baseCurrency)}</div>
          <div className={pg.heroSub}>
            {report.goods.length ? fmt.tp('fin.fig.customers', report.goods.length) : t('fin.icp.noneRows')}
          </div>
        </div>
        <div>
          <div className={fin.label}>{t('fin.icp.hero.services')}</div>
          <div className={pg.heroValue}>{fmt.money(box3b.icpServicesBase, admin.baseCurrency)}</div>
          <div className={pg.heroSub}>
            {report.services.length
              ? fmt.tp('fin.fig.customers', report.services.length)
              : t('fin.icp.noneRows')}
          </div>
        </div>
      </section>

      <section className={fin.card} data-icp-cadence={cadence.effective}>
        <div className={fin.ch}>
          <div>
            <h3>{t('fin.icp.cadence.title')}</h3>
            <small>
              {t('fin.icp.cadence.effective', {
                cadence: t(`fin.icp.cadence.${cadence.effective}`),
                chosen: t(`fin.icp.cadence.${cadence.chosen}`),
              })}
            </small>
          </div>
          <div className={fin.chRight}>
            <Dot tone={cadence.goodsMonthlyRequired ? 'warn' : 'ok'} />
          </div>
        </div>
        {cadence.goodsMonthlyRequired ? (
          <div className={fin.row}>
            <div className={fin.tx}>
              <b className={fin.warnText}>{t('fin.icp.cadence.goodsMonthly')}</b>
              {cadence.quartersUntilQuarterly > 0 ? (
                <small>{fmt.tp('fin.icp.cadence.quartersLeft', cadence.quartersUntilQuarterly)}</small>
              ) : null}
            </div>
          </div>
        ) : null}
        {cadence.crossingQuarter ? (
          <div className={fin.row} data-icp-crossing-quarter={cadence.crossingQuarter.quarter}>
            <div className={fin.tx}>
              <b>{t('fin.icp.cadence.crossingTitle', { quarter: cadence.crossingQuarter.quarter })}</b>
              <small>
                {t('fin.icp.cadence.crossingNote', {
                  month: cadence.crossingQuarter.crossedInMonth,
                  total: fmt.money(cadence.crossingQuarter.goodsTotal, admin.baseCurrency),
                })}
              </small>
              <ul>
                {cadence.crossingQuarter.filings.map((f) => (
                  <li key={`${f.kind}-${f.months.join(',')}`}>
                    {t(
                      f.kind === 'two_months'
                        ? 'fin.icp.cadence.filingTwoMonths'
                        : f.kind === 'quarter'
                          ? 'fin.icp.cadence.filingQuarter'
                          : 'fin.icp.cadence.filingMonth',
                      { months: f.months.map((m) => fmt.period(m)).join(' + '), due: fmt.day(f.due) },
                    )}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        ) : null}
        {cadence.chosen === 'year' || cadence.yearlyPermit.hasPermit ? (
          <div className={fin.row} data-icp-yearly-permit={cadence.yearlyPermit.eligible ? 'ok' : 'warn'}>
            <div className={fin.tx}>
              <b>{t('fin.icp.cadence.yearlyPermit')}</b>
              <small className={cadence.yearlyPermit.eligible ? undefined : fin.warnText}>
                {t(
                  cadence.yearlyPermit.eligible
                    ? 'fin.icp.cadence.yearlyPermitOk'
                    : 'fin.icp.cadence.yearlyPermitWarn',
                  {
                    turnover: fmt.money(cadence.yearlyPermit.totalTurnover, admin.baseCurrency),
                    eu: fmt.money(cadence.yearlyPermit.euSuppliesTotal, admin.baseCurrency),
                  },
                )}
              </small>
            </div>
          </div>
        ) : null}
      </section>

      {report.issues.length > 0 ? (
        <section className={cx(fin.card, fin.qcard)} data-icp-issues={report.issues.length}>
          <div className={fin.ch}>
            <span className={cx(fin.ic, fin.icWarn)}>
              <Icon icon={AlertCircle} size={18} />
            </span>
            <div>
              <h3>{fmt.tp('fin.icp.issues.title', report.issues.length)}</h3>
              <small>{t('fin.icp.issues.sub')}</small>
            </div>
          </div>
          {report.issues.map((issue) => (
            <IssueRow key={issue.lineId} admin={admin} issue={issue} fmt={fmt} />
          ))}
        </section>
      ) : null}

      <IcpSectionTable
        title={t('fin.icp.goods.title')}
        rows={report.goods}
        currency={admin.baseCurrency}
        fmt={fmt}
        dataKind="goods"
      />

      <IcpSectionTable
        title={t('fin.icp.services.title')}
        rows={report.services}
        currency={admin.baseCurrency}
        fmt={fmt}
        dataKind="services"
      />

      {report.closed ? null : (
        <p className={fin.shadow}>
          <Icon icon={Info} size={16} />
          <span>{t('fin.rep.notClosed')}</span>
        </p>
      )}
      <p className={fin.shadow}>
        <Icon icon={Info} size={16} />
        <span>{t('fin.icp.hintDates')}</span>
      </p>
    </>
  );
}

function IcpSectionTable({
  title,
  rows,
  currency,
  fmt,
  dataKind,
}: {
  title: string;
  rows: readonly IcpCustomerRow[];
  currency: string;
  fmt: FinanceFormat;
  dataKind: 'goods' | 'services';
}) {
  const { t } = fmt;
  return (
    <section className={fin.card} data-icp-table={dataKind}>
      <div className={fin.ch}>
        <h3>{title}</h3>
        <div className={fin.chRight}>
          <span>{rows.length}</span>
        </div>
      </div>
      {rows.length === 0 ? (
        <p className={cx(fin.txt, fin.pad, fin.muted)}>{t('fin.icp.noneRows')}</p>
      ) : (
        <div className={fin.tableWrap}>
          <table className={fin.tbl}>
            <thead>
              <tr>
                <th>{t('fin.icp.col.country')}</th>
                <th>{t('fin.icp.col.vatId')}</th>
                <th>{t('fin.icp.col.customer')}</th>
                <th className={fin.num}>{t('fin.icp.col.lines')}</th>
                <th className={fin.num}>{t('fin.icp.col.amount')}</th>
                <th className={fin.num}>{t('fin.icp.col.whole')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.vatId} data-icp-row={r.vatId}>
                  <td className={cx(fin.code, fin.codeInk)}>{r.countryCode}</td>
                  <td className={fin.code}>{r.vatId}</td>
                  <td>{r.counterpartyName ?? '—'}</td>
                  <td className={fin.num}>{r.lineCount}</td>
                  <td className={fin.num}>{fmt.money(r.amount, currency)}</td>
                  <td className={fin.num}>{fmt.whole(r.amountWhole)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function IssueRow({
  admin,
  issue,
  fmt,
}: {
  admin: FinanceAdministration;
  issue: IcpLineIssue;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const reasonText =
    issue.reason === 'missing_vat_id'
      ? t('fin.icp.issue.missing_vat_id')
      : t(`fin.icp.issue.${issue.reason}`, { vatId: issue.vatId ?? '' });
  return (
    <div className={pg.decide} data-icp-issue={issue.lineId}>
      <div className={fin.tx}>
        <b>
          #{issue.entryNumber} · {issue.counterpartyName ?? t('fin.bank.unknownWho')} ·{' '}
          {fmt.day(issue.entryDate)}
        </b>
        <small className={fin.warnText}>{reasonText}</small>
      </div>
      <span className={pg.decideAmount}>{fmt.money(issue.amount, admin.baseCurrency)}</span>
      <div className={pg.decideActs}>
        <TabLink
          tab="reports"
          search={{ admin: admin.id, report: 'bookings', period: monthOf(issue.entryDate) }}
          className={cx(fin.btn, fin.small)}
        >
          {t('fin.open')}
        </TabLink>
      </div>
    </div>
  );
}
