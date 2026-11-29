/**
 * Writes that don't go through the commit pipeline (workers' bookkeeping, caches, tokens, watchers) go through
 * `dbWrite`, so every write of the box behaves like the pipeline's while a backup checkpoint holds its write barrier:
 * a new write waits until the hold ends, and one that started counts as in flight, so the backup waits for it to finish
 * before it takes its snapshots (docs/decisions/tidy-writes.md).
 *
 * The gate is found from the pool itself (`guardWrites`, once when the services are made), so code that is handed only
 * a `Db` needs nothing more. A transaction handle is never registered: a write on one belongs to a transaction that
 * already went through the barrier, so it runs at once. So does a write nested inside the pipeline's transaction or
 * inside another `dbWrite` while that one runs: it is part of a write already in flight, and waiting would hold up the
 * backup it waits for.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { holdsBurrowLock } from '../commit/lock-scope';
import type { Database } from './client';

/** What `dbWrite` needs of the drain gate (`lib/maintenance.ts` `MaintenanceGate`). */
export interface WriteGate {
  /** Whether a backup holds writes now; read synchronously, so a write checks and counts itself in one step. */
  readonly writesHeld: boolean;
  writeBarrier(): Promise<void>;
  activeWrites: number;
}

/**
 * The write running here. Work started inside a write (a timer, a promise nobody awaits, background work) inherits
 * it and may outlive it, so it goes dead when the write ends: only code running while the write lasts is part of it.
 */
interface WriteToken {
  gate: WriteGate;
  live: boolean;
}

const gates = new WeakMap<object, WriteGate>();
const writing = new AsyncLocalStorage<WriteToken>();

/** Makes writes through `dbWrite` on this pool wait at this gate's write barrier. */
export function guardWrites(db: Database, gate: WriteGate): void {
  gates.set(db, gate);
}

/** Whether the running code is inside a write on this gate that already went through the barrier and still runs. */
function inWrite(gate: WriteGate): boolean {
  const token = writing.getStore();
  return (token?.live === true && token.gate === gate) || holdsBurrowLock();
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
  if (!gate) return await fn(db);
  // No await between seeing the barrier open and counting the write: a backup taking its hold in between would find
  // nothing in flight and go on while this write runs.
  if (!inWrite(gate)) while (gate.writesHeld) await gate.writeBarrier();
  return counted(gate, db, fn);
}

/**
 * A write that never waits for a backup's hold, still counted as in flight. Only for writes that touch no files (a
 * hold protects the match between rows and files, and a row alone is in the snapshot or not) and must not wait: the
 * claim's counts of wrong tries and begun claims, which a verdict waits for a few seconds at most, and the box's state
 * row a verdict reads. Each use is listed in `db/writes-outside.test.ts`.
 */
export async function dbWriteNow<D extends object, R>(
  db: D,
  fn: (w: D) => R | PromiseLike<R>,
): Promise<Awaited<R>> {
  const gate = gates.get(db);
  if (!gate) return await fn(db);
  return counted(gate, db, fn);
}

/** Counts the write as in flight (synchronously, when called) until it ends or fails. */
async function counted<D extends object, R>(
  gate: WriteGate,
  db: D,
  fn: (w: D) => R | PromiseLike<R>,
): Promise<Awaited<R>> {
  gate.activeWrites += 1;
  const token: WriteToken = { gate, live: true };
  try {
    return await writing.run(token, async () => await fn(db));
  } finally {
    token.live = false;
    gate.activeWrites -= 1;
  }
}
