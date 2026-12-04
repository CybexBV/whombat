/**
 * What Finance's books hold, read back: the trial balance, an account's ledger and the open items. Kept in a file of its
 * own so `finance.ts` stays under the file-size cap.
 */
import { z } from 'zod';
import { AccountCode, AccountType, DossierKind } from './finance.js';
import {
  FinanceAccountId,
  FinanceAdministrationId,
  FinanceBankLineId,
  FinanceCounterpartyId,
  FinanceDate,
  FinanceDocumentId,
  FinanceDossierId,
  FinanceEntryId,
  FinanceLineId,
  MinorAmount,
  NonNegativeAmount,
} from './finance-types.js';

const Name = z.string().trim().min(1).max(200);
const Text = (max: number) => z.string().max(max);

export const TrialBalanceRow = z.object({
  accountId: FinanceAccountId,
  code: AccountCode,
  name: Name,
  type: AccountType,
  rgsCode: Text(40).nullable(),
  opening: MinorAmount,
  debit: NonNegativeAmount,
  credit: NonNegativeAmount,
  closing: MinorAmount,
});
export type TrialBalanceRow = z.infer<typeof TrialBalanceRow>;

export const TrialBalance = z.object({
  administrationId: FinanceAdministrationId,
  from: FinanceDate,
  to: FinanceDate,
  rows: z.array(TrialBalanceRow),
  totals: z.object({ debit: NonNegativeAmount, credit: NonNegativeAmount }),
});
export type TrialBalance = z.infer<typeof TrialBalance>;

export const LedgerRow = z.object({
  entryId: FinanceEntryId,
  entryNumber: z.number().int().min(1),
  entryDate: FinanceDate,
  lineId: FinanceLineId,
  description: Text(200),
  debit: NonNegativeAmount,
  credit: NonNegativeAmount,
  balance: MinorAmount,
  documentId: FinanceDocumentId.nullable(),
  dossierId: FinanceDossierId.nullable(),
  bankLineId: FinanceBankLineId.nullable(),
});
export type LedgerRow = z.infer<typeof LedgerRow>;

export const OpenItem = z.object({
  /** `<counterpartyId>:<invoiceNumber>` or `<counterpartyId>:~<dossierId>` for numberless / secondary cross-kind items. */
  itemRef: Text(140),
  side: z.enum(['receivable', 'payable']),
  counterpartyId: FinanceCounterpartyId.nullable(),
  counterpartyName: Text(200).nullable(),
  invoiceNumber: Text(80).nullable(),
  entryDate: FinanceDate,
  original: MinorAmount,
  open: MinorAmount,
  dossierId: FinanceDossierId.nullable(),
  /** The day it is due, from its invoice (the dossier's fields), when there is one. */
  dueDate: FinanceDate.nullable().optional(),
  /**
   * The kind of the document the item came from (`receipt`, `purchase_invoice`, …), when there is one.
   * Items with `documentKind === 'receipt'` are kept apart as receipts without a payment yet rather than unpaid bills.
   */
  documentKind: DossierKind.nullable().optional(),
  /** The date on that document (the dossier's `issueDate`), when there is one. */
  documentDate: FinanceDate.nullable().optional(),
});
export type OpenItem = z.infer<typeof OpenItem>;
