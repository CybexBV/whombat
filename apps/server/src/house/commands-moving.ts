/**
 * Commit-pipeline commands for moving a device off Home Assistant onto Whombat's own integrations
 * (docs/decisions/house-moving.md). Each step of a move (prepare, switch, check, confirm, Move back) is one commit:
 * the move record and everything it changes are written together, so a move stops at a step and carries on from it
 * after a restart. The switch changes only where a device comes from: its Whombat id, room, name, class, tiles and the
 * automations naming it stay. Events carry ids and codes only.
 */
import {
  type AutomationDefinition,
  definitionHash,
  encodeNativeCapabilityId,
  HouseCapabilityKind,
  HouseCapabilityMeta,
  HouseDeviceId,
  type HouseHaAutomationHandoff,
  HouseHaAutomationHandoffStatus,
  HouseIntegrationId,
  HouseIntegrationSharing,
  HouseMoveCheckResult,
  HouseMoveDependants,
  HouseMoveDevicePlan,
  HouseMoveId,
  type HouseMoveRecord,
  HouseMoveScope,
  HouseSourceId,
  nativeDeviceRoles,
  newId,
  Timestamp,
} from '@whombat/core';
import { and, eq, inArray, isNull, notInArray, or } from 'drizzle-orm';
import { z } from 'zod';
import { smartHomePrincipal } from '../automations/home-triggers';
import { publishAutomation } from '../automations/store';
import { followTriggers } from '../automations/trigger-checks';
import { type ApplyContext, defineCommand } from '../commit/types';
import type { Db, Tx } from '../db/client';
import {
  automations,
  automationVersions,
  type HouseMoveCapabilitySnapshot,
  type HouseMoveRollbackSnapshot,
  houseBridgeHidden,
  houseCapabilities,
  houseDevices,
  houseHaAutomationHandoffs,
  houseMoves,
  houseRooms,
  houseSources,
  houses,
} from '../db/schema/index';
import { ApiError, notFound } from '../lib/errors';
import { loadPrincipalRow } from '../read/principals';
import { requireHouseOwner } from './access';
import { houseAutomationsAfterCommit } from './automations-notify';
import { runningReplacementOf } from './ha-automations-follow';
import { movedNativeBlocks, movedNativeHolders } from './move-entities';
import {
  droppedCapabilitiesOf,
  leftoverBlocks,
  movedCapability,
  moveRewriteTargets,
  type NativeCapabilityNow,
  olderAutomationRewrites,
  planStaleReason,
} from './move-plan';
import { houseServiceFor } from './service';

/** States in which a move still holds its devices: no second move may start on them. */
export const ACTIVE_MOVE_STATES = ['prepared', 'switched', 'checked'] as const;

type MoveRow = typeof houseMoves.$inferSelect;
type HandoffRow = typeof houseHaAutomationHandoffs.$inferSelect;
type DeviceRow = typeof houseDevices.$inferSelect;
type CapabilityRow = typeof houseCapabilities.$inferSelect;

export function formatHaHandoffRow(row: HandoffRow): HouseHaAutomationHandoff {
  return {
    moveId: row.moveId,
    haSourceId: row.haSourceId,
    haAutomationEntityId: row.haAutomationEntityId,
    haAutomationName: row.haAutomationName,
    replacementAutomationId: row.replacementAutomationId,
    replacementOn: row.replacementOn,
    status: row.status,
    haContextId: row.haContextId,
    turnedOffAt: row.turnedOffAt ? row.turnedOffAt.toISOString() : null,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function formatHouseMoveRecord(row: MoveRow, handoffRows: readonly HandoffRow[]): HouseMoveRecord {
  const handoffs = [...handoffRows]
    .sort((a, b) => a.haAutomationEntityId.localeCompare(b.haAutomationEntityId))
    .map(formatHaHandoffRow);
  const iso = (d: Date | null) => (d ? d.toISOString() : null);
  return {
    id: row.id,
    houseId: row.houseId,
    scope: row.scope,
    state: row.state,
    haSourceId: row.haSourceId,
    nativeSourceId: row.nativeSourceId,
    nativeIntegration: row.nativeIntegration,
    sharing: row.sharing,
    deviceIds: row.deviceIds,
    devices: row.plan,
    dependants: row.dependants,
    checkResult: row.checkResult ?? null,
    haAutomationHandoffs: handoffs,
    rewrittenAutomationIds: row.rewrittenAutomationIds,
    canRollback: row.state === 'prepared' || row.state === 'switched' || row.state === 'checked',
    createdById: row.createdById,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    switchedAt: iso(row.switchedAt),
    checkedAt: iso(row.checkedAt),
    confirmedAt: iso(row.confirmedAt),
    rolledBackAt: iso(row.rolledBackAt),
  };
}

/**
 * Removing a device from House, as the moves allow it. Never while an unfinished move holds it or moves onto it: Move
 * back would need it. After a confirmed move it may go, and the bridge's hidden rows for it go with it in the same
 * commit (`dropHidden` in the removing transaction), so Home Assistant's copy shows in House again.
 */
export async function moveHoldOnRemoval(
  db: Db | Tx,
  houseId: string,
  dev: Pick<DeviceRow, 'id' | 'sourceId' | 'externalId' | 'originHaEntityIds' | 'originHaExternalId'>,
): Promise<{ dropHidden: (tx: Tx) => Promise<void> }> {
  const moves = await db
    .select({
      id: houseMoves.id,
      state: houseMoves.state,
      deviceIds: houseMoves.deviceIds,
      nativeSourceId: houseMoves.nativeSourceId,
      plan: houseMoves.plan,
    })
    .from(houseMoves)
    .where(
      and(eq(houseMoves.houseId, houseId), inArray(houseMoves.state, [...ACTIVE_MOVE_STATES, 'confirmed'])),
    );
  const holds = (m: (typeof moves)[number]) =>
    m.deviceIds.includes(dev.id) ||
    (m.nativeSourceId === dev.sourceId && m.plan.some((p) => p.nativeDeviceKey === dev.externalId));
  const unfinished = moves.find((m) => m.state !== 'confirmed' && holds(m));
  if (unfinished)
    throw moveError(
      'conflict',
      'move_in_progress',
      'This device is being moved: finish or move back first.',
      {
        moveId: unfinished.id,
      },
    );
  const confirmed = moves
    .filter((m) => m.state === 'confirmed' && m.deviceIds.includes(dev.id))
    .map((m) => m.id);
  const entityIds = (dev.originHaEntityIds ?? []).map((e) => e.toLowerCase());
  return {
    dropHidden: async (tx) => {
      if (confirmed.length === 0) return;
      const mine = [
        ...(entityIds.length ? [inArray(houseBridgeHidden.haEntityId, entityIds)] : []),
        ...(dev.originHaExternalId
          ? [
              and(
                isNull(houseBridgeHidden.haEntityId),
                eq(houseBridgeHidden.haExternalId, dev.originHaExternalId),
              ),
            ]
          : []),
      ];
      if (mine.length === 0) return;
      await tx
        .delete(houseBridgeHidden)
        .where(and(inArray(houseBridgeHidden.moveId, confirmed), or(...mine)));
    },
  };
}

/**
 * Removing a whole native integration, as the moves allow it: never while an unfinished move moves onto it (its devices
 * would go with it, and Move back would need them). The hidden rows of confirmed moves onto it go in the same commit
 * (`dropHidden` in the removing transaction), so Home Assistant's copies show in House again.
 */
export async function moveHoldOnSources(
  db: Db | Tx,
  houseId: string,
  sourceIds: readonly string[],
): Promise<{ dropHidden: (tx: Tx) => Promise<void> }> {
  const moves = sourceIds.length
    ? await db
        .select({ id: houseMoves.id, state: houseMoves.state })
        .from(houseMoves)
        .where(
          and(
            eq(houseMoves.houseId, houseId),
            inArray(houseMoves.nativeSourceId, [...sourceIds]),
            inArray(houseMoves.state, [...ACTIVE_MOVE_STATES, 'confirmed']),
          ),
        )
    : [];
  const unfinished = moves.find((m) => m.state !== 'confirmed');
  if (unfinished)
    throw moveError(
      'conflict',
      'move_in_progress',
      'A device is being moved onto this: finish or move back first.',
      {
        moveId: unfinished.id,
      },
    );
  const confirmed = moves.map((m) => m.id);
  return {
    dropHidden: async (tx) => {
      if (confirmed.length)
        await tx.delete(houseBridgeHidden).where(inArray(houseBridgeHidden.moveId, confirmed));
    },
  };
}

function moveError(
  http: 'conflict' | 'bad_request' | 'not_found',
  code: string,
  message: string,
  extra?: Record<string, unknown>,
): ApiError {
  return new ApiError(http, message, { details: { code, ...extra } });
}

async function requireOwner(tx: Tx, ctx: ApplyContext): Promise<typeof houses.$inferSelect> {
  const principal = await loadPrincipalRow(tx, ctx.actor.id);
  if (!principal) throw notFound('Principal');
  await requireHouseOwner(tx, { burrow: { id: ctx.burrow.id }, principal });
  const [house] = await tx.select().from(houses).where(eq(houses.burrowId, ctx.burrow.id));
  if (!house) throw notFound('House');
  return house;
}

/** The move, locked for this commit, with its Home Assistant automation handoffs. */
async function lockMove(
  tx: Tx,
  houseId: string,
  moveId: string,
): Promise<{ move: MoveRow; handoffs: HandoffRow[] }> {
  const [move] = await tx
    .select()
    .from(houseMoves)
    .where(and(eq(houseMoves.id, moveId), eq(houseMoves.houseId, houseId)))
    .for('update');
  if (!move) throw moveError('not_found', 'move_not_found', 'Move record not found.');
  const handoffs = await tx
    .select()
    .from(houseHaAutomationHandoffs)
    .where(eq(houseHaAutomationHandoffs.moveId, move.id));
  return { move, handoffs };
}

function byDevice<T extends { deviceId: string }>(rows: readonly T[]): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const r of rows) {
    const list = out.get(r.deviceId) ?? [];
    list.push(r);
    out.set(r.deviceId, list);
  }
  return out;
}

const isoOrNull = (d: Date | null) => (d ? d.toISOString() : null);
const dateOrNull = (s: string | null) => (s ? new Date(s) : null);

function capabilitySnapshot(c: CapabilityRow): HouseMoveCapabilitySnapshot {
  return {
    id: c.id,
    sourceId: c.sourceId,
    kind: c.kind,
    name: c.name,
    externalId: c.externalId,
    deviceExternalId: c.deviceExternalId,
    entityId: c.entityId,
    originHaEntityId: c.originHaEntityId,
    unregistered: c.unregistered,
    ambiguous: c.ambiguous,
    readOnly: c.readOnly,
    meta: c.meta,
    pairedContactId: c.pairedContactId,
    position: c.position,
    missingSince: isoOrNull(c.missingSince),
    createdAt: c.createdAt.toISOString(),
  };
}

function capabilityRowOf(
  snap: HouseMoveCapabilitySnapshot,
  houseId: string,
  deviceId: string,
  now: Date,
): typeof houseCapabilities.$inferInsert {
  return {
    ...snap,
    houseId,
    deviceId,
    missingSince: dateOrNull(snap.missingSince),
    createdAt: new Date(snap.createdAt),
    updatedAt: now,
  };
}

/**
 * Reopens House's live view after a move changed where devices come from, and lets the trigger followers catch up.
 * House automations look again too, so a step on a moved device goes through the engine that runs it now.
 */
function afterSourceChange(ctx: ApplyContext, houseId: string, revision: number): void {
  houseAutomationsAfterCommit(ctx, null);
  const services = ctx.services;
  const burrowId = ctx.burrow.id;
  ctx.after(async () => {
    const svc = houseServiceFor(services);
    await svc.refreshBurrow(burrowId);
    svc.emitReset(burrowId, revision, houseId);
    followTriggers(services, 'all');
    services.automations.nudge();
  });
}

async function bumpRevision(tx: Tx, house: typeof houses.$inferSelect, now: Date): Promise<number> {
  const next = house.revision + 1;
  await tx.update(houses).set({ revision: next, updatedAt: now }).where(eq(houses.id, house.id));
  return next;
}

/* Step 1: prepare --------------------------------------------------------------------------------------------------- */

export const houseMovePrepare = defineCommand({
  name: 'house.move.prepare',
  schema: z.object({
    scope: HouseMoveScope,
    haSourceId: HouseSourceId,
    nativeSourceId: HouseSourceId,
    nativeIntegration: HouseIntegrationId,
    sharing: HouseIntegrationSharing,
    devices: z.array(HouseMoveDevicePlan).min(1).max(500),
    dependants: HouseMoveDependants,
  }),
  async apply(tx, ctx, input) {
    const house = await requireOwner(tx, ctx);
    const sources = await tx
      .select()
      .from(houseSources)
      .where(
        and(
          eq(houseSources.houseId, house.id),
          inArray(houseSources.id, [input.haSourceId, input.nativeSourceId]),
        ),
      );
    const haSrc = sources.find((s) => s.id === input.haSourceId);
    const nativeSrc = sources.find((s) => s.id === input.nativeSourceId);
    if (haSrc?.engine !== 'homeassistant' || !haSrc.enabled)
      throw moveError('bad_request', 'no_ha_source', 'Home Assistant source not found.');
    if (nativeSrc?.engine !== 'native' || !nativeSrc.enabled)
      throw moveError('bad_request', 'native_instance_not_found', 'Native integration source not found.');

    const deviceIds = input.devices.map((d) => d.deviceId);
    const devRows = await tx
      .select({ id: houseDevices.id, sourceId: houseDevices.sourceId, goneAt: houseDevices.goneAt })
      .from(houseDevices)
      .where(and(eq(houseDevices.houseId, house.id), inArray(houseDevices.id, deviceIds)));
    for (const id of deviceIds) {
      const row = devRows.find((d) => d.id === id);
      if (!row || row.goneAt !== null || row.sourceId !== haSrc.id)
        throw moveError(
          'conflict',
          'device_already_moved',
          'A device in this move is no longer on Home Assistant.',
          {
            deviceId: id,
          },
        );
    }

    const active = await tx
      .select({ id: houseMoves.id, deviceIds: houseMoves.deviceIds })
      .from(houseMoves)
      .where(and(eq(houseMoves.houseId, house.id), inArray(houseMoves.state, [...ACTIVE_MOVE_STATES])));
    for (const m of active)
      if (m.deviceIds.some((id) => deviceIds.includes(id)))
        throw moveError(
          'conflict',
          'move_already_in_progress',
          'A move is already in progress for one of these devices.',
          {
            moveId: m.id,
          },
        );

    const moveId = newId('houseMove');
    const [inserted] = await tx
      .insert(houseMoves)
      .values({
        id: moveId,
        houseId: house.id,
        burrowId: ctx.burrow.id,
        scope: input.scope,
        state: 'prepared',
        haSourceId: input.haSourceId,
        nativeSourceId: input.nativeSourceId,
        nativeIntegration: input.nativeIntegration,
        sharing: input.sharing,
        deviceIds,
        plan: input.devices,
        dependants: input.dependants,
        rollbackSnapshot: null,
        checkResult: null,
        rewrittenAutomationIds: [],
        createdById: ctx.actor.id,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      })
      .returning();
    if (!inserted) throw new ApiError('internal', 'Failed to save move record.');

    // Home Assistant's own automations for the device keep running; each waits for its Whombat replacement, or starts
    // out offered for switching off when its brought-over copy is on already.
    const seen = new Set<string>();
    const handoffValues: (typeof houseHaAutomationHandoffs.$inferInsert)[] = [];
    for (const a of input.dependants.haAutomations) {
      const entityId = a.id.trim().toLowerCase();
      if (!entityId.startsWith('automation.') || seen.has(entityId)) continue;
      seen.add(entityId);
      const replacement = await runningReplacementOf(tx, house.id, input.haSourceId, entityId);
      handoffValues.push({
        houseId: house.id,
        moveId,
        haSourceId: input.haSourceId,
        haAutomationEntityId: entityId,
        haAutomationName: a.name.slice(0, 160) || entityId,
        status: replacement ? 'offer_turn_off' : 'waiting_replacement',
        ...(replacement ? { replacementOn: true, replacementAutomationId: replacement } : {}),
        createdAt: ctx.now,
        updatedAt: ctx.now,
      });
    }
    if (handoffValues.length) await tx.insert(houseHaAutomationHandoffs).values(handoffValues);

    await ctx.emit({
      type: 'house.move.prepared',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        houseId: house.id,
        moveId,
        scope: input.scope,
        nativeIntegration: input.nativeIntegration,
        deviceIds,
      },
    });
    const handoffs = await tx
      .select()
      .from(houseHaAutomationHandoffs)
      .where(eq(houseHaAutomationHandoffs.moveId, moveId));
    return { move: formatHouseMoveRecord(inserted, handoffs) };
  },
});

/* Step 2: switch ---------------------------------------------------------------------------------------------------- */

/** What the native integration reports for one of its devices right now, read by the caller from the house service. */
export const HouseMoveNativeDeviceNow = z.object({
  key: z.string().min(1).max(200),
  name: z.string().min(1).max(120),
  capabilities: z
    .array(
      z.object({
        key: z.string().min(1).max(200),
        kind: HouseCapabilityKind,
        name: z.string().min(1).max(120),
        readOnly: z.boolean(),
        meta: HouseCapabilityMeta,
      }),
    )
    .max(200),
});
export type HouseMoveNativeDeviceNow = z.infer<typeof HouseMoveNativeDeviceNow>;

export const houseMoveSwitch = defineCommand({
  name: 'house.move.switch',
  schema: z.object({
    moveId: HouseMoveId,
    nativeDevices: z.array(HouseMoveNativeDeviceNow).max(500),
  }),
  async apply(tx, ctx, input) {
    const house = await requireOwner(tx, ctx);
    const { move, handoffs } = await lockMove(tx, house.id, input.moveId);
    if (move.state !== 'prepared')
      throw moveError(
        'conflict',
        'move_invalid_state',
        'This move can only be switched from the prepared step.',
        {
          state: move.state,
        },
      );

    const sources = await tx
      .select()
      .from(houseSources)
      .where(inArray(houseSources.id, [move.haSourceId, move.nativeSourceId]));
    const haSrc = sources.find((s) => s.id === move.haSourceId);
    const nativeSrc = sources.find((s) => s.id === move.nativeSourceId);
    if (!haSrc?.enabled || !nativeSrc?.enabled || nativeSrc.engine !== 'native')
      throw moveError('conflict', 'source_unavailable', 'A source of this move is no longer available.');

    // Every device must be there on the native side now: a device switched to a source that doesn't report it would
    // just go dark.
    const nativeByKey = new Map(input.nativeDevices.map((d) => [d.key, d]));
    for (const plan of move.plan)
      if (!nativeByKey.has(plan.nativeDeviceKey))
        throw moveError(
          'conflict',
          'native_device_missing',
          'The native integration doesn’t report this device now.',
          {
            deviceId: plan.deviceId,
          },
        );
    const nativeNow = (deviceKey: string, capabilityKey: string): NativeCapabilityNow | null => {
      const cap = nativeByKey.get(deviceKey)?.capabilities.find((c) => c.key === capabilityKey);
      return cap ? { name: cap.name, readOnly: cap.readOnly, meta: cap.meta } : null;
    };

    const [devRows, capRows, roomRows] = await Promise.all([
      tx
        .select()
        .from(houseDevices)
        .where(and(eq(houseDevices.houseId, house.id), inArray(houseDevices.id, move.deviceIds))),
      tx
        .select()
        .from(houseCapabilities)
        .where(
          and(eq(houseCapabilities.houseId, house.id), inArray(houseCapabilities.deviceId, move.deviceIds)),
        ),
      tx
        .select({ id: houseRooms.id, name: houseRooms.name })
        .from(houseRooms)
        .where(eq(houseRooms.houseId, house.id)),
    ]);
    const devById = new Map(devRows.map((d) => [d.id, d]));
    const capsByDevice = byDevice(capRows);
    const roomNameById = new Map(roomRows.map((r) => [r.id, r.name]));
    // Several Home Assistant devices may move onto parts of one native device (a KNX thermostat and its reading): one
    // takes the native device's key, the others are its parts.
    const roles = nativeDeviceRoles(move.plan);
    const planById = new Map(move.plan.map((p) => [p.deviceId, p]));
    const groupOf = (plan: HouseMoveDevicePlan) =>
      (roles.get(plan.deviceId)?.group ?? [plan.deviceId]).flatMap((id) => planById.get(id) ?? []);
    for (const plan of move.plan) {
      const dev = devById.get(plan.deviceId);
      if (!dev || dev.goneAt !== null || dev.sourceId !== move.haSourceId || dev.engine !== 'homeassistant')
        throw moveError(
          'conflict',
          'move_invalid_state',
          'A device in this move is no longer on Home Assistant.',
          {
            deviceId: plan.deviceId,
          },
        );
      // The pairs were made for the capabilities both sides had at prepare: with one more, one less or one changed,
      // a saved pair could point an automation at a capability that's gone. The owner prepares again.
      const stale = planStaleReason(
        plan,
        capsByDevice.get(dev.id) ?? [],
        nativeByKey.get(plan.nativeDeviceKey)?.capabilities ?? [],
        groupOf(plan),
      );
      if (stale)
        throw moveError('conflict', 'move_plan_stale', 'The plan is out of date: prepare the move again.', {
          deviceId: plan.deviceId,
          reason: stale,
        });
      // Members never get more of a device by its move: a door stays a door, an unmarked switch stays the owner's.
      const roomName = dev.roomId ? (roomNameById.get(dev.roomId) ?? null) : null;
      for (const m of plan.matchedCapabilities) {
        const cap = capsByDevice.get(dev.id)?.find((c) => c.id === m.haCapabilityId);
        const native = nativeNow(plan.nativeDeviceKey, m.nativeCapabilityKey);
        if (!cap || !native) continue;
        const moved = movedCapability({
          dev,
          cap,
          native,
          match: m,
          roomName,
          haSourceReadOnly: haSrc.readOnly,
          nativeSourceReadOnly: nativeSrc.readOnly,
        });
        if (moved.looser)
          throw moveError(
            'conflict',
            'move_would_loosen_access',
            'Members would get more of this device on Whombat than they have now.',
            { deviceId: plan.deviceId, capabilityId: cap.id },
          );
      }
    }

    // A native device an earlier move took over stays that move's: absorbing its row would undo it.
    const holders = await movedNativeHolders(tx, move.nativeSourceId);
    const [held] = movedNativeBlocks(move.plan, holders);
    if (held)
      throw moveError('conflict', 'device_already_moved', 'An earlier move took this device over already.', {
        deviceId: held.deviceId,
        deviceName: held.deviceName,
      });

    // Rows the native integration already made for the moving devices are absorbed by the switch: an automation made
    // on one would point at nothing afterwards, so it stops the move like one that can't be rewritten.
    const nativeCopyIds = new Set(
      (
        await tx
          .select({ id: houseDevices.id })
          .from(houseDevices)
          .where(
            and(
              eq(houseDevices.sourceId, move.nativeSourceId),
              inArray(
                houseDevices.externalId,
                move.plan.map((p) => p.nativeDeviceKey),
              ),
            ),
          )
      ).map((r) => r.id),
    );

    // What the native device has no partner for is dropped by the switch, unless the household would lose a control
    // that matters or something in Whombat still uses it: then the move waits.
    const [leftover] = await leftoverBlocks(tx, {
      houseId: house.id,
      plans: move.plan,
      devices: devById,
      capabilities: capsByDevice,
      roomNames: roomNameById,
      haSourceReadOnly: haSrc.readOnly,
    });
    if (leftover)
      throw moveError(
        'conflict',
        leftover.code,
        leftover.code === 'move_unmatched_control'
          ? 'Whombat can’t control this part of the device natively.'
          : 'Something in Whombat uses a part of this device Whombat can’t read natively.',
        {
          deviceId: leftover.deviceId,
          capabilityId: leftover.capabilityId,
          capabilityName: leftover.capabilityName,
        },
      );

    // Older Whombat automations are rewritten in this same commit; one that can't be stops the whole switch.
    const targets = moveRewriteTargets({
      plans: move.plan,
      devices: devById,
      capabilities: capsByDevice,
      roomNames: roomNameById,
      nativeTempUnit: nativeSrc.temperatureUnit,
      haSourceReadOnly: haSrc.readOnly,
      nativeSourceReadOnly: nativeSrc.readOnly,
      nativeNow,
    });
    const rewrites = await olderAutomationRewrites(tx, {
      burrowId: ctx.burrow.id,
      haConnectionId: haSrc.connectionId,
      entities: targets,
      house,
      nativeCopyDeviceIds: nativeCopyIds,
      droppedCapabilities: droppedCapabilitiesOf(move.plan, capsByDevice),
    });
    const refused = rewrites.find((r) => r.refusal.refusalCode);
    if (refused)
      throw moveError(
        'conflict',
        'automation_cannot_rewrite',
        'An older Whombat automation uses this device in a way House can’t take over.',
        {
          automationId: refused.automationId,
          refusalCode: refused.refusal.refusalCode,
          entityId: refused.refusal.entityId ?? null,
          stepId: refused.refusal.stepId,
        },
      );

    const snapshot: HouseMoveRollbackSnapshot = { devices: [], absorbed: [], automations: [] };
    const hidden: (typeof houseBridgeHidden.$inferInsert)[] = [];

    // The device that keeps the native key goes first: it absorbs the native integration's own copy whole, before a part
    // takes one of that copy's capability ids.
    const ordered = [...move.plan].sort(
      (a, b) => Number(roles.get(b.deviceId)?.main ?? true) - Number(roles.get(a.deviceId)?.main ?? true),
    );
    for (const plan of ordered) {
      const dev = devById.get(plan.deviceId) as DeviceRow;
      const caps = capsByDevice.get(dev.id) ?? [];
      const native = nativeByKey.get(plan.nativeDeviceKey) as HouseMoveNativeDeviceNow;
      const role = roles.get(plan.deviceId) ?? { main: true, externalId: native.key, group: [plan.deviceId] };
      const addedCapabilityIds: string[] = [];
      snapshot.devices.push({
        deviceId: dev.id,
        sourceId: dev.sourceId,
        engine: dev.engine,
        externalId: dev.externalId,
        deviceExternalId: dev.deviceExternalId,
        entityId: dev.entityId,
        name: dev.name,
        nameKey: dev.nameKey ?? null,
        nameNumber: dev.nameNumber ?? null,
        ownerSetName: dev.ownerSetName,
        deviceClass: dev.deviceClass,
        ownerSetClass: dev.ownerSetClass,
        unregistered: dev.unregistered,
        ambiguous: dev.ambiguous,
        missingSince: isoOrNull(dev.missingSince),
        originHaSourceId: dev.originHaSourceId,
        originHaDeviceId: dev.originHaDeviceId,
        originHaExternalId: dev.originHaExternalId,
        originHaEntityIds: dev.originHaEntityIds ?? [],
        capabilities: caps.map(capabilitySnapshot),
        addedCapabilityIds,
      });

      // The native integration may have added this device to House on its own already: it becomes the moved device
      // (kept whole for Move back), so House never shows the same lamp twice.
      const dups = await tx
        .select()
        .from(houseDevices)
        .where(
          and(
            eq(houseDevices.sourceId, move.nativeSourceId),
            eq(houseDevices.externalId, role.externalId),
            isNull(houseDevices.originHaSourceId),
          ),
        );
      for (const dup of dups) {
        if (dup.id === dev.id) continue;
        const dupCaps = await tx
          .select()
          .from(houseCapabilities)
          .where(eq(houseCapabilities.deviceId, dup.id));
        snapshot.absorbed.push({
          id: dup.id,
          sourceId: dup.sourceId,
          engine: dup.engine,
          externalId: dup.externalId,
          deviceExternalId: dup.deviceExternalId,
          entityId: dup.entityId,
          name: dup.name,
          nameKey: dup.nameKey ?? null,
          nameNumber: dup.nameNumber ?? null,
          ownerSetName: dup.ownerSetName,
          deviceClass: dup.deviceClass,
          ownerSetClass: dup.ownerSetClass,
          unregistered: dup.unregistered,
          ambiguous: dup.ambiguous,
          missingSince: isoOrNull(dup.missingSince),
          originHaSourceId: dup.originHaSourceId,
          originHaDeviceId: dup.originHaDeviceId,
          originHaExternalId: dup.originHaExternalId,
          originHaEntityIds: dup.originHaEntityIds ?? [],
          capabilities: dupCaps.map(capabilitySnapshot),
          placement: dup.placement,
          roomId: dup.roomId,
          position: dup.position,
          hidden: dup.hidden,
          climateLimits: dup.climateLimits ?? null,
          haIdentifiers: dup.haIdentifiers ?? [],
          haConnections: dup.haConnections ?? [],
          haSerialNumber: dup.haSerialNumber,
          createdAt: dup.createdAt.toISOString(),
        });
        await tx.delete(houseDevices).where(eq(houseDevices.id, dup.id));
      }
      // Stray native rows for these capabilities go; what a device of this or an earlier move took over stays.
      const nativeCapIds = native.capabilities.map((c) => encodeNativeCapabilityId(native.key, c.key));
      if (nativeCapIds.length)
        await tx
          .delete(houseCapabilities)
          .where(
            and(
              eq(houseCapabilities.sourceId, move.nativeSourceId),
              inArray(houseCapabilities.externalId, nativeCapIds),
              notInArray(houseCapabilities.deviceId, [...move.deviceIds, ...holders.ids]),
            ),
          );

      // The same device row, now from the native source. Its name is pinned so the native integration's own names
      // never rename what the household knows; its class stays the owner's only when the owner chose it (House's own
      // guess pinned as the owner's would let members use an unmarked switch). Home Assistant's ids stay on it.
      const originEntityIds = [
        ...new Set(
          [dev.entityId, ...plan.haEntityIds, ...caps.map((c) => c.entityId)]
            .filter((e): e is string => Boolean(e))
            .map((e) => e.toLowerCase()),
        ),
      ];
      await tx
        .update(houseDevices)
        .set({
          sourceId: move.nativeSourceId,
          engine: 'native',
          externalId: role.externalId,
          deviceExternalId: native.key,
          entityId: null,
          ownerSetName: true,
          originHaSourceId: move.haSourceId,
          originHaDeviceId: plan.haDeviceId ?? dev.deviceExternalId,
          originHaExternalId: dev.externalId,
          originHaEntityIds: originEntityIds,
          unregistered: false,
          ambiguous: false,
          missingSince: null,
          updatedAt: ctx.now,
        })
        .where(eq(houseDevices.id, dev.id));

      // Matched capabilities keep their ids (tiles, scenes and automations point at them) and take the native values,
      // exactly what the native integration's next read would write.
      const nativePos = new Map(native.capabilities.map((c, i) => [c.key, i]));
      const roomName = dev.roomId ? (roomNameById.get(dev.roomId) ?? null) : null;
      const matched = new Set<string>();
      for (const m of plan.matchedCapabilities) {
        const cap = caps.find((c) => c.id === m.haCapabilityId);
        const now = native.capabilities.find((c) => c.key === m.nativeCapabilityKey);
        if (!cap || !now) continue;
        matched.add(cap.id);
        const moved = movedCapability({
          dev,
          cap,
          native: now,
          match: m,
          roomName,
          haSourceReadOnly: haSrc.readOnly,
          nativeSourceReadOnly: nativeSrc.readOnly,
        });
        await tx
          .update(houseCapabilities)
          .set({
            sourceId: move.nativeSourceId,
            name: now.name,
            externalId: encodeNativeCapabilityId(native.key, now.key),
            deviceExternalId: native.key,
            entityId: null,
            originHaEntityId: cap.entityId ?? m.haEntityId,
            readOnly: now.readOnly,
            meta: moved.meta,
            unregistered: false,
            ambiguous: false,
            missingSince: null,
            position: nativePos.get(now.key) ?? cap.position,
            updatedAt: ctx.now,
          })
          .where(eq(houseCapabilities.id, cap.id));
      }

      // What the native device doesn't have leaves with the bridge: nothing uses it, and it is no door, lock, alarm or
      // climate control (`leftoverBlocks`). Listed to the owner before the move, back on Move back; the native device's
      // new capabilities join the same device.
      const leaving = caps.filter((c) => !matched.has(c.id)).map((c) => c.id);
      if (leaving.length) await tx.delete(houseCapabilities).where(inArray(houseCapabilities.id, leaving));
      // Only the device under the native key takes the native capabilities no device of its group pairs with.
      const taken = new Set(
        groupOf(plan).flatMap((p) =>
          p.matchedCapabilities
            .filter((m) => p.deviceId !== plan.deviceId || matched.has(m.haCapabilityId))
            .map((m) => m.nativeCapabilityKey),
        ),
      );
      for (const now of native.capabilities) {
        if (!role.main || taken.has(now.key)) continue;
        const id = newId('houseCapability');
        addedCapabilityIds.push(id);
        await tx.insert(houseCapabilities).values({
          id,
          houseId: house.id,
          deviceId: dev.id,
          sourceId: move.nativeSourceId,
          kind: now.kind,
          name: now.name,
          externalId: encodeNativeCapabilityId(native.key, now.key),
          deviceExternalId: native.key,
          entityId: null,
          readOnly: now.readOnly,
          meta: now.meta,
          position: nativePos.get(now.key) ?? 0,
          createdAt: ctx.now,
          updatedAt: ctx.now,
        });
      }

      // The bridge keeps the device in Home Assistant; House stops showing its entities while the native one runs. Each
      // by its entity id and its registry id (`externalId`), which stays when the entity is renamed in Home Assistant;
      // the device's own row hides what Home Assistant adds to that device later.
      const registryIdOf = new Map(
        caps.filter((c) => c.entityId).map((c) => [(c.entityId as string).toLowerCase(), c.externalId]),
      );
      const hiddenRow = (haEntityId: string | null, haExternalId: string) => ({
        id: newId('houseBridgeHidden'),
        houseId: house.id,
        moveId: move.id,
        haSourceId: move.haSourceId,
        haDeviceId: plan.haDeviceId,
        haExternalId,
        haEntityId,
        permanent: false,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      });
      for (const entityId of originEntityIds)
        hidden.push(hiddenRow(entityId, registryIdOf.get(entityId) ?? entityId));
      hidden.push(hiddenRow(null, dev.externalId));
    }
    if (hidden.length) await tx.insert(houseBridgeHidden).values(hidden);

    for (const r of rewrites) {
      const written = await writeAutomationDefinition(tx, ctx, {
        automationId: r.automationId,
        live: r.live,
        draft: r.rewrittenDraft,
        moveId: move.id,
      });
      snapshot.automations.push({
        automationId: r.automationId,
        previousVersion: r.currentVersion,
        rewrittenVersion: written.version,
        previousDraft: r.draft,
        rewrittenDraftHash: r.rewrittenDraft ? definitionHash(r.rewrittenDraft) : null,
      });
    }

    const revision = await bumpRevision(tx, house, ctx.now);
    const rewrittenAutomationIds = rewrites.map((r) => r.automationId);
    const [updated] = await tx
      .update(houseMoves)
      .set({
        state: 'switched',
        rollbackSnapshot: snapshot,
        rewrittenAutomationIds,
        switchedAt: ctx.now,
        updatedAt: ctx.now,
      })
      .where(eq(houseMoves.id, move.id))
      .returning();
    if (!updated) throw new ApiError('internal', 'Failed to update move record.');

    await ctx.emit({
      type: 'house.move.switched',
      kind: 'System',
      text: null,
      where: null,
      payload: { houseId: house.id, moveId: move.id, deviceIds: move.deviceIds, rewrittenAutomationIds },
    });
    afterSourceChange(ctx, house.id, revision);
    return { move: formatHouseMoveRecord(updated, handoffs) };
  },
});

/**
 * Writes an automation's rewritten (or restored) definition: a new live version published by whoever published the
 * one before (the move changes where a device comes from, not who stands behind the automation), and the draft.
 */
async function writeAutomationDefinition(
  tx: Tx,
  ctx: ApplyContext,
  input: {
    automationId: string;
    live: AutomationDefinition | null;
    draft: unknown;
    moveId: string;
    restore?: true;
  },
): Promise<{ version: number | null }> {
  const [row] = await tx
    .select()
    .from(automations)
    .where(eq(automations.id, input.automationId))
    .for('update');
  if (!row) return { version: null };
  let version: number | null = null;
  if (input.live && row.currentVersion !== null) {
    const versions = await tx
      .select({ n: automationVersions.n, publishedById: automationVersions.publishedById })
      .from(automationVersions)
      .where(eq(automationVersions.automationId, row.id));
    const current = versions.find((v) => v.n === row.currentVersion);
    version = versions.reduce((max, v) => Math.max(max, v.n), row.currentVersion) + 1;
    const hash = definitionHash(input.live);
    await tx.insert(automationVersions).values({
      automationId: row.id,
      n: version,
      definition: input.live,
      definitionHash: hash,
      publishedById: current?.publishedById ?? ctx.actor.id,
      publishedAt: ctx.now,
    });
    await tx
      .update(automations)
      .set({ currentVersion: version, updatedAt: ctx.now })
      .where(eq(automations.id, row.id));
    await ctx.emit({
      type: 'automation.published',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        automationId: row.id,
        version,
        definitionHash: hash,
        enabled: row.status === 'published',
        previousVersion: row.currentVersion,
        previousPublisherId: current?.publishedById ?? null,
        houseMove: input.moveId,
        ...(input.restore ? { restored: true } : {}),
      },
    });
  }
  if (input.draft !== undefined && (input.draft !== null || input.restore))
    await tx
      .update(automations)
      .set({ draftJson: input.draft as typeof automations.$inferInsert.draftJson, updatedAt: ctx.now })
      .where(eq(automations.id, row.id));
  await publishAutomation(ctx, ctx.burrow.id, row.id);
  return { version };
}

/* Step 3: check ----------------------------------------------------------------------------------------------------- */

export const houseMoveCheck = defineCommand({
  name: 'house.move.check',
  schema: z.object({ moveId: HouseMoveId, checkResult: HouseMoveCheckResult }),
  async apply(tx, ctx, input) {
    const house = await requireOwner(tx, ctx);
    const { move, handoffs } = await lockMove(tx, house.id, input.moveId);
    if (move.state !== 'switched' && move.state !== 'checked')
      throw moveError(
        'conflict',
        'move_invalid_state',
        'Check is only available after switching to Whombat.',
        {
          state: move.state,
        },
      );
    // What the devices did before the switch says nothing about Whombat running them.
    if (!move.switchedAt || Date.parse(input.checkResult.checkedAt) < move.switchedAt.getTime())
      throw moveError(
        'conflict',
        'move_check_failed',
        'That check was taken before the switch: check again.',
      );
    const [updated] = await tx
      .update(houseMoves)
      .set({ state: 'checked', checkResult: input.checkResult, checkedAt: ctx.now, updatedAt: ctx.now })
      .where(eq(houseMoves.id, move.id))
      .returning();
    if (!updated) throw new ApiError('internal', 'Failed to record move check.');
    await ctx.emit({
      type: 'house.move.checked',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        houseId: house.id,
        moveId: move.id,
        nativeAnswering: input.checkResult.nativeAnswering,
        working: input.checkResult.devices.filter((d) => d.available).length,
        devices: input.checkResult.devices.length,
      },
    });
    return { move: formatHouseMoveRecord(updated, handoffs) };
  },
});

/* Step 4: confirm --------------------------------------------------------------------------------------------------- */

export const houseMoveConfirm = defineCommand({
  name: 'house.move.confirm',
  schema: z.object({ moveId: HouseMoveId }),
  async apply(tx, ctx, input) {
    const house = await requireOwner(tx, ctx);
    const { move, handoffs } = await lockMove(tx, house.id, input.moveId);
    if (move.state !== 'checked')
      throw moveError('conflict', 'move_invalid_state', 'Check the device answers through Whombat first.', {
        state: move.state,
      });
    // After the confirm there's no Move back: only a check that found every device answering through Whombat counts.
    const check = move.checkResult;
    const afterSwitch =
      move.switchedAt !== null && check !== null && Date.parse(check.checkedAt) >= move.switchedAt.getTime();
    if (
      !afterSwitch ||
      !check?.nativeAnswering ||
      check.devices.length === 0 ||
      check.devices.some((d) => !d.available || d.liveCapabilities < d.totalCapabilities)
    )
      throw moveError(
        'conflict',
        'move_check_failed',
        'Not every device answered through Whombat: check again.',
      );
    // From now on the bridge's entities for these devices stay out of House for good.
    await tx
      .update(houseBridgeHidden)
      .set({ permanent: true, updatedAt: ctx.now })
      .where(eq(houseBridgeHidden.moveId, move.id));
    const [updated] = await tx
      .update(houseMoves)
      .set({ state: 'confirmed', rollbackSnapshot: null, confirmedAt: ctx.now, updatedAt: ctx.now })
      .where(eq(houseMoves.id, move.id))
      .returning();
    if (!updated) throw new ApiError('internal', 'Failed to confirm move.');
    await ctx.emit({
      type: 'house.move.confirmed',
      kind: 'System',
      text: null,
      where: null,
      payload: { houseId: house.id, moveId: move.id, deviceIds: move.deviceIds },
    });
    return { move: formatHouseMoveRecord(updated, handoffs) };
  },
});

/* Move back --------------------------------------------------------------------------------------------------------- */

export const houseMoveRollback = defineCommand({
  name: 'house.move.rollback',
  schema: z.object({
    moveId: HouseMoveId,
    /** The moved devices Home Assistant answers for now, as the server read it: a take-over move needs them all. */
    haAnsweringDeviceIds: z.array(HouseDeviceId).max(500).optional(),
  }),
  async apply(tx, ctx, input) {
    const house = await requireOwner(tx, ctx);
    const { move, handoffs } = await lockMove(tx, house.id, input.moveId);
    if (move.state === 'confirmed')
      throw moveError(
        'conflict',
        'move_already_confirmed',
        'This move is confirmed and can no longer be moved back.',
      );
    if (move.state === 'rolled_back')
      throw moveError('conflict', 'move_invalid_state', 'This move was already moved back.', {
        state: move.state,
      });

    // A take-over integration's network runs on Whombat alone once switched: moving back while Home Assistant doesn't
    // answer for the devices again would leave them with nobody running them.
    const switched = move.state === 'switched' || move.state === 'checked';
    if (switched && move.sharing === 'takeover') {
      const answering = new Set(input.haAnsweringDeviceIds ?? []);
      const silent = move.plan.find((p) => !answering.has(p.deviceId));
      if (silent)
        throw moveError(
          'conflict',
          'ha_not_answering_for_device',
          'Home Assistant doesn’t answer for this device yet: turn its integration back on there first.',
          { deviceId: silent.deviceId, deviceName: silent.deviceName },
        );
    }

    const restoredAutomationIds: string[] = [];
    const snap = move.rollbackSnapshot;
    if (switched && snap) {
      const nowRows = new Map(
        (
          await tx
            .select({
              id: houseDevices.id,
              name: houseDevices.name,
              nameKey: houseDevices.nameKey,
              nameNumber: houseDevices.nameNumber,
              ownerSetName: houseDevices.ownerSetName,
              deviceClass: houseDevices.deviceClass,
              ownerSetClass: houseDevices.ownerSetClass,
            })
            .from(houseDevices)
            .where(
              inArray(
                houseDevices.id,
                snap.devices.map((d) => d.deviceId),
              ),
            )
        ).map((r) => [r.id, r]),
      );
      for (const d of snap.devices) {
        if (d.addedCapabilityIds.length)
          await tx.delete(houseCapabilities).where(inArray(houseCapabilities.id, d.addedCapabilityIds));
        // The switch changed neither: a name or class that differs now is the owner's own change during the move, and
        // stays. (A class the native side guessed again isn't the owner's: that goes back.)
        const now = nowRows.get(d.deviceId);
        const keepName = now !== undefined && now.name !== d.name;
        const keepClass =
          now?.ownerSetClass === true &&
          (now.deviceClass !== d.deviceClass || now.ownerSetClass !== d.ownerSetClass);
        await tx
          .update(houseDevices)
          .set({
            sourceId: d.sourceId,
            engine: d.engine,
            externalId: d.externalId,
            deviceExternalId: d.deviceExternalId,
            entityId: d.entityId,
            ...(keepName
              ? {}
              : { name: d.name, nameKey: d.nameKey, nameNumber: d.nameNumber, ownerSetName: d.ownerSetName }),
            ...(keepClass ? {} : { deviceClass: d.deviceClass, ownerSetClass: d.ownerSetClass }),
            unregistered: d.unregistered,
            ambiguous: d.ambiguous,
            missingSince: dateOrNull(d.missingSince),
            originHaSourceId: d.originHaSourceId,
            originHaDeviceId: d.originHaDeviceId,
            originHaExternalId: d.originHaExternalId,
            originHaEntityIds: d.originHaEntityIds,
            goneAt: null,
            updatedAt: ctx.now,
          })
          .where(eq(houseDevices.id, d.deviceId));
        const present = new Set(
          (
            await tx
              .select({ id: houseCapabilities.id })
              .from(houseCapabilities)
              .where(eq(houseCapabilities.deviceId, d.deviceId))
          ).map((c) => c.id),
        );
        for (const c of d.capabilities) {
          const row = capabilityRowOf(c, house.id, d.deviceId, ctx.now);
          if (present.has(c.id))
            await tx.update(houseCapabilities).set(row).where(eq(houseCapabilities.id, c.id));
          else await tx.insert(houseCapabilities).values(row);
        }
      }

      // What the native integration had added on its own comes back as it was, under its own id.
      for (const a of snap.absorbed) {
        const [taken] = await tx
          .select({ id: houseDevices.id })
          .from(houseDevices)
          .where(and(eq(houseDevices.sourceId, a.sourceId), eq(houseDevices.externalId, a.externalId)));
        if (taken) continue;
        await tx.insert(houseDevices).values({
          id: a.id,
          houseId: house.id,
          sourceId: a.sourceId,
          engine: a.engine,
          placement: a.placement,
          roomId: a.roomId,
          position: a.position,
          name: a.name,
          nameKey: a.nameKey,
          nameNumber: a.nameNumber,
          ownerSetName: a.ownerSetName,
          deviceClass: a.deviceClass,
          ownerSetClass: a.ownerSetClass,
          hidden: a.hidden,
          climateLimits: a.climateLimits,
          externalId: a.externalId,
          deviceExternalId: a.deviceExternalId,
          entityId: a.entityId,
          haIdentifiers: a.haIdentifiers,
          haConnections: a.haConnections,
          haSerialNumber: a.haSerialNumber,
          originHaSourceId: a.originHaSourceId,
          originHaDeviceId: a.originHaDeviceId,
          originHaExternalId: a.originHaExternalId,
          originHaEntityIds: a.originHaEntityIds,
          unregistered: a.unregistered,
          ambiguous: a.ambiguous,
          missingSince: dateOrNull(a.missingSince),
          createdAt: new Date(a.createdAt),
          updatedAt: ctx.now,
        });
        if (a.capabilities.length)
          await tx
            .insert(houseCapabilities)
            .values(a.capabilities.map((c) => capabilityRowOf(c, house.id, a.id, ctx.now)));
      }

      // Automations go back to what they were, unless someone changed them since: then their change stays (it names the
      // house device, which keeps working whatever runs it).
      for (const a of snap.automations) {
        const [row] = await tx.select().from(automations).where(eq(automations.id, a.automationId));
        if (!row || row.deletedAt) continue;
        let live: AutomationDefinition | null = null;
        if (
          a.rewrittenVersion !== null &&
          a.previousVersion !== null &&
          row.currentVersion === a.rewrittenVersion
        ) {
          const [before] = await tx
            .select({ definition: automationVersions.definition })
            .from(automationVersions)
            .where(
              and(eq(automationVersions.automationId, row.id), eq(automationVersions.n, a.previousVersion)),
            );
          live = before?.definition ?? null;
        }
        const draftUnchanged =
          a.rewrittenDraftHash !== null &&
          row.draftJson !== null &&
          definitionHash(row.draftJson as unknown as AutomationDefinition) === a.rewrittenDraftHash;
        if (!live && !draftUnchanged) continue;
        await writeAutomationDefinition(tx, ctx, {
          automationId: row.id,
          live,
          draft: draftUnchanged ? a.previousDraft : undefined,
          moveId: move.id,
          restore: true,
        });
        restoredAutomationIds.push(row.id);
      }
    }

    await tx.delete(houseBridgeHidden).where(eq(houseBridgeHidden.moveId, move.id));
    const revision = await bumpRevision(tx, house, ctx.now);
    const [updated] = await tx
      .update(houseMoves)
      .set({ state: 'rolled_back', rollbackSnapshot: null, rolledBackAt: ctx.now, updatedAt: ctx.now })
      .where(eq(houseMoves.id, move.id))
      .returning();
    if (!updated) throw new ApiError('internal', 'Failed to roll back move.');
    await ctx.emit({
      type: 'house.move.rolled_back',
      kind: 'System',
      text: null,
      where: null,
      payload: { houseId: house.id, moveId: move.id, deviceIds: move.deviceIds, restoredAutomationIds },
    });
    afterSourceChange(ctx, house.id, revision);
    return { move: formatHouseMoveRecord(updated, handoffs) };
  },
});

/* Home Assistant's own automations ---------------------------------------------------------------------------------- */

/**
 * The hook for the Whombat replacement of a Home Assistant automation: on means the owner is offered switching the Home
 * Assistant one off; off (switched off or deleted before that) means it waits again.
 */
export const houseMoveHaAutomationHandoffSet = defineCommand({
  name: 'house.move.ha_automation_handoff_set',
  schema: z.object({
    haAutomationEntityId: z.string().trim().min(1).max(256),
    replacementAutomationId: z.string().trim().min(1).max(80).nullable(),
    replacementOn: z.boolean(),
  }),
  async apply(tx, ctx, input) {
    const principal = await loadPrincipalRow(tx, ctx.actor.id);
    if (!principal) throw notFound('Principal');
    if (!smartHomePrincipal.is(principal))
      await requireHouseOwner(tx, { burrow: { id: ctx.burrow.id }, principal });
    const [house] = await tx.select().from(houses).where(eq(houses.burrowId, ctx.burrow.id));
    if (!house) return { updated: 0 };
    const entityId = input.haAutomationEntityId.toLowerCase();
    const rows = await tx
      .select()
      .from(houseHaAutomationHandoffs)
      .where(
        and(
          eq(houseHaAutomationHandoffs.houseId, house.id),
          eq(houseHaAutomationHandoffs.haAutomationEntityId, entityId),
        ),
      );
    let updated = 0;
    for (const r of rows) {
      // Once it is off in Home Assistant, a replacement going away doesn't switch it back on. While Whombat is switching
      // it off, the call settles the status; the replacement's state is still recorded for it.
      if (r.status === 'turned_off' || r.status === 'manual_done') continue;
      await tx
        .update(houseHaAutomationHandoffs)
        .set({
          replacementAutomationId: input.replacementAutomationId ?? r.replacementAutomationId,
          replacementOn: input.replacementOn,
          status:
            r.status === 'turning_off'
              ? 'turning_off'
              : input.replacementOn
                ? 'offer_turn_off'
                : 'waiting_replacement',
          updatedAt: ctx.now,
        })
        .where(
          and(
            eq(houseHaAutomationHandoffs.moveId, r.moveId),
            eq(houseHaAutomationHandoffs.haAutomationEntityId, entityId),
          ),
        );
      updated++;
    }
    return { updated };
  },
});

/**
 * Records a Home Assistant automation's switch-off: Whombat's intent before it calls Home Assistant (`turning_off`, only
 * while the replacement is on), how that call ended (`turned_off`, or `manual_required` when Home Assistant wouldn't),
 * or the owner's word that they did it by hand (`manual_done`).
 */
export const houseMoveHaAutomationTurnOffRecord = defineCommand({
  name: 'house.move.ha_automation_turn_off',
  schema: z.object({
    moveId: HouseMoveId,
    haAutomationEntityId: z.string().trim().min(1).max(256),
    status: HouseHaAutomationHandoffStatus,
    haContextId: z.string().max(128).nullable(),
    turnedOffAt: Timestamp.nullable(),
  }),
  async apply(tx, ctx, input) {
    const house = await requireOwner(tx, ctx);
    const { move } = await lockMove(tx, house.id, input.moveId);
    const entityId = input.haAutomationEntityId.toLowerCase();
    const [handoff] = await tx
      .select()
      .from(houseHaAutomationHandoffs)
      .where(
        and(
          eq(houseHaAutomationHandoffs.moveId, move.id),
          eq(houseHaAutomationHandoffs.haAutomationEntityId, entityId),
        ),
      );
    if (!handoff)
      throw moveError('not_found', 'invalid_target', 'Home Assistant automation handoff not found.');
    const settling = input.status === 'turned_off' || input.status === 'manual_required';
    let replacement: string | null = null;
    if (settling) {
      // Only the call this intent started settles it: whatever the replacement did meanwhile, this is what happened.
      if (handoff.status !== 'turning_off')
        throw moveError('conflict', 'move_invalid_state', 'Nothing is being switched off now.', {
          state: handoff.status,
        });
    } else if (input.status === 'turning_off' || input.status === 'manual_done') {
      if (handoff.status === 'turned_off' || handoff.status === 'manual_done')
        throw moveError('conflict', 'move_invalid_state', 'It is off already.', { state: handoff.status });
      // The brought-over record itself, locked with the move, so the replacement can't go off between the check and
      // the call, and a notice a restart lost can't hold the owner back.
      replacement = await runningReplacementOf(tx, house.id, move.haSourceId, entityId);
      if (!replacement)
        throw moveError('conflict', 'replacement_not_ready', 'Its Whombat replacement isn’t on yet.');
    } else throw moveError('bad_request', 'invalid_target', 'Not a switch-off status.');
    const [changed] = await tx
      .update(houseHaAutomationHandoffs)
      .set({
        status: input.status,
        haContextId: input.haContextId,
        turnedOffAt: input.turnedOffAt ? new Date(input.turnedOffAt) : handoff.turnedOffAt,
        ...(replacement ? { replacementOn: true, replacementAutomationId: replacement } : {}),
        updatedAt: ctx.now,
      })
      .where(
        and(
          eq(houseHaAutomationHandoffs.moveId, move.id),
          eq(houseHaAutomationHandoffs.haAutomationEntityId, entityId),
        ),
      )
      .returning();
    if (!changed) throw new ApiError('internal', 'Failed to update automation handoff.');
    if (input.status === 'turned_off' || input.status === 'manual_done')
      await ctx.emit({
        type: 'house.move.ha_automation_turned_off',
        kind: 'System',
        text: null,
        where: null,
        payload: {
          houseId: house.id,
          moveId: move.id,
          haAutomationEntityId: entityId,
          status: input.status,
          ...(input.haContextId ? { haContextId: input.haContextId } : {}),
        },
      });
    const all = await tx
      .select()
      .from(houseHaAutomationHandoffs)
      .where(eq(houseHaAutomationHandoffs.moveId, move.id));
    return { move: formatHouseMoveRecord(move, all), handoff: formatHaHandoffRow(changed) };
  },
});

export const HOUSE_MOVING_COMMANDS = [
  houseMovePrepare,
  houseMoveSwitch,
  houseMoveCheck,
  houseMoveConfirm,
  houseMoveRollback,
  houseMoveHaAutomationHandoffSet,
  houseMoveHaAutomationTurnOffRecord,
];
