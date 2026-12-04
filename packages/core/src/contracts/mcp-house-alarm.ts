/**
 * Whombat House alarm mode tools for Dusty (spread into `MCP_TOOLS` in `./mcp`).
 *
 * Dusty may read alarm status and arm the alarm (`arm_home`, `arm_away`, `arm_night`) when the
 * person asking holds `doors` permission, running as their own tap without an approval card.
 * Dusty can NEVER disarm the alarm (no disarm tool exists and `house_alarm_arm` accepts arming
 * modes only).
 */
import { z } from 'zod';
import {
  HouseActionBypassedSensor,
  HouseActionErrorCode,
  HouseActionOutcome,
  HouseAlarmArmedMode,
  HouseAlarmState,
} from '../domain/house.js';
import {
  HouseAlarmArmCommand,
  HouseAlarmBypassedSensor,
  HouseAlarmTriggerInfo,
} from '../house/alarm/model.js';
import { HouseActionId } from '../ids.js';
import { commitOutcome } from './errors.js';
import type { McpTool } from './mcp.js';

function tool<I extends z.ZodObject<z.ZodRawShape>, O extends z.ZodType>(
  def: Omit<McpTool<I, O>, 'requiredKey' | 'personal'>,
): McpTool<I, O> {
  return { ...def, requiredKey: null, personal: true };
}

export const HouseAlarmStatusToolOutput = z.object({
  enabled: z.boolean(),
  name: z.string().min(1).max(80),
  state: HouseAlarmState,
  targetMode: HouseAlarmArmedMode.nullable(),
  deadlineAt: z.string().nullable(),
  bypassedSensors: z.array(HouseAlarmBypassedSensor),
  trigger: HouseAlarmTriggerInfo.nullable(),
});

export const HouseAlarmArmToolInput = z.object({
  mode: HouseAlarmArmCommand.describe('Alarm mode to arm: arm_home, arm_away, or arm_night'),
});

export const HouseAlarmArmToolOutput = z.object({
  actionId: HouseActionId,
  outcome: HouseActionOutcome,
  state: HouseAlarmState,
  mode: HouseAlarmArmedMode,
  bypassedSensors: z.array(HouseActionBypassedSensor),
  errorCode: HouseActionErrorCode.nullable().optional(),
});

export const HOUSE_ALARM_MCP_TOOLS = {
  house_alarm_status: tool({
    name: 'house_alarm_status',
    title: 'House alarm status',
    description:
      'Read the house alarm’s current state, any countdown deadline, and any open sensors currently bypassed. Available only when the person asking has Doors permission.',
    input: z.object({}),
    output: commitOutcome(HouseAlarmStatusToolOutput.shape),
    readOnly: true,
  }),
  house_alarm_arm: tool({
    name: 'house_alarm_arm',
    title: 'Arm the house alarm',
    description:
      'Arm the house alarm (arm_home, arm_away, or arm_night) when the person asking has Doors permission. Never disarms (only a person in the app may disarm). If any configured sensor is open, arming continues without it until it closes; one that isn’t reporting stays watched. Both are listed in bypassedSensors (reason open or offline) so you can tell the person.',
    input: HouseAlarmArmToolInput,
    output: commitOutcome(HouseAlarmArmToolOutput.shape),
    readOnly: false,
  }),
} as const;

export type HouseAlarmToolName = keyof typeof HOUSE_ALARM_MCP_TOOLS;
export const HOUSE_ALARM_TOOL_NAMES = Object.keys(HOUSE_ALARM_MCP_TOOLS) as HouseAlarmToolName[];
