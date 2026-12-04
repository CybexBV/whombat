/**
 * After the owner answers “Which business?” for one invoice (Whombat finance.md): when the box says other invoices from
 * that supplier still wait for the same question, it asks “Do the same for the other 11 invoices from Voorbeeld B.V.?”
 * with *Yes, all 11* and *No*. *Yes* answers them alike in one change (`finance.dossiersSameSupplier`); more than one
 * yes answers asks again for the rest. *No* only closes it: nothing is remembered. To do shows it as a row where the
 * answered one was, the document's page as a card where its business question was.
 */
import { useQueryClient } from '@tanstack/react-query';
import { invalidateFinance } from '@whombat/client/query';
import { useSessionProtocol, useWhombat } from '@whombat/client/react';
import type { FinanceDossierAnswer, FinanceSameSupplier, FinanceSameSupplierAnswer } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { FINANCE_SAME_SUPPLIER_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { useState } from 'react';
import { cx } from '../../components/cx';
import { useToast } from '../../components/Toast';
import type { FinanceFormat } from './format';
import { fin, useRefusalWords } from './parts';

const f = api.finance;

/** The offer after one answer: whose invoices, how many wait, and the answer the owner gave. */
export interface SameSupplierAsk {
  /** The invoice the owner answered. */
  dossierId: string;
  answer: FinanceSameSupplierAnswer;
  offer: FinanceSameSupplier;
}

/**
 * The offer a single answer's reply carries, on a box that has it: null when nothing else waits, on an older box, or
 * when the reply isn't an answer to “Which business?”.
 */
export function sameSupplierAsk(
  reply: Pick<FinanceDossierAnswer, 'sameSupplier'> | undefined,
  dossierId: string,
  answer: FinanceSameSupplierAnswer,
  knows: boolean,
): SameSupplierAsk | null {
  const offer = reply?.sameSupplier;
  return knows && offer && offer.waiting > 0 ? { dossierId, answer, offer } : null;
}

/** A list with the offer at `index`, where the answered row was (at the end once the list is shorter). */
export function withSame<T>(items: readonly T[], offer: T | null, index: number): T[] {
  if (offer === null) return [...items];
  const at = Math.max(0, Math.min(index, items.length));
  return [...items.slice(0, at), offer, ...items.slice(at)];
}

/** Whether the box answers the others alike (a session from `FINANCE_SAME_SUPPLIER_MINOR`). */
export function useSameSupplierOn(): boolean {
  return protocolAtLeast(useSessionProtocol(), FINANCE_SAME_SUPPLIER_MINOR);
}

export function SameSupplierOffer({
  burrow,
  ask,
  look,
  fmt,
  onClose,
}: {
  burrow: string;
  ask: SameSupplierAsk;
  /** A To do row, or a card on the document's page. */
  look: 'row' | 'card';
  fmt: FinanceFormat;
  onClose: () => void;
}) {
  const { t, tp } = fmt;
  const { client } = useWhombat();
  const qc = useQueryClient();
  const toast = useToast();
  const words = useRefusalWords();
  const [waiting, setWaiting] = useState(ask.offer.waiting);
  const [done, setDone] = useState<number | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const name = ask.offer.name;
  const question = name ? tp('fin.same.ask', waiting, { name }) : tp('fin.same.askNoName', waiting);

  const yes = async () => {
    setPending(true);
    setError(null);
    try {
      const result = await client.request(f.dossiersSameSupplier, {
        params: { burrow, dossierId: ask.dossierId },
        body: { answer: ask.answer },
      });
      if (result.status !== 'ok') throw new Error('That needs an approval first.');
      const { done: now, left } = result.data;
      const total = (done ?? 0) + now;
      if (left > 0) {
        // More than one yes answers: say how far it got and ask again for the rest.
        setDone(total);
        setWaiting(left);
      } else {
        toast.show(total > 0 ? tp('fin.same.done', total) : t('fin.same.none'));
        onClose();
      }
    } catch (e) {
      setError(e);
    } finally {
      setPending(false);
      invalidateFinance(qc);
    }
  };

  const buttons = (
    <>
      <button
        type="button"
        className={cx(fin.btn, look === 'row' ? fin.small : fin.primary)}
        disabled={pending}
        data-same-yes={waiting}
        onClick={() => void yes()}
      >
        {tp('fin.same.yes', waiting)}
      </button>
      <button
        type="button"
        className={cx(fin.btn, look === 'row' && fin.small)}
        disabled={pending}
        data-same-no=""
        onClick={onClose}
      >
        {t('fin.same.no')}
      </button>
    </>
  );
  const doneLine = done !== null ? tp('fin.same.done', done) : null;
  const refusal = error ? (
    <p className={fin.rowError} role="alert" data-same-error="">
      {words(error)}
    </p>
  ) : null;

  if (look === 'row')
    return (
      <div
        className={cx(fin.todoRow, error ? fin.todoRowWrap : undefined)}
        data-same-supplier={ask.offer.counterpartyId}
      >
        <div className={fin.todoMain}>
          <b className={fin.todoTitle}>{question}</b>
          {doneLine ? (
            <small className={fin.todoLine} data-same-done={done}>
              {doneLine}
            </small>
          ) : null}
        </div>
        <div className={fin.todoActs}>{buttons}</div>
        {refusal}
      </div>
    );
  return (
    <section
      className={cx(fin.card, fin.qcard)}
      data-same-supplier={ask.offer.counterpartyId}
      aria-label={question}
    >
      <div className={fin.ch}>
        <h3>{question}</h3>
      </div>
      {doneLine ? (
        <p className={cx(fin.txt, fin.pad)} data-same-done={done}>
          {doneLine}
        </p>
      ) : null}
      <div className={fin.actionbar}>{buttons}</div>
      {refusal ? <div className={fin.pad}>{refusal}</div> : null}
    </section>
  );
}
