/**
 * The receipts that ask how they were paid, answered together at the top of To do (a box from
 * `FINANCE_DOCUMENT_GUESSES_MINOR`, its `receiptGroups`): one card per business, “12 receipts · How were they paid?”,
 * listing a few with their shop, day and amount and opening to all of them, where the owner unticks the ones paid
 * another way. *Business card*, *My own money* and *Cash* answer the ticked ones in one tap (`finance.itemAnswers`), each
 * as its own row's answer would; one that changed since is counted and keeps its row. *Business card* waits for the card
 * payment and pairs it when it comes in. The receipts a card stands for leave To do's list and counts, so the counts add
 * one choice per card.
 */
import { useQueryClient } from '@tanstack/react-query';
import { invalidateFinance } from '@whombat/client/query';
import { useSessionProtocol, useWhombat } from '@whombat/client/react';
import type {
  FinanceAdministration,
  FinanceItemAsk,
  FinanceReceiptGroup,
  FinanceTodoCounts,
  ItemAnswerMany,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { FINANCE_DOCUMENT_GUESSES_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { useState } from 'react';
import { cx } from '../../components/cx';
import { useToast } from '../../components/Toast';
import css from './BusinessGroups.module.css';
import type { FinanceFormat } from './format';
import { DossierLink, fin, useRefusalWords } from './parts';

const f = api.finance;

/** Receipts a closed card lists; the rest show when it is opened. */
const SHORT = 3;

/** Whether the box answers receipts in groups and offers *Business card* (a session from the guesses minor). */
export function useReceiptGroupsOn(): boolean {
  return protocolAtLeast(useSessionProtocol(), FINANCE_DOCUMENT_GUESSES_MINOR);
}

/** To do's counts with each receipts' card as one choice: the box leaves the receipts it stands for out of its counts. */
export function withReceiptGroups(
  counts: FinanceTodoCounts | null,
  groups: readonly FinanceReceiptGroup[] | undefined,
): FinanceTodoCounts | null {
  const waiting = groups?.length ?? 0;
  return counts && waiting > 0 ? { ...counts, choice: counts.choice + waiting } : counts;
}

/** The ticked receipts' items as the answer sends them, each with the open amount its card showed. */
export function receiptGroupItems(group: FinanceReceiptGroup, leftOut: ReadonlySet<string>) {
  return group.receipts
    .filter((r) => !leftOut.has(r.dossierId))
    .map((r) => ({
      administrationId: group.administrationId,
      dossierId: r.dossierId,
      itemRef: r.itemRef,
      open: r.open,
    }));
}

export function ReceiptGroups({
  burrow,
  groups,
  admins,
  showBusiness,
  fmt,
}: {
  burrow: string;
  groups: readonly FinanceReceiptGroup[];
  admins: readonly FinanceAdministration[];
  /** Every business's To do: each card names its business. */
  showBusiness: boolean;
  fmt: FinanceFormat;
}) {
  const on = useReceiptGroupsOn();
  if (!on || groups.length === 0) return null;
  return (
    <div className={css.groups} data-receipt-groups="">
      {groups.map((g) => (
        // A group answered in part comes back with fewer receipts: start it afresh.
        <ReceiptGroupCard
          key={`${g.administrationId}|${g.receipts.map((r) => `${r.dossierId}@${r.open}`).join(',')}`}
          burrow={burrow}
          group={g}
          business={showBusiness ? (admins.find((a) => a.id === g.administrationId)?.name ?? null) : null}
          fmt={fmt}
        />
      ))}
    </div>
  );
}

function ReceiptGroupCard({
  burrow,
  group,
  business,
  fmt,
}: {
  burrow: string;
  group: FinanceReceiptGroup;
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
  const { receipts, count } = group;
  const title = tp('fin.rg.title', count);
  const items = receiptGroupItems(group, leftOut);
  const ticked = receipts.filter((r) => !leftOut.has(r.dossierId));
  const shown = open ? receipts : receipts.slice(0, SHORT);
  // Own money books on the owner's account: a receipt whose business can't take it yet says why, and the button waits.
  const blocked = ticked.find((r) => r.ownMoney === null);
  const fuel = ticked.filter((r) => r.ownMoney !== null && r.fuelVat).length;

  const answer = async (to: ItemAnswerMany) => {
    setPending(true);
    setError(null);
    try {
      const result = await client.request(f.itemAnswers, { params: { burrow }, body: { answer: to, items } });
      // The answer is the owner's alone and never waits for an approval: anything else shows the plain failure line.
      if (result.status !== 'ok') throw new Error(result.status);
      const { done, refused } = result.data;
      toast.show(
        [tp('fin.rg.done', done), refused.length > 0 ? tp('fin.rg.refused', refused.length) : null]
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
  const itemWords = (r: FinanceItemAsk) => (
    <>
      {r.counterpartyName ?? t('fin.docs.unnamed')}
      {r.documentDate ? <small>{fmt.day(r.documentDate)}</small> : null}
    </>
  );

  return (
    <section
      className={cx(fin.card, fin.qcard)}
      data-receipt-group={group.administrationId}
      aria-label={title}
    >
      <div className={fin.ch}>
        <div>
          <h3>{title}</h3>
          <small>{[business, t('fin.rg.line')].filter(Boolean).join(' · ')}</small>
        </div>
      </div>
      <ul className={css.list}>
        {shown.map((r) => (
          <li key={r.dossierId} className={css.item} data-receipt-item={r.dossierId}>
            {open ? (
              <label className={css.tick}>
                <input
                  type="checkbox"
                  checked={!leftOut.has(r.dossierId)}
                  disabled={pending}
                  onChange={() => toggle(r.dossierId)}
                />
                <span className={css.itemText}>{itemWords(r)}</span>
              </label>
            ) : (
              <DossierLink id={r.dossierId} className={css.itemText}>
                {itemWords(r)}
              </DossierLink>
            )}
            <span className={css.amt}>{fmt.money(r.open, r.currency)}</span>
          </li>
        ))}
      </ul>
      <div className={css.foot}>
        <button
          type="button"
          className={fin.linkish}
          aria-expanded={open}
          data-receipt-open=""
          onClick={() => setOpen((o) => !o)}
        >
          {open
            ? t('fin.rg.close')
            : receipts.length > SHORT
              ? tp('fin.rg.showAll', receipts.length)
              : t('fin.rg.pick')}
        </button>
        {open ? <span>{t('fin.rg.leaveOut')}</span> : null}
        {leftOut.size > 0 ? (
          <span className={css.ticked} data-receipt-ticked={ticked.length}>
            {t('fin.rg.ticked', { n: ticked.length, total: receipts.length })}
          </span>
        ) : null}
      </div>
      <div className={css.notes}>
        <p>{t('fin.rg.cardNote')}</p>
        {fuel > 0 ? <p data-receipt-fuel={fuel}>{tp('fin.rg.fuelVat', fuel)}</p> : null}
        {blocked?.ownMoneyBlocked ? (
          <p data-receipt-blocked={blocked.ownMoneyBlocked}>
            {t(`fin.item.blocked.${blocked.ownMoneyBlocked}` as never)}
          </p>
        ) : null}
        {count > receipts.length ? <p>{tp('fin.rg.more', count - receipts.length)}</p> : null}
      </div>
      {error ? (
        <p className={css.error} role="alert" data-receipt-error="">
          {words(error)}
        </p>
      ) : ticked.length === 0 ? (
        <p className={css.error} role="status">
          {t('fin.rg.noneTicked')}
        </p>
      ) : null}
      <div className={fin.actionbar}>
        {(['card', 'own_money', 'cash'] as const).map((a) => (
          <button
            key={a}
            type="button"
            className={fin.btn}
            disabled={pending || ticked.length === 0 || (a === 'own_money' && blocked !== undefined)}
            data-receipt-answer={a}
            onClick={() => void answer(a)}
          >
            {t(a === 'card' ? 'fin.rg.card' : a === 'own_money' ? 'fin.rg.own' : 'fin.rg.cash')}
          </button>
        ))}
      </div>
    </section>
  );
}
