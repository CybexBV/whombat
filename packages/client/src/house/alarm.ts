/**
 * Pure view-model helpers for Whombat House alarm mode (shared by web and mobile apps).
 * Its React Query hooks are in `alarm-react.ts`, exported from `@whombat/client/house/react`.
 */
import type {
  HouseActionBypassedSensor,
  HouseAlarmArmedMode,
  HouseAlarmConfig,
  HouseAlarmRecipientOption,
  HouseAlarmSensorOption,
  HouseAlarmSettingsResponse,
  HouseAlarmSirenOption,
  HouseAlarmState,
  HouseDoorActionKind,
  HouseDoorSummary,
  HouseOverview,
  HouseTile,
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

/**
 * The full length of the delay running now, in seconds: a device clock that runs behind can't show more time than
 * the delay has. From the owner's alarm settings when the page has them, else the longest delay the settings allow;
 * null for an alarm Whombat doesn't run, whose delays it doesn't know.
 */
export function houseAlarmDelayLength(
  door: Pick<HouseDoorSummary, 'alarmState' | 'alarmTargetMode' | 'alarmDeadlineAt' | 'isWhombatAlarm'>,
  settings?: Pick<HouseAlarmSettingsResponse, 'config' | 'runtime'> | null,
): number | null {
  if (door.isWhombatAlarm !== true) return null;
  const longest = HOUSE_ALARM_DELAY_STEPS[HOUSE_ALARM_DELAY_STEPS.length - 1] ?? 600;
  if (!settings) return longest;
  const { runtime, config } = settings;
  if (runtime.deadlineAt && runtime.deadlineAt === door.alarmDeadlineAt && runtime.stateChangedAt) {
    const ms = Date.parse(runtime.deadlineAt) - Date.parse(runtime.stateChangedAt);
    if (Number.isFinite(ms) && ms >= 0) return Math.ceil(ms / 1000);
  }
  const mode = door.alarmTargetMode;
  if (mode && door.alarmState === 'arming') return config.exitDelaySeconds[mode];
  if (mode && door.alarmState === 'pending') return config.entryDelaySeconds[mode];
  return longest;
}

/**
 * True while an alarm needs someone now: going off, or counting down to disarm. It goes first on the page. The exit
 * delay stays where it is, under the finger that pressed Arm.
 */
export function houseAlarmUrgent(door: Pick<HouseDoorSummary, 'doorKind' | 'alarmState'>): boolean {
  return door.doorKind === 'alarm' && (door.alarmState === 'pending' || door.alarmState === 'triggered');
}

/** What the House page's summary line says first while an alarm goes off or waits to be disarmed; null otherwise. */
export function houseAlarmSummaryLine(
  doors: readonly Pick<HouseDoorSummary, 'doorKind' | 'alarmState'>[] | null | undefined,
  locale?: string | null,
): string | null {
  const w = houseAlarmWords(locale).summary;
  const alarms = (doors ?? []).filter((d) => d.doorKind === 'alarm');
  if (alarms.some((d) => d.alarmState === 'triggered')) return w.sounding;
  if (alarms.some((d) => d.alarmState === 'pending')) return w.entry;
  return null;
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

type AlarmSensor = HouseAlarmConfig['sensors'][number];
type AlarmSiren = HouseAlarmConfig['sirens'][number];
type AlarmRecipientId = NonNullable<HouseAlarmConfig['notifyPrincipalIds']>[number];

/** The armed modes in the order the settings show them. */
export const HOUSE_ALARM_MODES: readonly HouseAlarmArmedMode[] = ['armed_away', 'armed_home', 'armed_night'];
/** Exit and entry delays the owner steps through, in seconds. */
export const HOUSE_ALARM_DELAY_STEPS: readonly number[] = [0, 10, 20, 30, 45, 60, 90, 120, 180, 300, 600];
/** How long a set-off alarm keeps sounding, in seconds. */
export const HOUSE_ALARM_TRIGGER_STEPS: readonly number[] = [30, 60, 120, 180, 300, 600, 900, 1800, 3600];

/** The next step up or down from a value, staying on the list's ends. */
export function houseAlarmStep(steps: readonly number[], value: number, direction: 1 | -1): number {
  if (direction > 0) return steps.find((s) => s > value) ?? steps[steps.length - 1] ?? value;
  return [...steps].reverse().find((s) => s < value) ?? steps[0] ?? value;
}

/**
 * The settings with one armed mode switched on or off for a sensor. A sensor with no mode left guards nothing, so it
 * leaves the list; a new one starts with that mode and waits for the entry delay.
 */
export function withAlarmSensorMode(
  config: HouseAlarmConfig,
  option: Pick<HouseAlarmSensorOption, 'deviceId' | 'capabilityId'>,
  mode: HouseAlarmArmedMode,
): HouseAlarmConfig {
  const current = config.sensors.find((s) => s.capabilityId === option.capabilityId);
  if (!current) {
    const added: AlarmSensor = {
      deviceId: option.deviceId as AlarmSensor['deviceId'],
      capabilityId: option.capabilityId as AlarmSensor['capabilityId'],
      modes: [mode],
      instant: false,
    };
    return { ...config, sensors: [...config.sensors, added] };
  }
  const modes = current.modes.includes(mode)
    ? current.modes.filter((m) => m !== mode)
    : [...current.modes, mode];
  return {
    ...config,
    sensors:
      modes.length === 0
        ? config.sensors.filter((s) => s.capabilityId !== option.capabilityId)
        : config.sensors.map((s) => (s.capabilityId === option.capabilityId ? { ...s, modes } : s)),
  };
}

/** The settings with a sensor set off the alarm at once, or waiting for the entry delay again. */
export function withAlarmSensorInstant(config: HouseAlarmConfig, capabilityId: string): HouseAlarmConfig {
  return {
    ...config,
    sensors: config.sensors.map((s) => (s.capabilityId === capabilityId ? { ...s, instant: !s.instant } : s)),
  };
}

/** The settings with a siren added (sounding five minutes) or taken off. */
export function withAlarmSiren(
  config: HouseAlarmConfig,
  option: Pick<HouseAlarmSirenOption, 'deviceId' | 'capabilityId'>,
): HouseAlarmConfig {
  if (config.sirens.some((s) => s.capabilityId === option.capabilityId)) {
    return { ...config, sirens: config.sirens.filter((s) => s.capabilityId !== option.capabilityId) };
  }
  const added: AlarmSiren = {
    deviceId: option.deviceId as AlarmSiren['deviceId'],
    capabilityId: option.capabilityId as AlarmSiren['capabilityId'],
    durationSeconds: 300,
  };
  return { ...config, sirens: [...config.sirens, added] };
}

/**
 * The settings telling everyone with house alerts (`all`), or picked people starting from everyone who has them now,
 * so switching to picking takes nobody away until the owner does.
 */
export function withAlarmAllRecipients(
  config: HouseAlarmConfig,
  options: readonly Pick<HouseAlarmRecipientOption, 'principalId' | 'hasAlerts'>[],
  all: boolean,
): HouseAlarmConfig {
  return {
    ...config,
    notifyPrincipalIds: all
      ? null
      : options.filter((r) => r.hasAlerts).map((r) => r.principalId as AlarmRecipientId),
  };
}

/** The settings with one picked person told or not. */
export function withAlarmRecipient(config: HouseAlarmConfig, principalId: string): HouseAlarmConfig {
  const current = config.notifyPrincipalIds ?? [];
  const next = current.includes(principalId as AlarmRecipientId)
    ? current.filter((id) => id !== principalId)
    : [...current, principalId as AlarmRecipientId];
  return { ...config, notifyPrincipalIds: next };
}

/**
 * The saved settings with only what can still be picked: sensors still offered, sirens that can still sound, people
 * who still have Alerts. A pick that left the lists can't be unticked in the editor, so it would stop every Save. Only
 * what is gone for good leaves them: a sensor or siren that isn't reporting right now is still offered, and stays.
 */
export function houseAlarmConfigForOptions(
  data: Pick<HouseAlarmSettingsResponse, 'config' | 'sensorOptions' | 'sirenOptions' | 'recipientOptions'>,
): HouseAlarmConfig {
  const sensorIds = new Set<string>(data.sensorOptions.map((o) => o.capabilityId));
  const sirenIds = new Set<string>(data.sirenOptions.map((o) => o.capabilityId));
  const alertIds = new Set<string>(
    data.recipientOptions.filter((r) => r.hasAlerts).map((r) => r.principalId),
  );
  const { config } = data;
  return {
    ...config,
    sensors: config.sensors.filter((s) => sensorIds.has(s.capabilityId)),
    sirens: config.sirens.filter((s) => sirenIds.has(s.capabilityId)),
    notifyPrincipalIds:
      config.notifyPrincipalIds === null ? null : config.notifyPrincipalIds.filter((id) => alertIds.has(id)),
    safetySensors: {
      ...config.safetySensors,
      extraSensorIds: config.safetySensors.extraSensorIds.filter((id) => sensorIds.has(id)),
      excludedSensorIds: config.safetySensors.excludedSensorIds.filter((id) => sensorIds.has(id)),
    },
  };
}

/** The settings with a door, window or motion sensor also watched while the alarm is off, or not. */
export function withAlarmExtraSafetySensor(config: HouseAlarmConfig, capabilityId: string): HouseAlarmConfig {
  const extra = config.safetySensors.extraSensorIds;
  const has = extra.some((id) => id === capabilityId);
  return {
    ...config,
    safetySensors: {
      ...config.safetySensors,
      extraSensorIds: has
        ? extra.filter((id) => id !== capabilityId)
        : [...extra, capabilityId as (typeof extra)[number]],
    },
  };
}

/**
 * The second line of a sensor or siren row, under its name: only what the name doesn't say already (the device when
 * it is named differently, the room), and whether it is reporting.
 */
export function houseAlarmSensorLine(
  option: Pick<HouseAlarmSensorOption, 'name' | 'available' | 'deviceName' | 'roomName'>,
  locale?: string | null,
): string {
  const w = houseAlarmWords(locale);
  const device = option.deviceName.trim() !== option.name.trim() ? option.deviceName : null;
  const where =
    device && option.roomName
      ? w.sensorRoom.replace('{name}', device).replace('{room}', option.roomName)
      : (device ?? option.roomName ?? '');
  if (option.available) return where;
  return where ? w.sensorOffline.replace('{name}', where) : w.sensorOfflineAlone;
}

/** A delay or a duration as people read it: “30 s”, “5 min”, “1 min 30 s”. */
export function houseAlarmDuration(seconds: number, locale?: string | null): string {
  const w = houseAlarmWords(locale).duration;
  const whole = Math.max(0, Math.round(seconds));
  if (whole < 60) return w.seconds.replace('{seconds}', String(whole));
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  return rest === 0
    ? w.minutes.replace('{minutes}', String(minutes))
    : w.minutesSeconds.replace('{minutes}', String(minutes)).replace('{seconds}', String(rest));
}

/** The words for an error from saving the alarm or pressing one of its buttons. */
export function houseAlarmErrorWord(err: unknown, locale?: string | null): string {
  const w = houseAlarmWords(locale);
  const code = alarmErrorKey(err).split('.').pop() ?? 'failed';
  return (w.errors as Record<string, string>)[code] ?? w.errors.failed;
}

/**
 * What the card shows: Whombat's own states, the other armed kinds and the disarming a bridged alarm reports, and
 * `unknown` for anything else (no state yet, unavailable, or a word the apps don't know).
 */
export type HouseAlarmCardState =
  | HouseAlarmState
  | 'armed_vacation'
  | 'armed_custom_bypass'
  | 'disarming'
  | 'unknown';

export interface HouseAlarmCardView {
  state: HouseAlarmCardState;
  /** Calm while disarmed or armed, warn while a delay runs, bad while it goes off. */
  tone: 'calm' | 'warn' | 'bad';
  /** The state line (“Armed away”, “Entry delay · 12 s to disarm”). */
  line: string;
  /** Extra lines: who set it off, what was left out at arming. */
  notes: string[];
  /** Seconds left on the running delay, for the live countdown; null when nothing runs. */
  secondsLeft: number | null;
  /** The buttons it shows now: arm while disarmed, Disarm while armed or on its way, none while unknown. */
  actions: Array<{ kind: HouseAlarmDoorCommand; label: string; asksFirst: boolean }>;
  /** True while its source can't be reached: the buttons stay, switched off. */
  disabled: boolean;
}

const ALARM_CARD_STATES: ReadonlySet<string> = new Set<HouseAlarmCardState>([
  'disarmed',
  'arming',
  'armed_home',
  'armed_away',
  'armed_night',
  'armed_vacation',
  'armed_custom_bypass',
  'pending',
  'triggered',
  'disarming',
]);

/** A state the card knows, or `unknown`: never “Disarmed” for a state nobody reported. */
export function houseAlarmCardState(raw: string | null | undefined): HouseAlarmCardState {
  return raw && ALARM_CARD_STATES.has(raw) ? (raw as HouseAlarmCardState) : 'unknown';
}

/** The buttons for a state: arm only while disarmed, nothing while unknown or already disarming. */
function alarmCardCommands(state: HouseAlarmCardState): HouseAlarmDoorCommand[] {
  if (state === 'disarmed') return ['arm_away', 'arm_home', 'arm_night'];
  if (state === 'unknown' || state === 'disarming') return [];
  return ['disarm'];
}

function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ''));
}

/**
 * The alarm card for a door row of kind `alarm`: its state words with the live countdown, who set it off, what it
 * left out at arming, and the buttons for this state (arming never asks; disarming always does).
 */
export function houseAlarmCardView(
  door: Pick<
    HouseDoorSummary,
    | 'alarmState'
    | 'alarmDeadlineAt'
    | 'alarmBypassedNames'
    | 'alarmTriggerSensor'
    | 'alarmTriggerRoom'
    | 'actions'
    | 'canAct'
    | 'stale'
    | 'available'
  >,
  nowMs: number,
  locale?: string | null,
  /**
   * Sensors the arm answer said weren't reporting (only that answer names them), and the running delay's full length,
   * which caps the countdown.
   */
  extra?: { notReporting?: readonly string[]; delaySeconds?: number | null },
): HouseAlarmCardView {
  const w = houseAlarmWords(locale);
  const state = houseAlarmCardState(door.alarmState);
  const remaining =
    state === 'arming' || state === 'pending' ? alarmRemainingSeconds(door.alarmDeadlineAt, nowMs) : null;
  const cap = extra?.delaySeconds ?? null;
  const secondsLeft = remaining !== null && cap !== null ? Math.min(remaining, cap) : remaining;
  let line: string = w.states[state];
  // At 0 the box is about to answer with its next state: until it does, the plain state, never “0 s”.
  if (state === 'arming' && secondsLeft !== null)
    line =
      secondsLeft > 0
        ? fill(w.card.leaving, { time: houseAlarmDuration(secondsLeft, locale) })
        : w.card.armingNow;
  if (state === 'pending' && secondsLeft !== null && secondsLeft > 0)
    line = fill(w.card.entry, { time: houseAlarmDuration(secondsLeft, locale) });
  const notes: string[] = [];
  if ((state === 'pending' || state === 'triggered') && door.alarmTriggerSensor) {
    notes.push(
      door.alarmTriggerRoom
        ? fill(w.triggeredBy.inRoom, { sensor: door.alarmTriggerSensor, room: door.alarmTriggerRoom })
        : fill(w.triggeredBy.plain, { sensor: door.alarmTriggerSensor }),
    );
  }
  const leftOut = door.alarmBypassedNames ?? [];
  const watching = state !== 'disarmed' && state !== 'disarming' && state !== 'unknown';
  if (watching && leftOut.length > 0) notes.push(fill(w.card.leftOut, { names: leftOut.join(', ') }));
  const silent = extra?.notReporting ?? [];
  if (watching && silent.length > 0) notes.push(fill(w.card.notReporting, { names: silent.join(', ') }));
  const offered = new Map(door.actions.map((a) => [a.kind, a]));
  const actions = alarmCardCommands(state)
    .filter((kind) => offered.has(kind))
    .map((kind) => ({ kind, label: w.actions[kind], asksFirst: isAlarmDisarmCommand(kind) }));
  const onItsWay = state === 'pending' || state === 'arming' || state === 'disarming';
  return {
    state,
    tone: state === 'triggered' ? 'bad' : onItsWay ? 'warn' : 'calm',
    line,
    notes,
    secondsLeft,
    actions,
    disabled: !door.canAct || door.stale || !door.available,
  };
}

/**
 * The alarm behind a For you tile, so the tile follows the card's rules: its row in the overview's doors, or, while
 * that row isn't there, the tile alone with no state and no buttons (“Not known right now”).
 */
export function houseAlarmTileDoor(
  tile: Extract<HouseTile, { kind: 'door' }>,
  doors: readonly HouseDoorSummary[] | null | undefined,
): HouseDoorSummary {
  const door = doors?.find((d) => d.capabilityId === tile.capabilityId);
  if (door) return door;
  return {
    deviceId: tile.deviceId,
    capabilityId: tile.capabilityId,
    roomId: null,
    roomName: null,
    name: tile.name,
    doorKind: 'alarm',
    open: null,
    locked: null,
    alarmState: null,
    needsCode: false,
    available: tile.available,
    stale: tile.stale,
    canAct: false,
    actions: [],
  };
}

/** What arming says when sensors were named: open ones left out, silent ones still listened for. */
export function houseAlarmArmNotice(
  bypassed: readonly HouseActionBypassedSensor[] | null | undefined,
  locale?: string | null,
): string | null {
  const w = houseAlarmWords(locale);
  const { open, offline } = alarmSkippedNames(bypassed);
  const parts: string[] = [];
  if (open.length > 0) parts.push(w.bypassed(open.length, { names: open.join(', ') }));
  if (offline.length > 0) parts.push(w.bypassedOffline(offline.length, { names: offline.join(', ') }));
  return parts.length > 0 ? parts.join(' ') : null;
}
