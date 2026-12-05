/**
 * What To do shows above its groups (Whombat finance.md, “To do and the overview”): the line of each business's next VAT
 * return, the filter to what that return needs, and the setup list of facts that stand in its way. Pure, so the
 * server's `finance.todo` and the web's fixture world decide alike; the server reads the facts.
 *
 * - The next return is the earliest period begun by today whose return is due today or later and that nobody marked
 *   filed or done.
 * - An item belongs to a period when its booking day falls in it, as the VAT return dates it: a document by its draft's
 *   day, else by the rule's (its invoice date, a late purchase's arrival, every day it may fall on while the owner is
 *   still asked); a bank line, its draft or a question about it by its day. A document dated before its business's
 *   first day, overdue invoices, deadlines and receipts that only ask how they were paid book nothing in a return.
 * - A setup fact shows until it is gone, the owner left it out for good (by its key), or while the owner put it off
 *   with *Later*: it asks again on the day the box gave (`SETUP_LATER_DAYS` on).
 */
import type { FinanceDate, PeriodKey, TodoKind } from '../domain/finance.js';
import type { FinanceSetupFact, FinanceTodoVatLine } from '../domain/finance-setup.js';
import { addDays, periodRange } from './periods.js';

/** The days an item books on: one day, or the days it may fall on while its arrival is asked. */
export interface DaySpan {
  from: FinanceDate;
  to: FinanceDate;
}

/** The parts of a To do item the period filter weighs (a `TodoPlace` fits). */
export interface TodoDatedPlace {
  kind: TodoKind;
  administrationId: string | null;
  date: string | null;
  dossierId: string | null;
  bankLineId: string | null;
}

/** Kinds that book nothing in a return: an invoice overdue, a date to keep, a receipt asking how it was paid. */
const BOOKS_NOTHING: ReadonlySet<TodoKind> = new Set(['overdue_invoice', 'deadline', 'item']);

/**
 * The days an item books on: one about a bank line (the line, its draft, a question about it) its own day, also when it
 * names an invoice; a document's as the server dated it (`dossierDays`: null for one that books in no return, as it is
 * dated before its business's first day); else the item's own day. Null for what books nothing in a return, or an item
 * without a day.
 */
export function todoBookingSpan(
  place: TodoDatedPlace,
  dossierDays: ReadonlyMap<string, DaySpan | null>,
): DaySpan | null {
  if (BOOKS_NOTHING.has(place.kind)) return null;
  // A payment books on its own day: another business's payment of a March invoice in April is April's.
  if (place.bankLineId) return place.date ? { from: place.date, to: place.date } : null;
  // A document from before the books books in none of them, whatever day someone's draft of it has.
  if (place.dossierId && dossierDays.has(place.dossierId)) return dossierDays.get(place.dossierId) ?? null;
  return place.date ? { from: place.date, to: place.date } : null;
}

/** Whether an item books in `period` (see the header). */
export function booksInPeriod(
  place: TodoDatedPlace,
  period: PeriodKey,
  dossierDays: ReadonlyMap<string, DaySpan | null>,
): boolean {
  const span = todoBookingSpan(place, dossierDays);
  if (!span) return false;
  const { from, to } = periodRange(period);
  return span.from <= to && span.to >= from;
}

/**
 * How many of a business's items book in `period`: those about a document, those about a bank line alone, and the
 * others. Together, what the filter to that period shows of the business.
 */
export function vatLineCounts(
  places: readonly TodoDatedPlace[],
  administrationId: string,
  period: PeriodKey,
  dossierDays: ReadonlyMap<string, DaySpan | null>,
): Pick<FinanceTodoVatLine, 'documents' | 'bankLines' | 'others'> {
  let documents = 0;
  let bankLines = 0;
  let others = 0;
  for (const place of places) {
    if (place.administrationId !== administrationId || !booksInPeriod(place, period, dossierDays)) continue;
    if (place.dossierId) documents += 1;
    else if (place.bankLineId) bankLines += 1;
    else others += 1;
  }
  return { documents, bankLines, others };
}

/** A VAT return's date as the deadlines resolve it (a `FinanceDeadlineItem` fits). */
export interface VatReturnDate {
  kind: string;
  period: PeriodKey;
  dueDate: FinanceDate | null;
  doneAt: string | null;
}

/**
 * The next return a business files (see the header): its period and due day, or null when it files none or every one
 * begun is filed.
 */
export function nextVatReturn(
  deadlines: readonly VatReturnDate[],
  filed: ReadonlySet<PeriodKey>,
  today: FinanceDate,
): { period: PeriodKey; due: FinanceDate } | null {
  let next: { period: PeriodKey; due: FinanceDate } | null = null;
  for (const d of deadlines) {
    if (d.kind !== 'vat' || d.dueDate === null || d.doneAt !== null || filed.has(d.period)) continue;
    if (d.dueDate < today || periodRange(d.period).from > today) continue;
    if (!next || d.dueDate < next.due || (d.dueDate === next.due && d.period < next.period))
      next = { period: d.period, due: d.dueDate };
  }
  return next;
}

/** One bank account as the setup list weighs it against the next return's days. */
export interface SetupAccount {
  id: string;
  name: string;
  /** Whether the bank link reads it: the link's own rows in To do say when it falls behind. */
  linked: boolean;
  /** Whether any statement of it is in. */
  hasStatements: boolean;
  /** The last day its statements cover when they leave the next return's later days unknown; null when they don't. */
  stopsOn: FinanceDate | null;
}

/** What the setup list reads of one business. */
export interface SetupBusiness {
  administrationId: string;
  /** The books' first day. */
  startDate: FinanceDate;
  /** The last day it trades in Whombat, when it stopped. */
  endedOn?: FinanceDate | null;
  /** The next return's period (`nextVatReturn`), when the business files returns. */
  returnPeriod: PeriodKey | null;
  accounts: readonly SetupAccount[];
  /** Whether an opening balance is in the books. */
  hasOpening: boolean;
  /**
   * Its return periods before the next one, from the books' first day, oldest first, with whether each is settled:
   * marked filed or done, or the accountant's figures given.
   */
  earlierReturns: readonly { period: PeriodKey; settled: boolean }[];
  /** The keys the owner left out for good. */
  dismissed: ReadonlySet<string>;
  /** The keys the owner put off with *Later*, each with the day it asks again. */
  later?: ReadonlyMap<string, FinanceDate>;
}

/** How long *Later* puts a setup fact off: four weeks, so it always comes back. */
export const SETUP_LATER_DAYS = 28;

/** The day a setup fact put off on `today` asks again. */
export function setupLaterUntil(today: FinanceDate): FinanceDate {
  return addDays(today, SETUP_LATER_DAYS);
}

/** Whether a fact put off with *Later* (until `until`) is still put off on `today`. */
export function setupPutOff(until: FinanceDate | null | undefined, today: FinanceDate): boolean {
  return until !== null && until !== undefined && until > today;
}

/**
 * How many days statements may lag behind today before To do asks for newer ones while the return's period still runs:
 * a bank's export is a day or a few behind, and that is as new as one gets.
 */
export const STATEMENTS_BEHIND_DAYS = 7;

/**
 * Why an account's statements, last covering `lastDay`, are asked for on `today` against a return whose period (or the
 * business) ends on `periodEnd`: `period_end` once that period is over and they stop before its end; `newer` while it
 * runs and they are more than `STATEMENTS_BEHIND_DAYS` behind today; null when they are as new as they can be.
 */
export function statementsAsk(
  lastDay: FinanceDate,
  periodEnd: FinanceDate,
  today: FinanceDate,
): 'period_end' | 'newer' | null {
  if (lastDay >= periodEnd) return null;
  if (today > periodEnd) return 'period_end';
  return addDays(lastDay, STATEMENTS_BEHIND_DAYS) < today ? 'newer' : null;
}

/** Of `earlier_returns:<period>` keys, the latest period left out: what the owner said about up to there. */
function lastDismissedReturn(dismissed: ReadonlySet<string>): FinanceDate | null {
  let last: FinanceDate | null = null;
  for (const key of dismissed) {
    if (!key.startsWith('earlier_returns:')) continue;
    const period = key.slice('earlier_returns:'.length);
    const to = /^\d{4}(-(0[1-9]|1[0-2]|Q[1-4]))?$/.test(period) ? periodRange(period).to : null;
    if (to && (last === null || to > last)) last = to;
  }
  return last;
}

/**
 * The facts that stand in a business's way on `today`, in the list's order, left-out ones not among them:
 * - each account without statements (not one the bank link reads): import its statements;
 * - each account whose statements stop before the next return's period ends, once that period is over or while they are
 *   more than a week behind today (`statementsAsk`): import newer ones;
 * - no opening balance: did the business exist before the books' first day? Then import the accountant's file;
 * - earlier returns not settled, after the last ones the owner left out: did the accountant file them?
 * A business that stopped with no return left to file is only asked about those earlier returns: its books need
 * nothing more.
 */
export function setupFacts(business: SetupBusiness, today: FinanceDate): FinanceSetupFact[] {
  const { administrationId, dismissed } = business;
  const out: FinanceSetupFact[] = [];
  const keep = (fact: FinanceSetupFact) => {
    if (!dismissed.has(fact.key) && !setupPutOff(business.later?.get(fact.key), today)) out.push(fact);
  };
  const endedOn = business.endedOn ?? null;
  const done = endedOn !== null && endedOn < today && business.returnPeriod === null;
  const name = (account: SetupAccount) => account.name.trim().slice(0, 80) || account.id;
  for (const account of business.accounts) {
    if (done || account.linked || account.hasStatements) continue;
    keep({
      kind: 'no_statements',
      administrationId,
      key: `no_statements:${account.id}`,
      bankAccountId: account.id,
      bankAccountName: name(account),
    });
  }
  const period = business.returnPeriod;
  if (period) {
    // A business that stops within the period needs its statements only up to its last day.
    const end = periodRange(period).to;
    const periodEnd = endedOn !== null && endedOn < end ? endedOn : end;
    for (const account of business.accounts) {
      const last = account.stopsOn;
      if (account.linked || !account.hasStatements || last === null) continue;
      const ask = statementsAsk(last, periodEnd, today);
      if (ask === null) continue;
      keep({
        kind: 'statements_stop',
        administrationId,
        key: `statements_stop:${account.id}:${period}`,
        bankAccountId: account.id,
        bankAccountName: name(account),
        lastDay: last,
        period,
        periodEnd,
        periodEnded: ask === 'period_end',
      });
    }
  }
  if (!done && !business.hasOpening)
    keep({
      kind: 'opening_balance',
      administrationId,
      key: 'opening_balance',
      startDate: business.startDate,
    });
  const saidUpTo = lastDismissedReturn(dismissed);
  const open = business.earlierReturns.filter(
    (r) =>
      !r.settled &&
      (saidUpTo === null || periodRange(r.period).from > saidUpTo) &&
      (period === null || periodRange(r.period).to < periodRange(period).from),
  );
  const first = open[0];
  const last = open.at(-1);
  if (first && last)
    keep({
      kind: 'earlier_returns',
      administrationId,
      key: `earlier_returns:${last.period}`,
      first: first.period,
      last: last.period,
      count: open.length,
    });
  return out;
}
