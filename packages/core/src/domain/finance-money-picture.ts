/**
 * Finance's money picture, completeness and accountant-readiness shapes (session minor
 * `FINANCE_MONEY_PICTURE_MINOR`): foreign-currency bank balances alongside the books' own currency, how far a
 * business's books are complete up to, and the VAT-period checklist for handing off to the accountant. Pure.
 */
import { z } from 'zod';
import { CurrencyCode, FinanceBankAccountId, FinanceDate, MinorAmount, PeriodKey } from './finance-types.js';

/** Bank accounts of a business held in another currency than the books' base currency. */
export const FinanceForeignBankBalance = z.object({
  currency: CurrencyCode,
  /** Sum of latest closing balances of accounts in this currency; null when none has a statement yet. */
  amount: MinorAmount.nullable(),
  /** Earliest statement last day among accounts in this currency with statements; null when none has one. */
  at: FinanceDate.nullable(),
  /** Number of bank accounts in this currency. */
  accounts: z.number().int().min(1),
  /** Of `accounts`, those without any statement yet. */
  withoutStatements: z.number().int().min(0),
});
export type FinanceForeignBankBalance = z.infer<typeof FinanceForeignBankBalance>;

/** What keeps a business from being complete yet (or from being complete further than `upTo`). */
export const FinanceCompleteBlocker = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('before_start') }),
  z.object({ kind: z.literal('no_bank_account') }),
  z.object({ kind: z.literal('no_statements'), accountName: z.string().max(80).optional() }),
  z.object({
    kind: z.literal('statement_gap'),
    accountName: z.string().max(80).optional(),
    day: FinanceDate.nullable().optional(),
  }),
  /** The statements simply end on `day` (the last day they cover): nothing is known after it yet. */
  z.object({
    kind: z.literal('statements_end'),
    accountName: z.string().max(80).optional(),
    day: FinanceDate,
  }),
  z.object({
    kind: z.literal('unexplained_payments'),
    count: z.number().int().min(1),
    firstDay: FinanceDate,
  }),
  /** Payments booked on suspense (*For my accountant*, *Decide later*) and not cleared yet. */
  z.object({
    kind: z.literal('set_aside_payments'),
    count: z.number().int().min(1),
    firstDay: FinanceDate,
  }),
  z.object({
    kind: z.literal('waiting_documents'),
    count: z.number().int().min(1),
    firstDay: FinanceDate,
  }),
  /** Documents that still ask “Which business?”: they may be this business's. */
  z.object({
    kind: z.literal('unrouted_documents'),
    count: z.number().int().min(1),
    firstDay: FinanceDate,
  }),
]);
export type FinanceCompleteBlocker = z.infer<typeof FinanceCompleteBlocker>;

/**
 * How far a business's books are complete: the last day up to which every payment is explained, statements cover every
 * account, and no document dated on or before it waits.
 */
export const FinanceCompleteUpTo = z.object({
  upTo: FinanceDate.nullable(),
  /** What stops the books from being complete yet when `upTo` is null, or what stops it from going further. */
  blocker: FinanceCompleteBlocker.nullable(),
});
export type FinanceCompleteUpTo = z.infer<typeof FinanceCompleteUpTo>;

/**
 * Short readiness checklist for one VAT period: whether statements cover the period, how many payments and documents
 * still wait, open differences with the accountant's figures, and how many bookings carry a VAT guess.
 */
export const FinancePeriodReadiness = z.object({
  period: PeriodKey,
  from: FinanceDate,
  to: FinanceDate,
  /** Standard or owner-entered due date for this VAT return, or null if none. */
  due: FinanceDate.nullable(),
  /** Quarter (`YYYY-Q[1-4]`) or fiscal year (`YYYY`) key for downloading the accountant package. */
  packagePeriod: z.string().regex(/^\d{4}(-Q[1-4])?$/),
  /** True when the return for this period is already marked filed. */
  filed: z.boolean(),
  /** True when every bank account has statements through the period's end (or confirmed quiet when filed). */
  statementsCovered: z.boolean(),
  /** Number of statement gaps across accounts in this period. */
  statementGapsCount: z.number().int().min(0),
  /** The bank or an import is still catching up. No statement file needed from the owner. */
  waitingForBank: z.boolean().optional(),
  /** First missing span, when the account isn't being imported. */
  missingStatement: z
    .object({
      bankAccountId: FinanceBankAccountId,
      checkBalances: z.boolean().optional(),
      name: z.string().max(80),
      from: FinanceDate,
      to: FinanceDate,
    })
    .optional(),
  /** True when the business has no bank account yet. */
  noBankAccounts: z.boolean(),
  /** Bank lines in the period still waiting to be explained (`new` or `proposed`). */
  unexplainedPayments: z.number().int().min(0),
  /**
   * Bank lines in the period booked on suspense (*For my accountant*, *Decide later*) and not cleared by the period's
   * end: explained to nobody yet, so never “every payment explained”. Set aside for an accountant who files, they don't
   * hold `ready` up (the accountant gets them in the package); waiting until the owner decides, they do.
   */
  setAsidePayments: z.number().int().min(0).optional(),
  /** Unbooked documents whose booking day falls in the period. */
  waitingDocuments: z.number().int().min(0),
  /** Documents dated in the period that still ask “Which business?” (none of a business yet); they hold `ready` up. */
  unroutedDocuments: z.number().int().min(0).optional(),
  /** VAT lines still waiting to be placed on this return. */
  reviewLines: z.number().int().min(0),
  /** True when the accountant's figures were imported or entered for this period. */
  hasAccountantFigures: z.boolean(),
  /** Open differences with the accountant's figures for this period. */
  differencesOpen: z.number().int().min(0),
  /** Bookings in this period whose VAT is a guess for the accountant to check. */
  vatGuesses: z.number().int().min(0),
  /**
   * True when statements cover the period, no payments (also those set aside until the owner decides), documents (also
   * those asking “Which business?”) or review lines wait, and no differences are open.
   */
  ready: z.boolean(),
});
export type FinancePeriodReadiness = z.infer<typeof FinancePeriodReadiness>;
