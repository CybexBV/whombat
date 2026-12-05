/**
 * What To do shows above its groups (session minor 93, `FINANCE_TODO_SETUP_MINOR`; Whombat finance.md, “To do and the
 * overview”): the setup list, facts about a business's books that stand in the way of its next VAT return or of a
 * true balance (a bank account without statements, statements that stop before the return's period ends, no opening
 * balance, earlier returns nobody said were filed), each with one action, a way to put it off for four weeks (from
 * session minor 97, `FINANCE_SETUP_LATER_MINOR`) and a way to leave it out for good; and the
 * line of the next VAT return each business files, with how much of To do falls in its period. Counts and days only,
 * never amounts. Kept in a file of its own so `finance.ts` stays under the file-size cap. The rules are in
 * `../finance/setup.ts`.
 */
import { z } from 'zod';
import { FinanceAdministrationId, FinanceBankAccountId, FinanceDate, PeriodKey } from './finance-types.js';

/** The setup facts To do knows, in the order its list shows them. */
export const FINANCE_SETUP_KINDS = [
  'no_statements',
  'statements_stop',
  'opening_balance',
  'earlier_returns',
] as const;
export const FinanceSetupKind = z.enum(FINANCE_SETUP_KINDS);
export type FinanceSetupKind = z.infer<typeof FinanceSetupKind>;

/**
 * A fact's own name within its business, what leaving it out stores: its kind, then what it is about (`no_statements:<bank
 * account>`, `statements_stop:<bank account>:<period>`, `opening_balance`, `earlier_returns:<last period>`).
 */
export const FinanceSetupKey = z
  .string()
  .max(120)
  .regex(/^(no_statements|statements_stop|opening_balance|earlier_returns)(:[A-Za-z0-9_-]{1,60}){0,2}$/);
export type FinanceSetupKey = z.infer<typeof FinanceSetupKey>;

const Fact = { administrationId: FinanceAdministrationId, key: FinanceSetupKey };
const AccountName = z.string().trim().min(1).max(80);

export const FinanceSetupFact = z.discriminatedUnion('kind', [
  /** A bank account without any statement: the return can't tell its days. */
  z.object({
    ...Fact,
    kind: z.literal('no_statements'),
    bankAccountId: FinanceBankAccountId,
    bankAccountName: AccountName,
  }),
  /**
   * An account's statements stop before the return's period ends (`lastDay`): asked once that period is over, or while
   * it runs when they are more than a week behind today.
   */
  z.object({
    ...Fact,
    kind: z.literal('statements_stop'),
    bankAccountId: FinanceBankAccountId,
    bankAccountName: AccountName,
    lastDay: FinanceDate,
    period: PeriodKey,
    periodEnd: FinanceDate,
    /**
     * Whether the return's period is over, so the return needs them up to `periodEnd`; false while it runs and they are
     * only behind (from session minor 97; an older box asks only the first way).
     */
    periodEnded: z.boolean().optional(),
  }),
  /** No opening balance in the books: asked once whether the business existed before their first day. */
  z.object({ ...Fact, kind: z.literal('opening_balance'), startDate: FinanceDate }),
  /** Returns before the next one that nobody marked filed or gave the accountant's figures of. */
  z.object({
    ...Fact,
    kind: z.literal('earlier_returns'),
    first: PeriodKey,
    last: PeriodKey,
    count: z.number().int().min(1),
  }),
]);
export type FinanceSetupFact = z.infer<typeof FinanceSetupFact>;

/** The most setup facts one To do carries (a few per business). */
export const FINANCE_SETUP_MAX = 200;

/**
 * The next VAT return a business files: the earliest period begun by today whose return is due today or later and
 * isn't marked filed or done, its due day, and how many To do items book in its days (the VAT return's own booking-day
 * rules): those about a document, those about a bank line alone, and the others (a difference with the accountant's
 * figures). Together they are what To do shows with its filter to that period.
 */
export const FinanceTodoVatLine = z.object({
  administrationId: FinanceAdministrationId,
  period: PeriodKey,
  due: FinanceDate.nullable(),
  documents: z.number().int().min(0),
  bankLines: z.number().int().min(0),
  others: z.number().int().min(0),
});
export type FinanceTodoVatLine = z.infer<typeof FinanceTodoVatLine>;

/** What `finance.setupDismiss` answers: the fact left out for good, or put off until a day. */
export const FinanceSetupDismissed = z.object({
  administrationId: FinanceAdministrationId,
  key: FinanceSetupKey,
  /** With *Later*: the day, on the box's calendar, the fact asks again (from session minor 97). */
  until: FinanceDate.optional(),
});
export type FinanceSetupDismissed = z.infer<typeof FinanceSetupDismissed>;
