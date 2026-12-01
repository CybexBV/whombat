/**
 * A request timeout that counts from the last piece of the reply, not from the start.
 *
 * A long, healthy reply (a big file written through a tool call, a long answer at high effort) can stream for well
 * over the timeout. Cutting it there loses the reply and makes the retry repeat the same work, so the limit applies
 * only to silence: waiting for the reply to start, or for its next piece, as Hermes and Digger's Claude route do.
 */

export interface ReplyTimeout {
  readonly signal: AbortSignal;
  isTimedOut(): boolean;
  /** Restarts the wait: something arrived from the provider. */
  touch(): void;
  /** Passes `events` through, restarting the wait on each one. */
  watch<T>(events: AsyncIterable<T>): AsyncGenerator<T>;
  cleanup(): void;
}

/** Combines the caller's Stop signal with a timeout that fires after `idleMs` without anything from the provider. */
export function createReplyTimeout(
  callerSignal: AbortSignal | undefined,
  idleMs: number | undefined,
): ReplyTimeout {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const onCallerAbort = () => {
    controller.abort(callerSignal?.reason ?? new Error('Request cancelled'));
  };
  if (callerSignal) {
    if (callerSignal.aborted) {
      controller.abort(callerSignal.reason ?? new Error('Request cancelled'));
    } else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }
  }

  const limited = idleMs !== undefined && Number.isFinite(idleMs) && idleMs > 0;
  const arm = () => {
    if (timer) clearTimeout(timer);
    timer = undefined;
    if (!limited || controller.signal.aborted) return;
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error(`Nothing from the provider for ${idleMs}ms`));
    }, idleMs);
    timer.unref?.();
  };
  arm();

  return {
    signal: controller.signal,
    isTimedOut: () => timedOut,
    touch: arm,
    async *watch<T>(events: AsyncIterable<T>): AsyncGenerator<T> {
      for await (const event of events) {
        arm();
        yield event;
      }
    },
    cleanup: () => {
      if (timer) clearTimeout(timer);
      timer = undefined;
      callerSignal?.removeEventListener('abort', onCallerAbort);
    },
  };
}
