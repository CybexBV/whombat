/**
 * Whombat House Alarm Mode domain model and Zod schemas.
 * Pure — zero I/O or Node-only APIs, shared by the server, apps, and future house service.
 */
import { z } from 'zod';
import { Timestamp } from '../../domain/common.js';
import {
  HouseAlarmArmedMode,
  HouseAlarmState,
  type HouseCapabilityKind,
  type HouseCapabilityState,
} from '../../domain/house.js';
import {
  HouseCapabilityId,
  HouseDeviceId,
  type HouseId,
  HouseRoomId,
  HouseSourceId,
  PrincipalId,
} from '../../ids.js';

export { HouseAlarmArmedMode, HouseAlarmState };

/** Hard ceiling for how long sirens may sound during one alarm firing (5 minutes). */
export const ALARM_SIREN_MAX_SECONDS = 300;
/** Maximum exit or entry delay per armed mode (10 minutes). */
export const ALARM_MAX_DELAY_SECONDS = 600;
export const ALARM_MIN_TRIGGER_SECONDS = 30;
export const ALARM_MAX_TRIGGER_SECONDS = 3600;
export const ALARM_DEFAULT_TRIGGER_SECONDS = 300;
export const ALARM_MAX_SENSORS = 128;
export const ALARM_MAX_SIRENS = 32;
export const ALARM_MAX_NOTIFY_PRINCIPALS = 32;
export const ALARM_MAX_EXTRA_SAFETY_SENSORS = 32;
/** Home Assistant alarm panels one Whombat alarm can stand in for (one per bridged source is the usual case). */
export const ALARM_MAX_HA_PANELS = 8;

/** A Home Assistant alarm panel entity id (`alarm_control_panel.*`), lower case as Home Assistant keeps them. */
export const HouseAlarmHaPanelEntityId = z
  .string()
  .trim()
  .toLowerCase()
  .max(255)
  .regex(/^alarm_control_panel\.[a-z0-9_]+$/, 'expected an alarm_control_panel entity id');

/**
 * A Home Assistant alarm panel (Alarmo, `manual`, a hardware panel's integration) the owner said is Whombat's alarm
 * now: automations brought over from that source that use it use Whombat's alarm instead.
 */
export const HouseAlarmHaPanel = z
  .object({
    sourceId: HouseSourceId,
    entityId: HouseAlarmHaPanelEntityId,
  })
  .strict();
export type HouseAlarmHaPanel = z.infer<typeof HouseAlarmHaPanel>;

export const HouseAlarmArmCommand = z.enum(['arm_home', 'arm_away', 'arm_night']);
export type HouseAlarmArmCommand = z.infer<typeof HouseAlarmArmCommand>;

export const HouseAlarmCommand = z.enum(['arm_home', 'arm_away', 'arm_night', 'disarm']);
export type HouseAlarmCommand = z.infer<typeof HouseAlarmCommand>;

export const HouseAlarmSafetyKind = z.enum(['smoke', 'carbon_monoxide', 'water_leak']);
export type HouseAlarmSafetyKind = z.infer<typeof HouseAlarmSafetyKind>;

export const HouseAlarmSensorConfig = z
  .object({
    deviceId: HouseDeviceId,
    capabilityId: HouseCapabilityId,
    /** Armed modes in which this sensor guards the house. */
    modes: z.array(HouseAlarmArmedMode).min(1).max(3),
    /** When true, trips straight to `triggered` without waiting for the entry delay. */
    instant: z.boolean().default(false),
  })
  .strict();
export type HouseAlarmSensorConfig = z.infer<typeof HouseAlarmSensorConfig>;

export const HouseAlarmSirenConfig = z
  .object({
    deviceId: HouseDeviceId,
    capabilityId: HouseCapabilityId,
    /** Requested siren run time when the alarm fires (capped at 5 minutes). */
    durationSeconds: z.number().int().min(1).max(ALARM_SIREN_MAX_SECONDS).default(ALARM_SIREN_MAX_SECONDS),
  })
  .strict();
export type HouseAlarmSirenConfig = z.infer<typeof HouseAlarmSirenConfig>;

export const HouseAlarmModeDelays = z
  .object({
    armed_home: z.number().int().min(0).max(ALARM_MAX_DELAY_SECONDS).default(0),
    armed_away: z.number().int().min(0).max(ALARM_MAX_DELAY_SECONDS).default(30),
    armed_night: z.number().int().min(0).max(ALARM_MAX_DELAY_SECONDS).default(0),
  })
  .strict();
export type HouseAlarmModeDelays = z.infer<typeof HouseAlarmModeDelays>;

export const HouseAlarmSafetyConfig = z
  .object({
    /** Sound in every state (including disarmed) when any smoke binary sensor activates. */
    smoke: z.boolean().default(false),
    /** Sound in every state (including disarmed) when any CO binary sensor activates. */
    carbonMonoxide: z.boolean().default(false),
    /** Sound in every state (including disarmed) when any water/moisture leak binary sensor activates. */
    waterLeak: z.boolean().default(false),
    /** Optional extra binary sensor capabilities treated as 24-hour safety triggers. */
    extraSensorIds: z.array(HouseCapabilityId).max(ALARM_MAX_EXTRA_SAFETY_SENSORS).default([]),
    /**
     * Sensors whose type makes them count as smoke, CO or leak sensors but that the owner left out: a rain sensor
     * reports as `moisture` too.
     */
    excludedSensorIds: z.array(HouseCapabilityId).max(ALARM_MAX_SENSORS).default([]),
  })
  .strict();
export type HouseAlarmSafetyConfig = z.infer<typeof HouseAlarmSafetyConfig>;

export const HouseAlarmConfig = z
  .object({
    enabled: z.boolean().default(false),
    name: z.string().trim().min(1).max(80).default('Alarm'),
    sensors: z.array(HouseAlarmSensorConfig).max(ALARM_MAX_SENSORS).default([]),
    exitDelaySeconds: HouseAlarmModeDelays.default({ armed_home: 0, armed_away: 30, armed_night: 0 }),
    entryDelaySeconds: HouseAlarmModeDelays.default({ armed_home: 0, armed_away: 30, armed_night: 0 }),
    triggerDurationSeconds: z
      .number()
      .int()
      .min(ALARM_MIN_TRIGGER_SECONDS)
      .max(ALARM_MAX_TRIGGER_SECONDS)
      .default(ALARM_DEFAULT_TRIGGER_SECONDS),
    /** When true, returns to `disarmed` instead of the prior armed mode after `triggerDurationSeconds`. */
    disarmAfterTrigger: z.boolean().default(false),
    sirens: z.array(HouseAlarmSirenConfig).max(ALARM_MAX_SIRENS).default([]),
    /**
     * Recipients alerted when the alarm fires (always intersected with current `alerts` permission).
     * `null` alerts everyone in the house holding `alerts` (including the owner).
     */
    notifyPrincipalIds: z.array(PrincipalId).max(ALARM_MAX_NOTIFY_PRINCIPALS).nullable().default(null),
    safetySensors: HouseAlarmSafetyConfig.default({
      smoke: false,
      carbonMonoxide: false,
      waterLeak: false,
      extraSensorIds: [],
      excludedSensorIds: [],
    }),
    /**
     * A trial run beside the old alarm: it arms, watches and tells as always, but never sounds a siren (its own or an
     * automation's), so it can run next to Home Assistant's alarm without two sets of sirens. Left out, a save keeps
     * the stored one (apps from before the trial run send none).
     */
    trial: z.boolean().optional(),
    /**
     * Home Assistant alarm panels this alarm stands in for in brought-over automations. Set only on that list
     * (`house.haAutomations.alarmPanel`); a save of the alarm's settings keeps the stored ones.
     */
    haPanels: z.array(HouseAlarmHaPanel).max(ALARM_MAX_HA_PANELS).optional(),
  })
  .strict();
export type HouseAlarmConfig = z.infer<typeof HouseAlarmConfig>;

/**
 * Why a sensor was named at arming: it was open (or last seen open) and is left out until it closes, or it isn't
 * reporting and is still watched (absent: open, as saved before).
 */
export const HouseAlarmSkipReason = z.enum(['open', 'offline']);
export type HouseAlarmSkipReason = z.infer<typeof HouseAlarmSkipReason>;

export const HouseAlarmBypassedSensor = z
  .object({
    deviceId: HouseDeviceId,
    capabilityId: HouseCapabilityId,
    name: z.string().min(1).max(120),
    roomId: HouseRoomId.nullable(),
    roomName: z.string().max(80).nullable(),
    reason: HouseAlarmSkipReason.optional(),
  })
  .strict();
export type HouseAlarmBypassedSensor = z.infer<typeof HouseAlarmBypassedSensor>;

export const HouseAlarmTriggerInfo = z
  .object({
    deviceId: HouseDeviceId,
    capabilityId: HouseCapabilityId,
    sensorName: z.string().min(1).max(120),
    roomId: HouseRoomId.nullable(),
    roomName: z.string().max(80).nullable(),
    safetyKind: HouseAlarmSafetyKind.nullable(),
    triggeredAt: Timestamp,
    /** Optional paired camera in the sensor's room (integration hook for camera stills). */
    cameraDeviceId: HouseDeviceId.nullable().optional(),
    cameraCapabilityId: HouseCapabilityId.nullable().optional(),
  })
  .strict();
export type HouseAlarmTriggerInfo = z.infer<typeof HouseAlarmTriggerInfo>;

export const HouseAlarmActorRef = z
  .object({
    kind: z.enum(['person', 'automation', 'dusty', 'system']),
    principalId: PrincipalId.nullable().default(null),
    name: z.string().max(120).nullable().default(null),
    automationId: z.string().max(80).nullable().optional(),
  })
  .strict();
export type HouseAlarmActorRef = z.infer<typeof HouseAlarmActorRef>;

export const HouseAlarmRuntimeState = z
  .object({
    state: HouseAlarmState,
    /** Mode being armed into during `arming`, or prior armed mode during `pending`/`triggered`. */
    targetMode: HouseAlarmArmedMode.nullable(),
    /** Armed mode to return to after `triggered` expires (null when triggered from `disarmed`). */
    previousArmedMode: HouseAlarmArmedMode.nullable(),
    stateChangedAt: Timestamp,
    /** Stored expiry timestamp for `arming`, `pending`, or `triggered` (survives restart). */
    deadlineAt: Timestamp.nullable(),
    /** Open or silent sensors left out when arming; each rejoins monitoring as soon as it reports closed. */
    bypassedSensors: z.array(HouseAlarmBypassedSensor).default([]),
    /** Sensors the alarm last saw active, saved so a restart doesn't fire one that is still active again. */
    activeSensorIds: z.array(HouseCapabilityId).max(256).default([]),
    /** Sensor that caused the current `pending` or `triggered` state. */
    trigger: HouseAlarmTriggerInfo.nullable().default(null),
    changedBy: HouseAlarmActorRef.nullable().default(null),
  })
  .strict();
export type HouseAlarmRuntimeState = z.infer<typeof HouseAlarmRuntimeState>;

export interface HouseAlarmSensorInfo {
  deviceId: HouseDeviceId;
  capabilityId: HouseCapabilityId;
  kind: HouseCapabilityKind;
  name: string;
  roomId: HouseRoomId | null;
  roomName: string | null;
  deviceClass: string | null;
  /** Optional camera in the same room so fired-alarm alerts can attach a still. */
  cameraDeviceId?: HouseDeviceId | null;
  cameraCapabilityId?: HouseCapabilityId | null;
}

export interface HouseAlarmFiredAlert {
  houseId: HouseId;
  alarmName: string;
  previousState: HouseAlarmState;
  trigger: HouseAlarmTriggerInfo;
  firedAt: number;
  /** Optional recipient filter from config; caller always intersects with current `alerts` permission. */
  notifyPrincipalIds: readonly string[] | null;
  /** The alarm runs as a trial: no sirens sounded, and the alert says so. */
  trial?: boolean;
}

export function defaultHouseAlarmConfig(): HouseAlarmConfig {
  return HouseAlarmConfig.parse({});
}

export function initialHouseAlarmRuntimeState(nowIso: string): HouseAlarmRuntimeState {
  return {
    state: 'disarmed',
    targetMode: null,
    previousArmedMode: null,
    stateChangedAt: nowIso,
    deadlineAt: null,
    bypassedSensors: [],
    activeSensorIds: [],
    trigger: null,
    changedBy: null,
  };
}

export function armCommandToMode(command: HouseAlarmArmCommand): HouseAlarmArmedMode {
  switch (command) {
    case 'arm_home':
      return 'armed_home';
    case 'arm_away':
      return 'armed_away';
    case 'arm_night':
      return 'armed_night';
  }
}

export function isArmedMode(state: HouseAlarmState): state is HouseAlarmArmedMode {
  return state === 'armed_home' || state === 'armed_away' || state === 'armed_night';
}

/**
 * Alarm status summary for the automation engine's siren gate:
 * `armed` is true whenever actively armed, in entry delay, or triggered; `firing` is true only in `triggered`.
 */
export function alarmStatusOf(state: HouseAlarmState): { armed: boolean; firing: boolean } {
  if (state === 'triggered') return { armed: true, firing: true };
  if (isArmedMode(state) || state === 'pending') return { armed: true, firing: false };
  return { armed: false, firing: false };
}

/** True when a reading can be trusted now: the sensor is available and its source answering. */
export function isSensorReporting(state: HouseCapabilityState | null | undefined): boolean {
  return state?.available === true && state.stale !== true;
}

/** True when a binary capability is currently available and open/active/detected. */
export function isBinarySensorActive(state: HouseCapabilityState | null | undefined): boolean {
  if (!state?.available) return false;
  return state.contactOpen === true || state.on === true || state.value === true;
}

const WATER_LEAK_CLASSES: ReadonlySet<string> = new Set(['moisture', 'water', 'leak', 'water_leak']);

/** Maps a binary capability's device class to a 24-hour safety trigger kind, or null. */
export function safetyKindForCapability(cap: {
  kind: HouseCapabilityKind;
  deviceClass?: string | null;
}): HouseAlarmSafetyKind | null {
  if (cap.kind !== 'binary') return null;
  const dc = cap.deviceClass?.toLowerCase() ?? null;
  if (!dc) return null;
  if (dc === 'smoke') return 'smoke';
  if (dc === 'carbon_monoxide' || dc === 'co') return 'carbon_monoxide';
  if (WATER_LEAK_CLASSES.has(dc)) return 'water_leak';
  return null;
}

/** True when a capability represents a controllable siren (native or HA `siren.*`). */
export function isAlarmSirenCapability(input: {
  entityId?: string | null;
  meta?: { deviceClass?: string | null } | null;
}): boolean {
  if (input.meta?.deviceClass?.toLowerCase() === 'siren') return true;
  return typeof input.entityId === 'string' && input.entityId.startsWith('siren.');
}

/** Builds the `HouseCapabilityState` projection for Whombat's built-in alarm capability. */
export function alarmRuntimeToCapabilityState(runtime: HouseAlarmRuntimeState): HouseCapabilityState {
  return {
    available: true,
    stale: false,
    lastChanged: runtime.stateChangedAt,
    alarmState: runtime.state,
    alarmTargetMode: runtime.targetMode,
    alarmDeadlineAt: runtime.deadlineAt,
    ...(runtime.bypassedSensors.length > 0
      ? { alarmBypassedNames: runtime.bypassedSensors.slice(0, 32).map((s) => s.name) }
      : {}),
    ...(runtime.trigger
      ? {
          alarmTriggerSensor: runtime.trigger.sensorName,
          alarmTriggerRoom: runtime.trigger.roomName,
        }
      : {}),
  };
}
