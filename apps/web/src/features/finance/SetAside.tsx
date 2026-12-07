/**
 * Overview → a business's card: *Keep aside for tax* (a box at session minor 72). The VAT the books say is owed today
 * and the provisional assessments the owner entered, less what was paid on them: money in the bank that isn't the
 * owner's to spend. VAT to get back is named but never counted against it, so the figure never reads as room to
 * spend. The owner enters the assessments behind *Assessments*.
 */
import { useFinanceChange, useFinanceTaxAssessments } from '@whombat/client/finance/react';
import type { FinanceAdministration, FinanceSetAside, FinanceTaxAssessments } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { formatFiscalYearLabel } from '@whombat/core/finance';
import { type FormEvent, useState } from 'react';
import { cx } from '../../components/cx';
import type { FinanceFormat } from './format';
import { decimalText, typedAmount } from './model';
import { FinanceModal, fin, Refusal } from './parts';
import css from './SetAside.module.css';

export function SetAside({
  burrow,
  admin,
  aside,
  currency,
  fmt,
}: {
  burrow: string;
  admin: FinanceAdministration;
  aside: FinanceSetAside;
  currency: string;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const [open, setOpen] = useState(false);
  const canEnter = admin.formKind === 'bv' || admin.formKind === 'eenmanszaak';
  // Whole euros, as the tiles above it.
  const money = (cents: number) =>
    currency === 'EUR' ? fmt.whole(Math.round(cents / 100)) : fmt.money(cents, currency);
  const parts = [
    aside.vat ? t('fin.aside.vat', { amount: money(aside.vat) }) : null,
    ...aside.assessments
      .filter((a) => a.open > 0)
      .map((a) => t(`fin.aside.${a.kind}`, { year: formatFiscalYearLabel(a), amount: money(a.open) })),
    aside.estimate && aside.estimate.amount > 0
      ? t('fin.mp.setAsideEstimate', { amount: money(aside.estimate.amount) })
      : null,
  ].filter((p): p is string => p !== null);
  return (
    <div className={css.aside} data-set-aside={aside.amount}>
      <div className={css.main}>
        <span className={fin.label}>{t('fin.aside.label')}</span>
        <span className={fin.tileV}>{money(aside.amount)}</span>
        <span className={fin.tileS}>{aside.amount > 0 ? t('fin.aside.line') : t('fin.aside.none')}</span>
        {parts.length > 0 ? (
          <span className={fin.tileS} data-set-aside-estimate={aside.estimate?.amount ?? undefined}>
            {parts.join(' · ')}
          </span>
        ) : null}
        {aside.vatRefund > 0 ? (
          <span className={fin.tileS} data-set-aside-refund={aside.vatRefund}>
            {t('fin.aside.vatRefund', { amount: money(aside.vatRefund) })}
          </span>
        ) : null}
      </div>
      {canEnter ? (
        <button
          type="button"
          className={cx(fin.btn, fin.small)}
          data-set-aside-enter=""
          onClick={() => setOpen(true)}
        >
          {t('fin.mp.taxBillsBtn')}
        </button>
      ) : null}
      {open ? (
        <AssessmentsModal
          burrow={burrow}
          admin={admin}
          currency={currency}
          fmt={fmt}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </div>
  );
}

function AssessmentsModal({
  burrow,
  admin,
  currency,
  fmt,
  onClose,
}: {
  burrow: string;
  admin: FinanceAdministration;
  currency: string;
  fmt: FinanceFormat;
  onClose: () => void;
}) {
  const { t } = fmt;
  const read = useFinanceTaxAssessments({ params: { burrow }, query: { administrationId: admin.id } });
  const data = read.data;
  return (
    <FinanceModal title={t('fin.aside.modalTitle')} onClose={onClose} width="md">
      <div className={fin.modalBody} data-assessments="">
        {data?.kind ? <p className={fin.txt}>{t(`fin.aside.modalLine.${data.kind}`)}</p> : null}
        {data?.kind
          ? data.years.map((y) => (
              <YearRow
                key={y.from}
                burrow={burrow}
                data={data}
                kind={data.kind as NonNullable<FinanceTaxAssessments['kind']>}
                year={y}
                currency={currency}
                fmt={fmt}
              />
            ))
          : null}
        <div className={fin.modalActions}>
          <button type="button" className={fin.btn} onClick={onClose}>
            {t('fin.close')}
          </button>
        </div>
      </div>
    </FinanceModal>
  );
}

/** An amount to type over: whole euros as they are, cents in the page's notation. */
const amountField = (cents: number | undefined, locale: string) =>
  cents === undefined ? '' : cents % 100 === 0 ? String(cents / 100) : decimalText(cents, locale);

/** A typed amount in cents, read as the page writes amounts: null when empty, `invalid` when it isn't one. */
const typedOrEmpty = (text: string, locale: string): number | null | 'invalid' =>
  text.trim() === '' ? null : (typedAmount(text, locale) ?? 'invalid');

function YearRow({
  burrow,
  data,
  kind,
  year,
  currency,
  fmt,
}: {
  burrow: string;
  data: FinanceTaxAssessments;
  kind: NonNullable<FinanceTaxAssessments['kind']>;
  year: { from: string; to: string };
  currency: string;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const set = useFinanceChange(burrow, api.finance.taxAssessmentSet);
  const item = data.items.find((i) => i.from === year.from);
  const [amount, setAmount] = useState(amountField(item?.amount, fmt.locale));
  const [paid, setPaid] = useState(amountField(item?.paidFromBooks ? undefined : item?.paid, fmt.locale));
  const [problem, setProblem] = useState(false);
  const label = t('fin.aside.year', { year: formatFiscalYearLabel(year) });
  const id = `fin-aside-${year.from}`;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const a = typedOrEmpty(amount, fmt.locale);
    const p = kind === 'income_tax' ? typedOrEmpty(paid, fmt.locale) : null;
    if (a === 'invalid' || p === 'invalid' || (a !== null && a < 0) || (p !== null && p < 0))
      return setProblem(true);
    setProblem(false);
    set.mutate({
      body: {
        administrationId: data.administrationId,
        kind,
        from: year.from,
        to: year.to,
        amount: a,
        ...(kind === 'income_tax' && a !== null ? { paid: p ?? 0 } : {}),
      },
    });
  };
  return (
    <form onSubmit={submit} className={css.year} data-assessment-year={year.from}>
      <div className={cx(fin.fld, css.field)}>
        <label htmlFor={`${id}-amount`}>{`${label} · ${t('fin.aside.amount')}`}</label>
        <input
          id={`${id}-amount`}
          className={cx(fin.inp, fin.inpNum)}
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
        />
      </div>
      {kind === 'income_tax' ? (
        <div className={cx(fin.fld, css.field)}>
          <label htmlFor={`${id}-paid`}>{t('fin.aside.paid')}</label>
          <input
            id={`${id}-paid`}
            className={cx(fin.inp, fin.inpNum)}
            inputMode="decimal"
            value={paid}
            onChange={(e) => setPaid(e.target.value)}
          />
        </div>
      ) : (
        <div className={cx(fin.hint, css.field)}>
          {t('fin.aside.paidFromBooks', { amount: fmt.money(item?.paid ?? 0, currency) })}
        </div>
      )}
      <button type="submit" className={cx(fin.btn, fin.small)} disabled={set.isPending}>
        {set.isPending ? t('fin.saving') : t('fin.save')}
      </button>
      {problem ? <p className={cx(fin.formError, css.wide)}>{t('fin.aside.invalid')}</p> : null}
      <div className={css.wide}>
        <Refusal error={set.error} />
      </div>
    </form>
  );
}
