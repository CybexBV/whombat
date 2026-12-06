/**
 * *A customer paid (the invoice isn't in Whombat)* in the answer menu (from the payment rules minor): the answer opens a
 * panel with the VAT on the payment, 21 %, 9 %, 0 % or *I don't know*, which leaves the VAT to the accountant. *A refund
 * from a supplier* uses the cost category pick (`CostAnswerPick`).
 */
import type { BankAnswerChoice, CustomerPaidVat } from '@whombat/core';
import { useState } from 'react';
import { cx } from '../../components/cx';
import css from './BankAnswerModal.module.css';
import type { FinanceFormat } from './format';
import { fin } from './parts';

type CustomerPaid = Extract<BankAnswerChoice, { answer: 'customer_paid' }>;

const RATES: readonly CustomerPaidVat[] = ['21', '9', '0', 'unknown'];

export function CustomerPaidPick({
  choice,
  expanded,
  pending,
  fmt,
  onToggle,
  onSubmit,
}: {
  choice: CustomerPaid;
  expanded: boolean;
  pending: boolean;
  fmt: FinanceFormat;
  onToggle: () => void;
  onSubmit: (vatRate: CustomerPaidVat) => void;
}) {
  const { t } = fmt;
  const [rate, setRate] = useState<CustomerPaidVat | null>(null);
  return (
    <div className={cx(css.item, expanded && css.itemActive)} data-answer-choice="customer_paid">
      <button
        type="button"
        className={css.itemBtn}
        disabled={!choice.available || pending}
        aria-expanded={expanded}
        data-answer-pick="customer_paid"
        onClick={onToggle}
      >
        <span className={css.itemHead}>
          <b>{t('fin.ans.customer_paid')}</b>
          {choice.accountName ? <span className={css.badge}>{choice.accountName}</span> : null}
        </span>
        <span className={css.sub}>{t('fin.ans.customer_paid.hint')}</span>
      </button>
      {expanded && choice.available ? (
        <div className={css.panel} data-answer-panel="customer_paid">
          {/* biome-ignore lint/a11y/useSemanticElements: a group of buttons, not form fields */}
          <div className={css.parts} role="group" aria-label={t('fin.ans.customer_paid.rate')}>
            {RATES.map((r) => (
              <button
                key={r}
                type="button"
                className={css.partBtn}
                aria-pressed={rate === r}
                disabled={pending}
                data-customer-paid-rate={r}
                onClick={() => setRate(r)}
              >
                <span className={css.itemHead}>
                  <b>{r === 'unknown' ? t('fin.ans.customer_paid.unknown') : `${r} %`}</b>
                </span>
                {r === 'unknown' ? (
                  <span className={css.sub}>{t('fin.ans.customer_paid.unknownHint')}</span>
                ) : null}
              </button>
            ))}
          </div>
          <div className={css.panelFoot}>
            <button
              type="button"
              className={cx(fin.btn, fin.small, fin.primary)}
              disabled={pending || rate === null}
              data-answer-submit="customer_paid"
              onClick={() => rate && onSubmit(rate)}
            >
              {t('fin.ans.submit')}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
