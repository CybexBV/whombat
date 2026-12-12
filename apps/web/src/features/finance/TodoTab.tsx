/**
 * Finance → To do (`/finance/todo?admin=<id|staging>&reason=<reason>&needs=<period>`; Whombat finance.md,
 * docs/design-handoff/finance): everything that waits for the owner in one calm list. In this order:
 *
 * 1. what can't wait, open: a bank link that needs the owner, and a VAT return due within two weeks or overdue;
 * 2. one line of what comes up (“3 things to set up · Q4 return due 31 Jan, 9 things before it”), each part opening
 *    its rows: what is missing from the books (`SetupTodo`) and each business's next VAT return with its filter;
 * 3. *Ready to book*, with *Book all*;
 * 4. the grouped work, each a folded section with a heading and a count (`TODO_CARDS`): suppliers, “Which business?”,
 *    then the documents from before the books; opened, it shows its first five cards and “Show all {n}”, and the
 *    sections the owner opened stay open on this browser;
 * 5. the year end, then *Questions for you* and *Needs a look*, oldest first.
 *
 * Each row has one main button and ⋯ with the rest (`rowButtons`, `todoAnswers.tsx`). Each list section comes a page
 * at a time from the box (`finance.todo` with its group) with Show more, and hides when empty. An Inbox item's reason
 * in the address shows only that reason's questions. After an answer the row leaves as the list is read again; a
 * refusal says why in the row. *One at a time* opens the walk (`TodoReview.tsx`).
 */
import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { financeRefusal, newBookAllPressId } from '@whombat/client/finance';
import { paymentGroupsShown } from '@whombat/client/finance/payments';
import { useApproveProposal, useFinancePages } from '@whombat/client/finance/react';
import { FOLD_FIRST, foldShown, localDay, vatUrgent } from '@whombat/client/finance/review';
import { queryKeys } from '@whombat/client/query';
import { useSessionProtocol } from '@whombat/client/react';
import type {
  FinanceAdministration,
  FinanceSetupFact,
  FinanceTodoItem,
  FinanceTodoList,
  FinanceTodoVatLine,
  TodoGroup,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import {
  FINANCE_AI_SHARED_MAIL_MINOR,
  FINANCE_ANSWERS_MINOR,
  FINANCE_DEADLINES_MINOR,
  FINANCE_FOCUSED_REVIEW_MINOR,
  FINANCE_FORMS_MINOR,
  FINANCE_GUARDS_MINOR,
  FINANCE_RATES_BEFORE_START_MINOR,
  FINANCE_TODO_SETUP_MINOR,
  FINANCE_YEAR_END_MINOR,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { ChevronRight } from 'lucide-react';
import { type ComponentType, type ReactNode, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { AskAssistantTodo } from './AskAssistantTodo';
import { readDismissedAiHints, todoAiHintRows, writeDismissedAiHints } from './aiReadingModel';
import { BankLinkTodo, useBankLinkOn } from './BankLink';
import { BeforeStartGroup } from './BeforeStartTodo';
import { BusinessGroups, useBusinessGroupsOn } from './BusinessGroups';
import { BusinessStrip } from './BusinessStrip';
import { runBookAll } from './bookAll';
import { type FinanceFormat, useFinanceFormat } from './format';
import { InvoiceGroups, useInvoiceGroupsOn } from './InvoiceGroups';
import { lookReasonText, lookWordFormat, parseDraftLookReason } from './lookWords';
import { PaymentGroupList, PaymentQuietLines, usePaymentRulesOn } from './PaymentGroups';
import { ReviewResult } from './PeriodReadiness';
import { EmptyCard, fin, Notice, useRefusalWords } from './parts';
import { ReceiptGroups, useReceiptGroupsOn } from './ReceiptGroups';
import { ReviewLink } from './ReviewLink';
import { bookAllCount, bookAllFollowers } from './receiptModel';
import { SameSupplierOffer, withSame } from './SameSupplierOffer';
import { isSameWayAsk, SameWayOffer, sameWayAsk } from './SameWayOffer';
import { SupplierCard, SupplierSuggestions, useSupplierCardsOn, useSupplierGuessesOn } from './SupplierCards';
import { type FinanceSearch, STAGING } from './search';
import calm from './TodoCalm.module.css';
import { SetupTodo, VatReturnTodo } from './TodoTop';
import {
  formOpeners,
  NO_FORM,
  runAction,
  type SameAsk,
  TargetLink,
  TodoButtons,
  type TodoFormState,
  TodoForms,
  useTodoAnswer,
  useTodoContext,
} from './todoAnswers';
import { rowButtons, type TodoRow, todoRow } from './todoModel';
import { YearEndTodo } from './YearEndTodo';

const f = api.finance;

/** Items a page holds; Show more reads the next page of that section. */
const PAGE = 50;

/** The offer after an answer in a row: in that row's section, where the row was. */
type TodoSameAsk = SameAsk & {
  rowKey: string;
  group: TodoGroup;
  index: number;
};

const GROUPS: readonly { group: TodoGroup; title: string; line: string }[] = [
  { group: 'ready', title: 'fin.todo.ready', line: 'fin.todo.readyLine' },
  { group: 'choice', title: 'fin.todo.choice', line: 'fin.todo.choiceLine' },
  { group: 'look', title: 'fin.todo.look', line: 'fin.todo.lookLine' },
];

/** Which folded sections and parts of the line of what comes up the owner opened, kept per browser. */
export interface TodoFolds {
  isOpen: (name: string) => boolean;
  toggle: (name: string) => void;
}

const FOLDS_KEY = 'whombat:finance-todo-open:';

function readFolds(burrow: string): ReadonlySet<string> {
  try {
    const raw = window.localStorage.getItem(`${FOLDS_KEY}${burrow}`);
    const list: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function writeFolds(burrow: string, open: ReadonlySet<string>) {
  try {
    window.localStorage.setItem(`${FOLDS_KEY}${burrow}`, JSON.stringify([...open]));
  } catch {
    // Private windows and blocked storage: the sections still open, only not after a reload.
  }
}

/** The sections the owner opened on this browser: each starts folded until opened once. */
export function useTodoFolds(burrow: string): TodoFolds {
  const [state, setState] = useState(() => ({ burrow, open: readFolds(burrow) }));
  const open = state.burrow === burrow ? state.open : readFolds(burrow);
  if (state.burrow !== burrow) setState({ burrow, open });
  return {
    isOpen: (name) => open.has(name),
    toggle: (name) => {
      const next = new Set(open);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      writeFolds(burrow, next);
      setState({ burrow, open: next });
    },
  };
}

/** What a section of To do's grouped work reads: the place it is in and the first page of each list the box gave. */
export interface TodoCardProps {
  burrow: string;
  admins: readonly FinanceAdministration[];
  search: FinanceSearch;
  onSearch: (next: FinanceSearch) => void;
  /** The first page of each section, for what the box says about the whole of To do. */
  first: readonly FinanceTodoList[];
  fmt: FinanceFormat;
  folds: TodoFolds;
}

/**
 * The grouped work other parts of Finance put in To do, after *Ready to book*, each in its own folded section
 * (`TodoFold`), in this order: the suppliers' cards, the “Which business?” groups, a party's waiting payments as one
 * group (`PaymentGroupCards`), the receipts asking how they were paid, a supplier's invoices asking the same, and last
 * the documents from before each business's books. Each decides whether it shows beside a filter and renders nothing when it has nothing to say.
 */
export const TODO_CARDS: readonly { name: string; Card: ComponentType<TodoCardProps> }[] = [
  { name: 'SupplierCards', Card: SupplierCardsSlot },
  { name: 'BusinessGroupCards', Card: BusinessGroupCards },
  { name: 'PaymentGroupCards', Card: PaymentGroupCards },
  { name: 'ReceiptGroupCards', Card: ReceiptGroupCards },
  { name: 'InvoiceGroupCards', Card: InvoiceGroupCards },
  { name: 'BeforeStartCards', Card: BeforeStartCards },
];

/**
 * A section of grouped work folded to its heading and count; opened, its first five cards and “Show all {n}”. The
 * heading is the button that opens it.
 */
export function TodoFold<T>({
  name,
  title,
  count,
  items,
  folds,
  fmt,
  render,
  lead,
}: {
  name: string;
  title: string;
  /** What the section holds, in words (“47 suppliers · 161 invoices”). */
  count: string;
  items: readonly T[];
  folds: TodoFolds;
  fmt: FinanceFormat;
  render: (shown: readonly T[]) => ReactNode;
  /** A line at the top of the opened section, for the section's own answers. */
  lead?: ReactNode;
}) {
  const { t, tp } = fmt;
  const open = folds.isOpen(name);
  const [all, setAll] = useState(false);
  const { shown, hidden } = foldShown(items, all);
  return (
    <section
      aria-label={title}
      data-todo-group={name}
      data-todo-fold={open ? 'open' : 'closed'}
      className={cx(fin.group, open && calm.foldOpen)}
    >
      <h2 className={calm.foldHead}>
        <button
          type="button"
          className={calm.foldToggle}
          aria-expanded={open}
          data-todo-fold-toggle={name}
          onClick={() => folds.toggle(name)}
        >
          <span className={calm.foldTitle}>{title}</span>
          <span className={calm.foldCount}>{count}</span>
          <span className={calm.foldWord}>
            {open ? t('fin.calm.hide') : t('fin.calm.show')}
            <Icon icon={ChevronRight} size={16} />
          </span>
        </button>
      </h2>
      {open ? (
        <div className={calm.foldBody}>
          {lead}
          {render(shown)}
          {hidden > 0 || (all && items.length > FOLD_FIRST) ? (
            <div className={calm.foldMore}>
              <button
                type="button"
                className={fin.linkish}
                data-todo-fold-all={name}
                onClick={() => setAll((a) => !a)}
              >
                {hidden > 0 ? tp('fin.calm.showAll', items.length) : t('fin.calm.fewer')}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/**
 * Documents dated before a business's books, once per business (from the rates minor); not beside a filter, nor beside
 * the one to a VAT period: they book in none of the books' returns.
 */
function BeforeStartCards({ burrow, admins, search, first, fmt, folds }: TodoCardProps) {
  const on = protocolAtLeast(useSessionProtocol(), FINANCE_RATES_BEFORE_START_MINOR);
  if (!on || search.reason || search.only || search.needs) return null;
  const groups = first.find((p) => p.beforeStart)?.beforeStart ?? [];
  if (groups.length === 0) return null;
  const documents = groups.reduce((n, g) => n + g.count, 0);
  return (
    <TodoFold
      name="before_start"
      title={fmt.t('fin.todo.beforeStart.title')}
      count={fmt.tp('fin.calm.documents', documents)}
      items={groups}
      folds={folds}
      fmt={fmt}
      render={(shown) => (
        <div className={cx(fin.card, fin.todoCard)}>
          {shown.map((group) => (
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
      )}
    />
  );
}

/**
 * Suppliers waiting for one plain choice (from the supplier-choice minor); not beside an Inbox item's filter. Beside the
 * filter to a VAT period the box sends only the cards with an invoice that books in it.
 */
function SupplierCardsSlot({ burrow, admins, search, first, fmt, folds }: TodoCardProps) {
  const on = useSupplierCardsOn();
  const guessesOn = useSupplierGuessesOn();
  if (!on || search.reason || search.only) return null;
  const cards = first.find((p) => p.supplierCards)?.supplierCards ?? [];
  if (cards.length === 0) return null;
  const invoices = cards.reduce((n, c) => n + c.documents, 0);
  const businessOf = (card: (typeof cards)[number]) =>
    !search.admin ? (admins.find((a) => a.id === card.administrationId)?.name ?? null) : null;
  const filerOf = (card: (typeof cards)[number]) =>
    admins.find((a) => a.id === card.administrationId)?.officialFiler;
  return (
    <TodoFold
      name="suppliers"
      title={fmt.t('fin.sup.title')}
      count={`${fmt.tp('fin.calm.suppliers', cards.length)} · ${fmt.tp('fin.calm.invoices', invoices)}`}
      items={cards}
      folds={folds}
      fmt={fmt}
      lead={
        <SupplierSuggestions
          burrow={burrow}
          cards={cards}
          businessOf={businessOf}
          filerOf={filerOf}
          fmt={fmt}
        />
      }
      render={(shown) =>
        shown.map((card) => (
          <SupplierCard
            key={`${card.administrationId}|${card.counterpartyId}`}
            burrow={burrow}
            card={card}
            business={businessOf(card)}
            filer={filerOf(card)}
            folds={guessesOn}
            fmt={fmt}
          />
        ))
      }
    />
  );
}

/**
 * “Which business?” in groups: only beside everything, or beside that question's own filter; not beside the filter to a
 * VAT period, as a group gathers documents of every period.
 */
function BusinessGroupCards({ burrow, admins, search, first, fmt, folds }: TodoCardProps) {
  const groupsOn = useBusinessGroupsOn();
  const needsOn = protocolAtLeast(useSessionProtocol(), FINANCE_TODO_SETUP_MINOR);
  if (search.only || (search.reason && search.reason !== 'choose_administration')) return null;
  if (needsOn && search.needs) return null;
  const groups = first.find((p) => p.businessGroups)?.businessGroups ?? [];
  if (!groupsOn || groups.length === 0 || admins.length === 0) return null;
  const invoices = groups.reduce((n, g) => n + g.waiting, 0);
  return (
    <TodoFold
      name="business_groups"
      title={fmt.t('fin.calm.groups.title')}
      count={`${fmt.tp('fin.calm.groups', groups.length)} · ${fmt.tp('fin.calm.invoices', invoices)}`}
      items={groups}
      folds={folds}
      fmt={fmt}
      render={(shown) => <BusinessGroups burrow={burrow} groups={shown} admins={admins} fmt={fmt} />}
    />
  );
}

/**
 * A party's waiting payments as one group each (from the payment-rules minor), folded like the other groups, then the
 * quiet lines of what the owner's rules booked and the payments waiting for their invoice. Only beside everything or
 * one business: beside a filter each payment keeps its own row.
 */
function PaymentGroupCards({ burrow, admins, search, first, fmt, folds }: TodoCardProps) {
  const groups = paymentGroupsShown(first, search, usePaymentRulesOn());
  const payments = groups.reduce((n, g) => n + g.waiting, 0);
  return (
    <>
      {groups.length > 0 ? (
        <TodoFold
          name="payment_groups"
          title={fmt.t('fin.calm.payments.title')}
          count={`${fmt.tp('fin.calm.groups', groups.length)} · ${fmt.tp('fin.calm.payments', payments)}`}
          items={groups}
          folds={folds}
          fmt={fmt}
          render={(shown) => (
            <PaymentGroupList
              burrow={burrow}
              admins={admins}
              groups={shown}
              showBusiness={admins.length > 1 && !search.admin}
              fmt={fmt}
            />
          )}
        />
      ) : null}
      <PaymentQuietLines burrow={burrow} search={search} first={first} fmt={fmt} />
    </>
  );
}

/**
 * The receipts that ask how they were paid, one card per business (from the guesses minor); not beside an Inbox item's
 * filter, where the box shows their rows instead.
 */
function ReceiptGroupCards({ burrow, admins, search, first, fmt, folds }: TodoCardProps) {
  const on = useReceiptGroupsOn();
  if (!on || search.reason || search.only) return null;
  const groups = first.find((p) => p.receiptGroups)?.receiptGroups ?? [];
  if (groups.length === 0) return null;
  const receipts = groups.reduce((n, g) => n + g.count, 0);
  return (
    <TodoFold
      name="receipt_groups"
      title={fmt.t('fin.calm.receipts.title')}
      count={fmt.tp('fin.calm.receipts', receipts)}
      items={groups}
      folds={folds}
      fmt={fmt}
      render={(shown) => (
        <ReceiptGroups
          burrow={burrow}
          groups={shown}
          admins={admins}
          showBusiness={!search.admin}
          fmt={fmt}
        />
      )}
    />
  );
}

/**
 * A supplier's invoices that ask how they were paid, one card per supplier and business (from the invoice-groups
 * minor); not beside an Inbox item's filter, where the box shows their rows instead.
 */
function InvoiceGroupCards({ burrow, admins, search, first, fmt, folds }: TodoCardProps) {
  const on = useInvoiceGroupsOn();
  if (!on || search.reason || search.only) return null;
  const groups = first.find((p) => p.invoiceGroups)?.invoiceGroups ?? [];
  if (groups.length === 0) return null;
  const invoices = groups.reduce((n, g) => n + g.count, 0);
  return (
    <TodoFold
      name="invoice_groups"
      title={fmt.t('fin.calm.invoiceGroups.title')}
      count={`${fmt.tp('fin.calm.suppliers', groups.length)} · ${fmt.tp('fin.calm.invoices', invoices)}`}
      items={groups}
      folds={folds}
      fmt={fmt}
      render={(shown) => <InvoiceGroups burrow={burrow} groups={shown} admins={admins} fmt={fmt} />}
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

/**
 * One line of what comes up: what is missing from the books and each business's next VAT return, each part a button
 * that opens its rows under the line. The filter to one return's period stays in the return's row.
 */
function UpNext({
  burrow,
  setup,
  vatLines,
  admins,
  search,
  onSearch,
  folds,
  fmt,
}: {
  burrow: string;
  setup: readonly FinanceSetupFact[];
  vatLines: readonly FinanceTodoVatLine[];
  admins: readonly FinanceAdministration[];
  search: FinanceSearch;
  onSearch: (next: FinanceSearch) => void;
  folds: TodoFolds;
  fmt: FinanceFormat;
}) {
  const { t, tp } = fmt;
  if (setup.length === 0 && vatLines.length === 0) return null;
  const named = !search.admin && admins.length > 1;
  const setupOpen = folds.isOpen('setup');
  // A return whose filter is on stays open, so its *Show everything* is in sight.
  const vatOpen = folds.isOpen('vat_return') || Boolean(search.needs);
  const vatWords = (line: FinanceTodoVatLine) => {
    const things = line.documents + line.bankLines + line.others;
    const values = {
      business: admins.find((a) => a.id === line.administrationId)?.name ?? '',
      period: fmt.period(line.period),
      day: line.due ? fmt.dayShort(line.due) : '',
    };
    return `${t(named ? 'fin.calm.vatDueOf' : 'fin.calm.vatDue', values)}, ${
      things > 0 ? tp('fin.calm.vatBefore', things) : t('fin.calm.vatClear')
    }`;
  };
  const part = (name: 'setup' | 'vat_return', open: boolean, words: ReactNode) => (
    <button
      type="button"
      className={calm.upNextPart}
      aria-expanded={open}
      data-todo-up-next={name}
      onClick={() => folds.toggle(name)}
    >
      <span>{words}</span>
      <Icon icon={ChevronRight} size={14} />
    </button>
  );
  return (
    <section aria-label={t('fin.calm.upNext')} className={cx(fin.card)} data-todo-group="up_next">
      <div className={calm.upNext}>
        {setup.length > 0 ? part('setup', setupOpen, tp('fin.calm.setup', setup.length)) : null}
        {vatLines.length > 0
          ? part(
              'vat_return',
              vatOpen,
              vatLines.map((line, i) => (
                <span key={line.administrationId}>
                  {i > 0 ? ' · ' : ''}
                  {vatWords(line)}
                </span>
              )),
            )
          : null}
      </div>
      {setupOpen && setup.length > 0 ? (
        <div className={calm.upNextRows}>
          <SetupTodo burrow={burrow} facts={setup} admins={admins} fmt={fmt} />
        </div>
      ) : null}
      {vatOpen && vatLines.length > 0 ? (
        <div className={calm.upNextRows}>
          <VatReturnTodo lines={vatLines} admins={admins} search={search} onSearch={onSearch} fmt={fmt} />
        </div>
      ) : null}
    </section>
  );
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
  const folds = useTodoFolds(burrow);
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
  const focused = !!needs && protocolAtLeast(protocol, FINANCE_FOCUSED_REVIEW_MINOR);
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
      ...(focused ? { individual: true } : {}),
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
  // A return due within two weeks, or overdue, can't wait: it stays open on top. The others are in the line below.
  const today = localDay();
  const urgentVat = vatLines.filter((l) => vatUrgent(l.due, today));
  const laterVat = vatLines.filter((l) => !vatUrgent(l.due, today));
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
  // A supplier's invoices' cards, as `InvoiceGroupCards` shows them: a card stands for its invoices.
  const invoiceGroups =
    useInvoiceGroupsOn() && !search.reason && !search.only
      ? (first.find((p) => p.invoiceGroups)?.invoiceGroups ?? [])
      : [];
  // A party's waiting payments as one group, as `PaymentGroupCards` shows them: a group's card stands for its payments.
  const paymentGroups = paymentGroupsShown(first, { ...search, needs }, usePaymentRulesOn());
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
    invoiceGroups.length === 0 &&
    paymentGroups.length === 0 &&
    setup.length === 0 &&
    GROUPS.every(({ group }) => items(group).length === 0);
  // Payments that wait only for a receipt's draft to be booked: Book all books each right after it.
  const followers = bookAllFollowers([...items('ready'), ...items('look')]);
  const periodAdmin = focused ? admins.find((a) => a.id === search.admin) : undefined;
  const filtered = Boolean(search.reason || search.only || needs);
  const section = (group: TodoGroup) => {
    const spec = GROUPS.find((g) => g.group === group);
    const shown = items(group);
    if (!spec || (shown.length === 0 && same?.group !== group)) return null;
    const pages = sections[group];
    const total = counts?.[group] ?? shown.length;
    return (
      <TodoSection
        key={group}
        burrow={burrow}
        group={group}
        title={t(spec.title as never)}
        line={t(spec.line as never)}
        items={shown}
        admins={admins}
        stripAdminIds={stripAdminIds}
        stopped={group === 'ready' ? stopped : null}
        onStopped={setStopped}
        skipped={skipped}
        onSkipped={setSkipped}
        followers={group === 'ready' ? followers : undefined}
        same={same?.group === group ? same : null}
        onSame={focused ? () => {} : setSame}
        aiHints={sharedAiOn && group === 'look' ? todoAiHintRows(shown, admins, dismissedAiHints) : undefined}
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
                {filtered
                  ? t('fin.showMore')
                  : fmt.tp('fin.todo.showMore', Math.max(1, Math.min(PAGE, total - shown.length)))}
              </button>
            </div>
          ) : null
        }
        fmt={fmt}
      />
    );
  };

  return (
    <div className={fin.body} data-finance-todo="">
      <AskAssistantTodo
        burrow={burrow}
        show={loaded && !empty}
        fmt={fmt}
        business={search.admin ? (admins.find((a) => a.id === search.admin) ?? null) : null}
        needs={needs}
      />
      {loaded && !empty && (!filtered || (focused && !search.reason && !search.only)) ? (
        <div className={calm.topRow}>
          <ReviewLink
            search={{ ...(search.admin ? { admin: search.admin } : {}), ...(needs ? { needs } : {}) }}
            className={cx(fin.btn, fin.small)}
          >
            {t('fin.calm.oneByOne')}
          </ReviewLink>
        </div>
      ) : null}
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
      <VatReturnTodo lines={urgentVat} admins={admins} search={search} onSearch={onSearch} fmt={fmt} />
      <UpNext
        burrow={burrow}
        setup={setup}
        vatLines={laterVat}
        admins={admins}
        search={search}
        onSearch={onSearch}
        folds={folds}
        fmt={fmt}
      />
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
        periodAdmin && needs ? (
          <ReviewResult burrow={burrow} admin={periodAdmin} period={needs} fmt={fmt} />
        ) : (
          <EmptyCard title={t('fin.ov.nothing')} />
        )
      ) : (
        <>
          {section('ready')}
          <TodoCards
            burrow={burrow}
            admins={admins}
            search={search}
            onSearch={onSearch}
            first={first}
            fmt={fmt}
            folds={folds}
          />
          <YearEndTodo rows={yearEnd} admins={admins} fmt={fmt} />
          {section('choice')}
          {section('look')}
        </>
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
  const guardsOn = protocolAtLeast(useSessionProtocol(), FINANCE_GUARDS_MINOR);
  // The form a row's answer opened, and its row, so the offer for the party's others shows where it was.
  const [form, setForm] = useState<TodoFormState>(NO_FORM);
  const [formRow, setFormRow] = useState<{ rowKey: string; index: number } | null>(null);
  const ctx = useTodoContext(burrow, items, admins, fmt);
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
                onForm={(next) => {
                  setForm(next);
                  setFormRow({ rowKey: r.key, index });
                }}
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
      <TodoForms
        burrow={burrow}
        admins={admins}
        state={form}
        fmt={fmt}
        onClose={() => setForm(NO_FORM)}
        onAnswered={(reply) => {
          const ask = sameWayAsk(reply);
          if (ask && formRow) onSame({ ...ask, rowKey: formRow.rowKey, group, index: formRow.index });
        }}
      />
    </section>
  );
}

/** The drafts a group's rows book, in order. */
export const bookIds = (rows: readonly TodoRow[]) =>
  rows.flatMap((r) => r.actions.flatMap((a) => (a.kind === 'book' ? [a.proposal.id] : [])));

/**
 * Book every ready draft shown, in order, each with the payments that follow it. Passes over a draft that now needs a
 * look (`needs_look`) or that an earlier booking of the run made again (`draft_outdated`), showing the reason on that
 * row, and stops at any other refusal naming which draft and why; a following payment that can't be booked is named and
 * the rest go on.
 */
export function useBookAll(
  burrow: string,
  rows: readonly TodoRow[],
  followers: ReturnType<typeof bookAllFollowers> | undefined,
  guardsOn: boolean,
  fmt: FinanceFormat,
) {
  const { t } = fmt;
  const approve = useApproveProposal(burrow);
  const qc = useQueryClient();
  const words = useRefusalWords();
  const [busy, setBusy] = useState(false);
  const books = rows.flatMap((r) => r.actions.flatMap((a) => (a.kind === 'book' ? [{ row: r, a }] : [])));
  const after = (id: string) => followers?.get(id) ?? [];
  const total = bookAllCount(bookIds(rows), followers);
  const run = async (
    onSkip: (rowKey: string, reason: string) => void,
  ): Promise<{ booked: number; stopped: string | null }> => {
    setBusy(true);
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
    const [failed, ...more] = out.failed;
    const lines = [
      ...(failed
        ? [
            t('fin.todo.bookedSome', { k: out.booked, n: total, name: failed.name, reason: failed.reason }),
            ...more.map((x) => t('fin.todo.notBooked', { name: x.name, reason: x.reason })),
          ]
        : []),
      // A payment that needs a look after its receipt was booked stays in To do, named here with why.
      ...out.looked.map((x) => t('fin.todo.followerLooks', { name: x.name, reason: x.reason })),
    ];
    // The box leaves the home page's counts alone during Book all: they are read again once, now it is done.
    if (out.booked > 0) void qc.invalidateQueries({ queryKey: queryKeys.scope('home.overview', { burrow }) });
    setBusy(false);
    return { booked: out.booked, stopped: lines.length > 0 ? lines.join(' ') : null };
  };
  return { busy, total, count: books.length, run };
}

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
  const bookAll = useBookAll(burrow, rows, followers, guardsOn, fmt);
  return (
    <button
      type="button"
      className={cx(fin.btn, fin.small, fin.primary, fin.secAct)}
      disabled={bookAll.busy || bookAll.count === 0}
      data-book-all={bookAll.total}
      onClick={() => {
        onStopped(null);
        onResetSkipped();
        void bookAll.run(onSkip).then((out) => onStopped(out.stopped));
      }}
    >
      {fmt.t('fin.todo.bookAll', { n: bookAll.total })}
    </button>
  );
}

function TodoRowView({
  burrow,
  row,
  guardsOn,
  stripAdminIds,
  skippedReason,
  onForm,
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
  /** An answer that needs a form opened it. */
  onForm: (form: TodoFormState) => void;
  /** After a “Which business?” answer: the offer for the supplier's other invoices, or null. */
  onSame: (ask: SameAsk | null) => void;
  aiHintScope?: string | null | undefined;
  onDismissAiHint?: ((scope: string) => void) | undefined;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const { answer, pending, error } = useTodoAnswer(burrow, guardsOn, onSame);
  const words = useRefusalWords();
  const openers = formOpeners(onForm);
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
      <div className={cx(fin.todoActs, calm.acts)}>
        <TodoButtons
          buttons={rowButtons(row.actions)}
          pending={pending}
          onRun={(a) => runAction(a, openers, (x) => void answer(x))}
          name={row.title}
          fmt={fmt}
        />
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
