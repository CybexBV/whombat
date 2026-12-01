/**
 * How a failed attempt is queued again (`RunnerRuntime.finalize`): which attempts don't count against the turn's
 * retries, and the attempt number its next claim continues from.
 */
import { hermesProfileBusy } from '@whombat/agent-runtime/failures';
import type { DispatchRow } from './context';
import { outsidersTurn } from './person';

/**
 * How long after it was queued an outsiders' turn that found its Hermes profile busy is still queued again rather than
 * failed.
 */
export const OUTSIDERS_PROFILE_WAIT_MAX_MS = 24 * 3_600_000;

/**
 * An outsiders' turn whose Hermes profile something else kept busy past the runner's wait (the claim lets one such turn
 * run at a time, but a Hermes-home step or a sign-in may hold the profile too) is queued again without counting it,
 * after the backoff: it never fails only for waiting. Up to a day after it was queued, so a profile that never comes
 * free still ends it.
 */
export function waitedForProfile(
  row: Pick<DispatchRow, 'onBehalfOfAccountId' | 'createdAt'>,
  error: string | undefined,
  now: Date,
): boolean {
  return (
    outsidersTurn(row) &&
    hermesProfileBusy(error) &&
    now.getTime() - row.createdAt.getTime() < OUTSIDERS_PROFILE_WAIT_MAX_MS
  );
}

/**
 * The attempt number a turn queued again keeps: one that doesn't count goes back to the one before, so the turn keeps
 * its retries. Never a Digger turn's: Digger tells a retry by a higher number and then reads its record of the writes
 * the earlier attempt made, so going back would have it make them again.
 */
export function attemptsAfterRequeue(
  row: Pick<DispatchRow, 'attempts' | 'engine'>,
  uncounted: boolean,
): number {
  return uncounted && row.engine !== 'digger' ? Math.max(0, row.attempts - 1) : row.attempts;
}
