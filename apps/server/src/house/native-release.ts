/**
 * The owner starts a house that came back from a backup file: the house service ends its hold, its integrations and
 * Apple Home's bridge run from now on, and the owner's signed event says so in the log.
 */
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { BurrowAccess } from '../auth/request';
import { defineCommand } from '../commit/types';
import { houses } from '../db/schema/index';
import { ownerOnlyError } from '../domain/people-on-whombat';
import { notFound } from '../lib/errors';
import type { Services } from '../services';
import { protocolKnowsHouseNative, requireHouseOwner } from './access';
import { viewerForActor } from './commands-actions';
import { syncHouseNativeMarker } from './native-marker';
import { mapHouseRpcError } from './native-setup';
import { houseServiceFor } from './service';

/** The signed record that the owner gave the house's devices back to this Whombat. */
export const houseNativeReleased = defineCommand({
  name: 'house.native_released',
  schema: z.object({}),
  async apply(tx, ctx) {
    const viewer = await viewerForActor(tx, ctx.burrow.id, ctx.actor.id);
    if (viewer?.role !== 'owner') throw ownerOnlyError('House is for the owner of this Whombat only.');
    const [house] = await tx.select({ id: houses.id }).from(houses).where(eq(houses.burrowId, ctx.burrow.id));
    const event = await ctx.emit({
      type: 'house.native_released',
      kind: 'System',
      text: 'Started the house that came back from a backup file',
      where: 'House',
      payload: { houseId: house?.id ?? null },
    });
    return { eventId: event.id };
  },
});

export const HOUSE_NATIVE_RELEASE_COMMANDS = [houseNativeReleased];

/**
 * Ends the house service's hold after a backup file's copy came back. `{ released: false }` when nothing was waiting;
 * throws when the house service doesn't answer, so the owner's button never says it started.
 */
export async function releaseHouseNative(
  services: Services,
  access: BurrowAccess,
  protocolMinor?: number,
): Promise<{ released: boolean }> {
  if (!protocolKnowsHouseNative(protocolMinor)) throw notFound('House');
  await requireHouseOwner(services.db, access);
  const svc = houseServiceFor(services);
  if (!svc.native.isConfigured) return { released: false };
  try {
    const st = await svc.native.status();
    if (st.heldSince === null || st.heldSince === undefined) return { released: false };
    await svc.native.copyRelease();
  } catch (err) {
    mapHouseRpcError(err);
  }
  services.log.info(
    { burrowId: access.burrow.id },
    'house brought back from a backup file started by its owner',
  );
  const warn = (what: string) => (err: unknown) =>
    services.log.warn({ err: err instanceof Error ? err.message : String(err) }, what);
  await services.pipeline
    .commit(houseNativeReleased, {}, { burrowId: access.burrow.id, actorId: access.principal.id })
    .catch(warn('house start: its signed event failed'));
  // The house service runs for the house from now on, and Apple Home's bridge with it.
  await syncHouseNativeMarker(services).catch(warn('house start: the house service marker failed'));
  await svc.appleHome.resync().catch(warn('house start: apple home failed'));
  return { released: true };
}
