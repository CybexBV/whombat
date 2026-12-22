/** The answers about gates, garage doors and locks in a Home box's query cache, and how old each is (Home API 2.55). */
import type { QueryClient } from '@tanstack/query-core';
import type { Reading } from '@whombat/home-api';
import type { AccessPoint, HomeCallOutput } from '@whombat/home-api/v2';
import { elapsedNow } from '../homeBox/elapsed';
import { QUERY_ROOT } from '../query/keys';

type AccessAnswer = HomeCallOutput<'access'>;

export const ACCESS_READS = [QUERY_ROOT, 'homeBox', { call: 'access' }] as const;

const arrived = new WeakMap<object, { steady: number; wall: number }>();

/** Notes when an answer arrived. One without a note was saved, or came some other way, and counts as old. */
export function accessArrived(answer: AccessAnswer): AccessAnswer {
  arrived.set(answer, { steady: elapsedNow(), wall: Date.now() });
  return answer;
}

/**
 * How long ago an answer arrived. A phone's steady clock may stand still while it sleeps, so the longer of the two
 * counts: a door must look unknown too soon rather than closed too long.
 */
export function accessAge(answer: AccessAnswer | null | undefined): number {
  const at = answer ? arrived.get(answer) : undefined;
  return at ? Math.max(elapsedNow() - at.steady, Date.now() - at.wall, 0) : Number.POSITIVE_INFINITY;
}

/** The door as an answer to a press tells it, in what was read. The rest of that read stays as old as it is. */
export function putAccess(qc: QueryClient, point: AccessPoint): void {
  qc.setQueriesData<AccessAnswer>({ queryKey: ACCESS_READS }, (old) => {
    if (!old?.points.some((p) => p.device === point.device)) return old;
    const next = { ...old, points: old.points.map((p) => (p.device === point.device ? point : p)) };
    const at = arrived.get(old);
    if (at) arrived.set(next, at);
    return next;
  });
}

/** Whether a live value says that a door on the screen now stands otherwise than its last answer. */
export function accessStateChanged(
  qc: QueryClient,
  changes: readonly { value: string; reading: Reading | null }[],
): boolean {
  const points = qc
    .getQueriesData<AccessAnswer>({ queryKey: ACCESS_READS })
    .flatMap(([, answer]) => answer?.points ?? []);
  return changes.some(({ value, reading }) =>
    points.some(
      (p) =>
        value === `${p.device}.open` ||
        value === `${p.device}.obstructed` ||
        (value === `${p.device}.state` && !(reading?.kind === 'state' && reading.state === p.state)),
    ),
  );
}
