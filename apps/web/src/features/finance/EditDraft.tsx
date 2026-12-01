/**
 * Changing a draft booking (Whombat finance.md), from its document, the journal's drafts or its bank line: its day, its
 * words and its lines (each line's account, debit or credit and VAT, and lines added or taken out), saved against the
 * version the owner saw. A line Whombat put on the suspense account because it didn't know better shows “Choose an
 * account” until the owner picks one, suspense too. Choosing reverse charge on a purchase line brings the VAT due and
 * input VAT in beside it, as Whombat books them itself.
 */
import { useFinanceAccounts, useFinanceChange } from '@whombat/client/finance/react';
import type { FinanceProposal, VatCode } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { X } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useFinanceFormat } from './format';
import {
  bookingTotals,
  type DraftRow,
  draftRows,
  isPlaceholder,
  newDraftRow,
  rateFor,
  rowsToLines,
  rowsWithVat,
  VAT_CHOICES,
} from './model';
import { Dot, FinanceModal, fin, Refusal } from './parts';

export function EditDraft({
  burrow,
  proposal,
  currency,
  onClose,
}: {
  burrow: string;
  proposal: FinanceProposal;
  /** The business's own currency, which a booking's amounts are in. */
  currency: string | null | undefined;
  onClose: () => void;
}) {
  const fmt = useFinanceFormat();
  const { t, locale } = fmt;
  const chart = useFinanceAccounts({
    params: { burrow, administrationId: proposal.administrationId },
    query: { limit: 200 },
  });
  const accounts = chart.data?.accounts ?? [];
  const suspense = accounts.find((a) => a.role === 'suspense')?.code ?? null;
  const update = useFinanceChange(burrow, api.finance.proposalsUpdate);
  const [entryDate, setEntryDate] = useState(proposal.entryDate);
  const [description, setDescription] = useState(proposal.description);
  const [rows, setRows] = useState<DraftRow[]>(() => draftRows(proposal.lines, suspense, locale));
  const [bad, setBad] = useState(false);
  const set = (key: number, patch: Partial<DraftRow>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const totals = bookingTotals(rowsToLines(rows, description) ?? []);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const lines = rowsToLines(rows, description.trim());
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
                // A line Whombat parked, or one the owner added, offers no account until one is chosen.
                const unchosen = !r.line || !r.account || isPlaceholder(r.line, suspense);
                const vatChoices: readonly (VatCode | '')[] = [
                  '',
                  ...VAT_CHOICES,
                  ...(r.vatCode === 'review' ? (['review'] as const) : []),
                ];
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
                        onChange={(e) => set(r.key, { account: e.target.value })}
                      >
                        {unchosen ? <option value="">{t('fin.jr.chooseAccount')}</option> : null}
                        {accounts.map((a) => (
                          <option key={a.code} value={a.code}>
                            {a.code} · {a.name}
                          </option>
                        ))}
                        {r.account && !accounts.some((a) => a.code === r.account) ? (
                          <option value={r.account}>{r.account}</option>
                        ) : null}
                      </select>
                    </td>
                    <td>
                      <input
                        className={cx(fin.inp, fin.inpNum)}
                        aria-label={t('fin.jr.lineDebit')}
                        inputMode="decimal"
                        value={r.debit}
                        onChange={(e) => set(r.key, { debit: e.target.value })}
                      />
                    </td>
                    <td>
                      <input
                        className={cx(fin.inp, fin.inpNum)}
                        aria-label={t('fin.jr.lineCredit')}
                        inputMode="decimal"
                        value={r.credit}
                        onChange={(e) => set(r.key, { credit: e.target.value })}
                      />
                    </td>
                    <td>
                      <select
                        className={fin.inp}
                        aria-label={t('fin.col.vat')}
                        value={r.vatCode}
                        onChange={(e) =>
                          setRows((rs) =>
                            rowsWithVat(rs, r.key, e.target.value as VatCode | '', accounts, locale),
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
          <button type="submit" className={cx(fin.btn, fin.primary)} disabled={update.isPending}>
            {update.isPending ? t('fin.saving') : t('fin.save')}
          </button>
        </div>
      </form>
    </FinanceModal>
  );
}
