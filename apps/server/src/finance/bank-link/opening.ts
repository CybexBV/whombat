/**
 * Where the bank link's feed opens for an account (docs/architecture/finance.md, “The bank link”): the last statement in
 * the books, by the import's own order, once its import finished, up to the last day it covers and whether it covers it
 * whole as its file writes its end (`statementEnd`); but the day the link started from (its balance proved the closing
 * there at an earlier read) while no statement covers it or a later day, so an older month imported later never moves
 * the link's first day back. Read by the reader before it settles days, and again under the lock by the store, so a
 * statement that came in, a file still being imported, or an end a repeat import gave in between never becomes the
 * feed's start.
 */
import type { FinanceDate } from '@whombat/core';
import { and, desc, eq, inArray, isNotNull } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { financeBankLines, financeBankStatements, financeImports } from '../../db/schema/index';
import { lastOf, rowBounds } from '../bank/order';
import { type Opening, statementEnd } from './settle';

/** What the store compares under the lock with what the reader weighed: the opening and the statement's end as stored. */
export type OpeningKey = Opening & {
  whole: boolean;
  /** The end time the statement was stored with (`StoredEnd.toAt`); null without one, or for the link's start. */
  toAt: number | null;
  statementId: string | null;
};

export type OpeningRead =
  /** `named`: the last day the statement names (a day after `toDate` when it ends at the midnight that starts it). */
  | (OpeningKey & { named: FinanceDate })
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
  const fromStart: OpeningRead = start
    ? {
        kind: 'start',
        toDate: start.day,
        whole: true,
        toAt: null,
        closing: start.closing,
        statementId: null,
        named: start.day,
      }
    : null;
  const [top] = await db
    .select({ toDate: financeBankStatements.toDate })
    .from(financeBankStatements)
    .where(eq(financeBankStatements.bankAccountId, bankAccountId))
    .orderBy(desc(financeBankStatements.toDate))
    .limit(1);
  if (!top || (start && top.toDate < start.day)) return fromStart;
  const rows = await db
    .select()
    .from(financeBankStatements)
    .where(
      and(
        eq(financeBankStatements.bankAccountId, bankAccountId),
        inArray(financeBankStatements.toDate, [top.toDate]),
      ),
    );
  const endOf = (row: (typeof rows)[number]) =>
    statementEnd({
      toDate: row.toDate as FinanceDate,
      toAt: row.toAt?.getTime() ?? null,
      toLocal: row.toAtLocal,
    });
  // One that ends at the midnight starting the day the link started from ends before it too.
  if (start && rows.every((r) => endOf(r).toDate < start.day)) return fromStart;
  const { item, known } = lastOf(rows.map(rowBounds));
  if (!item || !known) return 'unknown';
  if (!(await complete(db, item.row))) return 'unfinished';
  return {
    kind: 'statement',
    ...endOf(item.row),
    toAt: item.toAt,
    closing: item.row.closingBalance,
    statementId: item.row.id,
    named: item.row.toDate as FinanceDate,
  };
}

/**
 * Whether the opening read under the store's lock is the one the reader weighed: the same statement (or start), its
 * closing, and where it ends, to the time it was stored with. A repeat import that gave the statement an end time it
 * lacked, or said how it was written, moved it as much as a statement that came in.
 */
export function sameOpening(a: OpeningRead, b: OpeningKey | null): boolean {
  if (a === null || b === null || typeof a === 'string') return a === b;
  return (
    a.kind === b.kind &&
    a.toDate === b.toDate &&
    a.whole === b.whole &&
    a.toAt === b.toAt &&
    a.closing === b.closing &&
    a.statementId === b.statementId
  );
}
