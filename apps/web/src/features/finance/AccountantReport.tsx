/**
 * Reports → For your accountant (`finance.reportsAccountant`, release C1):
 * lists every item needing the accountant's attention in the selected period — open suspense lines,
 * unpaired clearing memorials, tax/payroll/current-account/private answers, debit balances, left-behind
 * role balances, unpaired or non-bank transit lines, uncovered set-aside own transfers, posted answers
 * matching open invoices, look-alike booked documents, stale open-item anomalies, statement balance gaps,
 * and unbooked lines in closed months or foreign currency; on a newer box the VAT returns' items too
 * (`vatAccountantRows.ts`).
 */
import { useFinanceAccountantReport } from '@whombat/client/finance/react';
import type { AccountantReportItem, FinanceAdministration } from '@whombat/core';
import { formatFiscalYearLabel } from '@whombat/core/finance';
import css from './BankAnswerModal.module.css';
import type { FinanceFormat } from './format';
import { DossierLink, EmptyCard, fin, Notice, TabLink } from './parts';
import { vatAccountantRow } from './vatAccountantRows';

export function AccountantReport({
  burrow,
  admin,
  from,
  to,
  fmt,
}: {
  burrow: string;
  admin: FinanceAdministration;
  from: string;
  to: string;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const tr = (key: string, values?: Record<string, string | number>) => t(key as never, values);
  const read = useFinanceAccountantReport({
    params: { burrow },
    query: { administrationId: admin.id, from, to },
  });

  if (read.error && !read.data) {
    return <EmptyCard title={t('fin.loadFailed')} />;
  }
  const report = read.data;
  if (!report) return null;

  const currency = report.currency;

  const describe = (
    item: AccountantReportItem,
  ): {
    key: string;
    date: string;
    what: string;
    detail: string;
    warn?: string;
    amount: { cents: number; currency: string } | null;
    dossierId?: string | null;
    bankTab?: boolean;
    /** The month of its booking in All bookings, where it can be undone and answered again. */
    bookingsMonth?: string;
    /** A pair the double check holds in To do until the owner answers. */
    held?: boolean;
    /** A cost without a receipt the owner changed by hand before it was posted. */
    edited?: boolean;
  } => {
    switch (item.kind) {
      case 'suspense_open':
        return {
          key: `susp:${item.entryId}:${item.accountCode}`,
          date: item.entryDate,
          what: t('fin.acct.kind.suspense_open'),
          detail: [
            item.counterpartyName,
            item.description,
            t('fin.acct.note.account', { code: item.accountCode, name: item.accountName }),
            t('fin.acct.note.entry', { entry: item.entryNumber }),
          ]
            .filter(Boolean)
            .join(' · '),
          // Left for the accountant with the invoice's own VAT: that VAT is a guess for them to check.
          ...(item.vatGuess ? { warn: t('fin.acct.vatGuess') } : {}),
          amount: { cents: item.debit - item.credit, currency },
          bookingsMonth: item.entryDate.slice(0, 7),
        };
      case 'suspense_unpaired_memorial':
        return {
          key: `mem:${item.entryId}:${item.lineId}`,
          date: item.entryDate,
          what: t('fin.acct.kind.suspense_unpaired_memorial'),
          detail: [
            item.description,
            t('fin.acct.note.account', { code: item.accountCode, name: item.accountName }),
            t('fin.acct.note.entry', { entry: item.entryNumber }),
          ]
            .filter(Boolean)
            .join(' · '),
          warn: t('fin.acct.note.unpairedMemorial'),
          amount: { cents: item.debit - item.credit, currency },
        };
      case 'answer_fits_document':
        return {
          key: `fit:${item.entryId}:${item.dossierId}`,
          date: item.entryDate,
          what: t('fin.acct.kind.posted_answer_matches_invoice'),
          detail: [
            item.counterpartyName,
            item.invoiceNumber,
            item.description,
            t('fin.acct.note.entry', { entry: item.entryNumber }),
          ]
            .filter(Boolean)
            .join(' · '),
          warn: t('fin.acct.note.reverseAndPay'),
          amount: { cents: item.amount, currency },
          dossierId: item.dossierId,
        };
      case 'tax_answer': {
        const taxLabel = item.tax === 'vat' ? t('fin.ans.vat') : t('fin.ans.vpb');
        const periodLabel = item.vatPeriod
          ? fmt.period(item.vatPeriod)
          : item.fiscalYear
            ? formatFiscalYearLabel(item.fiscalYear)
            : null;
        return {
          key: `tax:${item.entryId}:${item.accountCode}`,
          date: item.entryDate,
          what: `${t('fin.acct.kind.tax_answer')} · ${taxLabel}`,
          detail: [
            periodLabel ? t('fin.acct.note.period', { period: periodLabel }) : null,
            item.maskedReference ? t('fin.acct.note.ref', { ref: item.maskedReference }) : null,
            t('fin.acct.note.account', { code: item.accountCode, name: item.accountName }),
            t('fin.acct.note.entry', { entry: item.entryNumber }),
          ]
            .filter(Boolean)
            .join(' · '),
          amount: { cents: item.debit - item.credit, currency },
        };
      }
      case 'current_account':
        return {
          key: `ca:${item.entryId}:${item.accountCode}`,
          date: item.entryDate,
          what: t('fin.acct.kind.current_account_movement'),
          detail: [
            item.counterpartyName,
            item.description,
            t('fin.acct.note.account', { code: item.accountCode, name: item.accountName }),
            t('fin.acct.note.entry', { entry: item.entryNumber }),
          ]
            .filter(Boolean)
            .join(' · '),
          amount: { cents: item.debit - item.credit, currency },
        };
      case 'private_movement':
        return {
          key: `priv:${item.entryId}:${item.accountCode}`,
          date: item.entryDate,
          what: `${t('fin.acct.kind.private_movement')} · ${t(
            item.direction === 'to_you' ? 'fin.ans.money_to_you' : 'fin.ans.money_from_you',
          )}`,
          detail: [
            item.description,
            t('fin.acct.note.account', { code: item.accountCode, name: item.accountName }),
            t('fin.acct.note.entry', { entry: item.entryNumber }),
          ]
            .filter(Boolean)
            .join(' · '),
          amount: { cents: item.debit - item.credit, currency },
        };
      case 'payroll_answer':
        return {
          key: `pay:${item.entryId}:${item.accountCode}`,
          date: item.entryDate,
          what: `${t('fin.acct.kind.payroll_answer')} · ${tr(`fin.ans.payroll.${item.part}`)}`,
          detail: [
            item.period ? t('fin.acct.note.period', { period: fmt.period(item.period) }) : null,
            item.maskedReference ? t('fin.acct.note.ref', { ref: item.maskedReference }) : null,
            t('fin.acct.note.account', { code: item.accountCode, name: item.accountName }),
            t('fin.acct.note.entry', { entry: item.entryNumber }),
          ]
            .filter(Boolean)
            .join(' · '),
          amount: { cents: item.debit - item.credit, currency },
        };
      case 'payroll_debit_balance':
        return {
          key: `paybal:${item.accountCode}:${item.monthEnd}`,
          date: item.monthEnd,
          what: `${t('fin.acct.kind.payroll_debit_balance')} · ${tr(`fin.ans.payroll.${item.part}`)}`,
          detail: t('fin.acct.note.account', { code: item.accountCode, name: item.accountName }),
          amount: { cents: item.balance, currency },
        };
      case 'tax_debit_balance':
        return {
          key: `taxbal:${item.tax}:${item.asOf}`,
          date: item.asOf,
          what: t(item.tax === 'vpb' ? 'fin.acct.kind.vpb_debit_balance' : 'fin.acct.kind.vat_debit_balance'),
          detail: item.accountCodes.join(', '),
          warn: t('fin.acct.note.paidAhead'),
          amount: { cents: item.balance, currency },
        };
      case 'left_behind_balance':
        return {
          key: `left:${item.reason}:${item.accountCode}:${item.asOf}`,
          date: item.asOf,
          what: t(
            item.reason === 'bv_account_on_eenmanszaak'
              ? 'fin.acct.kind.bv_account_on_eenmanszaak'
              : 'fin.acct.kind.left_behind_role_balance',
          ),
          detail: t('fin.acct.note.account', { code: item.accountCode, name: item.accountName }),
          amount: { cents: item.balance, currency },
        };
      case 'transit_unpaired':
        return {
          key: `tr:${item.entryId ?? item.iban ?? 'g'}:${item.entryDate}:${item.amount}`,
          date: item.entryDate,
          what: t('fin.acct.kind.unpaired_transit_leg'),
          detail: [
            item.bankAccountName ?? item.iban,
            item.description,
            item.entryNumber ? t('fin.acct.note.entry', { entry: item.entryNumber }) : null,
          ]
            .filter(Boolean)
            .join(' · '),
          amount: { cents: item.amount, currency },
        };
      case 'transit_non_bank':
        return {
          key: `trnb:${item.entryId}:${item.accountCode}`,
          date: item.entryDate,
          what: t('fin.acct.kind.non_bank_transit'),
          detail: [
            item.description,
            t('fin.acct.note.account', { code: item.accountCode, name: item.accountName }),
            t('fin.acct.note.entry', { entry: item.entryNumber }),
          ]
            .filter(Boolean)
            .join(' · '),
          amount: { cents: item.debit - item.credit, currency },
        };
      case 'ignored_own_uncovered':
        return {
          key: `ign:${item.bankLineId}`,
          date: item.bookingDate,
          what: t('fin.acct.kind.uncovered_ignored_transfer'),
          detail: [item.bankAccountName, item.description].filter(Boolean).join(' · '),
          warn: t('fin.acct.note.uncoveredIgnored', { account: item.otherAccountName }),
          amount: { cents: item.amount, currency },
          bankTab: true,
        };
      case 'lookalike_documents':
        return {
          key: `dup:${item.dossierAId}:${item.dossierBId}`,
          date: item.dateA ?? item.dateB ?? to,
          what: t('fin.acct.kind.lookalike_booked_documents'),
          detail: [
            item.counterpartyName,
            item.invoiceNumber,
            item.dateA ? fmt.dayShort(item.dateA) : null,
            item.dateB ? fmt.dayShort(item.dateB) : null,
          ]
            .filter(Boolean)
            .join(' · '),
          amount: { cents: item.amount, currency },
          dossierId: item.dossierAId,
        };
      case 'open_item_anomaly':
        return {
          key: `oi:${item.anomaly}:${item.itemRef}`,
          date: item.entryDate,
          what: t(
            item.anomaly === 'unpaid_receipt'
              ? 'fin.acct.kind.stale_receipt_item'
              : 'fin.acct.kind.stale_open_item_anomaly',
          ),
          detail: [item.counterpartyName, item.invoiceNumber].filter(Boolean).join(' · '),
          amount: { cents: item.open, currency },
          dossierId: item.dossierId,
        };
      case 'statement_gap':
        return {
          key: `gap:${item.statementId}`,
          date: item.fromDate,
          what: t('fin.acct.kind.statement_gap'),
          detail: `${item.bankAccountName} · ${fmt.dayShort(item.after)} – ${fmt.dayShort(item.fromDate)}`,
          amount: { cents: item.gap, currency },
          bankTab: true,
        };
      case 'closed_month_new_line':
        return {
          key: `closed:${item.bankLineId}`,
          date: item.bookingDate,
          what: t('fin.acct.kind.closed_month_new_line'),
          detail: [item.counterpartyName, item.description].filter(Boolean).join(' · '),
          warn: t('fin.acct.note.closedMonth'),
          amount: { cents: item.amount, currency: item.currency },
          bankTab: true,
        };
      case 'receipt_check':
        return {
          key: `rc:${item.dossierId}`,
          date: item.entryDate,
          what: t('fin.acct.kind.receipt_check'),
          detail: [
            item.shop,
            fmt.dayShort(item.date),
            ...item.checks.map((c) => tr(`fin.rc.check.${c}`)),
          ].join(' · '),
          amount: { cents: item.total, currency },
          dossierId: item.dossierId,
        };
      case 'possibly_same_purchase':
        return {
          key: `pair:${item.bankLineId}:${item.dossierId}`,
          date: item.entryDate,
          what: t(
            item.partyMatch ? 'fin.acct.kind.possibly_same_purchase' : 'fin.acct.kind.same_amount_purchase',
          ),
          detail: [
            item.lineCounterpartyName,
            // The document's party only when the payment names someone else (or no one).
            item.counterpartyName?.trim().toLowerCase() === item.lineCounterpartyName?.trim().toLowerCase()
              ? null
              : item.counterpartyName,
            item.invoiceNumber,
            item.documentDate ? fmt.dayShort(item.documentDate) : null,
            item.entryNumber !== null
              ? t('fin.acct.note.entry', { entry: item.entryNumber })
              : t('fin.acct.note.costDraft'),
            item.documentBooked ? null : t('fin.acct.note.documentDraft'),
            // Amount only: "probably two purchases" only when the payment is known to have gone to someone else.
            item.partyMatch
              ? null
              : t(item.partiesDiffer ? 'fin.acct.note.otherParty' : 'fin.acct.note.sameAmount'),
          ]
            .filter(Boolean)
            .join(' · '),
          ...(item.partyMatch
            ? { warn: t(item.held ? 'fin.acct.note.pairHeld' : 'fin.acct.note.samePurchase') }
            : {}),
          held: item.held,
          amount: { cents: item.amount, currency },
          dossierId: item.dossierId,
        };
      case 'cost_answer':
        return {
          key: `cost:${item.entryId}`,
          date: item.entryDate,
          what: t(`fin.acct.kind.cost_answer.${item.answer}`),
          detail: [
            item.counterpartyName ?? item.description,
            // Every line of the posting but the bank's, each with its amount when there are more.
            ...item.lines.map((l) => {
              const account = t('fin.acct.note.account', { code: l.accountCode, name: l.accountName });
              return item.lines.length > 1
                ? `${account} ${fmt.money(l.debit - l.credit, currency)}`
                : account;
            }),
            t('fin.acct.note.entry', { entry: item.entryNumber }),
            item.edited ? t('fin.acct.note.changedByHand') : null,
          ]
            .filter(Boolean)
            .join(' · '),
          edited: item.edited,
          amount: { cents: item.lines.reduce((sum, l) => sum + l.debit - l.credit, 0), currency },
        };
      case 'foreign_new_line':
        return {
          key: `fx:${item.bankLineId}`,
          date: item.bookingDate,
          what: t('fin.acct.kind.stale_foreign_new_line'),
          detail: [item.counterpartyName, item.description].filter(Boolean).join(' · '),
          warn: t('fin.acct.note.foreign'),
          amount: { cents: item.amount, currency: item.currency },
          bankTab: true,
        };
      case 'vat_opening_balance':
      case 'vat_settlement_difference':
      case 'vat_correction':
      case 'vat_late_document':
        return vatAccountantRow(item, fmt, currency);
    }
  };

  return (
    <div data-finance-accountant="">
      {report.suspenseZeroHint ||
      report.suspensePairedByAmount ||
      report.korTurnoverNote ||
      report.vatGuesses ? (
        <div className={css.acctNotes}>
          {report.suspenseZeroHint ? (
            <Notice warn>
              <span data-acct-suspense-zero="">{t('fin.acct.suspenseZero')}</span>
            </Notice>
          ) : null}
          {report.suspensePairedByAmount ? (
            <Notice>
              <span data-acct-paired-by-amount="">{t('fin.acct.pairedByAmount')}</span>
            </Notice>
          ) : null}
          {report.korTurnoverNote ? (
            <Notice warn>
              <span data-acct-kor-note="">{t('fin.fig.vatKorLimit')}</span>
            </Notice>
          ) : null}
          {report.vatGuesses ? (
            <Notice>
              <span data-acct-vat-guesses={report.vatGuesses}>
                {fmt.tp(
                  admin.officialFiler === 'whombat' ? 'fin.vatGuessesOwn' : 'fin.vatGuesses',
                  report.vatGuesses,
                )}
              </span>
            </Notice>
          ) : null}
        </div>
      ) : null}

      {report.items.length === 0 ? (
        <EmptyCard title={t('fin.acct.empty')} />
      ) : (
        <section className={fin.card} data-acct-items={report.items.length}>
          <div className={fin.tableWrap}>
            <table className={fin.tbl}>
              <thead>
                <tr>
                  <th>{t('fin.acct.col.date')}</th>
                  <th>{t('fin.acct.col.what')}</th>
                  <th>{t('fin.acct.col.detail')}</th>
                  <th className={fin.num}>{t('fin.acct.col.amount')}</th>
                </tr>
              </thead>
              <tbody>
                {report.items.map((item) => {
                  const row = describe(item);
                  return (
                    <tr
                      key={row.key}
                      data-acct-kind={item.kind}
                      {...(row.held ? { 'data-acct-held': '' } : {})}
                      {...(row.edited ? { 'data-acct-edited': '' } : {})}
                    >
                      <td className={fin.date}>{fmt.dayShort(row.date)}</td>
                      <td>
                        <span className={css.acctKind}>{row.what}</span>
                      </td>
                      <td>
                        {row.detail ? <span className={css.acctSub}>{row.detail}</span> : null}
                        {row.warn ? <span className={css.acctWarn}>{row.warn}</span> : null}
                        {row.dossierId ? (
                          <DossierLink id={row.dossierId} className={fin.linkish}>
                            {t('fin.open')}
                          </DossierLink>
                        ) : row.bankTab ? (
                          <TabLink tab="bank" search={{ admin: admin.id }} className={fin.linkish}>
                            {t('fin.open')}
                          </TabLink>
                        ) : row.bookingsMonth ? (
                          <TabLink
                            tab="reports"
                            search={{ admin: admin.id, report: 'bookings', period: row.bookingsMonth }}
                            className={fin.linkish}
                          >
                            {t('fin.open')}
                          </TabLink>
                        ) : null}
                      </td>
                      <td className={fin.num}>
                        {row.amount ? fmt.money(row.amount.cents, row.amount.currency) : ''}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}
