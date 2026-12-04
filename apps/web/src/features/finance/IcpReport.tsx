/**
 * Reports → Opgaaf ICP (`finance.reportsIcp`): goods and services to EU businesses per customer VAT id, each supply in
 * the period it was supplied, credits of an earlier filing as corrections of that filing, compared with box 3b of the
 * VAT return with the difference explained; the filings this period goes in and their due dates (the €50,000 schedule
 * for goods, the yearly permit when the books meet its conditions).
 */
import { useFinanceIcpReport } from '@whombat/client/finance/react';
import type {
  FinanceAdministration,
  IcpCorrectionRow,
  IcpCustomerRow,
  IcpLineIssue,
  IcpTimingLine,
  PeriodKey,
} from '@whombat/core';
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
  const cur = admin.baseCurrency;
  const dueText = !report.hasSupplies
    ? t('fin.icp.hero.noFilingNeeded')
    : cadence.filings.length === 0
      ? t('fin.icp.hero.noFiling')
      : !cadence.periodIsFiling
        ? t('fin.icp.hero.notOneFiling')
        : cadence.due
          ? t(cadence.dueSource === 'permit' ? 'fin.icp.hero.duePermit' : 'fin.icp.hero.due', {
              date: fmt.dayShort(cadence.due),
            })
          : t('fin.icp.hero.dateMissing');
  // What makes the listing differ from box 3b, each part once it isn't zero.
  const diffParts = [
    box3b.icpCorrectionsBase !== 0
      ? t('fin.icp.box3b.corrections', { amount: fmt.money(box3b.icpCorrectionsBase, cur) })
      : null,
    box3b.unassignedBase !== 0
      ? t('fin.icp.box3b.unassigned', { amount: fmt.money(box3b.unassignedBase, cur) })
      : null,
    box3b.timingBase !== 0 ? t('fin.icp.box3b.timing', { amount: fmt.money(box3b.timingBase, cur) }) : null,
  ].filter((p): p is string => p !== null);
  const crossing = cadence.crossingQuarter;
  const crossingMonth = crossing
    ? (`${crossing.quarter.slice(0, 4)}-${String((Number(crossing.quarter.slice(-1)) - 1) * 3 + crossing.crossedInMonth).padStart(2, '0')}` as PeriodKey)
    : null;
  const permit = cadence.yearlyPermit;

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

      <section
        className={cx(fin.card, pg.hero)}
        data-icp-hero={box3b.icpTotalBase}
        data-icp-period={report.period}
      >
        <div>
          <div className={fin.label}>{t('fin.icp.hero.total')}</div>
          <div className={pg.big}>{fmt.whole(box3b.icpTotalWhole)}</div>
          <div className={pg.heroSub} data-icp-due={(report.hasSupplies && cadence.due) || ''}>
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
          {!box3b.matchesBox3b && diffParts.length > 0 ? (
            <div className={pg.heroSub} data-icp-box3b-parts="">
              {diffParts.join(' · ')}
            </div>
          ) : null}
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
        {crossing && crossingMonth ? (
          <div className={fin.row} data-icp-crossing-quarter={crossing.quarter}>
            <div className={fin.tx}>
              <b>{t('fin.icp.cadence.crossingTitle', { month: fmt.period(crossingMonth) })}</b>
              <small>
                {t('fin.icp.cadence.crossingNote', {
                  quarter: fmt.period(crossing.quarter),
                  total: fmt.money(crossing.goodsTotal, cur),
                })}
              </small>
            </div>
          </div>
        ) : null}
        {/* An empty period files nothing in the filings inside it; a month inside a larger filing still says where the
            other months go. */}
        {cadence.filings.length > 0 &&
        (report.hasSupplies || cadence.filings.some((f) => f.from < report.from || f.to > report.to)) ? (
          <div className={fin.row} data-icp-filings={cadence.filings.length}>
            <div className={fin.tx}>
              <b>{fmt.tp('fin.icp.filings.title', cadence.filings.length)}</b>
              <ul>
                {cadence.filings.map((filing) => {
                  const range =
                    filing.from === filing.to
                      ? fmt.day(filing.from)
                      : `${fmt.dayShort(filing.from)} – ${fmt.day(filing.to)}`;
                  return (
                    <li
                      key={filing.from}
                      data-icp-filing={filing.kind}
                      data-icp-filing-due={filing.due ?? ''}
                    >
                      {filing.due
                        ? t('fin.icp.filings.line', { range, due: fmt.day(filing.due) })
                        : t('fin.icp.filings.lineNoDate', { range })}
                    </li>
                  );
                })}
              </ul>
            </div>
          </div>
        ) : null}
        {cadence.chosen === 'year' || permit.hasPermit ? (
          <div
            className={fin.row}
            data-icp-yearly-permit={!permit.hasPermit ? 'none' : permit.eligible ? 'ok' : 'warn'}
          >
            <div className={fin.tx}>
              <b>{t('fin.icp.permit.title')}</b>
              <small className={permit.hasPermit && permit.eligible ? undefined : fin.warnText}>
                {!permit.hasPermit
                  ? t('fin.icp.permit.none')
                  : t(permit.eligible ? 'fin.icp.permit.ok' : 'fin.icp.permit.fails', {
                      turnover: fmt.money(permit.totalTurnover, cur),
                      eu: fmt.money(permit.euSuppliesTotal, cur),
                    })}
              </small>
              {permit.dateMissing ? (
                <small className={fin.warnText} data-icp-permit-date-missing="">
                  {t('fin.icp.hero.dateMissing')}
                </small>
              ) : null}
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

      {report.corrections.length > 0 ? (
        <IcpCorrections rows={report.corrections} currency={cur} fmt={fmt} />
      ) : null}

      {report.servicesDatedByInvoice > 0 ? (
        <Notice warn>
          <span data-icp-services-by-invoice={report.servicesDatedByInvoice}>
            {fmt.tp('fin.icp.servicesByInvoice', report.servicesDatedByInvoice)}
          </span>
        </Notice>
      ) : null}

      {report.listedHere.length > 0 ? (
        <IcpTiming
          admin={admin}
          title={fmt.tp('fin.icp.timing.here', report.listedHere.length)}
          lines={report.listedHere}
          fmt={fmt}
          dataKind="here"
        />
      ) : null}
      {report.listedElsewhere.length > 0 ? (
        <IcpTiming
          admin={admin}
          title={fmt.tp('fin.icp.timing.elsewhere', report.listedElsewhere.length)}
          lines={report.listedElsewhere}
          fmt={fmt}
          dataKind="elsewhere"
        />
      ) : null}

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
                  <td className={fin.num}>{fmt.count(r.lineCount)}</td>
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

/** Credits for supplies of an earlier filing, each to report as a correction of that filing's period. */
function IcpCorrections({
  rows,
  currency,
  fmt,
}: {
  rows: readonly IcpCorrectionRow[];
  currency: string;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  return (
    <section className={fin.card} data-icp-corrections={rows.length}>
      <div className={fin.ch}>
        <div>
          <h3>{t('fin.icp.corrections.title')}</h3>
          <small>{t('fin.icp.corrections.sub')}</small>
        </div>
      </div>
      <div className={fin.tableWrap}>
        <table className={fin.tbl}>
          <thead>
            <tr>
              <th>{t('fin.icp.col.corrects')}</th>
              <th>{t('fin.icp.col.kind')}</th>
              <th>{t('fin.icp.col.vatId')}</th>
              <th>{t('fin.icp.col.customer')}</th>
              <th className={fin.num}>{t('fin.icp.col.amount')}</th>
              <th className={fin.num}>{t('fin.icp.col.whole')}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.correctsFrom}-${r.kind}-${r.vatId}`} data-icp-correction={r.vatId}>
                <td>{`${fmt.dayShort(r.correctsFrom)} – ${fmt.day(r.correctsTo)}`}</td>
                <td>{t(r.kind === 'goods' ? 'fin.icp.kind.goods' : 'fin.icp.kind.services')}</td>
                <td className={fin.code}>{r.vatId}</td>
                <td>{r.counterpartyName ?? '—'}</td>
                <td className={fin.num}>{fmt.money(r.amount, currency)}</td>
                <td className={fin.num}>{fmt.whole(r.amountWhole)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** Supplies whose day of supply puts them in another period than their booking. */
function IcpTiming({
  admin,
  title,
  lines,
  fmt,
  dataKind,
}: {
  admin: FinanceAdministration;
  title: string;
  lines: readonly IcpTimingLine[];
  fmt: FinanceFormat;
  dataKind: 'here' | 'elsewhere';
}) {
  const { t } = fmt;
  return (
    <section className={fin.card} data-icp-timing={dataKind}>
      <div className={fin.ch}>
        <div>
          <h3>{title}</h3>
          <small>{t('fin.icp.timing.sub')}</small>
        </div>
      </div>
      {lines.map((line) => (
        <div key={line.lineId} className={pg.decide} data-icp-timing-line={line.lineId}>
          <div className={fin.tx}>
            <b>
              #{line.entryNumber} · {line.counterpartyName ?? t('fin.bank.unknownWho')}
            </b>
            <small>
              {t('fin.icp.timing.row', { booked: fmt.day(line.entryDate), date: fmt.day(line.icpDate) })}
            </small>
          </div>
          <span className={pg.decideAmount}>{fmt.money(line.amount, admin.baseCurrency)}</span>
          <div className={pg.decideActs}>
            <TabLink
              tab="reports"
              search={{ admin: admin.id, report: 'bookings', period: monthOf(line.entryDate) }}
              className={cx(fin.btn, fin.small)}
            >
              {t('fin.open')}
            </TabLink>
          </div>
        </div>
      ))}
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
