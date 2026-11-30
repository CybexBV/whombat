/**
 * Admission slot pool limiting how many Claude Code subprocesses run at once per engine process.
 * A call holds its slot from just before extra-usage check and spawn until the child has exited.
 */

export const DEFAULT_MAX_CONCURRENT = 4;
const BEAT_MS = 1000;

export interface Slot {
  release(): void;
  readonly held: boolean;
}

interface Waiter {
  readonly limit: number;
  wake: (() => void) | null;
}

export class SlotPool {
  #held = 0;
  readonly #waiting: Waiter[] = [];

  get held(): number {
    return this.#held;
  }

  get waitingCount(): number {
    return this.#waiting.length;
  }

  #tryTake(me: Waiter): Slot | null {
    const firstEligible = this.#waiting.find((w) => w.limit > this.#held);
    if (firstEligible !== me) return null;
    const idx = this.#waiting.indexOf(me);
    if (idx !== -1) this.#waiting.splice(idx, 1);
    this.#held += 1;
    let isHeld = true;
    const pool = this;
    return {
      get held() {
        return isHeld;
      },
      release() {
        if (!isHeld) return;
        isHeld = false;
        pool.#held = Math.max(0, pool.#held - 1);
        pool.#notifyAll();
      },
    };
  }

  #notifyAll(): void {
    for (const waiter of this.#waiting) {
      if (waiter.wake) {
        const fn = waiter.wake;
        waiter.wake = null;
        fn();
      }
    }
  }

  /**
   * Acquires one slot up to `limit`, yielding `'beat'` periodically while waiting so callers can
   * forward liveness ticks. Throws `'Claude request cancelled'` on abort and a timeout error after
   * `timeoutMs`.
   */
  async *acquire(options: {
    limit?: number;
    signal?: AbortSignal;
    timeoutMs: number;
    beatMs?: number;
  }): AsyncGenerator<'beat', Slot, void> {
    const limit =
      typeof options.limit === 'number' && Number.isInteger(options.limit) && options.limit >= 1
        ? options.limit
        : DEFAULT_MAX_CONCURRENT;
    const beatMs = options.beatMs ?? BEAT_MS;
    const started = performance.now();
    const me: Waiter = { limit, wake: null };
    this.#waiting.push(me);

    let nextBeat = started + beatMs;
    try {
      while (true) {
        let slot = this.#tryTake(me);
        const elapsed = performance.now() - started;

        if (slot !== null && (options.signal?.aborted || elapsed >= options.timeoutMs)) {
          // Freed after this caller gave up or was cancelled: hand it on immediately.
          slot.release();
          slot = null;
        }
        if (slot !== null) return slot;

        if (options.signal?.aborted) {
          throw new SlotCancelledError();
        }
        if (elapsed >= options.timeoutMs) {
          throw new SlotTimeoutError(elapsed, this.#held, limit);
        }

        const now = performance.now();
        if (now >= nextBeat) {
          nextBeat = now + beatMs;
          yield 'beat';
          continue;
        }

        const waitMs = Math.max(1, Math.min(nextBeat - now, started + options.timeoutMs - now));
        await new Promise<void>((resolve) => {
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            options.signal?.removeEventListener('abort', finish);
            if (me.wake === finish) me.wake = null;
            resolve();
          };
          me.wake = finish;
          const timer = setTimeout(finish, waitMs);
          timer.unref?.();
          options.signal?.addEventListener('abort', finish, { once: true });
        });
      }
    } finally {
      const idx = this.#waiting.indexOf(me);
      if (idx !== -1) this.#waiting.splice(idx, 1);
      me.wake = null;
      this.#notifyAll();
    }
  }
}

export class SlotCancelledError extends Error {
  constructor() {
    super('Claude request cancelled');
    this.name = 'SlotCancelledError';
  }
}

export class SlotTimeoutError extends Error {
  constructor(elapsedMs: number, running: number, limit: number) {
    super(
      `Claude request timed out after ${Math.round(elapsedMs / 1000)} s waiting for a free Claude Code slot (${running} running, max_concurrent ${limit})`,
    );
    this.name = 'SlotTimeoutError';
  }
}

/** Shared process-wide pool used by default so concurrent Digger Claude calls share one cap. */
export const defaultSlotPool = new SlotPool();
