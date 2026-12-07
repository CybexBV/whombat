/**
 * To do → Suppliers (session minor 90): one card per supplier and business whose invoices wait on the suspense account
 * because Finance doesn't know what they are for, instead of one row per invoice. The card offers the plain categories,
 * *Something else…* (a category of the chart) and *Let my accountant decide*, and says what the choice does before it
 * is used, by the category's name. Whombat's suggestion is only ever used on the owner's press.
 *
 * From session minor 108 a card with a suggestion folds to one line (“KPN · 12 invoices · Phone and internet?” with
 * *Use* and *Something else*), saying where the suggestion comes from; the section's line counts them and *Check and use
 * all* lists them, using every one left ticked in one press (`finance.supplierChoices`, each checked as its own card's
 * choice; one that refuses is named). A *Private* suggestion never folds and is never in that list: *Private* also
 * leaves the supplier's later mail alone, so it is used only on its own open card, which says so before the press.
 * After a choice the card folds to a quiet line with *Change* until something is booked with it.
 */

import { useFinanceChange, useFinanceChart } from '@whombat/client/finance/react';
import { supplierAdvice } from '@whombat/client/finance/review';
import { useSessionProtocol } from '@whombat/client/react';
import type {
  FinanceAccount,
  FinanceSupplierCard,
  FinanceTodoCounts,
  OfficialFiler,
  SupplierChoiceKey,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { fitsSupplierAccount, supplierAccountOpen, suspenseAnswerFor } from '@whombat/core/finance';
import {
  FINANCE_DOCUMENT_GUESSES_MINOR,
  FINANCE_SUPPLIER_CHOICE_MINOR,
  protocolAtLeast,
} from '@whombat/protocol/session';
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

/**
 * The cards whose suggestion can be used in one press: waiting for their first choice, with a suggestion that is one of
 * the categories (a suggested *Something else…* needs its category picked on the card). Never *Private*: it also leaves
 * the supplier's later mail alone, which only its own open card says before the press.
 */
export function readySuggestions(cards: readonly FinanceSupplierCard[]): FinanceSupplierCard[] {
  return cards.filter(
    (c) => c.chosen === null && c.suggested !== null && c.suggested !== 'other' && c.suggested !== 'private',
  );
}

/**
 * A choice's name. The one left to sort out is named as a payment's is in that business: *Decide later* where no
 * accountant keeps the books, else *To sort out with my accountant*.
 */
function choiceName(choice: SupplierChoiceKey, filer: OfficialFiler | undefined, fmt: FinanceFormat): string {
  return choice === 'for_accountant' && suspenseAnswerFor(filer ?? 'accountant') === 'decide_later'
    ? fmt.t('fin.ans.decide_later')
    : fmt.t(`fin.sup.c.${choice}` as never);
}

const cardKey = (c: Pick<FinanceSupplierCard, 'administrationId' | 'counterpartyId'>) =>
  `${c.administrationId}|${c.counterpartyId}`;

/**
 * *Private* sends back the documents the card listed, at the versions it showed: only those leave the business, never
 * one that came after or changed since.
 */
const shownDocuments = (c: FinanceSupplierCard, choice: SupplierChoiceKey) =>
  choice === 'private' && c.dossiers ? { dossiers: c.dossiers } : {};

/** What a choice did, in a few words: invoices taken out as private, else ready and to look at, else saved. */
function doneWords(
  done: { redrafted: number; ready: number; private?: number | undefined },
  fmt: FinanceFormat,
): string {
  const { t, tp } = fmt;
  if (done.private) return tp('fin.sup.privateDone', done.private);
  if (done.redrafted === 0) return t('fin.sup.saved');
  const look = done.redrafted - done.ready;
  return [
    done.ready > 0 ? tp('fin.sup.readyN', done.ready) : null,
    look > 0 ? tp('fin.sup.lookN', look) : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Whether the box sends first guesses and takes many suggestions at once (session minor 108). */
export function useSupplierGuessesOn(): boolean {
  return protocolAtLeast(useSessionProtocol(), FINANCE_DOCUMENT_GUESSES_MINOR);
}

/**
 * The line at the top of the opened suppliers: how many cards have a suggestion, and *Check and use all*, which lists
 * them ticked for one press. A card that refuses is named and stays as it is.
 */
export function SupplierSuggestions({
  burrow,
  cards,
  businessOf,
  filerOf,
  fmt,
}: {
  burrow: string;
  cards: readonly FinanceSupplierCard[];
  businessOf: (card: FinanceSupplierCard) => string | null;
  /** Who files the card's business's books, which names the choice left to sort out. */
  filerOf?: (card: FinanceSupplierCard) => OfficialFiler | undefined;
  fmt: FinanceFormat;
}) {
  const { t, tp } = fmt;
  const guessesOn = useSupplierGuessesOn();
  const [checking, setChecking] = useState(false);
  const [refused, setRefused] = useState<string[]>([]);
  const suggestions = guessesOn ? readySuggestions(cards) : [];
  if (suggestions.length === 0 && refused.length === 0) return null;
  return (
    <>
      {suggestions.length > 0 ? (
        <div className={css.suggestLine}>
          <span data-supplier-suggestions={suggestions.length}>
            {tp('fin.sup.suggestions', suggestions.length)}
          </span>
          {checking ? null : (
            <button
              type="button"
              className={cx(fin.btn, fin.small)}
              data-supplier-check-all=""
              onClick={() => {
                setRefused([]);
                setChecking(true);
              }}
            >
              {t('fin.sup.checkAll')}
            </button>
          )}
        </div>
      ) : null}
      {checking && suggestions.length > 0 ? (
        <UseAll
          burrow={burrow}
          cards={suggestions}
          businessOf={businessOf}
          filerOf={filerOf}
          fmt={fmt}
          onClose={() => setChecking(false)}
          onRefused={setRefused}
        />
      ) : null}
      {refused.length > 0 ? (
        <p className={css.refused} role="alert" data-supplier-refused={refused.length}>
          {t('fin.sup.refused', { names: new Intl.ListFormat(fmt.locale).format(refused) })}
        </p>
      ) : null}
    </>
  );
}

/**
 * *Check and use all*: the suggestions in a list, each ticked, and one press that uses every one left ticked. A card
 * that refuses (changed since, or its category can't be used) is named and stays as it is.
 */
function UseAll({
  burrow,
  cards,
  businessOf,
  filerOf,
  fmt,
  onClose,
  onRefused,
}: {
  burrow: string;
  cards: readonly FinanceSupplierCard[];
  businessOf: (card: FinanceSupplierCard) => string | null;
  filerOf?: ((card: FinanceSupplierCard) => OfficialFiler | undefined) | undefined;
  fmt: FinanceFormat;
  onClose: () => void;
  onRefused: (names: string[]) => void;
}) {
  const { t, tp } = fmt;
  const toast = useToast();
  const words = useRefusalWords();
  const change = useFinanceChange(burrow, f.supplierChoices);
  const [leftOut, setLeftOut] = useState<ReadonlySet<string>>(new Set());
  const ticked = cards.filter((c) => !leftOut.has(cardKey(c)));
  const toggle = (key: string) =>
    setLeftOut((was) => {
      const next = new Set(was);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const use = () => {
    if (ticked.length === 0) return;
    change.mutate(
      {
        body: {
          choices: ticked.map((c) => ({
            counterpartyId: c.counterpartyId,
            administrationId: c.administrationId,
            choice: c.suggested as SupplierChoiceKey,
            expected: null,
          })),
        },
      },
      {
        onSuccess: (done) => {
          const names = done.refused.map(
            (r) => cards.find((c) => cardKey(c) === cardKey(r))?.name ?? t('fin.sup.title'),
          );
          onRefused(names);
          onClose();
          if (done.done === 0) return;
          const look = done.redrafted - done.ready;
          const counts = [
            done.ready > 0 ? tp('fin.sup.readyN', done.ready) : null,
            look > 0 ? tp('fin.sup.lookN', look) : null,
          ]
            .filter(Boolean)
            .join(' · ');
          toast.show([tp('fin.sup.useAllDone', done.done), counts].filter(Boolean).join(' '));
        },
      },
    );
  };

  return (
    <div className={cx(fin.card, css.useAll)} data-supplier-use-all="">
      <ul className={css.useList}>
        {cards.map((c) => {
          const business = businessOf(c);
          return (
            <li key={cardKey(c)} data-supplier-use={cardKey(c)}>
              <label className={css.tick}>
                <input
                  type="checkbox"
                  checked={!leftOut.has(cardKey(c))}
                  disabled={change.isPending}
                  onChange={() => toggle(cardKey(c))}
                />
                <span className={css.useText}>
                  <span className={css.name}>{c.name}</span>
                  <span className={css.meta}>
                    {[tp('fin.sup.count', c.documents), business].filter(Boolean).join(' · ')}
                  </span>
                </span>
                <span className={css.guess}>
                  {c.suggested ? choiceName(c.suggested, filerOf?.(c), fmt) : null}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      <div className={css.foot}>
        <p className={css.effect}>{t('fin.sup.useAllLine')}</p>
        <button
          type="button"
          className={cx(fin.btn, fin.small)}
          disabled={change.isPending}
          onClick={onClose}
        >
          {t('fin.sup.cancel')}
        </button>
        <button
          type="button"
          className={cx(fin.btn, fin.small, fin.primary)}
          disabled={ticked.length === 0 || change.isPending}
          data-supplier-use-all-apply={ticked.length}
          onClick={use}
        >
          {tp('fin.sup.useAll', ticked.length)}
        </button>
      </div>
      {change.error ? (
        <p className={fin.rowError} role="alert" data-supplier-error="">
          {words(change.error)}
        </p>
      ) : null}
    </div>
  );
}

export function SupplierCard({
  burrow,
  card,
  business,
  filer,
  folds,
  fmt,
}: {
  burrow: string;
  card: FinanceSupplierCard;
  business: string | null;
  /** Who files the business's books: where no accountant does, the choice left to sort out is *Decide later*. */
  filer?: OfficialFiler | undefined;
  /** The box speaks the one-line suggestion and the quiet chosen line (session minor 108). */
  folds: boolean;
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
  // *Something else* on a suggestion's line: every choice shows, none picked yet.
  const [elsewise, setElsewise] = useState(false);
  const [picked, setPicked] = useState<SupplierChoiceKey | null>(null);
  const [account, setAccount] = useState<string | null>(null);
  const choosing = card.chosen === null || changing;
  const folded = folds && card.chosen === null && !elsewise && readySuggestions([card]).length === 1;
  // A Private that is only Whombat's guess starts nothing picked: one press would leave the supplier's mail alone.
  const advice = supplierAdvice(card);
  const selected = picked ?? card.chosen?.choice ?? (elsewise ? null : advice);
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
  const otherAccount: FinanceAccount | null = fitting.find((a) => a.code === otherCode) ?? null;
  const option = selected ? card.options.find((o) => o.choice === selected) : undefined;
  const category = (choice: SupplierChoiceKey) => choiceName(choice, filer, fmt);
  const laterWords = suspenseAnswerFor(filer ?? 'accountant') === 'decide_later';

  // What the choice does, by the category's name: account numbers stay out of the owner's sight. *Private* takes out
  // the documents the card lists, which are all of them unless there are more than a card lists, and says that the
  // supplier's later invoices are left alone too, as the document's own *Private* says.
  const n = card.documents;
  const listed = card.dossiers?.length ?? n;
  const effect =
    selected === 'other'
      ? otherAccount
        ? tp('fin.sup.gets', n, { category: otherAccount.name })
        : null
      : selected === 'for_accountant'
        ? tp(laterWords ? 'fin.sup.decideLater' : 'fin.sup.forAccountant', n)
        : selected === 'private'
          ? `${tp('fin.sup.private', listed)} ${t('fin.dos.privateLine')}`
          : option && selected
            ? tp(option.accountCode ? 'fin.sup.gets' : 'fin.sup.getsNew', n, { category: category(selected) })
            : null;
  const ready = selected !== null && (selected !== 'other' || otherAccount !== null);
  // Changing to the choice already made does nothing.
  const same =
    changing &&
    selected === card.chosen?.choice &&
    (selected !== 'other' || otherCode === card.chosen?.accountCode);

  const apply = (choice: SupplierChoiceKey | null = selected) => {
    if (!choice || (choice === 'other' && !otherAccount)) return;
    change.mutate(
      {
        params: { counterpartyId: card.counterpartyId },
        body: {
          administrationId: card.administrationId,
          choice,
          expected: card.chosen ? { choice: card.chosen.choice, accountCode: card.chosen.accountCode } : null,
          ...(choice === 'other' && otherAccount ? { accountCode: otherAccount.code } : {}),
          ...shownDocuments(card, choice),
        },
      },
      {
        onSuccess: (done) => {
          setChanging(false);
          setElsewise(false);
          setPicked(null);
          setAccount(null);
          toast.show(doneWords(done, fmt));
        },
      },
    );
  };

  const chosenName = card.chosen
    ? card.chosen.choice === 'other'
      ? (card.chosen.accountName ?? category('other'))
      : category(card.chosen.choice)
    : '';
  const meta = (extra: (string | null)[]) =>
    [
      tp('fin.sup.count', card.documents),
      // Payments of these invoices wait under the card, not as rows of their own.
      ...(card.payments ? [tp('fin.sup.paymentsWait', card.payments)] : []),
      ...extra,
    ]
      .filter(Boolean)
      .join(' · ');
  const errorLine = change.error ? (
    <p className={fin.rowError} role="alert" data-supplier-error="">
      {words(change.error)}
    </p>
  ) : null;
  const attrs = {
    'data-supplier-card': `${card.administrationId}:${card.counterpartyId}`,
    'data-supplier-chosen': card.chosen?.choice ?? '',
  };

  if (folded && card.suggested) {
    const from = card.suggestedFrom
      ? t(`fin.sup.from.${card.suggestedFrom}` as never, { word: card.suggestedWord ?? '' })
      : null;
    return (
      <div className={cx(fin.card, css.card, css.folded)} {...attrs} data-supplier-suggested={card.suggested}>
        <div className={css.line}>
          <div className={css.what}>
            <span className={css.name}>{card.name}</span>
            <span className={css.meta}>{meta([])}</span>
            <span className={css.guess}>{t('fin.sup.guess', { category: category(card.suggested) })}</span>
            {from || business ? (
              <span className={css.from} data-supplier-from={card.suggestedFrom ?? ''}>
                {[from, business].filter(Boolean).join(' · ')}
              </span>
            ) : null}
          </div>
          <div className={css.acts}>
            <button
              type="button"
              className={cx(fin.btn, fin.small, fin.primary)}
              disabled={change.isPending}
              data-supplier-use=""
              onClick={() => apply(card.suggested)}
            >
              {t('fin.sup.use')}
            </button>
            <button
              type="button"
              className={cx(fin.btn, fin.small)}
              disabled={change.isPending}
              data-supplier-else=""
              onClick={() => setElsewise(true)}
            >
              {t('fin.sup.else')}
            </button>
          </div>
        </div>
        {errorLine}
      </div>
    );
  }

  if (!choosing) {
    return (
      <div className={cx(fin.card, css.card, folds && css.folded)} {...attrs}>
        <div className={css.line}>
          <div className={css.what}>
            <span className={css.name}>{card.name}</span>
            <span className={css.meta}>{meta([])}</span>
            <span className={css.chosen}>{chosenName}</span>
            <span className={css.from}>
              {[t('fin.sup.chosenLine'), business].filter(Boolean).join(' · ')}
            </span>
          </div>
          <div className={css.acts}>
            <button
              type="button"
              className={cx(fin.btn, fin.small)}
              data-supplier-change=""
              onClick={() => setChanging(true)}
            >
              {t('fin.sup.change')}
            </button>
          </div>
        </div>
        {errorLine}
      </div>
    );
  }

  return (
    <div className={cx(fin.card, css.card)} {...attrs}>
      <div className={css.head}>
        <span className={css.name}>{card.name}</span>
        <span className={css.meta}>{meta([t('fin.sup.ask')])}</span>
        {business ? <span className={css.business}>{business}</span> : null}
      </div>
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
              {category(choice)}
            </button>
          ))}
      </div>
      {!picked && !card.chosen && !elsewise && advice ? (
        <p className={css.hint} data-supplier-suggested={advice}>
          {card.suggestedFrom
            ? t(`fin.sup.from.${card.suggestedFrom}` as never, { word: card.suggestedWord ?? '' })
            : t('fin.sup.suggested')}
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
        {changing || elsewise ? (
          <button
            type="button"
            className={cx(fin.btn, fin.small)}
            disabled={change.isPending}
            onClick={() => {
              setChanging(false);
              setElsewise(false);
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
          onClick={() => apply()}
        >
          {t('fin.sup.apply')}
        </button>
      </div>
      {errorLine}
    </div>
  );
}

/** The card's order: the plain choices as the box gives them, then *Something else…*, then the accountant. */
const order = (choice: SupplierChoiceKey) => (choice === 'for_accountant' ? 2 : choice === 'other' ? 1 : 0);
