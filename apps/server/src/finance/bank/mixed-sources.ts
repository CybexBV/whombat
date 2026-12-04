/**
 * One bank account's lines from two sources, a statement file and the bank link (docs/architecture/finance.md, “The
 * bank link”), never holding one movement twice. The two can place one movement a day apart: the link files a line under
 * the Brussels day Ponto's booking time falls on, a statement file under the day the bank wrote, and a payment just
 * before or after midnight (or written as midnight in another zone) can sit on 24 November in one and 25 November in the
 * other. Until both carry the bank's own reference for every line there, which says it is one movement whatever its day,
 * the guards here refuse what they can't tell apart, in the preview and again under the lock:
 *
 * - a statement file over days the link covers (from the day after the statement its first day follows, through the
 *   last day it proved: days without lines too) is refused while a line on those days or a day either side of them, on
 *   either side, has no bank reference;
 * - where a file's days and the link's meet (one ends the day before the other starts), a line on one side's last day
 *   and a line on the other's first day with the same amount and no counterparty that tells them apart are refused,
 *   unless both carry a bank reference. That holds for a file that starts the day after the link's last day, one that
 *   ends the day before its first, and the link starting the day after a file.
 */
import type { FinanceDate } from '@whombat/core';
import { addDays } from '@whombat/core/finance';
import { and, asc, eq, gte, inArray, isNotNull, isNull, lte } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeBankLines, financeBankLinkAccounts, financeBankStatements } from '../../db/schema/index';
import { ownReference } from '../formats/camt053';

/** A line as the guard weighs it. */
export interface MixedLine {
  day: FinanceDate;
  amount: number;
  /** The bank's own reference, when the line carries one. */
  bankRef: string | null;
  counterpartyIban: string | null;
}

/** The days the link covers for one account, from the day after what came before it to the last day it proved. */
export interface LinkCover {
  from: FinanceDate;
  to: FinanceDate;
}

type Reader = Db | Tx;

/** The account's statements in day order, each with whether the link brought it (its lines carry the provider's id). */
async function statementsOf(db: Reader, bankAccountId: string) {
  const rows = await db
    .select({
      id: financeBankStatements.id,
      fromDate: financeBankStatements.fromDate,
      toDate: financeBankStatements.toDate,
    })
    .from(financeBankStatements)
    .where(eq(financeBankStatements.bankAccountId, bankAccountId))
    .orderBy(asc(financeBankStatements.fromDate), asc(financeBankStatements.toDate));
  if (rows.length === 0) return [];
  const linked = await db
    .selectDistinct({ statementId: financeBankLines.statementId })
    .from(financeBankLines)
    .where(
      and(
        eq(financeBankLines.bankAccountId, bankAccountId),
        inArray(
          financeBankLines.statementId,
          rows.map((r) => r.id),
        ),
        isNotNull(financeBankLines.providerTxId),
      ),
    );
  const byLink = new Set(linked.map((l) => l.statementId));
  return rows.map((r) => ({ ...r, linked: byLink.has(r.id) }));
}

/**
 * The days the link covers for a bank account: null when it brought no day in. From the day after the later of the
 * last statement a file brought before the link's first day and the day the link started from (or its first day
 * without either), through the last day it brought or proved settled. A file of older days imported after a start
 * leaves the start where it was: the days between come from a file too.
 */
export async function linkCover(
  db: Reader,
  burrowId: string,
  account: { id: string; iban: string; currency: string },
): Promise<LinkCover | null> {
  const all = await statementsOf(db, account.id);
  const linked = all.filter((s) => s.linked);
  const first = linked[0];
  if (!first) return null;
  const files = all.filter((s) => !s.linked && s.toDate < first.fromDate);
  const rows = await db
    .select({ through: financeBankLinkAccounts.through, startDay: financeBankLinkAccounts.startDay })
    .from(financeBankLinkAccounts)
    .where(
      and(
        eq(financeBankLinkAccounts.burrowId, burrowId),
        eq(financeBankLinkAccounts.iban, account.iban),
        eq(financeBankLinkAccounts.currency, account.currency),
      ),
    );
  const before = files
    .map((s) => s.toDate)
    .sort()
    .at(-1);
  const start = rows
    .flatMap((r) => (r.startDay && r.startDay < first.fromDate ? [r.startDay] : []))
    .sort()[0];
  const after = before && start ? (before > start ? before : start) : (before ?? start);
  const from = after ? addDays(after, 1) : first.fromDate;
  const lastLinked = linked
    .map((s) => s.toDate)
    .sort()
    .at(-1) as FinanceDate;
  const proved = rows
    .flatMap((r) => (r.through ? [r.through] : []))
    .sort()
    .at(-1);
  return { from, to: proved && proved > lastLinked ? proved : lastLinked };
}

/** The link's lines (or a file's) stored for an account on the days `from`…`to`. */
export async function storedLinesOn(
  db: Reader,
  bankAccountId: string,
  from: FinanceDate,
  to: FinanceDate,
  source: 'link' | 'file',
): Promise<MixedLine[]> {
  if (from > to) return [];
  const rows = await db
    .select({
      day: financeBankLines.bookingDate,
      amount: financeBankLines.amount,
      bankRef: financeBankLines.bankRef,
      counterpartyIban: financeBankLines.counterpartyIban,
    })
    .from(financeBankLines)
    .where(
      and(
        eq(financeBankLines.bankAccountId, bankAccountId),
        gte(financeBankLines.bookingDate, from),
        lte(financeBankLines.bookingDate, to),
        source === 'link' ? isNotNull(financeBankLines.providerTxId) : isNull(financeBankLines.providerTxId),
      ),
    );
  return rows.map((r) => ({ ...r, bankRef: ownReference(r.bankRef) }));
}

/** Two lines a day apart that may be one movement: the same amount, and no counterparty that tells them apart. */
function mayBeOne(a: MixedLine, b: MixedLine): boolean {
  if (a.amount !== b.amount) return false;
  if (a.bankRef && b.bankRef) return false;
  return !a.counterpartyIban || !b.counterpartyIban || a.counterpartyIban === b.counterpartyIban;
}

/** Whether lines on one side's last day and the other's first day may be one movement. */
export function meetUnclear(last: readonly MixedLine[], first: readonly MixedLine[]): boolean {
  return last.some((a) => first.some((b) => mayBeOne(a, b)));
}

/**
 * Whether a statement file's statement (its days and lines) can't be told apart from what the link brought: its days
 * overlap the link's while a line there on either side has no bank reference, or it meets the link's days with a line
 * that may be one of the link's a day away. Pure.
 */
export function fileAgainstLink(
  file: { fromDate: FinanceDate; toDate: FinanceDate; lines: readonly MixedLine[] },
  cover: LinkCover,
  linkLines: readonly MixedLine[],
): boolean {
  const from = file.fromDate > cover.from ? file.fromDate : cover.from;
  const to = file.toDate < cover.to ? file.toDate : cover.to;
  if (from <= to) {
    // A day either side counts too: a movement on the shared days' edge can sit across it in the other source.
    const near = (l: MixedLine) => l.day >= addDays(from, -1) && l.day <= addDays(to, 1);
    return [...file.lines.filter(near), ...linkLines.filter(near)].some((l) => !l.bankRef);
  }
  const on = (lines: readonly MixedLine[], day: FinanceDate) => lines.filter((l) => l.day === day);
  if (file.fromDate === addDays(cover.to, 1))
    return meetUnclear(on(linkLines, cover.to), on(file.lines, file.fromDate));
  if (file.toDate === addDays(cover.from, -1))
    return meetUnclear(on(file.lines, file.toDate), on(linkLines, cover.from));
  return false;
}

/**
 * The guard for one statement of a file, read from the books (`fileAgainstLink`): true when it must be refused. Run in
 * the preview and again under the lock when its chunk is stored.
 */
export async function fileMeetsLink(
  db: Reader,
  burrowId: string,
  account: { id: string; iban: string; currency: string },
  file: { fromDate: FinanceDate; toDate: FinanceDate; lines: readonly MixedLine[] },
): Promise<boolean> {
  const cover = await linkCover(db, burrowId, account);
  if (!cover) return false;
  const lo = addDays(file.fromDate, -1) > cover.from ? addDays(file.fromDate, -1) : cover.from;
  const hi = addDays(file.toDate, 1) < cover.to ? addDays(file.toDate, 1) : cover.to;
  if (lo > hi) return false;
  const linkLines = await storedLinesOn(db, account.id, lo, hi, 'link');
  return fileAgainstLink(file, cover, linkLines);
}

/**
 * The guard for the link's first day after a statement file: true when a line on that day may be one the file holds
 * on its last days, `fileFrom`…`fileTo` (`meetUnclear`): its last whole day, and the day it names as its end when it
 * ends at the midnight that starts it. The reader weighs it before the bank's balance (`../bank-link/settle.ts`), and
 * the store again under the lock.
 */
export async function linkMeetsFile(
  db: Reader,
  bankAccountId: string,
  [fileFrom, fileTo]: [FinanceDate, FinanceDate],
  linkFirstDay: readonly MixedLine[],
): Promise<boolean> {
  if (linkFirstDay.length === 0) return false;
  const fileLines = await storedLinesOn(db, bankAccountId, fileFrom, fileTo, 'file');
  return meetUnclear(fileLines, linkFirstDay);
}

/** Whether the account's statement that ends on `day` (the one the link starts after) came from a file. */
export async function fileEndsOn(db: Reader, bankAccountId: string, day: FinanceDate): Promise<boolean> {
  const rows = await statementsOf(db, bankAccountId);
  return rows.some((s) => s.toDate === day && !s.linked);
}
