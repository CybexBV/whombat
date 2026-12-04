/**
 * Where the bank link's feed opens for an account (docs/architecture/finance.md, “The bank link”): the last statement in
 * the books, by the import's own order, once its import finished, with the time it ends when its file gave one; but the
 * day the link started from (its balance proved the closing there at an earlier read) while no statement ends on or
 * after it, so an older month imported later never moves the link's first day back. Read by the reader before it
 * settles days, and again under the lock by the store, so a statement that came in or a file still being imported in
 * between never becomes the feed's start.
 */
import type { FinanceDate } from '@whombat/core';
import { and, desc, eq, inArray, isNotNull } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeBankLines, financeBankStatements, financeImports } from '../../db/schema/index';
import { lastOf, rowBounds } from '../bank/order';
import type { Opening } from './settle';

export type OpeningRead =
  | (Opening & { statementId: string | null })
  | null
  /** The last statement can't be told from another of its day. */
  | 'unknown'
  /** The last statement's file is still being imported, or its import stopped: its lines may not all be in. */
  | 'unfinished';

/**
 * Whether a statement's lines are all in: one the link stored is (it goes in whole), one from a file is once an import
 * of its file finished.
 */
export async function complete(db: Db | Tx, statement: { id: string; documentId: string; adminId: string }) {
  const [linked] = await db
    .select({ id: financeBankLines.id })
    .from(financeBankLines)
    .where(and(eq(financeBankLines.statementId, statement.id), isNotNull(financeBankLines.providerTxId)))
    .limit(1);
  if (linked) return true;
  const imports = await db
    .select({ status: financeImports.status })
    .from(financeImports)
    .where(
      and(eq(financeImports.documentId, statement.documentId), eq(financeImports.adminId, statement.adminId)),
    );
  return imports.length === 0 || imports.some((i) => i.status === 'done');
}

/** Where the feed opens for a bank account (see the header). */
export async function openingOf(
  db: Db | Tx,
  bankAccountId: string,
  start: { day: FinanceDate; closing: number } | null,
): Promise<OpeningRead> {
  const [top] = await db
    .select({ toDate: financeBankStatements.toDate })
    .from(financeBankStatements)
    .where(eq(financeBankStatements.bankAccountId, bankAccountId))
    .orderBy(desc(financeBankStatements.toDate))
    .limit(1);
  if (!top || (start && top.toDate < start.day))
    return start
      ? { kind: 'start', toDate: start.day, toAt: null, closing: start.closing, statementId: null }
      : null;
  const rows = await db
    .select()
    .from(financeBankStatements)
    .where(
      and(
        eq(financeBankStatements.bankAccountId, bankAccountId),
        inArray(financeBankStatements.toDate, [top.toDate]),
      ),
    );
  const { item, known } = lastOf(rows.map(rowBounds));
  if (!item || !known) return 'unknown';
  if (!(await complete(db, item.row))) return 'unfinished';
  return {
    kind: 'statement',
    toDate: item.toDate,
    toAt: item.toAt,
    toLocal: item.row.toAtLocal,
    closing: item.row.closingBalance,
    statementId: item.row.id,
  };
}

/** Whether two reads of the opening are the same: the store's check that nothing came in since the reader read it. */
export function sameOpening(a: OpeningRead, b: OpeningRead): boolean {
  if (a === null || b === null || typeof a === 'string' || typeof b === 'string') return a === b;
  return (
    a.kind === b.kind && a.toDate === b.toDate && a.closing === b.closing && a.statementId === b.statementId
  );
}
