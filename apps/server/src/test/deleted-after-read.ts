/**
 * A database on which a message can go the moment a query has read it: the race between reading a message's words and
 * anything read about it afterwards (its Finance mark, its files). Once armed, the first query whose rows hold the
 * message runs `drop` (the person deleting it, on the real database) before the caller sees those rows. Reads inside
 * a transaction the code opens itself, and writes through the commit pipeline, use the real database untouched.
 */
import type { Database } from '../db/client';
import type { Services } from '../services';

export interface AfterRead {
  /** The database to hand the code under test. */
  db: Database;
  /** The services with that database. */
  services: Services;
  /** The next query that returns `messageId` (a row, or a row inside a selected object) runs `drop` first. */
  arm(messageId: string, drop: () => Promise<void>): void;
  /** Whether the armed message went. */
  fired(): boolean;
}

/** Whether a query's rows hold the message: as a row's id, or the id of an object selected in a row. */
function holds(rows: unknown, id: string): boolean {
  if (!Array.isArray(rows)) return false;
  const isIt = (v: unknown) => !!v && typeof v === 'object' && (v as { id?: unknown }).id === id;
  return rows.some((r) => isIt(r) || (!!r && typeof r === 'object' && Object.values(r).some(isIt)));
}

/** Every builder made from `target` resolves through `seen` before its caller sees the rows. */
function watched<T extends object>(target: T, seen: (rows: unknown) => Promise<void>): T {
  return new Proxy(target, {
    get(t, key) {
      const value = Reflect.get(t, key, t);
      if (typeof key === 'symbol' || key === 'constructor' || typeof value !== 'function') return value;
      const fn = value as (...args: unknown[]) => unknown;
      if (key === 'then')
        return (ok?: (v: unknown) => unknown, fail?: (e: unknown) => unknown) =>
          (
            fn.call(t, async (rows: unknown) => {
              await seen(rows);
              return rows;
            }) as Promise<unknown>
          ).then(ok, fail);
      return (...args: unknown[]) => {
        const out = fn.apply(t, args);
        return out && typeof out === 'object' && !(out instanceof Promise) ? watched(out, seen) : out;
      };
    },
  });
}

export function deletedAfterRead(services: Services): AfterRead {
  let armed: { id: string; drop: () => Promise<void> } | null = null;
  let fired = false;
  const db = watched(services.db, async (rows) => {
    const now = armed;
    if (!now || !holds(rows, now.id)) return;
    armed = null;
    await now.drop();
    fired = true;
  });
  return {
    db,
    services: { ...services, db },
    arm(messageId, drop) {
      armed = { id: messageId, drop };
      fired = false;
    },
    fired: () => fired,
  };
}
