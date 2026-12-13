/**
 * Thread titles in this process (docs/decisions/thread-titles.md): the pass that starts due title turns, run at once
 * when a commit makes one due, and the wait of a person's Refresh title for its outcome. Only a process that runs the
 * titles' job (`startThreadTitles`) starts turns; elsewhere a due title waits for that job.
 */
import type { Services } from '../services';

type Pass = (burrowId: string) => Promise<void>;

const passes = new WeakMap<Services, Pass>();
/** One pass at a time per Whombat; a nudge during one runs another after it. */
const running = new Map<string, { again: boolean }>();
const waiters = new Map<string, Set<() => void>>();

/** The job's pass for these services (`startThreadTitles`). */
export function setTitlePass(services: Services, pass: Pass | null): void {
  if (pass) passes.set(services, pass);
  else passes.delete(services);
}

/** Starts the Whombat's due title turns now, when this process runs the job. */
export async function nudgeThreadTitles(services: Services, burrowId: string): Promise<void> {
  const pass = passes.get(services);
  if (!pass) return;
  const busy = running.get(burrowId);
  if (busy) {
    busy.again = true;
    return;
  }
  const state = { again: true };
  running.set(burrowId, state);
  try {
    while (state.again) {
      state.again = false;
      await pass(burrowId).catch((err) =>
        services.log.warn({ err: String(err).slice(0, 200), burrowId }, 'thread titles: the pass failed'),
      );
    }
  } finally {
    running.delete(burrowId);
  }
}

/** The thread's title turn ended (a title, none, or given up): whoever waits on it reads it again. */
export function titleSettled(rootId: string): void {
  const set = waiters.get(rootId);
  if (!set) return;
  waiters.delete(rootId);
  for (const done of set) done();
}

/** Waits until the thread's title turn ends, or `ms` passed. */
export function untilTitleSettled(rootId: string, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const set = waiters.get(rootId) ?? new Set();
    waiters.set(rootId, set);
    const done = () => {
      clearTimeout(timer);
      set.delete(done);
      if (!set.size && waiters.get(rootId) === set) waiters.delete(rootId);
      resolve();
    };
    const timer = setTimeout(done, ms);
    timer.unref?.();
    set.add(done);
  });
}
