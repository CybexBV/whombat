/**
 * Home API 2.42: the owner signs an online account in with its provider (`online.signIn`), by the provider's device
 * authorization (the OAuth 2.0 device flow of RFC 8628, as Home Connect documents it). 2.35 keeps the accounts and
 * reads through them (`online-services.ts`) but has no way to sign one in; this is that way, and nothing more.
 *
 * - **Off unless configured.** A Home box offers a provider's sign-in only when its operator configured it explicitly
 *   (`OnlineSignInSetting`): the provider's public page where the owner types the code, which must be on this
 *   contract's allowlist (`ONLINE_VERIFICATION_PAGES`). With no setting, the default, `online` says
 *   `signIn: 'not_offered'` and a start is refused `not_offered`. The box-wide switch must be on and the box must allow
 *   the connection out to the provider (`off`, `no_egress`).
 * - **Start, check, cancel.** `start` names an existing account, the exact revision the owner saw and the read scopes
 *   to ask for, exactly the account's own. The Home box asks the provider for a device authorization and answers, once,
 *   an opaque handle, the short code the owner types and the page to type it on. `check` asks the provider whether the
 *   owner finished there, never sooner than the provider allows (`checkAfter`); `cancel` drops the sign-in.
 * - **One handle, used once.** The handle is random and holds one sign-in of one account for the owner who started
 *   it: anyone else hears `unknown_handle`. It ends when the account is signed in, the provider refuses, its time runs
 *   out or the owner cancels, and when a new start replaces it (a Home box keeps one sign-in at a time); from then on
 *   it is unknown.
 * - **Nothing by itself.** The Home box asks the provider only for the owner's start or check: nothing polls in the
 *   background and nothing waits to be sent later. A sign-in nobody checks runs out, within
 *   `ONLINE_SIGN_IN_SECONDS_MAX` whatever the provider says.
 * - **No secrets in or out.** The provider's device code, the tokens and the box's client id stay with the drivers
 *   and their vault, and no input takes one. Only the start answer carries the short user code and the provider's
 *   public page, never the provider's `verification_uri_complete` (its documented example carries the device code); a
 *   check, a cancel and `online` never repeat either.
 * - **Read scopes only.** A start asks for `identify` and `monitor` at most; `settings` and `control` aren't words it
 *   takes. What the provider grants is recorded as 2.35 says: granted of what was asked, `unused` beyond it.
 *
 * It is the owner's alone, in their own session on the home network (`onlineSignInRouteAllowed`): never through a
 * Whombat's relay or the box's own Link, never an admin's, a linked Whombat's screen's or an assistant's, and never the
 * box's root socket for support (`onlineSignInForSupport`). Refusals are answers of the call, so no new error reaches
 * an older app. Below 2.42 the call is unknown and `online` says `not_offered` for every provider
 * (`onlineWithoutSignIn`).
 */
import { z } from 'zod';
import { Timestamp } from '../common.js';
import type { HomeCallSpec } from './call-spec.js';
import {
  ONLINE_OFFERED_SCOPES,
  OnlineAccountId,
  OnlineAccountRow,
  type OnlineOutput,
  OnlineProvider,
  OnlineRevision,
  type OnlineScope,
  type OnlineSignIn,
} from './online-services.js';
import type { HomeRole } from './people.js';
import type { HomeRoute } from './tunnel.js';

/** The minor of major 2 that brings the owner's sign-in of an online account. */
export const HOME_ONLINE_SIGN_IN_MINOR = 42;

/* Words and limits ------------------------------------------------------------------------------------------------ */

/** The one route a sign-in may come by: the home network, never a relay. */
export const ONLINE_SIGN_IN_ROUTES = ['home_network'] as const satisfies readonly HomeRoute[];

export function onlineSignInRouteAllowed(route: HomeRoute): boolean {
  return (ONLINE_SIGN_IN_ROUTES as readonly HomeRoute[]).includes(route);
}

/** A sign-in holds as long as the provider says, never longer than this, and is refused if it says less. */
export const ONLINE_SIGN_IN_SECONDS_MAX = 900;
export const ONLINE_SIGN_IN_SECONDS_MIN = 60;
/** Seconds between two asks of the provider: as it says, 5 when it says nothing, at most 60; `slow_down` adds 5. */
export const ONLINE_SIGN_IN_INTERVAL_DEFAULT = 5;
export const ONLINE_SIGN_IN_INTERVAL_MAX = 60;
export const ONLINE_SIGN_IN_SLOW_DOWN = 5;
/** Starts a Home box makes in an hour, so an app stuck in a loop can't wear out the provider's patience. */
export const ONLINE_SIGN_IN_STARTS_PER_HOUR = 10;

/** The scopes a sign-in may ask for: reads only. */
export const OnlineReadScope = z.enum(ONLINE_OFFERED_SCOPES);
export type OnlineReadScope = z.infer<typeof OnlineReadScope>;
const ReadScopes = z
  .array(OnlineReadScope)
  .min(1)
  .max(ONLINE_OFFERED_SCOPES.length)
  .refine((all) => new Set(all).size === all.length, 'each scope once');

/** A sign-in, by the handle the Home box made: 160 random bits, never a provider's code. */
export const OnlineSignInHandle = z.string().regex(/^osi_[a-z2-7]{32}$/);
export type OnlineSignInHandle = z.infer<typeof OnlineSignInHandle>;

/** The short code the owner types at the provider's page: letters and digits, groups joined by `-`. */
export const OnlineUserCode = z
  .string()
  .min(4)
  .max(16)
  .regex(/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/);
export type OnlineUserCode = z.infer<typeof OnlineUserCode>;

/**
 * Where each provider's public verification page may be: HTTPS on its own documented host, under the path of its
 * documented OAuth endpoints, one plain last segment, no port, user, query or fragment. The operator names the exact
 * page (`OnlineSignInSetting`), and a provider's answer naming any other page is a `bad_response`.
 */
export const ONLINE_VERIFICATION_PAGES = {
  home_connect: { origin: 'https://api.home-connect.com', path: '/security/oauth/' },
} as const satisfies Record<OnlineProvider, { readonly origin: string; readonly path: string }>;
export const ONLINE_VERIFICATION_MAX = 160;
const PAGE_SEGMENT = /^[A-Za-z0-9_-]{1,64}$/;

/** Whether `page` is exactly an allowed verification page of `provider`. */
export function onlineVerificationAllowed(provider: string, page: unknown): boolean {
  if (typeof page !== 'string' || page.length > ONLINE_VERIFICATION_MAX) return false;
  if (!Object.hasOwn(ONLINE_VERIFICATION_PAGES, provider)) return false;
  const { origin, path } = ONLINE_VERIFICATION_PAGES[provider as OnlineProvider];
  const prefix = `${origin}${path}`;
  return page.startsWith(prefix) && PAGE_SEGMENT.test(page.slice(prefix.length));
}

const VerificationPage = z.string().max(ONLINE_VERIFICATION_MAX);

/**
 * The operator's setting that switches one provider's sign-in on for a Home box: its exact verification page. The
 * client id and anything else the provider needs stay with the drivers, never here.
 */
export const OnlineSignInSetting = z
  .strictObject({ provider: OnlineProvider, verification: VerificationPage })
  .refine((s) => onlineVerificationAllowed(s.provider, s.verification), 'the provider’s allowed page');
export type OnlineSignInSetting = z.infer<typeof OnlineSignInSetting>;

/**
 * The operator's setting for `provider` among those configured, or null: none (the default), only other providers',
 * one that isn't exactly allowed, or two that disagree.
 */
export function onlineSignInSetting(
  provider: OnlineProvider,
  configured: readonly unknown[] | null | undefined,
): OnlineSignInSetting | null {
  if (!Array.isArray(configured)) return null;
  let found: OnlineSignInSetting | null = null;
  for (const raw of configured) {
    const parsed = OnlineSignInSetting.safeParse(raw);
    if (!parsed.success || parsed.data.provider !== provider) continue;
    if (found && found.verification !== parsed.data.verification) return null;
    found = parsed.data;
  }
  return found;
}

/**
 * How `online` says the owner may sign in with `provider`, for this asker: `device` only with the operator's setting,
 * at 2.42 or later, on the home network; `not_offered` otherwise.
 */
export function onlineSignInOffer(
  provider: OnlineProvider,
  configured: readonly unknown[] | null | undefined,
  asker: { readonly minor: number; readonly route: HomeRoute },
): OnlineSignIn {
  const offered =
    Number.isSafeInteger(asker.minor) &&
    asker.minor >= HOME_ONLINE_SIGN_IN_MINOR &&
    onlineSignInRouteAllowed(asker.route) &&
    onlineSignInSetting(provider, configured) !== null;
  return offered ? 'device' : 'not_offered';
}

/** `online` as an asker below 2.42 hears it: every provider's sign-in `not_offered`. The same object when it is. */
export function onlineWithoutSignIn(output: OnlineOutput): OnlineOutput {
  if (output.status !== 'accounts' || output.providers.every((p) => p.signIn === 'not_offered'))
    return output;
  return {
    ...output,
    providers: output.providers.map((p) =>
      p.signIn === 'not_offered' ? p : { ...p, signIn: 'not_offered' },
    ),
  };
}

/* `online.signIn`: input ------------------------------------------------------------------------------------------ */

export const OnlineSignInInput = z.discriminatedUnion('action', [
  /** Starts a sign-in of an existing account, at the revision seen, for exactly its read scopes. */
  z.strictObject({
    action: z.literal('start'),
    revision: OnlineRevision,
    account: OnlineAccountId,
    scopes: ReadScopes,
  }),
  /** Asks whether the owner finished at the provider's page. */
  z.strictObject({ action: z.literal('check'), handle: OnlineSignInHandle }),
  /** Drops the sign-in: nothing more is asked of the provider for it. */
  z.strictObject({ action: z.literal('cancel'), handle: OnlineSignInHandle }),
]);
export type OnlineSignInInput = z.infer<typeof OnlineSignInInput>;
export type OnlineSignInStartInput = Extract<OnlineSignInInput, { action: 'start' }>;
export type OnlineSignInHandleInput = Extract<OnlineSignInInput, { action: 'check' | 'cancel' }>;

/* `online.signIn`: output ----------------------------------------------------------------------------------------- */

/**
 * Why nothing was asked of the provider. For a start, checked in this order (`onlineSignInStartCheck`): another route
 * (`route`); the stored accounts can't be read (`unreadable`); a change since the revision named (`stale`); no such
 * account (`unknown_account`); a revoked one (`revoked`); its consent ended, so the owner renews it first
 * (`expired`); scopes other than exactly the account's (`scope_mismatch`); no sign-in configured for its provider
 * (`not_offered`); the box-wide switch off (`off`); no connection out allowed (`no_egress`); already
 * `ONLINE_SIGN_IN_STARTS_PER_HOUR` starts this hour (`too_often`). For a check or a cancel: `route`, or a handle this
 * box doesn't hold for this owner, used up, replaced or never given (`unknown_handle`).
 */
export const ONLINE_SIGN_IN_REFUSALS = [
  'route',
  'unreadable',
  'stale',
  'unknown_account',
  'revoked',
  'expired',
  'scope_mismatch',
  'not_offered',
  'off',
  'no_egress',
  'too_often',
  'unknown_handle',
] as const;
export const OnlineSignInRefusal = z.enum(ONLINE_SIGN_IN_REFUSALS);
export type OnlineSignInRefusal = z.infer<typeof OnlineSignInRefusal>;
/** The refusals that come with no revision: nothing about the accounts was read. */
const REFUSED_WITHOUT_REVISION: ReadonlySet<OnlineSignInRefusal> = new Set([
  'route',
  'unreadable',
  'unknown_handle',
]);

/**
 * Why a start failed after the provider was asked: it couldn't be reached, didn't answer in time, failed, said too
 * many (`retryAt` when it said until when), refused the box's request, or answered in a shape it doesn't document.
 * Nothing is pending.
 */
export const ONLINE_SIGN_IN_FAILURES = [
  'unreachable',
  'timeout',
  'provider_error',
  'rate_limited',
  'rejected',
  'bad_response',
] as const;
export const OnlineSignInFailure = z.enum(ONLINE_SIGN_IN_FAILURES);
export type OnlineSignInFailure = z.infer<typeof OnlineSignInFailure>;

/** Why the last check didn't reach an answer while the sign-in stays pending: it is tried again only when checked. */
export const ONLINE_SIGN_IN_WAITS = ['unreachable', 'timeout', 'provider_error', 'rate_limited'] as const;
export const OnlineSignInWait = z.enum(ONLINE_SIGN_IN_WAITS);
export type OnlineSignInWait = z.infer<typeof OnlineSignInWait>;

/**
 * Why a sign-in ended without signing in, its handle used up: the owner said no at the provider (`denied`); its time
 * ran out (`expired`); the account was revoked, forgotten or its consent ended meanwhile (`account_changed`); the box
 * stopped offering it (switch off, setting gone, no connection out: `not_offered`); the provider refused the box's
 * request (`rejected`) or answered in a shape it doesn't document (`bad_response`); the box couldn't keep the secret,
 * so nothing was signed in (`not_saved`).
 */
export const ONLINE_SIGN_IN_ENDS = [
  'denied',
  'expired',
  'account_changed',
  'not_offered',
  'rejected',
  'bad_response',
  'not_saved',
] as const;
export const OnlineSignInEnd = z.enum(ONLINE_SIGN_IN_ENDS);
export type OnlineSignInEnd = z.infer<typeof OnlineSignInEnd>;

const notAfter = (a: string, b: string) => Date.parse(a) <= Date.parse(b);

export const OnlineSignInOutput = z.discriminatedUnion('status', [
  /**
   * A start's answer, the only one with the code and the page: show them to the owner now, keep them nowhere, and
   * check after `checkAfter`, until `expires`.
   */
  z
    .strictObject({
      status: z.literal('started'),
      handle: OnlineSignInHandle,
      account: OnlineAccountId,
      provider: OnlineProvider,
      scopes: ReadScopes,
      userCode: OnlineUserCode,
      verification: VerificationPage,
      expires: Timestamp,
      checkAfter: Timestamp,
    })
    .refine((s) => onlineVerificationAllowed(s.provider, s.verification), 'the provider’s allowed page')
    .refine((s) => notAfter(s.checkAfter, s.expires), 'a check before it ends'),
  /** Not yet: check again after `checkAfter`. `failure` says why the last ask got no answer, if it got none. */
  z
    .strictObject({
      status: z.literal('pending'),
      handle: OnlineSignInHandle,
      account: OnlineAccountId,
      expires: Timestamp,
      checkAfter: Timestamp,
      failure: OnlineSignInWait.nullable(),
    })
    .refine((p) => notAfter(p.checkAfter, p.expires), 'a check before it ends'),
  /** Signed in: the secret is with the drivers, the accounts' new revision, the account as it is now. */
  z
    .strictObject({ status: z.literal('signed_in'), revision: OnlineRevision, account: OnlineAccountRow })
    .refine((s) => s.account.signedIn !== null && s.account.revoked === null, 'signed in'),
  z.strictObject({ status: z.literal('ended'), account: OnlineAccountId, why: OnlineSignInEnd }),
  z.strictObject({ status: z.literal('cancelled'), account: OnlineAccountId }),
  z
    .strictObject({
      status: z.literal('failed'),
      account: OnlineAccountId,
      failure: OnlineSignInFailure,
      retryAt: Timestamp.nullable(),
    })
    .refine(
      (f) => f.retryAt === null || f.failure === 'rate_limited',
      'a time to try again when rate limited',
    ),
  z
    .strictObject({
      status: z.literal('refused'),
      why: OnlineSignInRefusal,
      revision: OnlineRevision.nullable(),
    })
    .refine(
      (r) => (r.revision === null) === REFUSED_WITHOUT_REVISION.has(r.why),
      'the revision now, when the accounts were read',
    ),
]);
export type OnlineSignInOutput = z.infer<typeof OnlineSignInOutput>;
export type OnlineSignInStarted = Extract<OnlineSignInOutput, { status: 'started' }>;
export type OnlineSignInPendingAnswer = Extract<OnlineSignInOutput, { status: 'pending' }>;

const HANDLE_REFUSALS: ReadonlySet<OnlineSignInRefusal> = new Set(['route', 'unknown_handle']);

/**
 * Whether `output` is an answer the Home box may give to `input`: a start's for that account and exactly its scopes,
 * a check's or a cancel's for that handle. An app drops any other, and a start's code with it.
 */
export function onlineSignInAnswers(input: OnlineSignInInput, output: OnlineSignInOutput): boolean {
  switch (output.status) {
    case 'started':
      return (
        input.action === 'start' &&
        output.account === input.account &&
        output.scopes.length === input.scopes.length &&
        output.scopes.every((s) => input.scopes.includes(s))
      );
    case 'failed':
      return input.action === 'start' && output.account === input.account;
    case 'pending':
      return input.action === 'check' && output.handle === input.handle;
    case 'signed_in':
    case 'ended':
      return input.action === 'check';
    case 'cancelled':
      return input.action === 'cancel';
    case 'refused':
      return input.action === 'start' ? output.why !== 'unknown_handle' : HANDLE_REFUSALS.has(output.why);
  }
}

/* Checks the Home box makes, in order -------------------------------------------------------------------------- */

/** An account as the Home box holds it now, for a sign-in's checks. */
export interface OnlineSignInAccount {
  readonly account: string;
  readonly provider: OnlineProvider;
  readonly requested: readonly OnlineScope[];
  readonly revoked: boolean;
  /** When its consent ends, in milliseconds since the epoch. */
  readonly consentUntil: number;
}

/** What the box allows now, besides the account. */
export interface OnlineSignInBoxNow {
  readonly now: number;
  readonly route: HomeRoute;
  /** The box-wide switch. */
  readonly on: boolean;
  /** Whether the box lets the drivers reach the provider's sign-in now. */
  readonly egress: boolean;
  /** The operator's sign-in settings, as configured (`onlineSignInSetting` picks the provider's). */
  readonly settings: readonly unknown[] | null | undefined;
}

function accountUsable(account: OnlineSignInAccount, now: number): 'revoked' | 'expired' | null {
  if (account.revoked) return 'revoked';
  if (!Number.isFinite(now) || !(now < account.consentUntil)) return 'expired';
  return null;
}

function sameScopes(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && new Set(a).size === a.length && a.every((s) => b.includes(s));
}

/**
 * A start, checked in the order `ONLINE_SIGN_IN_REFUSALS` gives before anything is asked of the provider. A start
 * that passes replaces any sign-in the box holds; the box then asks the provider and answers `started` or `failed`.
 */
export function onlineSignInStartCheck(
  input: OnlineSignInStartInput,
  box: OnlineSignInBoxNow & {
    /** The accounts' revision now; null when the stored accounts can't be read. */
    readonly revision: string | null;
    /** The account named, as it is now; null when there is none. */
    readonly account: OnlineSignInAccount | null;
    /** Starts the box made in the hour before now. */
    readonly startsLastHour: number;
  },
):
  | {
      readonly do: 'start';
      readonly setting: OnlineSignInSetting;
      readonly scopes: readonly OnlineReadScope[];
    }
  | { readonly do: 'refuse'; readonly why: Exclude<OnlineSignInRefusal, 'unknown_handle'> } {
  if (!onlineSignInRouteAllowed(box.route)) return { do: 'refuse', why: 'route' };
  if (box.revision === null) return { do: 'refuse', why: 'unreadable' };
  if (input.revision !== box.revision) return { do: 'refuse', why: 'stale' };
  const { account } = box;
  if (account === null || account.account !== input.account) return { do: 'refuse', why: 'unknown_account' };
  const unusable = accountUsable(account, box.now);
  if (unusable) return { do: 'refuse', why: unusable };
  if (!sameScopes(input.scopes, account.requested)) return { do: 'refuse', why: 'scope_mismatch' };
  const setting = onlineSignInSetting(account.provider, box.settings);
  if (setting === null) return { do: 'refuse', why: 'not_offered' };
  if (!box.on) return { do: 'refuse', why: 'off' };
  if (!box.egress) return { do: 'refuse', why: 'no_egress' };
  if (!Number.isSafeInteger(box.startsLastHour) || box.startsLastHour >= ONLINE_SIGN_IN_STARTS_PER_HOUR)
    return { do: 'refuse', why: 'too_often' };
  return { do: 'start', setting, scopes: [...input.scopes] };
}

/** The sign-in a Home box holds: one at a time, in memory only, for the owner who started it. */
export interface OnlineSignInPending {
  readonly handle: string;
  /** Who started it. */
  readonly person: string;
  readonly account: string;
  readonly provider: OnlineProvider;
  readonly scopes: readonly OnlineReadScope[];
  /** Milliseconds since the epoch. */
  readonly expires: number;
  readonly checkAfter: number;
  readonly intervalMs: number;
  readonly failure: OnlineSignInWait | null;
}

/** Compares two handles in time that doesn't depend on where they differ. */
function sameHandle(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * A check or a cancel, in order: `route`; a handle the box doesn't hold for this person (`unknown_handle`). A cancel
 * then drops it (`cancel`). A check ends it when its account was revoked, forgotten, its consent ended or its scopes
 * changed (`account_changed`), when the box no longer offers the sign-in (`not_offered`) or when its time ran out
 * (`expired`); answers `pending` without asking before `checkAfter` (`wait`); else asks the provider once (`ask`).
 * Every end and the cancel use the handle up and forget what the drivers kept for it.
 */
export function onlineSignInHandleCheck(
  input: OnlineSignInHandleInput,
  box: OnlineSignInBoxNow & {
    /** Who asks. */
    readonly person: string;
    readonly pending: OnlineSignInPending | null;
    /** The pending sign-in's account as it is now; null when it is gone. */
    readonly account: OnlineSignInAccount | null;
  },
):
  | { readonly do: 'refuse'; readonly why: 'route' | 'unknown_handle' }
  | { readonly do: 'cancel' }
  | { readonly do: 'end'; readonly why: 'account_changed' | 'not_offered' | 'expired' }
  | { readonly do: 'wait' }
  | { readonly do: 'ask' } {
  if (!onlineSignInRouteAllowed(box.route)) return { do: 'refuse', why: 'route' };
  const { pending, account } = box;
  if (pending === null || !sameHandle(pending.handle, input.handle) || pending.person !== box.person)
    return { do: 'refuse', why: 'unknown_handle' };
  if (input.action === 'cancel') return { do: 'cancel' };
  if (
    account === null ||
    account.account !== pending.account ||
    account.provider !== pending.provider ||
    accountUsable(account, box.now) !== null ||
    !sameScopes(pending.scopes, account.requested)
  )
    return { do: 'end', why: 'account_changed' };
  if (!box.on || !box.egress || onlineSignInSetting(pending.provider, box.settings) === null)
    return { do: 'end', why: 'not_offered' };
  if (!(box.now < pending.expires)) return { do: 'end', why: 'expired' };
  if (box.now < pending.checkAfter) return { do: 'wait' };
  return { do: 'ask' };
}

/**
 * What the provider's device authorization endpoint answered, as the drivers may show it: the user code, the page
 * (exactly the configured one), and when the sign-in ends and may first be checked. Null for anything else: a field
 * missing or out of shape, a device code that isn't there or equals the user code, another page, a time under
 * `ONLINE_SIGN_IN_SECONDS_MIN` or an interval past `ONLINE_SIGN_IN_INTERVAL_MAX`; the start then fails with
 * `bad_response`. The device code itself is never returned: the drivers keep it from the answer they read, and
 * `verification_uri_complete` is never read.
 */
export function onlineSignInShown(
  body: unknown,
  setting: OnlineSignInSetting,
  now: number,
): {
  readonly userCode: OnlineUserCode;
  readonly verification: string;
  readonly expires: number;
  readonly checkAfter: number;
  readonly intervalMs: number;
} | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body) || !Number.isFinite(now)) return null;
  const got = body as Record<string, unknown>;
  const deviceCode = got.device_code;
  const userCode = OnlineUserCode.safeParse(got.user_code);
  if (typeof deviceCode !== 'string' || !/^[\x21-\x7e]{16,1024}$/.test(deviceCode)) return null;
  if (!userCode.success || userCode.data === deviceCode) return null;
  if (got.verification_uri !== setting.verification) return null;
  if (!onlineVerificationAllowed(setting.provider, setting.verification)) return null;
  const seconds = got.expires_in;
  if (!Number.isSafeInteger(seconds) || (seconds as number) < ONLINE_SIGN_IN_SECONDS_MIN) return null;
  const interval = got.interval === undefined ? ONLINE_SIGN_IN_INTERVAL_DEFAULT : got.interval;
  if (
    !Number.isSafeInteger(interval) ||
    (interval as number) < 1 ||
    (interval as number) > ONLINE_SIGN_IN_INTERVAL_MAX
  )
    return null;
  const intervalMs = (interval as number) * 1000;
  return {
    userCode: userCode.data,
    verification: setting.verification,
    expires: now + Math.min(seconds as number, ONLINE_SIGN_IN_SECONDS_MAX) * 1000,
    checkAfter: now + intervalMs,
    intervalMs,
  };
}

/** What the provider's token endpoint answered one ask, as the drivers read it. Tokens never leave the drivers. */
export type OnlineTokenAnswer =
  /** Tokens came, and the drivers kept them in their vault. */
  | { readonly kind: 'tokens' }
  /** An OAuth error code in the answer's body. */
  | { readonly kind: 'error'; readonly error: string }
  /** Another HTTP status with no error code; `retryAfterSeconds` from the provider's own header, if any. */
  | { readonly kind: 'http'; readonly status: number; readonly retryAfterSeconds: number | null }
  | { readonly kind: 'unreachable' }
  | { readonly kind: 'timeout' }
  | { readonly kind: 'bad_response' };

/** The errors RFC 6749 defines for a token request: the provider refused the box's request itself. */
const REJECTED = new Set([
  'invalid_request',
  'invalid_client',
  'invalid_grant',
  'unauthorized_client',
  'unsupported_grant_type',
  'invalid_scope',
]);

/**
 * What one ask of the provider means for the sign-in: signed in (the box records the account signed in, with the
 * scopes granted); still pending, with when it may next be asked (`slow_down` lengthens the interval by
 * `ONLINE_SIGN_IN_SLOW_DOWN` seconds, a rate limit waits as long as the provider says, never past the end) and why the
 * ask got no answer; or ended. Nothing is asked again until the owner checks again.
 */
export function onlineSignInAfterAsk(
  answer: OnlineTokenAnswer,
  pending: Pick<OnlineSignInPending, 'expires' | 'intervalMs'>,
  now: number,
):
  | { readonly next: 'signed_in' }
  | {
      readonly next: 'pending';
      readonly checkAfter: number;
      readonly intervalMs: number;
      readonly failure: OnlineSignInWait | null;
    }
  | { readonly next: 'end'; readonly why: OnlineSignInEnd } {
  const wait = (failure: OnlineSignInWait | null, intervalMs = pending.intervalMs, atLeastMs = 0) =>
    ({
      next: 'pending',
      checkAfter: Math.min(now + Math.max(intervalMs, atLeastMs), pending.expires),
      intervalMs,
      failure,
    }) as const;
  switch (answer.kind) {
    case 'tokens':
      return { next: 'signed_in' };
    case 'error':
      if (answer.error === 'authorization_pending') return wait(null);
      if (answer.error === 'slow_down')
        return wait(
          null,
          Math.min(pending.intervalMs + ONLINE_SIGN_IN_SLOW_DOWN * 1000, ONLINE_SIGN_IN_INTERVAL_MAX * 1000),
        );
      if (answer.error === 'access_denied') return { next: 'end', why: 'denied' };
      if (answer.error === 'expired_token') return { next: 'end', why: 'expired' };
      return { next: 'end', why: REJECTED.has(answer.error) ? 'rejected' : 'bad_response' };
    case 'http': {
      if (answer.status === 429) {
        const after = answer.retryAfterSeconds;
        const seconds =
          after !== null && Number.isFinite(after) && after > 0
            ? Math.min(after, ONLINE_SIGN_IN_SECONDS_MAX)
            : 0;
        return wait('rate_limited', pending.intervalMs, seconds * 1000);
      }
      if (answer.status >= 500 && answer.status <= 599) return wait('provider_error');
      return { next: 'end', why: answer.status >= 400 && answer.status <= 499 ? 'rejected' : 'bad_response' };
    }
    case 'unreachable':
    case 'timeout':
      return wait(answer.kind);
    case 'bad_response':
      return { next: 'end', why: 'bad_response' };
  }
}

/** The box's root socket never answers `online.signIn`: support never starts, checks or cancels an owner's sign-in. */
export function onlineSignInForSupport(): boolean {
  return false;
}

/* For the apps --------------------------------------------------------------------------------------------------- */

/**
 * Whether an app offers signing in with one provider on one Home box: only at 2.42 or later (`older` below), to the
 * owner on the home network when `online` says `device` for it (`shown`); else `unavailable`.
 */
export function onlineSignInView(
  minor: number,
  asker: { readonly role: HomeRole; readonly route: HomeRoute },
  signIn: OnlineSignIn,
): 'older' | 'unavailable' | 'shown' {
  if (!Number.isSafeInteger(minor) || minor < HOME_ONLINE_SIGN_IN_MINOR) return 'older';
  return asker.role === 'owner' && onlineSignInRouteAllowed(asker.route) && signIn === 'device'
    ? 'shown'
    : 'unavailable';
}

/* The call -------------------------------------------------------------------------------------------------------- */

export const ONLINE_SIGN_IN_CALL_NAMES = ['online.signIn'] as const;
export type OnlineSignInCallName = (typeof ONLINE_SIGN_IN_CALL_NAMES)[number];

/** For `HOME_CALLS`: the owner's alone, a change of home records when it signs an account in. */
export const ONLINE_SIGN_IN_CALL_SPECS = {
  'online.signIn': {
    input: OnlineSignInInput,
    output: OnlineSignInOutput,
    answeredBy: 'home_box' as HomeCallSpec['answeredBy'],
    need: 'owner' as HomeCallSpec['need'],
    whombatOwner: false,
    screens: false,
    agents: false,
    changes: 'home_records' as HomeCallSpec['changes'],
    since: HOME_ONLINE_SIGN_IN_MINOR,
  },
} as const satisfies Record<OnlineSignInCallName, HomeCallSpec>;
