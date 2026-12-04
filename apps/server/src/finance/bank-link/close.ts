/**
 * Closing a month while the bank link may still bring lines into it (docs/decisions/finance.md): a linked account of
 * the business whose last day in the books is before the month's end can still get late lines on those days, which are
 * stored but can't be booked in a closed month. Closing then asks the owner to confirm first; it never stops them.
 *
 * Only what is proved counts as in the books, and only without a gap: from the link's last settled day (or the day it
 * started from) on, each statement whose lines are all in (one the link stored, or a file whose import finished) that
 * starts by the day after the days counted so far, over its whole span: through its last day when it runs to that
 * day's end, through the day before when it stops partway (`statementEnd`). A file half imported never counts, nor one
 * after a day no statement holds: a December file doesn't make up for the end of November. Days no statement holds
 * between two statements count only when the balance didn't move over them, the later one opening at the earlier one's
 * closing: a bank that writes no file for a quiet weekend.
 */
import type { FinanceDate } from '@whombat/core';
import { addDays } from '@whombat/core/finance';
import { and, asc, desc, eq, gte, inArray } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeBankAccounts, financeBankLinkAccounts, financeBankStatements } from '../../db/schema/index';
import { complete } from './opening';
import { lastWholeDayOf } from './settle';

const latest = (...days: (string | null | undefined)[]) =>
  days.reduce<string | null>((a, d) => (d && (a === null || d > a) ? d : a), null);

/** Days a statement (or a check of the link's) holds, with the balances it opens and closes on when it is one. */
export interface Span {
  from: string;
  to: string;
  opening: number | null;
  closing: number | null;
}

/**
 * How far `spans` reach without a gap from `from` (without one, from the first of them): each that starts by the day
 * after the days counted so far carries them on, and one that starts later only across days whose balance didn't move,
 * opening at the closing of the statement that ends the days counted so far. Pure.
 */
export function reach(from: string | null, spans: readonly Span[]): string | null {
  const sorted = [...spans].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  let upTo = from;
  let closing: number | null = null;
  for (const span of sorted) {
    if (
      upTo !== null &&
      span.from > addDays(upTo as FinanceDate, 1) &&
      (closing === null || span.opening !== closing)
    )
      break;
    if (upTo === null || span.to >= upTo) {
      upTo = span.to;
      closing = span.closing;
    }
  }
  return upTo;
}

/**
 * The spans of a bank account's statements whose lines are all in (see the header), each up to its last whole day:
 * those that reach `from` or later, or the newest 50 without it.
 */
export async function statementSpans(
  db: Db | Tx,
  bankAccountId: string,
  from: string | null,
): Promise<Span[]> {
  const rows = await db
    .select({
      id: financeBankStatements.id,
      documentId: financeBankStatements.documentId,
      adminId: financeBankStatements.adminId,
      fromDate: financeBankStatements.fromDate,
      toDate: financeBankStatements.toDate,
      toAt: financeBankStatements.toAt,
      toLocal: financeBankStatements.toAtLocal,
      opening: financeBankStatements.openingBalance,
      closing: financeBankStatements.closingBalance,
    })
    .from(financeBankStatements)
    .where(
      and(
        eq(financeBankStatements.bankAccountId, bankAccountId),
        ...(from !== null ? [gte(financeBankStatements.toDate, from)] : []),
      ),
    )
    .orderBy(from !== null ? asc(financeBankStatements.toDate) : desc(financeBankStatements.toDate))
    .limit(from !== null ? 400 : 50);
  const spans: Span[] = [];
  for (const row of rows) {
    if (!(await complete(db, row))) continue;
    const end = lastWholeDayOf({
      toDate: row.toDate as FinanceDate,
      toAt: row.toAt?.getTime() ?? null,
      toLocal: row.toLocal,
    });
    if (end >= row.fromDate)
      spans.push({ from: row.fromDate, to: end, opening: row.opening, closing: row.closing });
  }
  return spans;
}

/**
 * The last day a bank account is in the books without a gap from `from` (the link's last proved day; without one, from
 * the first of the statements looked at), by the spans of its finished statements (see the header).
 */
async function coveredUpTo(db: Db | Tx, bankAccountId: string, from: string | null): Promise<string | null> {
  return reach(from, await statementSpans(db, bankAccountId, from));
}

/**
 * The last whole day a bank account's statements cover, of those whose lines are all in (`statementEnd`): a file still
 * being imported, or one that stopped, says nothing yet. Null without one.
 */
export async function lastWholeDay(db: Db | Tx, bankAccountId: string): Promise<FinanceDate | null> {
  const rows = await db
    .select({
      id: financeBankStatements.id,
      documentId: financeBankStatements.documentId,
      adminId: financeBankStatements.adminId,
      toDate: financeBankStatements.toDate,
      toAt: financeBankStatements.toAt,
      toLocal: financeBankStatements.toAtLocal,
    })
    .from(financeBankStatements)
    .where(eq(financeBankStatements.bankAccountId, bankAccountId))
    .orderBy(desc(financeBankStatements.toDate))
    .limit(50);
  let last: FinanceDate | null = null;
  for (const row of rows) {
    // An older statement's last whole day is never after a day found already.
    if (last !== null && row.toDate <= last) break;
    if (!(await complete(db, row))) continue;
    const day = lastWholeDayOf({
      toDate: row.toDate as FinanceDate,
      toAt: row.toAt?.getTime() ?? null,
      toLocal: row.toLocal,
    });
    if (last === null || day > last) last = day;
  }
  return last;
}

/**
 * The earliest day the business's linked accounts are in up to, when one of them is before `endsOn` (null when one
 * has no day yet); undefined when none is. An account is in up to its link's last settled day or the day the link
 * started from, and on from there as far as its statements reach without a gap (see the header). Read under the write
 * lock when a month closes.
 */
export async function linkBehindMonth(
  tx: Db | Tx,
  burrowId: string,
  adminId: string,
  endsOn: string,
): Promise<FinanceDate | null | undefined> {
  const books = await tx
    .select({
      id: financeBankAccounts.id,
      iban: financeBankAccounts.iban,
      currency: financeBankAccounts.currency,
    })
    .from(financeBankAccounts)
    .where(and(eq(financeBankAccounts.burrowId, burrowId), eq(financeBankAccounts.adminId, adminId)));
  if (books.length === 0) return undefined;
  const linked = await tx
    .select({
      iban: financeBankLinkAccounts.iban,
      currency: financeBankLinkAccounts.currency,
      through: financeBankLinkAccounts.through,
      startDay: financeBankLinkAccounts.startDay,
    })
    .from(financeBankLinkAccounts)
    .where(
      and(
        eq(financeBankLinkAccounts.burrowId, burrowId),
        inArray(
          financeBankLinkAccounts.iban,
          books.map((b) => b.iban),
        ),
      ),
    );
  let earliest: FinanceDate | null | undefined;
  for (const a of linked) {
    // An account the link saw before it was in the books counts as soon as it is: lines for it may come in late.
    const bank = books.find((b) => b.iban === a.iban && b.currency === a.currency);
    if (!bank) continue;
    const linkDay = latest(a.through, a.startDay);
    const upTo = (
      linkDay !== null && linkDay >= endsOn ? linkDay : await coveredUpTo(tx, bank.id, linkDay)
    ) as FinanceDate | null;
    if (upTo !== null && upTo >= endsOn) continue;
    earliest =
      earliest === undefined
        ? upTo
        : earliest === null || upTo === null
          ? null
          : upTo < earliest
            ? upTo
            : earliest;
  }
  return earliest;
}
