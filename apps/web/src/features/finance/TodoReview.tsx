/**
 * Finance → To do, one at a time (`/finance/todo/review?admin=<id|staging>`; Whombat finance.md, “A calm To do”): a
 * focused walk through To do, one card at a time with big buttons, “{i} of about {n} · about {m} minutes left”, *Skip*
 * and *Back*, and a clear end (“All done for now”, with what is left for later). The order and the walk are the pure
 * rules of `@whombat/client/finance/review`: what is ready as one *Book all*, the cards that clear the most rows, what
 * the next VAT return needs, the rest oldest first. Every card answers with the list's own answers: a row's
 * (`todoAnswers.tsx`), a supplier's card, a “Which business?” group, the documents from before the books, a setup fact.
 * The lists are read again after each answer; a card answered elsewhere leaves the walk by itself.
 */
import { paymentGroupsShown } from '@whombat/client/finance/payments';
import { useFinancePages } from '@whombat/client/finance/react';
import {
  beforeStartEntryKey,
  groupEntryKey,
  invoiceGroupEntryKey,
  paymentGroupEntryKey,
  type ReviewEntry,
  type ReviewState,
  receiptGroupEntryKey,
  reviewEntries,
  reviewLater,
  reviewOrder,
  reviewProgress,
  reviewStart,
  reviewStep,
  setupEntryKey,
  supplierEntryKey,
} from '@whombat/client/finance/review';
import { useSessionProtocol } from '@whombat/client/react';
import type {
  FinanceAdministration,
  FinanceInvoiceGroup,
  FinancePaymentGroup,
  FinanceReceiptGroup,
  FinanceTodoItem,
  TodoGroup,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import {
  FINANCE_GUARDS_MINOR,
  FINANCE_ONE_PAYMENT_ROW_MINOR,
  FINANCE_RATES_BEFORE_START_MINOR,
  FINANCE_TODO_SETUP_MINOR,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { type ReactNode, useEffect, useState } from 'react';
import { cx } from '../../components/cx';
import { BeforeStartGroup } from './BeforeStartTodo';
import { GroupCard, useBusinessGroupsOn } from './BusinessGroups';
import { type FinanceFormat, useFinanceFormat } from './format';
import { InvoiceGroups, useInvoiceGroupsOn } from './InvoiceGroups';
import { PaymentGroupList, usePaymentRulesOn } from './PaymentGroups';
import { fin, TabLink, useRefusalWords } from './parts';
import { ReceiptGroups, useReceiptGroupsOn } from './ReceiptGroups';
import { bookAllFollowers } from './receiptModel';
import { SameSupplierOffer } from './SameSupplierOffer';
import { isSameWayAsk, SameWayOffer, sameWayAsk } from './SameWayOffer';
import { SupplierCard, useSupplierCardsOn, useSupplierGuessesOn } from './SupplierCards';
import type { FinanceSearch } from './search';
import calm from './TodoCalm.module.css';
import { bookIds, todoFilter, useBookAll } from './TodoTab';
import { SetupTodo } from './TodoTop';
import {
  ActionButton,
  actionKey,
  formOpeners,
  MoreMenu,
  moreLabel,
  NO_FORM,
  runAction,
  type SameAsk,
  TargetLink,
  type TodoFormState,
  TodoForms,
  useTodoAnswer,
  useTodoContext,
} from './todoAnswers';
import { reviewButtons, type TodoAction, type TodoRow, todoRow } from './todoModel';

const f = api.finance;

/** The walk reads up to this many rows of each section at once; past it the count says “about”. */
const REVIEW_PAGE = 200;

const SECTION_TITLE: Record<TodoGroup, string> = {
  ready: 'fin.todo.ready',
  choice: 'fin.todo.choice',
  look: 'fin.todo.look',
};

export function TodoReview({
  burrow,
  admins,
  search,
}: {
  burrow: string;
  admins: FinanceAdministration[];
  search: FinanceSearch;
}) {
  const fmt = useFinanceFormat();
  const { t, tp } = fmt;
  const protocol = useSessionProtocol();
  const guardsOn = protocolAtLeast(protocol, FINANCE_GUARDS_MINOR);
  const setupOn = protocolAtLeast(protocol, FINANCE_TODO_SETUP_MINOR);
  const cardsOn = useSupplierCardsOn();
  // A group stands for its questions only from the one-payment-row minor; before it they are rows too.
  const groupsOn = useBusinessGroupsOn() && protocolAtLeast(protocol, FINANCE_ONE_PAYMENT_ROW_MINOR);
  const beforeStartOn = protocolAtLeast(protocol, FINANCE_RATES_BEFORE_START_MINOR);
  const receiptGroupsOn = useReceiptGroupsOn();
  const invoiceGroupsOn = useInvoiceGroupsOn();
  const paymentRulesOn = usePaymentRulesOn();
  const query = (group: TodoGroup) => ({
    params: { burrow },
    query: { limit: REVIEW_PAGE, group, ...todoFilter(search.admin) },
  });
  const sections = {
    ready: useFinancePages(f.todo, query('ready'), (p) => p.nextCursor),
    choice: useFinancePages(f.todo, query('choice'), (p) => p.nextCursor),
    look: useFinancePages(f.todo, query('look'), (p) => p.nextCursor),
  };
  const lists = Object.values(sections);
  const loaded = lists.every((s) => s.loaded);
  const first = lists.flatMap((s) => (s.pages[0] ? [s.pages[0]] : []));
  const items = lists.flatMap((s) => s.pages.flatMap((p) => p.items));
  const counts = first[0]?.counts ?? null;
  const ctx = useTodoContext(burrow, items, admins, fmt);
  const rows = new Map(items.map((i) => [i.key, todoRow(i, ctx)] as const));
  const readyItems = sections.ready.pages.flatMap((p) => p.items);
  const readyRows = readyItems.flatMap((i) => rows.get(i.key) ?? []);
  const followers = bookAllFollowers([...readyItems, ...sections.look.pages.flatMap((p) => p.items)]);
  // Each *Book all* is a round: rows that become ready after one make a card of their own.
  const [round, setRound] = useState(0);
  const bookAll = useBookAll(burrow, readyRows, followers, guardsOn, fmt);
  const supplierCards = cardsOn ? (first.find((p) => p.supplierCards)?.supplierCards ?? []) : [];
  const businessGroups =
    groupsOn && admins.length > 0 ? (first.find((p) => p.businessGroups)?.businessGroups ?? []) : [];
  const paymentGroups = paymentGroupsShown(first, search, paymentRulesOn);
  const receiptGroups = receiptGroupsOn ? (first.find((p) => p.receiptGroups)?.receiptGroups ?? []) : [];
  const invoiceGroups = invoiceGroupsOn ? (first.find((p) => p.invoiceGroups)?.invoiceGroups ?? []) : [];
  const beforeStart = beforeStartOn ? (first.find((p) => p.beforeStart)?.beforeStart ?? []) : [];
  const setup = setupOn ? (first.find((p) => p.setup)?.setup ?? []) : [];
  const vatLines = setupOn ? (first.find((p) => p.vatLines)?.vatLines ?? []) : [];
  const entries = reviewOrder(
    reviewEntries({
      items,
      bookAll: {
        keys: readyRows.filter((r) => bookIds([r]).length > 0).map((r) => r.key),
        count: bookAll.total,
        key: `book_all:${round}`,
      },
      supplierCards,
      businessGroups,
      paymentGroups,
      receiptGroups,
      invoiceGroups,
      beforeStart,
      setup,
    }),
    vatLines,
  );
  const byKey = new Map(entries.map((e) => [e.key, e] as const));
  const liveKeys = entries.map((e) => e.key);
  const live = liveKeys.join('\n');
  const [walk, setWalk] = useState<ReviewState | null>(null);
  // The offer after an answer (a supplier's other invoices, a party's other payments), shown before the next card.
  const [offer, setOffer] = useState<SameAsk | null>(null);
  const [bookAllStopped, setBookAllStopped] = useState<string | null>(null);
  // The walk starts once every section is read, and follows the lists as they are read again.
  useEffect(() => {
    if (!loaded) return;
    const keys = live ? live.split('\n') : [];
    setWalk((w) => (w ? reviewStep(w, { type: 'live', keys }) : reviewStart(keys)));
  }, [loaded, live]);
  const step = (event: Parameters<typeof reviewStep>[1]) => setWalk((w) => (w ? reviewStep(w, event) : w));
  // What the box counts that no read page holds yet. The box counts each payment group as one choice, and the walk
  // has the group's card already: it isn't counted twice.
  const unread = counts
    ? Math.max(0, counts.ready + counts.choice + counts.look - items.length - paymentGroups.length)
    : 0;
  const progress = walk ? reviewProgress(walk, byKey, unread) : null;
  const entry = walk?.at ? byKey.get(walk.at) : undefined;
  const toList = (
    <TabLink tab="todo" search={search.admin ? { admin: search.admin } : {}} className={fin.linkish}>
      {t('fin.calm.review.toList')}
    </TabLink>
  );

  return (
    <div className={fin.body} data-finance-review="">
      <div className={calm.review}>
        <div className={calm.reviewTop}>
          {progress && walk?.at ? (
            <div className={calm.progress} data-review-at={progress.at} data-review-about={progress.about}>
              <span className={calm.progressWords}>
                <b>{t('fin.calm.review.progress', { i: progress.at, n: progress.about })}</b>
                {' · '}
                {tp('fin.calm.review.minutes', progress.minutes)}
              </span>
              <div
                className={calm.bar}
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={progress.about}
                aria-valuenow={progress.at - 1}
                aria-label={t('fin.calm.review.progress', { i: progress.at, n: progress.about })}
              >
                <span
                  style={{ width: `${Math.round(((progress.at - 1) / Math.max(1, progress.about)) * 100)}%` }}
                />
              </div>
            </div>
          ) : (
            <span />
          )}
          {/* The end has its own way back. */}
          {walk && walk.at === null ? null : toList}
        </div>
        {!walk ? (
          <section className={calm.reviewCard} aria-busy="true">
            <p className={calm.reviewLine}>{t('fin.calm.review.loading')}</p>
          </section>
        ) : offer ? (
          <section className={calm.reviewCard} data-review-offer="">
            {isSameWayAsk(offer) ? (
              <SameWayOffer burrow={burrow} ask={offer} fmt={fmt} onClose={() => setOffer(null)} />
            ) : (
              <SameSupplierOffer
                burrow={burrow}
                ask={offer}
                look="card"
                fmt={fmt}
                onClose={() => setOffer(null)}
              />
            )}
          </section>
        ) : walk.at === null || !entry ? (
          <ReviewDone
            walk={walk}
            items={items}
            counts={counts}
            onAgain={() => step({ type: 'again' })}
            toList={toList}
            fmt={fmt}
          />
        ) : (
          <>
            <ReviewCard
              key={entry.key}
              burrow={burrow}
              entry={entry}
              admins={admins}
              search={search}
              row={rows.get(entry.key) ?? null}
              readyRows={readyRows}
              bookAllTotal={bookAll.total}
              bookAllBusy={bookAll.busy}
              bookAllStopped={bookAllStopped}
              onBookAll={() => {
                setBookAllStopped(null);
                void bookAll
                  .run(() => {})
                  .then((out) => {
                    setBookAllStopped(out.stopped);
                    if (!out.stopped) {
                      step({ type: 'answered' });
                      setRound((r) => r + 1);
                    }
                  });
              }}
              supplierCard={supplierCards.find((c) => supplierEntryKey(c) === entry.key) ?? null}
              businessGroup={businessGroups.find((g) => groupEntryKey(g) === entry.key) ?? null}
              paymentGroup={paymentGroups.find((g) => paymentGroupEntryKey(g) === entry.key) ?? null}
              receiptGroup={receiptGroups.find((g) => receiptGroupEntryKey(g) === entry.key) ?? null}
              invoiceGroup={invoiceGroups.find((g) => invoiceGroupEntryKey(g) === entry.key) ?? null}
              beforeStart={beforeStart.find((g) => beforeStartEntryKey(g) === entry.key) ?? null}
              setupFact={setup.find((s) => setupEntryKey(s) === entry.key) ?? null}
              guardsOn={guardsOn}
              onAnswered={(ask) => {
                if (ask) setOffer(ask);
                step({ type: 'answered' });
              }}
              fmt={fmt}
            />
            <div className={calm.reviewFoot}>
              <button
                type="button"
                className={fin.btn}
                disabled={walk.skipped.length === 0}
                data-review-back=""
                onClick={() => step({ type: 'back' })}
              >
                {t('fin.calm.review.back')}
              </button>
              <button
                type="button"
                className={fin.btn}
                data-review-skip=""
                onClick={() => step({ type: 'skip' })}
              >
                {t('fin.calm.review.skip')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/** One card of the walk, as its kind draws it. */
function ReviewCard({
  burrow,
  entry,
  admins,
  search,
  row,
  readyRows,
  bookAllTotal,
  bookAllBusy,
  bookAllStopped,
  onBookAll,
  supplierCard,
  businessGroup,
  paymentGroup,
  receiptGroup,
  invoiceGroup,
  beforeStart,
  setupFact,
  guardsOn,
  onAnswered,
  fmt,
}: {
  burrow: string;
  entry: ReviewEntry;
  admins: FinanceAdministration[];
  search: FinanceSearch;
  row: TodoRow | null;
  readyRows: readonly TodoRow[];
  bookAllTotal: number;
  bookAllBusy: boolean;
  bookAllStopped: string | null;
  onBookAll: () => void;
  supplierCard: Parameters<typeof SupplierCard>[0]['card'] | null;
  businessGroup: Parameters<typeof GroupCard>[0]['group'] | null;
  paymentGroup: FinancePaymentGroup | null;
  receiptGroup: FinanceReceiptGroup | null;
  invoiceGroup: FinanceInvoiceGroup | null;
  beforeStart: Parameters<typeof BeforeStartGroup>[0]['group'] | null;
  setupFact: Parameters<typeof SetupTodo>[0]['facts'][number] | null;
  guardsOn: boolean;
  onAnswered: (offer: SameAsk | null) => void;
  fmt: FinanceFormat;
}) {
  const { t, tp } = fmt;
  const guessesOn = useSupplierGuessesOn();
  const business = (id: string | null) =>
    !search.admin ? (admins.find((a) => a.id === id)?.name ?? null) : null;
  if (entry.kind === 'book_all') {
    const books = readyRows.filter((r) => bookIds([r]).length > 0);
    return (
      <section className={calm.reviewCard} data-review-card="book_all">
        <span className={calm.eyebrow}>{t('fin.todo.ready')}</span>
        <h2 className={calm.reviewTitle}>{tp('fin.calm.review.bookAll', bookAllTotal)}</h2>
        <p className={calm.reviewLine}>{t('fin.calm.review.bookAllLine')}</p>
        <ul className={calm.reviewList}>
          {books.slice(0, 5).map((r) => (
            <li key={r.key}>
              <span>{r.title}</span>
              {r.amount ? <span>{fmt.money(r.amount.cents, r.amount.currency)}</span> : null}
            </li>
          ))}
          {books.length > 5 ? (
            <li>
              <span>{tp('fin.calm.review.andMore', books.length - 5)}</span>
            </li>
          ) : null}
        </ul>
        {bookAllStopped ? (
          <p className={fin.rowError} role="alert" data-book-all-stopped="">
            {bookAllStopped}
          </p>
        ) : null}
        <div className={calm.reviewActs}>
          <button
            type="button"
            className={cx(fin.btn, fin.primary, calm.bigBtn)}
            disabled={bookAllBusy}
            data-book-all={bookAllTotal}
            onClick={onBookAll}
          >
            {t('fin.todo.bookAll', { n: bookAllTotal })}
          </button>
        </div>
      </section>
    );
  }
  if (supplierCard)
    return (
      <div className={calm.reviewMount} data-review-card="supplier">
        <span className={calm.eyebrow}>{t('fin.sup.title')}</span>
        <SupplierCard
          burrow={burrow}
          card={supplierCard}
          business={business(supplierCard.administrationId)}
          filer={admins.find((a) => a.id === supplierCard.administrationId)?.officialFiler}
          folds={guessesOn}
          fmt={fmt}
        />
      </div>
    );
  if (businessGroup)
    return (
      <div className={calm.reviewMount} data-review-card="business_group">
        <span className={calm.eyebrow}>{t('fin.calm.groups.title')}</span>
        <GroupCard burrow={burrow} group={businessGroup} admins={admins} fmt={fmt} />
      </div>
    );
  if (paymentGroup)
    return (
      <div className={calm.reviewMount} data-review-card="payment_group">
        <span className={calm.eyebrow}>{t('fin.calm.payments.title')}</span>
        <PaymentGroupList
          burrow={burrow}
          admins={admins}
          groups={[paymentGroup]}
          showBusiness={admins.length > 1 && !search.admin}
          fmt={fmt}
        />
      </div>
    );
  if (receiptGroup)
    return (
      <div className={calm.reviewMount} data-review-card="receipt_group">
        <span className={calm.eyebrow}>{t('fin.calm.receipts.title')}</span>
        <ReceiptGroups
          burrow={burrow}
          groups={[receiptGroup]}
          admins={admins}
          showBusiness={!search.admin}
          fmt={fmt}
        />
      </div>
    );
  if (invoiceGroup)
    return (
      <div className={calm.reviewMount} data-review-card="invoice_group">
        <span className={calm.eyebrow}>{t('fin.calm.invoiceGroups.title')}</span>
        <InvoiceGroups burrow={burrow} groups={[invoiceGroup]} admins={admins} fmt={fmt} />
      </div>
    );
  if (beforeStart)
    return (
      <div className={calm.reviewMount} data-review-card="before_start">
        <span className={calm.eyebrow}>{t('fin.todo.beforeStart.title')}</span>
        <div className={cx(fin.card, fin.todoCard)}>
          <BeforeStartGroup
            burrow={burrow}
            group={beforeStart}
            admin={admins.find((a) => a.id === beforeStart.administrationId) ?? null}
            search={search}
            fmt={fmt}
          />
        </div>
      </div>
    );
  if (setupFact)
    return (
      <div className={calm.reviewMount} data-review-card="setup">
        <SetupTodo burrow={burrow} facts={[setupFact]} admins={admins} fmt={fmt} />
      </div>
    );
  if (row)
    return (
      <ReviewRow
        burrow={burrow}
        row={row}
        admins={admins}
        guardsOn={guardsOn}
        onAnswered={onAnswered}
        fmt={fmt}
      />
    );
  return null;
}

/**
 * A row as one card: what it is, its amount and line, its main answer and at most two likely others as big buttons, and
 * the rest under *More answers* (always the ones that only put it aside, as the list keeps them under ⋯).
 */
function ReviewRow({
  burrow,
  row,
  admins,
  guardsOn,
  onAnswered,
  fmt,
}: {
  burrow: string;
  row: TodoRow;
  admins: FinanceAdministration[];
  guardsOn: boolean;
  onAnswered: (offer: SameAsk | null) => void;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const words = useRefusalWords();
  // The offer an answer brought, handed on once the answer is taken.
  let same: SameAsk | null = null;
  const { answer, pending, error } = useTodoAnswer(burrow, guardsOn, (ask) => {
    same = ask;
  });
  const [form, setForm] = useState<TodoFormState>(NO_FORM);
  const { big, more } = reviewButtons(row.actions);
  const open = row.actions.find((a) => a.kind === 'open');
  const run = (x: TodoAction) => runAction(x, formOpeners(setForm), (y) => void send(y));
  const send = async (a: TodoAction) => {
    same = null;
    if (await answer(a)) onAnswered(same);
  };
  return (
    <section className={calm.reviewCard} data-review-card="row" data-todo-row={row.key}>
      <span className={calm.eyebrow}>{t(SECTION_TITLE[row.group] as never)}</span>
      <div className={calm.reviewHead}>
        {row.target ? (
          <TargetLink target={row.target} className={calm.reviewTitle}>
            {row.title}
          </TargetLink>
        ) : (
          <h2 className={calm.reviewTitle}>{row.title}</h2>
        )}
        {row.amount ? (
          <span className={calm.reviewAmount}>{fmt.money(row.amount.cents, row.amount.currency)}</span>
        ) : null}
      </div>
      {row.line ? <p className={calm.reviewLine}>{row.line}</p> : null}
      {error ? (
        <p className={fin.rowError} role="alert" data-todo-error="">
          {words(error)}
        </p>
      ) : null}
      <div className={calm.reviewActs} data-review-acts="">
        {big.map((a, i) => (
          <ActionButton
            key={actionKey(a)}
            action={a}
            primary={i === 0}
            big
            pending={pending}
            onRun={run}
            fmt={fmt}
          />
        ))}
        {/* Open before More answers: on a row that only needs a look, Open is the answer. */}
        {open && open.kind === 'open' ? (
          <TargetLink target={open.target} className={cx(fin.btn, calm.bigBtn)}>
            {t('fin.open')}
          </TargetLink>
        ) : null}
        {more.length > 0 ? (
          <MoreMenu
            label={moreLabel(row.title, fmt)}
            text={t('fin.calm.more')}
            big
            items={more}
            pending={pending}
            onRun={run}
            fmt={fmt}
          />
        ) : null}
      </div>
      <TodoForms
        burrow={burrow}
        admins={admins}
        state={form}
        fmt={fmt}
        onClose={() => setForm(NO_FORM)}
        onAnswered={(reply) => onAnswered(sameWayAsk(reply))}
      />
    </section>
  );
}

/** The end of the walk: all done for now, and what is left for later. */
function ReviewDone({
  walk,
  items,
  counts,
  onAgain,
  toList,
  fmt,
}: {
  walk: ReviewState;
  items: readonly FinanceTodoItem[];
  counts: { reading: number } | null;
  onAgain: () => void;
  toList: ReactNode;
  fmt: FinanceFormat;
}) {
  const { t, tp } = fmt;
  const later = reviewLater(walk, items, counts);
  const lines = [
    later.skipped > 0 ? tp('fin.calm.review.skipped', later.skipped) : null,
    later.unpaid > 0 ? tp('fin.calm.review.unpaid', later.unpaid) : null,
    later.arriving > 0 ? tp('fin.calm.review.arriving', later.arriving) : null,
    later.reading > 0 ? `${tp('fin.ov.reading', later.reading)}.` : null,
  ].filter((l): l is string => l !== null);
  return (
    <section className={cx(calm.reviewCard, calm.done)} data-review-done="" role="status">
      <h2>{t('fin.calm.review.done')}</h2>
      {later.skipped === 0 ? <p className={calm.reviewLine}>{t('fin.calm.review.doneLine')}</p> : null}
      {lines.length > 0 ? (
        <>
          <span className={calm.eyebrow}>{t('fin.calm.review.later')}</span>
          <ul>
            {lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        </>
      ) : null}
      <div className={calm.reviewFoot}>
        {later.skipped > 0 ? (
          <button type="button" className={cx(fin.btn, fin.primary)} data-review-again="" onClick={onAgain}>
            {t('fin.calm.review.again')}
          </button>
        ) : null}
        {toList}
      </div>
    </section>
  );
}
