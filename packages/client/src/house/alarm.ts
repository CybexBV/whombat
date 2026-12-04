/**
 * Pure view-model helpers for Whombat House alarm mode (shared by web and mobile apps).
 * Its React Query hooks are in `alarm-react.ts`, exported from `@whombat/client/house/react`.
 */
import type {
  HouseActionBypassedSensor,
  HouseAlarmArmedMode,
  HouseAlarmConfig,
  HouseAlarmSensorOption,
  HouseAlarmState,
  HouseDoorActionKind,
  HouseDoorSummary,
  HouseOverview,
} from '@whombat/core';
import { HOUSE_ALARM_MINOR, type ProtocolVersion, protocolAtLeast } from '@whombat/protocol/session';
import { ApiError } from '../http/errors';
import { clientTree } from '../i18n/catalog';
import { HOUSE_ALARM_WORDS } from '../i18n/messages/houseAlarm';

/** Localized House alarm strings in the given locale (English when omitted). */
export function houseAlarmWords(locale?: string | null) {
  return clientTree(locale, HOUSE_ALARM_WORDS);
}

export type HouseAlarmDoorCommand = Extract<
  HouseDoorActionKind,
  'arm_home' | 'arm_away' | 'arm_night' | 'disarm'
>;

export interface HouseAlarmAvailabilityInput {
  protocol: ProtocolVersion | null | undefined;
  owner: boolean;
}

/** True when this box speaks House alarm settings and the viewer is the owner. */
export function houseAlarmSettingsAvailable({ protocol, owner }: HouseAlarmAvailabilityInput): boolean {
  return owner && protocolAtLeast(protocol, HOUSE_ALARM_MINOR);
}

/** Finds Whombat's built-in alarm tile (or a bridged alarm panel fallback) in `house.overview.doors`. */
export function findAlarmDoor(
  overview: Pick<HouseOverview, 'doors'> | null | undefined,
): HouseDoorSummary | null {
  const doors = overview?.doors;
  if (!doors?.length) return null;
  return doors.find((d) => d.isWhombatAlarm) ?? doors.find((d) => d.doorKind === 'alarm') ?? null;
}

/** Whole seconds remaining until an exit/entry/trigger deadline, or null when no deadline is active. */
export function alarmRemainingSeconds(deadlineAt: string | null | undefined, nowMs: number): number | null {
  if (!deadlineAt) return null;
  const target = Date.parse(deadlineAt);
  if (Number.isNaN(target)) return null;
  return Math.max(0, Math.ceil((target - nowMs) / 1000));
}

/** True when an alarm action requires explicit confirmation before firing (`disarm` always asks first). */
export function isAlarmDisarmCommand(command: HouseDoorActionKind): boolean {
  return command === 'disarm';
}

/** Returns the i18n key for an alarm runtime state (`houseAlarm.states.*`). */
export function alarmStateKey(state: HouseAlarmState): `houseAlarm.states.${HouseAlarmState}` {
  return `houseAlarm.states.${state}`;
}

/** Returns the i18n key for an alarm command button (`houseAlarm.actions.*`). */
export function alarmActionKey(
  command: HouseAlarmDoorCommand,
): `houseAlarm.actions.${HouseAlarmDoorCommand}` {
  return `houseAlarm.actions.${command}`;
}

const KNOWN_ALARM_ERROR_CODES = new Set([
  'invalid_sensor',
  'invalid_siren',
  'invalid_recipient',
  'alarm_disabled',
  'alarm_not_disarmed',
  'not_allowed',
  'stale',
]);

/** Maps an error thrown by `house.alarm.set` or `house.door` to a `houseAlarm.errors.*` catalog key. */
export function alarmErrorKey(err: unknown): string {
  if (err instanceof ApiError) {
    const code =
      typeof (err.details as { code?: unknown } | undefined)?.code === 'string'
        ? (err.details as { code: string }).code
        : null;
    if (code && KNOWN_ALARM_ERROR_CODES.has(code)) {
      return `houseAlarm.errors.${code}`;
    }
  }
  return 'houseAlarm.errors.failed';
}

/** Lists sensor capability ids currently enabled for a given armed mode. */
export function alarmSensorIdsForMode(config: HouseAlarmConfig, mode: HouseAlarmArmedMode): string[] {
  return config.sensors.filter((s) => s.modes.includes(mode)).map((s) => s.capabilityId);
}

/** Splits the sensors named at arming into open ones (left out) and silent ones (still watched), for their notices. */
export function alarmSkippedNames(bypassed: readonly HouseActionBypassedSensor[] | null | undefined): {
  open: string[];
  offline: string[];
} {
  const open: string[] = [];
  const offline: string[] = [];
  for (const s of bypassed ?? []) (s.reason === 'offline' ? offline : open).push(s.name);
  return { open, offline };
}

/**
 * The sensors a switched-on safety check uses, found by their type, each saying whether it counts: the owner can
 * leave one out (a rain sensor reports as moisture too).
 */
export function alarmSafetySensorRows(
  options: readonly HouseAlarmSensorOption[],
  config: Pick<HouseAlarmConfig, 'safetySensors'>,
): Array<{ option: HouseAlarmSensorOption; counts: boolean }> {
  const { smoke, carbonMonoxide, waterLeak, excludedSensorIds } = config.safetySensors;
  const on = { smoke, carbon_monoxide: carbonMonoxide, water_leak: waterLeak };
  const excluded = new Set<string>(excludedSensorIds);
  return options
    .filter((o) => o.safetyKind !== null && on[o.safetyKind])
    .map((option) => ({ option, counts: !excluded.has(option.capabilityId) }));
}

/** The settings with one safety sensor counted again or left out. */
export function withSafetySensorCounted(
  config: HouseAlarmConfig,
  capabilityId: string,
  counts: boolean,
): HouseAlarmConfig {
  const rest = config.safetySensors.excludedSensorIds.filter((id) => id !== capabilityId);
  return {
    ...config,
    safetySensors: {
      ...config.safetySensors,
      excludedSensorIds: counts
        ? rest
        : [...rest, capabilityId as HouseAlarmConfig['sensors'][number]['capabilityId']],
    },
  };
}
