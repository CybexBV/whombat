/**
 * Asking a mailbox again while it says it is busy (docs/architecture/finance.md, "Mail intake"): Gmail answers "slow
 * down" (a rate limit) or has a passing fault, and the answer is to wait a little and ask again, longer each time, not
 * to go on to the next message. The test run and the mail intake both read this way.
 */
import { GoogleApiError } from '../../connectors/types';

/**
 * The waits before asking the mailbox again while it says it is busy: Google's truncated exponential backoff, up to
 * 64 seconds, about two minutes in all. Gmail's rate limit outlasted 15 seconds on a 100-mail run.
 */
export const BUSY_WAITS_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 64_000];
/** The longest a run waits for the time a mailbox names to try again; a later time ends the waiting. */
const RETRY_AT_MAX_MS = 2 * 60_000;

/** A mailbox's answer that asks to try again in a moment: slow down (a rate limit), or a passing fault of its own. */
export function isBusy(err: unknown): boolean {
  return (
    err instanceof GoogleApiError &&
    (err.reason === 'rate_limited' || err.status === 408 || err.status >= 500)
  );
}

/**
 * A mailbox's answer that it is being asked too fast. It is about the whole mailbox, never about one message, so a
 * reader that still gets it after its waits stops for a while rather than going on to the next message.
 */
export function isRateLimited(err: unknown): boolean {
  return err instanceof GoogleApiError && err.reason === 'rate_limited';
}

/**
 * How long to wait before asking a busy mailbox again: the schedule's wait, or until the time the mailbox named when
 * that is later. Null when that time is more than two minutes away: nobody waits that long here.
 */
export function busyWait(err: unknown, scheduled: number, now: number): number | null {
  const at = err instanceof GoogleApiError ? err.limit.retryAt : null;
  if (!at) return scheduled;
  const until = at.getTime() - now;
  return until > RETRY_AT_MAX_MS ? null : Math.max(scheduled, until);
}

/**
 * A call to the mailbox, asked again after each of `waits` (or the later time the mailbox names) while it says it is
 * busy and `mayWait` allows the wait. Any other answer, and the last busy one, is thrown.
 */
export async function patiently<T>(
  call: () => Promise<T>,
  waits: readonly number[],
  sleep: (ms: number) => Promise<void>,
  mayWait: (ms: number) => boolean = () => true,
  now: () => number = Date.now,
): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await call();
    } catch (err) {
      const scheduled = waits[i];
      if (!isBusy(err) || scheduled === undefined) throw err;
      const wait = busyWait(err, scheduled, now());
      if (wait === null || !mayWait(wait)) throw err;
      await sleep(wait);
    }
  }
}

/** Waits that long; a pending wait doesn't keep the process alive. */
export const sleepFor = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms).unref?.();
  });
