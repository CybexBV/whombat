/**
 * The VAT items of Reports → For your accountant (a box at session minor 49): a balance on the VAT accounts from before
 * the first return filed, what a filed return's settlement put on suspense, a filed return that changed since (with
 * the correction rule), and a purchase invoice that arrived after its period.
 */
import type { AccountantReportItem } from '@whombat/core';
import type { FinanceFormat } from './format';

type VatItem = Extract<
  AccountantReportItem,
  { kind: 'vat_opening_balance' | 'vat_settlement_difference' | 'vat_correction' | 'vat_late_document' }
>;

export interface AccountantRow {
  key: string;
  date: string;
  what: string;
  detail: string;
  warn?: string;
  amount: { cents: number; currency: string } | null;
  dossierId?: string | null;
  bankTab?: boolean;
}

export function vatAccountantRow(item: VatItem, fmt: FinanceFormat, currency: string): AccountantRow {
  const { t } = fmt;
  switch (item.kind) {
    case 'vat_opening_balance':
      return {
        key: `vatopen:${item.asOf}`,
        date: item.asOf,
        what: t('fin.acct.kind.vat_opening_balance'),
        detail: t('fin.acct.vatAccounts', { codes: item.accountCodes.join(', ') }),
        amount: { cents: item.balance, currency },
      };
    case 'vat_settlement_difference':
      return {
        key: `vatdiff:${item.period}:${item.accountCode}`,
        date: item.entryDate,
        what: t('fin.acct.kind.vat_settlement_difference'),
        detail: `${t('fin.acct.vatFiled', { period: fmt.period(item.period), day: fmt.dayShort(item.filedOn) })} · ${item.accountCode}`,
        amount: { cents: item.difference, currency },
      };
    case 'vat_correction':
      return {
        key: `vatcorr:${item.period}`,
        date: item.foundOn,
        what: t('fin.acct.kind.vat_correction'),
        detail: t('fin.acct.vatFiled', { period: fmt.period(item.period), day: fmt.dayShort(item.filedOn) }),
        warn:
          item.rule === 'suppletie'
            ? t('fin.acct.vatCorrection.suppletie', { day: item.deadline ? fmt.dayShort(item.deadline) : '' })
            : t(`fin.acct.vatCorrection.${item.rule}`),
        amount: { cents: item.difference, currency },
      };
    case 'vat_late_document':
      return {
        key: `vatlate:${item.dossierId}`,
        date: item.arrivedOn,
        what: t('fin.acct.kind.vat_late_document'),
        detail: [
          item.counterpartyName,
          item.invoiceNumber,
          t('fin.vf.lateLine', {
            issued: fmt.dayShort(item.issueDate),
            arrived: fmt.dayShort(item.arrivedOn),
          }),
        ]
          .filter(Boolean)
          .join(' · '),
        amount: null,
        dossierId: item.dossierId,
      };
  }
}
