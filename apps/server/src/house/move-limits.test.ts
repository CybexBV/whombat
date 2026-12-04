/** How many devices one move takes: a KNX take-over moves each of Home Assistant's KNX entities as a device. */
import { type HouseMoveDevicePlan, newId } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { houseMovePrepare, houseMoveRollback, houseMoveSwitch, MOVE_MAX_DEVICES } from './commands-moving';

const plan = (): HouseMoveDevicePlan => ({
  deviceId: newId('houseDevice'),
  deviceName: 'Example hall',
  haDeviceId: null,
  haExternalId: 'ent:reg-hall',
  haEntityIds: ['light.example_hall'],
  nativeSourceId: newId('houseSource'),
  nativeIntegration: 'knx',
  nativeDeviceKey: 'ga:1/2/3',
  nativeDeviceName: 'Example hall',
  proofs: [{ kind: 'integration_uid', value: 'knx:1/2/3' }],
  matchedCapabilities: [],
  unmatchedHaCapabilities: [],
  unmatchedNativeCapabilities: [],
  exposedToAppleHome: false,
});

const prepareInput = (n: number) => ({
  scope: 'integration',
  haSourceId: newId('houseSource'),
  nativeSourceId: newId('houseSource'),
  nativeIntegration: 'knx',
  sharing: 'takeover',
  devices: Array.from({ length: n }, plan),
  dependants: {
    haAccessDenied: false,
    haAutomations: [],
    haScripts: [],
    haScenes: [],
    haGroups: [],
    haAreas: [],
    appleHomeBridges: [],
    whombatScenes: [],
    whombatForYouCount: 0,
    whombatScreens: [],
    whombatAutomations: [],
  },
});

describe('move size', () => {
  it('takes up to 2000 devices in prepare, switch and Move back, and refuses more', () => {
    expect(MOVE_MAX_DEVICES).toBe(2000);
    expect(houseMovePrepare.schema.safeParse(prepareInput(MOVE_MAX_DEVICES)).success).toBe(true);
    expect(houseMovePrepare.schema.safeParse(prepareInput(MOVE_MAX_DEVICES + 1)).success).toBe(false);

    const moveId = newId('houseMove');
    const native = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ key: `ga:1/2/${i % 256}`, name: 'Example', capabilities: [] }));
    expect(
      houseMoveSwitch.schema.safeParse({ moveId, nativeDevices: native(MOVE_MAX_DEVICES) }).success,
    ).toBe(true);
    expect(
      houseMoveSwitch.schema.safeParse({ moveId, nativeDevices: native(MOVE_MAX_DEVICES + 1) }).success,
    ).toBe(false);

    const ids = (n: number) => Array.from({ length: n }, () => newId('houseDevice'));
    expect(
      houseMoveRollback.schema.safeParse({ moveId, haAnsweringDeviceIds: ids(MOVE_MAX_DEVICES) }).success,
    ).toBe(true);
    expect(
      houseMoveRollback.schema.safeParse({ moveId, haAnsweringDeviceIds: ids(MOVE_MAX_DEVICES + 1) }).success,
    ).toBe(false);
  });
});
