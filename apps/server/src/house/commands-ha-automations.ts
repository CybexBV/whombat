/**
 * Commit-pipeline commands for bringing Home Assistant's automations, scripts, scenes and helpers into Whombat:
 * - `house.haAutomations.save_snapshot`: stores the last read of their configs and notes, for every brought-over
 *   automation, whether Home Assistant's original is still on.
 * - `house.haAutomations.import`: translates again inside the transaction and stores the owner's picks (and what they
 *   need), every automation off, named as in Home Assistant, with its Home Assistant id.
 * - `house.haAutomations.set_enabled`: turns a brought-over automation on or off, checking it against the safety
 *   allowlist again, and tells the moving flow "the replacement of X is on".
 * - `house.haAutomations.ha_switched_off`: records that Home Assistant's original is off.
 * - `house.haAutomations.remove`: removes a brought-over item nothing else uses.
 */
import {
  checkHouseAutomationAllowed,
  type HouseAllowlistLookup,
  HouseAutomationProgram,
  HouseHaItemKind,
  HouseHaMigrationSnapshot,
  type HouseHaMigrationSnapshot as HouseHaMigrationSnapshotType,
  type HouseHaProposalSummaryCounts,
  HouseHelperDefinition,
  HouseSceneDefinition,
  HouseSequenceDefinition,
  HouseSourceId,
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
  houseHaAutomationImports,
  houseHaAutomationSnapshots,
  houseSources,
  houses,
} from '../db/schema/index';
import { ownerOnlyError } from '../domain/people-on-whombat';
import { thePerson } from '../domain/the-person';
import { ApiError, notFound } from '../lib/errors';
import { importRecordOf, loadHaTranslationContext, loadImportRows } from './ha-automations-context';
import {
  houseHaAutomationRuntimeAvailable,
  notifyHouseHaAutomationRuntime,
  notifyHouseHaReplacement,
} from './ha-automations-hook';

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
  const existing = (await loadImportRows(tx, houseId, sourceId)).map(importRecordOf);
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

async function proposalCounts(
  tx: Tx,
  houseId: string,
  sourceId: string,
  snapshot: HouseHaMigrationSnapshotType,
  translationCtx: Awaited<ReturnType<typeof loadHaTranslationContext>>['ctx'],
): Promise<HouseHaProposalSummaryCounts> {
  const imports = (await loadImportRows(tx, houseId, sourceId)).map(importRecordOf);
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
      const haSwitchedOffAt = seen ? null : row.haSwitchedOffAt;
      const bothOn = row.enabled && seen;
      const bothOnSince = bothOn ? (row.bothOnSince ?? ctx.now) : null;
      if (
        seen === row.haEnabledLastSeen &&
        haSwitchedOffAt === row.haSwitchedOffAt &&
        (bothOnSince?.getTime() ?? null) === (row.bothOnSince?.getTime() ?? null)
      ) {
        continue;
      }
      await tx
        .update(houseHaAutomationImports)
        .set({ haEnabledLastSeen: seen, haSwitchedOffAt, bothOnSince, updatedAt: ctx.now })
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
    });

    return { sourceId, imported: inserted.map(importRecordOf), skipped, counts };
  },
});

/** Builds the allowlist's view from the house as it is now plus everything already brought over. */
async function currentAllowlistLookup(
  tx: Tx,
  ctx: ApplyContext,
  houseId: string,
): Promise<HouseAllowlistLookup> {
  const { ctx: translationCtx } = await loadHaTranslationContext(tx, ctx.burrow.id, ctx.now.getTime());
  const caps = new Map(translationCtx.capabilities.map((c) => [`${c.deviceId}:${c.capabilityId}`, c]));
  const rows = await loadImportRows(tx, houseId);
  const sequences = new Map(rows.flatMap((r) => (r.sequence ? [[r.sequence.id, r.sequence] as const] : [])));
  const scenes = new Map(rows.flatMap((r) => (r.scene ? [[r.scene.id, r.scene] as const] : [])));
  const helpers = new Map(
    rows.flatMap((r) => (r.helperDefinition ? [[r.helperDefinition.id, r.helperDefinition] as const] : [])),
  );
  return {
    getCapability: (deviceId, capabilityId) => caps.get(`${deviceId}:${capabilityId}`),
    getSequence: (id) => sequences.get(id),
    getScene: (id) => scenes.get(id),
    getHelper: (id) => helpers.get(id),
    houseClimateLimits: translationCtx.houseClimateLimits,
    houseTempUnit: translationCtx.houseTempUnit,
  };
}

/** Turns a brought-over automation on or off; on is refused while nothing on this box runs house automations. */
export const houseHaAutomationsSetEnabled = defineCommand({
  name: 'house.haAutomations.set_enabled',
  schema: z.object({
    whombatId: HouseHaWhombatIdInput,
    enabled: z.boolean(),
    revision: z.number().int().min(1).optional(),
  }),
  async apply(tx, ctx, input) {
    const { houseId, row } = await requireOwnerAndImport(tx, ctx, input.whombatId);
    if (row.itemKind !== 'automation' || !row.program) {
      throw new ApiError('bad_request', 'Only automations are turned on or off.', {
        details: { code: 'invalid_target' },
      });
    }
    if (input.revision !== undefined && input.revision !== row.revision) {
      throw conflict('stale', 'It changed since you looked; have another look.', { revision: row.revision });
    }
    if (row.enabled === input.enabled) {
      return { record: importRecordOf(row), changed: false };
    }
    if (input.enabled) {
      if (!houseHaAutomationRuntimeAvailable(ctx.services)) {
        throw conflict('house_automations_unavailable', 'House automations can’t run on this Whombat yet.');
      }
      // The house may have changed since it was brought over (a switch marked owner-only, a device gone):
      // the allowlist decides again before it can run.
      const lookup = await currentAllowlistLookup(tx, ctx, houseId);
      const allow = checkHouseAutomationAllowed(row.program, lookup);
      if (!allow.allowed) {
        throw conflict('not_movable', 'It can’t run as a house automation any more.', {
          allowlistCode: allow.nestedCode ?? allow.code,
        });
      }
    }

    const revision = row.revision + 1;
    const haStillEnabled = row.haEnabledLastSeen && row.haSwitchedOffAt === null;
    const bothOn = input.enabled && haStillEnabled;
    const [updated] = await tx
      .update(houseHaAutomationImports)
      .set({
        enabled: input.enabled,
        revision,
        program: { ...row.program, revision },
        bothOnSince: bothOn ? (row.bothOnSince ?? ctx.now) : null,
        updatedAt: ctx.now,
      })
      .where(eq(houseHaAutomationImports.id, row.id))
      .returning();
    if (!updated) throw notFound('House automation');

    await ctx.emit({
      type: input.enabled ? 'house.ha_automation_replacement_on' : 'house.ha_automation_replacement_off',
      kind: 'System',
      text: null,
      where: 'House',
      payload: {
        houseId,
        sourceId: row.sourceId,
        whombatId: row.id,
        haEntityId: row.haEntityId,
        haSourceId: row.haSourceId,
        haStillEnabled,
        bothOn,
        revision,
      },
    });

    const services = ctx.services;
    const burrowId = ctx.burrow.id;
    const at = ctx.at;
    ctx.after(async () => {
      await notifyHouseHaAutomationRuntime(services, { burrowId, houseId, whombatIds: [row.id] });
      await notifyHouseHaReplacement(services, {
        burrowId,
        houseId,
        sourceId: row.sourceId,
        whombatId: row.id,
        haEntityId: row.haEntityId,
        haSourceId: row.haSourceId,
        name: row.name,
        on: input.enabled,
        haStillEnabled,
        at,
      });
    });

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

function referencesId(row: typeof houseHaAutomationImports.$inferSelect, id: string): boolean {
  const json = JSON.stringify([row.program, row.sequence, row.scene]);
  return json.includes(`"${id}"`);
}

/** Removes a brought-over item: an automation only once it is off, a helper/script/scene only when unused. */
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
      const user = others.find((o) => o.id !== row.id && referencesId(o, row.id));
      if (user) throw conflict('in_use', 'Something brought over still uses it.', { usedBy: user.id });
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
    });
    return { removed: true as const, whombatId: row.id };
  },
});

export const HOUSE_HA_AUTOMATION_COMMANDS = [
  houseHaAutomationsSaveSnapshot,
  houseHaAutomationsImport,
  houseHaAutomationsSetEnabled,
  houseHaAutomationsSwitchedOff,
  houseHaAutomationsRemove,
];
