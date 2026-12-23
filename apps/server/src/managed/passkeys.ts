/**
 * Each appliance independently verifies passkeys against its stored credential key. Registration and linking require
 * an enrolled session. Enrollment assertions are bound to the new endpoint; linking assertions also bind the target
 * appliance and its authenticated owner directory. Cloud sign-in alone grants no appliance access.
 * Failed enrollment checks share one refusal and a rate limit. Policy, counters and signed events are applied locally.
 */
import { randomBytes } from 'node:crypto';
import {
  buildStepUpOptions,
  PasskeyCheckError,
  PasskeyFailureWindow,
  passkeyCounterMoved,
  type VerifiedPasskeyAssertion,
  type VerifiedPasskeyRegistration,
  verifyPasskeyAssertion,
  verifyPasskeyRegistration,
} from '@whombat/box-link/passkeys';
import {
  HOSTED_APP_RP_ID,
  type OwnerPasskeyRecord,
  PASSKEY_REGISTER_BEGIN_TTL_S,
  PASSKEYS_PER_ACCOUNT_MAX,
  type PasskeySummary,
  PERSONAL_PASSKEY_RP_ID,
  parsePasskeyUserHandle,
  passkeyEnrollChallengeBase64url,
  passkeyLinkChallenge,
  passkeyRegisterChallengeBase64url,
  passkeyUserHandleBase64url,
  verifyOwnerPasskey,
  type WebAuthnAuthenticationResponse,
  type WebAuthnRegistrationResponse,
  type WebAuthnRequestOptions,
} from '@whombat/protocol/session';
import { and, desc, eq, isNull, or, sql } from 'drizzle-orm';
import type { Tx } from '../db/client';
import { accounts, appliancePasskeys, applianceState } from '../db/schema/index';
import type { EndpointPlatform } from '../db/schema/managed';
import { ApiError, notFound } from '../lib/errors';
import { memberSessionOf } from '../members/session';
import type { Services } from '../services';
import { appendApplianceEvent } from './audit';
import { removeBackupKeysOf, removeBackupKeysOfAccount } from './backup-key-store';
import type { SessionScope } from './claim';
import { loadConsoleBurrows } from './console-burrows';
import type { SessionTransport } from './direct/transport';
import type { PasskeyChangeService } from './passkey-change';
import {
  classifyPasskeyErrorReason,
  logPasskeyRefusal,
  markPasskeyRefusalLogged,
  type PasskeyCeremonyOp,
  type PasskeyCeremonyResponse,
  type PasskeyRefusalKind,
  type PasskeyRefusalReason,
} from './passkey-refusal-log';
import { isPersonalPasskey, PersonalPasskeyRefused } from './personal-passkeys';
import { COMMUNITY_TEXT } from './policy';
import { SECURITY_NOTICES } from './security-push';
import { type Identity, requireEnrolled, type SessionPrincipal } from './trust';
import type { TrustService } from './trust-service';

export type PasskeyRow = typeof appliancePasskeys.$inferSelect;

/** A live `passkey.register.begin` of one session (PK-06): what `passkey.register` binds the challenge to. */
export interface PasskeyBegin {
  nonce: string;
  accountId: string;
  endpointId: string;
  expiresAt: Date;
  ownerHandle?: string;
}

export const PASSKEY_REGISTER_BEGIN_TTL_MS = PASSKEY_REGISTER_BEGIN_TTL_S * 1000;
/** How long the browser or the phone may wait for the person's touch in a step-up (the begin lives 300 s). */
const STEP_UP_TIMEOUT_MS = 120_000;
const STATE_ID = 1;

/** The one answer to every failed passkey check (PK-05: no oracle). */
export const passkeyInvalid = () =>
  new ApiError(
    'forbidden',
    'That passkey didn’t open this Whombat. Try again, or set up this device another way.',
    {
      details: { code: 'passkey_invalid' },
    },
  );
const passkeyNotAllowed = () =>
  new ApiError(
    'not_allowed',
    'This Whombat accepts only passkeys that stay on one device, and this one can sync to other devices.',
    { details: { code: 'passkey_not_allowed' } },
  );
const passkeyLimit = () =>
  new ApiError(
    'conflict',
    `You already have ${PASSKEYS_PER_ACCOUNT_MAX} passkeys on this Whombat. Remove one first.`,
    { details: { code: 'passkey_limit' } },
  );

/** One account's passkeys lock: saving a passkey for it and removing its passkeys take it in turn. */
const passkeysLock = (accountId: string) =>
  sql`select pg_advisory_xact_lock(hashtext(${`whombat/passkeys/${accountId}`}))`;

/** Thrown inside verification: answered as `passkey_invalid` and counted (the reason stays in the log). */
class PasskeyRefused extends Error {
  readonly reason: PasskeyRefusalReason;
  readonly row: Pick<PasskeyRow, 'rpId' | 'ownerHandle'> | null | undefined;

  constructor(
    message: string,
    reason: PasskeyRefusalReason = 'verification_failed',
    row?: Pick<PasskeyRow, 'rpId' | 'ownerHandle'> | null,
  ) {
    super(message);
    this.reason = reason;
    this.row = row;
  }
}

export class PasskeyService {
  /** Failed `enroll.passkey` attempts per peer. In memory: one server per appliance. */
  private readonly failures: PasskeyFailureWindow;

  constructor(
    private readonly services: Services,
    private readonly trust: TrustService,
  ) {
    this.failures = new PasskeyFailureWindow({ now: () => this.now().getTime() });
  }

  private get db() {
    return this.services.db;
  }

  private now(): Date {
    return this.services.clock();
  }

  /**
   * The relying party (PK-02): the hosted UI's name on a commercial box; on a community box its Tailscale name while
   * that has HTTPS (HE-S230). None: no ceremony can run here (`passkeys_unavailable_here`).
   */
  private rp(): { rpId: string; origins: string[] } {
    const rp = this.trust.relyingParty();
    if (!rp)
      throw new ApiError('forbidden', COMMUNITY_TEXT.passkeys, {
        details: { code: 'passkeys_unavailable_here' },
      });
    return rp;
  }

  private logRefusal(input: {
    op: PasskeyCeremonyOp;
    reason: PasskeyRefusalReason;
    transport?: SessionTransport | undefined;
    response?: PasskeyCeremonyResponse;
    row?: { rpId: string | null; ownerHandle?: string | null } | null | undefined;
    expectedRpId?: string | null | undefined;
    fallbackKind?: PasskeyRefusalKind | undefined;
    platform?: EndpointPlatform | null | undefined;
  }): void {
    logPasskeyRefusal(this.services.log, {
      ...input,
      ownHosts: this.trust.ownAddress?.hosts(),
      hostedOrigins: this.trust.personalPasskeys.hostedOrigins(),
      relyingPartyRpId: this.trust.relyingParty()?.rpId,
    });
  }

  private refuse<T extends object>(err: T, input: Parameters<PasskeyService['logRefusal']>[0]): T {
    this.logRefusal(input);
    return markPasskeyRefusalLogged(err);
  }

  private async deviceBoundOnly(tx: Tx | Services['db'] = this.db): Promise<boolean> {
    const [row] = await tx
      .select({ on: applianceState.passkeysDeviceBoundOnly })
      .from(applianceState)
      .where(eq(applianceState.id, STATE_ID));
    return row?.on ?? false;
  }

  private async liveIds(accountId: string, tx: Tx | Services['db'] = this.db): Promise<string[]> {
    const rows = await tx
      .select({ id: appliancePasskeys.id })
      .from(appliancePasskeys)
      .where(and(eq(appliancePasskeys.accountId, accountId), isNull(appliancePasskeys.removedAt)))
      .orderBy(desc(appliancePasskeys.createdAt));
    return rows.map((r) => r.id);
  }

  summary(row: PasskeyRow, personName: string, viewer: SessionPrincipal | null): PasskeySummary {
    return {
      id: row.id,
      name: row.name,
      accountId: row.accountId,
      personName: personName.slice(0, 120) || 'Unknown',
      createdAt: row.createdAt.toISOString(),
      lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
      synced: row.backupEligible,
      current: viewer?.endpoint?.enrolledPasskeyId === row.id,
      ...(row.ownerHandle
        ? { ownerHandle: row.ownerHandle, publicKey: row.publicKey.toString('base64url') }
        : {}),
      // A box passkey names its RP, the box's own host (own-address.md).
      ...(row.rpId ? { rpId: row.rpId } : {}),
    };
  }

  /* Registration (PK-06) ----------------------------------------------------------------------- */

  /**
   * `passkey.register.begin {}`: a fresh nonce kept in this session (a new begin replaces it), the RP ID, the PK-01
   * user and the account's live credential ids to exclude. `passkey_limit` at `PASSKEYS_PER_ACCOUNT_MAX`.
   */
  async registerBegin(
    viewer: SessionPrincipal,
    session: SessionScope | null,
    input: { ownerHandle?: string } = {},
  ) {
    const { account, endpoint } = requireEnrolled(viewer);
    const fallbackKind: PasskeyRefusalKind = input.ownerHandle ? 'shared' : 'hosted_legacy';
    if (!session)
      throw this.refuse(new ApiError('bad_request', 'Add a passkey over a session.'), {
        op: 'passkey.register.begin',
        reason: 'no_session',
        fallbackKind,
        platform: endpoint.platform,
      });
    const ids = await this.liveIds(account.id);
    if (ids.length >= PASSKEYS_PER_ACCOUNT_MAX)
      throw this.refuse(passkeyLimit(), {
        op: 'passkey.register.begin',
        reason: 'passkey_limit',
        transport: session.transport,
        fallbackKind,
        platform: endpoint.platform,
      });
    const rp = this.trust.relyingParty();
    if (!rp)
      throw this.refuse(
        new ApiError('forbidden', COMMUNITY_TEXT.passkeys, {
          details: { code: 'passkeys_unavailable_here' },
        }),
        {
          op: 'passkey.register.begin',
          reason: 'passkeys_unavailable_here',
          transport: session.transport,
          fallbackKind,
          platform: endpoint.platform,
        },
      );
    const nonce = randomBytes(32).toString('hex');
    session.passkeyBegin = {
      nonce,
      ...(input.ownerHandle ? { ownerHandle: input.ownerHandle } : {}),
      accountId: account.id,
      endpointId: endpoint.id,
      expiresAt: new Date(this.now().getTime() + PASSKEY_REGISTER_BEGIN_TTL_MS),
    };
    const name = account.email.length <= 254 ? account.email : undefined;
    const displayName = (await loadConsoleBurrows(this.db))?.first;
    return {
      applianceNonce: nonce,
      endpoint: viewer.peerId,
      rpId: rp.rpId,
      user: {
        id: input.ownerHandle ?? passkeyUserHandleBase64url(this.trust.appliancePeerId),
        ...(name ? { name } : {}),
        ...(displayName ? { displayName } : {}),
      },
      excludeCredentialIds: input.ownerHandle ? [] : ids,
    };
  }

  /**
   * `passkey.register {controlNonce, response, name}`: uses up the session's begin whatever happens, verifies the
   * registration (RP ID, origin, `webauthn.create`, user verification, the challenge with its own nonce) and the PK-07
   * policy, then stores the credential for the caller's account. `passkey_invalid`, `passkey_not_allowed`,
   * `passkey_limit`, `passkey_required` or `passkey_wait` (PK-15); the same credential again is `conflict`.
   */
  async register(
    viewer: SessionPrincipal,
    session: SessionScope | null,
    input: { controlNonce: string; response: WebAuthnRegistrationResponse; name: string },
  ): Promise<PasskeySummary> {
    const { account, endpoint } = requireEnrolled(viewer);
    const begin = session?.passkeyBegin ?? null;
    if (session) session.passkeyBegin = null;
    const yes = this.trust.passkeyChanges.take(session, { do: 'add' });
    const now = this.now();
    const fallbackKind: PasskeyRefusalKind = begin?.ownerHandle ? 'shared' : 'hosted_legacy';
    if (
      !begin ||
      begin.expiresAt <= now ||
      begin.accountId !== account.id ||
      begin.endpointId !== endpoint.id
    )
      throw this.refuse(passkeyInvalid(), {
        op: 'passkey.register',
        reason: begin && begin.expiresAt <= now ? 'begin_expired' : 'begin_invalid',
        transport: session?.transport,
        response: input.response,
        fallbackKind,
        platform: endpoint.platform,
      });
    const rp = this.trust.relyingParty();
    if (!rp)
      throw this.refuse(
        new ApiError('forbidden', COMMUNITY_TEXT.passkeys, {
          details: { code: 'passkeys_unavailable_here' },
        }),
        {
          op: 'passkey.register',
          reason: 'passkeys_unavailable_here',
          transport: session?.transport,
          response: input.response,
          fallbackKind,
          platform: endpoint.platform,
        },
      );
    const { rpId, origins } = rp;
    let info: VerifiedPasskeyRegistration;
    try {
      info = await verifyPasskeyRegistration({
        response: input.response,
        expectedChallenge: passkeyRegisterChallengeBase64url({
          controlNonce: input.controlNonce,
          applianceNonce: begin.nonce,
          appliance: this.trust.appliancePeerId,
        }),
        expectedOrigin: origins,
        expectedRPID: rpId,
      });
    } catch (err) {
      throw this.refuse(passkeyInvalid(), {
        op: 'passkey.register',
        reason: classifyPasskeyErrorReason(err),
        transport: session?.transport,
        response: input.response,
        expectedRpId: rpId,
        fallbackKind,
        platform: endpoint.platform,
      });
    }
    const backupEligible = info.backupEligible;
    const row = await this.services.pipeline.transactAccount(async (tx) => {
      // One registration per account at a time: the limit is counted under the lock.
      await this.lockForNew(tx, account.id, () =>
        this.refuse(passkeyInvalid(), {
          op: 'passkey.register',
          reason: 'account_inactive',
          transport: session?.transport,
          response: input.response,
          expectedRpId: rpId,
          fallbackKind,
          platform: endpoint.platform,
        }),
      );
      await this.trust.passkeyChanges.allowNew(tx, yes, {
        accountId: account.id,
        endpointId: endpoint.id,
        at: now,
      });
      if (backupEligible && (await this.deviceBoundOnly(tx)))
        throw this.refuse(passkeyNotAllowed(), {
          op: 'passkey.register',
          reason: 'policy_device_bound_only',
          transport: session?.transport,
          response: input.response,
          expectedRpId: rpId,
          fallbackKind,
          platform: endpoint.platform,
        });
      if ((await this.liveIds(account.id, tx)).length >= PASSKEYS_PER_ACCOUNT_MAX)
        throw this.refuse(passkeyLimit(), {
          op: 'passkey.register',
          reason: 'passkey_limit',
          transport: session?.transport,
          response: input.response,
          expectedRpId: rpId,
          fallbackKind,
          platform: endpoint.platform,
        });
      const [inserted] = await tx
        .insert(appliancePasskeys)
        .values({
          id: info.credentialId,
          accountId: account.id,
          name: input.name,
          ownerHandle: begin.ownerHandle ?? null,
          publicKey: Buffer.from(info.publicKey),
          counter: info.counter,
          transports: info.transports,
          backupEligible,
          backedUp: info.backedUp,
          createdByEndpointId: endpoint.id,
          createdAt: now,
        })
        .onConflictDoNothing()
        .returning();
      if (!inserted)
        throw this.refuse(
          new ApiError('conflict', 'This passkey is already registered on this Whombat.', {
            details: { code: 'passkey_exists' },
          }),
          {
            op: 'passkey.register',
            reason: 'passkey_exists',
            transport: session?.transport,
            response: input.response,
            expectedRpId: rpId,
            fallbackKind,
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
    this.trust.ownAddress?.checkAutoCloseSoon();
    void this.notifyRegistered(account.id, row.id);
    return this.summary(row, account.name || account.email, viewer);
  }

  /* enroll.passkey (PK-05) --------------------------------------------------------------------- */

  private recordFailure(peerId: string): void {
    this.failures.record(peerId);
  }

  /**
   * An account a passkey may still enroll devices into (PK-05 “exists and isn't disabled”, PK-D05): the person's, the
   * account that claimed the box (one-person.md OP-S02), or a member's the owner hasn't removed (their own passkeys,
   * one-passkey.md). The screen sign-in asks the same for the person's account (signin-at-box BX-S06).
   */
  /**
   * Takes the account's passkeys lock before a passkey is saved for it, and refuses a member removed meanwhile: removing
   * a member takes the same lock, so a passkey saved just after it would otherwise stay live with nobody behind it.
   */
  async lockForNew(tx: Tx, accountId: string, onRemoved?: () => ApiError): Promise<void> {
    await tx.execute(passkeysLock(accountId));
    if ((await memberSessionOf(tx, accountId)) === 'removed')
      throw onRemoved ? onRemoved() : passkeyInvalid();
  }

  async accountActive(tx: Tx | Services['db'], accountId: string): Promise<boolean> {
    if (accountId === (await this.trust.personAccountId(tx))) return true;
    const member = await memberSessionOf(tx, accountId);
    return member !== null && member !== 'removed';
  }

  /**
   * `enroll.passkey {nonce, response, endpoint}` on the enrollment channel: verifies the assertion itself and enrolls
   * this session's endpoint into the passkey's account (`via: 'passkey'`), updating its counter and last use, then
   * tells the person's other devices (PK-09).
   */
  async enroll(
    identity: Identity,
    input: {
      nonce: string;
      response: WebAuthnAuthenticationResponse;
      endpoint: { label: string; platform: EndpointPlatform };
    },
    transport?: SessionTransport,
  ) {
    if (this.failures.limited(identity.peerId))
      throw this.refuse(
        new ApiError(
          'rate_limited',
          'Too many passkey attempts from this device. Wait an hour and try again.',
        ),
        {
          op: 'enroll.passkey',
          reason: 'rate_limited',
          transport,
          response: input.response,
          platform: input.endpoint.platform,
        },
      );
    const now = this.now();
    const { response } = input;
    let verified: { row: PasskeyRow; newCounter: number; synced: boolean };
    try {
      // Your passkey too (one-passkey.md): native apps let a device in at every Whombat it opens with one touch.
      // Browser pages must enroll via `boxPasskey.enroll`, which enforces `joinsAllowed` and `servesHost`.
      verified = await this.verifyAssertion(
        response,
        () => passkeyEnrollChallengeBase64url({ nonce: input.nonce, endpoint: identity.peerId }),
        { personal: true, isEnroll: true, transport },
      );
    } catch (err) {
      if (err instanceof ApiError) {
        const detail = (err.extra.details as { code?: unknown } | undefined)?.code;
        throw this.refuse(err, {
          op: 'enroll.passkey',
          reason: detail === 'passkeys_unavailable_here' ? 'passkeys_unavailable_here' : 'not_allowed',
          transport,
          response,
          platform: input.endpoint.platform,
        });
      }
      if (!(err instanceof PasskeyRefused)) throw err;
      this.recordFailure(identity.peerId);
      throw this.refuse(passkeyInvalid(), {
        op: 'enroll.passkey',
        reason: err.reason,
        transport,
        response,
        row: err.row,
        platform: input.endpoint.platform,
      });
    }
    if (verified.synced && (await this.deviceBoundOnly()))
      throw this.refuse(passkeyNotAllowed(), {
        op: 'enroll.passkey',
        reason: 'policy_device_bound_only',
        transport,
        response,
        row: verified.row,
        platform: input.endpoint.platform,
      });
    const endpointId = await this.services.pipeline.transactAccount(async (tx) => {
      const [row] = await tx
        .select()
        .from(appliancePasskeys)
        .where(eq(appliancePasskeys.id, verified.row.id))
        .for('update');
      // Removed, or another enroll moved the counter meanwhile (a replay racing the original).
      const counterOk = passkeyCounterMoved(row?.counter ?? 0, verified.newCounter);
      const raceReason: PasskeyRefusalReason | null =
        !row || row.removedAt
          ? 'removed_credential'
          : !counterOk
            ? 'counter_replay'
            : !(await this.accountActive(tx, row.accountId))
              ? 'account_inactive'
              : null;
      if (raceReason || !row) {
        this.recordFailure(identity.peerId);
        throw this.refuse(passkeyInvalid(), {
          op: 'enroll.passkey',
          reason: raceReason ?? 'removed_credential',
          transport,
          response,
          row: row ?? verified.row,
          platform: input.endpoint.platform,
        });
      }
      const id = await this.trust.insertEndpoint(tx, {
        identity,
        accountId: row.accountId,
        endpoint: input.endpoint,
        via: 'passkey',
        by: null,
        at: now,
        passkeyId: row.id,
      });
      await tx
        .update(appliancePasskeys)
        .set({ counter: verified.newCounter, lastUsedAt: now, lastEndpointId: id })
        .where(eq(appliancePasskeys.id, row.id));
      return id;
    });
    void this.notifyEnrolled(verified.row.accountId, endpointId);
    return this.trust.enrolledOutput(endpointId);
  }

  /**
   * Every check before the write; any failure is a `PasskeyRefused` (one answer, counted). `challenge` is what the
   * ceremony was for (enrollment: the session's PeerId; a step-up: the exact choice), made inside the check so a
   * malformed input is a refusal too. With `personal`, personal passkeys (`app.whombat.com` and `whombat.app`) are
   * verified against their own RP ID and strictly matching origins: native app enrollment rejects browser-page
   * transports so pages cannot bypass `boxPasskey.enroll`'s join checks, while step-up (`confirm`) allows hosted
   * `app.whombat.com` and native app assertions.
   */
  private async verifyAssertion(
    response: WebAuthnAuthenticationResponse,
    challenge: () => string,
    options: { personal?: boolean; isEnroll?: boolean; transport?: SessionTransport } = {},
  ): Promise<{ row: PasskeyRow; newCounter: number; synced: boolean }> {
    if (response.id !== response.rawId) throw new PasskeyRefused('id and rawId differ', 'id_mismatch');
    const handle = response.response.userHandle;
    if (!handle) throw new PasskeyRefused('no user handle', 'missing_user_handle');
    const [row] = await this.db.select().from(appliancePasskeys).where(eq(appliancePasskeys.id, response.id));
    if (!row) throw new PasskeyRefused('unknown or removed credential', 'unknown_credential', null);
    if (row.removedAt) throw new PasskeyRefused('unknown or removed credential', 'removed_credential', row);
    if (options.personal && isPersonalPasskey(row)) {
      if (options.isEnroll && options.transport?.via === 'direct' && options.transport.page !== null) {
        // Unified `app.whombat.com` sign-in enrolls every Whombat on the list with one touch over the door;
        // `whombat.app` personal passkeys and any non-hosted browser page must still use `boxPasskey.enroll`.
        const hostedOrigin = this.trust.personalPasskeys.isHostedOrigin(options.transport.page.origin);
        if (row.rpId !== HOSTED_APP_RP_ID || !hostedOrigin) {
          throw new PasskeyRefused(
            'browser page must use boxPasskey.enroll',
            'browser_page_must_use_box_passkey',
            row,
          );
        }
      }
      if (
        options.isEnroll &&
        row.rpId !== HOSTED_APP_RP_ID &&
        this.trust.ownAddress &&
        !this.trust.ownAddress.joinsAllowed()
      ) {
        throw new PasskeyRefused('own-address joins paused', 'joins_paused', row);
      }
      try {
        const isEnroll = options.isEnroll === true;
        return await this.trust.personalPasskeys.verifyAssertion(row, response, challenge, {
          appsOnly: isEnroll || row.rpId === PERSONAL_PASSKEY_RP_ID,
          allowHostedAppOrigin: isEnroll,
        });
      } catch (err) {
        if (err instanceof PersonalPasskeyRefused)
          throw new PasskeyRefused(`your passkey: ${err.message}`, err.reason, row);
        throw err;
      }
    }
    // A box passkey is checked against the box's own RP only (`boxPasskey.*`, own-address.md).
    if (row.rpId) throw new PasskeyRefused('a box passkey', 'box_passkey_not_allowed', row);
    if (
      row.ownerHandle
        ? handle !== row.ownerHandle
        : parsePasskeyUserHandle(handle) !== this.trust.appliancePeerId
    )
      throw new PasskeyRefused('another user handle', 'user_handle_mismatch', row);
    if (!(await this.accountActive(this.db, row.accountId)))
      throw new PasskeyRefused('account gone or disabled', 'account_inactive', row);
    const { rpId, origins } = this.rp();
    let info: VerifiedPasskeyAssertion;
    try {
      info = await verifyPasskeyAssertion({
        response,
        expectedChallenge: challenge,
        expectedOrigin: origins,
        expectedRPID: rpId,
        credential: {
          id: row.id,
          publicKey: new Uint8Array(row.publicKey),
          counter: row.counter,
          transports: row.transports,
          backupEligible: row.backupEligible,
        },
      });
    } catch (err) {
      throw new PasskeyRefused(
        err instanceof PasskeyCheckError ? err.message : `assertion: ${String(err)}`,
        classifyPasskeyErrorReason(err),
        row,
      );
    }
    return {
      row,
      newCounter: info.newCounter,
      synced: info.synced,
    };
  }

  /**
   * PK-09: the person's other enrolled devices hear of a device a passkey enrolled — a `security` push in fixed words
   * (MR-13: no label leaves the box; the app reads the new device from `endpoints.list`), PK-D08.
   */
  private async notifyEnrolled(accountId: string, endpointId: string): Promise<void> {
    try {
      await this.trust.push?.security(
        [accountId],
        `passkey-enrolled:${endpointId}`,
        SECURITY_NOTICES.passkeyEnrolled,
      );
    } catch (err) {
      this.services.log.warn({ err: String(err) }, 'passkey: the new-device notice was not pushed');
    }
  }

  private async notifyRegistered(accountId: string, credentialId: string): Promise<void> {
    try {
      await this.trust.push?.security(
        [accountId],
        `passkey-registered:${credentialId}`,
        SECURITY_NOTICES.passkeyRegistered,
      );
    } catch (err) {
      this.services.log.warn({ err: String(err) }, 'passkey: the new-passkey notice was not pushed');
    }
  }

  /** The last passkey for the hosted app went without a touch: whoever didn't do that has a day to stop what comes next. */
  private async notifyRemoved(accountId: string, credentialId: string): Promise<void> {
    try {
      await this.trust.push?.security(
        [accountId],
        `passkey-removed:${credentialId}`,
        SECURITY_NOTICES.passkeyRemoved,
      );
    } catch (err) {
      this.services.log.warn({ err: String(err) }, 'passkey: the removal notice was not pushed');
    }
  }

  /* Step-up: confirming a choice with a passkey (remote-help.md RH-04; remote-help-server.md RH-S04) ------------ */

  /** Whether the account has a live passkey on this Whombat for the hosted RP (then a step-up needs one). */
  async hasPasskey(accountId: string): Promise<boolean> {
    const rpId = this.trust.relyingParty()?.rpId;
    const rpMatch = rpId
      ? or(isNull(appliancePasskeys.rpId), eq(appliancePasskeys.rpId, rpId))
      : isNull(appliancePasskeys.rpId);
    const [row] = await this.db
      .select({ id: appliancePasskeys.id })
      .from(appliancePasskeys)
      .where(and(eq(appliancePasskeys.accountId, accountId), isNull(appliancePasskeys.removedAt), rpMatch))
      .limit(1);
    return row !== undefined;
  }

  /**
   * Whether the account protects this Whombat with another live passkey that cannot run on this browser origin,
   * preventing a silent dialog-only step-up downgrade on a browser page (such as `app.whombat.com` or Tailscale).
   * Non-page sessions (phone apps over the relay) stay on the dialog confirmation path when they hold no Control RP
   * passkey, so a phone whose owner only registered a `whombat.app` personal passkey is not locked out of remote help.
   */
  async hasOtherPasskey(accountId: string, onBrowserPage = false): Promise<boolean> {
    if (!onBrowserPage) return false;
    const [row] = await this.db
      .select({ id: appliancePasskeys.id })
      .from(appliancePasskeys)
      .where(and(eq(appliancePasskeys.accountId, accountId), isNull(appliancePasskeys.removedAt)))
      .limit(1);
    return row !== undefined;
  }

  /**
   * What `navigator.credentials.get` needs to confirm `challenge` with one of the account's live passkeys, or null when
   * it has none. The same RP ID the Whombat verifies against; user verification required.
   */
  async stepUpOptions(accountId: string, challenge: string): Promise<WebAuthnRequestOptions | null> {
    const rpId = this.rp().rpId;
    const rows = await this.db
      .select({ id: appliancePasskeys.id, transports: appliancePasskeys.transports })
      .from(appliancePasskeys)
      .where(
        and(
          eq(appliancePasskeys.accountId, accountId),
          isNull(appliancePasskeys.removedAt),
          or(isNull(appliancePasskeys.rpId), eq(appliancePasskeys.rpId, rpId)),
        ),
      )
      .orderBy(desc(appliancePasskeys.createdAt))
      .limit(PASSKEYS_PER_ACCOUNT_MAX);
    return buildStepUpOptions({ challenge, rpId, credentials: rows, timeout: STEP_UP_TIMEOUT_MS });
  }

  /**
   * A step-up: the assertion confirms `challenge` with a live passkey of `accountId` itself (not someone else's, not
   * removed), with every check of an enrollment (PK-05: signature, RP ID, origin, `webauthn.get`, user verification,
   * this Whombat's user handle), the person's PK-07 policy, and a counter that moves. The counter and the last use are
   * kept. False for every failure (the reason is logged), never an oracle. `evenSynced`: the policy doesn't count.
   */
  async confirm(
    accountId: string,
    response: WebAuthnAuthenticationResponse,
    challenge: () => string,
    transport?: SessionTransport,
    op: PasskeyCeremonyOp = 'remoteHelp.start',
    evenSynced = false,
  ): Promise<boolean> {
    let verified: { row: PasskeyRow; newCounter: number; synced: boolean };
    try {
      verified = await this.verifyAssertion(response, challenge, { personal: true, transport });
      if (verified.row.accountId !== accountId)
        throw new PasskeyRefused('another account’s passkey', 'wrong_account', verified.row);
      if (verified.synced && !evenSynced && (await this.deviceBoundOnly()))
        throw new PasskeyRefused('synced under the policy', 'policy_device_bound_only', verified.row);
    } catch (err) {
      if (err instanceof ApiError) {
        this.logRefusal({
          op,
          reason: 'passkeys_unavailable_here',
          transport,
          response,
        });
        return false;
      }
      if (!(err instanceof PasskeyRefused)) throw err;
      this.logRefusal({
        op,
        reason: err.reason,
        transport,
        response,
        row: err.row,
      });
      return false;
    }
    const now = this.now();
    let raceReason: PasskeyRefusalReason | null = null;
    const ok = await this.services.pipeline.transactAccount(async (tx) => {
      const [row] = await tx
        .select()
        .from(appliancePasskeys)
        .where(eq(appliancePasskeys.id, verified.row.id))
        .for('update');
      const counterOk = passkeyCounterMoved(row?.counter ?? 0, verified.newCounter);
      if (!row || row.removedAt) {
        raceReason = 'removed_credential';
        return false;
      }
      if (row.accountId !== accountId) {
        raceReason = 'wrong_account';
        return false;
      }
      if (!counterOk) {
        raceReason = 'counter_replay';
        return false;
      }
      await tx
        .update(appliancePasskeys)
        .set({ counter: verified.newCounter, lastUsedAt: now })
        .where(eq(appliancePasskeys.id, row.id));
      return true;
    });
    if (!ok)
      this.logRefusal({
        op,
        reason: raceReason ?? 'removed_credential',
        transport,
        response,
        row: verified.row,
      });
    return ok;
  }

  /** A step-up before the person's passkeys change (PK-15): every check of `confirm` but the PK-07 policy. */
  confirmChange(
    accountId: string,
    response: WebAuthnAuthenticationResponse,
    challenge: () => string,
    transport: SessionTransport | undefined,
  ): Promise<boolean> {
    return this.confirm(accountId, response, challenge, transport, 'passkey.confirm', true);
  }

  /** Adding an existing shared passkey is possible only from an already enrolled session. */
  async link(
    viewer: SessionPrincipal,
    session: SessionScope | null,
    input: { record: OwnerPasskeyRecord; response: WebAuthnAuthenticationResponse; name: string },
  ): Promise<PasskeySummary> {
    const { account, endpoint } = requireEnrolled(viewer);
    const begin = session?.passkeyBegin;
    if (session) session.passkeyBegin = null;
    const yes = this.trust.passkeyChanges.take(session, { do: 'add' });
    const now = this.now();
    if (
      !begin?.ownerHandle ||
      begin.expiresAt <= now ||
      begin.accountId !== account.id ||
      begin.endpointId !== endpoint.id
    )
      throw this.refuse(passkeyInvalid(), {
        op: 'passkey.link',
        reason: begin && begin.expiresAt <= now ? 'begin_expired' : 'begin_invalid',
        transport: session?.transport,
        response: input.response,
        fallbackKind: 'shared',
        platform: endpoint.platform,
      });
    const record = verifyOwnerPasskey(input.record, begin.ownerHandle);
    if (
      !record?.appliances.includes(this.trust.appliancePeerId) ||
      input.response.id !== record.credentialId ||
      input.response.rawId !== record.credentialId ||
      (input.response.response.userHandle !== undefined &&
        input.response.response.userHandle !== record.userHandle)
    )
      throw this.refuse(passkeyInvalid(), {
        op: 'passkey.link',
        reason: 'record_invalid',
        transport: session?.transport,
        response: input.response,
        fallbackKind: 'shared',
        platform: endpoint.platform,
      });
    const rp = this.trust.relyingParty();
    if (!rp)
      throw this.refuse(
        new ApiError('forbidden', COMMUNITY_TEXT.passkeys, {
          details: { code: 'passkeys_unavailable_here' },
        }),
        {
          op: 'passkey.link',
          reason: 'passkeys_unavailable_here',
          transport: session?.transport,
          response: input.response,
          fallbackKind: 'shared',
          platform: endpoint.platform,
        },
      );
    const { rpId, origins } = rp;
    let info: VerifiedPasskeyAssertion;
    try {
      info = await verifyPasskeyAssertion({
        response: input.response,
        expectedChallenge: passkeyLinkChallenge({
          nonce: begin.nonce,
          appliance: this.trust.appliancePeerId,
          endpoint: viewer.peerId,
          record,
        }),
        expectedOrigin: origins,
        expectedRPID: rpId,
        credential: {
          id: record.credentialId,
          publicKey: record.publicKey,
          counter: 0,
        },
      });
    } catch (err) {
      throw this.refuse(passkeyInvalid(), {
        op: 'passkey.link',
        reason: classifyPasskeyErrorReason(err),
        transport: session?.transport,
        response: input.response,
        expectedRpId: rpId,
        fallbackKind: 'shared',
        platform: endpoint.platform,
      });
    }
    const synced = info.backupEligible;
    const row = await this.services.pipeline.transactAccount(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`whombat/passkeys/${account.id}`}))`);
      if (synced && (await this.deviceBoundOnly(tx)))
        throw this.refuse(passkeyNotAllowed(), {
          op: 'passkey.link',
          reason: 'policy_device_bound_only',
          transport: session?.transport,
          response: input.response,
          expectedRpId: rpId,
          fallbackKind: 'shared',
          platform: endpoint.platform,
        });
      const [existing] = await tx
        .select()
        .from(appliancePasskeys)
        .where(eq(appliancePasskeys.id, record.credentialId))
        .for('update');
      if (
        existing &&
        (existing.accountId !== account.id ||
          existing.ownerHandle !== record.userHandle ||
          existing.publicKey.toString('base64url') !== record.publicKey)
      )
        throw this.refuse(passkeyInvalid(), {
          op: 'passkey.link',
          reason: 'credential_conflict',
          transport: session?.transport,
          response: input.response,
          row: existing,
          fallbackKind: 'shared',
          platform: endpoint.platform,
        });
      if (existing && !existing.removedAt) return existing;
      await this.trust.passkeyChanges.allowNew(tx, yes, {
        accountId: account.id,
        endpointId: endpoint.id,
        at: now,
      });
      if ((await this.liveIds(account.id, tx)).length >= PASSKEYS_PER_ACCOUNT_MAX)
        throw this.refuse(passkeyLimit(), {
          op: 'passkey.link',
          reason: 'passkey_limit',
          transport: session?.transport,
          response: input.response,
          expectedRpId: rpId,
          fallbackKind: 'shared',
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
        removedAt: null,
        removedByAccountId: null,
      };
      const [saved] = await tx
        .insert(appliancePasskeys)
        .values(values)
        .onConflictDoUpdate({ target: appliancePasskeys.id, set: values })
        .returning();
      if (!saved)
        throw this.refuse(passkeyInvalid(), {
          op: 'passkey.link',
          reason: 'credential_conflict',
          transport: session?.transport,
          response: input.response,
          fallbackKind: 'shared',
          platform: endpoint.platform,
        });
      await appendApplianceEvent(tx, this.services.custody, {
        type: 'passkey.registered',
        actorAccountId: account.id,
        endpointId: endpoint.id,
        payload: { credentialId: saved.id, accountId: account.id, name: saved.name, synced },
        at: now,
      });
      return saved;
    });
    this.trust.ownAddress?.checkAutoCloseSoon();
    void this.notifyRegistered(account.id, row.id);
    return this.summary(row, account.name || account.email, viewer);
  }

  /* passkeys.list / passkey.remove / passkeys.policy (PK-07, PK-08) ------------------------------ */

  /** The person's live passkeys, newest first, and the policy. */
  async list(viewer: SessionPrincipal) {
    const { account } = requireEnrolled(viewer);
    const rows = await this.db
      .select({ passkey: appliancePasskeys, name: accounts.name, email: accounts.email })
      .from(appliancePasskeys)
      .innerJoin(accounts, eq(accounts.id, appliancePasskeys.accountId))
      .where(and(isNull(appliancePasskeys.removedAt), eq(appliancePasskeys.accountId, account.id)))
      .orderBy(desc(appliancePasskeys.createdAt))
      .limit(1_000);
    const addFrom = await this.trust.passkeyChanges.addFrom(account.id);
    return {
      passkeys: rows.map((r) => this.summary(r.passkey, r.name || r.email, viewer)),
      policy: { deviceBoundOnly: await this.deviceBoundOnly() },
      ...(addFrom ? { addFrom: addFrom.toISOString() } : {}),
    };
  }

  /**
   * `passkey.remove {id}`: one of the caller's own; it enrolls nothing any more. Devices it enrolled stay. It never waits
   * for a touch; without one, the account's last passkey for the hosted app leaves a day before the next (PK-15,
   * `addFrom`), and the person's devices hear of it.
   */
  async remove(viewer: SessionPrincipal, session: SessionScope | null, input: { id: string }) {
    const { account, endpoint } = requireEnrolled(viewer);
    const yes = this.trust.passkeyChanges.take(session, { do: 'remove', id: input.id });
    const now = this.now();
    const addFrom = await this.services.pipeline.transactAccount(async (tx) => {
      // In turn with everything else that adds or removes a passkey of this account.
      await tx.execute(passkeysLock(account.id));
      const [row] = await tx
        .select()
        .from(appliancePasskeys)
        .where(and(eq(appliancePasskeys.id, input.id), isNull(appliancePasskeys.removedAt)))
        .for('update');
      if (!row || row.accountId !== account.id) throw notFound('Passkey');
      const wait = await this.trust.passkeyChanges.beforeRemoval(tx, row, yes, {
        accountId: account.id,
        endpointId: endpoint.id,
        at: now,
      });
      await tx
        .update(appliancePasskeys)
        .set({ removedAt: now, removedByAccountId: account.id })
        .where(eq(appliancePasskeys.id, row.id));
      // The backup key it gave this Whombat goes with it (backup-passkey.md).
      await removeBackupKeysOf(tx, row.id);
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
      return wait;
    });
    // Control drops the envelopes of a box passkey that left the declared set (own-address.md).
    this.trust.boxPasskeys.declareSoon();
    this.trust.ownAddress?.checkAutoCloseSoon();
    if (addFrom) void this.notifyRemoved(account.id, input.id);
    return { ok: true as const, ...(addFrom ? { addFrom: addFrom.toISOString() } : {}) };
  }

  /** `passkeys.policy {deviceBoundOnly}` (the person): signed when it changes. */
  async setPolicy(viewer: SessionPrincipal, input: { deviceBoundOnly: boolean }) {
    const { account, endpoint } = requireEnrolled(viewer);
    const now = this.now();
    await this.services.pipeline.transactAccount(async (tx) => {
      await tx.insert(applianceState).values({ id: STATE_ID }).onConflictDoNothing();
      const [state] = await tx
        .select({ on: applianceState.passkeysDeviceBoundOnly })
        .from(applianceState)
        .where(eq(applianceState.id, STATE_ID))
        .for('update');
      if (state?.on === input.deviceBoundOnly) return;
      await tx
        .update(applianceState)
        .set({ passkeysDeviceBoundOnly: input.deviceBoundOnly, updatedAt: now })
        .where(eq(applianceState.id, STATE_ID));
      await appendApplianceEvent(tx, this.services.custody, {
        type: 'passkeys.policy_changed',
        actorAccountId: account.id,
        endpointId: endpoint.id,
        payload: { deviceBoundOnly: input.deviceBoundOnly, byAccountId: account.id },
        at: now,
      });
    });
    return { ok: true as const };
  }

  /**
   * An account offboarded from this Whombat (EP-07, PK-08): its passkeys go with it, in the caller's transaction,
   * each a signed `passkey.removed` with `byAccountId: null`.
   */
  async removeForAccount(
    tx: Tx,
    accountId: string,
    actorAccountId: string | null,
    at: Date,
  ): Promise<number> {
    await tx.execute(passkeysLock(accountId));
    const rows = await tx
      .update(appliancePasskeys)
      .set({ removedAt: at, removedByAccountId: actorAccountId })
      .where(and(eq(appliancePasskeys.accountId, accountId), isNull(appliancePasskeys.removedAt)))
      .returning();
    await removeBackupKeysOfAccount(tx, accountId);
    for (const row of rows)
      await appendApplianceEvent(tx, this.services.custody, {
        type: 'passkey.removed',
        actorAccountId,
        endpointId: null,
        payload: { credentialId: row.id, accountId, byAccountId: null, synced: row.backupEligible },
        at,
      });
    return rows.length;
  }
}

/** The session ops of the passkeys that open this Whombat (`passkey.*`, `passkeys.*`), and joining with one. */
type Context = { trust: TrustService; session: SessionScope | null; principal: SessionPrincipal };
type InputOf<K extends 'registerBegin' | 'register' | 'link' | 'remove'> = Parameters<PasskeyService[K]>[2];
export const PASSKEY_SESSION_HANDLERS = {
  'enroll.passkey': (c: Context, input: Parameters<PasskeyService['enroll']>[1]) => {
    const { peerId, publicKey } = c.principal;
    return c.trust.passkeys.enroll({ peerId, publicKey }, input, c.session?.transport);
  },
  'passkey.register.begin': (c: Context, input: InputOf<'registerBegin'>) =>
    c.trust.passkeys.registerBegin(c.principal, c.session, input),
  'passkey.register': (c: Context, input: InputOf<'register'>) =>
    c.trust.passkeys.register(c.principal, c.session, input),
  'passkey.link': (c: Context, input: InputOf<'link'>) =>
    c.trust.passkeys.link(c.principal, c.session, input),
  'passkeys.list': (c: Context) => c.trust.passkeys.list(c.principal),
  'passkey.remove': (c: Context, input: InputOf<'remove'>) =>
    c.trust.passkeys.remove(c.principal, c.session, input),
  'passkeys.policy': (c: Context, input: { deviceBoundOnly: boolean }) =>
    c.trust.passkeys.setPolicy(c.principal, input),
  // The touch before one is added or removed (PK-15).
  'passkey.confirm.begin': (c: Context, input: Parameters<PasskeyChangeService['begin']>[2]) =>
    c.trust.passkeyChanges.begin(c.principal, c.session, input),
  'passkey.confirm': (c: Context, input: Parameters<PasskeyChangeService['confirm']>[2]) =>
    c.trust.passkeyChanges.confirm(c.principal, c.session, input),
} as const;
