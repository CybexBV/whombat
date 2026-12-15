/**
 * Whether the running code holds the burrow's write lock: it is inside a commit-pipeline transaction. Every write of
 * the box waits while it is held, so a call to an outside service (Google, a provider's API) belongs after the commit
 * (`TxSession.complete`), not inside it; `assertOutsideLock` says so where such calls start.
 */
import { AsyncLocalStorage } from 'node:async_hooks';

interface LockToken {
  live: boolean;
  burrowId: string | undefined;
  parent: LockToken | undefined;
}

/**
 * Work started inside the transaction (a timer, a promise nobody awaits) inherits this store and may outlive it, so the
 * store is a token that goes dead when the transaction body ends: only code running while it lasts holds the lock.
 */
const held = new AsyncLocalStorage<LockToken>();

/** Runs `fn` as holding the burrow lock (the pipeline's transaction body). */
export async function underBurrowLock<R>(fn: () => Promise<R>, burrowId?: string): Promise<R> {
  // Drop finished ancestors so work scheduled across many sequential transactions never builds a dead chain.
  let parent = held.getStore();
  while (parent && !parent.live) parent = parent.parent;
  const token: LockToken = { live: true, burrowId, parent };
  try {
    return await held.run(token, fn);
  } finally {
    token.live = false;
  }
}

/** Whether the burrow lock is held here. */
export function holdsBurrowLock(): boolean {
  return held.getStore()?.live === true;
}

/** Whether this running async context already holds the pipeline's write lock for `burrowId`. */
export function holdsLockForBurrow(burrowId: string): boolean {
  if (!burrowId) return false;
  for (let token = held.getStore(); token; token = token.parent) {
    if (token.live && token.burrowId === burrowId) return true;
  }
  return false;
}

/**
 * Refuses an outside call made while the burrow lock is held: it throws in development and tests, and only logs in
 * production, where failing a person's action over it would be worse than the wait.
 */
export function assertOutsideLock(
  what: string,
  env: { production: boolean; warn: (msg: string) => void },
): void {
  if (!holdsBurrowLock()) return;
  const msg = `${what} was called while the burrow's write lock is held; call it after the commit`;
  if (env.production) env.warn(msg);
  else throw new Error(msg);
}
