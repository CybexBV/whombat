import { drizzle } from 'drizzle-orm/postgres-js';
import * as schema from './schema/index';
import { createSql, type Sql } from './sql';

export { createSql, type Sql };

export function createDb(url: string, options: { max?: number; readOnly?: boolean } = {}) {
  const sql = createSql(url, options);
  const db = drizzle(sql, { schema });
  return { sql, db };
}

/** Drizzle bound to a postgres.js pool (for code that already has a `Sql`). */
export function drizzleFor(sql: Sql) {
  return drizzle(sql, { schema });
}

export type Database = ReturnType<typeof createDb>['db'];
/** A transaction handle inside `db.transaction(async (tx) => …)`. */
export type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];
/** Anything reads can run on: the pool or an open transaction. */
export type Db = Database | Tx;
