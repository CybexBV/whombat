/**
 * Overview → money picture row above the business cards: *Yours to spend*, *Keep aside*, and *Coming in*, with a
 * plain-English *Why?* breakdown. Computes all figures through `@whombat/core/finance`'s pure functions so Overview,
 * Dusty and the phone never disagree and never overstate what the owner can spend.
 */
import type { FinanceAdministrationSummary, FinanceBusinessFigures } from '@whombat/core';
import {
  type BusinessMoneyPicture,
  businessMoneyPicture,
  type CombinedMoneyPicture,
  combinedMoneyPicture,
  currencyExponent,
  type MoneyCaveat,
} from '@whombat/core/finance';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import type { FinanceFormat } from './format';
import css from './MoneyPicture.module.css';
import { fin, TabLink, today } from './parts';

/**
 * Whole units when there are no fractional minor units in EUR, exact minor units otherwise. `rough` (an old bank
 * balance) rounds down to whole currency units so minor units never claim precision the figure doesn't have and
 * rounding down never overstates what is available.
 */
export function heroAmount(minor: number, currency: string, fmt: FinanceFormat, rough = false): string {
  const factor = 10 ** currencyExponent(currency);
  if (rough) return wholeAmount(Math.floor(minor / factor) * factor, currency, fmt);
  if (currency === 'EUR' && minor % factor === 0) return fmt.whole(minor / factor);
  return fmt.money(minor, currency);
}

/** Whole currency units for rough estimates and short summaries, respecting zero-decimal currencies like JPY. */
export function wholeAmount(minor: number, currency: string, fmt: FinanceFormat): string {
  const exponent = currencyExponent(currency);
  if (exponent === 0) return fmt.money(Math.round(minor), currency);
  const units = Math.round(minor / 10 ** exponent);
  if (currency === 'EUR') return fmt.whole(units);
  const sign = units < 0 ? '−' : '';
  const formatted = fmt.count(Math.abs(units));
  if (currency === 'USD') return `${sign}$${formatted}`;
  return `${sign}${currency}\u00a0${formatted}`;
}

export function MoneyPicture({
  summaries,
  figuresOf,
  only,
  fmt,
}: {
  summaries: readonly FinanceAdministrationSummary[];
  figuresOf: ReadonlyMap<string, FinanceBusinessFigures>;
  /** Set when one business is picked in the header; undefined when "All businesses" is picked. */
  only?: string;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const [whyOpen, setWhyOpen] = useState(false);
  const day = today();
  const list: FinanceBusinessFigures[] = [];
  const nameOf = new Map(summaries.map((s) => [s.id, s.legalName]));
  for (const s of summaries) {
    const f = figuresOf.get(s.id);
    if (f) list.push(f);
  }
  if (list.length === 0) return null;

  const pictures = list.map((f) =>
    businessMoneyPicture(f, {
      today: day,
      name: list.length > 1 ? nameOf.get(f.administrationId) : undefined,
    }),
  );
  const combined = combinedMoneyPicture(pictures);
  const cur = combined.currency;
  const stale = combined.bankStale && combined.bankAt !== null;
  const singleAdminId = only ?? (list.length === 1 ? list[0]?.administrationId : undefined);
  const importSearch = singleAdminId
    ? { admin: singleAdminId, kind: 'camt053' as const }
    : { kind: 'camt053' as const };
  const openSearch = singleAdminId
    ? { admin: singleAdminId, report: 'open' as const }
    : { report: 'open' as const };

  return (
    <section className={cx(fin.card, css.card)} aria-label={t('fin.mp.label')} data-money-picture="">
      <div className={css.grid}>
        {/* 1. Yours to spend */}
        <div className={css.cell} data-money-cell="spendable">
          <div className={css.head}>
            <span className={fin.label}>{t('fin.mp.spendable')}</span>
            <button
              type="button"
              className={css.whyBtn}
              aria-expanded={whyOpen}
              data-money-why=""
              onClick={() => setWhyOpen((v) => !v)}
            >
              <span>{t(whyOpen ? 'fin.mp.hideWhy' : 'fin.mp.why')}</span>
              <Icon icon={whyOpen ? ChevronUp : ChevronDown} size={13} />
            </button>
          </div>
          {combined.spendable !== null ? (
            // An old bank balance says its day right beside the figure, not only under it.
            <div className={css.figRow} data-money-figure="">
              <span
                className={cx(css.big, combined.spendable < 0 && fin.warnText)}
                data-money-spendable={combined.spendable}
              >
                {heroAmount(combined.spendable, cur, fmt, stale)}
              </span>
              {stale && combined.bankAt ? (
                <span className={css.age} data-money-stale={combined.bankAt}>
                  {t('fin.mp.stale', { day: fmt.dayShort(combined.bankAt) })}
                </span>
              ) : null}
            </div>
          ) : combined.foreignOnly ? (
            <span className={css.bigText} data-money-foreign-only="">
              {cur === 'EUR' ? t('fin.mp.foreignOnly') : t('fin.mp.foreignOnlyCur', { currency: cur })}
            </span>
          ) : (
            <span className={css.big} data-money-spendable="unknown">
              —
            </span>
          )}
          <SpendableSub combined={combined} importSearch={importSearch} fmt={fmt} />
        </div>

        {/* 2. Keep aside */}
        <div className={css.cell} data-money-cell="keepAside">
          <span className={fin.label}>{t('fin.mp.keepAside')}</span>
          <span className={css.val} data-money-keep-aside={combined.keepAside}>
            {heroAmount(combined.keepAside, cur, fmt)}
          </span>
          <KeepAsideSub combined={combined} fmt={fmt} />
        </div>

        {/* 3. Coming in */}
        <TabLink tab="reports" search={openSearch} className={css.cell} data-money-cell="comingIn">
          <span className={fin.label}>{t('fin.mp.comingIn')}</span>
          <span className={css.val} data-money-coming-in={combined.comingIn}>
            {heroAmount(combined.comingIn, cur, fmt)}
          </span>
          <span className={css.sub}>
            {combined.comingInInvoices === 0 ? (
              t('fin.mp.comingInNone')
            ) : (
              <>
                {fmt.tp('fin.mp.comingInCount', combined.comingInInvoices)}
                {combined.lateSalesCount > 0 ? (
                  <>
                    {' · '}
                    <span className={fin.tileWarn} data-money-late={combined.lateSalesCount}>
                      {fmt.tp('fin.mp.comingInLate', combined.lateSalesCount)}
                    </span>
                  </>
                ) : null}
              </>
            )}
          </span>
        </TabLink>
      </div>

      {whyOpen ? <WhyBreakdown combined={combined} fmt={fmt} /> : null}
    </section>
  );
}

function SpendableSub({
  combined,
  importSearch,
  fmt,
}: {
  combined: CombinedMoneyPicture;
  importSearch: { admin?: string; kind: 'camt053' };
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  if (combined.spendable === null) {
    if (combined.foreignOnly) {
      const foreignText = combined.otherCurrencies
        .map((c) =>
          c.amount !== null && c.at
            ? t('fin.mp.foreignOn', { amount: fmt.money(c.amount, c.currency), day: fmt.dayShort(c.at) })
            : t('fin.mp.foreignNoStatements', { currency: c.currency }),
        )
        .join(' · ');
      return <span className={css.sub}>{foreignText}</span>;
    }
    if (combined.noBankAccounts) {
      return <span className={css.sub}>{t('fin.mp.noBank')}</span>;
    }
    return (
      <span className={css.sub} data-money-no-statements="">
        {t('fin.mp.noStatements')} ·{' '}
        <TabLink tab="import" search={importSearch} className={fin.linkish}>
          {t('fin.mp.addStatements')}
        </TabLink>
      </span>
    );
  }
  // What the figure leaves out: accounts without statements, and businesses whose bank isn't known (with their tax and
  // bills). One way to add statements, at the end, serves an old balance too.
  const left = combined.notCounted;
  const accounts = combined.accountsNotCounted;
  // Statements are asked for only where an account lacks them: a business without a bank account, or with only
  // foreign ones, has none to add.
  const leftWithout = left.filter((b) => b.bankStatus === 'no_statements');
  // Straight to the one business left out, unless the link also serves accounts of the businesses counted.
  const onlyLeft = leftWithout.length === 1 && accounts === 0 ? leftWithout[0] : undefined;
  const addSearch = onlyLeft ? { admin: onlyLeft.administrationId, kind: 'camt053' as const } : importSearch;
  const add = (
    <TabLink tab="import" search={addSearch} className={fin.linkish}>
      {t('fin.mp.addStatements')}
    </TabLink>
  );
  const stale = combined.bankStale && combined.bankAt;
  return (
    <>
      {stale ? (
        // Its own way to newer statements, unless the line below already has one.
        leftWithout.length === 0 && accounts === 0 ? (
          <span className={css.sub}>
            <TabLink tab="import" search={importSearch} className={fin.linkish}>
              {t('fin.mp.addNewerStatementsStart')}
            </TabLink>
          </span>
        ) : null
      ) : combined.bankAt ? (
        <span className={css.sub}>{t('fin.mp.asOf', { day: fmt.dayShort(combined.bankAt) })}</span>
      ) : null}
      {accounts > 0 ? (
        <span className={cx(css.sub, css.subWarn)} data-money-accounts-not-counted={accounts}>
          {fmt.tp('fin.mp.accountsNotCounted', accounts)}
          {leftWithout.length === 0 ? <> · {add}</> : null}
        </span>
      ) : null}
      {left.length > 0 ? (
        <span
          className={cx(css.sub, css.subWarn)}
          data-money-not-counted={left.map((b) => b.administrationId).join(' ')}
        >
          {t('fin.mp.notCounted', { names: left.map((b) => b.name ?? '').join(', ') })}
          {leftWithout.length > 0 ? <> · {add}</> : null}
        </span>
      ) : null}
    </>
  );
}

function KeepAsideSub({ combined, fmt }: { combined: CombinedMoneyPicture; fmt: FinanceFormat }) {
  const { t } = fmt;
  const cur = combined.currency;
  if (combined.keepAside === 0) {
    if (combined.vatRefund > 0) {
      return (
        <span className={css.sub} data-money-vat-refund={combined.vatRefund}>
          {t('fin.mp.vatRefundNote', { amount: wholeAmount(combined.vatRefund, cur, fmt) })}
        </span>
      );
    }
    return <span className={css.sub}>{t('fin.mp.keepAsideNone')}</span>;
  }
  if (combined.hasTaxEstimate) {
    const est = wholeAmount(combined.taxEstimateTotal, cur, fmt);
    const onlyEst = combined.vatOwed === 0 && combined.taxBills === 0;
    return (
      <span className={css.sub} data-money-estimated={combined.taxEstimateTotal}>
        {t(onlyEst ? 'fin.mp.estimateOnly' : 'fin.mp.estimateSub', { amount: est })}
      </span>
    );
  }
  const key =
    combined.vatOwed > 0 && combined.taxBills > 0
      ? 'fin.mp.keepAsideExact'
      : combined.vatOwed > 0
        ? 'fin.mp.keepAsideVatOnly'
        : 'fin.mp.keepAsideTaxOnly';
  return <span className={css.sub}>{t(key)}</span>;
}

function estimateRowKey(businesses: readonly BusinessMoneyPicture[]) {
  const kinds = new Set(
    businesses.map((b) => b.taxEstimate?.kind).filter((k): k is 'vpb' | 'income_tax' => Boolean(k)),
  );
  if (kinds.size === 1 && kinds.has('vpb')) return 'fin.mp.whyMinusEstimateVpb' as const;
  if (kinds.size === 1 && kinds.has('income_tax')) return 'fin.mp.whyMinusEstimateIb' as const;
  return 'fin.mp.whyMinusEstimateMixed' as const;
}

function caveatLine(
  c: MoneyCaveat,
  currency: string,
  fmt: FinanceFormat,
): { text: string; warn: boolean } | null {
  const { t } = fmt;
  const prefix = c.businessName ? `${c.businessName}: ` : '';
  const name = c.businessName;
  switch (c.kind) {
    case 'no_statements':
      return {
        text: name ? t('fin.mp.whyNoStatementsOf', { name }) : t('fin.mp.whyNoStatements'),
        warn: true,
      };
    case 'no_bank':
      return { text: name ? t('fin.mp.whyNoBankOf', { name }) : t('fin.mp.whyNoBank'), warn: true };
    case 'foreign_only':
      return {
        text: name ? t('fin.mp.whyForeignOnlyOf', { name }) : t('fin.mp.whyForeignOnly'),
        warn: true,
      };
    case 'missing_statements':
      return { text: `${prefix}${fmt.tp('fin.mp.whyMissingStatements', c.count)}`, warn: true };
    case 'bank_gap':
      return {
        text: `${prefix}${t('fin.mp.whyBankGap', { amount: fmt.money(Math.abs(c.amount), currency) })}`,
        warn: true,
      };
    case 'waiting_payments':
      return { text: `${prefix}${fmt.tp('fin.mp.whyWaitingPayments', c.count)}`, warn: true };
    case 'vat_to_decide':
      return { text: `${prefix}${fmt.tp('fin.mp.whyVatToDecide', c.count)}`, warn: true };
    // An old balance shows beside the figure and the bank row; a tax estimate has a row of its own.
    case 'stale_bank':
    case 'tax_estimated':
      return null;
  }
}

function WhyBreakdown({ combined, fmt }: { combined: CombinedMoneyPicture; fmt: FinanceFormat }) {
  const { t } = fmt;
  const cur = combined.currency;
  // The sum is of the businesses whose bank is known, and only they are described beside it (a business left out only
  // by why it is); with none, it shows what would come off.
  const parts = combined.spendable !== null ? combined.spendableFrom : combined;
  const partsOf = combined.spendable !== null ? combined.spendableFrom.businesses : combined.businesses;
  const minus = (cents: number) => (cents === 0 ? fmt.money(0, cur) : `−${fmt.money(cents, cur)}`);
  const notes: { key: string; kind?: MoneyCaveat['kind']; text: string; warn: boolean }[] = [];

  if (parts.vatRefund > 0) {
    notes.push({
      key: 'vat-refund',
      text: t('fin.mp.vatRefundNote', { amount: fmt.money(parts.vatRefund, cur) }),
      warn: false,
    });
  }
  if (parts.billsLater > 0) {
    notes.push({
      key: 'bills-later',
      text: t('fin.mp.whyBillsLater', { amount: fmt.money(parts.billsLater, cur) }),
      warn: false,
    });
  }
  if (combined.otherCurrencies.length > 0) {
    const balances = combined.otherCurrencies
      .map((c) =>
        c.amount !== null && c.at
          ? t('fin.mp.foreignOn', { amount: fmt.money(c.amount, c.currency), day: fmt.dayShort(c.at) })
          : t('fin.mp.foreignNoStatements', { currency: c.currency }),
      )
      .join(', ');
    notes.push({
      key: 'foreign',
      text: t('fin.mp.whyForeign', { currency: cur, balances }),
      warn: false,
    });
  }
  if (combined.otherCurrencyBusinesses.length > 0) {
    const names = combined.otherCurrencyBusinesses
      .map((b) => b.name ?? b.currency)
      .filter(Boolean)
      .join(', ');
    notes.push({
      key: 'other-biz',
      text: t('fin.mp.whyOtherBiz', { names }),
      warn: false,
    });
  }
  parts.caveats.forEach((c, idx) => {
    const line = caveatLine(c, cur, fmt);
    if (line) notes.push({ key: `cav-${idx}`, kind: c.kind, ...line });
  });

  return (
    <div className={css.why} data-money-why-panel="">
      <p className={css.whyHead}>{t('fin.mp.whyTitle')}</p>
      <ul className={css.sumList}>
        <li className={css.sumRow} data-money-why-row="bank">
          <span>
            {combined.bankAt
              ? t('fin.mp.whyBank', { day: fmt.dayShort(combined.bankAt) })
              : t('fin.mp.whyBankUnknown')}
          </span>
          <span className={css.sumAmt}>
            {combined.bankAmount !== null ? fmt.money(combined.bankAmount, cur) : '—'}
          </span>
        </li>
        {parts.vatOwed > 0 ? (
          <li className={css.sumRow} data-money-why-row="vat">
            <span>{t('fin.mp.whyMinusVat')}</span>
            <span className={css.sumAmt}>{minus(parts.vatOwed)}</span>
          </li>
        ) : null}
        {parts.taxBills > 0 ? (
          <li className={css.sumRow} data-money-why-row="tax-bills">
            <span>{t('fin.mp.whyMinusTaxBills')}</span>
            <span className={css.sumAmt}>{minus(parts.taxBills)}</span>
          </li>
        ) : null}
        {parts.taxEstimateTotal > 0 ? (
          <li className={css.sumRow} data-money-why-row="tax-estimate">
            <span>{t(estimateRowKey(partsOf))}</span>
            <span className={css.sumAmt}>{minus(parts.taxEstimateTotal)}</span>
          </li>
        ) : null}
        <li className={css.sumRow} data-money-why-row="bills">
          <span>{t(parts.billsDueSoonExact ? 'fin.mp.whyMinusBillsSoon' : 'fin.mp.whyMinusBillsAll')}</span>
          <span className={css.sumAmt}>{minus(parts.billsDueSoon)}</span>
        </li>
        <li className={cx(css.sumRow, css.sumTotal)} data-money-why-row="total">
          <span>{t('fin.mp.whyTotal')}</span>
          <span className={css.sumAmt}>
            {combined.spendable !== null ? fmt.money(combined.spendable, cur) : '—'}
          </span>
        </li>
      </ul>
      <ul className={css.notes}>
        <li>{t('fin.mp.whyNeverCounted')}</li>
        {notes.map((n) => (
          <li key={n.key} className={n.warn ? css.noteWarn : undefined} data-money-why-note={n.kind ?? n.key}>
            {n.text}
          </li>
        ))}
      </ul>
    </div>
  );
}
