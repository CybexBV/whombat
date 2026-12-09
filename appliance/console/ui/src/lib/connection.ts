import type { ServerState } from './api';

/**
 * The page polls every second while active (unlocked, pairing, signing in, installing or recovering) and every 2 s
 * while paired and locked on a calm desk, tolerating the server being away for a moment: for less than `QUIET_MS`
 * nothing changes on screen, then a quiet hint appears.
 */
export const POLL_MS = 1000;
export const IDLE_POLL_MS = 2000;
export const QUIET_MS = 10_000;

export type Connection = 'ok' | 'hiccup' | 'lost';

/** `failingSince`: when the first failed poll after the last good one happened (null while polls succeed). */
export function connectionStatus(failingSince: number | null, now: number): Connection {
  if (failingSince === null) return 'ok';
  return now - failingSince >= QUIET_MS ? 'lost' : 'hiccup';
}

/** How long to wait before the next `/api/state` poll. */
export function pollIntervalMs(state: ServerState | null, failing: boolean): number {
  if (failing || !state || state.mode !== 'console') return POLL_MS;
  const d = state.desk;
  if (!d?.paired || d.lock.state !== 'locked' || d.pairing || d.talk || state.claim?.signIn) return POLL_MS;
  return IDLE_POLL_MS;
}
