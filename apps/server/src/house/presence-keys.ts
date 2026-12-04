/**
 * A phone's presence-only keys (`house_presence_keys`): with one, a locked phone reports its person's Home or Away in
 * one house, and nothing else.
 *
 * - The phone registers the key while it is unlocked, over its own session (`house.presence.reporter.set`), one per
 *   device and house; registering again replaces it.
 * - A session opened with the key acts for nobody. It may only send `house.presence.set` for that person and house:
 *   Home or Away with when it was seen, never sharing. Each report checks again, in its own transaction, that the key
 *   is still there, sharing is on and the person still has House.
 * - The answer is the person's own state and the house's circle, nothing about anyone else.
 * - The key goes with the device that registered it, when the person stops sharing or loses House, when they are
 *   removed and with the house (`dropPresenceKeys`, the foreign keys).
 */
import {
  HousePresenceReportState,
  type HousePresenceSetResponse,
  hexToBytes,
  Timestamp,
  viewerHasHouse,
} from '@whombat/core';
import type {
  HousePresenceReporterSetInput,
  HousePresenceReporterSetOutput,
} from '@whombat/protocol/session';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { burrowAccess } from '../auth/request';
import { defineCommand } from '../commit/types';
import type { Tx } from '../db/client';
import {
  applianceEndpoints,
  burrows,
  housePresence,
  housePresenceKeys,
  houses,
  principals,
} from '../db/schema/index';
import { ApiError, notFound } from '../lib/errors';
import type { SessionOpContext } from '../managed/dispatcher';
import { peerIdFromEd25519PublicKey } from '../managed/identity';
import { type PresenceReporter, requireEnrolled } from '../managed/trust';
import { ok } from '../routes/define';
import type { Services } from '../services';
import { houseViewerFor } from './access';
import { housePresenceSet } from './presence';

/** What a presence-only key may send: Home or Away with when it was seen, never sharing. */
export const HousePresenceKeyReport = z.strictObject({
  state: HousePresenceReportState,
  seenAt: Timestamp,
  backgroundAllowed: z.boolean().optional(),
});

/** The key went (or never reported here): the phone waits until it is unlocked and finds out why. */
const keyGone = () =>
  new ApiError('forbidden', 'This key can’t report here any more.', {
    details: { code: 'presence_key_gone' },
  });

/** The person in this burrow still sees House (owner, or a member with `see`). */
async function seesHouse(tx: Tx, burrowId: string, principalId: string): Promise<boolean> {
  const [actor] = await tx
    .select()
    .from(principals)
    .where(and(eq(principals.id, principalId), eq(principals.burrowId, burrowId)));
  if (actor?.kind !== 'person' || actor.system !== null || actor.memberRemovedAt) return false;
  const viewer = await houseViewerFor(tx, { burrow: { id: burrowId }, principal: actor });
  return Boolean(viewer && viewerHasHouse(viewer));
}

/** Registers (or with no key, removes) the presence-only key of one device for the person's house. */
export const housePresenceReporterSet = defineCommand({
  name: 'house.presence.reporter.set',
  schema: z.strictObject({
    endpointId: z.string().min(1),
    peerId: z.string().min(1).nullable(),
    publicKey: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .nullable(),
  }),
  async apply(tx, ctx, input): Promise<HousePresenceReporterSetOutput> {
    const [house] = await tx.select({ id: houses.id }).from(houses).where(eq(houses.burrowId, ctx.burrow.id));
    if (!house) throw notFound('House');
    await tx
      .delete(housePresenceKeys)
      .where(
        and(
          eq(housePresenceKeys.parentEndpointId, input.endpointId),
          eq(housePresenceKeys.houseId, house.id),
        ),
      );
    if (input.peerId === null || input.publicKey === null) return { peerId: null };
    if (!(await seesHouse(tx, ctx.burrow.id, ctx.actor.id))) throw notFound('House');
    const [presence] = await tx
      .select({ sharing: housePresence.sharing })
      .from(housePresence)
      .where(and(eq(housePresence.houseId, house.id), eq(housePresence.principalId, ctx.actor.id)));
    if (!presence?.sharing)
      throw new ApiError('bad_request', 'Turn on Home or Away sharing first.', {
        details: { code: 'not_sharing' },
      });
    // A device's own key is never also a presence-only key, nor one key two devices'.
    const [device] = await tx
      .select({ id: applianceEndpoints.id })
      .from(applianceEndpoints)
      .where(eq(applianceEndpoints.peerId, input.peerId));
    if (device) throw new ApiError('conflict', 'That key is already in use on this Whombat.');
    const inserted = await tx
      .insert(housePresenceKeys)
      .values({
        peerId: input.peerId,
        publicKey: input.publicKey,
        houseId: house.id,
        principalId: ctx.actor.id,
        parentEndpointId: input.endpointId,
        createdAt: ctx.now,
      })
      .onConflictDoNothing()
      .returning({ peerId: housePresenceKeys.peerId });
    if (inserted.length === 0) throw new ApiError('conflict', 'That key is already in use on this Whombat.');
    return { peerId: input.peerId };
  },
});

/** One report through a presence-only key: checked again in its transaction, then written as the person's own. */
export const housePresenceKeyReport = defineCommand({
  name: 'house.presence.keyReport',
  schema: HousePresenceKeyReport.extend({ peerId: z.string().min(1) }),
  async apply(tx, ctx, input): Promise<HousePresenceSetResponse> {
    const { peerId, ...report } = input;
    const [key] = await tx
      .select({ houseId: housePresenceKeys.houseId, spot: houses.spot })
      .from(housePresenceKeys)
      .innerJoin(houses, eq(houses.id, housePresenceKeys.houseId))
      .where(
        and(
          eq(housePresenceKeys.peerId, peerId),
          eq(housePresenceKeys.principalId, ctx.actor.id),
          eq(houses.burrowId, ctx.burrow.id),
        ),
      );
    if (!key || !(await seesHouse(tx, ctx.burrow.id, ctx.actor.id))) throw keyGone();
    const [presence] = await tx
      .select({ sharing: housePresence.sharing })
      .from(housePresence)
      .where(and(eq(housePresence.houseId, key.houseId), eq(housePresence.principalId, ctx.actor.id)));
    if (!presence?.sharing) throw keyGone();
    const { me } = await housePresenceSet.apply(tx, ctx, report);
    return { me, spot: key.spot ?? null };
  },
});

export const HOUSE_PRESENCE_KEY_COMMANDS = [housePresenceReporterSet, housePresenceKeyReport];

export const HOUSE_PRESENCE_KEY_SESSION_HANDLERS = {
  'house.presence.reporter.set': async (
    c: SessionOpContext,
    input: HousePresenceReporterSetInput,
  ): Promise<HousePresenceReporterSetOutput> => {
    const { endpoint, account } = requireEnrolled(c.principal);
    const access = await burrowAccess(c.services, { account }, input.burrow);
    const peerId = input.publicKey ? peerIdFromEd25519PublicKey(hexToBytes(input.publicKey)) : null;
    return ok(
      await c.services.pipeline.commit(
        housePresenceReporterSet,
        { endpointId: endpoint.id, peerId, publicKey: input.publicKey },
        { burrowId: access.burrow.id, actorId: access.principal.id },
      ),
    );
  },
};

/**
 * `house.presence.set` from a presence-only key's session: the burrow named must be the key's, and the body only a
 * report. Its answer is `{ me, spot }`.
 */
export async function reportPresenceWithKey(
  services: Services,
  key: { peerId: string; reporter: PresenceReporter },
  input: { params: { burrow: string }; body: unknown },
): Promise<HousePresenceSetResponse> {
  const [burrow] = await services.db
    .select({ id: burrows.id, slug: burrows.slug })
    .from(burrows)
    .where(eq(burrows.id, key.reporter.burrowId));
  if (!burrow || (input.params.burrow !== burrow.slug && input.params.burrow !== burrow.id))
    throw notFound('House');
  const report = HousePresenceKeyReport.safeParse(input.body);
  if (!report.success)
    throw new ApiError('bad_request', 'This key reports Home or Away and nothing else.', {
      details: { code: 'presence_report_only' },
    });
  return ok(
    await services.pipeline.commit(
      housePresenceKeyReport,
      { ...report.data, peerId: key.peerId },
      { burrowId: burrow.id, actorId: key.reporter.principalId },
    ),
  );
}
