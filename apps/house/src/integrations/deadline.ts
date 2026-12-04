// An action may reach its device only before its `notAfter` and while its `signal` hasn't fired: after that the person
// has been told "not confirmed", and a door that opened minutes later would surprise them. Integrations check right
// before the send, after any queue, connection, lock or retry wait, and answer `notSent()` when it's too late.
import type { IntegrationContext, NativeActionRequest, NativeActionResult } from './integration.js';

export type ActionDeadline = Pick<NativeActionRequest, 'notAfter' | 'signal'>;

/** The answer for an action given up before anything went to the device (the host answers the same). */
export function notSent(): NativeActionResult {
  return { outcome: 'failed', errorCode: 'not_reached', detail: null };
}

/** True once the action may no longer be sent. `now` is the context's clock, the one `notAfter` is on. */
export function tooLate(req: ActionDeadline, now: number): boolean {
  return req.signal.aborted || now >= req.notAfter;
}

/** Milliseconds left before the action's deadline: 0 once it passed or the signal fired. */
export function msLeft(req: ActionDeadline, now: number): number {
  return req.signal.aborted ? 0 : Math.max(0, req.notAfter - now);
}

/** Thrown when an action's deadline passed (or its signal fired) before its command was sent. */
export class ActionTooLateError extends Error {
  constructor() {
    super('The action was not sent: its deadline passed first.');
    this.name = 'ActionTooLateError';
  }
}

/** Throws {@link ActionTooLateError} once the action may no longer be sent. */
export function assertInTime(ctx: Pick<IntegrationContext, 'now'>, req: ActionDeadline): void {
  if (tooLate(req, ctx.now())) throw new ActionTooLateError();
}

/**
 * Waits for `work` until the action's deadline or its signal, whichever comes first, and then rejects with
 * {@link ActionTooLateError}. The timer and the listener go as soon as it settles. `work` itself keeps running, so use
 * it only for waits that send nothing (a connection, a turn in a queue, a lock), and check again before the send.
 */
export function untilDeadline<T>(
  ctx: Pick<IntegrationContext, 'now' | 'setTimeout'>,
  req: ActionDeadline,
  work: Promise<T>,
): Promise<T> {
  if (tooLate(req, ctx.now())) {
    // The wait is given up: its own failure no longer matters.
    work.catch(() => undefined);
    return Promise.reject(new ActionTooLateError());
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      timer.cancel();
      req.signal.removeEventListener('abort', onAbort);
      fn();
    };
    const onAbort = () => finish(() => reject(new ActionTooLateError()));
    const timer = ctx.setTimeout(onAbort, req.notAfter - ctx.now());
    req.signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      (value) => finish(() => resolve(value)),
      (err) => finish(() => reject(err)),
    );
  });
}

/**
 * Waits `ms` (a retry's back-off) within the action's deadline: rejects with {@link ActionTooLateError} at once when the
 * wait would end at or after it, and as soon as the signal fires.
 */
export function sleepWithin(
  ctx: Pick<IntegrationContext, 'now' | 'setTimeout'>,
  req: ActionDeadline,
  ms: number,
): Promise<void> {
  if (tooLate(req, ctx.now() + ms)) return Promise.reject(new ActionTooLateError());
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      timer.cancel();
      reject(new ActionTooLateError());
    };
    const timer = ctx.setTimeout(() => {
      req.signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    req.signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** One signal for a request on the action's behalf: it ends with the action, or with the instance (`others`). */
export function actionSignal(
  req: ActionDeadline,
  ...others: (AbortSignal | null | undefined)[]
): AbortSignal {
  const all = [req.signal, ...others.filter((s): s is AbortSignal => Boolean(s))];
  return all.length === 1 ? req.signal : AbortSignal.any(all);
}
