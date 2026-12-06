/**
 * To do → Suppliers (session minor 90): one card per supplier and business whose invoices wait on the suspense account
 * because Finance doesn't know what they are for, instead of one row per invoice. The card offers a few plain choices,
 * *Something else…* (an account of the chart) and *Let my accountant decide*, and says what the choice does before it
 * is used. A choice made for the same supplier in another business starts selected, but only the owner's press uses it.
 * After a choice the card stays, showing it, until something is booked with it; until then *Change* can make another.
 */

import { useFinanceChange, useFinanceChart } from '@whombat/client/finance/react';
import { useSessionProtocol } from '@whombat/client/react';
import type {
  FinanceAdministration,
  FinanceSupplierCard,
  FinanceTodoCounts,
  SupplierChoiceKey,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { fitsSupplierAccount, supplierAccountOpen } from '@whombat/core/finance';
import { FINANCE_SUPPLIER_CHOICE_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { useId, useState } from 'react';
import { cx } from '../../components/cx';
import { useToast } from '../../components/Toast';
import { useAccountLabel } from './accountNames';
import type { FinanceFormat } from './format';
import { ChartCut, fin, PlainSelect, useRefusalWords } from './parts';
import css from './SupplierCards.module.css';

const f = api.finance;

/** Whether the box shows supplier cards in To do (a session from `FINANCE_SUPPLIER_CHOICE_MINOR`). */
export function useSupplierCardsOn(): boolean {
  return protocolAtLeast(useSessionProtocol(), FINANCE_SUPPLIER_CHOICE_MINOR);
}

/**
 * To do's counts with each card still waiting for its first choice as one choice: the drafts it covers are left out of
 * the box's counts, so without it the tab and the overview's bar would say nothing waits.
 */
export function withSupplierCards(
  counts: FinanceTodoCounts | null,
  cards: readonly FinanceSupplierCard[] | undefined,
): FinanceTodoCounts | null {
  const waiting = cards?.filter((c) => c.chosen === null).length ?? 0;
  return counts && waiting > 0 ? { ...counts, choice: counts.choice + waiting } : counts;
}

export function SupplierCards({
  burrow,
  cards,
  admins,
  showBusiness,
  fmt,
}: {
  burrow: string;
  cards: readonly FinanceSupplierCard[];
  admins: readonly FinanceAdministration[];
  /** Every business's To do: each card names its business. */
  showBusiness: boolean;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  if (cards.length === 0) return null;
  const title = t('fin.sup.title');
  return (
    <section aria-label={title} data-todo-group="suppliers" className={fin.group}>
      <div className={fin.sec}>
        <h2>{title}</h2>
        <span>{t('fin.sup.line')}</span>
      </div>
      {cards.map((card) => (
        <SupplierCard
          key={`${card.administrationId}|${card.counterpartyId}`}
          burrow={burrow}
          card={card}
          business={showBusiness ? (admins.find((a) => a.id === card.administrationId)?.name ?? null) : null}
          fmt={fmt}
        />
      ))}
    </section>
  );
}

export function SupplierCard({
  burrow,
  card,
  business,
  fmt,
}: {
  burrow: string;
  card: FinanceSupplierCard;
  business: string | null;
  fmt: FinanceFormat;
}) {
  const { t, tp } = fmt;
  const toast = useToast();
  const words = useRefusalWords();
  const selectId = useId();
  const accountLabel = useAccountLabel();
  const change = useFinanceChange(burrow, f.supplierChoice);
  // Choosing again after a choice: the choices show, starting at the one made.
  const [changing, setChanging] = useState(false);
  const [picked, setPicked] = useState<SupplierChoiceKey | null>(null);
  const [account, setAccount] = useState<string | null>(null);
  const choosing = card.chosen === null || changing;
  const selected = picked ?? card.chosen?.choice ?? card.suggested;
  const chart = useFinanceChart(burrow, choosing && selected === 'other' ? card.administrationId : null);
  // Only what the box takes: a cost or asset account without a role, open on every day the card's drafts book on.
  const fitting = (chart.data?.accounts ?? []).filter(
    (a) => fitsSupplierAccount(a) && supplierAccountOpen(a, [card.firstDay, card.lastDay]),
  );
  const otherCode =
    account ??
    (card.chosen?.choice === 'other' ? card.chosen.accountCode : null) ??
    card.suggestedAccountCode ??
    '';
  const otherAccount = fitting.find((a) => a.code === otherCode) ?? null;
  const option = selected ? card.options.find((o) => o.choice === selected) : undefined;
  // Account numbers stay out of sight unless this browser shows them (`accountNames.ts`).
  const label = (code: string | null, name: string) => (code ? accountLabel({ code, name }) : name);

  const effect =
    selected === 'other'
      ? otherAccount
        ? tp('fin.sup.gets', card.documents, { account: label(otherAccount.code, otherAccount.name) })
        : null
      : selected === 'for_accountant' && option
        ? tp('fin.sup.forAccountant', card.documents, {
            account: label(option.accountCode, option.accountName),
          })
        : option
          ? tp(option.accountCode ? 'fin.sup.gets' : 'fin.sup.getsNew', card.documents, {
              account: label(option.accountCode, option.accountName),
            })
          : null;
  const ready = selected !== null && (selected !== 'other' || otherAccount !== null);
  // Changing to the choice already made does nothing.
  const same =
    changing &&
    selected === card.chosen?.choice &&
    (selected !== 'other' || otherCode === card.chosen?.accountCode);

  const apply = () => {
    if (!selected || !ready) return;
    change.mutate(
      {
        params: { counterpartyId: card.counterpartyId },
        body: {
          administrationId: card.administrationId,
          choice: selected,
          expected: card.chosen ? { choice: card.chosen.choice, accountCode: card.chosen.accountCode } : null,
          ...(selected === 'other' && otherAccount ? { accountCode: otherAccount.code } : {}),
        },
      },
      {
        onSuccess: (done) => {
          setChanging(false);
          setPicked(null);
          setAccount(null);
          // A change to a choice on the same account drafts nothing again: it is only saved.
          if (done.redrafted === 0) {
            toast.show(t('fin.sup.saved'));
            return;
          }
          const parts = [tp('fin.sup.done', done.redrafted)];
          if (done.ready > 0) parts.push(tp('fin.sup.doneReady', done.ready));
          toast.show(parts.join(' '));
        },
      },
    );
  };

  const chosenName = card.chosen ? t(`fin.sup.c.${card.chosen.choice}` as never) : '';
  const chosenAccount =
    card.chosen?.accountName != null ? label(card.chosen.accountCode, card.chosen.accountName) : null;

  return (
    <div
      className={cx(fin.card, css.card)}
      data-supplier-card={`${card.administrationId}:${card.counterpartyId}`}
      data-supplier-chosen={card.chosen?.choice ?? ''}
    >
      <div className={css.head}>
        <span className={css.name}>{card.name}</span>
        <span className={css.meta}>
          {[
            tp('fin.sup.count', card.documents),
            // Payments of these invoices wait under the card, not as rows of their own.
            ...(card.payments ? [tp('fin.sup.paymentsWait', card.payments)] : []),
            ...(choosing ? [t('fin.sup.ask')] : []),
          ].join(' · ')}
        </span>
        {business ? <span className={css.business}>{business}</span> : null}
      </div>
      {choosing ? (
        <>
          {/* biome-ignore lint/a11y/useSemanticElements: choice buttons, not form fields */}
          <div className={css.choices} role="group" aria-label={t('fin.sup.ask')}>
            {[...card.options.map((o) => o.choice), 'other' as const]
              .sort((a, b) => order(a) - order(b))
              .map((choice) => (
                <button
                  key={choice}
                  type="button"
                  className={css.choice}
                  aria-pressed={selected === choice}
                  data-supplier-choice={choice}
                  disabled={change.isPending}
                  onClick={() => setPicked(choice)}
                >
                  {t(`fin.sup.c.${choice}` as never)}
                </button>
              ))}
          </div>
          {!picked && !card.chosen && card.suggested ? (
            <p className={css.hint} data-supplier-suggested={card.suggested}>
              {t('fin.sup.suggested')}
            </p>
          ) : null}
          {selected === 'other' ? (
            <div className={cx(fin.fld, css.pick)}>
              <label htmlFor={selectId}>{t('fin.sup.account')}</label>
              <PlainSelect
                id={selectId}
                label={t('fin.sup.account')}
                value={otherAccount?.code ?? ''}
                onChange={setAccount}
                options={[
                  ...(otherAccount ? [] : [{ value: '', label: t('fin.sup.pick') }]),
                  ...fitting.map((a) => ({ value: a.code, label: accountLabel(a) })),
                ]}
              />
              <ChartCut chart={chart.data} />
            </div>
          ) : null}
          <div className={css.foot}>
            <p className={css.effect} data-supplier-effect="">
              {effect}
            </p>
            {changing ? (
              <button
                type="button"
                className={cx(fin.btn, fin.small)}
                disabled={change.isPending}
                onClick={() => {
                  setChanging(false);
                  setPicked(null);
                  setAccount(null);
                }}
              >
                {t('fin.sup.cancel')}
              </button>
            ) : null}
            <button
              type="button"
              className={cx(fin.btn, fin.small, fin.primary)}
              disabled={!ready || same || change.isPending}
              data-supplier-apply=""
              onClick={apply}
            >
              {t('fin.sup.apply')}
            </button>
          </div>
        </>
      ) : (
        <div className={css.foot}>
          <div className={css.effect}>
            <span className={css.chosen}>
              {chosenAccount ? `${chosenName} · ${chosenAccount}` : chosenName}
            </span>
            <br />
            <span>{t('fin.sup.chosenLine')}</span>
          </div>
          <button
            type="button"
            className={cx(fin.btn, fin.small)}
            data-supplier-change=""
            onClick={() => setChanging(true)}
          >
            {t('fin.sup.change')}
          </button>
        </div>
      )}
      {change.error ? (
        <p className={fin.rowError} role="alert" data-supplier-error="">
          {words(change.error)}
        </p>
      ) : null}
    </div>
  );
}

/** The card's order: the plain choices as the box gives them, then *Something else…*, then the accountant. */
const order = (choice: SupplierChoiceKey) => (choice === 'for_accountant' ? 2 : choice === 'other' ? 1 : 0);
