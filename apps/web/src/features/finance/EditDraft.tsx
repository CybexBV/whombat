/**
 * Changing a draft booking (Whombat finance.md), from its document, the journal's drafts or its bank line: its day, its
 * words and its lines (each line's account, debit or credit and VAT, and lines added or taken out), saved against the
 * version the owner saw. A line Whombat put on the suspense account because it didn't know better shows “Choose an
 * account” until the owner picks one, suspense too. Choosing reverse charge on a purchase line brings the VAT due and
 * input VAT in beside it, as Whombat books them itself. A bank line's draft keeps its line on the bank account as the
 * bank gave it: that is what happened, the rest is how to book it.
 */
import { useFinanceBankAccounts, useFinanceChange, useFinanceChart } from '@whombat/client/finance/react';
import type { FinanceAccount, FinanceAdministration, FinanceProposal, VatCode } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { currencyExponent, draftBooksNoInputVat, vatSchemeOn } from '@whombat/core/finance';
import { X } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useAccountLabel } from './accountNames';
import { useFinanceFormat } from './format';
import { proposalItemLabel } from './lookWords';
import {
  amountText,
  bankAccountLine,
  bookingTotals,
  type DraftRow,
  draftRows,
  isPlaceholder,
  newDraftRow,
  rateFor,
  rowsToLines,
  rowsWithAccount,
  rowsWithAmount,
  rowsWithVat,
  VAT_CHOICES,
} from './model';
import { ChartCut, Dot, FinanceModal, fin, Refusal } from './parts';

export function EditDraft({
  burrow,
  proposal: given,
  currency,
  admin,
  onClose,
}: {
  burrow: string;
  proposal: FinanceProposal;
  /** The business's own currency, which a booking's amounts are in. */
  currency: string | null | undefined;
  /** The business's VAT scheme info, so reverse charge drops input VAT in KOR/exempt periods. */
  admin?: Pick<FinanceAdministration, 'vatFiling' | 'vatSchemes'> | null;
  onClose: () => void;
}) {
  const fmt = useFinanceFormat();
  const { t, locale } = fmt;
  const label = useAccountLabel();
  // Amounts are typed with the books' own decimals (none in yen, three in dinars).
  const exponent = currencyExponent(currency);
  // The draft as the form opened it: a newer one read meanwhile must make the save stale, not take these rows.
  const [proposal] = useState(given);
  const chart = useFinanceChart(burrow, proposal.administrationId);
  const accounts = chart.data?.accounts ?? [];
  const suspense = accounts.find((a) => a.role === 'suspense')?.code ?? null;
  const banks = useFinanceBankAccounts(
    proposal.bankLineId
      ? { params: { burrow }, query: { administrationId: proposal.administrationId } }
      : null,
  );
  const fixed = bankAccountLine(
    proposal,
    banks.data?.bankAccounts.map((b) => b.accountCode),
  );
  // Rows are keyed by their place in the draft as opened (`draftRows`), and the fixed one can't be taken out.
  const fixedKey = fixed === null ? null : fixed + 1;
  const update = useFinanceChange(burrow, api.finance.proposalsUpdate);
  const [entryDate, setEntryDate] = useState(proposal.entryDate);
  const [description, setDescription] = useState(proposal.description);
  const [rows, setRows] = useState<DraftRow[]>(() => draftRows(proposal.lines, suspense, locale, exponent));
  const [bad, setBad] = useState(false);
  // No input VAT on a credit note of a purchase that deducted none, or on a KOR or exempt day (the date as edited here).
  const noInputVat = draftBooksNoInputVat({
    creditedBooking: proposal.creditedBooking,
    schemeOnDay: admin ? vatSchemeOn(admin.vatSchemes, entryDate, admin.vatFiling) : null,
  });
  // A line under reverse charge takes its VAT rows along with its amount and its account.
  const setAmount = (key: number, amount: Partial<Pick<DraftRow, 'debit' | 'credit'>>) =>
    setRows((rs) =>
      rowsWithAmount(rs, key, amount, accounts, locale, exponent, noInputVat, currency ?? null),
    );
  const setAccount = (key: number, account: string) =>
    setRows((rs) =>
      rowsWithAccount(rs, key, account, accounts, locale, exponent, noInputVat, currency ?? null),
    );
  const isInvoiceDraft = proposal.kind === 'purchase' || proposal.kind === 'sales';
  // The bank's own line counts and goes back as it came, even if it was typed in before the bank accounts were known.
  const kept = rows.map((r) => (r.key === fixedKey && r.line ? savedRow(r, locale, exponent) : r));
  const totals = bookingTotals(rowsToLines(kept, description, exponent, locale, accounts) ?? []);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const lines = rowsToLines(kept, description.trim(), exponent, locale, accounts);
    if (!lines) {
      setBad(true);
      return;
    }
    setBad(false);
    update.mutate(
      {
        params: { proposalId: proposal.id },
        body: { expectedVersion: proposal.version, entryDate, description: description.trim(), lines },
      },
      { onSuccess: onClose },
    );
  };

  return (
    <FinanceModal onClose={onClose} title={t('fin.editDraft')} width="lg">
      <form className={fin.modalBody} onSubmit={submit} data-edit-draft={proposal.id}>
        <div className={cx(fin.form, fin.flush)}>
          <div className={fin.fld}>
            <label htmlFor="fin-draft-date">{t('fin.jr.newDate')}</label>
            <input
              id="fin-draft-date"
              className={fin.inp}
              type="date"
              value={entryDate}
              required
              onChange={(e) => setEntryDate(e.target.value)}
            />
          </div>
          <div className={fin.fld}>
            <label htmlFor="fin-draft-what">{t('fin.jr.newWhat')}</label>
            <input
              id="fin-draft-what"
              className={fin.inp}
              value={description}
              maxLength={200}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
        </div>
        <div className={fin.tableWrap}>
          <table className={fin.lines}>
            <thead>
              <tr>
                <th>{t('fin.jr.lineAccount')}</th>
                <th>{t('fin.jr.lineDebit')}</th>
                <th>{t('fin.jr.lineCredit')}</th>
                <th>{t('fin.col.vat')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                if (r.key === fixedKey && r.line)
                  return (
                    <BankRow key={r.key} n={i + 1} row={savedRow(r, locale, exponent)} accounts={accounts} />
                  );
                // A line Whombat parked, or one the owner added, offers no account until one is chosen.
                const unchosen = !r.line || !r.account || isPlaceholder(r.line, suspense);
                const vatChoices: readonly (VatCode | '')[] = [
                  '',
                  ...VAT_CHOICES,
                  ...(r.vatCode === 'review' ? (['review'] as const) : []),
                ];
                const chosenAccount = accounts.find((a) => a.code === (r.account || r.line?.accountCode));
                const itemSide =
                  chosenAccount?.role === 'receivables'
                    ? 'receivable'
                    : chosenAccount?.role === 'payables'
                      ? 'payable'
                      : null;
                const itemInfo =
                  r.line?.itemRef && (!chosenAccount || itemSide !== null)
                    ? (proposal.items?.find(
                        (it) => it.itemRef === r.line?.itemRef && (!itemSide || it.side === itemSide),
                      ) ?? null)
                    : null;
                const itemLabel = itemInfo
                  ? proposalItemLabel(itemInfo, isInvoiceDraft, (k, v) => t(k as never, v))
                  : null;
                return (
                  <tr
                    key={r.key}
                    data-draft-row={i + 1}
                    data-unchosen={unchosen && !r.account ? '' : undefined}
                  >
                    <td>
                      <select
                        className={fin.inp}
                        aria-label={t('fin.jr.lineAccount')}
                        value={r.account}
                        onChange={(e) => setAccount(r.key, e.target.value)}
                      >
                        {unchosen ? <option value="">{t('fin.jr.chooseAccount')}</option> : null}
                        {accounts.map((a) => (
                          <option key={a.code} value={a.code}>
                            {label(a)}
                          </option>
                        ))}
                        {r.account && !accounts.some((a) => a.code === r.account) ? (
                          <option value={r.account}>{r.account}</option>
                        ) : null}
                      </select>
                      {itemLabel && itemInfo ? (
                        <div
                          className={cx(fin.hint, !itemInfo.inBooks && fin.warnText)}
                          data-line-item={itemInfo.itemRef}
                        >
                          {itemLabel}
                        </div>
                      ) : null}
                    </td>
                    <td>
                      <input
                        className={cx(fin.inp, fin.inpNum)}
                        aria-label={t('fin.jr.lineDebit')}
                        inputMode="decimal"
                        value={r.debit}
                        onChange={(e) => setAmount(r.key, { debit: e.target.value })}
                      />
                    </td>
                    <td>
                      <input
                        className={cx(fin.inp, fin.inpNum)}
                        aria-label={t('fin.jr.lineCredit')}
                        inputMode="decimal"
                        value={r.credit}
                        onChange={(e) => setAmount(r.key, { credit: e.target.value })}
                      />
                    </td>
                    <td>
                      <select
                        className={fin.inp}
                        aria-label={t('fin.col.vat')}
                        value={r.vatCode}
                        onChange={(e) =>
                          setRows((rs) =>
                            rowsWithVat(
                              rs,
                              r.key,
                              e.target.value as VatCode | '',
                              accounts,
                              locale,
                              exponent,
                              noInputVat,
                              currency ?? null,
                            ),
                          )
                        }
                      >
                        {vatChoices.map((c) => (
                          <option key={c || '-'} value={c}>
                            {c
                              ? t(`fin.vat.${c}`, { rate: rateFor(c, r.line?.vatRate ?? null) ?? '' })
                              : t('fin.none')}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td>
                      {rows.length > 1 ? (
                        <button
                          type="button"
                          className={cx(fin.btn, fin.small)}
                          aria-label={t('fin.jr.lineRemove', { n: i + 1 })}
                          onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
                        >
                          <Icon icon={X} size={14} />
                        </button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {fixedKey !== null ? (
          <p className={cx(fin.txt, fin.small13, fin.muted)}>{t('fin.jr.bankLineFixed')}</p>
        ) : null}
        <ChartCut chart={chart.data} />
        <div className={fin.filters}>
          <button
            type="button"
            className={fin.linkish}
            onClick={() => setRows((rs) => [...rs, newDraftRow(rs)])}
          >
            {t('fin.jr.addLine')}
          </button>
          <span className={cx(fin.stateLine, fin.push)}>
            <Dot tone={totals.balanced ? 'ok' : 'warn'} />
            {t(totals.balanced ? 'fin.balanced' : 'fin.unbalanced')} · {fmt.money(totals.debit, currency)} /{' '}
            {fmt.money(totals.credit, currency)}
          </span>
        </div>
        {bad ? <p className={fin.formError}>{t('fin.err.invalid')}</p> : null}
        <Refusal error={update.error} />
        <div className={fin.modalActions}>
          <button type="button" className={fin.btn} onClick={onClose}>
            {t('fin.cancel')}
          </button>
          <button
            type="submit"
            className={cx(fin.btn, fin.primary)}
            // A bank line's draft waits until its line on the bank account is known, so that line goes back unchanged.
            disabled={update.isPending || (!!proposal.bankLineId && banks.isPending)}
          >
            {update.isPending ? t('fin.saving') : t('fin.save')}
          </button>
        </div>
      </form>
    </FinanceModal>
  );
}

/** A row as its line was saved. */
function savedRow(row: DraftRow, locale: string, exponent: number): DraftRow {
  const line = row.line;
  if (!line) return row;
  return {
    ...row,
    account: line.accountCode,
    debit: amountText(line.debit, locale, exponent),
    credit: amountText(line.credit, locale, exponent),
    vatCode: line.vatCode ?? '',
  };
}

/** The line on the bank account of a bank line's draft: shown in the form's own fields, none of them to change. */
function BankRow({ n, row, accounts }: { n: number; row: DraftRow; accounts: readonly FinanceAccount[] }) {
  const { t } = useFinanceFormat();
  const label = useAccountLabel();
  const account = accounts.find((a) => a.code === row.account);
  return (
    <tr data-draft-row={n} data-bank-account-line="">
      <td>
        <select className={fin.inp} aria-label={t('fin.jr.lineAccount')} value={row.account} disabled>
          <option value={row.account}>{account ? label(account) : row.account}</option>
        </select>
      </td>
      <td>
        <input
          className={cx(fin.inp, fin.inpNum)}
          aria-label={t('fin.jr.lineDebit')}
          value={row.debit}
          readOnly
          disabled
        />
      </td>
      <td>
        <input
          className={cx(fin.inp, fin.inpNum)}
          aria-label={t('fin.jr.lineCredit')}
          value={row.credit}
          readOnly
          disabled
        />
      </td>
      <td>
        <select className={fin.inp} aria-label={t('fin.col.vat')} value={row.vatCode} disabled>
          <option value={row.vatCode}>
            {row.vatCode ? t(`fin.vat.${row.vatCode}`, { rate: '' }) : t('fin.none')}
          </option>
        </select>
      </td>
      <td />
    </tr>
  );
}
