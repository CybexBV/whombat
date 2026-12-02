/**
 * Reports → Profit and loss (Whombat finance.md): what the business earned and spent over the days chosen, from the
 * balances of those days (core's `profitAndLoss`, as the overview's result and the CSV take it). Revenue, then costs,
 * each account opening to its lines as in the balances, each side's total, then the profit or the loss. While a month
 * of those days is still open, it says the figures can change.
 */
import { financeRefusal } from '@whombat/client/finance';
import { useFinancePeriods, useFinanceTrialBalance } from '@whombat/client/finance/react';
import type { FinanceAdministration } from '@whombat/core';
import { fiscalYearOf, monthOf, type ProfitLossRow, profitAndLoss } from '@whombat/core/finance';
import { Info } from 'lucide-react';
import { Fragment } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import pg from './FinancePages.module.css';
import type { FinanceFormat } from './format';
import { Ledger } from './Ledger';
import { EmptyCard, fin, useRefusalWords } from './parts';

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
          <td className={fin.code}>{r.code}</td>
          <td>{r.name}</td>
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
  return (
    <>
      <section className={fin.card} data-profit-loss={pl.result}>
        <div className={fin.tableWrap}>
          <table className={fin.tbl}>
            <tbody>
              <tr className={pg.plHead}>
                <td colSpan={4}>{t('fin.rep.pl.revenue')}</td>
              </tr>
              {rows(pl.revenue)}
              <tr className={pg.plTotal} data-pl-total="revenue">
                <td />
                <td>{t('fin.rep.pl.totalRevenue')}</td>
                <td />
                <td className={fin.num}>{fmt.money(pl.totalRevenue, c)}</td>
              </tr>
              <tr className={pg.plHead}>
                <td colSpan={4}>{t('fin.rep.pl.costs')}</td>
              </tr>
              {rows(pl.expenses)}
              <tr className={pg.plTotal} data-pl-total="costs">
                <td />
                <td>{t('fin.rep.pl.totalCosts')}</td>
                <td />
                <td className={fin.num}>{fmt.money(pl.totalExpenses, c)}</td>
              </tr>
              <tr className={pg.plResult} data-pl-result={pl.result >= 0 ? 'profit' : 'loss'}>
                <td />
                <td>{t(pl.result >= 0 ? 'fin.rep.pl.profit' : 'fin.rep.pl.loss')}</td>
                <td />
                <td className={cx(fin.num, pl.result > 0 && pg.plProfit)}>
                  {fmt.money(Math.abs(pl.result), c)}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
      {open ? (
        <p className={fin.shadow} data-not-closed="">
          <Icon icon={Info} size={16} />
          <span>{t('fin.rep.notClosed')}</span>
        </p>
      ) : null}
      <p className={fin.shadow}>
        <Icon icon={Info} size={16} />
        <span>{t('fin.rep.pl.hint')}</span>
      </p>
    </>
  );
}
