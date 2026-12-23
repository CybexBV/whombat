/**
 * Box passkeys (docs/decisions/own-address.md; contracts 4.3 `session/box-passkeys.ts`): passkeys whose relying party is
 * the box's own host, so no page Cybex serves can use them. They live beside the hosted RP's in `appliance_passkeys`
 * (`rp_id` set, `user_handle` the account's box handle) and open the box the same way.
 *
 * - `boxPasskey.register.begin {}` / `.register {nonce, response, name}` (the person, on the own address or in the
 *   Android app): the box's own nonce for this session, the RP ID, the account's 32-byte user handle (one per account per
 *   box, so two people's passkeys in one browser don't replace each other), the box's name, and a challenge bound to the
 *   nonce, this box and its host.
 * - `boxPasskey.enroll.begin {}` / `.enroll {nonce, response, endpoint}` (any session): a join bound to the new device's
 *   key (`passkeyEnrollChallenge` with this session's PeerId). Every failed check is one answer, `passkey_invalid`.
 * - The step-up on the box's own page (`stepUpOptions`, `confirm`): remote help asks for one of these there, as it asks
 *   for a hosted passkey in the apps (docs/decisions/remote-help.md).
 *
 * Your passkey (`personal-passkeys.ts`, RP ID `whombat.app`) opens the box at these same places: the join's begin names
 * its RP ID beside the host's, a join takes either, and a step-up asks for your passkey when the person has one here.
 *
 * Origins: the box's own address and the Android release app's. Once a box passkey is added or removed, and at start,
 * the box declares the person's full set (their box passkeys and their own passkeys, never a member's) to control
 * (`kit.credentials.declare`), retried until control acknowledges it, so control keeps the backup envelopes of exactly
 * these.
 *
 * After a rename or a move the box answers at two hosts for a while (the current one and the one it is leaving). A
 * session's RP is the host it arrived at: sign-in, joins and step-ups work at either with that host's passkeys, new
 * passkeys are made only at the current host (`address_moved` at the other), and when a host stops being served its
 * passkeys are removed (`dropHosts`), which shrinks the declared set.
 */
import { randomBytes } from 'node:crypto';
import {
  boxPasskeyOrigins,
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
  BOX_PASSKEY_TIMEOUT_MS,
  type BoxPasskeyFailedInput,
  boxPasskeyRegisterChallengeBase64url,
  HOSTED_APP_RP_ID,
  PASSKEYS_PER_ACCOUNT_MAX,
  type PasskeySummary,
  PERSONAL_PASSKEY_RP_ID,
  passkeyEnrollChallengeBase64url,
  type WebAuthnAuthenticationResponse,
  type WebAuthnRegistrationResponse,
  type WebAuthnRequestOptions,
} from '@whombat/protocol/session';
import { and, desc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import { appliancePasskeys, applianceState, boxPasskeyUsers } from '../db/schema/index';
import type { EndpointPlatform } from '../db/schema/managed';
import { dbWrite } from '../db/writes';
import { ApiError } from '../lib/errors';
import type { Services } from '../services';
import { appendApplianceEvent } from './audit';
import { clearSkippedBackupEnvelopes, onBackupKeyRedeclare, ownNameOf, relockSoon } from './backup-key';
import { removeBackupKeysOf } from './backup-key-store';
import type { SessionScope } from './claim';
import { arrivalHost, type SessionTransport } from './direct/transport';
import {
  classifyPasskeyErrorReason,
  logPasskeyRefusal,
  markPasskeyRefusalLogged,
  type PasskeyCeremonyOp,
  type PasskeyCeremonyResponse,
  type PasskeyRefusalKind,
  type PasskeyRefusalReason,
} from './passkey-refusal-log';
import { type PasskeyRow, passkeyInvalid } from './passkeys';
import { isPersonalPasskey, PersonalPasskeyRefused } from './personal-passkeys';
import { linkRuns } from './policy';
import { ManagerCallError, type ManagerPort, managerUnreachable } from './ports';
import type { StepUpPasskeys } from './remote-help';
import { SECURITY_NOTICES } from './security-push';
import { type Identity, requireEnrolled, type SessionPrincipal } from './trust';
import type { TrustService } from './trust-service';

const STATE_ID = 1;
const BEGIN_TTL_MS = 300_000;
/** A declaration control didn't take is tried again after this, doubling up to `DECLARE_RETRY_MAX_MS`. */
const DECLARE_RETRY_MS = 60_000;
const DECLARE_RETRY_MAX_MS = 30 * 60_000;

/** A live box-passkey begin of one session: its nonce, used once. */
export interface BoxPasskeyBegin {
  nonce: string;
  rpId: string;
  expiresAt: Date;
  /** Registration only: whose and from which device. */
  accountId?: string;
  endpointId?: string;
}

/** Thrown inside verification: answered as `passkey_invalid` (the reason stays in the log). */
class Refused extends Error {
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

const passkeyLimit = () =>
  new ApiError(
    'conflict',
    `You already have ${PASSKEYS_PER_ACCOUNT_MAX} passkeys on this Whombat. Remove one first.`,
    { details: { code: 'passkey_limit' } },
  );
/** A new passkey asked for at the host the box is leaving: they are made only at its current host. */
export const addressMoved = (host: string) =>
  new ApiError('conflict', `Your Whombat’s address is now ${host}. Add a passkey there.`, {
    details: { code: 'address_moved', host },
  });
const passkeyNotAllowed = () =>
  new ApiError(
    'not_allowed',
    'This Whombat accepts only passkeys that stay on one device, and this one can sync to other devices.',
    { details: { code: 'passkey_not_allowed' } },
  );

export class BoxPasskeyService {
  private readonly failures: PasskeyFailureWindow;
  private declaring: Promise<void> | null = null;
  /** The set may have changed while a declaration was on its way: one more goes once it is done. */
  private declareAgain = false;
  private declareAgainForce = false;
  private retry: NodeJS.Timeout | null = null;
  private retryMs = DECLARE_RETRY_MS;

  constructor(
    private readonly services: Services,
    private readonly trust: TrustService,
    private readonly manager: ManagerPort,
  ) {
    this.failures = new PasskeyFailureWindow({ now: () => this.now().getTime() });
    onBackupKeyRedeclare(services, () => this.declareSoon({ force: true }));
  }

  private get db() {
    return this.services.db;
  }

  private now(): Date {
    return this.services.clock();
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

  private refuse<T extends object>(err: T, input: Parameters<BoxPasskeyService['logRefusal']>[0]): T {
    this.logRefusal(input);
    return markPasskeyRefusalLogged(err);
  }

  /**
   * A session's RP: the own-address host it arrived at, else (the apps, the local network) the current host; with the
   * current host beside it. None while the box has no own address.
   */
  private rp(transport: SessionTransport | undefined): { rpId: string; current: string } {
    const current = this.trust.ownAddress?.host();
    if (!current)
      throw new ApiError('unavailable', 'This Whombat has no address of its own yet.', {
        details: { code: 'own_address_unavailable' },
      });
    return { rpId: arrivalHost(transport) ?? current, current };
  }

  /** The origins a box passkey of `rpId` may carry: that host's page and the Android release app. */
  private originsOf(rpId: string): string[] {
    return boxPasskeyOrigins(rpId);
  }

  /** The account's box user handle (32 random bytes, base64url), made the first time. */
  private async userHandle(accountId: string): Promise<string> {
    const made = randomBytes(32).toString('base64url');
    await dbWrite(this.db, (w) =>
      w.insert(boxPasskeyUsers).values({ accountId, userHandle: made }).onConflictDoNothing(),
    );
    const [row] = await this.db
      .select({ handle: boxPasskeyUsers.userHandle })
      .from(boxPasskeyUsers)
      .where(eq(boxPasskeyUsers.accountId, accountId));
    if (!row) throw new Error('box passkey user handle missing');
    return row.handle;
  }

  private async liveIds(accountId: string): Promise<string[]> {
    const rows = await this.db
      .select({ id: appliancePasskeys.id })
      .from(appliancePasskeys)
      .where(and(eq(appliancePasskeys.accountId, accountId), isNull(appliancePasskeys.removedAt)))
      .orderBy(desc(appliancePasskeys.createdAt));
    return rows.map((r) => r.id);
  }

  private async deviceBoundOnly(): Promise<boolean> {
    const [row] = await this.db
      .select({ on: applianceState.passkeysDeviceBoundOnly })
      .from(applianceState)
      .where(eq(applianceState.id, STATE_ID));
    return row?.on ?? false;
  }

  /* Registration ------------------------------------------------------------------------------------------------- */

  async registerBegin(viewer: SessionPrincipal, session: SessionScope | null) {
    const { account, endpoint } = requireEnrolled(viewer);
    if (!session)
      throw this.refuse(new ApiError('bad_request', 'Add a passkey over a session.'), {
        op: 'boxPasskey.register.begin',
        reason: 'no_session',
        fallbackKind: 'box',
        platform: endpoint.platform,
      });
    let rpId: string;
    let current: string;
    try {
      ({ rpId, current } = this.rp(session.transport));
    } catch (err) {
      if (err instanceof ApiError) {
        throw this.refuse(err, {
          op: 'boxPasskey.register.begin',
          reason: 'own_address_unavailable',
          transport: session.transport,
          fallbackKind: 'box',
          platform: endpoint.platform,
        });
      }
      throw err;
    }
    if (rpId !== current)
      throw this.refuse(addressMoved(current), {
        op: 'boxPasskey.register.begin',
        reason: 'address_moved',
        transport: session.transport,
        expectedRpId: rpId,
        fallbackKind: 'box',
        platform: endpoint.platform,
      });
    const ids = await this.liveIds(account.id);
    if (ids.length >= PASSKEYS_PER_ACCOUNT_MAX)
      throw this.refuse(passkeyLimit(), {
        op: 'boxPasskey.register.begin',
        reason: 'passkey_limit',
        transport: session.transport,
        expectedRpId: rpId,
        fallbackKind: 'box',
        platform: endpoint.platform,
      });
    const nonce = randomBytes(32).toString('hex');
    session.boxPasskeyRegister = {
      nonce,
      rpId,
      accountId: account.id,
      endpointId: endpoint.id,
      expiresAt: new Date(this.now().getTime() + BEGIN_TTL_MS),
    };
    // The name the person gave the box; the password manager lists the passkey under it.
    const name = ((await ownNameOf(this.services)) ?? 'Whombat').slice(0, 120);
    return {
      nonce,
      rpId,
      user: {
        id: await this.userHandle(account.id),
        name,
        displayName: `${name} · your Whombat`.slice(0, 160),
      },
      excludeCredentialIds: ids,
      challenge: boxPasskeyRegisterChallengeBase64url({ nonce, appliance: this.trust.appliancePeerId, rpId }),
    };
  }

  async register(
    viewer: SessionPrincipal,
    session: SessionScope | null,
    input: { nonce: string; response: WebAuthnRegistrationResponse; name: string },
  ): Promise<PasskeySummary> {
    const { account, endpoint } = requireEnrolled(viewer);
    const begin = session?.boxPasskeyRegister ?? null;
    if (session) session.boxPasskeyRegister = null;
    const yes = this.trust.passkeyChanges.take(session, { do: 'add' });
    const now = this.now();
    if (
      !begin ||
      begin.nonce !== input.nonce ||
      begin.expiresAt <= now ||
      begin.accountId !== account.id ||
      begin.endpointId !== endpoint.id
    )
      throw this.refuse(passkeyInvalid(), {
        op: 'boxPasskey.register',
        reason: !begin
          ? 'begin_invalid'
          : begin.nonce !== input.nonce
            ? 'nonce_mismatch'
            : begin.expiresAt <= now
              ? 'begin_expired'
              : 'begin_invalid',
        transport: session?.transport,
        response: input.response,
        expectedRpId: begin?.rpId,
        fallbackKind: 'box',
        platform: endpoint.platform,
      });
    let rpId: string;
    let current: string;
    try {
      ({ rpId, current } = this.rp(session?.transport));
    } catch (err) {
      if (err instanceof ApiError) {
        throw this.refuse(err, {
          op: 'boxPasskey.register',
          reason: 'own_address_unavailable',
          transport: session?.transport,
          response: input.response,
          expectedRpId: begin.rpId,
          fallbackKind: 'box',
          platform: endpoint.platform,
        });
      }
      throw err;
    }
    if (rpId !== begin.rpId || rpId !== current)
      throw this.refuse(passkeyInvalid(), {
        op: 'boxPasskey.register',
        reason: rpId !== current ? 'address_moved' : 'rp_id_mismatch',
        transport: session?.transport,
        response: input.response,
        expectedRpId: begin.rpId,
        fallbackKind: 'box',
        platform: endpoint.platform,
      });
    const origins = this.originsOf(rpId);
    let info: VerifiedPasskeyRegistration;
    try {
      info = await verifyPasskeyRegistration({
        response: input.response,
        expectedChallenge: boxPasskeyRegisterChallengeBase64url({
          nonce: begin.nonce,
          appliance: this.trust.appliancePeerId,
          rpId,
        }),
        expectedOrigin: origins,
        expectedRPID: rpId,
      });
    } catch (err) {
      throw this.refuse(passkeyInvalid(), {
        op: 'boxPasskey.register',
        reason: classifyPasskeyErrorReason(err),
        transport: session?.transport,
        response: input.response,
        expectedRpId: rpId,
        fallbackKind: 'box',
        platform: endpoint.platform,
      });
    }
    const backupEligible = info.backupEligible;
    const handle = await this.userHandle(account.id);
    const row = await this.services.pipeline.transactAccount(async (tx) => {
      await this.trust.passkeys.lockForNew(tx, account.id, () =>
        this.refuse(passkeyInvalid(), {
          op: 'boxPasskey.register',
          reason: 'account_inactive',
          transport: session?.transport,
          response: input.response,
          expectedRpId: rpId,
          fallbackKind: 'box',
          platform: endpoint.platform,
        }),
      );
      await this.trust.passkeyChanges.allowNew(tx, yes, {
        accountId: account.id,
        endpointId: endpoint.id,
        at: now,
      });
      if (backupEligible && (await this.deviceBoundOnly()))
        throw this.refuse(passkeyNotAllowed(), {
          op: 'boxPasskey.register',
          reason: 'policy_device_bound_only',
          transport: session?.transport,
          response: input.response,
          expectedRpId: rpId,
          fallbackKind: 'box',
          platform: endpoint.platform,
        });
      const live = await tx
        .select({ id: appliancePasskeys.id })
        .from(appliancePasskeys)
        .where(and(eq(appliancePasskeys.accountId, account.id), isNull(appliancePasskeys.removedAt)));
      if (live.length >= PASSKEYS_PER_ACCOUNT_MAX)
        throw this.refuse(passkeyLimit(), {
          op: 'boxPasskey.register',
          reason: 'passkey_limit',
          transport: session?.transport,
          response: input.response,
          expectedRpId: rpId,
          fallbackKind: 'box',
          platform: endpoint.platform,
        });
      const [inserted] = await tx
        .insert(appliancePasskeys)
        .values({
          id: info.credentialId,
          accountId: account.id,
          name: input.name,
          ownerHandle: null,
          publicKey: Buffer.from(info.publicKey),
          counter: info.counter,
          transports: info.transports,
          backupEligible,
          backedUp: info.backedUp,
          createdByEndpointId: endpoint.id,
          createdAt: now,
          rpId,
          userHandle: handle,
        })
        .onConflictDoNothing()
        .returning();
      if (!inserted)
        throw this.refuse(
          new ApiError('conflict', 'This passkey is already registered on this Whombat.', {
            details: { code: 'passkey_exists' },
          }),
          {
            op: 'boxPasskey.register',
            reason: 'passkey_exists',
            transport: session?.transport,
            response: input.response,
            expectedRpId: rpId,
            fallbackKind: 'box',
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
    this.declareSoon();
    this.trust.ownAddress?.checkAutoCloseSoon();
    void this.trust.push
      ?.security([account.id], `passkey-registered:${row.id}`, SECURITY_NOTICES.passkeyRegistered)
      .catch((err) =>
        this.services.log.warn({ err: String(err) }, 'box passkey: the new-passkey notice was not pushed'),
      );
    return this.trust.passkeys.summary(row, account.name || account.email, viewer);
  }

  /* Joining ------------------------------------------------------------------------------------------------------ */

  /**
   * `boxPasskey.enroll.begin {}`: the box's nonce for this session's join, the host's RP ID, and your passkey's: the
   * same nonce joins with either.
   */
  async enrollBegin(session: SessionScope | null) {
    if (!session)
      throw this.refuse(new ApiError('bad_request', 'Sign in over a session.'), {
        op: 'boxPasskey.enroll.begin',
        reason: 'no_session',
        fallbackKind: 'box',
      });
    let rpId: string;
    try {
      ({ rpId } = this.rp(session.transport));
    } catch (err) {
      if (err instanceof ApiError) {
        throw this.refuse(err, {
          op: 'boxPasskey.enroll.begin',
          reason: 'own_address_unavailable',
          transport: session.transport,
          fallbackKind: 'box',
        });
      }
      throw err;
    }
    const nonce = randomBytes(32).toString('hex');
    session.boxPasskeyEnroll = { nonce, rpId, expiresAt: new Date(this.now().getTime() + BEGIN_TTL_MS) };
    const personalRpId = this.trust.personalPasskeys.rpIdFor(session.transport);
    return { nonce, rpId, timeoutMs: BOX_PASSKEY_TIMEOUT_MS, ...(personalRpId ? { personalRpId } : {}) };
  }

  private recordFailure(peerId: string): void {
    this.failures.record(peerId);
  }

  /**
   * `boxPasskey.enroll {nonce, response, endpoint}`: this session's nonce, the box's RP and origins, user verification,
   * the challenge bound to this session's key, a live box passkey of this host with its user handle (or your passkey,
   * with its own RP ID and origins), a counter that moves, the person's policy, and joins open (`joinsAllowed`). Then
   * this device joins the passkey's account.
   */
  async enroll(
    identity: Identity,
    session: SessionScope | null,
    input: {
      nonce: string;
      response: WebAuthnAuthenticationResponse;
      endpoint: { label: string; platform: EndpointPlatform };
    },
  ) {
    if (this.failures.limited(identity.peerId))
      throw this.refuse(
        new ApiError(
          'rate_limited',
          'Too many passkey attempts from this device. Wait an hour and try again.',
        ),
        {
          op: 'boxPasskey.enroll',
          reason: 'rate_limited',
          transport: session?.transport,
          response: input.response,
          platform: input.endpoint.platform,
        },
      );
    const begin = session?.boxPasskeyEnroll ?? null;
    if (session) session.boxPasskeyEnroll = null;
    const now = this.now();
    let verified: { row: PasskeyRow; newCounter: number; synced: boolean };
    try {
      if (!begin) throw new Refused('not this session’s nonce', 'begin_invalid');
      if (begin.nonce !== input.nonce) throw new Refused('not this session’s nonce', 'nonce_mismatch');
      if (begin.expiresAt <= now) throw new Refused('not this session’s nonce', 'begin_expired');
      if (!(this.trust.ownAddress?.joinsAllowed() ?? false))
        throw new Refused('joins are shut', 'joins_paused');
      verified = await this.verifyAssertion(input.response, begin.rpId, () =>
        passkeyEnrollChallengeBase64url({ nonce: input.nonce, endpoint: identity.peerId }),
      );
    } catch (err) {
      if (!(err instanceof Refused) && !(err instanceof ApiError)) throw err;
      this.recordFailure(identity.peerId);
      throw this.refuse(passkeyInvalid(), {
        op: 'boxPasskey.enroll',
        reason: err instanceof Refused ? err.reason : 'not_allowed',
        transport: session?.transport,
        response: input.response,
        row: err instanceof Refused ? err.row : undefined,
        expectedRpId: begin?.rpId,
        platform: input.endpoint.platform,
      });
    }
    if (verified.synced && (await this.deviceBoundOnly()))
      throw this.refuse(passkeyNotAllowed(), {
        op: 'boxPasskey.enroll',
        reason: 'policy_device_bound_only',
        transport: session?.transport,
        response: input.response,
        row: verified.row,
        platform: input.endpoint.platform,
      });
    const endpointId = await this.services.pipeline.transactAccount(async (tx) => {
      const [row] = await tx
        .select()
        .from(appliancePasskeys)
        .where(eq(appliancePasskeys.id, verified.row.id))
        .for('update');
      const counterOk = passkeyCounterMoved(row?.counter ?? 0, verified.newCounter);
      const raceReason: PasskeyRefusalReason | null =
        !row || row.removedAt
          ? 'removed_credential'
          : !counterOk
            ? 'counter_replay'
            : !(await this.trust.passkeys.accountActive(tx, row.accountId))
              ? 'account_inactive'
              : null;
      if (raceReason || !row) {
        this.recordFailure(identity.peerId);
        throw this.refuse(passkeyInvalid(), {
          op: 'boxPasskey.enroll',
          reason: raceReason ?? 'removed_credential',
          transport: session?.transport,
          response: input.response,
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
    void this.trust.push
      ?.security([verified.row.accountId], `passkey-enrolled:${endpointId}`, SECURITY_NOTICES.passkeyEnrolled)
      .catch((err) => this.services.log.warn({ err: String(err) }, 'box passkey: the notice was not pushed'));
    return this.trust.enrolledOutput(endpointId);
  }

  private async verifyAssertion(
    response: WebAuthnAuthenticationResponse,
    rpId: string,
    challenge: () => string,
  ): Promise<{ row: PasskeyRow; newCounter: number; synced: boolean }> {
    // The current host, or the one the box is leaving until its date: a host it stopped answering at signs in nobody.
    if (!this.trust.ownAddress?.servesHost(rpId))
      throw new Refused('the box doesn’t answer at that host', 'host_not_served');
    if (response.id !== response.rawId) throw new Refused('id and rawId differ', 'id_mismatch');
    const handle = response.response.userHandle;
    if (!handle) throw new Refused('no user handle', 'missing_user_handle');
    const [row] = await this.db.select().from(appliancePasskeys).where(eq(appliancePasskeys.id, response.id));
    if (!row) throw new Refused('unknown or removed credential', 'unknown_credential', null);
    if (row.removedAt) throw new Refused('unknown or removed credential', 'removed_credential', row);
    if (isPersonalPasskey(row))
      try {
        return await this.trust.personalPasskeys.verifyAssertion(row, response, challenge);
      } catch (err) {
        if (err instanceof PersonalPasskeyRefused)
          throw new Refused(`your passkey: ${err.message}`, err.reason, row);
        throw err;
      }
    // Only a passkey made for this box's own host: one under the hosted app's RP never joins here.
    if (row.rpId !== rpId) throw new Refused('not a box passkey of this host', 'rp_id_mismatch', row);
    if (!row.userHandle || handle !== row.userHandle)
      throw new Refused('not a box passkey of this host', 'user_handle_mismatch', row);
    if (!(await this.trust.passkeys.accountActive(this.db, row.accountId)))
      throw new Refused('account gone or disabled', 'account_inactive', row);
    let info: VerifiedPasskeyAssertion;
    try {
      info = await verifyPasskeyAssertion({
        response,
        expectedChallenge: challenge,
        expectedOrigin: this.originsOf(rpId),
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
      throw new Refused(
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

  /* Step-up: confirming a choice with a box passkey on the box's own page (remote help) --------------------------- */

  /**
   * The step-up at one host (the one a session arrived at; the current host when it came another way), for remote help.
   */
  at(transport: SessionTransport | undefined): StepUpPasskeys {
    const host = arrivalHost(transport) ?? undefined;
    const personalRpId = this.trust.personalPasskeys.rpIdFor(transport) ?? PERSONAL_PASSKEY_RP_ID;
    return {
      hasPasskey: (accountId) => this.hasPasskey(accountId, host, personalRpId),
      hasOtherPasskey: (accountId) => this.hasOtherPasskey(accountId, host, personalRpId),
      stepUpOptions: (accountId, challenge) => this.stepUpOptions(accountId, challenge, host, personalRpId),
      confirm: (accountId, response, challenge, confirmTransport) =>
        this.confirm(accountId, response, challenge, host, confirmTransport ?? transport),
    };
  }

  /**
   * What a step-up asks for: the account's personal passkeys matching the page's RP ID (`app.whombat.com` on
   * app.whombat.com, `whombat.app` on the box's own page), else (on the box's own page) its live box passkeys for
   * that host. None while the box has no address of its own or doesn't answer at that host.
   */
  private async stepUpRows(accountId: string, at?: string, personalRpId: string = PERSONAL_PASSKEY_RP_ID) {
    const host = at ?? this.trust.ownAddress?.host();
    if (!host || !this.trust.ownAddress?.servesHost(host)) return { rpId: null, rows: [] };
    const personal = await this.trust.personalPasskeys.liveRows(accountId, personalRpId);
    if (personal.length) return { rpId: personalRpId, rows: personal };
    // A page on app.whombat.com cannot request box-host-scoped passkeys.
    if (personalRpId === HOSTED_APP_RP_ID) return { rpId: null, rows: [] };
    const rows = await this.db
      .select({ id: appliancePasskeys.id, transports: appliancePasskeys.transports })
      .from(appliancePasskeys)
      .where(
        and(
          eq(appliancePasskeys.accountId, accountId),
          isNull(appliancePasskeys.removedAt),
          eq(appliancePasskeys.rpId, host),
        ),
      )
      .orderBy(desc(appliancePasskeys.createdAt))
      .limit(PASSKEYS_PER_ACCOUNT_MAX);
    return { rpId: host, rows };
  }

  /** Whether the account has a live box passkey of this host or its own passkey (then a step-up there needs one). */
  async hasPasskey(accountId: string, host?: string, personalRpId?: string): Promise<boolean> {
    return (await this.stepUpRows(accountId, host, personalRpId)).rows.length > 0;
  }

  /**
   * Whether the account protects this box with a live passkey scoped to the other browser origin (`whombat.app` or
   * box-host when on `app.whombat.com`, or `app.whombat.com` when on the box's own page), so remote help refuses a
   * silent dialog-only downgrade in both directions.
   */
  async hasOtherPasskey(accountId: string, at?: string, personalRpId?: string): Promise<boolean> {
    if (personalRpId === HOSTED_APP_RP_ID) {
      return (await this.stepUpRows(accountId, at, PERSONAL_PASSKEY_RP_ID)).rows.length > 0;
    }
    if (personalRpId === PERSONAL_PASSKEY_RP_ID) {
      const [row] = await this.db
        .select({ id: appliancePasskeys.id })
        .from(appliancePasskeys)
        .where(and(eq(appliancePasskeys.accountId, accountId), isNull(appliancePasskeys.removedAt)))
        .limit(1);
      return row !== undefined;
    }
    return false;
  }

  /** What `navigator.credentials.get` needs to confirm `challenge` with one of them, or null when it has none. */
  async stepUpOptions(
    accountId: string,
    challenge: string,
    at?: string,
    personalRpId?: string,
  ): Promise<WebAuthnRequestOptions | null> {
    const { rpId, rows } = await this.stepUpRows(accountId, at, personalRpId);
    if (!rpId) return null;
    return buildStepUpOptions({ challenge, rpId, credentials: rows, timeout: BOX_PASSKEY_TIMEOUT_MS });
  }

  /** Step-up confirmation for a specific ceremony op (so failures log under that op, not remote help). */
  confirmFor(
    accountId: string,
    response: WebAuthnAuthenticationResponse,
    challenge: () => string,
    transport: SessionTransport | undefined,
    op: PasskeyCeremonyOp,
  ): Promise<boolean> {
    return this.confirm(accountId, response, challenge, arrivalHost(transport) ?? undefined, transport, op);
  }

  /** A step-up before the person's passkeys change (PK-15), on the box's own page: all of `confirm` but the policy. */
  confirmChange(
    accountId: string,
    response: WebAuthnAuthenticationResponse,
    challenge: () => string,
    transport: SessionTransport | undefined,
  ): Promise<boolean> {
    const host = arrivalHost(transport) ?? undefined;
    return this.confirm(accountId, response, challenge, host, transport, 'passkey.confirm', true);
  }

  /**
   * A step-up with a box passkey or the person's own: the assertion confirms `challenge` with a live passkey of
   * `accountId` itself, with every check of a join (this host or your passkey's RP, their origins, user verification,
   * the user handle), the person's policy, and a counter that moves; the counter and the last use are kept. False for
   * every failure (the reason is logged), never an oracle. `evenSynced`: the policy doesn't count.
   */
  async confirm(
    accountId: string,
    response: WebAuthnAuthenticationResponse,
    challenge: () => string,
    at?: string,
    transport?: SessionTransport,
    op: PasskeyCeremonyOp = 'remoteHelp.start',
    evenSynced = false,
  ): Promise<boolean> {
    const host = at ?? this.trust.ownAddress?.host();
    let verified: { row: PasskeyRow; newCounter: number; synced: boolean };
    try {
      if (!host) throw new Refused('no address of its own', 'own_address_unavailable');
      verified = await this.verifyAssertion(response, host, challenge);
      if (verified.row.accountId !== accountId)
        throw new Refused('another account’s passkey', 'wrong_account', verified.row);
      if (verified.synced && !evenSynced && (await this.deviceBoundOnly()))
        throw new Refused('synced under the policy', 'policy_device_bound_only', verified.row);
    } catch (err) {
      if (!(err instanceof Refused) && !(err instanceof ApiError)) throw err;
      this.logRefusal({
        op,
        reason: err instanceof Refused ? err.reason : 'not_allowed',
        transport,
        response,
        row: err instanceof Refused ? err.row : undefined,
        expectedRpId: host,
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

  /* The hosts the box answers at -------------------------------------------------------------------------------- */

  /**
   * The box stopped answering at `hosts` (the leaving host's date came, or a name in between was replaced): their
   * passkeys can't sign anyone in any more, so they are removed as if their owner removed them (each a signed
   * `passkey.removed` with `byAccountId: null`, the backup key they gave going with them) and the smaller set is
   * declared, so control drops their envelopes. The number removed.
   */
  async dropHosts(hosts: readonly string[]): Promise<number> {
    if (!hosts.length) return 0;
    const now = this.now();
    const removed = await this.services.pipeline.transactAccount(async (tx) => {
      const rows = await tx
        .update(appliancePasskeys)
        .set({ removedAt: now, removedByAccountId: null })
        .where(and(inArray(appliancePasskeys.rpId, [...hosts]), isNull(appliancePasskeys.removedAt)))
        .returning();
      for (const row of rows) {
        await removeBackupKeysOf(tx, row.id);
        await appendApplianceEvent(tx, this.services.custody, {
          type: 'passkey.removed',
          actorAccountId: null,
          endpointId: null,
          payload: {
            credentialId: row.id,
            accountId: row.accountId,
            byAccountId: null,
            synced: row.backupEligible,
          },
          at: now,
        });
      }
      return rows.length;
    });
    if (removed) {
      this.services.log.info({ removed }, 'box passkeys: removed those of an address the box left');
      this.declareSoon();
      this.trust.ownAddress?.checkAutoCloseSoon();
    }
    return removed;
  }

  /**
   * Whether some device has box passkeys only for `leaving` and none for `current`: a passkey counts for the device that
   * made it, and one whose maker is unknown counts on its own.
   */
  async onlyAt(leaving: string, current: string): Promise<boolean> {
    const rows = await this.db
      .select({ rpId: appliancePasskeys.rpId, by: appliancePasskeys.createdByEndpointId })
      .from(appliancePasskeys)
      .where(and(isNull(appliancePasskeys.removedAt), inArray(appliancePasskeys.rpId, [leaving, current])));
    const moved = new Set(rows.filter((r) => r.rpId === current && r.by).map((r) => r.by));
    return rows.some((r) => r.rpId === leaving && (!r.by || !moved.has(r.by)));
  }

  /* Declaring them to control ------------------------------------------------------------------------------------ */

  /**
   * The person's live box passkeys and own passkeys, credential ids sorted: the ones whose touch can give this box its
   * backup key. A member's are never in it (their passkeys arm nothing here).
   */
  async declaredSet(): Promise<string[]> {
    const person = await this.trust.personAccountId(this.db);
    if (!person) return [];
    const rows = await this.db
      .select({ id: appliancePasskeys.id })
      .from(appliancePasskeys)
      .where(
        and(
          isNotNull(appliancePasskeys.rpId),
          isNull(appliancePasskeys.removedAt),
          eq(appliancePasskeys.accountId, person),
        ),
      );
    return rows.map((r) => r.id).sort();
  }

  private stopped = false;

  /**
   * Declares the set now (and again later while control can't take it). One at a time; a call while one is on its way
   * sends again after it, so a passkey removed meanwhile never stays declared.
   */
  declareSoon(options: { force?: boolean } = {}): void {
    if (this.stopped) return;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    if (this.declaring) {
      this.declareAgain = true;
      if (options.force) this.declareAgainForce = true;
      return;
    }
    this.declaring = this.declare(options)
      .then((outcome) => {
        if (this.stopped) return;
        if (outcome === 'done') {
          this.retryMs = DECLARE_RETRY_MS;
          return;
        }
        this.retry = setTimeout(() => this.declareSoon(options), this.retryMs);
        this.retry.unref?.();
        this.retryMs = Math.min(this.retryMs * 2, DECLARE_RETRY_MAX_MS);
      })
      .catch((err) => this.services.log.warn({ err: String(err) }, 'box passkeys: not declared'))
      .finally(() => {
        this.declaring = null;
        if (this.stopped || !this.declareAgain) return;
        const nextForce = this.declareAgainForce;
        this.declareAgain = false;
        this.declareAgainForce = false;
        this.declareSoon(nextForce ? { force: true } : {});
      });
  }

  /** Stops retrying (the runtime's close). */
  stop(): void {
    this.stopped = true;
    this.declareAgain = false;
    this.declareAgainForce = false;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
  }

  /** Waits for a running declaration and the one queued behind it (tests). */
  async settled(): Promise<void> {
    while (this.declaring) await this.declaring;
  }

  /**
   * Sends the full set when it differs from what control last acknowledged (or when forced after Control skipped a
   * declarable credential). Only a box linked to an account: control keeps envelopes for linked boxes alone
   * (`device_unlinked` otherwise, then the link declares), and only while Whombat Link runs.
   */
  async declare(options: { force?: boolean } = {}): Promise<'done' | 'later'> {
    const send = this.manager.kitCredentials?.bind(this.manager);
    if (!send || !linkRuns(this.services)) return 'done';
    const [state] = await this.db
      .select({ linkedAt: applianceState.accountLinkedAt, declared: applianceState.kitDeclaredIds })
      .from(applianceState)
      .where(eq(applianceState.id, STATE_ID));
    const ids = await this.declaredSet();
    if (!state?.linkedAt && !ids.length) return 'done';
    if (!options.force && state?.declared && state.declared.join(',') === ids.join(',')) return 'done';
    try {
      await send({ credentialIds: ids });
    } catch (err) {
      if (err instanceof ManagerCallError && /\bdevice_unlinked\b/.test(`${err.code} ${err.message}`))
        return 'done';
      if (err instanceof ManagerCallError && (err.status === 404 || err.status === 501)) return 'done';
      if (!managerUnreachable(err))
        this.services.log.warn({ err: String(err) }, 'box passkeys: control didn’t take the set');
      return 'later';
    }
    await dbWrite(this.db, (w) =>
      w
        .update(applianceState)
        .set({ kitDeclaredIds: ids, kitDeclaredAt: this.now() })
        .where(eq(applianceState.id, STATE_ID)),
    );
    // Control keeps a passkey's backup kit only once it was declared: clear skip backoff and push now, not with the
    // job's next retry minutes later.
    clearSkippedBackupEnvelopes(this.services);
    relockSoon(this.services);
    return 'done';
  }
}

/** The session ops (`boxPasskey.*`). */
export const BOX_PASSKEY_SESSION_HANDLERS = {
  'boxPasskey.enroll.begin': (c: { trust: TrustService; session: SessionScope | null }) =>
    c.trust.boxPasskeys.enrollBegin(c.session),
  'boxPasskey.enroll': (
    c: { trust: TrustService; session: SessionScope | null; principal: SessionPrincipal },
    input: Parameters<BoxPasskeyService['enroll']>[2],
  ) =>
    c.trust.boxPasskeys.enroll(
      { peerId: c.principal.peerId, publicKey: c.principal.publicKey },
      c.session,
      input,
    ),
  'boxPasskey.register.begin': (c: {
    trust: TrustService;
    session: SessionScope | null;
    principal: SessionPrincipal;
  }) => c.trust.boxPasskeys.registerBegin(c.principal, c.session),
  'boxPasskey.register': (
    c: { trust: TrustService; session: SessionScope | null; principal: SessionPrincipal },
    input: Parameters<BoxPasskeyService['register']>[2],
  ) => c.trust.boxPasskeys.register(c.principal, c.session, input),
  'boxPasskey.failed': async (
    c: { services: Services; principal: SessionPrincipal },
    input: BoxPasskeyFailedInput,
  ) => {
    requireEnrolled(c.principal);
    c.services.log.warn(
      {
        stage: input.stage,
        code: input.code,
        name: input.name,
        detail: input.detail,
        peer: c.principal.peerId,
      },
      'box passkey: making one failed on the page',
    );
    return { ok: true as const };
  },
} as const;
