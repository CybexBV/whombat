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
  allPersonalPasskeyOrigins,
  isHostedAppOrigin,
  isPersonalPasskeyLinkTouch,
  isPersonalPasskeyRecord,
  PasskeyCheckError,
  personalPasskeyHostedOrigins,
  personalPasskeyOriginsFor,
  personalPasskeyRpIdForSession,
  type VerifiedPasskeyAssertion,
  type VerifiedPasskeyRegistration,
  verifyPersonalPasskeyAssertion,
  verifyPersonalPasskeyLink,
  verifyPersonalPasskeyRegistration,
} from '@whombat/box-link/passkeys';
import { isMemberAccountEmail } from '@whombat/core/domain';
import {
  HOSTED_APP_RP_ID,
  isPersonalPasskeyRpId,
  type OwnerPasskeyRecord,
  PASSKEY_REGISTER_BEGIN_TTL_S,
  PASSKEYS_PER_ACCOUNT_MAX,
  type PasskeySummary,
  PERSONAL_PASSKEY_PLACES_MAX,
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
  type PersonalPasskeyRetireLegacyInput,
  type PersonalPasskeyRetireLegacyOutput,
  personalPasskeyNonce,
  personalPasskeyRpIdFor,
  verifyOwnerPasskey,
  type WebAuthnAuthenticationResponse,
} from '@whombat/protocol/session';
import { and, desc, eq, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { outsideCommandScope } from '../commit/scope';
import type { Tx } from '../db/client';
import { appliancePasskeys, applianceState } from '../db/schema/index';
import { dbWrite } from '../db/writes';
import { ApiError } from '../lib/errors';
import type { Services } from '../services';
import { appendApplianceEvent } from './audit';
import { clearSkippedBackupEnvelopes, relockSoon } from './backup-key';
import { loadBackupKeyState, loadBackupKeys, removeBackupKeysOf } from './backup-key-store';
import { boxBackupStatus } from './box-backup';
import type { SessionScope } from './claim';
import type { SessionTransport } from './direct/transport';
import {
  classifyPasskeyErrorReason,
  logPasskeyRefusal,
  markPasskeyRefusalLogged,
  type PasskeyCeremonyOp,
  type PasskeyCeremonyResponse,
  type PasskeyRefusalReason,
} from './passkey-refusal-log';
import { type PasskeyRow, passkeyInvalid } from './passkeys';
import { linkRuns } from './policy';
import { ManagerCallError, type ManagerPort, managerUnreachable } from './ports';
import { SECURITY_NOTICES } from './security-push';
import { type AccountRow, isMemberSession, requireEnrolled, type SessionPrincipal } from './trust';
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
export class PersonalPasskeyRefused extends Error {
  readonly reason: PasskeyRefusalReason;

  constructor(message: string, reason: PasskeyRefusalReason = 'verification_failed') {
    super(message);
    this.reason = reason;
  }
}

/** Whether a row is a personal passkey (under `app.whombat.com` or `whombat.app`, not a single box's own host). */
export function isPersonalPasskey(row: Pick<PasskeyRow, 'rpId'>): boolean {
  return isPersonalPasskeyRecord(row);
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
    return personalPasskeyHostedOrigins(this.services.config.WHOMBAT_APP_URL);
  }

  /** Whether `origin` is the hosted unified app origin (`https://app.whombat.com` or configured dev `WHOMBAT_APP_URL`). */
  isHostedOrigin(origin: string | null | undefined): boolean {
    return isHostedAppOrigin(origin, this.hostedOrigins());
  }

  /** The origins a touch of your passkey may carry here; none while the box has no own address. */
  origins(): string[] {
    return allPersonalPasskeyOrigins(this.hosts(), this.hostedOrigins());
  }

  /**
   * The origins allowed for a specific personal passkey RP ID (`app.whombat.com` or `whombat.app`):
   * `app.whombat.com` accepts only the hosted app origin (`https://app.whombat.com` or dev `WHOMBAT_APP_URL`) and
   * Android app origins (never `https://whombat.app`); `whombat.app` accepts this box's own pages and native apps.
   * When `appsOnly` is true, browser origins are excluded unless `allowHostedAppOrigin` permits the hosted app origin.
   */
  originsFor(rpId: string, appsOnly = false, options: { allowHostedAppOrigin?: boolean } = {}): string[] {
    return personalPasskeyOriginsFor({
      rpId,
      hosts: this.hosts(),
      hostedOrigins: this.hostedOrigins(),
      appsOnly,
      allowHostedAppOrigin: options.allowHostedAppOrigin === true,
    });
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
    return personalPasskeyRpIdForSession({
      ownHost: this.trust.ownAddress?.host(),
      ...(transport ? { transport } : {}),
      hostedOrigins: this.hostedOrigins(),
      requestedRpId,
    });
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

  private logRefusal(input: {
    op: PasskeyCeremonyOp;
    reason: PasskeyRefusalReason;
    transport?: SessionTransport | undefined;
    response?: PasskeyCeremonyResponse;
    row?: { rpId: string | null; ownerHandle?: string | null } | null | undefined;
    expectedRpId?: string | null | undefined;
    platform?: SessionPrincipal['endpoint'] extends infer E
      ? E extends { platform: infer P }
        ? P | null | undefined
        : never
      : never;
  }): void {
    logPasskeyRefusal(this.services.log, {
      ...input,
      ownHosts: this.hosts(),
      hostedOrigins: this.hostedOrigins(),
      relyingPartyRpId: this.trust.relyingParty()?.rpId,
    });
  }

  private refuse<T extends object>(err: T, input: Parameters<PersonalPasskeyService['logRefusal']>[0]): T {
    this.logRefusal(input);
    return markPasskeyRefusalLogged(err);
  }

  /** Signing in and confirming ------------------------------------------------------------------------------------ */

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
      throw new PersonalPasskeyRefused(
        'not your passkey here',
        row.removedAt ? 'removed_credential' : 'rp_id_mismatch',
      );
    if (!(await this.trust.passkeys.accountActive(this.db, row.accountId)))
      throw new PersonalPasskeyRefused('account gone, disabled or removed', 'account_inactive');
    let info: VerifiedPasskeyAssertion;
    try {
      info = await verifyPersonalPasskeyAssertion({
        response,
        credential: {
          id: row.id,
          publicKey: new Uint8Array(row.publicKey),
          counter: row.counter,
          transports: row.transports,
          backupEligible: row.backupEligible,
          rpId: row.rpId,
          userHandle: row.userHandle,
          ownerHandle: row.ownerHandle,
        },
        challenge,
        hosts: this.hosts(),
        hostedOrigins: this.hostedOrigins(),
        appsOnly: options.appsOnly === true,
        allowHostedAppOrigin: options.allowHostedAppOrigin === true,
      });
    } catch (err) {
      if (err instanceof PasskeyCheckError) throw new PersonalPasskeyRefused(err.message, err.reason);
      throw err;
    }
    return {
      row,
      newCounter: info.newCounter,
      synced: info.synced,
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
    if (!session)
      throw this.refuse(new ApiError('bad_request', 'Set up your passkey over a session.'), {
        op: 'personalPasskey.begin',
        reason: 'no_session',
        expectedRpId: requestedRpId,
        platform: endpoint.platform,
      });
    const host = this.trust.ownAddress?.host();
    const rpId = this.rpIdFor(session.transport, requestedRpId);
    if (!host || !rpId)
      throw this.refuse(ownAddressUnavailable(), {
        op: 'personalPasskey.begin',
        reason: 'own_address_unavailable',
        transport: session.transport,
        expectedRpId: requestedRpId,
        platform: endpoint.platform,
      });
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
    const yes = this.trust.passkeyChanges.take(session, { do: 'add' });
    const expectedOrigins = begin ? this.originsFor(begin.rpId) : [];
    if (!begin || !expectedOrigins.length) {
      throw this.refuse(passkeyInvalid(), {
        op: 'personalPasskey.register',
        reason: begin ? 'own_address_unavailable' : 'begin_invalid',
        transport: session?.transport,
        response: input.response,
        expectedRpId: begin?.rpId,
        platform: endpoint.platform,
      });
    }
    let info: VerifiedPasskeyRegistration;
    let verifiedRpId: string;
    let record: OwnerPasskeyRecord;
    try {
      const verified = await verifyPersonalPasskeyRegistration({
        response: input.response,
        record: input.record,
        nonce: begin.nonce,
        rpId: begin.rpId,
        appliancePeerId: this.trust.appliancePeerId,
        endpointPeerId: viewer.peerId,
        hosts: this.hosts(),
        hostedOrigins: this.hostedOrigins(),
      });
      info = verified.registration;
      verifiedRpId = info.rpId;
      record = verified.record;
    } catch (err) {
      throw this.refuse(passkeyInvalid(), {
        op: 'personalPasskey.register',
        reason: classifyPasskeyErrorReason(err),
        transport: session?.transport,
        response: input.response,
        expectedRpId: begin.rpId,
        platform: endpoint.platform,
      });
    }
    const backupEligible = info.backupEligible;
    const list = { record, places: this.placesFor(record, input.places) };
    const now = this.now();
    const row = await this.services.pipeline.transactAccount(async (tx) => {
      await this.trust.passkeys.lockForNew(tx, account.id, () =>
        this.refuse(passkeyInvalid(), {
          op: 'personalPasskey.register',
          reason: 'account_inactive',
          transport: session?.transport,
          response: input.response,
          expectedRpId: verifiedRpId,
          platform: endpoint.platform,
        }),
      );
      await this.trust.passkeyChanges.allowNew(tx, yes, {
        accountId: account.id,
        endpointId: endpoint.id,
        at: now,
      });
      if (backupEligible && (await this.deviceBoundOnly(tx))) {
        throw this.refuse(passkeyNotAllowed(), {
          op: 'personalPasskey.register',
          reason: 'policy_device_bound_only',
          transport: session?.transport,
          response: input.response,
          expectedRpId: verifiedRpId,
          platform: endpoint.platform,
        });
      }
      if ((await this.liveIds(account.id, tx)).length >= PASSKEYS_PER_ACCOUNT_MAX) {
        throw this.refuse(passkeyLimit(), {
          op: 'personalPasskey.register',
          reason: 'passkey_limit',
          transport: session?.transport,
          response: input.response,
          expectedRpId: verifiedRpId,
          platform: endpoint.platform,
        });
      }
      const [inserted] = await tx
        .insert(appliancePasskeys)
        .values({
          id: info.credentialId,
          accountId: account.id,
          name: input.name,
          ownerHandle: record.userHandle,
          publicKey: Buffer.from(info.publicKey),
          counter: info.counter,
          transports: info.transports,
          backupEligible,
          backedUp: info.backedUp,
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
        throw this.refuse(
          new ApiError('conflict', 'This passkey is already registered on this Whombat.', {
            details: { code: 'passkey_exists' },
          }),
          {
            op: 'personalPasskey.register',
            reason: 'passkey_exists',
            transport: session?.transport,
            response: input.response,
            expectedRpId: verifiedRpId,
            platform: endpoint.platform,
          },
        );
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
    void this.trust.push
      ?.security([account.id], `passkey-registered:${row.id}`, SECURITY_NOTICES.passkeyRegistered)
      .catch((err) =>
        this.services.log.warn(
          { err: String(err) },
          'personal passkey: the new-passkey notice was not pushed',
        ),
      );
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
    const invalidReason: PasskeyRefusalReason | null = !begin
      ? 'begin_invalid'
      : begin.recorded
        ? 'record_already_asked'
        : !this.itemsNameThisBox(input.items, begin.nonce)
          ? 'items_mismatch'
          : !this.touchIsFor(viewer, input)
            ? 'touch_invalid'
            : null;
    if (invalidReason || !begin)
      throw this.refuse(passkeyInvalid(), {
        op: 'personalPasskey.record',
        reason: invalidReason ?? 'begin_invalid',
        transport: session?.transport,
        response: input.response,
        expectedRpId: begin?.rpId,
        platform: endpoint.platform,
      });
    const get = this.manager.passkeyRecordGet?.bind(this.manager);
    if (!get || !linkRuns(this.services))
      throw this.refuse(recordUnavailable(), {
        op: 'personalPasskey.record',
        reason: 'record_unavailable',
        transport: session?.transport,
        response: input.response,
        expectedRpId: begin.rpId,
        platform: endpoint.platform,
      });
    if (!this.mayAsk(account.id))
      throw this.refuse(recordUnavailable(), {
        op: 'personalPasskey.record',
        reason: 'rate_limited',
        transport: session?.transport,
        response: input.response,
        expectedRpId: begin.rpId,
        platform: endpoint.platform,
      });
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
        throw this.refuse(recordUnavailable(), {
          op: 'personalPasskey.record',
          reason: 'control_refused',
          transport: session?.transport,
          response: input.response,
          expectedRpId: begin.rpId,
          platform: endpoint.platform,
        });
      }
      throw this.refuse(recordUnavailable(), {
        op: 'personalPasskey.record',
        reason: 'record_unavailable',
        transport: session?.transport,
        response: input.response,
        expectedRpId: begin.rpId,
        platform: endpoint.platform,
      });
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
      this.logRefusal({
        op: 'personalPasskey.record',
        reason: 'record_invalid',
        transport: session?.transport,
        response: input.response,
        expectedRpId: begin.rpId,
        platform: endpoint.platform,
      });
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
    return isPersonalPasskeyLinkTouch({
      items: input.items,
      endpointPeerId: viewer.peerId,
      response: input.response,
      hosts: this.hosts(),
      hostedOrigins: this.hostedOrigins(),
    });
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
    const yes = this.trust.passkeyChanges.take(session, { do: 'add' });
    if (!begin) {
      throw this.refuse(passkeyInvalid(), {
        op: 'personalPasskey.link',
        reason: 'begin_invalid',
        transport: session?.transport,
        response: input.response,
        platform: endpoint.platform,
      });
    }
    // Only the caller's own live row lends its counter. A removed one is taken over below, so whoever kept it (a member
    // who forged the id with a counter near its end, say) can't make the real holder's touch look like a replay.
    const [known] = await this.db
      .select({ counter: appliancePasskeys.counter })
      .from(appliancePasskeys)
      .where(
        and(
          eq(appliancePasskeys.id, input.response.id),
          eq(appliancePasskeys.accountId, account.id),
          isNull(appliancePasskeys.removedAt),
        ),
      );
    let info: VerifiedPasskeyAssertion;
    let verifiedRpId: string;
    let record: OwnerPasskeyRecord;
    try {
      const verified = await verifyPersonalPasskeyLink({
        response: input.response,
        record: input.record,
        items: input.items,
        nonce: begin.nonce,
        appliancePeerId: this.trust.appliancePeerId,
        endpointPeerId: viewer.peerId,
        knownCounter: known?.counter ?? 0,
        hosts: this.hosts(),
        hostedOrigins: this.hostedOrigins(),
      });
      info = verified.assertion;
      verifiedRpId = info.rpId;
      record = verified.record;
    } catch (err) {
      throw this.refuse(passkeyInvalid(), {
        op: 'personalPasskey.link',
        reason: classifyPasskeyErrorReason(err),
        transport: session?.transport,
        response: input.response,
        expectedRpId: begin.rpId,
        platform: endpoint.platform,
      });
    }
    const synced = info.backupEligible || info.backedUp;
    const list = { record, places: this.placesFor(record, input.places) };
    const now = this.now();
    const row = await this.services.pipeline.transactAccount(async (tx) => {
      await this.trust.passkeys.lockForNew(tx, account.id, () =>
        this.refuse(passkeyInvalid(), {
          op: 'personalPasskey.link',
          reason: 'account_inactive',
          transport: session?.transport,
          response: input.response,
          expectedRpId: verifiedRpId,
          platform: endpoint.platform,
        }),
      );
      if (synced && (await this.deviceBoundOnly(tx)))
        throw this.refuse(passkeyNotAllowed(), {
          op: 'personalPasskey.link',
          reason: 'policy_device_bound_only',
          transport: session?.transport,
          response: input.response,
          expectedRpId: verifiedRpId,
          platform: endpoint.platform,
        });
      const [existing] = await tx
        .select()
        .from(appliancePasskeys)
        .where(eq(appliancePasskeys.id, record.credentialId))
        .for('update');
      // Adopt an existing caller-owned shared `app.whombat.com` credential (`rp_id = null`, same owner handle & key)
      // in place so migrating owners keep their existing passkey without creating a duplicate item.
      const adoptingHostedShared =
        existing !== undefined && existing.rpId === null && verifiedRpId === HOSTED_APP_RP_ID;
      if (
        existing &&
        !existing.removedAt &&
        ((!isPersonalPasskey(existing) && !adoptingHostedShared) ||
          (!adoptingHostedShared && existing.rpId !== verifiedRpId) ||
          existing.ownerHandle !== record.userHandle ||
          !sameKey(record.publicKey, existing.publicKey) ||
          existing.accountId !== account.id)
      ) {
        throw this.refuse(passkeyInvalid(), {
          op: 'personalPasskey.link',
          reason: 'credential_conflict',
          transport: session?.transport,
          response: input.response,
          row: existing,
          expectedRpId: verifiedRpId,
          platform: endpoint.platform,
        });
      }
      if (existing && existing.accountId === account.id && !existing.removedAt) {
        const newer = (existing.ownerRecord?.record.revision ?? 0) < record.revision;
        const [kept] = await tx
          .update(appliancePasskeys)
          .set({
            counter: Math.max(existing.counter, info.newCounter),
            ...(adoptingHostedShared
              ? {
                  rpId: verifiedRpId,
                  userHandle: record.userHandle,
                  ownerRecord: list,
                  ownerRecordAcked: null,
                }
              : newer
                ? { ownerRecord: list }
                : {}),
          })
          .where(eq(appliancePasskeys.id, existing.id))
          .returning();
        return kept ?? existing;
      }
      // Not here yet, or removed (whoever had it, whatever key it named: a removed passkey opens nothing, and this
      // touch proved the key in the list, so one forged under someone else's id holds it no longer): the caller's now,
      // once a passkey they already have here said so (PK-15).
      await this.trust.passkeyChanges.allowNew(tx, yes, {
        accountId: account.id,
        endpointId: endpoint.id,
        at: now,
      });
      if ((await this.liveIds(account.id, tx)).length >= PASSKEYS_PER_ACCOUNT_MAX)
        throw this.refuse(passkeyLimit(), {
          op: 'personalPasskey.link',
          reason: 'passkey_limit',
          transport: session?.transport,
          response: input.response,
          expectedRpId: verifiedRpId,
          platform: endpoint.platform,
        });
      const values = {
        id: record.credentialId,
        accountId: account.id,
        name: input.name,
        ownerHandle: record.userHandle,
        publicKey: Buffer.from(record.publicKey, 'base64url'),
        counter: info.newCounter,
        transports: [] as string[],
        backupEligible: synced,
        backedUp: info.backedUp,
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
        throw this.refuse(passkeyInvalid(), {
          op: 'personalPasskey.link',
          reason: 'credential_conflict',
          transport: session?.transport,
          response: input.response,
          expectedRpId: verifiedRpId,
          platform: endpoint.platform,
        });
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
    void this.trust.push
      ?.security([account.id], `passkey-registered:${row.id}`, SECURITY_NOTICES.passkeyRegistered)
      .catch((err) =>
        this.services.log.warn(
          { err: String(err) },
          'personal passkey: the new-passkey notice was not pushed',
        ),
      );
    return this.trust.passkeys.summary(row, account.name || account.email, viewer);
  }

  /**
   * `personalPasskey.retireLegacy` (owner only): removes all of the caller's older passkeys on this box once
   * `keepCredentialId` is live under `app.whombat.com` and, whenever backups are configured, has a verified backup
   * key envelope. Refuses with `backup_not_verified` if backups aren't verified yet so migration never strands a backup.
   */
  async retireLegacy(
    viewer: SessionPrincipal,
    input: z.output<typeof PersonalPasskeyRetireLegacyInput>,
    transport?: SessionTransport,
  ): Promise<PersonalPasskeyRetireLegacyOutput> {
    const { account, endpoint } = requireEnrolled(viewer);
    if (isMemberSession(viewer)) {
      throw this.refuse(
        new ApiError('forbidden', 'Only the owner can retire older passkeys.', {
          details: { code: 'owner_only' },
        }),
        {
          op: 'personalPasskey.retireLegacy',
          reason: 'owner_only',
          transport,
          platform: endpoint.platform,
        },
      );
    }
    const now = this.now();
    // Query local backup status outside the DB transaction so we never hold a transaction across HTTP.
    const backupStatus = await boxBackupStatus(this.services).catch(() => null);
    const removed = await this.services.pipeline.transactAccount(async (tx) => {
      await this.trust.passkeys.lockForNew(tx, account.id, () =>
        this.refuse(passkeyInvalid(), {
          op: 'personalPasskey.retireLegacy',
          reason: 'account_inactive',
          transport,
          platform: endpoint.platform,
        }),
      );
      const [keep] = await tx
        .select()
        .from(appliancePasskeys)
        .where(
          and(
            eq(appliancePasskeys.id, input.keepCredentialId),
            eq(appliancePasskeys.accountId, account.id),
            isNull(appliancePasskeys.removedAt),
          ),
        )
        .for('update');
      if (!keep || keep.rpId !== HOSTED_APP_RP_ID)
        throw this.refuse(passkeyInvalid(), {
          op: 'personalPasskey.retireLegacy',
          reason: 'keep_credential_invalid',
          transport,
          row: keep ?? null,
          platform: endpoint.platform,
        });
      // Only retire explicit legacy (`whombat.app` and `<box>.whombat.app`) passkeys; keep other `app.whombat.com`
      // keys and null-`rpId` hosted-app keys (e.g. a phone app's key or another shared key) live.
      const others = await tx
        .select()
        .from(appliancePasskeys)
        .where(
          and(
            eq(appliancePasskeys.accountId, account.id),
            isNull(appliancePasskeys.removedAt),
            ne(appliancePasskeys.id, keep.id),
            isNotNull(appliancePasskeys.rpId),
            ne(appliancePasskeys.rpId, HOSTED_APP_RP_ID),
          ),
        )
        .for('update');
      if (others.length === 0) return [];
      const [backupKeys, keyState] = await Promise.all([
        loadBackupKeys(tx, this.trust.appliancePeerId),
        loadBackupKeyState(tx, this.trust.appliancePeerId),
      ]);
      const retiringIds = new Set(others.map((r) => r.id));
      const remoteBackupsConfigured = Boolean(
        backupStatus?.destination.configured && backupStatus.destination.kind !== 'local',
      );
      const paperCurrent =
        keyState?.paperDigest != null &&
        keyState.detailsDigest != null &&
        keyState.paperDigest === keyState.detailsDigest;
      // Linking a passkey pre-arms an empty `backup_passkey_keys` row even when no remote backup exists, so only a
      // sealed/stored envelope counts as real backup protection. When the backup service answers that no remote
      // destination is configured (or only local), match `bringBackFrom` (`state: 'none'` / `'paper_only'`); when
      // `backupStatus` is null (service unreachable or absent), fail closed if sealed backup details exist.
      const retiringHasStoredBackup =
        backupStatus != null
          ? backupKeys.some(
              (k) =>
                retiringIds.has(k.credentialId) &&
                k.storedAt !== null &&
                k.generation === backupStatus.kitGeneration,
            )
          : backupKeys.some(
              (k) => retiringIds.has(k.credentialId) && (k.envelope !== null || k.storedAt !== null),
            );
      const backupsConfigured =
        backupStatus != null
          ? remoteBackupsConfigured
          : keyState?.detailsDigest != null ||
            backupKeys.some((k) => k.envelope !== null || k.storedAt !== null);
      const needsBackupVerification =
        backupStatus != null
          ? remoteBackupsConfigured && (retiringHasStoredBackup || !paperCurrent)
          : retiringHasStoredBackup || (backupsConfigured && !paperCurrent);
      if (needsBackupVerification) {
        const keepKey = backupKeys.find((k) => k.credentialId === keep.id);
        const expectedGen =
          backupStatus?.kitGeneration ?? backupKeys.reduce((max, k) => Math.max(max, k.generation ?? 0), 0);
        // Compare against the newest stored envelope's `lockedDigest` (never `detailsDigest`, which hashes only secrets).
        const currentStored = backupKeys
          .filter(
            (k) =>
              k.storedAt != null &&
              k.lockedDigest != null &&
              (expectedGen === 0 || k.generation === expectedGen),
          )
          .sort((a, b) => (b.lockedAt?.getTime() ?? 0) - (a.lockedAt?.getTime() ?? 0));
        const latestLockedDigest = currentStored[0]?.lockedDigest ?? null;
        const generationOk = expectedGen === 0 || keepKey?.generation === expectedGen;
        const digestOk = latestLockedDigest === null || keepKey?.lockedDigest === latestLockedDigest;
        if (!keepKey?.envelope || !keepKey.storedAt || !keepKey.verifiedAt || !generationOk || !digestOk) {
          throw this.refuse(
            new ApiError(
              'conflict',
              'Verify your backups with your new passkey before retiring older passkeys.',
              { details: { code: 'backup_not_verified' } },
            ),
            {
              op: 'personalPasskey.retireLegacy',
              reason: 'backup_not_verified',
              transport,
              row: keep,
              platform: endpoint.platform,
            },
          );
        }
      }
      for (const row of others) {
        await tx
          .update(appliancePasskeys)
          .set({ removedAt: now, removedByAccountId: account.id })
          .where(eq(appliancePasskeys.id, row.id));
        await removeBackupKeysOf(tx, row.id, account.id);
        await appendApplianceEvent(tx, this.services.custody, {
          type: 'passkey.removed',
          actorAccountId: account.id,
          endpointId: endpoint.id,
          payload: {
            credentialId: row.id,
            accountId: row.accountId,
            byAccountId: account.id,
            synced: row.backupEligible,
          },
          at: now,
        });
      }
      return others.map((r) => ({ id: r.id, rpId: r.rpId, name: r.name }));
    });
    if (removed.length > 0) {
      this.trust.boxPasskeys.declareSoon();
      this.trust.ownAddress?.checkAutoCloseSoon();
    }
    return { removed };
  }

  /** A passkey was kept: its list goes to control, and the backup credentials control may keep are declared again. */
  private afterKept(): void {
    this.sendSoon();
    this.trust.boxPasskeys.declareSoon();
    this.trust.ownAddress?.checkAutoCloseSoon();
  }

  /* The lists, to control ----------------------------------------------------------------------------------------- */

  private stopped = false;

  /** Sends what control hasn't taken now (and again later while it can't), outside the request that asked. */
  sendSoon(): void {
    if (this.stopped) return;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    if (this.sending) {
      this.sendAgain = true;
      return;
    }
    this.sending = outsideCommandScope(() =>
      this.send()
        .then((outcome) => {
          if (this.stopped) return;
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
          if (this.stopped || !this.sendAgain) return;
          this.sendAgain = false;
          this.sendSoon();
        }),
    );
  }

  /** Stops trying again (the runtime's close). */
  stop(): void {
    this.stopped = true;
    this.sendAgain = false;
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
            if (kitsMayGo) {
              clearSkippedBackupEnvelopes(this.services);
              relockSoon(this.services);
            }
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
    if (kitsMayGo) {
      clearSkippedBackupEnvelopes(this.services);
      relockSoon(this.services);
    }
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
  'personalPasskey.retireLegacy': (c: Context, input: z.output<typeof PersonalPasskeyRetireLegacyInput>) =>
    c.trust.personalPasskeys.retireLegacy(c.principal, input, c.session?.transport),
} as const;
