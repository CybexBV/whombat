/**
 * Which of an account's days the bank link can store now, and whether they add up (docs/architecture/finance.md,
 * “The bank link”). Pure: given what Ponto holds and the last statement in the books, it says what to store, that the
 * account is current, or why it is behind. Nothing is stored for an account that is behind.
 *
 * - The feed starts the day after the last statement in the books (a file's or the link's), at that statement's
 *   closing. An account without any starts at the business's first day, or Ponto's first line when that is later, at
 *   the balance its lines lead back to.
 * - It goes up to the last settled day: the fifth day before Ponto's last successful fetch, when no late line can join
 *   a day any more (`schedule.ts`). Past the consent's end Ponto stops fetching, so the days stop there too.
 * - The closing of the last settled day must be the bank's own figure for it: its current balance less every line
 *   booked after that day (the bank gives no daily balances). Whether the bank counts lines not booked yet in its
 *   current balance isn't said, so the balance less Ponto's pending lines is accepted too, and which of the two it was
 *   is kept. Anything else means a line is missing or wrong: nothing is stored and the account is behind.
 * - One pass stores at most a chunk's worth of whole days; what is left goes in at the next pass.
 */
import type { FinanceDate } from '@whombat/core';
import { addDays, decimalToMinor, knownCurrencyExponent } from '@whombat/core/finance';
import type { CamtStatement } from '../formats/camt053';
import { BANK_CHUNK_LINES, BANK_CHUNK_STATEMENTS } from '../imports/work';
import { dayStatements, type LinkLine, readLines, sumOf } from './days';
import type { PontoAccount, PontoTransaction } from './ponto-read';
import { settledThrough } from './schedule';

export interface SettleInput {
  iban: string;
  account: Pick<PontoAccount, 'currency' | 'currentBalance'>;
  /** Every booked line Ponto gave that may be on or after the feed's start. */
  transactions: readonly PontoTransaction[];
  /** Ponto's pending lines, when it gave them: only their sum is weighed, against the balance. */
  pending: readonly PontoTransaction[] | null;
  /** Ponto's last successful fetch from the bank of both the account and its lines (the earlier of the two). */
  syncedAt: string | null;
  now: Date;
  /** The last statement of the account in the books. */
  previous: { toDate: FinanceDate; closing: number } | null;
  /** The business's first day. */
  startDate: FinanceDate;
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
  /** Nothing new is settled; `settled` is the last settled day, when Ponto fetched at all. */
  | { kind: 'current'; settled: FinanceDate | null }
  | { kind: 'behind'; behind: BehindReason; settled: FinanceDate | null };

const DEFAULT_LIMITS = { lines: BANK_CHUNK_LINES, statements: BANK_CHUNK_STATEMENTS };

export function settle(input: SettleInput): Settled {
  const { previous } = input;
  if (!input.syncedAt) return { kind: 'current', settled: null };
  const synced = Date.parse(input.syncedAt) > input.now.getTime() ? input.now : new Date(input.syncedAt);
  const settled = settledThrough(synced);
  const currency = input.account.currency;
  const exponent = knownCurrencyExponent(currency);
  if (!currency || exponent === null) return { kind: 'behind', behind: 'unreadable', settled };
  const { lines, unreadable } = readLines(input.transactions, currency);
  const firstLine = lines[0]?.day ?? null;
  const from = previous
    ? addDays(previous.toDate, 1)
    : firstLine && firstLine > input.startDate
      ? firstLine
      : input.startDate;
  if (from > settled) return { kind: 'current', settled };
  // A line Whombat can't read on a day it needs (the feed's days, or after them for the balance) keeps it all out.
  if (unreadable.some((t) => !t.executionDate || t.executionDate.slice(0, 10) >= addDays(from, -1)))
    return { kind: 'behind', behind: 'unreadable', settled };
  const balance = input.account.currentBalance
    ? decimalToMinor(input.account.currentBalance, exponent)
    : null;
  if (balance === null) return { kind: 'behind', behind: 'unreadable', settled };

  const within = lines.filter((l) => l.day >= from && l.day <= settled);
  const newer = sumOf(lines.filter((l) => l.day > settled));
  const days = sumOf(within);
  if (newer === null || days === null) return { kind: 'behind', behind: 'unreadable', settled };
  const closing = balance - newer;
  // Without a statement before it, the feed opens at the balance its lines lead back to.
  const opening = previous ? previous.closing : closing - days;
  let kind: 'booked' | 'with_pending' | null = opening + days === closing ? 'booked' : null;
  if (!kind && input.pending) {
    const read = readLines(input.pending, currency);
    const pending = read.unreadable.length === 0 ? sumOf(read.lines) : null;
    if (pending !== null && opening + days === closing - pending) kind = 'with_pending';
  }
  if (!kind) return { kind: 'behind', behind: 'balance', settled };
  if (within.length === 0) return { kind: 'current', settled };

  const cut = wholeDays(within, input.limits ?? DEFAULT_LIMITS);
  if (cut === null) return { kind: 'behind', behind: 'unreadable', settled };
  const through = cut.more ? cut.lastDay : settled;
  const statements = dayStatements(input.iban, currency, cut.lines, from, through, opening);
  if (!statements) return { kind: 'behind', behind: 'unreadable', settled };
  return { kind: 'store', from, through, opening, statements, balance: kind, more: cut.more, settled };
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
