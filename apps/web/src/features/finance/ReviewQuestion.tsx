/**
 * One of To do's questions drawn as To do draws it, with To do's own answers: a supplier's card, a “Which business?”
 * group, a group of payments, receipts or a supplier's invoices asking how they were paid, the documents from before
 * the books, a setup fact, or a row as one card. The walk one card at a time (`TodoReview.tsx`) and a Finance question
 * in the owner's Chat (`ChatQuestionCard.tsx`) both draw their question with it, so a press does the same in both.
 */
import type { FinanceAdministration, TodoGroup } from '@whombat/core';
import { useState } from 'react';
import { cx } from '../../components/cx';
import { BeforeStartGroup } from './BeforeStartTodo';
import { GroupCard } from './BusinessGroups';
import type { FinanceFormat } from './format';
import { InvoiceGroups } from './InvoiceGroups';
import { PaymentGroupList } from './PaymentGroups';
import { fin, useRefusalWords } from './parts';
import { ReceiptGroups } from './ReceiptGroups';
import type { QuestionTarget } from './reviewLists';
import { sameWayAsk } from './SameWayOffer';
import { SupplierCard, useSupplierGuessesOn } from './SupplierCards';
import type { FinanceSearch } from './search';
import calm from './TodoCalm.module.css';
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
} from './todoAnswers';
import { reviewButtons, type TodoAction, type TodoRow } from './todoModel';

const SECTION_TITLE: Record<TodoGroup, string> = {
  ready: 'fin.todo.ready',
  choice: 'fin.todo.choice',
  look: 'fin.todo.look',
};

/**
 * The question as its kind draws it. `eyebrow` names its kind above it (the walk); Chat names Finance's To do instead.
 * `onAnswered` hears a row's answer, with the offer to answer its others the same way when there is one; the cards
 * answer through their own presses and leave To do when it is read again.
 */
export function ReviewQuestion({
  burrow,
  target,
  admins,
  search,
  guardsOn,
  onAnswered,
  eyebrow = true,
  fmt,
}: {
  burrow: string;
  target: QuestionTarget;
  admins: FinanceAdministration[];
  search: FinanceSearch;
  guardsOn: boolean;
  onAnswered: (offer: SameAsk | null) => void;
  eyebrow?: boolean;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const guessesOn = useSupplierGuessesOn();
  const business = (id: string | null) =>
    !search.admin ? (admins.find((a) => a.id === id)?.name ?? null) : null;
  const top = (key: string) => (eyebrow ? <span className={calm.eyebrow}>{t(key as never)}</span> : null);
  const {
    supplierCard,
    businessGroup,
    paymentGroup,
    receiptGroup,
    invoiceGroup,
    beforeStart,
    setupFact,
    row,
  } = target;
  if (supplierCard)
    return (
      <div className={calm.reviewMount} data-review-card="supplier">
        {top('fin.sup.title')}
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
        {top('fin.calm.groups.title')}
        <GroupCard burrow={burrow} group={businessGroup} admins={admins} fmt={fmt} />
      </div>
    );
  if (paymentGroup)
    return (
      <div className={calm.reviewMount} data-review-card="payment_group">
        {top('fin.calm.payments.title')}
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
        {top('fin.calm.receipts.title')}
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
        {top('fin.calm.invoiceGroups.title')}
        <InvoiceGroups burrow={burrow} groups={[invoiceGroup]} admins={admins} fmt={fmt} />
      </div>
    );
  if (beforeStart)
    return (
      <div className={calm.reviewMount} data-review-card="before_start">
        {top('fin.todo.beforeStart.title')}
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
        eyebrow={eyebrow}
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
  eyebrow,
  fmt,
}: {
  burrow: string;
  row: TodoRow;
  admins: FinanceAdministration[];
  guardsOn: boolean;
  onAnswered: (offer: SameAsk | null) => void;
  eyebrow: boolean;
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
      {eyebrow ? <span className={calm.eyebrow}>{t(SECTION_TITLE[row.group] as never)}</span> : null}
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
