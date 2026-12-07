/**
 * Settings → Finance's *Show account numbers* (Whombat finance.md, “Plain words”): off by default, kept in this browser
 * only, for an owner who wants their accountant's numbers beside each category on Finance's screens. The accountant's
 * views always show them.
 */
import { cx } from '../../components/cx';
import { Toggle } from '../../components/Toggle';
import { setAccountNumbersShown, useAccountNumbers } from './accountNames';
import { useFinanceFormat } from './format';
import css from './Plain.module.css';
import { fin } from './parts';

export function AccountNumbersSetting() {
  const { t } = useFinanceFormat();
  const numbers = useAccountNumbers();
  return (
    <div className={fin.sgroup}>
      <h2>{t('fin.plain.browser')}</h2>
      <section className={fin.card} data-finance-account-numbers={numbers ? 'on' : 'off'}>
        <div className={cx(fin.row, fin.first, css.switchRow)}>
          <div className={fin.tx}>
            <b>{t('fin.plain.numbers')}</b>
            <small>{t('fin.plain.numbersLine')}</small>
          </div>
          <Toggle
            checked={numbers}
            aria-label={t('fin.plain.numbers')}
            onCheckedChange={setAccountNumbersShown}
          />
        </div>
      </section>
    </div>
  );
}
