/**
 * Whombat’s house alarm mode (`api.house.alarm.*`, session minor 52, owner only).
 */
import { z } from 'zod';
import { HouseEngineKind } from '../domain/house.js';
import { HouseAlarmConfig, HouseAlarmRuntimeState, HouseAlarmSafetyKind } from '../house/alarm/model.js';
import { HouseCapabilityId, HouseDeviceId, HouseId, HouseRoomId, PrincipalId } from '../ids.js';
import { BurrowParam, endpoint } from './endpoint.js';

export const HouseAlarmSensorOption = z.object({
  deviceId: HouseDeviceId,
  capabilityId: HouseCapabilityId,
  name: z.string().min(1).max(120),
  deviceName: z.string().min(1).max(120),
  roomId: HouseRoomId.nullable(),
  roomName: z.string().max(80).nullable(),
  deviceClass: z.string().max(64).nullable(),
  engine: HouseEngineKind,
  safetyKind: HouseAlarmSafetyKind.nullable(),
  available: z.boolean(),
  active: z.boolean(),
});
export type HouseAlarmSensorOption = z.infer<typeof HouseAlarmSensorOption>;

export const HouseAlarmSirenOption = z.object({
  deviceId: HouseDeviceId,
  capabilityId: HouseCapabilityId,
  name: z.string().min(1).max(120),
  deviceName: z.string().min(1).max(120),
  roomId: HouseRoomId.nullable(),
  roomName: z.string().max(80).nullable(),
  engine: HouseEngineKind,
  available: z.boolean(),
});
export type HouseAlarmSirenOption = z.infer<typeof HouseAlarmSirenOption>;

export const HouseAlarmRecipientOption = z.object({
  principalId: PrincipalId,
  name: z.string().min(1).max(120),
  role: z.enum(['owner', 'member']),
  hasAlerts: z.boolean(),
});
export type HouseAlarmRecipientOption = z.infer<typeof HouseAlarmRecipientOption>;

export const HouseAlarmSettingsResponse = z.object({
  houseId: HouseId,
  /** Stable ids of the house's built-in alarm capability once configured (null before first save). */
  deviceId: HouseDeviceId.nullable(),
  capabilityId: HouseCapabilityId.nullable(),
  revision: z.number().int().min(0),
  config: HouseAlarmConfig,
  runtime: HouseAlarmRuntimeState,
  sensorOptions: z.array(HouseAlarmSensorOption),
  sirenOptions: z.array(HouseAlarmSirenOption),
  recipientOptions: z.array(HouseAlarmRecipientOption),
});
export type HouseAlarmSettingsResponse = z.infer<typeof HouseAlarmSettingsResponse>;

export const HouseAlarmSetBody = z.object({
  /** Revision the owner last read (`0` before first save); a mismatch refuses with conflict (`details.code: 'stale'`). */
  revision: z.number().int().min(0).optional(),
  config: HouseAlarmConfig,
});
export type HouseAlarmSetBody = z.infer<typeof HouseAlarmSetBody>;

export const houseAlarmEndpoints = {
  'alarm.get': endpoint({
    id: 'house.alarm.get',
    method: 'GET',
    path: '/burrows/:burrow/house/alarm',
    summary: 'Owner’s alarm mode configuration, current state, and sensor/siren/recipient options',
    params: z.object({ burrow: BurrowParam }),
    response: HouseAlarmSettingsResponse,
  }),
  'alarm.set': endpoint({
    id: 'house.alarm.set',
    method: 'PUT',
    path: '/burrows/:burrow/house/alarm',
    summary: 'Configure Whombat’s house alarm mode (owner only)',
    params: z.object({ burrow: BurrowParam }),
    body: HouseAlarmSetBody,
    response: HouseAlarmSettingsResponse,
  }),
} as const;
