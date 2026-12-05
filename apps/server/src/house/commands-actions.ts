/**
 * Commit-then-act action commands and action housekeeping for Whombat House:
 * - `house.act` and `house.door`: commit intent with `deferResult()` keyed by the session request's own id;
 *   both the commit transaction and the `complete` continuation run the same fresh-row classification,
 *   permission, door-action, climate-limit, and missing/ambiguous checks; the continuation calls the
 *   engine outside the burrow lock catching every error, and settles via `house.settle_action`.
 *   Receipts hold only `{ actionId, outcome, errorCode?, detail? }`.
 * - `house.recover_actions`: startup sweep turning open `pending` actions into `not_confirmed` without resending.
 * - `house.prune_actions`: drops action records and resolved alert episodes older than 30 days.
 */
import {
  appleHomeActionAllowed,
  classifyCapability,
  doorActionsForCapability,
  effectiveClimateLimits,
  type HouseActionCommand,
  type HouseActionErrorCode,
  HouseActionErrorCode as HouseActionErrorCodeSchema,
  type HouseActionOutcome,
  HouseActionOutcome as HouseActionOutcomeSchema,
  type HouseActionResult,
  type HouseAlarmActorRef,
  type HouseAlarmCommand,
  HouseCapabilityId,
  type HouseClimateLimits,
  HouseDeviceId,
  HouseDoorCommand,
  HouseEverydayAction,
  type HouseTempUnit,
  type HouseViewer,
  newId,
  parseTempUnit,
  resolveClimateTarget,
  roomScreenDoorActionAllowed,
  Timestamp,
  viewerCanActCapability,
  viewerCanSeeCapability,
} from '@whombat/core';
import { and, eq, inArray, isNotNull, lt } from 'drizzle-orm';
import { z } from 'zod';
import { smartHomePrincipal } from '../automations/home-triggers';
import { isAutomationPrincipal } from '../automations/principal';
import { currentCommandScope, externalEffect } from '../commit/scope';
import { type ApplyContext, defineCommand } from '../commit/types';
import { callTarget } from '../connections/call-target';
import type { Db, Tx } from '../db/client';
import {
  automations,
  catalogConnections,
  houseActions,
  houseAlarms,
  houseAlertEvents,
  houseCapabilities,
  houseDevices,
  houseRooms,
  houseSources,
  houses,
} from '../db/schema/index';
import { ownerOnlyError } from '../domain/people-on-whombat';
import { ApiError, notFound } from '../lib/errors';
import { loadPrincipalRow, shortName } from '../read/principals';
import { assertHaWritable, houseActionErrorCodeOf, planHouseHaCall } from '../things/kinds/home/ha-plan';
import { houseViewerForPrincipal } from './access';
import { appleHomeAccessFor } from './apple-home-principal';
import { roomScreenDoorAccessFor } from './room-screen-access';
import { houseServiceFor } from './service';
import { evaluateDeviceVisibility } from './visibility';

function normalizeLimits(
  limits: HouseClimateLimits | null | undefined,
  fallbackUnit: HouseTempUnit,
): HouseClimateLimits | null {
  if (!limits) return null;
  return limits.unit ? limits : { ...limits, unit: fallbackUnit };
}

function taggedError(
  httpCode: 'bad_request' | 'conflict' | 'forbidden',
  houseCode: HouseActionErrorCode,
  message: string,
  extra?: Record<string, unknown>,
): ApiError {
  return new ApiError(httpCode, message, { details: { code: houseCode, ...extra } });
}

/** Action records are kept for 30 days. */
export const HOUSE_ACTION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

async function requireSmartHomeSigner(tx: Tx, actorId: string): Promise<void> {
  const row = await loadPrincipalRow(tx, actorId);
  if (!smartHomePrincipal.is(row)) {
    throw taggedError(
      'forbidden',
      'not_allowed',
      'Only Whombat’s smart home signer updates House from a source.',
    );
  }
}

export async function viewerForActor(
  db: Db | Tx,
  burrowId: string,
  actorId: string,
): Promise<HouseViewer | null> {
  return houseViewerForPrincipal(db, burrowId, actorId);
}

const ALARM_COMMANDS: ReadonlySet<string> = new Set(['arm_home', 'arm_away', 'arm_night', 'disarm']);

function alarmActionAuditTitle(alarmName: string, command: HouseAlarmCommand): string {
  switch (command) {
    case 'arm_home':
      return `Armed home ${alarmName}`;
    case 'arm_away':
      return `Armed away ${alarmName}`;
    case 'arm_night':
      return `Armed night ${alarmName}`;
    case 'disarm':
      return `Disarmed ${alarmName}`;
  }
}

async function resolveAlarmActorAndCheck(
  db: Db | Tx,
  params: {
    burrowId: string;
    actorId: string;
    onBehalfOf?: { principalId?: string; askedById?: string } | null;
    op: 'house.act' | 'house.door';
    action: HouseActionCommand;
    alarm: typeof houseAlarms.$inferSelect;
  },
): Promise<{ command: HouseAlarmCommand; alarmActor: HouseAlarmActorRef }> {
  if (params.op !== 'house.door' || params.action.kind !== 'door') {
    throw taggedError('bad_request', 'not_allowed', 'Alarm controls must use house.door.');
  }
  if (!ALARM_COMMANDS.has(params.action.command)) {
    throw taggedError(
      'bad_request',
      'unsupported',
      `${params.alarm.config.name} does not support that command.`,
    );
  }
  const command = params.action.command as HouseAlarmCommand;
  if (!params.alarm.config.enabled) {
    throw taggedError('conflict', 'unavailable', `${params.alarm.config.name} is currently disabled.`);
  }

  const actorRow = await loadPrincipalRow(db, params.actorId);
  if (actorRow?.burrowId !== params.burrowId) throw ownerOnlyError('House is for household members only.');

  // An automation's own signer may arm here, named in the log. A house automation turns the alarm off only through the
  // server's engine, which checks the automation's own step; nothing else needs to disarm through this op.
  if (actorRow.kind === 'system' && isAutomationPrincipal(actorRow)) {
    if (command === 'disarm') {
      throw taggedError('forbidden', 'not_allowed', 'Only a person in the app can disarm the alarm here.');
    }
    const [automation] = await db
      .select({ id: automations.id, name: automations.name })
      .from(automations)
      .where(eq(automations.principalId, actorRow.id));
    return {
      command,
      alarmActor: {
        kind: 'automation',
        principalId: null,
        name: automation?.name ?? actorRow.name,
        ...(automation ? { automationId: automation.id } : {}),
      },
    };
  }
  // The house's smart home signer only ever arms, the safe direction.
  if (actorRow.kind === 'system' && smartHomePrincipal.is(actorRow)) {
    if (command === 'disarm') {
      throw taggedError('forbidden', 'not_allowed', 'Only a person in the app can disarm the alarm.');
    }
    return {
      command,
      alarmActor: { kind: 'automation', principalId: null, name: actorRow.name },
    };
  }

  if (actorRow.kind === 'agent') {
    // Dusty may arm when the asking person has `doors`, and may NEVER disarm.
    if (command === 'disarm') {
      throw taggedError('forbidden', 'not_allowed', 'Only a person in the app can disarm the alarm.');
    }
    const askerId = params.onBehalfOf?.askedById ?? params.onBehalfOf?.principalId ?? null;
    if (!askerId) {
      throw taggedError('forbidden', 'not_allowed', 'Only a person with Doors permission can arm the alarm.');
    }
    const askerViewer = await viewerForActor(db, params.burrowId, askerId);
    if (!askerViewer || (askerViewer.role !== 'owner' && !askerViewer.permissions.doors)) {
      throw taggedError('forbidden', 'not_allowed', 'You are not allowed to arm the alarm.');
    }
    const askerRow = await loadPrincipalRow(db, askerId);
    return {
      command,
      alarmActor: {
        kind: 'dusty',
        principalId: askerId,
        name: askerRow ? shortName(askerRow) : null,
      },
    };
  }

  if (actorRow.kind !== 'person' || actorRow.system !== null) {
    throw taggedError('forbidden', 'not_allowed', 'You are not allowed to operate the alarm.');
  }
  const viewer = await viewerForActor(db, params.burrowId, params.actorId);
  if (!viewer || (viewer.role !== 'owner' && !viewer.permissions.doors)) {
    throw taggedError('forbidden', 'not_allowed', 'You are not allowed to operate the alarm.');
  }

  return {
    command,
    alarmActor: {
      kind: 'person',
      principalId: actorRow.id,
      name: shortName(actorRow),
    },
  };
}

/**
 * Loads fresh DB rows and validates viewer visibility & permission, device/capability availability,
 * classification, op separation (`house.act` vs `house.door`), climate limits (unit-safe), and door action
 * support. Run both inside the commit transaction and again in the `complete` continuation before sending.
 *
 * Visibility is checked before availability/read-only/action checks so anything a member cannot see
 * always answers plain `not_found` on commit; during continuation, revoked permissions settle as `not_allowed`.
 */
export async function validateHouseActionTarget(
  db: Db | Tx,
  params: {
    burrowId: string;
    actorId: string;
    viewer?: HouseViewer;
    op: 'house.act' | 'house.door';
    deviceId: string;
    capabilityId: string;
    action: HouseActionCommand;
    phase?: 'commit' | 'continuation';
  },
) {
  const phase = params.phase ?? 'commit';
  let viewer = params.viewer ?? (await viewerForActor(db, params.burrowId, params.actorId));
  // Apple Home's signer acts only on the devices the owner showed there, and only while Apple Home is on.
  const appleHome = viewer ? null : await appleHomeAccessFor(db, params.burrowId, params.actorId);
  viewer ??= appleHome?.viewer ?? null;
  // A room screen's signer acts only on the doors the owner put on that screen, while the screen is not removed.
  const roomScreen = viewer ? null : await roomScreenDoorAccessFor(db, params.burrowId, params.actorId);
  viewer ??= roomScreen?.viewer ?? null;
  if (!viewer) {
    if (phase === 'continuation') {
      throw taggedError('forbidden', 'not_allowed', 'You are no longer allowed to run that control.');
    }
    const actor = await loadPrincipalRow(db, params.actorId);
    if (actor && actor.kind === 'person' && actor.memberAccess !== null) {
      throw notFound('House');
    }
    throw ownerOnlyError('House is for the owner of this Whombat only.');
  }

  const [house] = await db.select().from(houses).where(eq(houses.burrowId, params.burrowId));
  if (!house) throw notFound('House');

  const [dev] = await db
    .select()
    .from(houseDevices)
    .where(and(eq(houseDevices.id, params.deviceId), eq(houseDevices.houseId, house.id)));
  if (!dev || dev.hidden || dev.goneAt !== null) throw notFound('Device');

  const allCaps = await db
    .select()
    .from(houseCapabilities)
    .where(and(eq(houseCapabilities.houseId, house.id), eq(houseCapabilities.deviceId, dev.id)));
  const cap = allCaps.find((c) => c.id === params.capabilityId);
  if (!cap) throw notFound('Capability');

  const [src] = await db.select().from(houseSources).where(eq(houseSources.id, dev.sourceId));
  const roomName = dev.roomId
    ? ((await db.select({ name: houseRooms.name }).from(houseRooms).where(eq(houseRooms.id, dev.roomId)))[0]
        ?.name ?? null)
    : null;

  const classifiedCaps = allCaps.map((c) => ({
    cap: c,
    classification: classifyCapability({
      kind: c.kind,
      engine: dev.engine,
      placement: dev.placement,
      deviceClass: dev.deviceClass,
      ownerSetClass: dev.ownerSetClass,
      entityDeviceClass: c.meta.deviceClass,
      doorKind: c.meta.doorKind,
      haDomain: c.meta.haDomain,
      name: c.name,
      entityId: c.entityId,
      roomName,
      readOnly: c.readOnly || (src?.readOnly ?? false),
      needsCode: c.meta.needsCode,
      entityCategory: c.meta.entityCategory,
    }),
  }));
  const targetEntry = classifiedCaps.find((entry) => entry.cap.id === cap.id);
  if (!targetEntry) throw notFound('Capability');
  const classification = targetEntry.classification;

  // Check visibility BEFORE availability, read-only, or op separation so hidden/unpermitted devices answer not_found.
  if (viewer.role !== 'owner') {
    if (!src?.enabled) {
      if (phase === 'continuation') {
        throw taggedError('conflict', 'source_changed', 'This device’s source is not enabled.');
      }
      throw notFound('Device');
    }
    const devVis = evaluateDeviceVisibility(viewer, dev, classifiedCaps);
    const canSeeCap = devVis.visible && viewerCanSeeCapability(viewer, classification);
    if (!canSeeCap) {
      if (phase === 'continuation') {
        throw taggedError('forbidden', 'not_allowed', 'You are no longer allowed to run that control.');
      }
      throw notFound('Device');
    }
  }

  if (dev.ambiguous || dev.missingSince !== null) {
    throw taggedError('conflict', 'unavailable', `${dev.name} is currently unavailable.`);
  }
  if (cap.ambiguous || cap.missingSince !== null) {
    throw taggedError('conflict', 'unavailable', `${cap.name} is currently unavailable.`);
  }

  if (!src?.enabled) throw taggedError('conflict', 'source_changed', 'This device’s source is not enabled.');
  if (src.readOnly) throw taggedError('forbidden', 'read_only', 'This device is read only through House.');

  if (params.op === 'house.act' && classification.doorKind !== null) {
    throw taggedError('bad_request', 'not_allowed', 'Door, lock and gate controls must use house.door.');
  }
  if (params.op === 'house.door' && classification.doorKind === null) {
    throw taggedError('bad_request', 'not_allowed', 'This control is not a door, lock or gate.');
  }
  // The picks as they are now, not as they were when Apple Home asked: a door made read-only meanwhile stays shut.
  if (
    appleHome &&
    !appleHomeActionAllowed(
      appleHome.settings.picks,
      dev.id,
      classification.doorKind,
      params.action,
      cap.meta.needsCode === true,
    )
  ) {
    throw taggedError('forbidden', 'not_allowed', 'Apple Home may not do that.');
  }
  // The owner's picks as they are now: a door taken off the screen meanwhile stays as it is.
  if (
    roomScreen &&
    !roomScreenDoorActionAllowed(
      roomScreen.doorDeviceIds,
      dev.id,
      classification.doorKind,
      params.action,
      cap.meta.needsCode === true,
    )
  ) {
    throw taggedError('forbidden', 'not_allowed', 'This screen may not do that.');
  }

  const capabilityUnit = parseTempUnit(cap.meta.unit) ?? src.temperatureUnit;
  const climateStep = cap.meta.step ?? (capabilityUnit === 'F' ? 1 : 0.5);
  const tempUnits = { houseUnit: house.temperatureUnit, capabilityUnit, step: climateStep };
  const deviceLimits = normalizeLimits(dev.climateLimits, house.temperatureUnit);
  const houseLimits = normalizeLimits(house.climateLimits, house.temperatureUnit);
  const effectiveLimits =
    cap.kind === 'climate'
      ? effectiveClimateLimits(deviceLimits, houseLimits, cap.meta.min, cap.meta.max, tempUnits)
      : null;

  const capForCheck = {
    readOnly: classification.readOnly,
    actedWith: classification.actedWith,
    modeActedWith: classification.modeActedWith,
    meta: { ...cap.meta, doorKind: classification.doorKind },
  };
  if (params.action.kind === 'set_temperature') {
    if (!viewerCanActCapability(viewer, capForCheck, undefined, effectiveLimits, tempUnits)) {
      throw taggedError('forbidden', 'not_allowed', 'You are not allowed to run that control.');
    }
    const resolved = resolveClimateTarget({
      target: params.action.temperature,
      targetUnit: params.action.unit ?? house.temperatureUnit,
      sourceUnit: capabilityUnit,
      deviceMin: cap.meta.min ?? (capabilityUnit === 'F' ? 45 : 7),
      deviceMax: cap.meta.max ?? (capabilityUnit === 'F' ? 95 : 35),
      step: cap.meta.step ?? (capabilityUnit === 'F' ? 1 : 0.5),
      deviceLimits,
      houseLimits,
      isOwner: viewer.role === 'owner',
    });
    if (!resolved.ok) {
      throw taggedError(
        resolved.reason === 'member_limits' ? 'forbidden' : 'bad_request',
        'out_of_range',
        'That temperature is outside the allowed range.',
        { reason: resolved.reason },
      );
    }
  } else if (!viewerCanActCapability(viewer, capForCheck, params.action, effectiveLimits, tempUnits)) {
    throw taggedError('forbidden', 'not_allowed', 'You are not allowed to run that control.');
  }
  if (params.action.kind === 'door') {
    const allowed = doorActionsForCapability(capForCheck);
    const doorCommand = params.action.command;
    if (!allowed.some((a) => a.kind === doorCommand)) {
      throw taggedError('bad_request', 'unsupported', `${cap.name} does not support that door action.`);
    }
  }

  return {
    viewer,
    house,
    dev,
    cap,
    src,
    classification,
    deviceLimits,
    houseLimits,
    effectiveLimits,
    capabilityUnit,
    /** The actor is a room screen's signer: its actions settle as the smart home's, so removing it never strands one. */
    roomScreen: roomScreen !== null,
  };
}

/** Settles an action intent once its `complete` continuation finishes. */
export const houseSettleAction = defineCommand({
  name: 'house.settle_action',
  schema: z.object({
    actionId: z.string().min(1).max(64),
    outcome: HouseActionOutcomeSchema,
    haContextId: z.string().max(128).nullable(),
    errorCode: HouseActionErrorCodeSchema.nullable(),
    detail: z.string().max(300).nullable(),
    auditText: z.string().max(200).nullable(),
  }),
  async apply(tx, ctx, input) {
    const [row] = await tx
      .select()
      .from(houseActions)
      .where(and(eq(houseActions.id, input.actionId), eq(houseActions.burrowId, ctx.burrow.id)));
    if (!row) return { settled: false };
    if (row.state !== 'pending') return { settled: false };

    await tx
      .update(houseActions)
      .set({
        state: input.outcome,
        haContextId: input.haContextId,
        errorCode: input.errorCode,
        errorDetail: input.detail,
        settledAt: ctx.now,
      })
      .where(eq(houseActions.id, row.id));

    await ctx.emit({
      type: row.op === 'house.door' ? 'house.door_acted' : 'house.acted',
      kind: 'System',
      // Everyday taps carry no text so they stay out of chats and Done recently; doors carry plain text.
      text: row.op === 'house.door' ? input.auditText : null,
      where: row.op === 'house.door' ? 'House' : null,
      payload: {
        actionId: row.id,
        deviceId: row.deviceId,
        capabilityId: row.capabilityId,
        outcome: input.outcome,
        ...(input.errorCode ? { errorCode: input.errorCode } : {}),
        ...(input.haContextId ? { haContextId: input.haContextId } : {}),
      },
    });
    return { settled: true };
  },
});

export async function prepareAndRunHouseAction(
  tx: Tx,
  ctx: ApplyContext,
  op: 'house.act' | 'house.door',
  input: {
    deviceId: string;
    capabilityId: string;
    action: HouseActionCommand;
    expectedCallTarget?: string | null;
    notAfter?: string;
  },
): Promise<HouseActionResult> {
  // A write with a deadline (Apple Home's) that comes too late is never sent: a door must not move long after a tap.
  const notAfter = input.notAfter ? Date.parse(input.notAfter) : null;
  if (notAfter !== null && ctx.now.getTime() > notAfter) {
    throw taggedError('conflict', 'not_reached', 'That came too late to send.');
  }

  // Check whether this target is Whombat's built-in house alarm mode before querying external devices.
  const [alarmRow] = await tx
    .select()
    .from(houseAlarms)
    .where(
      and(
        eq(houseAlarms.burrowId, ctx.burrow.id),
        eq(houseAlarms.deviceId, input.deviceId),
        eq(houseAlarms.capabilityId, input.capabilityId),
      ),
    );
  if (alarmRow) {
    const { command } = await resolveAlarmActorAndCheck(tx, {
      burrowId: ctx.burrow.id,
      actorId: ctx.actor.id,
      onBehalfOf: ctx.onBehalfOf,
      op,
      action: input.action,
      alarm: alarmRow,
    });
    const svc = houseServiceFor(ctx.services);
    const liveState = svc.alarm.runtimeStateFor(ctx.burrow.id)?.state ?? alarmRow.state;
    if (command !== 'disarm' && (liveState === 'pending' || liveState === 'triggered')) {
      throw taggedError('conflict', 'not_allowed', 'Disarm the alarm before changing its mode.');
    }

    const scope = currentCommandScope();
    const requestId = scope?.requestId ?? null;
    const actionId = newId('houseAction');
    const doorAuditTitle = alarmActionAuditTitle(alarmRow.config.name, command);

    await tx.insert(houseActions).values({
      id: actionId,
      houseId: alarmRow.houseId,
      burrowId: ctx.burrow.id,
      requestId,
      op: 'house.door',
      actorId: ctx.actor.id,
      deviceId: alarmRow.deviceId,
      capabilityId: alarmRow.capabilityId,
      action: input.action,
      sourceId: alarmRow.sourceId,
      callTarget: null,
      state: 'pending',
      haContextId: null,
      errorCode: null,
      errorDetail: null,
      createdAt: ctx.now,
      settledAt: null,
    });

    scope?.deferResult?.();
    const result: HouseActionResult = {
      actionId,
      outcome: 'not_confirmed',
      errorCode: null,
      detail: null,
    };

    const services = ctx.services;
    const burrowId = ctx.burrow.id;
    const actorId = ctx.actor.id;
    const onBehalfOf = ctx.onBehalfOf;
    const actionPayload = input.action;

    ctx.complete(async () => {
      let outcome: HouseActionOutcome = 'not_confirmed';
      let errorCode: HouseActionErrorCode | null = null;
      try {
        const [freshAlarm] = await services.db
          .select()
          .from(houseAlarms)
          .where(
            and(
              eq(houseAlarms.burrowId, burrowId),
              eq(houseAlarms.deviceId, input.deviceId),
              eq(houseAlarms.capabilityId, input.capabilityId),
            ),
          );
        if (!freshAlarm) {
          outcome = 'failed';
          errorCode = 'no_entity';
        } else {
          const rechecked = await resolveAlarmActorAndCheck(services.db, {
            burrowId,
            actorId,
            onBehalfOf,
            op: 'house.door',
            action: actionPayload,
            alarm: freshAlarm,
          });
          const runtimeSvc = houseServiceFor(services);
          const applied = await runtimeSvc.alarm.applyDoorCommand(
            burrowId,
            rechecked.command,
            rechecked.alarmActor,
          );
          outcome = applied.outcome;
          errorCode = applied.errorCode;
          if (applied.bypassedSensors.length > 0) {
            result.bypassedSensors = applied.bypassedSensors;
          }
        }
      } catch (err) {
        outcome = 'failed';
        errorCode = houseActionErrorCodeOf(err);
      }

      result.outcome = outcome;
      result.errorCode = errorCode;

      try {
        const settled = await services.pipeline.commit(
          houseSettleAction,
          {
            actionId,
            outcome,
            haContextId: null,
            errorCode,
            detail: null,
            auditText: doorAuditTitle,
          },
          { burrowId, actorId, onBehalfOf },
        );
        return settled.status === 'ok' ? settled.eventIds : [];
      } catch (err) {
        services.log.warn(
          { actionId, err: err instanceof Error ? err.message : String(err) },
          'house alarm action settle failed',
        );
        return [];
      }
    });

    return result;
  }

  const checked = await validateHouseActionTarget(tx, {
    burrowId: ctx.burrow.id,
    actorId: ctx.actor.id,
    op,
    deviceId: input.deviceId,
    capabilityId: input.capabilityId,
    action: input.action,
  });
  const { viewer, house, dev, cap, src, classification, deviceLimits, houseLimits, capabilityUnit } = checked;
  const settleAsSmartHome = checked.roomScreen;

  const svc = houseServiceFor(ctx.services);
  const srcHealth = svc.sourceHealthFor(src.id, src.engine);
  if (srcHealth && !srcHealth.answering) {
    throw taggedError('conflict', 'not_answering', `${src.name} is not answering just now.`);
  }

  let boundCallTarget: string | null = null;
  let doorAuditTitle = `${cap.name}`;
  if (src.engine === 'homeassistant') {
    if (!src.connectionId || !cap.entityId) {
      throw taggedError('conflict', 'no_entity', 'This device has no Home Assistant entity.');
    }
    const [conn] = await tx
      .select()
      .from(catalogConnections)
      .where(eq(catalogConnections.id, src.connectionId));
    const writable = assertHaWritable(conn, input.expectedCallTarget ?? undefined);
    boundCallTarget = callTarget(writable);

    // Validate domain/service fit against live HA state and source unit before committing intent.
    const rawState = svc.ha.rawStateOf(src.id, cap.entityId);
    const preview = planHouseHaCall({
      entityId: cap.entityId,
      capabilityKind: cap.kind,
      doorKind: classification.doorKind,
      name: cap.name,
      state: rawState ? { s: rawState.s, a: rawState.a } : null,
      action: input.action,
      deviceClimateLimits: deviceLimits,
      houseClimateLimits: houseLimits,
      isOwner: viewer.role === 'owner',
      targetTemperatureUnit:
        input.action.kind === 'set_temperature'
          ? (input.action.unit ?? house.temperatureUnit)
          : house.temperatureUnit,
      temperatureUnit: capabilityUnit,
      entityCategory: cap.meta.entityCategory,
      haPlatform: cap.meta.haPlatform,
      mediaSources: cap.meta.mediaSources,
    });
    doorAuditTitle = preview.title;
  }

  const scope = currentCommandScope();
  const requestId = scope?.requestId ?? null;
  const actionId = newId('houseAction');

  await tx.insert(houseActions).values({
    id: actionId,
    houseId: house.id,
    burrowId: ctx.burrow.id,
    requestId,
    op,
    actorId: ctx.actor.id,
    deviceId: dev.id,
    capabilityId: cap.id,
    action: input.action,
    sourceId: src.id,
    callTarget: boundCallTarget,
    state: 'pending',
    haContextId: null,
    errorCode: null,
    errorDetail: null,
    createdAt: ctx.now,
    settledAt: null,
  });

  // Defer session receipt completion until the continuation finishes outside the burrow lock.
  scope?.deferResult?.();

  // Result object populated by `complete` before `Pipeline.commit` returns: holds outcome, action id, and codes only.
  const result: HouseActionResult = {
    actionId,
    outcome: 'not_confirmed',
    errorCode: null,
    detail: null,
  };

  const services = ctx.services;
  const burrowId = ctx.burrow.id;
  const actorId = ctx.actor.id;
  const onBehalfOf = ctx.onBehalfOf;
  const deviceId = dev.id;
  const capabilityId = cap.id;
  const sourceId = src.id;
  const engineKind = src.engine;
  const actionPayload = input.action;

  ctx.complete(async () => {
    let outcome: HouseActionOutcome = 'not_confirmed';
    let haContextId: string | null = null;
    let errorCode: HouseActionErrorCode | null = null;
    let detail: string | null = null;

    try {
      // Re-run the full fresh-row classification, permission, missing/ambiguous, and door-action check.
      const rechecked = await validateHouseActionTarget(services.db, {
        burrowId,
        actorId,
        op,
        deviceId,
        capabilityId,
        action: actionPayload,
        phase: 'continuation',
      });

      if (rechecked.src.id !== sourceId || rechecked.src.engine !== engineKind) {
        outcome = 'failed';
        errorCode = 'source_changed';
      } else if (notAfter !== null && services.clock().getTime() > notAfter) {
        outcome = 'failed';
        errorCode = 'not_reached';
      } else {
        const runtimeSvc = houseServiceFor(services);
        const freshHealth = runtimeSvc.sourceHealthFor(rechecked.src.id, rechecked.src.engine);
        const engine = runtimeSvc.engineFor(rechecked.src.engine);
        if (!engine) {
          outcome = 'failed';
          errorCode = 'no_engine';
        } else if (freshHealth && !freshHealth.answering) {
          outcome = 'failed';
          errorCode = 'not_answering';
        } else {
          const sent = await externalEffect(`${op}.engine`, () =>
            engine.act({
              sourceId: rechecked.src.id,
              connectionId: rechecked.src.connectionId,
              expectedCallTarget: boundCallTarget,
              entityId: rechecked.cap.entityId,
              externalId: rechecked.cap.externalId,
              capabilityKind: rechecked.cap.kind,
              capabilityMeta: rechecked.cap.meta,
              doorKind: rechecked.classification.doorKind,
              name: rechecked.cap.name,
              action: actionPayload,
              deviceClimateLimits: rechecked.deviceLimits,
              houseClimateLimits: rechecked.houseLimits,
              isOwner: rechecked.viewer.role === 'owner',
              houseTempUnit: rechecked.house.temperatureUnit,
              sourceTempUnit: rechecked.capabilityUnit,
            }),
          );
          outcome = sent.outcome;
          haContextId = sent.haContextId;
          errorCode = sent.errorCode;
          detail = sent.detail;
        }
      }
    } catch (err) {
      outcome = 'failed';
      errorCode = houseActionErrorCodeOf(err);
      detail = null;
    }

    result.outcome = outcome;
    result.errorCode = errorCode;
    result.detail = detail;

    try {
      // A room screen's action settles as the smart home's signer: one removed meanwhile can't sign any more.
      const settled = await services.pipeline.commit(
        houseSettleAction,
        {
          actionId,
          outcome,
          haContextId,
          errorCode,
          detail,
          auditText: op === 'house.door' ? doorAuditTitle : null,
        },
        settleAsSmartHome
          ? { burrowId, actorId: await smartHomePrincipal.ensure(services, burrowId) }
          : { burrowId, actorId, onBehalfOf },
      );
      return settled.status === 'ok' ? settled.eventIds : [];
    } catch (err) {
      services.log.warn(
        { actionId, err: err instanceof Error ? err.message : String(err) },
        'house action settle failed',
      );
      return [];
    }
  });

  return result;
}

export const houseAct = defineCommand({
  name: 'house.act',
  schema: z.object({
    deviceId: HouseDeviceId,
    capabilityId: HouseCapabilityId,
    action: HouseEverydayAction,
    expectedCallTarget: z.string().min(1).max(200).nullable().optional(),
    /** Past this moment the action is not sent (writes from Apple Home carry one). */
    notAfter: Timestamp.optional(),
  }),
  async apply(tx, ctx, input): Promise<HouseActionResult> {
    return prepareAndRunHouseAction(tx, ctx, 'house.act', input);
  },
});

export const houseDoor = defineCommand({
  name: 'house.door',
  schema: z.object({
    deviceId: HouseDeviceId,
    capabilityId: HouseCapabilityId,
    action: HouseDoorCommand,
    expectedCallTarget: z.string().min(1).max(200).nullable().optional(),
    /** Past this moment the action is not sent (writes from Apple Home carry one). */
    notAfter: Timestamp.optional(),
  }),
  async apply(tx, ctx, input): Promise<HouseActionResult> {
    return prepareAndRunHouseAction(tx, ctx, 'house.door', input);
  },
});

/** Start-up sweep: turns open `pending` actions created before startup into `not_confirmed` without resending. */
export const houseRecoverActions = defineCommand({
  name: 'house.recover_actions',
  schema: z.object({
    before: Timestamp.optional(),
  }),
  async apply(tx, ctx, input) {
    await requireSmartHomeSigner(tx, ctx.actor.id);
    const cutoff = input.before ? new Date(input.before) : ctx.now;
    const open = await tx
      .select({ id: houseActions.id })
      .from(houseActions)
      .where(
        and(
          eq(houseActions.burrowId, ctx.burrow.id),
          eq(houseActions.state, 'pending'),
          lt(houseActions.createdAt, cutoff),
        ),
      );
    if (open.length === 0) return { recovered: 0 };

    await tx
      .update(houseActions)
      .set({
        state: 'not_confirmed',
        errorCode: 'restarted',
        errorDetail: null,
        settledAt: ctx.now,
      })
      .where(
        inArray(
          houseActions.id,
          open.map((r) => r.id),
        ),
      );

    return { recovered: open.length };
  },
});

/** Deletes house action records and resolved house alert episodes older than 30 days. */
export const housePruneActions = defineCommand({
  name: 'house.prune_actions',
  schema: z.object({}),
  async apply(tx, ctx) {
    await requireSmartHomeSigner(tx, ctx.actor.id);
    const cutoff = new Date(ctx.now.getTime() - HOUSE_ACTION_RETENTION_MS);
    const deleted = await tx
      .delete(houseActions)
      .where(and(eq(houseActions.burrowId, ctx.burrow.id), lt(houseActions.createdAt, cutoff)))
      .returning({ id: houseActions.id });
    const deletedAlerts = await tx
      .delete(houseAlertEvents)
      .where(
        and(
          eq(houseAlertEvents.burrowId, ctx.burrow.id),
          isNotNull(houseAlertEvents.resolvedAt),
          lt(houseAlertEvents.resolvedAt, cutoff),
        ),
      )
      .returning({ id: houseAlertEvents.id });
    return { deleted: deleted.length, deletedAlerts: deletedAlerts.length };
  },
});

export const HOUSE_ACTION_COMMANDS = [
  houseAct,
  houseDoor,
  houseSettleAction,
  houseRecoverActions,
  housePruneActions,
];
