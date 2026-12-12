import { describe, expect, it } from 'vitest';
import { validateDeviceModelDescriptor } from './framework.js';
import {
  closedPercentToShellyCoverPos,
  decodeShellyCoIoTSensors,
  decodeShellyGen1Payload,
  decodeShellyGen2Payload,
  describeShellyCapabilities,
  extractShellyComponents,
  extractShellyRelayChannels,
  isShellyReadOnlyPath,
  normalizeShellyGen1RollerState,
  parseShellyCoIoTPacket,
  parseShellyDeviceInfo,
  shellyColorTempPercentToKelvin,
  shellyCoverPosToClosedPercent,
  shellyKelvinToColorTempPercent,
} from './shelly.js';

/** Builds a minimal CoAP 0.30 (CoIoT) packet for testing without Buffer. */
function buildCoIoTPacket(globalDevId: string, payloadJson: string): Uint8Array {
  const idBytes = Array.from(globalDevId, (ch) => ch.charCodeAt(0));
  const payloadBytes = Array.from(payloadJson, (ch) => ch.charCodeAt(0));
  // Option 3332: delta=14 (extended 16-bit: 3332 - 269 = 3063 = 0x0BF7)
  const deltaExt = 3332 - 269;
  const optHeader: number[] = [];
  if (idBytes.length < 13) {
    optHeader.push((14 << 4) | idBytes.length, (deltaExt >> 8) & 0xff, deltaExt & 0xff);
  } else {
    optHeader.push((14 << 4) | 13, (deltaExt >> 8) & 0xff, deltaExt & 0xff, idBytes.length - 13);
  }
  return new Uint8Array([0x50, 0x1e, 0x00, 0x01, ...optHeader, ...idBytes, 0xff, ...payloadBytes]);
}

describe('Shelly shared hardware definitions, capabilities, and decoders', () => {
  it('enforces read-only paths and pure conversions', () => {
    expect(isShellyReadOnlyPath('/status')).toBe(true);
    expect(isShellyReadOnlyPath('/rpc/Shelly.GetStatus')).toBe(true);
    expect(isShellyReadOnlyPath('/relay/0?turn=on')).toBe(false);
    expect(isShellyReadOnlyPath('/rpc/Switch.Set')).toBe(false);

    expect(shellyKelvinToColorTempPercent(2700)).toBe(0);
    expect(shellyKelvinToColorTempPercent(6500)).toBe(100);
    expect(shellyColorTempPercentToKelvin(50)).toBe(4600);
    expect(shellyCoverPosToClosedPercent(100)).toBe(0);
    expect(shellyCoverPosToClosedPercent(0)).toBe(100);
    expect(closedPercentToShellyCoverPos(25)).toBe(75);
    expect(normalizeShellyGen1RollerState('stop', 100, false)).toBe('open');
    expect(normalizeShellyGen1RollerState('stop', 0, false)).toBe('closed');
    expect(normalizeShellyGen1RollerState('open', 50, false)).toBe('opening');
    expect(normalizeShellyGen1RollerState('stop', 50, true)).toBe('calibrating');
  });

  it('parses Gen 1 and Gen 2/3/4 /shelly identity payloads and rejects invalid shapes', () => {
    expect(
      parseShellyDeviceInfo({
        type: 'SHPLG-S',
        mac: 'aabbccddeeff',
        fw: '20230913-112531/v1.14.0',
        auth: true,
      }),
    ).toEqual({
      gen: 1,
      model: 'SHPLG-S',
      id: null,
      mac: 'AABBCCDDEEFF',
      firmware: '20230913-112531/v1.14.0',
      app: null,
      authRequired: true,
      sleepMode: false,
    });

    expect(
      parseShellyDeviceInfo({
        gen: 3,
        model: 'S3SW-001P16EU',
        id: 'shelly1pmg3-08927250b940',
        mac: '08927250b940',
        ver: '1.4.4',
        app: 'S1PMG3',
        auth_en: false,
      }),
    ).toEqual({
      gen: 3,
      model: 'S3SW-001P16EU',
      id: 'shelly1pmg3-08927250b940',
      mac: '08927250B940',
      firmware: '1.4.4',
      app: 'S1PMG3',
      authRequired: false,
      sleepMode: false,
    });

    expect(parseShellyDeviceInfo({ gen: 9, model: 'Unknown' })).toBeNull();
    expect(parseShellyDeviceInfo('not-an-object')).toBeNull();
  });

  it('extracts typed components and excludes dedicated energy meters', () => {
    expect(
      extractShellyComponents(1, {
        relays: [{ ison: true }, { ison: false }],
        meters: [{ power: 120.5, total: 60_000 }],
      }),
    ).toEqual([
      { kind: 'switch', channel: 0 },
      { kind: 'switch', channel: 1 },
    ]);
    expect(extractShellyRelayChannels(1, { relays: [{ ison: true }] })).toEqual([0]);

    // Dedicated energy meters have no writable components
    expect(
      extractShellyComponents(1, {
        relays: [{ ison: true }],
        emeters: [{ power: 120, is_valid: true }],
      }),
    ).toEqual([]);
    expect(
      extractShellyComponents(2, {
        'switch:0': { output: true },
        'em:0': { total_act_power: 1000 },
      }),
    ).toEqual([]);

    const gen2Model = describeShellyCapabilities(2, {
      'cct:0': { output: true, brightness: 80, ct: 3200 },
      'temperature:0': { tC: 21.4 },
    });
    expect(validateDeviceModelDescriptor(gen2Model)).toEqual([]);
    expect(gen2Model.capabilities).toEqual([
      { kind: 'cct', channel: 0, features: ['color_temp'], controllableHardware: true },
      { kind: 'sensor', controllableHardware: false },
    ]);
  });

  it('decodes Shelly Gen 1 switches, dimmers/RGBW, rollers, energy meters (filtering invalid), and sensors', () => {
    const plug = decodeShellyGen1Payload({
      relays: [{ ison: true }],
      meters: [{ power: 45.67, total: 90_000 }],
      tmp: { tC: 32.14 },
    });
    expect(plug).toEqual([
      { key: 'on', reading: { kind: 'on', on: true } },
      { key: 'power', reading: { kind: 'number', value: 45.7, unit: 'W' } },
      { key: 'total', reading: { kind: 'number', value: 1.5, unit: 'kWh' } },
      { key: 'temperature', reading: { kind: 'number', value: 32.1, unit: '°C' } },
    ]);

    const em3 = decodeShellyGen1Payload({
      emeters: [
        { power: 100, voltage: 231.2, current: 0.45, total: 1000, total_returned: 200, is_valid: true },
        { power: 200, voltage: 232.0, current: 0.85, total: 2000, total_returned: 0, is_valid: true },
        { power: 999, voltage: 0, current: 0, total: 9999, is_valid: false },
      ],
    });
    expect(em3).toContainEqual({ key: 'power', reading: { kind: 'number', value: 300, unit: 'W' } });
    expect(em3).toContainEqual({ key: 'energy-import', reading: { kind: 'number', value: 3, unit: 'kWh' } });
    expect(em3).toContainEqual({
      key: 'energy-export',
      reading: { kind: 'number', value: 0.2, unit: 'kWh' },
    });
    expect(em3.find((o) => o.key === 'power-l3')).toBeUndefined();

    const lightOff = decodeShellyGen1Payload({
      lights: [{ ison: false, brightness: 80, temp: 3000, red: 255, green: 0, blue: 0, white: 0 }],
    });
    expect(lightOff).toContainEqual({ key: 'level', reading: { kind: 'number', value: 0, unit: '%' } });
    expect(lightOff).toContainEqual({
      key: 'color-temp',
      reading: { kind: 'number', value: 3000, unit: 'K' },
    });
    expect(lightOff).toContainEqual({ key: 'color', reading: { kind: 'colour', hue: 0, saturation: 100 } });
  });

  it('decodes Shelly Gen 2/3/4 switches, covers, lights, 3-phase EM, and respects dedicated temperature precedence', () => {
    const sw = decodeShellyGen2Payload({
      'temperature:0': { tC: 20.5 },
      'switch:0': {
        output: true,
        apower: 125.44,
        voltage: 230.4,
        current: 0.544,
        aenergy: { total: 12_345 },
        temperature: { tC: 48.2 },
      },
      'cover:0': { state: 'stopped', current_pos: 75 },
    });
    expect(sw).toContainEqual({ key: 'temperature', reading: { kind: 'number', value: 20.5, unit: '°C' } });
    expect(sw).toContainEqual({ key: 'on', reading: { kind: 'on', on: true } });
    expect(sw).toContainEqual({ key: 'power', reading: { kind: 'number', value: 125.4, unit: 'W' } });
    expect(sw).toContainEqual({ key: 'total', reading: { kind: 'number', value: 12.345, unit: 'kWh' } });
    expect(sw).toContainEqual({ key: 'position', reading: { kind: 'number', value: 25, unit: '%' } });

    const em = decodeShellyGen2Payload({
      'em:0': {
        a_act_power: 400,
        b_act_power: 200,
        c_act_power: -100,
        total_act_power: 500,
        a_voltage: 230.1,
        total_current: 2.5,
      },
      'emdata:0': {
        total_act: 5432,
        total_act_ret: 1200,
        a_total_act_energy: 2000,
      },
    });
    expect(em).toContainEqual({ key: 'power', reading: { kind: 'number', value: 500, unit: 'W' } });
    expect(em).toContainEqual({ key: 'power-l3', reading: { kind: 'number', value: -100, unit: 'W' } });
    expect(em).toContainEqual({
      key: 'energy-import',
      reading: { kind: 'number', value: 5.432, unit: 'kWh' },
    });
    expect(em).toContainEqual({ key: 'energy-export', reading: { kind: 'number', value: 1.2, unit: 'kWh' } });
  });

  it('parses CoIoT 0.30 binary UDP packets without Buffer and decodes sensors', () => {
    const pktBytes = buildCoIoTPacket(
      'SHHT-1#C8C9A318CECB#2',
      JSON.stringify({
        G: [
          [0, 3101, 21.46],
          [0, 3103, 52.3],
          [0, 3111, 88],
          [0, 6106, 1],
        ],
      }),
    );
    const parsed = parseShellyCoIoTPacket(pktBytes);
    expect(parsed).toEqual({
      code: 0x1e,
      globalDevId: 'SHHT-1#C8C9A318CECB#2',
      sensors: [
        { id: 3101, value: 21.46 },
        { id: 3103, value: 52.3 },
        { id: 3111, value: 88 },
        { id: 6106, value: 1 },
      ],
    });
    if (!parsed) throw new Error('expected parsed CoIoT packet');
    expect(decodeShellyCoIoTSensors(parsed.sensors)).toEqual([
      { key: 'temperature', reading: { kind: 'number', value: 21.5, unit: '°C' } },
      { key: 'humidity', reading: { kind: 'number', value: 52.3, unit: '%' } },
      { key: 'battery', reading: { kind: 'number', value: 88, unit: '%' } },
      { key: 'wet', reading: { kind: 'state', state: 'wet' } },
    ]);

    expect(parseShellyCoIoTPacket(new Uint8Array([0x50, 0x01, 0x00, 0x01]))).toBeNull();
    expect(parseShellyCoIoTPacket(new Uint8Array([0x00]))).toBeNull();
  });
});
