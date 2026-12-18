/** Pairing (`enroll.pair.*`), device links and development enrolment. */

import { randomBytes } from 'node:crypto';
import { newId } from '@whombat/core';
import {
  DEVICE_LINK_TTL_S,
  type LocalLinkKind,
  localLinkFor,
  pairingFingerprint,
} from '@whombat/protocol/session';
import { and, count, eq, gt, isNull } from 'drizzle-orm';
import {
  accounts,
  applianceEndpoints,
  applianceState,
  applianceStateColumns,
  type EndpointPlatform,
  endpointDeviceLinks,
  endpointPairings,
} from '../db/schema/index';
import { ApiError, forbidden, notFound } from '../lib/errors';
import { safeEqual, sha256 } from '../lib/secrets';
import { appendApplianceEvent, localId } from './audit';
import type { SessionTransport } from './direct/transport';
import { SessionOpError } from './session-error';
import {
  DEVELOPMENT_ENROLLED_VIA,
  type EndpointRow,
  type Identity,
  MAX_PENDING_PAIRINGS,
  PAIRING_TRIES_PER_ACCOUNT,
  PAIRING_TRIES_WINDOW_MS,
  PAIRING_TTL_MS,
  pairingCode,
  requireEnrolled,
  type SessionPrincipal,
} from './trust';
import { STATE_ID, trustError } from './trust-base';
import { TrustLocalClaim } from './trust-local-claim';

export abstract class TrustPairing extends TrustLocalClaim {
  /**
   * The link for a secret the box made (contracts `localLinkFor`, CT-1304; HE-S212): the box's page on its direct ways,
   * best first; undefined while it has none (no local-network address, Tailscale off). While the box takes open streams
   * the link opens on the hosted app instead, which reaches the box by its PeerId; the ways and the own address stay in
   * it for every app that reads them (docs/decisions/open-route.md).
   */
  localLink(kind: LocalLinkKind, secret: string): string | undefined {
    const routes = this.ways();
    // The own address first, while it serves its page (own-address.md): the link's base, `o=` in its fragment.
    const host = this.ownAddress?.serving() ? this.ownAddress.host() : null;
    const own = host ? `https://${host}/` : null;
    if (!routes.length && !own) return undefined;
    try {
      return localLinkFor({
        kind,
        appliance: this.appliancePeerId,
        secret,
        routes: [...routes],
        own,
        ...(this.openRoute() ? { hosted: true } : {}),
      });
    } catch (err) {
      this.services.log.warn({ err: String(err), kind }, 'link: the box’s ways don’t make a link');
      return undefined;
    }
  }

  /**
   * `enroll.link.create {}` (CT-1305; HE-60, HE-S214): a one-time secret that lets one more device of this account in for
   * `DEVICE_LINK_TTL_S`, and its link. One live link per account (a new one replaces it); `link_unavailable` while the
   * box has no direct way to put in it.
   */
  async linkCreate(viewer: SessionPrincipal) {
    const { endpoint, account } = requireEnrolled(viewer);
    const now = this.now();
    const secret = randomBytes(24).toString('base64url');
    const link = this.localLink('device', secret);
    if (!link)
      throw new SessionOpError(
        'unavailable',
        'This Whombat has no address to put in a link right now. Connect it to your network, or turn on Tailscale.',
        { code: 'link_unavailable' },
      );
    const linkId = localId('dlink');
    const expiresAt = new Date(now.getTime() + DEVICE_LINK_TTL_S * 1000);
    await this.services.pipeline.transactAccount(async (tx) => {
      await tx
        .update(endpointDeviceLinks)
        .set({ replacedAt: now })
        .where(
          and(
            eq(endpointDeviceLinks.accountId, account.id),
            isNull(endpointDeviceLinks.consumedAt),
            isNull(endpointDeviceLinks.replacedAt),
          ),
        );
      await tx.insert(endpointDeviceLinks).values({
        id: linkId,
        accountId: account.id,
        createdByEndpointId: endpoint.id,
        secretHash: sha256(secret),
        createdAt: now,
        expiresAt,
      });
    });
    return { linkId, secret, expiresAt: expiresAt.toISOString(), link };
  }

  /**
   * `enroll.link.accept {secret, endpoint}` (enrollment channel, CT-1305): this session's key joins the account that made
   * the link, enrolled by the device that made it (`via: 'link'`), and the link is used up. Refusals: `link_invalid`
   * (unknown, or the device that made it was removed), `link_used` (used or replaced), `link_expired`,
   * `endpoint_enrolled` (the key is another account's). A key already in the link's account answers as enrolled.
   */
  async linkAccept(
    identity: Identity,
    input: { secret: string; endpoint: { label: string; platform: EndpointPlatform } },
  ) {
    const now = this.now();
    const invalid = () =>
      trustError('forbidden', 'That link doesn’t work. Make a new one on your other device.', 'link_invalid');
    const endpointId = await this.services.pipeline.transactAccount(async (tx) => {
      const [row] = await tx
        .select()
        .from(endpointDeviceLinks)
        .where(eq(endpointDeviceLinks.secretHash, sha256(input.secret.trim())))
        .for('update');
      if (!row) throw invalid();
      if (row.consumedAt || row.replacedAt)
        throw trustError('conflict', 'That link was used already, or a newer one replaced it.', 'link_used');
      if (row.expiresAt <= now)
        throw trustError('expired', 'That link’s five minutes are over. Make a new one.', 'link_expired');
      const [maker] = await tx
        .select()
        .from(applianceEndpoints)
        .where(eq(applianceEndpoints.id, row.createdByEndpointId));
      if (!maker || maker.revokedAt || maker.accountId !== row.accountId) throw invalid();
      // A device that is in this account already (a phone whose key the box kept from before, e.g. after a move to
      // another control) is let in again as it was: nothing new is enrolled, the link is used up. A key of another
      // account, or a revoked one, is still refused below.
      const [known] = await tx
        .select()
        .from(applianceEndpoints)
        .where(eq(applianceEndpoints.peerId, identity.peerId));
      if (known && !known.revokedAt && known.accountId === row.accountId) {
        await tx
          .update(endpointDeviceLinks)
          .set({ consumedAt: now, consumedByEndpointId: known.id })
          .where(eq(endpointDeviceLinks.id, row.id));
        return known.id;
      }
      const id = await this.insertEndpoint(tx, {
        identity,
        accountId: row.accountId,
        endpoint: input.endpoint,
        via: 'link',
        by: maker.id,
        at: now,
      });
      await tx
        .update(endpointDeviceLinks)
        .set({ consumedAt: now, consumedByEndpointId: id })
        .where(eq(endpointDeviceLinks.id, row.id));
      return id;
    });
    return this.enrolledOutput(endpointId);
  }

  /**
   * `enroll.dev` (contracts 1.0.0 CT-1257; hermes-engine.md HE-49, HE-S187; one-person.md OP-S12): a development runtime
   * lets the key of this session in as the Whombat's person. Once someone claimed it (a seeded world names its person)
   * that is their account, whatever email the device names; before that the account with `account.email` (created with
   * `account.name` when new) becomes the person and the Whombat is claimed (a signed `appliance.claimed` with method
   * `dev`). Refused outside development whoever calls (`dev_only`); the op also needs a direct loopback session.
   */
  async developmentEnrol(
    identity: Identity,
    input: {
      account: { name: string; email: string };
      endpoint: { label: string; platform: EndpointPlatform };
    },
  ) {
    if (this.services.config.NODE_ENV !== 'development')
      throw trustError('forbidden', 'Only a Whombat in development lets a device in this way.', 'dev_only');
    const now = this.now();
    const email = input.account.email.trim().toLowerCase();
    const result = await this.services.pipeline.transactAccount(async (tx) => {
      await this.state(tx);
      const [state] = await tx
        .select(applianceStateColumns)
        .from(applianceState)
        .where(eq(applianceState.id, STATE_ID))
        .for('update');
      if (!state) throw new Error('appliance state missing');
      let [account] = state.claimedByAccountId
        ? await tx.select().from(accounts).where(eq(accounts.id, state.claimedByAccountId))
        : await tx.select().from(accounts).where(eq(accounts.email, email));
      if (!account)
        [account] = await tx
          .insert(accounts)
          .values({ id: newId('account'), email, name: input.account.name, createdAt: now })
          .returning();
      if (!account) throw new Error('development account not created');
      const claims = !state.claimConsumedAt;
      if (claims)
        await tx
          .update(applianceState)
          .set({ claimConsumedAt: now, claimedByAccountId: account.id, claimId: 'dev', updatedAt: now })
          .where(eq(applianceState.id, STATE_ID));
      const endpointId = await this.insertEndpoint(tx, {
        identity,
        accountId: account.id,
        endpoint: input.endpoint,
        via: DEVELOPMENT_ENROLLED_VIA,
        by: null,
        at: now,
      });
      if (claims)
        await appendApplianceEvent(tx, this.services.custody, {
          type: 'appliance.claimed',
          actorAccountId: account.id,
          endpointId,
          payload: { accountId: account.id, peerId: identity.peerId, method: 'dev' },
          at: now,
        });
      return { endpointId, claims };
    });
    if (result.claims) {
      await this.refreshClaimConsole();
      await this.onClaimed?.();
    }
    return this.enrolledOutput(result.endpointId);
  }

  /* enroll.pair.* ------------------------------------------------------------------------------- */

  async pairRequest(
    identity: Identity,
    input: { endpoint: { label: string; platform: EndpointPlatform } },
    transport?: SessionTransport,
  ) {
    // A code shown on the new device proves nothing about the page that shows it (a server can fake a page's origin):
    // off on a box inside A3, and on its own address on any box (own-address.md).
    if (this.sharedRouteOff || (transport?.via === 'direct' && transport.network === 'door'))
      throw new ApiError(
        'not_allowed',
        'Add this device with a link from one of your devices, the letters on your Whombat’s screen, or your passkey.',
        { details: { code: 'pairing_off' } },
      );
    if (!(await this.isClaimed())) throw forbidden('Claim this appliance first.');
    const now = this.now();
    const hourAgo = new Date(now.getTime() - 3600_000);
    const [recent] = await this.db
      .select({ n: count() })
      .from(endpointPairings)
      .where(and(eq(endpointPairings.peerId, identity.peerId), gt(endpointPairings.createdAt, hourAgo)));
    if ((recent?.n ?? 0) >= 10) throw trustError('rate_limited', 'Too many pairing codes. Wait a while.');
    const [pending] = await this.db
      .select({ n: count() })
      .from(endpointPairings)
      .where(and(eq(endpointPairings.state, 'pending'), gt(endpointPairings.expiresAt, now)));
    if ((pending?.n ?? 0) >= MAX_PENDING_PAIRINGS)
      throw trustError(
        'rate_limited',
        'Too many devices are waiting to be paired. Try again in a few minutes.',
      );
    return this.services.pipeline.transactAccount(async (tx) => {
      // One pending code per endpoint: a new one replaces it.
      await tx
        .update(endpointPairings)
        .set({ state: 'rejected', decidedAt: now })
        .where(and(eq(endpointPairings.peerId, identity.peerId), eq(endpointPairings.state, 'pending')));
      for (let attempt = 0; attempt < 8; attempt++) {
        const code = pairingCode();
        const expiresAt = new Date(now.getTime() + PAIRING_TTL_MS);
        const pairingId = localId('pair');
        const inserted = await tx
          .insert(endpointPairings)
          .values({
            id: pairingId,
            code,
            peerId: identity.peerId,
            publicKey: identity.publicKey,
            label: input.endpoint.label,
            platform: input.endpoint.platform,
            createdAt: now,
            expiresAt,
          })
          .onConflictDoNothing()
          .returning({ id: endpointPairings.id });
        if (inserted.length) return { pairingId, code, expiresAt: expiresAt.toISOString() };
      }
      throw new Error('could not allocate a pairing code');
    });
  }

  /** The new endpoint polls its pairing (only its own). */
  async pairStatus(identity: Identity, input: { pairingId: string }) {
    const [pairing] = await this.db
      .select()
      .from(endpointPairings)
      .where(eq(endpointPairings.id, input.pairingId));
    if (!pairing || pairing.peerId !== identity.peerId) throw notFound('Pairing');
    const now = this.now();
    if (pairing.state === 'approved' && pairing.endpointId)
      return { state: 'approved' as const, enrolled: await this.enrolledOutput(pairing.endpointId) };
    if (pairing.state === 'rejected') return { state: 'denied' as const };
    return { state: pairing.expiresAt <= now ? ('expired' as const) : ('pending' as const) };
  }

  /**
   * Pairing codes an account tries (look-ups and approvals): `PAIRING_TRIES_PER_ACCOUNT` per window, so an account
   * can't sweep the 10⁸ codes for a pending device it didn't start (review L-4). In memory: one server per appliance.
   */
  private readonly pairingTries = new Map<string, number[]>();

  private takePairingTry(accountId: string): void {
    const now = this.now().getTime();
    const recent = (this.pairingTries.get(accountId) ?? []).filter(
      (at) => at > now - PAIRING_TRIES_WINDOW_MS,
    );
    if (recent.length >= PAIRING_TRIES_PER_ACCOUNT) {
      this.pairingTries.set(accountId, recent);
      throw trustError('rate_limited', 'Too many pairing codes tried. Wait ten minutes and try again.');
    }
    recent.push(now);
    this.pairingTries.set(accountId, recent);
    if (this.pairingTries.size > 10_000) this.pairingTries.clear();
  }

  /**
   * `enroll.pair.lookup` (CT-46): which device a code belongs to — label, platform and the short fingerprint its own
   * screen shows — before approving it.
   */
  async pairLookup(viewer: SessionPrincipal, input: { code: string }) {
    const { account } = requireEnrolled(viewer);
    this.takePairingTry(account.id);
    const [pairing] = await this.db
      .select()
      .from(endpointPairings)
      .where(and(eq(endpointPairings.code, input.code), eq(endpointPairings.state, 'pending')));
    if (!pairing) throw trustError('not_found', 'No pending pairing with that code.', 'pairing_code_invalid');
    if (pairing.expiresAt <= this.now())
      throw trustError('expired', 'That pairing code expired.', 'pairing_expired');
    return {
      pairingId: pairing.id,
      label: pairing.label,
      platform: pairing.platform,
      fingerprint: pairingFingerprint(pairing.peerId),
      expiresAt: pairing.expiresAt.toISOString(),
    };
  }

  /**
   * On a trusted endpoint: approve (for its own account) or deny the code shown on the new endpoint. The fingerprint
   * the person compared (from `enroll.pair.lookup`) must be the pairing device's (CT-46), so a mistyped or guessed
   * code can't bind a stranger's device.
   */
  async pairApprove(
    approver: SessionPrincipal,
    input: { code: string; approve: boolean; fingerprint: string },
  ) {
    const { endpoint, account } = requireEnrolled(approver);
    this.takePairingTry(account.id);
    const now = this.now();
    const endpointId = await this.services.pipeline.transactAccount(async (tx) => {
      const [pairing] = await tx
        .select()
        .from(endpointPairings)
        .where(and(eq(endpointPairings.code, input.code), eq(endpointPairings.state, 'pending')))
        .for('update');
      if (!pairing)
        throw trustError('not_found', 'No pending pairing with that code.', 'pairing_code_invalid');
      if (pairing.expiresAt <= now)
        throw trustError('expired', 'That pairing code expired.', 'pairing_expired');
      if (!safeEqual(pairingFingerprint(pairing.peerId), input.fingerprint))
        throw trustError(
          'forbidden',
          'That code belongs to a device with another fingerprint. Check the code and the device’s screen.',
          'pairing_fingerprint_mismatch',
        );
      if (!input.approve) {
        await tx
          .update(endpointPairings)
          .set({ state: 'rejected', decidedAt: now, decidedByEndpointId: endpoint.id })
          .where(eq(endpointPairings.id, pairing.id));
        await appendApplianceEvent(tx, this.services.custody, {
          type: 'pairing.rejected',
          actorAccountId: account.id,
          endpointId: endpoint.id,
          payload: { pairingId: pairing.id },
          at: now,
        });
        return null;
      }
      const id = await this.insertEndpoint(tx, {
        identity: { peerId: pairing.peerId, publicKey: pairing.publicKey },
        accountId: account.id,
        endpoint: { label: pairing.label, platform: pairing.platform },
        via: 'pairing',
        by: endpoint.id,
        at: now,
      });
      await tx
        .update(endpointPairings)
        .set({ state: 'approved', decidedAt: now, decidedByEndpointId: endpoint.id, endpointId: id })
        .where(eq(endpointPairings.id, pairing.id));
      await appendApplianceEvent(tx, this.services.custody, {
        type: 'pairing.approved',
        actorAccountId: account.id,
        endpointId: endpoint.id,
        payload: { pairingId: pairing.id, endpointId: id },
        at: now,
      });
      return id;
    });
    if (!endpointId) return { state: 'denied' as const };
    const [row] = await this.db
      .select()
      .from(applianceEndpoints)
      .where(eq(applianceEndpoints.id, endpointId));
    return { state: 'approved' as const, endpoint: this.endpointSummary(row as EndpointRow, endpoint.id) };
  }
}
