/**
 * Whether a bank account's statements cover every day of a VAT period, as the Bank tab orders them (`bank/order.ts`):
 * statements that overlap or sit inside another (an extract within a month's statement, two exports of one day) cover
 * their days together and never leave a gap; which one ends last or starts first is told by the bank's times, then by
 * the balances, never by the order they were imported in. Two statements of one day whose times show one ending before
 * the other starts (a morning's and an afternoon's export) follow each other rather than overlap, so the second must
 * open at the first's closing balance, as the Bank tab checks. A bank sends a statement only for days with movements,
 * so days between two statements are quiet when the second opens at the first's closing balance; a missing statement
 * shows as the balances not meeting. Before the first statement the days are unknown unless it opens at zero (the
 * account opened then). After the last one they stay unknown until a later statement shows what happened, unless the
 * account was left at zero before the period began; a balance counts as zero only when the statements of that day
 * agree on it. For those days, and for an account without any statement, the owner can import one or confirm the
 * account had no movement (`confirmable`), which is kept with the filing. The bank link's days count as a statement's
 * do (`linkSpans`).
 */
import type { FinanceDate, PeriodKey } from '@whombat/core';
import { addDays, periodRange } from '@whombat/core/finance';
import { type Bounds, endsBefore, firstOf, lastOf } from '../bank/order';
import type { AdministrationRow } from '../views';
import { compare } from './cadence';

export type StatementGap =
  | { kind: 'no_statements'; confirmable: true }
  | { kind: 'before'; firstDay: FinanceDate; confirmable: boolean }
  | { kind: 'between'; after: FinanceDate; before: FinanceDate; confirmable: false }
  | { kind: 'after'; lastDay: FinanceDate; confirmable: true };

/**
 * The days of a VAT period the business kept books on, which a return needs bank statements and explained payments for:
 * from the books' first day of a business that started within the period, up to the stop day of one that stopped
 * within it. Before and after those days it had no books, so a statement from then says nothing the return needs. The
 * checklist, the filing panel and *Mark as filed* all read these days.
 */
export function statementDays(
  admin: Pick<AdministrationRow, 'startDate' | 'endedOn'>,
  period: PeriodKey,
): { from: FinanceDate; to: FinanceDate } {
  const { from, to } = periodRange(period);
  const ended = admin.endedOn;
  return {
    from: admin.startDate > from ? admin.startDate : from,
    to: ended && ended >= from && ended < to ? ended : to,
  };
}

/** Statements that share a day or follow on the next one, as one stretch of covered days. */
interface Run<T> {
  fromDate: FinanceDate;
  toDate: FinanceDate;
  items: T[];
}

function runsOf<T extends Bounds>(statements: readonly T[]): Run<T>[] {
  // By day, then by the bank's time of day; a statement without a time comes first, as it may start that morning.
  const sorted = [...statements].sort(
    (a, b) => compare(a.fromDate, b.fromDate) || compare(a.fromAt ?? -1, b.fromAt ?? -1),
  );
  const runs: Run<T>[] = [];
  for (const s of sorted) {
    const last = runs[runs.length - 1];
    // Sharing a day joins the run, unless the bank's times show the run's statements of that day ending before this
    // one starts: then it follows the run and is joined by balance, as one starting the next day is.
    const follows =
      last !== undefined &&
      s.fromDate === last.toDate &&
      last.items.filter((i) => i.toDate === last.toDate).every((i) => endsBefore(i, s));
    if (last && s.fromDate <= last.toDate && !follows) {
      last.items.push(s);
      if (s.toDate > last.toDate) last.toDate = s.toDate;
    } else runs.push({ fromDate: s.fromDate, toDate: s.toDate, items: [s] });
  }
  return runs;
}

/** A statement that stops partway through its last day says `whole: false` (`facts.ts`); without it, it runs to its end. */
const partial = (s: Bounds) => (s as Bounds & { whole?: boolean }).whole === false;

/** The last day a run covers to its end: its last day, or the day before when every statement of that day stops early. */
function wholeThrough<T extends Bounds>(run: Run<T>): FinanceDate {
  const ending = run.items.filter((i) => i.toDate === run.toDate);
  return ending.every(partial) ? addDays(run.toDate, -1) : run.toDate;
}

/** Whether `next` opens where `run` closed: the statement ending it last, or any of them when that can't be told. */
function joins<T extends Bounds>(run: Run<T>, next: Run<T>): boolean {
  const ends = lastOf(run.items.filter((i) => i.toDate === run.toDate));
  const starts = firstOf(next.items.filter((i) => i.fromDate === next.fromDate));
  const closings = ends.known
    ? [ends.item?.closing]
    : run.items.filter((i) => i.toDate === run.toDate).map((i) => i.closing);
  const openings = starts.known
    ? [starts.item?.opening]
    : next.items.filter((i) => i.fromDate === next.fromDate).map((i) => i.opening);
  return closings.some((c) => c !== null && c !== undefined && openings.includes(c));
}

/** The days of `from`–`to` one bank account's statements leave unknown (see the header). */
export function statementGaps<T extends Bounds>(
  statements: readonly T[],
  from: FinanceDate,
  to: FinanceDate,
): StatementGap[] {
  if (statements.length === 0) return [{ kind: 'no_statements', confirmable: true }];
  const runs = runsOf(statements);
  const gaps: StatementGap[] = [];
  const firstRun = runs[0] as Run<T>;
  const first = firstOf(firstRun.items.filter((i) => i.fromDate === firstRun.fromDate));
  if (firstRun.fromDate > from && !(first.known && first.item?.opening === 0))
    gaps.push({ kind: 'before', firstDay: firstRun.fromDate, confirmable: firstRun.fromDate > to });
  for (let i = 1; i < runs.length; i++) {
    const prev = runs[i - 1] as Run<T>;
    const next = runs[i] as Run<T>;
    // Only a join that touches the period's days counts for it: two statements of one day follow each other within
    // that day, so their join counts when the day is one of the period's, its first and last included.
    const outside =
      prev.toDate === next.fromDate
        ? prev.toDate < from || prev.toDate > to
        : prev.toDate >= to || next.fromDate <= from;
    if (outside) continue;
    if (joins(prev, next)) continue;
    gaps.push({ kind: 'between', after: prev.toDate, before: next.fromDate, confirmable: false });
  }
  const lastRun = runs[runs.length - 1] as Run<T>;
  const last = lastOf(lastRun.items.filter((i) => i.toDate === lastRun.toDate));
  // An account left at zero before the period began is taken as closed: nothing is missing from it.
  const closedBefore = last.known && last.item?.closing === 0 && lastRun.toDate < from;
  const through = wholeThrough(lastRun);
  if (through < to && !closedBefore) gaps.push({ kind: 'after', lastDay: through, confirmable: true });
  return gaps;
}

/**
 * The last day in `[startDate, horizon]` that one bank account's statements cover continuously from `startDate`
 * without an unexplained gap, using the same ordering and balance-join rules as `statementGaps`. Returns `null` when
 * coverage does not even reach `startDate`.
 */
export function coveredThroughFromStart<T extends Bounds>(
  statements: readonly T[],
  startDate: FinanceDate,
  horizon: FinanceDate,
): {
  through: FinanceDate | null;
  blocker: 'no_statements' | 'before' | 'between' | 'after' | null;
  gapDay: FinanceDate | null;
} {
  if (statements.length === 0) return { through: null, blocker: 'no_statements', gapDay: null };
  const runs = runsOf(statements);
  const firstRun = runs[0] as Run<T>;
  const first = firstOf(firstRun.items.filter((i) => i.fromDate === firstRun.fromDate));
  if (firstRun.fromDate > startDate && !(first.known && first.item?.opening === 0)) {
    return { through: null, blocker: 'before', gapDay: firstRun.fromDate };
  }
  for (let i = 1; i < runs.length; i++) {
    const prev = runs[i - 1] as Run<T>;
    const next = runs[i] as Run<T>;
    const sameDay = prev.toDate === next.fromDate;
    if (sameDay) {
      if (prev.toDate < startDate) continue;
      if (prev.toDate > horizon) break;
    } else {
      if (next.fromDate <= startDate) continue;
      if (prev.toDate >= horizon) break;
    }
    if (joins(prev, next)) continue;
    const through = sameDay ? addDays(prev.toDate, -1) : prev.toDate;
    return {
      through: through >= startDate ? through : null,
      blocker: 'between',
      gapDay: prev.toDate,
    };
  }
  const lastRun = runs[runs.length - 1] as Run<T>;
  const last = lastOf(lastRun.items.filter((i) => i.toDate === lastRun.toDate));
  const closedBefore = last.known && last.item?.closing === 0 && lastRun.toDate < startDate;
  const through = wholeThrough(lastRun);
  if (closedBefore || through >= horizon) {
    return { through: horizon, blocker: null, gapDay: null };
  }
  if (through < startDate) {
    return { through: null, blocker: 'after', gapDay: through };
  }
  return { through, blocker: 'after', gapDay: through };
}

/**
 * The last day the statements cover, at most `cap` (a period's last day: an account whose statements start only after
 * the period is confirmed quiet up to that day), or null without any.
 */
export function lastCoveredDay(
  statements: readonly (Pick<Bounds, 'toDate'> & { whole?: boolean })[],
  cap?: FinanceDate,
): FinanceDate | null {
  const last = statements.reduce<FinanceDate | null>((d, s) => {
    const day = s.whole === false ? addDays(s.toDate, -1) : s.toDate;
    return d === null || day > d ? day : d;
  }, null);
  return last !== null && cap !== undefined && last > cap ? cap : last;
}

/** What the bank link proved for one account (`finance_bank_link_accounts`). */
export interface LinkProof {
  /** Its last settled day: every line up to it is in the books. */
  through: FinanceDate | null;
  /** The day it started from without a statement before it, at the balance the bank proved at its end. */
  startDay: FinanceDate | null;
  startClosing: number | null;
}

const quietSpan = (fromDate: FinanceDate, toDate: FinanceDate, balance: number | null): Bounds => ({
  fromDate,
  toDate,
  fromAt: null,
  toAt: null,
  opening: balance,
  closing: balance,
});

/**
 * The days the bank link proved for an account, as statements of days without movement. The link stores a statement
 * only for a day with lines; the bank's balance proves the days between and after them up to its last settled day, as
 * an imported statement holds its days without lines. They run from the day after the day it started from when no
 * statement ends by then (at the balance proved there), and from the last statement up to that settled day (at that
 * statement's closing).
 */
export function linkSpans(statements: readonly Bounds[], proof: LinkProof): Bounds[] {
  const { through, startDay } = proof;
  if (through === null) return [];
  const spans: Bounds[] = [];
  if (startDay !== null && startDay < through && !statements.some((s) => s.toDate <= startDay)) {
    const next = statements
      .filter((s) => s.fromDate > startDay)
      .reduce<FinanceDate | null>((d, s) => (d === null || s.fromDate < d ? s.fromDate : d), null);
    spans.push(
      quietSpan(addDays(startDay, 1), next !== null && next < through ? next : through, proof.startClosing),
    );
  }
  const last = lastOf([...statements, ...spans].filter((s) => s.toDate <= through));
  if (last.item && last.known && last.item.toDate < through)
    spans.push(quietSpan(last.item.toDate, through, last.item.closing));
  return spans;
}

/**
 * The days of `from`–`to` an account's statements still being imported hold (`facts.ts`, `unfinished`): from the first
 * such day to the last, or null when none holds any. Its lines may not all be in, so those days are unknown and the
 * account can't be confirmed as quiet.
 */
export function unfinishedIn(
  unfinished: readonly { fromDate: string; toDate: string }[],
  from: FinanceDate,
  to: FinanceDate,
): { fromDate: FinanceDate; toDate: FinanceDate } | null {
  const inside = unfinished.filter((s) => s.fromDate <= to && s.toDate >= from);
  if (inside.length === 0) return null;
  const first = inside.reduce((d, s) => (s.fromDate < d ? s.fromDate : d), inside[0]?.fromDate as string);
  const last = inside.reduce((d, s) => (s.toDate > d ? s.toDate : d), inside[0]?.toDate as string);
  return { fromDate: first < from ? from : first, toDate: last > to ? to : last };
}
