import postgres from 'postgres';
import { postgresConnection } from './url';

export type Sql = postgres.Sql;

/** Opens a raw postgres.js pool without loading Drizzle ORM or the table schema graph. */
export function createSql(url: string, options: { max?: number; readOnly?: boolean } = {}): Sql {
  const target = postgresConnection(url);
  return postgres(target.url, {
    ...(target.host ? { host: target.host } : {}),
    max: options.max ?? 10,
    onnotice: () => {},
    connection: {
      // Print exact shortest floats regardless of Postgres server defaults so search rank cursors round-trip.
      extra_float_digits: 3,
      ...(options.readOnly ? { default_transaction_read_only: true } : {}),
    },
  });
}
