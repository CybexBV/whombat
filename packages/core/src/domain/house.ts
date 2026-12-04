/**
 * Whombat House domain model: house, groups, rooms, devices, capabilities, tiles, causes, actions, source mappings,
 * and viewer permissions. Pure Zod schemas shared by the server, apps, and engines.
 */
import { z } from 'zod';
import {
  BurrowId,
  ConnectionId,
  HouseActionId,
  HouseCapabilityId,
  HouseDeviceId,
  HouseGroupId,
  HouseId,
  HouseMoveId,
  HousePersonMapId,
  HouseRoomId,
  HouseRoomScreenId,
  HouseSceneId,
  HouseSourceId,
  PrincipalId,
} from '../ids.js';
import { Cursor, Timestamp } from './common.js';
import { ConnectorProvider } from './connectors.js';
import { DeskScreenSize } from './desk-screens.js';
import { displayLine } from './display-text.js';
import { HouseNameKey } from './house-names.js';
import { HouseIntegrationId, HouseIntegrationSharing } from './house-native.js';

// ---------------------------------------------------------------------------------------------------------------
// Permissions & Viewer
// ---------------------------------------------------------------------------------------------------------------

export const HOUSE_PERMISSIONS = ['see', 'use', 'doors', 'cameras', 'alerts', 'technical'] as const;
export const HousePermission = z.enum(HOUSE_PERMISSIONS);
export type HousePermission = z.infer<typeof HousePermission>;

/**
 * What a capability needs to be seen or acted on.
 * `owner` restricts access to the box owner; `none` means read-only (nobody acts through House).
 */
export const HouseCapabilityGate = z.enum([
  'see',
  'use',
  'doors',
  'cameras',
  'alerts',
  'technical',
  'owner',
  'none',
]);
export type HouseCapabilityGate = z.infer<typeof HouseCapabilityGate>;

/** Whole-house member permissions. Every other permission requires `see`. */
export const HouseMemberPermissions = z.object({
  see: z.boolean(),
  use: z.boolean(),
  doors: z.boolean(),
  cameras: z.boolean(),
  alerts: z.boolean(),
  technical: z.boolean(),
});
export type HouseMemberPermissions = z.infer<typeof HouseMemberPermissions>;

export const EMPTY_HOUSE_PERMISSIONS: HouseMemberPermissions = {
  see: false,
  use: false,
  doors: false,
  cameras: false,
  alerts: false,
  technical: false,
};

export const FULL_HOUSE_PERMISSIONS: HouseMemberPermissions = {
  see: true,
  use: true,
  doors: true,
  cameras: true,
  alerts: true,
  technical: true,
};

export const HouseViewer = z.discriminatedUnion('role', [
  z.object({ role: z.literal('owner'), roomScreen: z.boolean().optional() }),
  z.object({
    role: z.literal('member'),
    permissions: HouseMemberPermissions,
    roomScreen: z.boolean().optional(),
  }),
]);
export type HouseViewer = z.infer<typeof HouseViewer>;

// ---------------------------------------------------------------------------------------------------------------
// Sources & Engines
// ---------------------------------------------------------------------------------------------------------------

export const HouseTempUnit = z.enum(['C', 'F']);
export type HouseTempUnit = z.infer<typeof HouseTempUnit>;

/** Maximum ordering position accepted by House contracts (fits Postgres int4). */
export const HOUSE_POSITION_MAX = 2_147_483_647;
export const HousePosition = z.number().int().min(0).max(HOUSE_POSITION_MAX);

/** Monotonic per-house live version stamped on every House read reply and `house.update` frame. */
export const HouseLiveVersion = z.number().int().min(1);

/** Random identifier generated per server start so clients clear version stores across clock-behind restarts. */
export const HouseServerStartId = z.string().min(1).max(64);
export type HouseServerStartId = z.infer<typeof HouseServerStartId>;

/** Positive index for numbered Whombat-named devices or inputs (e.g. Solar charger 1 and 2, AC input 1 and 2). */
export const HouseNameNumber = z.number().int().min(1);
export type HouseNameNumber = z.infer<typeof HouseNameNumber>;

/** AC phase identifier carried separately from `nameKey` so L1–L3 readings stay distinct. */
export const HousePhase = z.enum(['L1', 'L2', 'L3']);
export type HousePhase = z.infer<typeof HousePhase>;

export const HOUSE_ENGINE_KINDS = ['homeassistant', 'victron', 'protect', 'device', 'native'] as const;
export const HouseEngineKind = z.enum(HOUSE_ENGINE_KINDS);
export type HouseEngineKind = z.infer<typeof HouseEngineKind>;

export const HouseSourceMapping = z.object({
  engine: HouseEngineKind,
  sourceId: HouseSourceId,
  /** Stable identifier on the source (entity registry id on Home Assistant). */
  externalId: z.string().min(1).max(256),
  /** Optional parent device identifier on the source (device registry id on Home Assistant). */
  deviceExternalId: z.string().min(1).max(256).nullable(),
  /** Current entity id on Home Assistant, when applicable. */
  entityId: z.string().min(1).max(256).nullable(),
  /** True when the entity had no registry entry and is keyed by its entity id. */
  unregistered: z.boolean(),
  /** True when mapping became ambiguous and waits for the owner to place it again. */
  ambiguous: z.boolean(),
  /** Source's own temperature unit when known (used to convert into the house's unit). */
  temperatureUnit: HouseTempUnit.optional(),
});
export type HouseSourceMapping = z.infer<typeof HouseSourceMapping>;

export const HouseSourceSummary = z.object({
  id: HouseSourceId,
  engine: HouseEngineKind,
  connectionId: ConnectionId.nullable(),
  nativeInstanceId: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/)
    .nullable()
    .optional(),
  nativeIntegration: HouseIntegrationId.nullable().optional(),
  name: z.string().min(1).max(120),
  readOnly: z.boolean(),
  answering: z.boolean(),
  downSince: Timestamp.nullable(),
  deviceCount: z.number().int().min(0),
  /** The rooms its devices are in; an older box leaves it out, and the apps then name only the devices. */
  roomCount: z.number().int().min(0).optional(),
  temperatureUnit: HouseTempUnit.default('C'),
});
export type HouseSourceSummary = z.infer<typeof HouseSourceSummary>;

export const HouseSourceDownReason = z.enum(['unreachable', 'auth_revoked']);
export type HouseSourceDownReason = z.infer<typeof HouseSourceDownReason>;

export const HouseSourceNotAnswering = z.object({
  sourceId: HouseSourceId,
  engine: HouseEngineKind,
  connectionId: ConnectionId.nullable(),
  name: z.string().min(1).max(120),
  since: Timestamp,
  /** Why the source stopped answering when known (`auth_revoked` means pair again); older apps ignore it. */
  reason: HouseSourceDownReason.optional(),
});
export type HouseSourceNotAnswering = z.infer<typeof HouseSourceNotAnswering>;

// ---------------------------------------------------------------------------------------------------------------
// Groups, Rooms & Limits
// ---------------------------------------------------------------------------------------------------------------

/** Technical and Unplaced are the only groups that are not room groups. */
export const HouseGroupKind = z.enum(['rooms', 'technical', 'unplaced']);
export type HouseGroupKind = z.infer<typeof HouseGroupKind>;

export const HouseGroup = z.object({
  id: HouseGroupId,
  name: z.string().min(1).max(80),
  kind: HouseGroupKind,
  position: HousePosition,
  externalFloorId: z.string().min(1).max(256).nullable(),
});
export type HouseGroup = z.infer<typeof HouseGroup>;

export const HouseRoom = z.object({
  id: HouseRoomId,
  groupId: HouseGroupId,
  name: z.string().min(1).max(80),
  icon: z.string().min(1).max(40).nullable(),
  position: HousePosition,
  externalAreaId: z.string().min(1).max(256).nullable(),
});
export type HouseRoom = z.infer<typeof HouseRoom>;

export const HouseDevicePlacement = z.enum(['room', 'technical', 'unplaced']);
export type HouseDevicePlacement = z.infer<typeof HouseDevicePlacement>;

export const HouseDeviceClass = z.enum(['everyday', 'door', 'owner']);
export type HouseDeviceClass = z.infer<typeof HouseDeviceClass>;

export const HouseClimateLimits = z
  .object({
    minTemp: z.number().min(-40).max(150).nullable(),
    maxTemp: z.number().min(-40).max(150).nullable(),
    /** Unit these limits were set in; stored unchanged and converted only where used. */
    unit: HouseTempUnit,
  })
  .refine((v) => v.minTemp === null || v.maxTemp === null || v.minTemp <= v.maxTemp, {
    message: 'Minimum temperature must not exceed maximum temperature.',
  });
export type HouseClimateLimits = z.infer<typeof HouseClimateLimits>;

// ---------------------------------------------------------------------------------------------------------------
// House Spot & Presence
// ---------------------------------------------------------------------------------------------------------------

export const HOUSE_SPOT_RADIUS_MIN_M = 50;
export const HOUSE_SPOT_RADIUS_MAX_M = 2000;
export const HOUSE_SPOT_RADIUS_DEFAULT_M = 150;

/**
 * The house's own spot and geofence radius set by the owner in House settings (separate from the burrow's
 * rounded weather town). Only the house's circle is stored; no person's coordinates are ever sent or stored.
 */
export const HouseSpot = z.object({
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
  radiusM: z.number().int().min(HOUSE_SPOT_RADIUS_MIN_M).max(HOUSE_SPOT_RADIUS_MAX_M),
  label: z.string().trim().min(1).max(120).nullable().optional(),
});
export type HouseSpot = z.infer<typeof HouseSpot>;

export const HousePresenceReportState = z.enum(['home', 'away']);
export type HousePresenceReportState = z.infer<typeof HousePresenceReportState>;

export const HousePresenceStatus = z.enum(['home', 'away', 'unknown', 'not_sharing']);
export type HousePresenceStatus = z.infer<typeof HousePresenceStatus>;

export const HousePresenceUnknownReason = z.enum(['no_report', 'stale', 'background_denied']);
export type HousePresenceUnknownReason = z.infer<typeof HousePresenceUnknownReason>;

/** One person's presence as shown in House People to viewers with `see` (never on room screens). */
export const HousePersonPresence = z.object({
  principalId: PrincipalId,
  name: z.string().min(1).max(120),
  shortName: z.string().min(1).max(80).nullable().optional(),
  status: HousePresenceStatus,
  /** When the person's phone last reported Home or Away; null when not sharing or never reported. */
  seenAt: Timestamp.nullable(),
  /** When the reported state last flipped between Home and Away. */
  since: Timestamp.nullable(),
  /** Why status is `unknown`, when applicable. */
  unknownReason: HousePresenceUnknownReason.nullable().optional(),
});
export type HousePersonPresence = z.infer<typeof HousePersonPresence>;

/** The viewer's own presence settings and current status (for Settings → House / Presence). */
export const HouseMyPresence = z.object({
  sharing: z.boolean(),
  status: HousePresenceStatus,
  seenAt: Timestamp.nullable(),
  since: Timestamp.nullable(),
  backgroundAllowed: z.boolean(),
  unknownReason: HousePresenceUnknownReason.nullable().optional(),
});
export type HouseMyPresence = z.infer<typeof HouseMyPresence>;

/** Server-side presence row fed into `HouseSnapshot` before projection. */
export const HousePresenceSnapshotEntry = z.object({
  principalId: PrincipalId,
  name: z.string().min(1).max(120),
  shortName: z.string().min(1).max(80).nullable().optional(),
  sharing: z.boolean(),
  reportedState: HousePresenceReportState.nullable(),
  reportedAt: Timestamp.nullable(),
  stateChangedAt: Timestamp.nullable(),
  backgroundAllowed: z.boolean(),
});
export type HousePresenceSnapshotEntry = z.infer<typeof HousePresenceSnapshotEntry>;

// ---------------------------------------------------------------------------------------------------------------
// Cold-storage watches & House Alerts
// ---------------------------------------------------------------------------------------------------------------

export const HouseColdWatchKind = z.enum(['freezer', 'fridge']);
export type HouseColdWatchKind = z.infer<typeof HouseColdWatchKind>;

export const HOUSE_COLD_WATCH_MIN_C = -40;
export const HOUSE_COLD_WATCH_MAX_C = 40;

/** Owner-marked freezer or fridge temperature sensor with its upper alert limit (validated in °C). */
export const HouseColdWatch = z
  .object({
    kind: HouseColdWatchKind,
    /** Upper temperature limit above which the freezer or fridge is considered warm. */
    maxTemp: z.number().finite(),
    unit: HouseTempUnit,
  })
  .superRefine((val, ctx) => {
    const tempC = val.unit === 'F' ? ((val.maxTemp - 32) * 5) / 9 : val.maxTemp;
    if (tempC < HOUSE_COLD_WATCH_MIN_C || tempC > HOUSE_COLD_WATCH_MAX_C) {
      ctx.addIssue({
        code: 'custom',
        path: ['maxTemp'],
        message: `Temperature limit must be between ${HOUSE_COLD_WATCH_MIN_C}°C and ${HOUSE_COLD_WATCH_MAX_C}°C.`,
      });
    }
  });
export type HouseColdWatch = z.infer<typeof HouseColdWatch>;

export const HOUSE_WATCH_CHECK_IDS = [
  'house.leak',
  'house.smoke',
  'house.carbon_monoxide',
  'house.gas_heat',
  'house.cold_warm',
  'house.source_down',
  'house.low_battery',
  'house.device_offline',
  'house.door_open',
  'house.warning',
] as const;
export const HouseWatchCheckId = z.enum(HOUSE_WATCH_CHECK_IDS);
export type HouseWatchCheckId = z.infer<typeof HouseWatchCheckId>;

export const HouseAlertTone = z.enum(['bad', 'warn']);
export type HouseAlertTone = z.infer<typeof HouseAlertTone>;

export const HouseGasHeatHazard = z.enum(['gas', 'heat']);
export type HouseGasHeatHazard = z.infer<typeof HouseGasHeatHazard>;

/** Structured active house alert projected for viewers with `alerts` (phrased in EN / NL by apps and pushes). */
export const HouseAlert = z.object({
  /** Stable identifier across refreshes (`${check}:${subjectId}`). */
  id: z.string().min(1).max(240),
  check: HouseWatchCheckId,
  subjectId: z.string().min(1).max(160),
  subjectName: z.string().min(1).max(120),
  tone: HouseAlertTone,
  /** True for life-safety alerts (water leak, smoke, carbon monoxide, gas/heat) that bypass quiet hours. */
  urgent: z.boolean(),
  roomId: HouseRoomId.nullable(),
  roomName: z.string().max(80).nullable(),
  deviceId: HouseDeviceId.nullable(),
  capabilityId: HouseCapabilityId.nullable(),
  sourceId: HouseSourceId.nullable(),
  since: Timestamp.nullable(),
  temperature: z.number().nullable().optional(),
  limitTemp: z.number().nullable().optional(),
  tempUnit: HouseTempUnit.nullable().optional(),
  coldKind: HouseColdWatchKind.nullable().optional(),
  hazard: HouseGasHeatHazard.nullable().optional(),
  batteryPct: z.number().min(0).max(100).nullable().optional(),
  /** True when this open alert's sensor or source is currently not answering (reading unknown). */
  sensorUnavailable: z.boolean().optional(),
});
export type HouseAlert = z.infer<typeof HouseAlert>;

// ---------------------------------------------------------------------------------------------------------------
// Camera Stills
// ---------------------------------------------------------------------------------------------------------------

export const HOUSE_IMAGE_DEFAULT_SIDE = 480;
export const HOUSE_IMAGE_MAX_SIDE = 1280;
/** Upper bound on base64 payload size (~3.3 MiB binary) transferred via session export stream. */
export const HOUSE_IMAGE_MAX_BASE64 = 4_500_000;

export const HouseCameraImage = z.object({
  capabilityId: HouseCapabilityId,
  deviceId: HouseDeviceId,
  contentType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  /** Base64-encoded resized camera still. */
  data: z.string().min(1).max(HOUSE_IMAGE_MAX_BASE64),
  etag: z.string().min(1).max(64),
  takenAt: Timestamp,
});
export type HouseCameraImage = z.infer<typeof HouseCameraImage>;

// ---------------------------------------------------------------------------------------------------------------
// Capabilities, Doors, Causes & State
// ---------------------------------------------------------------------------------------------------------------

export const HOUSE_CAPABILITY_KINDS = [
  'light',
  'switch',
  'fan',
  'cover',
  'climate',
  'lock',
  'alarm',
  'valve',
  'sensor',
  'binary',
  'camera',
  'media',
  'energy',
  'button',
  'scene',
] as const;
export const HouseCapabilityKind = z.enum(HOUSE_CAPABILITY_KINDS);
export type HouseCapabilityKind = z.infer<typeof HouseCapabilityKind>;

export const HouseDoorKind = z.enum(['lock', 'cover', 'pulse', 'alarm']);
export type HouseDoorKind = z.infer<typeof HouseDoorKind>;

export const HouseDoorActionKind = z.enum([
  'lock',
  'unlock',
  'open',
  'close',
  'stop',
  'arm_home',
  'arm_away',
  'arm_night',
  'disarm',
]);
export type HouseDoorActionKind = z.infer<typeof HouseDoorActionKind>;

export const HouseDoorAction = z.object({
  kind: HouseDoorActionKind,
  /** True for opening, unlocking and disarming: apps ask before sending. */
  asksFirst: z.boolean(),
});
export type HouseDoorAction = z.infer<typeof HouseDoorAction>;

export const HouseCause = z.object({
  kind: z.enum(['whombat', 'ha_user', 'automation', 'unknown']),
  since: Timestamp,
  olderThanDay: z.boolean(),
  byName: z.string().min(1).max(120).nullable(),
  automationName: z.string().min(1).max(160).nullable(),
  actionId: HouseActionId.nullable(),
});
export type HouseCause = z.infer<typeof HouseCause>;

/** Home Assistant's state classes: a reading that goes up and down, or a counter. */
export const HouseStateClass = z.enum(['measurement', 'total', 'total_increasing']);
export type HouseStateClass = z.infer<typeof HouseStateClass>;

export const HouseCapabilityMeta = z.object({
  deviceClass: z.string().max(64).nullable().default(null),
  unit: z.string().max(32).nullable().default(null),
  min: z.number().nullable().default(null),
  max: z.number().nullable().default(null),
  step: z.number().positive().nullable().default(null),
  supportsBrightness: z.boolean().optional(),
  supportsColorTemp: z.boolean().optional(),
  supportsColor: z.boolean().optional(),
  supportsWhite: z.boolean().optional(),
  minColorTempK: z.number().int().positive().nullable().optional(),
  maxColorTempK: z.number().int().positive().nullable().optional(),
  supportsPosition: z.boolean().optional(),
  supportsTilt: z.boolean().optional(),
  supportsStop: z.boolean().optional(),
  hvacModes: z.array(z.string().max(40)).optional(),
  mediaSources: z.array(z.string().min(1).max(120)).max(64).optional(),
  needsCode: z.boolean().optional(),
  /** True when an alarm capability supports arming in night mode (`arm_night`). */
  supportsArmNight: z.boolean().optional(),
  /** True when this capability is Whombat's own built-in house alarm mode. */
  isWhombatAlarm: z.boolean().optional(),
  doorKind: HouseDoorKind.nullable().optional(),
  pairedContactId: HouseCapabilityId.nullable().optional(),
  haDomain: z.string().max(48).nullable().optional(),
  /** True for the primary readings shown on a room or technical card; false for More detail only. */
  matter: z.boolean().optional(),
  /** Home Assistant's entity category (`config`, `diagnostic`): a setting or readout, never a door control. */
  entityCategory: z.string().max(32).nullable().optional(),
  isContact: z.boolean().optional(),
  /** Kept for stored data and older apps; nothing waits for the owner's mark, so it is never true. */
  needsClass: z.boolean().optional(),
  /** Options for select-style owner settings. */
  options: z.array(z.string().max(120)).optional(),
  /**
   * Home Assistant's `unique_id` of a bridged entity: built by its integration from the device's own ids (a Shelly's
   * `…-switch:0`), so it tells two channels of one device apart when the device moves. Never sent to the apps.
   */
  haUniqueId: z.string().max(255).nullable().optional(),
  /** The Home Assistant integration that made a bridged entity (its registry `platform`, such as `knx`). Never sent to the apps. */
  haPlatform: z.string().max(64).nullable().optional(),
  /** Key for a reading Whombat named itself (such as Victron flow and GX readings). */
  nameKey: HouseNameKey.nullable().optional(),
  /** Optional number beside `nameKey` (such as AC input 1 or 2). */
  nameNumber: HouseNameNumber.nullable().optional(),
  /** Optional AC phase beside `nameKey` (`L1`, `L2`, or `L3`). */
  phase: HousePhase.nullable().optional(),
  /** Owner-marked freezer or fridge temperature watch on this sensor capability. */
  coldWatch: HouseColdWatch.nullable().optional(),
  /** Home Assistant's `state_class` of a reading: the readings Home Assistant keeps long-term statistics for. */
  stateClass: HouseStateClass.nullable().optional(),
  /** A diagnostic or configuration reading (battery level, signal strength, link quality): House keeps no history. */
  diagnostic: z.boolean().optional(),
});
export type HouseCapabilityMeta = z.infer<typeof HouseCapabilityMeta>;

export const HouseCoverState = z.enum(['open', 'opening', 'closed', 'closing', 'stopped', 'unknown']);
export type HouseCoverState = z.infer<typeof HouseCoverState>;

export const HouseLockState = z.enum(['locked', 'unlocked', 'locking', 'unlocking', 'jammed', 'unknown']);
export type HouseLockState = z.infer<typeof HouseLockState>;

export const HouseEnergyDirection = z.enum(['import', 'export', 'idle']);
export type HouseEnergyDirection = z.infer<typeof HouseEnergyDirection>;

export const HouseRgb = z.tuple([
  z.number().int().min(0).max(255),
  z.number().int().min(0).max(255),
  z.number().int().min(0).max(255),
]);
export type HouseRgb = z.infer<typeof HouseRgb>;

/** White channel level (0–255) paired with an RGB colour for RGBW lights. */
export const HouseWhite = z.number().int().min(0).max(255);
export type HouseWhite = z.infer<typeof HouseWhite>;

export const HouseAlarmArmedMode = z.enum(['armed_home', 'armed_away', 'armed_night']);
export type HouseAlarmArmedMode = z.infer<typeof HouseAlarmArmedMode>;

export const HouseAlarmState = z.enum([
  'disarmed',
  'arming',
  'armed_home',
  'armed_away',
  'armed_night',
  'pending',
  'triggered',
]);
export type HouseAlarmState = z.infer<typeof HouseAlarmState>;

export const HouseCapabilityState = z.object({
  available: z.boolean(),
  stale: z.boolean().default(false),
  lastChanged: Timestamp.nullable().default(null),
  on: z.boolean().nullable().optional(),
  brightness: z.number().min(0).max(100).nullable().optional(),
  colorTempK: z.number().int().positive().nullable().optional(),
  rgb: HouseRgb.nullable().optional(),
  white: HouseWhite.nullable().optional(),
  position: z.number().min(0).max(100).nullable().optional(),
  tilt: z.number().min(0).max(100).nullable().optional(),
  coverState: HouseCoverState.nullable().optional(),
  temperature: z.number().nullable().optional(),
  targetTemp: z.number().nullable().optional(),
  hvacMode: z.string().max(40).nullable().optional(),
  hvacAction: z.string().max(40).nullable().optional(),
  lockState: HouseLockState.nullable().optional(),
  alarmState: z.string().max(40).nullable().optional(),
  /** Target armed mode while in `arming` (or prior armed mode while `pending`/`triggered`). */
  alarmTargetMode: HouseAlarmArmedMode.nullable().optional(),
  /** Deadline timestamp while `arming` (exit delay), `pending` (entry delay), or `triggered`. */
  alarmDeadlineAt: Timestamp.nullable().optional(),
  /** Names of sensors open at arming that are bypassed until they close. */
  alarmBypassedNames: z.array(z.string().max(120)).max(32).optional(),
  /** Name of the sensor that tripped the current `pending` or `triggered` sequence. */
  alarmTriggerSensor: z.string().max(120).nullable().optional(),
  /** Room name of the sensor that tripped the current `pending` or `triggered` sequence. */
  alarmTriggerRoom: z.string().max(80).nullable().optional(),
  contactOpen: z.boolean().nullable().optional(),
  value: z
    .union([z.number(), z.string().max(200), z.boolean()])
    .nullable()
    .optional(),
  unit: z.string().max(32).nullable().optional(),
  powerW: z.number().nullable().optional(),
  energyKwh: z.number().nullable().optional(),
  direction: HouseEnergyDirection.nullable().optional(),
  mediaTitle: z.string().max(160).nullable().optional(),
  mediaArtist: z.string().max(160).nullable().optional(),
  mediaState: z.string().max(40).nullable().optional(),
  mediaSource: z.string().max(120).nullable().optional(),
  volume: z.number().min(0).max(100).nullable().optional(),
  muted: z.boolean().nullable().optional(),
  /** When a button capability was last pressed (structured timestamp, never raw text). */
  lastPressedAt: Timestamp.nullable().optional(),
  cause: HouseCause.nullable().optional(),
});
export type HouseCapabilityState = z.infer<typeof HouseCapabilityState>;

/** Full capability as assembled on the server before viewer projection. */
export const HouseCapability = z.object({
  id: HouseCapabilityId,
  deviceId: HouseDeviceId,
  kind: HouseCapabilityKind,
  name: z.string().min(1).max(120),
  available: z.boolean(),
  readOnly: z.boolean(),
  seenWith: HouseCapabilityGate,
  /** Extra permission gates that must also be satisfied alongside `seenWith` (e.g. `technical` on a Technical door). */
  alsoSeenWith: z.array(HouseCapabilityGate).optional(),
  actedWith: HouseCapabilityGate,
  /** For climate capabilities, changing the mode is separate from changing the target temperature. */
  modeActedWith: HouseCapabilityGate.optional(),
  meta: HouseCapabilityMeta,
  source: HouseSourceMapping,
  state: HouseCapabilityState,
});
export type HouseCapability = z.infer<typeof HouseCapability>;

/** Projected capability returned to a viewer: only what they may see, with action flags resolved. */
export const ProjectedHouseCapability = z.object({
  id: HouseCapabilityId,
  kind: HouseCapabilityKind,
  name: z.string().min(1).max(120),
  nameKey: HouseNameKey.optional(),
  nameNumber: HouseNameNumber.optional(),
  phase: HousePhase.optional(),
  available: z.boolean(),
  readOnly: z.boolean(),
  canAct: z.boolean(),
  canActMode: z.boolean().optional(),
  /** Effective target temperature limits for this viewer on a climate capability. */
  climateLimits: HouseClimateLimits.nullable().optional(),
  doorActions: z.array(HouseDoorAction).optional(),
  meta: HouseCapabilityMeta,
  state: HouseCapabilityState,
});
export type ProjectedHouseCapability = z.infer<typeof ProjectedHouseCapability>;

/** Full device as assembled on the server before viewer projection. */
export const HouseDevice = z.object({
  id: HouseDeviceId,
  placement: HouseDevicePlacement,
  roomId: HouseRoomId.nullable(),
  position: HousePosition.optional(),
  name: z.string().min(1).max(120),
  nameKey: HouseNameKey.nullable().optional(),
  nameNumber: HouseNameNumber.nullable().optional(),
  deviceClass: HouseDeviceClass,
  ownerSetClass: z.boolean(),
  hidden: z.boolean(),
  available: z.boolean(),
  stale: z.boolean(),
  ambiguous: z.boolean(),
  missingSince: Timestamp.nullable(),
  gone: z.boolean(),
  climateLimits: HouseClimateLimits.nullable(),
  source: HouseSourceMapping,
  capabilities: z.array(HouseCapability),
});
export type HouseDevice = z.infer<typeof HouseDevice>;

/** Projected device returned in a room sheet or device detail. */
export const ProjectedHouseDevice = z.object({
  id: HouseDeviceId,
  placement: HouseDevicePlacement,
  roomId: HouseRoomId.nullable(),
  name: z.string().min(1).max(120),
  nameKey: HouseNameKey.optional(),
  nameNumber: HouseNameNumber.optional(),
  /** Omitted for viewers who may not see a device's inferred door/owner class. */
  deviceClass: HouseDeviceClass.optional(),
  available: z.boolean(),
  stale: z.boolean(),
  capabilities: z.array(ProjectedHouseCapability),
  extraReadingCount: z.number().int().min(0),
});
export type ProjectedHouseDevice = z.infer<typeof ProjectedHouseDevice>;

// ---------------------------------------------------------------------------------------------------------------
// Structured status (phrased by the apps from their EN / NL catalogs)
// ---------------------------------------------------------------------------------------------------------------

export const HouseStatus = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('on'),
    powerW: z.number().optional(),
    since: Timestamp.optional(),
  }),
  z.object({
    kind: z.literal('off'),
    since: Timestamp.optional(),
  }),
  z.object({
    kind: z.literal('power'),
    powerW: z.number(),
    since: Timestamp.optional(),
  }),
  z.object({
    kind: z.literal('energy'),
    energyKwh: z.number(),
  }),
  z.object({
    kind: z.literal('climate'),
    action: z.string().max(40).optional(),
    targetTemp: z.number().optional(),
    temperature: z.number().optional(),
    unit: HouseTempUnit.optional(),
    since: Timestamp.optional(),
  }),
  z.object({
    kind: z.literal('cover'),
    state: HouseCoverState,
    position: z.number().min(0).max(100).optional(),
    since: Timestamp.optional(),
  }),
  z.object({
    kind: z.literal('media'),
    state: z.string().max(40),
    title: z.string().max(160).optional(),
    since: Timestamp.optional(),
  }),
  z.object({
    kind: z.literal('lock'),
    state: HouseLockState,
  }),
  z.object({
    kind: z.literal('contact'),
    open: z.boolean(),
  }),
  z.object({
    kind: z.literal('alarm'),
    state: z.string().max(40),
  }),
  z.object({
    kind: z.literal('alert'),
    active: z.boolean(),
  }),
  z.object({
    kind: z.literal('temperature'),
    value: z.number(),
    unit: HouseTempUnit,
  }),
  z.object({
    kind: z.literal('reading'),
    value: z.number(),
    unit: z.string().max(32).optional(),
  }),
  z.object({
    kind: z.literal('pressed'),
    at: Timestamp,
  }),
  z.object({
    kind: z.literal('text'),
    /** The source's own words (e.g. a sensor state), passed through verbatim. */
    text: z.string().max(200),
    powerW: z.number().optional(),
    since: Timestamp.optional(),
  }),
  z.object({
    kind: z.literal('unavailable'),
  }),
]);
export type HouseStatus = z.infer<typeof HouseStatus>;

// ---------------------------------------------------------------------------------------------------------------
// Scenes & Tiles (For you)
// ---------------------------------------------------------------------------------------------------------------

export const HOUSE_FOR_YOU_MAX = 8;
export const HOUSE_SCENES_MAX = 100;
export const HOUSE_SCENE_ACTIONS_MAX = 60;

export const HouseSceneBuiltIn = z.enum(['all_off']);
export type HouseSceneBuiltIn = z.infer<typeof HouseSceneBuiltIn>;

/**
 * Typed action stored inside a Whombat scene: lights (on with brightness / colour temperature / colour, or off),
 * fans, media, everyday switches, everyday covers (position, tilt, or command), and climate target temperatures
 * (carrying their own unit so a house °C/°F switch never drifts the target).
 */
export const HouseSceneActionCommand = z.discriminatedUnion('kind', [
  z
    .object({
      kind: z.literal('turn_on'),
      brightness: z.number().min(0).max(100).optional(),
      colorTempK: z.number().int().min(1000).max(20000).optional(),
      rgb: HouseRgb.optional(),
      white: HouseWhite.optional(),
    })
    .refine((v) => v.white === undefined || v.rgb !== undefined, {
      message: 'white requires rgb.',
    }),
  z.object({ kind: z.literal('turn_off') }),
  z.object({ kind: z.literal('set_brightness'), brightness: z.number().min(0).max(100) }),
  z.object({ kind: z.literal('set_color_temp'), colorTempK: z.number().int().min(1000).max(20000) }),
  z.object({ kind: z.literal('set_color'), rgb: HouseRgb, white: HouseWhite.optional() }),
  z.object({
    kind: z.literal('set_cover'),
    position: z.number().min(0).max(100).optional(),
    tilt: z.number().min(0).max(100).optional(),
    command: z.enum(['open', 'close', 'stop']).optional(),
  }),
  z.object({
    kind: z.literal('set_temperature'),
    temperature: z.number().min(-40).max(150),
    /** Unit this target was saved in; converted on evaluation and execution. */
    unit: HouseTempUnit.optional(),
  }),
]);
export type HouseSceneActionCommand = z.infer<typeof HouseSceneActionCommand>;

export const HouseSceneAction = z.object({
  deviceId: HouseDeviceId,
  capabilityId: HouseCapabilityId,
  action: HouseSceneActionCommand,
});
export type HouseSceneAction = z.infer<typeof HouseSceneAction>;

export const HouseScene = z.object({
  id: HouseSceneId,
  name: z.string().min(1).max(120),
  roomId: HouseRoomId.nullable(),
  icon: z.string().min(1).max(40).nullable().optional(),
  position: HousePosition.optional(),
  /** Present on built-in scenes such as each room's All off (phrased by apps in EN / NL). */
  builtIn: HouseSceneBuiltIn.optional(),
  /** Actions this scene runs when activated (absent only on legacy snapshot fixtures). */
  actions: z.array(HouseSceneAction).max(HOUSE_SCENE_ACTIONS_MAX).optional(),
  seenWith: HouseCapabilityGate,
  /** Extra permission gates that must also be satisfied alongside `seenWith` (e.g. `technical` on a Technical door). */
  alsoSeenWith: z.array(HouseCapabilityGate).optional(),
  actedWith: HouseCapabilityGate,
});
export type HouseScene = z.infer<typeof HouseScene>;

export const ProjectedHouseSceneAction = z.object({
  deviceId: HouseDeviceId,
  deviceName: z.string().min(1).max(120),
  capabilityId: HouseCapabilityId,
  capabilityKind: HouseCapabilityKind,
  capabilityName: z.string().min(1).max(120),
  action: HouseSceneActionCommand,
});
export type ProjectedHouseSceneAction = z.infer<typeof ProjectedHouseSceneAction>;

/** Compact scene summary carried on the first page of `house.room` (without the full actions list). */
export const HouseRoomSceneSummary = z.object({
  id: HouseSceneId,
  name: z.string().min(1).max(120),
  roomId: HouseRoomId.nullable(),
  roomName: z.string().max(80).nullable(),
  icon: z.string().min(1).max(40).nullable(),
  position: HousePosition,
  builtIn: HouseSceneBuiltIn.optional(),
  actionCount: z.number().int().min(0),
  canAct: z.boolean(),
  stale: z.boolean(),
});
export type HouseRoomSceneSummary = z.infer<typeof HouseRoomSceneSummary>;

/** A scene projected for a viewer (only returned to members who may see and act on every action in it). */
export const ProjectedHouseScene = HouseRoomSceneSummary.extend({
  actions: z.array(ProjectedHouseSceneAction),
});
export type ProjectedHouseScene = z.infer<typeof ProjectedHouseScene>;
/** A pinned tile reference stored per person (at most 8). */
export const HouseTileRef = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('room'), roomId: HouseRoomId }),
  z.object({ kind: z.literal('device'), deviceId: HouseDeviceId }),
  z.object({ kind: z.literal('scene'), sceneId: HouseSceneId }),
  z.object({ kind: z.literal('door'), deviceId: HouseDeviceId, capabilityId: HouseCapabilityId }),
  z.object({ kind: z.literal('technical') }),
]);
export type HouseTileRef = z.infer<typeof HouseTileRef>;

export const HouseTechnicalStatus = z.object({
  deviceId: HouseDeviceId,
  name: z.string().min(1).max(120),
  nameKey: HouseNameKey.optional(),
  nameNumber: HouseNameNumber.optional(),
  status: HouseStatus,
});
export type HouseTechnicalStatus = z.infer<typeof HouseTechnicalStatus>;

/** A projected tile rendered in For you. */
export const HouseTile = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('room'),
    roomId: HouseRoomId,
    name: z.string().min(1).max(80),
    icon: z.string().min(1).max(40).nullable(),
    lightsOn: z.number().int().min(0),
    lightsTotal: z.number().int().min(0),
    temperature: z.number().nullable(),
    tempUnit: HouseTempUnit.nullable(),
    status: HouseStatus.nullable().optional(),
    stale: z.boolean(),
    /** Highest-priority active alert in this room (present only for viewers with `alerts`). */
    alert: HouseAlert.nullable().optional(),
  }),
  z.object({
    kind: z.literal('device'),
    deviceId: HouseDeviceId,
    roomId: HouseRoomId.nullable(),
    roomName: z.string().max(80).nullable(),
    name: z.string().min(1).max(120),
    nameKey: HouseNameKey.optional(),
    nameNumber: HouseNameNumber.optional(),
    capabilityId: HouseCapabilityId,
    capabilityKind: HouseCapabilityKind,
    /** Present when this tile's capability is a door, lock, gate or alarm so apps use `house.door` and ask first. */
    doorKind: HouseDoorKind.nullable().optional(),
    doorActions: z.array(HouseDoorAction).optional(),
    on: z.boolean().nullable(),
    available: z.boolean(),
    stale: z.boolean(),
    canAct: z.boolean(),
    status: HouseStatus.nullable(),
    /** Highest-priority active alert on this device (present only for viewers with `alerts`). */
    alert: HouseAlert.nullable().optional(),
  }),
  z.object({
    kind: z.literal('scene'),
    sceneId: HouseSceneId,
    name: z.string().min(1).max(120),
    roomId: HouseRoomId.nullable().optional(),
    roomName: z.string().max(80).nullable().optional(),
    icon: z.string().min(1).max(40).nullable().optional(),
    builtIn: HouseSceneBuiltIn.optional(),
    actionCount: z.number().int().min(0).optional(),
    canAct: z.boolean(),
    stale: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal('door'),
    deviceId: HouseDeviceId,
    capabilityId: HouseCapabilityId,
    name: z.string().min(1).max(120),
    doorKind: HouseDoorKind,
    open: z.boolean().nullable(),
    locked: z.boolean().nullable(),
    available: z.boolean(),
    stale: z.boolean(),
    canAct: z.boolean(),
    actions: z.array(HouseDoorAction),
    /** Active alert on this door (present only for viewers with `alerts`). */
    alert: HouseAlert.nullable().optional(),
  }),
  z.object({
    kind: z.literal('technical'),
    deviceCount: z.number().int().min(0),
    gridPowerW: z.number().nullable(),
    gridDirection: HouseEnergyDirection.nullable(),
    statuses: z.array(HouseTechnicalStatus).max(6).optional(),
    stale: z.boolean(),
  }),
]);
export type HouseTile = z.infer<typeof HouseTile>;

// ---------------------------------------------------------------------------------------------------------------
// Actions & Action Records
// ---------------------------------------------------------------------------------------------------------------

export const HouseEverydayAction = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('toggle') }),
  z
    .object({
      kind: z.literal('turn_on'),
      brightness: z.number().min(0).max(100).optional(),
      colorTempK: z.number().int().min(1000).max(20000).optional(),
      rgb: HouseRgb.optional(),
      white: HouseWhite.optional(),
    })
    .refine((v) => v.white === undefined || v.rgb !== undefined, {
      message: 'white requires rgb.',
    }),
  z.object({ kind: z.literal('turn_off') }),
  z.object({ kind: z.literal('set_brightness'), brightness: z.number().min(0).max(100) }),
  z.object({ kind: z.literal('set_color_temp'), colorTempK: z.number().int().min(1000).max(20000) }),
  z.object({ kind: z.literal('set_color'), rgb: HouseRgb, white: HouseWhite.optional() }),
  z.object({
    kind: z.literal('set_cover'),
    position: z.number().min(0).max(100).optional(),
    tilt: z.number().min(0).max(100).optional(),
    command: z.enum(['open', 'close', 'stop']).optional(),
  }),
  z.object({
    kind: z.literal('set_temperature'),
    temperature: z.number().min(-40).max(150),
    /** Optional explicit temperature unit; defaults to the house's unit when omitted. */
    unit: HouseTempUnit.optional(),
  }),
  z.object({ kind: z.literal('set_climate_mode'), mode: z.string().min(1).max(40) }),
  z.object({ kind: z.literal('press') }),
  z.object({ kind: z.literal('activate_scene') }),
  z.object({ kind: z.literal('set_value'), value: z.union([z.number(), z.string().max(200)]) }),
  z
    .object({
      kind: z.literal('set_media'),
      command: z.enum(['play', 'pause', 'next', 'previous', 'mute', 'unmute']).optional(),
      volume: z.number().min(0).max(100).optional(),
      source: z.string().trim().min(1).max(120).optional(),
    })
    .refine(
      (v) =>
        Number(v.command !== undefined) + Number(v.volume !== undefined) + Number(v.source !== undefined) ===
        1,
      {
        message: 'Provide exactly one of command, volume, or source.',
      },
    ),
]);
export type HouseEverydayAction = z.infer<typeof HouseEverydayAction>;

export const HouseDoorCommand = z.object({
  kind: z.literal('door'),
  command: HouseDoorActionKind,
});
export type HouseDoorCommand = z.infer<typeof HouseDoorCommand>;

export const HouseActionCommand = z.union([HouseEverydayAction, HouseDoorCommand]);
export type HouseActionCommand = z.infer<typeof HouseActionCommand>;

/** Subset of everyday actions a room screen may run on lights and everyday blinds in its own room. */
export const HouseRoomScreenAction = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('toggle') }),
  z
    .object({
      kind: z.literal('turn_on'),
      brightness: z.number().min(0).max(100).optional(),
      colorTempK: z.number().int().min(1000).max(20000).optional(),
      rgb: HouseRgb.optional(),
      white: HouseWhite.optional(),
    })
    .refine((v) => v.white === undefined || v.rgb !== undefined, {
      message: 'white requires rgb.',
    }),
  z.object({ kind: z.literal('turn_off') }),
  z.object({ kind: z.literal('set_brightness'), brightness: z.number().min(0).max(100) }),
  z.object({ kind: z.literal('set_color_temp'), colorTempK: z.number().int().min(1000).max(20000) }),
  z.object({ kind: z.literal('set_color'), rgb: HouseRgb, white: HouseWhite.optional() }),
  z.object({
    kind: z.literal('set_cover'),
    position: z.number().min(0).max(100).optional(),
    tilt: z.number().min(0).max(100).optional(),
    command: z.enum(['open', 'close', 'stop']).optional(),
  }),
]);
export type HouseRoomScreenAction = z.infer<typeof HouseRoomScreenAction>;

export const HouseActionState = z.enum(['pending', 'done', 'failed', 'not_confirmed']);
export type HouseActionState = z.infer<typeof HouseActionState>;

export const HouseActionOutcome = z.enum(['done', 'failed', 'not_confirmed']);
export type HouseActionOutcome = z.infer<typeof HouseActionOutcome>;

export const HOUSE_ACTION_ERROR_CODES = [
  'not_reached',
  'not_answering',
  'refused',
  'out_of_range',
  'not_allowed',
  'unsupported',
  'needs_code',
  'unavailable',
  'unknown_state',
  'no_entity',
  'source_changed',
  'target_changed',
  'not_confirmed',
  'restarted',
  'no_engine',
  'read_only',
  'busy',
  'failed',
] as const;
export const HouseActionErrorCode = z.enum(HOUSE_ACTION_ERROR_CODES);
export type HouseActionErrorCode = z.infer<typeof HouseActionErrorCode>;

export const HouseActionRecord = z.object({
  id: HouseActionId,
  houseId: HouseId,
  requestId: z.string().max(128).nullable(),
  op: z.enum(['house.act', 'house.door', 'house.scene.run', 'screen.house.act']),
  sceneId: HouseSceneId.nullable().optional(),
  actorId: PrincipalId,
  deviceId: HouseDeviceId,
  capabilityId: HouseCapabilityId,
  action: HouseActionCommand,
  sourceId: HouseSourceId,
  state: HouseActionState,
  haContextId: z.string().max(128).nullable(),
  errorCode: HouseActionErrorCode.nullable(),
  /** Source's own refusal text (e.g. Home Assistant's error message), shown under More detail. */
  detail: z.string().max(300).nullable(),
  createdAt: Timestamp,
  settledAt: Timestamp.nullable(),
});
export type HouseActionRecord = z.infer<typeof HouseActionRecord>;

/** Sensor left out when arming Whombat's alarm mode (rejoins automatically once it reports closed). */
export const HouseActionBypassedSensor = z.object({
  deviceId: HouseDeviceId,
  capabilityId: HouseCapabilityId,
  name: z.string().min(1).max(120),
  roomName: z.string().max(80).nullable(),
  /** `open` (also when absent): left out until it closes; `offline`: not reporting, still watched. */
  reason: z.enum(['open', 'offline']).optional(),
});
export type HouseActionBypassedSensor = z.infer<typeof HouseActionBypassedSensor>;

/** Receipt payload for `house.act` and `house.door`: outcome, action id and structured error code only. */
export const HouseActionResult = z.object({
  actionId: HouseActionId,
  outcome: HouseActionOutcome,
  errorCode: HouseActionErrorCode.nullable().optional(),
  /** Optional refusal text returned by the source itself (shown under More detail). */
  detail: z.string().max(300).nullable().optional(),
  /** Present on `house.door` alarm arming when sensors were open or silent and left out until they close. */
  bypassedSensors: z.array(HouseActionBypassedSensor).max(128).optional(),
});
export type HouseActionResult = z.infer<typeof HouseActionResult>;

export const HouseSceneRunOutcome = z.enum(['done', 'partial', 'failed', 'not_confirmed']);
export type HouseSceneRunOutcome = z.infer<typeof HouseSceneRunOutcome>;

export const HouseSceneActionOutcome = z.object({
  actionId: HouseActionId,
  deviceId: HouseDeviceId,
  capabilityId: HouseCapabilityId,
  outcome: HouseActionOutcome,
  errorCode: HouseActionErrorCode.nullable().optional(),
  detail: z.string().max(300).nullable().optional(),
});
export type HouseSceneActionOutcome = z.infer<typeof HouseSceneActionOutcome>;

/** Receipt payload for `house.scene.run`: outcome and per-action records only, never device state. */
export const HouseSceneRunResult = z.object({
  sceneId: HouseSceneId,
  outcome: HouseSceneRunOutcome,
  results: z.array(HouseSceneActionOutcome),
});
export type HouseSceneRunResult = z.infer<typeof HouseSceneRunResult>;

// ---------------------------------------------------------------------------------------------------------------
// Overview, Room, Device, People Mapping & Live Frames
// ---------------------------------------------------------------------------------------------------------------

export const HouseReadingSummary = z.object({
  capabilityId: HouseCapabilityId,
  kind: HouseCapabilityKind,
  name: z.string().min(1).max(120),
  nameKey: HouseNameKey.optional(),
  nameNumber: HouseNameNumber.optional(),
  phase: HousePhase.optional(),
  deviceClass: z.string().max(64).nullable(),
  value: z.union([z.number(), z.string().max(200), z.boolean()]).nullable(),
  unit: z.string().max(32).nullable(),
  available: z.boolean(),
  stale: z.boolean(),
});
export type HouseReadingSummary = z.infer<typeof HouseReadingSummary>;

export const HouseSummaryLine = z.object({
  lightsOn: z.number().int().min(0),
  lightsTotal: z.number().int().min(0),
  insideTemp: z
    .object({
      value: z.number(),
      unit: HouseTempUnit,
      stale: z.boolean(),
    })
    .nullable(),
  outsideWeather: z
    .object({
      temp: z.number(),
      unit: HouseTempUnit,
      condition: z.string().max(80),
      source: z.enum(['whombat', 'homeassistant']),
      /** WMO Beaufort wind force (0–12) when reported by the weather source. */
      windBft: z.number().int().min(0).max(12).nullable().optional(),
    })
    .nullable(),
  /** Present only when the viewer holds `technical`. */
  gridPower: z
    .object({
      watts: z.number(),
      direction: HouseEnergyDirection,
      stale: z.boolean(),
    })
    .nullable(),
  /** Present only when the viewer holds `alerts`. */
  needsLookCount: z.number().int().min(0).nullable(),
});
export type HouseSummaryLine = z.infer<typeof HouseSummaryLine>;

export const HouseRoomSummary = z.object({
  id: HouseRoomId,
  groupId: HouseGroupId,
  name: z.string().min(1).max(80),
  icon: z.string().min(1).max(40).nullable(),
  position: HousePosition,
  lightsOn: z.number().int().min(0),
  lightsTotal: z.number().int().min(0),
  temperature: z.number().nullable(),
  tempUnit: HouseTempUnit.nullable(),
  humidity: z.number().nullable(),
  /** Structured status from the room's main non-light state when the room has no lights. */
  status: HouseStatus.nullable().optional(),
  deviceCount: z.number().int().min(0),
  stale: z.boolean(),
  /** Active alerts inside this room (present only for viewers with `alerts`). */
  alerts: z.array(HouseAlert).optional(),
});
export type HouseRoomSummary = z.infer<typeof HouseRoomSummary>;

export const HouseOverviewGroup = z.object({
  id: HouseGroupId,
  name: z.string().min(1).max(80),
  position: HousePosition,
  rooms: z.array(HouseRoomSummary),
});
export type HouseOverviewGroup = z.infer<typeof HouseOverviewGroup>;

export const HouseDoorSummary = z.object({
  deviceId: HouseDeviceId,
  capabilityId: HouseCapabilityId,
  roomId: HouseRoomId.nullable(),
  roomName: z.string().max(80).nullable(),
  name: z.string().min(1).max(120),
  doorKind: HouseDoorKind,
  open: z.boolean().nullable(),
  locked: z.boolean().nullable(),
  alarmState: z.string().max(40).nullable(),
  alarmTargetMode: HouseAlarmArmedMode.nullable().optional(),
  alarmDeadlineAt: Timestamp.nullable().optional(),
  alarmBypassedNames: z.array(z.string().max(120)).max(32).optional(),
  alarmTriggerSensor: z.string().max(120).nullable().optional(),
  alarmTriggerRoom: z.string().max(80).nullable().optional(),
  isWhombatAlarm: z.boolean().optional(),
  needsCode: z.boolean(),
  available: z.boolean(),
  stale: z.boolean(),
  canAct: z.boolean(),
  actions: z.array(HouseDoorAction),
});
export type HouseDoorSummary = z.infer<typeof HouseDoorSummary>;

export const HouseTechnicalDevice = z.object({
  deviceId: HouseDeviceId,
  name: z.string().min(1).max(120),
  nameKey: HouseNameKey.optional(),
  nameNumber: HouseNameNumber.optional(),
  engine: HouseEngineKind,
  available: z.boolean(),
  stale: z.boolean(),
  status: HouseStatus.nullable().optional(),
  readings: z.array(HouseReadingSummary),
  extraReadingCount: z.number().int().min(0),
});
export type HouseTechnicalDevice = z.infer<typeof HouseTechnicalDevice>;

/** The name Whombat gives every house's Technical group at setup; any other name is the house's own. */
export const HOUSE_TECHNICAL_GROUP_NAME = 'Technical';

export const HouseOverview = z.object({
  houseId: HouseId,
  name: z.string().min(1).max(80),
  revision: z.number().int().min(1),
  /** Monotonic per-house live version for merging live `house.update` frames without cancelling reads. */
  liveVersion: HouseLiveVersion,
  /** Server process start identifier; clients clear version stores when it changes. */
  serverStartId: HouseServerStartId,
  temperatureUnit: HouseTempUnit.optional(),
  summary: HouseSummaryLine,
  forYou: z.array(HouseTile),
  groups: z.array(HouseOverviewGroup),
  /** Null when the viewer does not hold `doors`. */
  doors: z.array(HouseDoorSummary).nullable(),
  /** Null when the viewer does not hold `technical`. */
  technical: z.array(HouseTechnicalDevice).nullable(),
  /** People presence (visible to viewers with `see`, never sent to room screens). */
  people: z.array(HousePersonPresence).optional(),
  /** Active house alerts visible to this viewer; null when the viewer does not hold `alerts`. */
  alerts: z.array(HouseAlert).nullable().optional(),
  /**
   * The house's own name for its Technical group, which the Technical tile, sheet and picker show (else its one
   * Technical device's name, from `technical`; see `houseTechnicalName`). Null when the group keeps the name Whombat
   * gives it at setup or the viewer does not hold `technical`.
   */
  technicalGroupName: z.string().min(1).max(120).nullable().optional(),
  sourcesNotAnswering: z.array(HouseSourceNotAnswering),
});
export type HouseOverview = z.infer<typeof HouseOverview>;

export const HouseRoomDetail = z.object({
  houseId: HouseId,
  /** Monotonic per-house live version for merging live `house.update` frames without cancelling reads. */
  liveVersion: HouseLiveVersion,
  /** Server process start identifier; clients clear version stores when it changes. */
  serverStartId: HouseServerStartId,
  room: HouseRoomSummary,
  devices: z.array(ProjectedHouseDevice),
  totalDevices: z.number().int().min(0).optional(),
  nextCursor: Cursor.nullable().optional(),
  /** Compact room scene summaries visible to this viewer on the first page (including built-in All off). */
  scenes: z.array(HouseRoomSceneSummary).optional(),
  /** Active alerts in this room; null when the viewer does not hold `alerts`. */
  alerts: z.array(HouseAlert).nullable().optional(),
  sourcesNotAnswering: z.array(HouseSourceNotAnswering),
});
export type HouseRoomDetail = z.infer<typeof HouseRoomDetail>;

/** Compact watched-room patch carried inside a `house.update` live frame. */
export const HouseWatchedRoomUpdate = z.object({
  room: HouseRoomSummary,
  /** Changed devices in the watched room (wherever they sit across pages). */
  devices: z.array(ProjectedHouseDevice),
  /** Sources not answering behind visible devices of this watched room, included when changed. */
  sourcesNotAnswering: z.array(HouseSourceNotAnswering).optional(),
});
export type HouseWatchedRoomUpdate = z.infer<typeof HouseWatchedRoomUpdate>;

/**
 * Shown on a Home Assistant device's detail screen and inventory row only when an unambiguous
 * hardware/protocol identifier match exists against a running native integration.
 */
export const HouseDeviceMoveOffer = z.object({
  haSourceId: HouseSourceId,
  nativeSourceId: HouseSourceId,
  nativeIntegration: HouseIntegrationId,
  nativeDeviceKey: z.string().min(1).max(200),
  nativeDeviceName: z.string().min(1).max(120),
  sharing: HouseIntegrationSharing,
  scope: z.enum(['device', 'integration']),
  activeMoveId: HouseMoveId.nullable(),
});
export type HouseDeviceMoveOffer = z.infer<typeof HouseDeviceMoveOffer>;

export const HouseDeviceDetail = z.object({
  houseId: HouseId,
  /** Monotonic per-house live version for merging live `house.update` frames without cancelling reads. */
  liveVersion: HouseLiveVersion,
  /** Server process start identifier; clients clear version stores when it changes. */
  serverStartId: HouseServerStartId,
  device: ProjectedHouseDevice,
  allReadings: z.array(ProjectedHouseCapability),
  totalReadings: z.number().int().min(0),
  nextCursor: Cursor.nullable(),
  /** Active alerts on this device; null when the viewer does not hold `alerts`. */
  alerts: z.array(HouseAlert).nullable().optional(),
  sourcesNotAnswering: z.array(HouseSourceNotAnswering),
  /** Present for owners when this Home Assistant device has an unambiguous native match. */
  moveOffer: HouseDeviceMoveOffer.nullable().optional(),
});
export type HouseDeviceDetail = z.infer<typeof HouseDeviceDetail>;

export const HousePersonMapping = z.object({
  id: HousePersonMapId,
  sourceId: HouseSourceId,
  haUserId: z.string().min(1).max(128),
  haPersonEntityId: z.string().max(256).nullable(),
  haName: z.string().min(1).max(120),
  principalId: PrincipalId.nullable(),
  confirmed: z.boolean(),
});
export type HousePersonMapping = z.infer<typeof HousePersonMapping>;

export const HouseSnapshot = z.object({
  houseId: HouseId,
  name: z.string().min(1).max(80),
  revision: z.number().int().min(1),
  liveVersion: HouseLiveVersion.optional(),
  serverStartId: HouseServerStartId.optional(),
  temperatureUnit: HouseTempUnit.optional(),
  timeZone: z.string().min(1).max(64).optional(),
  climateLimits: HouseClimateLimits.nullable(),
  insideSensorIds: z.array(HouseCapabilityId),
  groups: z.array(HouseGroup),
  rooms: z.array(HouseRoom),
  devices: z.array(HouseDevice),
  scenes: z.array(HouseScene),
  outsideWeather: HouseSummaryLine.shape.outsideWeather,
  gridPower: HouseSummaryLine.shape.gridPower,
  needsLookCount: z.number().int().min(0),
  /** People presence rows assembled on the server (no coordinates). */
  people: z.array(HousePresenceSnapshotEntry).optional(),
  /** Active house alerts after What Whombat watches / quiet filtering. */
  alerts: z.array(HouseAlert).optional(),
  /** Server clock timestamp used for 12-hour presence staleness calculation during projection. */
  now: Timestamp.optional(),
  /** Enabled source ids currently attached to this house (used for alert resolution checks). */
  sourceIds: z.array(HouseSourceId).optional(),
  /** Sources still awaiting their first connect/read since server start (readings unknown, not down). */
  startingSourceIds: z.array(HouseSourceId).optional(),
  sourcesNotAnswering: z.array(HouseSourceNotAnswering),
});
export type HouseSnapshot = z.infer<typeof HouseSnapshot>;

// ---------------------------------------------------------------------------------------------------------------
// Room screens
// ---------------------------------------------------------------------------------------------------------------

export const HOUSE_ROOM_SCREENS_MAX = 16;
/** Doors, gates and locks the owner may put on one room screen. */
export const HOUSE_ROOM_SCREEN_DOORS_MAX = 12;
/** Whole-house scenes the owner may put on one room screen. */
export const HOUSE_ROOM_SCREEN_SCENES_MAX = 8;
/** Calendar events a room screen shows at most: the next ones today and tomorrow. */
export const HOUSE_ROOM_SCREEN_EVENTS_MAX = 6;

/** What a room screen may do to a door the owner put on it: never arm or disarm an alarm, never with a code. */
export const HOUSE_ROOM_SCREEN_DOOR_COMMANDS = ['lock', 'unlock', 'open', 'close', 'stop'] as const;
export const HouseRoomScreenDoorCommand = z.enum(HOUSE_ROOM_SCREEN_DOOR_COMMANDS);
export type HouseRoomScreenDoorCommand = z.infer<typeof HouseRoomScreenDoorCommand>;

/** Door commands the screen asks about on screen first, and sends only with `confirmed: true`. */
export const HOUSE_ROOM_SCREEN_CONFIRMED_COMMANDS: ReadonlySet<HouseRoomScreenDoorCommand> = new Set([
  'unlock',
  'open',
]);

/** The one calendar of the owner's the owner put on a room screen. */
export const HouseRoomScreenCalendarPick = z.object({
  connectionId: ConnectionId,
  calendarId: z.string().min(1).max(1024),
  name: z.string().max(200),
});
export type HouseRoomScreenCalendarPick = z.infer<typeof HouseRoomScreenCalendarPick>;

/** What the owner put on a room screen beyond its room, as stored with the screen. */
export const HouseRoomScreenPicks = z.object({
  doors: z.array(HouseDeviceId).max(HOUSE_ROOM_SCREEN_DOORS_MAX),
  scenes: z.array(HouseSceneId).max(HOUSE_ROOM_SCREEN_SCENES_MAX),
  calendar: HouseRoomScreenCalendarPick.nullable(),
});
export type HouseRoomScreenPicks = z.infer<typeof HouseRoomScreenPicks>;
export const HOUSE_ROOM_SCREEN_NO_PICKS: HouseRoomScreenPicks = { doors: [], scenes: [], calendar: null };

const RoomScreenImageRef = z
  .string()
  .min(16)
  .max(600)
  .regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);

/** Owner-facing summary of an enrolled room screen. */
export const HouseRoomScreen = z.object({
  id: HouseRoomScreenId,
  houseId: HouseId,
  roomId: HouseRoomId.nullable(),
  roomName: z.string().max(80).nullable(),
  name: displayLine(40),
  device: displayLine(80).nullable(),
  cameraDeviceId: HouseDeviceId.nullable(),
  cameraName: z.string().max(120).nullable(),
  /** The doors, gates and locks the owner put on it, from any room (an older box: none). */
  doorDeviceIds: z
    .array(HouseDeviceId)
    .max(HOUSE_ROOM_SCREEN_DOORS_MAX)
    .default(() => []),
  /** The whole-house scenes the owner put on it (an older box: none). */
  sceneIds: z
    .array(HouseSceneId)
    .max(HOUSE_ROOM_SCREEN_SCENES_MAX)
    .default(() => []),
  /** The owner's calendar it shows, or none. */
  calendar: HouseRoomScreenCalendarPick.nullable().default(null),
  size: DeskScreenSize.nullable(),
  online: z.boolean(),
  lastSeenAt: Timestamp.nullable(),
  createdAt: Timestamp,
});
export type HouseRoomScreen = z.infer<typeof HouseRoomScreen>;

/** A door, gate or lock the owner may put on a room screen: one a member allowed doors could see. */
export const HouseRoomScreenDoorOption = z.object({
  deviceId: HouseDeviceId,
  name: z.string().min(1).max(120),
  roomName: z.string().max(80).nullable(),
});
export type HouseRoomScreenDoorOption = z.infer<typeof HouseRoomScreenDoorOption>;

/** A stored scene the owner may put on a room screen: every step a light or an everyday blind. */
export const HouseRoomScreenSceneOption = z.object({
  sceneId: HouseSceneId,
  name: z.string().min(1).max(120),
  roomName: z.string().max(80).nullable(),
});
export type HouseRoomScreenSceneOption = z.infer<typeof HouseRoomScreenSceneOption>;

/** One of the owner's accounts with a calendar, and its calendars, for the room screen's calendar pick. */
export const HouseRoomScreenCalendarAccount = z.object({
  connectionId: ConnectionId,
  provider: ConnectorProvider,
  email: z.string().max(320),
  calendars: z
    .array(z.object({ id: z.string().min(1).max(1024), name: z.string().max(200), primary: z.boolean() }))
    .max(100),
  /** Its calendars couldn't be read just now (signed out, or the provider didn't answer). */
  problem: z.boolean(),
});
export type HouseRoomScreenCalendarAccount = z.infer<typeof HouseRoomScreenCalendarAccount>;

/** Camera option the owner may attach as an optional still on a room screen. */
export const HouseRoomScreenCameraOption = z.object({
  deviceId: HouseDeviceId,
  name: z.string().min(1).max(120),
  roomId: HouseRoomId.nullable(),
  roomName: z.string().max(80).nullable(),
});
export type HouseRoomScreenCameraOption = z.infer<typeof HouseRoomScreenCameraOption>;

/** Optional camera still explicitly assigned to a room screen by the owner. */
export const HouseRoomScreenCamera = z.object({
  deviceId: HouseDeviceId,
  name: z.string().min(1).max(120),
  imageRef: RoomScreenImageRef.nullable(),
  available: z.boolean(),
});
export type HouseRoomScreenCamera = z.infer<typeof HouseRoomScreenCamera>;

/** A safe scene shown on a room screen: every action in the scene is allowed on that room screen. */
export const HouseRoomScreenScene = z.object({
  id: HouseSceneId,
  name: z.string().min(1).max(120),
  roomId: HouseRoomId,
  actionCount: z.number().int().min(1),
});
export type HouseRoomScreenScene = z.infer<typeof HouseRoomScreenScene>;

/** A whole-house scene the owner put on a room screen. */
export const HouseRoomScreenPickedScene = z.object({
  id: HouseSceneId,
  name: z.string().min(1).max(120),
  roomName: z.string().max(80).nullable(),
  actionCount: z.number().int().min(1),
});
export type HouseRoomScreenPickedScene = z.infer<typeof HouseRoomScreenPickedScene>;

/** One event on a room screen's calendar: its time and title only. */
export const HouseRoomScreenCalendarEvent = z.object({
  /** ISO date-time with offset, or a date for an all-day event. */
  start: z.string().min(10).max(40),
  end: z.string().min(10).max(40),
  allDay: z.boolean(),
  title: z.string().max(200),
});
export type HouseRoomScreenCalendarEvent = z.infer<typeof HouseRoomScreenCalendarEvent>;

/** The owner's picked calendar on a room screen: the next events today and tomorrow, or why there are none. */
export const HouseRoomScreenCalendar = z.object({
  name: z.string().max(200),
  events: z.array(HouseRoomScreenCalendarEvent).max(HOUSE_ROOM_SCREEN_EVENTS_MAX),
  /** `unavailable`: the calendar couldn't be read now (signed out, or no answer); the events are empty. */
  problem: z.enum(['unavailable']).nullable(),
});
export type HouseRoomScreenCalendar = z.infer<typeof HouseRoomScreenCalendar>;

/** Room-scoped read-only state returned to a room screen (`screen.house.state`). */
export const HouseRoomScreenState = z.object({
  screen: z.object({
    id: HouseRoomScreenId,
    name: displayLine(40),
    roomId: HouseRoomId.nullable(),
    roomName: z.string().max(80).nullable(),
  }),
  burrowId: BurrowId,
  houseId: HouseId,
  houseName: z.string().min(1).max(80),
  serverStartId: HouseServerStartId,
  revision: z.number().int().min(1),
  liveVersion: HouseLiveVersion,
  now: Timestamp,
  timeZone: z.string().min(1).max(64),
  room: HouseRoomSummary.nullable(),
  devices: z.array(ProjectedHouseDevice),
  scenes: z.array(HouseRoomScreenScene),
  weather: HouseSummaryLine.shape.outsideWeather,
  camera: HouseRoomScreenCamera.nullable(),
  sourcesNotAnswering: z.array(HouseSourceNotAnswering),
  /** The doors, gates and locks the owner put on it, from any room, as they are now (an older box: none). */
  doors: z
    .array(HouseDoorSummary)
    .max(HOUSE_ROOM_SCREEN_DOORS_MAX * 2)
    .default(() => []),
  /** The whole-house scenes the owner put on it that it can run now. */
  pickedScenes: z
    .array(HouseRoomScreenPickedScene)
    .max(HOUSE_ROOM_SCREEN_SCENES_MAX)
    .default(() => []),
  /** The owner's calendar it shows, or none. */
  calendar: HouseRoomScreenCalendar.nullable().default(null),
});
export type HouseRoomScreenState = z.infer<typeof HouseRoomScreenState>;

/** Outcome of `screen.house.act` for either a single room capability or a safe room scene. */
export const HouseRoomScreenActResult = z.object({
  outcome: HouseActionOutcome,
  actionIds: z.array(HouseActionId).min(1),
  errorCode: HouseActionErrorCode.nullable().optional(),
  detail: z.string().max(300).nullable().optional(),
});
export type HouseRoomScreenActResult = z.infer<typeof HouseRoomScreenActResult>;
