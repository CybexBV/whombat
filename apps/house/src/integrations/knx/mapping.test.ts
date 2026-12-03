import { describe, expect, it } from 'vitest';
import { encodeDpt } from './dpt.js';
import type { EtsProject } from './ets.js';
import {
  applyTelegramToCapability,
  groupEtsProject,
  planKnxAction,
  readableAddressesOf,
  toNativeDevices,
} from './mapping.js';
import { ApciType, CemiMessageCode, type KnxCemiTelegram } from './protocol.js';

function tg(
  ga: string,
  dpt: string,
  val: unknown,
  apci: number = ApciType.GROUP_VALUE_WRITE,
): KnxCemiTelegram {
  const enc = encodeDpt(dpt, val);
  return {
    messageCode: CemiMessageCode.L_DATA_IND,
    confirmError: false,
    sourceAddress: '1.1.10',
    destinationAddress: ga,
    isGroupAddress: true,
    apci,
    shortData: enc.shortData,
    payload: enc.payload,
  };
}

describe('KNX grouping, DPT mapping, state updates, and action planning', () => {
  it('groups ETS 6 functions into single devices and keeps room suggestions', () => {
    const project: EtsProject = {
      format: 'knxproj',
      name: 'Villa',
      groupAddresses: [
        { id: 'ga1', address: '1/0/1', name: 'Sw', dpt: '1.001', groupPath: ['Lights'], description: null },
        { id: 'ga2', address: '1/0/2', name: 'Fb', dpt: '1.001', groupPath: ['Lights'], description: null },
        { id: 'ga3', address: '1/0/3', name: 'Dim', dpt: '5.001', groupPath: ['Lights'], description: null },
        {
          id: 'ga4',
          address: '1/0/4',
          name: 'DimFb',
          dpt: '5.001',
          groupPath: ['Lights'],
          description: null,
        },
      ],
      functions: [
        {
          id: 'F-1',
          name: 'Dining pendant',
          type: 'FT-8',
          roomName: 'Dining room',
          groupAddresses: [
            { address: '1/0/1', role: 'SwitchOnOff' },
            { address: '1/0/2', role: 'InfoOnOff' },
            { address: '1/0/3', role: 'DimmingValue' },
            { address: '1/0/4', role: 'InfoDimmingValue' },
          ],
        },
      ],
    };

    const devices = groupEtsProject(project);
    expect(devices).toHaveLength(1);
    expect(devices[0]?.key).toBe('fn:F-1');
    expect(devices[0]?.suggestedRoom).toBe('Dining room');
    expect(devices[0]?.capabilities[0]?.kind).toBe('light');
    expect(devices[0]?.capabilities[0]?.addresses).toEqual({
      switchGa: { ga: '1/0/1', dpt: '1.001' },
      switchStatusGa: { ga: '1/0/2', dpt: '1.001' },
      brightnessGa: { ga: '1/0/3', dpt: '5.001' },
      brightnessStatusGa: { ga: '1/0/4', dpt: '5.001' },
    });
    // Readable addresses query ONLY status addresses, never command addresses.
    expect(readableAddressesOf(devices)).toEqual(['1/0/2', '1/0/4']);
  });

  it('merges split role-folder trees (Switch / Status / Dimming) into one device', () => {
    const project: EtsProject = {
      format: 'xml',
      name: null,
      functions: [],
      groupAddresses: [
        {
          id: null,
          address: '1/0/5',
          name: 'Kitchen island',
          dpt: '1.001',
          groupPath: ['Lighting', 'Switch'],
          description: null,
        },
        {
          id: null,
          address: '1/1/5',
          name: 'Kitchen island',
          dpt: '1.001',
          groupPath: ['Lighting', 'Status'],
          description: null,
        },
        {
          id: null,
          address: '1/2/5',
          name: 'Kitchen island',
          dpt: '3.007',
          groupPath: ['Lighting', 'Dimming'],
          description: null,
        },
        {
          id: null,
          address: '1/3/5',
          name: 'Kitchen island',
          dpt: '5.001',
          groupPath: ['Lighting', 'Brightness'],
          description: null,
        },
      ],
    };

    const devices = groupEtsProject(project);
    expect(devices).toHaveLength(1);
    const firstDev = devices[0];
    expect(firstDev?.name).toBe('Kitchen island');
    const cap = firstDev?.capabilities[0];
    if (!cap) throw new Error('expected light capability');
    expect(cap.kind).toBe('light');
    expect(cap.addresses.switchGa?.ga).toBe('1/0/5');
    expect(cap.addresses.switchStatusGa?.ga).toBe('1/1/5');
    expect(cap.addresses.dimmingGa?.ga).toBe('1/2/5');
    expect(cap.addresses.brightnessGa?.ga).toBe('1/3/5');
  });

  it('maps every required KNX DPT to the right Whombat capability kind, meta, state, and actions', () => {
    const project: EtsProject = {
      format: 'xml',
      name: null,
      functions: [],
      groupAddresses: [
        // Outlet switch
        {
          id: null,
          address: '1/0/10',
          name: 'Coffee outlet switch',
          dpt: '1.001',
          groupPath: ['Kitchen'],
          description: null,
        },
        {
          id: null,
          address: '1/0/11',
          name: 'Coffee outlet status',
          dpt: '1.001',
          groupPath: ['Kitchen'],
          description: null,
        },
        // Generic unclassified switch (e.g. gate relay left to server classifier)
        {
          id: null,
          address: '1/0/20',
          name: 'Driveway gate',
          dpt: '1.001',
          groupPath: ['Outside'],
          description: null,
        },
        // Cover: blind with up/down, stop, position, position status, tilt
        {
          id: null,
          address: '2/0/1',
          name: 'South blind up/down',
          dpt: '1.008',
          groupPath: ['Living room'],
          description: null,
        },
        {
          id: null,
          address: '2/0/2',
          name: 'South blind stop',
          dpt: '1.009',
          groupPath: ['Living room'],
          description: null,
        },
        {
          id: null,
          address: '2/0/3',
          name: 'South blind position',
          dpt: '5.001',
          groupPath: ['Living room'],
          description: null,
        },
        {
          id: null,
          address: '2/0/4',
          name: 'South blind position status',
          dpt: '5.001',
          groupPath: ['Living room'],
          description: null,
        },
        {
          id: null,
          address: '2/0/5',
          name: 'South blind tilt',
          dpt: '5.001',
          groupPath: ['Living room'],
          description: null,
        },
        // Climate: temperature, setpoint, setpoint status, HVAC mode 20.102
        {
          id: null,
          address: '3/0/1',
          name: 'Study thermostat temperature',
          dpt: '9.001',
          groupPath: ['Study'],
          description: null,
        },
        {
          id: null,
          address: '3/0/2',
          name: 'Study thermostat setpoint',
          dpt: '9.001',
          groupPath: ['Study'],
          description: null,
        },
        {
          id: null,
          address: '3/0/3',
          name: 'Study thermostat setpoint status',
          dpt: '9.001',
          groupPath: ['Study'],
          description: null,
        },
        {
          id: null,
          address: '3/0/4',
          name: 'Study thermostat HVAC mode',
          dpt: '20.102',
          groupPath: ['Study'],
          description: null,
        },
        // Sensors: temp, lux, humidity
        {
          id: null,
          address: '4/0/1',
          name: 'Hall temperature',
          dpt: '9.001',
          groupPath: ['Hall'],
          description: null,
        },
        {
          id: null,
          address: '4/0/2',
          name: 'Hall lux',
          dpt: '9.004',
          groupPath: ['Hall'],
          description: null,
        },
        {
          id: null,
          address: '4/0/3',
          name: 'Hall humidity',
          dpt: '9.007',
          groupPath: ['Hall'],
          description: null,
        },
        // Energy: power 14.056, energy Wh 13.010, energy kWh 13.013
        {
          id: null,
          address: '5/0/1',
          name: 'Heat pump power',
          dpt: '14.056',
          groupPath: ['Utility'],
          description: null,
        },
        {
          id: null,
          address: '5/0/2',
          name: 'Heat pump energy',
          dpt: '13.010',
          groupPath: ['Utility'],
          description: null,
        },
        {
          id: null,
          address: '5/0/3',
          name: 'Solar yield',
          dpt: '13.013',
          groupPath: ['Utility'],
          description: null,
        },
        // Window & door contacts (1.019)
        {
          id: null,
          address: '6/0/1',
          name: 'Bedroom window contact',
          dpt: '1.019',
          groupPath: ['Bedroom'],
          description: null,
        },
        {
          id: null,
          address: '6/0/2',
          name: 'Front door contact',
          dpt: '1.019',
          groupPath: ['Hall'],
          description: null,
        },
        // Button & Scene
        {
          id: null,
          address: '7/0/1',
          name: 'Doorbell',
          dpt: '1.017',
          groupPath: ['Hall'],
          description: null,
        },
        {
          id: null,
          address: '7/0/2',
          name: 'Evening scene',
          dpt: '17.001',
          groupPath: ['Living room'],
          description: null,
        },
      ],
    };

    const devices = groupEtsProject(project);
    const native = toNativeDevices(devices);
    const must = <T>(val: T | undefined | null, label: string): T => {
      if (val === undefined || val === null) throw new Error(`missing ${label}`);
      return val;
    };
    const byName = (name: string) =>
      must(
        devices.find((d) => d.name === name),
        name,
      );
    const nativeByName = (name: string) =>
      must(
        native.find((d) => d.name === name),
        `native ${name}`,
      );

    // Outlet switch
    expect(nativeByName('Coffee outlet').capabilities[0]?.kind).toBe('switch');
    expect(nativeByName('Coffee outlet').capabilities[0]?.meta.deviceClass).toBe('outlet');

    // Unclassified switch
    expect(nativeByName('Driveway gate').capabilities[0]?.kind).toBe('switch');
    expect(nativeByName('Driveway gate').capabilities[0]?.meta.deviceClass).toBeNull();

    // Cover: blind with position inversion (KNX 25% down = Whombat 75% open)
    const blindCap = must(byName('South blind').capabilities[0], 'blind cap');
    expect(nativeByName('South blind').capabilities[0]?.meta).toMatchObject({
      deviceClass: 'blind',
      supportsPosition: true,
      supportsStop: true,
      supportsTilt: true,
    });
    const blindState = must(
      applyTelegramToCapability(blindCap, null, tg('2/0/4', '5.001', 25), '2026-01-15T12:00:00.000Z'),
      'blind state',
    );
    expect(blindState.state).toMatchObject({ position: 75, coverState: 'open' });
    const closedState = applyTelegramToCapability(
      blindCap,
      null,
      tg('2/0/4', '5.001', 100),
      '2026-01-15T12:00:00.000Z',
    );
    expect(closedState?.state).toMatchObject({ position: 0, coverState: 'closed' });
    // Setting Whombat position 80% writes KNX 20% (51/255)
    const posPlan = planKnxAction(blindCap, blindState.state, { kind: 'set_cover', position: 80 });
    expect(posPlan.ok).toBe(true);
    if (posPlan.ok) {
      expect(posPlan.writes[0]?.ga).toBe('2/0/3');
      expect(posPlan.writes[0]?.payload).toEqual(new Uint8Array([Math.round((20 / 100) * 255)]));
    }

    // Climate: temp, setpoint, HVAC mode 20.102
    const climateCap = must(byName('Study thermostat').capabilities[0], 'climate cap');
    expect(climateCap.kind).toBe('climate');
    expect(climateCap.hvacModes).toEqual(['auto', 'comfort', 'standby', 'eco', 'frost_protection']);
    let cState = must(
      applyTelegramToCapability(climateCap, null, tg('3/0/1', '9.001', 20.5), '2026-01-15T12:00:00.000Z'),
      'climate temp',
    ).state;
    cState = must(
      applyTelegramToCapability(climateCap, cState, tg('3/0/3', '9.001', 21.5), '2026-01-15T12:00:01.000Z'),
      'climate setpoint',
    ).state;
    cState = must(
      applyTelegramToCapability(
        climateCap,
        cState,
        tg('3/0/4', '20.102', 'comfort'),
        '2026-01-15T12:00:02.000Z',
      ),
      'climate mode',
    ).state;
    expect(cState).toMatchObject({ temperature: 20.5, targetTemp: 21.5, hvacMode: 'comfort', on: true });
    expect(planKnxAction(climateCap, cState, { kind: 'set_temperature', temperature: 50 })).toEqual({
      ok: false,
      errorCode: 'out_of_range',
    });

    // Multi-sensor merged on Hall
    const hall = byName('Hall');
    expect(hall.capabilities.map((c) => c.deviceClass)).toEqual(['temperature', 'illuminance', 'humidity']);

    // Energy: Wh converted to kWh, power sets direction
    const hp = byName('Heat pump');
    const powerCap = must(
      hp.capabilities.find((c) => c.deviceClass === 'power'),
      'power cap',
    );
    const energyWhCap = must(
      hp.capabilities.find((c) => c.deviceClass === 'energy'),
      'energy cap',
    );
    expect(
      applyTelegramToCapability(powerCap, null, tg('5/0/1', '14.056', 1420), '2026-01-15T12:00:00.000Z')
        ?.state,
    ).toMatchObject({
      powerW: 1420,
      direction: 'import',
    });
    expect(
      applyTelegramToCapability(energyWhCap, null, tg('5/0/2', '13.010', 12500), '2026-01-15T12:00:00.000Z')
        ?.state,
    ).toMatchObject({
      energyKwh: 12.5,
    });
    const solarCap = must(byName('Solar yield').capabilities[0], 'solar cap');
    expect(
      applyTelegramToCapability(solarCap, null, tg('5/0/3', '13.013', 310), '2026-01-15T12:00:00.000Z')
        ?.state,
    ).toMatchObject({
      energyKwh: 310,
    });

    // Contacts (1.019)
    const winCap = must(byName('Bedroom window').capabilities[0], 'win cap');
    const doorCap = must(byName('Front door').capabilities[0], 'door cap');
    expect(winCap.deviceClass).toBe('window');
    expect(doorCap.deviceClass).toBe('door');
    expect(
      applyTelegramToCapability(doorCap, null, tg('6/0/2', '1.019', true), '2026-01-15T12:00:00.000Z')?.state,
    ).toMatchObject({
      contactOpen: true,
      on: true,
    });
    expect(planKnxAction(doorCap, null, { kind: 'turn_on' })).toEqual({ ok: false, errorCode: 'read_only' });

    // Button & Scene
    const btnCap = must(byName('Doorbell').capabilities[0], 'btn cap');
    expect(
      applyTelegramToCapability(btnCap, null, tg('7/0/1', '1.017', true), '2026-01-15T12:00:00.000Z'),
    ).toMatchObject({
      pressed: true,
      state: { lastPressedAt: '2026-01-15T12:00:00.000Z' },
    });
    expect(
      planKnxAction(must(byName('Evening scene').capabilities[0], 'scene cap'), null, {
        kind: 'activate_scene',
      }).ok,
    ).toBe(true);
  });
});
