/**
 * Pure URL and tab-storage helpers for OAuth return redirects (`/connect/google`, `/connect/microsoft`,
 * `/connect/<catalogId>`). Kept free of `@whombat/core/contracts` and `@whombat/core/domain` so hosted boot
 * screens can parse redirect parameters without pulling contract barrels.
 */
import { z } from 'zod';
import type { ConnectionState } from '../session/types';
import { expiringRecord, type KeyValueStorage } from '../storage/expiring';

/** Hosted-UI redirect path for managed Google OAuth returns (mirrors `@whombat/core/domain`'s `managedGoogleRedirectPath`). */
export const MANAGED_GOOGLE_REDIRECT_PATH = '/connect/google';

/** Query parameter set on return paths when OAuth exchange fails (mirrors `CONNECT_ERROR_PARAM`). */
const CONNECT_ERROR_PARAM = 'connect_error';

/** Rejects `.` / `..` segments including percent-encoded forms so return paths stay inside this Whombat. */
const DOT_SEGMENT = /(^|\/)(\.|%2e){1,2}(?=\/|$)/i;

const ReturnPathLocal = z
  .string()
  .max(500)
  .regex(/^\/(?!\/)[^\s\\]*$/, 'Expected a path on this Whombat')
  .refine((path) => !DOT_SEGMENT.test(path.split(/[?#]/)[0] ?? ''), 'Expected a path on this Whombat');

export const GOOGLE_CONNECT_KEY = 'whombat:google-connect';
/** Google's state lives 10 minutes on the appliance; a held connect is forgotten after 30. */
const HOLD_MS = 30 * 60_000;

/** The connect this tab started: which Whombat, and where it comes back to. */
export interface HeldGoogleConnect {
  device: string;
  returnTo: string;
  /** When it was held. */
  at: number;
  /** A catalog connection's sign-in, finished with `connections.finishOAuth`; absent for Google or Microsoft. */
  flow?: 'connection';
}

const GoogleConnect = z.object({
  device: z.string().min(1),
  returnTo: z.string().refine((p) => ReturnPathLocal.safeParse(p).success),
  flow: z.literal('connection').optional(),
});

/** The tab's storage, or how to reach it (reaching `sessionStorage` may throw). */
type TabStorage = KeyValueStorage | (() => KeyValueStorage);

const connectRecord = (storage: TabStorage, now: number) =>
  expiringRecord({
    storage: typeof storage === 'function' ? storage : () => storage,
    key: GOOGLE_CONNECT_KEY,
    schema: GoogleConnect,
    ttlMs: HOLD_MS,
    legacy: { ttlMs: HOLD_MS },
    now: () => now,
  });

/** Holds the connect (or forgets it); false when it couldn't be held (`/connect/google` then opens the last used). */
export function holdGoogleConnect(
  storage: TabStorage,
  connect: { device: string; returnTo: string; flow?: 'connection' } | null,
  now: number = Date.now(),
): boolean {
  const record = connectRecord(storage, now);
  if (connect) return record.hold(connect);
  record.clear();
  return true;
}

export function heldGoogleConnect(storage: TabStorage, now: number = Date.now()): HeldGoogleConnect | null {
  const held = connectRecord(storage, now).entry();
  return held ? { ...held.value, at: held.heldAt } : null;
}

/** What Google put on the redirect. */
export interface GoogleReturn {
  /** Microsoft 365's return, or a catalog connection's (`/connect/connection`, or a held `flow: 'connection'`). */
  provider?: 'microsoft' | 'connection';
  code: string | null;
  state: string | null;
  error: string | null;
  /** Authorization server issuer parameter when supplied by a catalog connection. */
  iss?: string | null;
}

/**
 * The hosted UI's return route of a catalog connection's OAuth sign-in on a managed Whombat:
 * `/connect/<catalogId>`, any entry except Google's and Microsoft's own routes.
 */
export function isManagedConnectionReturn(pathname: string): boolean {
  const m = /^\/connect\/([a-z][a-z0-9_]{1,30})$/.exec(pathname);
  return !!m && m[1] !== 'google' && m[1] !== 'microsoft';
}

/** `/connect/google?code=…&state=…` (or `?error=…&state=…`), Microsoft's and a connection's; null on any other path. */
export function readGoogleReturn(location: Pick<Location, 'pathname' | 'search'>): GoogleReturn | null {
  if (
    location.pathname !== MANAGED_GOOGLE_REDIRECT_PATH &&
    location.pathname !== '/connect/microsoft' &&
    !isManagedConnectionReturn(location.pathname)
  )
    return null;
  const q = new URLSearchParams(location.search);
  const pick = (name: string) => {
    const v = q.get(name);
    return v ? v : null;
  };
  return {
    code: pick('code'),
    state: pick('state'),
    error: pick('error'),
    ...(location.pathname === '/connect/microsoft' ? { provider: 'microsoft' as const } : {}),
    ...(isManagedConnectionReturn(location.pathname) ? { provider: 'connection' as const } : {}),
    ...(pick('iss') ? { iss: pick('iss') } : {}),
  };
}

/** Whether a finished connect goes to another page (a full address), not a path on this one. */
export function isOtherPage(to: string): boolean {
  return /^https?:\/\//i.test(to);
}

/** The return path with `connect_error=<code>`, for a return that can't be finished (no state, no answer). */
export function withConnectError(returnTo: string, code: string): string {
  const [path, query = ''] = returnTo.split('?', 2) as [string, string?];
  const q = new URLSearchParams(query);
  q.set(CONNECT_ERROR_PARAM, code);
  return `${path}?${q.toString()}`;
}

/**
 * What `/connect/google` does as its session to the Whombat changes: send Google's answer once the session is open
 * (only once), give up when it closed for good or can't get through (so the screen never waits for ever), else
 * wait. A close of its own (`closed`: the screen went away) is not a failure.
 */
export function googleFinishStep(state: ConnectionState, sent: boolean): 'send' | 'give_up' | 'wait' {
  if (sent) return 'wait';
  if (state.status === 'open') return 'send';
  if (state.status === 'closed') return state.reason === 'closed' ? 'wait' : 'give_up';
  if (state.status === 'reconnecting' && state.attempt >= 2) return 'give_up';
  return 'wait';
}
