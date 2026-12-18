/**
 * Passkey relying-party ID and origin rules shared between Whombat and Whombat Home.
 *
 * Each RP ID is strictly bound to its own origins so a touch made on another box's page or on a different RP can never
 * satisfy this box's check.
 */
import { ownAddressOrigin } from '@whombat/protocol/own-address';
import {
  HOSTED_APP_ORIGIN,
  HOSTED_APP_RP_ID,
  isPersonalPasskeyRpId,
  PASSKEY_ANDROID_ORIGINS,
  PERSONAL_PASSKEY_IOS_ORIGIN,
  PERSONAL_PASSKEY_RP_ID,
  personalPasskeyOrigins,
  personalPasskeyRpIdFor,
} from '@whombat/protocol/session';

/** Minimal transport description needed to choose a personal passkey RP ID for a session. */
export type PasskeySessionTransport =
  | { via: 'relay' }
  | {
      via: 'direct';
      page: { origin: string; secureContext: boolean } | null;
    };

/**
 * The origins a box passkey of `rpId` (the box's own host) may carry: that host's page and the Android apps (Whombat and
 * Whombat Home, both signed with the release key).
 */
export function boxPasskeyOrigins(rpId: string): string[] {
  return [ownAddressOrigin(rpId), ...PASSKEY_ANDROID_ORIGINS];
}

/** The hosted app origins this box accepts (`https://app.whombat.com` plus an optional configured dev app URL). */
export function personalPasskeyHostedOrigins(configuredAppUrl?: string | null): string[] {
  const configured = configuredAppUrl ? new URL(configuredAppUrl).origin : null;
  return configured && configured !== HOSTED_APP_ORIGIN
    ? [HOSTED_APP_ORIGIN, configured]
    : [HOSTED_APP_ORIGIN];
}

/** Whether `origin` is one of the hosted unified app origins. */
export function isHostedAppOrigin(
  origin: string | null | undefined,
  hostedOrigins: readonly string[] = [HOSTED_APP_ORIGIN],
): boolean {
  return typeof origin === 'string' && hostedOrigins.includes(origin);
}

/**
 * The origins allowed for a personal passkey RP ID (`app.whombat.com` or `whombat.app`):
 * - `app.whombat.com` accepts only the hosted app origin(s) and Android app origins (never `https://whombat.app`);
 * - `whombat.app` accepts this box's own-address pages and native apps.
 * When `appsOnly` is true, browser origins are excluded unless `allowHostedAppOrigin` permits the hosted app origin.
 */
export function personalPasskeyOriginsFor(options: {
  rpId: string;
  hosts: readonly string[];
  hostedOrigins?: readonly string[];
  appsOnly?: boolean;
  allowHostedAppOrigin?: boolean;
}): string[] {
  const hosted = options.hostedOrigins ?? [HOSTED_APP_ORIGIN];
  if (options.rpId === HOSTED_APP_RP_ID) {
    if (options.appsOnly) {
      return options.allowHostedAppOrigin
        ? [...hosted, ...PASSKEY_ANDROID_ORIGINS]
        : [...PASSKEY_ANDROID_ORIGINS];
    }
    return [...hosted, ...PASSKEY_ANDROID_ORIGINS];
  }
  if (!options.hosts.length) return [];
  if (options.rpId === PERSONAL_PASSKEY_RP_ID) {
    return options.appsOnly
      ? [PERSONAL_PASSKEY_IOS_ORIGIN, ...PASSKEY_ANDROID_ORIGINS]
      : [
          ...options.hosts.map((h) => `https://${h}`),
          PERSONAL_PASSKEY_IOS_ORIGIN,
          ...PASSKEY_ANDROID_ORIGINS,
        ];
  }
  return [];
}

/** All origins accepted for personal passkeys across this box's hosts, the hosted app, and native apps. */
export function allPersonalPasskeyOrigins(
  hosts: readonly string[],
  hostedOrigins: readonly string[] = [HOSTED_APP_ORIGIN],
): string[] {
  return hosts.length ? personalPasskeyOrigins(hosts, hostedOrigins) : [];
}

/**
 * The personal passkey RP ID suited for a session: `app.whombat.com` when the session came from the hosted app origin
 * or when a relay/native client asks for it explicitly (`requestedRpId`); otherwise `whombat.app`. Returns null when
 * the box has no own address host.
 */
export function personalPasskeyRpIdForSession(options: {
  ownHost: string | null | undefined;
  transport?: PasskeySessionTransport;
  hostedOrigins?: readonly string[];
  requestedRpId?: string | null;
}): string | null {
  if (!personalPasskeyRpIdFor(options.ownHost)) return null;
  const hosted = options.hostedOrigins ?? [HOSTED_APP_ORIGIN];
  if (options.transport?.via === 'direct') {
    const origin = options.transport.page?.origin ?? null;
    if (isHostedAppOrigin(origin, hosted)) return HOSTED_APP_RP_ID;
    if (origin !== null) return PERSONAL_PASSKEY_RP_ID;
    return options.requestedRpId && isPersonalPasskeyRpId(options.requestedRpId)
      ? options.requestedRpId
      : PERSONAL_PASSKEY_RP_ID;
  }
  if (options.requestedRpId && isPersonalPasskeyRpId(options.requestedRpId)) return options.requestedRpId;
  return PERSONAL_PASSKEY_RP_ID;
}

/**
 * The origins a Home box accepts for a passkey under `app.whombat.com` or `whombat.app`. Unlike a Whombat box's own
 * personal-passkey page check, a Home box can also be used before it has an own address (via a linked Whombat or on
 * the home network from the phone app), so `app.whombat.com` works with the hosted app and Android origins and
 * `whombat.app` works with the native apps plus any own-address hosts the Home box serves.
 */
export function homePasskeyOrigins(options: {
  rpId: string;
  ownHosts?: readonly string[];
  hostedOrigins?: readonly string[];
  appsOnly?: boolean;
}): string[] {
  const hosted = options.hostedOrigins ?? [HOSTED_APP_ORIGIN];
  if (options.rpId === HOSTED_APP_RP_ID) {
    // iOS AuthenticationServices sends `https://app.whombat.com` for `webcredentials:app.whombat.com`,
    // matching `HOSTED_APP_ORIGIN`, so native app-only checks must still include `HOSTED_APP_ORIGIN`.
    return options.appsOnly
      ? [...new Set([HOSTED_APP_ORIGIN, ...PASSKEY_ANDROID_ORIGINS])]
      : [...hosted, ...PASSKEY_ANDROID_ORIGINS];
  }
  if (options.rpId === PERSONAL_PASSKEY_RP_ID) {
    const ownOrigins = options.appsOnly ? [] : (options.ownHosts ?? []).map(ownAddressOrigin);
    return [...new Set([...ownOrigins, PERSONAL_PASSKEY_IOS_ORIGIN, ...PASSKEY_ANDROID_ORIGINS])];
  }
  return [];
}
