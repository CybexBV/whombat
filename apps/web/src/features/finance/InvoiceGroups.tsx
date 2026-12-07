/**
 * A supplier's invoices that ask how they were paid, answered together on To do (a box from
 * `FINANCE_INVOICE_GROUPS_MINOR`, its `invoiceGroups`): one card per supplier and business, “Voorbeeld Hosting · 7 invoices · €… ·
 * Jan–Jul”, a plain line that their payments aren't in the business's bank statements, a few of them by number, day and
 * amount, opening to all of them, where the owner unticks the ones paid another way. *Paid with my own money*, the
 * business's cash (only where it has a cash box) and *Not paid yet* answer the ticked ones in one press
 * (`finance.itemAnswers`), each as its own row's answer would; one that changed since is named and keeps its row. The
 * invoices a card stands for leave To do's list and counts, so the counts add one choice per card (`todoCountsShown`).
 */
import { useQueryClient } from '@tanstack/react-query';
import { groupMonths } from '@whombat/client/finance/payments';
import {
  type InvoiceGroupAnswer,
  invoiceGroupAnswers,
  invoiceGroupEntryKey,
  invoiceGroupFacts,
  invoiceGroupItems,
} from '@whombat/client/finance/review';
import { invalidateFinance } from '@whombat/client/query';
import { useSessionProtocol, useWhombat } from '@whombat/client/react';
import type { FinanceAdministration, FinanceInvoiceGroup, FinanceItemAsk } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { FINANCE_INVOICE_GROUPS_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { useState } from 'react';
import { cx } from '../../components/cx';
import { useToast } from '../../components/Toast';
import css from './BusinessGroups.module.css';
import type { FinanceFormat } from './format';
import { DossierLink, fin, useRefusalWords } from './parts';

const f = api.finance;

/** Invoices a closed card lists; the rest show when it is opened. */
const SHORT = 3;

/** Whether the box asks a supplier's invoices together (a session from the invoice-groups minor). */
export function useInvoiceGroupsOn(): boolean {
  return protocolAtLeast(useSessionProtocol(), FINANCE_INVOICE_GROUPS_MINOR);
}

/** An answer's button words: the names an invoice's own question gives them. */
const ANSWER_WORDS: Record<
  InvoiceGroupAnswer['answer'],
  'fin.item.ownMoney' | 'fin.item.cash' | 'fin.item.notPaidYet'
> = {
  own_money: 'fin.item.ownMoney',
  cash: 'fin.item.cash',
  later: 'fin.item.notPaidYet',
};

export function InvoiceGroups({
  burrow,
  groups,
  admins,
  fmt,
}: {
  burrow: string;
  groups: readonly FinanceInvoiceGroup[];
  admins: readonly FinanceAdministration[];
  fmt: FinanceFormat;
}) {
  const on = useInvoiceGroupsOn();
  if (!on || groups.length === 0) return null;
  return (
    <div className={css.groups} data-invoice-groups="">
      {groups.map((g) => (
        // A card answered in part comes back with fewer invoices: start it afresh.
        <InvoiceGroupCard
          key={`${invoiceGroupEntryKey(g)}|${g.invoices.map((i) => `${i.dossierId}@${i.open}`).join(',')}`}
          burrow={burrow}
          group={g}
          business={admins.find((a) => a.id === g.administrationId)?.name ?? null}
          fmt={fmt}
        />
      ))}
    </div>
  );
}

/** How the card names one invoice: its number, else its day. */
function invoiceName(i: Pick<FinanceItemAsk, 'invoiceNumber' | 'documentDate'>, fmt: FinanceFormat): string {
  return i.invoiceNumber ?? (i.documentDate ? fmt.day(i.documentDate) : fmt.t('fin.docs.unnamed'));
}

function InvoiceGroupCard({
  burrow,
  group,
  business,
  fmt,
}: {
  burrow: string;
  group: FinanceInvoiceGroup;
  business: string | null;
  fmt: FinanceFormat;
}) {
  const { t, tp } = fmt;
  const { client } = useWhombat();
  const qc = useQueryClient();
  const toast = useToast();
  const words = useRefusalWords();
  const [open, setOpen] = useState(false);
  const [leftOut, setLeftOut] = useState<ReadonlySet<string>>(new Set());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const { invoices, count } = group;
  const facts = invoiceGroupFacts(group);
  const named = { name: group.name ?? t('fin.docs.unnamed'), total: fmt.money(facts.total, facts.currency) };
  const title =
    facts.from && facts.to
      ? tp('fin.ig.title', count, { ...named, months: groupMonths(facts.from, facts.to, fmt) })
      : tp('fin.ig.titleNoDays', count, named);
  const items = invoiceGroupItems(group, leftOut);
  const ticked = invoices.filter((i) => !leftOut.has(i.dossierId));
  const answers = invoiceGroupAnswers(ticked);
  const shown = open ? invoices : invoices.slice(0, SHORT);
  // Own money books on the owner's account: a business that can't take it yet says why, and the button waits.
  const blocked = ticked.find((i) => i.ownMoney === null);

  const answer = async (to: InvoiceGroupAnswer['answer']) => {
    setPending(true);
    setError(null);
    try {
      const result = await client.request(f.itemAnswers, { params: { burrow }, body: { answer: to, items } });
      // The answer is the owner's alone and never waits for an approval: anything else shows the plain failure line.
      if (result.status !== 'ok') throw new Error(result.status);
      const { done, refused } = result.data;
      const named = refused.flatMap((r) => {
        const invoice = invoices.find((i) => i.dossierId === r.dossierId);
        return invoice ? [invoiceName(invoice, fmt)] : [];
      });
      toast.show(
        [
          done > 0 ? tp(to === 'later' ? 'fin.ig.laterDone' : 'fin.ig.done', done) : null,
          refused.length > 0 ? tp('fin.ig.refused', refused.length, { names: named.join(', ') }) : null,
        ]
          .filter(Boolean)
          .join(' '),
      );
    } catch (e) {
      setError(e);
    } finally {
      setPending(false);
      invalidateFinance(qc);
    }
  };

  const toggle = (id: string) =>
    setLeftOut((was) => {
      const next = new Set(was);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const itemWords = (i: FinanceItemAsk) => (
    <>
      {invoiceName(i, fmt)}
      {i.invoiceNumber && i.documentDate ? <small>{fmt.day(i.documentDate)}</small> : null}
    </>
  );

  return (
    <section
      className={cx(fin.card, fin.qcard)}
      data-invoice-group={invoiceGroupEntryKey(group)}
      aria-label={title}
    >
      <div className={fin.ch}>
        <div>
          <h3>{title}</h3>
          <small>{business ? t('fin.ig.line', { business }) : t('fin.ig.lineNoName')}</small>
        </div>
      </div>
      <ul className={css.list}>
        {shown.map((i) => (
          <li key={i.dossierId} className={css.item} data-invoice-item={i.dossierId}>
            {open ? (
              <label className={css.tick}>
                <input
                  type="checkbox"
                  checked={!leftOut.has(i.dossierId)}
                  disabled={pending}
                  onChange={() => toggle(i.dossierId)}
                />
                <span className={css.itemText}>{itemWords(i)}</span>
              </label>
            ) : (
              <DossierLink id={i.dossierId} className={css.itemText}>
                {itemWords(i)}
              </DossierLink>
            )}
            <span className={css.amt}>{fmt.money(i.open, i.currency)}</span>
          </li>
        ))}
      </ul>
      <div className={css.foot}>
        <button
          type="button"
          className={fin.linkish}
          aria-expanded={open}
          data-invoice-open=""
          onClick={() => setOpen((o) => !o)}
        >
          {open
            ? t('fin.rg.close')
            : invoices.length > SHORT
              ? tp('fin.ig.showAll', invoices.length)
              : t('fin.rg.pick')}
        </button>
        {open ? <span>{t('fin.rg.leaveOut')}</span> : null}
        {leftOut.size > 0 ? (
          <span className={css.ticked} data-invoice-ticked={ticked.length}>
            {t('fin.rg.ticked', { n: ticked.length, total: invoices.length })}
          </span>
        ) : null}
      </div>
      <div className={css.notes}>
        <p>{t('fin.ig.laterNote')}</p>
        {blocked?.ownMoneyBlocked ? (
          <p data-invoice-blocked={blocked.ownMoneyBlocked}>
            {t(`fin.item.blocked.${blocked.ownMoneyBlocked}` as never)}
          </p>
        ) : null}
      </div>
      {error ? (
        <p className={css.error} role="alert" data-invoice-error="">
          {words(error)}
        </p>
      ) : ticked.length === 0 ? (
        <p className={css.error} role="status">
          {t('fin.ig.noneTicked')}
        </p>
      ) : null}
      <div className={fin.actionbar}>
        {answers.map((a) => (
          <button
            key={a.answer}
            type="button"
            className={fin.btn}
            disabled={pending || ticked.length === 0 || a.disabled === true}
            data-invoice-answer={a.answer}
            onClick={() => void answer(a.answer)}
          >
            {t(ANSWER_WORDS[a.answer])}
          </button>
        ))}
      </div>
    </section>
  );
}
