/**
 * How a filed VAT return stands, shared by its panel and the list for the accountant: what each settlement line is
 * for, the correction rule for a return that changed since it was filed, and a late document as the apps see it.
 */
import type { VatFilingCorrection, VatLateDocument, VatSettlementPreviewLine } from '@whombat/core';
import { vatCorrection } from '@whombat/core/finance';
import type { Db, Tx } from '../../db/client';
import type { AdministrationRow } from '../views';
import { changedAfterCutoff, type FilingAccount, type FilingRow, VAT_ACCOUNT_ROLES } from './facts';

type Reader = Db | Tx;

/** What a line of a settlement is for, by its account's role. */
export function settlementPart(
  chart: readonly FilingAccount[],
  code: string,
): VatSettlementPreviewLine['part'] {
  const role = chart.find((a) => a.code === code)?.role ?? null;
  if (role !== null && VAT_ACCOUNT_ROLES.has(role)) return 'vat';
  if (role === 'vat_settlement') return 'settlement';
  if (role === 'rounding') return 'rounding';
  return 'difference';
}

export function previewLines(
  chart: readonly FilingAccount[],
  lines: readonly { accountCode: string; debit: number; credit: number }[],
): VatSettlementPreviewLine[] {
  return lines.map((l) => ({
    accountCode: l.accountCode,
    accountName: chart.find((a) => a.code === l.accountCode)?.name ?? null,
    debit: l.debit,
    credit: l.credit,
    part: settlementPart(chart, l.accountCode),
  }));
}

/** For a filed return whose 5g changed since it was filed: what the correction rule asks. */
export async function filingCorrection(
  db: Reader,
  admin: AdministrationRow,
  row: FilingRow,
  liveWhole: number | null,
  timeZone: string,
  today: string,
  settlementEntryIds: ReadonlySet<string>,
): Promise<VatFilingCorrection | null> {
  if (row.computedFiveG === null || liveWhole === null) return null;
  const live = liveWhole * 100;
  const difference = live - row.computedFiveG;
  if (difference === 0) return null;
  const foundOn =
    (await changedAfterCutoff(
      db,
      admin.id,
      row.periodKey,
      row.cutoffEntryNumber,
      timeZone,
      settlementEntryIds,
    )) ?? today;
  const rule = vatCorrection(row.periodKey, difference, foundOn, today);
  return { filedFiveG: row.computedFiveG, liveFiveG: live, difference, foundOn, ...rule };
}

export function toLateDocument(row: {
  dossierId: string;
  counterpartyName: string | null;
  invoiceNumber: string | null;
  issueDate: string;
  arrivedOn: string;
  status: string;
  entryDate: string | null;
}): VatLateDocument {
  return {
    dossierId: row.dossierId,
    counterpartyName: row.counterpartyName?.slice(0, 200) ?? null,
    invoiceNumber: row.invoiceNumber?.slice(0, 80) ?? null,
    issueDate: row.issueDate,
    arrivedOn: row.arrivedOn,
    status: row.status as VatLateDocument['status'],
    entryDate: row.entryDate,
  };
}
