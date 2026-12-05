/**
 * Finance's year-end checklist (session minor 44, plan item 18): the facts an accountant asks once a year, per legal
 * form, filled in by the owner, stored per business and fiscal year. Whombat computes no tax figure from them; it adds
 * only what its own books say about a BV's current account. Kept in a file of its own so `finance.ts` stays under the
 * file-size cap. The rules (which questions a form gets, when the checklist shows) are in `../finance/year-end.ts`.
 */
import { z } from 'zod';
import {
  AccountCode,
  CurrencyCode,
  FinanceAdministrationId,
  FinanceDate,
  FormKind,
  MinorAmount,
  NonNegativeAmount,
} from './finance.js';

/** A fiscal year, named by the calendar year it starts in (`fiscalYearOf`). */
export const YearEndFiscalYear = z.number().int().min(1900).max(9999);

/** One subject the accountant asks about; a form gets some of them (`yearEndTopicsFor`). */
export const YearEndTopic = z.enum([
  'hours',
  'car',
  'home_office',
  'assets',
  'dga_salary',
  'dividend',
  'current_account',
]);
export type YearEndTopic = z.infer<typeof YearEndTopic>;

/** Which car the business uses: none, one the business owns or leases, or the owner's own car used for work. */
export const YearEndCar = z.enum(['none', 'business', 'own']);
export type YearEndCar = z.infer<typeof YearEndCar>;

/** Which way the current account stood on 31 December, as the owner says when the chart has no account for it. */
export const YearEndCurrentAccountEnd = z.enum(['owner_owes', 'bv_owes', 'zero']);
export type YearEndCurrentAccountEnd = z.infer<typeof YearEndCurrentAccountEnd>;

/** The longest free text on the checklist (a list of purchases, a note for the accountant). */
export const YEAR_END_TEXT_MAX = 2000;
const Text = z.string().max(YEAR_END_TEXT_MAX);
/** More kilometres than anyone drives in a year: a typo, not a fact. */
const Km = z.number().int().min(0).max(1_000_000);

/**
 * The owner's answers. Every field is optional and null clears it: a save carries the fields its screen shows and the
 * box keeps the rest, so an older app never wipes an answer it doesn't know. Follow-ups count only under their answer
 * (`cleanYearEndAnswers`). Not strict, so an app reads a newer box's answers without failing on a field it lacks.
 */
const answerFields = {
  /** Hours worked for the business in the calendar year (eenmanszaak and other forms). */
  hours: z.number().int().min(0).max(8784).nullable().optional(),
  /** More time on the business than on other work, such as a job (eenmanszaak). */
  moreThanOtherWork: z.boolean().nullable().optional(),
  car: YearEndCar.nullable().optional(),
  /** With a business car: kilometres driven privately this year. */
  carPrivateKm: Km.nullable().optional(),
  /** With a business car: a trip log was kept. */
  carTripLog: z.boolean().nullable().optional(),
  /** With the owner's own car: kilometres driven for the business this year. */
  carBusinessKm: Km.nullable().optional(),
  homeOffice: z.boolean().nullable().optional(),
  /** The room at home has its own entrance and its own toilet. */
  homeOfficeSelfContained: z.boolean().nullable().optional(),
  /** Bought something lasting more than a year for €450 or more, counting the VAT only when the business can't reclaim it. */
  assets: z.boolean().nullable().optional(),
  /** What, when and for how much: the owner's own words. */
  assetsList: Text.nullable().optional(),
  /** The gross salary the BV paid its director-shareholder this year, in the books' minor unit. */
  dgaSalary: NonNegativeAmount.nullable().optional(),
  dividend: z.boolean().nullable().optional(),
  /** The day the dividend was made available to the shareholders. */
  dividendDate: FinanceDate.nullable().optional(),
  dividendAmount: NonNegativeAmount.nullable().optional(),
  /** The dividend tax return was filed. */
  dividendReturnFiled: z.boolean().nullable().optional(),
  /** There is a written loan agreement for the money between the owner and the BV. */
  currentAccountLoan: z.boolean().nullable().optional(),
  /** When the chart has no current-account account: which way it stood on 31 December, in the owner's words. */
  currentAccountEnd: YearEndCurrentAccountEnd.nullable().optional(),
  /** With `owner_owes` or `bv_owes`: how much, in the books' minor unit. Both only once 31 December has ended. */
  currentAccountEndAmount: NonNegativeAmount.nullable().optional(),
  /** Anything else for the accountant. */
  note: Text.nullable().optional(),
};
export const YearEndAnswers = z.object(answerFields);
export type YearEndAnswers = z.infer<typeof YearEndAnswers>;
/** The answers a save sends: only fields the box knows. */
export const YearEndAnswersInput = z.strictObject(answerFields);

/** What the books say about a BV's current account with its owner in the fiscal year. */
export const YearEndCurrentAccount = z.object({
  accountCode: AccountCode,
  accountName: z.string().max(200),
  /** The 31 December inside the fiscal year, the day the borrowing limit is measured on. */
  december31: FinanceDate,
  /** Whether that day has ended on the box: until then `balance` is the balance so far. */
  final: z.boolean(),
  /** The day `balance` is at: `december31` once it has ended, else the box's today. */
  balanceOn: FinanceDate,
  /**
   * The posted balance at the end of `balanceOn` (reversed entries and their reversals left out); above zero the owner
   * owes the BV, below zero the BV owes the owner. Null when that day comes before the books' first day: the books
   * don't know it, so the owner gives their own figure as when the chart has no account for it.
   */
  balance: MinorAmount.nullable(),
  /** The most the owner owed the BV after any posted entry of the fiscal year so far (zero when never). */
  largestOwedByYou: NonNegativeAmount,
  /** The most the BV owed the owner after any posted entry of the fiscal year so far (zero when never). */
  largestOwedToYou: NonNegativeAmount,
});
export type YearEndCurrentAccount = z.infer<typeof YearEndCurrentAccount>;

/**
 * A note for the accountant from the books, or from the owner's own 31 December figure when the chart has no account for
 * it (BV, books in euros); the words are the app's.
 */
export const YearEndNote = z.discriminatedUnion('code', [
  /** On 31 December, once that day has ended, the owner owed the BV more than that year's standard limit (minor units). */
  z.object({ code: z.literal('current_account_limit'), limit: NonNegativeAmount }),
  /** At some point in the year the current account was above the interest threshold either way. */
  z.object({ code: z.literal('current_account_interest'), threshold: NonNegativeAmount }),
]);
export type YearEndNote = z.infer<typeof YearEndNote>;

/** One business's checklist for one fiscal year, with what its books add. */
export const FinanceYearEnd = z.object({
  administrationId: FinanceAdministrationId,
  fiscalYear: YearEndFiscalYear,
  /** The fiscal year's first and last day. */
  from: FinanceDate,
  to: FinanceDate,
  /**
   * The first day of the fiscal year's last quarter, from which the checklist shows; for a business that stopped before
   * then, the day after its last day.
   */
  opensOn: FinanceDate,
  /** The legal form the questions follow; null while it isn't confirmed (only the questions for every form). */
  formKind: FormKind.nullable(),
  /** The questions this form gets, in order. */
  topics: z.array(YearEndTopic).max(20),
  answers: YearEndAnswers,
  /**
   * The questions with answers still stored from another legal form the business had (left out when none): they don't
   * go to the accountant, but count as saved, so Settings keeps the year's currency and days; a save with
   * `clearOtherForms` clears them.
   */
  otherFormTopics: z.array(YearEndTopic).max(20).optional(),
  answered: z.number().int().min(0),
  total: z.number().int().min(0),
  /** When the owner said the year went to the accountant; null while it hasn't. */
  handedOverAt: z.string().nullable(),
  /** That moment's day in the box's time zone, as the card and the CSV name it. */
  handedOverOn: FinanceDate.nullable(),
  /** 0 while nothing is stored. */
  version: z.number().int().min(0),
  updatedAt: z.string().nullable(),
  /** The books' currency, which the amounts are in. */
  currency: CurrencyCode,
  /**
   * Whether the 31 December inside the fiscal year has ended on the box: the owner's own figure for that day (when the
   * chart has no current-account account) is asked only then.
   */
  december31Ended: z.boolean(),
  /** Null when the chart has no current-account account, or for another form than a BV. */
  currentAccount: YearEndCurrentAccount.nullable(),
  notes: z.array(YearEndNote).max(10),
});
export type FinanceYearEnd = z.infer<typeof FinanceYearEnd>;

/**
 * The most checklists of one business To do and Reports keep open (not yet handed over), newest first: an owner who
 * never hands a year over doesn't grow the list without end.
 */
export const YEAR_END_OPEN_MAX = 10;

/** The checklists Reports shows for a business: the open ones, and up to 18 more a long period reaches into. */
export const FinanceYearEndList = z.object({
  checklists: z.array(FinanceYearEnd).max(YEAR_END_OPEN_MAX + 20),
});
export type FinanceYearEndList = z.infer<typeof FinanceYearEndList>;

/** A checklist waiting in To do: open and not yet handed to the accountant (counts only). */
export const FinanceTodoYearEnd = z.object({
  administrationId: FinanceAdministrationId,
  fiscalYear: YearEndFiscalYear,
  to: FinanceDate,
  answered: z.number().int().min(0),
  total: z.number().int().min(0),
});
export type FinanceTodoYearEnd = z.infer<typeof FinanceTodoYearEnd>;
