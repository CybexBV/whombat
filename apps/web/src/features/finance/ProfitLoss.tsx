/**
 * Reports → Profit and loss (Whombat finance.md): what the business earned and spent over the days chosen, from the
 * balances of those days (core's `profitAndLoss`, as the overview's result and the CSV take it). Revenue, then costs,
 * each headed by its total with its accounts below (opening to their lines as in the balances), then the profit or
 * the loss. While a month
 * of those days is still open, it says the figures can change.
 */
import { financeRefusal } from '@whombat/client/finance';
import { useFinancePeriods, useFinanceTrialBalance } from '@whombat/client/finance/react';
import type { FinanceAdministration } from '@whombat/core';
import {
  fiscalYearOf,
  isNoVatReturns,
  isNoVatScheme,
  monthOf,
  type ProfitLossRow,
  profitAndLoss,
  rangeIncludesKor,
  vatSchemeForRange,
} from '@whombat/core/finance';
import { Info } from 'lucide-react';
import { Fragment } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useAccountLabel, useAccountNumbers } from './accountNames';
import pg from './FinancePages.module.css';
import type { FinanceFormat } from './format';
import { Ledger } from './Ledger';
import { EmptyCard, fin, Notice, useRefusalWords } from './parts';

export function ProfitLoss({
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
  // The owner's report: categories by name, with their numbers only when this browser shows them.
  const numbers = useAccountNumbers();
  const label = useAccountLabel();
  const trial = useFinanceTrialBalance({
    params: { burrow },
    query: { administrationId: admin.id, from, to },
  });
  const periods = useFinancePeriods({
    params: { burrow, administrationId: admin.id },
    query: { year: fiscalYearOf(to, admin.fiscalYearStartMonth) },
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
  if (!trial.data) return null;
  const pl = profitAndLoss(trial.data);
  if (pl.revenue.length === 0 && pl.expenses.length === 0) return <EmptyCard title={t('fin.rep.pl.none')} />;
  const c = admin.baseCurrency;
  // Figures can still change while a month of these days isn't closed.
  const first = monthOf(from);
  const last = monthOf(to);
  const open = (periods.data?.periods ?? []).some(
    (p) => p.period >= first && p.period <= last && p.status !== 'closed',
  );
  const rows = (list: ProfitLossRow[]) =>
    list.map((r) => (
      <Fragment key={r.code}>
        <tr
          className={cx(fin.click, account === r.code && fin.open)}
          tabIndex={0}
          aria-expanded={account === r.code}
          data-account={r.code}
          data-pl={r.type}
          onClick={() => onAccount(account === r.code ? undefined : r.code)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onAccount(account === r.code ? undefined : r.code);
            }
          }}
        >
          {/* Four columns either way, so a category's lines open under it in the same columns. */}
          {numbers ? (
            <>
              <td className={fin.code}>{r.code}</td>
              <td>{r.name}</td>
            </>
          ) : (
            <td colSpan={2}>{label(r)}</td>
          )}
          <td />
          <td className={fin.num}>{fmt.money(r.amount, c)}</td>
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
    ));
  const section = (kind: 'revenue' | 'costs', total: number) => (
    <tr className={pg.plSection} data-pl-total={kind}>
      <td colSpan={3}>{t(kind === 'revenue' ? 'fin.rep.pl.revenue' : 'fin.rep.pl.costs')}</td>
      <td className={fin.num}>{fmt.money(total, c)}</td>
    </tr>
  );
  const vatSchemeAware = admin.vatSchemes !== undefined;
  const periodScheme = vatSchemeAware
    ? vatSchemeForRange(admin.vatSchemes, from, to, admin.vatFiling, admin.startDate)
    : null;
  const noReturnsPeriod = periodScheme ? isNoVatScheme(periodScheme) : isNoVatReturns(admin.vatFiling);
  const hasKor = periodScheme
    ? rangeIncludesKor(admin.vatSchemes, from, to, admin.vatFiling, admin.startDate)
    : admin.vatFiling === 'kor';
  return (
    <>
      {noReturnsPeriod ? (
        <Notice warn={!vatSchemeAware}>
          <span data-pl-no-returns-note={periodScheme ?? admin.vatFiling ?? undefined}>
            {t(vatSchemeAware ? 'fin.rep.plNoReturnsNote' : 'fin.rep.vatNoReturnsNote')}
            {hasKor ? ` ${t('fin.fig.vatKorLimit')}` : ''}
          </span>
        </Notice>
      ) : periodScheme === 'changed' ? (
        <Notice>
          <span data-pl-scheme-changed-note="">
            {t('fin.rep.plSchemeMixedNote')}
            {hasKor ? ` ${t('fin.fig.vatKorLimit')}` : ''}
          </span>
        </Notice>
      ) : null}
      <section className={fin.card} data-profit-loss={pl.result}>
        <div className={fin.tableWrap}>
          <table className={fin.tbl}>
            <thead>
              <tr>
                {numbers ? (
                  <>
                    <th>{t('fin.rep.account')}</th>
                    <th />
                  </>
                ) : (
                  <th colSpan={2}>{t('fin.plain.category')}</th>
                )}
                <th />
                <th className={fin.num}>{t('fin.rep.col.amount')}</th>
              </tr>
            </thead>
            <tbody>
              {section('revenue', pl.totalRevenue)}
              {rows(pl.revenue)}
              {section('costs', pl.totalExpenses)}
              {rows(pl.expenses)}
            </tbody>
            <tfoot>
              <tr className={pg.plFoot} data-pl-result={pl.result >= 0 ? 'profit' : 'loss'}>
                <td colSpan={3}>{t(pl.result >= 0 ? 'fin.rep.pl.profit' : 'fin.rep.pl.loss')}</td>
                <td className={cx(fin.num, pg.plResult)}>{fmt.money(Math.abs(pl.result), c)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>
      {open ? (
        <p className={fin.shadow} data-not-closed="">
          <Icon icon={Info} size={16} />
          <span>{t('fin.rep.notClosed')}</span>
        </p>
      ) : null}
    </>
  );
}
