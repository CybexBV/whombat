/**
 * Commit-pipeline commands for Whombat House scenes:
 * - `house.scene.set`: owner creates or updates a Whombat scene (stored in Postgres, bumping house revision).
 * - `house.scene.remove`: owner deletes a stored scene and strips dangling scene pins from For you lists.
 * - `house.scene.run`: commit-then-act execution for stored scenes and built-in per-room All off scenes.
 *   Validates every action against fresh permissions/safety before committing one `pending` row per action
 *   in `house_actions`, re-checks permissions in `complete`, executes through the engines with bounded
 *   concurrency, and settles all rows in one transaction via `house.settle_scene_actions`.
 */
import {
  classifyCapability,
  compareHouseRoomDevices,
  effectiveClimateLimits,
  HOUSE_ALL_OFF_CAPABILITY_KINDS,
  HOUSE_ALL_OFF_MAX_ACTIONS,
  HOUSE_SCENES_MAX,
  type HouseActionErrorCode,
  HouseActionErrorCode as HouseActionErrorCodeSchema,
  type HouseActionOutcome,
  HouseActionOutcome as HouseActionOutcomeSchema,
  HouseCapabilityId,
  type HouseClimateLimits,
  type HouseSceneAction,
  type HouseSceneActionCommand,
  type HouseSceneActionOutcome,
  HouseSceneId,
  HouseSceneRemoveBody,
  type HouseSceneRunOutcome,
  type HouseSceneRunResult,
  HouseSceneSetBody,
  type HouseTempUnit,
  type HouseTileRef,
  type HouseViewer,
  hasDuplicateSceneActions,
  isBuiltInAllOffSceneId,
  isCapabilityAllowedInScene,
  newId,
  parseTempUnit,
  resolveClimateTarget,
  roomIdForAllOffSceneId,
  sceneActionFitsCapability,
  utf8ByteLength,
  viewerCanActCapability,
  viewerCanPass,
  viewerCanSeeCapability,
} from '@whombat/core';
import { HOUSE_AUTOMATIONS_EXTENDED_MINOR } from '@whombat/protocol/session';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { currentCommandScope, externalEffect } from '../commit/scope';
import { type ApplyContext, defineCommand } from '../commit/types';
import { callTarget } from '../connections/call-target';
import type { Db, Tx } from '../db/client';
import {
  catalogConnections,
  houseActions,
  houseCapabilities,
  houseDevices,
  houseForYou,
  housePermissions,
  houseRooms,
  houseScenes,
  houseSources,
  houses,
} from '../db/schema/index';
import { ownerOnlyError } from '../domain/people-on-whombat';
import { thePerson } from '../domain/the-person';
import { ApiError, notFound } from '../lib/errors';
import { buttonRefusal } from '../things/kinds/buttons';
import { houseActionErrorCodeOf } from '../things/kinds/home/ha-plan';
import { houseAutomationsAfterCommit } from './automations-notify';
import { viewerForActor } from './commands-actions';
import { itemUsersInHouse } from './ha-automations-adopt';
import { forgetBroughtOverItem } from './ha-automations-follow';
import { type HouseService, houseServiceFor } from './service';

const SCENE_RUN_CONCURRENCY = 6;
const SCENE_SETTLE_CHUNK_SIZE = 200;
/** Maximum total UTF-8 bytes of per-action `detail` text carried inside one `house.scene.run` receipt. */
export const HOUSE_SCENE_RECEIPT_DETAIL_MAX_BYTES = 4 * 1024;
/** Safe UTF-8 byte ceiling for one `house.scene.run` receipt (well below the 64 KiB session limit). */
export const HOUSE_SCENE_RECEIPT_MAX_BYTES = 48 * 1024;

/**
 * Bounds total per-action `detail` text in a `house.scene.run` receipt so even a 200-control All off
 * where every control returns a 300-character detail stays safely below the 64 KiB session message limit.
 */
export function boundSceneReceiptResults(
  sceneId: string,
  outcome: HouseSceneRunOutcome,
  entries: readonly HouseSceneActionOutcome[],
  detailBudgetBytes: number = HOUSE_SCENE_RECEIPT_DETAIL_MAX_BYTES,
  maxReceiptBytes: number = HOUSE_SCENE_RECEIPT_MAX_BYTES,
): HouseSceneActionOutcome[] {
  let usedDetailBytes = 0;
  const bounded: HouseSceneActionOutcome[] = entries.map((e) => {
    const rawDetail = e.detail ? e.detail.slice(0, 300) : null;
    if (!rawDetail) {
      return { ...e, detail: null };
    }
    const cost = utf8ByteLength(JSON.stringify(rawDetail));
    if (usedDetailBytes + cost <= detailBudgetBytes) {
      usedDetailBytes += cost;
      return { ...e, detail: rawDetail };
    }
    return { ...e, detail: null };
  });

  // Also guarantee the full serialized receipt fits under `maxReceiptBytes`.
  if (utf8ByteLength(JSON.stringify({ sceneId, outcome, results: bounded })) > maxReceiptBytes) {
    for (let i = bounded.length - 1; i >= 0; i--) {
      const entry = bounded[i];
      if (!entry || entry.detail === null) continue;
      entry.detail = null;
      if (utf8ByteLength(JSON.stringify({ sceneId, outcome, results: bounded })) <= maxReceiptBytes) {
        break;
      }
    }
  }

  return bounded;
}

function normalizeLimits(
  limits: HouseClimateLimits | null | undefined,
  fallbackUnit: HouseTempUnit,
): HouseClimateLimits | null {
  if (!limits) return null;
  return limits.unit ? limits : { ...limits, unit: fallbackUnit };
}

function sceneError(
  httpCode: 'bad_request' | 'conflict' | 'forbidden',
  code: string,
  message: string,
  extra?: Record<string, unknown>,
): ApiError {
  return new ApiError(httpCode, message, { details: { code, ...extra } });
}

async function requireOwnerActor(tx: Tx, ctx: ApplyContext): Promise<string> {
  const owner = await thePerson(tx, ctx.burrow.id);
  if (!owner || ctx.actor.kind !== 'person' || ctx.actor.id !== owner.id) {
    throw ownerOnlyError('House scenes can be changed only by the owner of this Whombat.');
  }
  return owner.id;
}

function checkSceneMetaFit(
  cap: typeof houseCapabilities.$inferSelect,
  action: HouseSceneActionCommand,
): boolean {
  if (action.kind === 'turn_on' && cap.kind === 'light') {
    if (action.brightness !== undefined && cap.meta.supportsBrightness === false) return false;
    if (action.colorTempK !== undefined && cap.meta.supportsColorTemp === false) return false;
    if (action.rgb !== undefined && cap.meta.supportsColor === false) return false;
  }
  if (action.kind === 'set_brightness' && cap.meta.supportsBrightness === false) return false;
  if (action.kind === 'set_color_temp' && cap.meta.supportsColorTemp === false) return false;
  if (action.kind === 'set_color' && cap.meta.supportsColor === false) return false;
  if (action.kind === 'set_cover') {
    if (action.position !== undefined && cap.meta.supportsPosition === false) return false;
    if (action.tilt !== undefined && cap.meta.supportsTilt === false) return false;
    if (action.command === 'stop' && cap.meta.supportsStop === false) return false;
  }
  return true;
}

/** True when any action in a scene carries a white channel level. */
export function sceneActionsUseWhite(actions: readonly HouseSceneAction[]): boolean {
  return actions.some(
    (a) => (a.action.kind === 'turn_on' || a.action.kind === 'set_color') && a.action.white !== undefined,
  );
}

/**
 * Refuses an older app below `HOUSE_AUTOMATIONS_EXTENDED_MINOR` from overwriting a scene that holds a `white`
 * level so it cannot silently strip the white channel on save.
 */
export function assertSceneEditableByMinor(
  existingActions: readonly HouseSceneAction[] | null | undefined,
  protocolMinor: number | undefined,
): void {
  if (
    protocolMinor !== undefined &&
    protocolMinor < HOUSE_AUTOMATIONS_EXTENDED_MINOR &&
    existingActions &&
    sceneActionsUseWhite(existingActions)
  ) {
    throw new ApiError('unavailable', 'Update the Whombat app, then try again.', {
      details: { code: 'update_app' },
    });
  }
}

const HouseSceneSetCommandInput = HouseSceneSetBody.extend({
  protocolMinor: z.number().int().nonnegative().optional(),
});

/** Creates or updates a stored Whombat scene (owner only). */
export const houseSceneSet = defineCommand({
  name: 'house.scene.set',
  schema: HouseSceneSetCommandInput,
  async apply(tx, ctx, input) {
    await requireOwnerActor(tx, ctx);
    const [house] = await tx.select().from(houses).where(eq(houses.burrowId, ctx.burrow.id));
    if (!house) throw notFound('House');

    let existing: typeof houseScenes.$inferSelect | null = null;
    if (input.sceneId !== undefined) {
      if (isBuiltInAllOffSceneId(input.sceneId)) {
        throw sceneError('bad_request', 'built_in_scene', 'Built-in All off scenes cannot be edited.');
      }
      const [found] = await tx
        .select()
        .from(houseScenes)
        .where(and(eq(houseScenes.id, input.sceneId), eq(houseScenes.houseId, house.id)));
      if (!found) throw notFound('Scene');
      assertSceneEditableByMinor(found.actions, input.protocolMinor);
      existing = found;
    }

    const existingScenes = await tx
      .select({ id: houseScenes.id, position: houseScenes.position })
      .from(houseScenes)
      .where(eq(houseScenes.houseId, house.id));
    if (!existing && existingScenes.length >= HOUSE_SCENES_MAX) {
      throw sceneError('conflict', 'scene_limit', 'This house already has the maximum number of scenes.');
    }

    // Updating a scene without specifying `roomId` preserves its existing room (pass `null` to clear).
    const roomId = input.roomId !== undefined ? input.roomId : (existing?.roomId ?? null);
    if (roomId !== null) {
      const [room] = await tx
        .select({ id: houseRooms.id })
        .from(houseRooms)
        .where(and(eq(houseRooms.id, roomId), eq(houseRooms.houseId, house.id)));
      if (!room) throw notFound('Room');
    }

    if (hasDuplicateSceneActions(input.actions)) {
      throw sceneError(
        'bad_request',
        'duplicate_action',
        'A scene can include each device control only once.',
      );
    }

    const deviceIds = [...new Set(input.actions.map((a) => a.deviceId))];
    const capIds = [...new Set(input.actions.map((a) => a.capabilityId))];
    const [devRows, capRows, srcRows, roomRows] = await Promise.all([
      tx
        .select()
        .from(houseDevices)
        .where(and(eq(houseDevices.houseId, house.id), inArray(houseDevices.id, deviceIds))),
      tx
        .select()
        .from(houseCapabilities)
        .where(and(eq(houseCapabilities.houseId, house.id), inArray(houseCapabilities.id, capIds))),
      tx.select().from(houseSources).where(eq(houseSources.houseId, house.id)),
      tx
        .select({ id: houseRooms.id, name: houseRooms.name })
        .from(houseRooms)
        .where(eq(houseRooms.houseId, house.id)),
    ]);

    const devById = new Map(devRows.map((d) => [d.id, d]));
    const capById = new Map(capRows.map((c) => [c.id, c]));
    const srcById = new Map(srcRows.map((s) => [s.id, s]));
    const roomNameById = new Map(roomRows.map((r) => [r.id, r.name]));
    const houseLimits = normalizeLimits(house.climateLimits, house.temperatureUnit);

    const normalizedActions: HouseSceneAction[] = [];

    for (const item of input.actions) {
      const dev = devById.get(item.deviceId);
      if (!dev || dev.hidden || dev.goneAt !== null) {
        throw sceneError(
          'bad_request',
          'invalid_scene_action',
          'One of the chosen devices is not available for a scene.',
          { deviceId: item.deviceId, capabilityId: item.capabilityId },
        );
      }
      const cap = capById.get(item.capabilityId);
      if (!cap || cap.deviceId !== dev.id) {
        throw sceneError(
          'bad_request',
          'invalid_scene_action',
          'One of the chosen device controls does not exist.',
          { deviceId: item.deviceId, capabilityId: item.capabilityId },
        );
      }
      const src = srcById.get(dev.sourceId);
      if (!src?.enabled || src.readOnly) {
        throw sceneError(
          'bad_request',
          'invalid_scene_action',
          'Read-only or disabled devices cannot be added to a scene.',
          { deviceId: item.deviceId, capabilityId: item.capabilityId },
        );
      }

      const roomName = dev.roomId ? (roomNameById.get(dev.roomId) ?? null) : null;
      const classification = classifyCapability({
        kind: cap.kind,
        engine: dev.engine,
        placement: dev.placement,
        deviceClass: dev.deviceClass,
        ownerSetClass: dev.ownerSetClass,
        entityDeviceClass: cap.meta.deviceClass,
        doorKind: cap.meta.doorKind,
        haDomain: cap.meta.haDomain,
        name: cap.name,
        entityId: cap.entityId,
        roomName,
        readOnly: cap.readOnly || src.readOnly,
        needsCode: cap.meta.needsCode,
        entityCategory: cap.meta.entityCategory,
      });

      const capForScene = {
        kind: cap.kind,
        readOnly: classification.readOnly,
        actedWith: classification.actedWith,
        meta: {
          ...cap.meta,
          doorKind: classification.doorKind,
        },
      };
      if (
        (dev.ownerSetClass && dev.deviceClass === 'door') ||
        classification.actedWith === 'doors' ||
        !isCapabilityAllowedInScene(capForScene) ||
        !sceneActionFitsCapability(cap.kind, item.action) ||
        !checkSceneMetaFit(cap, item.action)
      ) {
        throw sceneError(
          'bad_request',
          'invalid_scene_action',
          'That device control cannot be used in a scene.',
          { deviceId: item.deviceId, capabilityId: item.capabilityId },
        );
      }

      let normalizedAction: HouseSceneActionCommand = item.action;
      if (item.action.kind === 'set_temperature') {
        const capabilityUnit = parseTempUnit(cap.meta.unit) ?? src.temperatureUnit;
        const storedUnit = item.action.unit ?? house.temperatureUnit;
        const deviceLimits = normalizeLimits(dev.climateLimits, house.temperatureUnit);
        const resolved = resolveClimateTarget({
          target: item.action.temperature,
          targetUnit: storedUnit,
          sourceUnit: capabilityUnit,
          deviceMin: cap.meta.min ?? (capabilityUnit === 'F' ? 45 : 7),
          deviceMax: cap.meta.max ?? (capabilityUnit === 'F' ? 95 : 35),
          step: cap.meta.step ?? (capabilityUnit === 'F' ? 1 : 0.5),
          deviceLimits,
          houseLimits,
          isOwner: true,
        });
        if (!resolved.ok) {
          throw sceneError(
            'bad_request',
            'out_of_range',
            'That temperature is outside the thermostat’s range.',
            { deviceId: item.deviceId, capabilityId: item.capabilityId },
          );
        }
        normalizedAction = { ...item.action, unit: storedUnit };
      }

      normalizedActions.push({
        deviceId: dev.id,
        capabilityId: cap.id,
        action: normalizedAction,
      });
    }

    const nextRevision = house.revision + 1;
    let sceneId: string;
    const created = existing === null;

    if (existing) {
      sceneId = existing.id;
      await tx
        .update(houseScenes)
        .set({
          name: input.name,
          roomId,
          icon: input.icon !== undefined ? input.icon : existing.icon,
          position: input.position ?? existing.position,
          actions: normalizedActions,
          updatedAt: ctx.now,
        })
        .where(eq(houseScenes.id, existing.id));
    } else {
      sceneId = newId('houseScene');
      const maxPos = existingScenes.reduce((acc, s) => Math.max(acc, s.position), -1);
      await tx.insert(houseScenes).values({
        id: sceneId,
        houseId: house.id,
        roomId,
        name: input.name,
        icon: input.icon ?? null,
        position: input.position ?? maxPos + 1,
        actions: normalizedActions,
        createdAt: ctx.now,
        updatedAt: ctx.now,
      });
    }

    await tx
      .update(houses)
      .set({ revision: nextRevision, updatedAt: ctx.now })
      .where(eq(houses.id, house.id));

    await ctx.emit({
      type: 'house.scene_saved',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        houseId: house.id,
        sceneId,
        roomId,
        actionCount: normalizedActions.length,
        created,
      },
    });

    const services = ctx.services;
    const burrowId = ctx.burrow.id;
    const houseId = house.id;
    ctx.after(async () => {
      const svc = houseServiceFor(services);
      await svc.refreshBurrow(burrowId);
      svc.emitReset(burrowId, nextRevision, houseId);
    });
    houseAutomationsAfterCommit(ctx, null);

    return { sceneId, revision: nextRevision };
  },
});

/** Deletes a stored Whombat scene and removes dangling For you pins to it (owner only). */
export const houseSceneRemove = defineCommand({
  name: 'house.scene.remove',
  schema: HouseSceneRemoveBody,
  async apply(tx, ctx, input) {
    await requireOwnerActor(tx, ctx);
    const [house] = await tx.select().from(houses).where(eq(houses.burrowId, ctx.burrow.id));
    if (!house) throw notFound('House');

    if (isBuiltInAllOffSceneId(input.sceneId)) {
      throw sceneError('bad_request', 'built_in_scene', 'Built-in All off scenes cannot be removed.');
    }

    const [existing] = await tx
      .select({ id: houseScenes.id })
      .from(houseScenes)
      .where(and(eq(houseScenes.id, input.sceneId), eq(houseScenes.houseId, house.id)));
    if (!existing) throw notFound('Scene');

    const users = await itemUsersInHouse(tx, house.id, input.sceneId);
    const firstUser = users[0];
    if (firstUser) {
      const names = users.map((u) => u.name);
      const label = names.map((n) => `“${n}”`).join(', ');
      throw sceneError(
        'conflict',
        'in_use',
        names.length === 1
          ? `${label} still uses this scene. Change or remove it first.`
          : `${label} still use this scene. Change or remove them first.`,
        { usedBy: firstUser.id, name: firstUser.name, names },
      );
    }

    await tx
      .delete(houseScenes)
      .where(and(eq(houseScenes.id, input.sceneId), eq(houseScenes.houseId, house.id)));

    const stripScene = (tiles: readonly HouseTileRef[]) =>
      tiles.filter((t) => !(t.kind === 'scene' && t.sceneId === input.sceneId));

    const forYouRows = await tx.select().from(houseForYou).where(eq(houseForYou.houseId, house.id));
    for (const row of forYouRows) {
      const next = stripScene(row.tiles);
      if (next.length !== row.tiles.length) {
        await tx
          .update(houseForYou)
          .set({ tiles: next, updatedAt: ctx.now })
          .where(and(eq(houseForYou.houseId, house.id), eq(houseForYou.principalId, row.principalId)));
      }
    }

    const permRows = await tx.select().from(housePermissions).where(eq(housePermissions.houseId, house.id));
    for (const row of permRows) {
      const next = stripScene(row.defaultForYou);
      if (next.length !== row.defaultForYou.length) {
        await tx
          .update(housePermissions)
          .set({ defaultForYou: next, updatedAt: ctx.now })
          .where(
            and(eq(housePermissions.houseId, house.id), eq(housePermissions.principalId, row.principalId)),
          );
      }
    }

    const nextRevision = house.revision + 1;
    await tx
      .update(houses)
      .set({ revision: nextRevision, updatedAt: ctx.now })
      .where(eq(houses.id, house.id));

    await ctx.emit({
      type: 'house.scene_removed',
      kind: 'System',
      text: null,
      where: null,
      payload: { houseId: house.id, sceneId: input.sceneId },
    });

    const services = ctx.services;
    const burrowId = ctx.burrow.id;
    const houseId = house.id;
    await forgetBroughtOverItem(ctx, input.sceneId);
    ctx.after(async () => {
      const svc = houseServiceFor(services);
      await svc.refreshBurrow(burrowId);
      svc.emitReset(burrowId, nextRevision, houseId);
    });
    houseAutomationsAfterCommit(ctx, null);

    return { removed: true as const, sceneId: input.sceneId, revision: nextRevision };
  },
});

interface PlannedSceneStep {
  deviceId: string;
  capabilityId: string;
  action: HouseSceneActionCommand;
  sourceId: string;
  engine: typeof houseSources.$inferSelect.engine;
  connectionId: string | null;
  boundCallTarget: string | null;
  entityId: string | null;
  externalId: string;
  capabilityKind: typeof houseCapabilities.$inferSelect.kind;
  doorKind: null;
  name: string;
  deviceLimits: HouseClimateLimits | null;
  houseLimits: HouseClimateLimits | null;
  houseTempUnit: HouseTempUnit;
  capabilityUnit: HouseTempUnit;
  unavailableCode: HouseActionErrorCode | null;
}

interface PlannedSceneRun {
  houseId: string;
  sceneId: string;
  steps: PlannedSceneStep[];
}

/**
 * Loads fresh DB rows and validates a whole scene (stored or built-in per-room All off) for `viewer`.
 * Throws before commit if any action fails permission, safety, Look-only, or climate-limit checks;
 * temporarily unavailable devices/sources stay in the plan with `unavailableCode` so the remaining
 * actions in the scene can still execute.
 */
async function planSceneRunForViewer(
  db: Db | Tx,
  burrowId: string,
  viewer: HouseViewer,
  sceneId: string,
  svc: HouseService,
  onlyCapabilityIds?: readonly string[],
): Promise<PlannedSceneRun> {
  const allowedCapabilities = onlyCapabilityIds ? new Set(onlyCapabilityIds) : null;
  const [house] = await db.select().from(houses).where(eq(houses.burrowId, burrowId));
  if (!house) throw notFound('House');

  const [roomRows, srcRows] = await Promise.all([
    db.select().from(houseRooms).where(eq(houseRooms.houseId, house.id)),
    db.select().from(houseSources).where(eq(houseSources.houseId, house.id)),
  ]);
  const roomNameById = new Map(roomRows.map((r) => [r.id, r.name]));
  const srcById = new Map(srcRows.map((s) => [s.id, s]));
  const houseLimits = normalizeLimits(house.climateLimits, house.temperatureUnit);

  const connIds = [
    ...new Set(
      srcRows
        .filter((s) => s.enabled && s.engine === 'homeassistant' && s.connectionId)
        .map((s) => s.connectionId as string),
    ),
  ];
  const connRows =
    connIds.length > 0
      ? await db.select().from(catalogConnections).where(inArray(catalogConnections.id, connIds))
      : [];
  const connById = new Map(connRows.map((c) => [c.id, c]));

  const steps: PlannedSceneStep[] = [];

  if (isBuiltInAllOffSceneId(sceneId)) {
    const roomId = roomIdForAllOffSceneId(sceneId, roomRows);
    if (!roomId) throw notFound('Scene');
    if (viewer.role !== 'owner' && !viewerCanPass(viewer, 'use')) throw notFound('Scene');

    const [devRows, capRows] = await Promise.all([
      db
        .select()
        .from(houseDevices)
        .where(
          and(
            eq(houseDevices.houseId, house.id),
            eq(houseDevices.placement, 'room'),
            eq(houseDevices.roomId, roomId),
          ),
        ),
      db.select().from(houseCapabilities).where(eq(houseCapabilities.houseId, house.id)),
    ]);

    const capsByDevice = new Map<string, (typeof capRows)[number][]>();
    for (const c of capRows) {
      const list = capsByDevice.get(c.deviceId) ?? [];
      list.push(c);
      capsByDevice.set(c.deviceId, list);
    }

    const orderedDevs = devRows
      .filter((d) => !d.hidden && d.goneAt === null)
      .sort((a, b) =>
        compareHouseRoomDevices(
          { position: a.position, name: a.name, id: a.id },
          { position: b.position, name: b.name, id: b.id },
        ),
      );
    const roomName = roomNameById.get(roomId) ?? null;

    for (const dev of orderedDevs) {
      if (steps.length >= HOUSE_ALL_OFF_MAX_ACTIONS) break;
      const src = srcById.get(dev.sourceId);
      if (!src?.enabled || src.readOnly) continue;
      if (dev.ownerSetClass && dev.deviceClass === 'door') continue;
      if (viewer.role !== 'owner' && dev.ownerSetClass && dev.deviceClass !== 'everyday') continue;

      const devCaps = (capsByDevice.get(dev.id) ?? []).sort((a, b) => a.position - b.position);
      for (const cap of devCaps) {
        if (steps.length >= HOUSE_ALL_OFF_MAX_ACTIONS) break;
        if (allowedCapabilities && !allowedCapabilities.has(cap.id)) continue;
        if (!HOUSE_ALL_OFF_CAPABILITY_KINDS.has(cap.kind)) continue;
        const classification = classifyCapability({
          kind: cap.kind,
          engine: dev.engine,
          placement: dev.placement,
          deviceClass: dev.deviceClass,
          ownerSetClass: dev.ownerSetClass,
          entityDeviceClass: cap.meta.deviceClass,
          doorKind: cap.meta.doorKind,
          haDomain: cap.meta.haDomain,
          name: cap.name,
          entityId: cap.entityId,
          roomName,
          readOnly: cap.readOnly || src.readOnly,
          needsCode: cap.meta.needsCode,
          entityCategory: cap.meta.entityCategory,
        });
        const capCheck = {
          kind: cap.kind,
          readOnly: classification.readOnly,
          seenWith: classification.seenWith,
          alsoSeenWith: classification.alsoSeenWith,
          actedWith: classification.actedWith,
          modeActedWith: classification.modeActedWith,
          meta: { ...cap.meta, doorKind: classification.doorKind },
        };
        if (!isCapabilityAllowedInScene(capCheck)) continue;
        if (!viewerCanSeeCapability(viewer, capCheck)) continue;
        if (!viewerCanActCapability(viewer, capCheck, { kind: 'turn_off' })) continue;

        const conn = src.connectionId ? (connById.get(src.connectionId) ?? null) : null;
        if (src.engine === 'homeassistant' && conn?.status === 'active') {
          const refusal = buttonRefusal({ row: conn });
          if (refusal) {
            // A Look-only connection refuses changes on every entity of that source.
            throw sceneError('forbidden', 'read_only', refusal);
          }
        }

        const unavailableCode = availabilityCodeForStep(dev, cap, src, conn, svc);
        steps.push({
          deviceId: dev.id,
          capabilityId: cap.id,
          action: { kind: 'turn_off' },
          sourceId: src.id,
          engine: src.engine,
          connectionId: src.connectionId,
          boundCallTarget:
            src.engine === 'homeassistant' && conn?.status === 'active' ? callTarget(conn) : null,
          entityId: cap.entityId,
          externalId: cap.externalId,
          capabilityKind: cap.kind,
          doorKind: null,
          name: cap.name,
          deviceLimits: normalizeLimits(dev.climateLimits, house.temperatureUnit),
          houseLimits,
          houseTempUnit: house.temperatureUnit,
          capabilityUnit: parseTempUnit(cap.meta.unit) ?? src.temperatureUnit,
          unavailableCode,
        });
      }
    }

    if (steps.length === 0) {
      if (allowedCapabilities) {
        throw sceneError(
          'conflict',
          'unavailable',
          'No approved devices in that scene are available right now.',
        );
      }
      throw notFound('Scene');
    }
    return { houseId: house.id, sceneId, steps };
  }

  // Stored Whombat scene.
  const [sceneRow] = await db
    .select()
    .from(houseScenes)
    .where(and(eq(houseScenes.id, sceneId), eq(houseScenes.houseId, house.id)));
  if (!sceneRow || sceneRow.actions.length === 0) throw notFound('Scene');

  const deviceIds = [...new Set(sceneRow.actions.map((a) => a.deviceId))];
  const capIds = [...new Set(sceneRow.actions.map((a) => a.capabilityId))];
  const [devRows, capRows] = await Promise.all([
    db
      .select()
      .from(houseDevices)
      .where(and(eq(houseDevices.houseId, house.id), inArray(houseDevices.id, deviceIds))),
    db
      .select()
      .from(houseCapabilities)
      .where(and(eq(houseCapabilities.houseId, house.id), inArray(houseCapabilities.id, capIds))),
  ]);
  const devById = new Map(devRows.map((d) => [d.id, d]));
  const capById = new Map(capRows.map((c) => [c.id, c]));

  const deny = (
    httpCode: 'bad_request' | 'conflict' | 'forbidden',
    code: HouseActionErrorCode,
    message: string,
    extra?: Record<string, unknown>,
  ): never => {
    // Members never learn about scenes they cannot see or perform in full.
    if (viewer.role !== 'owner') throw notFound('Scene');
    throw sceneError(httpCode, code, message, extra);
  };

  for (const item of sceneRow.actions) {
    if (allowedCapabilities && !allowedCapabilities.has(item.capabilityId)) continue;
    const dev = devById.get(item.deviceId);
    const cap = capById.get(item.capabilityId);
    const src = dev ? srcById.get(dev.sourceId) : undefined;
    if (!dev || dev.hidden || dev.goneAt !== null || !cap || cap.deviceId !== dev.id || !src?.enabled) {
      deny('conflict', 'unavailable', 'A device in this scene is no longer available.');
    }
    const safeDev = dev as NonNullable<typeof dev>;
    const safeCap = cap as NonNullable<typeof cap>;
    const safeSrc = src as NonNullable<typeof src>;

    if (safeSrc.readOnly) {
      deny('forbidden', 'read_only', 'A device in this scene is read only.');
    }
    if (viewer.role !== 'owner') {
      if (safeDev.placement === 'unplaced' || safeDev.placement === 'technical') {
        throw notFound('Scene');
      }
      if (safeDev.ownerSetClass && safeDev.deviceClass !== 'everyday') {
        throw notFound('Scene');
      }
    }

    const roomName = safeDev.roomId ? (roomNameById.get(safeDev.roomId) ?? null) : null;
    const classification = classifyCapability({
      kind: safeCap.kind,
      engine: safeDev.engine,
      placement: safeDev.placement,
      deviceClass: safeDev.deviceClass,
      ownerSetClass: safeDev.ownerSetClass,
      entityDeviceClass: safeCap.meta.deviceClass,
      doorKind: safeCap.meta.doorKind,
      haDomain: safeCap.meta.haDomain,
      name: safeCap.name,
      entityId: safeCap.entityId,
      roomName,
      readOnly: safeCap.readOnly || safeSrc.readOnly,
      needsCode: safeCap.meta.needsCode,
      entityCategory: safeCap.meta.entityCategory,
    });

    const capabilityUnit = parseTempUnit(safeCap.meta.unit) ?? safeSrc.temperatureUnit;
    const tempUnits = { houseUnit: house.temperatureUnit, capabilityUnit };
    const deviceLimits = normalizeLimits(safeDev.climateLimits, house.temperatureUnit);
    const effectiveLimits =
      safeCap.kind === 'climate'
        ? effectiveClimateLimits(deviceLimits, houseLimits, safeCap.meta.min, safeCap.meta.max, tempUnits)
        : null;

    const capCheck = {
      kind: safeCap.kind,
      readOnly: classification.readOnly,
      seenWith: classification.seenWith,
      alsoSeenWith: classification.alsoSeenWith,
      actedWith: classification.actedWith,
      modeActedWith: classification.modeActedWith,
      meta: {
        ...safeCap.meta,
        doorKind: classification.doorKind,
      },
    };

    if (
      (safeDev.ownerSetClass && safeDev.deviceClass === 'door') ||
      classification.doorKind !== null ||
      classification.actedWith === 'doors' ||
      !isCapabilityAllowedInScene(capCheck)
    ) {
      deny('forbidden', 'not_allowed', 'A control in this scene is no longer allowed in scenes.');
    }
    if (!sceneActionFitsCapability(safeCap.kind, item.action)) {
      deny('bad_request', 'unsupported', 'A control in this scene no longer supports that action.');
    }
    if (!viewerCanSeeCapability(viewer, capCheck)) {
      deny('forbidden', 'not_allowed', 'You are not allowed to run this scene.');
    }
    if (item.action.kind === 'set_temperature') {
      if (!viewerCanActCapability(viewer, capCheck, undefined, effectiveLimits, tempUnits)) {
        deny('forbidden', 'not_allowed', 'You are not allowed to run this scene.');
      }
      const resolved = resolveClimateTarget({
        target: item.action.temperature,
        targetUnit: item.action.unit ?? house.temperatureUnit,
        sourceUnit: capabilityUnit,
        deviceMin: safeCap.meta.min ?? (capabilityUnit === 'F' ? 45 : 7),
        deviceMax: safeCap.meta.max ?? (capabilityUnit === 'F' ? 95 : 35),
        step: safeCap.meta.step ?? (capabilityUnit === 'F' ? 1 : 0.5),
        deviceLimits,
        houseLimits,
        isOwner: viewer.role === 'owner',
      });
      if (!resolved.ok) {
        deny(
          resolved.reason === 'member_limits' ? 'forbidden' : 'bad_request',
          'out_of_range',
          'A temperature in this scene is outside the allowed range.',
          { reason: resolved.reason },
        );
      }
    } else if (!viewerCanActCapability(viewer, capCheck, item.action, effectiveLimits, tempUnits)) {
      deny('forbidden', 'not_allowed', 'You are not allowed to run this scene.');
    }

    const conn = safeSrc.connectionId ? (connById.get(safeSrc.connectionId) ?? null) : null;
    if (safeSrc.engine === 'homeassistant' && conn?.status === 'active') {
      const refusal = buttonRefusal({ row: conn });
      if (refusal) {
        deny('forbidden', 'read_only', refusal);
      }
    }

    const unavailableCode = availabilityCodeForStep(safeDev, safeCap, safeSrc, conn, svc);
    steps.push({
      deviceId: safeDev.id,
      capabilityId: safeCap.id,
      action: item.action,
      sourceId: safeSrc.id,
      engine: safeSrc.engine,
      connectionId: safeSrc.connectionId,
      boundCallTarget:
        safeSrc.engine === 'homeassistant' && conn?.status === 'active' ? callTarget(conn) : null,
      entityId: safeCap.entityId,
      externalId: safeCap.externalId,
      capabilityKind: safeCap.kind,
      doorKind: null,
      name: safeCap.name,
      deviceLimits,
      houseLimits,
      houseTempUnit: house.temperatureUnit,
      capabilityUnit,
      unavailableCode,
    });
  }

  if (steps.length === 0) {
    deny('conflict', 'unavailable', 'A device in this scene is no longer available.');
  }

  return { houseId: house.id, sceneId: sceneRow.id, steps };
}

function availabilityCodeForStep(
  dev: typeof houseDevices.$inferSelect,
  cap: typeof houseCapabilities.$inferSelect,
  src: typeof houseSources.$inferSelect,
  conn: typeof catalogConnections.$inferSelect | null,
  svc: HouseService,
): HouseActionErrorCode | null {
  if (dev.ambiguous || dev.missingSince !== null || cap.ambiguous || cap.missingSince !== null) {
    return 'unavailable';
  }
  const health = svc.sourceHealthFor(src.id, src.engine);
  if (health && !health.answering) {
    return 'not_answering';
  }
  if (src.engine === 'homeassistant') {
    if (!cap.entityId) return 'no_entity';
    if (!src.connectionId || !conn || conn.status !== 'active') return 'source_changed';
  }
  return null;
}

function summarizeSceneOutcome(outcomes: readonly HouseActionOutcome[]): HouseSceneRunOutcome {
  let done = 0;
  let failed = 0;
  let notConfirmed = 0;
  for (const o of outcomes) {
    if (o === 'done') done += 1;
    else if (o === 'failed') failed += 1;
    else notConfirmed += 1;
  }
  if (done === outcomes.length && done > 0) return 'done';
  if (done > 0) return 'partial';
  if (notConfirmed > 0) return 'not_confirmed';
  if (failed > 0) return 'failed';
  return 'not_confirmed';
}

async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, limit), items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const idx = nextIndex++;
        results[idx] = await fn(items[idx] as T, idx);
      }
    }),
  );
  return results;
}

/** Settles a chunk of action rows for one `house.scene.run` and optionally emits the signed summary event. */
export const houseSettleSceneActions = defineCommand({
  name: 'house.settle_scene_actions',
  schema: z.object({
    sceneId: HouseSceneId,
    outcomes: z
      .array(
        z.object({
          actionId: z.string().min(1).max(64),
          outcome: HouseActionOutcomeSchema,
          haContextId: z.string().max(128).nullable(),
          errorCode: HouseActionErrorCodeSchema.nullable(),
          detail: z.string().max(300).nullable(),
        }),
      )
      .max(SCENE_SETTLE_CHUNK_SIZE),
    emitEvent: z.boolean().optional(),
    summary: z
      .object({
        outcome: z.enum(['done', 'partial', 'failed', 'not_confirmed']),
        actionCount: z.number().int().min(0),
        doneCount: z.number().int().min(0),
        failedCount: z.number().int().min(0),
        notConfirmedCount: z.number().int().min(0),
      })
      .optional(),
  }),
  async apply(tx, ctx, input) {
    const settledIds: string[] = [];
    for (const item of input.outcomes) {
      const updated = await tx
        .update(houseActions)
        .set({
          state: item.outcome,
          haContextId: item.haContextId,
          errorCode: item.errorCode,
          errorDetail: item.detail,
          settledAt: ctx.now,
        })
        .where(
          and(
            eq(houseActions.id, item.actionId),
            eq(houseActions.burrowId, ctx.burrow.id),
            eq(houseActions.state, 'pending'),
          ),
        )
        .returning({ id: houseActions.id });
      if (updated.length > 0) settledIds.push(item.actionId);
    }

    if (input.emitEvent !== false) {
      const overall = input.summary?.outcome ?? summarizeSceneOutcome(input.outcomes.map((o) => o.outcome));
      await ctx.emit({
        type: 'house.scene_ran',
        kind: 'System',
        // Scene runs stay out of chats and Done recently, just like everyday taps.
        text: null,
        where: null,
        payload: {
          sceneId: input.sceneId,
          outcome: overall,
          actionIds: input.outcomes.map((o) => o.actionId),
          actionCount: input.summary?.actionCount ?? input.outcomes.length,
          doneCount: input.summary?.doneCount ?? input.outcomes.filter((o) => o.outcome === 'done').length,
          failedCount:
            input.summary?.failedCount ?? input.outcomes.filter((o) => o.outcome === 'failed').length,
          notConfirmedCount:
            input.summary?.notConfirmedCount ??
            input.outcomes.filter((o) => o.outcome === 'not_confirmed').length,
        },
      });
    }

    return { settled: settledIds.length };
  },
});

/** Runs a stored Whombat scene or a room's built-in All off scene via commit-then-act. */
export const houseSceneRun = defineCommand({
  name: 'house.scene.run',
  schema: z.object({
    sceneId: HouseSceneId,
    /** When approved via an assistant card, restrict execution strictly to these capability ids. */
    onlyCapabilityIds: z.array(HouseCapabilityId).min(1).max(HOUSE_ALL_OFF_MAX_ACTIONS).optional(),
  }),
  async apply(tx, ctx, input): Promise<HouseSceneRunResult> {
    const viewer = await viewerForActor(tx, ctx.burrow.id, ctx.actor.id);
    if (!viewer) throw ownerOnlyError('House is for the owner of this Whombat only.');

    const svc = houseServiceFor(ctx.services);
    const planned = await planSceneRunForViewer(
      tx,
      ctx.burrow.id,
      viewer,
      input.sceneId,
      svc,
      input.onlyCapabilityIds,
    );

    const scope = currentCommandScope();
    const baseRequestId = scope?.requestId ?? null;

    const committedSteps = planned.steps.map((step, index) => ({
      actionId: newId('houseAction'),
      index,
      step,
    }));

    await tx.insert(houseActions).values(
      committedSteps.map(({ actionId, index, step }) => ({
        id: actionId,
        houseId: planned.houseId,
        burrowId: ctx.burrow.id,
        requestId: baseRequestId ? `${baseRequestId}:${index}` : null,
        op: 'house.scene.run' as const,
        sceneId: planned.sceneId,
        actorId: ctx.actor.id,
        deviceId: step.deviceId,
        capabilityId: step.capabilityId,
        action: step.action,
        sourceId: step.sourceId,
        callTarget: step.boundCallTarget,
        state: 'pending' as const,
        haContextId: null,
        errorCode: null,
        errorDetail: null,
        createdAt: ctx.now,
        settledAt: null,
      })),
    );

    // Defer receipt completion until all actions finish outside the burrow lock.
    scope?.deferResult?.();

    const result: HouseSceneRunResult = {
      sceneId: planned.sceneId,
      outcome: 'not_confirmed',
      results: committedSteps.map(({ actionId, step }) => ({
        actionId,
        deviceId: step.deviceId,
        capabilityId: step.capabilityId,
        outcome: 'not_confirmed',
        errorCode: null,
        detail: null,
      })),
    };

    const services = ctx.services;
    const burrowId = ctx.burrow.id;
    const actorId = ctx.actor.id;
    const onBehalfOf = ctx.onBehalfOf;
    const sceneId = planned.sceneId;
    const onlyCapabilityIds = input.onlyCapabilityIds;

    ctx.complete(async () => {
      const runtimeSvc = houseServiceFor(services);
      type SettledEntry = {
        actionId: string;
        deviceId: string;
        capabilityId: string;
        outcome: HouseActionOutcome;
        haContextId: string | null;
        errorCode: HouseActionErrorCode | null;
        detail: string | null;
      };

      let settledEntries: SettledEntry[];
      let freshViewer: HouseViewer | null = null;

      try {
        // Re-check permissions and safety for the entire scene from fresh DB rows before sending anything.
        freshViewer = await viewerForActor(services.db, burrowId, actorId);
        if (!freshViewer) {
          throw ownerOnlyError('House access was revoked before the scene ran.');
        }
        const rechecked = await planSceneRunForViewer(
          services.db,
          burrowId,
          freshViewer,
          sceneId,
          runtimeSvc,
          onlyCapabilityIds,
        );
        const activeViewer = freshViewer;
        const freshByKey = new Map(rechecked.steps.map((s) => [`${s.deviceId}:${s.capabilityId}`, s]));

        settledEntries = await runWithConcurrency(
          committedSteps,
          SCENE_RUN_CONCURRENCY,
          async ({ actionId, step: committed }): Promise<SettledEntry> => {
            const fresh = freshByKey.get(`${committed.deviceId}:${committed.capabilityId}`);
            if (!fresh) {
              return {
                actionId,
                deviceId: committed.deviceId,
                capabilityId: committed.capabilityId,
                outcome: 'failed',
                haContextId: null,
                errorCode: 'not_allowed',
                detail: null,
              };
            }
            if (fresh.sourceId !== committed.sourceId || fresh.engine !== committed.engine) {
              return {
                actionId,
                deviceId: committed.deviceId,
                capabilityId: committed.capabilityId,
                outcome: 'failed',
                haContextId: null,
                errorCode: 'source_changed',
                detail: null,
              };
            }
            if (fresh.unavailableCode) {
              return {
                actionId,
                deviceId: committed.deviceId,
                capabilityId: committed.capabilityId,
                outcome: 'failed',
                haContextId: null,
                errorCode: fresh.unavailableCode,
                detail: null,
              };
            }

            const engine = runtimeSvc.engineFor(fresh.engine);
            if (!engine) {
              return {
                actionId,
                deviceId: committed.deviceId,
                capabilityId: committed.capabilityId,
                outcome: 'failed',
                haContextId: null,
                errorCode: 'no_engine',
                detail: null,
              };
            }

            try {
              const sent = await externalEffect('house.scene.run.engine', () =>
                engine.act({
                  sourceId: fresh.sourceId,
                  connectionId: fresh.connectionId,
                  expectedCallTarget: committed.boundCallTarget ?? fresh.boundCallTarget,
                  entityId: fresh.entityId,
                  externalId: fresh.externalId,
                  capabilityKind: fresh.capabilityKind,
                  doorKind: null,
                  name: fresh.name,
                  action: committed.action,
                  deviceClimateLimits: fresh.deviceLimits,
                  houseClimateLimits: fresh.houseLimits,
                  isOwner: activeViewer.role === 'owner',
                  houseTempUnit: fresh.houseTempUnit,
                  sourceTempUnit: fresh.capabilityUnit,
                }),
              );
              return {
                actionId,
                deviceId: committed.deviceId,
                capabilityId: committed.capabilityId,
                outcome: sent.outcome,
                haContextId: sent.haContextId,
                errorCode: sent.errorCode,
                detail: sent.detail,
              };
            } catch (err) {
              return {
                actionId,
                deviceId: committed.deviceId,
                capabilityId: committed.capabilityId,
                outcome: 'failed',
                haContextId: null,
                errorCode: houseActionErrorCodeOf(err),
                detail: null,
              };
            }
          },
        );
      } catch (err) {
        const code: HouseActionErrorCode =
          err instanceof ApiError && err.code === 'not_found' && freshViewer?.role !== 'owner'
            ? 'not_allowed'
            : houseActionErrorCodeOf(err);
        settledEntries = committedSteps.map(({ actionId, step }) => ({
          actionId,
          deviceId: step.deviceId,
          capabilityId: step.capabilityId,
          outcome: 'failed',
          haContextId: null,
          errorCode: code,
          detail: null,
        }));
      }

      const rawPublicActions: HouseSceneActionOutcome[] = settledEntries.map((e) => ({
        actionId: e.actionId,
        deviceId: e.deviceId,
        capabilityId: e.capabilityId,
        outcome: e.outcome,
        errorCode: e.errorCode,
        detail: e.detail ? e.detail.slice(0, 300) : null,
      }));
      const overallOutcome = summarizeSceneOutcome(rawPublicActions.map((a) => a.outcome));
      result.outcome = overallOutcome;
      result.results = boundSceneReceiptResults(sceneId, overallOutcome, rawPublicActions);

      try {
        const allOutcomes = settledEntries.map((e) => ({
          actionId: e.actionId,
          outcome: e.outcome,
          haContextId: e.haContextId,
          errorCode: e.errorCode,
          detail: e.detail ? e.detail.slice(0, 300) : null,
        }));
        const summary = {
          outcome: result.outcome,
          actionCount: allOutcomes.length,
          doneCount: allOutcomes.filter((o) => o.outcome === 'done').length,
          failedCount: allOutcomes.filter((o) => o.outcome === 'failed').length,
          notConfirmedCount: allOutcomes.filter((o) => o.outcome === 'not_confirmed').length,
        };
        const eventIds: string[] = [];
        for (let i = 0; i < allOutcomes.length; i += SCENE_SETTLE_CHUNK_SIZE) {
          const chunk = allOutcomes.slice(i, i + SCENE_SETTLE_CHUNK_SIZE);
          const isLast = i + SCENE_SETTLE_CHUNK_SIZE >= allOutcomes.length;
          const settled = await services.pipeline.commit(
            houseSettleSceneActions,
            {
              sceneId,
              outcomes: chunk,
              emitEvent: isLast,
              ...(isLast ? { summary } : {}),
            },
            { burrowId, actorId, onBehalfOf },
          );
          if (settled.status === 'ok') eventIds.push(...settled.eventIds);
        }
        return eventIds;
      } catch (err) {
        services.log.warn(
          { sceneId, err: err instanceof Error ? err.message : String(err) },
          'house scene action settle failed',
        );
        return [];
      }
    });

    return result;
  },
});

export const HOUSE_SCENE_COMMANDS = [houseSceneSet, houseSceneRemove, houseSceneRun, houseSettleSceneActions];
