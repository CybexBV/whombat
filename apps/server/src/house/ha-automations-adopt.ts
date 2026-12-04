/**
 * Brought-over Home Assistant automations join the Automations list when their owner turns one on. The automation
 * becomes one of Whombat's own under the same `aut_` id, the helpers and scripts it uses become house helpers and
 * sequences under their `hhp_` and `hsq_` ids, and the server's engine runs it like any house automation. From then on
 * it doesn't need its Home Assistant source: the brought-over record keeps only what the Home Assistant page shows
 * (whether Home Assistant's original is still on) and follows the automation (`ha-automations-follow.ts`).
 *
 * Before it is turned on, every device it acts on must be one Whombat can change: a device still in Home Assistant
 * only while that connection may make changes. Otherwise it is refused, naming the device, so it never runs while
 * doing nothing.
 */
import {
  type AutomationDefinition,
  checkHouseAutomationAllowed,
  checkHouseSequenceAllowed,
  checkSceneAllowed,
  HOUSE_SCENES_MAX,
  type HouseAutomationProgram,
  type HouseAutomationStep,
  type HouseSceneAction,
  type HouseSceneTargetAction,
  haImportInventoryKey,
  hasDuplicateSceneActions,
  houseSceneDefinitionToActions,
  isCapabilityAllowedInScene,
  nestedStepLists,
  sceneActionFitsCapability,
  validateDefinition,
} from '@whombat/core';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { ApplyContext } from '../commit/types';
import type { Db, Tx } from '../db/client';
import {
  automations,
  automationVersions,
  houseAutomations,
  houseDevices,
  houseHaAutomationImports,
  houseHelpers,
  houseInventories,
  houseInventoryDecisions,
  houseScenes,
  houseSequences,
  houseSources,
  houses,
} from '../db/schema/index';
import { ensurePersonalDm } from '../domain/personal-dm';
import { ApiError } from '../lib/errors';
import { loadPrincipalRow } from '../read/principals';
import { capKey, type HouseAutomationCatalog, loadHouseAutomationCatalog } from './automations-lookup';
import { houseAutomationsAfterCommit } from './automations-notify';
import { followAdoptedAutomation, usesBroughtOverId } from './ha-automations-follow';
import { houseServiceFor } from './service';

type ImportRow = typeof houseHaAutomationImports.$inferSelect;

/** Why a device stops a brought-over automation from being turned on. */
export type UnwritableWhy = 'look_only' | 'read_only' | 'gone';

const ITEM_ID = /"((?:hhp|hsq|hsc)_[A-Za-z0-9_-]{1,64})"/g;

function conflict(code: string, message: string, extra?: Record<string, unknown>): ApiError {
  return new ApiError('conflict', message, { details: { code, ...extra } });
}

/** The helpers, scripts and scenes a program or script uses, followed through the scripts it runs. */
function neededItems(root: unknown, imports: ReadonlyMap<string, ImportRow>, excludeId?: string) {
  const out = { helpers: [] as ImportRow[], sequences: [] as ImportRow[], scenes: [] as ImportRow[] };
  const seen = new Set<string>(excludeId ? [excludeId] : []);
  const visit = (value: unknown) => {
    for (const match of JSON.stringify(value).matchAll(ITEM_ID)) {
      const id = match[1] as string;
      if (seen.has(id)) continue;
      seen.add(id);
      const row = imports.get(id);
      if (!row) continue;
      if (row.itemKind === 'helper') out.helpers.push(row);
      else if (row.itemKind === 'scene') out.scenes.push(row);
      else if (row.itemKind === 'script') {
        out.sequences.push(row);
        visit(row.sequence);
      }
    }
  };
  visit(root);
  return out;
}

/** Every house device named anywhere in `value`: triggers, conditions and steps, nested ones included. */
function namedDeviceIds(value: unknown, into: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) namedDeviceIds(item, into);
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    if (key === 'deviceId' && typeof item === 'string') into.add(item);
    else namedDeviceIds(item, into);
  }
}

/**
 * The first device a brought-over automation, script or scene acts on that Whombat can't change now: one still
 * in Home Assistant whose connection is Look only, one only read, or one no longer in the house.
 */
async function firstUnwritableTarget(
  tx: Tx,
  catalog: HouseAutomationCatalog,
  targets: readonly Pick<HouseSceneTargetAction, 'deviceId' | 'capabilityId'>[],
): Promise<{ deviceId: string; deviceName: string | null; why: UnwritableWhy } | null> {
  for (const target of targets) {
    const cap = catalog.capabilities.get(capKey(target.deviceId, target.capabilityId));
    if (cap && !cap.info.readOnly) continue;
    if (cap) {
      const why = cap.lookOnly ? 'look_only' : 'read_only';
      return { deviceId: target.deviceId, deviceName: cap.info.deviceName, why };
    }
    const [dev] = await tx
      .select({ name: houseDevices.name })
      .from(houseDevices)
      .where(eq(houseDevices.id, target.deviceId));
    return { deviceId: target.deviceId, deviceName: dev?.name ?? null, why: 'gone' };
  }
  return null;
}

async function firstUnwritableDevice(
  tx: Tx,
  catalog: HouseAutomationCatalog,
  stepLists: readonly (readonly HouseAutomationStep[])[],
): Promise<{ deviceId: string; deviceName: string | null; why: UnwritableWhy } | null> {
  const targets: Pick<HouseSceneTargetAction, 'deviceId' | 'capabilityId'>[] = [];
  const seenScenes = new Set<string>();
  const walkSteps = (steps: readonly HouseAutomationStep[]) => {
    for (const step of steps) {
      if (step.kind === 'capability') {
        targets.push({ deviceId: step.deviceId, capabilityId: step.capabilityId });
      } else if (step.kind === 'scene' && !seenScenes.has(step.sceneId)) {
        seenScenes.add(step.sceneId);
        const scene = catalog.scenes.get(step.sceneId);
        if (scene) {
          for (const a of scene.actions) targets.push({ deviceId: a.deviceId, capabilityId: a.capabilityId });
        }
      }
      for (const nested of nestedStepLists(step)) walkSteps(nested.steps);
    }
  };
  for (const steps of stepLists) walkSteps(steps);
  return firstUnwritableTarget(tx, catalog, targets);
}

/** Where an adopted automation posts what it says: the owner's Chat, as for any automation they make. */
async function ownersChat(ctx: ApplyContext): Promise<string> {
  const { automationAgent } = await import('../automations/authority');
  const agent = await automationAgent(ctx.tx, ctx.burrow.id);
  const owner = await loadPrincipalRow(ctx.tx, ctx.actor.id);
  if (!agent || !owner)
    throw new ApiError('bad_request', 'There is no chat for it to post in.', {
      details: { code: 'not_found' },
    });
  return ensurePersonalDm(ctx, agent, owner);
}

/** Adopts one brought-over Home Assistant helper into `house_helpers` under its `hhp_` id. */
export async function adoptBroughtOverHelper(
  ctx: ApplyContext,
  houseId: string,
  row: ImportRow,
): Promise<boolean> {
  if (!row.helperDefinition || !row.helperState) {
    throw conflict('not_movable', 'That helper can’t be added to Whombat.');
  }
  const inserted = await ctx.tx
    .insert(houseHelpers)
    .values({
      id: row.id,
      burrowId: ctx.burrow.id,
      houseId,
      definition: row.helperDefinition,
      state: row.helperState,
      changedAtMs: row.helperState.changedAt,
      updatedAt: ctx.now,
    })
    .onConflictDoNothing()
    .returning({ id: houseHelpers.id });
  if (!row.enabled) {
    await ctx.tx
      .update(houseHaAutomationImports)
      .set({ enabled: true, revision: row.revision + 1, updatedAt: ctx.now })
      .where(eq(houseHaAutomationImports.id, row.id));
  }
  if (inserted.length > 0) {
    await ctx.emit({
      type: 'house.helper.saved',
      kind: 'System',
      text: `Brought over the house helper “${row.name}”`,
      where: 'House',
      payload: { helperId: row.id, kind: row.helperDefinition.kind, source: 'home_assistant' },
    });
    houseAutomationsAfterCommit(ctx, null);
  }
  return inserted.length > 0 || !row.enabled;
}

/** Adopts one brought-over Home Assistant scene into `house_scenes` under its `hsc_` id. */
export async function adoptBroughtOverScene(
  ctx: ApplyContext,
  houseId: string,
  row: ImportRow,
): Promise<boolean> {
  const tx = ctx.tx;
  const [existingScene] = await tx
    .select({ id: houseScenes.id })
    .from(houseScenes)
    .where(and(eq(houseScenes.id, row.id), eq(houseScenes.houseId, houseId)));
  if (!existingScene) {
    if (!row.scene) {
      throw conflict(
        'uses_scene',
        'It uses a scene brought over from Home Assistant, and that scene can’t run here.',
        { sceneName: row.name },
      );
    }
    const rawActions = houseSceneDefinitionToActions(row.scene);
    if (!rawActions || rawActions.length === 0 || hasDuplicateSceneActions(rawActions)) {
      throw conflict('not_movable', 'That scene can’t run in Whombat.');
    }
    const [house] = await tx.select().from(houses).where(eq(houses.id, houseId));
    if (!house) throw new ApiError('not_found', 'House is gone.', { details: { code: 'not_found' } });
    const existingScenes = await tx
      .select({ id: houseScenes.id, position: houseScenes.position })
      .from(houseScenes)
      .where(eq(houseScenes.houseId, houseId));
    if (existingScenes.length >= HOUSE_SCENES_MAX) {
      throw conflict('scene_limit', 'This house already has the maximum number of scenes.');
    }

    const catalog = await loadHouseAutomationCatalog(tx, ctx.services, ctx.burrow.id);
    if (!catalog) throw new ApiError('not_found', 'House is gone.', { details: { code: 'not_found' } });
    const unwritable = await firstUnwritableTarget(tx, catalog, row.scene.actions);
    if (unwritable) {
      throw conflict('device_not_writable', 'It needs a device Whombat can’t change.', { ...unwritable });
    }
    const allow = checkSceneAllowed(row.scene, {
      ...catalog.lookup,
      phase: 'save',
      triggeredByAlarm: false,
    });
    if (!allow.allowed) {
      throw conflict('not_movable', 'That scene can’t run in Whombat any more.', {
        allowlistCode: allow.nestedCode ?? allow.code,
      });
    }

    const deviceIds = [...new Set(rawActions.map((a) => a.deviceId))];
    const devRows = await tx
      .select({
        id: houseDevices.id,
        roomId: houseDevices.roomId,
        hidden: houseDevices.hidden,
        goneAt: houseDevices.goneAt,
        deviceClass: houseDevices.deviceClass,
        ownerSetClass: houseDevices.ownerSetClass,
      })
      .from(houseDevices)
      .where(and(eq(houseDevices.houseId, houseId), inArray(houseDevices.id, deviceIds)));
    const devById = new Map(devRows.map((d) => [d.id, d]));

    const normalizedActions: HouseSceneAction[] = [];
    const roomIds = new Set<string | null>();
    for (const item of rawActions) {
      const dev = devById.get(item.deviceId);
      const resolved = catalog.capabilities.get(capKey(item.deviceId, item.capabilityId));
      if (
        !dev ||
        dev.hidden ||
        dev.goneAt !== null ||
        !resolved ||
        (dev.ownerSetClass && dev.deviceClass === 'door') ||
        !isCapabilityAllowedInScene(resolved.info) ||
        !sceneActionFitsCapability(resolved.info.kind, item.action)
      ) {
        throw conflict('not_movable', 'That scene can’t run in Whombat any more.');
      }
      roomIds.add(dev.roomId);
      const normalizedAction =
        item.action.kind === 'set_temperature'
          ? { ...item.action, unit: item.action.unit ?? house.temperatureUnit }
          : item.action;
      normalizedActions.push({
        deviceId: item.deviceId,
        capabilityId: item.capabilityId,
        action: normalizedAction,
      });
    }

    const commonRoomId = roomIds.size === 1 ? ([...roomIds][0] ?? null) : null;
    const maxPos = existingScenes.reduce((m, s) => Math.max(m, s.position), -1);
    const nextRevision = house.revision + 1;
    await tx
      .insert(houseScenes)
      .values({
        id: row.id,
        houseId,
        roomId: commonRoomId,
        name: row.name.trim().slice(0, 80) || row.id,
        icon: null,
        position: maxPos + 1,
        actions: normalizedActions,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })
      .onConflictDoNothing();
    await tx.update(houses).set({ revision: nextRevision, updatedAt: ctx.now }).where(eq(houses.id, houseId));
    await ctx.emit({
      type: 'house.scene_saved',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        houseId,
        sceneId: row.id,
        roomId: commonRoomId,
        actionCount: normalizedActions.length,
        created: true,
        source: 'home_assistant',
      },
    });
    const services = ctx.services;
    const burrowId = ctx.burrow.id;
    ctx.after(async () => {
      const svc = houseServiceFor(services);
      await svc.refreshBurrow(burrowId);
      svc.emitReset(burrowId, nextRevision, houseId);
    });
    houseAutomationsAfterCommit(ctx, null);
  }
  if (!row.enabled) {
    await tx
      .update(houseHaAutomationImports)
      .set({ enabled: true, revision: row.revision + 1, updatedAt: ctx.now })
      .where(eq(houseHaAutomationImports.id, row.id));
  }
  return !existingScene || !row.enabled;
}

/** Adopts one brought-over Home Assistant script (and what it needs) into `house_sequences` under its `hsq_` id. */
export async function adoptBroughtOverScript(
  ctx: ApplyContext,
  houseId: string,
  row: ImportRow,
): Promise<boolean> {
  const tx = ctx.tx;
  if (!row.sequence) {
    throw conflict('not_movable', 'That script can’t be added to Whombat.');
  }
  const imports = new Map(
    (
      await tx.select().from(houseHaAutomationImports).where(eq(houseHaAutomationImports.houseId, houseId))
    ).map((r) => [r.id, r]),
  );
  const needs = neededItems(row.sequence, imports, row.id);
  for (const helper of needs.helpers) await adoptBroughtOverHelper(ctx, houseId, helper);
  for (const scene of needs.scenes) await adoptBroughtOverScene(ctx, houseId, scene);

  const scriptsToInsert = [...needs.sequences, row];
  let insertedAny = false;
  for (const script of scriptsToInsert) {
    if (!script.sequence) continue;
    const ins = await tx
      .insert(houseSequences)
      .values({
        id: script.id,
        burrowId: ctx.burrow.id,
        houseId,
        definition: script.sequence,
        updatedAt: ctx.now,
      })
      .onConflictDoNothing()
      .returning({ id: houseSequences.id });
    if (ins.length > 0) insertedAny = true;
  }

  const catalog = await loadHouseAutomationCatalog(tx, ctx.services, ctx.burrow.id);
  if (!catalog) throw new ApiError('not_found', 'House is gone.', { details: { code: 'not_found' } });
  const stepLists = scriptsToInsert.flatMap((s) => {
    const seq = catalog.sequences.get(s.id) ?? s.sequence;
    return seq ? [seq.steps] : [];
  });
  const unwritable = await firstUnwritableDevice(tx, catalog, stepLists);
  if (unwritable) {
    throw conflict('device_not_writable', 'It needs a device Whombat can’t change.', { ...unwritable });
  }
  const allow = checkHouseSequenceAllowed(row.sequence, catalog.lookup);
  if (!allow.allowed) {
    throw conflict('not_movable', 'That script can’t run in Whombat any more.', {
      allowlistCode: allow.nestedCode ?? allow.code,
    });
  }

  for (const script of scriptsToInsert) {
    if (!script.enabled) {
      await tx
        .update(houseHaAutomationImports)
        .set({ enabled: true, revision: script.revision + 1, updatedAt: ctx.now })
        .where(eq(houseHaAutomationImports.id, script.id));
    }
  }
  if (insertedAny) {
    await ctx.emit({
      type: 'house.sequence.saved',
      kind: 'System',
      text: `Brought over the house sequence “${row.name}”`,
      where: 'House',
      payload: { sequenceId: row.id, revision: row.sequence.revision, source: 'home_assistant' },
    });
    houseAutomationsAfterCommit(ctx, null);
  }
  return insertedAny || !row.enabled;
}

/**
 * Turns a brought-over automation on: adopts any helpers, scenes and scripts it needs, refuses when a scene can't be
 * adopted, a device can't be changed or the safety rules refuse; otherwise adopts or switches it on in the Automations
 * list. The record follows inside the same commit.
 */
export async function turnOnBroughtOver(ctx: ApplyContext, houseId: string, row: ImportRow): Promise<void> {
  const tx = ctx.tx;
  const [existing] = await tx
    .select()
    .from(automations)
    .where(and(eq(automations.id, row.id), eq(automations.burrowId, ctx.burrow.id)))
    .for('update');
  if (existing?.deletedAt) throw conflict('import_not_found', 'Its Whombat automation was deleted.');
  // Adopted before, it is checked as it is now: its owner may have changed it in the Automations list since.
  const program = (existing ? await currentProgram(tx, existing) : null) ?? row.program;
  if (!program) throw conflict('not_movable', 'That one has to stay in Home Assistant.');
  const imports = new Map(
    (
      await tx.select().from(houseHaAutomationImports).where(eq(houseHaAutomationImports.houseId, houseId))
    ).map((r) => [r.id, r]),
  );
  const needs = neededItems(program, imports);

  // What it needs comes first, under the ids the automation names. One adopted before stays as its owner left it.
  for (const helper of needs.helpers) {
    await adoptBroughtOverHelper(ctx, houseId, helper);
  }
  for (const scene of needs.scenes) {
    await adoptBroughtOverScene(ctx, houseId, scene);
  }
  let insertedSequence = false;
  for (const script of needs.sequences) {
    if (!script.sequence) continue;
    const ins = await tx
      .insert(houseSequences)
      .values({
        id: script.id,
        burrowId: ctx.burrow.id,
        houseId,
        definition: script.sequence,
        updatedAt: ctx.now,
      })
      .onConflictDoNothing()
      .returning({ id: houseSequences.id });
    if (ins.length > 0) insertedSequence = true;
    if (!script.enabled) {
      await tx
        .update(houseHaAutomationImports)
        .set({ enabled: true, revision: script.revision + 1, updatedAt: ctx.now })
        .where(eq(houseHaAutomationImports.id, script.id));
    }
  }
  if (insertedSequence) houseAutomationsAfterCommit(ctx, null);

  const catalog = await loadHouseAutomationCatalog(tx, ctx.services, ctx.burrow.id);
  if (!catalog) throw new ApiError('not_found', 'House is gone.', { details: { code: 'not_found' } });
  const sequenceSteps = [...new Set(needs.sequences.map((s) => s.id))].flatMap((id) => {
    const seq = catalog.sequences.get(id);
    return seq ? [seq.steps] : [];
  });
  const unwritable = await firstUnwritableDevice(tx, catalog, [program.steps, ...sequenceSteps]);
  if (unwritable) {
    throw conflict('device_not_writable', 'It needs a device Whombat can’t change.', { ...unwritable });
  }
  // The house may have changed since it was brought over (a switch marked owner-only, say): the safety rules decide
  // again, on the house as it is now.
  const allow = checkHouseAutomationAllowed(program, catalog.lookup);
  if (!allow.allowed) {
    throw conflict('not_movable', 'It can’t run as a house automation any more.', {
      allowlistCode: allow.nestedCode ?? allow.code,
    });
  }

  const commands = await import('../automations/commands');
  if (existing) {
    await commands.setAutomationEnabled.apply(tx, ctx, { automationId: existing.id, enabled: true });
  } else {
    // Published as the owner's, checked as publishing checks any automation.
    const check = validateDefinition(
      { version: 1, conversationId: await ownersChat(ctx), triggers: [], steps: [], house: program },
      ctx.now.getTime(),
    );
    if (!check.ok) throw automationInvalid(check.problems[0]);
    const checked = await commands.referenceCheck(ctx, check.definition, true);
    if (checked.problems.length > 0) throw automationInvalid(checked.problems[0]);
    const name = commands.cap(row.name);
    await adopt(ctx, row, name, checked.definition);
    await commands.publishVersion(ctx, { id: row.id, name, currentVersion: null }, checked.definition, true, {
      checked: true,
    });
    const { publishAutomation } = await import('../automations/store');
    await publishAutomation(ctx, ctx.burrow.id, row.id);
  }
  // The house automation change followed it already; this covers the record when nothing changed there.
  await followAdoptedAutomation(ctx, row.id, true);
}

async function currentProgram(
  tx: Tx,
  auto: typeof automations.$inferSelect,
): Promise<HouseAutomationProgram | null> {
  if (auto.currentVersion === null) return null;
  const [version] = await tx
    .select({ definition: automationVersions.definition })
    .from(automationVersions)
    .where(and(eq(automationVersions.automationId, auto.id), eq(automationVersions.n, auto.currentVersion)));
  return version?.definition.house ?? null;
}

function automationInvalid(problem: string | undefined): ApiError {
  return new ApiError('bad_request', problem ?? 'It can’t run as a house automation.', {
    details: { code: 'automation_invalid' },
  });
}

/** The automation row itself, under the brought-over id, with a principal of its own as every automation has. */
async function adopt(
  ctx: ApplyContext,
  row: ImportRow,
  name: string,
  definition: AutomationDefinition,
): Promise<void> {
  const { createAutomationPrincipal } = await import('../automations/principal');
  const principalId = await createAutomationPrincipal(ctx, { name, createdAt: ctx.now });
  await ctx.tx.insert(automations).values({
    id: row.id,
    burrowId: ctx.burrow.id,
    name,
    description: '',
    status: 'draft',
    draftJson: JSON.parse(JSON.stringify(definition)),
    draftUpdatedById: ctx.actor.id,
    draftUpdatedAt: ctx.now,
    principalId,
    createdById: ctx.actor.id,
    createdAt: ctx.now,
    updatedAt: ctx.now,
  });
  await ctx.emit({
    type: 'automation.created',
    kind: 'System',
    text: `Brought over the automation “${name}” from Home Assistant`,
    where: null,
    payload: { automationId: row.id, source: 'home_assistant' },
  });
}

/** Turns a brought-over automation off: in the Automations list once adopted, else only its record. */
export async function turnOffBroughtOver(ctx: ApplyContext, row: ImportRow): Promise<void> {
  const [existing] = await ctx.tx
    .select()
    .from(automations)
    .where(and(eq(automations.id, row.id), eq(automations.burrowId, ctx.burrow.id)));
  if (existing && !existing.deletedAt && existing.status === 'published') {
    const { setAutomationEnabled } = await import('../automations/commands');
    await setAutomationEnabled.apply(ctx.tx, ctx, { automationId: existing.id, enabled: false });
  }
  await followAdoptedAutomation(ctx, row.id, false);
}

/** The Whombat automation a brought-over one became, when it was adopted and not deleted. */
export async function adoptedAutomation(tx: Db | Tx, burrowId: string, id: string) {
  const [row] = await tx
    .select()
    .from(automations)
    .where(and(eq(automations.id, id), eq(automations.burrowId, burrowId), isNull(automations.deletedAt)));
  return row ?? null;
}

/**
 * Which brought-over items became Whombat's own: an automation not deleted, a house helper, sequence or scene under the
 * same id.
 */
export async function adoptedImportIds(db: Db | Tx, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const list = [...ids];
  const [autos, helpers, sequences, scenes] = await Promise.all([
    db
      .select({ id: automations.id })
      .from(automations)
      .where(and(inArray(automations.id, list), isNull(automations.deletedAt))),
    db.select({ id: houseHelpers.id }).from(houseHelpers).where(inArray(houseHelpers.id, list)),
    db.select({ id: houseSequences.id }).from(houseSequences).where(inArray(houseSequences.id, list)),
    db.select({ id: houseScenes.id }).from(houseScenes).where(inArray(houseScenes.id, list)),
  ]);
  return new Set([...autos, ...helpers, ...sequences, ...scenes].map((r) => r.id));
}

/**
 * Brought-over items of these sources that still depend on them: an automation, helper, script or scene not yet
 * adopted, unless the owner dropped it in the Home Assistant inventory. Adopted ones stay when their Home Assistant
 * source goes.
 */
export async function broughtOverStillDependingOn(
  tx: Tx,
  sourceIds: readonly string[],
): Promise<string | null> {
  if (sourceIds.length === 0) return null;
  const rows = await tx
    .select()
    .from(houseHaAutomationImports)
    .where(inArray(houseHaAutomationImports.sourceId, [...sourceIds]));
  if (rows.length === 0) return null;
  const adopted = await adoptedImportIds(
    tx,
    rows.map((r) => r.id),
  );
  const waiting = rows.filter((r) => !adopted.has(r.id));
  if (waiting.length === 0) return null;
  const [drops, reads] = await Promise.all([
    tx
      .select({
        sourceId: houseInventoryDecisions.sourceId,
        itemKind: houseInventoryDecisions.itemKind,
        itemKey: houseInventoryDecisions.itemKey,
      })
      .from(houseInventoryDecisions)
      .where(
        and(
          inArray(houseInventoryDecisions.sourceId, [...sourceIds]),
          eq(houseInventoryDecisions.decision, 'drop'),
        ),
      ),
    tx
      .select({ sourceId: houseInventories.sourceId, snapshot: houseInventories.snapshot })
      .from(houseInventories)
      .where(inArray(houseInventories.sourceId, [...sourceIds])),
  ]);
  const dropped = new Set(drops.map((d) => `${d.sourceId}\u0000${d.itemKind}:${d.itemKey}`));
  const snapshotOf = new Map(reads.map((r) => [r.sourceId, r.snapshot]));
  const held = waiting.find((r) => {
    const key = haImportInventoryKey(snapshotOf.get(r.sourceId) ?? null, r.itemKind, r.haEntityId);
    return !dropped.has(`${r.sourceId}\u0000${r.itemKind}:${key}`);
  });
  return held?.id ?? null;
}

/**
 * A brought-over automation that is on and still uses a device of these sources that never moved off them (one it
 * starts on, checks or switches, its sequences' included), with its name, or null. Removing the source would leave it
 * on in the list while it never starts or its steps do nothing.
 */
export async function adoptedActingOnSources(
  tx: Tx,
  sourceIds: readonly string[],
): Promise<{ automationId: string; name: string } | null> {
  if (sourceIds.length === 0) return null;
  const sources = await tx
    .select({ houseId: houseSources.houseId })
    .from(houseSources)
    .where(inArray(houseSources.id, [...sourceIds]));
  const houseIds = [...new Set(sources.map((s) => s.houseId))];
  if (houseIds.length === 0) return null;
  const records = await tx
    .select({ id: houseHaAutomationImports.id })
    .from(houseHaAutomationImports)
    .where(
      and(
        inArray(houseHaAutomationImports.houseId, houseIds),
        eq(houseHaAutomationImports.itemKind, 'automation'),
        eq(houseHaAutomationImports.enabled, true),
      ),
    );
  if (records.length === 0) return null;
  const autos = await tx
    .select()
    .from(automations)
    .where(
      and(
        inArray(
          automations.id,
          records.map((r) => r.id),
        ),
        isNull(automations.deletedAt),
        eq(automations.status, 'published'),
      ),
    );
  const [seqRows, sceneRows] = await Promise.all([
    tx
      .select({ id: houseSequences.id, definition: houseSequences.definition })
      .from(houseSequences)
      .where(inArray(houseSequences.houseId, houseIds)),
    tx
      .select({ id: houseScenes.id, actions: houseScenes.actions })
      .from(houseScenes)
      .where(inArray(houseScenes.houseId, houseIds)),
  ]);
  const sequences = new Map(seqRows.map((r) => [r.id, r.definition]));
  const scenes = new Map(sceneRows.map((r) => [r.id, r.actions]));
  for (const auto of autos) {
    const program = await currentProgram(tx, auto);
    if (!program) continue;
    const deviceIds = new Set<string>();
    const seen = new Set<string>();
    const visit = (part: unknown) => {
      namedDeviceIds(part, deviceIds);
      for (const match of JSON.stringify(part).matchAll(/"((?:hsq|hsc)_[A-Za-z0-9_-]{1,64})"/g)) {
        const id = match[1] as string;
        if (seen.has(id)) continue;
        seen.add(id);
        const sequence = sequences.get(id);
        if (sequence) {
          visit(sequence.steps);
          continue;
        }
        const sceneActions = scenes.get(id);
        if (sceneActions) visit(sceneActions);
      }
    };
    visit({ triggers: program.triggers, conditions: program.conditions, steps: program.steps });
    if (deviceIds.size === 0) continue;
    const [left] = await tx
      .select({ id: houseDevices.id })
      .from(houseDevices)
      .where(and(inArray(houseDevices.id, [...deviceIds]), inArray(houseDevices.sourceId, [...sourceIds])))
      .limit(1);
    if (left) return { automationId: auto.id, name: auto.name };
  }
  return null;
}

/**
 * Every live automation, house sequence, or brought-over item in this house that references `id`
 * (a scene, helper, or script). Used to refuse deletion while something still depends on it.
 */
export async function itemUsersInHouse(
  tx: Tx,
  houseId: string,
  id: string,
): Promise<{ id: string; name: string }[]> {
  const named = (value: unknown) => JSON.stringify(value).includes(`"${id}"`);
  const seen = new Set<string>();
  const users: { id: string; name: string }[] = [];
  const add = (itemId: string, name: string) => {
    if (itemId === id || seen.has(itemId)) return;
    seen.add(itemId);
    users.push({ id: itemId, name });
  };

  const [sequences, definitions, imports] = await Promise.all([
    tx
      .select({ id: houseSequences.id, definition: houseSequences.definition })
      .from(houseSequences)
      .where(eq(houseSequences.houseId, houseId)),
    tx
      .select({ id: automations.id, name: automations.name, definition: automationVersions.definition })
      .from(houseAutomations)
      .innerJoin(automations, eq(automations.id, houseAutomations.automationId))
      .innerJoin(
        automationVersions,
        and(
          eq(automationVersions.automationId, automations.id),
          eq(automationVersions.n, automations.currentVersion),
        ),
      )
      .where(and(eq(houseAutomations.houseId, houseId), isNull(automations.deletedAt))),
    tx.select().from(houseHaAutomationImports).where(eq(houseHaAutomationImports.houseId, houseId)),
  ]);

  for (const s of sequences) {
    if (s.id !== id && named(s.definition)) add(s.id, s.definition.name);
  }
  for (const d of definitions) {
    if (named(d.definition.house)) add(d.id, d.name);
  }
  for (const o of imports) {
    if (o.id !== id && usesBroughtOverId(o, id)) add(o.id, o.name);
  }
  return users;
}

/**
 * What still uses an adopted helper, script or scene outside what was brought over: another house sequence, or a house
 * automation's current version (deleted ones aside). Null when nothing does.
 */
export async function adoptedItemUsedBy(tx: Tx, houseId: string, id: string): Promise<string | null> {
  const named = (value: unknown) => JSON.stringify(value).includes(`"${id}"`);
  const sequences = await tx
    .select({ id: houseSequences.id, definition: houseSequences.definition })
    .from(houseSequences)
    .where(eq(houseSequences.houseId, houseId));
  const sequence = sequences.find((s) => s.id !== id && named(s.definition));
  if (sequence) return sequence.id;
  const definitions = await tx
    .select({ id: automations.id, definition: automationVersions.definition })
    .from(houseAutomations)
    .innerJoin(automations, eq(automations.id, houseAutomations.automationId))
    .innerJoin(
      automationVersions,
      and(
        eq(automationVersions.automationId, automations.id),
        eq(automationVersions.n, automations.currentVersion),
      ),
    )
    .where(and(eq(houseAutomations.houseId, houseId), isNull(automations.deletedAt)));
  return definitions.find((d) => named(d.definition.house))?.id ?? null;
}
