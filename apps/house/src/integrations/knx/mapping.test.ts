import { classifyCapability } from '@whombat/core';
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
          type: 'FT-2',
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
          name: 'Evening scene 3',
          dpt: '17.001',
          groupPath: ['Living room'],
          description: null,
        },
        {
          id: null,
          address: '7/0/3',
          name: 'Unnumbered scene',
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

    // Outlet switch keeps ETS-given name (no nameKey)
    expect(nativeByName('Coffee outlet').capabilities[0]?.kind).toBe('switch');
    expect(nativeByName('Coffee outlet').capabilities[0]?.meta.deviceClass).toBe('outlet');
    expect(nativeByName('Coffee outlet').capabilities[0]?.meta.nameKey).toBeUndefined();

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

    // Climate: temp, setpoint, HVAC mode 20.102 (HA-bridge parity: heat/off)
    const climateCap = must(byName('Study thermostat').capabilities[0], 'climate cap');
    expect(climateCap.kind).toBe('climate');
    expect(climateCap.hvacModes).toEqual(['heat', 'off']);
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
    expect(cState).toMatchObject({ temperature: 20.5, targetTemp: 21.5, hvacMode: 'heat', on: true });
    const offModeState = must(
      applyTelegramToCapability(
        climateCap,
        cState,
        tg('3/0/4', '20.102', 'frost_protection'),
        '2026-01-15T12:00:03.000Z',
      ),
      'climate off mode',
    ).state;
    expect(offModeState).toMatchObject({ hvacMode: 'off', on: false });
    const heatOffPlan = planKnxAction(climateCap, cState, { kind: 'set_climate_mode', mode: 'off' });
    expect(heatOffPlan.ok).toBe(true);
    if (heatOffPlan.ok) {
      expect(heatOffPlan.writes[0]?.payload).toEqual(new Uint8Array([4])); // frost_protection
    }
    const heatOnPlan = planKnxAction(climateCap, offModeState, { kind: 'set_climate_mode', mode: 'heat' });
    expect(heatOnPlan.ok).toBe(true);
    if (heatOnPlan.ok) {
      expect(heatOnPlan.writes[0]?.payload).toEqual(new Uint8Array([1])); // comfort
    }
    expect(planKnxAction(climateCap, cState, { kind: 'set_temperature', temperature: 50 })).toEqual({
      ok: false,
      errorCode: 'out_of_range',
    });

    // Multi-sensor merged on Hall with Whombat nameKeys
    const hall = byName('Hall');
    expect(hall.capabilities.map((c) => c.deviceClass)).toEqual(['temperature', 'illuminance', 'humidity']);
    expect(nativeByName('Hall').capabilities.map((c) => c.meta.nameKey)).toEqual([
      'temperature',
      'illuminance',
      'humidity',
    ]);

    // Energy: Wh converted to kWh, power sets direction; generic readings carry nameKey, custom name does not
    const hp = byName('Heat pump');
    expect(nativeByName('Heat pump').capabilities.map((c) => c.meta.nameKey)).toEqual(['power', 'energy']);
    expect(nativeByName('Solar yield').capabilities[0]?.meta.nameKey).toBeUndefined();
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

    // Button & Scene (explicit scene number kept; unnumbered scene skipped)
    const btnCap = must(byName('Doorbell').capabilities[0], 'btn cap');
    expect(
      applyTelegramToCapability(btnCap, null, tg('7/0/1', '1.017', true), '2026-01-15T12:00:00.000Z'),
    ).toMatchObject({
      pressed: true,
      state: { lastPressedAt: '2026-01-15T12:00:00.000Z' },
    });
    const sceneCap = must(byName('Evening scene 3').capabilities[0], 'scene cap');
    expect(sceneCap.addresses.sceneNumber).toBe(2);
    const scenePlan = planKnxAction(sceneCap, null, { kind: 'activate_scene' });
    expect(scenePlan.ok).toBe(true);
    if (scenePlan.ok) {
      expect(scenePlan.writes[0]?.payload).toEqual(new Uint8Array([2]));
    }
    expect(devices.find((d) => d.name === 'Unnumbered scene')).toBeUndefined();
  });

  it('keeps door-word relays as unclassified switches even under lighting folders, so classifier gates them as doors', () => {
    const project: EtsProject = {
      format: 'xml',
      name: null,
      functions: [],
      groupAddresses: [
        {
          id: null,
          address: '1/0/1',
          name: 'Gate relay',
          dpt: '1.001',
          groupPath: ['Verlichting en schakelen'],
          description: null,
        },
        {
          id: null,
          address: '1/0/2',
          name: 'Garage door opener',
          dpt: '1.001',
          groupPath: ['Lighting', 'Garage'],
          description: null,
        },
        {
          id: null,
          address: '1/0/3',
          name: 'Pump relay',
          dpt: '1.001',
          groupPath: ['Verlichting en schakelen'],
          description: null,
        },
      ],
    };

    const native = toNativeDevices(groupEtsProject(project));
    const gate = native.find((d) => d.name === 'Gate relay');
    const garage = native.find((d) => d.name === 'Garage door opener');
    const pump = native.find((d) => d.name === 'Pump relay');
    expect(gate?.capabilities[0]?.kind).toBe('switch');
    expect(gate?.capabilities[0]?.meta.deviceClass).toBeNull();
    expect(garage?.capabilities[0]?.kind).toBe('switch');
    expect(garage?.capabilities[0]?.meta.deviceClass).toBeNull();
    // Mixed "Verlichting en schakelen" folder does not force plain relays to light.
    expect(pump?.capabilities[0]?.kind).toBe('switch');

    // Verify server classifier gates Gate relay as a door pulse control (not everyday light).
    const gateCap = gate?.capabilities[0];
    if (!gateCap) throw new Error('missing gate capability');
    const cls = classifyCapability({
      kind: gateCap.kind,
      engine: 'native',
      placement: 'room',
      deviceClass: 'everyday',
      ownerSetClass: false,
      entityDeviceClass: gateCap.meta.deviceClass ?? null,
      name: gateCap.name,
      roomName: gate.suggestedRoom,
      readOnly: gateCap.readOnly,
    });
    expect(cls.seenWith).toBe('doors');
    expect(cls.actedWith).toBe('doors');
    expect(cls.doorKind).toBe('pulse');
  });

  it('sets supportsBrightness only for absolute 5.001 lights, parses multilingual scenes, and handles 20.105 climate', () => {
    const project: EtsProject = {
      format: 'xml',
      name: null,
      functions: [],
      groupAddresses: [
        // Relative-only dimmable light (1.001 + 3.007, no 5.001)
        {
          id: null,
          address: '1/0/1',
          name: 'Porch lamp switch',
          dpt: '1.001',
          groupPath: ['Lighting'],
          description: null,
        },
        {
          id: null,
          address: '1/0/2',
          name: 'Porch lamp dimming',
          dpt: '3.007',
          groupPath: ['Lighting'],
          description: null,
        },
        // Scenes in NL, DE, description-only, and out-of-range
        {
          id: null,
          address: '7/0/1',
          name: 'Scène 5',
          dpt: '17.001',
          groupPath: ['Scenes'],
          description: null,
        },
        {
          id: null,
          address: '7/0/2',
          name: 'Szene 2',
          dpt: '18.001',
          groupPath: ['Scenes'],
          description: null,
        },
        {
          id: null,
          address: '7/0/3',
          name: 'Movie night',
          dpt: '17.001',
          groupPath: ['Scenes'],
          description: 'Scene 12',
        },
        {
          id: null,
          address: '7/0/4',
          name: 'Scene 99',
          dpt: '17.001',
          groupPath: ['Scenes'],
          description: null,
        },
        // Climate with 20.105 controller mode
        {
          id: null,
          address: '3/1/1',
          name: 'Office AC temperature',
          dpt: '9.001',
          groupPath: ['Office'],
          description: null,
        },
        {
          id: null,
          address: '3/1/2',
          name: 'Office AC mode',
          dpt: '20.105',
          groupPath: ['Office'],
          description: null,
        },
      ],
    };

    const devices = groupEtsProject(project);
    const native = toNativeDevices(devices);

    const porch = native.find((d) => d.name === 'Porch lamp');
    expect(porch?.capabilities[0]?.kind).toBe('light');
    expect(porch?.capabilities[0]?.meta.supportsBrightness).toBe(false);

    expect(devices.find((d) => d.name === 'Scène 5')?.capabilities[0]?.addresses.sceneNumber).toBe(4);
    expect(devices.find((d) => d.name === 'Szene 2')?.capabilities[0]?.addresses.sceneNumber).toBe(1);
    expect(devices.find((d) => d.name === 'Movie night')?.capabilities[0]?.addresses.sceneNumber).toBe(11);
    expect(devices.find((d) => d.name === 'Scene 99')).toBeUndefined();

    const officeAc = devices.find((d) => d.name === 'Office AC')?.capabilities[0];
    expect(officeAc?.kind).toBe('climate');
    expect(officeAc?.hvacModes).toEqual(['auto', 'heat', 'cool', 'off', 'fan_only', 'dry']);
  });

  it('guards multilingual compound doors/gates across light/outlet, cover, and contact classes while keeping false friends non-doors', () => {
    const ga = (address: string, name: string, dpt: string, groupPath: string[]) => ({
      id: null,
      address,
      name,
      dpt,
      groupPath,
      description: null,
    });
    const classify = (
      cap: ReturnType<typeof toNativeDevices>[number]['capabilities'][number],
      room: string | null,
    ) =>
      classifyCapability({
        kind: cap.kind,
        engine: 'native',
        placement: 'room',
        deviceClass: 'everyday',
        ownerSetClass: false,
        entityDeviceClass: (cap.meta.deviceClass as string | null) ?? null,
        name: cap.name,
        roomName: room,
        readOnly: cap.readOnly,
      });

    // 1. Light/outlet guard across EN, DE, NL, FR (even inside lighting folders) + false friends stay lights.
    const switchProject: EtsProject = {
      format: 'xml',
      name: null,
      functions: [],
      groupAddresses: [
        ga('1/1/1', 'Frontdoor opener', '1.001', ['Lighting', 'Outside']),
        ga('1/1/2', 'Hoftor', '1.001', ['Beleuchtung', 'Außen']),
        ga('1/1/3', 'Tuinhek', '1.001', ['Verlichting', 'Buiten']),
        ga('1/1/4', 'Portail', '1.001', ['Lumière', 'Extérieur']),
        ga('1/1/5', 'Slagboom', '1.001', ['Verlichting', 'Oprit']),
        ga('1/1/6', 'Hoftor LED', '1.001', ['Außen', 'Sonstiges']),
        ga('1/1/13', 'Schwingtor', '1.001', ['Beleuchtung', 'Außen']),
        ga('1/1/14', 'Torsteuerung', '1.001', ['Beleuchtung', 'Außen']),
        ga('1/1/15', 'Pforte', '1.001', ['Beleuchtung', 'Garten']),
        ga('1/1/16', 'Dooropener', '1.001', ['Lighting', 'Hall']),
        ga('1/1/7', 'Schaltaktor Kanal A Licht', '1.001', ['Beleuchtung', 'EG']),
        ga('1/1/8', 'Ventilator', '1.001', ['Licht', 'Bad']),
        ga('1/1/9', 'Türkis LED', '1.001', ['Licht', 'Wohnzimmer']),
        ga('1/1/10', 'Bibliotheek lamp', '1.001', ['Verlichting', 'Binnen']),
        ga('1/1/11', 'Apotheke Licht', '1.001', ['Beleuchtung', 'EG']),
        ga('1/1/12', 'Motor outlet', '1.001', ['Utility']),
      ],
    };
    const switchDevs = toNativeDevices(groupEtsProject(switchProject));
    for (const doorName of [
      'Frontdoor opener',
      'Hoftor',
      'Tuinhek',
      'Portail',
      'Slagboom',
      'Hoftor LED',
      'Schwingtor',
      'Torsteuerung',
      'Pforte',
      'Dooropener',
    ]) {
      const dev = switchDevs.find((d) => d.name === doorName);
      const cap = dev?.capabilities[0];
      if (!dev || !cap) throw new Error(`missing ${doorName}`);
      expect(cap.kind, doorName).toBe('switch');
      expect(cap.meta.deviceClass, doorName).toBeNull();
      expect(classify(cap, dev.suggestedRoom), doorName).toMatchObject({
        seenWith: 'doors',
        actedWith: 'doors',
        doorKind: 'pulse',
      });
    }
    for (const okLight of [
      'Schaltaktor Kanal A Licht',
      'Ventilator',
      'Türkis LED',
      'Bibliotheek lamp',
      'Apotheke Licht',
    ]) {
      const dev = switchDevs.find((d) => d.name === okLight);
      const cap = dev?.capabilities[0];
      if (!dev || !cap) throw new Error(`missing ${okLight}`);
      expect(cap.kind, okLight).toBe('light');
      expect(classify(cap, dev.suggestedRoom), okLight).toMatchObject({
        seenWith: 'see',
        actedWith: 'use',
        doorKind: null,
      });
    }
    const motorOutlet = switchDevs.find((d) => d.name === 'Motor outlet');
    expect(motorOutlet?.capabilities[0]?.kind).toBe('switch');
    expect(motorOutlet?.capabilities[0]?.meta.deviceClass).toBe('outlet');

    // 2. Cover class: gate/garage/barrier word in the device's own name beats a shutter folder across EN, DE, NL, FR.
    const coverCases: [string, string[], 'gate' | 'garage' | 'door'][] = [
      ['Drivewaygate', ['Shutters', 'Outside'], 'gate'],
      ['Barrier', ['Blinds', 'Outside'], 'door'],
      ['Hoftor', ['Rollladen', 'Außen'], 'gate'],
      ['Schwingtor', ['Jalousie', 'Außen'], 'door'],
      ['Eingangstor', ['Rollladen', 'Außen'], 'door'],
      ['Industrietor', ['Rollladen', 'Halle'], 'door'],
      ['Schranke', ['Rollladen', 'Parkplatz'], 'door'],
      ['Tuinhek', ['Rolluiken', 'Buiten'], 'gate'],
      ['Garagepoort', ['Rolluiken', 'Buiten'], 'garage'],
      ['Portail', ['Volets', 'Extérieur'], 'gate'],
      ['Barrière', ['Volets', 'Extérieur'], 'door'],
      ['Rolltor', ['Rollladen', 'Garage'], 'gate'],
    ];
    for (const [idx, [name, path, expectedClass]] of coverCases.entries()) {
      const proj: EtsProject = {
        format: 'xml',
        name: null,
        functions: [],
        groupAddresses: [
          ga(`2/1/${idx + 1}`, `${name} Auf/Ab`, '1.008', path),
          ga(`2/2/${idx + 1}`, `${name} Stopp`, '1.007', path),
        ],
      };
      const dev = toNativeDevices(groupEtsProject(proj))[0];
      const cap = dev?.capabilities[0];
      if (!dev || !cap) throw new Error(`missing cover ${name}`);
      expect(cap.kind, name).toBe('cover');
      expect(cap.meta.deviceClass, name).toBe(expectedClass);
      expect(classify(cap, dev.suggestedRoom), name).toMatchObject({
        seenWith: 'doors',
        actedWith: 'doors',
        doorKind: 'cover',
      });
    }
    // False-friend cover stays everyday shutter.
    const motorShutterProj: EtsProject = {
      format: 'xml',
      name: null,
      functions: [],
      groupAddresses: [ga('2/3/1', 'Rollladen Motor Auf/Ab', '1.008', ['Rollladen', 'EG'])],
    };
    const motorShutter = toNativeDevices(groupEtsProject(motorShutterProj))[0];
    expect(motorShutter?.capabilities[0]?.meta.deviceClass).toBe('shutter');

    // 3. Contact class: sets door/garage_door from device/GA name so Contact rename still classifies as doors.
    const contactProject: EtsProject = {
      format: 'xml',
      name: null,
      functions: [],
      groupAddresses: [
        ga('6/0/1', 'Frontdoor', '1.001', ['Security', 'Hall']),
        ga('6/0/2', 'Frontdoor contact', '1.019', ['Security', 'Hall']),
        ga('6/0/3', 'Haustür', '1.001', ['Sicherheit', 'Flur']),
        ga('6/0/4', 'Haustür Kontakt', '1.019', ['Sicherheit', 'Flur']),
        ga('6/0/5', 'Voordeur', '1.001', ['Beveiliging', 'Hal']),
        ga('6/0/6', 'Voordeur contact', '1.019', ['Beveiliging', 'Hal']),
        ga('6/0/7', 'Garagepoort', '1.001', ['Buiten', 'Oprit']),
        ga('6/0/8', 'Garagepoort status', '1.019', ['Buiten', 'Oprit']),
        ga('6/0/9', 'Portail', '1.001', ['Extérieur']),
        ga('6/0/10', 'Portail contact', '1.019', ['Extérieur']),
        ga('6/0/11', 'Bibliotheek raam contact', '1.019', ['Binnen']),
      ],
    };
    const contactDevs = toNativeDevices(groupEtsProject(contactProject));
    for (const [name, expectedDc] of [
      ['Frontdoor', 'door'],
      ['Haustür', 'door'],
      ['Voordeur', 'door'],
      ['Garagepoort', 'garage_door'],
      ['Portail', 'door'],
    ] as const) {
      const dev = contactDevs.find((d) => d.name === name);
      const contactCap = dev?.capabilities.find((c) => c.kind === 'binary');
      if (!dev || !contactCap) throw new Error(`missing contact on ${name}`);
      expect(contactCap.name, name).toBe('Contact');
      expect(contactCap.meta.nameKey, name).toBe('contact');
      expect(contactCap.meta.deviceClass, name).toBe(expectedDc);
      // Even with a neutral room name and renamed capability "Contact", deviceClass guarantees doors gate.
      expect(classify(contactCap, 'Hal'), name).toMatchObject({ seenWith: 'doors', isContact: true });
    }
    const bibWindow = contactDevs.find((d) => d.name === 'Bibliotheek raam')?.capabilities[0];
    expect(bibWindow?.meta.deviceClass).toBe('window');
  });

  it('reports closing/opening without a fabricated position for a statusless door-class cover position command', () => {
    const project: EtsProject = {
      format: 'xml',
      name: null,
      functions: [],
      groupAddresses: [
        {
          id: null,
          address: '2/4/1',
          name: 'Garage door position',
          dpt: '5.001',
          groupPath: ['Outside'],
          description: null,
        },
      ],
    };
    const dev = groupEtsProject(project)[0];
    const cap = dev?.capabilities[0];
    if (!cap) throw new Error('missing garage door cover capability');
    expect(cap.kind).toBe('cover');
    expect(cap.deviceClass).toBe('garage');
    expect(cap.addresses.moveGa).toBeUndefined();
    expect(cap.addresses.positionStatusGa).toBeUndefined();

    // Any command written to positionGa (by Whombat or another bus device) reports closing and never fabricates position: 0 or closed.
    const closing = applyTelegramToCapability(
      cap,
      null,
      tg('2/4/1', '5.001', 100),
      '2026-01-15T12:00:00.000Z',
    );
    expect(closing?.state.coverState).toBe('closing');
    expect(closing?.state.position).toBeUndefined();

    // Open write (KNX 0%) from another bus device also reports opening and never fabricates position: 100 or open.
    const opening = applyTelegramToCapability(
      cap,
      closing?.state ?? null,
      tg('2/4/1', '5.001', 0),
      '2026-01-15T12:00:01.000Z',
    );
    expect(opening?.state.coverState).toBe('opening');
    expect(opening?.state.position).toBeUndefined();

    // A GroupValue_Response from the actuator updates the actual reported position and closed/open state.
    const reported = applyTelegramToCapability(
      cap,
      opening?.state ?? null,
      tg('2/4/1', '5.001', 100, ApciType.GROUP_VALUE_RESPONSE),
      '2026-01-15T12:00:05.000Z',
    );
    expect(reported?.state).toMatchObject({ position: 0, coverState: 'closed' });

    // Subsequent open write drops the old final position and reports opening.
    const reopening = applyTelegramToCapability(
      cap,
      reported?.state ?? null,
      tg('2/4/1', '5.001', 0),
      '2026-01-15T12:00:06.000Z',
    );
    expect(reopening?.state.coverState).toBe('opening');
    expect(reopening?.state.position).toBeUndefined();
  });

  it('never builds a climate from a standalone DPT 9.002 or 6.010 shift without a 9.001 setpoint', () => {
    const project: EtsProject = {
      format: 'xml',
      name: null,
      functions: [],
      groupAddresses: [
        {
          id: null,
          address: '4/1/1',
          name: 'Solar collector delta T',
          dpt: '9.002',
          groupPath: ['Heating'],
          description: null,
        },
        {
          id: null,
          address: '4/2/1',
          name: 'Hall setpoint shift',
          dpt: '6.010',
          groupPath: ['Heating'],
          description: null,
        },
        {
          id: null,
          address: '4/3/1',
          name: 'Study temperature',
          dpt: '9.001',
          groupPath: ['Study'],
          description: null,
        },
        {
          id: null,
          address: '4/3/2',
          name: 'Study temperature difference',
          dpt: '9.002',
          groupPath: ['Study'],
          description: null,
        },
        {
          id: null,
          address: '4/4/1',
          name: 'Bedroom temperature',
          dpt: '9.001',
          groupPath: ['Bedroom'],
          description: null,
        },
        {
          id: null,
          address: '4/4/2',
          name: 'Bedroom setpoint',
          dpt: '9.001',
          groupPath: ['Bedroom'],
          description: null,
        },
        {
          id: null,
          address: '4/4/3',
          name: 'Bedroom setpoint shift',
          dpt: '9.002',
          groupPath: ['Bedroom'],
          description: null,
        },
      ],
    };

    const devices = groupEtsProject(project);
    const solar = devices.find((d) => d.capabilities.some((c) => c.addresses.valueGa?.ga === '4/1/1'));
    expect(solar?.capabilities[0]?.kind).toBe('sensor');

    const hallShift = devices.find((d) => d.capabilities.some((c) => c.addresses.valueGa?.ga === '4/2/1'));
    expect(hallShift?.capabilities[0]?.kind).toBe('sensor');

    const study = devices.find((d) => d.name.toLowerCase().includes('study'));
    expect(study?.capabilities.some((c) => c.kind === 'climate')).toBe(false);

    const bedroom = devices.find((d) => d.name.toLowerCase().includes('bedroom'));
    const bedroomClimate = bedroom?.capabilities.find((c) => c.kind === 'climate');
    expect(bedroomClimate?.addresses.setpointStatusGa?.ga).toBe('4/4/2');
    expect(bedroomClimate?.addresses.setpointShiftGa?.ga).toBe('4/4/3');
  });

  it('requires shift naming for DPT 9.002 and bare 6 so an unnamed 9.002 difference stays a sensor beside an absolute climate', () => {
    const project: EtsProject = {
      format: 'knxproj',
      name: 'Delta check',
      functions: [
        {
          id: 'F-living',
          name: 'Living thermostat',
          type: 'FT-7',
          roomName: 'Living room',
          groupAddresses: [
            { address: '4/5/1', role: null },
            { address: '4/5/2', role: null },
            { address: '4/5/3', role: null },
            { address: '4/5/4', role: null },
          ],
        },
        {
          id: 'F-bath',
          name: 'Bath thermostat',
          type: 'FT-7',
          roomName: 'Bathroom',
          groupAddresses: [
            { address: '4/6/1', role: null },
            { address: '4/6/2', role: null },
            { address: '4/6/3', role: null },
          ],
        },
      ],
      groupAddresses: [
        {
          id: 'g1',
          address: '4/5/1',
          name: 'Living temperature',
          dpt: '9.001',
          groupPath: ['Living'],
          description: null,
        },
        {
          id: 'g2',
          address: '4/5/2',
          name: 'Living setpoint',
          dpt: '9.001',
          groupPath: ['Living'],
          description: null,
        },
        {
          id: 'g3',
          address: '4/5/3',
          name: 'Living difference',
          dpt: '9.002',
          groupPath: ['Living'],
          description: null,
        },
        {
          id: 'g4',
          address: '4/5/4',
          name: 'Living step count',
          dpt: 'DPT-6',
          groupPath: ['Living'],
          description: null,
        },
        {
          id: 'g5',
          address: '4/6/1',
          name: 'Bath temperature',
          dpt: '9.001',
          groupPath: ['Bath'],
          description: null,
        },
        {
          id: 'g6',
          address: '4/6/2',
          name: 'Bath setpoint',
          dpt: '9.001',
          groupPath: ['Bath'],
          description: null,
        },
        {
          id: 'g7',
          address: '4/6/3',
          name: 'Bath steps',
          dpt: '6.010',
          groupPath: ['Bath'],
          description: null,
        },
      ],
    };

    const devices = groupEtsProject(project);
    const living = devices.find((d) => d.key === 'fn:F-living');
    expect(living).toBeDefined();
    const climate = living?.capabilities.find((c) => c.kind === 'climate');
    expect(climate?.addresses.temperatureGa?.ga).toBe('4/5/1');
    expect(climate?.addresses.setpointGa?.ga).toBe('4/5/2');
    expect(climate?.addresses.setpointShiftGa).toBeUndefined();

    const deltaSensor = living?.capabilities.find(
      (c) => c.kind === 'sensor' && c.addresses.valueGa?.ga === '4/5/3',
    );
    expect(deltaSensor?.addresses.valueGa).toEqual({ ga: '4/5/3', dpt: '9.002' });

    const bare6Sensor = living?.capabilities.find(
      (c) => c.kind === 'sensor' && c.addresses.valueGa?.ga === '4/5/4',
    );
    expect(bare6Sensor?.addresses.valueGa).toEqual({ ga: '4/5/4', dpt: '6' });

    // DPT 6.010 still attaches in setpoint context even without a shift word in its name.
    const bath = devices.find((d) => d.key === 'fn:F-bath');
    const bathClimate = bath?.capabilities.find((c) => c.kind === 'climate');
    expect(bathClimate?.addresses.setpointShiftGa).toEqual({ ga: '4/6/3', dpt: '6.010' });
  });
});
