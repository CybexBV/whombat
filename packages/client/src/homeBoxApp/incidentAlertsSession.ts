import type { NotifyAlertOpenOutput } from '@whombat/home-api/v2';
import type { HomeAppApi } from './api';

interface AlertSession {
  id: number;
  current: () => boolean;
}

// One app and query client can outlive several sealed sessions. A fresh key keeps a reconnect's read
// independent of an earlier request still in flight, even when both devices have the very same ref.
const sessions = new WeakMap<HomeAppApi, AlertSession>();
const offline: AlertSession = { id: 0, current: () => false };
let nextId = 0;
export function alertSession(api: HomeAppApi | null): AlertSession | undefined {
  if (!api?.reviewSession) return undefined;
  const previous = sessions.get(api);
  if (previous?.current()) return previous;
  const current = api.reviewSession();
  // While offline the last read can still be shown, but its session cannot send.
  if (!current) return previous ?? offline;
  const session = { id: ++nextId, current };
  sessions.set(api, session);
  return session;
}

// Carry the tap's session through to the page without adding anything to the Home API result.
export const tapSessions = new WeakMap<NotifyAlertOpenOutput, AlertSession>();
