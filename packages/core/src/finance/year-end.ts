/**
 * The year-end checklist's rules (Whombat finance.md, plan item 18): which questions each legal form gets, when the
 * checklist shows, how many are answered, and the two notes a BV's current account gives the accountant. No tax figure
 * is computed: the owner states facts and the accountant decides. Pure, shared by the server and the apps.
 *
 * What the questions ask, read on belastingdienst.nl on 2026-12-03:
 * - Hours: an entrepreneur meets the hours test with at least 1,225 hours on the business in the calendar year, and more
 *   time on it than on other work (not when they were no entrepreneur in one of the five years before)
 *   (…/inkomstenbelasting_voor_ondernemers/voorwaarden_urencriterium).
 * - Car: with a car of the business, no more than 500 private kilometres a year, shown with a trip log, means no addition
 *   for private use; driving between home and work is business (…/inkomstenbelasting_voor_ondernemers/privegebruik_auto/
 *   privegebruik_auto and …/rittenregistratie; for an employee, such as a director of a BV, the 500 km also holds
 *   (nl/personeel-en-loon/content/verklaring-geen-privegebruik-auto-500-privekilometers)).
 * - Home office: the costs of a room at home count only for a self-contained space, such as one with its own entrance
 *   and its own toilet, and then only with enough income earned there (…/inkomstenbelasting_voor_ondernemers/
 *   bedrijfsruimte and fisin2026 “Winst-en-verliesrekening en balans”).
 * - Assets: something under €450 is a cost at once; from €450 it is an investment, and parts that belong together count
 *   as one (…/inkomstenbelasting_voor_ondernemers/investeren_in_bedrijfsmiddelen).
 * - Dividend: the dividend tax return is filed and paid within one month of the day the dividend was made available
 *   (…/dividendbelasting/als_u_dividend_uitkeert/dividendbelasting-aangifte-betalen).
 * - Current account: up to €17,500 either way the whole year needs no interest; above it at any time, interest on the
 *   whole amount for the whole year, and a written loan always needs it
 *   (…/geld_lenen_van_uw_bv/voorwaarden_bij_de_rekening_courant). Above €500,000 on 31 December (€700,000 in 2023) the
 *   excess is taxed, counting every debt to all the owner's and their partner's BVs together, not netted, less a home
 *   loan with a mortgage right for the BV (not needed for one that existed on 31 December 2022)
 *   (…/geld_lenen_van_uw_bv/excessief-lenen-van-bv-beperkt). Both amounts are C1's table in `answers.ts`.
 */
import type { FormKind } from '../domain/finance.js';
import type {
  YearEndAnswers,
  YearEndCurrentAccount,
  YearEndNote,
  YearEndTopic,
} from '../domain/finance-year-end.js';
import {
  CURRENT_ACCOUNT_INTEREST_NOTE_CENTS,
  CURRENT_ACCOUNT_LIMIT_CENTS,
  currentAccountLimitForYear,
} from './answers.js';
import { addMonths, fiscalYearOf, fiscalYearRange } from './periods.js';

interface YearEndTopicSpec {
  topic: YearEndTopic;
  /** The forms that get it; `'all'` also while the form isn't confirmed. */
  forms: 'all' | readonly FormKind[];
  /** Whether the owner answered it (its follow-ups don't count apart). */
  answered: (a: YearEndAnswers) => boolean;
}

const given = (v: unknown) => v !== null && v !== undefined;

/** Every question, in the order the checklist asks them. */
export const YEAR_END_TOPICS: readonly YearEndTopicSpec[] = [
  { topic: 'hours', forms: ['eenmanszaak', 'other'], answered: (a) => given(a.hours) },
  { topic: 'car', forms: 'all', answered: (a) => given(a.car) },
  { topic: 'home_office', forms: 'all', answered: (a) => given(a.homeOffice) },
  { topic: 'assets', forms: 'all', answered: (a) => given(a.assets) },
  { topic: 'dga_salary', forms: ['bv'], answered: (a) => given(a.dgaSalary) },
  { topic: 'dividend', forms: ['bv'], answered: (a) => given(a.dividend) },
  { topic: 'current_account', forms: ['bv'], answered: (a) => given(a.currentAccountLoan) },
];

/** The questions a form gets; an unconfirmed form gets only those every form gets. */
export function yearEndTopicsFor(formKind: FormKind | null): YearEndTopic[] {
  return YEAR_END_TOPICS.filter(
    (s) => s.forms === 'all' || (formKind !== null && s.forms.includes(formKind)),
  ).map((s) => s.topic);
}

/** How many of a form's questions are answered. */
export function yearEndProgress(
  answers: YearEndAnswers,
  formKind: FormKind | null,
): { answered: number; total: number } {
  const topics = new Set(yearEndTopicsFor(formKind));
  const specs = YEAR_END_TOPICS.filter((s) => topics.has(s.topic));
  return { answered: specs.filter((s) => s.answered(answers)).length, total: specs.length };
}

/** The answer fields that belong to each question, follow-ups included; `note` belongs to every form. */
const FIELDS_OF: Readonly<Record<YearEndTopic, readonly (keyof YearEndAnswers)[]>> = {
  hours: ['hours', 'moreThanOtherWork'],
  car: ['car', 'carPrivateKm', 'carTripLog', 'carBusinessKm'],
  home_office: ['homeOffice', 'homeOfficeSelfContained'],
  assets: ['assets', 'assetsList'],
  dga_salary: ['dgaSalary'],
  dividend: ['dividend', 'dividendDate', 'dividendAmount', 'dividendReturnFiled'],
  current_account: ['currentAccountLoan'],
};

/** The answer fields a form's checklist holds, follow-ups and the note included. */
export function yearEndFieldsFor(formKind: FormKind | null): ReadonlySet<string> {
  const keep = new Set<string>(['note']);
  for (const topic of yearEndTopicsFor(formKind)) for (const f of FIELDS_OF[topic]) keep.add(f);
  return keep;
}

/**
 * The answers as stored: the form's own questions only, and a follow-up only under the answer that asks it (private
 * kilometres only with a business car, the dividend's day only with a dividend). Null and missing fields go.
 */
export function cleanYearEndAnswers(answers: YearEndAnswers, formKind: FormKind | null): YearEndAnswers {
  const keep = yearEndFieldsFor(formKind);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(answers)) {
    if (keep.has(k) && given(v) && v !== '') out[k] = v;
  }
  const drop = (...fields: (keyof YearEndAnswers)[]) => {
    for (const f of fields) delete out[f];
  };
  if (out.car !== 'business') drop('carPrivateKm', 'carTripLog');
  if (out.car !== 'own') drop('carBusinessKm');
  if (out.homeOffice !== true) drop('homeOfficeSelfContained');
  if (out.assets !== true) drop('assetsList');
  if (out.dividend !== true) drop('dividendDate', 'dividendAmount', 'dividendReturnFiled');
  return out as YearEndAnswers;
}

/**
 * A fiscal year's days and the day its checklist opens: the first day of its last three months. The 31 December inside
 * it (a fiscal year is twelve months named by the year it starts in, so it always holds that year's 31 December) is the
 * day the borrowing limit is measured on.
 */
export function yearEndWindow(
  fiscalYear: number,
  fiscalYearStartMonth: number,
): { from: string; to: string; opensOn: string; december31: string } {
  const { from, to } = fiscalYearRange(fiscalYear, fiscalYearStartMonth);
  return {
    from,
    to,
    opensOn: `${addMonths(to.slice(0, 7), -2)}-01`,
    december31: `${String(fiscalYear).padStart(4, '0')}-12-31`,
  };
}

/**
 * The fiscal years whose checklist has opened by `today`: this one once its last quarter started, and the one before
 * (still waiting for its handover), never one before the books' first fiscal year. Newest first. Handed-over years
 * leave To do (the caller knows); older years stay readable in Reports by their period.
 */
export function yearEndYearsOpen(
  today: string,
  admin: { fiscalYearStartMonth: number; startDate: string },
): number[] {
  const m = admin.fiscalYearStartMonth;
  const current = fiscalYearOf(today, m);
  const first = fiscalYearOf(admin.startDate, m);
  return [current, current - 1].filter((y) => y >= first && today >= yearEndWindow(y, m).opensOn);
}

/**
 * Whether a period reaches into a fiscal year's last quarter, so Reports and the accountant's CSV for that period carry
 * the year's checklist (a year so far, a last quarter, or its last month, even before the year's last day).
 */
export function yearEndInRange(
  fiscalYear: number,
  fiscalYearStartMonth: number,
  range: { from: string; to: string },
): boolean {
  const w = yearEndWindow(fiscalYear, fiscalYearStartMonth);
  return range.to >= w.opensOn && range.from <= w.to;
}

/** Whether a fiscal year's checklist can be shown and filled in on `today`. */
export function yearEndOpenFor(
  fiscalYear: number,
  today: string,
  admin: { fiscalYearStartMonth: number; startDate: string },
): boolean {
  const m = admin.fiscalYearStartMonth;
  return fiscalYear >= fiscalYearOf(admin.startDate, m) && today >= yearEndWindow(fiscalYear, m).opensOn;
}

/**
 * The notes a BV's current account gives the accountant, from the books (in euros only, as the limits are in euros):
 * owing the BV more than that year's standard limit on 31 December, and the account above the interest threshold either
 * way at any day's end of the year. One business's figure only prompts the question: the limit counts every debt to all
 * the owner's and their partner's BVs together, so the accountant decides. The limit starts with 2023.
 */
export function yearEndNotes(input: {
  formKind: FormKind | null;
  currency: string;
  currentAccount: YearEndCurrentAccount | null;
}): YearEndNote[] {
  const ca = input.currentAccount;
  if (input.formKind !== 'bv' || input.currency.toUpperCase() !== 'EUR' || !ca) return [];
  const notes: YearEndNote[] = [];
  const year = Number(ca.december31.slice(0, 4));
  // The limit is measured from 31 December 2023 on, the table's first year: earlier years have none.
  const since = Math.min(...Object.keys(CURRENT_ACCOUNT_LIMIT_CENTS).map(Number));
  const limit = currentAccountLimitForYear(year);
  if (year >= since && ca.balance > limit) notes.push({ code: 'current_account_limit', limit });
  if (Math.max(ca.largestOwedByYou, ca.largestOwedToYou) > CURRENT_ACCOUNT_INTEREST_NOTE_CENTS)
    notes.push({ code: 'current_account_interest', threshold: CURRENT_ACCOUNT_INTEREST_NOTE_CENTS });
  return notes;
}

/**
 * A current account's figures for a fiscal year from its posted balance before the year and its net change per day
 * (debit positive, days in order): the balance at the end of 31 December and the most owed each way at a day's end.
 */
export function yearEndBalances(
  opening: number,
  days: readonly { day: string; net: number }[],
  december31: string,
): { balance: number; largestOwedByYou: number; largestOwedToYou: number } {
  let running = opening;
  let balance = opening;
  let byYou = Math.max(0, opening);
  let toYou = Math.max(0, -opening);
  for (const d of days) {
    running += d.net;
    if (d.day <= december31) balance = running;
    byYou = Math.max(byYou, running);
    toYou = Math.max(toYou, -running);
  }
  return { balance, largestOwedByYou: byYou, largestOwedToYou: toYou };
}
