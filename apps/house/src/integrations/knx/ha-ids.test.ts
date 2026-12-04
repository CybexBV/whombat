/** Home Assistant's KNX YAML `unique_id`s, built from the addresses Whombat reads from the ETS project. */
import { describe, expect, it } from 'vitest';
import type { EtsProject } from './ets.js';
import { knxGroupAddressesOf, knxHaUniqueIds } from './ha-ids.js';
import { groupEtsProject, type KnxCapabilityAddresses, toNativeDevices } from './mapping.js';

const ref = (ga: string, dpt = '1.001') => ({ ga, dpt });
const ids = (kind: Parameters<typeof knxHaUniqueIds>[0]['kind'], addresses: KnxCapabilityAddresses) =>
  knxHaUniqueIds({ kind, addresses });

describe('Home Assistant KNX unique ids', () => {
  it('builds a light and a switch from their switching address, never the status address', () => {
    expect(ids('light', { switchGa: ref('1/2/3'), switchStatusGa: ref('1/2/4') })).toEqual(['1/2/3']);
    expect(ids('switch', { switchGa: ref('1/2/5'), switchStatusGa: ref('1/2/6') })).toEqual(['1/2/5']);
    // Home Assistant needs `address` (or individual colours, which Whombat doesn't build).
    expect(ids('light', { brightnessGa: ref('1/2/7', '5.001') })).toEqual([]);
    expect(ids('switch', { switchStatusGa: ref('1/2/6') })).toEqual([]);
  });

  it('builds a cover from its up/down and position addresses, with None for a missing one', () => {
    expect(ids('cover', { moveGa: ref('2/1/1', '1.008'), positionGa: ref('2/1/3', '5.001') })).toEqual([
      '2/1/1_2/1/3',
    ]);
    expect(ids('cover', { positionGa: ref('2/1/3', '5.001') })).toEqual(['None_2/1/3']);
    expect(ids('cover', { moveGa: ref('2/1/1', '1.008'), stopGa: ref('2/1/2', '1.010') })).toEqual([
      '2/1/1_None',
    ]);
    expect(ids('cover', { positionStatusGa: ref('2/1/4', '5.001') })).toEqual([]);
  });

  it('builds a climate from its temperature, setpoint and setpoint-shift addresses', () => {
    const sp = { temperatureGa: ref('3/1/1', '9.001'), setpointGa: ref('3/1/2', '9.001') };
    expect(ids('climate', { ...sp, setpointStatusGa: ref('3/1/3', '9.001') })).toEqual([
      '3/1/1_3/1/3_3/1/2_None',
    ]);
    // One setpoint address: Home Assistant reads its state there too.
    expect(ids('climate', sp)).toEqual(['3/1/1_3/1/2_3/1/2_None']);
    // Whombat only reads this setpoint: it pairs only with a Home Assistant thermostat that only reads it too.
    expect(
      ids('climate', { temperatureGa: ref('3/1/1', '9.001'), setpointStatusGa: ref('3/1/3', '9.001') }),
    ).toEqual(['3/1/1_3/1/3_None_None']);
    // Setpoint-shift thermostat (shift-only): pairs with Home Assistant's `{temp}_{state}_None_{shift}` id.
    expect(
      ids('climate', {
        temperatureGa: ref('3/1/1', '9.001'),
        setpointStatusGa: ref('3/1/3', '9.001'),
        setpointShiftGa: ref('3/1/6', '6.010'),
      }),
    ).toEqual(['3/1/1_3/1/3_None_3/1/6']);
    // Thermostat with both direct setpoint write and setpoint shift: pairs with either HA configuration.
    expect(
      ids('climate', {
        ...sp,
        setpointStatusGa: ref('3/1/3', '9.001'),
        setpointShiftGa: ref('3/1/6', '6.010'),
      }),
    ).toEqual(['3/1/1_3/1/3_None_3/1/6', '3/1/1_3/1/3_3/1/2_3/1/6', '3/1/1_3/1/3_3/1/2_None']);
    // Home Assistant needs both the temperature and a setpoint.
    expect(ids('climate', { setpointGa: ref('3/1/2', '9.001') })).toEqual([]);
    expect(ids('climate', { temperatureGa: ref('3/1/1', '9.001'), modeGa: ref('3/1/4', '20.102') })).toEqual(
      [],
    );
  });

  it('builds readings from their state address', () => {
    expect(ids('sensor', { valueGa: ref('4/0/1', '9.001') })).toEqual(['4/0/1']);
    expect(ids('energy', { valueGa: ref('4/0/2', '14.056') })).toEqual(['4/0/2']);
    expect(ids('binary', { valueGa: ref('4/0/3', '1.019') })).toEqual(['4/0/3']);
  });

  it('builds a scene from its address and its number counted from 1, and a button with payload 1', () => {
    expect(ids('scene', { valueGa: ref('5/0/1', '17.001'), sceneNumber: 0 })).toEqual(['5/0/1_1']);
    expect(ids('scene', { valueGa: ref('5/0/1', '17.001'), sceneNumber: 63 })).toEqual(['5/0/1_64']);
    expect(ids('button', { valueGa: ref('5/0/2', '1.017') })).toEqual(['5/0/2_1']);
    expect(ids('scene', { valueGa: ref('5/0/1', '17.001') })).toEqual([]);
  });

  it('builds nothing for a kind Home Assistant gives no YAML entity here', () => {
    expect(ids('fan', { switchGa: ref('6/0/1') })).toEqual([]);
  });
});

describe('KNX devices reported to the house', () => {
  const project: EtsProject = {
    format: 'xml',
    name: 'Example house',
    groupAddresses: [
      {
        id: null,
        address: '1/2/3',
        name: 'Hall light',
        dpt: '1.001',
        groupPath: ['Lights', 'Hall'],
        description: null,
      },
      {
        id: null,
        address: '1/2/4',
        name: 'Hall light status',
        dpt: '1.001',
        groupPath: ['Lights', 'Hall'],
        description: null,
      },
      {
        id: null,
        address: '2/1/1',
        name: 'Study blind up/down',
        dpt: '1.008',
        groupPath: ['Blinds', 'Study'],
        description: null,
      },
      {
        id: null,
        address: '2/1/3',
        name: 'Study blind position',
        dpt: '5.001',
        groupPath: ['Blinds', 'Study'],
        description: null,
      },
      {
        id: null,
        address: '4/0/1',
        name: 'Hall temperature',
        dpt: '9.001',
        groupPath: ['Sensors', 'Hall'],
        description: null,
      },
    ],
    functions: [],
  };
  const devices = groupEtsProject(project);
  const native = toNativeDevices(devices);
  const capOf = (key: string) => native.flatMap((d) => d.capabilities).find((c) => c.key === key);

  it('gives each capability Home Assistant’s YAML id and each device its group addresses', () => {
    expect(capOf('light:1/2/3')?.haUniqueIds).toEqual(['1/2/3']);
    expect(capOf('cover:2/1/1')?.haUniqueIds).toEqual(['2/1/1_2/1/3']);
    expect(capOf('sensor:4/0/1')?.haUniqueIds).toEqual(['4/0/1']);
    const light = native.find((d) => d.capabilities.some((c) => c.key === 'light:1/2/3'));
    expect(light?.identifiers?.groupAddresses).toEqual(['1/2/3', '1/2/4']);
  });

  it('lists each address of a device once', () => {
    const [first] = devices;
    if (!first) throw new Error('no device');
    expect(new Set(knxGroupAddressesOf(first)).size).toBe(knxGroupAddressesOf(first).length);
  });

  it('groups an ETS setpoint-shift thermostat (6.010 and 9.002) and emits its HA shift unique id', () => {
    const shiftProject: EtsProject = {
      format: 'xml',
      name: 'Heating house',
      groupAddresses: [
        {
          id: null,
          address: '3/1/1',
          name: 'Living room actual temperature',
          dpt: '9.001',
          groupPath: ['Heating', 'Living room'],
          description: null,
        },
        {
          id: null,
          address: '3/1/3',
          name: 'Living room target temperature',
          dpt: '9.001',
          groupPath: ['Heating', 'Living room'],
          description: null,
        },
        {
          id: null,
          address: '3/1/6',
          name: 'Living room setpoint shift',
          dpt: '6.010',
          groupPath: ['Heating', 'Living room'],
          description: '0.5K per step',
        },
        {
          id: null,
          address: '3/1/7',
          name: 'Living room setpoint shift status',
          dpt: '6.010',
          groupPath: ['Heating', 'Living room'],
          description: null,
        },
      ],
      functions: [],
    };
    const grouped = groupEtsProject(shiftProject);
    expect(grouped).toHaveLength(1);
    const cap = grouped[0]?.capabilities[0];
    expect(cap).toMatchObject({
      kind: 'climate',
      readOnly: false,
      setpointShiftStep: 0.5,
      addresses: {
        temperatureGa: { ga: '3/1/1', dpt: '9.001' },
        setpointStatusGa: { ga: '3/1/3', dpt: '9.001' },
        setpointShiftGa: { ga: '3/1/6', dpt: '6.010' },
        setpointShiftStatusGa: { ga: '3/1/7', dpt: '6.010' },
      },
    });
    const nat = toNativeDevices(grouped);
    expect(nat[0]?.capabilities[0]?.haUniqueIds).toEqual(['3/1/1_3/1/3_None_3/1/6']);
  });
});
