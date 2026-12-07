/**
 * The obvious bank answer and the same answer for the rest (Whombat finance.md, “Quick answers”). A waiting bank line
 * whose own words make its answer sure carries it (`sureAnswer`), which To do shows as the row's first button with its
 * period (“VAT · Q2 2026”); a tax's answer Whombat books by itself, so the button is for what it left (*Decide later*, a
 * salary, a payment taken back or held by a check), which the owner presses. After the owner answers one bank line,
 * when that party's other payments still wait and may take the same answer, To do asks “Answer the other 4 from
 * Voorbeeld B.V. the same way?” with *Yes, all 4* and *No* where the answered row was. *Yes* sends the box's offer back
 * as it was shown (`finance.bankAnswerSame`): each listed payment is answered as answering it alone would, each with its
 * own period, and the ones that couldn't be stay in To do with the reason. *No* only closes it: nothing is remembered.
 */
import { useQueryClient } from '@tanstack/react-query';
import { invalidateFinance } from '@whombat/client/query';
import { useWhombat } from '@whombat/client/react';
import type { FinanceSameWay, FinanceSameWayRefusal, FinanceSureAnswer } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { useState } from 'react';
import { cx } from '../../components/cx';
import { useToast } from '../../components/Toast';
import type { FinanceFormat } from './format';
import { refusalKey } from './model';
import { fin, useRefusalWords } from './parts';
import { SUSPENSE_SURE_KEY } from './paymentRulesModel';

const f = api.finance;

/** The offer after one bank answer: the box's offer for that party's other payments. */
export interface SameWayAsk {
  kind: 'bank';
  offer: FinanceSameWay;
}

/** The offer an answer's reply carries: null when nothing else waits, or on a box that doesn't make one. */
export function sameWayAsk(
  reply: { sameWay?: FinanceSameWay | undefined } | null | undefined,
): SameWayAsk | null {
  const offer = reply?.sameWay;
  return offer && offer.bankLineIds.length > 0 ? { kind: 'bank', offer } : null;
}

/** Whether an offer in To do is a bank answer's (else an invoice's “Which business?”). */
export function isSameWayAsk(ask: object): ask is SameWayAsk {
  return 'kind' in ask && ask.kind === 'bank';
}

/** The yes to an offer: everything it named, so the box answers exactly what it showed. */
export function sameWayYes(offer: FinanceSameWay) {
  return { answer: offer.answer, bankLineIds: offer.bankLineIds };
}

/** What a sure answer's button needs to name its period. */
export interface SureWords {
  t: (key: string, values?: Record<string, string | number>) => string;
  period: (key: string) => string;
  monthShort: (key: string) => string;
}

/** A period on a sure answer's button, short: `Q2 2026`, `Oct 2026`, `Period 3 2026`, or a year. */
export function surePeriod(key: string, words: SureWords): string {
  const month = /^(\d{4})-\d{2}$/.exec(key);
  if (month) return `${words.monthShort(key)} ${month[1]}`;
  const weeks = /^(\d{4})-P(\d{2})$/.exec(key);
  if (weeks) return words.t('fin.sure.fourWeeks', { n: Number(weeks[2]), year: weeks[1] as string });
  return words.period(key);
}

/** The words on a sure answer's button: the tax or part, and its period. */
export function sureAnswerLabel(sure: FinanceSureAnswer, words: SureWords): string {
  const { t } = words;
  switch (sure.answer) {
    case 'vat':
      return t(sure.refund ? 'fin.sure.vatRefund' : 'fin.sure.vat', {
        period: surePeriod(sure.vatPeriod, words),
      });
    case 'payroll':
      return t(`fin.sure.${sure.part}`, { period: surePeriod(sure.period, words) });
    case 'vpb':
      // Only a calendar year is ever sure: its first day's year names it.
      return t('fin.sure.vpb', { period: sure.fiscalYear.from.slice(0, 4) });
    case 'for_accountant':
    case 'decide_later':
      // What the accountant books: dividend tax, or payroll tax or a salary no payroll run in Whombat covers.
      return t(`fin.sure.${SUSPENSE_SURE_KEY[sure.tax]}.${sure.answer}`, {
        period: surePeriod(sure.period, words),
      });
    case 'own_transfer':
      // The menu's own words for it.
      return t('fin.ans.own_transfer');
  }
}

export function SameWayOffer({
  burrow,
  ask,
  fmt,
  onClose,
}: {
  burrow: string;
  ask: SameWayAsk;
  fmt: FinanceFormat;
  onClose: () => void;
}) {
  const { t, tp } = fmt;
  const { client } = useWhombat();
  const qc = useQueryClient();
  const toast = useToast();
  const words = useRefusalWords();
  const [offer, setOffer] = useState(ask.offer);
  const [done, setDone] = useState<number | null>(null);
  const [refused, setRefused] = useState<readonly FinanceSameWayRefusal[]>([]);
  const [finished, setFinished] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  // The yes answers the payments the offer lists (at most the box's bound); past it the next offer asks for the rest,
  // so the question and the button name the number this yes does.
  const waiting = offer.bankLineIds.length;
  const question = offer.name
    ? tp('fin.sameWay.ask', waiting, { name: offer.name })
    : tp('fin.sameWay.askNoName', waiting);

  const yes = async () => {
    setPending(true);
    setError(null);
    try {
      const result = await client.request(f.bankAnswerSame, {
        params: { burrow, bankLineId: offer.bankLineId },
        body: sameWayYes(offer),
      });
      // The yes is the owner's alone and never waits for an approval: anything else shows the plain failure line.
      if (result.status !== 'ok') throw new Error(result.status);
      const { done: now, refused: no, next } = result.data;
      const total = (done ?? 0) + now;
      const allRefused = [...refused, ...no];
      if (next) {
        // Some still wait (past the bound, or arrived since): say how far it got and ask again with the box's new offer.
        setDone(total);
        setRefused(allRefused);
        setOffer(next);
      } else if (allRefused.length > 0) {
        // Some couldn't be answered: they stay in To do, and the row says why until the owner closes it.
        setDone(total);
        setRefused(allRefused);
        setFinished(true);
      } else {
        toast.show(total > 0 ? tp('fin.sameWay.done', total) : t('fin.sameWay.none'));
        onClose();
      }
    } catch (e) {
      setError(e);
    } finally {
      setPending(false);
      invalidateFinance(qc);
    }
  };

  // Asked again with none done yet (the listed ones were answered elsewhere, a new one arrived): say they were answered,
  // never “answered 0”.
  const doneLine = done === null ? null : done > 0 ? tp('fin.sameWay.done', done) : t('fin.sameWay.none');
  const first = refused[0];
  const refusedLine = first
    ? tp('fin.sameWay.refused', refused.length, {
        why: t(refusalKey({ code: first.code, reason: first.reason, status: 409 })),
      })
    : null;

  return (
    <div
      className={cx(fin.todoRow, error || refusedLine ? fin.todoRowWrap : undefined)}
      data-same-way={offer.bankLineId}
    >
      <div className={fin.todoMain}>
        <b className={fin.todoTitle}>{finished ? doneLine : question}</b>
        {doneLine && !finished ? (
          <small className={fin.todoLine} data-same-way-done={done}>
            {doneLine}
          </small>
        ) : null}
      </div>
      <div className={fin.todoActs}>
        {finished ? (
          <button type="button" className={cx(fin.btn, fin.small)} data-same-way-close="" onClick={onClose}>
            {t('fin.close')}
          </button>
        ) : (
          <>
            <button
              type="button"
              className={cx(fin.btn, fin.small)}
              disabled={pending}
              data-same-way-yes={waiting}
              onClick={() => void yes()}
            >
              {tp('fin.sameWay.yes', waiting)}
            </button>
            <button
              type="button"
              className={cx(fin.btn, fin.small)}
              disabled={pending}
              data-same-way-no=""
              onClick={onClose}
            >
              {t('fin.sameWay.no')}
            </button>
          </>
        )}
      </div>
      {refusedLine ? (
        <p className={fin.rowError} role="status" data-same-way-refused={refused.length}>
          {refusedLine}
        </p>
      ) : null}
      {error ? (
        <p className={fin.rowError} role="alert" data-same-way-error="">
          {words(error)}
        </p>
      ) : null}
    </div>
  );
}
