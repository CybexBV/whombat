/**
 * Finance (`/finance`, `/finance/<page>`, `/finance/documents/<id>`; Whombat finance.md, docs/design-handoff/finance):
 * the books of the owner's businesses, kept next to the accountant's. One place with a title, one business picker and
 * Add, and five tabs: Overview, To do, Documents, Bank and Reports; Import is a page of its own, reached from Add. Only
 * the box's owner sees it, and only once it is on (Settings → Finance); a member, an older box or Finance switched off
 * get a quiet card instead. A box from before To do (session minor below 32) shows its questions under To do and what
 * waits per business on the Overview. To do also walks one card at a time (`/finance/todo/review`, *Start*). Every change
 * goes through the box's commit pipeline (`@whombat/client/finance/react`).
 */
import { type FinanceView, financeSettingsHref } from '@whombat/client/finance';
import { useFinanceAdministrations, useFinanceTodo } from '@whombat/client/finance/react';
import { todoCountsShown, todoTotal } from '@whombat/client/finance/review';
import { useFinanceStatus } from '@whombat/client/finance/status';
import { useSessionProtocol } from '@whombat/client/react';
import type { FinanceAdministration, FinanceStatus, FinanceTodoCounts } from '@whombat/core';
import {
  FINANCE_FOCUSED_REVIEW_MINOR,
  FINANCE_ONE_PAYMENT_ROW_MINOR,
  FINANCE_RATES_BEFORE_START_MINOR,
  FINANCE_TODO_MINOR,
  FINANCE_TODO_SETUP_MINOR,
  FINANCE_YEAR_END_MINOR,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { useNavigateHref } from '../../app/routing/navigation';
import { useBankLinkOn } from './BankLink';
import { BankTab } from './BankTab';
import { DocumentsTab } from './DocumentsTab';
import { DossierScreen } from './DossierScreen';
import { FinanceHeader, shownBusiness } from './FinanceHeader';
import { type FinanceFormat, useFinanceFormat } from './format';
import { GuidedStart } from './GuidedStart';
import { ImportTab } from './ImportTab';
import { useInvoiceGroupsOn } from './InvoiceGroups';
import { Overview } from './Overview';
import { EmptyCard, fin } from './parts';
import { QuestionsTab } from './QuestionsTab';
import { useReceiptGroupsOn } from './ReceiptGroups';
import { ReportsTab } from './ReportsTab';
import { useSupplierCardsOn } from './SupplierCards';
import type { FinanceSearch } from './search';
import { TodoReview } from './TodoReview';
import { TodoTab, todoFilter } from './TodoTab';

export interface FinanceScreenProps {
  burrow: string;
  tab: FinanceView;
  /** A document's page (`/finance/documents/<id>`), under Documents. */
  dossierId?: string | undefined;
  search: FinanceSearch;
  /** Replaces the address's search (a filter, the business), keeping the page. */
  onSearch: (next: FinanceSearch) => void;
  /** To do one card at a time (`/finance/todo/review`), under To do. */
  review?: boolean | undefined;
}

export function FinanceScreen({ burrow, tab, dossierId, search, onSearch, review }: FinanceScreenProps) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  const status = useFinanceStatus(burrow);
  const navigateHref = useNavigateHref();
  const on = status.shown;
  const adminsQuery = useFinanceAdministrations(on ? { params: { burrow } } : null);
  const admins = adminsQuery.data?.administrations ?? [];
  const protocol = useSessionProtocol();
  const todoBox = protocolAtLeast(protocol, FINANCE_TODO_MINOR);
  // To do's counts for the business shown, for its tab and the overview's bar (one item read; the counts are the box's).
  const todo = useFinanceTodo(
    on && todoBox && status.data?.enabled
      ? {
          params: { burrow },
          query: {
            limit: 1,
            ...todoFilter(search.admin),
            ...(search.needs && protocolAtLeast(protocol, FINANCE_FOCUSED_REVIEW_MINOR)
              ? { period: search.needs, individual: true }
              : {}),
          },
        }
      : null,
  );
  const cardsOn = useSupplierCardsOn();
  const linkOn = useBankLinkOn();
  const receiptGroupsOn = useReceiptGroupsOn();
  const invoiceGroupsOn = useInvoiceGroupsOn();
  // What the owner sees in To do, rows and cards each once: the same number on the tab and the overview's bar.
  const counts = todoCountsShown(todo.data, {
    supplierCards: cardsOn,
    businessGroups: protocolAtLeast(protocol, FINANCE_ONE_PAYMENT_ROW_MINOR),
    beforeStart: protocolAtLeast(protocol, FINANCE_RATES_BEFORE_START_MINOR),
    setup: protocolAtLeast(protocol, FINANCE_TODO_SETUP_MINOR),
    bankLinks: linkOn,
    yearEnd: protocolAtLeast(protocol, FINANCE_YEAR_END_MINOR),
    receiptGroups: receiptGroupsOn,
    invoiceGroups: invoiceGroupsOn,
  });

  if (!status.available) {
    return (
      <Frame>
        <h1 className={fin.title}>{t('fin.place')}</h1>
        <div className={fin.body}>
          <EmptyCard title={t('fin.offTitle')} line={t('fin.err.owner_only')} />
        </div>
      </Frame>
    );
  }
  if (status.data && !status.data.enabled) {
    return (
      <Frame>
        <h1 className={fin.title}>{t('fin.place')}</h1>
        <div className={fin.body}>
          <EmptyCard title={t('fin.offTitle')} line={t('fin.offLine')}>
            <button type="button" className={fin.btn} onClick={() => navigateHref(financeSettingsHref())}>
              {t('fin.offAction')}
            </button>
          </EmptyCard>
        </div>
      </Frame>
    );
  }
  if (status.error && !status.data) {
    return (
      <Frame>
        <h1 className={fin.title}>{t('fin.place')}</h1>
        <div className={fin.body}>
          <EmptyCard title={t('fin.loadFailed')}>
            <button type="button" className={fin.btn} onClick={() => void status.refetch()}>
              {t('common.tryAgain' as never)}
            </button>
          </EmptyCard>
        </div>
      </Frame>
    );
  }

  const data = status.data;
  const openQuestions = data
    ? data.staging.openQuestions + data.administrations.reduce((n, a) => n + a.counts.openQuestions, 0)
    : 0;
  const todoCount = todoBox ? (counts ? todoTotal(counts) : null) : openQuestions;
  // A document's page sits under the list it was opened from: To do's, else Documents'; the walk under To do.
  const view: FinanceView = review
    ? 'todo'
    : dossierId
      ? search.from === 'todo'
        ? 'todo'
        : 'documents'
      : tab;
  const noBusiness = Boolean(data) && admins.length === 0 && adminsQuery.isSuccess;

  return (
    <Frame>
      {noBusiness ? (
        <h1 className={fin.title}>{t('fin.place')}</h1>
      ) : (
        <FinanceHeader
          burrow={burrow}
          view={view}
          dossierId={dossierId}
          search={search}
          onSearch={onSearch}
          admins={admins}
          status={data}
          todoCount={todoCount}
        />
      )}
      {!data ? (
        <div className={fin.body} aria-busy="true" />
      ) : noBusiness ? (
        <GuidedStart burrow={burrow} admins={admins} counts={counts} fmt={fmt} />
      ) : dossierId ? (
        <DossierScreen key={dossierId} burrow={burrow} dossierId={dossierId} admins={admins} />
      ) : review && todoBox ? (
        <TodoReview
          key={JSON.stringify([search.admin, search.needs])}
          burrow={burrow}
          admins={admins}
          search={search}
        />
      ) : (
        <TabBody
          burrow={burrow}
          tab={tab}
          status={data}
          admins={admins}
          search={search}
          onSearch={onSearch}
          todoBox={todoBox}
          counts={counts}
          fmt={fmt}
        />
      )}
    </Frame>
  );
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className={fin.scroll} data-screen="finance">
      <div className={fin.page}>{children}</div>
    </div>
  );
}

function TabBody({
  burrow,
  tab,
  status,
  admins,
  search,
  onSearch,
  todoBox,
  counts,
  fmt,
}: {
  burrow: string;
  tab: FinanceView;
  status: FinanceStatus;
  admins: FinanceAdministration[];
  search: FinanceSearch;
  onSearch: (next: FinanceSearch) => void;
  todoBox: boolean;
  counts: FinanceTodoCounts | null;
  fmt: FinanceFormat;
}) {
  const props = { burrow, admins, search, onSearch };
  switch (tab) {
    case 'setup':
      return <GuidedStart burrow={burrow} admins={admins} counts={counts} fmt={fmt} />;
    case 'overview':
      return (
        <Overview
          burrow={burrow}
          status={status}
          admins={admins}
          search={search}
          counts={counts}
          figures={todoBox}
          fmt={fmt}
        />
      );
    case 'todo':
      return todoBox ? <TodoTab {...props} /> : <QuestionsTab {...props} />;
    case 'documents':
      return <DocumentsTab {...props} />;
    case 'bank':
      return <BankTab {...props} />;
    case 'reports':
    case 'import': {
      // These always show one business: the header's, else the list's first.
      const admin = shownBusiness(admins, search.admin);
      if (!admin) return <div className={fin.body} />;
      const shown = { ...props, admin: admin.id };
      return tab === 'reports' ? <ReportsTab {...shown} /> : <ImportTab {...shown} />;
    }
  }
}
