// Exposure allowlist, door-rule enforcement and climate-mode safety checks for the Apple Home bridge.
import {
  DOOR_CONTACT_CLASSES,
  DOOR_COVER_CLASSES,
  doorActionsFor,
  type HouseActionErrorCode,
  type HouseCapability,
  type HouseDevice,
  type HouseDeviceId,
  type HouseDoorActionKind,
  type HouseDoorKind,
  parseTempUnit,
} from '@whombat/core';
import type { HAPStatus } from 'hap-nodejs';
import { HAP_STATUS, type HomeKitDoorActionPolicy, type HomeKitExposureConfig } from './types.js';

const CONTACT_BINARY_CLASSES: ReadonlySet<string> = new Set([
  'door',
  'garage_door',
  'window',
  'opening',
  'contact',
  'lock',
]);

const LEAK_BINARY_CLASSES: ReadonlySet<string> = new Set(['moisture', 'leak', 'water']);

const PASSIVE_READING_KINDS: ReadonlySet<string> = new Set(['sensor', 'binary']);

/** Mapped HAP service kind for one Whombat capability. */
export type MappedServiceKind =
  | 'light'
  | 'switch'
  | 'outlet'
  | 'fan'
  | 'window_covering'
  | 'window'
  | 'door_cover'
  | 'garage_door'
  | 'thermostat'
  | 'lock'
  | 'alarm'
  | 'temperature'
  | 'humidity'
  | 'light_sensor'
  | 'contact'
  | 'motion'
  | 'occupancy'
  | 'leak'
  | 'smoke'
  | 'co_binary'
  | 'co_level';

/** True when a capability is a door, lock, gate, garage door, door contact or alarm. */
export function isDoorCapability(
  device: Pick<HouseDevice, 'deviceClass' | 'ownerSetClass'>,
  cap: Pick<HouseCapability, 'kind' | 'seenWith' | 'actedWith' | 'meta'>,
): boolean {
  if (cap.kind === 'lock' || cap.kind === 'alarm') return true;
  if (cap.meta.doorKind != null) return true;
  if (cap.meta.isContact === true) return true;
  if (cap.seenWith === 'doors' || cap.actedWith === 'doors') return true;
  const dc = cap.meta.deviceClass?.toLowerCase() ?? '';
  if (cap.kind === 'cover' && dc && DOOR_COVER_CLASSES.has(dc)) return true;
  if (cap.kind === 'binary' && dc && DOOR_CONTACT_CLASSES.has(dc)) return true;
  if (device.ownerSetClass && device.deviceClass === 'door') return true;
  return false;
}

/** Resolves the effective door kind for a door/lock/cover/alarm capability. */
export function effectiveDoorKind(
  device: Pick<HouseDevice, 'deviceClass' | 'ownerSetClass'>,
  cap: Pick<HouseCapability, 'kind' | 'seenWith' | 'actedWith' | 'meta'>,
): HouseDoorKind | null {
  if (cap.meta.doorKind) return cap.meta.doorKind;
  if (cap.kind === 'lock') return 'lock';
  if (cap.kind === 'alarm') return 'alarm';
  if (cap.kind === 'cover' && isDoorCapability(device, cap)) return 'cover';
  if ((cap.kind === 'switch' || cap.kind === 'button') && isDoorCapability(device, cap)) return 'pulse';
  return null;
}

/** Determines which HAP service a capability maps to, or null when unsupported or unsafe. */
export function mapCapabilityToServiceKind(
  device: Pick<HouseDevice, 'deviceClass' | 'ownerSetClass'>,
  cap: Pick<HouseCapability, 'kind' | 'seenWith' | 'actedWith' | 'meta' | 'state'>,
): MappedServiceKind | null {
  const dc = cap.meta.deviceClass?.toLowerCase() ?? '';
  const doorCap = isDoorCapability(device, cap);

  switch (cap.kind) {
    case 'light':
      return 'light';

    case 'switch': {
      // Pulse doors are never exposed as controllable switches; unclassified or owner-only switches stay out.
      if (doorCap || cap.meta.needsClass || cap.actedWith === 'owner') return null;
      return dc === 'outlet' ? 'outlet' : 'switch';
    }

    case 'fan':
      return 'fan';

    case 'cover': {
      if (doorCap) {
        return dc === 'garage' || dc === 'gate' ? 'garage_door' : 'door_cover';
      }
      if (cap.meta.needsClass || cap.actedWith === 'owner') return null;
      return dc === 'window' ? 'window' : 'window_covering';
    }

    case 'climate':
      return 'thermostat';

    case 'lock':
      return 'lock';

    case 'alarm':
      return 'alarm';

    // Whombat `button` capabilities represent press-to-trigger device actions (often owner-only), not remotes.
    case 'button':
      return null;

    case 'sensor': {
      const unit = (cap.state.unit ?? cap.meta.unit ?? '').trim().toLowerCase();
      if (dc === 'temperature' || parseTempUnit(cap.state.unit ?? cap.meta.unit) !== null) {
        return 'temperature';
      }
      if (dc === 'humidity') return 'humidity';
      if (dc === 'illuminance' || dc === 'light' || unit === 'lx' || unit === 'lux') {
        return 'light_sensor';
      }
      if (dc === 'carbon_monoxide' || dc === 'co') return 'co_level';
      return null;
    }

    case 'binary': {
      if (cap.meta.isContact || (dc && CONTACT_BINARY_CLASSES.has(dc))) return 'contact';
      if (dc === 'motion') return 'motion';
      if (dc === 'occupancy' || dc === 'presence') return 'occupancy';
      if (dc && LEAK_BINARY_CLASSES.has(dc)) return 'leak';
      if (dc === 'smoke') return 'smoke';
      if (dc === 'carbon_monoxide' || dc === 'co') return 'co_binary';
      return null;
    }

    default:
      return null;
  }
}

/** True when the owner picked `deviceId` in either the everyday or the doors exposure allowlist. */
export function isDevicePickedInExposure(deviceId: HouseDeviceId, exposure: HomeKitExposureConfig): boolean {
  return (
    exposure.exposedDeviceIds.includes(deviceId) ||
    (exposure.doors?.exposedDeviceIds.includes(deviceId) ?? false)
  );
}

/** True when a device is eligible for exposure under the owner's current picks. */
export function isDeviceEligible(
  device: Pick<HouseDevice, 'id' | 'hidden' | 'gone' | 'placement' | 'deviceClass' | 'ownerSetClass'>,
  exposure: HomeKitExposureConfig,
): boolean {
  if (device.hidden || device.gone) return false;
  if (device.placement === 'unplaced' || device.placement === 'technical') return false;
  if (device.ownerSetClass && device.deviceClass === 'owner') return false;
  return isDevicePickedInExposure(device.id, exposure);
}

/**
 * Evaluates each capability on its own so picking a mixed device's everyday control never leaks a door
 * contact, lock or alarm, and picking a door device exposes its door capability plus passive sensors.
 */
export function isCapabilityExposed(
  device: Pick<HouseDevice, 'id' | 'hidden' | 'gone' | 'placement' | 'deviceClass' | 'ownerSetClass'>,
  cap: Pick<HouseCapability, 'kind' | 'seenWith' | 'actedWith' | 'meta' | 'state'>,
  exposure: HomeKitExposureConfig,
): boolean {
  if (!isDeviceEligible(device, exposure)) return false;
  const mapped = mapCapabilityToServiceKind(device, cap);
  if (!mapped) return false;

  const inEveryday = exposure.exposedDeviceIds.includes(device.id);
  const inDoors = exposure.doors?.exposedDeviceIds.includes(device.id) ?? false;

  if (isDoorCapability(device, cap)) {
    return inDoors;
  }
  if (cap.seenWith === 'owner') {
    return false;
  }
  if (inEveryday) return true;
  // A device picked only in `doors` keeps its passive readings (e.g. a sensor on a lock), not unrelated controls.
  return inDoors && PASSIVE_READING_KINDS.has(cap.kind);
}

export type DoorActionCheck = { allowed: true } | { allowed: false; hapStatus: HAPStatus; reason: string };

/**
 * Resolves the effective door action policy for one device.
 * `'allow_act'` is honored ONLY from `doors.devicePolicies[deviceId]` (never from the bridge-wide default).
 */
export function effectiveDoorPolicy(
  deviceId: HouseDeviceId,
  exposure: HomeKitExposureConfig,
): HomeKitDoorActionPolicy {
  const perDevice = exposure.doors?.devicePolicies?.[deviceId];
  if (perDevice === 'read_only' || perDevice === 'safe_only' || perDevice === 'allow_act') {
    return perDevice;
  }
  return exposure.doors?.actionPolicy === 'safe_only' ? 'safe_only' : 'read_only';
}

/**
 * Enforces the owner's Apple Home door rule before calling `act(..., { kind: 'door', command })`.
 * Defaults to `'read_only'`; `'safe_only'` allows locking locks and arming the alarm only (never moving
 * gates, garage doors or doors); `'allow_act'` is an explicit per-device owner opt-in allowing Apple Home
 * taps and automations to unlock, open, close or disarm that picked device.
 */
export function checkDoorActionAllowed(
  device: Pick<HouseDevice, 'id' | 'deviceClass' | 'ownerSetClass'>,
  cap: Pick<HouseCapability, 'kind' | 'readOnly' | 'seenWith' | 'actedWith' | 'meta'>,
  command: HouseDoorActionKind,
  exposure: HomeKitExposureConfig,
): DoorActionCheck {
  const inDoors = exposure.doors?.exposedDeviceIds.includes(device.id) ?? false;
  if (!inDoors) {
    return {
      allowed: false,
      hapStatus: HAP_STATUS.INSUFFICIENT_PRIVILEGES,
      reason: 'device_not_in_door_allowlist',
    };
  }
  if (cap.meta.needsCode) {
    return {
      allowed: false,
      hapStatus: HAP_STATUS.NOT_ALLOWED_IN_CURRENT_STATE,
      reason: 'needs_code',
    };
  }
  if (cap.readOnly) {
    return {
      allowed: false,
      hapStatus: HAP_STATUS.READ_ONLY_CHARACTERISTIC,
      reason: 'read_only',
    };
  }
  const doorKind = effectiveDoorKind(device, cap);
  if (!doorKind) {
    return {
      allowed: false,
      hapStatus: HAP_STATUS.INVALID_VALUE_IN_REQUEST,
      reason: 'not_a_door',
    };
  }
  if (doorKind === 'pulse') {
    return {
      allowed: false,
      hapStatus: HAP_STATUS.READ_ONLY_CHARACTERISTIC,
      reason: 'pulse_doors_read_only',
    };
  }

  const policy = effectiveDoorPolicy(device.id, exposure);
  if (policy === 'read_only') {
    return {
      allowed: false,
      hapStatus: HAP_STATUS.INSUFFICIENT_PRIVILEGES,
      reason: 'door_policy_read_only',
    };
  }
  if (policy === 'safe_only') {
    const safeForLock = doorKind === 'lock' && command === 'lock';
    const safeForAlarm = doorKind === 'alarm' && (command === 'arm_home' || command === 'arm_away');
    if (!safeForLock && !safeForAlarm) {
      return {
        allowed: false,
        hapStatus: HAP_STATUS.INSUFFICIENT_PRIVILEGES,
        reason: 'door_policy_safe_only',
      };
    }
  }

  const supported = doorActionsFor({
    doorKind,
    readOnly: cap.readOnly,
    needsCode: cap.meta.needsCode,
    supportsStop: cap.meta.supportsStop,
  });
  if (!supported.some((a) => a.kind === command)) {
    return {
      allowed: false,
      hapStatus: HAP_STATUS.INVALID_VALUE_IN_REQUEST,
      reason: 'unsupported_door_action',
    };
  }

  return { allowed: true };
}

export type ClimateModeCheck =
  | { kind: 'noop' }
  | { kind: 'allow'; mode: string }
  | { kind: 'refuse'; hapStatus: HAPStatus; reason: string };

/**
 * Checks whether a HAP `TargetHeatingCoolingState` write is permitted by Whombat's `modeActedWith` rule.
 * Compares Whombat's own `hvacMode` strings (never collapsed HAP mode numbers) for the same-mode no-op check.
 */
export function checkClimateModeAllowed(
  cap: Pick<HouseCapability, 'readOnly' | 'modeActedWith'> & {
    meta: Pick<HouseCapability['meta'], 'hvacModes'>;
  },
  currentWhombatMode: string | null | undefined,
  targetWhombatMode: string | null,
): ClimateModeCheck {
  if (
    targetWhombatMode !== null &&
    currentWhombatMode != null &&
    targetWhombatMode.toLowerCase() === currentWhombatMode.toLowerCase()
  ) {
    return { kind: 'noop' };
  }
  if (cap.readOnly || cap.modeActedWith === 'none') {
    return {
      kind: 'refuse',
      hapStatus: HAP_STATUS.READ_ONLY_CHARACTERISTIC,
      reason: 'climate_mode_read_only',
    };
  }
  if (cap.modeActedWith !== 'use') {
    return {
      kind: 'refuse',
      hapStatus: HAP_STATUS.INSUFFICIENT_PRIVILEGES,
      reason: 'climate_mode_owner_only',
    };
  }
  if (!targetWhombatMode) {
    return {
      kind: 'refuse',
      hapStatus: HAP_STATUS.INVALID_VALUE_IN_REQUEST,
      reason: 'unsupported_hvac_mode',
    };
  }
  const modes = cap.meta.hvacModes;
  if (modes && modes.length > 0 && !modes.includes(targetWhombatMode)) {
    return {
      kind: 'refuse',
      hapStatus: HAP_STATUS.INVALID_VALUE_IN_REQUEST,
      reason: 'mode_not_supported_by_device',
    };
  }
  return { kind: 'allow', mode: targetWhombatMode };
}

/** Translates a Whombat action error code to the closest HAP characteristic status code. */
export function mapActionErrorToHapStatus(errorCode: HouseActionErrorCode | null | undefined): HAPStatus {
  switch (errorCode) {
    case 'not_allowed':
    case 'read_only':
      return HAP_STATUS.INSUFFICIENT_PRIVILEGES;
    case 'out_of_range':
    case 'unsupported':
      return HAP_STATUS.INVALID_VALUE_IN_REQUEST;
    case 'needs_code':
    case 'unknown_state':
      return HAP_STATUS.NOT_ALLOWED_IN_CURRENT_STATE;
    case 'not_confirmed':
      return HAP_STATUS.OPERATION_TIMED_OUT;
    default:
      return HAP_STATUS.SERVICE_COMMUNICATION_FAILURE;
  }
}
