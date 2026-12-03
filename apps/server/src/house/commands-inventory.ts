/**
 * Commit-pipeline commands for the Whombat House Home Assistant inventory:
 * - `house.inventory.save_snapshot`: stores the last read snapshot (preserving any held admin token).
 * - `house.inventory.token`: stores a pre-sealed admin token with its 24-hour expiry, or drops it.
 * - `house.inventory.prune_tokens`: drops expired (or rejected) admin tokens.
 * - `house.inventory.decide`: saves or clears the owner's decision for one inventory item.
 *
 * Plaintext admin tokens never enter command inputs, receipts, audit events, or logs.
 */
import {
  HouseInventoryDecision,
  HouseInventoryItemKey,
  HouseInventoryItemKind,
  HouseInventoryStoredSnapshot,
  HouseSourceId,
} from '@whombat/core';
import { and, eq, isNotNull, lte } from 'drizzle-orm';
import { z } from 'zod';
import { type ApplyContext, defineCommand } from '../commit/types';
import type { Tx } from '../db/client';
import { houseInventories, houseInventoryDecisions, houseSources, houses } from '../db/schema/index';
import { ownerOnlyError } from '../domain/people-on-whombat';
import { thePerson } from '../domain/the-person';
import { notFound } from '../lib/errors';

const OWNER_ONLY_MSG = 'House inventory is for the owner of this Whombat only.';

async function requireOwnerHouseAndHaSource(
  tx: Tx,
  ctx: ApplyContext,
  sourceId: string,
): Promise<{ houseId: string; sourceId: string }> {
  const owner = await thePerson(tx, ctx.burrow.id);
  if (!owner || ctx.actor.kind !== 'person' || ctx.actor.id !== owner.id) {
    throw ownerOnlyError(OWNER_ONLY_MSG);
  }
  const [house] = await tx.select({ id: houses.id }).from(houses).where(eq(houses.burrowId, ctx.burrow.id));
  if (!house) throw notFound('House');
  const [src] = await tx
    .select({ id: houseSources.id, engine: houseSources.engine })
    .from(houseSources)
    .where(and(eq(houseSources.id, sourceId), eq(houseSources.houseId, house.id)));
  if (src?.engine !== 'homeassistant') throw notFound('Home Assistant source');
  return { houseId: house.id, sourceId: src.id };
}

/** Saves the latest Home Assistant inventory read snapshot without disturbing held tokens or decisions. */
export const houseInventorySaveSnapshot = defineCommand({
  name: 'house.inventory.save_snapshot',
  schema: z.object({
    sourceId: HouseSourceId,
    snapshot: HouseInventoryStoredSnapshot,
  }),
  async apply(tx, ctx, input) {
    const { houseId, sourceId } = await requireOwnerHouseAndHaSource(tx, ctx, input.sourceId);

    await tx
      .insert(houseInventories)
      .values({
        houseId,
        sourceId,
        burrowId: ctx.burrow.id,
        snapshot: input.snapshot,
        readAt: ctx.now,
        adminTokenEnc: null,
        adminTokenExpiresAt: null,
        updatedAt: ctx.now,
      })
      .onConflictDoUpdate({
        target: [houseInventories.houseId, houseInventories.sourceId],
        set: {
          snapshot: input.snapshot,
          readAt: ctx.now,
          updatedAt: ctx.now,
        },
      });

    await ctx.emit({
      type: 'house.inventory_refreshed',
      kind: 'System',
      text: null,
      where: 'House',
      payload: {
        houseId,
        sourceId,
        readWithAdminToken: input.snapshot.readWithAdminToken,
        missingPartsCount: input.snapshot.missingParts.length,
      },
    });

    return { houseId, sourceId, readAt: ctx.now.toISOString() };
  },
});

/** Stores an already-sealed Home Assistant admin token with its expiry, or drops any held token. */
export const houseInventorySetToken = defineCommand({
  name: 'house.inventory.token',
  schema: z.object({
    sourceId: HouseSourceId,
    /** Ciphertext produced by `sealInventoryAdminToken`, or null to drop the held token. */
    adminTokenEnc: z.string().min(1).max(16_384).nullable(),
    adminTokenExpiresAt: z.string().datetime().nullable(),
  }),
  async apply(tx, ctx, input) {
    const { houseId, sourceId } = await requireOwnerHouseAndHaSource(tx, ctx, input.sourceId);
    const expiresAt =
      input.adminTokenEnc && input.adminTokenExpiresAt ? new Date(input.adminTokenExpiresAt) : null;
    const sealed = expiresAt ? input.adminTokenEnc : null;

    await tx
      .insert(houseInventories)
      .values({
        houseId,
        sourceId,
        burrowId: ctx.burrow.id,
        snapshot: null,
        readAt: null,
        adminTokenEnc: sealed,
        adminTokenExpiresAt: expiresAt,
        updatedAt: ctx.now,
      })
      .onConflictDoUpdate({
        target: [houseInventories.houseId, houseInventories.sourceId],
        set: {
          adminTokenEnc: sealed,
          adminTokenExpiresAt: expiresAt,
          updatedAt: ctx.now,
        },
      });

    await ctx.emit({
      type: 'house.inventory_token_updated',
      kind: 'System',
      text: null,
      where: 'House',
      payload: {
        houseId,
        sourceId,
        action: sealed ? 'set' : 'dropped',
      },
    });

    return {
      sourceId,
      hasAdminToken: sealed !== null,
      adminTokenExpiresAt: expiresAt ? expiresAt.toISOString() : null,
    };
  },
});

/** Clears expired (or explicitly named rejected) admin tokens across a burrow's house inventories. */
export const houseInventoryPruneTokens = defineCommand({
  name: 'house.inventory.prune_tokens',
  schema: z.object({
    /** Drop tokens expiring at or before this ISO timestamp (defaults to `ctx.now`). */
    before: z.string().datetime().optional(),
    /** Optional specific source to drop immediately (e.g. when Home Assistant rejected a held token). */
    sourceId: HouseSourceId.optional(),
  }),
  async apply(tx, ctx, input) {
    const cutoff = input.before ? new Date(input.before) : ctx.now;
    const whereClause = input.sourceId
      ? and(
          eq(houseInventories.burrowId, ctx.burrow.id),
          eq(houseInventories.sourceId, input.sourceId),
          isNotNull(houseInventories.adminTokenEnc),
        )
      : and(
          eq(houseInventories.burrowId, ctx.burrow.id),
          isNotNull(houseInventories.adminTokenEnc),
          lte(houseInventories.adminTokenExpiresAt, cutoff),
        );

    const cleared = await tx
      .update(houseInventories)
      .set({
        adminTokenEnc: null,
        adminTokenExpiresAt: null,
        updatedAt: ctx.now,
      })
      .where(whereClause)
      .returning({ sourceId: houseInventories.sourceId });

    return { cleared: cleared.length };
  },
});

/** Records or clears the owner's decision (`keep_in_ha` or `drop`) for one inventory item. */
export const houseInventoryDecide = defineCommand({
  name: 'house.inventory.decide',
  schema: z.object({
    sourceId: HouseSourceId,
    itemKind: HouseInventoryItemKind,
    itemKey: HouseInventoryItemKey,
    decision: HouseInventoryDecision.nullable(),
    note: z.string().trim().max(240).nullable().optional(),
  }),
  async apply(tx, ctx, input) {
    const { houseId, sourceId } = await requireOwnerHouseAndHaSource(tx, ctx, input.sourceId);
    const note = input.decision === null ? null : (input.note ?? null);

    if (input.decision === null) {
      await tx
        .delete(houseInventoryDecisions)
        .where(
          and(
            eq(houseInventoryDecisions.houseId, houseId),
            eq(houseInventoryDecisions.sourceId, sourceId),
            eq(houseInventoryDecisions.itemKind, input.itemKind),
            eq(houseInventoryDecisions.itemKey, input.itemKey),
          ),
        );
    } else {
      await tx
        .insert(houseInventoryDecisions)
        .values({
          houseId,
          sourceId,
          itemKind: input.itemKind,
          itemKey: input.itemKey,
          decision: input.decision,
          note,
          updatedAt: ctx.now,
        })
        .onConflictDoUpdate({
          target: [
            houseInventoryDecisions.houseId,
            houseInventoryDecisions.sourceId,
            houseInventoryDecisions.itemKind,
            houseInventoryDecisions.itemKey,
          ],
          set: {
            decision: input.decision,
            note,
            updatedAt: ctx.now,
          },
        });
    }

    await ctx.emit({
      type: 'house.inventory_decided',
      kind: 'System',
      text: null,
      where: 'House',
      payload: {
        houseId,
        sourceId,
        itemKind: input.itemKind,
        itemKey: input.itemKey,
        decision: input.decision,
      },
    });

    return {
      houseId,
      sourceId,
      itemKind: input.itemKind,
      itemKey: input.itemKey,
      decision: input.decision,
      note,
    };
  },
});

export const HOUSE_INVENTORY_COMMANDS = [
  houseInventorySaveSnapshot,
  houseInventorySetToken,
  houseInventoryPruneTokens,
  houseInventoryDecide,
];
