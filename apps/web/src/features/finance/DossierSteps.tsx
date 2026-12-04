/**
 * A document's way back and on (Whombat finance.md; the redesign's document page): “‹ To do” when it was opened from
 * To do, else “‹ Documents”. From To do the page says where it is in To do's documents (“3 of 12”) with arrows to the
 * one before and after still in To do, in the order To do had when the document was opened, and approving (or another
 * decision that takes the document out of To do) opens the next one, or To do when none is left. Enter approves when
 * nothing that takes Enter itself has the focus.
 */
import { useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useFinanceTodo } from '@whombat/client/finance/react';
import { endpointKey } from '@whombat/client/query';
import { useSessionProtocol } from '@whombat/client/react';
import { FINANCE_LIST_MAX, type TodoGroup } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { FINANCE_TODO_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import pg from './FinancePages.module.css';
import { useFinanceFormat } from './format';
import { enterIsThePages, type Step, stepOf, todoDocuments } from './pageModel';
import { fin } from './parts';
import type { FinanceSearch } from './search';
import { todoFilter } from './TodoTab';
import { keptTodoOrder, noteTodoAnswers, todoOpen, todoOrderScope } from './todoOrder';

/**
 * Where this document is in To do's documents, for the business To do showed (the address keeps it). The order is the
 * one To do had when stepping began (`todoOrder.ts`): a save reads To do again, and the document it changed may have
 * moved or left. The page reads To do section by section, the first 200 of each, for which documents are still in it.
 */
export function useTodoSteps(burrow: string, dossierId: string, search: FinanceSearch): Step | null {
  const protocol = useSessionProtocol();
  const on = search.from === 'todo' && protocolAtLeast(protocol, FINANCE_TODO_MINOR);
  const input = (group: TodoGroup) => ({
    params: { burrow },
    query: { limit: FINANCE_LIST_MAX, group, ...todoFilter(search.admin) },
  });
  const read = (group: TodoGroup) => (on ? input(group) : null);
  const qc = useQueryClient();
  const ready = useFinanceTodo(read('ready'));
  const choice = useFinanceTodo(read('choice'));
  const look = useFinanceTodo(read('look'));
  if (!on) return null;
  const sections = [ready, choice, look];
  // Until the page has read To do itself, the documents To do showed are taken as still open (`todoOpen`).
  const now = sections.every((q) => q.data) ? sections.map((q) => todoDocuments(q.data?.items ?? [])) : null;
  const settled = sections.every((q) => !q.isFetching);
  const scope = todoOrderScope(burrow, search.admin);
  const order = keptTodoOrder(scope, now, dossierId, settled);
  // How many answers each read has had: a document finished on the page stays gone until each is read again.
  noteTodoAnswers(
    scope,
    TODO_READS.map(
      (group) => qc.getQueryState(endpointKey(api.finance.todo, input(group)))?.dataUpdateCount ?? 0,
    ),
  );
  // A section with more than its first 200 can't say a document left: a save may have moved it past them.
  const complete = sections.every((q) => q.data && !q.data.nextCursor);
  return order ? stepOf(order, todoOpen(scope, order, now, complete), dossierId) : null;
}

const TODO_READS: readonly TodoGroup[] = ['ready', 'choice', 'look'];

/** Opens another document of To do, or To do itself, keeping the business the address names. */
export function useOpenFromTodo(search: FinanceSearch) {
  const navigate = useNavigate();
  const keep = search.admin ? { admin: search.admin } : {};
  return (dossierId: string | null) =>
    void navigate(
      (dossierId
        ? { to: '/finance/documents/$dossierId', params: { dossierId }, search: { ...keep, from: 'todo' } }
        : { to: '/finance/$tab', params: { tab: 'todo' }, search: keep }) as never,
    );
}

export function DossierCrumb({
  fromTodo,
  step,
  search,
  onOpen,
}: {
  fromTodo: boolean;
  step: Step | null;
  search: FinanceSearch;
  onOpen: (dossierId: string | null) => void;
}) {
  const { t } = useFinanceFormat();
  const keep = search.admin ? { admin: search.admin } : {};
  return (
    <div className={pg.crumb}>
      <Link
        to={'/finance/$tab' as never}
        params={{ tab: fromTodo ? 'todo' : 'documents' } as never}
        search={keep as never}
        className={fin.back}
        data-back={fromTodo ? 'todo' : 'documents'}
      >
        <Icon icon={ChevronLeft} size={16} />
        {t(fromTodo ? 'fin.dos.backTodo' : 'fin.dos.back')}
      </Link>
      {step?.at ? (
        <>
          <span className={pg.stepAt} data-step-at={step.at} data-step-total={step.total}>
            {t('fin.dos.stepOf', { i: step.at, n: step.total })}
          </span>
          <span className={pg.step}>
            <button
              type="button"
              className={cx(fin.btn, fin.small)}
              aria-label={t('fin.dos.stepPrev')}
              disabled={!step.prev}
              data-step="prev"
              onClick={() => onOpen(step.prev)}
            >
              <Icon icon={ChevronLeft} size={16} />
            </button>
            <button
              type="button"
              className={cx(fin.btn, fin.small)}
              aria-label={t('fin.dos.stepNext')}
              disabled={!step.next}
              data-step="next"
              onClick={() => onOpen(step.next)}
            >
              <Icon icon={ChevronRight} size={16} />
            </button>
          </span>
        </>
      ) : null}
    </div>
  );
}

/** Enter anywhere on the page approves, while approving is allowed and the key isn't another control's. */
export function useEnterApproves(allowed: boolean, approve: () => void) {
  const latest = useRef(approve);
  latest.current = approve;
  useEffect(() => {
    if (!allowed) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Enter' || e.repeat || e.isComposing || e.defaultPrevented) return;
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      // A form open over the page takes Enter for itself, wherever its focus is.
      if (!enterIsThePages(e.target) || document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      latest.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [allowed]);
}
