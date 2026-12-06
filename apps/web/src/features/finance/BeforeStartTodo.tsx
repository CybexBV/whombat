/**
 * To do → Before your books start: documents dated before a business's `startDate`, grouped once per business with
 * one-tap *Set aside* (all) and the list of documents. Setting them aside keeps them in the archive and Files, marked
 * as before the books.
 */
import { useFinanceChange } from '@whombat/client/finance/react';
import type { FinanceAdministration, FinanceTodoBeforeStart, FinanceTodoCounts } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { cx } from '../../components/cx';
import type { FinanceFormat } from './format';
import { DossierLink, fin, useRefusalWords } from './parts';
import type { FinanceSearch } from './search';

const f = api.finance;

/**
 * To do's counts with each business's documents from before its books as one thing to look at: the box leaves them out
 * of its counts, so without it the tab and the overview's bar would say nothing waits while they do.
 */
export function withBeforeStart(
  counts: FinanceTodoCounts | null,
  groups: readonly FinanceTodoBeforeStart[] | undefined,
): FinanceTodoCounts | null {
  const waiting = groups?.length ?? 0;
  return counts && waiting > 0 ? { ...counts, look: counts.look + waiting } : counts;
}

export function BeforeStartTodo({
  burrow,
  groups,
  admins,
  search,
  fmt,
}: {
  burrow: string;
  groups: readonly FinanceTodoBeforeStart[];
  admins: readonly FinanceAdministration[];
  search: FinanceSearch;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  if (groups.length === 0) return null;
  const title = t('fin.todo.beforeStart.title');
  return (
    <section aria-label={title} data-todo-group="before_start" className={fin.group}>
      <div className={fin.sec}>
        <h2>{title}</h2>
        <span>{t('fin.todo.beforeStart.line')}</span>
      </div>
      <div className={cx(fin.card, fin.todoCard)}>
        {groups.map((group) => (
          <BeforeStartGroup
            key={group.administrationId}
            burrow={burrow}
            group={group}
            admin={admins.find((a) => a.id === group.administrationId) ?? null}
            search={search}
            fmt={fmt}
          />
        ))}
      </div>
    </section>
  );
}

export function BeforeStartGroup({
  burrow,
  group,
  admin,
  search,
  fmt,
}: {
  burrow: string;
  group: FinanceTodoBeforeStart;
  admin: FinanceAdministration | null;
  search: FinanceSearch;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const words = useRefusalWords();
  const setAside = useFinanceChange(burrow, f.dossiersSetAsideBeforeStart);
  const linkSearch: FinanceSearch = { ...(search.admin ? { admin: search.admin } : {}), from: 'todo' };
  const remaining = group.count - group.dossiers.length;

  return (
    <div className={fin.beforeStartGroup} data-before-start-group={group.administrationId}>
      <div
        className={cx(fin.todoRow, setAside.error ? fin.todoRowWrap : undefined)}
        data-todo-row={`before_start:${group.administrationId}`}
      >
        <span className={fin.kindChip}>{t('fin.todo.beforeStart.chip')}</span>
        <div className={fin.todoMain}>
          <b className={fin.todoTitle}>
            {fmt.tp('fin.todo.beforeStart.row', group.count, { date: fmt.day(group.startDate) })}
          </b>
          {admin ? <small className={fin.todoLine}>{admin.name}</small> : null}
        </div>
        <div className={fin.todoActs}>
          <button
            type="button"
            className={cx(fin.btn, fin.small, fin.suggested)}
            data-before-start-set-aside={group.administrationId}
            disabled={setAside.isPending}
            onClick={() =>
              setAside.mutate({
                params: { administrationId: group.administrationId },
                body: { expectedStartDate: group.startDate },
              })
            }
          >
            {setAside.isPending ? t('fin.todo.beforeStart.settingAside') : t('fin.todo.beforeStart.setAside')}
          </button>
        </div>
        {setAside.error ? (
          <p className={fin.rowError} role="alert" data-todo-error="">
            {words(setAside.error)}
          </p>
        ) : null}
      </div>
      {group.dossiers.length > 0 ? (
        <ul className={fin.beforeStartList} data-before-start-list={group.administrationId}>
          {group.dossiers.map((d) => (
            <li key={d.id}>
              <DossierLink id={d.id} search={linkSearch} className={fin.beforeStartItem}>
                <span className={fin.beforeStartMain}>
                  <b>{d.counterpartyName ?? t('fin.docs.unnamed')}</b>
                  {d.invoiceNumber ? <span className={fin.beforeStartNum}>{d.invoiceNumber}</span> : null}
                </span>
                {d.issueDate ? <span className={fin.beforeStartDate}>{fmt.day(d.issueDate)}</span> : null}
                {d.totalGross !== null ? (
                  <span className={fin.beforeStartAmt}>{fmt.money(d.totalGross, d.currency)}</span>
                ) : null}
              </DossierLink>
            </li>
          ))}
        </ul>
      ) : null}
      {remaining > 0 ? (
        <p className={fin.beforeStartMore}>{fmt.tp('fin.todo.beforeStart.more', remaining)}</p>
      ) : null}
    </div>
  );
}
