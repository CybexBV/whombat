/**
 * The exchange rate of a document in another currency than its books' (docs/architecture/finance.md, “ECB rates”).
 * Without a draft: the ECB rate Whombat books it at, or a credit note's invoice's rate. On the booking: the rate its
 * lines carry and where it comes from, the ECB with its day or the owner. On a draft: Change rate, which converts every
 * amount in that currency again at the rate the owner gives, or back at the ECB's.
 */
import { useFinanceChange } from '@whombat/client/finance/react';
import type {
  FinanceEcbRate,
  FinanceInvoiceRate,
  FinanceProposal,
  FinanceSuggestedRate,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { useState } from 'react';
import { cx } from '../../components/cx';
import pg from './FinancePages.module.css';
import { useFinanceFormat } from './format';
import { type DraftRate, draftRateOf, rateInput } from './fxRate';
import { fxRateOf } from './model';
import { FinanceModal, fin, Refusal } from './parts';

const f = api.finance;

/** Without a draft: the ECB rate the invoice is booked at, in place of the question for a rate. */
export function EcbRateNote({ ecbRate, base }: { ecbRate: FinanceEcbRate; base: string }) {
  const fmt = useFinanceFormat();
  return (
    <p className={cx(fin.txt, fin.pad)} data-ecb-rate={ecbRate.date}>
      {fmt.t('fin.dos.fx.ecbNoDraft', {
        currency: ecbRate.currency,
        base,
        date: fmt.dayShort(ecbRate.date),
        rate: fmt.rate(ecbRate.rate),
      })}
    </p>
  );
}

/** Without a draft: the rate a credit note takes from its invoice, in place of the question for a rate. */
export function InvoiceRateNote({ invoiceRate, base }: { invoiceRate: FinanceInvoiceRate; base: string }) {
  const fmt = useFinanceFormat();
  return (
    <p className={cx(fin.txt, fin.pad)} data-invoice-rate={invoiceRate.rate}>
      {fmt.t('fin.dos.fx.invoiceNoDraft', {
        currency: invoiceRate.currency,
        base,
        rate: fmt.rate(invoiceRate.rate),
      })}
    </p>
  );
}

/** On the booking: the rate it is at and where it comes from, and Change rate while it is a document's draft. */
export function DraftRateLine({
  burrow,
  proposal,
  base,
  ecbRate,
  suggestedRate = null,
  canChange,
}: {
  burrow: string;
  proposal: FinanceProposal;
  /** The books' currency. */
  base: string | undefined;
  /** The ECB rate the document takes now, offered in Change rate. */
  ecbRate: FinanceEcbRate | null;
  /** A receipt's suggested rate (its linked bank line or stored ECB), offered in Change rate. */
  suggestedRate?: FinanceSuggestedRate | null;
  /** Whether the box takes a new rate on the draft (session minor 45+). */
  canChange: boolean;
}) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  const [changing, setChanging] = useState(false);
  const rate = draftRateOf(proposal);
  if (!rate || !base) return null;
  const values = { currency: rate.currency, base, rate: fmt.rate(rate.rate) };
  const words =
    rate.source === 'ecb' && rate.date
      ? t('fin.dos.fx.atEcb', { ...values, date: fmt.dayShort(rate.date) })
      : rate.source === 'manual'
        ? t('fin.dos.fx.atOwn', values)
        : t('fin.dos.fx.at', values);
  const changeable = canChange && proposal.status === 'draft' && !!proposal.dossierId;
  return (
    <div className={pg.waits} data-draft-rate={rate.source ?? 'mixed'}>
      <p>{words}</p>
      {changeable ? (
        <button
          type="button"
          className={cx(fin.btn, fin.small)}
          data-change-rate=""
          onClick={() => setChanging(true)}
        >
          {t('fin.dos.fx.change')}
        </button>
      ) : null}
      {changing ? (
        <ChangeRate
          burrow={burrow}
          proposal={proposal}
          rate={rate}
          base={base}
          ecbRate={ecbRate?.currency === rate.currency ? ecbRate : null}
          suggestedRate={suggestedRate?.currency === rate.currency ? suggestedRate : null}
          onClose={() => setChanging(false)}
        />
      ) : null}
    </div>
  );
}

/** The draft's rate, typed by the owner or the ECB's, saved on the draft. */
function ChangeRate({
  burrow,
  proposal: given,
  rate,
  base,
  ecbRate,
  suggestedRate,
  onClose,
}: {
  burrow: string;
  proposal: FinanceProposal;
  rate: DraftRate;
  base: string;
  ecbRate: FinanceEcbRate | null;
  suggestedRate: FinanceSuggestedRate | null;
  onClose: () => void;
}) {
  const fmt = useFinanceFormat();
  const { t, locale } = fmt;
  // The draft as the form opened it: a newer one read meanwhile makes the change stale, never changes it unseen.
  const [proposal] = useState(given);
  const update = useFinanceChange(burrow, f.proposalsUpdate);
  const [text, setText] = useState(() => rateInput(rate.rate, locale));
  const value = fxRateOf(text);
  const id = `fin-rate-${proposal.id}`;
  return (
    <FinanceModal onClose={onClose} title={t('fin.dos.fx.title')}>
      <form
        className={fin.modalBody}
        onSubmit={(e) => {
          e.preventDefault();
          if (!value) return;
          update.mutate(
            {
              params: { proposalId: proposal.id },
              body: { expectedVersion: proposal.version, fxRate: value },
            },
            { onSuccess: onClose },
          );
        }}
      >
        <p className={fin.txt}>{t('fin.dos.fx.why', { currency: rate.currency })}</p>
        <div className={fin.fld}>
          <label htmlFor={id}>{t('fin.dos.fxRate', { currency: rate.currency, base })}</label>
          <input
            id={id}
            className={cx(fin.inp, fin.inpMono)}
            inputMode="decimal"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </div>
        {ecbRate ? (
          <div className={cx(pg.waits, pg.waitsFlush)} data-ecb-rate={ecbRate.date}>
            <p>
              {t('fin.dos.fx.ecbIs', {
                currency: ecbRate.currency,
                base,
                date: fmt.dayShort(ecbRate.date),
                rate: fmt.rate(ecbRate.rate),
              })}
            </p>
            <button
              type="button"
              className={cx(fin.btn, fin.small)}
              onClick={() => setText(rateInput(ecbRate.rate, locale))}
            >
              {t('fin.dos.fx.useEcb')}
            </button>
          </div>
        ) : suggestedRate ? (
          <div className={cx(pg.waits, pg.waitsFlush)} data-suggested-rate={suggestedRate.source}>
            <p>
              {suggestedRate.source === 'bank_line'
                ? t('fin.dos.fx.bankIs', {
                    amount: fmt.money(suggestedRate.bankAmount, base),
                    currency: suggestedRate.currency,
                    rate: fmt.rateIn(suggestedRate.rate, base),
                  })
                : t('fin.dos.fx.ecbIs', {
                    currency: suggestedRate.currency,
                    base,
                    date: fmt.dayShort(suggestedRate.date),
                    rate: fmt.rate(suggestedRate.rate),
                  })}
            </p>
            <button
              type="button"
              className={cx(fin.btn, fin.small)}
              data-fill-suggested-rate={suggestedRate.source}
              onClick={() => setText(rateInput(suggestedRate.rate, locale))}
            >
              {t(suggestedRate.source === 'bank_line' ? 'fin.dos.fx.useBank' : 'fin.dos.fx.useEcb')}
            </button>
          </div>
        ) : null}
        <Refusal error={update.error} />
        <div className={fin.modalActions}>
          <button type="button" className={fin.btn} onClick={onClose}>
            {t('fin.cancel')}
          </button>
          <button type="submit" className={cx(fin.btn, fin.primary)} disabled={!value || update.isPending}>
            {update.isPending ? t('fin.saving') : t('fin.save')}
          </button>
        </div>
      </form>
    </FinanceModal>
  );
}
