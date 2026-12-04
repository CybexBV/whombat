/**
 * How long typing receipts takes, counts only (the root socket's `/finance/receipt-typing`): per business and month
 * of the receipt, how many were typed and the seconds the form was open. Whether reading receipts by OCR is worth it
 * is judged on these minutes; no shop, amount or text leaves.
 */
import type { FinanceReceiptTyping } from '@whombat/core';
import { and, asc, eq, isNotNull, sql } from 'drizzle-orm';
import type { Db } from '../../db/client';
import { financeDossiers } from '../../db/schema/index';

export async function receiptTyping(db: Db): Promise<FinanceReceiptTyping[]> {
  const month = sql<string>`substr(${financeDossiers.receipt} ->> 'date', 1, 7)`;
  const rows = await db
    .select({
      administrationId: sql<string>`coalesce(${financeDossiers.adminId}, '')`,
      month,
      receipts: sql<number>`count(*)::int`,
      seconds: sql<number>`coalesce(sum((${financeDossiers.receipt} ->> 'typingSeconds')::int), 0)::int`,
    })
    .from(financeDossiers)
    .where(and(eq(financeDossiers.kind, 'receipt'), isNotNull(financeDossiers.receipt)))
    .groupBy(financeDossiers.adminId, month)
    .orderBy(asc(month), asc(financeDossiers.adminId));
  return rows;
}
