/**
 * To do → Year end (session minor 48): one row per business and fiscal year whose year-end checklist is open and not
 * yet handed to the accountant, with how many of its questions are answered. Open goes to Reports → For your
 * accountant for that year, where the checklist is.
 */
import type { FinanceAdministration, FinanceTodoYearEnd } from '@whombat/core';
import { cx } from '../../components/cx';
import type { FinanceFormat } from './format';
import { fin, TabLink } from './parts';

export function YearEndTodo({
  rows,
  admins,
  fmt,
}: {
  rows: readonly FinanceTodoYearEnd[];
  admins: readonly FinanceAdministration[];
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  if (rows.length === 0) return null;
  const title = t('fin.ye.todo.title');
  return (
    <section aria-label={title} data-todo-group="year_end" className={fin.group}>
      <div className={fin.sec}>
        <h2>{title}</h2>
        <span>{t('fin.ye.todo.line')}</span>
      </div>
      <div className={cx(fin.card, fin.todoCard)}>
        {rows.map((r) => {
          const admin = admins.find((a) => a.id === r.administrationId);
          // The year as the checklist names it: its calendar year, or both when the fiscal year runs across one.
          const start = String(r.fiscalYear);
          const year = r.to.slice(0, 4) === start ? start : `${start}–${r.to.slice(0, 4)}`;
          const search = { admin: r.administrationId, report: 'accountant' as const, period: start };
          return (
            <div
              key={`${r.administrationId}|${r.fiscalYear}`}
              className={fin.todoRow}
              data-todo-row={`year_end:${r.administrationId}:${r.fiscalYear}`}
            >
              <span className={fin.kindChip}>{t('fin.ye.todo.chip')}</span>
              <div className={fin.todoMain}>
                <TabLink tab="reports" search={search} className={fin.todoTitle}>
                  {t('fin.ye.todo.row', { year })}
                </TabLink>
                <small className={fin.todoLine}>
                  {t('fin.ye.todo.count', {
                    business: admin?.name ?? '',
                    answered: r.answered,
                    total: r.total,
                  })}
                </small>
              </div>
              <div className={fin.todoActs}>
                <TabLink tab="reports" search={search} className={cx(fin.btn, fin.small)}>
                  {t('fin.open')}
                </TabLink>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
