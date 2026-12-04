/** Which Home Assistant history a switched move asks to bring along for each device. */
import type { HouseMoveDevicePlan } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { movedDevicesHistoryEvents } from './move-history';

const SWITCHED_AT = '2026-12-01T10:15:00.000Z';

function device(over: Partial<HouseMoveDevicePlan> = {}): HouseMoveDevicePlan {
  return {
    deviceId: 'hdev_plug',
    deviceName: 'Washer plug',
    haDeviceId: 'ha-dev-plug',
    haExternalId: 'ha-dev-plug',
    haEntityIds: ['switch.washer', 'sensor.washer_power', 'sensor.washer_energy'],
    nativeSourceId: 'hsrc_native',
    nativeIntegration: 'shelly',
    nativeDeviceKey: 'shelly-plug-1',
    nativeDeviceName: 'Plug',
    proofs: [],
    matchedCapabilities: [
      {
        haCapabilityId: 'hcap_switch',
        haExternalId: 'reg-switch',
        haEntityId: 'switch.washer',
        haName: 'Washer',
        nativeCapabilityKey: 'switch:0',
        nativeExternalId: 'shelly-plug-1/switch:0',
        nativeName: 'Switch',
        kind: 'switch',
        deviceClass: null,
        unit: null,
      },
      {
        haCapabilityId: 'hcap_power',
        haExternalId: 'reg-power',
        haEntityId: 'sensor.washer_power',
        haName: 'Power',
        nativeCapabilityKey: 'power:0',
        nativeExternalId: 'shelly-plug-1/power:0',
        nativeName: 'Power',
        kind: 'sensor',
        deviceClass: 'power',
        unit: 'W',
      },
    ],
    unmatchedHaCapabilities: [
      {
        capabilityId: 'hcap_energy',
        entityId: 'sensor.washer_energy',
        name: 'Energy',
        kind: 'energy',
        deviceClass: 'energy',
        unit: 'kWh',
      },
      {
        capabilityId: 'hcap_none',
        entityId: null,
        name: 'Status',
        kind: 'binary',
        deviceClass: null,
        unit: null,
      },
    ],
    unmatchedNativeCapabilities: [],
    exposedToAppleHome: false,
    ...over,
  };
}

describe('movedDevicesHistoryEvents', () => {
  it('pairs each matched entity with the capability that kept its id, and offers the rest at the switch time', () => {
    const [event, ...rest] = movedDevicesHistoryEvents({
      state: 'switched',
      switchedAt: SWITCHED_AT,
      haSourceId: 'hsrc_ha',
      devices: [device()],
    });
    expect(rest).toEqual([]);
    expect(event?.deviceId).toBe('hdev_plug');
    expect(event?.sourceId).toBe('hsrc_ha');
    expect(event?.movedAt?.toISOString()).toBe(SWITCHED_AT);
    expect(event?.pairs).toEqual([
      { haEntityId: 'switch.washer', capabilityId: 'hcap_switch' },
      { haEntityId: 'sensor.washer_power', capabilityId: 'hcap_power' },
    ]);
    expect(event?.haEntityIds).toEqual(['sensor.washer_energy']);
  });

  it('asks again with the same time once confirmed, so the import finds its own job', () => {
    const switched = movedDevicesHistoryEvents({
      state: 'switched',
      switchedAt: SWITCHED_AT,
      haSourceId: 'hsrc_ha',
      devices: [device()],
    });
    const confirmed = movedDevicesHistoryEvents({
      state: 'confirmed',
      switchedAt: SWITCHED_AT,
      haSourceId: 'hsrc_ha',
      devices: [device()],
    });
    expect(confirmed).toEqual(switched);
  });

  it('asks for nothing before the switch or after a move back', () => {
    for (const state of ['prepared', 'rolled_back'] as const) {
      expect(
        movedDevicesHistoryEvents({
          state,
          switchedAt: SWITCHED_AT,
          haSourceId: 'hsrc_ha',
          devices: [device()],
        }),
      ).toEqual([]);
    }
    expect(
      movedDevicesHistoryEvents({
        state: 'switched',
        switchedAt: null,
        haSourceId: 'hsrc_ha',
        devices: [device()],
      }),
    ).toEqual([]);
  });
});
