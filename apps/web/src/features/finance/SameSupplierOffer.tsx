/**
 * After the owner answers “Which business?” for one invoice (Whombat finance.md): when the box says other invoices from
 * that supplier still wait for the same question, it asks “Do the same for the other 11 invoices from Voorbeeld B.V.?”
 * with *Yes, all 11* and *No*. *Yes* sends the box's offer back as it was shown (`finance.dossiersSameSupplier`), so it
 * answers only the invoices that offer counted; past the bound the box's next offer asks again for the rest. *No* only
 * closes it: nothing is remembered. To do shows it as a row where the answered one was, the document's page as a card
 * where its business question was.
 */
import { useQueryClient } from '@tanstack/react-query';
import { invalidateFinance } from '@whombat/client/query';
import { useSessionProtocol, useWhombat } from '@whombat/client/react';
import type { FinanceDossierAnswer, FinanceSameSupplier } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { FINANCE_SAME_SUPPLIER_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { useState } from 'react';
import { cx } from '../../components/cx';
import { useToast } from '../../components/Toast';
import type { FinanceFormat } from './format';
import { fin, useRefusalWords } from './parts';

const f = api.finance;

/** The offer after one answer: the invoice the owner answered, and the box's offer for the others. */
export interface SameSupplierAsk {
  /** The invoice the owner answered. */
  dossierId: string;
  offer: FinanceSameSupplier;
}

/** Whether an offer can be said yes to as shown: *Private* only with the invoices' versions, which hold it to them. */
export const sameSupplierAsks = (offer: FinanceSameSupplier): boolean =>
  offer.dossierIds.length > 0 && (offer.answer.to !== 'private' || offer.versions !== undefined);

/**
 * The offer a single answer's reply carries, on a box that has it: null when nothing else waits, on an older box, when
 * the reply isn't an answer to “Which business?”, or for *Private* from a box that doesn't say the invoices' versions.
 */
export function sameSupplierAsk(
  reply: Pick<FinanceDossierAnswer, 'sameSupplier'> | undefined,
  dossierId: string,
  knows: boolean,
): SameSupplierAsk | null {
  const offer = reply?.sameSupplier;
  return knows && offer && sameSupplierAsks(offer) ? { dossierId, offer } : null;
}

/** The yes to an offer: everything it named, so the box answers exactly what it showed, at the versions it showed. */
export function sameSupplierYes(offer: FinanceSameSupplier) {
  const { counterpartyId, answer, dossierIds, versions } = offer;
  return { counterpartyId, answer, dossierIds, ...(versions ? { versions } : {}) };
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
  const [offer, setOffer] = useState(ask.offer);
  const [done, setDone] = useState<number | null>(null);
  // How many the last yes left because they changed since, none done: they are offered again as they are now.
  const [changed, setChanged] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const { name } = offer;
  // The yes answers the invoices the offer lists (at most the box's bound); past it the next offer asks for the rest,
  // so the question and the button name the number this yes does.
  const waiting = offer.dossierIds.length;
  const question = name ? tp('fin.same.ask', waiting, { name }) : tp('fin.same.askNoName', waiting);

  const yes = async () => {
    setPending(true);
    setError(null);
    try {
      const result = await client.request(f.dossiersSameSupplier, {
        params: { burrow, dossierId: ask.dossierId },
        body: sameSupplierYes(offer),
      });
      // The yes is the owner's alone and never waits for an approval: anything else shows the plain failure line.
      if (result.status !== 'ok') throw new Error(result.status);
      const { done: now, next } = result.data;
      const total = (done ?? 0) + now;
      if (next && sameSupplierAsks(next)) {
        // Some still wait (past the bound, arrived or changed since): say how far it got and ask again with the box's
        // new offer.
        setChanged(now === 0 ? next.dossierIds.filter((id) => offer.dossierIds.includes(id)).length : 0);
        setDone(total);
        setOffer(next);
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
  // Asked again with none done yet: the listed ones changed since and are offered again as they are now, or they were
  // answered elsewhere and a new one arrived; never “done for 0”.
  const doneLine =
    done === null
      ? null
      : changed > 0
        ? tp('fin.same.changed', changed)
        : done > 0
          ? tp('fin.same.done', done)
          : t('fin.same.none');
  const refusal = error ? (
    <p className={fin.rowError} role="alert" data-same-error="">
      {words(error)}
    </p>
  ) : null;

  if (look === 'row')
    return (
      <div
        className={cx(fin.todoRow, error ? fin.todoRowWrap : undefined)}
        data-same-supplier={offer.counterpartyId}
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
      data-same-supplier={offer.counterpartyId}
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
