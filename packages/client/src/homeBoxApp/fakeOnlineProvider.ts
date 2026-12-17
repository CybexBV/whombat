/**
 * A stand-in for an online provider's device authorization, as Home Connect documents it (the OAuth 2.0 device flow,
 * RFC 8628), for the demo Home box, tests and the visual harness. It answers what a Home box's drivers would get from
 * the provider's two endpoints, and plays the owner at the provider's own page (`approve`, `deny`). It is never a
 * provider: no address is called, every code is made up here, and the tokens it “gives” are a word, never a secret.
 *
 * - The device authorization endpoint answers a device code, a short user code, the provider's public page, how long
 *   the codes hold and the interval between asks, as the provider's JSON body (`authorize`).
 * - The token endpoint answers `authorization_pending` until the owner says yes or no, `slow_down` (and asks 5 seconds
 *   more from then on) when asked sooner than the interval, `access_denied`, `expired_token`, tokens once, and
 *   `invalid_grant` for a device code it doesn't hold or used up (`token`).
 * - A fault queued for the next ask answers it instead: unreachable, timed out, a 5xx, a 429 with Retry-After, a
 *   refusal, or an answer out of shape (another page, no device code, a device code equal to the user code, too short a
 *   time, too long an interval, the page with the device code in it).
 */
import type { OnlineReadScope, OnlineTokenAnswer } from '@whombat/home-api/v2';

/** The provider's documented public page for its device sign-in. */
export const FAKE_HOME_CONNECT_PAGE = 'https://api.home-connect.com/security/oauth/device_verify';

/** What the drivers get from the device authorization endpoint. */
export type FakeOnlineAuthorization =
  | { kind: 'answer'; status: 200; body: Record<string, unknown> }
  | { kind: 'http'; status: number; retryAfterSeconds: number | null }
  | { kind: 'unreachable' }
  | { kind: 'timeout' };

/** A one-off fault for the next ask of an endpoint. */
export type FakeOnlineProviderFault =
  | 'unreachable'
  | 'timeout'
  | 'server_error'
  | 'rate_limited'
  | 'rejected'
  | 'other_page'
  | 'no_device_code'
  | 'device_is_user_code'
  | 'short_expiry'
  | 'long_interval'
  | 'complete_page_only'
  | 'not_json';

export interface FakeOnlineProviderOptions {
  now(): number;
  /** The provider's public page it names; Home Connect's documented one when left out. */
  verification?: string;
  /** Seconds the codes hold (Home Connect: 300 when left out). */
  expiresIn?: number;
  /** Seconds between asks it allows (5 when left out). */
  interval?: number;
  /** Seconds a 429 asks to wait. */
  retryAfter?: number;
  /** Random bytes, for codes; the platform's when left out. */
  random?: (bytes: number) => Uint8Array;
}

interface Grant {
  userCode: string;
  scopes: readonly OnlineReadScope[];
  expires: number;
  intervalMs: number;
  lastAsk: number | null;
  decided: { yes: true; granted: readonly OnlineReadScope[] } | { yes: false } | null;
  used: boolean;
}

// RFC 8628 §6.1: consonants only, so a code spells no word and reads alike in either case.
const USER_CODE_LETTERS = 'BCDFGHJKLMNPQRSTVWXZ';
const DEVICE_CODE_LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

function platformRandom(bytes: number): Uint8Array {
  const out = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(out);
  return out;
}

export function createFakeOnlineProvider(options: FakeOnlineProviderOptions) {
  const random = options.random ?? platformRandom;
  const page = options.verification ?? FAKE_HOME_CONNECT_PAGE;
  const expiresIn = options.expiresIn ?? 300;
  const interval = options.interval ?? 5;
  const retryAfter = options.retryAfter ?? 60;
  const grants = new Map<string, Grant>();
  const faults = { authorize: [] as FakeOnlineProviderFault[], token: [] as FakeOnlineProviderFault[] };
  const asked = { authorize: 0, token: 0 };

  const pick = (letters: string, n: number) =>
    [...random(n)].map((b) => letters[b % letters.length] as string).join('');

  function failure(fault: FakeOnlineProviderFault): FakeOnlineAuthorization | null {
    switch (fault) {
      case 'unreachable':
        return { kind: 'unreachable' };
      case 'timeout':
        return { kind: 'timeout' };
      case 'server_error':
        return { kind: 'http', status: 503, retryAfterSeconds: null };
      case 'rate_limited':
        return { kind: 'http', status: 429, retryAfterSeconds: retryAfter };
      case 'rejected':
        return { kind: 'http', status: 400, retryAfterSeconds: null };
      default:
        return null;
    }
  }

  /** The device authorization endpoint, asked for `scopes`. */
  function authorize(scopes: readonly OnlineReadScope[]): FakeOnlineAuthorization {
    asked.authorize++;
    const fault = faults.authorize.shift();
    const failed = fault ? failure(fault) : null;
    if (failed) return failed;
    const deviceCode = pick(DEVICE_CODE_LETTERS, 43);
    const userCode = `${pick(USER_CODE_LETTERS, 4)}-${pick(USER_CODE_LETTERS, 4)}`;
    const holds = fault === 'short_expiry' ? 30 : expiresIn;
    grants.set(deviceCode, {
      userCode,
      scopes,
      expires: options.now() + holds * 1000,
      intervalMs: interval * 1000,
      lastAsk: null,
      decided: null,
      used: false,
    });
    const body: Record<string, unknown> = {
      device_code: deviceCode,
      user_code: userCode,
      verification_uri: page,
      // Documented by the provider with the device code in it: a Home box never reads it.
      verification_uri_complete: `${page}?user_code=${userCode}&device_code=${deviceCode}`,
      expires_in: holds,
      interval,
    };
    if (fault === 'other_page') body.verification_uri = 'https://login.example.com/device';
    if (fault === 'no_device_code') delete body.device_code;
    if (fault === 'device_is_user_code') body.device_code = userCode;
    if (fault === 'long_interval') body.interval = 120;
    if (fault === 'complete_page_only') delete body.verification_uri;
    if (fault === 'not_json') return { kind: 'answer', status: 200, body: { html: '<html></html>' } };
    return { kind: 'answer', status: 200, body };
  }

  /** The token endpoint, asked with a device code; what the provider granted when tokens came. */
  function token(deviceCode: string): { answer: OnlineTokenAnswer; granted: readonly OnlineReadScope[] } {
    asked.token++;
    const none = { granted: [] as readonly OnlineReadScope[] };
    const fault = faults.token.shift();
    if (fault) {
      const failed = failure(fault);
      if (failed?.kind === 'http')
        return {
          ...none,
          answer: { kind: 'http', status: failed.status, retryAfterSeconds: failed.retryAfterSeconds },
        };
      if (failed) return { ...none, answer: failed as OnlineTokenAnswer };
      return { ...none, answer: { kind: 'bad_response' } };
    }
    const grant = grants.get(deviceCode);
    if (!grant || grant.used) return { ...none, answer: { kind: 'error', error: 'invalid_grant' } };
    const now = options.now();
    if (now >= grant.expires) return { ...none, answer: { kind: 'error', error: 'expired_token' } };
    const tooSoon = grant.lastAsk !== null && now - grant.lastAsk < grant.intervalMs;
    grant.lastAsk = now;
    if (tooSoon) {
      grant.intervalMs += 5_000;
      return { ...none, answer: { kind: 'error', error: 'slow_down' } };
    }
    if (grant.decided === null) return { ...none, answer: { kind: 'error', error: 'authorization_pending' } };
    if (!grant.decided.yes) {
      grant.used = true;
      return { ...none, answer: { kind: 'error', error: 'access_denied' } };
    }
    grant.used = true;
    return { answer: { kind: 'tokens' }, granted: grant.decided.granted };
  }

  const byUserCode = (userCode: string) =>
    [...grants.values()].find((g) => g.userCode === userCode.toUpperCase() && !g.used) ?? null;

  return {
    page,
    authorize,
    token,
    /** The owner said yes at the provider's page for `userCode`, granting what was asked unless told otherwise. */
    approve(userCode: string, granted?: readonly OnlineReadScope[]): boolean {
      const grant = byUserCode(userCode);
      if (!grant || options.now() >= grant.expires) return false;
      grant.decided = { yes: true, granted: granted ?? grant.scopes };
      return true;
    },
    /** The owner said no at the provider's page. */
    deny(userCode: string): boolean {
      const grant = byUserCode(userCode);
      if (!grant) return false;
      grant.decided = { yes: false };
      return true;
    },
    /** Answers the next ask of `endpoint` with `fault` instead. */
    fail(endpoint: 'authorize' | 'token', fault: FakeOnlineProviderFault) {
      faults[endpoint].push(fault);
    },
    /** How often each endpoint was asked. */
    asked: () => ({ ...asked }),
    /** The user codes it holds and nobody used yet, for the owner's part in a test. */
    open: () => [...grants.values()].filter((g) => !g.used).map((g) => g.userCode),
  };
}

export type FakeOnlineProvider = ReturnType<typeof createFakeOnlineProvider>;
