/**
 * What a moved capability keeps of House's strictness, when a move would open a device up to members, and when a saved
 * plan is out of date (docs/decisions/house-moving.md).
 */
import {
  classifyCapability,
  type HouseCapabilityId,
  type HouseCapabilityMeta,
  matchDeviceCapabilities,
} from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { devicesAnsweringInHa, keepMovedStrictness, movedCapability, planStaleReason } from './move-plan';

const meta = (m: Partial<HouseCapabilityMeta> = {}): HouseCapabilityMeta => ({
  deviceClass: null,
  unit: null,
  min: null,
  max: null,
  step: null,
  ...m,
});

/** A device in a room whose class House guessed (everyday, from its power reading); the owner never marked it. */
const dev = {
  engine: 'homeassistant' as const,
  placement: 'room' as const,
  deviceClass: 'everyday' as const,
  ownerSetClass: false,
  name: 'Shelly Plug S',
};
const move = (
  cap: { kind: 'switch' | 'lock'; name: string; entityId: string; meta: HouseCapabilityMeta },
  native: { name: string; meta: HouseCapabilityMeta; readOnly?: boolean },
) =>
  movedCapability({
    dev,
    cap: { ...cap, readOnly: false },
    native: { readOnly: false, ...native },
    match: { kind: cap.kind, nativeName: native.name },
    roomName: 'Shed',
    haSourceReadOnly: false,
    nativeSourceReadOnly: false,
  });

describe('a capability that moves', () => {
  it('keeps an unmarked relay the owner’s, even when the native integration calls it an outlet', () => {
    const relay = {
      kind: 'switch' as const,
      name: 'Relay',
      entityId: 'switch.shed_relay',
      meta: meta({ haDomain: 'switch' }),
    };
    const moved = move(relay, { name: 'Switch 0', meta: meta({ deviceClass: 'outlet' }) });
    expect(moved.meta.needsClass).toBe(true);
    expect(moved.classified).toMatchObject({ seenWith: 'owner', actedWith: 'owner', needsClass: true });
    expect(moved.looser).toBe(false);
    // Once the owner marks the device everyday, it is theirs to open up.
    const marked = classifyCapability({
      kind: 'switch',
      engine: 'native',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: true,
      entityDeviceClass: 'outlet',
      needsClass: moved.meta.needsClass,
    });
    expect(marked.actedWith).toBe('use');
  });

  it('keeps a gate a door when only Home Assistant’s entity id said so', () => {
    const gate = {
      kind: 'switch' as const,
      name: 'Relay',
      entityId: 'switch.front_gate',
      meta: meta({ haDomain: 'switch' }),
    };
    const moved = move(gate, { name: 'Switch 0', meta: meta() });
    expect(moved.meta.doorKind).toBe('pulse');
    expect(moved.classified.doorKind).toBe('pulse');
    expect(moved.looser).toBe(false);
  });

  it('is looser when members could open a lock that needed a code', () => {
    const lock = {
      kind: 'lock' as const,
      name: 'Front door',
      entityId: 'lock.front_door',
      meta: meta({ haDomain: 'lock', needsCode: true }),
    };
    expect(move(lock, { name: 'Lock', meta: meta() }).looser).toBe(true);
    expect(move(lock, { name: 'Lock', meta: meta({ needsCode: true }) }).looser).toBe(false);
  });

  it('isn’t looser when members can use an everyday lamp a read-only bridge let nobody use', () => {
    const lamp = movedCapability({
      dev: { ...dev, name: 'Living room lamp' },
      cap: {
        kind: 'light',
        name: 'Living room lamp',
        entityId: 'light.living_lamp',
        readOnly: false,
        meta: meta({ haDomain: 'light' }),
      },
      native: { name: 'Light', readOnly: false, meta: meta() },
      match: { kind: 'light', nativeName: 'Light' },
      roomName: 'Living room',
      haSourceReadOnly: true,
      nativeSourceReadOnly: false,
    });
    expect(lamp.classified.actedWith).toBe('use');
    expect(lamp.looser).toBe(false);
  });

  it('keeps what was carried when its native source reads it again', () => {
    const stored = meta({ deviceClass: 'outlet', needsClass: true, doorKind: 'pulse' });
    expect(keepMovedStrictness(stored, meta({ deviceClass: 'outlet' }))).toMatchObject({
      needsClass: true,
      doorKind: 'pulse',
    });
    expect(keepMovedStrictness(stored, meta({ doorKind: 'lock' })).doorKind).toBe('lock');
  });
});

describe('a saved plan', () => {
  const plan = {
    matchedCapabilities: [
      {
        haCapabilityId: 'hcp_relay',
        haExternalId: 'reg-relay',
        haEntityId: 'switch.shed_relay',
        haName: 'Relay',
        nativeCapabilityKey: 'switch:0',
        nativeExternalId: 'plug:switch:0',
        nativeName: 'Switch 0',
        kind: 'switch' as const,
        deviceClass: null,
        unit: null,
      },
    ],
    unmatchedHaCapabilities: [
      {
        capabilityId: 'hcp_rssi',
        entityId: 'sensor.rssi',
        name: 'Signal',
        kind: 'sensor' as const,
        deviceClass: null,
        unit: 'dBm',
      },
    ],
    unmatchedNativeCapabilities: [
      { capabilityKey: 'power', name: 'Power', kind: 'sensor' as const, deviceClass: 'power', unit: 'W' },
    ],
  };
  const ha = [
    { id: 'hcp_relay', kind: 'switch' as const },
    { id: 'hcp_rssi', kind: 'sensor' as const },
  ];
  const native = [
    { key: 'switch:0', kind: 'switch' as const },
    { key: 'power', kind: 'sensor' as const },
  ];

  it('fits while both sides have the same capabilities', () => {
    expect(planStaleReason(plan, ha, native)).toBeNull();
  });

  it('is out of date when the native device or Home Assistant’s device changed since', () => {
    expect(planStaleReason(plan, ha, [...native, { key: 'switch:1', kind: 'switch' }])).toBe(
      'native_capabilities_changed',
    );
    expect(planStaleReason(plan, ha, [native[0] as (typeof native)[number]])).toBe(
      'native_capabilities_changed',
    );
    expect(
      planStaleReason(plan, ha, [{ key: 'switch:0', kind: 'light' }, native[1] as (typeof native)[number]]),
    ).toBe('native_capabilities_changed');
    expect(planStaleReason(plan, [ha[0] as (typeof ha)[number]], native)).toBe('ha_capabilities_changed');
  });

  it('counts what other devices moving onto parts of the same native device take', () => {
    const reading = {
      matchedCapabilities: [],
      unmatchedHaCapabilities: [],
      unmatchedNativeCapabilities: [],
    };
    const withLight = [...native, { key: 'light:1/2/3', kind: 'light' as const }];
    const light = {
      ...reading,
      matchedCapabilities: [
        {
          ...(plan.matchedCapabilities[0] as (typeof plan.matchedCapabilities)[number]),
          haCapabilityId: 'hcp_light',
          nativeCapabilityKey: 'light:1/2/3',
          kind: 'light' as const,
        },
      ],
    };
    expect(planStaleReason(plan, ha, withLight)).toBe('native_capabilities_changed');
    expect(planStaleReason(plan, ha, withLight, [plan, light])).toBeNull();
    expect(planStaleReason(light, [{ id: 'hcp_light', kind: 'light' }], withLight, [plan, light])).toBeNull();
  });
});

describe('moving a take-over integration back', () => {
  it('counts a device Home Assistant answers for when one of its entities has a state again', () => {
    const devices = [
      { deviceId: 'hdv_hall', entityIds: ['binary_sensor.hall_motion', 'sensor.hall_battery'] },
      { deviceId: 'hdv_landing', entityIds: ['binary_sensor.landing_motion'] },
      { deviceId: 'hdv_attic', entityIds: ['binary_sensor.attic_motion'] },
    ];
    const states = new Map([
      ['binary_sensor.hall_motion', 'unavailable'],
      ['sensor.hall_battery', '87'],
      ['binary_sensor.landing_motion', 'unavailable'],
    ]);
    expect(devicesAnsweringInHa(devices, states)).toEqual(['hdv_hall']);
  });
});

describe('matching a two-relay Shelly through proof fields', () => {
  it('pairs each relay and its power reading with the right Home Assistant entity despite swapped order and names', () => {
    const haCapabilities = [
      {
        id: 'hcp_gate' as HouseCapabilityId,
        externalId: 'reg-gate',
        entityId: 'switch.front_gate',
        name: 'Gate',
        kind: 'switch' as const,
        meta: meta({ haDomain: 'switch', haUniqueId: 'a8032ab12345-switch:1' }),
      },
      {
        id: 'hcp_porch' as HouseCapabilityId,
        externalId: 'reg-porch',
        entityId: 'switch.porch_lamp',
        name: 'Porch',
        kind: 'switch' as const,
        meta: meta({ haDomain: 'switch', haUniqueId: 'a8032ab12345-switch:0' }),
      },
      {
        id: 'hcp_gate_power' as HouseCapabilityId,
        externalId: 'reg-gate-power',
        entityId: 'sensor.front_gate_power',
        name: 'Gate power',
        kind: 'energy' as const,
        meta: meta({
          haDomain: 'sensor',
          deviceClass: 'power',
          unit: 'W',
          haUniqueId: 'a8032ab12345-switch:1-power',
        }),
      },
      {
        id: 'hcp_porch_power' as HouseCapabilityId,
        externalId: 'reg-porch-power',
        entityId: 'sensor.porch_lamp_power',
        name: 'Porch power',
        kind: 'energy' as const,
        meta: meta({
          haDomain: 'sensor',
          deviceClass: 'power',
          unit: 'W',
          haUniqueId: 'a8032ab12345-switch:0-power',
        }),
      },
    ];

    const nativeCapabilities = [
      {
        key: 'switch:0',
        name: 'Relay 1',
        kind: 'switch' as const,
        meta: meta(),
        haUniqueIds: ['A8032AB12345-switch:0'],
        channel: 0,
      },
      {
        key: 'switch:0:power',
        name: 'Power 1',
        kind: 'energy' as const,
        meta: meta({ deviceClass: 'power', unit: 'W' }),
        haUniqueIds: ['A8032AB12345-switch:0-power'],
      },
      {
        key: 'switch:1',
        name: 'Relay 2',
        kind: 'switch' as const,
        meta: meta(),
        haUniqueIds: ['A8032AB12345-switch:1'],
        channel: 1,
      },
      {
        key: 'switch:1:power',
        name: 'Power 2',
        kind: 'energy' as const,
        meta: meta({ deviceClass: 'power', unit: 'W' }),
        haUniqueIds: ['A8032AB12345-switch:1-power'],
      },
    ];

    const result = matchDeviceCapabilities('A8032AB12345', haCapabilities, nativeCapabilities);
    expect(result.ambiguous).toEqual([]);
    expect(result.unmatchedHa).toEqual([]);
    expect(result.unmatchedNative).toEqual([]);
    const pairs = Object.fromEntries(result.matched.map((m) => [m.haEntityId, m.nativeCapabilityKey]));
    expect(pairs).toEqual({
      'switch.front_gate': 'switch:1',
      'switch.porch_lamp': 'switch:0',
      'sensor.front_gate_power': 'switch:1:power',
      'sensor.porch_lamp_power': 'switch:0:power',
    });
  });
});
