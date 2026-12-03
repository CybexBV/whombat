/**
 * Which of an account's days the bank link can store now, and whether they add up (docs/architecture/finance.md,
 * “The bank link”). Pure: given what Ponto holds and where the feed opens, it says what to store, where the feed can
 * start, that the account is current, or why it is behind. Nothing is stored for an account that is behind.
 *
 * - A day goes in only when two figures the link didn't make agree: the opening, which is the closing of the last
 *   statement in the books (a file's or one the link stored after an earlier read) or the closing the bank's balance
 *   proved at an earlier read (`start`), and the bank's booked balance at the last settled day's end, which is its
 *   current balance less every line booked after that day (the bank gives no daily balances).
 * - Lines not booked yet change that only for a bank whose current balance is known to count them
 *   (`balanceCountsPending`, from `PENDING_IN_BALANCE`); their sum is then taken off the balance. For any other bank the
 *   balance is weighed as it is, so a missing line is never hidden behind an unrelated pending one.
 * - Without an opening the link invents none: the bank's balance proves the closing of the last settled day, so that
 *   day is where the feed starts (`start`), and only the days after it come in, checked at a later read against a
 *   later balance. Days before it come from a statement file. While the bank holds lines not booked yet and its
 *   balance isn't known to leave them out or count them, nothing is proved and the link waits.
 * - It goes up to the last settled day: the fifth day before Ponto's last successful fetch, when no late line can join
 *   a day any more (`schedule.ts`). Past the consent's end Ponto stops fetching, so the days stop there too.
 * - One pass stores at most a chunk's worth of whole days; what is left goes in at the next pass.
 */
import type { FinanceDate } from '@whombat/core';
import { addDays, decimalToMinor, knownCurrencyExponent } from '@whombat/core/finance';
import type { CamtStatement } from '../formats/camt053';
import { BANK_CHUNK_LINES, BANK_CHUNK_STATEMENTS } from '../imports/work';
import { dayStatements, type LinkLine, pendingSum, readLines, sumOf } from './days';
import type { PontoAccount, PontoTransaction } from './ponto-read';
import { brusselsDay, settledThrough } from './schedule';

/**
 * Ponto's ids of the banks whose current balance is known to count the lines they haven't booked yet. Ponto doesn't
 * say which balance a bank gives (its API reference, read 3 December 2026); a bank goes here once a month beside its
 * statement files shows it. Until then every bank's balance is weighed as it is.
 */
export const PENDING_IN_BALANCE: ReadonlySet<string> = new Set();

/** Where the feed opens: the last statement in the books, or the day the link started from without one. */
export interface Opening {
  kind: 'statement' | 'start';
  /** The last day it covers: the feed starts the day after. */
  toDate: FinanceDate;
  closing: number;
}

export interface SettleInput {
  iban: string;
  account: Pick<PontoAccount, 'currency' | 'currentBalance'>;
  /** Every booked line Ponto gave for the account, the whole list. */
  transactions: readonly PontoTransaction[];
  /** Every line Ponto gave that isn't booked yet, the whole list; null when it couldn't be read whole. */
  pending: readonly PontoTransaction[] | null;
  /** Whether this bank's current balance is known to count its lines not booked yet (`PENDING_IN_BALANCE`). */
  balanceCountsPending: boolean;
  /** Ponto's last successful fetch from the bank of both the account and its lines (the earlier of the two). */
  syncedAt: string | null;
  now: Date;
  opening: Opening | null;
  /** The business's first day. */
  startDate: FinanceDate;
  /** Whether Ponto's `internalReference` counts as the bank's own reference (`PONTO_REFERENCE_IS_BANKS`). */
  referenceIsBanks: boolean;
  limits?: { lines: number; statements: number };
}

export type BehindReason = 'balance' | 'unreadable';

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
  /** Nothing new is settled (or nothing can be proved yet); `settled` is the last settled day, when Ponto fetched at all. */
  | { kind: 'current'; settled: FinanceDate | null }
  | { kind: 'behind'; behind: BehindReason; settled: FinanceDate | null };

const DEFAULT_LIMITS = { lines: BANK_CHUNK_LINES, statements: BANK_CHUNK_STATEMENTS };

export function settle(input: SettleInput): Settled {
  const { opening } = input;
  if (!input.syncedAt) return { kind: 'current', settled: null };
  const synced = Date.parse(input.syncedAt) > input.now.getTime() ? input.now : new Date(input.syncedAt);
  const settled = settledThrough(synced);
  const currency = input.account.currency;
  const exponent = knownCurrencyExponent(currency);
  if (!currency || exponent === null) return { kind: 'behind', behind: 'unreadable', settled };
  const { lines, unreadable } = readLines(input.transactions, currency);
  // The first day whose lines the check needs: the feed's first day, or (without an opening) the day after the start.
  const needs = opening ? addDays(opening.toDate, 1) : addDays(settled, 1);
  if (opening && needs > settled) return { kind: 'current', settled };
  // A line Whombat can't read on a day it needs (the feed's days, or after them for the balance) keeps it all out.
  if (unreadable.some((t) => !t.executionDate || brusselsDay(t.executionDate) >= needs))
    return { kind: 'behind', behind: 'unreadable', settled };
  const current = input.account.currentBalance
    ? decimalToMinor(input.account.currentBalance, exponent)
    : null;
  if (current === null) return { kind: 'behind', behind: 'unreadable', settled };

  // The bank's booked balance now: its current balance, less the lines not booked yet where it is known to count them.
  const pending = input.pending ? pendingSum(input.pending, currency) : null;
  let booked: number;
  let kind: 'booked' | 'with_pending';
  if (input.balanceCountsPending) {
    if (pending === null) return { kind: 'behind', behind: 'unreadable', settled };
    booked = current - pending;
    kind = pending === 0 ? 'booked' : 'with_pending';
  } else {
    booked = current;
    kind = 'booked';
  }
  const newer = sumOf(lines.filter((l) => l.day > settled));
  if (newer === null) return { kind: 'behind', behind: 'unreadable', settled };
  const closing = booked - newer;

  if (!opening) {
    // Before the business's first day there is nothing to start from yet.
    if (settled < addDays(input.startDate, -1)) return { kind: 'current', settled };
    // Lines not booked yet may be in the balance or not: until none are left (or the bank is known), nothing is proved.
    if (!input.balanceCountsPending && pending !== 0) return { kind: 'current', settled };
    return { kind: 'start', day: settled, closing, settled };
  }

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
