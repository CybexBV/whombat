/**
 * One bank line, one receipt: a receipt added to a line (*Add receipt*) holds it on its facts (`receipt.bankLineId`),
 * also before its payment is drafted. Only a live receipt holds a line: one set aside (*Not an invoice*, *Private*), a
 * duplicate or one that can't be read doesn't. The hold ends, under the line's lock, when the line is set aside, booked
 * or paired with something else, and when the receipt's own draft is rejected; every way of putting something on the
 * line checks it (a new file, a receipt or invoice picked from a list, To do's pointer) and a refusal names the holder
 * (docs/decisions/finance.md, receipts with their payment).
 */
import { and, eq, inArray, ne, notInArray, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import { financeBankLines, financeDossiers } from '../../db/schema/index';
import { publishFinanceChanged } from '../module';
import { receiptRefusal } from './refusals';

type Reader = Pick<Db | Tx, 'select'>;

/** Statuses of a receipt that holds no line: set aside, a duplicate, or unreadable. */
const NOT_LIVE = ['not_invoice', 'duplicate', 'error'];

/** The receipt that holds a line, as a refusal names it. */
export interface LineHolder {
  dossierId: string;
  shop: string | null;
  date: string | null;
}

/** The live receipts that hold these lines (other than `except`), by line. */
export async function lineHolders(
  db: Reader,
  burrowId: string,
  lineIds: readonly string[],
  except: string | null = null,
): Promise<Map<string, LineHolder>> {
  if (lineIds.length === 0) return new Map();
  const line = sql<string>`${financeDossiers.receipt} ->> 'bankLineId'`;
  const rows = await db
    .select({
      lineId: line,
      dossierId: financeDossiers.id,
      shop: sql<string | null>`${financeDossiers.fields} -> 'supplier' ->> 'name'`,
      date: sql<string | null>`${financeDossiers.fields} ->> 'issueDate'`,
    })
    .from(financeDossiers)
    .where(
      and(
        eq(financeDossiers.burrowId, burrowId),
        eq(financeDossiers.kind, 'receipt'),
        notInArray(financeDossiers.status, NOT_LIVE),
        inArray(line, [...lineIds]),
        ...(except ? [ne(financeDossiers.id, except)] : []),
      ),
    )
    .orderBy(financeDossiers.createdAt, financeDossiers.id);
  const out = new Map<string, LineHolder>();
  for (const r of rows)
    if (!out.has(r.lineId)) out.set(r.lineId, { dossierId: r.dossierId, shop: r.shop, date: r.date });
  return out;
}

/** The live receipt that holds the line, other than `except`; null when none does. */
export async function lineHolder(
  db: Reader,
  burrowId: string,
  lineId: string,
  except: string | null,
): Promise<LineHolder | null> {
  return (await lineHolders(db, burrowId, [lineId], except)).get(lineId) ?? null;
}

/** The refusal of a second receipt or item on a held line: it names the receipt that holds it, to open it. */
export function heldRefusal(holder: LineHolder) {
  return receiptRefusal('line_has_receipt', {
    holder: { dossierId: holder.dossierId, shop: holder.shop, date: holder.date },
  });
}

/** Whether a line a receipt was added to can still pay it: not booked, nor set aside. */
export async function lineStillOpen(db: Reader, lineId: string): Promise<boolean> {
  const [line] = await db
    .select({ status: financeBankLines.status })
    .from(financeBankLines)
    .where(eq(financeBankLines.id, lineId));
  return line?.status === 'new' || line?.status === 'proposed';
}

/**
 * The receipts that hold a line let it go (their facts lose it): the line was set aside, booked or paired with
 * something else, or their payment was edited or rejected. Returns how many did.
 */
export async function forgetLineOfReceipts(
  tx: Tx,
  ctx: Pick<ApplyContext, 'now' | 'burrow'>,
  bankLineId: string,
): Promise<number> {
  const ended = await tx
    .update(financeDossiers)
    .set({ receipt: sql`${financeDossiers.receipt} - 'bankLineId'`, updatedAt: ctx.now })
    .where(
      and(
        eq(financeDossiers.burrowId, ctx.burrow.id),
        sql`${financeDossiers.receipt} ->> 'bankLineId' = ${bankLineId}`,
      ),
    )
    .returning({ id: financeDossiers.id });
  return ended.length;
}

/** The line's hold ends (see the header), and the owner's apps read the receipts again. */
export async function endLineHold(
  tx: Tx,
  ctx: Pick<ApplyContext, 'now' | 'burrow' | 'publish'>,
  bankLineId: string,
  ownerId: string,
  adminId: string,
): Promise<void> {
  if ((await forgetLineOfReceipts(tx, ctx, bankLineId)) > 0)
    publishFinanceChanged(ctx, ownerId, adminId, ['dossiers']);
}
