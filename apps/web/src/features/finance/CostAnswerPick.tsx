/**
 * *Receipt lost* and *No receipt for this kind* in the quick answer modal (session minor 68), and *A refund from a
 * supplier* (from the payment rules minor): the answer opens a panel with the account the cost goes to (or comes back
 * on), starting at where this party's bookings usually go, and books it without VAT. The box offers these choices only
 * from those minors, so the web sends them only there.
 */
import type { BankAnswerChoice } from '@whombat/core';
import { useId, useState } from 'react';
import { cx } from '../../components/cx';
import { useAccountLabel } from './accountNames';
import css from './BankAnswerModal.module.css';
import type { FinanceFormat } from './format';
import { fin, PlainSelect } from './parts';

type CostChoice = Extract<
  BankAnswerChoice,
  { answer: 'receipt_lost' | 'no_receipt_kind' | 'supplier_refund' }
>;

export function CostAnswerPick({
  choice,
  expanded,
  pending,
  fmt,
  onToggle,
  onSubmit,
}: {
  choice: CostChoice;
  expanded: boolean;
  pending: boolean;
  fmt: FinanceFormat;
  onToggle: () => void;
  onSubmit: (accountCode: string) => void;
}) {
  const { t } = fmt;
  const selectId = useId();
  const label = useAccountLabel();
  // The owner's own pick, once made; until then the box's preselection, which a refetch may change.
  const [picked, setPicked] = useState<string | null>(null);
  const value = picked ?? choice.accountCode ?? '';
  const options = [
    ...(choice.accountCode ? [] : [{ value: '', label: t('fin.ans.cost.pick') }]),
    ...choice.accounts.map((a) => ({ value: a.code, label: label(a) })),
  ];
  const known = choice.accounts.some((a) => a.code === value);
  return (
    <div className={cx(css.item, expanded && css.itemActive)} data-answer-choice={choice.answer}>
      <button
        type="button"
        className={css.itemBtn}
        disabled={!choice.available || pending}
        aria-expanded={expanded}
        data-answer-pick={choice.answer}
        onClick={onToggle}
      >
        <span className={css.itemHead}>
          <b>{t(`fin.ans.${choice.answer}`)}</b>
          {choice.accountCode && choice.accountName ? (
            <span className={css.badge}>{label({ code: choice.accountCode, name: choice.accountName })}</span>
          ) : null}
        </span>
        <span className={choice.available ? css.sub : css.warn}>
          {choice.available ? t(`fin.ans.${choice.answer}.hint`) : t('fin.ans.cost.noAccounts')}
        </span>
      </button>
      {expanded && choice.available ? (
        <div className={css.panel} data-answer-panel={choice.answer}>
          <div className={fin.fld}>
            <label htmlFor={selectId}>{t('fin.ans.cost.account')}</label>
            <PlainSelect
              id={selectId}
              label={t('fin.ans.cost.account')}
              value={value}
              onChange={setPicked}
              options={options}
            />
          </div>
          <div className={css.panelFoot}>
            <button
              type="button"
              className={cx(fin.btn, fin.small, fin.primary)}
              disabled={pending || !known}
              data-answer-submit={choice.answer}
              onClick={() => onSubmit(value)}
            >
              {t('fin.ans.submit')}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
