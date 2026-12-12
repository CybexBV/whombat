/**
 * How one business is doing, as Finance's overview shows it: the money in the bank, the result so far this year, the
 * VAT of the current period and what is owed both ways.
 */
import { z } from 'zod';
import { FinanceDeadlineSummary } from './finance-deadlines.js';
import { OverviewThresholdNote } from './finance-icp-kor.js';
import {
  FinanceCompleteUpTo,
  FinanceForeignBankBalance,
  FinancePeriodReadiness,
} from './finance-money-picture.js';
import { FinanceSetAside } from './finance-set-aside.js';
import {
  CurrencyCode,
  FinanceAdministrationId,
  FinanceBankAccountId,
  FinanceBankLineId,
  FinanceDate,
  FinanceDossierId,
  MinorAmount,
  PeriodKey,
  VatPeriodScheme,
  VatReturnSplit,
} from './finance-types.js';

/** Money owed on a day: the open amount, how many invoices and how many parties. */
export const FinanceOwed = z.object({
  amount: MinorAmount,
  invoices: z.number().int().min(0),
  counterparties: z.number().int().min(0),
});
export type FinanceOwed = z.infer<typeof FinanceOwed>;

/**
 * How one business is doing, from its own books: the money in the bank, the result so far this year, the VAT of the
 * current period and what is owed both ways. Amounts in the books' currency.
 */
export const FinanceBusinessFigures = z.object({
  administrationId: FinanceAdministrationId,
  currency: CurrencyCode,
  /** Null: the business has no bank account yet. */
  bank: z
    .object({
      /**
       * Each bank account's latest closing balance added up, plus the books' balance of a ledger account no statement
       * covers (bank accounts without a statement that share one with an account that has one aren't counted).
       */
      amount: MinorAmount,
      /** The earliest of those statements' last days; null when no statement is in yet (the books' balance today). */
      at: FinanceDate.nullable(),
      /** The bank accounts added up (only those in the books' currency). */
      accounts: z.number().int().min(0),
      /** What the latest statements leave unexplained after the one before (a statement is missing); null if none. */
      unexplained: MinorAmount.nullable(),
      /** Of `accounts`, those without any statement yet (from FINANCE_TODO_SETUP_MINOR). */
      withoutStatements: z.number().int().min(0).optional(),
      /**
       * The part of `amount` that is the books' balance, not a statement's (from FINANCE_MONEY_PICTURE_MINOR; omitted
       * when every counted account has a statement). *Yours to spend* leaves it out.
       */
      fromBooks: MinorAmount.optional(),
      /** Bank accounts in currencies other than the books' currency (omitted below FINANCE_MONEY_PICTURE_MINOR). */
      otherCurrencies: z.array(FinanceForeignBankBalance).max(20).optional(),
    })
    .nullable(),
  /** Revenue minus expenses from the fiscal year's first day through today (or through the books' last entry). */
  result: z.object({
    from: FinanceDate,
    to: FinanceDate,
    amount: MinorAmount,
    /** The same days a year earlier; null when the books don't go back that far. */
    lastYear: MinorAmount.nullable(),
    /** Fiscal-year bank lines on uncleared suspense or not booked yet (omitted below FINANCE_ANSWERS_MINOR). */
    waitingPayments: z.number().int().min(0).optional(),
    /** True for a BV before any posted corporate-tax expense on account 9000 in the fiscal year (omitted below FINANCE_ANSWERS_MINOR). */
    beforeCorporateTax: z.boolean().optional(),
  }),
  /** The VAT period that holds today (the books' first day for a business set up ahead of it). Null for books not kept in euros, or businesses that don't file returns (and fiscal unity below FINANCE_FORMS_MINOR). */
  vat: z
    .object({
      period: PeriodKey,
      /** VAT to pay so far (box 5g, in cents); negative is VAT to claim back. */
      amount: MinorAmount,
      /** The last day to file and pay; omitted for a business in a fiscal unity. */
      due: FinanceDate.optional(),
      /** Lines the return still waits on. */
      toReview: z.number().int().min(0),
      /** Incoming bank lines in this VAT period not booked yet or on uncleared suspense (omitted below FINANCE_ANSWERS_MINOR). */
      incomingWaiting: z.number().int().min(0).optional(),
      /** Incoming bank lines in this VAT period booked as private, current account or external own transfer (omitted below FINANCE_ANSWERS_MINOR). */
      incomingOtherAnswers: z.number().int().min(0).optional(),
      /** Dated VAT scheme covering this VAT period (`standard`, `kor`, `exempt`, `changed`, or null while unconfirmed; omitted below FINANCE_VAT_SCHEME_MINOR). */
      scheme: VatPeriodScheme.nullable().optional(),
      /** Input VAT deducted in a `kor` or `exempt` period (rubric 5b), so its figure isn't read as an incidental return when bookings deduct VAT (only for such a period; omitted below FINANCE_VAT_SCHEME_MINOR). */
      inputVat: MinorAmount.optional(),
      /** A `changed` period's regular return and incidental VAT apart, so `amount` (all of its 5g) isn't shown as what is due by `due` (omitted below FINANCE_VAT_SCHEME_MINOR). */
      split: VatReturnSplit.optional(),
    })
    .nullable(),
  /** Owed to the business (receivables) today. */
  receivable: FinanceOwed,
  /** The business owes (payables) today. */
  payable: FinanceOwed,
  /** VAT thresholds near or above their limit (omitted below FINANCE_ICP_MINOR or when none apply). */
  thresholds: z.array(OverviewThresholdNote).max(10).optional(),
  /** Count of unpaid sales invoices past their due date today (omitted below FINANCE_DEADLINES_MINOR). */
  overdueSalesCount: z.number().int().min(0).optional(),
  /** Next upcoming or overdue tax, KVK or handover date (omitted below FINANCE_DEADLINES_MINOR). */
  nextDeadline: FinanceDeadlineSummary.nullable().optional(),
  /** VAT owed and the owner's provisional assessments, less what was paid; null when there is nothing to count (omitted below FINANCE_VAT_FILED_MINOR). */
  setAside: FinanceSetAside.nullable().optional(),
  /** Purchase invoices due within 30 days (including overdue and undated open bills, positive amounts only; omitted below FINANCE_MONEY_PICTURE_MINOR). */
  payableDueSoon: FinanceOwed.optional(),
  /** Last day up to which statements cover every account, every payment is explained, and no document waits (omitted below FINANCE_MONEY_PICTURE_MINOR). */
  completeUpTo: FinanceCompleteUpTo.nullable().optional(),
  /** The first thing that stops completeUpTo, resolved alongside its date. */
  nextAction: z
    .discriminatedUnion('kind', [
      z.object({ kind: z.literal('wait_bank') }),
      z.object({ kind: z.literal('document'), dossierId: FinanceDossierId }),
      z.object({ kind: z.literal('payment'), bankLineId: FinanceBankLineId }),
      z.object({
        kind: z.literal('statement'),
        bankAccountId: FinanceBankAccountId,
        checkBalances: z.boolean().optional(),
        from: FinanceDate,
        to: FinanceDate,
      }),
    ])
    .optional(),
  /** Readiness checklist for the next VAT return when due within 30 days; null when none is due soon (omitted below FINANCE_MONEY_PICTURE_MINOR). */
  periodReadiness: FinancePeriodReadiness.nullable().optional(),
  /** True when the business sells to EU businesses (box 3b lines or ICP settings; omitted below FINANCE_MONEY_PICTURE_MINOR). */
  hasEuB2bSales: z.boolean().optional(),
});
export type FinanceBusinessFigures = z.infer<typeof FinanceBusinessFigures>;
