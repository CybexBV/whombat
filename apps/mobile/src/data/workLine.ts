/**
 * The work at a glance on a Chat row: the work line's bar (which steps are done, which are at work). The words are the
 * shared `@whombat/client` `workLine.ts`. Pure.
 */
import type { WorkProgress } from '@whombat/client';

/* The work line's bar ----------------------------------------------------------------------------------------------- */

export type WorkSegment = 'done' | 'working' | 'todo';

/** At most this many segments: a longer list of tasks reads as a share of them. */
const MAX_SEGMENTS = 12;

/** The bar's segments for a count (members answered, tasks done; those at work breathe); none for a sweep or nothing. */
export function workSegments(progress: WorkProgress): WorkSegment[] {
  if (progress?.kind !== 'steps' || progress.total <= 0) return [];
  const total = Math.min(progress.total, MAX_SEGMENTS);
  const scale = total / progress.total;
  const done = Math.min(total, Math.round(progress.done * scale));
  const working = Math.min(
    total - done,
    Math.max(progress.working > 0 ? 1 : 0, Math.round(progress.working * scale)),
  );
  return Array.from({ length: total }, (_, i) =>
    i < done ? 'done' : i < done + working ? 'working' : 'todo',
  );
}
