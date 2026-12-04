// Pure mapping from Coulisse Motion Blinds protocol records and status payloads to Whombat's house model
// (`NativeDevice`, `NativeCapability`, `HouseCapabilityState`) and from Whombat actions to `WriteDeviceData`.
import type {
  HouseActionCommand,
  HouseActionErrorCode,
  HouseCapabilityState,
  HouseCoverState,
  HouseNameKey,
} from '@whombat/core';
import type { NativeCapability, NativeDevice } from '../integration.js';
import {
  BLIND_TYPE,
  type BlindData,
  batteryLevelToPercent,
  blindMaxAngle,
  DUAL_MOTOR_BLIND_TYPES,
  gatewayAngleToWhombatTilt,
  gatewayToWhombatPosition,
  isDualMotorDeviceType,
  MAINS_BATTERY_LEVEL_THRESHOLD,
  MOTION_DEVICE_TYPE,
  MOTION_OPERATION,
  normalizeMac,
  TILT_BLIND_TYPES,
  TILT_ONLY_BLIND_TYPES,
  VOLTAGE_MODE,
  WIRELESS_MODE,
  type WriteDeviceData,
  whombatTiltToGatewayAngle,
  whombatToGatewayPosition,
} from './protocol.js';

export const CAP_COVER = 'cover';
export const CAP_COVER_TOP = 'cover_top';
export const CAP_COVER_BOTTOM = 'cover_bottom';
export const CAP_BATTERY = 'battery';
export const CAP_BATTERY_TOP = 'battery_top';
export const CAP_BATTERY_BOTTOM = 'battery_bottom';
export const CAP_SIGNAL = 'signal';

/** Tracks an in-progress movement so cached ReadDevice replies do not overwrite `opening` / `closing`. */
export interface PendingTravel {
  direction: 'opening' | 'closing';
  startPosition: number | null;
  targetPosition: number;
  untilMs: number;
}

export interface BlindRecord {
  /** Normalized lowercase hex MAC address (stable Whombat device key). */
  mac: string;
  /** Exact MAC string reported by the gateway (echoed in ReadDevice / WriteDevice). */
  rawMac: string;
  deviceType: string;
  blindType: number | null;
  wirelessMode: number | null;
  currentState: number | null;
  currentStateTop: number | null;
  currentStateBottom: number | null;
  dualMotor: boolean;
  /** True when a WoodShutter (type 22) reports its slat tilt through `currentPosition` instead of `currentAngle`. */
  woodShutterUsesPosition: boolean;
  hasBattery: boolean;
  hasDualBattery: boolean;
  hasSignal: boolean;
  position: number | null;
  tilt: number | null;
  coverState: HouseCoverState;
  positionTop: number | null;
  positionBottom: number | null;
  coverStateTop: HouseCoverState;
  coverStateBottom: HouseCoverState;
  travel: PendingTravel | null;
  travelTop: PendingTravel | null;
  travelBottom: PendingTravel | null;
  /** True after any command to the top rail (including Stop) until a Report confirms its new position. */
  positionTopUnconfirmed: boolean;
  /** True after any command to the bottom rail (including Stop) until a Report confirms its new position. */
  positionBottomUnconfirmed: boolean;
  batteryPercent: number | null;
  batteryTopPercent: number | null;
  batteryBottomPercent: number | null;
  rssi: number | null;
  reachable: boolean;
  lastChanged: string | null;
}

export function createBlindRecord(rawMac: string, deviceType: string): BlindRecord {
  return {
    mac: normalizeMac(rawMac),
    rawMac,
    deviceType,
    blindType: null,
    wirelessMode: null,
    currentState: null,
    currentStateTop: null,
    currentStateBottom: null,
    dualMotor: isDualMotorDeviceType(deviceType),
    woodShutterUsesPosition: false,
    hasBattery: false,
    hasDualBattery: false,
    hasSignal: false,
    position: null,
    tilt: null,
    coverState: 'unknown',
    positionTop: null,
    positionBottom: null,
    coverStateTop: 'unknown',
    coverStateBottom: 'unknown',
    travel: null,
    travelTop: null,
    travelBottom: null,
    positionTopUnconfirmed: false,
    positionBottomUnconfirmed: false,
    batteryPercent: null,
    batteryTopPercent: null,
    batteryBottomPercent: null,
    rssi: null,
    reachable: false,
    lastChanged: null,
  };
}

/**
 * Maps a Motion Blinds `BlindType` and `deviceType` to Whombat's cover `deviceClass`.
 * Direct Wi-Fi garage gates (`22000005`) are always `garage` regardless of `blindType`.
 * Returns `null` when the blind's `type` has not been read yet or is unrecognized; `toNativeDevice` reports an unread
 * one as a door until its type is read, so an unread roller gate never starts as an everyday blind.
 */
export function blindDeviceClass(blindType: number | null, deviceType = ''): string | null {
  if (deviceType.trim() === MOTION_DEVICE_TYPE.WifiGarageGate) {
    return 'garage';
  }
  switch (blindType) {
    case BLIND_TYPE.RollerBlind:
    case BLIND_TYPE.RomanBlind:
    case BLIND_TYPE.HoneycombBlind:
    case BLIND_TYPE.TopDownBottomUp:
    case BLIND_TYPE.TriangleBlind:
      return 'shade';
    case BLIND_TYPE.VenetianBlind:
    case BLIND_TYPE.ShangriLaBlind:
    case BLIND_TYPE.DayNightBlind:
    case BLIND_TYPE.DimmingBlind:
    case BLIND_TYPE.RollerTiltMotor:
    case BLIND_TYPE.DoubleRoller:
    case BLIND_TYPE.VerticalBlindLeft:
    case BLIND_TYPE.WoodShutter:
    case BLIND_TYPE.DualShade:
    case BLIND_TYPE.VerticalBlind:
    case BLIND_TYPE.VerticalBlindRight:
      return 'blind';
    case BLIND_TYPE.RollerShutter:
    case BLIND_TYPE.Switch:
      // Switch (43) is exposed as a shutter cover on the Home Assistant bridge; keeping it a shutter cover
      // preserves capability kind when moving devices off Home Assistant.
      return 'shutter';
    case BLIND_TYPE.RollerGate:
      return 'gate';
    case BLIND_TYPE.Awning:
      return 'awning';
    case BLIND_TYPE.Curtain:
    case BLIND_TYPE.CurtainLeft:
    case BLIND_TYPE.CurtainRight:
      return 'curtain';
    default:
      return null;
  }
}

/** Shared generic `HouseNameKey` for a single cover capability based on its `deviceClass`. */
function coverNameKey(deviceClass: string | null): HouseNameKey {
  switch (deviceClass) {
    case 'shade':
      return 'shade';
    case 'blind':
      return 'blind';
    case 'curtain':
      return 'curtain';
    case 'shutter':
      return 'shutter';
    case 'awning':
      return 'awning';
    case 'gate':
      return 'gate';
    case 'garage':
      return 'garage_door';
    default:
      return 'cover';
  }
}

/** Human-readable model label for a blind's `type` and `deviceType`. */
export function blindModelName(blindType: number | null, deviceType: string): string {
  if (deviceType.trim() === MOTION_DEVICE_TYPE.WifiGarageGate) {
    return 'Garage gate';
  }
  switch (blindType) {
    case BLIND_TYPE.RollerBlind:
      return 'Roller blind';
    case BLIND_TYPE.VenetianBlind:
      return 'Venetian blind';
    case BLIND_TYPE.RomanBlind:
      return 'Roman blind';
    case BLIND_TYPE.HoneycombBlind:
      return 'Honeycomb blind';
    case BLIND_TYPE.ShangriLaBlind:
      return 'Shangri-La blind';
    case BLIND_TYPE.RollerShutter:
      return 'Roller shutter';
    case BLIND_TYPE.RollerGate:
      return 'Roller gate';
    case BLIND_TYPE.Awning:
      return 'Awning';
    case BLIND_TYPE.TopDownBottomUp:
      return 'Top-down bottom-up blind';
    case BLIND_TYPE.DayNightBlind:
      return 'Day & night blind';
    case BLIND_TYPE.DimmingBlind:
      return 'Dimming blind';
    case BLIND_TYPE.Curtain:
      return 'Curtain';
    case BLIND_TYPE.CurtainLeft:
      return 'Curtain (left)';
    case BLIND_TYPE.CurtainRight:
      return 'Curtain (right)';
    case BLIND_TYPE.RollerTiltMotor:
      return 'Roller tilt motor';
    case BLIND_TYPE.DoubleRoller:
      return 'Double roller';
    case BLIND_TYPE.VerticalBlindLeft:
      return 'Vertical blind (left)';
    case BLIND_TYPE.WoodShutter:
      return 'Wood shutter';
    case BLIND_TYPE.DualShade:
      return 'Dual shade';
    case BLIND_TYPE.VerticalBlind:
      return 'Vertical blind';
    case BLIND_TYPE.VerticalBlindRight:
      return 'Vertical blind (right)';
    case BLIND_TYPE.Switch:
      return 'Shutter switch';
    case BLIND_TYPE.TriangleBlind:
      return 'Triangle blind';
    default:
      if (deviceType.trim() === MOTION_DEVICE_TYPE.WifiCurtain) return 'Curtain';
      if (deviceType.trim() === MOTION_DEVICE_TYPE.TdbuBlindRf) return 'Top-down bottom-up blind';
      if (deviceType.trim() === MOTION_DEVICE_TYPE.DoubleRollerRf) return 'Double roller';
      return 'Blind';
  }
}

/** True when this blind is a Top-Down Bottom-Up (TDBU) blind whose top and bottom rails must not cross. */
export function isTdbuBlind(record: BlindRecord): boolean {
  return (
    record.blindType === BLIND_TYPE.TopDownBottomUp ||
    record.deviceType.trim() === MOTION_DEVICE_TYPE.TdbuBlindRf
  );
}

/** True when this blind is a Triangle blind (type 57) with top/bottom sequencing constraints. */
export function isTriangleBlind(record: BlindRecord): boolean {
  return record.blindType === BLIND_TYPE.TriangleBlind;
}

/** True when `wirelessMode` prevents numeric position and tilt controls (uni-directional or mechanical limits). */
function modeLacksPositionAndTilt(wirelessMode: number | null): boolean {
  return (
    wirelessMode === WIRELESS_MODE.UniDirectional ||
    wirelessMode === WIRELESS_MODE.BiDirectionalMechanicalLimits
  );
}

/** True when `wirelessMode` allows position reporting/setting given the motor's `currentState`. */
function positionValidForMode(wirelessMode: number | null, currentState: number | null): boolean {
  if (modeLacksPositionAndTilt(wirelessMode)) return false;
  if (wirelessMode === WIRELESS_MODE.BiDirectionalWithLimitState) {
    return currentState !== null && currentState >= 3;
  }
  return true;
}

/** True when this blind (or dual rail) supports setting and reporting a numeric position. */
export function blindSupportsPosition(
  record: BlindRecord,
  channel: 'single' | 'top' | 'bottom' = 'single',
): boolean {
  if (record.blindType !== null && TILT_ONLY_BLIND_TYPES.has(record.blindType)) return false;
  const state =
    channel === 'top'
      ? record.currentStateTop
      : channel === 'bottom'
        ? record.currentStateBottom
        : record.currentState;
  return positionValidForMode(record.wirelessMode, state);
}

/** True when this blind physically tilts slats or vanes. */
export function blindSupportsTilt(record: BlindRecord): boolean {
  if (record.dualMotor) return false;
  if (modeLacksPositionAndTilt(record.wirelessMode)) return false;
  if (record.blindType !== null) return TILT_BLIND_TYPES.has(record.blindType);
  return record.deviceType.trim() === MOTION_DEVICE_TYPE.DoubleRollerRf;
}

/**
 * True when this blind is (or might be) a gate or garage door whose commands must never be auto-retried:
 * RollerGate (type 7), direct Wi-Fi Garage Gate (`22000005`), or an unread type (`blindType === null`).
 */
export function isGateBlind(record: BlindRecord): boolean {
  return (
    record.blindType === BLIND_TYPE.RollerGate ||
    record.deviceType.trim() === MOTION_DEVICE_TYPE.WifiGarageGate ||
    record.blindType === null
  );
}

function defaultBlindName(record: BlindRecord): string {
  const model = blindModelName(record.blindType, record.deviceType);
  const tail = record.mac.slice(-4).toUpperCase();
  return tail ? `${model} ${tail}` : model;
}

function deriveCoverState(
  position: number | null,
  operation: number | undefined,
  tiltFallback: number | null = null,
): HouseCoverState {
  if (position !== null) {
    return position === 0 ? 'closed' : 'open';
  }
  if (tiltFallback !== null) {
    return tiltFallback === 0 ? 'closed' : 'open';
  }
  switch (operation) {
    case MOTION_OPERATION.CloseDown:
      return 'closed';
    case MOTION_OPERATION.OpenUp:
      return 'open';
    case MOTION_OPERATION.Stop:
      return 'stopped';
    default:
      return 'unknown';
  }
}

export type BlindDataSource = 'report' | 'read' | 'write_ack';

function resolveCoverStateWithTravel(
  position: number | null,
  operation: number | undefined,
  tiltFallback: number | null,
  travel: PendingTravel | null,
  source: BlindDataSource,
  nowMs: number,
): { coverState: HouseCoverState; travel: PendingTravel | null } {
  // Multicast Report comes from the motor once movement finishes: always clear travel and settle state.
  if (source === 'report') {
    return { coverState: deriveCoverState(position, operation, tiltFallback), travel: null };
  }
  const effectivePos = position ?? tiltFallback;
  if (travel && nowMs < travel.untilMs) {
    if (effectivePos !== null && effectivePos === travel.targetPosition) {
      return { coverState: deriveCoverState(position, operation, tiltFallback), travel: null };
    }
    // Keep `opening` / `closing` while travel is active so cached pre-command ReadDevice replies do not override it.
    return { coverState: travel.direction, travel };
  }
  return { coverState: deriveCoverState(position, operation, tiltFallback), travel: null };
}

function hasDualFields(data: BlindData): boolean {
  return (
    data.currentPosition_T !== undefined ||
    data.currentPosition_B !== undefined ||
    data.operation_T !== undefined ||
    data.operation_B !== undefined ||
    data.batteryLevel_T !== undefined ||
    data.batteryLevel_B !== undefined
  );
}

function statesEqual(a: HouseCapabilityState | undefined, b: HouseCapabilityState | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.available === b.available &&
    a.stale === b.stale &&
    a.position === b.position &&
    a.tilt === b.tilt &&
    a.coverState === b.coverState &&
    a.value === b.value &&
    a.unit === b.unit
  );
}

export interface BlindUpdateDiff {
  structureChanged: boolean;
  changedCapabilities: string[];
}

export interface ApplyBlindDataOptions {
  source?: BlindDataSource;
  nowMs?: number;
}

/**
 * Merges a gateway `ReadDeviceAck`, `WriteDeviceAck` or `Report` `data` object into `record`.
 * Preserves active `opening`/`closing` travel state against cached pre-command reads until a `Report` arrives or
 * `travel.untilMs` passes, and updates `lastChanged` only when an observable value changed.
 */
export function applyBlindData(
  record: BlindRecord,
  data: BlindData,
  nowIso: string,
  opts: ApplyBlindDataOptions = {},
): BlindUpdateDiff {
  const source: BlindDataSource = opts.source ?? 'read';
  const nowMs = opts.nowMs ?? Date.parse(nowIso);
  const beforeDevice = JSON.stringify(toNativeDevice(record));
  const beforeStates = capabilityStatesOf(record, false);

  record.reachable = true;
  if (typeof data.type === 'number') record.blindType = Math.round(data.type);
  if (typeof data.wirelessMode === 'number') record.wirelessMode = Math.round(data.wirelessMode);
  if (typeof data.currentState === 'number') record.currentState = Math.round(data.currentState);
  if (typeof data.currentState_T === 'number') record.currentStateTop = Math.round(data.currentState_T);
  if (typeof data.currentState_B === 'number') record.currentStateBottom = Math.round(data.currentState_B);

  if (
    (record.blindType !== null && DUAL_MOTOR_BLIND_TYPES.has(record.blindType)) ||
    isDualMotorDeviceType(record.deviceType) ||
    hasDualFields(data)
  ) {
    record.dualMotor = true;
  }

  const noPosOrTilt = modeLacksPositionAndTilt(record.wirelessMode);
  const isWoodShutter = record.blindType === BLIND_TYPE.WoodShutter;
  const maxAngle = blindMaxAngle(record.blindType, record.deviceType);

  if (record.dualMotor) {
    const topPosValid = positionValidForMode(record.wirelessMode, record.currentStateTop);
    const botPosValid = positionValidForMode(record.wirelessMode, record.currentStateBottom);
    if (topPosValid && typeof data.currentPosition_T === 'number') {
      record.positionTop = gatewayToWhombatPosition(data.currentPosition_T);
      if (source === 'report') record.positionTopUnconfirmed = false;
    } else if (!topPosValid) {
      record.positionTop = null;
    }
    if (botPosValid && typeof data.currentPosition_B === 'number') {
      record.positionBottom = gatewayToWhombatPosition(data.currentPosition_B);
      if (source === 'report') record.positionBottomUnconfirmed = false;
    } else if (!botPosValid) {
      record.positionBottom = null;
    }
    if (data.currentPosition_T !== undefined || data.operation_T !== undefined || !topPosValid) {
      const resolved = resolveCoverStateWithTravel(
        record.positionTop,
        data.operation_T,
        null,
        record.travelTop,
        source,
        nowMs,
      );
      record.coverStateTop = resolved.coverState;
      record.travelTop = resolved.travel;
    }
    if (data.currentPosition_B !== undefined || data.operation_B !== undefined || !botPosValid) {
      const resolved = resolveCoverStateWithTravel(
        record.positionBottom,
        data.operation_B,
        null,
        record.travelBottom,
        source,
        nowMs,
      );
      record.coverStateBottom = resolved.coverState;
      record.travelBottom = resolved.travel;
    }
  } else if (isWoodShutter) {
    // WoodShutter (22) is tilt-only; some motors report slat tilt through `currentPosition` instead of `currentAngle`.
    record.position = null;
    if (!noPosOrTilt) {
      if (typeof data.currentPosition === 'number') {
        record.woodShutterUsesPosition = true;
        record.tilt = gatewayToWhombatPosition(data.currentPosition);
      } else if (typeof data.currentAngle === 'number') {
        record.tilt = gatewayAngleToWhombatTilt(data.currentAngle, maxAngle);
      }
    } else {
      record.tilt = null;
    }
    if (
      data.currentPosition !== undefined ||
      data.currentAngle !== undefined ||
      data.operation !== undefined ||
      noPosOrTilt
    ) {
      const resolved = resolveCoverStateWithTravel(
        null,
        data.operation,
        record.tilt,
        record.travel,
        source,
        nowMs,
      );
      record.coverState = resolved.coverState;
      record.travel = resolved.travel;
    }
  } else {
    const posValid = positionValidForMode(record.wirelessMode, record.currentState);
    if (posValid && typeof data.currentPosition === 'number') {
      record.position = gatewayToWhombatPosition(data.currentPosition);
    } else if (!posValid) {
      record.position = null;
    }
    if (!noPosOrTilt && blindSupportsTilt(record) && typeof data.currentAngle === 'number') {
      record.tilt = gatewayAngleToWhombatTilt(data.currentAngle, maxAngle);
    } else if (noPosOrTilt) {
      record.tilt = null;
    }
    if (data.currentPosition !== undefined || data.operation !== undefined || !posValid) {
      const resolved = resolveCoverStateWithTravel(
        record.position,
        data.operation,
        null,
        record.travel,
        source,
        nowMs,
      );
      record.coverState = resolved.coverState;
      record.travel = resolved.travel;
    }
  }

  // Battery readings: raw values <= 0 or >= 10000 (100 V+) indicate a mains-powered AC motor (no battery sensor).
  const hasDualBatPayload = data.batteryLevel_T !== undefined || data.batteryLevel_B !== undefined;
  if (hasDualBatPayload) {
    const pctTop =
      typeof data.batteryLevel_T === 'number' ? batteryLevelToPercent(data.batteryLevel_T) : null;
    const pctBottom =
      typeof data.batteryLevel_B === 'number' ? batteryLevelToPercent(data.batteryLevel_B) : null;
    if (pctTop !== null) record.batteryTopPercent = pctTop;
    if (pctBottom !== null) record.batteryBottomPercent = pctBottom;
    const topIsMains =
      typeof data.batteryLevel_T === 'number' && data.batteryLevel_T >= MAINS_BATTERY_LEVEL_THRESHOLD;
    const botIsMains =
      typeof data.batteryLevel_B === 'number' && data.batteryLevel_B >= MAINS_BATTERY_LEVEL_THRESHOLD;
    if (
      pctTop !== null ||
      pctBottom !== null ||
      (data.voltageMode_T === VOLTAGE_MODE.DC && !topIsMains) ||
      (data.voltageMode_B === VOLTAGE_MODE.DC && !botIsMains)
    ) {
      record.hasDualBattery = true;
    }
  } else if (data.batteryLevel !== undefined || data.voltageMode === VOLTAGE_MODE.DC) {
    const isMains =
      typeof data.batteryLevel === 'number' && data.batteryLevel >= MAINS_BATTERY_LEVEL_THRESHOLD;
    const pct = typeof data.batteryLevel === 'number' ? batteryLevelToPercent(data.batteryLevel) : null;
    if (pct !== null) {
      record.batteryPercent = pct;
      record.hasBattery = true;
    } else if (data.voltageMode === VOLTAGE_MODE.DC && !isMains && data.batteryLevel === undefined) {
      record.hasBattery = true;
    }
  }

  if (typeof data.RSSI === 'number' && Number.isFinite(data.RSSI)) {
    record.rssi = Math.round(data.RSSI);
    record.hasSignal = true;
  }

  const afterStates = capabilityStatesOf(record, false);
  const changedCapabilities: string[] = [];
  for (const [capKey, nextState] of afterStates) {
    if (!statesEqual(beforeStates.get(capKey), nextState)) {
      changedCapabilities.push(capKey);
    }
  }
  if (changedCapabilities.length > 0 || record.lastChanged === null) {
    record.lastChanged = nowIso;
  }

  const afterDevice = JSON.stringify(toNativeDevice(record));
  return {
    structureChanged: beforeDevice !== afterDevice,
    changedCapabilities,
  };
}

/** Clears an active travel state on `capabilityKey` (on travel timeout or Stop) and settles `coverState`. */
export function settleBlindTravel(record: BlindRecord, capabilityKey: string, nowIso: string): boolean {
  const settledFrom = (
    pos: number | null,
    tiltFallback: number | null,
    prevTravel: PendingTravel | null,
  ): HouseCoverState => {
    if (pos !== null || tiltFallback !== null) return deriveCoverState(pos, undefined, tiltFallback);
    if (prevTravel) return prevTravel.direction === 'opening' ? 'open' : 'closed';
    return 'unknown';
  };

  if (capabilityKey === CAP_COVER_TOP) {
    const prevTravel = record.travelTop;
    record.travelTop = null;
    const next = settledFrom(record.positionTop, null, prevTravel);
    if (record.coverStateTop === next) return false;
    record.coverStateTop = next;
    record.lastChanged = nowIso;
    return true;
  }
  if (capabilityKey === CAP_COVER_BOTTOM) {
    const prevTravel = record.travelBottom;
    record.travelBottom = null;
    const next = settledFrom(record.positionBottom, null, prevTravel);
    if (record.coverStateBottom === next) return false;
    record.coverStateBottom = next;
    record.lastChanged = nowIso;
    return true;
  }
  const prevTravel = record.travel;
  record.travel = null;
  const tiltFallback = record.blindType === BLIND_TYPE.WoodShutter ? record.tilt : null;
  const next = settledFrom(record.position, tiltFallback, prevTravel);
  if (record.coverState === next) return false;
  record.coverState = next;
  record.lastChanged = nowIso;
  return true;
}

/** Converts one `BlindRecord` into its `NativeDevice` description for the house service host. */
export function toNativeDevice(record: BlindRecord): NativeDevice {
  const model = blindModelName(record.blindType, record.deviceType);
  const capabilities: NativeCapability[] = [];
  const dc = blindDeviceClass(record.blindType, record.deviceType);
  // A cover nobody marked is everyday, but one whose type isn't read yet might be a roller gate: a door until it's read.
  const mightBeAGate = dc === null && isGateBlind(record);
  const gateDoor = mightBeAGate ? { doorKind: 'cover' as const } : {};
  // Home Assistant 2026.12.0 (`homeassistant/components/motion_blinds/cover.py` and `sensor.py`) builds
  // unique_ids from the blind's reported MAC: `{mac}`, `{mac}-Top`, `{mac}-Bottom`, `{mac}-battery`,
  // `{mac}-Top-battery`, `{mac}-Bottom-battery`, and `{mac}-RSSI`.
  const haBlindMac = record.rawMac.trim() || record.mac;

  if (record.dualMotor) {
    capabilities.push(
      {
        key: CAP_COVER_TOP,
        kind: 'cover',
        name: 'Top',
        readOnly: false,
        meta: {
          deviceClass: dc,
          ...gateDoor,
          nameKey: 'top',
          supportsPosition: blindSupportsPosition(record, 'top'),
          supportsTilt: false,
          supportsStop: true,
          min: 0,
          max: 100,
          step: 1,
        },
        ...(haBlindMac ? { haUniqueIds: [`${haBlindMac}-Top`] } : {}),
      },
      {
        key: CAP_COVER_BOTTOM,
        kind: 'cover',
        name: 'Bottom',
        readOnly: false,
        meta: {
          deviceClass: dc,
          ...gateDoor,
          nameKey: 'bottom',
          supportsPosition: blindSupportsPosition(record, 'bottom'),
          supportsTilt: false,
          supportsStop: true,
          min: 0,
          max: 100,
          step: 1,
        },
        ...(haBlindMac ? { haUniqueIds: [`${haBlindMac}-Bottom`] } : {}),
      },
    );
  } else {
    capabilities.push({
      key: CAP_COVER,
      kind: 'cover',
      name: model,
      readOnly: false,
      meta: {
        deviceClass: dc,
        ...gateDoor,
        nameKey: coverNameKey(dc),
        supportsPosition: blindSupportsPosition(record, 'single'),
        supportsTilt: blindSupportsTilt(record),
        supportsStop: true,
        min: 0,
        max: 100,
        step: 1,
      },
      ...(haBlindMac ? { haUniqueIds: [haBlindMac] } : {}),
    });
  }

  if (record.hasDualBattery) {
    capabilities.push(
      {
        key: CAP_BATTERY_TOP,
        kind: 'sensor',
        name: 'Top battery',
        readOnly: true,
        meta: { deviceClass: 'battery', unit: '%', min: 0, max: 100, matter: false, nameKey: 'top_battery' },
        ...(haBlindMac ? { haUniqueIds: [`${haBlindMac}-Top-battery`] } : {}),
      },
      {
        key: CAP_BATTERY_BOTTOM,
        kind: 'sensor',
        name: 'Bottom battery',
        readOnly: true,
        meta: {
          deviceClass: 'battery',
          unit: '%',
          min: 0,
          max: 100,
          matter: false,
          nameKey: 'bottom_battery',
        },
        ...(haBlindMac ? { haUniqueIds: [`${haBlindMac}-Bottom-battery`] } : {}),
      },
    );
  } else if (record.hasBattery) {
    capabilities.push({
      key: CAP_BATTERY,
      kind: 'sensor',
      name: 'Battery',
      readOnly: true,
      meta: { deviceClass: 'battery', unit: '%', min: 0, max: 100, matter: false, nameKey: 'battery' },
      ...(haBlindMac ? { haUniqueIds: [`${haBlindMac}-battery`] } : {}),
    });
  }

  if (record.hasSignal) {
    capabilities.push({
      key: CAP_SIGNAL,
      kind: 'sensor',
      name: 'Signal',
      readOnly: true,
      meta: { deviceClass: 'signal_strength', unit: 'dBm', matter: false, nameKey: 'signal_strength' },
      ...(haBlindMac ? { haUniqueIds: [`${haBlindMac}-RSSI`] } : {}),
    });
  }

  return {
    key: record.mac,
    name: defaultBlindName(record),
    manufacturer: 'Motion Blinds',
    model,
    suggestedRoom: null,
    capabilities,
  };
}

/** Builds current `HouseCapabilityState` entries for every capability of `record`. */
export function capabilityStatesOf(record: BlindRecord, stale: boolean): Map<string, HouseCapabilityState> {
  const states = new Map<string, HouseCapabilityState>();
  const lastChanged = record.lastChanged;

  if (record.dualMotor) {
    states.set(CAP_COVER_TOP, {
      available: record.reachable,
      stale,
      lastChanged,
      coverState: record.coverStateTop,
      ...(record.positionTop !== null ? { position: record.positionTop } : {}),
    });
    states.set(CAP_COVER_BOTTOM, {
      available: record.reachable,
      stale,
      lastChanged,
      coverState: record.coverStateBottom,
      ...(record.positionBottom !== null ? { position: record.positionBottom } : {}),
    });
  } else {
    const tilt = blindSupportsTilt(record) ? record.tilt : null;
    states.set(CAP_COVER, {
      available: record.reachable,
      stale,
      lastChanged,
      coverState: record.coverState,
      ...(record.position !== null ? { position: record.position } : {}),
      ...(tilt !== null ? { tilt } : {}),
    });
  }

  if (record.hasDualBattery) {
    states.set(CAP_BATTERY_TOP, {
      available: record.reachable && record.batteryTopPercent !== null,
      stale,
      lastChanged,
      ...(record.batteryTopPercent !== null ? { value: record.batteryTopPercent } : {}),
      unit: '%',
    });
    states.set(CAP_BATTERY_BOTTOM, {
      available: record.reachable && record.batteryBottomPercent !== null,
      stale,
      lastChanged,
      ...(record.batteryBottomPercent !== null ? { value: record.batteryBottomPercent } : {}),
      unit: '%',
    });
  } else if (record.hasBattery) {
    states.set(CAP_BATTERY, {
      available: record.reachable && record.batteryPercent !== null,
      stale,
      lastChanged,
      ...(record.batteryPercent !== null ? { value: record.batteryPercent } : {}),
      unit: '%',
    });
  }

  if (record.hasSignal) {
    states.set(CAP_SIGNAL, {
      available: record.reachable && record.rssi !== null,
      stale,
      lastChanged,
      ...(record.rssi !== null ? { value: record.rssi } : {}),
      unit: 'dBm',
    });
  }

  return states;
}

export type PlannedBlindAction =
  | {
      ok: true;
      data: WriteDeviceData;
      /** True when this is a Stop command that cancels unsent moves for the same motor/rail and preempts reads. */
      isStop: boolean;
      /** Optimistic moving state applied right after WriteDeviceAck until a Report arrives or travel times out. */
      optimisticCoverState?: HouseCoverState;
      /** Target Whombat position (0–100) this command aims for, used to detect arrival and skip redundant travel. */
      targetPosition?: number;
    }
  | {
      ok: false;
      errorCode: HouseActionErrorCode;
    };

/**
 * Checks TriangleBlind (type 57) sequencing rules:
 * - Bottom close and bottom position require top confirmed closed (0) with no move in progress or unconfirmed command;
 *   bottom open is always allowed.
 * - Top open and top position require bottom confirmed open (100) with no move in progress or unconfirmed command;
 *   top close is always allowed.
 * - Stop is always allowed on both rails.
 */
function violatesTriangleConstraint(
  record: BlindRecord,
  isTop: boolean,
  isBottom: boolean,
  intent: 'open' | 'close' | 'position' | 'stop',
): boolean {
  if (!isTriangleBlind(record) || intent === 'stop') return false;
  if (isBottom && (intent === 'close' || intent === 'position')) {
    if (record.positionTop !== 0 || record.travelTop !== null || record.positionTopUnconfirmed) return true;
  }
  if (isTop && (intent === 'open' || intent === 'position')) {
    if (record.positionBottom !== 100 || record.travelBottom !== null || record.positionBottomUnconfirmed)
      return true;
  }
  return false;
}

/** Translates a Whombat `HouseActionCommand` on one capability into the gateway's `WriteDeviceData` payload. */
export function planBlindAction(
  record: BlindRecord,
  capabilityKey: string,
  action: HouseActionCommand,
): PlannedBlindAction {
  const device = toNativeDevice(record);
  const cap = device.capabilities.find((c) => c.key === capabilityKey);
  if (!cap) return { ok: false, errorCode: 'no_entity' };
  if (cap.readOnly) return { ok: false, errorCode: 'read_only' };

  const isTop = capabilityKey === CAP_COVER_TOP;
  const isBottom = capabilityKey === CAP_COVER_BOTTOM;
  const currentPos = isTop ? record.positionTop : isBottom ? record.positionBottom : record.position;

  const buildOp = (
    op: typeof MOTION_OPERATION.OpenUp | typeof MOTION_OPERATION.CloseDown | typeof MOTION_OPERATION.Stop,
  ): PlannedBlindAction => {
    const intent =
      op === MOTION_OPERATION.OpenUp ? 'open' : op === MOTION_OPERATION.CloseDown ? 'close' : 'stop';
    if (violatesTriangleConstraint(record, isTop, isBottom, intent)) {
      return { ok: false, errorCode: 'out_of_range' };
    }
    const data: WriteDeviceData = isTop
      ? { operation_T: op }
      : isBottom
        ? { operation_B: op }
        : { operation: op };
    const optimisticCoverState: HouseCoverState =
      op === MOTION_OPERATION.OpenUp
        ? currentPos === 100
          ? 'open'
          : 'opening'
        : op === MOTION_OPERATION.CloseDown
          ? currentPos === 0
            ? 'closed'
            : 'closing'
          : currentPos === null
            ? 'stopped'
            : currentPos === 0
              ? 'closed'
              : 'open';
    const targetPosition =
      op === MOTION_OPERATION.OpenUp ? 100 : op === MOTION_OPERATION.CloseDown ? 0 : undefined;
    return {
      ok: true,
      data,
      isStop: op === MOTION_OPERATION.Stop,
      optimisticCoverState,
      ...(targetPosition !== undefined ? { targetPosition } : {}),
    };
  };

  if (action.kind === 'door') {
    if (action.command === 'open') return buildOp(MOTION_OPERATION.OpenUp);
    if (action.command === 'close') return buildOp(MOTION_OPERATION.CloseDown);
    if (action.command === 'stop') return buildOp(MOTION_OPERATION.Stop);
    return { ok: false, errorCode: 'unsupported' };
  }

  if (action.kind !== 'set_cover') {
    return { ok: false, errorCode: 'unsupported' };
  }

  const hasCmd = action.command !== undefined;
  const hasPos = action.position !== undefined;
  const hasTilt = action.tilt !== undefined;
  if (!hasCmd && !hasPos && !hasTilt) {
    return { ok: false, errorCode: 'unsupported' };
  }

  if (hasCmd && !hasPos && !hasTilt) {
    if (action.command === 'open') return buildOp(MOTION_OPERATION.OpenUp);
    if (action.command === 'close') return buildOp(MOTION_OPERATION.CloseDown);
    return buildOp(MOTION_OPERATION.Stop);
  }

  const data: WriteDeviceData = {};
  let optimisticCoverState: HouseCoverState | undefined;
  let targetPosition: number | undefined;

  if (action.position !== undefined) {
    const pos = action.position;
    if (!cap.meta.supportsPosition) return { ok: false, errorCode: 'unsupported' };
    if (!Number.isFinite(pos) || pos < 0 || pos > 100) {
      return { ok: false, errorCode: 'out_of_range' };
    }
    if (violatesTriangleConstraint(record, isTop, isBottom, 'position')) {
      return { ok: false, errorCode: 'out_of_range' };
    }
    // Top-down bottom-up rails share one window frame (100 = top, 0 = bottom): refuse targets that would cross.
    if (isTdbuBlind(record)) {
      if (isBottom && record.positionTop !== null && pos > record.positionTop) {
        return { ok: false, errorCode: 'out_of_range' };
      }
      if (isTop && record.positionBottom !== null && pos < record.positionBottom) {
        return { ok: false, errorCode: 'out_of_range' };
      }
    }

    targetPosition = Math.round(pos);
    const gwPos = whombatToGatewayPosition(pos);
    if (isTop) data.targetPosition_T = gwPos;
    else if (isBottom) data.targetPosition_B = gwPos;
    else data.targetPosition = gwPos;

    if (currentPos !== null) {
      if (pos > currentPos) optimisticCoverState = 'opening';
      else if (pos < currentPos) optimisticCoverState = 'closing';
    } else {
      optimisticCoverState = pos === 0 ? 'closing' : 'opening';
    }
  }

  if (action.tilt !== undefined) {
    const tilt = action.tilt;
    if (!cap.meta.supportsTilt) return { ok: false, errorCode: 'unsupported' };
    if (!Number.isFinite(tilt) || tilt < 0 || tilt > 100) {
      return { ok: false, errorCode: 'out_of_range' };
    }
    if (record.blindType === BLIND_TYPE.WoodShutter && record.woodShutterUsesPosition) {
      data.targetPosition = whombatToGatewayPosition(tilt);
    } else {
      const maxAngle = blindMaxAngle(record.blindType, record.deviceType);
      data.targetAngle = whombatTiltToGatewayAngle(tilt, maxAngle);
    }
  }

  return {
    ok: true,
    data,
    isStop: false,
    ...(optimisticCoverState ? { optimisticCoverState } : {}),
    ...(targetPosition !== undefined ? { targetPosition } : {}),
  };
}
