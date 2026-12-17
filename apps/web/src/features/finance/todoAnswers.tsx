/**
 * How a To do row is answered, shared by the list, the walk one card at a time and the Bank tab (Whombat finance.md,
 * “A calm To do”): each answer's words, the one call it sends (`useTodoAnswer`), where a row leads (`TargetLink`), and
 * the buttons: one main button (`rowButtons` in `todoModel.ts`) and a ⋯ menu with the rest (`TodoButtons`).
 */
import { useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { findingActBody } from '@whombat/client/finance';
import { useApproveProposal, useBookPair, useFinanceChart } from '@whombat/client/finance/react';
import { invalidateFinance } from '@whombat/client/query';
import { useSessionProtocol, useTheAgent, useWhombat } from '@whombat/client/react';
import type {
  BankAnswerChoice,
  FinanceAdministration,
  FinanceBankLine,
  FinanceDossierSummary,
  FinanceSameWay,
  FinanceTodoItem,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { sureAnswerBody } from '@whombat/core/finance';
import {
  FINANCE_ANSWERS_MINOR,
  FINANCE_DEADLINES_MINOR,
  FINANCE_DOCUMENT_GUESSES_MINOR,
  FINANCE_FORMS_MINOR,
  FINANCE_GUARDS_MINOR,
  FINANCE_PAYS_ITEM_MINOR,
  FINANCE_PRIVATE_MINOR,
  FINANCE_RATES_BEFORE_START_MINOR,
  FINANCE_RECEIPTS_MINOR,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { Ellipsis } from 'lucide-react';
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/Toast';
import { useWebI18n } from '../../i18n/provider';
import { useAccountLabel, useAccountNumbers } from './accountNames';
import { BankAnswerModal } from './BankAnswerModal';
import pg from './FinancePages.module.css';
import type { FinanceFormat } from './format';
import { PaysItemModal } from './PaysItemModal';
import { DossierLink, fin, TabLink } from './parts';
import { ReceiptModal } from './ReceiptModal';
import { itemAnswerBody, itemAnswerLabel, type ReceiptBankLine } from './receiptModel';
import { useReviewSearch } from './reviewSearch';
import { type SameSupplierAsk, sameSupplierAsk, useSameSupplierOn } from './SameSupplierOffer';
import { type SameWayAsk, sameWayAsk, sureAnswerLabel } from './SameWayOffer';
import calm from './TodoCalm.module.css';
import {
  type ChooseAction,
  purchasePairBody,
  type RouteAction,
  type RowButtons,
  type TodoAction,
  type TodoContext,
  type TodoTarget,
} from './todoModel';

const f = api.finance;

/** An offer after one answer: for a supplier's other invoices, or a party's other payments. */
export type SameAsk = SameSupplierAsk | SameWayAsk;

/** What *Pays an invoice* opens on: the line, a document that fits it, and the item it shows first. */
export type PaysTarget = {
  bankLine: ReceiptBankLine;
  relatedDossier?: FinanceDossierSummary | null | undefined;
  itemRef?: string | undefined;
};

/** The answers that open a form instead of sending one call, and what opens them. */
/** The answer a payment's menu puts first. */
type AnswerSuggested = { answer: BankAnswerChoice['answer'] };

export interface TodoOpeners {
  onPay: (target: PaysTarget) => void;
  /** `suggested`: the answer the menu offers first (the party's last answer, or no invoice). */
  onAnswer: (bankLine: FinanceBankLine, suggested?: AnswerSuggested) => void;
  /** `invoice`: the line's missing invoice is asked for (*Add the invoice*). */
  onReceipt: (bankLine: ReceiptBankLine, invoice?: { from: string | null }) => void;
  onType: (dossierId: string) => void;
}

/**
 * A link to where a row leads: a document's page (saying it came from To do, and keeping the business To do shows, so
 * its steps and way back stay in that business), or a tab.
 */
export function TargetLink({
  target,
  className,
  role,
  children,
}: {
  target: TodoTarget;
  className?: string | undefined;
  role?: string;
  children: ReactNode;
}) {
  const { admin, needs } = useReviewSearch();
  if ('dossierId' in target)
    return (
      <DossierLink
        id={target.dossierId}
        search={{ ...(admin ? { admin } : {}), ...(needs ? { needs } : {}), from: 'todo' }}
        className={className}
        {...(role ? { role } : {})}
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
        {...(role ? { role } : {})}
      >
        {children}
      </Link>
    );
  return (
    <TabLink tab={target.tab} search={target.search} className={className} {...(role ? { role } : {})}>
      {children}
    </TabLink>
  );
}

/** The answers a row gives in place: a booking, a business, a copy or not, fields that look right, a bank line. */
export function useTodoAnswer(burrow: string, guardsOn: boolean, onSame: (ask: SameAsk | null) => void) {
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
        // Private goes against the version the row showed when To do says it; the others read it first.
        const expectedVersion = a.kind === 'private' && a.version ? a.version : await version(a.dossierId);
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
      case 'restore':
        ok(
          await client.request(f.bankAct, {
            params: { burrow, bankLineId: a.bankLineId },
            body: { action: a.kind },
          }),
        );
        return;
      case 'item_answer':
        ok(await client.request(f.itemAnswer, { params: { burrow }, body: itemAnswerBody(a) }));
        return;
      case 'accountant_apply':
      case 'accountant_dismiss':
        ok(
          await client.request(f.accountantFindingAct, {
            params: { burrow },
            body: findingActBody(a.finding, a.kind === 'accountant_apply' ? 'apply' : 'dismiss'),
          }),
        );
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
      case 'edit_draft':
      case 'settings':
      case 'open':
        return;
    }
  };
  return {
    pending,
    error,
    /** Sends the answer; true when the box took it. */
    answer: async (a: TodoAction): Promise<boolean> => {
      setPending(true);
      setError(null);
      try {
        await send(a);
        return true;
      } catch (e) {
        setError(e);
        return false;
      } finally {
        setPending(false);
        invalidateFinance(qc);
      }
    },
  };
}

/** An answer's words; as a row's main button some say what they ask (“What was this for?”). */
export function actionLabel(a: TodoAction | ChooseAction, fmt: FinanceFormat, primary = false): string {
  const { t } = fmt;
  switch (a.kind) {
    case 'choose':
      return t('fin.todo.chooseMenu');
    case 'pays_item': {
      const number = a.relatedDossier?.invoiceNumber;
      return primary && number ? t('fin.calm.paysInvoice', { number }) : t('fin.pays.action');
    }
    case 'add_receipt':
      return a.label ?? t('fin.rc.add');
    case 'type_receipt':
      return t('fin.rc.type');
    case 'item_answer':
      return t(itemAnswerLabel(a) as never);
    case 'quick_answer':
      // The party's last answer names itself; without one the main button asks what it was for.
      return a.label ?? (primary ? t('fin.calm.whatFor') : t('fin.ans.action'));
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
    case 'restore':
      return t('fin.bank.restore');
    case 'edit_draft':
      return t('fin.editDraft');
    case 'deadline_done':
      return t('fin.todo.deadlineDone');
    case 'accountant_apply':
      return a.finding.suggestion ? t(`fin.acd.do.${a.finding.suggestion}`) : t('fin.open');
    case 'accountant_dismiss':
      return t('fin.acd.dismiss');
    case 'open':
      return a.what === 'payment' ? t('fin.acd.showPayment') : t('fin.open');
  }
}

/** The look a likely answer has: an ink outline, as a suggested business has. */
function likely(a: TodoAction): boolean {
  return (
    (a.kind === 'route' && a.suggested) ||
    a.kind === 'book_pair' ||
    a.kind === 'sure_answer' ||
    a.kind === 'use_rate' ||
    a.kind === 'use_supplier' ||
    a.kind === 'accountant_apply'
  );
}

/** The data attributes tests and the walk read an answer by. */
function actionData(a: TodoAction): Record<string, string> {
  return {
    'data-todo-action': a.kind,
    ...(a.kind === 'use_rate' ? { 'data-use-rate': a.suggestedRate.source } : {}),
    ...(a.kind === 'item_answer' ? { 'data-answer': a.answer } : {}),
    ...(a.kind === 'route'
      ? { 'data-business': a.administrationId, ...(a.suggested ? { 'data-suggested': '' } : {}) }
      : {}),
  };
}

/** An answer's key among its row's answers: its kind, and which business or answer where a row has several. */
export function actionKey(a: TodoAction): string {
  if (a.kind === 'route') return `route:${a.administrationId}`;
  if (a.kind === 'item_answer' || a.kind === 'purchase_pair' || a.kind === 'suspense_answer')
    return `${a.kind}:${a.answer}`;
  if (a.kind === 'open' && a.what) return `open:${a.what}`;
  return a.kind;
}

/** Sends an answer, or opens the form it needs. */
export function runAction(a: TodoAction, openers: TodoOpeners, answer: (a: TodoAction) => void) {
  if (a.kind === 'pays_item') {
    openers.onPay({
      bankLine: a.bankLine,
      relatedDossier: a.relatedDossier,
      ...(a.itemRef ? { itemRef: a.itemRef } : {}),
    });
  } else if (a.kind === 'add_receipt') {
    openers.onReceipt(a.bankLine, a.invoice);
  } else if (a.kind === 'type_receipt') {
    openers.onType(a.dossierId);
  } else if (a.kind === 'quick_answer') {
    openers.onAnswer(a.bankLine, a.suggested);
  } else {
    answer(a);
  }
}

/**
 * How a place other than To do words and marks the same answers: the Bank tab keeps its own words for its ways out
 * (“Propose a booking”, “Not something to book”) and its own marks.
 */
export interface ButtonLook {
  words?: (a: TodoAction, primary: boolean) => string | undefined;
  data?: (a: TodoAction) => Record<string, string>;
}

/** One answer as a button, or as a link where it leads somewhere. */
export function ActionButton({
  action,
  primary,
  big,
  pending,
  onRun,
  look,
  fmt,
}: {
  action: TodoAction;
  primary: boolean;
  /** The walk's big buttons. */
  big?: boolean;
  pending: boolean;
  onRun: (a: TodoAction) => void;
  look?: ButtonLook | undefined;
  fmt: FinanceFormat;
}) {
  const className = cx(
    fin.btn,
    !big && fin.small,
    big && calm.bigBtn,
    big && primary && fin.primary,
    likely(action) && !(big && primary) && fin.suggested,
    // A foreign receipt's suggested rate and a tax the accountant books (“Payroll tax for Oct 2026 · for my
    // accountant to book”) are one-tap answers that wrap cleanly inside the action column.
    action.kind === 'use_rate' && fin.todoBtnWrap,
    action.kind === 'sure_answer' && 'tax' in action.sure && cx(fin.todoBtnWrap, fin.todoBtnBeside),
    // Private and Not an invoice are the quiet answers beside the businesses, as Not an invoice is beside Approve.
    (action.kind === 'private' || action.kind === 'not_invoice') && !primary && pg.ghost,
  );
  const words = look?.words?.(action, primary) ?? actionLabel(action, fmt, primary);
  if (action.kind === 'open' || action.kind === 'settings')
    return (
      <TargetLink
        target={action.kind === 'open' ? action.target : { settingsAdminId: action.administrationId }}
        className={className}
      >
        {words}
      </TargetLink>
    );
  return (
    <button
      type="button"
      className={className}
      disabled={pending}
      {...actionData(action)}
      {...look?.data?.(action)}
      onClick={() => onRun(action)}
    >
      {words}
    </button>
  );
}

/**
 * A row's buttons: its one main button and ⋯ with the rest. A business choice without a likely one is one *Choose…*
 * listing the businesses. Every button is 44 px high at phone width. `name` (the row's title) names its ⋯ for screen
 * readers, so a list of rows doesn't read as many identical “More answers”.
 */
export function TodoButtons({
  buttons,
  pending,
  onRun,
  look,
  name,
  fmt,
}: {
  buttons: RowButtons;
  pending: boolean;
  onRun: (a: TodoAction) => void;
  look?: ButtonLook | undefined;
  name?: string | undefined;
  fmt: FinanceFormat;
}) {
  const { primary, more } = buttons;
  return (
    <>
      {primary?.kind === 'choose' ? (
        <MoreMenu
          label={actionLabel(primary, fmt)}
          items={primary.routes}
          pending={pending}
          onRun={onRun}
          look={look}
          fmt={fmt}
          chooser
        />
      ) : primary ? (
        <ActionButton action={primary} primary pending={pending} onRun={onRun} look={look} fmt={fmt} />
      ) : null}
      {more.length > 0 ? (
        <MoreMenu
          label={moreLabel(name, fmt)}
          items={more}
          pending={pending}
          onRun={onRun}
          look={look}
          fmt={fmt}
        />
      ) : null}
    </>
  );
}

/** A row's ⋯ as screen readers hear it: “More answers for {row}”, or just “More answers” without a name. */
export function moreLabel(name: string | null | undefined, fmt: FinanceFormat): string {
  const what = name?.trim();
  return what ? fmt.t('fin.calm.moreFor', { what }) : fmt.t('fin.calm.more');
}

const MENU_ITEMS = '[role="menuitem"]';

/**
 * A menu of answers: ⋯ (or *Choose…* with the businesses, the likely one first, or the walk's *More answers*). It works
 * as the app's other menus do (`ContextMenu`): opening puts focus on its first item, the arrow keys, Home and End move
 * between its items, and Escape or Tab closes it with focus back on its button; a press outside closes it too. Its
 * items are real buttons and links.
 */
export function MoreMenu({
  label,
  items,
  pending,
  onRun,
  look,
  fmt,
  chooser,
  text,
  big,
}: {
  label: string;
  items: readonly TodoAction[];
  pending: boolean;
  onRun: (a: TodoAction) => void;
  look?: ButtonLook | undefined;
  fmt: FinanceFormat;
  /** *Choose…*: the label shows; else ⋯ with the label for screen readers. */
  chooser?: boolean;
  /** Words shown on the button instead of ⋯ (the walk's *More answers*); `label` stays its full name. */
  text?: string;
  /** The walk's big button. */
  big?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLSpanElement>(null);
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };
  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>(MENU_ITEMS)?.focus();
    const outside = (e: Event) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    // Escape while focus is still on the button (the menu takes it on open; a press may have moved it).
    const onEscape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      if (wrap.current?.contains(document.activeElement)) button.current?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', onEscape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', onEscape);
    };
  }, [open]);
  const onKeyDown = (event: KeyboardEvent<HTMLSpanElement>) => {
    const all = [...(menu.current?.querySelectorAll<HTMLElement>(MENU_ITEMS) ?? [])];
    const at = all.indexOf(document.activeElement as HTMLElement);
    const move = (to: number) => {
      event.preventDefault();
      all[(to + all.length) % all.length]?.focus();
    };
    if (event.key === 'ArrowDown') move(at + 1);
    else if (event.key === 'ArrowUp') move(at - 1);
    else if (event.key === 'Home') move(0);
    else if (event.key === 'End') move(all.length - 1);
    else if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }
  };
  const sorted = chooser
    ? [...items].sort(
        (a, b) =>
          Number((b as RouteAction).suggested ?? false) - Number((a as RouteAction).suggested ?? false),
      )
    : items;
  const shown = chooser ? label : text;
  return (
    <span className={cx(fin.menuWrap, calm.menuWrap, !chooser && !text && calm.moreWrap)} ref={wrap}>
      <button
        ref={button}
        type="button"
        className={cx(fin.btn, big ? calm.bigBtn : fin.small, !chooser && !text && calm.moreBtn)}
        aria-expanded={open}
        aria-haspopup="menu"
        {...(chooser ? { 'data-todo-choose': '' } : { 'aria-label': label, 'data-todo-more': '' })}
        disabled={pending}
        onClick={() => setOpen((o) => !o)}
      >
        {shown ?? <Icon icon={Ellipsis} size={18} />}
      </button>
      {open ? (
        <span
          ref={menu}
          className={cx(fin.menu, calm.menu)}
          role="menu"
          aria-label={label}
          onKeyDown={onKeyDown}
        >
          {sorted.map((a) =>
            a.kind === 'open' || a.kind === 'settings' ? (
              <TargetLink
                key={actionKey(a)}
                role="menuitem"
                className={calm.menuLink}
                target={a.kind === 'open' ? a.target : { settingsAdminId: a.administrationId }}
              >
                {actionLabel(a, fmt)}
              </TargetLink>
            ) : (
              <button
                key={actionKey(a)}
                type="button"
                role="menuitem"
                tabIndex={-1}
                {...actionData(a)}
                {...look?.data?.(a)}
                onClick={() => {
                  // Back on the button first, so a form the answer opens gives focus back there when it closes.
                  close(true);
                  onRun(a);
                }}
              >
                {look?.words?.(a, false) ?? actionLabel(a, fmt)}
                {a.kind === 'private' && a.laterNote ? (
                  <span className={calm.menuNote}>{fmt.t('fin.dos.privateLine')}</span>
                ) : null}
              </button>
            ),
          )}
        </span>
      ) : null}
    </span>
  );
}

/** The forms a row's answer may open, one at a time. */
export interface TodoFormState {
  paying: PaysTarget | null;
  answering: FinanceBankLine | null;
  /** The answer the payment's menu offers first. */
  suggested?: AnswerSuggested | null;
  receipting: ReceiptBankLine | null;
  /** The receipt form asks for the line's missing invoice. */
  invoice?: { from: string | null } | null;
  typing: string | null;
}

export const NO_FORM: TodoFormState = { paying: null, answering: null, receipting: null, typing: null };

/** The openers that set one form of `TodoFormState`. */
export function formOpeners(set: (next: TodoFormState) => void): TodoOpeners {
  return {
    onPay: (paying) => set({ ...NO_FORM, paying }),
    onAnswer: (answering, suggested) => set({ ...NO_FORM, answering, suggested: suggested ?? null }),
    onReceipt: (receipting, invoice) => set({ ...NO_FORM, receipting, invoice: invoice ?? null }),
    onType: (typing) => set({ ...NO_FORM, typing }),
  };
}

/** The open form: *Pays an invoice*, the answers to a payment, a receipt to add or to type. */
export function TodoForms({
  burrow,
  admins,
  state,
  fmt,
  onClose,
  onAnswered,
}: {
  burrow: string;
  admins: readonly FinanceAdministration[];
  state: TodoFormState;
  fmt: FinanceFormat;
  onClose: () => void;
  /** A payment's answer came back: the offer for the party's others rides on it. */
  onAnswered?: ((reply: { sameWay?: FinanceSameWay | undefined }) => void) | undefined;
}) {
  const { paying, answering, suggested, receipting, invoice, typing } = state;
  return (
    <>
      {paying ? (
        <PaysItemModal
          burrow={burrow}
          bankLine={paying.bankLine}
          relatedDossier={paying.relatedDossier}
          itemRef={paying.itemRef}
          fmt={fmt}
          onClose={onClose}
        />
      ) : null}
      {answering ? (
        <BankAnswerModal
          burrow={burrow}
          bankLine={answering}
          suggested={suggested ?? null}
          fmt={fmt}
          onClose={onClose}
          onAnswered={onAnswered}
        />
      ) : null}
      {receipting ? (
        <ReceiptModal
          burrow={burrow}
          bankLine={receipting}
          invoice={invoice ?? undefined}
          admin={admins.find((a) => a.id === receipting.administrationId)}
          fmt={fmt}
          onClose={onClose}
        />
      ) : null}
      {typing ? (
        <ReceiptModal burrow={burrow} dossierId={typing} admins={admins} fmt={fmt} onClose={onClose} />
      ) : null}
    </>
  );
}

/**
 * What a row's words need from the screen: the page's words, dates and amounts, the businesses, the assistant's name,
 * what the box speaks, and (before the guards minor) the charts that name a draft's account.
 */
export function useTodoContext(
  burrow: string,
  items: readonly FinanceTodoItem[],
  admins: readonly FinanceAdministration[],
  fmt: FinanceFormat,
): TodoContext & { guardsOn: boolean } {
  const { t } = fmt;
  const { words } = useTheAgent(burrow);
  const protocol = useSessionProtocol();
  const guardsOn = protocolAtLeast(protocol, FINANCE_GUARDS_MINOR);
  // From the Finance guards minor, To do carries each draft's account code and name from the server; a difference with
  // the accountant carries only its account's number, so its business's chart names it.
  const charts = useCharts(burrow, items, guardsOn);
  const accountName = useAccountLabel();
  const accountNumbers = useAccountNumbers();
  return {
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
    accountName,
    accountNumbers,
    privateOn: protocolAtLeast(protocol, FINANCE_PRIVATE_MINOR),
    guardsOn,
    paysItemOn: protocolAtLeast(protocol, FINANCE_PAYS_ITEM_MINOR),
    formsOn: protocolAtLeast(protocol, FINANCE_FORMS_MINOR),
    answersOn: protocolAtLeast(protocol, FINANCE_ANSWERS_MINOR),
    receiptsOn: protocolAtLeast(protocol, FINANCE_RECEIPTS_MINOR),
    deadlinesOn: protocolAtLeast(protocol, FINANCE_DEADLINES_MINOR),
    ratesBeforeStartOn: protocolAtLeast(protocol, FINANCE_RATES_BEFORE_START_MINOR),
    cardOn: protocolAtLeast(protocol, FINANCE_DOCUMENT_GUESSES_MINOR),
  };
}

/**
 * The charts of the businesses whose rows name an account: the ready drafts' (before the guards minor), to name the
 * cost or revenue account of each invoice, and the accountant's differences; read once per business and kept as every
 * other Finance read.
 */
function useCharts(burrow: string, items: readonly FinanceTodoItem[], guardsOn: boolean) {
  const ids = [
    ...new Set(
      items.flatMap((i) =>
        i.difference?.scope === 'account'
          ? [i.difference.administrationId]
          : !guardsOn && i.proposal && i.dossier
            ? [i.proposal.administrationId]
            : [],
      ),
    ),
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
