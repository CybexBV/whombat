/**
 * The due dates an opening import's file gives its receivables (`finance_opening_item_dates`), which To do and the
 * Inbox read for an imported invoice that has no document of its own.
 *
 * - Each import keeps its own dates (`import_id`), and a read takes only those of the opening in force, the business's
 *   latest finished opening import with open items, once this release finished it (its `openingDatesRevision` is
 *   set). A release that kept no dates may have run or finished a correction after them; its import is then the one
 *   in force and no dates are read, neither the older ones nor the part of its own this release staged: a partial set
 *   would leave a real reminder out.
 * - A chunk writes the file's dates for its range under its own import, so while an import runs, and after it stopped
 *   or failed, the finished opening's dates are the ones read: an unfinished correction never hides a real reminder.
 *   A runner going on with an import stages the ranges written before again (`financeStageOpeningDates`): a release
 *   that kept no dates may have written them, and the set is read only whole.
 * - When an import holding open items finishes, it is the opening in force: in that transaction its dates become the
 *   ones read and the other finished imports' dates go. When they differ from the dates in force before, the import's
 *   `openingDatesRevision` moves on, so another file's preview made before it is stale (`dependsChanged`), as a journal
 *   entry would make it; running the same dates again takes the revision there is.
 */
import { and, eq, inArray, ne, type SQL, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import { financeImports, financeOpeningItemDates } from '../../db/schema/index';
import type { PostedItem } from './opening';
import type { ChunkWork } from './work';

type Reader = Db | Tx;

/** The latest finished opening import into the books that held open items, of the business `admin` names. */
const latestOpeningWithItems = (admin: SQL | string, except: SQL) => sql`(
    select fi.id from finance_imports fi
    where fi.admin_id = ${admin}
      and fi.target = 'books'
      and fi.kind in ('opening_csv', 'xaf')
      and fi.status = 'done'
      and coalesce((fi.summary ->> 'openItems')::int, 0) > 0
      ${except}
    order by fi.finished_at desc nulls last, fi.created_at desc, fi.id desc
    limit 1
  )`;

/** Whether this release finished an import and so made its due dates a whole set (`openingDatesRevision`). */
const published = (importId: SQL | string) => sql`exists (
    select 1 from finance_imports pub where pub.id = ${importId} and pub.opening_dates_revision is not null
  )`;

/**
 * The opening import in force for the business of a date row: its latest finished opening import into the books that
 * held open items, when this release finished it. A condition on `finance_opening_item_dates`.
 */
export function openingDatesInForce(): SQL {
  return sql`(${financeOpeningItemDates.importId} = ${latestOpeningWithItems(sql`${financeOpeningItemDates.adminId}`, sql``)}
    and ${published(sql`${financeOpeningItemDates.importId}`)})`;
}

/**
 * The business's opening import in force whose dates are read, leaving out `importId`; null when there is none, or
 * when a release that kept no dates finished it.
 */
async function openingInForce(db: Reader, adminId: string, importId: string): Promise<string | null> {
  const rows = await db.execute<{ id: string | null }>(
    sql`select inforce.id from (select ${latestOpeningWithItems(adminId, sql`and fi.id <> ${importId}`)} as id) inforce
      where ${published(sql`inforce.id`)}`,
  );
  return rows[0]?.id ?? null;
}

/**
 * The opening's due dates as other imports left them, as one number: the highest `openingDatesRevision` of the
 * business's other imports. It changes exactly when another import really changed the dates read; the import's own
 * changes don't count, as its own journal entries don't (`openingRevision`).
 */
export async function openingDatesRevision(
  db: Reader,
  adminId: string,
  importId: string | null,
): Promise<number> {
  const [row] = await db
    .select({ revision: sql<number>`coalesce(max(${financeImports.openingDatesRevision}), 0)::int` })
    .from(financeImports)
    .where(and(eq(financeImports.adminId, adminId), ...(importId ? [ne(financeImports.id, importId)] : [])));
  return row?.revision ?? 0;
}

/**
 * Keeps the file's due dates of a chunk's receivables under the import: a date for each one the file dates, none for
 * one it gives no date or no longer holds (`posted` items of the range the file left out), which an earlier try of the
 * same import may have kept. Nobody reads them until the import finishes (`switchOpeningItemDates`).
 */
export async function stageOpeningItemDates(
  tx: Tx,
  ctx: ApplyContext,
  adminId: string,
  importId: string,
  receivablesCode: string | null,
  work: Extract<ChunkWork, { type: 'opening' }>,
  posted: ReadonlyMap<string, PostedItem>,
): Promise<void> {
  if (!work.items || !receivablesCode) return;
  const inFile = work.items.figures.filter((f) => f.accountCode === receivablesCode);
  const dated = new Map(inFile.flatMap((f) => (f.dueDate ? [[f.itemRef, f.dueDate] as const] : [])));
  const inRange = [
    ...inFile.map((f) => f.itemRef),
    ...[...posted.values()].filter((p) => p.accountCode === receivablesCode).map((p) => p.itemRef),
  ];
  const undated = [...new Set(inRange)].filter((ref) => !dated.has(ref));

  if (dated.size > 0) {
    await tx
      .insert(financeOpeningItemDates)
      .values(
        [...dated].map(([itemRef, dueDate]) => ({
          burrowId: ctx.burrow.id,
          adminId,
          itemRef,
          dueDate,
          importId,
          updatedAt: ctx.now,
        })),
      )
      .onConflictDoUpdate({
        target: [financeOpeningItemDates.importId, financeOpeningItemDates.itemRef],
        set: { dueDate: sql`excluded.due_date`, updatedAt: ctx.now },
      });
  }
  if (undated.length > 0) {
    await tx
      .delete(financeOpeningItemDates)
      .where(
        and(
          eq(financeOpeningItemDates.importId, importId),
          inArray(financeOpeningItemDates.itemRef, undated),
        ),
      );
  }
}

/**
 * Makes a finishing opening import's dates the ones read, in its finish transaction: call it before the import is
 * marked done (to find the opening in force until now) and act on the answer once it is, holding open items. Returns
 * `apply`, which drops the other finished imports' dates (an import that still runs keeps its own: it goes on from
 * them) and sets the import's `openingDatesRevision`, which makes its set the one read: past every other when the
 * dates read change, else the highest there is. `apply` returns whether they changed.
 */
export async function switchOpeningItemDates(
  tx: Tx,
  adminId: string,
  importId: string,
): Promise<{ apply: () => Promise<boolean> }> {
  const before = await openingInForce(tx, adminId, importId);
  return {
    apply: async () => {
      const rows = await tx
        .select({
          importId: financeOpeningItemDates.importId,
          itemRef: financeOpeningItemDates.itemRef,
          dueDate: financeOpeningItemDates.dueDate,
        })
        .from(financeOpeningItemDates)
        .where(
          and(
            eq(financeOpeningItemDates.adminId, adminId),
            inArray(financeOpeningItemDates.importId, before ? [importId, before] : [importId]),
          ),
        );
      const mine = new Map(rows.filter((r) => r.importId === importId).map((r) => [r.itemRef, r.dueDate]));
      const was = new Map(rows.filter((r) => r.importId !== importId).map((r) => [r.itemRef, r.dueDate]));
      const changed = mine.size !== was.size || [...mine].some(([ref, due]) => was.get(ref) !== due);
      await tx.delete(financeOpeningItemDates).where(
        and(
          eq(financeOpeningItemDates.adminId, adminId),
          ne(financeOpeningItemDates.importId, importId),
          sql`${financeOpeningItemDates.importId} not in (
            select fi.id from finance_imports fi where fi.admin_id = ${adminId} and fi.status = 'running'
          )`,
        ),
      );
      await tx
        .update(financeImports)
        .set({
          openingDatesRevision: sql`(select coalesce(max(other.opening_dates_revision), 0) + ${changed ? 1 : 0}
            from finance_imports other where other.admin_id = ${adminId})`,
        })
        .where(eq(financeImports.id, importId));
      return changed;
    },
  };
}
