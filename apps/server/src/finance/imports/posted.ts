/**
 * What opening imports posted for a day, which the next import of that day's opening balance is compared with
 * (`opening.ts`): what the books hold from them effective on that day, which is the entries an import posted as an
 * opening balance on that day and the reversals of them dated that day. A reversal dated later is a movement of its own
 * month, as any other entry of that month: counting it would make the opening that later month's, and a new file for
 * the day would post its figures again underneath. An opening booking the owner made by hand isn't an import's, so an
 * import never takes it back. Reads only; with a transaction inside a chunk, with the database for a preview.
 */
import { and, eq, inArray, isNotNull, lte, ne, or, type SQL, sql } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { financeAccounts, financeEntries, financeLines } from '../../db/schema/index';
import { exactCents } from '../reports/balances';
import type { PostedItem } from './opening';
import type { ItemKey } from './ranges';

function openingEntries(db: Db, adminId: string, date: string) {
  return db
    .select({ id: financeEntries.id })
    .from(financeEntries)
    .where(
      and(
        eq(financeEntries.adminId, adminId),
        eq(financeEntries.kind, 'opening'),
        isNotNull(financeEntries.importId),
        eq(financeEntries.entryDate, date),
      ),
    );
}

/**
 * A reversal of one of the day's opening entries that counts on the day: one dated on it (or, were it allowed, earlier).
 */
function reversalOnTheDay(db: Db, adminId: string, date: string): SQL {
  return and(
    inArray(financeEntries.reversesEntryId, openingEntries(db, adminId, date)),
    lte(financeEntries.entryDate, date),
  ) as SQL;
}

function postedLines(db: Db, adminId: string, date: string): SQL {
  return and(
    eq(financeLines.adminId, adminId),
    or(inArray(financeLines.entryId, openingEntries(db, adminId, date)), reversalOnTheDay(db, adminId, date)),
  ) as SQL;
}

const code = sql`${financeAccounts.code} collate "C"`;
const ref = sql`${financeLines.itemRef} collate "C"`;

/** Per account (without the opening-balance account), what opening imports posted on the day: debit positive. */
export async function postedBalances(
  db: Db,
  adminId: string,
  date: string,
  openingAccountId: string | null,
  range: { lo: string | null; hi: string | null },
): Promise<Map<string, number>> {
  const rows = await db
    .select({
      code: financeAccounts.code,
      amount: sql<string>`sum(${financeLines.debit} - ${financeLines.credit})::text`,
    })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .where(
      and(
        postedLines(db, adminId, date),
        ...(openingAccountId ? [ne(financeLines.accountId, openingAccountId)] : []),
        ...(range.lo !== null ? [sql`${code} >= ${range.lo}`] : []),
        ...(range.hi !== null ? [sql`${code} < ${range.hi}`] : []),
      ),
    )
    .groupBy(financeAccounts.code);
  // A sum past what a number holds to the cent is refused (`too_large`), never rounded into the next difference.
  return new Map(
    rows.map((r) => [r.code, exactCents(r.amount)]).filter(([, amount]) => amount !== 0) as [
      string,
      number,
    ][],
  );
}

/** Per open item (account and reference), what opening imports posted on the day: debit positive. */
export async function postedItems(
  db: Db,
  adminId: string,
  date: string,
  range: { lo: ItemKey | null; hi: ItemKey | null },
): Promise<Map<string, PostedItem>> {
  const after = (k: ItemKey) =>
    sql`(${code} > ${k.code} or (${financeAccounts.code} = ${k.code} and ${ref} >= ${k.ref}))`;
  const before = (k: ItemKey) =>
    sql`(${code} < ${k.code} or (${financeAccounts.code} = ${k.code} and ${ref} < ${k.ref}))`;
  const rows = await db
    .select({
      code: financeAccounts.code,
      itemRef: financeLines.itemRef,
      counterpartyId: sql<string | null>`min(${financeLines.counterpartyId})`,
      amount: sql<string>`sum(${financeLines.debit} - ${financeLines.credit})::text`,
    })
    .from(financeLines)
    .innerJoin(financeEntries, eq(financeEntries.id, financeLines.entryId))
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .where(
      and(
        postedLines(db, adminId, date),
        isNotNull(financeLines.itemRef),
        ...(range.lo ? [after(range.lo)] : []),
        ...(range.hi ? [before(range.hi)] : []),
      ),
    )
    .groupBy(financeAccounts.code, financeLines.itemRef);
  const out = new Map<string, PostedItem>();
  for (const r of rows) {
    const amount = exactCents(r.amount);
    if (amount === 0 || !r.itemRef) continue;
    out.set(`${r.code}\u0000${r.itemRef}`, {
      accountCode: r.code,
      itemRef: r.itemRef,
      counterpartyId: r.counterpartyId,
      amount,
    });
  }
  return out;
}

/**
 * The opening of a day as other imports and the owner left it, as one number: the highest entry number among the
 * opening entries other imports posted on that day and the reversals of any import's opening entries of it dated that
 * day (the entries the comparison reads). The journal only grows, so the number changes exactly when one of those
 * comes in; a reversal dated later changes nothing the comparison reads. An import compares a file with what
 * imports posted for the day; its preview keeps this number, and running it and each chunk need it unchanged, so a
 * file is never posted against figures other than the ones its preview showed. Its own entries (`importId`) don't
 * count: they are the ones it makes equal to the file.
 */
export async function openingRevision(
  db: Db,
  adminId: string,
  date: string,
  importId: string | null,
): Promise<number> {
  const [row] = await db
    .select({ revision: sql<number>`coalesce(max(${financeEntries.number}), 0)::int` })
    .from(financeEntries)
    .where(
      and(
        eq(financeEntries.adminId, adminId),
        or(
          and(
            eq(financeEntries.kind, 'opening'),
            isNotNull(financeEntries.importId),
            eq(financeEntries.entryDate, date),
            ...(importId ? [ne(financeEntries.importId, importId)] : []),
          ),
          reversalOnTheDay(db, adminId, date),
        ),
      ),
    );
  return row?.revision ?? 0;
}

/**
 * The imports whose opening entries for the day `importId`'s entries corrected: those with an entry posted before the
 * last of `importId`'s, which the day still holds, so not one reversed on the day itself (an entry reversed later is
 * still part of the day). Read from the journal, so a run of it that posted a difference keeps what it corrected, and
 * a run that posted nothing names nothing new: an import that came in after its entries corrected them, not the other
 * way round.
 */
export async function otherOpeningImports(
  db: Db,
  adminId: string,
  date: string,
  importId: string,
): Promise<string[]> {
  const rows = await db
    .selectDistinct({ importId: financeEntries.importId })
    .from(financeEntries)
    .where(
      and(
        eq(financeEntries.adminId, adminId),
        eq(financeEntries.kind, 'opening'),
        eq(financeEntries.entryDate, date),
        isNotNull(financeEntries.importId),
        ne(financeEntries.importId, importId),
        sql`${financeEntries.number} < (
          select max(own.number) from finance_entries own
          where own.admin_id = ${adminId} and own.import_id = ${importId}
        )`,
        sql`not exists (
          select 1 from finance_entries reversal
          where reversal.reverses_entry_id = ${financeEntries.id} and reversal.entry_date <= ${date}
        )`,
      ),
    );
  return rows.flatMap((r) => (r.importId ? [r.importId] : [])).sort();
}
