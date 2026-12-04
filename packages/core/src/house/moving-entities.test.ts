/** Home Assistant's KNX entities, most without a device, paired with native KNX capabilities by their unique id. */
import { describe, expect, it } from 'vitest';
import type { HouseCapabilityKind } from '../domain/house.js';
import type { HouseCapabilityMatch } from '../domain/house-moving.js';
import { HouseNativeDeviceIdentifiers, KNX_DEVICE_GROUP_ADDRESSES_MAX } from '../domain/house-native.js';
import {
  type EntityMatchHaDevice,
  type EntityMatchNativeDevice,
  isNativePart,
  knxClimateControlModeFromHa,
  knxHaUniqueIdShape,
  knxUiEntityToMatchInfo,
  matchHaEntitiesByUniqueId,
  nativeDeviceRoles,
} from './moving-entities.js';
import { encodeNativeCapabilityId } from './service-contract.js';

const SRC = 'hsr_knx_native01';

/** A Home Assistant entity without a device: a House device of its own with one capability. */
function entity(id: string, kind: HouseCapabilityKind, uid: string | null, name = id): EntityMatchHaDevice {
  return {
    deviceId: `hdv_${id}`,
    deviceName: name,
    capabilities: [
      {
        id: `hcp_${id}`,
        externalId: `ent:${id}`,
        entityId: `${kind === 'binary' ? 'binary_sensor' : kind}.example_${id}`,
        name,
        kind,
        meta: { deviceClass: null, unit: null, haUniqueId: uid },
      },
    ],
  };
}

function nativeDevice(
  key: string,
  caps: { key: string; kind: HouseCapabilityKind; ids?: string[] }[],
  groupAddresses: string[] = [],
): EntityMatchNativeDevice {
  return {
    nativeSourceId: SRC,
    nativeIntegration: 'knx',
    deviceKey: key,
    deviceName: key,
    identifiers: { groupAddresses },
    capabilities: caps.map((c) => ({
      key: c.key,
      name: c.key,
      kind: c.kind,
      meta: { deviceClass: null, unit: null },
      ...(c.ids ? { haUniqueIds: c.ids } : {}),
    })),
  };
}

describe('knxHaUniqueIdShape', () => {
  it('reads the group addresses of a YAML entity and why other ids have none', () => {
    expect(knxHaUniqueIdShape('1/2/3')).toEqual({ kind: 'group_addresses', addresses: ['1/2/3'] });
    expect(knxHaUniqueIdShape('None_2/1/3')).toEqual({ kind: 'group_addresses', addresses: ['2/1/3'] });
    expect(knxHaUniqueIdShape('3/1/1_3/1/3_3/1/2_None')).toEqual({
      kind: 'group_addresses',
      addresses: ['3/1/1', '3/1/3', '3/1/2'],
    });
    expect(knxHaUniqueIdShape('5/0/1_12')).toEqual({ kind: 'group_addresses', addresses: ['5/0/1'] });
    expect(knxHaUniqueIdShape('knx_es_01JD3XAMPLE000000000000000').kind).toBe('made_in_ha_ui');
    expect(knxHaUniqueIdShape('_01JD3XAMPLE000000000000000_connected_since').kind).toBe('ha_connection');
    expect(knxHaUniqueIdShape('hall_light').kind).toBe('own');
    expect(knxHaUniqueIdShape('32/0/1').kind).toBe('own');
    expect(knxHaUniqueIdShape(null).kind).toBe('own');
  });
});

describe('matchHaEntitiesByUniqueId', () => {
  const hallLight = nativeDevice(
    'ga:1/2/3',
    [{ key: 'light:1/2/3', kind: 'light', ids: ['1/2/3'] }],
    ['1/2/3', '1/2/4'],
  );
  const thermostat = nativeDevice(
    'fn:thermostat',
    [
      { key: 'climate:3/1/2', kind: 'climate', ids: ['3/1/1_3/1/3_3/1/2_None'] },
      { key: 'sensor:3/1/9', kind: 'sensor', ids: ['3/1/9'] },
    ],
    ['3/1/1', '3/1/2', '3/1/3', '3/1/9'],
  );
  const frontDoor = nativeDevice(
    'ga:6/0/1',
    [{ key: 'switch:6/0/1', kind: 'switch', ids: ['6/0/1'] }],
    ['6/0/1'],
  );

  it('pairs entities without a device with native capabilities by group address', () => {
    const result = matchHaEntitiesByUniqueId(
      [
        entity('hall', 'light', '1/2/3', 'Example hall'),
        entity('climate', 'climate', '3/1/1_3/1/3_3/1/2_None'),
        entity('humidity', 'sensor', '3/1/9'),
      ],
      [hallLight, thermostat],
    );
    expect(result.unclear).toEqual([]);
    expect(result.staying).toEqual([]);
    const byId = new Map(result.devices.map((d) => [d.deviceId, d]));
    expect(byId.get('hdv_hall')).toMatchObject({ status: 'matched', native: { deviceKey: 'ga:1/2/3' } });
    expect(byId.get('hdv_hall')?.pairs[0]).toMatchObject({
      haCapabilityId: 'hcp_hall',
      nativeCapabilityKey: 'light:1/2/3',
      nativeExternalId: encodeNativeCapabilityId('ga:1/2/3', 'light:1/2/3'),
    });
    expect(byId.get('hdv_hall')?.proofs).toEqual([{ kind: 'integration_uid', value: 'knx:1/2/3' }]);
    // Two Home Assistant entities on parts of one native device: both move.
    expect(byId.get('hdv_climate')).toMatchObject({
      status: 'matched',
      native: { deviceKey: 'fn:thermostat' },
    });
    expect(byId.get('hdv_humidity')).toMatchObject({
      status: 'matched',
      native: { deviceKey: 'fn:thermostat' },
    });
  });

  it('compares ids whole and without case, and never pairs another kind', () => {
    const result = matchHaEntitiesByUniqueId(
      [entity('hall', 'switch', '1/2/3'), entity('hall2', 'light', '1/2/30')],
      [hallLight],
    );
    expect(result.devices.map((d) => d.status)).toEqual(['unmatched', 'unmatched']);
    expect(result.staying.map((s) => [s.deviceId, s.reason])).toEqual([
      ['hdv_hall', 'read_differently'],
      ['hdv_hall2', 'not_in_project'],
    ]);
  });

  it('names why each entity that has no partner stays', () => {
    const result = matchHaEntitiesByUniqueId(
      [
        entity('ui', 'light', 'knx_es_01JD3XAMPLE000000000000000'),
        entity('own', 'light', 'my_hall_light'),
        entity('gone', 'sensor', '7/7/7'),
        // Home Assistant reads the light's status address as a reading: Whombat reads it as part of the light.
        entity('status', 'binary', '1/2/4'),
        { ...entity('link', 'sensor', '_01JD3XAMPLE000000000000000_connected_since'), haConnection: true },
      ],
      [hallLight],
    );
    expect(result.staying.map((s) => [s.deviceId, s.reason])).toEqual([
      ['hdv_ui', 'made_in_ha_ui'],
      ['hdv_own', 'own_unique_id'],
      ['hdv_gone', 'not_in_project'],
      ['hdv_status', 'read_differently'],
      ['hdv_link', 'ha_connection'],
    ]);
  });

  it('keeps a Home Assistant device whole when only some of its entities pair, naming each one', () => {
    const halfPaired: EntityMatchHaDevice = {
      deviceId: 'hdv_half',
      deviceName: 'Example hall group',
      capabilities: [
        ...entity('hall', 'light', '1/2/3').capabilities,
        ...entity('ui', 'light', 'knx_es_01JD3XAMPLE000000000000000').capabilities,
      ],
    };
    const result = matchHaEntitiesByUniqueId([halfPaired], [hallLight]);
    expect(result.devices).toEqual([
      expect.objectContaining({ deviceId: 'hdv_half', status: 'unmatched', pairs: [] }),
    ]);
    expect(result.staying.map((s) => [s.capabilityId, s.reason])).toEqual([
      ['hcp_ui', 'made_in_ha_ui'],
      ['hcp_hall', 'with_its_device'],
    ]);
  });

  it('says when a thermostat stays over its setpoint shift or its other addresses', () => {
    const result = matchHaEntitiesByUniqueId(
      [
        entity('shift', 'climate', '3/1/1_3/1/3_None_3/1/6'),
        // Its shift address is one Whombat knows, as a reading: still Home Assistant sets the temperature through it.
        entity('known_shift', 'climate', '3/1/1_3/1/3_3/1/2_3/1/9'),
        entity('readonly', 'climate', '3/1/1_3/1/2_None_None'),
      ],
      [thermostat],
    );
    expect(result.staying.map((s) => [s.deviceId, s.reason])).toEqual([
      ['hdv_shift', 'setpoint_shift'],
      ['hdv_known_shift', 'setpoint_shift'],
      ['hdv_readonly', 'setpoint_differs'],
    ]);
  });

  it('knows every group address of a big KNX device, up to the cap', () => {
    const addresses = Array.from(
      { length: KNX_DEVICE_GROUP_ADDRESSES_MAX },
      (_, i) => `${Math.floor(i / 256)}/0/${i % 256}`,
    );
    expect(HouseNativeDeviceIdentifiers.safeParse({ groupAddresses: addresses }).success).toBe(true);
    expect(HouseNativeDeviceIdentifiers.safeParse({ groupAddresses: [...addresses, '7/0/0'] }).success).toBe(
      false,
    );
    const big = nativeDevice('fn:big', [{ key: 'climate:0/0/1', kind: 'climate', ids: [] }], addresses);
    // Its last address is a reading Home Assistant has: Whombat knows the address, just not as a reading.
    const result = matchHaEntitiesByUniqueId([entity('last', 'sensor', addresses.at(-1) ?? null)], [big]);
    expect(result.staying.map((s) => s.reason)).toEqual(['read_differently']);
  });

  it('moves neither of two entities that claim the same native capability', () => {
    const result = matchHaEntitiesByUniqueId(
      [
        entity('door_a', 'switch', '6/0/1', 'Front door'),
        entity('door_b', 'switch', '6/0/1', 'Front door 2'),
      ],
      [frontDoor],
    );
    expect(result.devices.map((d) => d.status)).toEqual(['unmatched', 'unmatched']);
    expect(result.unclear.map((u) => u.deviceId).sort()).toEqual(['hdv_door_a', 'hdv_door_b']);
    // Both are named as staying too, so the counts add up.
    expect(result.staying.map((st) => [st.deviceId, st.reason]).sort()).toEqual([
      ['hdv_door_a', 'unclear'],
      ['hdv_door_b', 'unclear'],
    ]);
  });

  it('refuses a Home Assistant device whose entities pair with several native devices', () => {
    const grouped: EntityMatchHaDevice = {
      deviceId: 'hdv_grouped',
      deviceName: 'Example group',
      capabilities: [
        ...entity('hall', 'light', '1/2/3').capabilities,
        ...entity('door', 'switch', '6/0/1').capabilities,
      ],
    };
    const matched = matchHaEntitiesByUniqueId([grouped], [hallLight, frontDoor]);
    expect(matched.devices[0]).toMatchObject({
      status: 'ambiguous',
      candidateKeys: ['ga:1/2/3', 'ga:6/0/1'],
    });
    expect(matched.staying.map((st) => [st.capabilityId, st.reason])).toEqual([
      ['hcp_hall', 'unclear'],
      ['hcp_door', 'unclear'],
    ]);
  });

  it('pairs KNX entities made in Home Assistant UI by group address when UI configs are read', () => {
    const shiftThermostat = nativeDevice(
      'fn:living_shift',
      [
        {
          key: 'climate:3/1/6',
          kind: 'climate',
          ids: ['3/1/1_3/1/3_None_3/1/6'],
        },
      ],
      ['3/1/1', '3/1/3', '3/1/6'],
    );
    const uiLight = entity('ui_light', 'light', 'knx_es_01JD3XAMPLE000000000000001', 'Hall UI light');
    const uiClimate = entity(
      'ui_climate',
      'climate',
      'knx_es_01JD3XAMPLE000000000000002',
      'Living UI climate',
    );
    const uiMissing = entity('ui_missing', 'light', 'knx_es_01JD3XAMPLE000000000000003', 'Not in project UI');
    const uiNoConfig = entity('ui_unread', 'light', 'knx_es_01JD3XAMPLE000000000000004', 'Unread UI');

    const knxUiConfigs = {
      'light.example_ui_light': {
        platform: 'light',
        addresses: { ga_switch: { write: '1/2/3', state: '1/2/4' } },
      },
      'climate.example_ui_climate': {
        platform: 'climate',
        addresses: {
          ga_temperature_current: { state: '3/1/1' },
          ga_temperature_target: { state: '3/1/3' },
          ga_setpoint_shift: { write: '3/1/6', state: '3/1/7', dpt: '6.010' },
        },
        temperatureStep: 0.5,
        setpointShiftStep: 0.2,
        setpointShiftMin: -5,
        setpointShiftMax: 5,
      },
      'light.example_ui_missing': {
        platform: 'light',
        addresses: { ga_switch: { write: '9/9/9' } },
      },
    };

    const info = knxUiEntityToMatchInfo(knxUiConfigs['climate.example_ui_climate']);
    expect(info.uniqueIds).toEqual(['3/1/1_3/1/3_None_3/1/6']);
    expect(info.usesSetpointShift).toBe(true);
    expect(info.setpointShiftStep).toBe(0.2);

    const res = matchHaEntitiesByUniqueId(
      [uiLight, uiClimate, uiMissing, uiNoConfig],
      [hallLight, shiftThermostat],
      { knxUiConfigs },
    );
    expect(res.devices.find((d) => d.deviceId === 'hdv_ui_light')).toMatchObject({
      status: 'matched',
      proofs: [{ kind: 'integration_uid', value: 'knx:1/2/3' }],
    });
    expect(res.devices.find((d) => d.deviceId === 'hdv_ui_climate')).toMatchObject({
      status: 'matched',
      proofs: [{ kind: 'integration_uid', value: 'knx:3/1/1_3/1/3_none_3/1/6' }],
    });
    expect(res.staying.map((s) => [s.deviceId, s.reason])).toEqual([
      ['hdv_ui_missing', 'not_in_project'],
      ['hdv_ui_unread', 'made_in_ha_ui'],
    ]);
  });
});

describe('nativeDeviceRoles', () => {
  const match = (key: string, kind: HouseCapabilityKind): HouseCapabilityMatch => ({
    haCapabilityId: `hcp_${key}`,
    haExternalId: `ent:${key}`,
    haEntityId: null,
    haName: key,
    nativeCapabilityKey: key,
    nativeExternalId: encodeNativeCapabilityId('fn:thermostat', key),
    nativeName: key,
    kind,
    deviceClass: null,
    unit: null,
  });
  const plan = (deviceId: string, deviceName: string, key: string, kind: HouseCapabilityKind) => ({
    deviceId,
    deviceName,
    nativeSourceId: SRC,
    nativeDeviceKey: 'fn:thermostat',
    matchedCapabilities: [match(key, kind)],
  });

  it('gives the native key to the control and makes the reading a part', () => {
    const roles = nativeDeviceRoles([
      plan('hdv_a_humidity', 'A humidity', 'sensor:3/1/9', 'sensor'),
      plan('hdv_b_climate', 'B climate', 'climate:3/1/2', 'climate'),
    ]);
    expect(roles.get('hdv_b_climate')).toEqual({
      main: true,
      externalId: 'fn:thermostat',
      group: ['hdv_b_climate', 'hdv_a_humidity'],
    });
    const part = roles.get('hdv_a_humidity');
    expect(part?.main).toBe(false);
    expect(part?.externalId).toBe(encodeNativeCapabilityId('fn:thermostat', 'sensor:3/1/9'));
    expect(isNativePart({ externalId: part?.externalId ?? '', deviceExternalId: 'fn:thermostat' })).toBe(
      true,
    );
    expect(isNativePart({ externalId: 'fn:thermostat', deviceExternalId: 'fn:thermostat' })).toBe(false);
  });
});

describe('knxClimateControlModeFromHa and shift step isolation', () => {
  it('distinguishes _None (setpoint) from _<shift> (shift) for YAML and UI climate configs without using temperatureStep', () => {
    expect(knxClimateControlModeFromHa('3/1/1_3/1/3_3/1/2_None')).toBe('setpoint');
    expect(knxClimateControlModeFromHa('3/1/1_3/1/3_None_3/1/6')).toBe('shift');
    expect(knxClimateControlModeFromHa('3/1/1_3/1/3_3/1/2_3/1/6')).toBe('shift');
    expect(knxClimateControlModeFromHa('knx_es_01JD3XAMPLE000000000000001')).toBeNull();

    const uiDisplayStepOnly = {
      platform: 'climate',
      addresses: {
        ga_temperature_current: { state: '3/2/1' },
        ga_temperature_target: { state: '3/2/2' },
        ga_setpoint_shift: { write: '3/2/6', dpt: '6.010' },
      },
      temperatureStep: 0.5,
    };
    expect(knxClimateControlModeFromHa('knx_es_01JD3XAMPLE000000000000002', uiDisplayStepOnly)).toBe('shift');
    expect(knxUiEntityToMatchInfo(uiDisplayStepOnly).setpointShiftStep).toBeUndefined();

    const uiDirect = {
      platform: 'climate',
      addresses: {
        ga_temperature_current: { state: '3/3/1' },
        ga_temperature_target: { write: '3/3/2', state: '3/3/3' },
      },
    };
    expect(knxClimateControlModeFromHa('knx_es_01JD3XAMPLE000000000000003', uiDirect)).toBe('setpoint');
  });
});
