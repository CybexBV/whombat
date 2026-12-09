/**
 * Your passkey (Whombat docs/decisions/one-passkey.md; the apps' docs/app/decisions/one-passkey.md): one passkey of the
 * person's own under the own-address zone (`whombat.app`) that opens every Whombat they own or joined. Each Whombat
 * checks it itself; its owner-signed list says which Whombats it opens, and the owner key that signs the list is sealed
 * with the passkey's PRF output, so only a touch of the passkey can add a Whombat to it.
 *
 * - `makePersonalPasskey` (OPK-04): one touch makes it, the device makes the owner key and signs the list naming this
 *   Whombat, the box keeps it (`personalPasskey.register`).
 * - `linkPersonalPasskey` (OPK-05): one touch links it on one or several Whombats at once.
 * - `joinWithPersonalPasskey` (OPK-08): sign in on a Whombat's own page with it, the address's own passkey after.
 * - `signInWithPersonalPasskey` (OPK-09): sign in on a phone through control, then let the same touch in everywhere.
 * - `createPersonalPasskeyListStore`: the list this device keeps, so linking needs no round to control.
 *
 * Shared by web and phone: nothing here reads a browser or a phone API (the platform is `PasskeyPlatform`). The PRF
 * output and the owner seed never leave the device; each Whombat of the person's own gets only its own backup key.
 */
import { KIT_PRF_SALT_V2, KIT_PRF_SALT_V2_B64 } from '@whombat/core/backup';
import { interpolate } from '@whombat/core/i18n';
import type { HomeCallInput, PasskeyAssertion as HomePasskeyAssertion, OwnWayIn } from '@whombat/home-api/v2';
import {
  type EndpointPlatform,
  HOSTED_APP_RP_ID,
  HOSTED_PASSKEY_ENROLL_MINOR,
  isPersonalPasskeyRpId,
  newPasskeyOwner,
  type OwnerPasskeyRecord,
  openPasskeyOwner,
  ownerPublicKey,
  type PasskeySummary,
  PERSONAL_PASSKEY_LINK_MAX,
  PERSONAL_PASSKEY_RP_ID,
  type PERSONAL_PASSKEY_RP_IDS,
  PERSONAL_PASSKEY_TIMEOUT_MS,
  type PersonalPasskeyLinkItem,
  PersonalPasskeyList,
  type PersonalPasskeyPlace,
  PersonalPasskeyPlaces,
  passkeyEnrollChallengeBase64url,
  personalPasskeyLinkChallengeBase64url,
  personalPasskeyRegisterChallengeBase64url,
  protocolAtLeast,
  sealPasskeyOwner,
  signOwnerPasskey,
  verifyOwnerPasskey,
} from '@whombat/protocol/session';
import type { Identity } from '@whombat/secure-channel';
import { homePasskeyEndpointOf } from '../homeBox/v2/passkey';
import type { HomeAppSession } from '../homeBox/v2/session';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { clientTree } from '../i18n/catalog';
import { PERSONAL_PASSKEY_WORDS } from '../i18n/messages/personalPasskey';
import {
  type BoxPasskeyEnrollBegin,
  OperationError,
  type PersonalPasskeyBegin,
  sessionOps,
} from '../session/managed-ops';
import type { ApplianceSession } from '../session/types';
import { type BoxPasskeyEnrolled, boxPasskeyRequestOptions } from './box-passkeys';
import { type ControlApi, ControlError } from './control';
import {
  type BackupKeyInput,
  backupKeyInput,
  confirmPasskeyBackupCheck,
  prfOutputOf,
  prfRefused,
  withBackupPrf,
} from './passkey-backup-key';
import {
  canonicalAssertion,
  canonicalRegistration,
  operationReason,
  PasskeyCancelled,
  type PasskeyCreationOptionsJSON,
  PasskeyError,
  type PasskeyErrorCode,
  type PasskeyPlatform,
  type PasskeyRequestOptionsJSON,
  passkeyErrorOf,
  passkeyErrorText,
  passkeyName,
} from './passkeys';
import type { KnownAppliance, SyncStorage } from './registry';
import { credentialPublicKeyOf } from './webauthn-cose';

/** The name the password manager shows for your passkey (OPK-01). */
export const PERSONAL_PASSKEY_DISPLAY_NAME = 'Your Whombats';

/** At most this many Whombats are asked at once: an offline one never holds up the rest. */
export const PERSONAL_PASSKEY_PARALLEL = 4;

/** How long a Whombat may take to answer one step before it counts as not reached. */
const STEP_DEADLINE_MS = 15_000;

/** What the device asks the person to do: pick an existing passkey, save a new one, or touch it once more. */
export type PersonalPasskeyStep = 'find' | 'create' | 'unlock';

/**
 * The person touched a passkey, but neither this device nor control (through a Whombat) has its list of Whombats, so
 * nothing can be added to it. The list returns once a Whombat with Link reaches control again.
 */
export class PersonalPasskeyListMissing extends Error {
  override name = 'PersonalPasskeyListMissing';
  constructor() {
    super('No list of Whombats for this passkey.');
  }
}

/** What arming the Whombat's backup key with the same touch did. */
export type PersonalBackups = 'armed' | 'not_armed' | 'skipped';

/* The words ----------------------------------------------------------------------------------------------------- */

/** Your passkey's words in a locale (English when none is given). */
export function personalPasskeyWords(locale?: string | null) {
  const w = clientTree(locale, PERSONAL_PASSKEY_WORDS);
  return {
    ...w,
    done: {
      ...w.done,
      opened: (count: number) => w.done.opened(count, { count }),
      pending: (names: readonly string[]) => interpolate(w.done.pending, { names: names.join(', ') }),
    },
  };
}

/** What a failure of these flows says; null when the person dismissed the prompt (said nowhere). */
export function personalPasskeyProblem(error: unknown, locale?: string | null): string | null {
  const w = clientTree(locale, PERSONAL_PASSKEY_WORDS).errors;
  if (error instanceof PasskeyCancelled) return null;
  if (error instanceof PersonalPasskeyListMissing) return w.noList;
  const code = passkeyErrorOf(error);
  if (code === 'unsupported') return w.unsupported;
  if (code === 'unreachable') return w.offline;
  if (code === 'failed') return w.failed;
  return passkeyErrorText(error, locale) ?? w.failed;
}

/**
 * Your passkey can't sign in on this device yet, before any Whombat saw a touch: the platform can't use it (its
 * association with `whombat.app` not there yet), an older control has no sign-in for it, or control keeps no list of the
 * one picked. The account's older passkey is the way on, as when none was picked.
 */
export class PersonalPasskeyUnusable extends Error {
  override name = 'PersonalPasskeyUnusable';
}

/**
 * Whether a failure means the person has no passkey of theirs to use here: then making one (on a page) or the
 * account's older passkey (on a phone) is the way on.
 */
export function personalPasskeyNoneHere(error: unknown): boolean {
  return (
    error instanceof PasskeyCancelled ||
    error instanceof PersonalPasskeyUnusable ||
    (error instanceof PasskeyError && error.code === 'none')
  );
}

/**
 * Where a setup screen goes after a try (`way` the one tried) failed: to making one when the person has no passkey of
 * theirs to use here, either none picked (nothing went wrong, nothing said) or one that opens no Whombat we can find (a
 * passkey whose making stopped halfway, say: it can never open anything); else the same way with `problemOf`'s words.
 */
export function personalSetupAfter(
  error: unknown,
  way: 'link' | 'make',
  problemOf: (error: unknown) => string | null,
  locale?: string | null,
): { way: 'link' | 'make'; problem: string | null } {
  if (way === 'link' && personalPasskeyNoneHere(error)) return { way: 'make', problem: null };
  if (way === 'link' && error instanceof PersonalPasskeyListMissing)
    return { way: 'make', problem: clientTree(locale, PERSONAL_PASSKEY_WORDS).errors.noListHere };
  return { way, problem: problemOf(error) };
}

/* Small helpers ------------------------------------------------------------------------------------------------ */

/** `fn` over `items`, at most `limit` at once, in order of the items; `fn` never throws. */
async function eachLimited<T, R>(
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
function outcomeOf(error: unknown): { kind: 'offline' | 'refused' | 'failed'; reason: PasskeyErrorCode } {
  const reason = passkeyErrorOf(error) ?? 'failed';
  if (reason === 'unreachable') return { kind: 'offline', reason };
  if (reason === 'invalid' || reason === 'not_allowed' || reason === 'limit' || reason === 'exists')
    return { kind: 'refused', reason };
  return { kind: 'failed', reason };
}

/** The PRF output for the backup key's salt under your passkey's RP ID, with one more touch (null without one). */
async function extraPrf(
  platform: Pick<PasskeyPlatform, 'prf'>,
  credentialId: string,
  userHandle: string,
  rpId: string,
): Promise<Uint8Array | null> {
  if (!platform.prf) return null;
  const got = await platform.prf({ credentialIds: [credentialId], salt: KIT_PRF_SALT_V2, rpId });
  if (
    got?.output?.length !== 32 ||
    got.credentialId !== credentialId ||
    (got.userHandle && got.userHandle !== userHandle)
  ) {
    got?.output?.fill(0);
    return null;
  }
  return got.output;
}

/** The Whombat's own backup key from the touch's PRF output (a copy is used; the caller wipes its own). */
async function armHere(
  session: ApplianceSession,
  credentialId: string,
  prf: Uint8Array,
  appliance: string,
): Promise<PersonalBackups> {
  let out: Awaited<ReturnType<typeof sessionOps.backupPasskeyKeySet>>;
  try {
    out = await sessionOps.backupPasskeyKeySet(session, backupKeyInput(credentialId, prf.slice(), appliance));
  } catch {
    // No backup service yet, a member's session, an older box: the next touch of the person's own gives it.
    return 'not_armed';
  }
  // Saved where the account keeps it: checked now with the same touch, so the Whombat counts it as checked.
  if (out.bringBack.setup === 'verify') {
    const check = await sessionOps.backupPasskeyVerifyBegin(session, credentialId).catch(() => null);
    if (check?.salt === KIT_PRF_SALT_V2_B64)
      await confirmPasskeyBackupCheck({ session, appliance }, check, prf).catch(() => null);
  }
  return 'armed';
}

/* Whombats and Home boxes alike ------------------------------------------------------------------------------- */

/** One Whombat to link your passkey on: an enrolled app session pinned to it. */
export interface PersonalPasskeyWhombatTarget {
  kind?: 'whombat';
  /** The Whombat's PeerId as this device pinned it. */
  appliance: string;
  session: ApplianceSession;
  /** Its name, for what the screen says. */
  name?: string | null;
  /** The Whombat is the person's own: the same touch gives it its backup key (never a member's). */
  armBackups?: boolean;
}

/**
 * One Home box to link your passkey on: the person's own sealed session with it. It keeps
 * the passkey's key and list itself, the same as a Whombat; it has no backup key of a passkey's.
 */
export interface PersonalPasskeyHomeTarget {
  kind: 'homebox';
  /** The Home box's PeerId as this device pinned it. */
  appliance: string;
  home: Pick<HomeAppSession, 'call' | 'passkeyContext'>;
  name?: string | null;
}

/** One box to link your passkey on: a Whombat or a Home box. */
export type PersonalPasskeyTarget = PersonalPasskeyWhombatTarget | PersonalPasskeyHomeTarget;

const isHomeTarget = (t: PersonalPasskeyTarget): t is PersonalPasskeyHomeTarget => t.kind === 'homebox';

/** A box's begin, a Whombat's or a Home box's: a Home box may have no own address yet (`host` null). */
type PersonalBegin = Omit<PersonalPasskeyBegin, 'host'> & { host: string | null };

/** The key a touch names, for a Home box when it isn't the app's Home key: the app's Whombat key and its proof. */
type TouchEndpoint = { peerId: string; proof: string };

/** Your passkey's calls at one box, whichever kind it is. */
interface PersonalPort {
  begin(o: { deadlineMs?: number; rpId?: string }): Promise<PersonalBegin>;
  record(
    input: {
      nonce: string;
      items: PersonalPasskeyLinkItem[];
      response: ReturnType<typeof canonicalAssertion>;
    },
    o: { deadlineMs?: number; endpoint?: TouchEndpoint | undefined },
  ): Promise<{ record: unknown; places: readonly PersonalPasskeyPlace[] }>;
  link(
    input: {
      nonce: string;
      items: PersonalPasskeyLinkItem[];
      response: ReturnType<typeof canonicalAssertion>;
      record: OwnerPasskeyRecord;
      name: string;
      places: PersonalPasskeyPlace[];
    },
    o: { endpoint?: TouchEndpoint | undefined },
  ): Promise<{ passkey: PasskeySummary | null; way: OwnWayIn | null }>;
  register(input: {
    nonce: string;
    response: ReturnType<typeof canonicalRegistration>;
    record: OwnerPasskeyRecord;
    name: string;
    places: PersonalPasskeyPlace[];
  }): Promise<{ passkey: PasskeySummary | null; way: OwnWayIn | null }>;
}

function whombatPort(session: ApplianceSession): PersonalPort {
  return {
    begin: (o) =>
      sessionOps.personalPasskeyBegin(session, {
        ...(o.deadlineMs !== undefined && { deadlineMs: o.deadlineMs }),
        ...(o.rpId && { rpId: o.rpId }),
      }),
    record: (input, o) =>
      sessionOps.personalPasskeyRecord(
        session,
        input,
        o.deadlineMs !== undefined ? { deadlineMs: o.deadlineMs } : undefined,
      ),
    link: async (input) => ({ passkey: await sessionOps.personalPasskeyLink(session, input), way: null }),
    register: async (input) => ({
      passkey: await sessionOps.personalPasskeyRegister(session, input),
      way: null,
    }),
  };
}

/** A Home box's refusal in a passkey's words, so the outcomes read the same as a Whombat's. */
function homePasskeyError(error: unknown): unknown {
  if (!(error instanceof HomeBoxV2Error)) return error;
  switch (error.code as string) {
    case 'unreachable':
    case 'tunnel':
      return new PasskeyError('unreachable', undefined, { cause: error });
    case 'already_joined':
      return new PasskeyError('exists', undefined, { cause: error });
    case 'full':
      return new PasskeyError('limit', undefined, { cause: error });
    case 'invalid_input':
    case 'expired':
      return new PasskeyError('invalid', undefined, { cause: error });
    case 'not_allowed':
    case 'only_owner':
      return new PasskeyError('not_allowed', undefined, { cause: error });
    case 'unsupported_version':
    case 'unknown_call':
      return new PasskeyError('unsupported', undefined, { cause: error });
    default:
      return new PasskeyError('failed', undefined, { cause: error });
  }
}

/** `p`, or not reached after `deadlineMs`. */
function within<T>(p: Promise<T>, deadlineMs: number | undefined): Promise<T> {
  if (deadlineMs === undefined) return p;
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new PasskeyError('unreachable')), deadlineMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

function homePort(home: PersonalPasskeyHomeTarget['home']): PersonalPort {
  const call = async <T>(run: () => Promise<T>, deadlineMs?: number): Promise<T> => {
    try {
      return await within(run(), deadlineMs);
    } catch (error) {
      throw homePasskeyError(error);
    }
  };
  type RecordIn = HomeCallInput<'personalPasskey.record'>;
  type LinkIn = HomeCallInput<'personalPasskey.link'>;
  type RegisterIn = HomeCallInput<'personalPasskey.register'>;
  return {
    begin: (o) =>
      call(
        () =>
          home.call(
            'personalPasskey.begin',
            o.rpId && isPersonalPasskeyRpId(o.rpId)
              ? { rpId: o.rpId as (typeof PERSONAL_PASSKEY_RP_IDS)[number] }
              : {},
          ),
        o.deadlineMs,
      ),
    record: (input, o) =>
      call(
        () =>
          home.call('personalPasskey.record', {
            ...input,
            response: input.response as HomePasskeyAssertion,
            ...(o.endpoint && { endpoint: o.endpoint }),
          } as RecordIn),
        o.deadlineMs,
      ),
    link: async (input, o) => {
      const out = await call(() =>
        home.call('personalPasskey.link', {
          ...input,
          response: input.response as HomePasskeyAssertion,
          ...(o.endpoint && { endpoint: o.endpoint }),
        } as LinkIn),
      );
      return { passkey: null, way: out.way };
    },
    register: async (input) => {
      const out = await call(() =>
        home.call('personalPasskey.register', { ...input, response: input.response } as RegisterIn),
      );
      return { passkey: null, way: out.way };
    },
  };
}

const portOf = (t: PersonalPasskeyTarget): PersonalPort =>
  isHomeTarget(t) ? homePort(t.home) : whombatPort(t.session);

/** Places by Whombat, the later ones winning, only for Whombats the list names, at most the contract's count. */
function mergePlaces(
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

/* Making it (OPK-04) ----------------------------------------------------------------------------------------- */

/**
 * What `navigator.credentials.create` gets for your passkey: the box's begin, refused unless it is for the Whombat this
 * device pinned and your passkey's RP ID; the challenge `personalPasskeyRegisterChallenge({nonce, appliance, endpoint})`;
 * the owner handle as `user.id`; discoverable, user verification required, PRF asked for the backup key's salt.
 */
export function personalPasskeyCreationOptions(
  begin: Pick<PersonalBegin, 'appliance' | 'rpId' | 'nonce' | 'user' | 'timeoutMs' | 'excludeCredentialIds'>,
  input: { appliance: string; endpoint: string; userHandle: string },
): PasskeyCreationOptionsJSON {
  if (begin.appliance !== input.appliance || !isPersonalPasskeyRpId(begin.rpId))
    throw new PasskeyError('options_mismatch');
  let challenge: string;
  try {
    challenge = personalPasskeyRegisterChallengeBase64url({
      nonce: begin.nonce,
      appliance: begin.appliance,
      endpoint: input.endpoint,
    });
  } catch {
    throw new PasskeyError('options_mismatch');
  }
  return withBackupPrf<PasskeyCreationOptionsJSON>({
    rp: { id: begin.rpId, name: 'Whombat' },
    user: { id: input.userHandle, name: begin.user.name, displayName: PERSONAL_PASSKEY_DISPLAY_NAME },
    challenge,
    pubKeyCredParams: [
      { type: 'public-key', alg: -7 },
      { type: 'public-key', alg: -257 },
    ],
    timeout: begin.timeoutMs,
    excludeCredentials: begin.excludeCredentialIds.map((id) => ({ id, type: 'public-key' as const })),
    authenticatorSelection: {
      residentKey: 'required',
      requireResidentKey: true,
      userVerification: 'required',
    },
    attestation: 'none',
  });
}

export interface PersonalPasskeyMade {
  passkey: PasskeySummary;
  /** The signed list (revision 1, this Whombat) and where it answers: keep it (`PersonalPasskeyListStore`). */
  list: PersonalPasskeyList;
  backups: PersonalBackups;
}

/** Made on a Home box: its way in instead of a Whombat's record, and no backup key. */
export interface PersonalPasskeyMadeOnHome {
  way: OwnWayIn | null;
  list: PersonalPasskeyList;
}

interface MakeCommon {
  platform: Pick<PasskeyPlatform, 'create' | 'prf' | 'forget'>;
  /** The box's PeerId as this device pinned it. */
  appliance: string;
  /** The passkey's name on the box (this device's label). */
  name: string;
  rpId?: string;
  onPrompt?: (step: PersonalPasskeyStep) => void;
}

/** The common steps of making one, at a Whombat or a Home box: `endpoint` the key the box's session knows. */
async function makeAt(
  port: PersonalPort,
  input: MakeCommon & { endpoint: string },
): Promise<{
  made: { passkey: PasskeySummary | null; way: OwnWayIn | null };
  list: PersonalPasskeyList;
  prf: Uint8Array;
  credentialId: string;
  wipe(): void;
}> {
  const begin = await port.begin(input.rpId ? { rpId: input.rpId } : {});
  const owner = newPasskeyOwner();
  let prf: Uint8Array | null = null;
  let made: string | null = null;
  let sent = false;
  try {
    const options = personalPasskeyCreationOptions(begin, { ...input, userHandle: owner.userHandle });
    input.onPrompt?.('create');
    const raw = await input.platform.create(options);
    const response = canonicalRegistration(raw);
    made = response.id || null;
    const publicKey = credentialPublicKeyOf(response);
    if (!response.id || !publicKey) throw new PasskeyError('unsupported');
    prf = prfOutputOf(raw);
    if (!prf && !prfRefused(raw)) {
      // Some platforms answer the PRF only on use: one more touch.
      input.onPrompt?.('unlock');
      prf = await extraPrf(input.platform, response.id, owner.userHandle, begin.rpId);
    }
    if (!prf) throw new PasskeyError('unsupported');
    const record = signOwnerPasskey(
      {
        kind: 'whombat.owner-passkey/1',
        credentialId: response.id,
        userHandle: owner.userHandle,
        publicKey,
        revision: 1,
        appliances: [input.appliance],
        sealedSeed: sealPasskeyOwner(owner.seed, prf, response.id),
      },
      owner.seed,
    );
    const places = begin.host ? [{ appliance: input.appliance, host: begin.host }] : [];
    sent = true;
    const kept = await port.register({
      nonce: begin.nonce,
      response,
      record,
      name: passkeyName(input.name),
      places,
    });
    made = null;
    const ownPrf = prf;
    prf = null;
    return {
      made: kept,
      list: { record, places },
      prf: ownPrf,
      credentialId: response.id,
      wipe: () => ownPrf.fill(0),
    };
  } catch (error) {
    // Only when the box surely didn't keep it: a lost answer may have been kept, and forgetting that would cost the
    // person a passkey that works.
    if (made && (!sent || refusedForGood(error))) {
      try {
        await input.platform.forget?.(made, begin.rpId);
      } catch {
        // The device keeps offering it; a later link says it opens nothing and offers a new one.
      }
    }
    throw error;
  } finally {
    owner.seed.fill(0);
    prf?.fill(0);
  }
}

/**
 * Makes your passkey on this Whombat (OPK-04): one touch makes it with the PRF (one more where the platform gives the
 * PRF only on use), the device makes the owner key, seals its seed with the PRF and signs the list naming this
 * Whombat, and the box keeps it. Ask for an existing one first (`linkPersonalPasskey`): make one only when the person
 * has none. With `armBackups` (the Whombat's own person) the same PRF gives the Whombat its backup key.
 * `PasskeyCancelled` when dismissed; `PasskeyError('unsupported')` when the passkey gives no PRF (nothing is kept).
 * A passkey made but kept by no Whombat (no PRF, the second touch dismissed, the box refused it) is forgotten on the
 * device at once: it could never open anything, and offered later it would only hide the person's real one.
 */
export async function makePersonalPasskey(
  input: MakeCommon & {
    session: ApplianceSession;
    /** This device's key's PeerId (the session's). */
    endpoint: string;
    armBackups?: boolean;
  },
): Promise<PersonalPasskeyMade> {
  const done = await makeAt(whombatPort(input.session), input);
  try {
    const passkey = done.made.passkey as PasskeySummary;
    const backups = input.armBackups
      ? await armHere(input.session, passkey.id, done.prf, input.appliance)
      : 'skipped';
    return { passkey, list: done.list, backups };
  } finally {
    done.wipe();
  }
}

/**
 * Makes your passkey on a Home box, the same way as on a Whombat: the list names this Home
 * box, and the touch names the app's Home key, the one its session knows (`personalPasskey.register`). A Home box has
 * no backup key of a passkey's. `PasskeyError('unsupported')` when the session can't say its key (a stand-in).
 */
export async function makePersonalPasskeyOnHome(
  input: MakeCommon & { home: PersonalPasskeyHomeTarget['home'] },
): Promise<PersonalPasskeyMadeOnHome> {
  const ctx = input.home.passkeyContext?.() ?? null;
  if (!ctx) throw new PasskeyError('unsupported');
  const done = await makeAt(homePort(input.home), { ...input, endpoint: ctx.appPeerId });
  done.wipe();
  return { way: done.made.way, list: done.list };
}

/** The box refused a new passkey (it kept nothing): its own answer, not a lost connection. */
function refusedForGood(error: unknown): boolean {
  if (!(error instanceof OperationError)) return false;
  const code = passkeyErrorOf(error);
  return code === 'invalid' || code === 'not_allowed' || code === 'limit';
}

/* Linking it (OPK-05) ---------------------------------------------------------------------------------------- */

export type PersonalLinkOutcome =
  | {
      appliance: string;
      name: string | null;
      kind: 'linked';
      /** The Whombat's record of it; null on a Home box, which answers it as a way in (`way`). */
      passkey: PasskeySummary | null;
      way?: OwnWayIn | null;
      backups: PersonalBackups;
      /** A Home box, not a Whombat. */
      homeBox?: true;
    }
  | {
      appliance: string;
      name: string | null;
      kind: 'offline' | 'refused' | 'failed';
      reason: PasskeyErrorCode;
      homeBox?: true;
    };

export interface PersonalPasskeyLinked {
  credentialId: string;
  /** The list with every Whombat linked now (a new revision when one was added): keep it. */
  list: PersonalPasskeyList;
  /** One per target, in their order. */
  outcomes: PersonalLinkOutcome[];
}

/** The request options of one link touch over `items` (`personalPasskeyLinkChallenge`), PRF asked. */
export function personalPasskeyLinkOptions(input: {
  items: readonly PersonalPasskeyLinkItem[];
  endpoint: string;
  rpId?: string;
  /** The credential the device's list names; left out, the person picks theirs. */
  credentialId?: string | null;
  timeoutMs?: number;
}): PasskeyRequestOptionsJSON {
  return withBackupPrf<PasskeyRequestOptionsJSON>({
    challenge: personalPasskeyLinkChallengeBase64url({ items: input.items, endpoint: input.endpoint }),
    rpId: input.rpId ?? PERSONAL_PASSKEY_RP_ID,
    timeout: input.timeoutMs ?? PERSONAL_PASSKEY_TIMEOUT_MS,
    userVerification: 'required',
    ...(input.credentialId && {
      allowCredentials: [{ id: input.credentialId, type: 'public-key' as const }],
    }),
  });
}

/**
 * The list to link with: the newer of the device's and control's (same credential, both signed by the touch's owner
 * handle), with the other's Whombats added; null when neither verifies.
 */
function newestList(
  mine: PersonalPasskeyList | null | undefined,
  theirs: { record: unknown; places: readonly PersonalPasskeyPlace[] } | null,
  handle: string,
  credentialId: string,
): { record: OwnerPasskeyRecord; extra: string[]; places: PersonalPasskeyPlace[] } | null {
  const own = mine ? verifyOwnerPasskey(mine.record, handle) : null;
  const fetched = theirs?.record ? verifyOwnerPasskey(theirs.record, handle) : null;
  const usable = [own, fetched].filter(
    (r): r is OwnerPasskeyRecord => r !== null && r.credentialId === credentialId,
  );
  if (usable.length === 0) return null;
  const base = usable.reduce((a, b) => (b.revision > a.revision ? b : a));
  const extra = usable.flatMap((r) => r.appliances).filter((peer) => !base.appliances.includes(peer));
  return {
    record: base,
    extra: [...new Set(extra)],
    places: [...(own ? (mine?.places ?? []) : []), ...(fetched ? (theirs?.places ?? []) : [])],
  };
}

/** Empty answers from control after which a link stops asking other Whombats for its list. */
const RECORD_EMPTY_ANSWERS = 3;

/**
 * Links your passkey on one or several Whombats and Home boxes with one touch (OPK-05):
 * begins at each (at most four at a time; one that doesn't answer is reported, never waited on), one assertion over
 * every (box, nonce) pair and one key of this device's, the list (this device's, and control's through one of them with
 * the same touch), the owner key opened with the touch's PRF to add the new boxes (a new signed revision), then
 * `personalPasskey.link` at each. One touch where the platform gives the PRF with the assertion, else one more.
 *
 * The touch names this device's Whombat key (`endpoint`) whenever a Whombat is among the boxes; a Home box knows the app
 * by its own Home key, so it gets that touch with the Whombat key's proof over its session (`endpointKey`). With Home
 * boxes alone the touch names the app's Home key and needs no proof. `PasskeyCancelled` when dismissed (nothing
 * linked); `PersonalPasskeyListMissing` when no list was found; `PasskeyError('unreachable')` when no box answered.
 */
export async function linkPersonalPasskey(input: {
  targets: readonly PersonalPasskeyTarget[];
  platform: Pick<PasskeyPlatform, 'get' | 'prf'>;
  /** This device's Whombat key's PeerId: every Whombat target's session is this key's. Null on a device without one. */
  endpoint: string | null;
  /** This device's Whombat key itself, to prove it on a Home box when a touch names it (null: none to prove). */
  endpointKey?: Pick<Identity, 'peerId' | 'privateKey'> | null;
  /** The passkey's name on each box (this device's label). */
  name: string;
  /** The list this device keeps, when it has one (`PersonalPasskeyListStore`). */
  list?: PersonalPasskeyList | null;
  rpId?: string;
  onPrompt?: (step: PersonalPasskeyStep) => void;
  /** Tests: a shorter wait per step. */
  deadlineMs?: number;
}): Promise<PersonalPasskeyLinked> {
  const deadlineMs = input.deadlineMs ?? STEP_DEADLINE_MS;
  const targets = input.targets.filter(
    (t, i) => input.targets.findIndex((u) => u.appliance === t.appliance) === i,
  );
  const outcomes = new Array<PersonalLinkOutcome>(targets.length);
  const kindOf = (t: PersonalPasskeyTarget) => (isHomeTarget(t) ? { homeBox: true as const } : {});
  const fail = (target: PersonalPasskeyTarget, index: number, error: unknown) => {
    outcomes[index] = {
      appliance: target.appliance,
      name: target.name ?? null,
      ...outcomeOf(error),
      ...kindOf(target),
    };
  };
  const failed: unknown[] = [];
  const answered = (
    await eachLimited(targets, PERSONAL_PASSKEY_PARALLEL, async (target, index) => {
      try {
        const begin = await portOf(target).begin({
          deadlineMs,
          ...(input.rpId && { rpId: input.rpId }),
        });
        if (begin.appliance !== target.appliance || !isPersonalPasskeyRpId(begin.rpId))
          throw new PasskeyError('options_mismatch');
        return { target, index, begin, port: portOf(target) };
      } catch (error) {
        failed.push(error);
        fail(target, index, error);
        return null;
      }
    })
  ).filter((b) => b !== null);
  // One touch covers at most `PERSONAL_PASSKEY_LINK_MAX` boxes; the others are left for the next one.
  const begun = answered.slice(0, PERSONAL_PASSKEY_LINK_MAX);
  for (const b of answered.slice(PERSONAL_PASSKEY_LINK_MAX))
    fail(b.target, b.index, new PasskeyError('failed'));
  if (begun.length === 0) {
    // One reason everywhere (a Whombat without its own address, say) is said as itself, not as “not reached”.
    const reasons = new Set(failed.map((e) => (e instanceof OperationError ? operationReason(e) : null)));
    if (failed[0] instanceof OperationError && reasons.size === 1) throw failed[0];
    throw new PasskeyError('unreachable');
  }
  // Group begun boxes by RP ID so mixed-version boxes (e.g. `app.whombat.com` alongside older `whombat.app`)
  // each verify against their own expected RP ID.
  const groups = new Map<string, typeof begun>();
  for (const b of begun) {
    const groupRpId = b.begin.rpId ?? PERSONAL_PASSKEY_RP_ID;
    const list = groups.get(groupRpId) ?? [];
    list.push(b);
    groups.set(groupRpId, list);
  }
  const known = input.list ? PersonalPasskeyList.safeParse(input.list) : null;
  const initialKnown: PersonalPasskeyList | null = known?.success ? known.data : null;
  let lastCredentialId = '';
  let lastList: PersonalPasskeyList | null = initialKnown;
  let preferredCredentialId: string | null = null;
  let preferredList: PersonalPasskeyList | null = null;
  let anyGroupDone = false;
  let lastGroupError: unknown = null;
  for (const [linkRpId, all] of groups) {
    // The key this touch names: the Whombat key when a Whombat is in it (each Home box gets that key's proof over its
    // own session), else the app's Home key, which every Home session of this app knows it by.
    const withWhombat = all.some((b) => !isHomeTarget(b.target));
    const homeKey = all
      .map((b) => (isHomeTarget(b.target) ? (b.target.home.passkeyContext?.()?.appPeerId ?? null) : null))
      .find((k) => k !== null);
    const endpoint = withWhombat ? input.endpoint : (homeKey ?? null);
    const group: ((typeof all)[number] & { proof?: TouchEndpoint })[] = [];
    for (const b of all) {
      if (!endpoint) {
        fail(b.target, b.index, new PasskeyError('unsupported'));
        continue;
      }
      if (!isHomeTarget(b.target)) {
        group.push(b);
        continue;
      }
      const ctx = b.target.home.passkeyContext?.() ?? null;
      if (ctx?.appPeerId === endpoint) {
        group.push(b);
        continue;
      }
      // A touch for another key counts on a Home box only with that key's proof over its session.
      if (!ctx || !input.endpointKey || input.endpointKey.peerId !== endpoint) {
        fail(b.target, b.index, new PasskeyError('unsupported'));
        continue;
      }
      try {
        group.push({ ...b, proof: await homePasskeyEndpointOf(ctx, input.endpointKey) });
      } catch (error) {
        fail(b.target, b.index, error);
      }
    }
    if (!endpoint || group.length === 0) {
      lastGroupError ??= new PasskeyError('unsupported');
      continue;
    }
    const items = group.map((b) => ({ appliance: b.target.appliance, nonce: b.begin.nonce }));
    input.onPrompt?.('find');
    let raw: Awaited<ReturnType<PasskeyPlatform['get']>>;
    try {
      raw = await input.platform.get(
        personalPasskeyLinkOptions({
          items,
          endpoint,
          rpId: linkRpId,
          // Discoverable: the person picks it, so a passkey this device kept from before never hides a newer one.
          credentialId: null,
          timeoutMs: Math.max(...group.map((b) => b.begin.timeoutMs)),
        }),
      );
    } catch (err) {
      if (err instanceof PasskeyCancelled) throw err;
      lastGroupError = err;
      for (const b of group) fail(b.target, b.index, new PasskeyError('failed'));
      continue;
    }
    let prf = prfOutputOf(raw);
    const response = canonicalAssertion(raw);
    let seed: Uint8Array | null = null;
    try {
      const handle = response.response.userHandle;
      // Only a passkey made for this (an owner handle) has a list; anything else isn't your passkey.
      if (!handle || !ownerPublicKey(handle)) throw new PasskeyError('invalid');
      let fetched: { record: unknown; places: readonly PersonalPasskeyPlace[] } | null = null;
      let empty = 0;
      for (const b of group) {
        try {
          const got = await b.port.record(
            { nonce: b.begin.nonce, items, response },
            { deadlineMs, endpoint: b.proof },
          );
          if (got.record) {
            fetched = got;
            break;
          }
          if (++empty >= RECORD_EMPTY_ANSWERS) break;
        } catch (error) {
          if (passkeyErrorOf(error) === 'invalid') break;
        }
      }
      const found =
        newestList(initialKnown, fetched, handle, response.id) ??
        newestList(lastList, fetched, handle, response.id);
      if (!found) throw new PersonalPasskeyListMissing();
      const adding = [...found.extra, ...items.map((i) => i.appliance)].filter(
        (peer, i, all) => !found.record.appliances.includes(peer) && all.indexOf(peer) === i,
      );
      let record = found.record;
      if (adding.length > 0) {
        if (!prf) {
          input.onPrompt?.('unlock');
          prf = await extraPrf(input.platform, record.credentialId, record.userHandle, linkRpId);
        }
        if (!prf) throw new PasskeyError('unsupported');
        seed = openPasskeyOwner(record, prf);
        if (!seed) throw new PasskeyError('invalid');
        if (record.appliances.length + adding.length > 128) throw new PasskeyError('limit');
        const { signature: _, ...document } = record;
        record = signOwnerPasskey(
          { ...document, revision: record.revision + 1, appliances: [...record.appliances, ...adding] },
          seed,
        );
      }
      const places = mergePlaces(
        record,
        found.places,
        group.flatMap((b) => (b.begin.host ? [{ appliance: b.target.appliance, host: b.begin.host }] : [])),
      );
      await eachLimited(group, PERSONAL_PASSKEY_PARALLEL, async ({ target, index, begin, port, proof }) => {
        const name = target.name ?? null;
        try {
          const kept = await port.link(
            {
              nonce: begin.nonce,
              items,
              response,
              record,
              name: passkeyName(input.name),
              places,
            },
            { endpoint: proof },
          );
          const backups =
            !isHomeTarget(target) && target.armBackups && prf && kept.passkey
              ? await armHere(target.session, kept.passkey.id, prf, target.appliance)
              : 'skipped';
          outcomes[index] = {
            appliance: target.appliance,
            name,
            kind: 'linked',
            passkey: kept.passkey,
            ...(kept.way && { way: kept.way }),
            backups,
            ...kindOf(target),
          };
        } catch (error) {
          fail(target, index, error);
        }
      });
      lastCredentialId = response.id;
      lastList = { record, places };
      if (linkRpId === HOSTED_APP_RP_ID || (input.rpId && linkRpId === input.rpId)) {
        preferredCredentialId = response.id;
        preferredList = lastList;
      }
      anyGroupDone = true;
    } catch (err) {
      if (err instanceof PasskeyCancelled) throw err;
      lastGroupError = err;
      for (const b of group) if (!outcomes[b.index]) fail(b.target, b.index, new PasskeyError('failed'));
    } finally {
      seed?.fill(0);
      prf?.fill(0);
    }
  }
  if (!anyGroupDone && lastGroupError) throw lastGroupError;
  const chosenList = preferredList ?? lastList;
  if (!chosenList) throw new PersonalPasskeyListMissing();
  return { credentialId: preferredCredentialId ?? lastCredentialId, list: chosenList, outcomes };
}

/**
 * Sets your passkey up on one Whombat the way setup does (OPK-04): an existing passkey first (`linkPersonalPasskey`);
 * only when the person picked none, and `make` allows it, a new one (`makePersonalPasskey`). Answers which it was.
 */
export async function setUpPersonalPasskeyHere(input: {
  session: ApplianceSession;
  platform: Pick<PasskeyPlatform, 'create' | 'get' | 'prf' | 'forget'>;
  appliance: string;
  endpoint: string;
  name: string;
  armBackups?: boolean;
  rpId?: string;
  list?: PersonalPasskeyList | null;
  /** `link`: ask for an existing one only; `make`: make one now (the person said they have none). */
  way: 'link' | 'make';
  onPrompt?: (step: PersonalPasskeyStep) => void;
}): Promise<{ way: 'linked' | 'made'; passkey: PasskeySummary; list: PersonalPasskeyList }> {
  if (input.way === 'make') {
    const made = await makePersonalPasskey(input);
    return { way: 'made', passkey: made.passkey, list: made.list };
  }
  const linked = await linkPersonalPasskey({
    targets: [
      {
        appliance: input.appliance,
        session: input.session,
        ...(input.armBackups !== undefined && { armBackups: input.armBackups }),
      },
    ],
    platform: input.platform,
    endpoint: input.endpoint,
    name: input.name,
    ...(input.rpId && { rpId: input.rpId }),
    ...(input.list !== undefined && { list: input.list }),
    ...(input.onPrompt && { onPrompt: input.onPrompt }),
  });
  const here = linked.outcomes[0];
  if (here?.kind !== 'linked' || !here.passkey)
    throw here?.kind === 'offline'
      ? new PasskeyError('unreachable')
      : new PasskeyError(here?.kind === 'linked' ? 'failed' : (here?.reason ?? 'failed'));
  return { way: 'linked', passkey: here.passkey, list: linked.list };
}

/**
 * Sets your passkey up on one Home box, the way a Whombat's setup does: the person's own
 * passkey first, linked with one touch that names the app's Home key; only when the person picked none, and `make`
 * allows it, a new one. Answers which it was and the list to keep.
 */
export async function setUpPersonalPasskeyOnHome(input: {
  home: PersonalPasskeyHomeTarget['home'];
  platform: Pick<PasskeyPlatform, 'create' | 'get' | 'prf' | 'forget'>;
  /** The Home box's PeerId as this device pinned it. */
  appliance: string;
  name: string;
  rpId?: string;
  list?: PersonalPasskeyList | null;
  way: 'link' | 'make';
  onPrompt?: (step: PersonalPasskeyStep) => void;
}): Promise<{ way: 'linked' | 'made'; list: PersonalPasskeyList }> {
  if (input.way === 'make') {
    const made = await makePersonalPasskeyOnHome(input);
    return { way: 'made', list: made.list };
  }
  const linked = await linkPersonalPasskey({
    targets: [{ kind: 'homebox', appliance: input.appliance, home: input.home }],
    platform: input.platform,
    endpoint: null,
    name: input.name,
    ...(input.rpId && { rpId: input.rpId }),
    ...(input.list !== undefined && { list: input.list }),
    ...(input.onPrompt && { onPrompt: input.onPrompt }),
  });
  const here = linked.outcomes[0];
  if (here?.kind !== 'linked')
    throw here?.kind === 'offline'
      ? new PasskeyError('unreachable')
      : new PasskeyError(here?.reason ?? 'failed');
  return { way: 'linked', list: linked.list };
}

/* Signing in on a Whombat's page (OPK-08) --------------------------------------------------------------------- */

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
 * Lets this device in on a Whombat's own page (OPK-08): `boxPasskey.enroll.begin`, then your passkey when the box names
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

/* Signing in on a phone through control (OPK-09) ------------------------------------------------------------- */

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
): Promise<PreparedPersonalSignIn> {
  if (!control.personalPasskeyOptions) throw new PasskeyError('unsupported');
  const r = await control.personalPasskeyOptions(endpoint, rpId);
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
      /** True when a web browser reached a box below minor 89 that needs a per-box `boxPasskey.enroll` touch. */
      needsBoxTouch?: boolean;
      /** True when control returned no own address for this Whombat (for example Whombat Link is off). */
      noHost?: boolean;
      homeBox?: true;
    };

export interface PersonalSignIn {
  credentialId: string;
  /** The checked list and its places: keep it (`PersonalPasskeyListStore`). */
  list: PersonalPasskeyList;
  /** One per Whombat of the list, in its order. */
  outcomes: PersonalSignInOutcome[];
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
  onStep?(step: 'signing_in' | 'opening', appliance?: string): void;
}

/**
 * Verifies an owner-signed list against the touch's user handle and fans out across every box named in the list (at
 * most four at a time): `enroll.passkey` at a Whombat, the Home session's hello at a Home box. Shared by
 * `signInWithPersonalPasskey` and unified `passkeySignIn`.
 *
 * Which boxes are Home boxes: control's `homeBoxes` when it sends them, else the device's own
 * Home list; any other box is asked as a Whombat, and only when that fails and its address is known, as a Home box.
 */
export async function enrollPersonalPasskeyList(input: {
  list: PersonalPasskeyList;
  nonce: string;
  response: ReturnType<typeof canonicalAssertion>;
  prf: Uint8Array | null;
  endpoint: { label: string; platform: EndpointPlatform };
  openEnroll: PersonalSignInDeps['openEnroll'];
  home?: PersonalHomeSignIn;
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
  const outcomes = await eachLimited(
    record.appliances,
    PERSONAL_PASSKEY_PARALLEL,
    async (appliance): Promise<PersonalSignInOutcome> => {
      const host = hostOf(appliance);
      input.onStep?.('opening', appliance);
      if (saidHome.has(appliance) || knownHome.has(appliance)) return atHome(appliance, host);
      const whombat = await atWhombat(appliance, host);
      // Not a Whombat there, perhaps: a Home box at that address, which a control that doesn't say so can't tell.
      if (whombat.kind === 'open' || !input.home || host === null) return whombat;
      const home = await atHome(appliance, host);
      return home.kind === 'open' ? home : whombat;
    },
  );
  const homeBoxes = record.appliances.filter((peer) => saidHome.has(peer) || openedHome.has(peer));
  return {
    credentialId: response.id,
    list: { record, places, ...(homeBoxes.length > 0 && { homeBoxes }) },
    outcomes,
  };
}

/**
 * Signs in with your passkey (OPK-09): one touch answers control's challenge for this device's key, control
 * checks it against the list's public key and answers the list, signing nobody in to an account. The device checks the
 * list with the touch's user handle, pins each Whombat from it, and lets the same answer in at every one
 * (`enroll.passkey`, at most four at a time; one that doesn't answer is reported, never waited on).
 * Throws (`PasskeyCancelled`, `PasskeyError`, `ControlError`) only before anything was let in.
 */
export async function signInWithPersonalPasskey(
  deps: PersonalSignInDeps,
  request: {
    prepared?: PreparedPersonalSignIn | null;
    rpId?: (typeof PERSONAL_PASSKEY_RP_IDS)[number];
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
        : await preparePersonalSignIn(deps.control, deps.endpoint.peerId, request.rpId);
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
    let verified: { list: PersonalPasskeyList };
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

/** What a sign-in or a link did, in a sentence or two: how many Whombats it opens, and which weren't reached. */
export function personalPasskeyOutcomeWords(
  outcomes: readonly ({ kind: string; appliance: string } & { name?: string | null })[],
  locale?: string | null,
  nameOf: (appliance: string) => string | null = () => null,
): string {
  const w = personalPasskeyWords(locale);
  const missed = outcomes
    .filter((o) => o.kind !== 'open' && o.kind !== 'linked')
    .map((o) => o.name ?? nameOf(o.appliance))
    .filter((n): n is string => !!n);
  return [personalPasskeyOpenedWords(outcomes, locale), missed.length ? w.done.pending(missed) : '']
    .filter(Boolean)
    .join(' ');
}

/** How many boxes a sign-in or a link opened, Whombats and homes each by their own word (“1 Whombat and 2 homes”). */
export function personalPasskeyOpenedWords(
  outcomes: readonly { kind: string; homeBox?: true }[],
  locale?: string | null,
): string {
  const done = clientTree(locale, PERSONAL_PASSKEY_WORDS).done;
  const ok = outcomes.filter((o) => o.kind === 'open' || o.kind === 'linked');
  const homes = ok.filter((o) => o.homeBox).length;
  const whombats = ok.length - homes;
  if (homes === 0) return done.opened(whombats, { count: whombats });
  if (whombats === 0) return done.openedHomes(homes, { count: homes });
  return interpolate(done.openedBoth, {
    whombats: done.whombats(whombats, { count: whombats }),
    homes: done.homes(homes, { count: homes }),
  });
}

/* The list this device keeps ---------------------------------------------------------------------------------- */

export interface PersonalPasskeyListStore {
  /** The list this device kept, when it still reads as one signed by its own owner handle. */
  get(): PersonalPasskeyList | null;
  /**
   * Keeps a list: another credential's replaces it, the same credential's only at the same or a newer revision. With a
   * link's outcomes, a Whombat the list names but whose link didn't go through stays to be linked (`unlinked`), and one
   * that took it no longer does.
   */
  put(list: PersonalPasskeyList, outcomes?: readonly Pick<PersonalLinkOutcome, 'appliance' | 'kind'>[]): void;
  /** Whombats the kept list names whose link didn't go through yet: still to be linked. */
  unlinked(): string[];
  clear(): void;
}

const LIST_KEY = 'whombat:personal-passkey-list';
const UNLINKED_KEY = 'whombat:personal-passkey-unlinked';

/**
 * The list on this device (local storage on a Whombat's page, the phone's file): a convenience, so linking another
 * Whombat needs no round to control. Storage that fails keeps nothing: control's copy is used then.
 */
export function createPersonalPasskeyListStore(
  storage: SyncStorage | (() => SyncStorage | null | undefined),
): PersonalPasskeyListStore {
  const reach = () => (typeof storage === 'function' ? storage() : storage);
  const get = (): PersonalPasskeyList | null => {
    try {
      const raw = reach()?.getItem(LIST_KEY);
      const parsed = raw ? PersonalPasskeyList.safeParse(JSON.parse(raw)) : null;
      if (!parsed?.success) return null;
      // This device wrote it; its signature still has to be its owner handle's.
      return verifyOwnerPasskey(parsed.data.record, parsed.data.record.userHandle) ? parsed.data : null;
    } catch {
      return null;
    }
  };
  const unlinked = (): string[] => {
    try {
      const v = JSON.parse(reach()?.getItem(UNLINKED_KEY) ?? '[]') as unknown;
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
    } catch {
      return [];
    }
  };
  return {
    get,
    unlinked,
    put(list, outcomes) {
      try {
        const kept = get();
        const same = kept?.record.credentialId === list.record.credentialId;
        if (same && kept.record.revision > list.record.revision) return;
        reach()?.setItem(LIST_KEY, JSON.stringify(PersonalPasskeyList.parse(list)));
        // The signed list names every Whombat a link touched; the ones that didn't take it are linked again later.
        const took = new Set(outcomes?.filter((o) => o.kind === 'linked').map((o) => o.appliance));
        const missed = (outcomes ?? []).filter((o) => o.kind !== 'linked').map((o) => o.appliance);
        const next = [...new Set([...(same ? unlinked() : []), ...missed])].filter(
          (peer) => !took.has(peer) && list.record.appliances.includes(peer),
        );
        if (next.length > 0) reach()?.setItem(UNLINKED_KEY, JSON.stringify(next));
        else reach()?.removeItem(UNLINKED_KEY);
      } catch {
        // Nothing kept: the next link asks control.
      }
    },
    clear() {
      try {
        reach()?.removeItem(LIST_KEY);
        reach()?.removeItem(UNLINKED_KEY);
      } catch {
        // Nothing to clear.
      }
    },
  };
}

/** Whether `p` is your passkey (its RP ID is `app.whombat.com` or `whombat.app`), not a single-box passkey. */
export function isPersonalPasskey(p: Pick<PasskeySummary, 'rpId'>): boolean {
  return isPersonalPasskeyRpId(p.rpId);
}

/**
 * Enrolled Whombats on this device that are missing from the kept personal-passkey list (or failed to link before),
 * excluding `here` (the currently open Whombat's PeerId). Drives “Use your passkey on all your Whombats” on web & phone.
 */
export function missingPersonalPasskey<T extends Pick<KnownAppliance, 'device' | 'peerId' | 'enrolled'>>(
  known: readonly T[],
  list: PersonalPasskeyList | null,
  here: string,
  unlinked: readonly string[] = [],
): T[] {
  if (!list) return [];
  const has = new Set(list.record.appliances.filter((peer) => !unlinked.includes(peer)));
  const seen = new Set<string>();
  return known.filter((k) => {
    if (!k.enrolled || k.peerId === here || has.has(k.peerId) || seen.has(k.peerId)) return false;
    seen.add(k.peerId);
    return true;
  });
}
