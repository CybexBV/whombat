/**
 * Home Assistant's alarm panel moving onto Whombat's alarm. The owner sets Whombat's alarm up by hand, then says on
 * the brought-over list that a Home Assistant alarm panel (Alarmo, `manual`, a panel's integration) is Whombat's alarm
 * now (`haPanels` in the alarm's settings). From then on:
 * - the translator sees Whombat's alarm under that panel's entity id and Home Assistant device, so automations,
 *   scripts and scenes that arm, disarm or watch the panel use Whombat's alarm (`addWhombatAlarmForTranslation`);
 * - brought-over items not turned on yet are translated again at once, both ways;
 * - automations and scripts already turned on that use the panel switch over to Whombat's alarm (a new version of
 *   each), and stay there when the owner takes the panel back: they are Whombat's own by then.
 *
 * Disarming stays as safe as ever: an automation the owner made may turn the alarm off, says so on its page, and the
 * alarm judges every ask.
 */
import {
  type AutomationDefinition,
  type HouseAlarmConfig,
  type HouseAlarmHaPanel,
  HouseAlarmHaPanelEntityId,
  type HouseAutomationCapabilityInfo,
  HouseAutomationProgram,
  type HouseHaAlarmPanel,
  type HouseHaDeviceMapping,
  HouseSceneDefinition,
  HouseSequenceDefinition,
  HouseSourceId,
} from '@whombat/core';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { type ApplyContext, defineCommand } from '../commit/types';
import type { Db, Tx } from '../db/client';
import {
  automations,
  automationVersions,
  houseAlarms,
  houseCapabilities,
  houseDevices,
  houseHaAutomationImports,
  houseSequences,
  houseSources,
  houses,
} from '../db/schema/index';
import { ownerOnlyError } from '../domain/people-on-whombat';
import { thePerson } from '../domain/the-person';
import { ApiError, notFound } from '../lib/errors';
import { houseAutomationsAfterCommit } from './automations-notify';
import { notifyHouseHaAutomationRuntime } from './ha-automations-hook';
import { houseServiceFor } from './service';

type AlarmRow = typeof houseAlarms.$inferSelect;

/** Whombat's alarm as the translator and the safety rules see it: the same built-in capability automations use. */
function whombatAlarmInfo(row: AlarmRow, entityId: string | null): HouseAutomationCapabilityInfo {
  return {
    deviceId: row.deviceId as HouseAutomationCapabilityInfo['deviceId'],
    capabilityId: row.capabilityId as HouseAutomationCapabilityInfo['capabilityId'],
    deviceName: row.config.name,
    capabilityName: row.config.name,
    roomName: null,
    entityId,
    engine: 'native',
    placement: 'room',
    deviceClass: 'door',
    ownerSetClass: true,
    available: true,
    readOnly: false,
    kind: 'alarm',
    seenWith: 'doors',
    actedWith: 'doors',
    meta: {
      deviceClass: 'alarm',
      unit: null,
      min: null,
      max: null,
      step: null,
      doorKind: 'alarm',
      needsCode: false,
      supportsArmNight: true,
      isWhombatAlarm: true,
      ...(row.config.trial ? { alarmTrial: true } : {}),
    },
    deviceClimateLimits: null,
  };
}

/** The panels this alarm stands in for: none while it is switched off. */
function activePanels(row: AlarmRow | undefined): readonly HouseAlarmHaPanel[] {
  return row?.config.enabled ? (row.config.haPanels ?? []) : [];
}

/**
 * Puts Whombat's alarm into the translator's view of the house while it is switched on: under the entity id and Home
 * Assistant device of every panel the owner said it stands in for, in place of that panel, so nothing brought over
 * reaches the old panel any more.
 */
export async function addWhombatAlarmForTranslation(
  db: Db | Tx,
  houseId: string,
  capabilities: HouseAutomationCapabilityInfo[],
  devices: HouseHaDeviceMapping[],
): Promise<void> {
  const [row] = await db.select().from(houseAlarms).where(eq(houseAlarms.houseId, houseId));
  if (!row?.config.enabled) return;
  const panels = activePanels(row);
  if (panels.length === 0) {
    capabilities.push(whombatAlarmInfo(row, null));
    return;
  }
  const panelCaps = await panelCapabilities(db, houseId, panels);
  const replaced = new Set(panelCaps.map((p) => p.capabilityId));
  for (let i = capabilities.length - 1; i >= 0; i--) {
    if (replaced.has(capabilities[i]?.capabilityId ?? '')) capabilities.splice(i, 1);
  }
  for (const panel of panels) capabilities.push(whombatAlarmInfo(row, panel.entityId));
  // A device action or trigger names a panel's Home Assistant device: each of them reaches Whombat's alarm too.
  const haDevices = new Map<string, string | null>();
  for (const p of panelCaps)
    if (p.deviceExternalId && !haDevices.has(p.deviceExternalId))
      haDevices.set(p.deviceExternalId, p.entityId?.toLowerCase() ?? null);
  const deviceId = row.deviceId as HouseHaDeviceMapping['deviceId'];
  if (haDevices.size === 0) devices.push({ deviceId, roomId: null, deviceExternalId: null, entityId: null });
  for (const [deviceExternalId, entityId] of haDevices)
    devices.push({ deviceId, roomId: null, deviceExternalId, entityId });
}

/** The house capabilities that are these panels on their Home Assistant sources. */
async function panelCapabilities(db: Db | Tx, houseId: string, panels: readonly HouseAlarmHaPanel[]) {
  if (panels.length === 0) return [];
  const rows = await db
    .select({
      capabilityId: houseCapabilities.id,
      deviceId: houseCapabilities.deviceId,
      sourceId: houseCapabilities.sourceId,
      entityId: houseCapabilities.entityId,
      deviceExternalId: houseDevices.deviceExternalId,
    })
    .from(houseCapabilities)
    .innerJoin(houseDevices, eq(houseDevices.id, houseCapabilities.deviceId))
    .where(
      and(
        eq(houseCapabilities.houseId, houseId),
        inArray(
          houseCapabilities.entityId,
          panels.map((p) => p.entityId),
        ),
      ),
    );
  return rows.filter((r) =>
    panels.some((p) => p.sourceId === r.sourceId && p.entityId === r.entityId?.toLowerCase()),
  );
}

/** The Home Assistant alarm panels on one source, and whether Whombat's alarm stands in for each. */
export async function haAlarmPanelsOf(
  db: Db | Tx,
  houseId: string,
  sourceId: string,
): Promise<{ alarmPanels: HouseHaAlarmPanel[]; whombatAlarmOn: boolean }> {
  const [[alarm], rows] = await Promise.all([
    db.select().from(houseAlarms).where(eq(houseAlarms.houseId, houseId)),
    db
      .select({
        entityId: houseCapabilities.entityId,
        name: houseCapabilities.name,
        kind: houseCapabilities.kind,
      })
      .from(houseCapabilities)
      .innerJoin(houseDevices, eq(houseDevices.id, houseCapabilities.deviceId))
      .where(
        and(
          eq(houseCapabilities.houseId, houseId),
          eq(houseCapabilities.sourceId, sourceId),
          eq(houseCapabilities.kind, 'alarm'),
          isNull(houseDevices.goneAt),
        ),
      ),
  ]);
  const mapped = new Set(
    (alarm?.config.haPanels ?? []).filter((p) => p.sourceId === sourceId).map((p) => p.entityId),
  );
  const byEntity = new Map<string, HouseHaAlarmPanel>();
  for (const r of rows) {
    const entityId = r.entityId?.toLowerCase();
    if (!entityId?.startsWith('alarm_control_panel.')) continue;
    byEntity.set(entityId, { entityId, name: r.name.slice(0, 120), usesWhombatAlarm: mapped.has(entityId) });
  }
  // A panel the owner moved stays on the list after Home Assistant stops reporting it, so it can be taken back.
  for (const entityId of mapped) {
    if (!byEntity.has(entityId)) byEntity.set(entityId, { entityId, name: entityId, usesWhombatAlarm: true });
  }
  return {
    alarmPanels: [...byEntity.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, 16),
    whombatAlarmOn: alarm?.config.enabled === true,
  };
}

type CapRef = { deviceId: string; capabilityId: string };

/**
 * `value` with every reference to one of `from` pointed at `to`: triggers, conditions and steps, nested ones
 * included. Null when nothing named them.
 */
export function rebindCapabilityRefs<T>(value: T, from: readonly CapRef[], to: CapRef): T | null {
  const hit = (o: Record<string, unknown>) =>
    from.some((f) => o.deviceId === f.deviceId && o.capabilityId === f.capabilityId);
  let changed = false;
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!v || typeof v !== 'object') return v;
    const o = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, inner] of Object.entries(o)) out[k] = walk(inner);
    if (hit(o)) {
      changed = true;
      out.deviceId = to.deviceId;
      out.capabilityId = to.capabilityId;
    }
    return out;
  };
  const next = walk(value) as T;
  return changed ? next : null;
}

const OWNER_ONLY_MSG = 'Moving Home Assistant’s alarm over is for the owner of this Whombat only.';

/**
 * The owner says whether Whombat's alarm stands in for one of a Home Assistant source's alarm panels. Brought-over
 * items not turned on yet are translated again; those already on that use the panel move to Whombat's alarm.
 */
export const houseHaAlarmPanelSet = defineCommand({
  name: 'house.haAutomations.alarm_panel',
  schema: z.object({
    sourceId: HouseSourceId,
    entityId: HouseAlarmHaPanelEntityId,
    usesWhombatAlarm: z.boolean(),
  }),
  async apply(tx, ctx, input) {
    const owner = await thePerson(tx, ctx.burrow.id);
    if (!owner || ctx.actor.kind !== 'person' || ctx.actor.id !== owner.id)
      throw ownerOnlyError(OWNER_ONLY_MSG);
    const [house] = await tx.select({ id: houses.id }).from(houses).where(eq(houses.burrowId, ctx.burrow.id));
    if (!house) throw notFound('House');
    const [src] = await tx
      .select({ id: houseSources.id, engine: houseSources.engine })
      .from(houseSources)
      .where(and(eq(houseSources.id, input.sourceId), eq(houseSources.houseId, house.id)));
    if (src?.engine !== 'homeassistant') throw notFound('Home Assistant source');
    const [alarm] = await tx
      .select()
      .from(houseAlarms)
      .where(eq(houseAlarms.houseId, house.id))
      .for('update');
    if (input.usesWhombatAlarm && !alarm?.config.enabled) {
      throw new ApiError('conflict', 'Set up Whombat’s alarm and switch it on first.', {
        details: { code: 'alarm_disabled' },
      });
    }
    if (!alarm) return { sourceId: src.id, updated: 0 };

    const before = alarm.config.haPanels ?? [];
    const others = before.filter((p) => !(p.sourceId === src.id && p.entityId === input.entityId));
    const haPanels = input.usesWhombatAlarm
      ? [...others, { sourceId: src.id, entityId: input.entityId }]
      : others;
    if (haPanels.length > 8) {
      throw new ApiError('bad_request', 'Whombat’s alarm can stand in for at most 8 alarm panels.', {
        details: { code: 'invalid_target' },
      });
    }
    const config: HouseAlarmConfig = { ...alarm.config, haPanels };
    await tx
      .update(houseAlarms)
      .set({ config, revision: alarm.revision + 1, updatedAt: ctx.now })
      .where(eq(houseAlarms.houseId, house.id));

    const retranslated = await translateBroughtOverAgain(tx, ctx, house.id, src.id);
    const rebound = input.usesWhombatAlarm
      ? await moveTurnedOnOntoAlarm(ctx, house.id, alarm, [{ sourceId: src.id, entityId: input.entityId }])
      : 0;

    await ctx.emit({
      type: 'house.alarm_ha_panel',
      kind: 'System',
      text: input.usesWhombatAlarm
        ? `Whombat’s alarm “${alarm.config.name}” stands in for Home Assistant’s ${input.entityId}`
        : `Home Assistant’s ${input.entityId} is its own alarm again`,
      where: 'House',
      payload: {
        houseId: house.id,
        sourceId: src.id,
        entityId: input.entityId,
        usesWhombatAlarm: input.usesWhombatAlarm,
        retranslated: retranslated.length,
        rebound,
      },
    });

    const services = ctx.services;
    const burrowId = ctx.burrow.id;
    const houseId = house.id;
    ctx.after(async () => {
      await houseServiceFor(services).alarm.reloadBurrow(burrowId);
      await notifyHouseHaAutomationRuntime(services, { burrowId, houseId, whombatIds: retranslated });
    });
    return { sourceId: src.id, updated: retranslated.length + rebound };
  },
});

/**
 * Translates the source's brought-over items again where none of them runs yet (an automation never turned on, a
 * script or scene not taken into the house), so they follow the panel the owner just moved, either way.
 */
async function translateBroughtOverAgain(
  tx: Tx,
  ctx: ApplyContext,
  houseId: string,
  sourceId: string,
): Promise<string[]> {
  const { translateBroughtOverInTx } = await import('./commands-ha-automations');
  const translated = await translateBroughtOverInTx(tx, ctx, sourceId);
  if (!translated) return [];
  const { bundle } = translated;
  const rows = await tx
    .select()
    .from(houseHaAutomationImports)
    .where(
      and(eq(houseHaAutomationImports.houseId, houseId), eq(houseHaAutomationImports.sourceId, sourceId)),
    );
  const ids = rows.map((r) => r.id);
  const [adopted, takenSequences] = await Promise.all([
    ids.length
      ? tx
          .select({ id: automations.id })
          .from(automations)
          .where(and(eq(automations.burrowId, ctx.burrow.id), inArray(automations.id, ids)))
      : [],
    ids.length
      ? tx.select({ id: houseSequences.id }).from(houseSequences).where(inArray(houseSequences.id, ids))
      : [],
  ]);
  const running = new Set([...adopted.map((a) => a.id), ...takenSequences.map((s) => s.id)]);
  const changed: string[] = [];
  // Translated again, an item may no longer come over at all: then what it was before goes, so turning it on later
  // can't run the old version. One Home Assistant no longer has isn't translated again and stays as it was.
  const differs = (next: unknown, stored: unknown) => JSON.stringify(next ?? null) !== JSON.stringify(stored);
  for (const row of rows) {
    if (running.has(row.id)) continue;
    const eid = row.haEntityId.toLowerCase();
    let set: Partial<typeof houseHaAutomationImports.$inferInsert> | null = null;
    if (row.itemKind === 'automation') {
      const item = bundle.automationByEntityId.get(eid);
      if (item && differs(item.program, row.program))
        set = {
          program: item.program ? HouseAutomationProgram.parse(item.program) : null,
          changes: item.changes,
        };
    } else if (row.itemKind === 'script') {
      const item = bundle.scriptByEntityId.get(eid);
      const sequence = item?.sequence ? { ...item.sequence, id: row.id } : null;
      if (item && differs(sequence, row.sequence))
        set = { sequence: sequence ? HouseSequenceDefinition.parse(sequence) : null, changes: item.changes };
    } else if (row.itemKind === 'scene') {
      const item = bundle.sceneByEntityId.get(eid);
      const scene = item?.scene ? { ...item.scene, id: row.id } : null;
      if (differs(scene, row.scene))
        set = {
          scene: scene ? HouseSceneDefinition.parse(scene) : null,
          changes: item?.changes ?? row.changes,
        };
    }
    if (!set) continue;
    await tx
      .update(houseHaAutomationImports)
      .set({ ...set, revision: row.revision + 1, updatedAt: ctx.now })
      .where(eq(houseHaAutomationImports.id, row.id));
    changed.push(row.id);
  }
  return changed;
}

/**
 * Automations and scripts already running that use the panel move onto Whombat's alarm: a new version of each
 * automation, the script's definition in place. One with a draft open is left as the owner is editing it.
 */
async function moveTurnedOnOntoAlarm(
  ctx: ApplyContext,
  houseId: string,
  alarm: AlarmRow,
  panels: readonly HouseAlarmHaPanel[],
): Promise<number> {
  const tx = ctx.tx;
  const from = (await panelCapabilities(tx, houseId, panels)).map((p) => ({
    deviceId: p.deviceId,
    capabilityId: p.capabilityId,
  }));
  if (from.length === 0) return 0;
  const to = { deviceId: alarm.deviceId, capabilityId: alarm.capabilityId };
  let moved = 0;

  const sequences = await tx.select().from(houseSequences).where(eq(houseSequences.houseId, houseId));
  for (const seq of sequences) {
    const next = rebindCapabilityRefs(seq.definition, from, to);
    if (!next) continue;
    await tx
      .update(houseSequences)
      .set({ definition: HouseSequenceDefinition.parse(next), updatedAt: ctx.now })
      .where(eq(houseSequences.id, seq.id));
    moved++;
  }
  if (moved > 0) houseAutomationsAfterCommit(ctx, null);

  const rows = await tx
    .select({
      id: automations.id,
      name: automations.name,
      status: automations.status,
      currentVersion: automations.currentVersion,
      draftJson: automations.draftJson,
      definition: automationVersions.definition,
    })
    .from(automations)
    .innerJoin(
      automationVersions,
      and(
        eq(automationVersions.automationId, automations.id),
        eq(automationVersions.n, automations.currentVersion),
      ),
    )
    .where(and(eq(automations.burrowId, ctx.burrow.id), isNull(automations.deletedAt)));
  const commands = await import('../automations/commands');
  for (const row of rows) {
    const def = row.definition as AutomationDefinition;
    if (!def.house || row.draftJson !== null) continue;
    const house = rebindCapabilityRefs(def.house, from, to);
    if (!house) continue;
    await commands.publishVersion(
      ctx,
      { id: row.id, name: row.name, currentVersion: row.currentVersion },
      { ...def, house },
      row.status === 'published',
      { checked: true },
    );
    moved++;
  }
  return moved;
}
