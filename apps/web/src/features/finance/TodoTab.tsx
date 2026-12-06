/**
 * Finance → To do (`/finance/todo?admin=<id|staging>&reason=<reason>&needs=<period>`; Whombat finance.md,
 * docs/design-handoff/finance): everything that waits for the owner in one list, one row per subject, in three
 * sections by the effort it asks. Ready to book (checked and balanced: Book, or Book all), Questions for you (one
 * button in the row answers it) and Needs a look (Open). Each section comes a page at a time from the box
 * (`finance.todo` with its group) with Show more, and hides when empty. Above them, in this order: a bank link that needs the owner, what is
 * missing from the books, each business's next VAT return (with its filter to only what that return needs), the
 * other parts' cards (`TodoCards`) and the year end. An Inbox item's reason in the address shows only that reason's
 * questions. After an answer the row leaves as the list is read again; a refusal says why in the row.
 */
import { useQueryClient } from '@tanstack/react-query';
import { Link, useSearch } from '@tanstack/react-router';
import { financeRefusal, newBookAllPressId } from '@whombat/client/finance';
import {
  useApproveProposal,
  useBookPair,
  useFinanceChart,
  useFinancePages,
} from '@whombat/client/finance/react';
import { invalidateFinance, queryKeys } from '@whombat/client/query';
import { useSessionProtocol, useTheAgent, useWhombat } from '@whombat/client/react';
import type {
  FinanceAdministration,
  FinanceBankLine,
  FinanceDossierSummary,
  FinanceTodoItem,
  FinanceTodoList,
  TodoGroup,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { sureAnswerBody } from '@whombat/core/finance';
import {
  FINANCE_AI_SHARED_MAIL_MINOR,
  FINANCE_ANSWERS_MINOR,
  FINANCE_DEADLINES_MINOR,
  FINANCE_DOCUMENT_GUESSES_MINOR,
  FINANCE_FORMS_MINOR,
  FINANCE_GUARDS_MINOR,
  FINANCE_PAYS_ITEM_MINOR,
  FINANCE_PRIVATE_MINOR,
  FINANCE_RATES_BEFORE_START_MINOR,
  FINANCE_RECEIPTS_MINOR,
  FINANCE_TODO_SETUP_MINOR,
  FINANCE_YEAR_END_MINOR,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { type ComponentType, type ReactNode, useState } from 'react';
import { cx } from '../../components/cx';
import { useToast } from '../../components/Toast';
import { useWebI18n } from '../../i18n/provider';
import { readDismissedAiHints, todoAiHintRows, writeDismissedAiHints } from './aiReadingModel';
import { BankAnswerModal } from './BankAnswerModal';
import { BankLinkTodo, useBankLinkOn } from './BankLink';
import { BeforeStartTodo } from './BeforeStartTodo';
import { BusinessGroups, useBusinessGroupsOn } from './BusinessGroups';
import { BusinessStrip } from './BusinessStrip';
import { runBookAll } from './bookAll';
import pg from './FinancePages.module.css';
import { type FinanceFormat, useFinanceFormat } from './format';
import { lookReasonText, lookWordFormat, parseDraftLookReason } from './lookWords';
import { PaysItemModal } from './PaysItemModal';
import { DossierLink, EmptyCard, fin, Notice, TabLink, useRefusalWords } from './parts';
import { ReceiptGroups, useReceiptGroupsOn } from './ReceiptGroups';
import { ReceiptModal } from './ReceiptModal';
import {
  bookAllCount,
  bookAllFollowers,
  itemAnswerBody,
  itemAnswerLabel,
  type ReceiptBankLine,
} from './receiptModel';
import {
  type SameSupplierAsk,
  SameSupplierOffer,
  sameSupplierAsk,
  useSameSupplierOn,
  withSame,
} from './SameSupplierOffer';
import { isSameWayAsk, type SameWayAsk, SameWayOffer, sameWayAsk, sureAnswerLabel } from './SameWayOffer';
import { SupplierCards, useSupplierCardsOn } from './SupplierCards';
import { type FinanceSearch, STAGING } from './search';
import { SetupTodo, VatReturnTodo } from './TodoTop';
import {
  purchasePairBody,
  type TodoAction,
  type TodoContext,
  type TodoRow,
  type TodoTarget,
  todoRow,
} from './todoModel';
import { YearEndTodo } from './YearEndTodo';

const f = api.finance;

/** Items a page holds; Show more reads the next page of that section. */
const PAGE = 50;

/** An offer after one answer: for a supplier's other invoices, or a party's other payments. */
type SameAsk = SameSupplierAsk | SameWayAsk;

/** The offer after an answer in a row: in that row's section, where the row was. */
type TodoSameAsk = SameAsk & {
  rowKey: string;
  group: TodoGroup;
  index: number;
};

/** Most businesses answered with a button each; more get one Choose… menu. */
const BUTTONS_MAX = 3;

const GROUPS: readonly { group: TodoGroup; title: string; line: string }[] = [
  { group: 'ready', title: 'fin.todo.ready', line: 'fin.todo.readyLine' },
  { group: 'choice', title: 'fin.todo.choice', line: 'fin.todo.choiceLine' },
  { group: 'look', title: 'fin.todo.look', line: 'fin.todo.lookLine' },
];

/** What a card at the top of To do reads: the place it is in and the first page of each section the box gave. */
export interface TodoCardProps {
  burrow: string;
  admins: readonly FinanceAdministration[];
  search: FinanceSearch;
  onSearch: (next: FinanceSearch) => void;
  /** The first page of each section, for what the box says about the whole of To do. */
  first: readonly FinanceTodoList[];
  fmt: FinanceFormat;
}

/**
 * The cards other parts of Finance put at the top of To do, below the next VAT return's lines and above the year end,
 * in this order: the suppliers' cards (`SupplierCards`), the cards of each group of businesses (`BusinessGroupCards`),
 * the receipts asking how they were paid (`ReceiptGroupCards`), then the documents from before each business's books
 * (`BeforeStartCards`). Each card decides whether it shows beside a filter and renders nothing when it has nothing to
 * say.
 */
export const TODO_CARDS: readonly { name: string; Card: ComponentType<TodoCardProps> }[] = [
  { name: 'SupplierCards', Card: SupplierCardsSlot },
  { name: 'BusinessGroupCards', Card: BusinessGroupCards },
  { name: 'ReceiptGroupCards', Card: ReceiptGroupCards },
  { name: 'BeforeStartCards', Card: BeforeStartCards },
];

/**
 * Documents dated before a business's books, once per business (from the rates minor); not beside a filter, nor beside
 * the one to a VAT period: they book in none of the books' returns.
 */
function BeforeStartCards({ burrow, admins, search, first, fmt }: TodoCardProps) {
  const on = protocolAtLeast(useSessionProtocol(), FINANCE_RATES_BEFORE_START_MINOR);
  if (!on || search.reason || search.only || search.needs) return null;
  return (
    <BeforeStartTodo
      burrow={burrow}
      groups={first.find((p) => p.beforeStart)?.beforeStart ?? []}
      admins={admins}
      search={search}
      fmt={fmt}
    />
  );
}

/**
 * Suppliers waiting for one plain choice (from the supplier-choice minor); not beside an Inbox item's filter. Beside the
 * filter to a VAT period the box sends only the cards with an invoice that books in it.
 */
function SupplierCardsSlot({ burrow, admins, search, first, fmt }: TodoCardProps) {
  const on = useSupplierCardsOn();
  if (!on || search.reason || search.only) return null;
  return (
    <SupplierCards
      burrow={burrow}
      cards={first.find((p) => p.supplierCards)?.supplierCards ?? []}
      admins={admins}
      showBusiness={!search.admin}
      fmt={fmt}
    />
  );
}

/**
 * “Which business?” in groups: only beside everything, or beside that question's own filter; not beside the filter to a
 * VAT period, as a group gathers documents of every period.
 */
function BusinessGroupCards({ burrow, admins, search, first, fmt }: TodoCardProps) {
  const needsOn = protocolAtLeast(useSessionProtocol(), FINANCE_TODO_SETUP_MINOR);
  if (search.only || (search.reason && search.reason !== 'choose_administration')) return null;
  if (needsOn && search.needs) return null;
  return (
    <BusinessGroups
      burrow={burrow}
      groups={first.find((p) => p.businessGroups)?.businessGroups ?? []}
      admins={admins}
      fmt={fmt}
    />
  );
}

/**
 * The receipts that ask how they were paid, one card per business (from the guesses minor); not beside an Inbox item's
 * filter, where the box shows their rows instead.
 */
function ReceiptGroupCards({ burrow, admins, search, first, fmt }: TodoCardProps) {
  if (search.reason || search.only) return null;
  return (
    <ReceiptGroups
      burrow={burrow}
      groups={first.find((p) => p.receiptGroups)?.receiptGroups ?? []}
      admins={admins}
      showBusiness={!search.admin}
      fmt={fmt}
    />
  );
}

/** The slot of `TODO_CARDS` (or of `cards`), in their order. */
export function TodoCards({
  cards = TODO_CARDS,
  ...props
}: TodoCardProps & { cards?: readonly { name: string; Card: ComponentType<TodoCardProps> }[] }) {
  return (
    <>
      {cards.map(({ name, Card }) => (
        <Card key={name} {...props} />
      ))}
    </>
  );
}

/** The address's business as To do's query: one business, what waits for one, or all. */
export function todoFilter(admin: string | undefined): { administrationId?: string; staging?: true } {
  if (admin === STAGING) return { staging: true };
  return admin ? { administrationId: admin } : {};
}

export function TodoTab({
  burrow,
  admins,
  search,
  onSearch,
}: {
  burrow: string;
  admins: FinanceAdministration[];
  search: FinanceSearch;
  onSearch: (next: FinanceSearch) => void;
}) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  const protocol = useSessionProtocol();
  const formsOn = protocolAtLeast(protocol, FINANCE_FORMS_MINOR);
  const answersOn = protocolAtLeast(protocol, FINANCE_ANSWERS_MINOR);
  const deadlinesOn = protocolAtLeast(protocol, FINANCE_DEADLINES_MINOR);
  const sharedAiOn = protocolAtLeast(protocol, FINANCE_AI_SHARED_MAIL_MINOR);
  // Dismissed To do AI-reading hints (once per business, kept per burrow in localStorage).
  const [hintBurrow, setHintBurrow] = useState(burrow);
  const [dismissedAiHints, setDismissedAiHints] = useState<Set<string>>(() => readDismissedAiHints(burrow));
  if (hintBurrow !== burrow) {
    setHintBurrow(burrow);
    setDismissedAiHints(readDismissedAiHints(burrow));
  }
  const dismissAiHint = (scope: string) => {
    setDismissedAiHints((prev) => {
      if (prev.has(scope)) return prev;
      const next = new Set(prev);
      next.add(scope);
      writeDismissedAiHints(burrow, next);
      return next;
    });
  };
  const setupOn = protocolAtLeast(protocol, FINANCE_TODO_SETUP_MINOR);
  // Only what one VAT return needs: the box filters by the days the return dates each item on (an older box can't).
  const needs = setupOn ? search.needs : undefined;
  const ratesBeforeStartOn = protocolAtLeast(protocol, FINANCE_RATES_BEFORE_START_MINOR);
  // Where Book all stopped and which rows it passed over for needing a look, kept here across refetches.
  const [stopped, setStopped] = useState<string | null>(null);
  const [skipped, setSkipped] = useState<Record<string, string>>({});
  const [stripNotices, setStripNotices] = useState<string[]>([]);
  // The offer after a “Which business?” answer in a row, shown where that row was; cleared when scope or filter changes.
  const scopeKey = `${burrow}|${search.admin ?? ''}|${search.reason ?? ''}|${search.only ?? ''}|${needs ?? ''}`;
  const [sameScope, setSameScope] = useState(scopeKey);
  const [same, setSame] = useState<TodoSameAsk | null>(null);
  if (sameScope !== scopeKey) {
    setSameScope(scopeKey);
    if (same !== null) setSame(null);
  }
  const allowedOnly =
    search.only === 'bank'
      ? answersOn
        ? 'bank'
        : undefined
      : search.only === 'overdue' || search.only === 'deadlines'
        ? deadlinesOn
          ? search.only
          : undefined
        : undefined;
  const query = (group: TodoGroup) => ({
    params: { burrow },
    query: {
      limit: PAGE,
      group,
      ...todoFilter(search.admin),
      ...(search.reason ? { reason: search.reason } : {}),
      ...(allowedOnly ? { only: allowedOnly } : {}),
      ...(needs ? { period: needs } : {}),
    },
  });
  const sections = {
    ready: useFinancePages(f.todo, query('ready'), (p) => p.nextCursor),
    choice: useFinancePages(f.todo, query('choice'), (p) => p.nextCursor),
    look: useFinancePages(f.todo, query('look'), (p) => p.nextCursor),
  };
  const all = Object.values(sections);
  const loaded = all.every((s) => s.loaded);
  const first = all.flatMap((s) => (s.pages[0] ? [s.pages[0]] : []));
  // What the box says above the groups (from the To do setup minor); an Inbox item's filter leaves it out.
  const top = setupOn && !search.reason && !search.only;
  const setup = top ? (first.find((p) => p.setup)?.setup ?? []) : [];
  const vatLines = top ? (first.find((p) => p.vatLines)?.vatLines ?? []) : [];
  const counts = sections.ready.pages[0]?.counts ?? sections.choice.pages[0]?.counts ?? null;
  const strips = formsOn
    ? (sections.ready.pages[0]?.strips ??
      sections.choice.pages[0]?.strips ??
      sections.look.pages[0]?.strips ??
      [])
    : [];
  // Year-end checklists still open (from the year-end minor); not while an Inbox item's filter is shown.
  const yearEnd =
    protocolAtLeast(protocol, FINANCE_YEAR_END_MINOR) && !search.reason && !search.only
      ? (sections.ready.pages[0]?.yearEnd ??
        sections.choice.pages[0]?.yearEnd ??
        sections.look.pages[0]?.yearEnd ??
        [])
      : [];
  // Documents dated before a business's start date, grouped once per business with one-tap Set aside; as
  // `BeforeStartCards` shows them, so “nothing waits” follows what is on the screen.
  const beforeStart =
    ratesBeforeStartOn && !search.reason && !search.only && !needs
      ? (sections.ready.pages[0]?.beforeStart ??
        sections.choice.pages[0]?.beforeStart ??
        sections.look.pages[0]?.beforeStart ??
        [])
      : [];
  const stripAdminIds = new Set(strips.map((st) => st.administrationId));
  // A bank link that needs the owner, on a box that has the link; a question's own filter leaves it out.
  const linkOn = useBankLinkOn();
  const bankLinks =
    linkOn && !search.reason
      ? (sections.ready.pages[0]?.bankLinks ??
        sections.choice.pages[0]?.bankLinks ??
        sections.look.pages[0]?.bankLinks ??
        [])
      : [];
  // Suppliers waiting for one plain choice (from the supplier-choice minor), as `SupplierCardsSlot` shows them.
  const supplierCards =
    useSupplierCardsOn() && !search.reason && !search.only
      ? (sections.ready.pages[0]?.supplierCards ??
        sections.choice.pages[0]?.supplierCards ??
        sections.look.pages[0]?.supplierCards ??
        [])
      : [];
  // “Which business?” groups, as `BusinessGroupCards` shows them: a group's card stands for its questions.
  const businessGroups =
    useBusinessGroupsOn() &&
    !search.only &&
    (!search.reason || search.reason === 'choose_administration') &&
    !needs
      ? (first.find((p) => p.businessGroups)?.businessGroups ?? [])
      : [];
  // The receipts' cards, as `ReceiptGroupCards` shows them: a card stands for its receipts.
  const receiptGroups =
    useReceiptGroupsOn() && !search.reason && !search.only
      ? (first.find((p) => p.receiptGroups)?.receiptGroups ?? [])
      : [];
  const totalVatHeld = strips.reduce((n, st) => n + st.vatHeldCount, 0);
  // An Inbox item's group or subset filter: the box filters them (an older one gives everything, so
  // the rows are filtered here too).
  const shows = (i: FinanceTodoItem) =>
    (!search.reason || i.question?.reason === search.reason) &&
    (!search.only ||
      (search.only === 'bank' && i.bankLine !== null && i.question === null) ||
      (search.only === 'overdue' && i.kind === 'overdue_invoice') ||
      (search.only === 'deadlines' && i.kind === 'deadline'));
  const items = (group: TodoGroup) => sections[group].pages.flatMap((p) => p.items).filter(shows);

  if (all.some((s) => s.error) && !loaded)
    return (
      <div className={fin.body}>
        <EmptyCard title={t('fin.loadFailed')} />
      </div>
    );
  const empty =
    loaded &&
    !same &&
    beforeStart.length === 0 &&
    yearEnd.length === 0 &&
    bankLinks.length === 0 &&
    supplierCards.length === 0 &&
    (businessGroups.length === 0 || admins.length === 0) &&
    receiptGroups.length === 0 &&
    setup.length === 0 &&
    GROUPS.every(({ group }) => items(group).length === 0);
  // Payments that wait only for a receipt's draft to be booked: Book all books each right after it.
  const followers = bookAllFollowers([...items('ready'), ...items('look')]);

  return (
    <div className={fin.body} data-finance-todo="">
      {strips.map((strip) => (
        <BusinessStrip
          key={strip.administrationId}
          burrow={burrow}
          strip={strip}
          admin={admins.find((a) => a.id === strip.administrationId)}
          fmt={fmt}
          onNotice={setStripNotices}
        />
      ))}
      {stripNotices.length > 0 ? (
        <Notice>
          <span data-strip-notice="">{stripNotices.join(' ')}</span>
        </Notice>
      ) : null}
      {totalVatHeld > 0 ? (
        <Notice warn>
          <span data-todo-vat-held={totalVatHeld}>{fmt.tp('fin.strip.vatHeld', totalVatHeld)}</span>
        </Notice>
      ) : null}
      <BankLinkTodo burrow={burrow} links={bankLinks} fmt={fmt} />
      <SetupTodo burrow={burrow} facts={setup} admins={admins} fmt={fmt} />
      <VatReturnTodo lines={vatLines} admins={admins} search={search} onSearch={onSearch} fmt={fmt} />
      <TodoCards
        burrow={burrow}
        admins={admins}
        search={search}
        onSearch={onSearch}
        first={first}
        fmt={fmt}
      />
      <YearEndTodo rows={yearEnd} admins={admins} fmt={fmt} />
      {search.reason ? (
        <p className={fin.only} data-todo-only={search.reason}>
          <span>{t('fin.todo.only', { reason: t(`fin.q.${search.reason}`) })}</span>
          <button
            type="button"
            className={fin.linkish}
            onClick={() => onSearch({ ...search, reason: undefined })}
          >
            {t('fin.todo.everything')}
          </button>
        </p>
      ) : null}
      {search.only === 'bank' ? (
        <p className={fin.only} data-todo-only="bank">
          <span>{t('fin.todo.onlyBank')}</span>
          <button
            type="button"
            className={fin.linkish}
            onClick={() => onSearch({ ...search, only: undefined })}
          >
            {t('fin.todo.everything')}
          </button>
        </p>
      ) : null}
      {search.only === 'overdue' ? (
        <p className={fin.only} data-todo-only="overdue">
          <span>{t('fin.todo.onlyOverdue')}</span>
          <button
            type="button"
            className={fin.linkish}
            onClick={() => onSearch({ ...search, only: undefined })}
          >
            {t('fin.todo.everything')}
          </button>
        </p>
      ) : null}
      {search.only === 'deadlines' ? (
        <p className={fin.only} data-todo-only="deadlines">
          <span>{t('fin.todo.onlyDeadlines')}</span>
          <button
            type="button"
            className={fin.linkish}
            onClick={() => onSearch({ ...search, only: undefined })}
          >
            {t('fin.todo.everything')}
          </button>
        </p>
      ) : null}
      {needs ? (
        <p className={fin.only} data-todo-only="needs">
          <span>{t('fin.todo.onlyNeeds', { period: fmt.period(needs) })}</span>
          <button
            type="button"
            className={fin.linkish}
            onClick={() => onSearch({ ...search, needs: undefined })}
          >
            {t('fin.todo.everything')}
          </button>
        </p>
      ) : null}
      {stopped && items('ready').length === 0 ? (
        <p className={cx(fin.rowError, fin.secNote)} role="alert" data-book-all-stopped="">
          {stopped}
        </p>
      ) : null}
      {empty ? (
        <EmptyCard title={t('fin.ov.nothing')} />
      ) : (
        GROUPS.map(({ group, title, line }) => {
          const shown = items(group);
          if (shown.length === 0 && same?.group !== group) return null;
          const pages = sections[group];
          const total = counts?.[group] ?? shown.length;
          return (
            <TodoSection
              key={group}
              burrow={burrow}
              group={group}
              title={t(title as never)}
              line={t(line as never)}
              items={shown}
              admins={admins}
              stripAdminIds={stripAdminIds}
              stopped={group === 'ready' ? stopped : null}
              onStopped={setStopped}
              skipped={skipped}
              onSkipped={setSkipped}
              followers={group === 'ready' ? followers : undefined}
              same={same?.group === group ? same : null}
              onSame={setSame}
              aiHints={
                sharedAiOn && group === 'look' ? todoAiHintRows(shown, admins, dismissedAiHints) : undefined
              }
              onDismissAiHint={dismissAiHint}
              more={
                pages.hasMore ? (
                  <div className={cx(fin.row, fin.center)}>
                    <button
                      type="button"
                      className={fin.linkish}
                      data-todo-more={group}
                      disabled={pages.busy}
                      onClick={pages.more}
                    >
                      {/* With a filter shown, the box's count is of every item, not of those shown. */}
                      {search.reason || search.only || needs
                        ? t('fin.showMore')
                        : fmt.tp('fin.todo.showMore', Math.max(1, Math.min(PAGE, total - shown.length)))}
                    </button>
                  </div>
                ) : null
              }
              fmt={fmt}
            />
          );
        })
      )}
      {counts?.reading ? <p className={fin.quiet}>{fmt.tp('fin.ov.reading', counts.reading)}</p> : null}
    </div>
  );
}

function TodoSection({
  burrow,
  group,
  title,
  line,
  items,
  admins,
  stripAdminIds,
  stopped,
  onStopped,
  skipped,
  onSkipped,
  more,
  followers,
  same,
  onSame,
  aiHints,
  onDismissAiHint,
  fmt,
}: {
  burrow: string;
  group: TodoGroup;
  title: string;
  line: string;
  items: FinanceTodoItem[];
  admins: FinanceAdministration[];
  stripAdminIds: ReadonlySet<string>;
  /** Where Book all stopped, and why. */
  stopped: string | null;
  onStopped: (words: string | null) => void;
  /** Draft rows Book all passed over because they now need a look (`needs_look`), keyed by row key. */
  skipped: Record<string, string>;
  onSkipped: (
    next: Record<string, string> | ((prev: Record<string, string>) => Record<string, string>),
  ) => void;
  more: ReactNode;
  /** Payments Book all books right after the draft each waits for, by that draft's id. */
  followers?: ReturnType<typeof bookAllFollowers> | undefined;
  /** The offer after an answer in this section, in place of the row answered. */
  same: TodoSameAsk | null;
  onSame: (ask: TodoSameAsk | null) => void;
  /** Row key -> business id (or `'staging'`) for rows carrying the calm AI-reading-off hint. */
  aiHints?: ReadonlyMap<string, string> | undefined;
  onDismissAiHint?: ((scope: string) => void) | undefined;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const { words } = useTheAgent(burrow);
  const protocol = useSessionProtocol();
  const privateOn = protocolAtLeast(protocol, FINANCE_PRIVATE_MINOR);
  const guardsOn = protocolAtLeast(protocol, FINANCE_GUARDS_MINOR);
  const paysItemOn = protocolAtLeast(protocol, FINANCE_PAYS_ITEM_MINOR);
  const [paying, setPaying] = useState<PaysTarget | null>(null);
  // The bank line the answer menu is open for, and its row, so the offer for the party's others shows where it was.
  const [answering, setAnswering] = useState<{
    bankLine: FinanceBankLine;
    rowKey: string;
    index: number;
  } | null>(null);
  const [receipting, setReceipting] = useState<ReceiptBankLine | null>(null);
  const [typing, setTyping] = useState<string | null>(null);
  const formsOn = protocolAtLeast(protocol, FINANCE_FORMS_MINOR);
  const answersOn = protocolAtLeast(protocol, FINANCE_ANSWERS_MINOR);
  const receiptsOn = protocolAtLeast(protocol, FINANCE_RECEIPTS_MINOR);
  const deadlinesOn = protocolAtLeast(protocol, FINANCE_DEADLINES_MINOR);
  const ratesBeforeStartOn = protocolAtLeast(protocol, FINANCE_RATES_BEFORE_START_MINOR);
  // From the Finance guards minor, To do carries each draft's account code and name from the server.
  const charts = useCharts(burrow, guardsOn ? [] : items);
  const ctx: TodoContext = {
    t: (key, values) => t(key as never, values),
    tp: (key, count, values) => fmt.tp(key as never, count, values),
    dayShort: fmt.dayShort,
    money: fmt.money,
    period: fmt.period,
    rate: fmt.rate,
    rateIn: fmt.rateIn,
    admins,
    assistant: words.name,
    account: (admin, code) => charts(admin)?.find((a) => a.code === code) ?? null,
    privateOn,
    guardsOn,
    paysItemOn,
    formsOn,
    answersOn,
    receiptsOn,
    deadlinesOn,
    ratesBeforeStartOn,
    cardOn: protocolAtLeast(protocol, FINANCE_DOCUMENT_GUESSES_MINOR),
  };
  const rows = items.map((i) => todoRow(i, ctx));
  return (
    <section aria-label={title} data-todo-group={group} className={fin.group}>
      <div className={fin.sec}>
        <h2>{title}</h2>
        <span>{line}</span>
        {group === 'ready' && bookAllCount(bookIds(rows), followers) >= 2 ? (
          <BookAll
            burrow={burrow}
            rows={rows}
            followers={followers}
            guardsOn={guardsOn}
            onStopped={onStopped}
            onSkip={(key, reason) => onSkipped((prev) => ({ ...prev, [key]: reason }))}
            onResetSkipped={() => onSkipped({})}
            fmt={fmt}
          />
        ) : null}
        {stopped ? (
          <p className={cx(fin.rowError, fin.secNote)} role="alert" data-book-all-stopped="">
            {stopped}
          </p>
        ) : null}
      </div>
      <div className={cx(fin.card, fin.todoCard)}>
        {withSame(
          rows.map((r, index) =>
            r.key === same?.rowKey ? null : (
              <TodoRowView
                key={r.key}
                burrow={burrow}
                row={r}
                guardsOn={guardsOn}
                stripAdminIds={stripAdminIds}
                skippedReason={skipped[r.key]}
                onPay={setPaying}
                onAnswer={(bankLine) => setAnswering({ bankLine, rowKey: r.key, index })}
                onReceipt={setReceipting}
                onType={setTyping}
                onSame={(ask) => onSame(ask ? { ...ask, rowKey: r.key, group, index } : null)}
                aiHintScope={aiHints?.get(r.key) ?? null}
                onDismissAiHint={onDismissAiHint}
                fmt={fmt}
              />
            ),
          ),
          same && isSameWayAsk(same) ? (
            <SameWayOffer
              key={`same-way-${same.rowKey}`}
              burrow={burrow}
              ask={same}
              fmt={fmt}
              onClose={() => onSame(null)}
            />
          ) : same ? (
            <SameSupplierOffer
              key={`same-${same.rowKey}`}
              burrow={burrow}
              ask={same}
              look="row"
              fmt={fmt}
              onClose={() => onSame(null)}
            />
          ) : null,
          same?.index ?? 0,
        )}
        {more}
      </div>
      {paying ? (
        <PaysItemModal
          burrow={burrow}
          bankLine={paying.bankLine}
          relatedDossier={paying.relatedDossier}
          itemRef={paying.itemRef}
          fmt={fmt}
          onClose={() => setPaying(null)}
        />
      ) : null}
      {answering ? (
        <BankAnswerModal
          burrow={burrow}
          bankLine={answering.bankLine}
          fmt={fmt}
          onClose={() => setAnswering(null)}
          onAnswered={(reply) => {
            const ask = sameWayAsk(reply);
            if (ask) onSame({ ...ask, rowKey: answering.rowKey, group, index: answering.index });
          }}
        />
      ) : null}
      {receipting ? (
        <ReceiptModal
          burrow={burrow}
          bankLine={receipting}
          admin={admins.find((a) => a.id === receipting.administrationId)}
          fmt={fmt}
          onClose={() => setReceipting(null)}
        />
      ) : null}
      {typing ? (
        <ReceiptModal
          burrow={burrow}
          dossierId={typing}
          admins={admins}
          fmt={fmt}
          onClose={() => setTyping(null)}
        />
      ) : null}
    </section>
  );
}

/**
 * The charts of the businesses the ready drafts book for, to name the cost or revenue account of each invoice; read
 * once per business and kept as every other Finance read.
 */
function useCharts(burrow: string, items: readonly FinanceTodoItem[]) {
  const ids = [
    ...new Set(items.flatMap((i) => (i.proposal && i.dossier ? [i.proposal.administrationId] : []))),
  ];
  // At most the businesses there are; hooks need a fixed count, so a few slots are kept and the rest left empty.
  const a = useFinanceChart(burrow, ids[0]);
  const b = useFinanceChart(burrow, ids[1]);
  const c = useFinanceChart(burrow, ids[2]);
  const read = [a, b, c];
  return (admin: string) => {
    const at = ids.indexOf(admin);
    return at >= 0 && at < read.length ? read[at]?.data?.accounts : undefined;
  };
}

/** What *Pays an invoice* opens on: the line, a document that fits it, and the item it shows first. */
type PaysTarget = {
  bankLine: ReceiptBankLine;
  relatedDossier?: FinanceDossierSummary | null | undefined;
  itemRef?: string | undefined;
};

/** The drafts a group's rows book, in order. */
const bookIds = (rows: readonly TodoRow[]) =>
  rows.flatMap((r) => r.actions.flatMap((a) => (a.kind === 'book' ? [a.proposal.id] : [])));

/**
 * Book every ready draft shown, in order, each with the payments that follow it. Passes over a draft that now needs a
 * look (`needs_look`) or that an earlier booking of the run made again (`draft_outdated`), showing the reason on that
 * row, and stops at any other refusal naming which draft and why; a following payment that can't be booked is named and
 * the rest go on.
 */
function BookAll({
  burrow,
  rows,
  followers,
  guardsOn,
  onStopped,
  onSkip,
  onResetSkipped,
  fmt,
}: {
  burrow: string;
  rows: TodoRow[];
  followers?: ReturnType<typeof bookAllFollowers> | undefined;
  guardsOn: boolean;
  onStopped: (words: string | null) => void;
  onSkip: (rowKey: string, reason: string) => void;
  onResetSkipped: () => void;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const approve = useApproveProposal(burrow);
  const qc = useQueryClient();
  const words = useRefusalWords();
  const [busy, setBusy] = useState(false);
  const setStopped = onStopped;
  const books = rows.flatMap((r) => r.actions.flatMap((a) => (a.kind === 'book' ? [{ row: r, a }] : [])));
  const after = (id: string) => followers?.get(id) ?? [];
  const total = bookAllCount(bookIds(rows), followers);
  const run = async () => {
    setBusy(true);
    setStopped(null);
    onResetSkipped();
    const pressId = guardsOn ? newBookAllPressId() : null;
    const out = await runBookAll(
      books.map(({ row, a }) => ({ key: row.key, name: row.title, proposal: a.proposal })),
      after,
      {
        approve: (p) => approve.mutateAsync(pressId ? { ...p, bookAll: { pressId } } : p),
        lookWords: (error) => {
          const refusal = financeRefusal(error);
          if (refusal?.code !== 'needs_look') return null;
          const parsed = parseDraftLookReason(refusal.reason);
          return parsed
            ? lookReasonText(parsed, (key, values) => t(key as never, values), lookWordFormat(fmt))
            : t('fin.err.needs_look');
        },
        // A draft an earlier booking of this run made again (a credit note following its invoice) is skipped too.
        outdatedWords: (error) => (financeRefusal(error)?.code === 'draft_outdated' ? words(error) : null),
        words,
      },
    );
    for (const s of out.skipped) onSkip(s.key, s.reason);
    const [first, ...more] = out.failed;
    const lines = [
      ...(first
        ? [
            t('fin.todo.bookedSome', { k: out.booked, n: total, name: first.name, reason: first.reason }),
            ...more.map((f) => t('fin.todo.notBooked', { name: f.name, reason: f.reason })),
          ]
        : []),
      // A payment that needs a look after its receipt was booked stays in To do, named here with why.
      ...out.looked.map((f) => t('fin.todo.followerLooks', { name: f.name, reason: f.reason })),
    ];
    setStopped(lines.length > 0 ? lines.join(' ') : null);
    // The box leaves the home page's counts alone during Book all: they are read again once, now it is done.
    if (out.booked > 0) void qc.invalidateQueries({ queryKey: queryKeys.scope('home.overview', { burrow }) });
    setBusy(false);
  };
  return (
    <button
      type="button"
      className={cx(fin.btn, fin.small, fin.primary, fin.secAct)}
      disabled={busy || books.length === 0}
      data-book-all={total}
      onClick={() => void run()}
    >
      {t('fin.todo.bookAll', { n: total })}
    </button>
  );
}

/**
 * A link to where a row leads: a document's page (saying it came from To do, and keeping the business To do shows, so
 * its steps and way back stay in that business), or a tab.
 */
function TargetLink({
  target,
  className,
  children,
}: {
  target: TodoTarget;
  className?: string;
  children: ReactNode;
}) {
  const { admin } = useSearch({ strict: false }) as FinanceSearch;
  if ('dossierId' in target)
    return (
      <DossierLink
        id={target.dossierId}
        search={{ ...(admin ? { admin } : {}), from: 'todo' }}
        className={className}
      >
        {children}
      </DossierLink>
    );
  if ('settingsAdminId' in target)
    return (
      <Link
        to="/settings"
        search={{ tab: 'finance', admin: target.settingsAdminId } as never}
        className={className}
      >
        {children}
      </Link>
    );
  return (
    <TabLink tab={target.tab} search={target.search} className={className}>
      {children}
    </TabLink>
  );
}

/** The answers a row gives in place: a booking, a business, a copy or not, fields that look right, a bank line. */
function useTodoAnswer(burrow: string, guardsOn: boolean, onSame: (ask: SameAsk | null) => void) {
  const { client } = useWhombat();
  const sameOn = useSameSupplierOn();
  const qc = useQueryClient();
  const approve = useApproveProposal(burrow);
  const bookPair = useBookPair(burrow);
  const toast = useToast();
  const { t } = useWebI18n();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const ok = <T,>(result: { status: string; data?: T }): T => {
    if (result.status !== 'ok') throw new Error('That needs an approval first.');
    return result.data as T;
  };
  // A dossier's change goes against its version, which a To do row doesn't carry: read it first.
  const version = async (dossierId: string) =>
    ok(await client.request(f.dossiersGet, { params: { burrow, dossierId } })).dossier.version;
  const send = async (a: TodoAction) => {
    switch (a.kind) {
      case 'book':
        await approve.mutateAsync(a.proposal);
        return;
      case 'book_pair':
        await bookPair.mutateAsync({ bankLineId: a.bankLineId, proposal: a.proposal, item: a.item });
        return;
      case 'route': {
        const reply = ok(
          await client.request(f.dossiersRoute, {
            params: { burrow, dossierId: a.dossierId },
            body: { expectedVersion: await version(a.dossierId), administrationId: a.administrationId },
          }),
        );
        onSame(sameSupplierAsk(reply, a.dossierId, sameOn));
        return;
      }
      case 'duplicate':
      case 'not_duplicate':
      case 'private':
      case 'not_invoice':
      case 'ready':
      case 'propose_dossier': {
        const expectedVersion = await version(a.dossierId);
        const body =
          a.kind === 'duplicate'
            ? { action: 'duplicate' as const, expectedVersion, of: a.of }
            : { action: a.kind === 'propose_dossier' ? ('ready' as const) : a.kind, expectedVersion };
        const reply = ok(
          await client.request(f.dossiersAct, { params: { burrow, dossierId: a.dossierId }, body }),
        );
        if (a.kind === 'private') onSame(sameSupplierAsk(reply, a.dossierId, sameOn));
        return;
      }
      case 'use_supplier': {
        // Saved as the owner's own name for its supplier, through the field save, which plans it again.
        const { dossier } = ok(
          await client.request(f.dossiersGet, { params: { burrow, dossierId: a.dossierId } }),
        );
        const fields = { ...dossier.fields, supplier: { ...dossier.fields.supplier, name: a.name } };
        ok(
          await client.request(f.dossiersUpdateFields, {
            params: { burrow, dossierId: a.dossierId },
            body: { expectedVersion: dossier.version, fields },
          }),
        );
        return;
      }
      case 'use_rate': {
        const expectedVersion = await version(a.dossierId);
        ok(
          await client.request(f.dossiersAct, {
            params: { burrow, dossierId: a.dossierId },
            body: { action: 'ready', expectedVersion, fxRate: a.suggestedRate.rate },
          }),
        );
        return;
      }
      case 'propose':
        ok(
          await client.request(f.bankAct, {
            params: { burrow, bankLineId: a.bankLineId },
            body: { action: 'propose', ...(guardsOn ? { expectedDraft: null } : {}) },
          }),
        );
        return;
      case 'own_transfer':
      case 'suspense_answer':
      case 'sure_answer': {
        const body =
          a.kind === 'sure_answer'
            ? sureAnswerBody(a.sure)
            : a.kind === 'own_transfer'
              ? { answer: 'own_transfer' as const, expectedDraft: a.expectedDraft }
              : { answer: a.answer, expectedDraft: a.expectedDraft };
        const reply = ok(
          await client.request(f.bankAnswer, { params: { burrow, bankLineId: a.bankLineId }, body }),
        );
        // The party's other payments that may take the same answer are offered where this row was.
        onSame(sameWayAsk(reply));
        return;
      }
      case 'reject':
        ok(
          await client.request(f.proposalsReject, {
            params: { burrow, proposalId: a.proposal.id },
            body: { expectedVersion: a.proposal.version },
          }),
        );
        return;
      case 'ignore':
        ok(
          await client.request(f.bankAct, {
            params: { burrow, bankLineId: a.bankLineId },
            body: { action: 'ignore' },
          }),
        );
        return;
      case 'item_answer':
        ok(await client.request(f.itemAnswer, { params: { burrow }, body: itemAnswerBody(a) }));
        return;
      case 'deadline_done':
        ok(
          await client.request(f.deadlinesSet, {
            params: { burrow, administrationId: a.administrationId },
            body: { kind: a.deadlineKind, period: a.period, done: true },
          }),
        );
        return;
      case 'purchase_pair': {
        const out = ok(
          await client.request(f.purchasePair, { params: { burrow }, body: purchasePairBody(a) }),
        );
        // Same purchase found nothing open on the document for this payment: it waits for the owner in To do. With the
        // document not booked yet, its payment is drafted once it is.
        if (out.paymentWaits) toast.show(t('fin.pair.waits'));
        else if (out.paymentWhenBooked) toast.show(t('fin.pair.whenBooked'));
        return;
      }
      case 'pays_item':
      case 'add_receipt':
      case 'type_receipt':
      case 'quick_answer':
      case 'settings':
      case 'open':
        return;
    }
  };
  return {
    pending,
    error,
    answer: async (a: TodoAction) => {
      setPending(true);
      setError(null);
      try {
        await send(a);
      } catch (e) {
        setError(e);
      } finally {
        setPending(false);
        invalidateFinance(qc);
      }
    },
  };
}

function TodoRowView({
  burrow,
  row,
  guardsOn,
  stripAdminIds,
  skippedReason,
  onPay,
  onAnswer,
  onReceipt,
  onType,
  onSame,
  aiHintScope,
  onDismissAiHint,
  fmt,
}: {
  burrow: string;
  row: TodoRow;
  guardsOn: boolean;
  stripAdminIds: ReadonlySet<string>;
  skippedReason?: string | undefined;
  onPay: (target: PaysTarget) => void;
  onAnswer: (bankLine: FinanceBankLine) => void;
  onReceipt: (bankLine: ReceiptBankLine) => void;
  onType: (dossierId: string) => void;
  /** After a “Which business?” answer: the offer for the supplier's other invoices, or null. */
  onSame: (ask: SameAsk | null) => void;
  aiHintScope?: string | null | undefined;
  onDismissAiHint?: ((scope: string) => void) | undefined;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const { answer, pending, error } = useTodoAnswer(burrow, guardsOn, onSame);
  const words = useRefusalWords();
  const routes = row.actions.filter((a) => a.kind === 'route');
  const label = (a: TodoAction): string => {
    switch (a.kind) {
      case 'pays_item':
        return t('fin.pays.action');
      case 'add_receipt':
        return t('fin.rc.add');
      case 'type_receipt':
        return t('fin.rc.type');
      case 'item_answer':
        return t(itemAnswerLabel(a) as never);
      case 'quick_answer':
        return t('fin.ans.action');
      case 'sure_answer':
        return sureAnswerLabel(a.sure, {
          t: (key, values) => t(key as never, values),
          period: fmt.period,
          monthShort: fmt.monthShort,
        });
      case 'suspense_answer':
        if (a.businessName) {
          return t(
            a.answer === 'for_accountant' ? 'fin.ans.for_accountant.inBiz' : 'fin.ans.decide_later.inBiz',
            { business: a.businessName },
          );
        }
        return t(a.answer === 'for_accountant' ? 'fin.ans.for_accountant' : 'fin.ans.decide_later');
      case 'purchase_pair':
        return t(a.answer === 'same' ? 'fin.pair.same' : 'fin.pair.different');
      case 'book':
        return t('fin.todo.book');
      case 'book_pair':
        return t(a.proposal ? 'fin.todo.bookPair' : 'fin.todo.bookPayment');
      case 'reject':
        return t('fin.todo.reject');
      case 'route':
        return a.label;
      case 'private':
        return t('fin.todo.private');
      case 'not_invoice':
        return t('fin.dos.notInvoice');
      case 'duplicate':
        return t('fin.todo.dupYes');
      case 'not_duplicate':
        return t('fin.todo.dupNo');
      case 'ready':
        return t('fin.todo.looksRight');
      case 'propose_dossier':
        return t('fin.dos.propose');
      case 'use_supplier':
        return t('fin.who.yes', { name: a.name });
      case 'use_rate':
        return a.suggestedRate.source === 'bank_line'
          ? t('fin.dos.fx.useBankSuggestion', {
              currency: a.suggestedRate.currency,
              rate: fmt.rateIn(a.suggestedRate.rate, a.baseCurrency),
            })
          : t('fin.dos.fx.useEcbSuggestion', {
              date: fmt.dayShort(a.suggestedRate.date),
              currency: a.suggestedRate.currency,
              rate: fmt.rateIn(a.suggestedRate.rate, a.baseCurrency),
            });
      case 'settings':
        return t('fin.todo.noDraft.goSettings');
      case 'propose':
        return t('fin.todo.makeBooking');
      case 'own_transfer':
        return t('fin.todo.ownTransfer');
      case 'ignore':
        return t('fin.todo.notToBook');
      case 'deadline_done':
        return t('fin.todo.deadlineDone');
      case 'open':
        return t('fin.open');
    }
  };
  const button = (a: TodoAction, i: number) =>
    a.kind === 'open' ? (
      <TargetLink key={`open-${i}`} target={a.target} className={cx(fin.btn, fin.small)}>
        {label(a)}
      </TargetLink>
    ) : a.kind === 'settings' ? (
      <TargetLink
        key={`settings-${i}`}
        target={{ settingsAdminId: a.administrationId }}
        className={cx(fin.btn, fin.small)}
      >
        {label(a)}
      </TargetLink>
    ) : (
      <button
        key={`${a.kind}-${i}`}
        type="button"
        className={cx(
          fin.btn,
          fin.small,
          a.kind === 'route' && a.suggested && fin.suggested,
          // A payment with its one invoice is the likely answer: it stands out as a suggested business does.
          a.kind === 'book_pair' && fin.suggested,
          // So does the answer a payment's own words make sure of.
          a.kind === 'sure_answer' && fin.suggested,
          // A foreign receipt's suggested rate is the one-tap answer and wraps cleanly inside the action column.
          a.kind === 'use_rate' && fin.suggested,
          a.kind === 'use_rate' && fin.todoBtnWrap,
          // Who it is from, as the box suggests it, is the one-tap answer too.
          a.kind === 'use_supplier' && fin.suggested,
          // Private and Not an invoice are the quiet answers beside the businesses, as Not an invoice is beside Approve.
          (a.kind === 'private' || a.kind === 'not_invoice') && pg.ghost,
        )}
        disabled={pending}
        data-todo-action={a.kind}
        {...(a.kind === 'use_rate' ? { 'data-use-rate': a.suggestedRate.source } : {})}
        {...(a.kind === 'item_answer' ? { 'data-answer': a.answer } : {})}
        {...(a.kind === 'route'
          ? { 'data-business': a.administrationId, ...(a.suggested ? { 'data-suggested': '' } : {}) }
          : {})}
        onClick={() => {
          if (a.kind === 'pays_item') {
            onPay({
              bankLine: a.bankLine,
              relatedDossier: a.relatedDossier,
              ...(a.itemRef ? { itemRef: a.itemRef } : {}),
            });
          } else if (a.kind === 'add_receipt') {
            onReceipt(a.bankLine);
          } else if (a.kind === 'type_receipt') {
            onType(a.dossierId);
          } else if (a.kind === 'quick_answer') {
            onAnswer(a.bankLine);
          } else {
            void answer(a);
          }
        }}
      >
        {label(a)}
      </button>
    );
  const many = routes.length > BUTTONS_MAX;
  const skippedLine = !error && skippedReason && skippedReason !== row.line ? skippedReason : null;
  return (
    <div
      className={cx(fin.todoRow, error || skippedLine || aiHintScope ? fin.todoRowWrap : undefined)}
      data-todo-row={row.key}
      data-payments-here={row.paymentsHere}
    >
      <span className={fin.kindChip}>{t(`fin.todo.chip.${row.chip}`)}</span>
      <div className={fin.todoMain}>
        {row.target ? (
          <TargetLink target={row.target} className={fin.todoTitle}>
            {row.title}
          </TargetLink>
        ) : (
          <b className={fin.todoTitle}>{row.title}</b>
        )}
        {row.line ? (
          <small className={fin.todoLine}>
            {row.line}
            {row.vatUnconfirmedAdminId ? (
              <>
                {' '}
                {stripAdminIds.has(row.vatUnconfirmedAdminId) ? (
                  <a href={`#fin-strip-${row.vatUnconfirmedAdminId}`} className={fin.linkish}>
                    {t('fin.strip.goStrip')}
                  </a>
                ) : (
                  <Link
                    to="/settings"
                    search={{ tab: 'finance', admin: row.vatUnconfirmedAdminId } as never}
                    className={fin.linkish}
                  >
                    {t('fin.strip.goSettings')}
                  </Link>
                )}
              </>
            ) : null}
          </small>
        ) : null}
      </div>
      {row.amount ? (
        <span className={fin.todoAmt}>{fmt.money(row.amount.cents, row.amount.currency)}</span>
      ) : null}
      <div className={fin.todoActs}>
        {many ? (
          <>
            <ChooseMenu
              routes={routes}
              pending={pending}
              label={t('fin.todo.chooseMenu')}
              onChoose={(a) => void answer(a)}
            />
            {row.actions.filter((a) => a.kind !== 'route').map(button)}
          </>
        ) : (
          row.actions.map(button)
        )}
      </div>
      {error ? (
        <p className={fin.rowError} role="alert" data-todo-error="">
          {words(error)}
        </p>
      ) : skippedLine ? (
        <p className={fin.rowError} role="status" data-todo-skipped="">
          {skippedLine}
        </p>
      ) : null}
      {aiHintScope ? (
        <div className={fin.todoHint} data-todo-ai-hint={aiHintScope}>
          <span>
            {t('fin.ai.todoHintLead')}{' '}
            <Link to="/settings" search={{ tab: 'finance' } as never} className={fin.linkish}>
              {t('fin.ai.todoHintLink')}
            </Link>
          </span>
          <button
            type="button"
            className={cx(fin.linkish, fin.todoHintDismiss)}
            data-todo-ai-hint-dismiss={aiHintScope}
            onClick={() => onDismissAiHint?.(aiHintScope)}
          >
            {t('fin.ai.todoHintDismiss')}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** More businesses than buttons fit: one Choose… with each business, the suggested one first. */
function ChooseMenu({
  routes,
  pending,
  label,
  onChoose,
}: {
  routes: TodoAction[];
  pending: boolean;
  label: string;
  onChoose: (a: TodoAction) => void;
}) {
  const [open, setOpen] = useState(false);
  const sorted = [...routes].sort(
    (a, b) => Number(b.kind === 'route' && b.suggested) - Number(a.kind === 'route' && a.suggested),
  );
  return (
    <span className={fin.menuWrap}>
      <button
        type="button"
        className={cx(fin.btn, fin.small)}
        aria-expanded={open}
        aria-haspopup="menu"
        disabled={pending}
        onClick={() => setOpen((o) => !o)}
      >
        {label}
      </button>
      {open ? (
        <span className={fin.menu} role="menu">
          {sorted.map((a) =>
            a.kind === 'route' ? (
              <button
                key={a.administrationId}
                type="button"
                role="menuitem"
                data-business={a.administrationId}
                onClick={() => {
                  setOpen(false);
                  onChoose(a);
                }}
              >
                {a.label}
              </button>
            ) : null,
          )}
        </span>
      ) : null}
    </span>
  );
}
