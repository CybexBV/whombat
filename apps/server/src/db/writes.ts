/**
 * Writes that don't go through the commit pipeline (workers' bookkeeping, caches, tokens, watchers) go through
 * `dbWrite`, so every write of the box behaves like the pipeline's while a backup checkpoint holds its write barrier:
 * a new write waits until the hold ends, and one that started counts as in flight, so the backup waits for it to finish
 * before it takes its snapshots (docs/decisions/tidy-writes.md).
 *
 * The gate is found from the pool itself (`guardWrites`, once when the services are made), so code that is handed only
 * a `Db` needs nothing more. A transaction handle is never registered: a write on one belongs to a transaction that
 * already went through the barrier, so it runs at once. So does a write nested inside the pipeline's transaction or
 * inside another `dbWrite`: it is part of a write already in flight, and waiting would hold up the backup it waits for.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { holdsBurrowLock } from '../commit/lock-scope';
import type { Database } from './client';

/** What `dbWrite` needs of the drain gate (`lib/maintenance.ts` `MaintenanceGate`). */
export interface WriteGate {
  writeBarrier(): Promise<void>;
  activeWrites: number;
}

const gates = new WeakMap<object, WriteGate>();
const writing = new AsyncLocalStorage<true>();

/** Makes writes through `dbWrite` on this pool wait at this gate's write barrier. */
export function guardWrites(db: Database, gate: WriteGate): void {
  gates.set(db, gate);
}

/** Whether the running code is inside a write that already went through the barrier. */
function inWrite(): boolean {
  return writing.getStore() === true || holdsBurrowLock();
}

/**
 * Runs one write outside the commit pipeline: `fn` gets the same `db` back and returns the statement or the
 * transaction to run (`dbWrite(db, (w) => w.update(t).set(…).where(…))`, `dbWrite(db, (w) => w.transaction(…))`).
 */
export async function dbWrite<D extends object, R>(
  db: D,
  fn: (w: D) => R | PromiseLike<R>,
): Promise<Awaited<R>> {
  const gate = gates.get(db);
  if (!gate || inWrite()) return await fn(db);
  await gate.writeBarrier();
  gate.activeWrites += 1;
  try {
    return await writing.run(true, async () => await fn(db));
  } finally {
    gate.activeWrites -= 1;
  }
}
