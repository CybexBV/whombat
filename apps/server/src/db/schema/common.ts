import { type Column, getTableColumns, type Table } from 'drizzle-orm';
import { customType, timestamp } from 'drizzle-orm/pg-core';

/** `timestamptz` read as a JS Date. Convert with `iso()` when building contract objects. */
export const ts = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });

/** Postgres `tsvector` (only ever written by a generated column). */
export const tsvector = customType<{ data: string }>({
  dataType: () => 'tsvector',
});

/** Postgres `bytea` as a Node Buffer (Yjs snapshots). */
export const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => 'bytea',
});

/**
 * A table's columns without its leftovers: columns nothing uses, kept in the schema only until the release that drops
 * them (docs/decisions/tidy-dead-code.md). Whole rows are read and returned through these, never through the table,
 * and inserts leave the leftovers out, so a box rolled back to this runtime after that drop still reads and writes the
 * table.
 */
export function withoutLeftovers<T extends Table, K extends keyof T['_']['columns'] & string>(
  table: T,
  leftovers: readonly K[],
): Omit<T['_']['columns'], K> {
  const live: Record<string, Column> = {};
  for (const [key, column] of Object.entries(getTableColumns(table) as Record<string, Column>)) {
    if (!(leftovers as readonly string[]).includes(key)) live[key] = column;
    // Drizzle names every column in an insert, `default` for those not given, unless the column says it takes none
    // (its internal switch for generated columns; `common.test.ts` fails if an upgrade renames it).
    else (column as unknown as { shouldDisableInsert(): boolean }).shouldDisableInsert = () => true;
  }
  return live as Omit<T['_']['columns'], K>;
}
