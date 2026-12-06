/**
 * “Also for new payments from {party}” (from the payment rules minor): off until the owner ticks it. Ticked, the answer
 * the owner gives is kept as their rule, and the party's new payments are booked by themselves with it.
 */
import { cx } from '../../components/cx';
import type { FinanceFormat } from './format';
import css from './PaymentGroups.module.css';

export function RememberRule({
  name,
  checked,
  disabled,
  inModal,
  fmt,
  onChange,
}: {
  /** The party, as its payments name it; null when they name none. */
  name: string | null;
  checked: boolean;
  disabled?: boolean | undefined;
  /** Under the answer menu's choices rather than at a card's foot. */
  inModal?: boolean | undefined;
  fmt: FinanceFormat;
  onChange: (checked: boolean) => void;
}) {
  const { t } = fmt;
  return (
    <label className={cx(css.remember, inModal && css.inModal)} data-remember-rule={checked ? 'on' : 'off'}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>
        {name ? t('fin.pr.remember', { name }) : t('fin.pr.rememberNoName')}
        <small>{t('fin.pr.rememberLine')}</small>
      </span>
    </label>
  );
}
