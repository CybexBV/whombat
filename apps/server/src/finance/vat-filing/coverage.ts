/**
 * Whether a bank account's statements cover every day of a VAT period, as the Bank tab orders them (`bank/order.ts`):
 * statements that overlap or sit inside another (an extract within a month's statement, two exports of one day) cover
 * their days together and never leave a gap; which one ends last or starts first is told by the bank's times, then by
 * the balances, never by the order they were imported in. A bank sends a statement only for days with movements, so
 * days between two statements are quiet when the second opens at the first's closing balance; a missing statement shows
 * as the balances not meeting. Before the first statement the days are unknown unless it opens at zero (the account
 * opened then). After the last one they stay unknown until a later statement shows what happened, unless the account
 * was left at zero before the period began; for those days, and for an account without any statement, the owner can
 * import one or confirm the account had no movement (`confirmable`), which is kept with the filing.
 */
import type { FinanceDate } from '@whombat/core';
import { type Bounds, firstOf, lastOf } from '../bank/order';

export type StatementGap =
  | { kind: 'no_statements'; confirmable: true }
  | { kind: 'before'; firstDay: FinanceDate; confirmable: boolean }
  | { kind: 'between'; after: FinanceDate; before: FinanceDate; confirmable: false }
  | { kind: 'after'; lastDay: FinanceDate; confirmable: true };

/** Statements that share a day or follow on the next one, as one stretch of covered days. */
interface Run<T> {
  fromDate: FinanceDate;
  toDate: FinanceDate;
  items: T[];
}

function runsOf<T extends Bounds>(statements: readonly T[]): Run<T>[] {
  const sorted = [...statements].sort((a, b) =>
    a.fromDate < b.fromDate ? -1 : a.fromDate > b.fromDate ? 1 : 0,
  );
  const runs: Run<T>[] = [];
  for (const s of sorted) {
    const last = runs[runs.length - 1];
    // Overlapping (sharing a day) joins the run; a statement starting the next day starts a new one, joined by balance.
    if (last && s.fromDate <= last.toDate) {
      last.items.push(s);
      if (s.toDate > last.toDate) last.toDate = s.toDate;
    } else runs.push({ fromDate: s.fromDate, toDate: s.toDate, items: [s] });
  }
  return runs;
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
  const first = firstOf(firstRun.items.filter((i) => i.fromDate === firstRun.fromDate)).item;
  if (firstRun.fromDate > from && first?.opening !== 0)
    gaps.push({ kind: 'before', firstDay: firstRun.fromDate, confirmable: firstRun.fromDate > to });
  for (let i = 1; i < runs.length; i++) {
    const prev = runs[i - 1] as Run<T>;
    const next = runs[i] as Run<T>;
    // Only a join that touches the period's days counts for it.
    if (prev.toDate >= to || next.fromDate <= from) continue;
    if (joins(prev, next)) continue;
    gaps.push({ kind: 'between', after: prev.toDate, before: next.fromDate, confirmable: false });
  }
  const lastRun = runs[runs.length - 1] as Run<T>;
  const last = lastOf(lastRun.items.filter((i) => i.toDate === lastRun.toDate)).item;
  // An account left at zero before the period began is taken as closed: nothing is missing from it.
  const closedBefore = last?.closing === 0 && lastRun.toDate < from;
  if (lastRun.toDate < to && !closedBefore)
    gaps.push({ kind: 'after', lastDay: lastRun.toDate, confirmable: true });
  return gaps;
}

/** The last day the statements cover, or null without any. */
export function lastCoveredDay(statements: readonly Pick<Bounds, 'toDate'>[]): FinanceDate | null {
  return statements.reduce<FinanceDate | null>((d, s) => (d === null || s.toDate > d ? s.toDate : d), null);
}
