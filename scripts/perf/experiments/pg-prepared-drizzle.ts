/**
 * Driver-level experimental wrapper: auto-prepares repeated `postgres.js` `unsafe()` calls issued by
 * Drizzle ORM (up to a bounded statement cap) while reusing the exact existing connection pool,
 * durability settings, and `extra_float_digits: 3`.
 *
 * Why: `drizzle-orm/postgres-js` invokes `client.unsafe(query, params)` without `{ prepare: true }`,
 * forcing PostgreSQL to run Parse + Describe + Bind + Execute (extra wire roundtrip + planner work)
 * on every query execution. Bounding the unique SQL string set prevents prepared-statement bloat
 * from variable-arity `IN ($1, $2, ...)` queries.
 */
import { drizzleFor, type Sql } from '../../../apps/server/src/db/client.ts';
import type { Services } from '../../../apps/server/src/services.ts';

const MAX_PREPARED_SHAPES = 384;

function wrapClient<T extends object>(client: T, seen: Set<string>): T {
  return new Proxy(client, {
    get(target, prop, receiver) {
      if (prop === 'unsafe') {
        const orig = Reflect.get(target, prop, target) as (
          query: string,
          params?: unknown[],
          options?: { prepare?: boolean },
        ) => unknown;
        return (query: string, params?: unknown[], options?: { prepare?: boolean }) => {
          if (options?.prepare !== undefined) return orig.call(target, query, params, options);
          // Prepare only parameterized statements whose shape fits inside our bounded set.
          let shouldPrepare = false;
          if (Array.isArray(params) && params.length > 0) {
            if (seen.has(query)) {
              shouldPrepare = true;
            } else if (seen.size < MAX_PREPARED_SHAPES) {
              seen.add(query);
              shouldPrepare = true;
            }
          }
          return orig.call(target, query, params, shouldPrepare ? { prepare: true } : options);
        };
      }
      if (prop === 'begin' || prop === 'savepoint') {
        const orig = Reflect.get(target, prop, target) as (...args: unknown[]) => unknown;
        return (...args: unknown[]) => {
          const wrapped = args.map((arg) =>
            typeof arg === 'function'
              ? (tx: object) => (arg as (t: object) => unknown)(wrapClient(tx, seen))
              : arg,
          );
          return orig.apply(target, wrapped);
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

/** Return a shallow `Services` view whose Drizzle `db` & `sql` auto-prepare repeated query shapes. */
export function withPreparedDrizzle(services: Services): Services {
  const seen = new Set<string>();
  const preparedSql = wrapClient(services.sql, seen) as Sql;
  const preparedDb = drizzleFor(preparedSql);
  return {
    ...services,
    sql: preparedSql,
    db: preparedDb,
  };
}
