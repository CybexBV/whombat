/**
 * A party's waiting payments as one group at the top of To do (Whombat finance.md, “Payment groups and rules”): a card
 * per group from the box's `paymentGroups` (“Voorbeeld Telecom · 14 payments · €840 · Jan–Nov”), with what Whombat
 * knows of the party (its rule's or last answer, an invoice it sends). One answer answers the group: the party's last
 * answer in one press when nothing more is to be picked, else the answer menu for the newest payment, sent for every
 * payment still ticked (`finance.bankAnswerGroup`); the ones it couldn't answer are named with why. “Also for new
 * payments from {party}” keeps the answer as the owner's rule: on a group of money out, and for money in in the answer
 * dialog beside an answer that can be one.
 *
 * Under the groups' section, two quiet lines: what the owner's rules booked lately, opening the list with *Undo* per payment
 * (`finance.bankRuleBooked`, `finance.bankRuleUndo`), and the payments that wait two weeks for their invoice.
 */
import { attemptKeys } from '@whombat/client/finance';
import { groupAnswerTarget, groupName, groupOneTap, groupSuggestion } from '@whombat/client/finance/payments';
import { useFinanceChange, useFinanceRuleBooked } from '@whombat/client/finance/react';
import { useSessionProtocol } from '@whombat/client/react';
import type {
  FinanceAdministration,
  FinanceBankAnswerGroupDone,
  FinanceInvoiceWaits,
  FinancePaymentGroup,
  FinanceRuleBooked,
  FinanceRuleBooking,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { bankLineName } from '@whombat/core/finance';
import { FINANCE_PAYMENT_RULES_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { useToast } from '../../components/Toast';
import { useAccountLabel } from './accountNames';
import { BankAnswerModal } from './BankAnswerModal';
import type { FinanceFormat } from './format';
import css from './PaymentGroups.module.css';
import { FinanceModal, fin, Notice, Refusal, today } from './parts';
import {
  answerName,
  cardMomentWords,
  groupTitle,
  type PaymentWords,
  paymentHintWords,
  paymentWords,
  sureBookedWords,
} from './paymentRulesModel';
import { RememberRule } from './RememberRule';
import type { TodoCardProps } from './TodoTab';

const f = api.finance;

/** Payments a closed card lists; the rest show when it is opened. */
const SHORT = 3;

/** Whether the box groups payments and keeps the owner's rules (a session from `FINANCE_PAYMENT_RULES_MINOR`). */
export function usePaymentRulesOn(): boolean {
  return protocolAtLeast(useSessionProtocol(), FINANCE_PAYMENT_RULES_MINOR);
}

/**
 * The groups' cards for To do's folded *Payments* section (`PaymentGroupCards` in `TodoTab.tsx`), with what a group's
 * answer left in To do said above them until closed.
 */
export function PaymentGroupList({
  burrow,
  admins,
  groups,
  showBusiness,
  fmt,
}: {
  burrow: string;
  admins: readonly FinanceAdministration[];
  groups: readonly FinancePaymentGroup[];
  /** Every business's To do with more than one business: each card names its business. */
  showBusiness: boolean;
  fmt: FinanceFormat;
}) {
  // What a group's answer left in To do stays said until closed: the group comes back smaller, or as rows.
  const [told, setTold] = useState<readonly Told[]>([]);
  if (groups.length === 0 && told.length === 0) return null;
  return (
    <div className={css.groups} data-payment-groups="">
      {told.map((one) => (
        <Refused
          key={one.at}
          told={one}
          fmt={fmt}
          onClose={() => setTold((was) => was.filter((x) => x.at !== one.at))}
        />
      ))}
      {groups.map((g) => (
        // A group answered in part comes back with the same key and fewer payments: start it afresh.
        <PaymentGroupCard
          key={`${g.key}|${g.lines.map((l) => l.id).join(',')}`}
          burrow={burrow}
          group={g}
          business={showBusiness ? businessName(admins, g.administrationId) : null}
          forBusiness={businessName(admins, g.administrationId)}
          fmt={fmt}
          onTold={(one) => setTold((was) => [...was, one])}
        />
      ))}
    </div>
  );
}

/** Two quiet lines under the payments: what the owner's rules booked lately, and the payments that wait for invoices. */
export function PaymentQuietLines({
  burrow,
  search,
  first,
  fmt,
}: Pick<TodoCardProps, 'burrow' | 'search' | 'first' | 'fmt'>) {
  const on = usePaymentRulesOn();
  const quiet = on && !search.reason && !search.only && !search.needs;
  const ruleBooked = quiet ? first.find((p) => p.ruleBooked)?.ruleBooked : undefined;
  const waits = quiet ? first.find((p) => p.invoiceWaits)?.invoiceWaits : undefined;
  if (!ruleBooked && !waits?.waiting) return null;
  return (
    <div className={css.groups} data-payment-quiet="">
      {ruleBooked ? (
        <RuleBookedLine burrow={burrow} booked={ruleBooked} admin={search.admin} fmt={fmt} />
      ) : null}
      {waits && waits.waiting > 0 ? <InvoiceWaitsLine waits={waits} fmt={fmt} /> : null}
    </div>
  );
}

/** A group's answer that left payments in To do: the group's words then, and why each wasn't answered. */
interface Told {
  at: number;
  title: string;
  result: FinanceBankAnswerGroupDone;
  lineOf: ReadonlyMap<string, FinancePaymentGroup['lines'][number]>;
  currency: string;
}

const businessName = (admins: readonly FinanceAdministration[], id: string) =>
  admins.find((a) => a.id === id)?.name ?? null;

function PaymentGroupCard({
  burrow,
  group,
  business,
  forBusiness,
  fmt,
  onTold,
}: {
  burrow: string;
  group: FinancePaymentGroup;
  /** The business, when To do shows more than one. */
  business: string | null;
  /** The business by name, for an answer that names it (“Money between me and {business}”). */
  forBusiness: string | null;
  fmt: FinanceFormat;
  onTold: (told: Told) => void;
}) {
  const { t, tp } = fmt;
  const w = paymentWords(fmt, useAccountLabel());
  const toast = useToast();
  const send = useFinanceChange(burrow, f.bankAnswerGroup);
  const [open, setOpen] = useState(false);
  const [leftOut, setLeftOut] = useState<ReadonlySet<string>>(new Set());
  const [remember, setRemember] = useState(false);
  const [menu, setMenu] = useState(false);
  const { lines } = group;
  const title = groupTitle(group, w);
  const hints = paymentHintWords(group.hint, today(), w, forBusiness);
  const suggestion = groupSuggestion(group.hint);
  // The party's answer in one press, for the payments still ticked; the phone's group card sends the same.
  const oneTap = groupOneTap(group, leftOut, remember);
  const target = groupAnswerTarget(group, leftOut);
  const shown = open ? lines : lines.slice(-SHORT);
  const lineWords = (l: (typeof lines)[number]) =>
    l.description ? (cardMomentWords(l.description, l.bookingDate, w) ?? l.description) : null;
  const named = groupName(group);

  const done = (result: FinanceBankAnswerGroupDone) => {
    if (result.refused.length > 0)
      onTold({
        at: Date.now(),
        title,
        result,
        lineOf: new Map(lines.map((l) => [l.id, l])),
        currency: group.currency,
      });
    else toast.show(tp('fin.pr.done', result.done));
  };
  const answerNow = () => {
    if (!oneTap || send.isPending) return;
    send.mutate(
      { params: { bankLineId: oneTap.bankLineId }, body: oneTap.body },
      {
        onSuccess: (result) => {
          if (result.rule)
            toast.show(named ? t('fin.pr.ruleSaved', { name: named }) : t('fin.pr.ruleSavedNoName'));
          // Ticked beside an answer that can't be a rule (Decide later): answered, and new payments still ask.
          else if (remember && !oneTap.remember) toast.show(t('fin.pr.notRemembered'));
          done(result);
        },
      },
    );
  };
  const toggle = (id: string) =>
    setLeftOut((was) => {
      const next = new Set(was);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <section
      className={cx(fin.card, fin.qcard)}
      data-payment-group={group.key}
      data-group-direction={group.direction}
      aria-label={title}
    >
      <div className={fin.ch}>
        <div>
          <h3>{title}</h3>
          {/* “Untick …” only while the ticks show. */}
          <small>
            {[business, open ? `${t('fin.pr.groupLine')} ${t('fin.pr.untick')}` : t('fin.pr.groupLine')]
              .filter(Boolean)
              .join(' · ')}
          </small>
          {hints.map((h) => (
            <small key={h} className={css.hint} data-payment-hint="">
              {h}
            </small>
          ))}
        </div>
      </div>
      <ul className={css.list}>
        {shown.map((l) => (
          <li key={l.id} className={css.item} data-group-line={l.id}>
            {open ? (
              <label className={css.tick}>
                <input
                  type="checkbox"
                  checked={!leftOut.has(l.id)}
                  disabled={send.isPending}
                  onChange={() => toggle(l.id)}
                />
                <span className={css.itemText}>
                  {fmt.dayShort(l.bookingDate)}
                  {lineWords(l) ? <small>{lineWords(l)}</small> : null}
                </span>
              </label>
            ) : (
              <span className={css.itemText}>
                {fmt.dayShort(l.bookingDate)}
                {lineWords(l) ? <small>{lineWords(l)}</small> : null}
              </span>
            )}
            <span className={css.amt}>{fmt.money(l.amount, group.currency)}</span>
          </li>
        ))}
      </ul>
      <div className={css.foot}>
        <button
          type="button"
          className={fin.linkish}
          aria-expanded={open}
          data-group-open=""
          onClick={() => setOpen((o) => !o)}
        >
          {open
            ? t('fin.pr.close')
            : lines.length > SHORT
              ? tp('fin.pr.showAll', lines.length)
              : t('fin.pr.pick')}
        </button>
        {leftOut.size > 0 ? (
          <span className={css.ticked} data-group-ticked={target?.bankLineIds.length ?? 0}>
            {t('fin.pr.ticked', { n: target?.bankLineIds.length ?? 0, total: lines.length })}
          </span>
        ) : null}
      </div>
      {send.error ? (
        <div className={css.error}>
          <Refusal error={send.error} />
        </div>
      ) : !target ? (
        <p className={css.error} role="status">
          {t('fin.pr.noneTicked')}
        </p>
      ) : null}
      {/* Money in from a customer can't be kept as a rule: the card offers the tick for money out only, and the answer
          dialog has it beside an answer that can be one. */}
      {group.direction === 'out' ? (
        <RememberRule
          name={named}
          checked={remember}
          disabled={send.isPending}
          fmt={fmt}
          onChange={setRemember}
        />
      ) : null}
      <div className={fin.actionbar}>
        {oneTap ? (
          <button
            type="button"
            className={cx(fin.btn, fin.suggested)}
            disabled={send.isPending}
            data-group-answer={oneTap.suggestion.answer.answer}
            onClick={answerNow}
          >
            {answerName(
              oneTap.suggestion.answer,
              oneTap.suggestion.accountName,
              w.t,
              w.accountName,
              forBusiness,
            )}
          </button>
        ) : null}
        <button
          type="button"
          className={fin.btn}
          disabled={send.isPending || !target}
          data-group-menu=""
          onClick={() => setMenu(true)}
        >
          {oneTap ? t('fin.ans.action') : tp('fin.pr.answerAll', target?.bankLineIds.length ?? 1)}
        </button>
      </div>
      {menu && target ? (
        <BankAnswerModal
          burrow={burrow}
          bankLine={target.line}
          fmt={fmt}
          suggested={suggestion?.answer ?? null}
          rememberAtFirst={remember}
          group={{ bankLineIds: target.bankLineIds, onDone: done }}
          onClose={() => setMenu(false)}
        />
      ) : null}
    </section>
  );
}

/** The payments a group's answer left in To do, each by its day and amount, with why. */
function Refused({ told, fmt, onClose }: { told: Told; fmt: FinanceFormat; onClose: () => void }) {
  const { t, tp } = fmt;
  const { result, lineOf, currency } = told;
  return (
    <section
      className={cx(fin.card, fin.qcard)}
      aria-label={told.title}
      data-group-refused={result.refused.length}
    >
      <div className={fin.ch}>
        <div>
          <h3>{told.title}</h3>
          {result.done > 0 ? <small>{tp('fin.pr.done', result.done)}</small> : null}
        </div>
      </div>
      <div className={css.refused} role="status">
        <p>{tp('fin.pr.refusedHead', result.refused.length)}</p>
        <ul>
          {result.refused.map((r) => {
            const l = lineOf.get(r.bankLineId);
            return (
              <li key={r.bankLineId} data-refused-line={r.bankLineId} data-refused-why={r.reason ?? r.code}>
                {t('fin.pr.refusedRow', {
                  day: l ? fmt.dayShort(l.bookingDate) : '',
                  amount: l ? fmt.money(l.amount, currency) : '',
                  why: t(`fin.pr.why.${r.reason ?? r.code}` as never),
                })}
              </li>
            );
          })}
        </ul>
      </div>
      <div className={fin.actionbar}>
        <button type="button" className={fin.btn} data-group-refused-close="" onClick={onClose}>
          {t('fin.close')}
        </button>
      </div>
    </section>
  );
}

/**
 * “Your rules booked 14 payments since 6 Nov · See them”: the last 30 days' count, which opens everything they booked,
 * newest first, so a booking whose month is still open keeps its Undo however long ago it was. When some of them are
 * payments Whombat paired with their invoice or tax payments it booked on their sure answer, the line says Whombat
 * booked them by itself.
 */
function RuleBookedLine({
  burrow,
  booked,
  admin,
  fmt,
}: {
  burrow: string;
  booked: FinanceRuleBooked;
  admin: string | undefined;
  fmt: FinanceFormat;
}) {
  const { tp } = fmt;
  const [open, setOpen] = useState(false);
  return (
    <p className={css.quiet} data-rule-booked={booked.count}>
      <span>
        {tp(booked.paired || booked.sure ? 'fin.pr.selfBooked' : 'fin.pr.ruleBooked', booked.count, {
          day: fmt.dayShort(booked.since),
        })}
      </span>
      <button type="button" className={fin.linkish} data-rule-booked-open="" onClick={() => setOpen(true)}>
        {tp('fin.pr.seeThem', booked.count)}
      </button>
      {open ? (
        <RuleBookedModal burrow={burrow} admin={admin} fmt={fmt} onClose={() => setOpen(false)} />
      ) : null}
    </p>
  );
}

/**
 * Everything Whombat booked by itself (the rules' answers, the payments it paired with their invoice and the tax
 * payments it booked on their sure answer), newest first, a page at a time, each with *Undo* while its month is open.
 */
export function RuleBookedModal({
  burrow,
  admin,
  fmt,
  onClose,
}: {
  burrow: string;
  /** The business To do shows, when one. */
  admin?: string | undefined;
  fmt: FinanceFormat;
  onClose: () => void;
}) {
  const { t } = fmt;
  const w = paymentWords(fmt, useAccountLabel());
  const toast = useToast();
  const read = useFinanceRuleBooked(burrow, admin && admin !== 'staging' ? { administrationId: admin } : {});
  const undo = useFinanceChange(burrow, f.bankRuleUndo);
  const keys = useRef(attemptKeys()).current;
  const [busy, setBusy] = useState<string | null>(null);
  const bookings = read.pages.flatMap((p) => p.bookings);
  const takeBack = (b: FinanceRuleBooking) => {
    setBusy(b.proposalId);
    undo.mutate(
      { params: { proposalId: b.proposalId }, body: { idempotencyKey: keys.for(b.proposalId) } },
      {
        onSuccess: () => {
          keys.done();
          toast.show(t('fin.pr.undoDone'));
        },
        onSettled: () => setBusy(null),
      },
    );
  };
  return (
    <FinanceModal title={t('fin.pr.bookedTitle')} onClose={onClose} width="md">
      <p className={fin.quiet}>{t('fin.pr.bookedLine')}</p>
      <Refusal error={undo.error ?? read.error} />
      {!read.loaded && !read.error ? (
        <p className={fin.paysEmpty} role="status">
          {t('fin.ans.loading')}
        </p>
      ) : bookings.length === 0 ? (
        <p className={fin.paysEmpty} role="status" data-rule-booked-empty="">
          {t('fin.pr.bookedEmpty')}
        </p>
      ) : (
        <ul className={cx(css.list, css.booked)} data-rule-booked-list="">
          {bookings.map((b) => (
            <li key={b.proposalId} className={css.item} data-rule-booking={b.proposalId}>
              <span className={css.itemText}>
                {[bankLineName(b.bankLine) ?? t('fin.bank.unknownWho'), bookingWhat(b, w)].join(' · ')}
                <small>{fmt.dayShort(b.bankLine.bookingDate)}</small>
              </span>
              <span className={css.amt}>{fmt.money(b.bankLine.amount, b.bankLine.currency)}</span>
              {b.undone ? (
                <span className={css.when}>{t('fin.pr.undone')}</span>
              ) : b.canUndo ? (
                <button
                  type="button"
                  className={cx(fin.btn, fin.small)}
                  disabled={busy !== null}
                  data-rule-undo={b.proposalId}
                  onClick={() => takeBack(b)}
                >
                  {t('fin.pr.undo')}
                </button>
              ) : (
                <span className={css.when}>{t('fin.pr.closedMonth')}</span>
              )}
            </li>
          ))}
        </ul>
      )}
      {read.hasMore ? (
        <div className={cx(fin.row, fin.center)}>
          <button
            type="button"
            className={fin.linkish}
            data-rule-booked-more=""
            disabled={read.busy}
            onClick={read.more}
          >
            {t('fin.showMore')}
          </button>
        </div>
      ) : null}
      <div className={fin.modalActions}>
        <button type="button" className={fin.btn} onClick={onClose}>
          {t('fin.close')}
        </button>
      </div>
    </FinanceModal>
  );
}

/** “3 payments wait for their invoice · See them”: the payments, each with the day it asks. */
function InvoiceWaitsLine({ waits, fmt }: { waits: FinanceInvoiceWaits; fmt: FinanceFormat }) {
  const { t, tp } = fmt;
  const [open, setOpen] = useState(false);
  return (
    <div className={css.waits} data-invoice-waits={waits.waiting}>
      <p className={css.quiet}>
        <span>{tp('fin.pr.waits', waits.waiting)}</span>
        <button
          type="button"
          className={fin.linkish}
          aria-expanded={open}
          data-invoice-waits-open=""
          onClick={() => setOpen((o) => !o)}
        >
          {open ? t('fin.pr.hide') : tp('fin.pr.seeThem', waits.waiting)}
        </button>
      </p>
      {open ? (
        <section className={fin.card}>
          <div className={css.notes}>
            <Notice>{t('fin.pr.waitsLine')}</Notice>
          </div>
          <ul className={css.list}>
            {waits.lines.map((w) => (
              <li key={w.bankLine.id} className={css.item} data-invoice-wait={w.bankLine.id}>
                <span className={css.itemText}>
                  {w.name}
                  <small>{fmt.dayShort(w.bankLine.bookingDate)}</small>
                </span>
                <span className={css.amt}>{fmt.money(w.bankLine.amount, w.bankLine.currency)}</span>
                <span className={css.when}>{t('fin.pr.asksOn', { day: fmt.dayShort(w.asksOn) })}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

/** What a booking was: the rule's answer, the invoice Whombat paired the payment with, or the tax it booked it as. */
function bookingWhat(b: FinanceRuleBooking, w: PaymentWords): string {
  if (b.sure) return sureBookedWords(b.sure, w);
  if (b.paired) {
    return b.paired.invoiceNumber
      ? w.t('fin.pr.paired', { number: b.paired.invoiceNumber })
      : w.t('fin.pr.pairedNoNumber');
  }
  return b.answer ? answerName(b.answer, b.accountName, w.t, w.accountName) : w.t('fin.pr.pairedNoNumber');
}
