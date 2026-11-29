/** The recovery kit (`recovery.kit.*`) and enrolment with it (`recovery.enroll`). */

import { randomBytes } from 'node:crypto';
import {
  RECOVERY_ENROLL_PURPOSE,
  RECOVERY_KIT_CONFIRM_PURPOSE,
  RECOVERY_ROTATE_PURPOSE,
  type RecoveryKitConfirmation,
  type RecoveryRotation,
  type RecoveryStatement,
  recoverySigningBytes,
} from '@whombat/protocol/session';
import { and, eq, sql } from 'drizzle-orm';
import type { Tx } from '../db/client';
import {
  type ApplianceStateRow,
  accounts,
  applianceEvents,
  applianceState,
  applianceStateColumns,
  type EndpointPlatform,
} from '../db/schema/index';
import { conflict, forbidden } from '../lib/errors';
import { sha256 } from '../lib/secrets';
import { personAccountId } from '../read/principals';
import type { Services } from '../services';
import { appendApplianceEvent, localId } from './audit';
import { verifyEd25519Strict } from './identity';
import { SECURITY_NOTICES, type SecurityNotice } from './security-push';
import {
  type AccountRow,
  type EndpointRow,
  type Identity,
  KIT_CHALLENGE_TTL_MS,
  RECOVERY_SKEW_MS,
  requireEnrolled,
  type SessionPrincipal,
} from './trust';
import { STATE_ID, trustError } from './trust-base';
import { TrustPairing } from './trust-pairing';

export abstract class TrustRecovery extends TrustPairing {
  /**
   * `recovery.kit.register` (CT-45): the person's client made a recovery key; while the appliance has **no** recovery
   * key yet, its public half becomes the pending key, and this account the kit's once the kit is confirmed.
   * Replacing an existing key is `recovery.kit.rotate` (signed by the current key): `recovery_key_exists`.
   */
  async kitRegister(viewer: SessionPrincipal, input: { recoveryPublicKey: string }) {
    const { endpoint, account } = requireEnrolled(viewer);
    return this.pendKit(endpoint, account, input.recoveryPublicKey, (state) => {
      if (state.recoveryPublicKey)
        throw trustError(
          'conflict',
          'This appliance already has a recovery key. Replace it with the current recovery kit (rotate).',
          'recovery_key_exists',
        );
    });
  }

  /**
   * `recovery.kit.rotate` (CT-45, MA-19a): replaces the recovery key only with the current key's signature over
   * `RecoveryRotation{purpose, appliance, newRecoveryPublicKey}`. The new key is pending until its kit is confirmed
   * (the current key keeps working until then); the rotating account becomes the kit's; the person is notified.
   */
  async kitRotate(
    viewer: SessionPrincipal,
    input: { newRecoveryPublicKey: string; currentKeySignature: string },
  ) {
    const { endpoint, account } = requireEnrolled(viewer);
    return this.pendKit(endpoint, account, input.newRecoveryPublicKey, (state) => {
      if (!state.recoveryPublicKey)
        throw trustError(
          'forbidden',
          'This appliance has no recovery key to replace.',
          'recovery_key_missing',
        );
      const rotation: RecoveryRotation = {
        purpose: RECOVERY_ROTATE_PURPOSE,
        appliance: this.appliancePeerId,
        newRecoveryPublicKey: input.newRecoveryPublicKey,
      };
      if (
        !verifyEd25519Strict(
          input.currentKeySignature,
          recoverySigningBytes(rotation),
          state.recoveryPublicKey,
        )
      )
        throw trustError(
          'forbidden',
          'That isn’t signed by this appliance’s current recovery kit.',
          'recovery_rotation_invalid',
        );
    });
  }

  /** Stores a pending recovery key and its confirmation challenge (register or rotate), signed and announced. */
  private async pendKit(
    endpoint: EndpointRow,
    account: AccountRow,
    publicKey: string,
    check: (state: ApplianceStateRow) => void,
  ) {
    const now = this.now();
    const kitId = localId('kit');
    const challenge = randomBytes(16).toString('hex');
    const expiresAt = new Date(now.getTime() + KIT_CHALLENGE_TTL_MS);
    const rotation = await this.services.pipeline.transactAccount(async (tx) => {
      await this.state(tx);
      const [state] = await tx
        .select(applianceStateColumns)
        .from(applianceState)
        .where(eq(applianceState.id, STATE_ID))
        .for('update');
      if (!state) throw new Error('appliance state missing');
      check(state);
      await tx
        .update(applianceState)
        .set({
          recoveryPendingPublicKey: publicKey,
          recoveryPendingOwnerAccountId: account.id,
          recoveryKitId: kitId,
          recoveryChallenge: challenge,
          recoveryChallengeExpiresAt: expiresAt,
          updatedAt: now,
        })
        .where(eq(applianceState.id, STATE_ID));
      const rotation = state.recoveryPublicKey !== null;
      await appendApplianceEvent(tx, this.services.custody, {
        type: 'recovery.enrolled',
        actorAccountId: account.id,
        endpointId: endpoint.id,
        payload: { kitId, publicKey, rotation, pending: true },
        at: now,
      });
      return rotation;
    });
    // One subject for the kit's begin and confirm: the confirm's notification replaces this one on the phone.
    await this.notifyPerson(
      `recovery:${kitId}`,
      rotation ? SECURITY_NOTICES.recoveryRotating : SECURITY_NOTICES.recoveryStarted,
    );
    return { kitId, challenge, expiresAt: expiresAt.toISOString() };
  }

  /**
   * The person hears about a change of the recovery authority (MA-19a): the signed appliance event is the record, and
   * each of their endpoints with a push handle gets a `security` push saying what changed.
   */
  private async notifyPerson(what: string, notice: SecurityNotice): Promise<void> {
    try {
      const person = await this.personAccountId();
      if (person) await this.push?.security([person], what, notice);
    } catch (err) {
      this.services.log.warn({ err: String(err) }, 'the person was not notified of a recovery change');
    }
  }

  /** The person's account: the one that claimed the box (one-person.md OP-S02); null before the claim. */
  personAccountId(tx: Tx | Services['db'] = this.db): Promise<string | null> {
    return personAccountId(tx);
  }

  /**
   * `recovery.kit.confirm`: the pending kit's recovery key signed the confirmation, so the saved kit works (MA-04 §4):
   * the pending key becomes the recovery key, and the account that registered or rotated it the kit's (CT-45).
   */
  async kitConfirm(viewer: SessionPrincipal, input: { kitId: string; signature: string }) {
    const { endpoint, account } = requireEnrolled(viewer);
    const now = this.now();
    const replaced = await this.services.pipeline.transactAccount(async (tx) => {
      const [state] = await tx
        .select(applianceStateColumns)
        .from(applianceState)
        .where(eq(applianceState.id, STATE_ID))
        .for('update');
      if (!state?.recoveryPendingPublicKey || !state.recoveryChallenge || state.recoveryKitId !== input.kitId)
        throw conflict('Register the recovery kit again.');
      if (!state.recoveryChallengeExpiresAt || state.recoveryChallengeExpiresAt <= now)
        throw trustError('expired', 'The confirmation expired. Register the recovery kit again.');
      const kitOwner = state.recoveryPendingOwnerAccountId;
      const [kitOwnerRow] = kitOwner ? await tx.select().from(accounts).where(eq(accounts.id, kitOwner)) : [];
      if (!kitOwnerRow)
        throw trustError(
          'forbidden',
          'The account that set up this kit is gone. Set up the recovery kit again.',
          'recovery_not_owner',
        );
      const confirmation: RecoveryKitConfirmation = {
        purpose: RECOVERY_KIT_CONFIRM_PURPOSE,
        appliance: this.appliancePeerId,
        kitId: input.kitId,
        challenge: state.recoveryChallenge,
      };
      if (
        !verifyEd25519Strict(
          input.signature,
          recoverySigningBytes(confirmation),
          state.recoveryPendingPublicKey,
        )
      )
        throw trustError(
          'forbidden',
          'That isn’t the recovery key this appliance knows. Check the kit you saved.',
          'recovery_signature_invalid',
        );
      await tx
        .update(applianceState)
        .set({
          recoveryPublicKey: state.recoveryPendingPublicKey,
          recoveryOwnerAccountId: kitOwnerRow.id,
          recoveryEnrolledAt: now,
          recoveryKitVerifiedAt: now,
          recoveryPendingPublicKey: null,
          recoveryPendingOwnerAccountId: null,
          recoveryChallenge: null,
          recoveryChallengeExpiresAt: null,
          updatedAt: now,
        })
        .where(eq(applianceState.id, STATE_ID));
      await appendApplianceEvent(tx, this.services.custody, {
        type: 'recovery.kit_verified',
        actorAccountId: account.id,
        endpointId: endpoint.id,
        payload: {
          kitId: input.kitId,
          publicKey: state.recoveryPendingPublicKey,
          kitOwnerAccountId: kitOwnerRow.id,
          replaced: state.recoveryPublicKey !== null,
        },
        at: now,
      });
      return state.recoveryPublicKey !== null;
    });
    await this.notifyPerson(
      `recovery:${input.kitId}`,
      replaced ? SECURITY_NOTICES.recoveryRotated : SECURITY_NOTICES.recoveryRegistered,
    );
    return { confirmed: true as const, confirmedAt: now.toISOString() };
  }

  /**
   * `recovery.enroll`: a statement signed by the recovery key, bound to this appliance, this session's endpoint key
   * and the account it recovers, fresh (±5 minutes) and used once, enrolls the endpoint for that account
   * (MA-04 §5c). The statement is the contract's `RecoveryStatement`, signed over its canonical JSON.
   */
  async recoveryEnroll(
    identity: Identity,
    input: {
      statement: RecoveryStatement;
      signature: string;
      endpoint: { label: string; platform: EndpointPlatform };
    },
  ) {
    const now = this.now();
    const { statement } = input;
    if (statement.purpose !== RECOVERY_ENROLL_PURPOSE) throw forbidden('That isn’t a recovery statement.');
    if (statement.appliance !== this.appliancePeerId)
      throw forbidden('That recovery statement is for another appliance.');
    if (statement.endpoint !== identity.peerId)
      throw forbidden('That recovery statement is for another device key.');
    if (Math.abs(now.getTime() - new Date(statement.issuedAt).getTime()) > RECOVERY_SKEW_MS)
      throw trustError(
        'expired',
        'The recovery statement is too old. Sign a new one (check the clock).',
        'recovery_statement_expired',
      );
    const state = await this.state();
    // A registered kit that was never confirmed recovers nothing (CT-45: `recovery_kit_unverified`); no kit at all
    // is `recovery_key_missing`.
    if (!state.recoveryPublicKey && state.recoveryPendingPublicKey)
      throw trustError(
        'forbidden',
        'The recovery kit was never confirmed, so it can’t add devices.',
        'recovery_kit_unverified',
      );
    if (!state.recoveryPublicKey)
      throw trustError('forbidden', 'This appliance has no recovery key.', 'recovery_key_missing');
    // Only a confirmed kit recovers (MA-19a), and only into the kit's account (CT-45).
    if (!state.recoveryKitVerifiedAt)
      throw trustError(
        'forbidden',
        'The recovery kit was never confirmed, so it can’t add devices.',
        'recovery_kit_unverified',
      );
    if (!verifyEd25519Strict(input.signature, recoverySigningBytes(statement), state.recoveryPublicKey))
      throw trustError(
        'forbidden',
        'The recovery signature doesn’t match this appliance’s recovery key.',
        'recovery_signature_invalid',
      );
    const statementHash = sha256(`${statement.nonce}\u0000${statement.endpoint}`);
    const endpointId = await this.services.pipeline.transactAccount(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('whombat/recovery'))`);
      const [used] = await tx
        .select({ seq: applianceEvents.seq })
        .from(applianceEvents)
        .where(
          and(
            eq(applianceEvents.type, 'recovery.used'),
            sql`${applianceEvents.payload}->>'statementHash' = ${statementHash}`,
          ),
        );
      if (used)
        throw trustError('conflict', 'This recovery statement was already used.', 'recovery_statement_used');
      // The kit's account, re-read under the lock (a rotation may have happened meanwhile).
      const [current] = await tx
        .select({ owner: applianceState.recoveryOwnerAccountId, key: applianceState.recoveryPublicKey })
        .from(applianceState)
        .where(eq(applianceState.id, STATE_ID));
      if (current?.key !== state.recoveryPublicKey)
        throw trustError(
          'forbidden',
          'The recovery signature doesn’t match this appliance’s recovery key.',
          'recovery_signature_invalid',
        );
      if (!current?.owner || statement.accountId !== current.owner)
        throw trustError(
          'forbidden',
          'A recovery kit adds devices only to the account that set it up.',
          'recovery_not_kit_owner',
        );
      const [account] = await tx.select().from(accounts).where(eq(accounts.id, statement.accountId));
      if (!account)
        throw trustError(
          'forbidden',
          'Recovery enrolls devices for the kit’s account only.',
          'recovery_not_owner',
        );
      const id = await this.insertEndpoint(tx, {
        identity,
        accountId: account.id,
        endpoint: input.endpoint,
        via: 'recovery',
        by: null,
        at: now,
      });
      await appendApplianceEvent(tx, this.services.custody, {
        type: 'recovery.used',
        actorAccountId: account.id,
        endpointId: id,
        payload: { statementHash, accountId: account.id, peerId: identity.peerId },
        at: now,
      });
      return id;
    });
    return this.enrolledOutput(endpointId);
  }
}
