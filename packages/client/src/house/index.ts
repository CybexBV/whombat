/**
 * Pure view-model helpers for Whombat House alarm mode (shared by web and mobile apps).
 * React Query hooks live in `@whombat/client/house/react`.
 */
import type {
  HouseAlarmArmedMode,
  HouseAlarmConfig,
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
