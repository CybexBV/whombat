/** A runner's hold on a dispatch (its lease): the runner that claimed it and which attempt it is. */
import type { RunnerLease } from '@whombat/core';
import { and, eq, inArray, or } from 'drizzle-orm';
import { dispatches } from '../db/schema/index';
import type { DispatchRow } from './context';

export const LIVE = ['claimed', 'running'] as const;

/**
 * Whether the lease a runner names (runner + claim) is no longer the dispatch's: it was requeued after the
 * lease expired, or claimed again (by another runner, or by the same one as a new attempt). A body without
 * a lease (an older runner) is taken at its word.
 */
export function lostLease(
  row: Pick<DispatchRow, 'runnerId' | 'attempts'>,
  lease: RunnerLease,
  /**
   * Managed mode (docs/decisions/managed-sandbox.md MSB-10): the lease is a fencing token every call must carry
   * whole — a call without the runner (and its generation, in its id) or the attempt is a stale or foreign
   * writer, refused like one.
   */
  strict = false,
): boolean {
  if (strict && (lease.runnerId === undefined || lease.attempt === undefined)) return true;
  if (lease.runnerId === undefined) return false;
  return row.runnerId !== lease.runnerId || (lease.attempt !== undefined && row.attempts !== lease.attempt);
}

/** Row conditions for "still held by this lease" (none for a body without one). */
export function holding(lease: RunnerLease) {
  if (lease.runnerId === undefined) return [];
  return [
    eq(dispatches.runnerId, lease.runnerId),
    ...(lease.attempt !== undefined ? [eq(dispatches.attempts, lease.attempt)] : []),
  ];
}

/**
 * The live dispatches among `rows` this runner still holds as it read them: a turn requeued and claimed again since
 * (by another runner, or as a new attempt) keeps the lease its new claim holds.
 */
export function stillHeld(runnerId: string, rows: readonly Pick<DispatchRow, 'id' | 'attempts'>[]) {
  return and(
    inArray(dispatches.state, [...LIVE]),
    or(...rows.map((row) => and(eq(dispatches.id, row.id), ...holding({ runnerId, attempt: row.attempts })))),
  );
}
