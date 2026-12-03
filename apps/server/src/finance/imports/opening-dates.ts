/**
 * The due dates an opening import's file gives its receivables (`finance_opening_item_dates`), which To do and the
 * Inbox read for an imported invoice that has no document of its own.
 *
 * - Each date row names the import it came from, and a read takes only rows of the opening in force: the business's
 *   latest finished opening import with open items. A release that kept no dates may have run a correction after
 *   them; its import is then the one in force and the older dates are never read, so they can't remind.
 * - A chunk writes the file's dates for its range, removes the dates of receivables the file no longer holds or gives
 *   no date for, and counts only what really changed. Such a change moves the import's `openingDatesRevision` on, so
 *   another file's preview made before it is stale (`dependsChanged`), as a journal entry would make it; running the
 *   same dates again changes nothing.
 */
import { and, eq, inArray, ne, type SQL, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import { financeImports, financeOpeningItemDates } from '../../db/schema/index';
import type { PostedItem } from './opening';
import type { ChunkWork } from './work';

type Reader = Db | Tx;

/**
 * The opening import in force for the business of a date row: its latest finished opening import into the books that
 * held open items. A condition on `finance_opening_item_dates`.
 */
export function openingDatesInForce(): SQL {
  return sql`${financeOpeningItemDates.importId} = (
    select fi.id from finance_imports fi
    where fi.admin_id = ${financeOpeningItemDates.adminId}
      and fi.target = 'books'
      and fi.kind in ('opening_csv', 'xaf')
      and fi.status = 'done'
      and coalesce((fi.summary ->> 'openItems')::int, 0) > 0
    order by fi.finished_at desc nulls last, fi.created_at desc, fi.id desc
    limit 1
  )`;
}

/**
 * The opening's due dates as other imports left them, as one number: the highest `openingDatesRevision` of the
 * business's other imports. It changes exactly when another import really changed a date; the import's own changes
 * don't count, as its own journal entries don't (`openingRevision`).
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
 * Makes the stored due dates of a chunk's receivables equal to the file's: a date for each one the file dates, none
 * for one it gives no date or no longer holds (`posted` items of the range the file left out). Returns whether a date
 * really changed; when one did, the import's `openingDatesRevision` moves past every other.
 */
export async function syncOpeningItemDates(
  tx: Tx,
  ctx: ApplyContext,
  adminId: string,
  importId: string,
  receivablesCode: string | null,
  work: Extract<ChunkWork, { type: 'opening' }>,
  posted: ReadonlyMap<string, PostedItem>,
): Promise<boolean> {
  if (!work.items || !receivablesCode) return false;
  const inFile = work.items.figures.filter((f) => f.accountCode === receivablesCode);
  const dated = new Map(inFile.flatMap((f) => (f.dueDate ? [[f.itemRef, f.dueDate] as const] : [])));
  const fileRefs = new Set(inFile.map((f) => f.itemRef));
  const removed = [...posted.values()]
    .filter((p) => p.accountCode === receivablesCode && !fileRefs.has(p.itemRef))
    .map((p) => p.itemRef);
  const refs = [...new Set([...fileRefs, ...removed])];
  if (refs.length === 0) return false;

  const stored = await tx
    .select({ itemRef: financeOpeningItemDates.itemRef, dueDate: financeOpeningItemDates.dueDate })
    .from(financeOpeningItemDates)
    .where(and(eq(financeOpeningItemDates.adminId, adminId), inArray(financeOpeningItemDates.itemRef, refs)));
  const before = new Map(stored.map((r) => [r.itemRef, r.dueDate]));
  const gone = refs.filter((ref) => before.has(ref) && !dated.has(ref));
  const changed = gone.length > 0 || [...dated].some(([ref, due]) => before.get(ref) !== due);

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
        target: [financeOpeningItemDates.adminId, financeOpeningItemDates.itemRef],
        set: { dueDate: sql`excluded.due_date`, importId: sql`excluded.import_id`, updatedAt: ctx.now },
      });
  }
  if (gone.length > 0) {
    await tx
      .delete(financeOpeningItemDates)
      .where(
        and(eq(financeOpeningItemDates.adminId, adminId), inArray(financeOpeningItemDates.itemRef, gone)),
      );
  }
  if (changed) {
    await tx
      .update(financeImports)
      .set({
        openingDatesRevision: sql`(select coalesce(max(other.opening_dates_revision), 0) + 1
          from finance_imports other where other.admin_id = ${adminId})`,
      })
      .where(eq(financeImports.id, importId));
  }
  return changed;
}
