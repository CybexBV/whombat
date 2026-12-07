/**
 * Finance quick answers and the "For your accountant" report domain schemas (session minor 40, release C1).
 * Kept in a file of its own so `domain/finance.ts` stays under the file-size cap and readable.
 */
import { z } from 'zod';
import {
  AccountCode,
  AccountRole,
  CurrencyCode,
  DraftAnswer,
  FinanceAdministrationId,
  FinanceBankAccountId,
  FinanceBankLineId,
  FinanceDate,
  FinanceDossierId,
  FinanceEntryId,
  FinanceLineId,
  FinanceProposalId,
  FinanceQuestionId,
  FinanceStatementId,
  FormKind,
  Iban,
  MinorAmount,
  NonNegativeAmount,
  OfficialFiler,
  PayrollPart,
  PayrollPeriod,
  PeriodKey,
  ReceiptCheck,
  VatFiling,
} from './finance.js';
import {
  CostAnswerItem,
  NoReceiptKindChoice,
  PossiblySamePurchaseItem,
  ReceiptLostChoice,
} from './finance-pairs.js';
import { CustomerPaidChoice, SupplierRefundChoice } from './finance-payment-rules.js';
import { VatAccountBalance, VatFilingCorrection, VatLateDocument } from './finance-vat-filing.js';

const Name = z.string().trim().min(1).max(200);
const Text = (max: number) => z.string().max(max);
const ExpectedVersion = z.number().int().min(1);

// ---------------------------------------------------------------------------------------------------------------
// Quick answers picker (`finance.bankAnswers`)
// ---------------------------------------------------------------------------------------------------------------

export const PayrollPartOption = z.object({
  part: PayrollPart,
  accountCode: AccountCode.nullable(),
  accountName: Name.nullable(),
  /** Posted + pending room available for a tap right now (in minor units, >= 0). */
  room: NonNegativeAmount,
  /** Whether an extra €1 rounding line on `rounding` is available (`payroll_tax` only). */
  roundingAllowed: z.boolean(),
  /** Whether tapping this part is allowed right now (room + optional €1 rounding covers |line.amount|). */
  canTap: z.boolean(),
  /** Why it can't be tapped when `canTap === false` (null when `canTap === true`). */
  disabledReason: z.enum(['no_account', 'run_draft', 'no_run', 'exceeds_room']).nullable(),
  /** Period of a draft payroll run in the window when `disabledReason === 'run_draft'`. */
  draftRunPeriod: PeriodKey.nullable(),
  /** Suggested default period (`YYYY-MM`). */
  defaultPeriod: PayrollPeriod,
  /** Period choices (`YYYY-MM`), newest first. */
  periods: z.array(PayrollPeriod).max(36),
  /** Whether this part matched the bank line amount (putting *Payroll* first). */
  matched: z.boolean(),
});
export type PayrollPartOption = z.infer<typeof PayrollPartOption>;

export const BankAnswerChoice = z.discriminatedUnion('answer', [
  z.object({
    answer: z.literal('own_transfer'),
    available: z.boolean(),
    missingRole: AccountRole.nullable(),
    skippedRole: z.boolean(),
    accountCode: AccountCode.nullable(),
    accountName: Name.nullable(),
  }),
  z.object({
    answer: z.literal('vat'),
    available: z.boolean(),
    missingRole: AccountRole.nullable(),
    skippedRole: z.boolean(),
    accountCode: AccountCode.nullable(),
    accountName: Name.nullable(),
    defaultPeriod: PeriodKey,
    periods: z.array(PeriodKey).max(48),
    /** True when the bank line matched `defaultPeriod`'s remaining 5g within €1 and wasn't paid yet. */
    matched5g: z.boolean(),
    /** Remaining 5g for `defaultPeriod` in cents (signed: >0 owed, <0 refund), or null. */
    matched5gAmount: MinorAmount.nullable(),
  }),
  z.object({
    answer: z.literal('vpb'),
    available: z.boolean(),
    missingRole: AccountRole.nullable(),
    skippedRole: z.boolean(),
    accountCode: AccountCode.nullable(),
    accountName: Name.nullable(),
    defaultFiscalYear: z.object({ from: FinanceDate, to: FinanceDate }),
    fiscalYears: z.array(z.object({ from: FinanceDate, to: FinanceDate })).max(12),
  }),
  z.object({
    answer: z.literal('payroll'),
    /** True when at least one part can be tapped right now. */
    available: z.boolean(),
    parts: z.array(PayrollPartOption).min(1).max(3),
    /** Pre-selected part (matched part, else first tappable part, else first part). */
    defaultPart: PayrollPart,
  }),
  z.object({
    answer: z.literal('money_to_you'),
    available: z.boolean(),
    missingRole: AccountRole.nullable(),
    skippedRole: z.boolean(),
    accountCode: AccountCode.nullable(),
    accountName: Name.nullable(),
  }),
  z.object({
    answer: z.literal('money_from_you'),
    available: z.boolean(),
    missingRole: AccountRole.nullable(),
    skippedRole: z.boolean(),
    accountCode: AccountCode.nullable(),
    accountName: Name.nullable(),
  }),
  z.object({
    answer: z.literal('current_account'),
    available: z.boolean(),
    missingRole: AccountRole.nullable(),
    skippedRole: z.boolean(),
    accountCode: AccountCode.nullable(),
    accountName: Name.nullable(),
    /** Signed balance (`debit - credit`, >0 = owner owes BV) before and after this line (including earlier pending drafts). */
    balanceBefore: MinorAmount.nullable(),
    balanceAfter: MinorAmount.nullable(),
    interestNote: z.boolean(),
    /** Year limit in minor units when the draft raises owner-owes-BV above 90% of the limit, else null. */
    limitWarning: MinorAmount.nullable(),
  }),
  z.object({
    answer: z.literal('for_accountant'),
    available: z.boolean(),
    missingRole: AccountRole.nullable(),
    skippedRole: z.boolean(),
    accountCode: AccountCode.nullable(),
    accountName: Name.nullable(),
  }),
  z.object({
    answer: z.literal('decide_later'),
    available: z.boolean(),
    missingRole: AccountRole.nullable(),
    skippedRole: z.boolean(),
    accountCode: AccountCode.nullable(),
    accountName: Name.nullable(),
  }),
  // From session minor 68: a payment booked as a cost without a receipt.
  ReceiptLostChoice,
  NoReceiptKindChoice,
  // From session minor 107: money in from a customer whose invoice isn't in Whombat, or a supplier's refund.
  CustomerPaidChoice,
  SupplierRefundChoice,
]);
export type BankAnswerChoice = z.infer<typeof BankAnswerChoice>;

export const FinanceBankAnswers = z.object({
  bankLineId: FinanceBankLineId,
  administrationId: FinanceAdministrationId,
  administrationName: Name.max(60),
  currency: CurrencyCode,
  amount: MinorAmount,
  bookingDate: FinanceDate,
  formKind: FormKind.nullable(),
  vatFiling: VatFiling.nullable(),
  officialFiler: OfficialFiler,
  isTaxOffice: z.boolean(),
  isOwnAccount: z.boolean(),
  /** Extracted tax payment reference (betalingskenmerk) for display on the modal; never stored on proposals/entries. */
  paymentReference: Text(40).nullable(),
  /**
   * What that reference names, read by the tax office's own layout: the tax and its period or year. It only pre-picks
   * the answer; null when the line isn't to the tax office or the reference doesn't read (omitted below
   * FINANCE_VAT_FILED_MINOR).
   */
  reference: z
    .object({
      tax: z.enum(['vat', 'payroll_tax', 'vpb', 'income_tax', 'zvw']),
      /** A VAT period key, a payroll period (`2027-03`, `2027-P01`) or null. */
      period: Text(10).nullable(),
      /** For corporate tax and income tax: the year it names. */
      year: z.number().int().min(1900).max(2999).nullable(),
    })
    .nullable()
    .optional(),
  /** Replaceable draft currently on this bank line (echoed back as `expectedDraft`), or null. */
  currentDraft: z.object({ id: FinanceProposalId, version: ExpectedVersion }).nullable(),
  /** True when an unbooked document fits this bank line. */
  hasUnbookedDocument: z.boolean(),
  /** Open `paid_by_other` question id when answering that question's bank line, else null. */
  paidByOtherQuestionId: FinanceQuestionId.nullable(),
  /** Ordered quick-answer choices for this bank line. */
  choices: z.array(BankAnswerChoice).max(12),
});
export type FinanceBankAnswers = z.infer<typeof FinanceBankAnswers>;

// ---------------------------------------------------------------------------------------------------------------
// "For your accountant" report (`finance.reportsAccountant`, CSV `'accountant'`, MCP `finance_report`)
// ---------------------------------------------------------------------------------------------------------------

export const AccountantReportItem = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('suspense_open'),
    entryId: FinanceEntryId,
    entryNumber: z.number().int().min(1),
    entryDate: FinanceDate,
    bankLineId: FinanceBankLineId.nullable(),
    accountCode: AccountCode,
    accountName: Name,
    debit: NonNegativeAmount,
    credit: NonNegativeAmount,
    counterpartyName: Text(200).nullable(),
    description: Text(200),
    answer: DraftAnswer.nullable(),
    isFallback: z.boolean(),
    /** Its VAT was taken from the document while the account waits: a guess to check (from session minor 108). */
    vatGuess: z.literal(true).optional(),
  }),
  z.object({
    kind: z.literal('suspense_unpaired_memorial'),
    entryId: FinanceEntryId,
    entryNumber: z.number().int().min(1),
    entryDate: FinanceDate,
    lineId: FinanceLineId,
    accountCode: AccountCode,
    accountName: Name,
    debit: NonNegativeAmount,
    credit: NonNegativeAmount,
    description: Text(200),
  }),
  z.object({
    kind: z.literal('answer_fits_document'),
    entryId: FinanceEntryId,
    entryNumber: z.number().int().min(1),
    entryDate: FinanceDate,
    bankLineId: FinanceBankLineId,
    amount: MinorAmount,
    counterpartyName: Text(200).nullable(),
    description: Text(200),
    answer: DraftAnswer.nullable(),
    isBankFee: z.boolean(),
    dossierId: FinanceDossierId,
    invoiceNumber: Text(80).nullable(),
    documentDate: FinanceDate.nullable(),
    itemRef: Text(140),
  }),
  z.object({
    kind: z.literal('tax_answer'),
    entryId: FinanceEntryId,
    entryNumber: z.number().int().min(1),
    entryDate: FinanceDate,
    bankLineId: FinanceBankLineId.nullable(),
    accountCode: AccountCode,
    accountName: Name,
    tax: z.enum(['vat', 'vpb']),
    vatPeriod: PeriodKey.nullable(),
    fiscalYear: z.object({ from: FinanceDate, to: FinanceDate }).nullable(),
    debit: NonNegativeAmount,
    credit: NonNegativeAmount,
    maskedReference: Text(32).nullable(),
    description: Text(200),
  }),
  z.object({
    kind: z.literal('current_account'),
    entryId: FinanceEntryId,
    entryNumber: z.number().int().min(1),
    entryDate: FinanceDate,
    bankLineId: FinanceBankLineId.nullable(),
    accountCode: AccountCode,
    accountName: Name,
    debit: NonNegativeAmount,
    credit: NonNegativeAmount,
    counterpartyName: Text(200).nullable(),
    description: Text(200),
  }),
  z.object({
    kind: z.literal('private_movement'),
    entryId: FinanceEntryId,
    entryNumber: z.number().int().min(1),
    entryDate: FinanceDate,
    bankLineId: FinanceBankLineId.nullable(),
    accountCode: AccountCode,
    accountName: Name,
    direction: z.enum(['to_you', 'from_you']),
    debit: NonNegativeAmount,
    credit: NonNegativeAmount,
    description: Text(200),
  }),
  z.object({
    kind: z.literal('payroll_answer'),
    entryId: FinanceEntryId,
    entryNumber: z.number().int().min(1),
    entryDate: FinanceDate,
    bankLineId: FinanceBankLineId.nullable(),
    accountCode: AccountCode,
    accountName: Name,
    part: PayrollPart,
    period: PayrollPeriod.nullable(),
    debit: NonNegativeAmount,
    credit: NonNegativeAmount,
    maskedReference: Text(32).nullable(),
    description: Text(200),
  }),
  z.object({
    kind: z.literal('payroll_debit_balance'),
    accountCode: AccountCode,
    accountName: Name,
    part: PayrollPart,
    monthEnd: FinanceDate,
    /** Positive debit closing balance at `monthEnd`. */
    balance: MinorAmount,
  }),
  z.object({
    kind: z.literal('tax_debit_balance'),
    tax: z.enum(['vat', 'vpb']),
    accountCodes: z.array(AccountCode).min(1).max(20),
    asOf: FinanceDate,
    /** Positive debit closing balance (paid ahead or a refund to come). */
    balance: MinorAmount,
  }),
  z.object({
    kind: z.literal('left_behind_balance'),
    reason: z.enum(['role_moved', 'bv_account_on_eenmanszaak']),
    role: AccountRole.nullable(),
    accountCode: AccountCode,
    accountName: Name,
    balance: MinorAmount,
    asOf: FinanceDate,
  }),
  z.object({
    kind: z.literal('transit_unpaired'),
    grouped: z.boolean(),
    iban: Iban.nullable(),
    bankAccountName: Text(80).nullable(),
    entryId: FinanceEntryId.nullable(),
    entryNumber: z.number().int().min(1).nullable(),
    entryDate: FinanceDate,
    bankLineId: FinanceBankLineId.nullable(),
    legCount: z.number().int().min(1),
    amount: MinorAmount,
    description: Text(200).nullable(),
  }),
  z.object({
    kind: z.literal('transit_non_bank'),
    entryId: FinanceEntryId,
    entryNumber: z.number().int().min(1),
    entryDate: FinanceDate,
    accountCode: AccountCode,
    accountName: Name,
    debit: NonNegativeAmount,
    credit: NonNegativeAmount,
    description: Text(200),
  }),
  z.object({
    kind: z.literal('ignored_own_uncovered'),
    bankLineId: FinanceBankLineId,
    bookingDate: FinanceDate,
    amount: MinorAmount,
    bankAccountName: Text(80),
    otherAccountName: Text(80),
    description: Text(200),
  }),
  z.object({
    kind: z.literal('lookalike_documents'),
    pairKind: z.enum(['numberless_pair', 'numbered_and_numberless']),
    dossierAId: FinanceDossierId,
    dossierBId: FinanceDossierId,
    counterpartyName: Text(200).nullable(),
    amount: MinorAmount,
    dateA: FinanceDate.nullable(),
    dateB: FinanceDate.nullable(),
    invoiceNumber: Text(80).nullable(),
  }),
  z.object({
    kind: z.literal('open_item_anomaly'),
    anomaly: z.enum(['unpaid_receipt', 'wrong_way', 'payment_only']),
    itemRef: Text(140),
    side: z.enum(['receivable', 'payable']),
    counterpartyName: Text(200).nullable(),
    invoiceNumber: Text(80).nullable(),
    entryDate: FinanceDate,
    open: MinorAmount,
    dossierId: FinanceDossierId.nullable(),
  }),
  z.object({
    kind: z.literal('statement_gap'),
    bankAccountId: FinanceBankAccountId,
    bankAccountName: Text(80),
    statementId: FinanceStatementId,
    after: FinanceDate,
    fromDate: FinanceDate,
    gap: MinorAmount,
  }),
  z.object({
    kind: z.literal('closed_month_new_line'),
    bankLineId: FinanceBankLineId,
    bookingDate: FinanceDate,
    amount: MinorAmount,
    currency: CurrencyCode,
    counterpartyName: Text(200).nullable(),
    description: Text(200),
  }),
  /** A balance on the VAT accounts from before the first period filed in Whombat (often a previous quarter's VAT). */
  z.object({
    kind: z.literal('vat_opening_balance'),
    accountCodes: z.array(AccountCode).min(1).max(20),
    asOf: FinanceDate,
    balance: MinorAmount,
    /** Each account's own balance: they can cancel out in the total. */
    accounts: z.array(VatAccountBalance).min(1).max(20),
  }),
  /** What a filed return's settlement put on suspense: manual boxes, a filed 5g that differs from the books. */
  z.object({
    kind: z.literal('vat_settlement_difference'),
    period: PeriodKey,
    filedOn: FinanceDate,
    entryId: FinanceEntryId.nullable(),
    entryNumber: z.number().int().min(1).nullable(),
    entryDate: FinanceDate,
    accountCode: AccountCode,
    /** Signed, debit positive, on the suspense account. */
    difference: MinorAmount,
  }),
  /** A filed return whose 5g changed since: the correction rule that applies. */
  z.object({
    kind: z.literal('vat_correction'),
    period: PeriodKey,
    filedOn: FinanceDate,
    ...VatFilingCorrection.shape,
  }),
  /** A purchase document dated in a filed or ended period that arrived after it. */
  z.object({
    kind: z.literal('vat_late_document'),
    period: PeriodKey,
    ...VatLateDocument.shape,
  }),
  z.object({
    kind: z.literal('foreign_new_line'),
    bankLineId: FinanceBankLineId,
    bookingDate: FinanceDate,
    amount: MinorAmount,
    currency: CurrencyCode,
    counterpartyName: Text(200).nullable(),
    description: Text(200),
  }),
  // A posted receipt whose typed facts leave a case to the accountant (from FINANCE_RECEIPTS_MINOR).
  z.object({
    kind: z.literal('receipt_check'),
    dossierId: FinanceDossierId,
    entryId: FinanceEntryId,
    entryNumber: z.number().int().min(1),
    entryDate: FinanceDate,
    shop: Text(200),
    date: FinanceDate,
    /** What its booking holds, in the books' currency (a receipt in another currency at its rate). */
    total: MinorAmount,
    checks: z.array(ReceiptCheck).min(1).max(10),
  }),
  // A cost booking and a purchase document with the same amount, and the cost answers (from FINANCE_REMATCH_MINOR).
  PossiblySamePurchaseItem,
  CostAnswerItem,
]);
export type AccountantReportItem = z.infer<typeof AccountantReportItem>;

export const FinanceAccountantReport = z.object({
  administrationId: FinanceAdministrationId,
  from: FinanceDate,
  to: FinanceDate,
  currency: CurrencyCode,
  formKind: FormKind.nullable(),
  vatFiling: VatFiling.nullable(),
  officialFiler: OfficialFiler,
  /** True when suspense balance is zero at a month's end while open suspense lines are still counted. */
  suspenseZeroHint: z.boolean(),
  /** True when at least one suspense line was cleared by a memorial paired by amount. */
  suspensePairedByAmount: z.boolean(),
  /** True when `vatFiling === 'kor'` so the list reminds about the €20,000 turnover limit. */
  korTurnoverNote: z.boolean(),
  items: z.array(AccountantReportItem),
  /** How many of the bookings waiting on suspense have VAT that is a guess to check (from session minor 108). */
  vatGuesses: z.number().int().min(0).optional(),
});
export type FinanceAccountantReport = z.infer<typeof FinanceAccountantReport>;
