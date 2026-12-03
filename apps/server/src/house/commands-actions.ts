/**
 * Commit-then-act action commands and action housekeeping for Whombat House:
 * - `house.act` and `house.door`: commit intent with `deferResult()` keyed by the session request's own id;
 *   the `complete` continuation re-checks permission and source binding outside the burrow lock, calls the
 *   engine catching every error, and settles via `house.settle_action`. Receipts hold only
 *   `{ actionId, outcome, error? }`.
 * - `house.recover_actions`: startup sweep turning open `pending` actions into `not_confirmed` without resending.
 * - `house.prune_actions`: drops action records older than 30 days.
 */
import {
  classifyCapability,
  doorActionsForCapability,
  effectiveClimateLimits,
  type HouseActionCommand,
  type HouseActionOutcome,
  HouseActionOutcome as HouseActionOutcomeSchema,
  type HouseActionResult,
  HouseCapabilityId,
  HouseDeviceId,
  HouseDoorCommand,
  HouseEverydayAction,
  type HouseViewer,
  newId,
  viewerCanActCapability,
} from '@whombat/core';
import { and, eq, inArray, lt } from 'drizzle-orm';
import { z } from 'zod';
import { smartHomePrincipal } from '../automations/home-triggers';
import { currentCommandScope, externalEffect } from '../commit/scope';
import { type ApplyContext, defineCommand } from '../commit/types';
import { callTarget } from '../connections/call-target';
import type { Db, Tx } from '../db/client';
import {
  catalogConnections,
  houseActions,
  houseCapabilities,
  houseDevices,
  houseRooms,
  houseSources,
  houses,
} from '../db/schema/index';
import { ownerOnlyError } from '../domain/people-on-whombat';
import { thePerson } from '../domain/the-person';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { loadPrincipalRow } from '../read/principals';
import { assertHaWritable, planHouseHaCall } from '../things/kinds/home/ha-plan';
import { houseServiceFor } from './service';

/** Action records are kept for 30 days. */
export const HOUSE_ACTION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

async function requireSmartHomeSigner(tx: Tx, actorId: string): Promise<void> {
  const row = await loadPrincipalRow(tx, actorId);
  if (!smartHomePrincipal.is(row)) {
    throw forbidden('Only Whombat’s smart home signer updates House from a source.');
  }
}

export async function viewerForActor(
  db: Db | Tx,
  burrowId: string,
  actorId: string,
): Promise<HouseViewer | null> {
  const owner = await thePerson(db, burrowId);
  if (owner && owner.id === actorId) return { role: 'owner' };
  return null;
}

/** Settles an action intent once its `complete` continuation finishes. */
export const houseSettleAction = defineCommand({
  name: 'house.settle_action',
  schema: z.object({
    actionId: z.string().min(1).max(64),
    outcome: HouseActionOutcomeSchema,
    haContextId: z.string().max(128).nullable(),
    error: z.string().max(300).nullable(),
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
        error: input.error,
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
        ...(input.haContextId ? { haContextId: input.haContextId } : {}),
      },
    });
    return { settled: true };
  },
});

async function prepareAndRunHouseAction(
  tx: Tx,
  ctx: ApplyContext,
  op: 'house.act' | 'house.door',
  input: { deviceId: string; capabilityId: string; action: HouseActionCommand },
): Promise<HouseActionResult> {
  const viewer = await viewerForActor(tx, ctx.burrow.id, ctx.actor.id);
  if (!viewer) throw ownerOnlyError('House is for the owner of this Whombat only.');

  const [house] = await tx.select().from(houses).where(eq(houses.burrowId, ctx.burrow.id));
  if (!house) throw notFound('House');

  const [dev] = await tx
    .select()
    .from(houseDevices)
    .where(and(eq(houseDevices.id, input.deviceId), eq(houseDevices.houseId, house.id)));
  if (!dev || dev.hidden || dev.goneAt !== null) throw notFound('Device');
  if (dev.ambiguous || dev.missingSince !== null) throw conflict(`${dev.name} is currently unavailable.`);

  const [cap] = await tx
    .select()
    .from(houseCapabilities)
    .where(and(eq(houseCapabilities.id, input.capabilityId), eq(houseCapabilities.deviceId, dev.id)));
  if (!cap || cap.ambiguous || cap.missingSince !== null) throw notFound('Capability');

  const [src] = await tx.select().from(houseSources).where(eq(houseSources.id, dev.sourceId));
  if (!src?.enabled) throw conflict('This device’s source is not enabled.');
  if (src.readOnly) throw forbidden('This device is read only through House.');

  const roomName = dev.roomId
    ? ((await tx.select({ name: houseRooms.name }).from(houseRooms).where(eq(houseRooms.id, dev.roomId)))[0]
        ?.name ?? null)
    : null;

  const classification = classifyCapability({
    kind: cap.kind,
    engine: dev.engine,
    placement: dev.placement,
    deviceClass: dev.deviceClass,
    ownerSetClass: dev.ownerSetClass,
    entityDeviceClass: cap.meta.deviceClass,
    haDomain: cap.meta.haDomain,
    name: cap.name,
    entityId: cap.entityId,
    roomName,
    readOnly: cap.readOnly || src.readOnly,
    needsCode: cap.meta.needsCode,
  });

  if (op === 'house.act' && classification.doorKind !== null) {
    throw badRequest('Door, lock and gate controls must use house.door.');
  }
  if (op === 'house.door' && classification.doorKind === null) {
    throw badRequest('This control is not a door, lock or gate.');
  }

  const effectiveLimits =
    cap.kind === 'climate'
      ? effectiveClimateLimits(
          dev.climateLimits ?? null,
          house.climateLimits ?? null,
          cap.meta.min,
          cap.meta.max,
        )
      : null;

  const capForCheck = {
    readOnly: classification.readOnly,
    actedWith: classification.actedWith,
    modeActedWith: classification.modeActedWith,
    meta: { ...cap.meta, doorKind: classification.doorKind },
  };
  if (!viewerCanActCapability(viewer, capForCheck, input.action, effectiveLimits)) {
    throw forbidden('You are not allowed to run that control.');
  }
  if (input.action.kind === 'door') {
    const allowed = doorActionsForCapability(capForCheck);
    const doorCommand = input.action.command;
    if (!allowed.some((a) => a.kind === doorCommand)) {
      throw badRequest(`${cap.name} does not support that door action.`);
    }
  }

  const svc = houseServiceFor(ctx.services);
  const srcHealth = svc.sourceHealthFor(src.id, src.engine);
  if (srcHealth && !srcHealth.answering) {
    throw conflict(`${src.name} is not answering just now.`);
  }

  let boundCallTarget: string | null = null;
  let doorAuditTitle = `${cap.name}`;
  if (src.engine === 'homeassistant') {
    if (!src.connectionId || !cap.entityId) {
      throw conflict('This device has no Home Assistant entity.');
    }
    const [conn] = await tx
      .select()
      .from(catalogConnections)
      .where(eq(catalogConnections.id, src.connectionId));
    const writable = assertHaWritable(conn);
    boundCallTarget = callTarget(writable);
    // Validate domain/service fit before committing intent.
    const preview = planHouseHaCall({
      entityId: cap.entityId,
      capabilityKind: cap.kind,
      doorKind: classification.doorKind,
      name: cap.name,
      state: null,
      action: input.action,
      climateLimits: effectiveLimits,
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
    error: null,
    createdAt: ctx.now,
    settledAt: null,
  });

  // Defer session receipt completion until the continuation finishes outside the burrow lock.
  scope?.deferResult?.();

  // Result object populated by `complete` before `Pipeline.commit` returns: holds outcome and action id only.
  const result: HouseActionResult = {
    actionId,
    outcome: 'not_confirmed',
    error: null,
  };

  const services = ctx.services;
  const burrowId = ctx.burrow.id;
  const actorId = ctx.actor.id;
  const onBehalfOf = ctx.onBehalfOf;
  const houseId = house.id;
  const deviceId = dev.id;
  const capabilityId = cap.id;
  const sourceId = src.id;
  const engineKind = src.engine;
  const connectionId = src.connectionId;
  const capExternalId = cap.externalId;
  const capEntityId = cap.entityId;
  const capKind = cap.kind;
  const capName = cap.name;
  const doorKind = classification.doorKind;
  const actionPayload = input.action;

  ctx.complete(async () => {
    let outcome: HouseActionOutcome = 'not_confirmed';
    let haContextId: string | null = null;
    let error: string | null = null;

    try {
      // Re-check permission, device/capability, and source binding outside the burrow lock.
      const recheckViewer = await viewerForActor(services.db, burrowId, actorId);
      const [freshDev] = await services.db
        .select()
        .from(houseDevices)
        .where(and(eq(houseDevices.id, deviceId), eq(houseDevices.houseId, houseId)));
      const [freshCap] = await services.db
        .select()
        .from(houseCapabilities)
        .where(and(eq(houseCapabilities.id, capabilityId), eq(houseCapabilities.deviceId, deviceId)));
      const [freshSrc] = await services.db.select().from(houseSources).where(eq(houseSources.id, sourceId));

      if (
        !recheckViewer ||
        !freshDev ||
        freshDev.hidden ||
        freshDev.goneAt !== null ||
        freshDev.ambiguous ||
        !freshCap ||
        !freshSrc?.enabled ||
        freshSrc.readOnly
      ) {
        outcome = 'failed';
        error = 'Device or permission changed before the action could be sent.';
      } else {
        const engine = houseServiceFor(services).engineFor(engineKind);
        if (!engine) {
          outcome = 'failed';
          error = 'No engine is available for this device.';
        } else {
          const sent = await externalEffect(`${op}.engine`, () =>
            engine.act({
              sourceId,
              connectionId,
              expectedCallTarget: boundCallTarget,
              entityId: freshCap.entityId ?? capEntityId,
              externalId: capExternalId,
              capabilityKind: capKind,
              doorKind,
              name: capName,
              action: actionPayload,
              climateLimits: effectiveLimits,
            }),
          );
          outcome = sent.outcome;
          haContextId = sent.haContextId;
          error = sent.error;
        }
      }
    } catch (err) {
      outcome = 'failed';
      error = (err instanceof Error ? err.message : 'Action failed.').slice(0, 300);
    }

    result.outcome = outcome;
    result.error = error;

    try {
      const settled = await services.pipeline.commit(
        houseSettleAction,
        {
          actionId,
          outcome,
          haContextId,
          error,
          auditText: op === 'house.door' ? doorAuditTitle : null,
        },
        { burrowId, actorId, onBehalfOf },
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
  }),
  async apply(tx, ctx, input): Promise<HouseActionResult> {
    return prepareAndRunHouseAction(tx, ctx, 'house.door', input);
  },
});

/** Start-up sweep: turns every open `pending` action in this burrow into `not_confirmed` without resending. */
export const houseRecoverActions = defineCommand({
  name: 'house.recover_actions',
  schema: z.object({}),
  async apply(tx, ctx) {
    await requireSmartHomeSigner(tx, ctx.actor.id);
    const open = await tx
      .select({ id: houseActions.id })
      .from(houseActions)
      .where(and(eq(houseActions.burrowId, ctx.burrow.id), eq(houseActions.state, 'pending')));
    if (open.length === 0) return { recovered: 0 };

    await tx
      .update(houseActions)
      .set({
        state: 'not_confirmed',
        error: 'Whombat restarted before this action was confirmed.',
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

/** Deletes house action records older than 30 days. */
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
    return { deleted: deleted.length };
  },
});

export const HOUSE_ACTION_COMMANDS = [
  houseAct,
  houseDoor,
  houseSettleAction,
  houseRecoverActions,
  housePruneActions,
];
