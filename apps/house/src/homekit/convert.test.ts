import { describe, expect, it } from 'vitest';
import {
  allowedHapAlarmTargets,
  allowedHapHvacModes,
  binaryStateBoolOrNull,
  clampHumidity,
  clampLux,
  colorTempBoundsMired,
  coPpmToDetected,
  coverStateToCurrentDoorState,
  coverStateToPosition,
  coverStateToPositionState,
  coverStateToTargetDoorState,
  createAlarmStateTracker,
  formatAccessoryName,
  formatBridgeName,
  fromHapCelsiusToHouseUnit,
  HAP_SECURITY_CURRENT,
  HAP_SECURITY_TARGET,
  HAP_TARGET_HEATING_COOLING,
  hapAngleToTilt,
  hapTargetModeToWhombatHvacMode,
  hsToRgb,
  hvacToCurrentHeatingCoolingState,
  hvacToTargetHeatingCoolingState,
  kelvinToMired,
  lockStateToCurrent,
  lockStateToTarget,
  miredToKelvin,
  resolveAlarmStates,
  rgbToHs,
  tiltToHapAngle,
  toHapCelsius,
} from './convert.js';
import { checkClimateModeAllowed, effectiveDoorPolicy } from './policy.js';
import {
  computeSetupUri,
  generateMacAddress,
  generatePincode,
  generateSetupId,
  isValidPincode,
  loadOrCreateIdentity,
  STORAGE_KEYS,
} from './storage.js';
import { createMemoryHomeKitStorage, HAP_STATUS } from './types.js';

describe('homekit pure conversions', () => {
  it('prefixes accessory names with room name without duplicating existing prefixes', () => {
    expect(formatAccessoryName('Ceiling light', 'Kitchen')).toBe('Kitchen Ceiling light');
    expect(formatAccessoryName('Kitchen island', 'Kitchen')).toBe('Kitchen island');
    expect(formatAccessoryName('kitchen-pendant', 'Kitchen')).toBe('kitchen-pendant');
    expect(formatAccessoryName('Kitchenette spot', 'Kitchen')).toBe('Kitchen Kitchenette spot');
    expect(formatAccessoryName('Hallway lamp', null)).toBe('Hallway lamp');
    expect(formatAccessoryName('A'.repeat(80), 'Living room')).toHaveLength(64);
  });

  it('bounds bridge names to mDNS 63 UTF-8 bytes', () => {
    expect(formatBridgeName(undefined)).toBe('Whombat House');
    expect(formatBridgeName('   ')).toBe('Whombat House');
    const longMultiByte = 'Huis van René '.repeat(10);
    expect(Buffer.byteLength(formatBridgeName(longMultiByte), 'utf8')).toBeLessThanOrEqual(63);
  });

  it('converts colour temperature between Kelvin and mireds with bounds', () => {
    const bounds = colorTempBoundsMired({ minColorTempK: 2000, maxColorTempK: 6500 });
    expect(bounds).toEqual({ minMired: 154, maxMired: 500 });
    expect(kelvinToMired(4000, bounds.minMired, bounds.maxMired)).toBe(250);
    expect(kelvinToMired(10000, bounds.minMired, bounds.maxMired)).toBe(154);
    expect(miredToKelvin(250, 2000, 6500)).toBe(4000);
    expect(miredToKelvin(500, 2000, 6500)).toBe(2000);
  });

  it('converts RGB and HSV hue/saturation in both directions', () => {
    expect(rgbToHs([255, 0, 0])).toEqual({ hue: 0, saturation: 100 });
    expect(rgbToHs([0, 255, 0])).toEqual({ hue: 120, saturation: 100 });
    expect(rgbToHs([0, 0, 255])).toEqual({ hue: 240, saturation: 100 });
    expect(rgbToHs([255, 255, 255])).toEqual({ hue: 0, saturation: 0 });

    expect(hsToRgb(0, 100)).toEqual([255, 0, 0]);
    expect(hsToRgb(120, 100)).toEqual([0, 255, 0]);
    expect(hsToRgb(240, 100)).toEqual([0, 0, 255]);
    expect(hsToRgb(0, 0)).toEqual([255, 255, 255]);
    expect(hsToRgb(360, 100)).toEqual([255, 0, 0]);
    expect(hsToRgb(0, 50)).toEqual([255, 128, 128]);
  });

  it('converts cover tilt percentage and HAP tilt degrees both ways', () => {
    expect(tiltToHapAngle(0)).toBe(-90);
    expect(tiltToHapAngle(50)).toBe(0);
    expect(tiltToHapAngle(100)).toBe(90);

    expect(hapAngleToTilt(-90)).toBe(0);
    expect(hapAngleToTilt(0)).toBe(50);
    expect(hapAngleToTilt(90)).toBe(100);
  });

  it('returns null instead of fabricating closed/clear/off/disarmed for unknown states', () => {
    expect(coverStateToPosition({ coverState: 'unknown' })).toBeNull();
    expect(coverStateToPosition({})).toBeNull();
    expect(coverStateToPositionState({ coverState: 'unknown' })).toBeNull();
    expect(coverStateToCurrentDoorState('unknown')).toBeNull();
    expect(coverStateToCurrentDoorState(undefined)).toBeNull();
    expect(coverStateToTargetDoorState('unknown')).toBeNull();
    expect(lockStateToCurrent('unknown')).toBeNull();
    expect(lockStateToTarget('unknown')).toBeNull();
    expect(binaryStateBoolOrNull({})).toBeNull();
    expect(binaryStateBoolOrNull({ value: 'unknown' })).toBeNull();
    expect(hvacToCurrentHeatingCoolingState(undefined, 'dry')).toBeNull();
    expect(hvacToTargetHeatingCoolingState('dry')).toBeNull();
    expect(hvacToTargetHeatingCoolingState(undefined)).toBeNull();
  });

  it('restricts TargetHeatingCoolingState validValues and compares Whombat hvacMode strings', () => {
    expect(allowedHapHvacModes(['off', 'heat', 'cool'], HAP_TARGET_HEATING_COOLING.HEAT, false)).toEqual([
      HAP_TARGET_HEATING_COOLING.HEAT,
    ]);
    expect(allowedHapHvacModes(['off', 'heat', 'cool'], HAP_TARGET_HEATING_COOLING.HEAT, true)).toEqual([
      HAP_TARGET_HEATING_COOLING.OFF,
      HAP_TARGET_HEATING_COOLING.HEAT,
      HAP_TARGET_HEATING_COOLING.COOL,
    ]);
    expect(
      hapTargetModeToWhombatHvacMode(HAP_TARGET_HEATING_COOLING.AUTO, ['auto', 'heat_cool'], 'auto'),
    ).toBe('auto');

    const ownerOnlyCap = {
      readOnly: false,
      modeActedWith: 'owner' as const,
      meta: { hvacModes: ['off', 'heat', 'cool', 'dry'] },
    };
    // Exact same Whombat mode is a no-op; a different mode (including dry -> off) is refused.
    expect(checkClimateModeAllowed(ownerOnlyCap, 'heat', 'heat')).toEqual({ kind: 'noop' });
    expect(checkClimateModeAllowed(ownerOnlyCap, 'dry', 'off')).toEqual({
      kind: 'refuse',
      hapStatus: HAP_STATUS.INSUFFICIENT_PRIVILEGES,
      reason: 'climate_mode_owner_only',
    });

    const writableCap = {
      readOnly: false,
      modeActedWith: 'use' as const,
      meta: { hvacModes: ['off', 'heat', 'cool'] },
    };
    expect(checkClimateModeAllowed(writableCap, 'heat', 'cool')).toEqual({ kind: 'allow', mode: 'cool' });
    expect(checkClimateModeAllowed(writableCap, 'heat', 'auto')).toEqual({
      kind: 'refuse',
      hapStatus: HAP_STATUS.INVALID_VALUE_IN_REQUEST,
      reason: 'mode_not_supported_by_device',
    });
  });

  it('maps alarm states and transitions accurately without guessing Away or advertising Night prematurely', () => {
    expect(allowedHapAlarmTargets(null)).toEqual([
      HAP_SECURITY_TARGET.STAY_ARM,
      HAP_SECURITY_TARGET.AWAY_ARM,
      HAP_SECURITY_TARGET.DISARM,
    ]);
    expect(allowedHapAlarmTargets(HAP_SECURITY_TARGET.DISARM)).toEqual([
      HAP_SECURITY_TARGET.STAY_ARM,
      HAP_SECURITY_TARGET.AWAY_ARM,
      HAP_SECURITY_TARGET.DISARM,
    ]);
    expect(allowedHapAlarmTargets(HAP_SECURITY_TARGET.NIGHT_ARM)).toEqual([
      HAP_SECURITY_TARGET.STAY_ARM,
      HAP_SECURITY_TARGET.AWAY_ARM,
      HAP_SECURITY_TARGET.NIGHT_ARM,
      HAP_SECURITY_TARGET.DISARM,
    ]);

    const tracker = createAlarmStateTracker();

    // Unknown or transitioning with no prior state -> null (error).
    expect(resolveAlarmStates('unknown', tracker)).toBeNull();
    expect(resolveAlarmStates('arming', tracker)).toBeNull();

    // Disarmed -> arming with unknown target (e.g. wall keypad) keeps DISARM target rather than guessing Away.
    expect(resolveAlarmStates('disarmed', tracker)).toEqual({
      current: HAP_SECURITY_CURRENT.DISARMED,
      target: HAP_SECURITY_TARGET.DISARM,
    });
    expect(resolveAlarmStates('arming', tracker)).toEqual({
      current: HAP_SECURITY_CURRENT.DISARMED,
      target: HAP_SECURITY_TARGET.DISARM,
    });

    // Triggered while disarmed (24-hour zone) targets DISARM, never Away.
    expect(resolveAlarmStates('triggered', tracker)).toEqual({
      current: HAP_SECURITY_CURRENT.ALARM_TRIGGERED,
      target: HAP_SECURITY_TARGET.DISARM,
    });

    // Explicit arming_home or pendingArmTarget from Apple Home sets target while keeping current Disarmed.
    expect(resolveAlarmStates('disarmed', tracker)).toEqual({
      current: HAP_SECURITY_CURRENT.DISARMED,
      target: HAP_SECURITY_TARGET.DISARM,
    });
    expect(resolveAlarmStates('arming_home', tracker)).toEqual({
      current: HAP_SECURITY_CURRENT.DISARMED,
      target: HAP_SECURITY_TARGET.STAY_ARM,
    });
    expect(resolveAlarmStates('armed_home', tracker)).toEqual({
      current: HAP_SECURITY_CURRENT.STAY_ARM,
      target: HAP_SECURITY_TARGET.STAY_ARM,
    });
    expect(resolveAlarmStates('triggered', tracker)).toEqual({
      current: HAP_SECURITY_CURRENT.ALARM_TRIGGERED,
      target: HAP_SECURITY_TARGET.STAY_ARM,
    });
    expect(resolveAlarmStates('disarming', tracker)).toEqual({
      current: HAP_SECURITY_CURRENT.ALARM_TRIGGERED,
      target: HAP_SECURITY_TARGET.DISARM,
    });

    // After disarming from armed_home, a subsequent 24-hour zone trigger targets DISARM (not stale Stay).
    expect(resolveAlarmStates('disarmed', tracker)).toEqual({
      current: HAP_SECURITY_CURRENT.DISARMED,
      target: HAP_SECURITY_TARGET.DISARM,
    });
    expect(resolveAlarmStates('triggered', tracker)).toEqual({
      current: HAP_SECURITY_CURRENT.ALARM_TRIGGERED,
      target: HAP_SECURITY_TARGET.DISARM,
    });

    // Night, vacation (Away), custom bypass (Stay), and entry-delay pending.
    expect(resolveAlarmStates('armed_night', tracker)).toEqual({
      current: HAP_SECURITY_CURRENT.NIGHT_ARM,
      target: HAP_SECURITY_TARGET.NIGHT_ARM,
    });
    expect(resolveAlarmStates('triggered', tracker)).toEqual({
      current: HAP_SECURITY_CURRENT.ALARM_TRIGGERED,
      target: HAP_SECURITY_TARGET.NIGHT_ARM,
    });
    expect(resolveAlarmStates('armed_vacation', tracker)).toEqual({
      current: HAP_SECURITY_CURRENT.AWAY_ARM,
      target: HAP_SECURITY_TARGET.AWAY_ARM,
    });
    expect(resolveAlarmStates('pending', tracker)).toEqual({
      current: HAP_SECURITY_CURRENT.AWAY_ARM,
      target: HAP_SECURITY_TARGET.AWAY_ARM,
    });
    expect(resolveAlarmStates('armed_custom_bypass', tracker)).toEqual({
      current: HAP_SECURITY_CURRENT.STAY_ARM,
      target: HAP_SECURITY_TARGET.STAY_ARM,
    });
  });

  it('honors allow_act only per device and never as a blanket bridge-wide policy', () => {
    expect(
      effectiveDoorPolicy('hdv_lock1', {
        exposedDeviceIds: [],
        doors: {
          exposedDeviceIds: ['hdv_lock1', 'hdv_lock2'],
          actionPolicy: 'allow_act' as never,
        },
      }),
    ).toBe('read_only');

    expect(
      effectiveDoorPolicy('hdv_lock1', {
        exposedDeviceIds: [],
        doors: {
          exposedDeviceIds: ['hdv_lock1', 'hdv_lock2'],
          actionPolicy: 'safe_only',
          devicePolicies: { hdv_lock1: 'allow_act' },
        },
      }),
    ).toBe('allow_act');

    expect(
      effectiveDoorPolicy('hdv_lock2', {
        exposedDeviceIds: [],
        doors: {
          exposedDeviceIds: ['hdv_lock1', 'hdv_lock2'],
          actionPolicy: 'safe_only',
          devicePolicies: { hdv_lock1: 'allow_act' },
        },
      }),
    ).toBe('safe_only');
  });

  it('converts temperatures and clamps sensor values within HAP limits', () => {
    expect(toHapCelsius(68, 'F')).toBe(20);
    expect(fromHapCelsiusToHouseUnit(20, 'F')).toBe(68);
    expect(toHapCelsius(21.5, 'C')).toBe(21.5);

    expect(clampLux(0)).toBe(0.0001);
    expect(clampLux(-5)).toBe(0.0001);
    expect(clampLux(250_000)).toBe(100_000);
    expect(clampHumidity(120)).toBe(100);
    expect(clampHumidity(-2)).toBe(0);
    expect(coPpmToDetected(10)).toBe(0);
    expect(coPpmToDetected(35)).toBe(1);
  });

  it('generates valid locally administered MACs, HAP setup codes and X-HM:// URIs', () => {
    const mac = generateMacAddress();
    expect(mac).toMatch(/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/);
    const firstOctet = Number.parseInt(mac.slice(0, 2), 16);
    expect(firstOctet & 0x02).toBe(0x02); // locally administered
    expect(firstOctet & 0x01).toBe(0); // unicast

    expect(isValidPincode('000-00-000')).toBe(false);
    expect(isValidPincode('111-11-111')).toBe(false);
    expect(isValidPincode('123-45-678')).toBe(false);
    expect(isValidPincode('876-54-321')).toBe(false);
    expect(isValidPincode('12-345-678')).toBe(false);
    expect(isValidPincode('482-19-307')).toBe(true);

    const pin = generatePincode();
    const setupId = generateSetupId();
    expect(isValidPincode(pin)).toBe(true);
    expect(setupId).toMatch(/^[0-9A-Z]{4}$/);

    const uri = computeSetupUri('482-19-307', 'ABCD');
    expect(uri).toMatch(/^X-HM:\/\/[0-9A-Z]{9}ABCD$/);
    expect(uri).toHaveLength(20);
  });

  it('clears stale pairing keys before storing a newly minted identity', () => {
    const storage = createMemoryHomeKitStorage({
      [STORAGE_KEYS.identity]: '{corrupt',
      [STORAGE_KEYS.accessoryInfo]: '{"pairedClients":{"old":"deadbeef"}}',
      [STORAGE_KEYS.identifierCache]: '{"cache":{"a":2}}',
      [STORAGE_KEYS.controllerStorage]: '{"old":true}',
    });

    const fresh = loadOrCreateIdentity(storage);
    expect(fresh.username).toMatch(/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/);
    expect(storage.get(STORAGE_KEYS.accessoryInfo)).toBeNull();
    expect(storage.get(STORAGE_KEYS.identifierCache)).toBeNull();
    expect(storage.get(STORAGE_KEYS.controllerStorage)).toBeNull();
  });
});
