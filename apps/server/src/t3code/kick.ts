/**
 * Asking the T3 Code watcher for a pass at once (docs/decisions/projects.md): a project's next hop (a Go ahead, a
 * resume, a builder's report, a review's verdict, a landing checked) runs right after it instead of waiting for the
 * next tick. A pass runs one at a time: a kick while one runs asks for one more right after it ends, once however many
 * kicks came. Kicks come only from real changes, so this never loops by itself.
 */
import { AsyncResource } from 'node:async_hooks';
import type { Services } from '../services';

/** One pass at a time, with a pass asked for at once (`kick`) on top of the ticks (`run`). */
export class OnePass {
  #running: Promise<void> | null = null;
  #again = false;

  /** `body` must not throw: its caller logs what went wrong. */
  constructor(private readonly body: () => Promise<void>) {}

  /**
   * Starts a pass, or answers with the one running (a tick while one runs adds nothing). The pass begins after this
   * returns, so one that asks for another as it begins finds itself running.
   */
  run(): Promise<void> {
    this.#running ??= Promise.resolve()
      .then(() => this.body())
      .finally(() => {
        this.#running = null;
        if (!this.#again) return;
        this.#again = false;
        void this.run();
      });
    return this.#running;
  }

  /** A pass now when none runs, else one more right after the one running ends. */
  kick(): void {
    if (this.#running) this.#again = true;
    else void this.run();
  }

  /** Forgets a pass asked for after the one running (the watcher stops). */
  forget(): void {
    this.#again = false;
  }

  /** Whether a pass runs now. */
  get running(): boolean {
    return this.#running !== null;
  }
}

/** The running watcher's kick, per services: none in a test that drives its passes itself. */
const kicks = new WeakMap<Services, () => void>();

/**
 * The watcher takes the kicks while it runs; the returned function lets them go again. A kick runs where the watcher
 * started, outside whatever asked for it: a request's command, an assistant's turn. What the pass then commits or
 * posts is the watcher's own, never part of that request or turn.
 */
export function takeKicks(services: Services, kick: () => void): () => void {
  const bound = AsyncResource.bind(kick);
  kicks.set(services, bound);
  return () => {
    if (kicks.get(services) === bound) kicks.delete(services);
  };
}

/** Asks the running watcher for a pass at once; nothing when no watcher runs. */
export function kickPass(services: Services): void {
  kicks.get(services)?.();
}
