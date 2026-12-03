// Pure bidirectional value conversions between Whombat's house model and HomeKit HAP characteristics.
// Unknown or missing readings return `null` so callers signal SERVICE_COMMUNICATION_FAILURE rather than
// reporting false closed, clear, off or disarmed states to Apple Home.
import {
  convertTemp,
  type HouseCapability,
  type HouseCapabilityState,
  type HouseCoverState,
  type HouseDoorActionKind,
  type HouseLockState,
  type HouseRgb,
  type HouseTempUnit,
  parseTempUnit,
} from '@whombat/core';

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function sameNumberList(a: readonly number[] | null | undefined, b: readonly number[]): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------------------------------------------
// Display names
// ---------------------------------------------------------------------------------------------------------------

const HAP_NAME_MAX_CHARS = 64;
const HAP_BRIDGE_MAX_UTF8_BYTES = 63;

/**
 * Prefixes an accessory's display name with its room name unless the device name already starts with
 * that room name (case-insensitive), keeping names within HAP's 64-character `Name` limit.
 */
export function formatAccessoryName(deviceName: string, roomName: string | null): string {
  const cleanDevice = deviceName.trim() || 'Device';
  const cleanRoom = roomName?.trim() ?? '';
  if (!cleanRoom) return cleanDevice.slice(0, HAP_NAME_MAX_CHARS);

  const lowerDevice = cleanDevice.toLowerCase();
  const lowerRoom = cleanRoom.toLowerCase();
  const alreadyPrefixed =
    lowerDevice === lowerRoom ||
    (lowerDevice.startsWith(lowerRoom) &&
      /^[\s\-_’':]/.test(cleanDevice.slice(cleanRoom.length, cleanRoom.length + 1)));

  const combined = alreadyPrefixed ? cleanDevice : `${cleanRoom} ${cleanDevice}`;
  return combined.slice(0, HAP_NAME_MAX_CHARS);
}

/** Formats the bridge's display name within mDNS's 63-byte DNS label limit. */
export function formatBridgeName(name: string | undefined): string {
  const raw = (name ?? '').trim() || 'Whombat House';
  if (Buffer.byteLength(raw, 'utf8') <= HAP_BRIDGE_MAX_UTF8_BYTES) return raw;
  let out = '';
  for (const ch of raw) {
    if (Buffer.byteLength(out + ch, 'utf8') > HAP_BRIDGE_MAX_UTF8_BYTES) break;
    out += ch;
  }
  return out.trim() || 'Whombat House';
}

// ---------------------------------------------------------------------------------------------------------------
// Light colour temperature & RGB <-> HSV
// ---------------------------------------------------------------------------------------------------------------

export const DEFAULT_MIN_MIRED = 140;
export const DEFAULT_MAX_MIRED = 500;
const HAP_ABS_MIN_MIRED = 50;
const HAP_ABS_MAX_MIRED = 1000;

/** Derives HAP mired bounds from a light capability's Kelvin bounds (higher K = lower mired). */
export function colorTempBoundsMired(meta: {
  minColorTempK?: number | null;
  maxColorTempK?: number | null;
}): { minMired: number; maxMired: number } {
  const minMired =
    typeof meta.maxColorTempK === 'number' && meta.maxColorTempK > 0
      ? clamp(Math.round(1_000_000 / meta.maxColorTempK), HAP_ABS_MIN_MIRED, HAP_ABS_MAX_MIRED)
      : DEFAULT_MIN_MIRED;
  const maxMired =
    typeof meta.minColorTempK === 'number' && meta.minColorTempK > 0
      ? clamp(Math.round(1_000_000 / meta.minColorTempK), minMired, HAP_ABS_MAX_MIRED)
      : Math.max(minMired, DEFAULT_MAX_MIRED);
  return { minMired, maxMired };
}

export function kelvinToMired(
  kelvin: number,
  minMired = DEFAULT_MIN_MIRED,
  maxMired = DEFAULT_MAX_MIRED,
): number {
  if (!Number.isFinite(kelvin) || kelvin <= 0) return clamp(333, minMired, maxMired);
  return clamp(Math.round(1_000_000 / kelvin), minMired, maxMired);
}

export function miredToKelvin(
  mired: number,
  minColorTempK?: number | null,
  maxColorTempK?: number | null,
): number {
  const safeMired = Math.max(1, Math.round(mired));
  const rawK = Math.round(1_000_000 / safeMired);
  const low = typeof minColorTempK === 'number' && minColorTempK > 0 ? minColorTempK : 1000;
  const high = typeof maxColorTempK === 'number' && maxColorTempK > 0 ? maxColorTempK : 20000;
  return clamp(rawK, Math.max(1000, low), Math.min(20000, Math.max(low, high)));
}

/** Converts RGB `[0..255, 0..255, 0..255]` to HAP Hue (`0..360`) and Saturation (`0..100`). */
export function rgbToHs(rgb: HouseRgb): { hue: number; saturation: number } {
  const r = clamp(rgb[0], 0, 255) / 255;
  const g = clamp(rgb[1], 0, 255) / 255;
  const b = clamp(rgb[2], 0, 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;

  if (max === 0 || delta === 0) {
    return { hue: 0, saturation: 0 };
  }

  let h = 0;
  if (max === r) {
    h = ((g - b) / delta) % 6;
  } else if (max === g) {
    h = (b - r) / delta + 2;
  } else {
    h = (r - g) / delta + 4;
  }
  h *= 60;
  if (h < 0) h += 360;

  const s = (delta / max) * 100;
  return {
    hue: Math.round(h) % 360,
    saturation: clamp(Math.round(s), 0, 100),
  };
}

/** Converts HAP Hue (`0..360`) and Saturation (`0..100`) to full-value RGB `[0..255, 0..255, 0..255]`. */
export function hsToRgb(hue: number, saturation: number): HouseRgb {
  const h = ((hue % 360) + 360) % 360;
  const s = clamp(saturation, 0, 100) / 100;
  const c = s; // Value is 1 because Brightness is carried by its own HAP characteristic.
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = 1 - c;

  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (h < 60) {
    [r1, g1, b1] = [c, x, 0];
  } else if (h < 120) {
    [r1, g1, b1] = [x, c, 0];
  } else if (h < 180) {
    [r1, g1, b1] = [0, c, x];
  } else if (h < 240) {
    [r1, g1, b1] = [0, x, c];
  } else if (h < 300) {
    [r1, g1, b1] = [x, 0, c];
  } else {
    [r1, g1, b1] = [c, 0, x];
  }

  return [
    clamp(Math.round((r1 + m) * 255), 0, 255),
    clamp(Math.round((g1 + m) * 255), 0, 255),
    clamp(Math.round((b1 + m) * 255), 0, 255),
  ];
}

// ---------------------------------------------------------------------------------------------------------------
// Covers (position, tilt, state, garage/door)
// ---------------------------------------------------------------------------------------------------------------

export const HAP_POSITION_STATE = {
  DECREASING: 0,
  INCREASING: 1,
  STOPPED: 2,
} as const;

export const HAP_DOOR_STATE = {
  OPEN: 0,
  CLOSED: 1,
  OPENING: 2,
  CLOSING: 3,
  STOPPED: 4,
} as const;

export const HAP_TARGET_DOOR_STATE = {
  OPEN: 0,
  CLOSED: 1,
} as const;

export function coverStateToPosition(
  state: Pick<HouseCapabilityState, 'position' | 'coverState'>,
): number | null {
  if (typeof state.position === 'number' && Number.isFinite(state.position)) {
    return clamp(Math.round(state.position), 0, 100);
  }
  switch (state.coverState) {
    case 'open':
      return 100;
    case 'closed':
      return 0;
    case 'opening':
    case 'closing':
    case 'stopped':
      return 50;
    default:
      return null;
  }
}

export function coverStateToPositionState(
  state: Pick<HouseCapabilityState, 'position' | 'coverState'>,
): number | null {
  switch (state.coverState) {
    case 'closing':
      return HAP_POSITION_STATE.DECREASING;
    case 'opening':
      return HAP_POSITION_STATE.INCREASING;
    case 'open':
    case 'closed':
    case 'stopped':
      return HAP_POSITION_STATE.STOPPED;
    default:
      return typeof state.position === 'number' && Number.isFinite(state.position)
        ? HAP_POSITION_STATE.STOPPED
        : null;
  }
}

/** Whombat tilt (`0..100`) -> HAP horizontal tilt angle (`-90..90` degrees). */
export function tiltToHapAngle(tilt: number): number {
  return clamp(Math.round((clamp(tilt, 0, 100) / 100) * 180 - 90), -90, 90);
}

/** HAP horizontal tilt angle (`-90..90` degrees) -> Whombat tilt (`0..100`). */
export function hapAngleToTilt(angle: number): number {
  return clamp(Math.round(((clamp(angle, -90, 90) + 90) / 180) * 100), 0, 100);
}

export function coverStateToCurrentDoorState(coverState: HouseCoverState | null | undefined): number | null {
  switch (coverState) {
    case 'open':
      return HAP_DOOR_STATE.OPEN;
    case 'closed':
      return HAP_DOOR_STATE.CLOSED;
    case 'opening':
      return HAP_DOOR_STATE.OPENING;
    case 'closing':
      return HAP_DOOR_STATE.CLOSING;
    case 'stopped':
      return HAP_DOOR_STATE.STOPPED;
    default:
      return null;
  }
}

export function coverStateToTargetDoorState(coverState: HouseCoverState | null | undefined): number | null {
  switch (coverState) {
    case 'open':
    case 'opening':
    case 'stopped':
      return HAP_TARGET_DOOR_STATE.OPEN;
    case 'closed':
    case 'closing':
      return HAP_TARGET_DOOR_STATE.CLOSED;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Climate / Thermostats
// ---------------------------------------------------------------------------------------------------------------

export const HAP_CURRENT_HEATING_COOLING = {
  OFF: 0,
  HEAT: 1,
  COOL: 2,
} as const;

export const HAP_TARGET_HEATING_COOLING = {
  OFF: 0,
  HEAT: 1,
  COOL: 2,
  AUTO: 3,
} as const;

export const HAP_TEMP_DISPLAY_UNITS = {
  CELSIUS: 0,
  FAHRENHEIT: 1,
} as const;

export function capabilityTempUnit(
  cap: Pick<HouseCapability, 'meta' | 'state' | 'source'>,
  houseUnit: HouseTempUnit,
): HouseTempUnit {
  return parseTempUnit(cap.state.unit ?? cap.meta.unit) ?? cap.source.temperatureUnit ?? houseUnit;
}

export function toHapCelsius(value: number, fromUnit: HouseTempUnit): number {
  return convertTemp(value, fromUnit, 'C');
}

export function fromHapCelsiusToHouseUnit(celsius: number, houseUnit: HouseTempUnit): number {
  return convertTemp(celsius, 'C', houseUnit);
}

export function clampTemperatureC(celsius: number, min = -270, max = 100): number {
  return clamp(Math.round(celsius * 10) / 10, min, max);
}

export function hvacToCurrentHeatingCoolingState(
  hvacAction: string | null | undefined,
  hvacMode: string | null | undefined,
): number | null {
  const action = hvacAction?.toLowerCase();
  if (action === 'heating') return HAP_CURRENT_HEATING_COOLING.HEAT;
  if (action === 'cooling') return HAP_CURRENT_HEATING_COOLING.COOL;
  if (action === 'idle' || action === 'off') return HAP_CURRENT_HEATING_COOLING.OFF;

  const mode = hvacMode?.toLowerCase();
  if (mode === 'heat') return HAP_CURRENT_HEATING_COOLING.HEAT;
  if (mode === 'cool') return HAP_CURRENT_HEATING_COOLING.COOL;
  if (mode === 'off' || mode === 'auto' || mode === 'heat_cool') return HAP_CURRENT_HEATING_COOLING.OFF;
  return null;
}

export function hvacToTargetHeatingCoolingState(hvacMode: string | null | undefined): number | null {
  switch (hvacMode?.toLowerCase()) {
    case 'off':
      return HAP_TARGET_HEATING_COOLING.OFF;
    case 'heat':
      return HAP_TARGET_HEATING_COOLING.HEAT;
    case 'cool':
      return HAP_TARGET_HEATING_COOLING.COOL;
    case 'auto':
    case 'heat_cool':
      return HAP_TARGET_HEATING_COOLING.AUTO;
    default:
      return null;
  }
}

/** Maps a HAP TargetHeatingCoolingState to the exact Whombat `hvac_mode` supported by the device. */
export function hapTargetModeToWhombatHvacMode(
  hapMode: number,
  supportedModes?: readonly string[],
  currentWhombatMode?: string | null,
): string | null {
  switch (hapMode) {
    case HAP_TARGET_HEATING_COOLING.OFF:
      return 'off';
    case HAP_TARGET_HEATING_COOLING.HEAT:
      return 'heat';
    case HAP_TARGET_HEATING_COOLING.COOL:
      return 'cool';
    case HAP_TARGET_HEATING_COOLING.AUTO: {
      const current = currentWhombatMode?.toLowerCase();
      if (
        (current === 'auto' || current === 'heat_cool') &&
        (!supportedModes || supportedModes.length === 0 || supportedModes.includes(current))
      ) {
        return current;
      }
      if (supportedModes?.includes('heat_cool')) return 'heat_cool';
      if (supportedModes?.includes('auto')) return 'auto';
      return supportedModes && supportedModes.length > 0 ? null : 'auto';
    }
    default:
      return null;
  }
}

/**
 * Computes the HAP `validValues` array for `TargetHeatingCoolingState`.
 * When mode changes are not permitted by Whombat, only the current mode is offered so Apple Home
 * never shows controls that always fail.
 */
export function allowedHapHvacModes(
  supportedModes: readonly string[] | undefined,
  currentHapMode: number | null,
  canChangeMode: boolean,
): number[] {
  if (!canChangeMode) {
    return currentHapMode !== null ? [currentHapMode] : [0, 1, 2, 3];
  }
  if (!supportedModes || supportedModes.length === 0) {
    return [0, 1, 2, 3];
  }
  const values = new Set<number>();
  if (currentHapMode !== null) values.add(currentHapMode);
  for (const mode of supportedModes) {
    const m = mode.toLowerCase();
    if (m === 'off') values.add(HAP_TARGET_HEATING_COOLING.OFF);
    else if (m === 'heat') values.add(HAP_TARGET_HEATING_COOLING.HEAT);
    else if (m === 'cool') values.add(HAP_TARGET_HEATING_COOLING.COOL);
    else if (m === 'auto' || m === 'heat_cool') values.add(HAP_TARGET_HEATING_COOLING.AUTO);
  }
  return values.size > 0 ? [...values].sort((a, b) => a - b) : [0, 1, 2, 3];
}

// ---------------------------------------------------------------------------------------------------------------
// Sensors
// ---------------------------------------------------------------------------------------------------------------

export const HAP_CONTACT = {
  DETECTED_CLOSED: 0,
  NOT_DETECTED_OPEN: 1,
} as const;

export const HAP_OCCUPANCY = {
  NOT_DETECTED: 0,
  DETECTED: 1,
} as const;

export const HAP_LEAK = {
  NOT_DETECTED: 0,
  DETECTED: 1,
} as const;

export const HAP_SMOKE = {
  NOT_DETECTED: 0,
  DETECTED: 1,
} as const;

export const HAP_CO = {
  NORMAL: 0,
  ABNORMAL: 1,
} as const;

/** Residential CO alarm threshold (ppm) when a device only exposes numeric CO concentration. */
export const CO_ABNORMAL_PPM = 35;

export function clampHumidity(value: number): number {
  return clamp(Math.round(value), 0, 100);
}

/** HAP requires `CurrentAmbientLightLevel` to stay within `[0.0001, 100000]` lux (0 is illegal). */
export function clampLux(value: number): number {
  return clamp(value, 0.0001, 100_000);
}

/** Reads a binary capability's boolean state, returning `null` when unknown rather than guessing `false`. */
export function binaryStateBoolOrNull(
  state: Pick<HouseCapabilityState, 'contactOpen' | 'on' | 'value'>,
): boolean | null {
  if (typeof state.contactOpen === 'boolean') return state.contactOpen;
  if (typeof state.on === 'boolean') return state.on;
  if (typeof state.value === 'boolean') return state.value;
  return null;
}

export function numericStateValue(state: Pick<HouseCapabilityState, 'temperature' | 'value'>): number | null {
  if (typeof state.value === 'number' && Number.isFinite(state.value)) return state.value;
  if (typeof state.temperature === 'number' && Number.isFinite(state.temperature)) return state.temperature;
  return null;
}

export function binaryToContactState(open: boolean): number {
  return open ? HAP_CONTACT.NOT_DETECTED_OPEN : HAP_CONTACT.DETECTED_CLOSED;
}

export function coPpmToDetected(ppm: number): number {
  return ppm >= CO_ABNORMAL_PPM ? HAP_CO.ABNORMAL : HAP_CO.NORMAL;
}

// ---------------------------------------------------------------------------------------------------------------
// Locks & Alarms
// ---------------------------------------------------------------------------------------------------------------

export const HAP_LOCK_CURRENT = {
  UNSECURED: 0,
  SECURED: 1,
  JAMMED: 2,
  UNKNOWN: 3,
} as const;

export const HAP_LOCK_TARGET = {
  UNSECURED: 0,
  SECURED: 1,
} as const;

export function lockStateToCurrent(lockState: HouseLockState | null | undefined): number | null {
  switch (lockState) {
    case 'unlocked':
    case 'locking':
      return HAP_LOCK_CURRENT.UNSECURED;
    case 'locked':
    case 'unlocking':
      return HAP_LOCK_CURRENT.SECURED;
    case 'jammed':
      return HAP_LOCK_CURRENT.JAMMED;
    default:
      return null;
  }
}

export function lockStateToTarget(lockState: HouseLockState | null | undefined): number | null {
  switch (lockState) {
    case 'unlocked':
    case 'unlocking':
      return HAP_LOCK_TARGET.UNSECURED;
    case 'locked':
    case 'locking':
    case 'jammed':
      return HAP_LOCK_TARGET.SECURED;
    default:
      return null;
  }
}

export function lockTargetToDoorCommand(target: number): HouseDoorActionKind | null {
  if (target === HAP_LOCK_TARGET.SECURED) return 'lock';
  if (target === HAP_LOCK_TARGET.UNSECURED) return 'unlock';
  return null;
}

export const HAP_SECURITY_CURRENT = {
  STAY_ARM: 0,
  AWAY_ARM: 1,
  NIGHT_ARM: 2,
  DISARMED: 3,
  ALARM_TRIGGERED: 4,
} as const;

export const HAP_SECURITY_TARGET = {
  STAY_ARM: 0,
  AWAY_ARM: 1,
  NIGHT_ARM: 2,
  DISARM: 3,
} as const;

/**
 * Computes `validValues` for `SecuritySystemTargetState`.
 * Because Whombat has no `arm_night` action, `NIGHT_ARM` is offered ONLY while the alarm is already in night mode.
 */
export function allowedHapAlarmTargets(currentTarget: number | null): number[] {
  if (currentTarget === HAP_SECURITY_TARGET.NIGHT_ARM) {
    return [
      HAP_SECURITY_TARGET.STAY_ARM,
      HAP_SECURITY_TARGET.AWAY_ARM,
      HAP_SECURITY_TARGET.NIGHT_ARM,
      HAP_SECURITY_TARGET.DISARM,
    ];
  }
  return [HAP_SECURITY_TARGET.STAY_ARM, HAP_SECURITY_TARGET.AWAY_ARM, HAP_SECURITY_TARGET.DISARM];
}

/** Tracks transition and prior target state for one alarm capability so transitions stay faithful in HAP. */
export interface AlarmStateTracker {
  lastKnownCurrent: number | null;
  lastKnownTarget: number | null;
  pendingArmTarget: number | null;
}

export function createAlarmStateTracker(): AlarmStateTracker {
  return {
    lastKnownCurrent: null,
    lastKnownTarget: null,
    pendingArmTarget: null,
  };
}

/**
 * Resolves Whombat's alarm state into HAP `SecuritySystemCurrentState` and `SecuritySystemTargetState`.
 * Returns `null` for unknown or unrecognized states so callers report `SERVICE_COMMUNICATION_FAILURE`.
 */
export function resolveAlarmStates(
  alarmState: string | null | undefined,
  tracker: AlarmStateTracker,
): { current: number; target: number } | null {
  switch (alarmState?.toLowerCase()) {
    case 'armed_home':
    case 'stay':
    case 'armed_custom_bypass':
      tracker.lastKnownCurrent = HAP_SECURITY_CURRENT.STAY_ARM;
      tracker.lastKnownTarget = HAP_SECURITY_TARGET.STAY_ARM;
      tracker.pendingArmTarget = null;
      return { current: HAP_SECURITY_CURRENT.STAY_ARM, target: HAP_SECURITY_TARGET.STAY_ARM };

    case 'armed_away':
    case 'away':
    case 'armed_vacation':
      tracker.lastKnownCurrent = HAP_SECURITY_CURRENT.AWAY_ARM;
      tracker.lastKnownTarget = HAP_SECURITY_TARGET.AWAY_ARM;
      tracker.pendingArmTarget = null;
      return { current: HAP_SECURITY_CURRENT.AWAY_ARM, target: HAP_SECURITY_TARGET.AWAY_ARM };

    case 'armed_night':
    case 'night':
      tracker.lastKnownCurrent = HAP_SECURITY_CURRENT.NIGHT_ARM;
      tracker.lastKnownTarget = HAP_SECURITY_TARGET.NIGHT_ARM;
      tracker.pendingArmTarget = null;
      return { current: HAP_SECURITY_CURRENT.NIGHT_ARM, target: HAP_SECURITY_TARGET.NIGHT_ARM };

    case 'disarmed':
      tracker.lastKnownCurrent = HAP_SECURITY_CURRENT.DISARMED;
      tracker.lastKnownTarget = HAP_SECURITY_TARGET.DISARM;
      tracker.pendingArmTarget = null;
      return { current: HAP_SECURITY_CURRENT.DISARMED, target: HAP_SECURITY_TARGET.DISARM };

    case 'arming_home':
    case 'arming_stay':
      if (tracker.lastKnownCurrent === null) return null;
      tracker.pendingArmTarget = HAP_SECURITY_TARGET.STAY_ARM;
      tracker.lastKnownTarget = HAP_SECURITY_TARGET.STAY_ARM;
      return { current: tracker.lastKnownCurrent, target: HAP_SECURITY_TARGET.STAY_ARM };

    case 'arming_away':
    case 'arming_vacation':
      if (tracker.lastKnownCurrent === null) return null;
      tracker.pendingArmTarget = HAP_SECURITY_TARGET.AWAY_ARM;
      tracker.lastKnownTarget = HAP_SECURITY_TARGET.AWAY_ARM;
      return { current: tracker.lastKnownCurrent, target: HAP_SECURITY_TARGET.AWAY_ARM };

    case 'arming_night':
      if (tracker.lastKnownCurrent === null) return null;
      tracker.pendingArmTarget = HAP_SECURITY_TARGET.NIGHT_ARM;
      tracker.lastKnownTarget = HAP_SECURITY_TARGET.NIGHT_ARM;
      return { current: tracker.lastKnownCurrent, target: HAP_SECURITY_TARGET.NIGHT_ARM };

    case 'arming':
    case 'pending': {
      if (tracker.lastKnownCurrent === null || tracker.lastKnownTarget === null) return null;
      // Never guess Away when the target arm mode is unknown: use an explicit pending target or keep current target.
      const target = tracker.pendingArmTarget ?? tracker.lastKnownTarget;
      tracker.lastKnownTarget = target;
      return { current: tracker.lastKnownCurrent, target };
    }

    case 'disarming': {
      if (tracker.lastKnownCurrent === null) return null;
      tracker.pendingArmTarget = null;
      tracker.lastKnownTarget = HAP_SECURITY_TARGET.DISARM;
      return { current: tracker.lastKnownCurrent, target: HAP_SECURITY_TARGET.DISARM };
    }

    case 'triggered': {
      // A 24-hour zone triggered while disarmed keeps target DISARM; an armed zone keeps its armed target.
      const target = tracker.lastKnownTarget ?? HAP_SECURITY_TARGET.DISARM;
      tracker.lastKnownCurrent = HAP_SECURITY_CURRENT.ALARM_TRIGGERED;
      tracker.lastKnownTarget = target;
      tracker.pendingArmTarget = null;
      return { current: HAP_SECURITY_CURRENT.ALARM_TRIGGERED, target };
    }

    default:
      tracker.lastKnownCurrent = null;
      tracker.lastKnownTarget = null;
      tracker.pendingArmTarget = null;
      return null;
  }
}

export function securityTargetToDoorCommand(target: number): HouseDoorActionKind | null {
  switch (target) {
    case HAP_SECURITY_TARGET.STAY_ARM:
      return 'arm_home';
    case HAP_SECURITY_TARGET.AWAY_ARM:
      return 'arm_away';
    case HAP_SECURITY_TARGET.DISARM:
      return 'disarm';
    default:
      return null;
  }
}
