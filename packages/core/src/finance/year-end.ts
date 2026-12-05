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
 *   as one; its cost is without VAT when the business can reclaim the VAT, and with it when it can't (the KOR, exempt
 *   work) (…/inkomstenbelasting_voor_ondernemers/investeren_in_bedrijfsmiddelen: “Als u de btw niet kunt verrekenen,
 *   moet u de investering nemen inclusief btw”).
 * - Dividend: the dividend tax return is filed and paid within one month of the day the dividend was made available
 *   (…/dividendbelasting/als_u_dividend_uitkeert/dividendbelasting-aangifte-betalen).
 * - Current account: up to €17,500 either way the whole year needs no interest; above it at any time, interest on the
 *   whole amount for the whole year, and a written loan always needs it
 *   (…/geld_lenen_van_uw_bv/voorwaarden_bij_de_rekening_courant). Above €500,000 on 31 December (€700,000 in 2023) the
 *   excess is taxed, counting every debt to all the owner's and their partner's BVs together, not netted against what a
 *   BV owes them, less a home loan with a mortgage right for the BV (not needed for one that existed on 31 December 2022)
 *   (…/geld_lenen_van_uw_bv/excessief-lenen-van-bv-beperkt). Both amounts are C1's table in `answers.ts`.
 */
import type { FormKind } from '../domain/finance.js';
import {
  YEAR_END_OPEN_MAX,
  type YearEndAnswers,
  type YearEndCurrentAccount,
  type YearEndNote,
  type YearEndTopic,
} from '../domain/finance-year-end.js';
import {
  CURRENT_ACCOUNT_INTEREST_NOTE_CENTS,
  CURRENT_ACCOUNT_LIMIT_CENTS,
  currentAccountLimitForYear,
} from './answers.js';
import { addDays, addMonths, fiscalYearOf, fiscalYearRange, isCalendarDate } from './periods.js';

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
  current_account: ['currentAccountLoan', 'currentAccountEnd', 'currentAccountEndAmount'],
};

/** The answer fields a form's checklist holds, follow-ups and the note included. */
export function yearEndFieldsFor(formKind: FormKind | null): ReadonlySet<string> {
  const keep = new Set<string>(['note']);
  for (const topic of yearEndTopicsFor(formKind)) for (const f of FIELDS_OF[topic]) keep.add(f);
  return keep;
}

/** Every answer field a checklist of any legal form holds; anything else stored came from a newer app. */
const KNOWN_FIELDS: ReadonlySet<string> = new Set(['note', ...Object.values(FIELDS_OF).flat()]);

/**
 * The questions with answers stored under another legal form than `formKind` (the business's form changed since), in
 * the checklist's order: they don't reach the accountant, but count as saved, so Reports names them with a way to clear
 * them. A newer app's fields aren't counted.
 */
export function yearEndOtherFormTopics(
  stored: Readonly<Record<string, unknown>>,
  formKind: FormKind | null,
): YearEndTopic[] {
  const own = yearEndFieldsFor(formKind);
  return yearEndTopicsOfFields(
    Object.keys(stored).filter((k) => KNOWN_FIELDS.has(k) && !own.has(k) && given(stored[k])),
  );
}

/** The questions some answer fields belong to (a follow-up to its own question), in the checklist's order. */
export function yearEndTopicsOfFields(fields: Iterable<string>): YearEndTopic[] {
  const wanted = new Set(fields);
  return YEAR_END_TOPICS.map((s) => s.topic).filter((topic) => FIELDS_OF[topic].some((f) => wanted.has(f)));
}

/**
 * The follow-ups these answers don't ask, as the card hides them: private kilometres and the trip log without a business
 * car, business kilometres without an own car, the room's entrance without a room at home, the list without a purchase,
 * the dividend's details without a dividend, and the owner's 31 December amount without a way it stood.
 */
export function yearEndUnaskedFollowUps(a: YearEndAnswers): Set<keyof YearEndAnswers> {
  const out = new Set<keyof YearEndAnswers>();
  const add = (...fields: (keyof YearEndAnswers)[]) => {
    for (const f of fields) out.add(f);
  };
  if (a.car !== 'business') add('carPrivateKm', 'carTripLog');
  if (a.car !== 'own') add('carBusinessKm');
  if (a.homeOffice !== true) add('homeOfficeSelfContained');
  if (a.assets !== true) add('assetsList');
  if (a.dividend !== true) add('dividendDate', 'dividendAmount', 'dividendReturnFiled');
  if (a.currentAccountEnd !== 'owner_owes' && a.currentAccountEnd !== 'bv_owes')
    add('currentAccountEndAmount');
  return out;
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
  for (const f of yearEndUnaskedFollowUps(out as YearEndAnswers)) delete out[f];
  return out as YearEndAnswers;
}

/**
 * Whether a dividend's day can't be kept for a fiscal year `[from, to]`: not a real calendar day (the wire's date
 * pattern lets 30 February through) or outside the year's days. Read on the answers as they will be stored, so a day
 * left under a *No* is dropped, not checked.
 */
export function yearEndDividendDayWrong(
  day: string | null | undefined,
  year: { from: string; to: string },
): boolean {
  if (day === null || day === undefined || day === '') return false;
  return !isCalendarDate(day) || day < year.from || day > year.to;
}

/**
 * The answers a save stores: the stored answers outside the form's own fields stay exactly as they were (another form's,
 * a newer app's), unless the owner clears another form's (`clearOtherForms`), and of the form's own fields the sent
 * ones replace theirs (null clears one) before they are cleaned. A field the form doesn't hold is never taken from a
 * save, and a newer app's are always kept.
 */
export function mergeYearEndAnswers(
  stored: Readonly<Record<string, unknown>>,
  sent: Readonly<Record<string, unknown>>,
  formKind: FormKind | null,
  clearOtherForms = false,
): YearEndAnswers {
  const own = yearEndFieldsFor(formKind);
  const kept = Object.entries(stored).filter(
    ([k]) => !own.has(k) && !(clearOtherForms && KNOWN_FIELDS.has(k)),
  );
  const mine: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(stored)) if (own.has(k)) mine[k] = v;
  for (const [k, v] of Object.entries(sent)) if (own.has(k)) mine[k] = v;
  return { ...Object.fromEntries(kept), ...cleanYearEndAnswers(mine as YearEndAnswers, formKind) };
}

/**
 * The owner's own figure for the current account on 31 December, signed as the books are (above zero the owner owes
 * the BV); null when they didn't give one. Only read when the chart has no current-account account.
 */
export function yearEndTypedBalance(a: YearEndAnswers): number | null {
  if (a.currentAccountEnd === 'zero') return 0;
  if (a.currentAccountEndAmount === null || a.currentAccountEndAmount === undefined) return null;
  if (a.currentAccountEnd === 'owner_owes') return a.currentAccountEndAmount;
  if (a.currentAccountEnd === 'bv_owes') return -a.currentAccountEndAmount;
  return null;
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
 * The fiscal years whose checklist is open on `today` and not yet handed over, newest first and at most
 * `YEAR_END_OPEN_MAX`: this one once its last quarter started, and every earlier one until the owner hands it over.
 * They go back to the fiscal year before the one the business came into Whombat in (`addedOn`, the box's day), so a
 * business added in October still gets last year's, and never before the books' first fiscal year. A year the owner
 * saved answers for (`saved`) stays too, however old, as long as it isn't handed over: what they started never
 * disappears. Handed-over years stay readable in Reports by their period.
 */
export function yearEndYearsOpen(
  today: string,
  admin: { fiscalYearStartMonth: number; startDate: string; addedOn: string; endedOn?: string | null },
  handedOver: ReadonlySet<number> = new Set(),
  saved: Iterable<number> = [],
): number[] {
  const m = admin.fiscalYearStartMonth;
  const first = Math.max(fiscalYearOf(admin.startDate, m), fiscalYearOf(admin.addedOn, m) - 1);
  const last = admin.endedOn
    ? Math.min(fiscalYearOf(today, m), fiscalYearOf(admin.endedOn, m))
    : fiscalYearOf(today, m);
  const years = new Set<number>();
  for (let y = last; y >= first && years.size < YEAR_END_OPEN_MAX; y--) {
    if (today >= yearEndOpensOn(y, admin) && !handedOver.has(y)) years.add(y);
  }
  for (const y of saved) if (!handedOver.has(y) && yearEndOpenFor(y, today, admin)) years.add(y);
  return [...years].sort((a, b) => b - a).slice(0, YEAR_END_OPEN_MAX);
}

/**
 * The day a business's checklist for a fiscal year opens: the first day of the year's last three months, or earlier
 * when the business stopped before then, the day after its last day (its final year is over by then).
 */
export function yearEndOpensOn(
  fiscalYear: number,
  admin: { fiscalYearStartMonth: number; endedOn?: string | null },
): string {
  const { opensOn } = yearEndWindow(fiscalYear, admin.fiscalYearStartMonth);
  const asksOn = yearEndAsksOn(fiscalYear, admin);
  return asksOn < opensOn ? asksOn : opensOn;
}

/**
 * The day To do starts asking for a fiscal year's checklist, on the box's calendar: the day after the year ends, or the
 * day after a stopped business's last day when it stopped inside that year. Until then the year's facts are still
 * happening, so only Reports shows the checklist (from `opensOn`), for an owner who wants to start early.
 */
export function yearEndAsksOn(
  fiscalYear: number,
  admin: { fiscalYearStartMonth: number; endedOn?: string | null },
): string {
  const { to } = yearEndWindow(fiscalYear, admin.fiscalYearStartMonth);
  const last = admin.endedOn && admin.endedOn < to ? admin.endedOn : to;
  return addDays(last, 1);
}

/**
 * The fiscal years To do asks the checklist for on `today`, newest first: the open ones `yearEndYearsOpen` keeps whose
 * year is over (`yearEndAsksOn`). A year the owner started early stays in Reports only until then.
 */
export function yearEndYearsAsked(
  today: string,
  admin: { fiscalYearStartMonth: number; startDate: string; addedOn: string; endedOn?: string | null },
  handedOver: ReadonlySet<number> = new Set(),
  saved: Iterable<number> = [],
): number[] {
  return yearEndYearsOpen(today, admin, handedOver, saved).filter((y) => today >= yearEndAsksOn(y, admin));
}

/**
 * Whether a stored checklist holds any of the owner's answers (another form's too). Only such a checklist, or one handed
 * over, counts as saved: it stays open however old, and Settings keeps its year and currency. A save that leaves no
 * answers (nothing typed, or all cleared) pins nothing.
 */
export function yearEndHasAnswers(answers: Readonly<Record<string, unknown>> | null | undefined): boolean {
  return Object.keys(answers ?? {}).length > 0;
}

/**
 * Whether the 31 December inside a fiscal year has ended on the box's `today`: until then no figure for that day exists,
 * neither from the books nor from the owner.
 */
export function yearEndDecember31Ended(fiscalYear: number, today: string): boolean {
  return today > `${String(fiscalYear).padStart(4, '0')}-12-31`;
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
  if (range.from > range.to) return false;
  const w = yearEndWindow(fiscalYear, fiscalYearStartMonth);
  return range.to >= w.opensOn && range.from <= w.to;
}

/** Whether a fiscal year comes before the books' first fiscal year, so it has no checklist at all. */
export function yearEndBeforeBooks(
  fiscalYear: number,
  admin: { fiscalYearStartMonth: number; startDate: string },
): boolean {
  return fiscalYear < fiscalYearOf(admin.startDate, admin.fiscalYearStartMonth);
}

/** Whether a fiscal year starts after a stopped business's `endedOn` day, so it has no checklist. */
export function yearEndAfterBusiness(
  fiscalYear: number,
  admin: { fiscalYearStartMonth: number; endedOn?: string | null },
): boolean {
  return Boolean(admin.endedOn && fiscalYear > fiscalYearOf(admin.endedOn, admin.fiscalYearStartMonth));
}

/** Whether a fiscal year's checklist can be shown and filled in on `today`. */
export function yearEndOpenFor(
  fiscalYear: number,
  today: string,
  admin: { fiscalYearStartMonth: number; startDate: string; endedOn?: string | null },
): boolean {
  return (
    !yearEndBeforeBooks(fiscalYear, admin) &&
    !yearEndAfterBusiness(fiscalYear, admin) &&
    today >= yearEndOpensOn(fiscalYear, admin)
  );
}

/**
 * The notes a BV's current account gives the accountant (in euros only, as the limits are in euros): owing the BV more
 * than that year's standard limit on 31 December, once that day has ended on the box, and the account above the
 * interest threshold either way after any entry of the year so far. The figures are the books'; when the chart has no
 * current-account account, the owner's own 31 December figure gives the same notes once that day has ended. One
 * business's figure only prompts the question: the limit counts every debt to all the owner's and their partner's BVs
 * together, so the accountant decides. The limit starts with 2023.
 */
export function yearEndNotes(input: {
  formKind: FormKind | null;
  currency: string;
  fiscalYear: number;
  today: string;
  currentAccount: YearEndCurrentAccount | null;
  answers: YearEndAnswers;
}): YearEndNote[] {
  if (input.formKind !== 'bv' || input.currency.toUpperCase() !== 'EUR') return [];
  const ca = input.currentAccount;
  const ended = yearEndDecember31Ended(input.fiscalYear, input.today);
  // The owner's own 31 December figure counts where the books have none for that day: the chart has no account for it,
  // or the books start after it (the most owed each way still comes from the days they cover).
  const typed = ca && ca.balance !== null ? null : yearEndTypedBalance(input.answers);
  const own = typed !== null && ended ? typed : null;
  const figures = ca
    ? {
        balance: ca.final ? (ca.balance ?? own) : null,
        peak: Math.max(ca.largestOwedByYou, ca.largestOwedToYou, Math.abs(own ?? 0)),
      }
    : own !== null
      ? { balance: own, peak: Math.abs(own) }
      : null;
  if (!figures) return [];
  const notes: YearEndNote[] = [];
  // The limit is measured from 31 December 2023 on, the table's first year: earlier years have none.
  const since = Math.min(...Object.keys(CURRENT_ACCOUNT_LIMIT_CENTS).map(Number));
  const limit = currentAccountLimitForYear(input.fiscalYear);
  if (input.fiscalYear >= since && figures.balance !== null && figures.balance > limit)
    notes.push({ code: 'current_account_limit', limit });
  if (figures.peak > CURRENT_ACCOUNT_INTEREST_NOTE_CENTS)
    notes.push({ code: 'current_account_interest', threshold: CURRENT_ACCOUNT_INTEREST_NOTE_CENTS });
  return notes;
}

/**
 * A current account's figures for a fiscal year from its posted balance before the year and the net change of each
 * posted entry in the order they were posted (date, then entry number; debit positive): the balance at the end of
 * `balanceOn` and the most owed each way after any entry. Entry by entry, so a draw and its repayment on one day still
 * show the balance between them.
 */
export function yearEndBalances(
  opening: number,
  steps: readonly { day: string; net: number }[],
  balanceOn: string,
): { balance: number; largestOwedByYou: number; largestOwedToYou: number } {
  let running = opening;
  let balance = opening;
  let byYou = Math.max(0, opening);
  let toYou = Math.max(0, -opening);
  for (const step of steps) {
    running += step.net;
    if (step.day <= balanceOn) balance = running;
    byYou = Math.max(byYou, running);
    toYou = Math.max(toYou, -running);
  }
  return { balance, largestOwedByYou: byYou, largestOwedToYou: toYou };
}

/**
 * The days a fiscal year's current-account figures cover on `today`: entries up to `upTo` count (the year's last day
 * once it has passed, else today), and the balance is at `balanceOn` (31 December once it has ended, else today). The
 * books know that balance only from their first day (`startDate`): before it, `balanceKnown` is false and no figure
 * stands for it, not even zero.
 */
export function yearEndMeasure(
  fiscalYear: number,
  fiscalYearStartMonth: number,
  today: string,
  startDate: string,
): {
  from: string;
  upTo: string;
  balanceOn: string;
  december31: string;
  final: boolean;
  balanceKnown: boolean;
} {
  const w = yearEndWindow(fiscalYear, fiscalYearStartMonth);
  const final = today > w.december31;
  const balanceOn = final ? w.december31 : today;
  return {
    from: w.from,
    upTo: today < w.to ? today : w.to,
    balanceOn,
    december31: w.december31,
    final,
    balanceKnown: balanceOn >= startDate,
  };
}
