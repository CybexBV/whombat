/**
 * Pure Dutch tax, KVK and accountant-handover deadline rules and overdue sales invoice checks (items 11 & 13).
 *
 * Official Dutch rules verified on 2026-12-03:
 * - VAT (btw-aangifte), belastingdienst.nl (2026-12-03):
 *   - Monthly (`month`) and quarterly (`quarter`): return and payment due by the last day of the month following
 *     the return period (`vatDueDate`).
 *   - Yearly (`year`): return and payment due before 1 April of the next year, i.e. 31 March (`vatDueDate`).
 *   - Weekend rule (art. 19 lid 5 AWR, belastingdienst.nl 2026-12-03): the payment deadline does NOT move forward
 *     when it falls on a Saturday or Sunday; the payment must arrive by the due date, so pay before the weekend.
 *   - A date from the tax office's notice entered by the owner always wins over the standard computed date.
 * - Income tax (inkomstenbelasting, IB), belastingdienst.nl (2026-12-03):
 *   - Applies to an eenmanszaak (sole proprietorship). Standard filing before 1 May of the next year; 4-month
 *     extension to 1 September if requested before 1 May; longer under an accountant's Becon scheme.
 *   - Whombat does not compute IB dates; the owner or accountant enters the date from the notice.
 * - Corporate tax (vennootschapsbelasting, VPB), belastingdienst.nl (2026-12-03):
 *   - Applies to a B.V. Standard filing within 5 months after the end of the fiscal year (before 1 June for a
 *     calendar year); 5-month extension to 1 November if requested before 1 June; longer under an accountant's
 *     Becon scheme.
 *   - Whombat does not compute VPB dates; the owner or accountant enters the date from the notice.
 * - KVK annual accounts filing (jaarrekening deponeren), kvk.nl & BW art. 2:210(5) / art. 2:394(1-3) (2026-12-03):
 *   - Applies to a B.V. Filing is due within 8 days of adoption, counted from the day adoption actually happens.
 *   - Under art. 2:210(5) BW (all shareholders are directors, every other person entitled to attend agreed, and
 *     the articles do not exclude it), signing is adoption: 8 days after signing, with signing due when accounts
 *     are due (5 months, at most 10 with the 5-month extension: signed by 31 October and filed by 8 November for
 *     a calendar year at the latest).
 *   - Otherwise, accounts not adopted within 2 months after they were due to be prepared are filed as prepared
 *     straight away (31 July for a calendar year without the extension), and 12 months after the year is the outer
 *     limit.
 *   - Whombat does not compute KVK dates; the owner or accountant enters the date.
 *
 * Pure: zero I/O, shared by server, web and fixtures. Whombat never files anything (shadow only).
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import {
  type DossierKind,
  type FinanceAdministration,
  type FinanceDate,
  type OfficialFiler,
  type PeriodKey,
  VatFiling,
  type VatPeriod,
} from '../domain/finance.js';
import {
  DEADLINE_KINDS,
  type DeadlineApplicability,
  type DeadlineDateSource,
  type DeadlineKind,
  FINANCE_DEADLINES_MAX,
  type FinanceDeadlineItem,
  type FinanceDeadlineReminder,
  type FinanceDeadlineSummary,
  type FinanceObligation,
  VAT_RETURN_PERIODS_MAX,
} from '../domain/finance-deadlines.js';
import { previousVatPeriod } from './answers.js';
import { vatDueDate } from './overview.js';
import {
  addDays,
  addMonths,
  fiscalYearOf,
  fiscalYearRange,
  isCalendarDate,
  periodKind,
  periodRange,
  vatPeriodOf,
} from './periods.js';
import { hidesVatDueDate, isNoVatReturns } from './vat-nl.js';
import { standardVatSpans } from './vat-scheme.js';

/** Date on which the Dutch tax and KVK rules in this module were verified against belastingdienst.nl and kvk.nl. */
export const DUTCH_DEADLINE_RULES_VERIFIED_ON: FinanceDate = '2026-12-03';

/** Days after an untouched computed standard VAT due date during which it still raises a reminder. */
export const STANDARD_VAT_OVERDUE_WINDOW_DAYS = 14;

/** Inclusive year range accepted for deadline periods and due dates (matches `parseMonthText`). */
export const DEADLINE_YEAR_MIN = 1900;
export const DEADLINE_YEAR_MAX = 2999;

/** Whether a 4-digit year sits inside the accepted deadline year range (`1900`–`2999`). */
export function isAllowedDeadlineYear(year: number): boolean {
  return Number.isInteger(year) && year >= DEADLINE_YEAR_MIN && year <= DEADLINE_YEAR_MAX;
}

/** One dated change of a business's VAT filing cadence (from `finance_admin_changes`). */
export interface VatPeriodChange {
  version: number;
  effectiveFrom: FinanceDate | null;
  from: VatPeriod;
  to: VatPeriod;
  /**
   * Saved with the first answer to how the business files VAT: the cadence it replaced was only the default, so this
   * one holds from the books' first day, whatever day it was saved on.
   */
  firstAnswer?: boolean;
}

/** One dated change of how a business files VAT (`vatFiling`, from `finance_admin_changes`). */
export interface VatFilingChange {
  version: number;
  effectiveFrom: FinanceDate | null;
  from: VatFiling | null;
  to: VatFiling | null;
  /**
   * A change from “not set”: the first answer, which holds from the books' first day, whatever day it was saved on. A
   * first KOR or exemption answer saved after a purchase was posted isn't one: it holds from the day it counts from.
   */
  firstAnswer?: boolean;
}

/**
 * A business's dated VAT history from `finance_admin_changes`, read beside its settings so every period is judged by
 * what was in force for it. Absent (an older caller): today's cadence and filing for every period.
 */
export interface VatHistoryFacts {
  vatPeriodChanges?: readonly VatPeriodChange[] | undefined;
  vatFilingChanges?: readonly VatFilingChange[] | undefined;
}

/** Administration fields needed to evaluate what obligations apply and standard VAT due dates. */
export type DeadlineAdminFacts = Pick<
  FinanceAdministration,
  | 'id'
  | 'baseCurrency'
  | 'formKind'
  | 'vatFiling'
  | 'vatPeriod'
  | 'fiscalYearStartMonth'
  | 'startDate'
  | 'endedOn'
  | 'officialFiler'
  | 'vatSchemes'
> &
  VatHistoryFacts;

/** Stored deadline row input (matches `finance_deadlines` table rows). */
export interface StoredDeadlineFacts {
  id: string;
  kind: DeadlineKind;
  period: PeriodKey;
  dueDate: FinanceDate | null;
  note: string | null;
  doneAt: string | null;
}

/** Stored per-obligation filer override (`finance_deadline_filers`). */
export interface StoredDeadlineFilerFacts {
  kind: DeadlineKind;
  filer: OfficialFiler;
}

// ---------------------------------------------------------------------------------------------------------------
// Dated VAT history: the cadence and the filing in force for a period
// ---------------------------------------------------------------------------------------------------------------

const isVatPeriod = (value: unknown): value is VatPeriod =>
  value === 'month' || value === 'quarter' || value === 'year';

const isVatFiling = (value: unknown): value is VatFiling | null =>
  value === null || VatFiling.safeParse(value).success;

type ChangeRecord = {
  version: number;
  effectiveFrom: string | null;
  changed: Record<string, unknown>;
  /** Whether a purchase was already posted when the record was saved (the box knows; absent reads as no). */
  purchasePostedBefore?: boolean;
};

/** Whether a record answers how the business files VAT for the first time (its `vatFiling` was not set). */
const answersVatFilingFirst = (c: ChangeRecord): boolean => {
  const diff = c.changed.vatFiling as { from?: unknown } | undefined;
  return diff !== undefined && (diff.from ?? null) === null;
};

/**
 * Extracts dated `vatPeriod` changes from `finance_admin_changes` records. A cadence saved with the first answer to
 * how the business files VAT (the strip's answer) replaced only the default and holds from the books' first day.
 */
export function vatPeriodChangesFrom(changes: readonly ChangeRecord[]): VatPeriodChange[] {
  const out: VatPeriodChange[] = [];
  for (const c of changes) {
    const diff = c.changed.vatPeriod as { from?: unknown; to?: unknown } | undefined;
    if (!diff || !isVatPeriod(diff.from) || !isVatPeriod(diff.to)) continue;
    out.push({
      version: c.version,
      effectiveFrom: isCalendarDate(c.effectiveFrom) ? c.effectiveFrom : null,
      from: diff.from,
      to: diff.to,
      ...(answersVatFilingFirst(c) ? { firstAnswer: true } : {}),
    });
  }
  return out;
}

/**
 * Extracts dated `vatFiling` changes from `finance_admin_changes` records. A change from “not set” is the first answer
 * and holds from the books' first day: the strip saves it with the day it was pressed, not the day it became so. A
 * first KOR or exemption answer saved after a purchase was posted holds from the day it counts from, as the dated VAT
 * schemes read it: that purchase was booked with its VAT, so the days before it had returns.
 */
export function vatFilingChangesFrom(changes: readonly ChangeRecord[]): VatFilingChange[] {
  const out: VatFilingChange[] = [];
  for (const c of changes) {
    const diff = c.changed.vatFiling as { from?: unknown; to?: unknown } | undefined;
    if (!diff) continue;
    const from = diff.from ?? null;
    const to = diff.to ?? null;
    if (!isVatFiling(from) || !isVatFiling(to)) continue;
    out.push({
      version: c.version,
      effectiveFrom: isCalendarDate(c.effectiveFrom) ? c.effectiveFrom : null,
      from,
      to,
      ...(from === null && !(isNoVatReturns(to) && c.purchasePostedBefore) ? { firstAnswer: true } : {}),
    });
  }
  return out;
}

/** Both dated VAT histories of a business from its `finance_admin_changes` records. */
export function vatHistoryFrom(changes: readonly ChangeRecord[]): Required<VatHistoryFacts> {
  return { vatPeriodChanges: vatPeriodChangesFrom(changes), vatFilingChanges: vatFilingChangesFrom(changes) };
}

type DatedChange<T> = {
  version: number;
  effectiveFrom: FinanceDate | null;
  from: T;
  to: T;
  firstAnswer?: boolean;
};

/**
 * A dated setting's value on `day`: the `from` of its first dated change before it, then the `to` of each dated
 * change (in the order they were saved) that counts from that day or earlier; a first answer counts from every day.
 * Without a dated change, `current`.
 */
function datedValueOn<T>(current: T, changes: readonly DatedChange<T>[], day: FinanceDate): T {
  const saved = changes
    .filter((c) => c.firstAnswer || c.effectiveFrom !== null)
    .sort((a, b) => a.version - b.version);
  const first = saved[0];
  if (!first) return current;
  let value = first.from;
  for (const c of saved) {
    if (c.firstAnswer || (c.effectiveFrom !== null && c.effectiveFrom <= day)) value = c.to;
  }
  return value;
}

const CADENCE_RANK: Record<VatPeriod, number> = { month: 0, quarter: 1, year: 2 };

/** What reads need to know which VAT cadence is in force on a day: today's, the dated changes and the books' first day. */
export type VatCadenceFacts = Pick<FinanceAdministration, 'vatPeriod' | 'startDate' | 'endedOn'> &
  Pick<VatHistoryFacts, 'vatPeriodChanges'>;

/**
 * The day a cadence change that counts from `effectiveFrom` starts, given the cadence in force that day:
 * - counting from the books' first day or earlier, the books' first day;
 * - on the first day of a period of the new cadence, that day: the date on the tax office's letter;
 * - otherwise the next day that begins a period of both the cadence in force and the new one. The form saves a change
 *   on the day it is entered, often in the middle of a period; starting it there would move the whole period into the
 *   new cadence, losing the return really due and making one up. Yearly to quarterly saved on 4 December starts on
 *   1 January.
 */
export function vatCadenceChangeStart(
  change: { effectiveFrom: FinanceDate; to: VatPeriod },
  inForce: VatPeriod,
  startDate: FinanceDate,
): FinanceDate {
  const day = change.effectiveFrom;
  if (day <= startDate) return startDate;
  if (periodRange(vatPeriodOf(day, change.to)).from === day) return day;
  const coarser = CADENCE_RANK[inForce] >= CADENCE_RANK[change.to] ? inForce : change.to;
  return periodRange(nextVatPeriod(vatPeriodOf(day, coarser))).from;
}

/** A cadence change as reads use it: its cadence from the day it starts, or on every day (`start` null). */
type StartedCadence = { to: VatPeriod; start: FinanceDate | null };

const cadenceOn = (base: VatPeriod, started: readonly StartedCadence[], day: FinanceDate): VatPeriod => {
  let value = base;
  for (const c of started) if (c.start === null || c.start <= day) value = c.to;
  return value;
};

/**
 * A business's dated cadence changes with the day each starts, in the order they were saved, and the cadence before
 * them; null without one. A first answer, and a change counting from the books' first day or earlier, holds on every
 * day. Any other change is measured from the cadence in force on the day it counts from, read from the changes started
 * by then: a save replaces the changes that hadn't started, and is never measured from them.
 */
function cadenceTimeline(admin: VatCadenceFacts): { base: VatPeriod; started: StartedCadence[] } | null {
  const saved = (admin.vatPeriodChanges ?? [])
    .filter((c) => c.firstAnswer || c.effectiveFrom !== null)
    .sort((a, b) => a.version - b.version);
  const first = saved[0];
  if (!first) return null;
  let started: StartedCadence[] = [];
  for (const c of saved) {
    const day = c.effectiveFrom;
    if (c.firstAnswer || day === null || day <= admin.startDate) {
      started.push({ to: c.to, start: null });
      continue;
    }
    started = started.filter((s) => s.start === null || s.start <= day);
    const inForce = cadenceOn(first.from, started, day);
    started.push({
      to: c.to,
      start: vatCadenceChangeStart({ effectiveFrom: day, to: c.to }, inForce, admin.startDate),
    });
  }
  return { base: first.from, started };
}

/**
 * VAT filing cadence in force on `day`, derived from dated `vatPeriod` changes in `finance_admin_changes` (each from
 * the day it starts, `vatCadenceChangeStart`), falling back to today's cadence when no dated cadence change exists.
 */
export function vatCadenceOnDay(admin: VatCadenceFacts, day: FinanceDate): VatPeriod {
  const timeline = cadenceTimeline(admin);
  return timeline ? cadenceOn(timeline.base, timeline.started, day) : admin.vatPeriod;
}

/** VAT filing cadence in force for `period` (evaluated on the period's closing day). */
export function vatCadenceForPeriod(admin: VatCadenceFacts, period: PeriodKey): VatPeriod {
  return vatCadenceOnDay(admin, periodRange(period).to);
}

/** How the business filed VAT on each day of `[from, to]` (dated `vatFiling` changes, else `current`). */
function vatFilingsDuring(
  current: VatFiling | null,
  changes: readonly VatFilingChange[],
  from: FinanceDate,
  to: FinanceDate,
): Set<VatFiling | null> {
  const out = new Set<VatFiling | null>([datedValueOn(current, changes, from)]);
  for (const c of changes) {
    if (!c.firstAnswer && c.effectiveFrom !== null && c.effectiveFrom > from && c.effectiveFrom <= to) {
      out.add(datedValueOn(current, changes, c.effectiveFrom));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Parallel-builder seam: whether a period has a Dutch VAT return
// ---------------------------------------------------------------------------------------------------------------

/**
 * Whether `admin` files its own Dutch VAT return for `period`, decided for that period alone: some day of it from the
 * books' first day on was under a filing with returns (`kor`, `exempt` and fiscal `unity` have none; non-EUR books
 * have none; a period wholly before the books has none), read from the dated `vatFiling` history when the caller has
 * it, else today's `vatFiling`. So the last return before KOR or an exemption keeps its date and reminder, and a first
 * answer of KOR leaves no return for the days before it was given. Filing cadence (`vatPeriod`) is checked by
 * `standardVatDueDate`, not here, so a notice date saved before a cadence change remains visible and reminds.
 *
 * The single seam for the dated VAT schemes too: when the business has dated periods (`vatSchemes`), they decide which
 * days are KOR or exempt, and the filing history only which of their standard days file under fiscal unity. So VAT due
 * dates and reminders follow the periods across Overview, Settings, VAT return, To do and Inbox.
 */
/**
 * Whether a deadline period begins strictly after a stopped business's `endedOn` day, so no filing or reminder
 * applies after the period or fiscal year that holds the end day.
 */
export function deadlinePeriodAfterEnd(
  admin: Pick<FinanceAdministration, 'endedOn' | 'fiscalYearStartMonth'>,
  kind: DeadlineKind,
  period: PeriodKey,
): boolean {
  if (!admin.endedOn) return false;
  const pKind = periodKind(period);
  if (!pKind) return false;
  if (kind === 'ib' || kind === 'vpb' || kind === 'kvk') {
    if (pKind !== 'year') return false;
    return fiscalYearRange(Number(period), admin.fiscalYearStartMonth).from > admin.endedOn;
  }
  return periodRange(period).from > admin.endedOn;
}

export function vatReturnAppliesForPeriod(
  admin: Pick<FinanceAdministration, 'baseCurrency' | 'vatFiling' | 'startDate' | 'endedOn' | 'vatSchemes'> &
    VatHistoryFacts,
  period: PeriodKey,
): boolean {
  if (periodKind(period) === null) return false;
  if (admin.baseCurrency !== 'EUR') return false;
  const range = periodRange(period);
  if (range.to < admin.startDate) return false;
  if (admin.endedOn && range.from > admin.endedOn) return false;
  const from = range.from < admin.startDate ? admin.startDate : range.from;
  const to = admin.endedOn && range.to > admin.endedOn ? admin.endedOn : range.to;
  if (from > to) return false;
  const filings = (a: FinanceDate, b: FinanceDate) =>
    vatFilingsDuring(admin.vatFiling ?? null, admin.vatFilingChanges ?? [], a, b);
  if (admin.vatSchemes && admin.vatSchemes.length > 0)
    return standardVatSpans(admin.vatSchemes, from, to).some((span) =>
      [...filings(span.from, span.to)].some((filing) => filing !== 'unity'),
    );
  for (const filing of filings(from, to)) {
    if (!hidesVatDueDate(filing)) return true;
  }
  return false;
}

/**
 * Standard Dutch VAT due date for `period`, or null when `vatReturnAppliesForPeriod(admin, period)` is false
 * or `period`'s kind isn't the cadence in force on its closing day (dated `vatPeriod` history, else today's).
 * Verified on belastingdienst.nl (2026-12-03): end of the month following a month or quarter, or 31 March after
 * a year; treated as not moving for a weekend.
 */
export function standardVatDueDate(
  admin: Pick<
    FinanceAdministration,
    'baseCurrency' | 'vatFiling' | 'vatPeriod' | 'startDate' | 'endedOn' | 'vatSchemes'
  > &
    VatHistoryFacts,
  period: PeriodKey,
): FinanceDate | null {
  if (!vatReturnAppliesForPeriod(admin, period)) return null;
  if (periodKind(period) !== vatCadenceForPeriod(admin, period)) return null;
  return vatDueDate(period);
}

/**
 * The VAT periods with a standard return whose due date is today or later, or at most
 * `STANDARD_VAT_OVERDUE_WINDOW_DAYS` past: per cadence, walk back from the period holding `today` and keep each period
 * of the cadence in force on its closing day. A switch on 1 January keeps the old cadence's last return (a yearly
 * 2026 after moving to quarters) and makes no return of the new cadence for days before it.
 */
export function standardVatPeriods(
  admin: Pick<
    FinanceAdministration,
    'baseCurrency' | 'vatFiling' | 'vatPeriod' | 'startDate' | 'endedOn' | 'vatSchemes'
  > &
    VatHistoryFacts,
  today: FinanceDate,
): PeriodKey[] {
  const overdueCutoff = addDays(today, -STANDARD_VAT_OVERDUE_WINDOW_DAYS);
  const out: PeriodKey[] = [];
  for (const cadence of ['month', 'quarter', 'year'] as const) {
    let cursor: PeriodKey = vatPeriodOf(today, cadence);
    for (let steps = 0; steps < 6; steps++) {
      if (periodRange(cursor).to < admin.startDate) break;
      if (vatDueDate(cursor) < overdueCutoff) break;
      if (standardVatDueDate(admin, cursor) !== null) out.push(cursor);
      cursor = previousVatPeriod(cursor);
    }
  }
  return out.sort((a, b) => compareText(periodRange(a).to, periodRange(b).to) || compareText(a, b));
}

/**
 * The periods from the one holding `end` back to the books' first day that `keep` takes, newest first, at most `max`:
 * per cadence, walking back period by period.
 */
function periodsBack(
  startDate: FinanceDate,
  end: FinanceDate,
  max: number,
  keep: (period: PeriodKey) => boolean,
): PeriodKey[] {
  const out: PeriodKey[] = [];
  for (const cadence of ['month', 'quarter', 'year'] as const) {
    let cursor: PeriodKey = vatPeriodOf(end, cadence);
    for (let steps = 0; steps < max; steps++) {
      if (periodRange(cursor).to < startDate) break;
      if (keep(cursor)) out.push(cursor);
      if (Number(cursor.slice(0, 4)) <= DEADLINE_YEAR_MIN) break;
      cursor = previousVatPeriod(cursor);
    }
  }
  return out
    .sort((a, b) => compareText(periodRange(b).to, periodRange(a).to) || compareText(a, b))
    .slice(0, max);
}

/**
 * Every VAT return period of a business, newest first: each period from the end of next year back to the books'
 * first day whose kind is the cadence in force for it and that has a return (`standardVatDueDate`), at most `max`.
 * Settings offers the recent ones for a notice date (`noticeVatPeriods`), and the box sends the list with its
 * deadlines, so both read the business's whole dated history.
 */
export function vatReturnPeriods(
  admin: Pick<
    FinanceAdministration,
    'baseCurrency' | 'vatFiling' | 'vatPeriod' | 'startDate' | 'endedOn' | 'vatSchemes'
  > &
    VatHistoryFacts,
  today: FinanceDate,
  max = VAT_RETURN_PERIODS_MAX,
): PeriodKey[] {
  if (admin.endedOn && admin.endedOn < admin.startDate) return [];
  const lastYear = Math.min(
    DEADLINE_YEAR_MAX,
    Math.max(Number(today.slice(0, 4)), Number(admin.startDate.slice(0, 4))) + 1,
  );
  const horizon = `${String(lastYear).padStart(4, '0')}-12-31`;
  const end = admin.endedOn && admin.endedOn < horizon ? admin.endedOn : horizon;
  return periodsBack(admin.startDate, end, max, (p) => standardVatDueDate(admin, p) !== null);
}

/**
 * The periods the VAT report offers, newest first: each period begun by `today`, back to the books' first day, whose
 * kind is the cadence in force for it, whatever the VAT filing, so a business on KOR or exempt can still open its
 * later periods (an occasional return, drafts that split off VAT, a fiscal unity's figures). At most `max`.
 */
export function vatCadencePeriods(
  admin: VatCadenceFacts,
  today: FinanceDate,
  max = VAT_RETURN_PERIODS_MAX,
): PeriodKey[] {
  if (admin.endedOn && admin.endedOn < admin.startDate) return [];
  const end = admin.endedOn && admin.endedOn < today ? admin.endedOn : today;
  return periodsBack(admin.startDate, end, max, (p) => periodKind(p) === vatCadenceForPeriod(admin, p));
}

/**
 * Of a business's VAT return periods (`vatReturnPeriods`), the ones the Settings editor offers when adding a VAT
 * notice date: those of three years before today's on, oldest first.
 */
export function noticeVatPeriods(returnPeriods: readonly PeriodKey[], today: FinanceDate): PeriodKey[] {
  const fromYear = Number(today.slice(0, 4)) - 3;
  return returnPeriods
    .filter((p) => Number(p.slice(0, 4)) >= fromYear)
    .sort((a, b) => compareText(periodRange(a).from, periodRange(b).from) || compareText(a, b));
}

/**
 * Valid VAT return periods that the Settings editor offers when adding a new VAT notice date: every period
 * overlapping the books (up to 3 years back through next year) that has a VAT return and whose kind is the cadence in
 * force for it (`vatReturnPeriods`, `noticeVatPeriods`).
 */
export function allowedVatPeriods(
  admin: Pick<
    FinanceAdministration,
    'baseCurrency' | 'vatFiling' | 'vatPeriod' | 'startDate' | 'endedOn' | 'vatSchemes'
  > &
    VatHistoryFacts,
  today: FinanceDate,
): PeriodKey[] {
  return noticeVatPeriods(vatReturnPeriods(admin, today), today);
}

// ---------------------------------------------------------------------------------------------------------------
// Calendar helpers
// ---------------------------------------------------------------------------------------------------------------

function utcMs(date: FinanceDate): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d);
}

/** Signed whole calendar days from `from` to `to` (positive when `to > from`, negative when `to < from`). */
export function daysBetween(from: FinanceDate, to: FinanceDate): number {
  return Math.round((utcMs(to) - utcMs(from)) / 86_400_000);
}

/** Whether `date` falls on a Saturday or Sunday (UTC calendar day). */
export function isWeekendDate(date: FinanceDate): boolean {
  const dow = new Date(utcMs(date)).getUTCDay();
  return dow === 0 || dow === 6;
}

/** Last weekday (Monday–Friday) on or before `date`: Saturday -> Friday (-1), Sunday -> Friday (-2). */
export function lastWeekdayOnOrBefore(date: FinanceDate): FinanceDate {
  const dow = new Date(utcMs(date)).getUTCDay();
  if (dow === 6) return addDays(date, -1);
  if (dow === 0) return addDays(date, -2);
  return date;
}

/** The VAT period immediately after `period` (same cadence: month, quarter or year). */
export function nextVatPeriod(period: PeriodKey): PeriodKey {
  const kind = periodKind(period);
  if (kind === 'month') return addMonths(period, 1);
  if (kind === 'quarter') {
    const year = Number(period.slice(0, 4));
    const q = Number(period.slice(6));
    return q < 4 ? `${String(year).padStart(4, '0')}-Q${q + 1}` : `${String(year + 1).padStart(4, '0')}-Q1`;
  }
  if (kind === 'year') return String(Number(period) + 1).padStart(4, '0');
  throw new RangeError('not a period');
}

/**
 * Default annual tax/filing year shown when adding an IB, VPB or KVK date on `today`:
 * the previous completed fiscal year if it overlaps the books (`to >= startDate`), else the current fiscal year.
 */
export function defaultAnnualPeriodFor(
  today: FinanceDate,
  fiscalYearStartMonth: number,
  startDate: FinanceDate,
  endedOn?: FinanceDate | null,
): PeriodKey {
  const currentFy = fiscalYearOf(today, fiscalYearStartMonth);
  const prevFy = currentFy - 1;
  const prevRange = fiscalYearRange(prevFy, fiscalYearStartMonth);
  const chosen = prevRange.to >= startDate ? prevFy : currentFy;
  const capped = endedOn ? Math.min(chosen, fiscalYearOf(endedOn, fiscalYearStartMonth)) : chosen;
  return String(capped).padStart(4, '0');
}

/** How many days before `dueDate` a deadline starts raising a reminder in Inbox and To do. */
export function reminderLeadDays(kind: DeadlineKind, period: PeriodKey): number {
  if (kind === 'handover') return 14;
  if (kind === 'vat') return periodKind(period) === 'year' ? 30 : 14;
  return 30;
}

// ---------------------------------------------------------------------------------------------------------------
// Obligations and resolved deadlines
// ---------------------------------------------------------------------------------------------------------------

/** Whether `kind` applies to `admin`, given its legal form, VAT seam (`vatReturnAppliesForPeriod`) and filers. */
export function obligationApplicability(
  admin: DeadlineAdminFacts,
  kind: DeadlineKind,
  customFilers: ReadonlyMap<DeadlineKind, OfficialFiler> = new Map(),
  context?: { today?: FinanceDate; storedDeadlines?: readonly StoredDeadlineFacts[] },
): DeadlineApplicability {
  switch (kind) {
    case 'vat': {
      // Decided from the periods themselves: today's and the one before (in the cadence in force today), every
      // standard return still in its reminder window, and any open stored VAT row whose period has a return. A
      // business set up ahead of its books is judged on their first day, as its first period's return is to come.
      const refDay = context?.today && context.today > admin.startDate ? context.today : admin.startDate;
      const cur = vatPeriodOf(refDay, vatCadenceOnDay(admin, refDay));
      const prev = previousVatPeriod(cur);
      if (vatReturnAppliesForPeriod(admin, cur) || vatReturnAppliesForPeriod(admin, prev)) {
        return 'applies';
      }
      if (context?.today && standardVatPeriods(admin, context.today).length > 0) return 'applies';
      const hasOpenStoredVat =
        context?.storedDeadlines?.some(
          (d) => d.kind === 'vat' && d.doneAt === null && vatReturnAppliesForPeriod(admin, d.period),
        ) ?? false;
      return hasOpenStoredVat ? 'applies' : 'not_applicable';
    }
    case 'handover': {
      if (admin.officialFiler !== 'whombat') return 'applies';
      for (const f of customFilers.values()) if (f !== 'whombat') return 'applies';
      return 'optional';
    }
    case 'ib':
      if (admin.formKind === 'eenmanszaak') return 'applies';
      if (admin.formKind === 'bv') return 'not_applicable';
      return admin.formKind === 'other' ? 'optional' : 'unconfirmed';
    case 'vpb':
    case 'kvk':
      if (admin.formKind === 'bv') return 'applies';
      if (admin.formKind === 'eenmanszaak') return 'not_applicable';
      return admin.formKind === 'other' ? 'optional' : 'unconfirmed';
  }
}

/**
 * Resolves one business's obligations and deadlines as of `today`. Standard VAT periods are the ones in their
 * reminder window by the cadence in force for each (`standardVatPeriods`); `alsoPeriods` adds periods a caller asks
 * about by name (the VAT report's own period), with their standard date or stored row, wherever the window is.
 */
export function resolveBusinessDeadlines(
  admin: DeadlineAdminFacts,
  storedDeadlines: readonly StoredDeadlineFacts[],
  storedFilers: readonly StoredDeadlineFilerFacts[],
  today: FinanceDate,
  options: { alsoVatPeriods?: readonly PeriodKey[] } = {},
): { obligations: FinanceObligation[]; deadlines: FinanceDeadlineItem[] } {
  const customFilerByKind = new Map<DeadlineKind, OfficialFiler>(storedFilers.map((f) => [f.kind, f.filer]));
  const filerOf = (kind: DeadlineKind): OfficialFiler => customFilerByKind.get(kind) ?? admin.officialFiler;

  const obligations: FinanceObligation[] = DEADLINE_KINDS.map((kind) => ({
    kind,
    applicability: obligationApplicability(admin, kind, customFilerByKind, { today, storedDeadlines }),
    filer: filerOf(kind),
    filerCustom: customFilerByKind.has(kind),
  }));
  const applicabilityByKind = new Map(obligations.map((o) => [o.kind, o.applicability]));

  const storedByKey = new Map<string, StoredDeadlineFacts>();
  for (const row of storedDeadlines) storedByKey.set(`${row.kind}:${row.period}`, row);

  const entries = new Map<
    string,
    { kind: DeadlineKind; period: PeriodKey; stored: StoredDeadlineFacts | null }
  >();
  for (const period of standardVatPeriods(admin, today)) {
    const key = `vat:${period}`;
    entries.set(key, { kind: 'vat', period, stored: storedByKey.get(key) ?? null });
  }
  for (const period of options.alsoVatPeriods ?? []) {
    const key = `vat:${period}`;
    if (entries.has(key) || periodKind(period) === null) continue;
    const stored = storedByKey.get(key) ?? null;
    if (stored || standardVatDueDate(admin, period) !== null)
      entries.set(key, { kind: 'vat', period, stored });
  }
  for (const row of storedDeadlines) {
    const key = `${row.kind}:${row.period}`;
    if (!entries.has(key)) entries.set(key, { kind: row.kind, period: row.period, stored: row });
  }

  const deadlines: FinanceDeadlineItem[] = [];
  for (const { kind, period, stored } of entries.values()) {
    // VAT is decided per period (the seam), never by the business-wide obligation: the last return before KOR or an
    // exemption, and done rows from then, keep their dates. Any period starting after a stopped business's `endedOn`
    // is blocked (the period or fiscal year holding `endedOn` stays).
    const blocked =
      deadlinePeriodAfterEnd(admin, kind, period) ||
      (kind === 'vat'
        ? !vatReturnAppliesForPeriod(admin, period)
        : applicabilityByKind.get(kind) === 'not_applicable');
    const std = blocked ? null : kind === 'vat' ? standardVatDueDate(admin, period) : null;
    const noticeDueDate = stored?.dueDate ?? null;
    const dueDate = blocked ? null : (noticeDueDate ?? std);
    const dateSource: DeadlineDateSource = blocked
      ? 'none'
      : noticeDueDate
        ? 'notice'
        : std
          ? 'standard'
          : 'none';
    const weekend = dueDate !== null && isWeekendDate(dueDate);
    const payByDate = dueDate !== null ? lastWeekdayOnOrBefore(dueDate) : null;
    const daysUntil = dueDate !== null ? daysBetween(today, dueDate) : null;
    const doneAt = stored?.doneAt ?? null;
    const overdue = !blocked && doneAt === null && daysUntil !== null && daysUntil < 0;
    const lead = reminderLeadDays(kind, period);
    const reminded =
      !blocked &&
      doneAt === null &&
      dueDate !== null &&
      daysUntil !== null &&
      daysUntil <= lead &&
      (dateSource === 'notice' || daysUntil >= -STANDARD_VAT_OVERDUE_WINDOW_DAYS);

    deadlines.push({
      id: stored?.id ?? null,
      administrationId: admin.id,
      kind,
      period,
      dueDate,
      standardDueDate: std,
      noticeDueDate,
      dateSource,
      filer: filerOf(kind),
      weekend,
      payByDate,
      note: stored?.note ?? null,
      doneAt,
      reminded,
      overdue,
      daysUntil,
    });
  }

  deadlines.sort(compareDeadlineItems);
  return { obligations, deadlines };
}

/**
 * Caps a business's deadline list to `max` rows (`FINANCE_DEADLINES_MAX`) so responses stay within the contract:
 * keeps all open rows first (reminded and earliest due date first if even open rows exceed `max`), then fills the
 * remaining slots with the most recently completed rows (`doneAt` descending).
 */
export function capDeadlineList(
  deadlines: readonly FinanceDeadlineItem[],
  max = FINANCE_DEADLINES_MAX,
): FinanceDeadlineItem[] {
  if (deadlines.length <= max) return [...deadlines];
  const open = deadlines.filter((d) => d.doneAt === null);
  const done = deadlines.filter((d) => d.doneAt !== null);
  let kept: FinanceDeadlineItem[];
  if (open.length >= max) {
    kept = [...open]
      .sort(
        (a, b) =>
          Number(b.reminded) - Number(a.reminded) ||
          Number(b.overdue) - Number(a.overdue) ||
          compareText(a.dueDate ?? '~', b.dueDate ?? '~') ||
          compareDeadlineItems(a, b),
      )
      .slice(0, max);
  } else {
    const recentDone = [...done]
      .sort(
        (a, b) =>
          compareText(b.doneAt ?? '', a.doneAt ?? '') ||
          compareText(b.dueDate ?? '', a.dueDate ?? '') ||
          compareText(b.period, a.period) ||
          compareDeadlineItems(a, b),
      )
      .slice(0, max - open.length);
    kept = [...open, ...recentDone];
  }
  return kept.sort(compareDeadlineItems);
}

function compareDeadlineItems(a: FinanceDeadlineItem, b: FinanceDeadlineItem): number {
  const kindOrder = DEADLINE_KINDS.indexOf(a.kind) - DEADLINE_KINDS.indexOf(b.kind);
  if (kindOrder !== 0) return kindOrder;
  const dateOrder = compareText(a.dueDate ?? '~', b.dueDate ?? '~');
  if (dateOrder !== 0) return dateOrder;
  return compareText(a.period, b.period);
}

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Active reminder items for To do and Inbox from a business's resolved deadlines. */
export function activeDeadlineReminders(
  deadlines: readonly FinanceDeadlineItem[],
): FinanceDeadlineReminder[] {
  return deadlines
    .filter(
      (d): d is FinanceDeadlineItem & { dueDate: FinanceDate; payByDate: FinanceDate; daysUntil: number } =>
        d.reminded &&
        d.dueDate !== null &&
        d.payByDate !== null &&
        d.daysUntil !== null &&
        d.dateSource !== 'none',
    )
    .map((d) => ({
      administrationId: d.administrationId,
      kind: d.kind,
      period: d.period,
      dueDate: d.dueDate,
      dateSource: d.dateSource as 'standard' | 'notice',
      filer: d.filer,
      weekend: d.weekend,
      payByDate: d.payByDate,
      overdue: d.overdue,
      daysUntil: d.daysUntil,
    }))
    .sort(
      (a, b) =>
        compareText(a.dueDate, b.dueDate) ||
        DEADLINE_KINDS.indexOf(a.kind) - DEADLINE_KINDS.indexOf(b.kind) ||
        compareText(a.period, b.period),
    );
}

/**
 * Picks the single next deadline to show on Overview for a business:
 * 1. Any reminded deadline first (overdue oldest first, then earliest due date);
 * 2. Otherwise the earliest future open deadline (`dueDate >= today`);
 * 3. Null when none exists.
 */
export function pickNextDeadline(
  deadlines: readonly FinanceDeadlineItem[],
  today: FinanceDate,
): FinanceDeadlineSummary | null {
  const candidates = deadlines.filter(
    (d): d is FinanceDeadlineItem & { dueDate: FinanceDate; payByDate: FinanceDate; daysUntil: number } =>
      d.doneAt === null &&
      d.dueDate !== null &&
      d.payByDate !== null &&
      d.daysUntil !== null &&
      d.dateSource !== 'none' &&
      (d.reminded || d.dueDate >= today),
  );
  if (candidates.length === 0) return null;
  candidates.sort(
    (a, b) =>
      Number(b.reminded) - Number(a.reminded) ||
      Number(b.overdue) - Number(a.overdue) ||
      compareText(a.dueDate, b.dueDate) ||
      DEADLINE_KINDS.indexOf(a.kind) - DEADLINE_KINDS.indexOf(b.kind) ||
      compareText(a.period, b.period),
  );
  const picked = candidates[0];
  if (!picked) return null;
  return {
    kind: picked.kind,
    period: picked.period,
    dueDate: picked.dueDate,
    dateSource: picked.dateSource as 'standard' | 'notice',
    filer: picked.filer,
    weekend: picked.weekend,
    payByDate: picked.payByDate,
    overdue: picked.overdue,
    daysUntil: picked.daysUntil,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Overdue unpaid sales invoices (item 11) and To do stable keys
// ---------------------------------------------------------------------------------------------------------------

export interface OverdueSalesCandidate {
  side: 'receivable' | 'payable';
  open: number;
  documentKind?: DossierKind | null;
  dueDate?: string | null;
}

/** Whether an open item is an unpaid sales invoice strictly past its payment term on `today`. */
export function isOverdueSalesInvoice(
  item: OverdueSalesCandidate,
  today: FinanceDate,
): item is OverdueSalesCandidate & { dueDate: FinanceDate } {
  if (item.side !== 'receivable') return false;
  if (item.open <= 0) return false;
  if (item.documentKind === 'sales_credit_note' || item.documentKind === 'receipt') return false;
  if (!isCalendarDate(item.dueDate)) return false;
  return item.dueDate < today;
}

/**
 * Stable To do key (<= 80 chars, no `|`) for an overdue unpaid sales invoice: its dossier's id, else a digest of the
 * administration and the whole item reference, so two invoices whose numbers differ only at the end never share one.
 */
export function overdueInvoiceTodoKey(
  administrationId: string,
  itemRef: string,
  dossierId: string | null,
): string {
  if (dossierId) return `o:${dossierId}`;
  const digest = bytesToHex(sha256(utf8ToBytes(`${administrationId}\u0000${itemRef}`))).slice(0, 40);
  return `o:h${digest}`;
}

/** Stable To do key (<= 80 chars, no `|`) for a deadline reminder. */
export function deadlineTodoKey(administrationId: string, kind: DeadlineKind, period: PeriodKey): string {
  return `l:${administrationId}:${kind}:${period}`;
}
