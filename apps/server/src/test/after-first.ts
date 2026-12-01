/** Test help: a write that lands between two of a reader's queries, through the real database client, without a sleep. */
import type { Sql } from '../db/client';

/**
 * The database as `sql` reaches it, except that the first query `matches` accepts waits for `then` once it has its
 * answer: a write that lands between two reads, without a sleep. A transaction's queries wait the same way.
 */
export function afterFirst(sql: Sql, matches: (query: string) => boolean, then: () => Promise<void>): Sql {
  let fired = false;
  const waitAfter = async <T>(answer: PromiseLike<T>): Promise<T> => {
    const value = await answer;
    await then();
    return value;
  };
  const wrap = <C extends object>(client: C): C =>
    new Proxy(client, {
      get(target, prop, receiver) {
        const real = Reflect.get(target, prop, receiver);
        if (prop === 'unsafe')
          return (query: string, params?: unknown[]) => {
            const pending = (target as unknown as Sql).unsafe(query, params as never);
            if (fired || !matches(query)) return pending;
            fired = true;
            return {
              values: () => waitAfter(pending.values()),
              // biome-ignore lint/suspicious/noThenProperty: drizzle awaits the query itself
              then: (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) =>
                waitAfter(pending).then(ok, no),
            };
          };
        if (prop === 'begin')
          return (...args: unknown[]) => {
            const body = args.at(-1) as (tx: object) => unknown;
            return (target as unknown as { begin: (...a: unknown[]) => unknown }).begin(
              ...args.slice(0, -1),
              (tx: object) => body(wrap(tx)),
            );
          };
        return real;
      },
    });
  return wrap(sql);
}
