/**
 * The VAT items of Reports → For your accountant (a box at session minor 70): a balance on the VAT accounts from before
 * the first return filed, each account's own, what a filed return's settlement put on suspense, a filed return that
 * changed since (with the correction rule), and a purchase invoice that arrived after its period, with its invoice
 * date, the day it arrived and the day it is booked on. The VAT return's panel says the last two the same way.
 */
import type { AccountantReportItem, VatFilingCorrection, VatLateDocument } from '@whombat/core';
import type { FinanceFormat } from './format';

/**
 * What a filed return that changed since needs. A correction that adds VAT is paid once the tax office sends its
 * additional assessment (belastingdienst.nl, “Aangifte corrigeren”, read 4 December 2026).
 */
export function correctionWords(c: VatFilingCorrection, currency: string, fmt: FinanceFormat): string {
  const { t } = fmt;
  const amount = fmt.money(Math.abs(c.difference), currency);
  if (c.rule !== 'suppletie') return t(`fin.vf.correction.${c.rule}`, { amount });
  const first = c.deadline
    ? t('fin.vf.correction.suppletie', { amount, day: fmt.dayShort(c.deadline) })
    : t('fin.vf.correction.suppletieNoDay', { amount });
  return c.difference > 0 ? `${first} ${t('fin.vf.correction.waitAssessment')}` : first;
}

/**
 * “Invoice date 28 Mar · arrived 5 Apr · booked on 5 Apr”, or the day it was stored while its arrival is asked. One
 * that arrived in the next fiscal year says the accountant places its VAT.
 */
export function lateDocumentLine(
  d: Pick<VatLateDocument, 'issueDate' | 'arrivedOn' | 'asked' | 'nextYear' | 'status' | 'entryDate'>,
  fmt: FinanceFormat,
): string {
  const { t } = fmt;
  const issued = fmt.dayShort(d.issueDate);
  if (d.asked) return t('fin.vf.lateAsk', { issued, stored: fmt.dayShort(d.arrivedOn) });
  const parts = [t('fin.vf.lateLine', { issued, arrived: fmt.dayShort(d.arrivedOn) })];
  if (d.entryDate)
    parts.push(
      t(d.status === 'booked' ? 'fin.vf.lateBooked' : 'fin.vf.lateToBook', {
        day: fmt.dayShort(d.entryDate),
      }),
    );
  if (d.nextYear) parts.push(t('fin.vf.lateNextYear'));
  return parts.join(' · ');
}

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

/** The correction rule, short, for the accountant's list. */
function correctionNote(c: VatFilingCorrection, fmt: FinanceFormat): string {
  const { t } = fmt;
  if (c.rule !== 'suppletie') return t(`fin.acct.vatCorrection.${c.rule}`);
  const due = c.deadline
    ? t('fin.acct.vatCorrection.suppletie', { day: fmt.dayShort(c.deadline) })
    : t('fin.acct.vatCorrection.suppletieNoDay');
  return c.difference > 0 ? `${due} · ${t('fin.acct.vatCorrection.wait')}` : due;
}

export function vatAccountantRow(item: VatItem, fmt: FinanceFormat, currency: string): AccountantRow {
  const { t } = fmt;
  switch (item.kind) {
    case 'vat_opening_balance':
      return {
        key: `vatopen:${item.asOf}`,
        date: item.asOf,
        what: t('fin.acct.kind.vat_opening_balance'),
        detail: t('fin.acct.vatAccounts', {
          codes: item.accounts.map((a) => `${a.accountCode} ${fmt.money(a.balance, currency)}`).join(', '),
        }),
        amount: { cents: item.balance, currency },
      };
    case 'vat_settlement_difference':
      return {
        key: `vatdiff:${item.period}:${item.accountCode}:${item.entryId ?? 'draft'}`,
        date: item.entryDate,
        what: t('fin.acct.kind.vat_settlement_difference'),
        detail: `${t('fin.acct.vatFiled', { period: fmt.period(item.period), day: fmt.dayShort(item.filedOn) })} · ${item.accountCode}`,
        amount: { cents: item.difference, currency },
      };
    case 'vat_correction':
      return {
        key: `vatcorr:${item.period}`,
        date: item.foundOn ?? item.filedOn,
        what: t('fin.acct.kind.vat_correction'),
        detail: t('fin.acct.vatFiled', { period: fmt.period(item.period), day: fmt.dayShort(item.filedOn) }),
        warn: correctionNote(item, fmt),
        amount: { cents: item.difference, currency },
      };
    case 'vat_late_document':
      return {
        key: `vatlate:${item.dossierId}`,
        date: item.arrivedOn,
        what: t('fin.acct.kind.vat_late_document'),
        detail: [item.counterpartyName, item.invoiceNumber, lateDocumentLine(item, fmt)]
          .filter(Boolean)
          .join(' · '),
        amount: null,
        dossierId: item.dossierId,
      };
  }
}
