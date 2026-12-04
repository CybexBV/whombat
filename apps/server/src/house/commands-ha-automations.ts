/**
 * Commit-pipeline commands for bringing Home Assistant's automations, scripts, scenes and helpers into Whombat:
 * - `house.haAutomations.save_snapshot`: stores the last read of their configs and notes, for every brought-over
 *   automation, whether Home Assistant's original is still on.
 * - `house.haAutomations.import`: translates again inside the transaction and stores the owner's picks (and what they
 *   need), every automation off, named as in Home Assistant, with its Home Assistant id.
 * - `house.haAutomations.set_enabled`: turns a brought-over automation on or off; on adopts it into the Automations
 *   list (`ha-automations-adopt.ts`), and its record tells the moving flow "the replacement of X is on".
 * - `house.haAutomations.ha_switched_off`: records that Home Assistant's original is off.
 * - `house.haAutomations.remove`: removes a brought-over item nothing else uses.
 */
import {
  HouseAutomationProgram,
  HouseHaItemKind,
  HouseHaMigrationSnapshot,
  type HouseHaMigrationSnapshot as HouseHaMigrationSnapshotType,
  type HouseHaProposalSummaryCounts,
  HouseHelperDefinition,
  HouseSceneDefinition,
  HouseSequenceDefinition,
  HouseSourceId,
  type HouseTileRef,
  projectHouseHaProposal,
  randomIdBody,
  type TranslatedHaBundle,
  translateHaMigrationSnapshot,
} from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import { type ApplyContext, defineCommand } from '../commit/types';
import type { Tx } from '../db/client';
import {
  houseForYou,
  houseHaAutomationImports,
  houseHaAutomationSnapshots,
  houseHelpers,
  housePermissions,
  houseScenes,
  houseSequences,
  houseSources,
  houses,
} from '../db/schema/index';
import { ownerOnlyError } from '../domain/people-on-whombat';
import { thePerson } from '../domain/the-person';
import { ApiError, notFound } from '../lib/errors';
import { houseAutomationsAfterCommit } from './automations-notify';
import { houseHaAlarmPanelSet } from './ha-alarm-panels';
import {
  adoptBroughtOverHelper,
  adoptBroughtOverScene,
  adoptBroughtOverScript,
  adoptedAutomation,
  adoptedItemUsedBy,
  turnOffBroughtOver,
  turnOnBroughtOver,
} from './ha-automations-adopt';
import {
  importRecordOf,
  loadHaTranslationContext,
  loadImportRecords,
  loadImportRows,
} from './ha-automations-context';
import { usesBroughtOverId } from './ha-automations-follow';
import {
  followHouseHaOriginalsAgain,
  houseHaAutomationRuntimeAvailable,
  notifyHouseHaAutomationRuntime,
} from './ha-automations-hook';
import { recordAfterSeen } from './ha-automations-originals';
import { houseServiceFor } from './service';

const OWNER_ONLY_MSG = 'Bringing Home Assistant automations over is for the owner of this Whombat only.';

const WHOMBAT_PREFIX: Record<HouseHaItemKind, 'aut' | 'hsq' | 'hhp' | 'hsc'> = {
  automation: 'aut',
  script: 'hsq',
  helper: 'hhp',
  scene: 'hsc',
};

/** The Whombat id of a brought-over item: `aut_`, `hsq_`, `hhp_` or `hsc_`. */
export const HouseHaWhombatIdInput = z.string().regex(/^(aut|hsq|hhp|hsc)_[A-Za-z0-9_-]{1,64}$/);

function conflict(code: string, message: string, extra?: Record<string, unknown>): ApiError {
  return new ApiError('conflict', message, { details: { code, ...extra } });
}

async function requireOwnerAndHaSource(
  tx: Tx,
  ctx: ApplyContext,
  sourceId: string,
): Promise<{ houseId: string; sourceId: string }> {
  const owner = await thePerson(tx, ctx.burrow.id);
  if (!owner || ctx.actor.kind !== 'person' || ctx.actor.id !== owner.id)
    throw ownerOnlyError(OWNER_ONLY_MSG);
  const [house] = await tx.select({ id: houses.id }).from(houses).where(eq(houses.burrowId, ctx.burrow.id));
  if (!house) throw notFound('House');
  const [src] = await tx
    .select({ id: houseSources.id, engine: houseSources.engine })
    .from(houseSources)
    .where(and(eq(houseSources.id, sourceId), eq(houseSources.houseId, house.id)));
  if (src?.engine !== 'homeassistant') throw notFound('Home Assistant source');
  return { houseId: house.id, sourceId: src.id };
}

async function requireOwnerAndImport(tx: Tx, ctx: ApplyContext, whombatId: string) {
  const owner = await thePerson(tx, ctx.burrow.id);
  if (!owner || ctx.actor.kind !== 'person' || ctx.actor.id !== owner.id)
    throw ownerOnlyError(OWNER_ONLY_MSG);
  const [house] = await tx.select({ id: houses.id }).from(houses).where(eq(houses.burrowId, ctx.burrow.id));
  if (!house) throw notFound('House');
  const [row] = await tx
    .select()
    .from(houseHaAutomationImports)
    .where(and(eq(houseHaAutomationImports.id, whombatId), eq(houseHaAutomationImports.houseId, house.id)));
  if (!row) {
    throw new ApiError('not_found', 'That brought-over item is gone.', {
      details: { code: 'import_not_found' },
    });
  }
  return { houseId: house.id, row };
}

/** Translates the stored snapshot inside the transaction, keeping ids of what was already brought over. */
async function translateInTx(
  tx: Tx,
  ctx: ApplyContext,
  sourceId: string,
  allocate: boolean,
): Promise<{
  houseId: string;
  snapshot: HouseHaMigrationSnapshotType;
  bundle: TranslatedHaBundle;
  translationCtx: Awaited<ReturnType<typeof loadHaTranslationContext>>['ctx'];
}> {
  const { houseId, ctx: translationCtx } = await loadHaTranslationContext(
    tx,
    ctx.burrow.id,
    ctx.now.getTime(),
  );
  const [snapRow] = await tx
    .select()
    .from(houseHaAutomationSnapshots)
    .where(
      and(eq(houseHaAutomationSnapshots.houseId, houseId), eq(houseHaAutomationSnapshots.sourceId, sourceId)),
    );
  const snapshot = snapRow?.snapshot ?? null;
  if (!snapshot) {
    throw new ApiError('bad_request', 'Read Home Assistant’s automations first.', {
      details: { code: 'not_read' },
    });
  }
  const existing = await loadImportRecords(tx, houseId, sourceId);
  const fresh = new Map<string, string>();
  const bundle = translateHaMigrationSnapshot(snapshot, {
    ...translationCtx,
    existingImports: existing,
    ...(allocate
      ? {
          allocateId: (kind, haEntityId) => {
            const key = `${kind}:${haEntityId.toLowerCase()}`;
            let id = fresh.get(key);
            if (!id) {
              id = `${WHOMBAT_PREFIX[kind]}_${randomIdBody(16)}`;
              fresh.set(key, id);
            }
            return id;
          },
        }
      : {}),
  });
  return { houseId, snapshot, bundle, translationCtx };
}

/**
 * Translates the stored read of one source again inside the transaction, keeping every brought-over id; null when
 * nothing was read from it yet.
 */
export async function translateBroughtOverInTx(tx: Tx, ctx: ApplyContext, sourceId: string) {
  const [snapRow] = await tx
    .select({ houseId: houseHaAutomationSnapshots.houseId })
    .from(houseHaAutomationSnapshots)
    .where(eq(houseHaAutomationSnapshots.sourceId, sourceId));
  if (!snapRow) return null;
  return translateInTx(tx, ctx, sourceId, false);
}

async function proposalCounts(
  tx: Tx,
  houseId: string,
  sourceId: string,
  snapshot: HouseHaMigrationSnapshotType,
  translationCtx: Awaited<ReturnType<typeof loadHaTranslationContext>>['ctx'],
): Promise<HouseHaProposalSummaryCounts> {
  const imports = await loadImportRecords(tx, houseId, sourceId);
  const projected = projectHouseHaProposal(snapshot, translationCtx, imports, { limit: 1 });
  if (!projected.counts) throw new Error('proposal counts missing for a stored snapshot');
  return projected.counts;
}

/** Stores the latest read of Home Assistant's automations and notes whether each original is still on. */
export const houseHaAutomationsSaveSnapshot = defineCommand({
  name: 'house.haAutomations.save_snapshot',
  schema: z.object({ sourceId: HouseSourceId, snapshot: HouseHaMigrationSnapshot }),
  async apply(tx, ctx, input) {
    const { houseId, sourceId } = await requireOwnerAndHaSource(tx, ctx, input.sourceId);
    await tx
      .insert(houseHaAutomationSnapshots)
      .values({
        houseId,
        sourceId,
        burrowId: ctx.burrow.id,
        snapshot: input.snapshot,
        readAt: ctx.now,
        updatedAt: ctx.now,
      })
      .onConflictDoUpdate({
        target: [houseHaAutomationSnapshots.houseId, houseHaAutomationSnapshots.sourceId],
        set: { snapshot: input.snapshot, readAt: ctx.now, updatedAt: ctx.now },
      });

    // A fresh read is the truth about Home Assistant's originals: one the owner turned back on there is on again.
    const enabledByEntity = new Map(
      input.snapshot.automations.map((a) => [a.entityId.toLowerCase(), a.enabled]),
    );
    const imports = await loadImportRows(tx, houseId, sourceId);
    for (const row of imports) {
      if (row.itemKind !== 'automation') continue;
      const seen = enabledByEntity.get(row.haEntityId.toLowerCase());
      if (seen === undefined) continue;
      const update = recordAfterSeen(row, seen, ctx.now);
      if (!update) continue;
      await tx
        .update(houseHaAutomationImports)
        .set({ ...update, updatedAt: ctx.now })
        .where(eq(houseHaAutomationImports.id, row.id));
    }

    await ctx.emit({
      type: 'house.ha_automations_read',
      kind: 'System',
      text: null,
      where: 'House',
      payload: {
        houseId,
        sourceId,
        automations: input.snapshot.automations.length,
        scripts: input.snapshot.scripts.length,
        scenes: input.snapshot.scenes.length,
        helpers: input.snapshot.helpers.length,
        missingPartsCount: input.snapshot.missingParts.length,
      },
    });
    return { houseId, sourceId, readAt: ctx.now.toISOString() };
  },
});

/** Brings the owner's picks over (with what they need), every automation off until the owner turns it on. */
export const houseHaAutomationsImport = defineCommand({
  name: 'house.haAutomations.import',
  schema: z.object({
    sourceId: HouseSourceId,
    items: z
      .array(z.object({ kind: HouseHaItemKind, haEntityId: z.string().trim().min(1).max(256) }))
      .min(1)
      .max(50),
    includeDependencies: z.boolean().default(true),
  }),
  async apply(tx, ctx, input) {
    const { houseId, sourceId } = await requireOwnerAndHaSource(tx, ctx, input.sourceId);
    const { snapshot, bundle, translationCtx } = await translateInTx(tx, ctx, sourceId, true);
    const existing = await loadImportRows(tx, houseId, sourceId);
    const importedKeys = new Set(existing.map((r) => `${r.itemKind}:${r.haEntityId.toLowerCase()}`));

    const find = (kind: HouseHaItemKind, haEntityId: string) => {
      const eid = haEntityId.trim().toLowerCase();
      if (kind === 'automation') return bundle.automationByEntityId.get(eid);
      if (kind === 'script') return bundle.scriptByEntityId.get(eid);
      if (kind === 'scene') return bundle.sceneByEntityId.get(eid);
      return bundle.helperByEntityId.get(eid);
    };

    type Picked = NonNullable<ReturnType<typeof find>>;
    const toImport = new Map<string, Picked>();
    const skipped: { kind: HouseHaItemKind; haEntityId: string; reason: 'already_imported' }[] = [];

    const visit = (kind: HouseHaItemKind, haEntityId: string, asked: boolean) => {
      const item = find(kind, haEntityId);
      if (!item) throw notFound('Home Assistant item');
      const key = `${item.kind}:${item.haEntityId}`;
      if (importedKeys.has(key)) {
        if (asked) skipped.push({ kind: item.kind, haEntityId: item.haEntityId, reason: 'already_imported' });
        return;
      }
      if (toImport.has(key)) return;
      if (item.status === 'stays_in_ha') {
        throw new ApiError('conflict', 'That one has to stay in Home Assistant.', {
          details: {
            code: asked ? 'not_movable' : 'missing_dependency',
            haEntityId: item.haEntityId,
            reason: item.reasons[0]?.code ?? null,
          },
        });
      }
      toImport.set(key, item);
      if (item.kind === 'automation' || item.kind === 'script') {
        for (const dep of item.dependencies) {
          const depKey = `${dep.kind}:${dep.haEntityId}`;
          if (importedKeys.has(depKey) || toImport.has(depKey)) continue;
          if (!input.includeDependencies) {
            throw new ApiError('conflict', 'Bring over what it needs first.', {
              details: { code: 'missing_dependency', haEntityId: dep.haEntityId, kind: dep.kind },
            });
          }
          visit(dep.kind, dep.haEntityId, false);
        }
      }
    };
    for (const item of input.items) visit(item.kind, item.haEntityId, true);

    const inserted: (typeof houseHaAutomationImports.$inferSelect)[] = [];
    for (const item of toImport.values()) {
      const base = {
        houseId,
        sourceId,
        burrowId: ctx.burrow.id,
        itemKind: item.kind,
        haEntityId: item.haEntityId,
        haSourceId: item.haSourceId,
        name: item.name.slice(0, 160),
        enabled: false,
        revision: 1,
        program: null,
        sequence: null,
        helperDefinition: null,
        helperState: null,
        selectOptionMap: null,
        scene: null,
        changes: item.changes,
        haEnabledLastSeen: item.kind === 'automation' ? item.haEnabled : false,
        bothOnSince: null,
        haSwitchedOffAt: null,
        importedAt: ctx.now,
        updatedAt: ctx.now,
      };
      let values: typeof houseHaAutomationImports.$inferInsert;
      if (item.kind === 'automation') {
        if (!item.program) throw new Error('movable automation without a program');
        values = {
          ...base,
          id: `aut_${randomIdBody(16)}`,
          program: HouseAutomationProgram.parse(item.program),
        };
      } else if (item.kind === 'script') {
        if (!item.sequence) throw new Error('movable script without a sequence');
        values = { ...base, id: item.sequence.id, sequence: HouseSequenceDefinition.parse(item.sequence) };
      } else if (item.kind === 'scene') {
        if (!item.scene) throw new Error('movable scene without a definition');
        values = { ...base, id: item.scene.id, scene: HouseSceneDefinition.parse(item.scene) };
      } else {
        if (!item.definition || !item.initialState) throw new Error('movable helper without a definition');
        values = {
          ...base,
          id: item.definition.id,
          helperDefinition: HouseHelperDefinition.parse(item.definition),
          helperState: item.initialState,
          selectOptionMap: item.selectOptionMap,
        };
      }
      const [row] = await tx.insert(houseHaAutomationImports).values(values).returning();
      if (row) inserted.push(row);
    }

    const counts = await proposalCounts(tx, houseId, sourceId, snapshot, translationCtx);
    await ctx.emit({
      type: 'house.ha_automations_imported',
      kind: 'System',
      text: null,
      where: 'House',
      payload: {
        houseId,
        sourceId,
        items: inserted.map((r) => ({ whombatId: r.id, kind: r.itemKind, haEntityId: r.haEntityId })),
      },
    });

    const services = ctx.services;
    const burrowId = ctx.burrow.id;
    const whombatIds = inserted.map((r) => r.id);
    ctx.after(async () => {
      await notifyHouseHaAutomationRuntime(services, { burrowId, houseId, whombatIds });
      await followHouseHaOriginalsAgain(services, burrowId);
    });

    return { sourceId, imported: inserted.map(importRecordOf), skipped, counts };
  },
});

/**
 * Turns a brought-over automation on or off, or adopts a brought-over scene, script or helper into Whombat's own
 * tables (`enabled: true`). On adopts an automation into the Automations list the first time (refused while nothing on
 * this box runs house automations, when a device can't be changed or no longer passes the safety rules); after that it
 * is switched there like any automation. Scenes become `house_scenes`, scripts `house_sequences` and helpers
 * `house_helpers` under their brought-over ids.
 */
export const houseHaAutomationsSetEnabled = defineCommand({
  name: 'house.haAutomations.set_enabled',
  schema: z.object({
    whombatId: HouseHaWhombatIdInput,
    enabled: z.boolean(),
    revision: z.number().int().min(1).optional(),
  }),
  async apply(tx, ctx, input) {
    const { houseId, row } = await requireOwnerAndImport(tx, ctx, input.whombatId);
    if (input.revision !== undefined && input.revision !== row.revision) {
      throw conflict('stale', 'It changed since you looked; have another look.', { revision: row.revision });
    }
    if (row.itemKind !== 'automation') {
      if (!input.enabled) {
        throw new ApiError('bad_request', 'Only automations are turned off; remove this instead.', {
          details: { code: 'invalid_target' },
        });
      }
      if (row.itemKind === 'script' || row.itemKind === 'helper') {
        if (
          !houseHaAutomationRuntimeAvailable(ctx.services) ||
          !(await ctx.services.newerAutomations.houseAutomationsReady())
        ) {
          throw conflict('house_automations_unavailable', 'House automations can’t run on this Whombat yet.');
        }
      }
      const changed =
        row.itemKind === 'scene'
          ? await adoptBroughtOverScene(ctx, houseId, row)
          : row.itemKind === 'script'
            ? await adoptBroughtOverScript(ctx, houseId, row)
            : await adoptBroughtOverHelper(ctx, houseId, row);
      const [updated] = await tx
        .select()
        .from(houseHaAutomationImports)
        .where(eq(houseHaAutomationImports.id, row.id));
      if (!updated) throw notFound('House automation');
      if (changed) {
        const services = ctx.services;
        const burrowId = ctx.burrow.id;
        ctx.after(async () => {
          await notifyHouseHaAutomationRuntime(services, { burrowId, houseId, whombatIds: [row.id] });
        });
      }
      return { record: importRecordOf(updated), changed };
    }
    // One that can't come over (any more) has nothing Whombat could run; turning it off still works.
    if (!row.program && input.enabled)
      throw conflict('not_movable', 'That one has to stay in Home Assistant.');
    if (row.enabled === input.enabled) {
      return { record: importRecordOf(row), changed: false };
    }
    if (input.enabled) {
      // The release gate first: while it says not yet, the Automations list would refuse it with its own words, which
      // the Home Assistant page can't phrase.
      if (
        !houseHaAutomationRuntimeAvailable(ctx.services) ||
        !(await ctx.services.newerAutomations.houseAutomationsReady())
      ) {
        throw conflict('house_automations_unavailable', 'House automations can’t run on this Whombat yet.');
      }
      await turnOnBroughtOver(ctx, houseId, row);
    } else {
      await turnOffBroughtOver(ctx, row);
    }
    const [updated] = await tx
      .select()
      .from(houseHaAutomationImports)
      .where(eq(houseHaAutomationImports.id, row.id));
    if (!updated) throw notFound('House automation');
    return { record: importRecordOf(updated), changed: true };
  },
});

/** Records that Home Assistant's original automation is off (switched off by Whombat, or by hand). */
export const houseHaAutomationsSwitchedOff = defineCommand({
  name: 'house.haAutomations.ha_switched_off',
  schema: z.object({
    whombatId: HouseHaWhombatIdInput,
    how: z.enum(['switched_off', 'manual_confirmed']),
  }),
  async apply(tx, ctx, input) {
    const { houseId, row } = await requireOwnerAndImport(tx, ctx, input.whombatId);
    if (row.itemKind !== 'automation') {
      throw new ApiError('bad_request', 'Only automations are switched off in Home Assistant.', {
        details: { code: 'invalid_target' },
      });
    }
    // Whether the Whombat one is on is decided here, inside the write: it may have been turned off while Home
    // Assistant was being asked. Home Assistant's original is off either way, so that is recorded, and the answer
    // says nothing runs the automation now.
    const nothingRunsIt = !row.enabled;
    const [updated] = await tx
      .update(houseHaAutomationImports)
      .set({ haEnabledLastSeen: false, haSwitchedOffAt: ctx.now, bothOnSince: null, updatedAt: ctx.now })
      .where(eq(houseHaAutomationImports.id, row.id))
      .returning();
    if (!updated) throw notFound('House automation');
    await ctx.emit({
      type: 'house.ha_automation_switched_off',
      kind: 'System',
      text: null,
      where: 'House',
      payload: { houseId, whombatId: row.id, haEntityId: row.haEntityId, how: input.how, nothingRunsIt },
    });
    return { record: importRecordOf(updated), nothingRunsIt };
  },
});

/**
 * Removes a brought-over item: an automation only once it is off, a helper or script only when nothing uses it, here
 * or in the Automations list. An adopted one goes from there too, the same way deleting it there does.
 */
export const houseHaAutomationsRemove = defineCommand({
  name: 'house.haAutomations.remove',
  schema: z.object({ whombatId: HouseHaWhombatIdInput }),
  async apply(tx, ctx, input) {
    const { houseId, row } = await requireOwnerAndImport(tx, ctx, input.whombatId);
    if (row.itemKind === 'automation' && row.enabled) {
      throw conflict('still_on', 'Turn it off before removing it.');
    }
    if (row.itemKind !== 'automation') {
      const others = await loadImportRows(tx, houseId);
      const user = others.find((o) => o.id !== row.id && usesBroughtOverId(o, row.id));
      if (user) throw conflict('in_use', 'Something brought over still uses it.', { usedBy: user.id });
      const inList = await adoptedItemUsedBy(tx, houseId, row.id);
      if (inList) throw conflict('in_use', 'An automation still uses it.', { usedBy: inList });
    }
    if (row.itemKind === 'automation') {
      const adopted = await adoptedAutomation(tx, ctx.burrow.id, row.id);
      if (adopted) {
        const { removeAutomation } = await import('../automations/commands');
        // Deleting it lets its record go too (`forgetBroughtOverItem`).
        await removeAutomation(ctx, adopted);
        return { removed: true as const, whombatId: row.id };
      }
    } else if (row.itemKind === 'helper' || row.itemKind === 'script') {
      const table = row.itemKind === 'helper' ? houseHelpers : houseSequences;
      const gone = await tx
        .delete(table)
        .where(and(eq(table.id, row.id), eq(table.houseId, houseId)))
        .returning({ id: table.id });
      if (gone.length > 0) houseAutomationsAfterCommit(ctx, null);
    } else if (row.itemKind === 'scene') {
      const gone = await tx
        .delete(houseScenes)
        .where(and(eq(houseScenes.id, row.id), eq(houseScenes.houseId, houseId)))
        .returning({ id: houseScenes.id });
      if (gone.length > 0) {
        const stripScene = (tiles: readonly HouseTileRef[]) =>
          tiles.filter((t) => !(t.kind === 'scene' && t.sceneId === row.id));
        const forYouRows = await tx.select().from(houseForYou).where(eq(houseForYou.houseId, houseId));
        for (const fy of forYouRows) {
          const next = stripScene(fy.tiles);
          if (next.length !== fy.tiles.length) {
            await tx
              .update(houseForYou)
              .set({ tiles: next, updatedAt: ctx.now })
              .where(and(eq(houseForYou.houseId, houseId), eq(houseForYou.principalId, fy.principalId)));
          }
        }
        const permRows = await tx
          .select()
          .from(housePermissions)
          .where(eq(housePermissions.houseId, houseId));
        for (const perm of permRows) {
          const next = stripScene(perm.defaultForYou);
          if (next.length !== perm.defaultForYou.length) {
            await tx
              .update(housePermissions)
              .set({ defaultForYou: next, updatedAt: ctx.now })
              .where(
                and(
                  eq(housePermissions.houseId, houseId),
                  eq(housePermissions.principalId, perm.principalId),
                ),
              );
          }
        }
        const [house] = await tx
          .select({ revision: houses.revision })
          .from(houses)
          .where(eq(houses.id, houseId));
        if (house) {
          const nextRevision = house.revision + 1;
          await tx
            .update(houses)
            .set({ revision: nextRevision, updatedAt: ctx.now })
            .where(eq(houses.id, houseId));
          const services = ctx.services;
          const burrowId = ctx.burrow.id;
          ctx.after(async () => {
            const svc = houseServiceFor(services);
            await svc.refreshBurrow(burrowId);
            svc.emitReset(burrowId, nextRevision, houseId);
          });
        }
        houseAutomationsAfterCommit(ctx, null);
      }
    }
    await tx.delete(houseHaAutomationImports).where(eq(houseHaAutomationImports.id, row.id));
    await ctx.emit({
      type: 'house.ha_automation_removed',
      kind: 'System',
      text: null,
      where: 'House',
      payload: { houseId, whombatId: row.id, kind: row.itemKind, haEntityId: row.haEntityId },
    });
    const services = ctx.services;
    const burrowId = ctx.burrow.id;
    ctx.after(async () => {
      await notifyHouseHaAutomationRuntime(services, { burrowId, houseId, whombatIds: [row.id] });
      await followHouseHaOriginalsAgain(services, burrowId);
    });
    return { removed: true as const, whombatId: row.id };
  },
});

export const HOUSE_HA_AUTOMATION_COMMANDS = [
  houseHaAlarmPanelSet,
  houseHaAutomationsSaveSnapshot,
  houseHaAutomationsImport,
  houseHaAutomationsSetEnabled,
  houseHaAutomationsSwitchedOff,
  houseHaAutomationsRemove,
];
