/**
 * Reads that must agree with each other, made in one snapshot of the journal: a report whose figures and whose
 * “closed” mark, or whose balances and their invoices, come from two moments could show a posting half. On the pool the
 * work runs in a repeatable-read, read-only transaction of its own; inside a command (or a snapshot already) it reads
 * the transaction it is in, where the burrow's lock keeps every write out.
 */
import { PgTransaction } from 'drizzle-orm/pg-core';
import type { Database, Db, Tx } from '../../db/client';

export async function inSnapshot<T>(db: Db | Tx, work: (snapshot: Db | Tx) => Promise<T>): Promise<T> {
  if (db instanceof PgTransaction) return work(db);
  return (db as Database).transaction((tx) => work(tx), {
    isolationLevel: 'repeatable read',
    accessMode: 'read only',
  });
}
