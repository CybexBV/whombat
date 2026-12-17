/**
 * Home API 2.35: online accounts, read only (`online`, `online.set`). The owner keeps the Home box's online accounts:
 * one sign-in of the owner with one provider, through which the Home box may read appliances the provider lists.
 *
 * - **Everything starts off.** The box-wide switch and every new account start off. Nothing is read until the owner
 *   switches both on, the account is signed in, its consent hasn't ended and the box allows the connection out.
 * - **Explicit scopes, read only.** The owner chooses what the Home box may do with an account, in Home's words:
 *   `identify` (list the appliances) and `monitor` (read their state). `settings` and `control` are words the provider
 *   may grant, but no Home box of 2.35 asks for them: asking is refused (`scope_not_offered`), never narrowed silently.
 *   A scope the provider granted beyond what was asked is shown as `unused` and never used.
 * - **Consent expiry and revocation.** Consent lasts 1 to 365 days (90 by default) and may be renewed while the
 *   account isn't revoked. When it ends, nothing is read and the account's secret is deleted. Revoking stops every
 *   read at once and deletes the secret; the account stays listed, accounted for, until the owner forgets it. A
 *   provider that refuses the sign-in revokes it too (`revoked.by: 'provider'`).
 * - **Failure and quota.** A provider that fails is backed off (a minute, doubling to an hour); its rate limit is kept
 *   until its own time; the account's own budget per UTC day and minute is spent before each read, never after. Each
 *   account says its status, failure and the reads used today. Nothing waits to be sent later.
 * - **Appliance state.** What each appliance last reported through the account, with when (`observed`) and whether it
 *   is recent enough to stand for now (`fresh`). An appliance the provider can't reach is `connected: false` with no
 *   state, never its old state again.
 * - **No secrets.** No answer carries a token, a client secret, a sign-in code, a provider's address or a vendor's
 *   appliance id: an account is `oa_…` and an appliance `oap_…`, references the Home box made. The one exception, from
 *   2.40, is a sign-in's start (`online-sign-in.ts`), which answers once the short code the owner types and the
 *   provider's public page to type it on; never a device code, a token or a client id.
 * - **Sign-in.** A Home box of 2.35 has no way for the owner to sign an account in: it answers each provider's sign-in
 *   as `not_offered`, and an account switched on without one says `needs_sign_in`. Nothing pretends to be signed in.
 *   From 2.40 the owner may sign an account in on the home network (`online-sign-in.ts`: `online.signIn`), only with a
 *   provider whose sign-in the operator configured; every other provider, route and older app still hears
 *   `not_offered` (`onlineSignInOffer`, `onlineWithoutSignIn`).
 *
 * Only the owner reads or changes accounts, on the home network or the box's own Link, never through a Whombat, a
 * linked screen or an assistant. Every change names the revision the owner saw; a change since is refused (`stale`)
 * and nothing changes. Refusals are answers of the calls. Below 2.35 the calls are unknown.
 */
import { z } from 'zod';
import { Timestamp } from '../common.js';
import type { HomeCallSpec } from './calls.js';
import { HOME_MEDIA_MINOR } from './media-steps.js';
import type { HomeRole } from './people.js';
import { fitsHomePage } from './targets.js';
import type { HomeRoute } from './tunnel.js';

/** The minor of major 2 that brings online accounts: the same as media's. */
export const HOME_ONLINE_SERVICES_MINOR = HOME_MEDIA_MINOR;

/* Words and limits ------------------------------------------------------------------------------------------------ */

export const ONLINE_PROVIDERS = ['home_connect'] as const;
export const OnlineProvider = z.enum(ONLINE_PROVIDERS);
export type OnlineProvider = z.infer<typeof OnlineProvider>;
export const ONLINE_SCOPES = ['identify', 'monitor', 'settings', 'control'] as const;
export const OnlineScope = z.enum(ONLINE_SCOPES);
export type OnlineScope = z.infer<typeof OnlineScope>;
/** The scopes a Home box of 2.35 asks a provider for: reads only. */
export const ONLINE_OFFERED_SCOPES = ['identify', 'monitor'] as const satisfies readonly OnlineScope[];

/** An account's status, most important first. */
export const ONLINE_STATUSES = [
  'revoked',
  'off',
  'expired',
  'needs_sign_in',
  'scope_missing',
  'no_egress',
  'over_quota',
  'provider_down',
  'active',
] as const;
export const OnlineStatus = z.enum(ONLINE_STATUSES);
export type OnlineStatus = z.infer<typeof OnlineStatus>;

/** Why the last read failed: the box allows no connection out, the provider couldn't be reached, didn't answer in time,
 * failed, answered in a shape it doesn't document, said too many, refused the access, refused the sign-in, or refused
 * a scope. */
export const ONLINE_FAILURES = [
  'egress_blocked',
  'unreachable',
  'timeout',
  'provider_error',
  'bad_response',
  'rate_limited',
  'token_rejected',
  'grant_rejected',
  'scope_missing',
] as const;

export const ONLINE_ACCOUNTS_MAX = 8;
export const ONLINE_APPLIANCES_MAX = 16;
export const ONLINE_CONSENT_DAYS_MAX = 365;
export const ONLINE_CONSENT_DAYS_DEFAULT = 90;
export const ONLINE_PER_DAY_MAX = 500;
export const ONLINE_PER_DAY_DEFAULT = 300;
export const ONLINE_PER_MINUTE_MAX = 20;
export const ONLINE_PER_MINUTE_DEFAULT = 6;
/** A reading older than this is never `fresh`. */
export const ONLINE_READING_FRESH_MINUTES = 30;

export const ONLINE_APPLIANCE_KINDS = [
  'oven',
  'dishwasher',
  'washer',
  'dryer',
  'washer_dryer',
  'fridge_freezer',
  'refrigerator',
  'freezer',
  'wine_cooler',
  'coffee_maker',
  'hood',
  'hob',
  'cleaning_robot',
  'cook_processor',
  'warming_drawer',
  'other',
] as const;
export const ONLINE_APPLIANCE_OPERATIONS = [
  'inactive',
  'ready',
  'delayed_start',
  'run',
  'pause',
  'action_required',
  'finished',
  'error',
  'aborting',
] as const;
export const ONLINE_APPLIANCE_DOORS = ['open', 'closed', 'locked'] as const;

/** An account, by the reference the Home box made. */
export const OnlineAccountId = z.string().regex(/^oa_[0-9a-f]{16}$/);
export type OnlineAccountId = z.infer<typeof OnlineAccountId>;
/** An appliance of an account, by the reference the Home box made: never the provider's id. */
export const OnlineApplianceRef = z.string().regex(/^oap_[0-9a-f]{16}$/);
/** The owner's accounts as they stand: it changes with every owner's change, never with a read. */
export const OnlineRevision = z.string().regex(/^[0-9a-f]{32}$/);
export type OnlineRevision = z.infer<typeof OnlineRevision>;
/** The owner's words for an account. */
export const OnlineLabel = z.string().trim().min(1).max(64);

const unique = <T>(all: readonly T[]) => new Set(all).size === all.length;
const Scopes = z.array(OnlineScope).max(ONLINE_SCOPES.length).refine(unique, 'each scope once');

/* `online` ------------------------------------------------------------------------------------------------------- */

/** One appliance as the provider last reported it. A field it didn't give is null. */
export const OnlineApplianceRow = z
  .strictObject({
    appliance: OnlineApplianceRef,
    kind: z.enum(ONLINE_APPLIANCE_KINDS),
    connected: z.boolean(),
    operation: z.enum(ONLINE_APPLIANCE_OPERATIONS).nullable(),
    door: z.enum(ONLINE_APPLIANCE_DOORS).nullable(),
    /** The appliance's own switches: whether it allows remote control, a remote start, and is used by hand now. */
    remoteControl: z.boolean().nullable(),
    remoteStart: z.boolean().nullable(),
    localControl: z.boolean().nullable(),
    /** Fields it reported that the Home box doesn't read yet: counted, never dropped silently. */
    unsupported: z.int().min(0).max(256),
    observed: Timestamp,
    fresh: z.boolean(),
  })
  .refine(
    (a) =>
      a.connected ||
      (a.operation === null &&
        a.door === null &&
        a.remoteControl === null &&
        a.remoteStart === null &&
        a.localControl === null &&
        !a.fresh),
    'an appliance out of reach has no state',
  );
export type OnlineApplianceRow = z.infer<typeof OnlineApplianceRow>;

export const OnlineAccountRow = z
  .strictObject({
    account: OnlineAccountId,
    provider: OnlineProvider,
    label: OnlineLabel,
    status: OnlineStatus,
    /** The owner's switch for this account. */
    on: z.boolean(),
    requested: Scopes.min(1),
    /** What the provider granted of what was asked, and beyond it (never used). */
    granted: Scopes,
    unused: Scopes,
    consentUntil: Timestamp,
    signedIn: Timestamp.nullable(),
    revoked: z.strictObject({ at: Timestamp, by: z.enum(['owner', 'provider']) }).nullable(),
    failure: z
      .strictObject({
        code: z.enum(ONLINE_FAILURES),
        since: Timestamp,
        count: z.int().min(1).max(1_000_000),
        /** No read before this; null: none until the owner acts. */
        retryAt: Timestamp.nullable(),
      })
      .nullable(),
    quota: z.strictObject({
      perDay: z.int().min(1).max(ONLINE_PER_DAY_MAX),
      perMinute: z.int().min(1).max(ONLINE_PER_MINUTE_MAX),
      usedToday: z.int().min(0).max(ONLINE_PER_DAY_MAX),
    }),
    lastSuccess: Timestamp.nullable(),
    appliances: z
      .array(OnlineApplianceRow)
      .max(ONLINE_APPLIANCES_MAX)
      .refine((all) => unique(all.map((a) => a.appliance)), 'each appliance once'),
  })
  .refine(
    (a) => a.requested.every((s) => (ONLINE_OFFERED_SCOPES as readonly string[]).includes(s)),
    'reads only',
  )
  .refine((a) => a.granted.every((s) => a.requested.includes(s)), 'granted of what was asked')
  .refine((a) => a.unused.every((s) => !a.requested.includes(s)), 'unused beyond what was asked')
  .refine((a) => (a.status === 'revoked') === (a.revoked !== null), 'revoked when revoked')
  .refine((a) => a.revoked === null || !a.on, 'a revoked account is off')
  .refine(
    (a) => a.on || a.status === 'off' || a.status === 'revoked',
    'an account switched off reads nothing',
  )
  .refine((a) => a.status !== 'active' || a.signedIn !== null, 'active only when signed in');
export type OnlineAccountRow = z.infer<typeof OnlineAccountRow>;

/**
 * How the owner signs an account in with a provider here and now: not at all (`not_offered`, all 2.35 knows), or from
 * 2.40 by the provider's device authorization (`device`, `online-sign-in.ts`), only on the home network and only with a
 * provider whose sign-in the operator configured.
 */
export const ONLINE_SIGN_IN = ['not_offered', 'device'] as const;
export const OnlineSignIn = z.enum(ONLINE_SIGN_IN);
export type OnlineSignIn = z.infer<typeof OnlineSignIn>;

export const OnlineInput = z.strictObject({});
export type OnlineInput = z.infer<typeof OnlineInput>;

export const OnlineOutput = z.discriminatedUnion('status', [
  z
    .strictObject({
      status: z.literal('accounts'),
      revision: OnlineRevision,
      /** The box-wide switch. */
      on: z.boolean(),
      accounts: z.array(OnlineAccountRow).max(ONLINE_ACCOUNTS_MAX),
      providers: z
        .array(
          z.strictObject({
            provider: OnlineProvider,
            offered: Scopes.min(1),
            signIn: OnlineSignIn,
          }),
        )
        .max(ONLINE_PROVIDERS.length),
    })
    .refine((o) => unique(o.accounts.map((a) => a.account)), 'each account once')
    .refine((o) => unique(o.providers.map((p) => p.provider)), 'each provider once')
    .refine(fitsHomePage),
  /** The stored accounts can't be read: nothing is read online and no change is taken until they are repaired. */
  z.strictObject({ status: z.literal('unreadable') }),
  z.strictObject({ status: z.literal('refused'), why: z.literal('route') }),
]);
export type OnlineOutput = z.infer<typeof OnlineOutput>;

/* `online.set` --------------------------------------------------------------------------------------------------- */

const seen = { revision: OnlineRevision };

/**
 * One change by the owner, at the revision seen: the box-wide switch; a new account (off, not signed in) with its
 * scopes, consent and budget; an account switched on or off; its consent renewed for `days` from now; revoked; or,
 * once revoked, forgotten.
 */
export const OnlineSetInput = z.discriminatedUnion('action', [
  z.strictObject({ ...seen, action: z.literal('switch'), on: z.boolean() }),
  z.strictObject({
    ...seen,
    action: z.literal('create'),
    provider: OnlineProvider,
    label: OnlineLabel,
    scopes: Scopes.min(1),
    consentDays: z.int().min(1).max(ONLINE_CONSENT_DAYS_MAX).optional(),
    perDay: z.int().min(1).max(ONLINE_PER_DAY_MAX).optional(),
    perMinute: z.int().min(1).max(ONLINE_PER_MINUTE_MAX).optional(),
  }),
  z.strictObject({ ...seen, action: z.literal('enable'), account: OnlineAccountId, on: z.boolean() }),
  z.strictObject({
    ...seen,
    action: z.literal('renew'),
    account: OnlineAccountId,
    days: z.int().min(1).max(ONLINE_CONSENT_DAYS_MAX),
  }),
  z.strictObject({ ...seen, action: z.literal('revoke'), account: OnlineAccountId }),
  z.strictObject({ ...seen, action: z.literal('forget'), account: OnlineAccountId }),
]);
export type OnlineSetInput = z.infer<typeof OnlineSetInput>;

/**
 * Why nothing changed: another route (`route`); a change since the revision named (`stale`); the stored accounts can't
 * be read (`unreadable`); a scope no Home box of 2.35 asks for (`scope_not_offered`); already `ONLINE_ACCOUNTS_MAX`
 * accounts (`too_many`); no such account (`unknown_account`); switching on or renewing a revoked account (`revoked`);
 * forgetting one that isn't revoked (`not_revoked`).
 */
export const ONLINE_SET_REFUSALS = [
  'route',
  'stale',
  'unreadable',
  'scope_not_offered',
  'too_many',
  'unknown_account',
  'revoked',
  'not_revoked',
] as const;
export const OnlineSetRefusal = z.enum(ONLINE_SET_REFUSALS);
export type OnlineSetRefusal = z.infer<typeof OnlineSetRefusal>;

export const OnlineSetOutput = z.discriminatedUnion('status', [
  /** Done: the new revision, and the account as it is now (null after the box-wide switch or forgetting). */
  z.strictObject({
    status: z.literal('done'),
    revision: OnlineRevision,
    account: OnlineAccountRow.nullable(),
  }),
  z
    .strictObject({
      status: z.literal('refused'),
      why: OnlineSetRefusal,
      revision: OnlineRevision.nullable(),
    })
    .refine(
      (o) => (o.revision === null) === (o.why === 'unreadable' || o.why === 'route'),
      'the revision now, when there is one to give',
    ),
]);
export type OnlineSetOutput = z.infer<typeof OnlineSetOutput>;

/* What the Home box's account registry says, as the contract says it --------------------------------------------- */

const REGISTRY_WHY: Readonly<Record<string, OnlineSetRefusal>> = {
  unreadable: 'unreadable',
  scope_not_offered: 'scope_not_offered',
  too_many_accounts: 'too_many',
  unknown_account: 'unknown_account',
  revoked: 'revoked',
  not_revoked: 'not_revoked',
};

/**
 * The refusal the owner hears for the reason the account registry gave. Every other reason comes only from an input
 * the contract never takes (an empty label, a scope list or limits out of range), so it is `stale`: nothing changed,
 * and the owner reads again.
 */
export function onlineSetRefusal(why: string): OnlineSetRefusal {
  return Object.hasOwn(REGISTRY_WHY, why) ? (REGISTRY_WHY[why] as OnlineSetRefusal) : 'stale';
}

/* Routes and calls ------------------------------------------------------------------------------------------------ */

export const ONLINE_CALL_NAMES = ['online', 'online.set'] as const;
export type OnlineCallName = (typeof ONLINE_CALL_NAMES)[number];

/** Both calls come only on the home network or the box's own Link. */
export const ONLINE_CALL_ROUTES: readonly HomeRoute[] = ['home_network', 'own_link'];

export function onlineRouteAllowed(route: HomeRoute): boolean {
  return ONLINE_CALL_ROUTES.includes(route);
}

/** Whether an app shows online accounts: from 2.35, to the owner, on the home network or the box's own Link. */
export function onlineView(
  minor: number,
  asker: { readonly role: HomeRole; readonly route: HomeRoute },
): boolean {
  return (
    Number.isSafeInteger(minor) &&
    minor >= HOME_ONLINE_SERVICES_MINOR &&
    asker.role === 'owner' &&
    onlineRouteAllowed(asker.route)
  );
}

const spec = <I extends z.ZodType, O extends z.ZodType>(
  input: I,
  output: O,
  changes: HomeCallSpec['changes'],
) => ({
  input,
  output,
  answeredBy: 'home_box' as HomeCallSpec['answeredBy'],
  need: 'owner' as HomeCallSpec['need'],
  whombatOwner: false,
  screens: false,
  agents: false,
  changes,
  since: HOME_ONLINE_SERVICES_MINOR,
});

/** The two calls, for `HOME_CALLS`: the owner's alone. */
export const ONLINE_CALL_SPECS = {
  online: spec(OnlineInput, OnlineOutput, 'nothing'),
  'online.set': spec(OnlineSetInput, OnlineSetOutput, 'home_records'),
} as const satisfies Record<OnlineCallName, HomeCallSpec>;

/** How many reads an account has left today, as its row says. */
export function onlineReadsLeft(row: OnlineAccountRow): number {
  return Math.max(0, row.quota.perDay - row.quota.usedToday);
}
