/**
 * Personal passkey sign-in and join flows (boot-safe: no runtime imports from `@whombat/home-api` or Home modules).
 *
 * Creating and linking a personal passkey across Whombats and Home boxes lives in `personal-passkeys.ts`, which
 * re-exports everything from here for callers importing `@whombat/client/managed`.
 */
import type { PersonalSignInList } from '@whombat/control-contracts';
import {
  type EndpointPlatform,
  HOSTED_PASSKEY_ENROLL_MINOR,
  isPersonalPasskeyRpId,
  type OwnerPasskeyRecord,
  PERSONAL_PASSKEY_RP_ID,
  type PERSONAL_PASSKEY_RP_IDS,
  type PersonalPasskeyList,
  type PersonalPasskeyPlace,
  PersonalPasskeyPlaces,
  passkeyEnrollChallengeBase64url,
  protocolAtLeast,
  verifyOwnerPasskey,
} from '@whombat/protocol/session';
import {
  type BoxPasskeyEnrollBegin,
  OperationError,
  bootSessionOps as sessionOps,
} from '../session/managed-ops-boot';
import type { ApplianceSession } from '../session/types';
import { type BoxPasskeyEnrolled, boxPasskeyRequestOptions } from './box-passkeys';
import { type ControlApi, ControlError } from './control';
import { type BackupKeyInput, backupKeyInput, prfOutputOf, withBackupPrf } from './passkey-backup-key';
import {
  canonicalAssertion,
  operationReason,
  PasskeyError,
  type PasskeyErrorCode,
  type PasskeyPlatform,
  type PasskeyRequestOptionsJSON,
  passkeyErrorOf,
} from './passkeys';
import {
  type PersonalBoxKnowledge,
  type PersonalSignInScope,
  type PersonalSignInSkip,
  personalBoxAction,
  personalBoxKind,
} from './personal-passkey-scope';
import { PersonalPasskeyUnusable, personalPasskeyNoneHere } from './personal-passkey-words';

/** The name the password manager shows for your passkey. */
export const PERSONAL_PASSKEY_DISPLAY_NAME = 'Your Whombats';

/** At most this many Whombats are asked at once: an offline one never holds up the rest. */
export const PERSONAL_PASSKEY_PARALLEL = 4;

/** `fn` over `items`, at most `limit` at once, in order of the items; `fn` never throws. */
export async function eachLimited<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
      while (next < items.length) {
        const index = next++;
        out[index] = await fn(items[index] as T, index);
      }
    }),
  );
  return out;
}

/** How a Whombat's refusal or silence reads in an outcome. */
export function outcomeOf(error: unknown): {
  kind: 'offline' | 'refused' | 'failed';
  reason: PasskeyErrorCode;
} {
  const reason = passkeyErrorOf(error) ?? 'failed';
  if (reason === 'unreachable') return { kind: 'offline', reason };
  const refusals: readonly PasskeyErrorCode[] = [
    'invalid',
    'not_allowed',
    'limit',
    'exists',
    'required',
    'elsewhere',
    'wait',
  ];
  if (refusals.includes(reason)) return { kind: 'refused', reason };
  return { kind: 'failed', reason };
}

/** Places by Whombat, the later ones winning, only for Whombats the list names, at most the contract's count. */
export function mergePlaces(
  record: OwnerPasskeyRecord,
  ...lists: readonly (readonly PersonalPasskeyPlace[] | null | undefined)[]
): PersonalPasskeyPlace[] {
  const byPeer = new Map<string, PersonalPasskeyPlace>();
  for (const list of lists) for (const place of list ?? []) byPeer.set(place.appliance, place);
  const named = new Set(record.appliances);
  return PersonalPasskeyPlaces.parse(
    [...byPeer.values()].filter((p) => named.has(p.appliance)).slice(0, 128),
  );
}

/* Signing in on a Whombat's page ------------------------------------------------------------------------------ */

export interface PersonalPasskeyJoined {
  enrolled: BoxPasskeyEnrolled;
  /** Which passkey let this device in: your passkey, or the address's own. */
  via: 'personal' | 'box';
  /**
   * This Whombat's backup key from your passkey's touch: hold it (`holdBackupKey`) until the app opens the Whombat,
   * which hands it over (`deliverBackupKey`). A Whombat refuses it from a member, quietly. Null for the address's own.
   */
  backupKey: BackupKeyInput | null;
}

/** The request options of a sign-in with your passkey on a Whombat's page: its nonce bound to this device's key. */
export function personalJoinOptions(
  begin: Pick<BoxPasskeyEnrollBegin, 'nonce' | 'timeoutMs' | 'personalRpId'>,
  endpoint: string,
): PasskeyRequestOptionsJSON | null {
  if (!begin.personalRpId) return null;
  return withBackupPrf(
    boxPasskeyRequestOptions(
      { nonce: begin.nonce, rpId: begin.personalRpId, timeoutMs: begin.timeoutMs },
      endpoint,
    ),
  );
}

/**
 * Lets this device in on a Whombat's own page: `boxPasskey.enroll.begin`, then your passkey when the box names
 * its RP ID (the person picks it: no list of credentials; PRF asked, for the backup key), then `boxPasskey.enroll`.
 * With `fallback` (the default) a dismissed prompt or no passkey asks for the address's own passkey next, so a person
 * who has only that one still gets in with one button. `addressOwn` asks only for the address's own.
 */
export async function joinWithPersonalPasskey(input: {
  session: ApplianceSession;
  platform: Pick<PasskeyPlatform, 'get'>;
  /** This device's PeerId (its Noise static key). */
  endpointPeerId: string;
  endpoint: { label: string; platform: 'web' | 'android' | 'ios' | 'desktop' | 'cli' };
  /** The Whombat's PeerId as this page pinned it (its backup key is bound to it). */
  appliance: string;
  fallback?: boolean;
  /** Ask only for the address's own passkey. */
  addressOwn?: boolean;
  signal?: AbortSignal;
}): Promise<PersonalPasskeyJoined> {
  const begin = await sessionOps.boxPasskeyEnrollBegin(input.session);
  const request = input.signal ? { signal: input.signal } : {};
  const personal = input.addressOwn ? null : personalJoinOptions(begin, input.endpointPeerId);
  let raw: unknown = null;
  let via: 'personal' | 'box' = 'box';
  if (personal) {
    try {
      raw = await input.platform.get(personal, request);
      via = 'personal';
    } catch (error) {
      if (!(input.fallback ?? true) || !personalPasskeyNoneHere(error)) throw error;
    }
  } else if (!(input.fallback ?? true)) {
    throw new PasskeyError('unsupported');
  }
  raw ??= await input.platform.get(boxPasskeyRequestOptions(begin, input.endpointPeerId), request);
  const prf = via === 'personal' ? prfOutputOf(raw) : null;
  const response = canonicalAssertion(raw);
  try {
    const enrolled = await sessionOps.boxPasskeyEnroll(input.session, {
      nonce: begin.nonce,
      response,
      endpoint: input.endpoint,
    });
    return {
      enrolled,
      via,
      backupKey: prf ? backupKeyInput(response.id, prf.slice(), input.appliance) : null,
    };
  } finally {
    prf?.fill(0);
  }
}

/* Signing in through Control ---------------------------------------------------------------------------------- */

/** Control's options for this device's key under your passkey's RP ID, checked before anything is signed. */
export interface PreparedPersonalSignIn {
  challengeId: string;
  nonce: string;
  endpoint: string;
  options: PasskeyRequestOptionsJSON;
}

/**
 * Control's sign-in options for this device's key (`endpoint`), refused unless the challenge is exactly
 * `passkeyEnrollChallenge({nonce, endpoint})` and the RP ID is your passkey's: the touch can then let this device's key
 * in at each Whombat and no other key. Discoverable (no list of credentials), user verification required, PRF asked.
 */
export async function preparePersonalSignIn(
  control: Pick<ControlApi, 'personalPasskeyOptions'>,
  endpoint: string,
  rpId?: (typeof PERSONAL_PASSKEY_RP_IDS)[number],
  allowCredentialIds?: readonly string[],
): Promise<PreparedPersonalSignIn> {
  if (!control.personalPasskeyOptions) throw new PasskeyError('unsupported');
  const allow = allowCredentialIds?.filter(Boolean) ?? [];
  const r = await control.personalPasskeyOptions(endpoint, rpId, allow.length > 0 ? allow : undefined);
  const options = r.options as unknown as PasskeyRequestOptionsJSON;
  let expected: string;
  try {
    expected = passkeyEnrollChallengeBase64url({ nonce: r.nonce, endpoint });
  } catch {
    throw new PasskeyError('challenge_mismatch');
  }
  if (options?.challenge !== expected) throw new PasskeyError('challenge_mismatch');
  const wantedRpId = rpId ?? PERSONAL_PASSKEY_RP_ID;
  if (options.rpId !== undefined && (!isPersonalPasskeyRpId(options.rpId) || (rpId && options.rpId !== rpId)))
    throw new PasskeyError('options_mismatch');
  const { allowCredentials: _ignored, ...rest } = options;
  return {
    challengeId: r.challengeId,
    nonce: r.nonce,
    endpoint,
    options: withBackupPrf({
      ...rest,
      rpId: options.rpId ?? wantedRpId,
      userVerification: 'required',
      ...(allow.length > 0 && {
        allowCredentials: allow.map((id) => ({ id, type: 'public-key' as const })),
      }),
    }),
  };
}

export type PersonalSignInOutcome =
  | {
      appliance: string;
      /** Where it answered (a hint from control; the PeerId was pinned from the signed list). */
      host: string | null;
      kind: 'open';
      /** Null when this device was let in there already. */
      enrolled: BoxPasskeyEnrolled | null;
      /**
       * Its backup key from the touch: hold it (`holdBackupKey`) under the device this app records it as, so the app
       * hands it over when it opens. A Whombat refuses it from a member, quietly. Null for a Home box.
       */
      backupKey: BackupKeyInput | null;
      /** A Home box, not a Whombat: kept in the device's own Home list (`PersonalHomeSignIn.open`). */
      homeBox?: true;
      /** A Home box's name, as it said it when it let this device in. */
      homeName?: string | null;
    }
  | {
      appliance: string;
      host: string | null;
      kind: 'offline' | 'refused' | 'failed';
      reason: PasskeyErrorCode;
      /** True when a web browser reached an older box that needs a per-box `boxPasskey.enroll` touch. */
      needsBoxTouch?: boolean;
      /** True when control returned no own address for this Whombat (for example Whombat Link is off). */
      noHost?: boolean;
      homeBox?: true;
    };

export interface PersonalSignIn {
  credentialId: string;
  /**
   * The whole checked list and its places, every box of it whatever the app's scope: keep it as it is
   * (`PersonalPasskeyListStore`), so a later link still names the other app's boxes.
   */
  list: PersonalSignInList;
  /** One per box of the list this app tried, in its order (without a scope, one per box of the list). */
  outcomes: PersonalSignInOutcome[];
  /** With a scope: the boxes of the list this app left closed, in its order. */
  skipped?: PersonalSignInSkip[];
}

/** What letting this device in at one Home box with the touch made at the account did. */
export type PersonalHomeTouch =
  | { kind: 'open'; name: string | null }
  | { kind: 'offline' | 'refused' | 'failed'; reason: PasskeyErrorCode };

/**
 * The Home boxes of a sign-in: which boxes this device knows as Home boxes, and how
 * it lets itself in at one with the touch made at the account (`homePersonalSignIn` builds both from the app's stores).
 */
export interface PersonalHomeSignIn {
  /** The Home boxes this device keeps itself (its own Home list): Home boxes, whatever else is known. */
  known: readonly string[];
  /**
   * A Home session pinned to `box` at its own address (`host`), whose hello carries the touch, its nonce and the proof
   * of the key it names; the Home box that lets this device in joins the device's own Home list. Never throws.
   */
  open(target: {
    box: string;
    host: string | null;
    nonce: string;
    response: ReturnType<typeof canonicalAssertion>;
  }): Promise<PersonalHomeTouch>;
}

export interface PersonalSignInDeps {
  control: Pick<ControlApi, 'personalPasskeyOptions' | 'personalPasskeyVerify'>;
  platform: Pick<PasskeyPlatform, 'get'>;
  /** This device: its key's PeerId, and what each Whombat lists it as. */
  endpoint: { peerId: string; label: string; platform: EndpointPlatform };
  /**
   * An enrollment-channel session pinned to `appliance` (the signed list's PeerId; `host` is only a hint of where it
   * answers), once its handshake is done; null when this device is let in there already.
   */
  openEnroll(target: { appliance: string; host: string | null }): Promise<ApplianceSession | null>;
  /** The list's Home boxes; left out, every box is asked as a Whombat. */
  home?: PersonalHomeSignIn;
  /**
   * Which app signs in (`personal-passkey-scope.ts`): the Whombat app opens Whombats, the Home app Home boxes. Left
   * out, every box of the list is opened, as on the combined web.
   */
  scope?: PersonalSignInScope;
  /** The Whombats this device was let in to itself, by PeerId: tells a Whombat from a Home box without control. */
  whombats?: readonly string[];
  onStep?(step: 'signing_in' | 'opening', appliance?: string): void;
}

/**
 * Verifies an owner-signed list against the touch's user handle and fans out across the boxes named in the list (at
 * most four at a time): `enroll.passkey` at a Whombat, the Home session's hello at a Home box. Shared by
 * `signInWithPersonalPasskey` and unified `passkeySignIn`.
 */
export async function enrollPersonalPasskeyList(input: {
  list: PersonalSignInList;
  nonce: string;
  response: ReturnType<typeof canonicalAssertion>;
  prf: Uint8Array | null;
  endpoint: { label: string; platform: EndpointPlatform };
  openEnroll: PersonalSignInDeps['openEnroll'];
  home?: PersonalHomeSignIn;
  scope?: PersonalSignInScope;
  whombats?: readonly string[];
  onStep?: (step: 'opening', appliance?: string) => void;
}): Promise<PersonalSignIn> {
  const { response, prf } = input;
  const handle = response.response.userHandle;
  // The list is trusted only through the authenticator's own user handle, never control's word alone.
  const record = handle ? verifyOwnerPasskey(input.list.record, handle) : null;
  if (!record || record.credentialId !== response.id) throw new PasskeyError('options_mismatch');
  const places = mergePlaces(record, input.list.places);
  const hostOf = (peer: string) => places.find((p) => p.appliance === peer)?.host ?? null;
  const saidHome = new Set(input.list.homeBoxes ?? []);
  const knownHome = new Set(input.home?.known ?? []);
  const openedHome = new Set<string>();
  const knowledge: PersonalBoxKnowledge = {
    saidHome,
    knownHome,
    ...(input.whombats && { knownWhombats: input.whombats }),
  };
  const scope = input.scope ?? null;
  const atHome = async (appliance: string, host: string | null): Promise<PersonalSignInOutcome> => {
    if (knownHome.has(appliance)) {
      // This device is on it already: it knows the device by its own Home key.
      openedHome.add(appliance);
      return { appliance, host, kind: 'open', enrolled: null, backupKey: null, homeBox: true };
    }
    if (!input.home) return { appliance, host, kind: 'failed', reason: 'unsupported', homeBox: true };
    let got: PersonalHomeTouch;
    try {
      got = await input.home.open({ box: appliance, host, nonce: input.nonce, response });
    } catch (error) {
      got = outcomeOf(error);
    }
    if (got.kind !== 'open') {
      return {
        appliance,
        host,
        kind: got.kind,
        reason: got.reason,
        homeBox: true,
        ...(host === null && got.kind === 'offline' ? { noHost: true } : {}),
      };
    }
    openedHome.add(appliance);
    return {
      appliance,
      host,
      kind: 'open',
      enrolled: null,
      backupKey: null,
      homeBox: true,
      homeName: got.name,
    };
  };
  const atWhombat = async (appliance: string, host: string | null): Promise<PersonalSignInOutcome> => {
    const backupKey = () => (prf ? backupKeyInput(response.id, prf.slice(), appliance) : null);
    let enroll: ApplianceSession | null = null;
    try {
      enroll = await input.openEnroll({ appliance, host });
      if (!enroll) return { appliance, host, kind: 'open', enrolled: null, backupKey: backupKey() };
      const state = enroll.state();
      if (
        input.endpoint.platform === 'web' &&
        state.status === 'open' &&
        !protocolAtLeast(state.info.protocol, HOSTED_PASSKEY_ENROLL_MINOR)
      ) {
        return { appliance, host, kind: 'refused', reason: 'invalid', needsBoxTouch: true };
      }
      const enrolled = await sessionOps.enrollPasskey(enroll, {
        nonce: input.nonce,
        response,
        endpoint: { label: input.endpoint.label, platform: input.endpoint.platform },
      });
      return { appliance, host, kind: 'open', enrolled, backupKey: backupKey() };
    } catch (error) {
      // This key is let in there already: open it.
      if (error instanceof OperationError && operationReason(error) === 'endpoint_enrolled')
        return { appliance, host, kind: 'open', enrolled: null, backupKey: backupKey() };
      // Not reached at all (no session) reads as offline.
      if (!enroll) {
        return {
          appliance,
          host,
          kind: 'offline',
          reason: 'unreachable',
          ...(host === null ? { noHost: true } : {}),
        };
      }
      const mapped = outcomeOf(error);
      const state = enroll.state();
      const olderBox =
        input.endpoint.platform === 'web' &&
        mapped.reason === 'invalid' &&
        state.status === 'open' &&
        !protocolAtLeast(state.info.protocol, HOSTED_PASSKEY_ENROLL_MINOR);
      return { appliance, host, ...mapped, ...(olderBox ? { needsBoxTouch: true } : {}) };
    } finally {
      enroll?.close();
    }
  };
  type Done = { outcome: PersonalSignInOutcome } | { skip: PersonalSignInSkip };
  const done = await eachLimited(
    record.appliances,
    PERSONAL_PASSKEY_PARALLEL,
    async (appliance): Promise<Done> => {
      const host = hostOf(appliance);
      const kind = scope
        ? personalBoxKind(appliance, knowledge)
        : saidHome.has(appliance) || knownHome.has(appliance)
          ? 'homebox'
          : 'unknown';
      // A targeted assistant sign-in must never follow a stale Whombat record to a peer now listed
      // as a home. Resolve conflicting hints before contacting a box or saving any enrollment.
      if (
        scope?.app === 'home' &&
        scope.only &&
        scope.integration?.includes(appliance) &&
        (knownHome.has(appliance) || saidHome.has(appliance))
      )
        return { skip: { appliance, host, kind: 'homebox' } };
      const action = personalBoxAction(kind, scope, appliance);
      if (action === 'skip') return { skip: { appliance, host, kind } };
      input.onStep?.('opening', appliance);
      if (action === 'home') {
        const home = await atHome(appliance, host);
        // The Home app can't tell an unnamed box that didn't open from a Whombat: it isn't one of its failures.
        if (scope?.app === 'home' && kind === 'unknown' && home.kind !== 'open')
          return { skip: { appliance, host, kind } };
        return { outcome: home };
      }
      const whombat = await atWhombat(appliance, host);
      // Not a Whombat there, perhaps: a Home box at that address, which a control that doesn't say so can't tell.
      if (action === 'whombat' || whombat.kind === 'open' || !input.home || host === null)
        return { outcome: whombat };
      const home = await atHome(appliance, host);
      return { outcome: home.kind === 'open' ? home : whombat };
    },
  );
  const outcomes = done.flatMap((d) => ('outcome' in d ? [d.outcome] : []));
  const skipped = done.flatMap((d) => ('skip' in d ? [d.skip] : []));
  // The hint goes on for every Home box anyone named, opened here or not, so the other app still finds them.
  const homeBoxes = record.appliances.filter(
    (peer) => saidHome.has(peer) || openedHome.has(peer) || knownHome.has(peer),
  );
  // Display names cannot add a peer to the signed list or turn a home into a Whombat.
  const names = input.list.names?.filter(
    ({ appliance }) => record.appliances.includes(appliance) && !homeBoxes.includes(appliance),
  );
  return {
    credentialId: response.id,
    list: { record, places, ...(homeBoxes.length > 0 && { homeBoxes }), ...(names && { names }) },
    outcomes,
    ...(scope && { skipped }),
  };
}

/**
 * Signs in with your passkey: one touch answers control's challenge for this device's key, control
 * checks it against the list's public key and answers the list, signing nobody in to an account. The device checks the
 * list with the touch's user handle, pins each Whombat from it, and lets the same answer in at every one.
 */
export async function signInWithPersonalPasskey(
  deps: PersonalSignInDeps,
  request: {
    prepared?: PreparedPersonalSignIn | null;
    rpId?: (typeof PERSONAL_PASSKEY_RP_IDS)[number];
    allowCredentialIds?: readonly string[];
    signal?: AbortSignal;
  } = {},
): Promise<PersonalSignIn> {
  const verify = deps.control.personalPasskeyVerify;
  if (!verify) throw new PasskeyError('unsupported');
  const unusable = (cause: unknown) =>
    new PersonalPasskeyUnusable('your passkey can’t sign in here yet', { cause });
  let prepared: PreparedPersonalSignIn;
  try {
    prepared =
      request.prepared?.endpoint === deps.endpoint.peerId
        ? request.prepared
        : await preparePersonalSignIn(
            deps.control,
            deps.endpoint.peerId,
            request.rpId,
            request.allowCredentialIds,
          );
  } catch (error) {
    // An older control has no sign-in for your passkey.
    if (error instanceof ControlError && error.code === 'not_found') throw unusable(error);
    throw error;
  }
  let raw: Awaited<ReturnType<PersonalSignInDeps['platform']['get']>>;
  try {
    raw = await deps.platform.get(prepared.options, request.signal ? { signal: request.signal } : {});
  } catch (error) {
    // The platform can't ask under this RP ID (its association files not reachable yet, say).
    if (error instanceof PasskeyError && (error.code === 'failed' || error.code === 'unsupported'))
      throw unusable(error);
    throw error;
  }
  const prf = prfOutputOf(raw);
  const response = canonicalAssertion(raw);
  try {
    deps.onStep?.('signing_in');
    let verified: { list: PersonalSignInList };
    try {
      verified = await verify(prepared.challengeId, response);
    } catch (error) {
      // Control keeps no list of the passkey picked (its Whombat hasn't sent it yet): nothing opens with it today.
      if (error instanceof ControlError && error.reason === 'passkey_unknown') throw unusable(error);
      throw error;
    }
    return await enrollPersonalPasskeyList({
      list: verified.list,
      nonce: prepared.nonce,
      response,
      prf,
      endpoint: { label: deps.endpoint.label, platform: deps.endpoint.platform },
      openEnroll: deps.openEnroll,
      ...(deps.home && { home: deps.home }),
      ...(deps.scope && { scope: deps.scope }),
      ...(deps.whombats && { whombats: deps.whombats }),
      ...(deps.onStep && { onStep: (step, appliance) => deps.onStep?.(step, appliance) }),
    });
  } finally {
    prf?.fill(0);
  }
}

/**
 * Hands control a newer revision of the list (`personalPasskeyPut`), when a Whombat couldn't carry it (no Link, an older
 * manager). Control takes only a newer revision of a list it keeps already; a new list reaches it through a Whombat. True
 * when control took it.
 */
export async function publishPersonalPasskeyList(
  control: Pick<ControlApi, 'personalPasskeyPut'>,
  list: PersonalPasskeyList,
): Promise<boolean> {
  if (!control.personalPasskeyPut) return false;
  try {
    await control.personalPasskeyPut(list);
    return true;
  } catch {
    return false;
  }
}

export {
  createPersonalPasskeyListStore,
  isPersonalPasskey,
  missingPersonalPasskey,
  type PersonalPasskeyListStore,
} from './personal-passkey-list-store';
export {
  PersonalPasskeyListMissing,
  PersonalPasskeyUnusable,
  personalPasskeyNoneHere,
  personalPasskeyOpenedWords,
  personalPasskeyOutcomeWords,
  personalPasskeyProblem,
  personalPasskeyWords,
  personalSetupAfter,
} from './personal-passkey-words';
