/**
 * Whombat House tools for the assistant (Dusty):
 * - Reads (`house_overview`, `house_room`, `house_device`): show the asker exactly what House shows them,
 *   resolving rooms and devices by id or name strictly within the viewer's projected view and capping every
 *   reply well below the 64 KiB session limit.
 * - Actions (`house_act`, `house_scene_run`, `house_door`): in a person's own chat turn (or a schedule / approval
 *   follow-up originating from one), everyday room controls and visible scenes permitted by the asker's own House
 *   permissions run directly as their tap without an approval card (including for Ask members). Non-everyday controls
 *   (HA scripts/scenes, valves, sirens, buttons, settings, owner-only or door-device controls, climate mode or
 *   out-of-limit targets), changes beyond a member's permissions, every write outside a person's own turn, and all
 *   `house_door` calls ask the owner on an approval card first.
 */
import { z } from 'zod';
import { Cursor } from '../domain/common.js';
import {
  HouseActionResult,
  HouseCapabilityKind,
  HouseClimateLimits,
  HouseDoorAction,
  HouseDoorActionKind,
  HouseDoorKind,
  HouseDoorSummary,
  HouseSceneBuiltIn,
  HouseSceneRunResult,
  HouseSourceNotAnswering,
  HouseStatus,
  HouseSummaryLine,
  HouseTempUnit,
  ProjectedHouseCapability,
  ProjectedHouseDevice,
} from '../domain/house.js';
import { HouseDeviceId, HouseRoomId, HouseSceneId } from '../ids.js';
import { commitOutcome } from './errors.js';
import type { McpTool } from './mcp.js';

/** Maximum devices per `house_room` tool reply. */
export const HOUSE_TOOL_ROOM_LIMIT_MAX = 60;
/** Maximum readings per `house_device` tool reply. */
export const HOUSE_TOOL_READINGS_LIMIT_MAX = 60;
/** Safe UTF-8 byte cap for any House assistant tool reply (well below the 64 KiB session limit). */
export const HOUSE_TOOL_MAX_BYTES = 48 * 1024;

/* Shared compact output shapes ----------------------------------------------------------------------------------- */

export const HouseToolRoomSummary = z.object({
  id: HouseRoomId,
  name: z.string(),
  group: z.string(),
  lightsOn: z.number().int().min(0),
  lightsTotal: z.number().int().min(0),
  temperature: z.number().nullable(),
  tempUnit: HouseTempUnit.nullable(),
  humidity: z.number().nullable(),
  status: HouseStatus.nullable().optional(),
  deviceCount: z.number().int().min(0),
  stale: z.boolean(),
});
export type HouseToolRoomSummary = z.infer<typeof HouseToolRoomSummary>;

export const HouseToolSceneSummary = z.object({
  id: HouseSceneId,
  name: z.string(),
  roomId: HouseRoomId.nullable(),
  roomName: z.string().nullable(),
  builtIn: HouseSceneBuiltIn.optional(),
  actionCount: z.number().int().min(0),
  canAct: z.boolean(),
  stale: z.boolean(),
});
export type HouseToolSceneSummary = z.infer<typeof HouseToolSceneSummary>;

export const HouseToolTechnicalSummary = z.object({
  deviceId: HouseDeviceId,
  name: z.string(),
  available: z.boolean(),
  stale: z.boolean(),
  status: HouseStatus.nullable().optional(),
  readings: z.array(
    z.object({
      name: z.string(),
      value: z.union([z.number(), z.string(), z.boolean()]).nullable(),
      unit: z.string().nullable(),
    }),
  ),
});
export type HouseToolTechnicalSummary = z.infer<typeof HouseToolTechnicalSummary>;

/* Inputs & Outputs ----------------------------------------------------------------------------------------------- */

export const HouseOverviewToolInput = z.object({});
export type HouseOverviewToolInput = z.input<typeof HouseOverviewToolInput>;

export const HouseOverviewToolOutput = z.object({
  status: z.literal('ok'),
  houseName: z.string(),
  temperatureUnit: HouseTempUnit,
  summary: HouseSummaryLine,
  rooms: z.array(HouseToolRoomSummary),
  doors: z.array(HouseDoorSummary).nullable(),
  technical: z.array(HouseToolTechnicalSummary).nullable(),
  scenes: z.array(HouseToolSceneSummary),
  sourcesNotAnswering: z.array(HouseSourceNotAnswering),
  truncated: z.boolean().optional(),
});
export type HouseOverviewToolOutput = z.infer<typeof HouseOverviewToolOutput>;

export const HouseRoomToolInput = z.object({
  room: z.string().trim().min(1).max(1000).describe('Room id or name'),
  cursor: Cursor.optional(),
  limit: z.number().int().min(1).max(HOUSE_TOOL_ROOM_LIMIT_MAX).optional(),
});
export type HouseRoomToolInput = z.input<typeof HouseRoomToolInput>;

export const HouseRoomToolOutput = z.object({
  status: z.literal('ok'),
  room: HouseToolRoomSummary,
  devices: z.array(ProjectedHouseDevice),
  totalDevices: z.number().int().min(0),
  nextCursor: Cursor.nullable(),
  scenes: z.array(HouseToolSceneSummary),
  sourcesNotAnswering: z.array(HouseSourceNotAnswering),
});
export type HouseRoomToolOutput = z.infer<typeof HouseRoomToolOutput>;

export const HouseDeviceToolInput = z.object({
  device: z.string().trim().min(1).max(1000).describe('Device id or name'),
  room: z.string().trim().min(1).max(1000).optional(),
  cursor: Cursor.optional(),
  limit: z.number().int().min(1).max(HOUSE_TOOL_READINGS_LIMIT_MAX).optional(),
});
export type HouseDeviceToolInput = z.input<typeof HouseDeviceToolInput>;

export const HouseDeviceToolOutput = z.object({
  status: z.literal('ok'),
  device: ProjectedHouseDevice,
  roomName: z.string().nullable(),
  readings: z.array(ProjectedHouseCapability),
  totalReadings: z.number().int().min(0),
  nextCursor: Cursor.nullable(),
  sourcesNotAnswering: z.array(HouseSourceNotAnswering),
});
export type HouseDeviceToolOutput = z.infer<typeof HouseDeviceToolOutput>;

export const HouseActToolActionKind = z.enum([
  'toggle',
  'turn_on',
  'turn_off',
  'set_brightness',
  'set_color_temp',
  'set_color',
  'set_cover',
  'set_temperature',
  'set_climate_mode',
  'press',
  'activate_scene',
  'set_value',
]);
export type HouseActToolActionKind = z.infer<typeof HouseActToolActionKind>;

export const HouseActToolInput = z.object({
  device: z.string().trim().min(1).max(1000).describe('Device id or name'),
  room: z.string().trim().min(1).max(1000).optional(),
  capability: z.string().trim().min(1).max(1000).optional(),
  action: HouseActToolActionKind,
  brightness: z.number().min(0).max(100).optional(),
  colorTempK: z.number().int().min(1000).max(12000).optional(),
  rgb: z.array(z.number().int().min(0).max(255)).length(3).optional(),
  position: z.number().min(0).max(100).optional(),
  tilt: z.number().min(0).max(100).optional(),
  command: z.enum(['open', 'close', 'stop']).optional(),
  temperature: z.number().min(-40).max(150).optional(),
  unit: HouseTempUnit.optional(),
  mode: z.string().trim().min(1).max(1000).optional(),
  value: z.union([z.number(), z.string().max(1000)]).optional(),
});
export type HouseActToolInput = z.input<typeof HouseActToolInput>;

export const HouseActToolOutput = commitOutcome({
  deviceId: HouseDeviceId,
  deviceName: z.string(),
  capabilityId: z.string(),
  capabilityKind: HouseCapabilityKind,
  result: HouseActionResult,
});
export type HouseActToolOutput = z.infer<typeof HouseActToolOutput>;

export const HouseSceneRunToolInput = z.object({
  scene: z.string().trim().min(1).max(1000).describe('Scene id, name, or “All off”'),
  room: z.string().trim().min(1).max(1000).optional(),
});
export type HouseSceneRunToolInput = z.input<typeof HouseSceneRunToolInput>;

export const HouseSceneRunToolOutput = commitOutcome({
  sceneId: HouseSceneId,
  sceneName: z.string(),
  roomName: z.string().nullable(),
  builtIn: HouseSceneBuiltIn.optional(),
  result: HouseSceneRunResult,
  truncated: z.boolean().optional(),
});
export type HouseSceneRunToolOutput = z.infer<typeof HouseSceneRunToolOutput>;

export const HouseDoorToolInput = z.object({
  device: z.string().trim().min(1).max(1000).describe('Door, lock, gate, or alarm id or name'),
  room: z.string().trim().min(1).max(1000).optional(),
  capability: z.string().trim().min(1).max(1000).optional(),
  command: HouseDoorActionKind,
});
export type HouseDoorToolInput = z.input<typeof HouseDoorToolInput>;

export const HouseDoorToolOutput = commitOutcome({
  deviceId: HouseDeviceId,
  deviceName: z.string(),
  capabilityId: z.string(),
  doorKind: HouseDoorKind,
  availableActions: z.array(HouseDoorAction).optional(),
  climateLimits: HouseClimateLimits.nullable().optional(),
  result: HouseActionResult.optional(),
});
export type HouseDoorToolOutput = z.infer<typeof HouseDoorToolOutput>;

/* Tool declarations ---------------------------------------------------------------------------------------------- */

function houseTool<I extends z.ZodObject, O extends z.ZodType>(
  def: Omit<McpTool<I, O>, 'personal' | 'requiredKey'>,
): McpTool<I, O> {
  return { ...def, personal: true, requiredKey: null };
}

export const HOUSE_MCP_TOOLS = {
  house_overview: houseTool({
    name: 'house_overview',
    title: 'Look at the house',
    description:
      'Read the house summary, rooms, visible doors, Technical summary, scenes (including each room’s All off), and sources not answering, projected for whoever asked.',
    input: HouseOverviewToolInput,
    output: HouseOverviewToolOutput,
    readOnly: true,
  }),
  house_room: houseTool({
    name: 'house_room',
    title: 'Look at a room',
    description:
      'Read one room of the house by name or id: its devices, states, why lit lights are on, and its scenes (including All off), projected for whoever asked.',
    input: HouseRoomToolInput,
    output: HouseRoomToolOutput,
    readOnly: true,
  }),
  house_device: houseTool({
    name: 'house_device',
    title: 'Look at a house device',
    description:
      'Read one house device by name or id (optionally narrowed by room) with all readings visible to whoever asked.',
    input: HouseDeviceToolInput,
    output: HouseDeviceToolOutput,
    readOnly: true,
  }),
  house_act: houseTool({
    name: 'house_act',
    title: 'Control a house device',
    description:
      'Control a house device by name or id. In the person’s own turn, everyday room controls (lights, fans, media, everyday blinds, climate target within limits, everyday switches) allowed by the asker’s House permissions run directly as their tap without a card. Home Assistant scripts/scenes, valves, sirens, buttons, settings, owner-only or door-device controls, climate mode or out-of-limit targets, changes beyond a member’s permissions, and every change outside the person’s own turn ask the owner on an approval card first (returning pending_approval); on pending_approval, tell the asker in one short line that it waits for the owner’s yes. Doors, locks, gates, and alarms must use house_door.',
    input: HouseActToolInput,
    output: HouseActToolOutput,
    readOnly: false,
  }),
  house_scene_run: houseTool({
    name: 'house_scene_run',
    title: 'Run a house scene',
    description:
      'Run a Whombat scene or a room’s built-in All off by name or id. Only scenes whose every action the asker may do are visible and runnable. Runs directly as their tap without a card in the person’s own turn; outside the person’s own turn, asks the owner on an approval card first (returning pending_approval). On pending_approval, tell the asker in one short line that it waits for the owner’s yes.',
    input: HouseSceneRunToolInput,
    output: HouseSceneRunToolOutput,
    readOnly: false,
  }),
  house_door: houseTool({
    name: 'house_door',
    title: 'Operate a house door or lock',
    description:
      'Lock, unlock, open, close, stop, arm, or disarm a door, lock, gate, garage cover, or alarm by name or id. Always asks the owner on an approval card first (returns pending_approval); tell the asker in one short line that it waits for the owner’s yes.',
    input: HouseDoorToolInput,
    output: HouseDoorToolOutput,
    readOnly: false,
  }),
} as const;

export type HouseToolName = keyof typeof HOUSE_MCP_TOOLS;
export const HOUSE_TOOL_NAMES = Object.keys(HOUSE_MCP_TOOLS) as HouseToolName[];
export const HOUSE_READ_TOOL_NAMES = [
  'house_overview',
  'house_room',
  'house_device',
] as const satisfies readonly HouseToolName[];
export const HOUSE_WRITE_TOOL_NAMES = [
  'house_act',
  'house_scene_run',
  'house_door',
] as const satisfies readonly HouseToolName[];
