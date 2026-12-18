/**
 * Your passkey on your Home boxes, in the apps (Whombat docs/decisions/home.md, “Your passkey on a Home box”): the same
 * passkey that opens the person's Whombats opens their Home boxes, and each Home box checks every touch itself.
 *
 * - Signing in a new phone or browser at the account: the touch that let it in at the Whombats of the list lets it in
 *   at the list's Home boxes too (`homePersonalSignIn`, for `enrollPersonalPasskeyList`): the Home session's hello
 *   carries the touch, its nonce and the proof of the Whombat key the touch names. A Home box that lets it in joins the
 *   device's own Home list, so it shows with the others.
 * - At home without the internet: “Sign in with your passkey” on a Home box that doesn't know this device yet, over the
 *   Home box's own challenge (`homePasskeyMaker`), which needs nobody else.
 * - Linking: the device's Home boxes whose list doesn't name them yet (`missingHomeBoxes`), as link targets.
 *
 * Pure: the platforms bring their passkeys, keys and stores.
 */
import type { AppRefused, PasskeyAssertion, PeerIdString } from '@whombat/home-api/v2';
import type { PersonalPasskeyList } from '@whombat/protocol/session';
import { fingerprint, type Identity, type InitiatorOptions } from '@whombat/secure-channel';
import { openHomeAppSession } from '../homeBox/v2/app-session';
import type { HomeBoxEntry, HomeBoxReach, OwnHomeBox } from '../homeBox/v2/boxes';
import { homePasskeyChallengeBase64url, homePasskeyEndpointOf } from '../homeBox/v2/passkey';
import type { HomeRouteOpener } from '../homeBox/v2/session';
import {
  canonicalAssertion,
  PasskeyCancelled,
  type PasskeyErrorCode,
  type PasskeyPlatform,
  type PasskeyRequestOptionsJSON,
} from '../managed/passkeys';
import {
  type PersonalHomeSignIn,
  type PersonalHomeTouch,
  personalPasskeyNoneHere,
} from '../managed/personal-passkeys';
import type { OpenRelayMemory } from '../session/open';
import type { HomeIdentityStore, OwnHomeBoxStore } from './own';
import { homeBoxHandleOf } from './ownLink';

/** The RP IDs a Home box takes passkeys from, the hosted app's first (where your passkey is made today). */
export const HOME_PASSKEY_RP_ORDER = ['app.whombat.com', 'whombat.app'] as const;

/** How long the person has to touch their passkey at home. */
const HOME_PASSKEY_TIMEOUT_MS = 120_000;

/* At home, without the internet ---------------------------------------------------------------------------------- */

/** The request options of a sign-in at home: the Home box's own challenge for this session, under `rpId`. */
export function homePasskeyRequestOptions(
  ctx: { homeBoxPeerId: string; appPeerId: string; nonce: string },
  rpId: string,
): PasskeyRequestOptionsJSON {
  return {
    challenge: homePasskeyChallengeBase64url(ctx),
    rpId,
    timeout: HOME_PASSKEY_TIMEOUT_MS,
    userVerification: 'required',
  };
}

/**
 * The session's passkey for “Sign in with your passkey” at home: the person picks their passkey (discoverable) under
 * each RP ID in turn, the next one only when they had none under the one before. Remembers what went wrong (`problem`)
 * so the screen can say it; a dismissed prompt is `PasskeyCancelled`.
 */
export function homePasskeyMaker(
  platform: Pick<PasskeyPlatform, 'get'>,
  rpIds: readonly string[] = HOME_PASSKEY_RP_ORDER,
): {
  make: (ctx: {
    homeBoxPeerId: string;
    appPeerId: string;
    nonce: string;
  }) => Promise<PasskeyAssertion | undefined>;
  problem(): unknown;
} {
  let problem: unknown = null;
  return {
    async make(ctx) {
      problem = null;
      for (const rpId of rpIds) {
        try {
          const raw = await platform.get(homePasskeyRequestOptions(ctx, rpId));
          return canonicalAssertion(raw) as PasskeyAssertion;
        } catch (error) {
          problem = error;
          if (error instanceof PasskeyCancelled) return undefined;
          if (!personalPasskeyNoneHere(error)) return undefined;
        }
      }
      return undefined;
    },
    problem: () => problem,
  };
}

/* Signing in at the account ------------------------------------------------------------------------------------ */

/** What a Home box's refusal of a passkey hello reads as, in a sign-in's outcome. */
function refusalReason(refusal: AppRefused): PasskeyErrorCode {
  switch (refusal.reason) {
    case 'full':
      return 'limit';
    case 'removed':
      return 'not_allowed';
    case 'unsupported_version':
      return 'unsupported';
    default:
      return 'invalid';
  }
}

/**
 * Lets this device in at one Home box with a touch made for its Whombat key (`endpointKey`): a session over `reach`
 * pinned to `box`, whose hello carries the touch, `passkeyNonce` and the Whombat key's proof over this session. Answers
 * what happened and the home's name; the session is closed again (the app opens its own).
 */
export async function signInHomeBoxWithTouch(input: {
  box: string;
  reach: readonly HomeBoxReach[];
  openRoute: HomeRouteOpener;
  /** The app's own key for Home. */
  identity: Identity;
  /** The key the touch names: the app's Whombat key. */
  endpointKey: Pick<Identity, 'peerId' | 'privateKey'>;
  touch: { nonce: string; response: PasskeyAssertion };
  appKind: 'phone' | 'browser';
  appVersion: string;
  lang?: 'en' | 'nl';
  /** What the Home box lists the new way in as (“Chrome on a Mac”). */
  device?: string;
  /** Per-box open-route relay URLs updated only after an authenticated `app_welcome`. */
  openRelays?: OpenRelayMemory;
  crypto?: InitiatorOptions['crypto'];
}): Promise<PersonalHomeTouch> {
  if (input.reach.length === 0) return { kind: 'offline', reason: 'unreachable' };
  const session = await openHomeAppSession({
    box: input.box as PeerIdString,
    reach: input.reach,
    openRoute: input.openRoute,
    identity: input.identity,
    appKind: input.appKind,
    appVersion: input.appVersion,
    ...(input.lang && { lang: input.lang }),
    ...(input.device && { device: input.device }),
    ...(input.openRelays && {
      onWelcome: ({ openRelay }) => input.openRelays?.set(input.box, openRelay),
    }),
    ...(input.crypto && { crypto: input.crypto }),
    makePasskey: async (ctx) => ({
      passkey: input.touch.response,
      passkeyNonce: input.touch.nonce,
      passkeyEndpoint: await homePasskeyEndpointOf(ctx, input.endpointKey),
    }),
  }).catch(() => null);
  if (!session) return { kind: 'offline', reason: 'unreachable' };
  try {
    const st = session.state();
    if (st.state === 'open') return { kind: 'open', name: st.home?.name ?? null };
    if (st.state === 'refused') return { kind: 'refused', reason: refusalReason(st.refusal) };
    return { kind: 'offline', reason: 'unreachable' };
  } finally {
    await session.close().catch(() => {});
  }
}

/** The device's own record of a Home box it signed in at with a passkey, reached at its own address `host`. */
export function ownHomeBoxFromPasskey(input: {
  box: string;
  name: string | null;
  host: string | null;
  now?: () => Date;
}): OwnHomeBox {
  const fp = fingerprint(input.box);
  return {
    box: input.box as PeerIdString,
    fingerprint: fp as OwnHomeBox['fingerprint'],
    name: (input.name?.trim() || fp.split('-').slice(0, 3).join(' ')) as OwnHomeBox['name'],
    handle: homeBoxHandleOf(fp) as OwnHomeBox['handle'],
    address: null,
    ownLink: input.host !== null,
    ...(input.host !== null && { host: input.host }),
    joined: (input.now?.() ?? new Date()).toISOString(),
  };
}

/**
 * The Home boxes of a sign-in at the account, from the app's own stores: which Home boxes this device keeps, and how it
 * lets itself in at one (at its own address, the one way a device that knows nothing of it yet has). A Home box that
 * lets it in is kept in the device's own Home list.
 */
export function homePersonalSignIn(input: {
  own: OwnHomeBoxStore;
  identity: HomeIdentityStore;
  /** The app's Whombat key, which the touch names. */
  endpointKey: Pick<Identity, 'peerId' | 'privateKey'>;
  openRoute: HomeRouteOpener;
  appKind: 'phone' | 'browser';
  appVersion: string;
  lang?: () => 'en' | 'nl';
  device?: () => string;
  now?: () => Date;
  /** Per-box open-route relay URLs updated only after an authenticated `app_welcome`. */
  openRelays?: OpenRelayMemory;
  /** The platform's own crypto for the secure channel (the phone's native one). */
  crypto?: InitiatorOptions['crypto'];
}): PersonalHomeSignIn {
  return {
    known: input.own.list().map((b) => b.box),
    async open(target) {
      if (target.host === null) return { kind: 'offline', reason: 'unreachable' };
      let identity: Identity;
      try {
        identity = await input.identity.get();
      } catch {
        return { kind: 'failed', reason: 'failed' };
      }
      const got = await signInHomeBoxWithTouch({
        box: target.box,
        reach: [{ route: 'own_link', host: target.host }],
        openRoute: input.openRoute,
        identity,
        endpointKey: input.endpointKey,
        touch: { nonce: target.nonce, response: target.response as PasskeyAssertion },
        appKind: input.appKind,
        appVersion: input.appVersion,
        ...(input.lang && { lang: input.lang() }),
        ...(input.device && { device: input.device() }),
        ...(input.openRelays && { openRelays: input.openRelays }),
        ...(input.crypto && { crypto: input.crypto }),
      });
      if (got.kind === 'open')
        input.own.put(
          ownHomeBoxFromPasskey({
            box: target.box,
            name: got.name,
            host: target.host,
            ...(input.now && { now: input.now }),
          }),
        );
      return got;
    },
  };
}

/* Linking ------------------------------------------------------------------------------------------------------ */

/**
 * The person's Home boxes (as the app lists them, ready) that the kept passkey list doesn't name yet, or whose link
 * didn't go through before: the Home boxes “Use your passkey everywhere” links with the same touch as the Whombats.
 */
export function missingHomeBoxes(
  entries: readonly Pick<HomeBoxEntry, 'box' | 'state'>[],
  list: PersonalPasskeyList | null,
  unlinked: readonly string[] = [],
): string[] {
  if (!list) return [];
  const has = new Set(list.record.appliances.filter((peer) => !unlinked.includes(peer)));
  return [...new Set(entries.filter((e) => e.state === 'ready' && !has.has(e.box)).map((e) => e.box))];
}
