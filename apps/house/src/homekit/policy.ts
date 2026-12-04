// Exposure allowlist, door-rule enforcement and climate-mode safety checks for the Apple Home bridge. The rules on
// what shows and which door command may pass live in `@whombat/core` (`house/apple-home.ts`), so the server judges a
// write from Apple Home exactly as the bridge does.
import {
  type AppleHomeServiceKind,
  appleHomeDoorCommandAllowed,
  appleHomeDoorKind,
  appleHomeDoorPolicy,
  appleHomeServiceKind,
  doorActionsFor,
  type HouseActionErrorCode,
  type HouseCapability,
  type HouseDevice,
  type HouseDeviceId,
  type HouseDoorActionKind,
  type HouseDoorKind,
  isAppleHomeCapabilityShown,
  isAppleHomeDoorCapability,
  isAppleHomeEligibleDevice,
} from '@whombat/core';
import type { HAPStatus } from 'hap-nodejs';
import { HAP_STATUS, type HomeKitDoorActionPolicy, type HomeKitExposureConfig } from './types.js';

/** Mapped HAP service kind for one Whombat capability. */
export type MappedServiceKind = AppleHomeServiceKind;

/** True when a capability is a door, lock, gate, garage door, door contact or alarm. */
export function isDoorCapability(
  device: Pick<HouseDevice, 'deviceClass' | 'ownerSetClass'>,
  cap: Pick<HouseCapability, 'kind' | 'seenWith' | 'actedWith' | 'meta'>,
): boolean {
  return isAppleHomeDoorCapability(device, cap);
}

/** Resolves the effective door kind for a door/lock/cover/alarm capability. */
export function effectiveDoorKind(
  device: Pick<HouseDevice, 'deviceClass' | 'ownerSetClass'>,
  cap: Pick<HouseCapability, 'kind' | 'seenWith' | 'actedWith' | 'meta'>,
): HouseDoorKind | null {
  return appleHomeDoorKind(device, cap);
}

/** Determines which HAP service a capability maps to, or null when unsupported or unsafe. */
export function mapCapabilityToServiceKind(
  device: Pick<HouseDevice, 'deviceClass' | 'ownerSetClass'>,
  cap: Pick<HouseCapability, 'kind' | 'seenWith' | 'actedWith' | 'meta' | 'state'>,
): MappedServiceKind | null {
  return appleHomeServiceKind(device, cap);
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
  return isAppleHomeEligibleDevice(device) && isDevicePickedInExposure(device.id, exposure);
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
  return isAppleHomeCapabilityShown(device, cap, exposure);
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
  return appleHomeDoorPolicy(deviceId, exposure);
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
  if (!appleHomeDoorCommandAllowed(doorKind, command, policy)) {
    return {
      allowed: false,
      hapStatus: HAP_STATUS.INSUFFICIENT_PRIVILEGES,
      reason: policy === 'read_only' ? 'door_policy_read_only' : 'door_policy_safe_only',
    };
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
