/**
 * Asking the T3 Code watcher for a pass at once (docs/decisions/projects.md): a project's next hop (a Go ahead, a
 * resume, a builder's report, a review's verdict, a landing checked) runs right after it instead of waiting for the
 * next tick. A pass runs one at a time: a kick while one runs asks for one more right after it ends, once however many
 * kicks came. Kicks come only from real changes, so this never loops by itself.
 */
import { outsideCommandScope } from '../commit/scope';
import type { Services } from '../services';

/** One pass at a time, with a pass asked for at once (`kick`) on top of the ticks (`run`). */
export class OnePass {
  #running: Promise<void> | null = null;
  #again = false;

  /** `body` must not throw: its caller logs what went wrong. */
  constructor(private readonly body: () => Promise<void>) {}

  /** Starts a pass, or answers with the one running (a tick while one runs adds nothing). */
  run(): Promise<void> {
    this.#running ??= this.body().finally(() => {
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

/** The watcher takes the kicks while it runs; the returned function lets them go again. */
export function takeKicks(services: Services, kick: () => void): () => void {
  kicks.set(services, kick);
  return () => {
    if (kicks.get(services) === kick) kicks.delete(services);
  };
}

/**
 * Asks the running watcher for a pass at once. Outside any command's scope, so the pass is never part of the request
 * that asked for it; nothing when no watcher runs.
 */
export function kickPass(services: Services): void {
  const kick = kicks.get(services);
  if (kick) outsideCommandScope(kick);
}
