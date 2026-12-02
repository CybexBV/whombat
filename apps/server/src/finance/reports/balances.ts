/**
 * Balances from the journal (docs/architecture/finance.md): the trial balance over a span of days and one account's
 * general ledger with its running balance. Everything is read from `finance_lines`, whatever the ledger of record.
 *
 * Balances are signed, debit positive. Balance sheet accounts carry every line since the books began. Revenue and
 * expense accounts start each fiscal year at zero; what they came to in earlier years counts on the retained earnings
 * account instead, so the opening balances still add up to zero without a year-end entry. A trial balance covers one
 * fiscal year, and is refused while earlier years' result has no retained earnings account to go to.
 *
 * Sums stay exact: one past what a number holds to the cent is refused, never rounded. Each report reads in one
 * snapshot (`inSnapshot`), so a posting or a chart change that lands while it reads is in all of it or in none.
 */
import type { FinanceAccount, LedgerRow, TrialBalance, TrialBalanceRow } from '@whombat/core';
import { addDays, addMinor, dateOf, MoneyRangeError, sumMinor } from '@whombat/core/finance';
import { and, asc, eq, gte, lte, type SQL, sql } from 'drizzle-orm';
import { PgTransaction } from 'drizzle-orm/pg-core';
import type { Database, Db, Tx } from '../../db/client';
import { financeAccounts, financeEntries, financeLines } from '../../db/schema/index';
import { badRequest } from '../../lib/errors';
import { fiscalYearOf } from '../dates';
import { financeError } from '../module';
import { type AccountRow, type AdministrationRow, toFinanceAccount } from '../views';

type Reader = Db | Tx;

/**
 * Runs a report's reads in one snapshot: on the pool in a repeatable-read, read-only transaction of their own; given a
 * transaction (a command's, which holds the burrow's lock, or a snapshot already open), in that one.
 */
export function inSnapshot<T>(db: Reader, read: (tx: Reader) => Promise<T>): Promise<T> {
  if (db instanceof PgTransaction) return read(db);
  return (db as Database).transaction((tx) => read(tx), {
    isolationLevel: 'repeatable read',
    accessMode: 'read only',
  });
}

function tooLarge(): never {
  throw financeError('too_large', 'These figures add up past what Whombat counts to the cent.');
}

/** A sum from the database as a number, only while the number holds it to the cent. */
export function exactCents(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(n)) tooLarge();
  return n;
}

/** Arithmetic on sums that refuses, rather than rounds, past the exact range. */
export function exact<T>(work: () => T): T {
  try {
    return work();
  } catch (err) {
    if (err instanceof MoneyRangeError) tooLarge();
    throw err;
  }
}

/** The first day of the fiscal year a day falls in. */
export function fiscalYearStart(day: string, startMonth: number): string {
  return dateOf(fiscalYearOf(day, startMonth), startMonth, 1) as string;
}

export interface AccountMovement {
  account: AccountRow;
  /** The balance before `from`. */
  opening: number;
  /** Debits and credits from `from` through `to`. */
  debit: number;
  credit: number;
  closing: number;
}

/**
 * Every account of an administration with its opening balance before `from` and its movement from `from` through
 * `to` (see the header for what an opening is), in code order. Revenue and expense count from the start of the fiscal
 * year `yearOf` falls in (`from`'s unless said).
 */
export async function accountMovements(
  db: Reader,
  administration: Pick<AdministrationRow, 'id' | 'fiscalYearStartMonth'>,
  from: string,
  to: string,
  yearOf: string = from,
): Promise<AccountMovement[]> {
  return (await movementsAndResult(db, administration, from, to, yearOf)).movements;
}

/**
 * `accountMovements`, and earlier years' result when the chart has no retained earnings account for it (zero when it
 * has one, or when there is none).
 */
async function movementsAndResult(
  db: Reader,
  administration: Pick<AdministrationRow, 'id' | 'fiscalYearStartMonth'>,
  from: string,
  to: string,
  yearOf: string,
): Promise<{ movements: AccountMovement[]; unplacedResult: number }> {
  const yearStart = fiscalYearStart(yearOf, administration.fiscalYearStartMonth);
  const date = financeEntries.entryDate;
  const result = sql`${financeAccounts.type} in ('revenue', 'expense')`;
  const sums = await db
    .select({
      accountId: financeLines.accountId,
      // Sums come as numerics, turned into numbers only while they hold every cent.
      opening:
        sql<number>`coalesce(sum(case when ${date} < ${from} and (not ${result} or ${date} >= ${yearStart})
        then ${financeLines.debit} - ${financeLines.credit} else 0 end), 0)`.mapWith(exactCents),
      earlier: sql<number>`coalesce(sum(case when ${date} < ${yearStart} and ${result}
        then ${financeLines.debit} - ${financeLines.credit} else 0 end), 0)`.mapWith(exactCents),
      debit:
        sql<number>`coalesce(sum(case when ${date} >= ${from} then ${financeLines.debit} else 0 end), 0)`.mapWith(
          exactCents,
        ),
      credit:
        sql<number>`coalesce(sum(case when ${date} >= ${from} then ${financeLines.credit} else 0 end), 0)`.mapWith(
          exactCents,
        ),
    })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .where(and(eq(financeLines.adminId, administration.id), lte(date, to)))
    .groupBy(financeLines.accountId);
  const accounts = await db
    .select()
    .from(financeAccounts)
    .where(eq(financeAccounts.adminId, administration.id))
    .orderBy(asc(financeAccounts.code));
  const byAccount = new Map(sums.map((s) => [s.accountId, s]));
  const earlierResult = exact(() => sumMinor(sums.map((s) => s.earlier)));
  const retained = accounts.find((a) => a.role === 'retained_earnings');
  const movements = accounts.map((account) => {
    const s = byAccount.get(account.id);
    const debit = s?.debit ?? 0;
    const credit = s?.credit ?? 0;
    return exact(() => {
      const opening = addMinor(s?.opening ?? 0, account.id === retained?.id ? earlierResult : 0);
      return { account, opening, debit, credit, closing: addMinor(opening, debit, -credit) };
    });
  });
  return { movements, unplacedResult: retained ? 0 : earlierResult };
}

/** Each account's balance at the end of a day (the closing of a movement that starts that day). */
export async function balancesAt(
  db: Reader,
  administration: Pick<AdministrationRow, 'id' | 'fiscalYearStartMonth'>,
  day: string,
): Promise<AccountMovement[]> {
  // The year is the day's own: on the last day of a fiscal year its revenue and expense are still there.
  return accountMovements(db, administration, addDays(day, 1), day, day);
}

/** A movement as the trial balance shows it. */
export function toRow(m: AccountMovement): TrialBalanceRow {
  return {
    accountId: m.account.id,
    code: m.account.code,
    name: m.account.name,
    type: m.account.type,
    rgsCode: m.account.rgsCode,
    opening: m.opening,
    debit: m.debit,
    credit: m.credit,
    closing: m.closing,
  };
}

/**
 * The trial balance: every account with an opening balance or a movement in the span. The span lies in one fiscal
 * year: across a year's start, the revenue and expense of two years would run together and the first year's result
 * would never reach retained earnings.
 */
export async function trialBalance(
  db: Reader,
  administration: AdministrationRow,
  from: string,
  to: string,
): Promise<TrialBalance> {
  if (fiscalYearStart(to, administration.fiscalYearStartMonth) > from)
    throw badRequest(
      'A trial balance covers days of one fiscal year: choose a span that doesn’t cross its start.',
    );
  // The sums and the accounts they are shown under come from the same moment.
  const { movements, unplacedResult } = await inSnapshot(db, (tx) =>
    movementsAndResult(tx, administration, from, to, from),
  );
  if (unplacedResult !== 0)
    throw financeError(
      'no_retained_earnings',
      'Earlier years’ result has no account to go to: give an equity account the retained earnings role first.',
    );
  const rows = movements.filter((m) => m.opening !== 0 || m.debit !== 0 || m.credit !== 0);
  return {
    administrationId: administration.id,
    from,
    to,
    rows: rows.map(toRow),
    totals: exact(() => ({
      debit: sumMinor(rows.map((m) => m.debit)),
      credit: sumMinor(rows.map((m) => m.credit)),
    })),
  };
}

export interface LedgerPage {
  account: FinanceAccount;
  opening: number;
  rows: (LedgerRow & { entryDescription: string })[];
  nextCursor: string | null;
}

/** A place in a ledger: `date|number|line`. */
function parseCursor(cursor: string | undefined): { date: string; number: number; line: number } | null {
  const m = cursor ? /^(\d{4}-\d{2}-\d{2})\|(\d+)\|(\d+)$/.exec(cursor) : null;
  return m ? { date: m[1] as string, number: Number(m[2]), line: Number(m[3]) } : null;
}

/**
 * One account's lines from `from` through `to` in date and entry order, with the balance after each, a page at a
 * time. A revenue or expense account's balance starts again at zero on each fiscal year's first day. `dossierOf` names
 * the dossier behind an entry, for the click-through. The opening, the sum up to the cursor and the page's lines are
 * read in one snapshot, so the balances always add up.
 */
export async function generalLedger(
  db: Reader,
  administration: AdministrationRow,
  account: AccountRow,
  query: { from: string; to: string; cursor?: string; limit: number },
  dossierOf: (snapshot: Reader, entryIds: string[]) => Promise<Map<string, string>>,
): Promise<LedgerPage> {
  return inSnapshot(db, (tx) => ledgerPage(tx, administration, account, query, dossierOf));
}

async function ledgerPage(
  db: Reader,
  administration: AdministrationRow,
  account: AccountRow,
  query: { from: string; to: string; cursor?: string; limit: number },
  dossierOf: (snapshot: Reader, entryIds: string[]) => Promise<Map<string, string>>,
): Promise<LedgerPage> {
  const movements = await accountMovements(db, administration, query.from, query.from);
  const opening = movements.find((m) => m.account.id === account.id)?.opening ?? 0;
  const at = parseCursor(query.cursor);
  // Revenue and expense start each fiscal year at zero, as in the trial balance: a ledger across a year's start begins
  // their balance again on its first day, so last year's result is never carried into this year's running total.
  const resets = account.type === 'revenue' || account.type === 'expense';
  const yearOf = (day: string) => fiscalYearStart(day, administration.fiscalYearStartMonth);
  // A page that starts in a later year than `from` counts its balance from that year's first day, without the opening.
  const since = resets && at && yearOf(at.date) > query.from ? yearOf(at.date) : null;
  const order = sql`(${financeEntries.entryDate}, ${financeEntries.number}, ${financeLines.lineNo})`;
  const inSpan: SQL[] = [
    eq(financeLines.accountId, account.id),
    gte(financeEntries.entryDate, query.from),
    lte(financeEntries.entryDate, query.to),
  ];
  const [before] = at
    ? await db
        .select({
          sum: sql<number>`coalesce(sum(${financeLines.debit} - ${financeLines.credit}), 0)`.mapWith(
            exactCents,
          ),
        })
        .from(financeLines)
        .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
        .where(
          and(
            ...inSpan,
            sql`${order} <= (${at.date}::date, ${at.number}, ${at.line})`,
            ...(since ? [gte(financeEntries.entryDate, since)] : []),
          ),
        )
    : [{ sum: 0 }];
  const lines = await db
    .select({
      lineId: financeLines.id,
      lineNo: financeLines.lineNo,
      entryId: financeEntries.id,
      entryNumber: financeEntries.number,
      entryDate: financeEntries.entryDate,
      entryDescription: financeEntries.description,
      description: financeLines.description,
      debit: financeLines.debit,
      credit: financeLines.credit,
      documentId: financeLines.documentId,
      bankLineId: financeLines.bankLineId,
    })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .where(and(...inSpan, ...(at ? [sql`${order} > (${at.date}::date, ${at.number}, ${at.line})`] : [])))
    .orderBy(asc(financeEntries.entryDate), asc(financeEntries.number), asc(financeLines.lineNo))
    .limit(query.limit + 1);
  const page = lines.slice(0, query.limit);
  // The rows' dossiers from the same snapshot as the rows.
  const dossiers = await dossierOf(db, [...new Set(page.map((l) => l.entryId))]);
  let balance = exact(() => addMinor(since ? 0 : opening, before?.sum ?? 0));
  let year = yearOf(at?.date ?? query.from);
  const rows = page.map((l) => {
    if (resets && yearOf(l.entryDate) !== year) {
      year = yearOf(l.entryDate);
      balance = 0;
    }
    balance = exact(() => addMinor(balance, l.debit, -l.credit));
    return {
      entryId: l.entryId,
      entryNumber: l.entryNumber,
      entryDate: l.entryDate,
      lineId: l.lineId,
      description: l.description || l.entryDescription,
      entryDescription: l.entryDescription,
      debit: l.debit,
      credit: l.credit,
      balance,
      documentId: l.documentId,
      dossierId: dossiers.get(l.entryId) ?? null,
      bankLineId: l.bankLineId,
    };
  });
  const last = page.at(-1);
  return {
    account: toFinanceAccount(account),
    opening,
    rows,
    nextCursor:
      lines.length > query.limit && last ? `${last.entryDate}|${last.entryNumber}|${last.lineNo}` : null,
  };
}
