/**
 * Your passkey (docs/decisions/one-passkey.md; contracts 4.20 `session/personal-passkey.ts`): one passkey of a person's
 * own whose RP ID is the own-address zone, `whombat.app`, so the same credential opens every Whombat they own or joined
 * as a member. This box checks it itself: a row of `appliance_passkeys` with `rp_id = 'whombat.app'` and the owner
 * handle (`wo1:`) as both `owner_handle` and `user_handle`, for the account that made or linked it here.
 *
 * - `personalPasskey.begin {}` (the person or a member, enrolled): this session's nonce, the RP ID, this box's PeerId
 *   and current own address, the names for a new credential. `own_address_unavailable` without an own address.
 * - `personalPasskey.register` (the begin's nonce): a credential made here, with the owner-signed list naming it.
 * - `personalPasskey.record` (the begin's nonce, not used up): the list control keeps for the passkey just touched,
 *   so the device can open the owner key and add this Whombat to it.
 * - `personalPasskey.link` (the begin's nonce): an existing credential linked to the caller here; one touch can link
 *   several Whombats, each finding its own (PeerId, nonce) pair in the challenge.
 * - Signing in (`boxPasskey.enroll` on a box's page, `enroll.passkey` in the apps) and the step-up on the box's page
 *   take a row of this RP through `verifyAssertion`.
 *
 * Origins: only this box's own addresses (the current one and the one it is leaving) and the apps'. A touch made on
 * another Whombat's page, or on a page Cybex serves, never opens this one.
 *
 * The list goes to control through the manager (`passkey.record.put`) after it is kept here, never in the person's way:
 * while Link is off, control is away or the manager is older, it stays on the box and is sent again later (doubling
 * waits up to half an hour, at every start and whenever Link starts).
 */
import { randomBytes } from 'node:crypto';
import {
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import { isMemberAccountEmail } from '@whombat/core/domain';
import {
  HOSTED_APP_ORIGIN,
  HOSTED_APP_RP_ID,
  isPersonalPasskeyRpId,
  type OwnerPasskeyRecord,
  PASSKEY_ANDROID_ORIGINS,
  PASSKEY_REGISTER_BEGIN_TTL_S,
  PASSKEYS_PER_ACCOUNT_MAX,
  type PasskeySummary,
  PERSONAL_PASSKEY_IOS_ORIGIN,
  PERSONAL_PASSKEY_PLACES_MAX,
  PERSONAL_PASSKEY_RP_ID,
  PERSONAL_PASSKEY_RP_IDS,
  PERSONAL_PASSKEY_TIMEOUT_MS,
  type PersonalPasskeyBeginOutput,
  type PersonalPasskeyLinkInput,
  type PersonalPasskeyLinkItem,
  PersonalPasskeyList,
  type PersonalPasskeyPlace,
  type PersonalPasskeyRecordInput,
  type PersonalPasskeyRecordOutput,
  type PersonalPasskeyRegisterInput,
  personalPasskeyLinkChallengeBase64url,
  personalPasskeyNonce,
  personalPasskeyOrigins,
  personalPasskeyRegisterChallengeBase64url,
  personalPasskeyRpIdFor,
  verifyOwnerPasskey,
  type WebAuthnAuthenticationResponse,
} from '@whombat/protocol/session';
import { and, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { outsideCommandScope } from '../commit/scope';
import type { Tx } from '../db/client';
import { appliancePasskeys, applianceState } from '../db/schema/index';
import { dbWrite } from '../db/writes';
import { ApiError } from '../lib/errors';
import type { Services } from '../services';
import { appendApplianceEvent } from './audit';
import { relockSoon } from './backup-key';
import type { SessionScope } from './claim';
import type { SessionTransport } from './direct/transport';
import { type PasskeyRow, passkeyInvalid } from './passkeys';
import { linkRuns } from './policy';
import { ManagerCallError, type ManagerPort, managerUnreachable } from './ports';
import { type AccountRow, requireEnrolled, type SessionPrincipal } from './trust';
import type { TrustService } from './trust-service';

const STATE_ID = 1;
const BEGIN_TTL_MS = PASSKEY_REGISTER_BEGIN_TTL_S * 1000;
/** A list control didn't take is sent again after this, doubling up to `SEND_RETRY_MAX_MS`. */
const SEND_RETRY_MS = 60_000;
const SEND_RETRY_MAX_MS = 30 * 60_000;
/** The largest list sent (the device op's own bound, `PASSKEY_PAYLOAD_MAX_BYTES`). */
const PAYLOAD_MAX_BYTES = 40_960;
/**
 * How often one account may have this box ask control for a list (`record`): a person links a few times a day, and
 * control's budget for the box (60 an hour) stays for everyone else, members and the person alike.
 */
const RECORD_ASKS_PER_ACCOUNT = { max: 10, windowMs: 60 * 60_000 };

/** The live `personalPasskey.begin` of one session: its nonce and issued RP ID, for this account and device. */
export interface PersonalPasskeyBegin {
  nonce: string;
  rpId: string;
  accountId: string;
  endpointId: string;
  expiresAt: Date;
  /** Control was asked for the list with this begin's touch: once per begin (and a few times an hour per account). */
  recorded?: boolean;
}

/** A check of your passkey that failed: answered as `passkey_invalid` by the caller (the reason stays in the log). */
export class PersonalPasskeyRefused extends Error {}

/** Whether a row is a personal passkey (under `app.whombat.com` or `whombat.app`, not a single box's own host). */
export function isPersonalPasskey(row: Pick<PasskeyRow, 'rpId'>): boolean {
  return isPersonalPasskeyRpId(row.rpId);
}

const passkeyLimit = () =>
  new ApiError(
    'conflict',
    `You already have ${PASSKEYS_PER_ACCOUNT_MAX} passkeys on this Whombat. Remove one first.`,
    { details: { code: 'passkey_limit' } },
  );
const passkeyNotAllowed = () =>
  new ApiError(
    'not_allowed',
    'This Whombat accepts only passkeys that stay on one device, and this one can sync to other devices.',
    { details: { code: 'passkey_not_allowed' } },
  );
const ownAddressUnavailable = () =>
  new ApiError('unavailable', 'This Whombat has no address of its own yet.', {
    details: { code: 'own_address_unavailable' },
  });
const recordUnavailable = () =>
  new ApiError('unavailable', 'Your passkey’s Whombats can’t be read from Whombat Link right now.', {
    details: { code: 'unavailable' },
  });

/** Control refused the call (the manager's 502 `control_refused`, control's code first in the message). */
const refusedByControl = (err: ManagerCallError) => err.code === 'control_refused';
/**
 * The codes a manager's refusal starts with (`<code> <details.code>: …`). They come inside the manager's JSON answer,
 * which the call's error quotes after the path and status.
 */
const codesOf = (err: ManagerCallError) =>
  (/"message":"([^"]*)/.exec(err.message)?.[1] ?? err.message).split(':', 1)[0] ?? '';
/** Control refused this list itself (`stale`, `invalid`) or it is too large: it isn't sent again while the box runs. */
const listRefused = (err: ManagerCallError) =>
  err.status === 413 || (refusedByControl(err) && /\b(stale|invalid)\b/.test(codesOf(err)));
/** Control keeps another list of the passkey, of the same or a newer revision (it still counts the box as a sender). */
const listStale = (err: ManagerCallError) => refusedByControl(err) && /\bstale\b/.test(codesOf(err));
/** Control's budget for the box ran out: not a refusal of the list, so it goes again later. */
const busyAtControl = (err: ManagerCallError) =>
  refusedByControl(err) && /\brate_limited\b/.test(codesOf(err));

const toPayload = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
const fromPayload = (payload: string): unknown =>
  JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
const sameKey = (encoded: string, key: Uint8Array) =>
  Buffer.from(encoded, 'base64url').equals(Buffer.from(key));
/** Which list went out, and for whom: the list's signature (it covers the owner handle) and the row's account. */
const sentAs = (accountId: string, list: PersonalPasskeyList) => `${accountId} ${list.record.signature}`;

const HOSTED_PASSKEY_USER_SUFFIX = ' · Whombats';

/**
 * The name a new credential gets in the password manager: the person's email where this box knows a real one, else
 * their name (a member's address is made up and never shown). Under `app.whombat.com`, add a short suffix so personal
 * Whombat passkeys stay unmistakable beside Control's account passkeys on the same RP ID.
 */
export function personalPasskeyUserName(
  account: Pick<AccountRow, 'email' | 'name'>,
  rpId?: string | null,
): string {
  const email = account.email.trim();
  const base =
    email.includes('@') && email.length <= 254 && !isMemberAccountEmail(email)
      ? email
      : account.name.replace(/\s+/g, ' ').trim().slice(0, 254) || 'Whombat';
  if (rpId !== HOSTED_APP_RP_ID) return base;
  return `${base.slice(0, 254 - HOSTED_PASSKEY_USER_SUFFIX.length)}${HOSTED_PASSKEY_USER_SUFFIX}`;
}

export class PersonalPasskeyService {
  private sending: Promise<void> | null = null;
  private sendAgain = false;
  private retry: NodeJS.Timeout | null = null;
  private retryMs = SEND_RETRY_MS;
  /** When each account last had control asked for a list, within the last hour (`RECORD_ASKS_PER_ACCOUNT`). */
  private readonly asks = new Map<string, number[]>();
  /**
   * Each passkey's list control refused, by credential (`sentAs`): that exact list from that account isn't sent again
   * until the box starts again (it would be refused again); a newer one the device signs, or the same credential saved
   * for another account meanwhile, goes as any.
   */
  private readonly refused = new Map<string, string>();

  constructor(
    private readonly services: Services,
    private readonly trust: TrustService,
    private readonly manager: ManagerPort,
  ) {}

  private get db() {
    return this.services.db;
  }

  private now(): Date {
    return this.services.clock();
  }

  /** The own addresses this box answers at now: the current one first, then the one it is leaving. */
  private hosts(): string[] {
    return this.trust.ownAddress?.hosts() ?? [];
  }

  /** The hosted app origins this box accepts (`https://app.whombat.com` plus configured `WHOMBAT_APP_URL` in dev). */
  hostedOrigins(): string[] {
    const configured = this.services.config.WHOMBAT_APP_URL
      ? new URL(this.services.config.WHOMBAT_APP_URL).origin
      : null;
    return configured && configured !== HOSTED_APP_ORIGIN
      ? [HOSTED_APP_ORIGIN, configured]
      : [HOSTED_APP_ORIGIN];
  }

  /** Whether `origin` is the hosted unified app origin (`https://app.whombat.com` or configured dev `WHOMBAT_APP_URL`). */
  isHostedOrigin(origin: string | null | undefined): boolean {
    return typeof origin === 'string' && this.hostedOrigins().includes(origin);
  }

  /** The origins a touch of your passkey may carry here; none while the box has no own address. */
  origins(): string[] {
    const hosts = this.hosts();
    return hosts.length ? personalPasskeyOrigins(hosts, this.hostedOrigins()) : [];
  }

  /**
   * The origins allowed for a specific personal passkey RP ID (`app.whombat.com` or `whombat.app`):
   * `app.whombat.com` accepts only the hosted app origin (`https://app.whombat.com` or dev `WHOMBAT_APP_URL`) and
   * Android app origins (never `https://whombat.app`); `whombat.app` accepts this box's own pages and native apps.
   * When `appsOnly` is true, browser origins are excluded unless `allowHostedAppOrigin` permits the hosted app origin.
   */
  originsFor(rpId: string, appsOnly = false, options: { allowHostedAppOrigin?: boolean } = {}): string[] {
    if (rpId === HOSTED_APP_RP_ID) {
      if (appsOnly) {
        return options.allowHostedAppOrigin
          ? [...this.hostedOrigins(), ...PASSKEY_ANDROID_ORIGINS]
          : [...PASSKEY_ANDROID_ORIGINS];
      }
      return [...this.hostedOrigins(), ...PASSKEY_ANDROID_ORIGINS];
    }
    const hosts = this.hosts();
    if (!hosts.length) return [];
    if (rpId === PERSONAL_PASSKEY_RP_ID) {
      return appsOnly
        ? [PERSONAL_PASSKEY_IOS_ORIGIN, ...PASSKEY_ANDROID_ORIGINS]
        : [...hosts.map((h) => `https://${h}`), PERSONAL_PASSKEY_IOS_ORIGIN, ...PASSKEY_ANDROID_ORIGINS];
    }
    return [];
  }

  /** Your passkey's RP ID where the box has an own address, else null (it can't be used here). */
  rpIdHere(): string | null {
    return personalPasskeyRpIdFor(this.trust.ownAddress?.host());
  }

  /**
   * The personal passkey RP ID suited for a session's page: `app.whombat.com` when the session came from the hosted
   * app origin (`https://app.whombat.com` or configured dev `WHOMBAT_APP_URL`) or when a relay/native client asks for
   * it explicitly (`requestedRpId`); otherwise `whombat.app`. Origin verification at register/link/assertion still
   * strictly binds each RP ID to its own allowed origins.
   */
  rpIdFor(transport?: SessionTransport, requestedRpId?: string | null): string | null {
    if (!this.rpIdHere()) return null;
    if (transport?.via === 'direct') {
      const origin = transport.page?.origin ?? null;
      if (this.isHostedOrigin(origin)) {
        return HOSTED_APP_RP_ID;
      }
      if (origin !== null) return PERSONAL_PASSKEY_RP_ID;
      // Native direct client (`page === null`): honour a valid requested RP ID, else default to `whombat.app`.
      return requestedRpId && isPersonalPasskeyRpId(requestedRpId) ? requestedRpId : PERSONAL_PASSKEY_RP_ID;
    }
    // Relay session (hosted web app or native app): honour a valid requested RP ID so `app.whombat.com` over the
    // relay creates/links `app.whombat.com` credentials instead of falling back to `whombat.app`.
    if (requestedRpId && isPersonalPasskeyRpId(requestedRpId)) return requestedRpId;
    return PERSONAL_PASSKEY_RP_ID;
  }

  private async liveIds(accountId: string, tx: Tx | Services['db'] = this.db): Promise<string[]> {
    const rows = await tx
      .select({ id: appliancePasskeys.id })
      .from(appliancePasskeys)
      .where(and(eq(appliancePasskeys.accountId, accountId), isNull(appliancePasskeys.removedAt)))
      .orderBy(desc(appliancePasskeys.createdAt));
    return rows.map((r) => r.id);
  }

  private async deviceBoundOnly(tx: Tx | Services['db'] = this.db): Promise<boolean> {
    const [row] = await tx
      .select({ on: applianceState.passkeysDeviceBoundOnly })
      .from(applianceState)
      .where(eq(applianceState.id, STATE_ID));
    return row?.on ?? false;
  }

  /** The account's live personal passkeys (optionally filtered to one RP ID for browser step-up). */
  async liveRows(
    accountId: string,
    rpId?: string | null,
  ): Promise<{ id: string; transports: string[]; rpId: string }[]> {
    if (!this.rpIdHere()) return [];
    const rpCondition =
      rpId && isPersonalPasskeyRpId(rpId)
        ? eq(appliancePasskeys.rpId, rpId)
        : inArray(appliancePasskeys.rpId, [...PERSONAL_PASSKEY_RP_IDS]);
    const rows = await this.db
      .select({
        id: appliancePasskeys.id,
        transports: appliancePasskeys.transports,
        rpId: appliancePasskeys.rpId,
      })
      .from(appliancePasskeys)
      .where(
        and(eq(appliancePasskeys.accountId, accountId), isNull(appliancePasskeys.removedAt), rpCondition),
      )
      .orderBy(desc(appliancePasskeys.createdAt))
      .limit(PASSKEYS_PER_ACCOUNT_MAX);
    return rows.filter((r): r is { id: string; transports: string[]; rpId: string } => r.rpId !== null);
  }

  /* Signing in and confirming ------------------------------------------------------------------------------------ */

  /**
   * Every check of a touch of your passkey but the counter's race and the policy, which the caller applies in its own
   * transaction: an own address here, the owner handle as the user handle, the account still the person's or a live
   * member's, then the signature with this RP ID's hash, user verification, `webauthn.get`, `challenge` and an origin
   * of this box or the apps. Throws `PersonalPasskeyRefused`.
   */
  async verifyAssertion(
    row: PasskeyRow,
    response: WebAuthnAuthenticationResponse,
    challenge: () => string,
    /** Only the apps' origins (a phone's join, which never comes from a page). */
    options: { appsOnly?: boolean; allowHostedAppOrigin?: boolean } = {},
  ): Promise<{ row: PasskeyRow; newCounter: number; synced: boolean }> {
    if (!isPersonalPasskey(row) || row.removedAt || !row.rpId)
      throw new PersonalPasskeyRefused('not your passkey here');
    const origins = this.originsFor(row.rpId, options.appsOnly === true, {
      allowHostedAppOrigin: options.allowHostedAppOrigin === true,
    });
    if (!origins.length) throw new PersonalPasskeyRefused('no own address');
    if (response.id !== response.rawId || response.id !== row.id)
      throw new PersonalPasskeyRefused('id and rawId differ');
    const handle = response.response.userHandle;
    if (!handle || !row.userHandle || handle !== row.userHandle || row.ownerHandle !== row.userHandle)
      throw new PersonalPasskeyRefused('another user handle');
    if (!(await this.trust.passkeys.accountActive(this.db, row.accountId)))
      throw new PersonalPasskeyRefused('account gone, disabled or removed');
    let info: Awaited<ReturnType<typeof verifyAuthenticationResponse>>['authenticationInfo'];
    try {
      const result = await verifyAuthenticationResponse({
        response: response as AuthenticationResponseJSON,
        expectedChallenge: challenge(),
        expectedOrigin: origins,
        expectedRPID: row.rpId,
        expectedType: 'webauthn.get',
        credential: {
          id: row.id,
          publicKey: new Uint8Array(row.publicKey),
          counter: row.counter,
          transports: row.transports,
        },
        requireUserVerification: true,
      });
      if (!result.verified) throw new Error('not verified');
      info = result.authenticationInfo;
    } catch (err) {
      throw new PersonalPasskeyRefused(`assertion: ${String(err)}`);
    }
    return {
      row,
      newCounter: info.newCounter,
      synced: row.backupEligible || info.credentialDeviceType === 'multiDevice' || info.credentialBackedUp,
    };
  }

  /* begin --------------------------------------------------------------------------------------------------------- */

  /** `personalPasskey.begin`: a new nonce for this session (it replaces the last), and what the ceremony needs. */
  async begin(
    viewer: SessionPrincipal,
    session: SessionScope | null,
    requestedRpId?: string | null,
  ): Promise<PersonalPasskeyBeginOutput> {
    const { account, endpoint } = requireEnrolled(viewer);
    if (!session) throw new ApiError('bad_request', 'Set up your passkey over a session.');
    const host = this.trust.ownAddress?.host();
    const rpId = this.rpIdFor(session.transport, requestedRpId);
    if (!host || !rpId) throw ownAddressUnavailable();
    // Its time lets control take a link touch for the list only while it is fresh.
    const nonce = personalPasskeyNonce(this.now().getTime(), randomBytes(24));
    session.personalPasskeyBegin = {
      nonce,
      rpId,
      accountId: account.id,
      endpointId: endpoint.id,
      expiresAt: new Date(this.now().getTime() + BEGIN_TTL_MS),
    };
    return {
      nonce,
      rpId,
      appliance: this.trust.appliancePeerId,
      host,
      user: { name: personalPasskeyUserName(account, rpId) },
      excludeCredentialIds: (await this.liveIds(account.id)).slice(0, PASSKEYS_PER_ACCOUNT_MAX),
      timeoutMs: PERSONAL_PASSKEY_TIMEOUT_MS,
    };
  }

  /** The session's begin when it is this one, for this account and device, and still live; else null. */
  private beginOf(
    session: SessionScope | null,
    nonce: string,
    accountId: string,
    endpointId: string,
    take: boolean,
  ): PersonalPasskeyBegin | null {
    const begin = session?.personalPasskeyBegin ?? null;
    if (take && session) session.personalPasskeyBegin = null;
    if (
      !begin ||
      begin.nonce !== nonce ||
      begin.expiresAt <= this.now() ||
      begin.accountId !== accountId ||
      begin.endpointId !== endpointId
    )
      return null;
    return begin;
  }

  /** Whether the touch's items name this box with this session's nonce. */
  private itemsNameThisBox(items: readonly PersonalPasskeyLinkItem[], nonce: string): boolean {
    return items.some((i) => i.appliance === this.trust.appliancePeerId && i.nonce === nonce);
  }

  /**
   * The places that go with a list: the device's hints for the Whombats the list names, with this box's own address in
   * place of any hint the device gave for it.
   */
  private placesFor(record: OwnerPasskeyRecord, given: readonly PersonalPasskeyPlace[] | undefined) {
    const named = new Set(record.appliances);
    const host = this.trust.ownAddress?.host();
    const places = new Map<string, PersonalPasskeyPlace>();
    for (const p of given ?? []) if (named.has(p.appliance)) places.set(p.appliance, p);
    if (host) places.set(this.trust.appliancePeerId, { appliance: this.trust.appliancePeerId, host });
    return [...places.values()].slice(0, PERSONAL_PASSKEY_PLACES_MAX);
  }

  /* register ------------------------------------------------------------------------------------------------------ */

  /**
   * `personalPasskey.register`: uses up the begin whatever happens, checks the registration (this RP ID, an origin of
   * this box or the apps, `webauthn.create`, user verification, the challenge of the begin's nonce, this box and this
   * device) and the list (signed by its own user handle, naming this credential, its attested key and this box), then
   * keeps the credential for the caller and sends the list on. `passkey_invalid`, `passkey_not_allowed`,
   * `passkey_limit`; the same credential again is `conflict`.
   */
  async register(
    viewer: SessionPrincipal,
    session: SessionScope | null,
    input: z.output<typeof PersonalPasskeyRegisterInput>,
  ): Promise<PasskeySummary> {
    const { account, endpoint } = requireEnrolled(viewer);
    const begin = this.beginOf(session, input.nonce, account.id, endpoint.id, true);
    const expectedOrigins = begin ? this.originsFor(begin.rpId) : [];
    if (!begin || !expectedOrigins.length) {
      this.services.log.info(
        { reason: begin ? 'no own address' : 'no begin of this session' },
        'your passkey: a new one was refused',
      );
      throw passkeyInvalid();
    }
    let info: Awaited<ReturnType<typeof verifyRegistrationResponse>>['registrationInfo'];
    let verifiedRpId: string;
    try {
      const verified = await verifyRegistrationResponse({
        response: input.response as RegistrationResponseJSON,
        expectedChallenge: personalPasskeyRegisterChallengeBase64url({
          nonce: begin.nonce,
          appliance: this.trust.appliancePeerId,
          endpoint: viewer.peerId,
        }),
        expectedOrigin: expectedOrigins,
        expectedRPID: begin.rpId,
        expectedType: 'webauthn.create',
        requireUserVerification: true,
      });
      if (!verified.verified || verified.registrationInfo.credential.id !== input.response.id)
        throw new Error('not verified');
      info = verified.registrationInfo;
      if (!info.rpID || info.rpID !== begin.rpId) throw new Error('missing or mismatched rpId');
      verifiedRpId = info.rpID;
      if (!isPersonalPasskeyRpId(verifiedRpId) || !this.originsFor(verifiedRpId).includes(info.origin))
        throw new Error('origin does not match rpId');
    } catch (err) {
      this.services.log.info({ err: String(err) }, 'your passkey: a registration did not verify');
      throw passkeyInvalid();
    }
    // The list the device signed for it: the owner handle in it is self-certifying (it is the owner's public key).
    const record = verifyOwnerPasskey(input.record, input.record.userHandle);
    const listProblem = !record
      ? 'not signed by its owner handle'
      : record.credentialId !== info.credential.id
        ? 'names another credential'
        : !sameKey(record.publicKey, info.credential.publicKey)
          ? 'names another public key'
          : !record.appliances.includes(this.trust.appliancePeerId)
            ? 'doesn’t name this Whombat'
            : null;
    if (!record || listProblem) {
      this.services.log.info({ reason: listProblem }, 'your passkey: a new one’s list was refused');
      throw passkeyInvalid();
    }
    const backupEligible = info.credentialDeviceType === 'multiDevice';
    const list = { record, places: this.placesFor(record, input.places) };
    const now = this.now();
    const row = await this.services.pipeline.transactAccount(async (tx) => {
      await this.trust.passkeys.lockForNew(tx, account.id);
      if (backupEligible && (await this.deviceBoundOnly(tx))) {
        this.services.log.info(
          { reason: 'synced, device-bound only' },
          'your passkey: a new one was refused',
        );
        throw passkeyNotAllowed();
      }
      if ((await this.liveIds(account.id, tx)).length >= PASSKEYS_PER_ACCOUNT_MAX) {
        this.services.log.info({ reason: 'limit' }, 'your passkey: a new one was refused');
        throw passkeyLimit();
      }
      const [inserted] = await tx
        .insert(appliancePasskeys)
        .values({
          id: info.credential.id,
          accountId: account.id,
          name: input.name,
          ownerHandle: record.userHandle,
          publicKey: Buffer.from(info.credential.publicKey),
          counter: info.credential.counter,
          transports: input.response.response.transports ?? info.credential.transports ?? [],
          backupEligible,
          backedUp: info.credentialBackedUp,
          createdByEndpointId: endpoint.id,
          createdAt: now,
          rpId: verifiedRpId,
          userHandle: record.userHandle,
          ownerRecord: list,
          ownerRecordAcked: null,
        })
        .onConflictDoNothing()
        .returning();
      if (!inserted)
        throw new ApiError('conflict', 'This passkey is already registered on this Whombat.', {
          details: { code: 'passkey_exists' },
        });
      await appendApplianceEvent(tx, this.services.custody, {
        type: 'passkey.registered',
        actorAccountId: account.id,
        endpointId: endpoint.id,
        payload: {
          credentialId: inserted.id,
          accountId: account.id,
          byAccountId: account.id,
          synced: backupEligible,
        },
        at: now,
      });
      return inserted;
    });
    this.afterKept();
    return this.trust.passkeys.summary(row, account.name || account.email, viewer);
  }

  /* record -------------------------------------------------------------------------------------------------------- */

  /**
   * `personalPasskey.record`: the list control keeps for the passkey just touched. The box checks that the touch is for
   * this session's begin (its challenge over `items` with this box's pair and this device, `webauthn.get`, an origin
   * of this box or the apps) and leaves the signature to control, which holds the key. `{record: null}` when control
   * has none, or none that verifies with the touch's user handle; `unavailable` while Link doesn't run, control is away
   * or the manager is older.
   */
  async record(
    viewer: SessionPrincipal,
    session: SessionScope | null,
    input: z.output<typeof PersonalPasskeyRecordInput>,
  ): Promise<PersonalPasskeyRecordOutput> {
    const { account, endpoint } = requireEnrolled(viewer);
    const begin = this.beginOf(session, input.nonce, account.id, endpoint.id, false);
    if (
      !begin ||
      begin.recorded ||
      !this.itemsNameThisBox(input.items, begin.nonce) ||
      !this.touchIsFor(viewer, input)
    )
      throw passkeyInvalid();
    const get = this.manager.passkeyRecordGet?.bind(this.manager);
    if (!get || !linkRuns(this.services) || !this.mayAsk(account.id)) throw recordUnavailable();
    begin.recorded = true;
    let answer: { list: string | null };
    try {
      // The items and this device's PeerId let control check the touch was made for exactly this link.
      answer = await get({
        touch: toPayload({
          credentialId: input.response.id,
          response: input.response,
          items: input.items,
          endpoint: viewer.peerId,
        }),
      });
    } catch (err) {
      if (!(err instanceof ManagerCallError)) throw err;
      // Control answers a touch it doesn't accept with no list; a refusal is about this Whombat (its Link ended, say),
      // so the device asks another one.
      if (refusedByControl(err) || err.status === 413) {
        this.services.log.info(
          { status: err.status, code: err.code },
          'your passkey: control refused the ask',
        );
        throw recordUnavailable();
      }
      if (err.status === 404 || err.status === 501 || managerUnreachable(err)) throw recordUnavailable();
      this.services.log.warn({ status: err.status, code: err.code }, 'your passkey: the list wasn’t read');
      throw recordUnavailable();
    }
    if (!answer.list) return { record: null, places: [] };
    let parsed: PersonalPasskeyList | null = null;
    try {
      const list = PersonalPasskeyList.safeParse(fromPayload(answer.list));
      parsed = list.success ? list.data : null;
    } catch {
      parsed = null;
    }
    const handle = input.response.response.userHandle;
    const record = parsed && handle ? verifyOwnerPasskey(parsed.record, handle) : null;
    if (!parsed || !record || record.credentialId !== input.response.id) {
      this.services.log.warn('your passkey: control’s list didn’t verify with the touch');
      return { record: null, places: [] };
    }
    return { record, places: parsed.places };
  }

  /** Counts one ask of control for `accountId`; false once it had its share this hour (the touch isn't checked here). */
  private mayAsk(accountId: string): boolean {
    const now = this.now().getTime();
    const recent = (this.asks.get(accountId) ?? []).filter((t) => t > now - RECORD_ASKS_PER_ACCOUNT.windowMs);
    if (recent.length >= RECORD_ASKS_PER_ACCOUNT.max) {
      this.asks.set(accountId, recent);
      return false;
    }
    recent.push(now);
    this.asks.set(accountId, recent);
    return true;
  }

  /** The touch's own words: a `webauthn.get` for this session's link challenge, from a page of this box or the apps. */
  private touchIsFor(
    viewer: SessionPrincipal,
    input: { items: readonly PersonalPasskeyLinkItem[]; response: WebAuthnAuthenticationResponse },
  ): boolean {
    try {
      if (input.response.id !== input.response.rawId) return false;
      const client = fromPayload(input.response.response.clientDataJSON) as Record<string, unknown>;
      return (
        client.type === 'webauthn.get' &&
        client.challenge ===
          personalPasskeyLinkChallengeBase64url({ items: input.items, endpoint: viewer.peerId }) &&
        typeof client.origin === 'string' &&
        this.origins().includes(client.origin)
      );
    } catch {
      return false;
    }
  }

  /* link ---------------------------------------------------------------------------------------------------------- */

  /**
   * `personalPasskey.link`: uses up the begin whatever happens, checks the touch (this box's pair in its challenge,
   * this RP ID, an origin of this box or the apps, user verification), that its user handle is the list's, that the
   * list is signed by it, names this box and this credential, and that its public key signed the touch. Keeps the
   * credential for the caller (one another account here has live is `passkey_invalid`; the caller's own again answers
   * the one kept, a removed one comes back) and sends the list on.
   */
  async link(
    viewer: SessionPrincipal,
    session: SessionScope | null,
    input: z.output<typeof PersonalPasskeyLinkInput>,
  ): Promise<PasskeySummary> {
    const { account, endpoint } = requireEnrolled(viewer);
    const begin = this.beginOf(session, input.nonce, account.id, endpoint.id, true);
    const origins = this.origins();
    const { response } = input;
    const handle = response.response.userHandle;
    const record = handle ? verifyOwnerPasskey(input.record, handle) : null;
    if (
      !begin ||
      !origins.length ||
      !this.itemsNameThisBox(input.items, begin.nonce) ||
      !record ||
      response.id !== response.rawId ||
      record.credentialId !== response.id ||
      !record.appliances.includes(this.trust.appliancePeerId)
    ) {
      this.services.log.info('your passkey: a link was refused before its touch was checked');
      throw passkeyInvalid();
    }
    // Only the caller's own live row lends its counter. A removed one is taken over below, so whoever kept it (a member
    // who forged the id with a counter near its end, say) can't make the real holder's touch look like a replay.
    const [known] = await this.db
      .select({ counter: appliancePasskeys.counter })
      .from(appliancePasskeys)
      .where(
        and(
          eq(appliancePasskeys.id, record.credentialId),
          eq(appliancePasskeys.accountId, account.id),
          isNull(appliancePasskeys.removedAt),
        ),
      );
    let info: Awaited<ReturnType<typeof verifyAuthenticationResponse>>['authenticationInfo'];
    let verifiedRpId: string;
    try {
      const verified = await verifyAuthenticationResponse({
        response: response as AuthenticationResponseJSON,
        expectedChallenge: personalPasskeyLinkChallengeBase64url({
          items: input.items,
          endpoint: viewer.peerId,
        }),
        expectedOrigin: origins,
        expectedRPID: [...PERSONAL_PASSKEY_RP_IDS],
        expectedType: 'webauthn.get',
        requireUserVerification: true,
        credential: {
          id: record.credentialId,
          publicKey: new Uint8Array(Buffer.from(record.publicKey, 'base64url')),
          counter: known?.counter ?? 0,
        },
      });
      if (!verified.verified) throw new Error('not verified');
      info = verified.authenticationInfo;
      verifiedRpId = info.rpID;
      if (!isPersonalPasskeyRpId(verifiedRpId) || !this.originsFor(verifiedRpId).includes(info.origin))
        throw new Error('origin does not match rpId');
    } catch (err) {
      this.services.log.info({ err: String(err) }, 'your passkey: a link’s touch did not verify');
      throw passkeyInvalid();
    }
    const synced = info.credentialDeviceType === 'multiDevice' || info.credentialBackedUp;
    const list = { record, places: this.placesFor(record, input.places) };
    const now = this.now();
    const row = await this.services.pipeline.transactAccount(async (tx) => {
      await this.trust.passkeys.lockForNew(tx, account.id);
      if (synced && (await this.deviceBoundOnly(tx))) throw passkeyNotAllowed();
      const [existing] = await tx
        .select()
        .from(appliancePasskeys)
        .where(eq(appliancePasskeys.id, record.credentialId))
        .for('update');
      if (
        existing &&
        !existing.removedAt &&
        (!isPersonalPasskey(existing) ||
          existing.rpId !== verifiedRpId ||
          existing.ownerHandle !== record.userHandle ||
          !sameKey(record.publicKey, existing.publicKey) ||
          existing.accountId !== account.id)
      ) {
        this.services.log.info('your passkey: a link named a credential kept here for someone else');
        throw passkeyInvalid();
      }
      if (existing && existing.accountId === account.id && !existing.removedAt) {
        const newer = (existing.ownerRecord?.record.revision ?? 0) < record.revision;
        const [kept] = await tx
          .update(appliancePasskeys)
          .set({
            counter: Math.max(existing.counter, info.newCounter),
            ...(newer ? { ownerRecord: list } : {}),
          })
          .where(eq(appliancePasskeys.id, existing.id))
          .returning();
        return kept ?? existing;
      }
      // Not here yet, or removed (whoever had it, whatever key it named: a removed passkey opens nothing, and this
      // touch proved the key in the list, so one forged under someone else's id holds it no longer): the caller's now.
      if ((await this.liveIds(account.id, tx)).length >= PASSKEYS_PER_ACCOUNT_MAX) throw passkeyLimit();
      const values = {
        id: record.credentialId,
        accountId: account.id,
        name: input.name,
        ownerHandle: record.userHandle,
        publicKey: Buffer.from(record.publicKey, 'base64url'),
        counter: info.newCounter,
        transports: [] as string[],
        backupEligible: synced,
        backedUp: info.credentialBackedUp,
        createdByEndpointId: endpoint.id,
        createdAt: now,
        lastUsedAt: null,
        lastEndpointId: null,
        removedAt: null,
        removedByAccountId: null,
        rpId: verifiedRpId,
        userHandle: record.userHandle,
        ownerRecord: list,
        ownerRecordAcked: null,
      };
      // Only a removed row is taken over. Another account's link of the same passkey can land between the check above
      // and this insert (the lock is per account): its live row stays theirs and this link is refused.
      const [saved] = await tx
        .insert(appliancePasskeys)
        .values(values)
        .onConflictDoUpdate({
          target: appliancePasskeys.id,
          set: values,
          setWhere: isNotNull(appliancePasskeys.removedAt),
        })
        .returning();
      if (!saved) {
        this.services.log.info('your passkey: a link raced another account’s link of the same passkey');
        throw passkeyInvalid();
      }
      await appendApplianceEvent(tx, this.services.custody, {
        type: 'passkey.registered',
        actorAccountId: account.id,
        endpointId: endpoint.id,
        payload: { credentialId: saved.id, accountId: account.id, byAccountId: account.id, synced },
        at: now,
      });
      return saved;
    });
    this.afterKept();
    return this.trust.passkeys.summary(row, account.name || account.email, viewer);
  }

  /** A passkey was kept: its list goes to control, and the backup credentials control may keep are declared again. */
  private afterKept(): void {
    this.sendSoon();
    this.trust.boxPasskeys.declareSoon();
  }

  /* The lists, to control ----------------------------------------------------------------------------------------- */

  /** Sends what control hasn't taken now (and again later while it can't), outside the request that asked. */
  sendSoon(): void {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    if (this.sending) {
      this.sendAgain = true;
      return;
    }
    this.sending = outsideCommandScope(() =>
      this.send()
        .then((outcome) => {
          if (outcome === 'done') {
            this.retryMs = SEND_RETRY_MS;
            return;
          }
          this.retry = setTimeout(() => this.sendSoon(), this.retryMs);
          this.retry.unref?.();
          this.retryMs = Math.min(this.retryMs * 2, SEND_RETRY_MAX_MS);
        })
        .catch((err) => this.services.log.warn({ err: String(err) }, 'your passkey: lists not sent'))
        .finally(() => {
          this.sending = null;
          if (this.sendAgain) {
            this.sendAgain = false;
            this.sendSoon();
          }
        }),
    );
  }

  /** Stops trying again (the runtime's close). */
  stop(): void {
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
  }

  /** Waits for a running send, and one asked for while it ran (tests). */
  async settled(): Promise<void> {
    while (this.sending) await this.sending;
  }

  /**
   * Gives control every live list it hasn't taken yet, oldest first. `later` while control is away or the manager
   * doesn't carry lists (an older one, or Link stopping meanwhile); `done` once each went or was refused, and while Link
   * doesn't run (the lists stay here and go when Link starts or the box starts again). Only a list control took counts as
   * taken, and only on the row that sent it: a passkey removed and saved again while control answered goes again. One it
   * refuses (not valid, too large, or older than its own) isn't sent again until the box starts again, and
   * the next one the device makes goes as any. Not newer than its own (`stale`): control keeps another list, which may not
   * name this Whombat (two devices linking at once), so this one stays to be sent; control counts the box among the
   * list's senders all the same, which is what the backup kits wait for (`0` until a revision of its own is taken).
   */
  async send(): Promise<'done' | 'later'> {
    const put = this.manager.passkeyRecordPut?.bind(this.manager);
    if (!put || !linkRuns(this.services)) return 'done';
    const rows = await this.db
      .select({
        id: appliancePasskeys.id,
        accountId: appliancePasskeys.accountId,
        rpId: appliancePasskeys.rpId,
        ownerHandle: appliancePasskeys.ownerHandle,
        list: appliancePasskeys.ownerRecord,
        acked: appliancePasskeys.ownerRecordAcked,
      })
      .from(appliancePasskeys)
      .where(
        and(
          inArray(appliancePasskeys.rpId, [...PERSONAL_PASSKEY_RP_IDS]),
          isNull(appliancePasskeys.removedAt),
          isNotNull(appliancePasskeys.ownerRecord),
        ),
      )
      .orderBy(appliancePasskeys.createdAt)
      .limit(1_000);
    const pending = rows.filter(
      (r) =>
        r.list &&
        (r.acked ?? 0) < r.list.record.revision &&
        this.refused.get(r.id) !== sentAs(r.accountId, r.list),
    );
    if (!pending.length) return 'done';
    const person = await this.trust.personAccountId(this.db);
    // A list control now counts this box as a sender of: the backup kits that waited for it may go at once.
    let kitsMayGo = false;
    for (const row of pending) {
      const list = row.list as PersonalPasskeyList;
      const payload = toPayload({ ...list, ...(row.rpId ? { rpId: row.rpId } : {}) });
      let answer: 'taken' | 'stale' | 'refused' = 'taken';
      if (Buffer.byteLength(payload) > Math.ceil((PAYLOAD_MAX_BYTES * 4) / 3)) {
        this.services.log.warn({ credential: row.id.slice(0, 8) }, 'your passkey: a list too large to send');
        answer = 'refused';
      } else {
        try {
          await put({ list: payload, byPerson: row.accountId === person });
        } catch (err) {
          if (!(err instanceof ManagerCallError)) throw err;
          // Anything but a refusal of the list itself (control busy, Link changing, the manager away) goes again later.
          if (!listRefused(err)) {
            if (!busyAtControl(err) && !(err.status === 404 || err.status === 501 || managerUnreachable(err)))
              this.services.log.warn(
                { status: err.status, code: err.code, said: err.message.slice(0, 120) },
                'your passkey: a list wasn’t taken; it goes again later',
              );
            if (kitsMayGo) relockSoon(this.services);
            return 'later';
          }
          answer = listStale(err) ? 'stale' : 'refused';
          if (answer === 'stale')
            this.services.log.info(
              { credential: row.id.slice(0, 8), revision: list.record.revision },
              'your passkey: control keeps another list of it; this one goes in with the next link here',
            );
          else
            this.services.log.warn(
              { status: err.status, code: err.code, said: err.message.slice(0, 120) },
              'your passkey: control refused a list; it isn’t sent again',
            );
        }
      }
      if (answer !== 'taken') this.refused.set(row.id, sentAs(row.accountId, list));
      // Refused: control doesn't count this box as a sender, so nothing to note. Stale with a revision noted already:
      // nothing new.
      if (answer === 'refused' || (answer === 'stale' && row.acked !== null)) continue;
      const acked =
        answer === 'taken'
          ? sql`greatest(coalesce(${appliancePasskeys.ownerRecordAcked}, 0), ${list.record.revision})`
          : sql`coalesce(${appliancePasskeys.ownerRecordAcked}, 0)`;
      // Only onto the row that sent this list. While control answered, the passkey may have been removed and saved
      // again under the same id (for another account, or with another owner or list): that row's own list hasn't
      // reached control, so it is left to be sent with the next pass, and its backup kit keeps waiting for it.
      const noted = await dbWrite(this.db, (w) =>
        w
          .update(appliancePasskeys)
          .set({ ownerRecordAcked: acked })
          .where(
            and(
              eq(appliancePasskeys.id, row.id),
              isNull(appliancePasskeys.removedAt),
              eq(appliancePasskeys.accountId, row.accountId),
              row.ownerHandle === null
                ? isNull(appliancePasskeys.ownerHandle)
                : eq(appliancePasskeys.ownerHandle, row.ownerHandle),
              sql`${appliancePasskeys.ownerRecord}->'record'->>'signature' = ${list.record.signature}`,
            ),
          )
          .returning({ id: appliancePasskeys.id }),
      );
      if (noted.length && row.acked === null) kitsMayGo = true;
    }
    if (kitsMayGo) relockSoon(this.services);
    return 'done';
  }
}

/** The session ops (`personalPasskey.*`). */
type Context = { trust: TrustService; session: SessionScope | null; principal: SessionPrincipal };
export const PERSONAL_PASSKEY_SESSION_HANDLERS = {
  'personalPasskey.begin': (c: Context, input?: { rpId?: string }) =>
    c.trust.personalPasskeys.begin(c.principal, c.session, input?.rpId),
  'personalPasskey.register': (c: Context, input: z.output<typeof PersonalPasskeyRegisterInput>) =>
    c.trust.personalPasskeys.register(c.principal, c.session, input),
  'personalPasskey.record': (c: Context, input: z.output<typeof PersonalPasskeyRecordInput>) =>
    c.trust.personalPasskeys.record(c.principal, c.session, input),
  'personalPasskey.link': (c: Context, input: z.output<typeof PersonalPasskeyLinkInput>) =>
    c.trust.personalPasskeys.link(c.principal, c.session, input),
} as const;
