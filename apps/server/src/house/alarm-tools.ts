/**
 * Dusty's MCP tool handlers for Whombat House alarm mode (`house_alarm_status` and `house_alarm_arm`).
 *
 * Dusty may read status and arm (`arm_home`, `arm_away`, `arm_night`) when the person asking holds
 * `doors` permission (found as every House tool finds them, by the members rules), running as their own tap without an
 * approval card. Dusty can never disarm.
 */
import { type AuditKeyRef, armCommandToMode, type HouseAlarmToolName, type HouseViewer } from '@whombat/core';
import { eq } from 'drizzle-orm';
import type { CommitResult } from '../commit/types';
import type { Db } from '../db/client';
import { houseAlarms } from '../db/schema/index';
import { forbidden, notFound } from '../lib/errors';
import type { ToolContext, ToolHandler } from '../mcp/tools';
import type { DispatchRow } from '../runtime/context';
import { houseDoor } from './commands-actions';
import { houseServiceFor } from './service';
import { resolveHouseAsker } from './tools-asker';

/** Whether this viewer may arm the alarm: the same `doors` rule `house.door` applies to them. */
function viewerHasDoors(viewer: HouseViewer): boolean {
  return viewer.role === 'owner' || viewer.permissions.doors;
}

/**
 * True when this turn may be served Dusty's house alarm tools: the alarm is on and the person asking, found the way
 * every House tool finds them (`resolveHouseAsker`, members rules), has `doors`.
 */
export async function houseAlarmServedIn(db: Db, burrowId: string, dispatch: DispatchRow): Promise<boolean> {
  if (dispatch.trigger === 'automation') return false;
  const [alarm] = await db
    .select({ config: houseAlarms.config })
    .from(houseAlarms)
    .where(eq(houseAlarms.burrowId, burrowId));
  if (!alarm?.config.enabled) return false;
  const asker = await resolveHouseAsker(db, burrowId, dispatch);
  return asker !== null && viewerHasDoors(asker.viewer);
}

async function resolveAskerWithDoors(ctx: ToolContext): Promise<{
  askerId: string;
  alarm: typeof houseAlarms.$inferSelect;
}> {
  const asker = await resolveHouseAsker(ctx.services.db, ctx.burrowId, ctx.dispatch);
  if (!asker) throw forbidden('Only a person with Doors permission can use the house alarm.');
  if (!viewerHasDoors(asker.viewer)) throw notFound('Alarm');

  const [alarm] = await ctx.services.db
    .select()
    .from(houseAlarms)
    .where(eq(houseAlarms.burrowId, ctx.burrowId));
  if (!alarm?.config.enabled) throw notFound('Alarm');
  return { askerId: asker.principalId, alarm };
}

function toAlarmOutcome<R, O extends object>(
  res: CommitResult<R>,
  map: (r: R) => O,
):
  | ({ status: 'ok' } & O)
  | {
      status: 'pending_approval';
      approvalId: string;
      approvalNumber: number;
      eventId: string;
      message: string;
    }
  | { status: 'blocked'; keyNeeded: AuditKeyRef; eventId: string; message: string } {
  if (res.status === 'ok') return { status: 'ok', ...map(res.result) };
  if (res.status === 'pending_approval') {
    return {
      status: 'pending_approval',
      approvalId: res.approvalId,
      approvalNumber: res.approvalNumber,
      eventId: res.eventId,
      message: res.message,
    };
  }
  return { status: 'blocked', keyNeeded: res.keyNeeded, eventId: res.eventId, message: res.message };
}

export const HOUSE_ALARM_TOOL_HANDLERS: { [N in HouseAlarmToolName]: ToolHandler<N> } = {
  house_alarm_status: async (ctx) => {
    const { alarm } = await resolveAskerWithDoors(ctx);
    const svc = houseServiceFor(ctx.services);
    const live = svc.alarm.runtimeStateFor(ctx.burrowId);
    const state = live?.state ?? alarm.state;
    const targetMode = live ? live.targetMode : alarm.targetMode;
    const deadlineAt = live ? live.deadlineAt : (alarm.deadlineAt?.toISOString() ?? null);
    const bypassedSensors = live ? live.bypassedSensors : alarm.bypassedSensors;
    const trigger = live ? live.trigger : alarm.triggerInfo;

    return {
      status: 'ok' as const,
      enabled: alarm.config.enabled,
      name: alarm.config.name,
      state,
      targetMode,
      deadlineAt,
      bypassedSensors,
      trigger,
    };
  },

  house_alarm_arm: async (ctx, input) => {
    const { alarm } = await resolveAskerWithDoors(ctx);
    const res = await ctx.services.pipeline.commit(
      houseDoor,
      {
        deviceId: alarm.deviceId,
        capabilityId: alarm.capabilityId,
        action: { kind: 'door', command: input.mode },
      },
      { burrowId: ctx.burrowId, actorId: ctx.agentId, onBehalfOf: ctx.onBehalfOf },
    );

    const svc = houseServiceFor(ctx.services);
    const live = svc.alarm.runtimeStateFor(ctx.burrowId);
    return toAlarmOutcome(res, (r) => ({
      actionId: r.actionId,
      outcome: r.outcome,
      state: live?.state ?? alarm.state,
      mode: armCommandToMode(input.mode),
      bypassedSensors: r.bypassedSensors ?? [],
      ...(r.errorCode ? { errorCode: r.errorCode } : {}),
    }));
  },
};
