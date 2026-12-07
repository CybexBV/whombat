/**
 * *Change* on a document's booking, first in plain words (Whombat finance.md, “Plain words”): its category by
 * name, how its VAT is counted (21 %, 9 %, 0 %, no VAT, VAT shifted to you), its date and its amount with VAT. *Edit the
 * booking lines* opens the line editor (`EditDraft.tsx`) for those who want it. It saves the draft through the same
 * command as the line editor, against the version the owner saw; the lines are worked out in `plainDraft.ts`.
 */
import { useFinanceChange } from '@whombat/client/finance/react';
import type { FinanceAccount, FinanceProposal } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { currencyExponent } from '@whombat/core/finance';
import { type FormEvent, useId, useMemo, useState } from 'react';
import { cx } from '../../components/cx';
import { useAccountLabel, useAccountNumbers } from './accountNames';
import { useFinanceFormat } from './format';
import { amountText, typedAmount } from './model';
import css from './Plain.module.css';
import { ChoiceList, ChoiceOption, FinanceModal, fin, Refusal } from './parts';
import {
  categoryAccounts,
  netOf,
  type PlainDraft,
  type PlainVat,
  plainDraftLines,
  plainVatsFor,
} from './plainDraft';

export function PlainDraftForm({
  burrow,
  proposal: given,
  draft,
  accounts,
  country,
  currency,
  onLines,
  onClose,
}: {
  burrow: string;
  proposal: FinanceProposal;
  /** The booking as the plain form reads it (`readPlainDraft`). */
  draft: PlainDraft;
  /** The business's chart. */
  accounts: readonly FinanceAccount[];
  /** Where the supplier is from, which picks the code when VAT is shifted to the owner. */
  country: string | null;
  /** The books' currency, which the amount is in. */
  currency: string | null | undefined;
  /** Opens the line editor instead. */
  onLines: () => void;
  onClose: () => void;
}) {
  const fmt = useFinanceFormat();
  const { t, locale } = fmt;
  const id = useId();
  const exponent = currencyExponent(currency);
  const label = useAccountLabel();
  const numbers = useAccountNumbers();
  // The draft as the form opened it: a newer one read meanwhile makes the save stale, as in the line editor.
  const [proposal] = useState(given);
  const [category, setCategory] = useState(draft.category);
  const [vat, setVat] = useState<PlainVat | null>(draft.vat);
  const [entryDate, setEntryDate] = useState(proposal.entryDate);
  const [amount, setAmount] = useState(() => amountText(draft.total, locale, exponent));
  const [bad, setBad] = useState(false);
  const update = useFinanceChange(burrow, api.finance.proposalsUpdate);
  const total = typedAmount(amount, locale, exponent);

  // The categories by name (by number when numbers show), the suspense account last as “To sort out with your
  // accountant”, and the current one even when it isn't a usual category.
  const options = useMemo(() => {
    const usual = categoryAccounts(accounts, draft.side);
    const suspense = accounts.find((a) => a.role === 'suspense') ?? null;
    const current = accounts.find((a) => a.code === draft.category) ?? null;
    const listed = [
      ...usual,
      ...(current && !usual.includes(current) && current !== suspense ? [current] : []),
    ];
    const sorted = listed
      .map((a) => ({ value: a.code, label: label(a) }))
      .sort((x, y) => (numbers ? x.value.localeCompare(y.value) : x.label.localeCompare(y.label, locale)));
    return suspense ? [...sorted, { value: suspense.code, label: label(suspense) }] : sorted;
  }, [accounts, draft.side, draft.category, label, numbers, locale]);

  const choice = { category, vat, total: total ?? 0 };
  const lines =
    total !== null ? plainDraftLines(proposal, draft, choice, accounts, country, currency ?? null) : null;
  const split =
    total !== null && total > 0 && (vat === '21' || vat === '9')
      ? t('fin.plain.split', {
          net: fmt.money(netOf(total, vat), currency),
          vat: fmt.money(total - netOf(total, vat), currency),
        })
      : null;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!lines) {
      setBad(true);
      return;
    }
    setBad(false);
    update.mutate(
      {
        params: { proposalId: proposal.id },
        body: { expectedVersion: proposal.version, entryDate, lines },
      },
      { onSuccess: onClose },
    );
  };

  return (
    <FinanceModal onClose={onClose} title={t('fin.editDraft')} width="lg">
      <form className={fin.modalBody} onSubmit={submit} data-plain-draft={proposal.id}>
        <div className={cx(fin.form, fin.flush)}>
          <div className={cx(fin.fld, fin.full)}>
            <label htmlFor={`${id}-category`}>{t('fin.plain.category')}</label>
            <select
              id={`${id}-category`}
              className={fin.inp}
              value={category}
              required
              data-plain-category=""
              onChange={(e) => setCategory(e.target.value)}
            >
              {category ? null : <option value="">{t('fin.plain.chooseCategory')}</option>}
              {options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          {/* Not a field wrapper: its label rule would turn each choice into a block. */}
          <div className={cx(fin.full, fin.vatGrid)}>
            <span className={fin.fldLabel} aria-hidden="true">
              {t('fin.plain.vat')}
            </span>
            <ChoiceList label={t('fin.plain.vat')} flush>
              {plainVatsFor(draft.side).map((v) => (
                <ChoiceOption key={v} name={`${id}-vat`} checked={vat === v} onChoose={() => setVat(v)}>
                  <span data-plain-vat={v}>{t(`fin.plain.vat.${v}`)}</span>
                  {v === 'shifted' ? <small>{t('fin.plain.vat.shiftedLine')}</small> : null}
                </ChoiceOption>
              ))}
            </ChoiceList>
          </div>
          <div className={fin.fld}>
            <label htmlFor={`${id}-date`}>{t('fin.plain.date')}</label>
            <input
              id={`${id}-date`}
              className={fin.inp}
              type="date"
              value={entryDate}
              required
              onChange={(e) => setEntryDate(e.target.value)}
            />
          </div>
          <div className={fin.fld}>
            <label htmlFor={`${id}-amount`}>{t('fin.plain.amount')}</label>
            <input
              id={`${id}-amount`}
              className={cx(fin.inp, fin.inpNum)}
              inputMode="decimal"
              value={amount}
              required
              data-plain-amount=""
              onChange={(e) => setAmount(e.target.value)}
            />
            {split ? (
              <div className={fin.hint} data-plain-split="">
                {split}
              </div>
            ) : null}
          </div>
        </div>
        {bad ? <p className={fin.formError}>{t('fin.err.invalid')}</p> : null}
        <Refusal error={update.error} />
        <div className={fin.modalActions}>
          <button
            type="button"
            className={cx(fin.linkish, css.linesLink)}
            data-plain-lines=""
            onClick={onLines}
          >
            {t('fin.plain.lines')}
          </button>
          <button type="button" className={fin.btn} onClick={onClose}>
            {t('fin.cancel')}
          </button>
          <button type="submit" className={cx(fin.btn, fin.primary)} disabled={update.isPending || !lines}>
            {update.isPending ? t('fin.saving') : t('fin.save')}
          </button>
        </div>
      </form>
    </FinanceModal>
  );
}
