/**
 * Which of an account's days the bank link can store now, and whether they add up (docs/architecture/finance.md,
 * “The bank link”). Pure: given what Ponto holds and where the feed opens, it says what to store, where the feed can
 * start, that the account is current, that it waits, or why it is behind. Nothing is stored for an account that waits
 * or is behind: the link marks a day settled only when it can prove it.
 *
 * - A day goes in only when two figures the link didn't make agree: the opening, which is the closing of the last
 *   statement in the books (a file's or one the link stored after an earlier read) or the closing the bank's balance
 *   proved at an earlier read (`start`), and the bank's booked balance at the last settled day's end, which is its
 *   current balance less every line booked after that day (the bank gives no daily balances).
 * - That balance has a time of its own (Ponto's reference date for it). It is weighed only against lines Ponto fetched
 *   in the same run, none of them dated after it: a balance from before a line it doesn't count yet, or lines fetched at
 *   another time, prove nothing, and the link waits (`cutoff`).
 * - Lines not booked yet: a bank's current balance counts them (`in`), leaves them out (`out`), or isn't known to do
 *   either (`unknown`, every bank until a month beside its statement files shows which). For `in` their sum is taken off
 *   the balance; for `out` the balance is weighed as it is; for `unknown` nothing is proved while the bank holds any
 *   (or they can't be read whole), so a missing line is never hidden behind a pending one, and the link waits
 *   (`pending`).
 * - A statement file that ends partway through its last day (its end time before that day's end) leaves the rest of
 *   that day to nobody: the link doesn't join after it, and the account is behind (`partial`) until a statement that
 *   runs to the end of a day is in.
 * - The feed's first day after a statement file can't hold a line that may be one the file has on its last day, a day
 *   apart (`../bank/mixed-sources.ts`): weighed before the balance, so the account says its days overlap the file
 *   (`overlap`) rather than that a line is missing.
 * - Without an opening the link invents none: the bank's balance proves the closing of the last settled day, so that
 *   day is where the feed starts (`start`), and only the days after it come in, checked at a later read against a
 *   later balance. Days before it come from a statement file.
 * - It goes up to the last settled day: the fifth day before Ponto's last successful fetch, when no late line can join
 *   a day any more (`schedule.ts`). Past the consent's end Ponto stops fetching, so the days stop there too.
 * - One pass stores at most a chunk's worth of whole days; what is left goes in at the next pass.
 */
import type { FinanceDate } from '@whombat/core';
import { zonedInstant } from '@whombat/core';
import { addDays, decimalToMinor, knownCurrencyExponent } from '@whombat/core/finance';
import { type MixedLine, meetUnclear } from '../bank/mixed-sources';
import type { CamtStatement } from '../formats/camt053';
import { BANK_CHUNK_LINES, BANK_CHUNK_STATEMENTS } from '../imports/work';
import { dayStatements, type LinkLine, mixedLineOf, pendingSum, readLines, sumOf } from './days';
import type { PontoAccount, PontoTransaction } from './ponto-read';
import { BRUSSELS, brusselsDay, settledThrough } from './schedule';

/**
 * Ponto's ids of the banks whose current balance is known to count the lines they haven't booked yet (`in`), and of
 * those known to leave them out (`out`). Ponto doesn't say which balance a bank gives (its API reference, read 3
 * December 2026); a bank goes into one of these once a month beside its statement files shows it. Until then a bank is
 * `unknown`, and while it holds lines not booked yet nothing is proved by its balance.
 */
export const PENDING_IN_BALANCE: ReadonlySet<string> = new Set();
export const PENDING_OUT_OF_BALANCE: ReadonlySet<string> = new Set();

export type PendingInBalance = 'in' | 'out' | 'unknown';

/** How a bank's current balance treats lines not booked yet, as far as Whombat knows. */
export function pendingInBalance(institution: string | null): PendingInBalance {
  if (institution === null) return 'unknown';
  if (PENDING_IN_BALANCE.has(institution)) return 'in';
  return PENDING_OUT_OF_BALANCE.has(institution) ? 'out' : 'unknown';
}

/** How far apart the balance's time and the lines' fetch may be and still be one of Ponto's runs. */
export const SAME_RUN_MS = 60 * 60_000;

/** Where the feed opens: the last statement in the books, or the day the link started from without one. */
export interface Opening {
  kind: 'statement' | 'start';
  /** The last day it covers: the feed starts the day after. */
  toDate: FinanceDate;
  /** When the statement ends by the bank's own time (a file's `ToDtTm`), in milliseconds; null when it gave only days. */
  toAt?: number | null;
  closing: number;
}

/**
 * Whether a statement covers its last day to the end: it gave no time (its days are whole), or its time is at or past
 * that day's last minute in Brussels. A time without a zone is read as UTC, which puts a file's `23:59:59` after it too.
 */
export function wholeLastDay(opening: Pick<Opening, 'toDate' | 'toAt'>): boolean {
  if (opening.toAt === null || opening.toAt === undefined) return true;
  const [year, month, day] = addDays(opening.toDate, 1).split('-').map(Number) as [number, number, number];
  const ends = zonedInstant({ year, month, day }, '00:00', BRUSSELS).getTime();
  return opening.toAt >= ends - 60_000;
}

export interface SettleInput {
  iban: string;
  account: Pick<PontoAccount, 'currency' | 'currentBalance'>;
  /** Every booked line Ponto gave for the account, the whole list. */
  transactions: readonly PontoTransaction[];
  /** Every line Ponto gave that isn't booked yet, the whole list; null when it couldn't be read whole. */
  pending: readonly PontoTransaction[] | null;
  /** How this bank's current balance treats its lines not booked yet (`pendingInBalance`). */
  pendingInBalance: PendingInBalance;
  /** Ponto's last successful fetch from the bank of both the account and its lines (the earlier of the two). */
  syncedAt: string | null;
  /** The time the current balance is for (Ponto's reference date for it); null when Ponto gave none. */
  balanceAt: string | null;
  /** When Ponto fetched the lines it gave (their list's own last fetch); null when it didn't say. */
  linesAt: string | null;
  now: Date;
  opening: Opening | null;
  /** The business's first day. */
  startDate: FinanceDate;
  /** Whether Ponto's `internalReference` counts as the bank's own reference (`PONTO_REFERENCE_IS_BANKS`). */
  referenceIsBanks: boolean;
  /**
   * The lines the statement file the feed opens after holds on its last day; null or absent when the feed doesn't open
   * after a file's statement.
   */
  fileLastDay?: readonly MixedLine[] | null;
  limits?: { lines: number; statements: number };
}

export type BehindReason = 'balance' | 'unreadable' | 'partial' | 'overlap';

/**
 * Why nothing can be proved yet, though nothing is wrong: the balance and the lines don't meet at one time (`cutoff`),
 * or lines not booked yet may or may not be in the balance (`pending`). A wait that goes on is a stopped feed
 * (`views.ts`).
 */
export type WaitReason = 'cutoff' | 'pending';

export type Settled =
  /** Days to store: `statements` from `from` up to `through` (whole days), `more` when days are left for a next pass. */
  | {
      kind: 'store';
      from: FinanceDate;
      through: FinanceDate;
      opening: number;
      statements: CamtStatement[];
      balance: 'booked' | 'with_pending';
      more: boolean;
      /** The last settled day the check covered. */
      settled: FinanceDate;
    }
  /** No opening yet: the bank's balance proves `closing` at the end of `day`, where the feed can start. */
  | { kind: 'start'; day: FinanceDate; closing: number; settled: FinanceDate }
  /**
   * Nothing new to store: the check covered every settled day after the opening (`settled`, the last of them), or
   * there is nothing to check yet (no opening before the business's first day, no fetch at all: `settled` null).
   */
  | { kind: 'current'; settled: FinanceDate | null }
  /** Nothing proved yet, for a reason that may pass by itself; nothing is stored and no day counts as checked. */
  | { kind: 'wait'; wait: WaitReason; settled: FinanceDate }
  | { kind: 'behind'; behind: BehindReason; settled: FinanceDate | null };

const DEFAULT_LIMITS = { lines: BANK_CHUNK_LINES, statements: BANK_CHUNK_STATEMENTS };

export function settle(input: SettleInput): Settled {
  const { opening } = input;
  if (!input.syncedAt) return { kind: 'current', settled: null };
  const synced = Date.parse(input.syncedAt) > input.now.getTime() ? input.now : new Date(input.syncedAt);
  const settled = settledThrough(synced);
  // Joined after a statement that stops partway through its last day, the rest of that day would belong to nobody.
  if (opening?.kind === 'statement' && !wholeLastDay(opening))
    return { kind: 'behind', behind: 'partial', settled };
  const currency = input.account.currency;
  const exponent = knownCurrencyExponent(currency);
  if (!currency || exponent === null) return { kind: 'behind', behind: 'unreadable', settled };
  const { lines, unreadable } = readLines(input.transactions, currency);
  // The first day whose lines the check needs: the feed's first day, or (without an opening) the day after the start.
  const needs = opening ? addDays(opening.toDate, 1) : addDays(settled, 1);
  if (opening && needs > settled) return { kind: 'current', settled };
  // Before the business's first day there is nothing to start from yet.
  if (!opening && settled < addDays(input.startDate, -1)) return { kind: 'current', settled };
  // A line Whombat can't read on a day it needs (the feed's days, or after them for the balance) keeps it all out.
  if (unreadable.some((t) => !t.executionDate || brusselsDay(t.executionDate) >= needs))
    return { kind: 'behind', behind: 'unreadable', settled };
  // A line on the feed's first day that may be one the file before it has on its last: weighed before the balance.
  if (opening && input.fileLastDay) {
    const firstDay = lines.filter((l) => l.day === needs).map((l) => mixedLineOf(l, input.referenceIsBanks));
    if (meetUnclear(input.fileLastDay, firstDay)) return { kind: 'behind', behind: 'overlap', settled };
  }
  const current = input.account.currentBalance
    ? decimalToMinor(input.account.currentBalance, exponent)
    : null;
  if (current === null) return { kind: 'behind', behind: 'unreadable', settled };

  // The balance and the lines meet at one time: Ponto's reference for the balance, the lines fetched in that run, and
  // no line dated after the balance (one it may not count yet).
  if (!meetAtOneTime(input, lines)) return { kind: 'wait', wait: 'cutoff', settled };

  // The bank's booked balance at that time: its current balance, less the lines not booked yet where it counts them.
  const pending = input.pending ? pendingSum(input.pending, currency) : undefined;
  if (pending === null) return { kind: 'behind', behind: 'unreadable', settled };
  let booked: number;
  let kind: 'booked' | 'with_pending' = 'booked';
  if (input.pendingInBalance === 'out') booked = current;
  else if (pending === undefined) return { kind: 'wait', wait: 'pending', settled };
  else if (input.pendingInBalance === 'in') {
    booked = current - pending;
    if (pending !== 0) kind = 'with_pending';
  } else {
    // Not known whether the balance counts them: only with none at all does it say the same either way.
    if (pending !== 0) return { kind: 'wait', wait: 'pending', settled };
    booked = current;
  }
  const newer = sumOf(lines.filter((l) => l.day > settled));
  if (newer === null) return { kind: 'behind', behind: 'unreadable', settled };
  const closing = booked - newer;

  if (!opening) return { kind: 'start', day: settled, closing, settled };

  const from = needs;
  const within = lines.filter((l) => l.day >= from && l.day <= settled);
  const days = sumOf(within);
  if (days === null) return { kind: 'behind', behind: 'unreadable', settled };
  if (opening.closing + days !== closing) return { kind: 'behind', behind: 'balance', settled };
  if (within.length === 0) return { kind: 'current', settled };

  const cut = wholeDays(within, input.limits ?? DEFAULT_LIMITS);
  if (cut === null) return { kind: 'behind', behind: 'unreadable', settled };
  const through = cut.more ? cut.lastDay : settled;
  const statements = dayStatements(
    input.iban,
    currency,
    cut.lines,
    from,
    through,
    opening.closing,
    input.referenceIsBanks,
  );
  if (!statements) return { kind: 'behind', behind: 'unreadable', settled };
  return {
    kind: 'store',
    from,
    through,
    opening: opening.closing,
    statements,
    balance: kind,
    more: cut.more,
    settled,
  };
}

/**
 * Whether the balance and the lines can be weighed against each other: the balance's own time is known, the lines were
 * fetched in the same run (within the hour of it), and no line is dated after the balance's time, so the balance holds
 * every line the list has and the list every line the balance holds.
 */
function meetAtOneTime(input: SettleInput, lines: readonly LinkLine[]): boolean {
  const at = input.balanceAt ? Date.parse(input.balanceAt) : Number.NaN;
  const fetched = input.linesAt ? Date.parse(input.linesAt) : Number.NaN;
  if (!Number.isFinite(at) || !Number.isFinite(fetched)) return false;
  if (Math.abs(fetched - at) > SAME_RUN_MS) return false;
  return lines.every((l) => Date.parse(l.tx.executionDate as string) <= at);
}

/** The days that fit one pass, whole; null when even the first day doesn't. */
function wholeDays(
  lines: readonly LinkLine[],
  limits: { lines: number; statements: number },
): { lines: LinkLine[]; lastDay: FinanceDate; more: boolean } | null {
  const days = [...new Set(lines.map((l) => l.day))].sort();
  let taken = 0;
  let count = 0;
  for (const day of days) {
    const n = lines.filter((l) => l.day === day).length;
    if (count + 1 > limits.statements || taken + n > limits.lines) break;
    taken += n;
    count++;
  }
  if (count === 0) return null;
  const lastDay = days[count - 1] as FinanceDate;
  return { lines: lines.filter((l) => l.day <= lastDay), lastDay, more: count < days.length };
}
