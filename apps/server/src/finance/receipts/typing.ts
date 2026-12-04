/**
 * How long typing receipts takes, counts only (the root socket's `/finance/receipt-typing`): per business and month
 * of the receipt, how many were typed and the seconds the form was open, with those AI filled in counted apart. Whether
 * reading receipts by OCR is worth it is judged on these minutes; no shop, amount or text leaves.
 */
import type { FinanceReceiptTyping } from '@whombat/core';
import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { financeDossiers } from '../../db/schema/index';

export async function receiptTyping(db: Db): Promise<FinanceReceiptTyping[]> {
  const month = sql<string>`substr(${financeDossiers.receipt} ->> 'date', 1, 7)`;
  const seconds = sql`(${financeDossiers.receipt} ->> 'typingSeconds')::int`;
  // A form that opened with what AI read measures checking, not typing: those are counted apart.
  const ai = sql`coalesce((${financeDossiers.receipt} ->> 'aiPrefilled')::boolean, false)`;
  const rows = await db
    .select({
      administrationId: sql<string>`coalesce(${financeDossiers.adminId}, '')`,
      month,
      receipts: sql<number>`(count(*) filter (where not ${ai}))::int`,
      seconds: sql<number>`coalesce(sum(${seconds}) filter (where not ${ai}), 0)::int`,
      aiReceipts: sql<number>`(count(*) filter (where ${ai}))::int`,
      aiSeconds: sql<number>`coalesce(sum(${seconds}) filter (where ${ai}), 0)::int`,
    })
    .from(financeDossiers)
    .where(and(eq(financeDossiers.kind, 'receipt'), isNotNull(financeDossiers.receipt)))
    .groupBy(financeDossiers.adminId, month)
    .orderBy(asc(month), asc(financeDossiers.adminId));
  return rows.map(({ aiReceipts, aiSeconds, ...row }) =>
    aiReceipts > 0 ? { ...row, checkedAi: { receipts: aiReceipts, seconds: aiSeconds } } : row,
  );
}
