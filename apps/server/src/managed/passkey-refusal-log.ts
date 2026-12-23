/**
 * Structured, PII-free logging for every refused passkey ceremony on the box.
 *
 * Every field is drawn from a small closed set so logs diagnose which site, passkey kind, route, operation and reason
 * caused a refusal without ever recording names, account IDs, endpoint IDs, credential IDs, box labels/hosts, raw
 * origins, IP addresses, or user handles.
 */
import { createHash } from 'node:crypto';
import {
  classifyWebAuthnError,
  isHostedAppOrigin,
  PasskeyCheckError,
  type PasskeyCheckReason,
} from '@whombat/box-link/passkeys';
import {
  HOSTED_APP_ORIGIN,
  HOSTED_APP_RP_ID,
  PASSKEY_ANDROID_ORIGINS,
  PERSONAL_PASSKEY_IOS_ORIGIN,
  PERSONAL_PASSKEY_RP_ID,
  parsePasskeyUserHandle,
  type WebAuthnAuthenticationResponse,
  type WebAuthnRegistrationResponse,
} from '@whombat/protocol/session';
import type { EndpointPlatform } from '../db/schema/managed';
import type { Services } from '../services';
import { isLoopbackAddress, isPrivateAddress, isTailscaleAddress } from './direct/network';
import type { SessionTransport } from './direct/transport';

/** Closed set describing which client surface originated a refused passkey ceremony. */
export type PasskeyRefusalSite = 'hosted' | 'own_address' | 'local' | 'app' | 'unknown';

/** Closed set describing which kind of passkey was involved in a refused ceremony. */
export type PasskeyRefusalKind =
  | 'personal_hosted'
  | 'personal_legacy'
  | 'box'
  | 'shared'
  | 'hosted_legacy'
  | 'unknown';

/** Closed set describing how the session reached the box. */
export type PasskeyRefusalRoute = 'lan' | 'tailscale' | 'door' | 'open' | 'relay' | 'unknown';

/** All box session operations that perform a passkey ceremony. */
export const PASSKEY_CEREMONY_OPS = [
  'enroll.passkey',
  'passkey.register.begin',
  'passkey.register',
  'passkey.link',
  'passkey.confirm.begin',
  'passkey.confirm',
  'boxPasskey.enroll.begin',
  'boxPasskey.enroll',
  'boxPasskey.register.begin',
  'boxPasskey.register',
  'personalPasskey.begin',
  'personalPasskey.register',
  'personalPasskey.record',
  'personalPasskey.link',
  'personalPasskey.retireLegacy',
  'remoteHelp.confirmBegin',
  'remoteHelp.start',
  'bring.handOver',
  'backup.passkeyKey.set',
  'backup.passkeyKey.verifyBegin',
  'backup.passkeyKey.verifyConfirm',
] as const;

export type PasskeyCeremonyOp = (typeof PASSKEY_CEREMONY_OPS)[number];

const PASSKEY_CEREMONY_OP_SET: ReadonlySet<string> = new Set(PASSKEY_CEREMONY_OPS);

export function isPasskeyCeremonyOp(op: string): op is PasskeyCeremonyOp {
  return PASSKEY_CEREMONY_OP_SET.has(op);
}

/** Stable, closed-set reason codes for passkey ceremony refusals (never raw error messages or strings). */
export type PasskeyRefusalReason =
  | PasskeyCheckReason
  | 'unknown_credential'
  | 'removed_credential'
  | 'account_inactive'
  | 'wrong_account'
  | 'owner_only'
  | 'browser_page_must_use_box_passkey'
  | 'box_passkey_not_allowed'
  | 'joins_paused'
  | 'host_not_served'
  | 'address_moved'
  | 'passkeys_unavailable_here'
  | 'no_session'
  | 'begin_invalid'
  | 'begin_expired'
  | 'nonce_mismatch'
  | 'passkey_required'
  | 'passkey_wait'
  | 'passkey_on_other_site'
  | 'rate_limited'
  | 'validation_failed'
  | 'draining_unavailable'
  | 'not_allowed'
  | 'touch_invalid'
  | 'record_already_asked'
  | 'record_unavailable'
  | 'control_refused'
  | 'policy_device_bound_only'
  | 'passkey_limit'
  | 'passkey_exists'
  | 'credential_conflict'
  | 'keep_credential_invalid'
  | 'backup_not_verified'
  | 'backup_unavailable'
  | 'backup_key_invalid'
  | 'backup_key_changed'
  | 'backup_envelope_not_ready'
  | 'backup_key_unreadable'
  | 'backup_envelope_stale'
  | 'proof_invalid';

export interface PasskeyRefusalLogEntry {
  readonly op: PasskeyCeremonyOp;
  readonly site: PasskeyRefusalSite;
  readonly passkeyKind: PasskeyRefusalKind;
  readonly route: PasskeyRefusalRoute;
  readonly reason: PasskeyRefusalReason;
}

export type PasskeyCeremonyResponse =
  | Pick<WebAuthnAuthenticationResponse, 'response'>
  | Pick<WebAuthnRegistrationResponse, 'response'>
  | null
  | undefined;

export interface PasskeyRefusalContext {
  readonly op: PasskeyCeremonyOp;
  readonly reason: PasskeyRefusalReason;
  readonly transport?: SessionTransport | undefined;
  readonly response?: PasskeyCeremonyResponse;
  readonly row?: { readonly rpId: string | null; readonly ownerHandle?: string | null } | null | undefined;
  readonly expectedRpId?: string | null | undefined;
  readonly fallbackKind?: PasskeyRefusalKind | undefined;
  readonly ownHosts?: readonly string[] | undefined;
  readonly hostedOrigins?: readonly string[] | undefined;
  readonly relyingPartyRpId?: string | null | undefined;
  readonly platform?: EndpointPlatform | null | undefined;
}

const PASSKEY_ANDROID_ORIGIN_SET: ReadonlySet<string> = new Set(PASSKEY_ANDROID_ORIGINS);

/** Tracks thrown errors that already emitted a structured passkey refusal log line so callers never double-log. */
const loggedErrors = new WeakSet<object>();

export function markPasskeyRefusalLogged<T extends object>(err: T): T {
  loggedErrors.add(err);
  return err;
}

export function wasPasskeyRefusalLogged(err: unknown): boolean {
  return typeof err === 'object' && err !== null && loggedErrors.has(err);
}

/** Classifies how a session arrived at the box into a closed route set. */
export function classifyPasskeyRoute(transport: SessionTransport | undefined): PasskeyRefusalRoute {
  if (!transport) return 'unknown';
  if (transport.via === 'relay') return 'relay';
  switch (transport.network) {
    case 'lan':
    case 'loopback':
      return 'lan';
    case 'tailscale':
      return 'tailscale';
    case 'door':
      // A visitor that came through the relay by the box's PeerId runs under the door's rules, but is counted apart.
      return transport.door === 'open' ? 'open' : 'door';
  }
}

function extractClientDataOrigin(response: PasskeyCeremonyResponse): string | null {
  const encoded = response?.response?.clientDataJSON;
  if (typeof encoded !== 'string' || encoded.length === 0) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as { origin?: unknown };
    return typeof parsed.origin === 'string' ? parsed.origin : null;
  } catch {
    return null;
  }
}

function extractRpIdHash(response: PasskeyCeremonyResponse): Buffer | null {
  const resp = response?.response as { authenticatorData?: unknown } | undefined;
  if (typeof resp?.authenticatorData !== 'string' || resp.authenticatorData.length === 0) return null;
  try {
    const bytes = Buffer.from(resp.authenticatorData, 'base64url');
    return bytes.length >= 32 ? bytes.subarray(0, 32) : null;
  } catch {
    return null;
  }
}

function extractUserHandle(response: PasskeyCeremonyResponse): string | null {
  const resp = response?.response as { userHandle?: unknown } | undefined;
  return typeof resp?.userHandle === 'string' && resp.userHandle.length > 0 ? resp.userHandle : null;
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function isLocalOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    if (host === 'localhost' || host.endsWith('.local') || host.endsWith('.ts.net')) return true;
    return isLoopbackAddress(host) || isPrivateAddress(host) || isTailscaleAddress(host);
  } catch {
    return false;
  }
}

function matchesOwnHostOrigin(origin: string, ownHosts: readonly string[]): boolean {
  return ownHosts.some((host) => origin === `https://${host}`);
}

/** Classifies which client surface originated the ceremony without exposing any raw origin or host. */
export function classifyPasskeySite(input: {
  readonly transport?: SessionTransport | undefined;
  readonly response?: PasskeyCeremonyResponse;
  readonly ownHosts?: readonly string[] | undefined;
  readonly hostedOrigins?: readonly string[] | undefined;
  readonly platform?: EndpointPlatform | null | undefined;
}): PasskeyRefusalSite {
  const ownHosts = input.ownHosts ?? [];
  const hostedOrigins = input.hostedOrigins ?? [HOSTED_APP_ORIGIN];

  if (input.transport?.via === 'direct') {
    const page = input.transport.page;
    if (page === null) return 'app';
    if (isHostedAppOrigin(page.origin, hostedOrigins)) return 'hosted';
    if (matchesOwnHostOrigin(page.origin, ownHosts) || input.transport.network === 'door') {
      return 'own_address';
    }
    if (
      input.transport.network === 'lan' ||
      input.transport.network === 'tailscale' ||
      input.transport.network === 'loopback'
    ) {
      return 'local';
    }
    return 'unknown';
  }

  const clientOrigin = extractClientDataOrigin(input.response);
  if (
    clientOrigin &&
    (PASSKEY_ANDROID_ORIGIN_SET.has(clientOrigin) || clientOrigin === PERSONAL_PASSKEY_IOS_ORIGIN)
  ) {
    return 'app';
  }
  if (input.platform === 'ios' || input.platform === 'android') return 'app';
  if (clientOrigin) {
    if (isHostedAppOrigin(clientOrigin, hostedOrigins)) return 'hosted';
    if (matchesOwnHostOrigin(clientOrigin, ownHosts)) return 'own_address';
    if (isLocalOrigin(clientOrigin)) return 'local';
  }
  return 'unknown';
}

function classifyRpId(
  rpId: string,
  ownHosts: readonly string[],
  hostedRpIds: readonly string[],
  userHandle?: string | null,
): PasskeyRefusalKind {
  if (rpId === PERSONAL_PASSKEY_RP_ID) return 'personal_legacy';
  if (rpId === HOSTED_APP_RP_ID || hostedRpIds.includes(rpId)) {
    if (userHandle && parsePasskeyUserHandle(userHandle) !== null) return 'hosted_legacy';
    return 'personal_hosted';
  }
  if (ownHosts.includes(rpId)) return 'box';
  return 'unknown';
}

function hostedRpIdsFrom(hostedOrigins: readonly string[]): string[] {
  const out = new Set<string>([HOSTED_APP_RP_ID]);
  for (const origin of hostedOrigins) {
    try {
      out.add(new URL(origin).hostname);
    } catch {
      // ignore malformed origin
    }
  }
  return [...out];
}

/**
 * Classifies which kind of passkey was presented or requested.
 *
 * When a stored DB row is available (even a removed one), its stored `rpId` and `ownerHandle` decide. When no DB row
 * exists (e.g. an unknown credential), the 32-byte `rpIdHash` in `authenticatorData` is compared against the box's
 * known RP IDs so the log still identifies whether an `app.whombat.com`, `whombat.app`, or box passkey was tried.
 */
export function classifyPasskeyKind(input: {
  readonly row?: { readonly rpId: string | null; readonly ownerHandle?: string | null } | null | undefined;
  readonly response?: PasskeyCeremonyResponse;
  readonly expectedRpId?: string | null | undefined;
  readonly fallbackKind?: PasskeyRefusalKind | undefined;
  readonly ownHosts?: readonly string[] | undefined;
  readonly hostedOrigins?: readonly string[] | undefined;
  readonly relyingPartyRpId?: string | null | undefined;
}): PasskeyRefusalKind {
  if (input.row) {
    if (input.row.rpId === HOSTED_APP_RP_ID) return 'personal_hosted';
    if (input.row.rpId === PERSONAL_PASSKEY_RP_ID) return 'personal_legacy';
    if (input.row.rpId !== null) return 'box';
    return input.row.ownerHandle ? 'shared' : 'hosted_legacy';
  }

  const ownHosts = input.ownHosts ?? [];
  const hostedRpIds = hostedRpIdsFrom(input.hostedOrigins ?? [HOSTED_APP_ORIGIN]);
  const userHandle = extractUserHandle(input.response);
  const rpIdHash = extractRpIdHash(input.response);

  if (rpIdHash) {
    for (const hosted of hostedRpIds) {
      if (rpIdHash.equals(sha256(hosted))) {
        return userHandle && parsePasskeyUserHandle(userHandle) !== null
          ? 'hosted_legacy'
          : 'personal_hosted';
      }
    }
    if (rpIdHash.equals(sha256(PERSONAL_PASSKEY_RP_ID))) return 'personal_legacy';
    for (const host of ownHosts) {
      if (rpIdHash.equals(sha256(host))) return 'box';
    }
    if (input.relyingPartyRpId && rpIdHash.equals(sha256(input.relyingPartyRpId))) {
      if (userHandle && parsePasskeyUserHandle(userHandle) !== null) return 'hosted_legacy';
      return 'box';
    }
    return 'unknown';
  }

  if (input.expectedRpId) {
    const fromExpected = classifyRpId(input.expectedRpId, ownHosts, hostedRpIds, userHandle);
    if (fromExpected !== 'unknown') return fromExpected;
    if (input.relyingPartyRpId && input.expectedRpId === input.relyingPartyRpId) {
      return input.fallbackKind ?? 'box';
    }
  }

  return input.fallbackKind ?? 'unknown';
}

/** Maps a check or WebAuthn error to a stable reason code without ever forwarding error text. */
export function classifyPasskeyErrorReason(
  err: unknown,
  fallback: PasskeyRefusalReason = 'verification_failed',
): PasskeyRefusalReason {
  if (err instanceof PasskeyCheckError) return err.reason;
  const classified = classifyWebAuthnError(err);
  return classified === 'verification_failed' ? fallback : classified;
}

/** Builds the structured log entry for a refused passkey ceremony. */
export function buildPasskeyRefusalEntry(ctx: PasskeyRefusalContext): PasskeyRefusalLogEntry {
  return {
    op: ctx.op,
    site: classifyPasskeySite({
      transport: ctx.transport,
      response: ctx.response,
      ownHosts: ctx.ownHosts,
      hostedOrigins: ctx.hostedOrigins,
      platform: ctx.platform,
    }),
    passkeyKind: classifyPasskeyKind({
      row: ctx.row,
      response: ctx.response,
      expectedRpId: ctx.expectedRpId,
      fallbackKind: ctx.fallbackKind,
      ownHosts: ctx.ownHosts,
      hostedOrigins: ctx.hostedOrigins,
      relyingPartyRpId: ctx.relyingPartyRpId,
    }),
    route: classifyPasskeyRoute(ctx.transport),
    reason: ctx.reason,
  };
}

/** Logs one structured, PII-free line describing why a passkey ceremony was refused. */
export function logPasskeyRefusal(
  log: Pick<Services['log'], 'info'>,
  ctx: PasskeyRefusalContext,
): PasskeyRefusalLogEntry {
  const entry = buildPasskeyRefusalEntry(ctx);
  log.info(entry, 'passkey ceremony refused');
  return entry;
}
