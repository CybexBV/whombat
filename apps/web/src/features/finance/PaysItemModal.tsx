/**
 * *Pays an invoice* picker modal (Whombat finance.md, session minor 37): shows the business's open items that the
 * bank line moves toward zero (credit notes waiting for a refund and receipts included), each with its remaining open
 * amount after pending drafts, ranked by matcher score, equal amount and due date, capped at 20 with search. Items
 * taken in full by another draft appear greyed naming that draft and can't be picked. One tap drafts the payment and
 * closes the modal; stale changes show a plain refusal and refresh the list.
 */
import { financeRefusal } from '@whombat/client/finance';
import { useFinanceBankPayItems, useFinanceChange } from '@whombat/client/finance/react';
import type { BankPayItemChoice, FinanceBankLine, FinanceDossierSummary } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { bankLineName } from '@whombat/core/finance';
import { useState } from 'react';
import { cx } from '../../components/cx';
import type { FinanceFormat } from './format';
import { lookReasonText, lookWordFormat, readyNoteText } from './lookWords';
import { DossierLink, FinanceModal, fin, Notice, Refusal } from './parts';

export function PaysItemModal({
  burrow,
  bankLine,
  relatedDossier,
  itemRef,
  fmt,
  onClose,
}: {
  burrow: string;
  bankLine: Pick<FinanceBankLine, 'id' | 'bookingDate' | 'amount' | 'currency' | 'counterpartyName'> & {
    description: string | null;
  };
  /** An unbooked document that fits this line: shown as a reminder to book it first, then pay it here. */
  relatedDossier?: FinanceDossierSummary | null | undefined;
  /** An open item whose payment this line may be (To do's open invoice): listed first, marked as the one meant. */
  itemRef?: string | undefined;
  fmt: FinanceFormat;
  onClose: () => void;
}) {
  const { t } = fmt;
  const tr = (key: string, values?: Record<string, string | number>) => t(key as never, values);
  const [search, setSearch] = useState('');
  const q = search.trim();
  const read = useFinanceBankPayItems({
    params: { burrow, bankLineId: bankLine.id },
    // The item the owner came for goes with the read, so the box lists it whatever its rank.
    query: { ...(q ? { q } : {}), ...(itemRef ? { itemRef } : {}) },
  });
  const pay = useFinanceChange(burrow, api.finance.bankPayItem);
  const data = read.data;
  const listed = data ? chosenFirst(data.items, itemRef) : [];
  const currency = data?.currency ?? bankLine.currency;
  const party = bankLineName(bankLine) ?? t('fin.bank.unknownWho');

  const pick = (item: BankPayItemChoice) => {
    if (!data || item.takenByDraft || pay.isPending) return;
    pay.mutate(
      {
        params: { bankLineId: bankLine.id },
        body: {
          itemRef: item.itemRef,
          side: item.side,
          dossierId: item.dossierId,
          applied: item.applied,
          open: item.open,
          replacesDraft: data.currentDraft,
        },
      },
      {
        onSuccess: () => onClose(),
        onError: (err) => {
          if (financeRefusal(err)?.code === 'stale') {
            void read.refetch();
          }
        },
      },
    );
  };

  return (
    <FinanceModal title={t('fin.pays.title')} onClose={onClose} width="md">
      <div className={fin.paysSummary} data-pays-summary="">
        <div className={fin.paysSummaryMain}>
          <b>{`${fmt.dayShort(bankLine.bookingDate)} · ${party}`}</b>
          {bankLine.description ? <small>{bankLine.description.slice(0, 120)}</small> : null}
        </div>
        <span className={fin.paysSummaryAmt}>{fmt.money(bankLine.amount, bankLine.currency)}</span>
      </div>

      {relatedDossier ? (
        <div className={fin.paysUnbooked} data-pays-unbooked={relatedDossier.id}>
          <Notice>
            {t('fin.pays.unbookedFirst', {
              number: relatedDossier.invoiceNumber ?? relatedDossier.counterpartyName ?? '',
            })}{' '}
            <DossierLink id={relatedDossier.id} className={fin.linkish}>
              {t('fin.open')}
            </DossierLink>
          </Notice>
        </div>
      ) : null}

      <input
        type="search"
        className={cx(fin.inp, fin.paysSearch)}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder={t('fin.pays.search')}
        aria-label={t('fin.pays.search')}
        data-pays-search=""
      />

      <Refusal error={pay.error ?? read.error} />

      {read.isPending && !data ? (
        <p className={fin.paysEmpty} role="status">
          {t('fin.pays.loading')}
        </p>
      ) : data && data.items.length === 0 ? (
        <p className={fin.paysEmpty} role="status" data-pays-empty="">
          {q ? t('fin.pays.noMatch') : t('fin.pays.empty')}
        </p>
      ) : data ? (
        <div className={fin.paysList} data-pays-list="">
          {listed.map((item) => {
            const taken = item.takenByDraft !== null;
            const chosen = item.itemRef === itemRef;
            const absOpen = Math.abs(taken ? item.journalOpen : item.open);
            const absApplied = Math.abs(item.applied);
            const isPart = !taken && absApplied > 0 && absApplied < absOpen;
            const stays = absOpen - absApplied;
            const dateMeta = item.dueDate
              ? t('fin.pays.due', { date: fmt.dayShort(item.dueDate) })
              : fmt.dayShort(item.documentDate ?? item.entryDate);
            // A document without a number is named by its kind, as Reports' open items do.
            const docLabel =
              item.invoiceNumber ?? (item.documentKind ? t(`fin.kind.${item.documentKind}`) : null);
            const subParts = [docLabel, dateMeta].filter(Boolean).join(' · ');
            const hasPartyWarning = item.lookReasons.some(
              (r) => r.code === 'other_counterparty_iban' || r.code === 'other_counterparty_name',
            );
            return (
              <button
                key={`${item.side}:${item.itemRef}`}
                type="button"
                className={cx(fin.paysItem, taken && fin.paysItemTaken, chosen && fin.paysItemChosen)}
                disabled={taken || pay.isPending}
                data-pays-item={item.itemRef}
                data-taken={taken ? 'true' : undefined}
                data-pays-chosen={chosen ? '' : undefined}
                aria-current={chosen ? 'true' : undefined}
                onClick={() => pick(item)}
              >
                <span className={fin.paysItemTop}>
                  <span className={fin.paysItemTitle}>
                    <b>{item.counterpartyName ?? t('fin.docs.unnamed')}</b>
                    {subParts ? <span className={fin.paysItemSub}>{subParts}</span> : null}
                  </span>
                  <span className={fin.paysItemAmt}>{fmt.money(absOpen, currency)}</span>
                </span>

                {item.takenByDraft ? (
                  <span className={fin.paysTakenNote} data-pays-taken="">
                    {t('fin.pays.takenByDraft', { date: fmt.dayMonth(item.takenByDraft.entryDate) })}
                  </span>
                ) : null}

                {isPart ? (
                  <span className={fin.paysMeta} data-pays-part="">
                    {t('fin.pays.partPayment', {
                      paid: fmt.money(absApplied, currency),
                      open: fmt.money(absOpen, currency),
                      stays: fmt.money(stays, currency),
                    })}
                  </span>
                ) : null}

                {!taken && item.overpayment > 0 ? (
                  <span className={fin.paysMeta} data-pays-over="">
                    {t('fin.pays.overpayment', {
                      applied: fmt.money(absApplied, currency),
                      rest: fmt.money(item.overpayment, currency),
                    })}
                  </span>
                ) : null}

                {item.lookReasons.map((r) => (
                  <span key={r.code} className={fin.paysWarn} data-pays-look={r.code}>
                    {lookReasonText(r, tr, lookWordFormat(fmt))}
                  </span>
                ))}

                {!hasPartyWarning
                  ? item.readyNotes.map((n) => (
                      <span key={n.code} className={fin.paysNote} data-pays-note={n.code}>
                        {readyNoteText(n, tr)}
                      </span>
                    ))
                  : null}
              </button>
            );
          })}
        </div>
      ) : null}

      {data && data.total > data.items.length ? (
        <p className={fin.paysMore} data-pays-showing="">
          {t('fin.pays.showing', { shown: data.items.length, total: data.total })}
        </p>
      ) : null}

      <div className={fin.modalActions}>
        <button type="button" className={fin.btn} onClick={onClose}>
          {t('fin.close')}
        </button>
      </div>
    </FinanceModal>
  );
}

/** The picker's items with the one meant first, when it is listed. */
export function chosenFirst<T extends { itemRef: string }>(
  items: readonly T[],
  itemRef: string | undefined,
): T[] {
  const chosen = itemRef ? items.filter((i) => i.itemRef === itemRef) : [];
  return [...chosen, ...items.filter((i) => !chosen.includes(i))];
}
