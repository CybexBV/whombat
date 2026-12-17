/**
 * Finance → Reports (Whombat finance.md): four top-level views of the business the header picked — Profit and loss,
 * VAT return, Open invoices (money coming in and bills to pay), and *For your accountant* (Accountant's list, Account
 * totals, All bookings, With your accountant, Opgaaf ICP only when the business sells to EU businesses, and From your
 * accountant when the box reads the accountant's documents). Every existing `?report=…` address keeps working. The accountant package download is a visible button in the toolbar; CSV
 * stays in `⋯`.
 */

import { financeAccountantOn, financeRefusal } from '@whombat/client/finance';
import {
  useFinanceAllOpenItems,
  useFinanceChange,
  useFinanceComparison,
  useFinanceCsv,
  useFinanceDeadlines,
  useFinanceDocument,
  useFinanceIcpReport,
  useFinanceOverview,
  useFinanceTrialBalance,
  useFinanceVatFiling,
} from '@whombat/client/finance/react';
import { useSessionProtocol } from '@whombat/client/react';
import type { ComparisonRow, FinanceAdministration, OpenItem, VatRubric } from '@whombat/core';
import { api, type FinanceCsvReport as CsvReports } from '@whombat/core/contracts';
import {
  fiscalYearOf,
  fiscalYearRange,
  periodKind,
  periodRange,
  previousQuartersOf,
  quarterOfDay,
  rubricColumns,
} from '@whombat/core/finance';
import { formatLocaleNumber } from '@whombat/core/i18n';
import {
  FINANCE_ANSWERS_MINOR,
  FINANCE_DEADLINES_MINOR,
  FINANCE_ICP_MINOR,
  FINANCE_MONEY_PICTURE_MINOR,
  FINANCE_PERIOD_PACKAGE_MINOR,
  FINANCE_TODO_MINOR,
  FINANCE_VAT_FILED_MINOR,
  FINANCE_YEAR_END_MINOR,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { Check, Download, Ellipsis, Info } from 'lucide-react';
import { Fragment, useState } from 'react';
import type { z } from 'zod';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { saveBlob } from '../../lib/saveBlob';
import { AccountantDocuments } from './AccountantDocuments';
import { AccountantReport } from './AccountantReport';
import ans from './BankAnswerModal.module.css';
import pg from './FinancePages.module.css';
import { exactTotal, type FinanceFormat, useFinanceFormat } from './format';
import { IcpReport } from './IcpReport';
import { JournalTab } from './JournalTab';
import { Ledger } from './Ledger';
import {
  comparisonSources,
  comparisonState,
  daysLate,
  fiscalYearsSince,
  lastFinishedPeriod,
  latestFinishedFiling,
  periodsSince,
  reportsLastDay,
  vatReportPeriods,
  withPeriods,
} from './model';
import { ProfitLoss } from './ProfitLoss';
import { Dot, EmptyCard, FinanceModal, fin, PlainSelect, Refusal, today, useRefusalWords } from './parts';
import { packagePeriodFor } from './periodPackage';
import rt from './ReportsTab.module.css';
import { type FinanceReport, type FinanceSearch, STAGING } from './search';
import { usePackageDownload } from './usePackageDownload';
import { notEuro, VatReturn } from './VatReturn';
import { YearEndChecklists } from './YearEnd';

type Props = {
  burrow: string;
  admins: FinanceAdministration[];
  /** The business the header picked; without it, the address's or the first. */
  admin?: string;
  search: FinanceSearch;
  onSearch: (next: FinanceSearch) => void;
};

/**
 * The days a trial balance choice covers. The server keeps a trial balance to one fiscal year: a year choice is the
 * fiscal year named by it, and a VAT period that starts before the fiscal year its last day is in starts with that
 * year instead (the picker says the days, so nothing is hidden). A choice that is still going ends today: the year so
 * far, not days nothing can be booked on yet.
 */
export function trialRange(
  period: string,
  fiscalYearStartMonth: number,
  day?: string,
): { from: string; to: string } {
  const upToDay = ({ from, to }: { from: string; to: string }) => ({
    from,
    to: day && from <= day && day < to ? day : to,
  });
  if (/^\d{4}$/.test(period)) return upToDay(fiscalYearRange(Number(period), fiscalYearStartMonth));
  const { from, to } = periodRange(period);
  const start = fiscalYearRange(fiscalYearOf(to, fiscalYearStartMonth), fiscalYearStartMonth).from;
  return upToDay({ from: from < start ? start : from, to });
}

/**
 * The days the accountant's list covers: a year is the fiscal year, as in the trial balance, but a VAT period keeps its
 * own days, the ones its checklist counts, also where they start before that fiscal year; a yearly VAT return's year
 * (`vatYear`) is January to December. One still going ends today.
 */
export function listRange(
  period: string,
  fiscalYearStartMonth: number,
  day?: string,
  vatYear = false,
): { from: string; to: string } {
  if (/^\d{4}$/.test(period) && !vatYear) return trialRange(period, fiscalYearStartMonth, day);
  const { from, to } = periodRange(period);
  return { from, to: day && from <= day && day < to ? day : to };
}

const ACCOUNTANT_SUBVIEWS = ['accountant', 'trial', 'bookings', 'compare', 'icp', 'from_accountant'] as const;
type AccountantSubview = (typeof ACCOUNTANT_SUBVIEWS)[number];
const isAccountantSubview = (r: FinanceReport): r is AccountantSubview =>
  (ACCOUNTANT_SUBVIEWS as readonly string[]).includes(r);

export function ReportsTab({ burrow, admins, admin: chosen, search, onSearch }: Props) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  // The header's business; an address from before the header chose one names its own, else the first.
  const admin =
    admins.find((a) => a.id === chosen) ??
    admins.find((a) => a.id === search.admin && search.admin !== STAGING) ??
    admins[0] ??
    null;
  const protocol = useSessionProtocol();
  // Profit and loss as CSV is a newer box's; so are For your accountant, the period package, ICP and EU B2B gating.
  const plCsv = protocolAtLeast(protocol, FINANCE_TODO_MINOR);
  const answersOn = protocolAtLeast(protocol, FINANCE_ANSWERS_MINOR);
  const packageOn = protocolAtLeast(protocol, FINANCE_PERIOD_PACKAGE_MINOR);
  const icpOn = protocolAtLeast(protocol, FINANCE_ICP_MINOR);
  const moneyPictureOn = protocolAtLeast(protocol, FINANCE_MONEY_PICTURE_MINOR);
  const accountantDocsOn = financeAccountantOn(protocol);
  const report: FinanceReport =
    search.report &&
    (answersOn || search.report !== 'accountant') &&
    (icpOn || search.report !== 'icp') &&
    (accountantDocsOn || search.report !== 'from_accountant')
      ? search.report
      : 'profit_loss';
  const accountantDefault: FinanceReport = answersOn ? 'accountant' : 'trial';
  const inAccountant = isAccountantSubview(report);
  // Read overview for this business when inside *For your accountant* so Opgaaf ICP shows only for EU B2B sellers.
  const overview = useFinanceOverview(
    inAccountant && icpOn && moneyPictureOn && admin
      ? { params: { burrow }, query: { administrationId: admin.id } }
      : null,
  );
  const adminFigures = admin
    ? overview.data?.businesses.find((b) => b.administrationId === admin.id)
    : undefined;
  const showIcp =
    icpOn &&
    (report === 'icp' ||
      Boolean(admin?.icpPeriod) ||
      admin?.icpYearlyPermit === true ||
      adminFigures?.hasEuB2bSales === true ||
      (!moneyPictureOn && adminFigures?.hasEuB2bSales === undefined));
  const accountantTabs: AccountantSubview[] = ACCOUNTANT_SUBVIEWS.filter(
    (r) =>
      (r !== 'accountant' || answersOn) &&
      (r !== 'icp' || showIcp) &&
      (r !== 'from_accountant' || accountantDocsOn),
  );
  const topViews: {
    id: 'profit_loss' | 'vat' | 'open' | 'accountant_group';
    target: FinanceReport;
    label: string;
  }[] = [
    { id: 'profit_loss', target: 'profit_loss', label: t('fin.rep.seg.profit_loss') },
    { id: 'vat', target: 'vat', label: t('fin.rep.seg.vat') },
    { id: 'open', target: 'open', label: t('fin.rep.seg.open') },
    { id: 'accountant_group', target: accountantDefault, label: t('fin.rep.group.accountant') },
  ];
  const activeTop = inAccountant ? 'accountant_group' : report;
  const csv = useFinanceCsv(burrow);
  const pkg = usePackageDownload(burrow, admin, fmt);
  const [menu, setMenu] = useState(false);
  const [csvFailed, setCsvFailed] = useState(false);
  // The VAT report offers the periods of the cadence in force for each, whatever the filing: the box lists them.
  const returnsOn = protocolAtLeast(protocol, FINANCE_DEADLINES_MINOR) && report === 'vat' && !!admin;
  const returns = useFinanceDeadlines(
    returnsOn && admin ? { params: { burrow }, query: { administrationId: admin.id } } : null,
  );
  // Without a choice, the Opgaaf ICP opens on the newest filing that is over as the box schedules it (€50,000 of goods
  // in a quarter makes a quarterly filer file per month): this quarter's filings, else the quarter before's. A stopped
  // business's stop at its stop day, from the quarter holding it; one that stopped before its books has none.
  const icpDay = today();
  const icpLast = admin ? reportsLastDay(admin, icpDay) : null;
  const icpAsk = report === 'icp' && admin && !search.period && icpLast ? admin : null;
  const icpQuarter = quarterOfDay(icpLast ?? icpDay);
  const icpNow = useFinanceIcpReport(
    icpAsk ? { params: { burrow }, query: { administrationId: icpAsk.id, period: icpQuarter } } : null,
  );
  const nowFiled =
    icpAsk && icpNow.data
      ? latestFinishedFiling(icpNow.data.cadence.filings, icpDay, icpAsk.startDate, icpAsk.endedOn)
      : null;
  const askBefore = icpAsk && icpNow.data && nowFiled === null ? icpAsk : null;
  const icpBefore = useFinanceIcpReport(
    askBefore
      ? {
          params: { burrow },
          query: { administrationId: askBefore.id, period: previousQuartersOf(icpQuarter, 1)[0] as string },
        }
      : null,
  );
  const icpScheduled =
    nowFiled ??
    (askBefore && icpBefore.data
      ? latestFinishedFiling(icpBefore.data.cadence.filings, icpDay, askBefore.startDate, askBefore.endedOn)
      : null);
  const waitingForIcp =
    !!icpAsk && ((!icpNow.data && !icpNow.error) || (!!askBefore && !icpBefore.data && !icpBefore.error));
  const dated = admin ? returns.data?.businesses.find((b) => b.administrationId === admin.id) : undefined;
  // The box's day for the VAT report: a device still on the day before never opens on a return the box has closed.
  const day = report === 'vat' && returns.data ? returns.data.today : today();
  // Every period since the books' first day, capped at `endedOn` once stopped, so an older quarter or year opens too.
  // A business that stopped before its books began has no period, and its years start with the books' first.
  const lastDay = admin ? reportsLastDay(admin, day) : null;
  const pickDay = lastDay ?? admin?.startDate ?? day;
  const periods =
    !admin || lastDay === null
      ? []
      : report === 'vat'
        ? vatReportPeriods(dated?.reportPeriods, admin.vatPeriod, lastDay, admin.startDate)
        : periodsSince(admin.vatPeriod, lastDay, admin.startDate);
  // The VAT return's picker also offers what the box names (minor 72): the periods filed, and those the cadence of their
  // day gave, so a quarter filed before a switch to months stays in reach. Read with the VAT return panel's own view.
  const vatPeriod = report === 'vat' ? (search.period ?? lastFinishedPeriod(periods, day) ?? null) : null;
  const named = useFinanceVatFiling(
    admin && vatPeriod && protocolAtLeast(protocol, FINANCE_VAT_FILED_MINOR)
      ? { params: { burrow }, query: { administrationId: admin.id, period: vatPeriod } }
      : null,
  ).data?.periods;
  if (!admin) return <div className={fin.body} />;
  const vatChoices = report === 'vat' ? withPeriods(periods, named) : periods;
  const icpCadence = admin.icpPeriod ?? 'quarter';
  // The Opgaaf ICP opens on the last period of its own cadence that is over; quarters and months stay choosable.
  const icpOwn = lastDay === null ? [] : periodsSince(icpCadence, lastDay, admin.startDate);
  const icpPeriods =
    report !== 'icp'
      ? periods
      : lastDay === null
        ? []
        : [
            ...new Set([
              ...icpOwn,
              ...periodsSince('quarter', lastDay, admin.startDate),
              ...periodsSince('month', lastDay, admin.startDate),
            ]),
          ];
  const years = fiscalYearsSince(pickDay, admin.startDate, admin.fiscalYearStartMonth);
  const quarters =
    admin.vatPeriod === 'year' && lastDay !== null ? periodsSince('quarter', lastDay, admin.startDate) : [];
  const year = String(fiscalYearOf(pickDay, admin.fiscalYearStartMonth));
  const byDays = report === 'trial' || report === 'profit_loss' || report === 'accountant';
  // Until the box says which periods the business has, the VAT report reads and saves none: a period carried in from
  // another report or business counts only when it is one of them, else the report opens on its own.
  const waitingForReturns = returnsOn && !returns.data && !returns.error;
  const carried =
    search.period && report !== 'open' && !(report === 'vat' && dated && !vatChoices.includes(search.period))
      ? search.period
      : undefined;
  // Without a choice: profit and loss over this fiscal year, as the overview's result; the others the last VAT period
  // that is over, as the accountant last filed it.
  const activePeriods = report === 'icp' ? icpPeriods : vatChoices;
  const period =
    carried ??
    (report === 'profit_loss'
      ? year
      : report === 'icp'
        ? (icpScheduled ?? lastFinishedPeriod(icpOwn, day) ?? year)
        : (lastFinishedPeriod(periods, day) ?? year));
  // A yearly VAT return's checklist opens the list on its own year; another choice in the picker is a fiscal year again.
  const vatYear = report === 'accountant' && !!search.vatYear && !!carried;
  const daysOf = (p: string) =>
    report === 'accountant'
      ? listRange(p, admin.fiscalYearStartMonth, day, vatYear && p === period)
      : trialRange(p, admin.fiscalYearStartMonth, day);
  const range = byDays ? daysOf(period) : periodRange(period);
  // The balances', profit and loss's and the accountant's list's picker says the days it covers; the others name the VAT
  // period.
  const periodLabel = (p: string) => {
    if (!byDays) return fmt.period(p);
    const r = daysOf(p);
    const from = r.from.slice(0, 4) === r.to.slice(0, 4) ? fmt.dayShort(r.from) : fmt.day(r.from);
    return `${from} – ${fmt.day(r.to)}`;
  };
  // A year VAT period and a fiscal year can be the same key: each is offered once. Annual filers also get quarters
  // on day-range tabs so every filing cadence can open and package any quarter or year.
  const choices = (byDays ? [...new Set([...periods, ...quarters, ...years])] : activePeriods).map((p) => ({
    value: p,
    label: periodLabel(p),
  }));
  const csvName = CSV_NAMES[report];
  const canCsv = !!csvName && (report !== 'profit_loss' || plCsv) && !waitingForReturns && !waitingForIcp;
  const pkgPeriod = packagePeriodFor(period, report, day, admin);
  // A year on the VAT return, Compare and the Opgaaf ICP is a calendar year, as is the list a yearly return opened: so is
  // its package. A box from before it reads the fiscal year, and the button names those days.
  const pkgVatYear =
    moneyPictureOn &&
    periodKind(pkgPeriod) === 'year' &&
    (report === 'vat' || report === 'compare' || report === 'icp' || vatYear);
  // All bookings keeps months of its own: crossing into it or out of it starts with no period.
  const choose = (r: FinanceReport) =>
    onSearch({
      ...search,
      report: r === 'profit_loss' ? undefined : r,
      account: undefined,
      period: (r === 'bookings') === (report === 'bookings') ? search.period : undefined,
      vatYear: undefined,
      year: undefined,
      file: undefined,
      batch: undefined,
    });

  const exportCsv = async () => {
    setMenu(false);
    setCsvFailed(false);
    if (!csvName) return;
    try {
      const text = await csv({
        administrationId: admin.id,
        report: csvName,
        ...(byDays ? { from: range.from, to: range.to } : {}),
        ...(report === 'vat' || report === 'compare' || report === 'icp' ? { period } : {}),
      });
      saveBlob(
        new Blob([text], { type: 'text/csv;charset=utf-8' }),
        `${admin.name}-${csvName}-${period}.csv`,
      );
    } catch {
      setCsvFailed(true);
    }
  };

  return (
    <div className={fin.body} data-finance-report={report}>
      <div className={fin.filters}>
        {/* biome-ignore lint/a11y/useSemanticElements: a group of buttons, not form fields */}
        <div
          className={cx(fin.seg, fin.wideOnly, ans.reportSeg)}
          role="group"
          aria-label={t('fin.rep.label')}
          data-report-top-nav=""
        >
          {topViews.map((v) => (
            <button
              key={v.id}
              type="button"
              aria-pressed={activeTop === v.id}
              data-report={v.target}
              data-report-group={v.id === 'accountant_group' ? 'accountant' : undefined}
              onClick={() => {
                if (v.id === 'accountant_group' && inAccountant) return;
                choose(v.target);
              }}
            >
              {v.label}
            </button>
          ))}
        </div>
        {/* At phone width the segments don't fit in a row: one select says the same four views. */}
        <span className={cx(pg.reportSelect, fin.narrowOnly)}>
          <PlainSelect
            label={t('fin.rep.label')}
            value={activeTop}
            onChange={(next) => {
              if (next === 'accountant_group') {
                if (!inAccountant) choose(accountantDefault);
              } else {
                choose(next as FinanceReport);
              }
            }}
            options={topViews.map((v) => ({ value: v.id, label: v.label }))}
          />
        </span>
        <span className={ans.reportRight}>
          {report === 'bookings' || report === 'from_accountant' ? null : report === 'open' ? (
            <PlainSelect
              label={t('fin.rep.period')}
              value={day}
              onChange={() => undefined}
              options={[{ value: day, label: t('fin.onDate', { date: fmt.day(day) }) }]}
            />
          ) : (
            <PlainSelect
              label={t('fin.rep.period')}
              value={period}
              onChange={(next) =>
                onSearch({ ...search, period: next, account: undefined, vatYear: undefined })
              }
              options={
                choices.some((c) => c.value === period)
                  ? choices
                  : [{ value: period, label: periodLabel(period) }, ...choices]
              }
            />
          )}
          {packageOn && report !== 'from_accountant' ? (
            <button
              type="button"
              className={cx(fin.btn, rt.pkgBtn)}
              disabled={pkg.busy !== null}
              title={t('fin.rep.package', { dates: pkg.datesOf(pkgPeriod, pkgVatYear) })}
              aria-label={t('fin.rep.package', { dates: pkg.datesOf(pkgPeriod, pkgVatYear) })}
              data-export-package={pkgPeriod}
              onClick={() => void pkg.download(pkgPeriod, pkgVatYear)}
            >
              <Icon icon={Download} size={15} />
              <span>{t('fin.rep.packageBtn')}</span>
            </button>
          ) : null}
          {canCsv ? (
            <span className={fin.menuWrap}>
              <button
                type="button"
                className={fin.btn}
                aria-label={t('fin.more')}
                aria-expanded={menu}
                aria-haspopup="menu"
                onClick={() => setMenu((m) => !m)}
              >
                <Icon icon={Ellipsis} size={18} />
              </button>
              {menu ? (
                <span className={fin.menu} role="menu">
                  <button type="button" role="menuitem" onClick={() => void exportCsv()} data-export-csv="">
                    {t('fin.rep.export')}
                  </button>
                </span>
              ) : null}
            </span>
          ) : null}
        </span>
      </div>
      {inAccountant ? (
        // biome-ignore lint/a11y/useSemanticElements: a group of sub-view buttons, not form fields
        <div className={rt.subNav} role="group" aria-label={t('fin.rep.sub.label')} data-accountant-subnav="">
          {accountantTabs.map((sub) => (
            <button
              key={sub}
              type="button"
              className={fin.chip}
              aria-pressed={report === sub}
              data-report-sub={sub}
              data-report={sub}
              onClick={() => choose(sub)}
            >
              {t(`fin.rep.sub.${sub}`)}
            </button>
          ))}
        </div>
      ) : null}
      {csvFailed ? <p className={fin.formError}>{t('fin.rep.exportFailed')}</p> : null}
      {pkg.busy ? (
        <div className={rt.packageStatus} role="status" data-package-busy={pkg.busy}>
          <span>{t('fin.rep.packageBusy', { dates: pkg.busyDates ?? '' })}</span>
          <button type="button" className={cx(fin.btn, fin.small)} onClick={pkg.abort}>
            {t('fin.cancel')}
          </button>
        </div>
      ) : null}
      {pkg.failed ? (
        <p className={fin.formError} data-package-error={pkg.failed}>
          {t(pkg.failed === 'too_large' ? 'fin.rep.packageTooLarge' : 'fin.rep.packageFailed')}
        </p>
      ) : null}
      {report === 'profit_loss' ? (
        <ProfitLoss
          burrow={burrow}
          admin={admin}
          from={range.from}
          to={range.to}
          account={search.account}
          onAccount={(account) => onSearch({ ...search, account })}
          fmt={fmt}
        />
      ) : report === 'trial' ? (
        <Trial
          burrow={burrow}
          admin={admin}
          from={range.from}
          to={range.to}
          account={search.account}
          onAccount={(account) => onSearch({ ...search, account })}
          fmt={fmt}
        />
      ) : report === 'open' ? (
        <OpenItems burrow={burrow} admin={admin} fmt={fmt} />
      ) : report === 'vat' ? (
        waitingForReturns ? null : (
          <VatReturn key={`${admin.id}|${period}`} burrow={burrow} admin={admin} period={period} fmt={fmt} />
        )
      ) : report === 'icp' ? (
        waitingForIcp ? null : (
          <IcpReport key={`${admin.id}|${period}`} burrow={burrow} admin={admin} period={period} fmt={fmt} />
        )
      ) : report === 'bookings' ? (
        <JournalTab
          burrow={burrow}
          admins={admins}
          admin={admin.id}
          search={search}
          onSearch={onSearch}
          inside
        />
      ) : report === 'from_accountant' ? (
        <AccountantDocuments
          burrow={burrow}
          admins={admins}
          admin={admin}
          search={search}
          onSearch={onSearch}
          fmt={fmt}
        />
      ) : report === 'accountant' ? (
        // The year-end checklist sits around the list, from a box that has it: above once To do asks for it.
        protocolAtLeast(protocol, FINANCE_YEAR_END_MINOR) ? (
          <YearEndChecklists burrow={burrow} admin={admin} from={range.from} to={range.to} fmt={fmt}>
            <AccountantReport burrow={burrow} admin={admin} from={range.from} to={range.to} fmt={fmt} />
          </YearEndChecklists>
        ) : (
          <AccountantReport burrow={burrow} admin={admin} from={range.from} to={range.to} fmt={fmt} />
        )
      ) : (
        <Compare burrow={burrow} admin={admin} period={period} fmt={fmt} />
      )}
    </div>
  );
}

/** Each report's CSV, as the box names it; All bookings has none. */
const CSV_NAMES: Record<FinanceReport, z.infer<typeof CsvReports> | null> = {
  profit_loss: 'profit_loss',
  vat: 'vat',
  icp: 'icp',
  open: 'open_items',
  trial: 'trial_balance',
  bookings: null,
  compare: 'comparison',
  accountant: 'accountant',
  from_accountant: null,
};

function Trial({
  burrow,
  admin,
  from,
  to,
  account,
  onAccount,
  fmt,
}: {
  burrow: string;
  admin: FinanceAdministration;
  from: string;
  to: string;
  account: string | undefined;
  onAccount: (code: string | undefined) => void;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const refused = useRefusalWords();
  const trial = useFinanceTrialBalance({
    params: { burrow },
    query: { administrationId: admin.id, from, to },
  });
  if (trial.error && !trial.data)
    return (
      <EmptyCard
        title={
          financeRefusal(trial.error)?.code === 'no_retained_earnings'
            ? refused(trial.error)
            : t('fin.loadFailed')
        }
      />
    );
  const rows = (trial.data?.rows ?? []).filter((r) => r.closing !== 0 || r.debit || r.credit);
  // Added up exactly: a total past what a number holds shows as unknown rather than rounded, and says nothing about
  // whether the books balance.
  const debit = exactTotal(rows.map((r) => Math.max(r.closing, 0)));
  const credit = exactTotal(rows.map((r) => Math.max(-r.closing, 0)));
  const known = debit !== null && credit !== null;
  return (
    <>
      <section className={fin.card}>
        <div className={fin.tableWrap}>
          <table className={fin.tbl}>
            <thead>
              <tr>
                <th>{t('fin.rep.account')}</th>
                <th />
                <th className={fin.num}>{t('fin.col.debit')}</th>
                <th className={fin.num}>{t('fin.col.credit')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <Fragment key={r.code}>
                  <tr
                    className={cx(fin.click, account === r.code && fin.open)}
                    tabIndex={0}
                    aria-expanded={account === r.code}
                    data-account={r.code}
                    onClick={() => onAccount(account === r.code ? undefined : r.code)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onAccount(account === r.code ? undefined : r.code);
                      }
                    }}
                  >
                    <td className={fin.code}>{r.code}</td>
                    <td>{r.name}</td>
                    <td className={fin.num}>
                      {r.closing > 0 ? fmt.money(r.closing, admin.baseCurrency) : ''}
                    </td>
                    <td className={fin.num}>
                      {r.closing < 0 ? fmt.money(-r.closing, admin.baseCurrency) : ''}
                    </td>
                  </tr>
                  {account === r.code ? (
                    <Ledger
                      key={`${from}|${to}`}
                      burrow={burrow}
                      admin={admin}
                      code={r.code}
                      from={from}
                      to={to}
                      fmt={fmt}
                    />
                  ) : null}
                </Fragment>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td />
                <td>
                  {known && (
                    <span className={cx(fin.stateLine, fin.strong)}>
                      <Dot tone={debit === credit ? 'ok' : 'warn'} />
                      {t(debit === credit ? 'fin.balanced' : 'fin.unbalanced')}
                    </span>
                  )}
                </td>
                <td className={fin.num}>{debit === null ? '—' : fmt.money(debit, admin.baseCurrency)}</td>
                <td className={fin.num}>{credit === null ? '—' : fmt.money(credit, admin.baseCurrency)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>
      <p className={fin.shadow}>
        <Icon icon={Info} size={16} />
        <span>{t('fin.rep.trialHint')}</span>
      </p>
    </>
  );
}

function OpenItems({
  burrow,
  admin,
  fmt,
}: {
  burrow: string;
  admin: FinanceAdministration;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  // Every page, so each side's count and total cover all of its items.
  const items = useFinanceAllOpenItems(burrow, admin.id);
  if (items.error && !items.data) return <EmptyCard title={t('fin.loadFailed')} />;
  const list = items.data?.items ?? [];
  const day = today();
  const renderRows = (rows: OpenItem[]) =>
    rows.map((i) => {
      const docDate = i.documentDate ?? i.entryDate;
      const docLabel = i.invoiceNumber ?? (i.documentKind ? t(`fin.kind.${i.documentKind}`) : null);
      return (
        <div key={i.itemRef} className={fin.row}>
          <div className={fin.tx}>
            <b>{i.counterpartyName ?? t('fin.bank.unknownWho')}</b>
            <small>{[docLabel, fmt.day(docDate)].filter(Boolean).join(' · ')}</small>
          </div>
          <div className={fin.fg}>
            <b>{fmt.money(i.open, admin.baseCurrency)}</b>
            {/* What was paid of it, and still when it is due: part paid, the rest is due all the same. */}
            {i.open !== i.original ? (
              <small data-part-paid="">
                {t('fin.rep.partPaid', {
                  paid: fmt.money(i.original - i.open, admin.baseCurrency),
                  original: fmt.money(i.original, admin.baseCurrency),
                })}
              </small>
            ) : null}
            {i.dueDate && daysLate(i.dueDate, day) > 0 ? (
              <small className={fin.warnText} data-late="">
                {fmt.tp('fin.rep.late', daysLate(i.dueDate, day))}
              </small>
            ) : i.dueDate ? (
              <small>{t('fin.rep.due', { date: fmt.dayShort(i.dueDate) })}</small>
            ) : null}
          </div>
        </div>
      );
    });
  const group = (side: OpenItem['side'], title: string) => {
    const rows = list.filter((i) => i.side === side && i.documentKind !== 'receipt');
    const total = exactTotal(rows.map((i) => i.open));
    return (
      <section className={fin.card} data-open-items={side}>
        <div className={fin.ch}>
          <h3>{title}</h3>
          <div className={fin.chRight}>
            <span>
              {rows.length} · {total === null ? '—' : fmt.money(total, admin.baseCurrency)}
            </span>
          </div>
        </div>
        {rows.length === 0 ? (
          <p className={cx(fin.txt, fin.pad, fin.muted)}>{t('fin.rep.noneOpen')}</p>
        ) : null}
        {renderRows(rows)}
      </section>
    );
  };
  const receipts = list.filter((i) => i.documentKind === 'receipt');
  const receiptsTotal = exactTotal(receipts.map((i) => i.open));
  return (
    <>
      {items.data?.truncated ? (
        <p className={cx(fin.txt, fin.pad, fin.warnText)} role="status" data-open-items-truncated="">
          {t('fin.rep.openTruncated', { n: formatLocaleNumber(list.length, fmt.locale) })}
        </p>
      ) : null}
      <div className={fin.two}>
        {group('receivable', t('fin.rep.openComingIn'))}
        {group('payable', t('fin.rep.openBillsToPay'))}
      </div>
      {receipts.length > 0 ? (
        <section className={fin.card} data-open-items="receipts">
          <div className={fin.ch}>
            <h3>{t('fin.rep.openReceipts')}</h3>
            <div className={fin.chRight}>
              <span>
                {receipts.length} ·{' '}
                {receiptsTotal === null ? '—' : fmt.money(receiptsTotal, admin.baseCurrency)}
              </span>
            </div>
          </div>
          {renderRows(receipts)}
        </section>
      ) : null}
    </>
  );
}

function Compare({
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
  const cmp = useFinanceComparison({ params: { burrow }, query: { administrationId: admin.id, period } });
  // The files that stored this period's figures, never the latest import of another period or a preview.
  const sources = cmp.data ? comparisonSources(cmp.data) : null;
  const [one, two] = sources ?? [];
  const first = useFinanceDocument(one ? { params: { burrow, documentId: one.documentId } } : null);
  const second = useFinanceDocument(two ? { params: { burrow, documentId: two.documentId } } : null);
  const [explaining, setExplaining] = useState<ComparisonRow | null>(null);
  const refused = useRefusalWords();
  if (cmp.error && !cmp.data)
    return <EmptyCard title={notEuro(cmp.error) ? refused(cmp.error) : t('fin.loadFailed')} />;
  if (!cmp.data) return null;
  // The accountant's figures are half imported: comparing with them would show differences that aren't there.
  if (cmp.data.waiting)
    return (
      <EmptyCard
        title={t(cmp.data.waiting.status === 'failed' ? 'fin.cmp.waitingFailed' : 'fin.cmp.waiting')}
      />
    );
  const rows = cmp.data.rows;
  const state = comparisonState(cmp.data);
  const vatRows = rows.filter((r) => r.scope === 'vat_rubric');
  const accountRows = rows.filter((r) => r.scope === 'account');
  if (!cmp.data.hasReference.vat && !cmp.data.hasReference.balances)
    return <EmptyCard title={t('fin.cmp.noReference')} />;
  return (
    <>
      <p
        className={fin.stateLine}
        data-differences={state.open}
        data-explained={state.explained}
        data-all-same={state.allSame ? '' : undefined}
      >
        {/* Green only when everything was compared and agrees; an explained difference is still a difference. */}
        <Dot tone={state.open ? 'warn' : state.allSame ? 'ok' : 'off'} />
        <span>
          {state.open
            ? one && first.data && !two
              ? fmt.tp('fin.cmp.state', state.open, {
                  file: first.data.document.name,
                  date: fmt.dayShort(one.importedAt),
                })
              : one && first.data && two && second.data
                ? fmt.tp('fin.cmp.stateTwoFiles', state.open, {
                    file: first.data.document.name,
                    date: fmt.dayShort(one.importedAt),
                    file2: second.data.document.name,
                    date2: fmt.dayShort(two.importedAt),
                  })
                : fmt.tp('fin.cmp.stateNoFile', state.open)
            : state.allSame
              ? t('fin.cmp.allSame')
              : state.explained
                ? fmt.tp('fin.cmp.allExplained', state.explained)
                : t('fin.cmp.comparedSame')}
          {state.open && state.explained ? ` ${fmt.tp('fin.cmp.alsoExplained', state.explained)}` : null}
        </span>
      </p>
      {state.missing.map((side) => (
        <p key={side} className={fin.shadow} data-comparison-missing={side}>
          <Icon icon={Info} size={16} />
          <span>{t(side === 'vat' ? 'fin.cmp.noVatFigures' : 'fin.cmp.noBalanceFigures')}</span>
        </p>
      ))}
      {state.notCompared.length ? (
        <p
          className={fin.shadow}
          data-comparison-not-compared={state.notCompared.map((r) => `${r.scope}:${r.key}`).join(' ')}
        >
          <Icon icon={Info} size={16} />
          <span>
            {t('fin.cmp.notCompared', {
              figures: state.notCompared.map((r) => figureName(r, t)).join(', '),
            })}
          </span>
        </p>
      ) : null}
      {state.vatToReview ? (
        <p className={fin.shadow} data-comparison-vat-review={state.vatToReview}>
          <Icon icon={Info} size={16} />
          <span>{fmt.tp('fin.cmp.vatToReview', state.vatToReview)}</span>
        </p>
      ) : null}
      {vatRows.length ? (
        <CompareTable
          title={t('fin.rep.vat')}
          sub={t('fin.cmp.vatSub')}
          keyHead={t('fin.rep.col.box')}
          rows={vatRows}
          whole
          currency={admin.baseCurrency}
          fmt={fmt}
          onExplain={setExplaining}
        />
      ) : null}
      {accountRows.length ? (
        <CompareTable
          title={t('fin.cmp.accounts')}
          sub={t('fin.cmp.accountsSub', { date: fmt.day(periodRange(period).to) })}
          keyHead={t('fin.rep.account')}
          rows={accountRows}
          whole={false}
          currency={admin.baseCurrency}
          fmt={fmt}
          onExplain={setExplaining}
        />
      ) : null}
      {explaining ? (
        <Explain
          burrow={burrow}
          row={explaining}
          fmt={fmt}
          whole={explaining.scope === 'vat_rubric'}
          currency={admin.baseCurrency}
          onClose={() => setExplaining(null)}
        />
      ) : null}
    </>
  );
}

function CompareTable({
  title,
  sub,
  keyHead,
  rows,
  whole,
  currency,
  fmt,
  onExplain,
}: {
  title: string;
  sub: string;
  keyHead: string;
  rows: ComparisonRow[];
  whole: boolean;
  currency: string;
  fmt: FinanceFormat;
  onExplain: (row: ComparisonRow) => void;
}) {
  const { t } = fmt;
  // The VAT return's boxes are whole euros (to the cent where the accountant's figure has cents); amounts are cents.
  const amount = (n: number) => (whole ? fmt.box(n) : fmt.money(n, currency));
  return (
    <section className={fin.card}>
      <div className={fin.ch}>
        <div>
          <h3>{title}</h3>
          <small>{sub}</small>
        </div>
      </div>
      <div className={fin.tableWrap}>
        <table className={fin.tbl}>
          <thead>
            <tr>
              <th>{keyHead}</th>
              <th />
              <th className={fin.num}>{t('fin.cmp.col.ours')}</th>
              <th className={fin.num}>{t('fin.cmp.col.theirs')}</th>
              <th className={fin.num}>{t('fin.cmp.col.diff')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.scope}:${r.key}`} data-difference={r.status}>
                <td className={cx(fin.code, fin.codeInk)}>
                  {r.scope === 'vat_rubric' ? rubricOf(r) : r.key}
                </td>
                <td className={fin.nm}>
                  {r.scope === 'vat_rubric' ? rubricName(r, t) : (r.name ?? '')}
                  {r.status === 'explained' && r.explanation ? (
                    <small data-explanation="">
                      {r.explainedAt
                        ? t('fin.cmp.explanation', { text: r.explanation, date: fmt.dayShort(r.explainedAt) })
                        : `“${r.explanation}”`}
                    </small>
                  ) : null}
                </td>
                <td className={fin.num}>{amount(r.ours)}</td>
                <td className={fin.num}>{r.theirs === null ? t('fin.none') : amount(r.theirs)}</td>
                <td className={cx(fin.num, r.status === 'open' ? fin.warnText : fin.mutd)}>
                  {r.difference ? amount(r.difference) : t('fin.none')}
                </td>
                <td className={fin.right}>
                  {r.status === 'same' ? (
                    <span className={fin.okText}>
                      <Icon icon={Check} size={16} />
                      <span className={fin.srOnly}>{t('fin.cmp.same')}</span>
                    </span>
                  ) : r.status === 'open' && r.differenceId ? (
                    <button type="button" className={cx(fin.btn, fin.small)} onClick={() => onExplain(r)}>
                      {t('fin.cmp.explain')}
                    </button>
                  ) : r.status === 'explained' ? (
                    <span className={cx(fin.muted, fin.small13)}>{t('fin.cmp.explained')}</span>
                  ) : (
                    <span className={cx(fin.muted, fin.small13)}>{t('fin.cmp.noTheirs')}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** The rubric a VAT row compares (`1a`); its key names the column too when the rubric has two. */
function rubricOf(row: ComparisonRow): string {
  return row.key.split('.')[0] ?? row.key;
}

/** A figure as the header names it: the box, with its column when it has two (`1a · Turnover`); an account's code. */
function figureName(row: ComparisonRow, t: FinanceFormat['t']): string {
  if (row.scope !== 'vat_rubric') return row.key;
  const rubric = rubricOf(row);
  const columns = rubricColumns(rubric as VatRubric);
  if (!row.column || !columns.base || !columns.vat) return rubric;
  return `${rubric} · ${t(row.column === 'base' ? 'fin.rep.col.turnover' : 'fin.rep.col.vat')}`;
}

/** A VAT row's name: the rubric's, and which column when the rubric has both turnover and VAT. */
function rubricName(row: ComparisonRow, t: FinanceFormat['t']): string {
  const rubric = rubricOf(row);
  const name = t(`fin.rub.${rubric}` as never);
  const columns = rubricColumns(rubric as VatRubric);
  if (!row.column || !columns.base || !columns.vat) return name;
  return `${name} · ${t(row.column === 'base' ? 'fin.rep.col.turnover' : 'fin.rep.col.vat')}`;
}

function Explain({
  burrow,
  row,
  fmt,
  whole,
  currency,
  onClose,
}: {
  burrow: string;
  row: ComparisonRow;
  fmt: FinanceFormat;
  whole: boolean;
  currency: string;
  onClose: () => void;
}) {
  const { t } = fmt;
  const explain = useFinanceChange(burrow, api.finance.differencesExplain);
  const [text, setText] = useState('');
  const amount = (n: number) => (whole ? fmt.box(n) : fmt.money(n, currency));
  const key =
    row.scope === 'vat_rubric' && row.column === 'base' && rubricOf(row) !== row.key
      ? `${rubricOf(row)} · ${t('fin.rep.col.turnover')}`
      : row.key;
  return (
    <FinanceModal onClose={onClose} title={t('fin.cmp.explainTitle', { key })}>
      <form
        className={fin.modalBody}
        onSubmit={(e) => {
          e.preventDefault();
          if (!row.differenceId || !text.trim()) return;
          explain.mutate(
            {
              params: { differenceId: row.differenceId },
              body: { ours: row.ours, theirs: row.theirs ?? 0, explanation: text.trim() },
            },
            { onSuccess: onClose },
          );
        }}
      >
        <p className={fin.txt}>
          {t('fin.cmp.explainLine', {
            ours: amount(row.ours),
            theirs: row.theirs === null ? t('fin.none') : amount(row.theirs),
          })}
        </p>
        <div className={fin.fld}>
          <label htmlFor="fin-explain">{t('fin.cmp.explainField')}</label>
          <textarea
            id="fin-explain"
            className={fin.inp}
            value={text}
            maxLength={500}
            required
            onChange={(e) => setText(e.target.value)}
          />
        </div>
        <Refusal error={explain.error} />
        <div className={fin.modalActions}>
          <button type="button" className={fin.btn} onClick={onClose}>
            {t('fin.cancel')}
          </button>
          <button
            type="submit"
            className={cx(fin.btn, fin.primary)}
            disabled={explain.isPending || !text.trim()}
          >
            {t('fin.cmp.explain')}
          </button>
        </div>
      </form>
    </FinanceModal>
  );
}
