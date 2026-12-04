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
 *   at or after that time in the same run, none of them dated after it: lines fetched before it can't hold a line the
 *   balance counts already, and a balance from before a line doesn't count it yet. Anything else proves nothing, and the
 *   link waits, saying why (`balance_time`, `lines_time`, `cutoff` with how far apart they are, `line_after`).
 * - Lines not booked yet: a bank's current balance counts them (`in`), leaves them out (`out`), or isn't known to do
 *   either (`unknown`, every bank until a month beside its statement files shows which). For `in` their sum is taken off
 *   the balance; for `out` the balance is weighed as it is; for `unknown` nothing is proved while the bank holds any, so
 *   a missing line is never hidden behind a pending one (`pending`), nor behind two that cancel out. Wherever their sum
 *   counts, they must be read whole (`pending_unread`) and fetched with the booked lines (`pending_time`), or the link
 *   waits.
 * - A statement file that ends partway through its last day (its end before that day's last second) leaves the rest of
 *   that day to nobody: the link doesn't join after it, and once it would, the account is behind (`partial`) until a
 *   statement that runs to the end of a day is in. One that ends at the midnight starting its last named day covers the
 *   day before whole (`statementEnd`).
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

/** How long after the balance's time the lines may have been fetched and still be of the same Ponto run. */
export const SAME_RUN_MS = 60 * 60_000;

/** Where the feed opens: the last statement in the books, or the day the link started from without one. */
export interface Opening {
  kind: 'statement' | 'start';
  /** The last day it covers (`statementEnd`): the feed starts the day after. */
  toDate: FinanceDate;
  /** Whether it covers that day to its end; absent: it does. */
  whole?: boolean;
  closing: number;
}

/** A statement's end as it is stored: its last named day, and the time its file gives for the end, if any. */
export interface StoredEnd {
  toDate: FinanceDate;
  /** In milliseconds as the file was read (a time without a zone as if it were UTC); null when it gave only days. */
  toAt?: number | null;
  /** Whether that time was written without a zone; null when not known (a statement stored before it was kept). */
  toLocal?: boolean | null;
}

const parts = (day: FinanceDate) => day.split('-').map(Number) as [number, number, number];

/**
 * The last day a statement covers and whether it covers that day to its end, as its file writes its end. Without a time
 * its days are whole. An end at the midnight that starts its last named day (`00:00:00`, an end that isn't part of the
 * statement) covers the day before whole. Otherwise the named day is whole only from its last second (23:59:59) on: a
 * file that ends at 23:59:00 leaves the last minute to nobody. A time written with a zone is that instant in Brussels;
 * one without is a Brussels clock reading (kept as if UTC, so its UTC fields are what the file wrote). For an end stored
 * before that was kept, the day is whole when the end is whole as a clock reading, or when as an instant it falls in
 * the day's last second in Brussels, as a bank writes it with its zone (`23:59:59+01:00`); midnight either way starts
 * the day.
 */
export function statementEnd({ toDate, toAt, toLocal }: StoredEnd): { toDate: FinanceDate; whole: boolean } {
  if (toAt === null || toAt === undefined) return { toDate, whole: true };
  const [year, month, day] = parts(toDate);
  const [y, m, d] = parts(addDays(toDate, 1));
  const clock = { start: Date.UTC(year, month - 1, day), end: Date.UTC(y, m - 1, d) };
  const instant = {
    start: zonedInstant({ year, month, day }, '00:00', BRUSSELS).getTime(),
    end: zonedInstant({ year: y, month: m, day: d }, '00:00', BRUSSELS).getTime(),
  };
  const startsDay =
    toLocal === true
      ? toAt === clock.start
      : toLocal === false
        ? toAt === instant.start
        : toAt === clock.start || toAt === instant.start;
  if (startsDay) return { toDate: addDays(toDate, -1), whole: true };
  const asClock = toAt >= clock.end - 1000;
  const asInstant = toAt >= instant.end - 1000;
  const lastSecond = asInstant && toAt < instant.end;
  return {
    toDate,
    whole: toLocal === true ? asClock : toLocal === false ? asInstant : asClock || lastSecond,
  };
}

/** The last day a statement covers whole: its last day, or the day before when it stops partway (`statementEnd`). */
export function lastWholeDayOf(end: StoredEnd): FinanceDate {
  const { toDate, whole } = statementEnd(end);
  return whole ? toDate : addDays(toDate, -1);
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
  /** When Ponto fetched the lines not booked yet (their list's own last fetch); null when it didn't say. */
  pendingAt: string | null;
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
 * Why nothing can be proved yet, though nothing is wrong (see the header): the balance and the lines don't meet at one
 * time (`balance_time`, `lines_time`, `cutoff`, `line_after`), or lines not booked yet may or may not be in the balance
 * (`pending`, `pending_unread`, `pending_time`). A wait that goes on is a stopped feed (`views.ts`); support sees the
 * last one (`report.ts`).
 */
export type WaitReason =
  | 'balance_time'
  | 'lines_time'
  | 'cutoff'
  | 'line_after'
  | 'pending'
  | 'pending_unread'
  | 'pending_time';

/** A wait and, for `cutoff`, how many minutes after the balance's time the lines were fetched (before it: below 0). */
export interface Wait {
  reason: WaitReason;
  gapMinutes?: number;
}

/**
 * Every reason a read of an account waits: settle's, and the reader's own two, Ponto fetching again between the pages
 * of a list (`page_time`) and a statement coming in between the read and the store (`moved`).
 */
export const LINK_WAITS = [
  'balance_time',
  'lines_time',
  'cutoff',
  'line_after',
  'pending',
  'pending_unread',
  'pending_time',
  'page_time',
  'moved',
] as const satisfies readonly string[];
export type LinkWait = (typeof LINK_WAITS)[number];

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
  | ({ kind: 'wait'; wait: WaitReason; settled: FinanceDate } & Pick<Wait, 'gapMinutes'>)
  | { kind: 'behind'; behind: BehindReason; settled: FinanceDate | null };

const DEFAULT_LIMITS = { lines: BANK_CHUNK_LINES, statements: BANK_CHUNK_STATEMENTS };

export function settle(input: SettleInput): Settled {
  const { opening } = input;
  if (!input.syncedAt) return { kind: 'current', settled: null };
  const synced = Date.parse(input.syncedAt) > input.now.getTime() ? input.now : new Date(input.syncedAt);
  const settled = settledThrough(synced);
  const waits = ({ reason, gapMinutes }: Wait): Settled => ({
    kind: 'wait',
    wait: reason,
    settled,
    ...(gapMinutes !== undefined ? { gapMinutes } : {}),
  });
  const currency = input.account.currency;
  const exponent = knownCurrencyExponent(currency);
  if (!currency || exponent === null) return { kind: 'behind', behind: 'unreadable', settled };
  const { lines, unreadable } = readLines(input.transactions, currency);
  // The first day whose lines the check needs: the feed's first day, or (without an opening) the day after the start.
  const needs = opening ? addDays(opening.toDate, 1) : addDays(settled, 1);
  if (opening && needs > settled) return { kind: 'current', settled };
  // Joined after a statement that stops partway through its last day, the rest of that day would belong to nobody.
  if (opening?.kind === 'statement' && opening.whole === false)
    return { kind: 'behind', behind: 'partial', settled };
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

  // The balance and the lines meet at one time: Ponto's reference for the balance, the lines fetched at or after it in
  // that run, and no line dated after the balance (one it may not count yet).
  const apart = meetAtOneTime(input, lines);
  if (apart) return waits(apart);

  // The bank's booked balance at that time: its current balance, less the lines not booked yet where it counts them.
  const pending = input.pending ? pendingSum(input.pending, currency) : undefined;
  if (pending === null) return { kind: 'behind', behind: 'unreadable', settled };
  let booked: number;
  let kind: 'booked' | 'with_pending' = 'booked';
  if (input.pendingInBalance === 'out') booked = current;
  else if (pending === undefined) return waits({ reason: 'pending_unread' });
  // Their sum weighs the balance only as they stood at its time: fetched with the booked lines, in the same fetch.
  else if (!input.pendingAt || input.pendingAt !== input.linesAt) return waits({ reason: 'pending_time' });
  else if (input.pendingInBalance === 'in') {
    booked = current - pending;
    if (pending !== 0) kind = 'with_pending';
  } else {
    // Not known whether the balance counts them: only with none at all does it say the same either way. Two that
    // cancel out aren't none: the balance may count one and not the other.
    if (input.pending && input.pending.length > 0) return waits({ reason: 'pending' });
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
 * Why the balance and the lines can't be weighed against each other, or null when they can: the balance's own time and
 * the lines' fetch are known, the lines were fetched at or after the balance's time in the same run (within the hour
 * after it), so the list holds every line the balance counts, and no line is dated after the balance's time, so the
 * balance counts every line the list has.
 */
function meetAtOneTime(input: SettleInput, lines: readonly LinkLine[]): Wait | null {
  const at = input.balanceAt ? Date.parse(input.balanceAt) : Number.NaN;
  const fetched = input.linesAt ? Date.parse(input.linesAt) : Number.NaN;
  if (!Number.isFinite(at)) return { reason: 'balance_time' };
  if (!Number.isFinite(fetched)) return { reason: 'lines_time' };
  if (fetched < at || fetched - at > SAME_RUN_MS)
    return { reason: 'cutoff', gapMinutes: Math.round((fetched - at) / 60_000) };
  return lines.every((l) => Date.parse(l.tx.executionDate as string) <= at) ? null : { reason: 'line_after' };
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
