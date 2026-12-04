/**
 * Commit-pipeline commands for Whombat House alarm mode:
 * - `house.alarm.set`: owner configures alarm sensors, delays, sirens, recipients, and 24-hour safety toggles.
 * - `house.alarm.persist_state`: smart-home signer persists state machine transitions and writes signed audit events.
 * - `house.alarm.persist_deadlines`: smart-home signer persists active crash-surviving siren deadlines.
 */
import {
  HouseAlarmConfig,
  HouseAlarmRuntimeState,
  type HouseAlarmTransitionReason,
  type HouseAutomationDeadline,
  isAlarmSirenCapability,
  newId,
  normalizeHousePermissions,
} from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { smartHomePrincipal } from '../automations/home-triggers';
import { type ApplyContext, defineCommand } from '../commit/types';
import type { Tx } from '../db/client';
import {
  houseAlarms,
  houseCapabilities,
  houseDevices,
  housePermissions,
  houses,
  principals,
} from '../db/schema/index';
import { ownerOnlyError } from '../domain/people-on-whombat';
import { thePerson } from '../domain/the-person';
import { ApiError, notFound } from '../lib/errors';
import { loadPrincipalRow } from '../read/principals';
import { houseAutomationsAfterCommit } from './automations-notify';
import { houseServiceFor } from './service';

async function requireOwnerActor(tx: Tx, ctx: ApplyContext): Promise<string> {
  const owner = await thePerson(tx, ctx.burrow.id);
  if (!owner || ctx.actor.kind !== 'person' || ctx.actor.id !== owner.id) {
    throw ownerOnlyError('Alarm settings are for the owner of this Whombat only.');
  }
  return owner.id;
}

async function requireSmartHomeSigner(tx: Tx, actorId: string): Promise<void> {
  const row = await loadPrincipalRow(tx, actorId);
  if (!smartHomePrincipal.is(row)) {
    throw new ApiError('forbidden', 'Only Whombat’s smart home signer persists house alarm state.', {
      details: { code: 'not_allowed' },
    });
  }
}

const TRANSITION_REASON = z.enum([
  'armed',
  'arming_started',
  'arming_completed',
  'disarmed',
  'sensor_pending',
  'sensor_triggered',
  'safety_triggered',
  'entry_delay_expired',
  'trigger_expired',
  'bypass_cleared',
  'active_sensors_changed',
  'disabled',
]);

function modeWords(mode: string | null | undefined): string {
  switch (mode) {
    case 'armed_home':
      return 'armed home';
    case 'armed_away':
      return 'armed away';
    case 'armed_night':
      return 'armed night';
    default:
      return 'armed';
  }
}

function alarmAuditText(
  alarmName: string,
  reason: HouseAlarmTransitionReason,
  runtime: z.output<typeof HouseAlarmRuntimeState>,
): string | null {
  switch (reason) {
    case 'arming_started':
      return `${alarmName} arming (${modeWords(runtime.targetMode)})`;
    case 'armed':
    case 'arming_completed':
      return `${alarmName} ${modeWords(runtime.state)}`;
    case 'disarmed': {
      // An automation that turns the alarm off is named, so the owner can find which one did it.
      const by = runtime.changedBy;
      return by?.kind === 'automation' && by.name
        ? `${alarmName} disarmed by the automation “${by.name}”`
        : `${alarmName} disarmed`;
    }
    case 'sensor_pending': {
      const s = runtime.trigger?.sensorName ?? 'A sensor';
      const r = runtime.trigger?.roomName ? ` in ${runtime.trigger.roomName}` : '';
      return `${alarmName} entry delay started by ${s}${r}`;
    }
    case 'sensor_triggered':
    case 'entry_delay_expired': {
      const s = runtime.trigger?.sensorName ?? 'A sensor';
      const r = runtime.trigger?.roomName ? ` in ${runtime.trigger.roomName}` : '';
      return `${alarmName} triggered by ${s}${r}`;
    }
    case 'safety_triggered': {
      const s = runtime.trigger?.sensorName ?? 'A safety sensor';
      const r = runtime.trigger?.roomName ? ` in ${runtime.trigger.roomName}` : '';
      return `${alarmName} triggered by ${s}${r}`;
    }
    case 'trigger_expired':
      return `${alarmName} trigger ended (${runtime.state === 'disarmed' ? 'disarmed' : modeWords(runtime.state)})`;
    case 'disabled':
      return `${alarmName} disabled`;
    case 'bypass_cleared':
    case 'active_sensors_changed':
      return null;
  }
}

/** Owner updates Whombat's house alarm mode configuration. */
export const houseAlarmSet = defineCommand({
  name: 'house.alarm.set',
  schema: z.object({
    revision: z.number().int().min(0).optional(),
    config: HouseAlarmConfig,
  }),
  async apply(tx, ctx, input) {
    await requireOwnerActor(tx, ctx);
    const [house] = await tx.select().from(houses).where(eq(houses.burrowId, ctx.burrow.id));
    if (!house) throw notFound('House');

    const [existing] = await tx.select().from(houseAlarms).where(eq(houseAlarms.houseId, house.id));
    const currentRevision = existing?.revision ?? 0;
    if (input.revision !== undefined && input.revision !== currentRevision) {
      throw new ApiError('conflict', 'Alarm settings changed meanwhile; reload and try again.', {
        details: { code: 'stale' },
      });
    }

    // Sensors and sirens whose device was removed since are dropped quietly: the settings screen still holds them, and
    // refusing them would block every later save. One that exists but isn't a sensor (or a siren) is still refused.
    // The Home Assistant panels it stands in for are set on the brought-over list, never here; an app that knows no
    // trial run sends none and keeps the stored one.
    let config: HouseAlarmConfig = {
      ...input.config,
      haPanels: existing?.config.haPanels ?? [],
      trial: input.config.trial ?? existing?.config.trial ?? false,
    };

    // Validate configured sensors, extra 24-hour safety sensors and left-out ones are binary capabilities.
    const sensorCapIds = [
      ...new Set([
        ...config.sensors.map((s) => s.capabilityId),
        ...config.safetySensors.extraSensorIds,
        ...config.safetySensors.excludedSensorIds,
      ]),
    ];
    if (sensorCapIds.length > 0) {
      const capRows = await tx
        .select({
          id: houseCapabilities.id,
          deviceId: houseCapabilities.deviceId,
          kind: houseCapabilities.kind,
        })
        .from(houseCapabilities)
        .innerJoin(houseDevices, eq(houseDevices.id, houseCapabilities.deviceId))
        .where(and(eq(houseCapabilities.houseId, house.id), inArray(houseCapabilities.id, sensorCapIds)));
      const capById = new Map(capRows.map((c) => [c.id, c]));
      for (const sensor of config.sensors) {
        const found = capById.get(sensor.capabilityId);
        if (!found) continue;
        if (found.deviceId !== sensor.deviceId || found.kind !== 'binary') {
          throw new ApiError('bad_request', 'Choose binary sensors that belong to this house.', {
            details: { code: 'invalid_sensor' },
          });
        }
      }
      for (const extraId of [
        ...config.safetySensors.extraSensorIds,
        ...config.safetySensors.excludedSensorIds,
      ]) {
        const found = capById.get(extraId);
        if (found && found.kind !== 'binary') {
          throw new ApiError('bad_request', 'Choose binary safety sensors that belong to this house.', {
            details: { code: 'invalid_sensor' },
          });
        }
      }
      const stillThere = (id: string) => capById.has(id);
      config = {
        ...config,
        sensors: config.sensors.filter((s) => stillThere(s.capabilityId)),
        safetySensors: {
          ...config.safetySensors,
          extraSensorIds: config.safetySensors.extraSensorIds.filter(stillThere),
          excludedSensorIds: config.safetySensors.excludedSensorIds.filter(stillThere),
        },
      };
    }

    // Validate configured sirens exist in this house and are siren capabilities.
    const sirenCapIds = [...new Set(config.sirens.map((s) => s.capabilityId))];
    if (sirenCapIds.length > 0) {
      const capRows = await tx
        .select({
          id: houseCapabilities.id,
          deviceId: houseCapabilities.deviceId,
          entityId: houseCapabilities.entityId,
          meta: houseCapabilities.meta,
          readOnly: houseCapabilities.readOnly,
        })
        .from(houseCapabilities)
        .where(and(eq(houseCapabilities.houseId, house.id), inArray(houseCapabilities.id, sirenCapIds)));
      const capById = new Map(capRows.map((c) => [c.id, c]));
      for (const siren of config.sirens) {
        const found = capById.get(siren.capabilityId);
        if (!found) continue;
        if (
          found.deviceId !== siren.deviceId ||
          found.readOnly ||
          !isAlarmSirenCapability({ entityId: found.entityId, meta: found.meta })
        ) {
          throw new ApiError('bad_request', 'Choose writable siren devices that belong to this house.', {
            details: { code: 'invalid_siren' },
          });
        }
      }
      config = { ...config, sirens: config.sirens.filter((s) => capById.has(s.capabilityId)) };
    }

    // Validate configured notification recipients are people in this house who hold `alerts` permission.
    if (config.notifyPrincipalIds && config.notifyPrincipalIds.length > 0) {
      const ids = [...new Set(config.notifyPrincipalIds)];
      const owner = await thePerson(tx, ctx.burrow.id);
      const found = await tx
        .select({
          id: principals.id,
          memberAccess: principals.memberAccess,
          system: principals.system,
        })
        .from(principals)
        .where(
          and(
            eq(principals.burrowId, ctx.burrow.id),
            eq(principals.kind, 'person'),
            inArray(principals.id, ids),
          ),
        );
      if (found.length !== ids.length) {
        throw new ApiError('bad_request', 'Choose people from this household with Alerts permission.', {
          details: { code: 'invalid_recipient' },
        });
      }
      const permRows = await tx
        .select({
          principalId: housePermissions.principalId,
          permissions: housePermissions.permissions,
        })
        .from(housePermissions)
        .where(and(eq(housePermissions.houseId, house.id), inArray(housePermissions.principalId, ids)));
      const permById = new Map(
        permRows.map((r) => [r.principalId, normalizeHousePermissions(r.permissions)]),
      );
      for (const p of found) {
        if (p.system !== null) {
          throw new ApiError('bad_request', 'Choose people from this household with Alerts permission.', {
            details: { code: 'invalid_recipient' },
          });
        }
        const isOwner = owner?.id === p.id && p.memberAccess === null;
        if (!isOwner) {
          const perms = permById.get(p.id);
          if (p.memberAccess === null || !perms?.see || !perms.alerts) {
            throw new ApiError('bad_request', 'Choose people from this household with Alerts permission.', {
              details: { code: 'invalid_recipient' },
            });
          }
        }
      }
    }

    // Turning the alarm off while it is armed, arming, or sounding would disarm it without the ask-first door
    // path: the person disarms first.
    if (existing && !config.enabled) {
      const liveState = houseServiceFor(ctx.services).alarm.runtimeStateFor(ctx.burrow.id)?.state;
      if ((liveState ?? existing.state) !== 'disarmed') {
        throw new ApiError('conflict', 'Disarm the alarm before turning it off.', {
          details: { code: 'alarm_not_disarmed' },
        });
      }
    }

    const enabledChanged = (existing?.config.enabled ?? false) !== config.enabled;
    const nameChanged = (existing?.config.name ?? 'Alarm') !== config.name;

    let deviceId: string;
    let capabilityId: string;
    let nextRevision: number;
    if (!existing) {
      deviceId = newId('houseDevice');
      capabilityId = newId('houseCapability');
      const sourceId = newId('houseSource');
      nextRevision = 1;
      await tx.insert(houseAlarms).values({
        houseId: house.id,
        burrowId: ctx.burrow.id,
        deviceId,
        capabilityId,
        sourceId,
        revision: nextRevision,
        config,
        state: 'disarmed',
        targetMode: null,
        previousArmedMode: null,
        stateChangedAt: ctx.now,
        deadlineAt: null,
        bypassedSensors: [],
        triggerInfo: null,
        changedBy: null,
        sirenDeadlines: [],
        createdAt: ctx.now,
        updatedAt: ctx.now,
      });
    } else {
      deviceId = existing.deviceId;
      capabilityId = existing.capabilityId;
      nextRevision = existing.revision + 1;
      await tx
        .update(houseAlarms)
        .set({
          revision: nextRevision,
          config,
          updatedAt: ctx.now,
        })
        .where(eq(houseAlarms.houseId, house.id));
    }

    let nextHouseRevision = house.revision;
    if (enabledChanged || nameChanged) {
      nextHouseRevision = house.revision + 1;
      await tx
        .update(houses)
        .set({ revision: nextHouseRevision, updatedAt: ctx.now })
        .where(eq(houses.id, house.id));
    }

    const trialChanged = (existing?.config.trial ?? false) !== (config.trial ?? false);
    const auditText = enabledChanged
      ? config.enabled
        ? `Enabled alarm mode “${config.name}”${config.trial ? ' as a trial run, without sirens' : ''}`
        : `Disabled alarm mode “${config.name}”`
      : trialChanged
        ? config.trial
          ? `Started a trial run of “${config.name}”: it tells but sounds no sirens`
          : `Ended the trial run of “${config.name}”: it sounds its sirens again`
        : `Updated alarm settings for “${config.name}”`;

    await ctx.emit({
      type: 'house.alarm_configured',
      kind: 'System',
      text: auditText,
      where: 'House',
      payload: {
        houseId: house.id,
        deviceId,
        capabilityId,
        enabled: config.enabled,
        sensorCount: config.sensors.length,
        sirenCount: config.sirens.length,
        trial: config.trial ?? false,
      },
    });

    const services = ctx.services;
    const burrowId = ctx.burrow.id;
    const houseId = house.id;
    const structuralChange = enabledChanged || nameChanged;
    ctx.after(async () => {
      const svc = houseServiceFor(services);
      await svc.refreshBurrow(burrowId);
      if (structuralChange) svc.emitReset(burrowId, nextHouseRevision, houseId);
      else svc.scheduleUpdate(burrowId, { immediate: true });
    });
    // Automations see the alarm only while it is on, by its name, and a trial run keeps their sirens quiet: they look
    // again.
    if (structuralChange || trialChanged) houseAutomationsAfterCommit(ctx, null);

    return { houseId: house.id, deviceId, capabilityId, revision: nextRevision };
  },
});

/** Internal commit command persisting state machine transitions and writing signed audit events. */
export const houseAlarmPersistState = defineCommand({
  name: 'house.alarm.persist_state',
  schema: z.object({
    houseId: z.string().min(1).max(64),
    from: z.string().min(1).max(40),
    reason: TRANSITION_REASON,
    runtime: HouseAlarmRuntimeState,
  }),
  async apply(tx, ctx, input) {
    await requireSmartHomeSigner(tx, ctx.actor.id);
    const [existing] = await tx
      .select()
      .from(houseAlarms)
      .where(and(eq(houseAlarms.houseId, input.houseId), eq(houseAlarms.burrowId, ctx.burrow.id)));
    if (!existing) return { persisted: false };

    await tx
      .update(houseAlarms)
      .set({
        state: input.runtime.state,
        targetMode: input.runtime.targetMode,
        previousArmedMode: input.runtime.previousArmedMode,
        stateChangedAt: new Date(input.runtime.stateChangedAt),
        deadlineAt: input.runtime.deadlineAt ? new Date(input.runtime.deadlineAt) : null,
        bypassedSensors: input.runtime.bypassedSensors,
        activeSensorIds: input.runtime.activeSensorIds,
        triggerInfo: input.runtime.trigger,
        changedBy: input.runtime.changedBy,
        updatedAt: ctx.now,
      })
      .where(eq(houseAlarms.houseId, existing.houseId));

    // Which sensors are active is bookkeeping for the next restart, not something that happened to the alarm.
    if (input.reason === 'active_sensors_changed') return { persisted: true };

    const auditText = alarmAuditText(existing.config.name, input.reason, input.runtime);
    await ctx.emit({
      type: 'house.alarm_changed',
      kind: 'System',
      text: auditText,
      where: auditText ? 'House' : null,
      payload: {
        houseId: existing.houseId,
        deviceId: existing.deviceId,
        capabilityId: existing.capabilityId,
        from: input.from,
        to: input.runtime.state,
        reason: input.reason,
        ...(input.runtime.trigger
          ? {
              sensorName: input.runtime.trigger.sensorName,
              roomName: input.runtime.trigger.roomName,
              safetyKind: input.runtime.trigger.safetyKind,
            }
          : {}),
        ...(input.runtime.bypassedSensors.length > 0
          ? { bypassedCount: input.runtime.bypassedSensors.length }
          : {}),
        ...(input.runtime.changedBy?.kind === 'automation'
          ? {
              changedBy: {
                kind: 'automation',
                name: input.runtime.changedBy.name,
                automationId: input.runtime.changedBy.automationId ?? null,
              },
            }
          : {}),
      },
    });

    return { persisted: true };
  },
});

/** Internal commit command persisting crash-surviving siren deadlines for the house alarm. */
export const houseAlarmPersistDeadlines = defineCommand({
  name: 'house.alarm.persist_deadlines',
  schema: z.object({
    houseId: z.string().min(1).max(64),
    deadlines: z.array(z.unknown()).max(64),
  }),
  async apply(tx, ctx, input) {
    await requireSmartHomeSigner(tx, ctx.actor.id);
    const [existing] = await tx
      .select({ houseId: houseAlarms.houseId })
      .from(houseAlarms)
      .where(and(eq(houseAlarms.houseId, input.houseId), eq(houseAlarms.burrowId, ctx.burrow.id)));
    if (!existing) return { persisted: false };

    await tx
      .update(houseAlarms)
      .set({
        sirenDeadlines: input.deadlines as HouseAutomationDeadline[],
        updatedAt: ctx.now,
      })
      .where(eq(houseAlarms.houseId, existing.houseId));

    return { persisted: true };
  },
});

export const HOUSE_ALARM_COMMANDS = [houseAlarmSet, houseAlarmPersistState, houseAlarmPersistDeadlines];
