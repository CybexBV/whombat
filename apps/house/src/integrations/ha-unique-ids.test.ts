// Verifies exact Home Assistant 2026.12.0 `unique_id` proof fields across all 12 native integrations,
// checks contract sanitization (`sanitizeDevices`), and proves a two-relay Shelly pairs each channel
// and its power reading with the right Home Assistant entity through `matchDeviceCapabilities`.
import { type HouseCapabilityId, matchDeviceCapabilities } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { access, Binary, Numeric, Switch } from 'zigbee-herdsman-converters';
import { sanitizeDevices } from '../host/helpers.js';
import { buildDoorBirdDevice } from './doorbird/model.js';
import type { DoorBirdConfig } from './doorbird/types.js';
import { mapEsphomeDevices } from './esphome/mapping.js';
import { type DeviceInfoResponseMsg, EntityCategory, type EsphomeEntity } from './esphome/messages.js';
import { buildHomeWizardSnapshot } from './homewizard/mapper.js';
import { HueResourceStore } from './hue/mapper.js';
import type { NativeDevice } from './integration.js';
import { type KnxDeviceConfig, toNativeDevices } from './knx/mapping.js';
import { mapNodeToDevices } from './matter/clusters.js';
import { applyBlindData, createBlindRecord, toNativeDevice } from './motionblinds/mapping.js';
import { buildNibeDevice } from './nibe/mapping.js';
import type { NibeConfig } from './nibe/schema.js';
import { mapGen1Device, sleepyGen1Skeleton } from './shelly/gen1-map.js';
import { mapGen2Devices } from './shelly/gen2-map.js';
import type { ShellyConfig } from './shelly/types.js';
import { mapRoomSpeakerToDevice } from './sonos/mapping.js';
import { mapZigbeeDevice } from './zigbee/exposes.js';
import { mapZwaveNode, ZWAVE_CC } from './zwave/mapper.js';

const NOW_MS = Date.parse('2026-12-04T09:00:00Z');
const NOW_ISO = '2026-12-04T09:00:00.000Z';

function assertSanitizesCleanly(devices: readonly NativeDevice[]) {
  const { devices: clean, dropped } = sanitizeDevices(devices);
  expect(dropped).toBe(0);
  expect(clean).toHaveLength(devices.length);
  return clean;
}

function must<T>(value: T | undefined, label: string): T {
  expect(value, label).toBeDefined();
  if (value === undefined) throw new Error(`Missing ${label}`);
  return value;
}

function capByKey(device: NativeDevice, key: string) {
  return must(
    device.capabilities.find((c) => c.key === key),
    `capability ${key} on ${device.key}`,
  );
}

describe('Home Assistant unique_id proof fields per integration', () => {
  it('hue: emits CLIP v2 resource UUIDs on lights, plugs, sensors, buttons, rooms, and scenes', () => {
    const devId = '11111111-2222-4333-8444-555555555501';
    const lightId = '11111111-2222-4333-8444-555555555502';
    const motionId = '11111111-2222-4333-8444-555555555503';
    const tempId = '11111111-2222-4333-8444-555555555504';
    const roomId = '11111111-2222-4333-8444-555555555505';
    const groupedId = '11111111-2222-4333-8444-555555555506';
    const sceneId = '11111111-2222-4333-8444-555555555507';

    const store = new HueResourceStore();
    store.replaceAll([
      {
        id: devId,
        type: 'device',
        metadata: { name: 'Hall lamp' },
        product_data: { manufacturer_name: 'Signify Netherlands B.V.', product_name: 'Hue white lamp' },
        services: [
          { rid: lightId, rtype: 'light' },
          { rid: motionId, rtype: 'motion' },
          { rid: tempId, rtype: 'temperature' },
        ],
      },
      {
        id: lightId,
        type: 'light',
        owner: { rid: devId, rtype: 'device' },
        metadata: { name: 'Hall lamp' },
        on: { on: true },
        dimming: { brightness: 80 },
      },
      {
        id: motionId,
        type: 'motion',
        owner: { rid: devId, rtype: 'device' },
        enabled: true,
        motion: { motion: false, motion_valid: true },
      },
      {
        id: tempId,
        type: 'temperature',
        owner: { rid: devId, rtype: 'device' },
        enabled: true,
        temperature: { temperature: 21.4, temperature_valid: true },
      },
      {
        id: roomId,
        type: 'room',
        metadata: { name: 'Hall' },
        children: [{ rid: devId, rtype: 'device' }],
        services: [{ rid: groupedId, rtype: 'grouped_light' }],
      },
      {
        id: groupedId,
        type: 'grouped_light',
        owner: { rid: roomId, rtype: 'room' },
        on: { on: true },
      },
      {
        id: sceneId,
        type: 'scene',
        metadata: { name: 'Bright' },
        group: { rid: roomId, rtype: 'room' },
        status: { active: 'inactive' },
      },
    ]);

    const devices = store.devices();
    assertSanitizesCleanly(devices);
    const dev = must(
      devices.find((d) => d.key === devId),
      `device ${devId}`,
    );
    expect(capByKey(dev, `light:${lightId}`).haUniqueIds).toEqual([lightId]);
    expect(capByKey(dev, `motion:${motionId}`).haUniqueIds).toEqual([motionId]);
    expect(capByKey(dev, `temperature:${tempId}`).haUniqueIds).toEqual([tempId]);

    const room = must(
      devices.find((d) => d.key === `group:${roomId}`),
      `room ${roomId}`,
    );
    expect(capByKey(room, `grouped_light:${groupedId}`).haUniqueIds).toEqual([groupedId]);
    expect(capByKey(room, `scene:${sceneId}`).haUniqueIds).toEqual([sceneId]);
  });

  it('shelly: emits exact Gen2 RPC, Gen1 block, and BLU BTHome unique_ids and channels', () => {
    const gen2Cfg: ShellyConfig = {
      host: '10.100.0.10',
      port: 80,
      mac: 'A8032AB12345',
      deviceId: 'shellyplus2pm-a8032ab12345',
      generation: 2,
      model: 'SNSW-102P16EU',
      app: 'Plus2PM',
      name: 'Hallway 2PM',
      authEnabled: false,
      username: null,
      password: null,
      sleepy: false,
      wakeIntervalSec: null,
      outboundWsToken: null,
      outboundWsUrl: null,
    };

    const gen2 = mapGen2Devices(
      gen2Cfg,
      {
        sys: { device: { name: 'Hallway 2PM' } },
        'switch:0': { id: 0, name: null },
        'switch:1': { id: 1, name: null },
        'input:0': { id: 0, type: 'button' },
        'temperature:100': { id: 100 },
      },
      {
        'switch:0': {
          id: 0,
          output: true,
          apower: 42.5,
          aenergy: { total: 1200 },
          voltage: 231,
          current: 0.2,
          freq: 50,
          temperature: { tC: 44.1 },
        },
        'switch:1': { id: 1, output: false, apower: 0, aenergy: { total: 500 } },
        'input:0': { id: 0, state: null },
        'temperature:100': { id: 100, tC: 20.5 },
        'pm1:0': { id: 0, apower: 15, aenergy: { total: 100 }, voltage: 230, current: 0.1, freq: 50 },
      },
      [
        {
          key: 'bthomedevice:200',
          config: { id: 200, addr: 'a4:c1:38:12:34:56', name: 'Front Door' },
          status: { id: 200, battery: 95, last_updated_ts: 1_733_302_800 },
        },
        {
          key: 'bthomesensor:200',
          config: { id: 200, addr: 'a4:c1:38:12:34:56', obj_id: 45, idx: 0 },
          status: { id: 200, value: false, last_updated_ts: 1_733_302_800 },
        },
        {
          key: 'bthomesensor:201',
          config: { id: 201, addr: 'a4:c1:38:12:34:56', obj_id: 63, idx: 0 },
          status: { id: 201, value: 12, last_updated_ts: 1_733_302_800 },
        },
      ],
      NOW_MS,
    );

    assertSanitizesCleanly(gen2.devices);
    const primary = must(
      gen2.devices.find((d) => d.key === 'A8032AB12345'),
      'primary shelly device',
    );
    expect(capByKey(primary, 'switch:0').haUniqueIds).toEqual(['A8032AB12345-switch:0']);
    expect(capByKey(primary, 'switch:0').channel).toBe(0);
    expect(capByKey(primary, 'switch:1').haUniqueIds).toEqual(['A8032AB12345-switch:1']);
    expect(capByKey(primary, 'switch:1').channel).toBe(1);
    expect(capByKey(primary, 'switch:0:power').haUniqueIds).toEqual(['A8032AB12345-switch:0-power']);
    expect(capByKey(primary, 'switch:0:energy').haUniqueIds).toEqual(['A8032AB12345-switch:0-energy']);
    expect(capByKey(primary, 'switch:0:frequency').haUniqueIds).toEqual(['A8032AB12345-switch:0-freq']);
    expect(capByKey(primary, 'switch:0:temperature').haUniqueIds).toEqual([
      'A8032AB12345-switch:0-temperature',
    ]);
    expect(capByKey(primary, 'pm1:0:power').haUniqueIds).toEqual(['A8032AB12345-pm1:0-power_pm1']);
    expect(capByKey(primary, 'pm1:0:energy').haUniqueIds).toEqual(['A8032AB12345-pm1:0-energy_pm1']);
    expect(capByKey(primary, 'input:0').haUniqueIds).toEqual(['A8032AB12345-input:0']);
    expect(capByKey(primary, 'input:0').channel).toBe(0);
    expect(capByKey(primary, 'temperature:100').haUniqueIds).toEqual([
      'A8032AB12345-temperature:100-temperature_tc',
      'A8032AB12345-temperature:100-temperature_0',
    ]);

    const blu = must(
      gen2.devices.find((d) => d.key === 'blu:A4C138123456'),
      'shelly blu device',
    );
    expect(capByKey(blu, 'bthomesensor:200').haUniqueIds).toEqual(['A4:C1:38:12:34:56-window']);
    expect(capByKey(blu, 'bthomesensor:201').haUniqueIds).toEqual(['A4:C1:38:12:34:56-rotation']);
    expect(capByKey(blu, 'bthomedevice:200:battery').haUniqueIds).toEqual(['A4:C1:38:12:34:56-battery']);

    // Gen1 Shelly 2.5 in relay mode
    const gen1Cfg: ShellyConfig = {
      ...gen2Cfg,
      mac: 'B8032AB12345',
      deviceId: 'shellyswitch25-b8032ab12345',
      generation: 1,
      model: 'SHSW-25',
      app: null,
      name: 'Study 2.5',
    };
    const gen1 = mapGen1Device(
      gen1Cfg,
      { mode: 'relay', relays: [{ name: null }, { name: null }] },
      {
        relays: [{ ison: true }, { ison: false }],
        meters: [
          { power: 18, total: 600, is_valid: true },
          { power: 5, total: 120, is_valid: true },
        ],
        tmp: { tC: 48.2, is_valid: true },
      },
      NOW_MS,
    );
    assertSanitizesCleanly([gen1.device]);
    expect(capByKey(gen1.device, 'switch:0').haUniqueIds).toEqual(['B8032AB12345-relay_0']);
    expect(capByKey(gen1.device, 'switch:0').channel).toBe(0);
    expect(capByKey(gen1.device, 'switch:1').haUniqueIds).toEqual(['B8032AB12345-relay_1']);
    expect(capByKey(gen1.device, 'switch:1').channel).toBe(1);
    expect(capByKey(gen1.device, 'meter:1:power').haUniqueIds).toEqual(['B8032AB12345-relay_1-power']);
    expect(capByKey(gen1.device, 'device:temperature').haUniqueIds).toEqual([
      'B8032AB12345-device-deviceTemp',
    ]);

    // Gen1 Shelly H&T reports temperature as sensor_0-extTemp and battery on the device block (`device`, not `device_0`).
    const htCfg: ShellyConfig = {
      ...gen1Cfg,
      mac: 'C8032AB12345',
      deviceId: 'shellyht-c8032ab12345',
      model: 'SHHT-1',
      name: 'Cellar H&T',
      sleepy: true,
    };
    const ht = mapGen1Device(
      htCfg,
      {},
      { tmp: { tC: 17.4, is_valid: true }, hum: { value: 62, is_valid: true }, bat: { value: 91 } },
      NOW_MS,
    );
    assertSanitizesCleanly([ht.device]);
    expect(capByKey(ht.device, 'temperature:0').haUniqueIds).toEqual([
      'C8032AB12345-sensor_0-extTemp',
      'C8032AB12345-sensor_0-temp',
    ]);
    expect(capByKey(ht.device, 'battery:0').haUniqueIds).toEqual(['C8032AB12345-device-battery']);

    // Gen1 sleepy skeletons for Flood and Button 1 use sensor_0-extTemp, device-1, and device-battery.
    const floodSkel = sleepyGen1Skeleton({
      ...htCfg,
      mac: 'D8032AB12345',
      model: 'SHWT-1',
      name: 'Sink Flood',
    });
    const btnSkel = sleepyGen1Skeleton({
      ...htCfg,
      mac: 'E8032AB12345',
      model: 'SHBTN-1',
      name: 'Hall Button',
    });
    assertSanitizesCleanly([floodSkel, btnSkel]);
    expect(capByKey(floodSkel, 'temperature:0').haUniqueIds).toEqual([
      'D8032AB12345-sensor_0-extTemp',
      'D8032AB12345-sensor_0-temp',
    ]);
    expect(capByKey(floodSkel, 'battery:0').haUniqueIds).toEqual(['D8032AB12345-device-battery']);
    expect(capByKey(btnSkel, 'input:0').haUniqueIds).toEqual([
      'E8032AB12345-device-1',
      'E8032AB12345-input_0-1',
    ]);
    expect(capByKey(btnSkel, 'battery:0').haUniqueIds).toEqual(['E8032AB12345-device-battery']);
  });

  it('homewizard: emits {productType}_{serial}_{key} and external meter homewizard_{type}_{id}', () => {
    const snap = buildHomeWizardSnapshot({
      serial: '5c2faf123456',
      productType: 'HWE-P1',
      productName: 'P1 Meter',
      apiSemver: { major: 2, minor: 3, patch: 0 },
      measurement: {
        powerW: 412,
        energyImportKwh: 1234.5,
        energyExportKwh: 67.8,
        energyImportT1Kwh: 700,
        energyImportT2Kwh: 534.5,
        powerL1W: 412,
        voltageL1V: 231.2,
        currentL1A: 1.8,
        frequencyHz: 50,
        activeTariff: 2,
        externalMeters: [{ type: 'gas_meter', uniqueId: '47303031', value: 120.4, unit: 'm³' }],
      },
      control: { ledBrightnessPct: 60 },
      batteries: { mode: 'zero', powerW: -200, targetPowerW: 0, batteryCount: 1 },
      hasSocketExport: false,
      nowMs: NOW_MS,
      stale: false,
      previousStates: new Map(),
      lastIdentifyAt: null,
    });

    assertSanitizesCleanly(snap.devices);
    const p1 = must(
      snap.devices.find((d) => d.key === '5c2faf123456'),
      'homewizard P1 device',
    );
    expect(capByKey(p1, 'power').haUniqueIds).toEqual(['HWE-P1_5c2faf123456_active_power_w']);
    expect(capByKey(p1, 'energy_import').haUniqueIds).toEqual(['HWE-P1_5c2faf123456_total_power_import_kwh']);
    expect(capByKey(p1, 'energy_import_t1').haUniqueIds).toEqual([
      'HWE-P1_5c2faf123456_total_power_import_t1_kwh',
    ]);
    expect(capByKey(p1, 'battery_mode').haUniqueIds).toEqual(['HWE-P1_5c2faf123456_battery_group_mode']);
    expect(capByKey(p1, 'led_brightness').haUniqueIds).toEqual([
      'HWE-P1_5c2faf123456_status_light_brightness',
    ]);
    expect(capByKey(p1, 'identify').haUniqueIds).toEqual(['HWE-P1_5c2faf123456_identify']);
    // HA creates no entity for battery_count.
    expect(capByKey(p1, 'battery_count').haUniqueIds).toBeUndefined();

    // Hex-encoded external gas meter unique_id `47303031` decodes to `G001`.
    const gas = must(
      snap.devices.find((d) => d.key === '47303031'),
      'homewizard external gas meter',
    );
    expect(capByKey(gas, 'gas').haUniqueIds).toEqual([
      'homewizard_gas_meter_G001',
      'homewizard_gas_meter_47303031',
    ]);
  });

  it('esphome: emits both v3 and legacy v1 unique_ids with uppercase colon MAC and text_info mapping', () => {
    const deviceInfo: DeviceInfoResponseMsg = {
      usesPassword: false,
      name: 'shed-node',
      macAddress: '11:22:33:44:55:aa',
      esphomeVersion: '2026.10.0',
      compilationTime: '',
      model: 'esp32dev',
      hasDeepSleep: false,
      projectName: '',
      projectVersion: '',
      manufacturer: 'Espressif',
      friendlyName: 'Shed Node',
      suggestedArea: 'Shed',
      devices: [{ deviceId: 7, name: 'Sub Relay', areaId: 0, relation: 0 }],
      areas: [],
      area: null,
      apiEncryptionProvisionable: false,
    };
    const entities: EsphomeEntity[] = [
      {
        type: 'sensor',
        objectId: 'shed_temp',
        key: 101,
        name: 'Shed Temp',
        deviceClass: 'temperature',
        unitOfMeasurement: '°C',
        accuracyDecimals: 1,
        stateClass: 1,
        disabledByDefault: false,
        entityCategory: EntityCategory.None,
        deviceId: 0,
      },
      {
        type: 'switch',
        objectId: 'shed_node',
        key: 103,
        name: '',
        assumedState: false,
        deviceClass: '',
        disabledByDefault: false,
        entityCategory: EntityCategory.None,
        deviceId: 0,
      },
      {
        type: 'text',
        objectId: 'note',
        key: 102,
        name: 'Note',
        minLength: 0,
        maxLength: 64,
        pattern: '',
        mode: 0,
        disabledByDefault: false,
        entityCategory: EntityCategory.Config,
        deviceId: 7,
      },
    ];

    const devices = mapEsphomeDevices(deviceInfo, entities, 'Shed Node');
    assertSanitizesCleanly(devices);
    const main = must(
      devices.find((d) => d.key === 'esphome:1122334455aa'),
      'esphome main device',
    );
    expect(capByKey(main, 'sensor:101').haUniqueIds).toEqual([
      '11:22:33:44:55:AA/0/sensor/Shed Temp',
      '11:22:33:44:55:AA-sensor-shed_temp',
    ]);
    // Main-device entities with an empty name still get a trailing-slash v3 unique_id.
    expect(capByKey(main, 'switch:103').haUniqueIds).toEqual([
      '11:22:33:44:55:AA/0/switch/',
      '11:22:33:44:55:AA-switch-shed_node',
    ]);

    const sub = must(
      devices.find((d) => d.key === 'esphome:1122334455aa:dev:7'),
      'esphome sub-device',
    );
    expect(capByKey(sub, 'text:7:102').haUniqueIds).toEqual([
      '11:22:33:44:55:AA/7/text_info/Note',
      '11:22:33:44:55:AA-text_info-note@7',
    ]);
  });

  it('knx: gives Home Assistant’s YAML id built from the group addresses, and no channel', () => {
    const knxDevices: KnxDeviceConfig[] = [
      {
        key: 'knx:light:1/1/1',
        name: 'Ceiling light',
        suggestedRoom: 'Living room',
        capabilities: [
          {
            key: 'light:1/1/1',
            kind: 'light',
            name: 'Ceiling light',
            readOnly: false,
            deviceClass: null,
            unit: null,
            matter: true,
            addresses: {
              switchGa: { ga: '1/1/1', dpt: '1.001' },
              switchStatusGa: { ga: '1/1/2', dpt: '1.001' },
            },
          },
        ],
      },
    ];

    const devices = toNativeDevices(knxDevices);
    assertSanitizesCleanly(devices);
    const knxDev = must(devices[0], 'knx device');
    expect(capByKey(knxDev, 'light:1/1/1').haUniqueIds).toEqual(['1/1/1']);
    expect(capByKey(knxDev, 'light:1/1/1').channel).toBeUndefined();
    expect(knxDev.identifiers?.groupAddresses).toEqual(['1/1/1', '1/1/2']);
  });

  it('nibe: leaves haUniqueIds and channel unset (HA nibe_heatpump uses random config_entry.entry_id)', () => {
    const cfg: NibeConfig = {
      transport: 'modbus_tcp',
      deviceKey: 'nibe:10.100.0.20:1',
      name: 'Nibe S1255',
      model: 'S1255',
      host: '10.100.0.20',
      port: 502,
      unitId: 1,
      readWordOrder: 'low_first',
      writeWordOrder: 'high_first',
      pollIntervalMs: 15_000,
      registerDelayMs: 250,
      registers: [
        {
          id: 40004,
          registerType: 'input',
          title: 'Outdoor temperature',
          info: 'BT1',
          unit: '°C',
          size: 's16',
          factor: 10,
          rawMin: null,
          rawMax: null,
          rawDefault: null,
          writable: false,
        },
      ],
    };

    const dev = buildNibeDevice(cfg);
    assertSanitizesCleanly([dev]);
    expect(capByKey(dev, 'reg:input:40004').haUniqueIds).toBeUndefined();
    expect(capByKey(dev, 'reg:input:40004').channel).toBeUndefined();
  });

  it('sonos: emits the speaker RINCON UUID as haUniqueIds', () => {
    const dev = mapRoomSpeakerToDevice(
      { uuid: 'RINCON_A8032AB1234501400', roomName: 'Kitchen' },
      new Map([['RINCON_A8032AB1234501400', 'Sonos Era 100']]),
      new Map([['RINCON_A8032AB1234501400', 'Sonos']]),
    );
    assertSanitizesCleanly([dev]);
    expect(capByKey(dev, 'media').haUniqueIds).toEqual(['RINCON_A8032AB1234501400']);
  });

  it('motionblinds: emits exact single and dual-motor cover, battery, and RSSI unique_ids', () => {
    const single = createBlindRecord('a8032ab123450001', '10000000');
    applyBlindData(single, { type: 1, currentPosition: 40, batteryLevel: 1200, RSSI: -58 }, NOW_ISO);
    const singleDev = toNativeDevice(single);
    assertSanitizesCleanly([singleDev]);
    expect(capByKey(singleDev, 'cover').haUniqueIds).toEqual(['a8032ab123450001']);
    expect(capByKey(singleDev, 'battery').haUniqueIds).toEqual(['a8032ab123450001-battery']);
    expect(capByKey(singleDev, 'signal').haUniqueIds).toEqual(['a8032ab123450001-RSSI']);

    const dual = createBlindRecord('a8032ab123450002', '10000002');
    applyBlindData(
      dual,
      { type: 10, currentPosition_T: 20, currentPosition_B: 80, batteryLevel_T: 1200, batteryLevel_B: 1180 },
      NOW_ISO,
    );
    const dualDev = toNativeDevice(dual);
    assertSanitizesCleanly([dualDev]);
    expect(capByKey(dualDev, 'cover_top').haUniqueIds).toEqual(['a8032ab123450002-Top']);
    expect(capByKey(dualDev, 'cover_bottom').haUniqueIds).toEqual(['a8032ab123450002-Bottom']);
    expect(capByKey(dualDev, 'battery_top').haUniqueIds).toEqual(['a8032ab123450002-Top-battery']);
    expect(capByKey(dualDev, 'battery_bottom').haUniqueIds).toEqual(['a8032ab123450002-Bottom-battery']);
  });

  it('doorbird: emits MAC-based unique_ids for camera, relays, and IR light; omits user-named events', () => {
    const cfg: DoorBirdConfig = {
      host: '10.100.0.30',
      username: 'user0001',
      password: 'not-a-real-password',
      mac: '1ccae3123456',
      deviceType: 'DoorBird D1101V',
      firmware: '000140',
      relays: ['1', '2'],
      doorbellParams: ['1'],
      callbackToken: 'example-callback-token',
    };

    const dev = buildDoorBirdDevice(cfg, { deviceType: 'DoorBird D1101V', relays: ['1', '2'] }, ['1']);
    assertSanitizesCleanly([dev]);
    expect(capByKey(dev, 'camera').haUniqueIds).toEqual(['1CCAE3123456_live']);
    expect(capByKey(dev, 'relay:1').haUniqueIds).toEqual(['1CCAE3123456_1']);
    expect(capByKey(dev, 'relay:2').haUniqueIds).toEqual(['1CCAE3123456_2']);
    expect(capByKey(dev, 'ir_light').haUniqueIds).toEqual(['1CCAE3123456___ir_light__']);
    // Event entities depend on HA's user-chosen station name and event list.
    expect(capByKey(dev, 'doorbell').haUniqueIds).toBeUndefined();
    expect(capByKey(dev, 'motion').haUniqueIds).toBeUndefined();
  });

  it('matter: leaves haUniqueIds and channel unset (HA unique_ids begin with HA fabric and node ids)', () => {
    const mapped = mapNodeToDevices(
      {
        nodeId: '42',
        connected: true,
        endpoints: [
          {
            number: 0,
            deviceTypes: [0x0016],
            clusters: {
              basicInformation: {
                id: 'basicInformation',
                features: {},
                attributes: { vendorName: 'Example', productName: 'Plug', serialNumber: 'MAT-001' },
              },
            },
          },
          {
            number: 1,
            deviceTypes: [0x010a],
            clusters: {
              onOff: { id: 'onOff', features: {}, attributes: { onOff: true } },
            },
          },
        ],
      },
      NOW_ISO,
    );
    assertSanitizesCleanly(mapped.devices);
    for (const cap of must(mapped.devices[0], 'matter device').capabilities) {
      expect(cap.haUniqueIds).toBeUndefined();
      expect(cap.channel).toBeUndefined();
    }
  });

  it('zigbee: emits ZHA unique_ids for standard ZCL controls and sensors and omits quirk-only settings', () => {
    const mapped = mapZigbeeDevice({
      ieeeAddr: '0x00158d0001020304',
      name: 'Dual relay',
      manufacturer: 'Aqara',
      model: 'LLKZMK11LM',
      endpointIds: { l1: 1, l2: 2 },
      endpoints: [
        { id: 1, inputClusters: [0, 6, 1026, 1794, 2820] },
        { id: 2, inputClusters: [6] },
      ],
      exposes: [
        new Switch().withState('state', true, 'Channel 1').withEndpoint('l1'),
        new Switch().withState('state', true, 'Channel 2').withEndpoint('l2'),
        new Numeric('power', access.STATE).withUnit('W'),
        new Numeric('energy', access.STATE).withUnit('kWh'),
        new Numeric('temperature', access.STATE).withUnit('°C'),
        new Numeric('linkquality', access.STATE).withUnit('lqi').withCategory('diagnostic'),
        new Binary('child_lock', access.ALL, 'LOCK', 'UNLOCK'),
      ],
    });

    assertSanitizesCleanly([mapped.device]);
    expect(capByKey(mapped.device, 'state_l1').haUniqueIds).toEqual([
      '00:15:8d:00:01:02:03:04-1-6',
      '00:15:8d:00:01:02:03:04-1',
    ]);
    expect(capByKey(mapped.device, 'state_l2').haUniqueIds).toEqual([
      '00:15:8d:00:01:02:03:04-2-6',
      '00:15:8d:00:01:02:03:04-2',
    ]);
    expect(capByKey(mapped.device, 'power').haUniqueIds).toEqual([
      '00:15:8d:00:01:02:03:04-1-2820',
      '00:15:8d:00:01:02:03:04-1-1794',
      '00:15:8d:00:01:02:03:04-1-2820-total_active_power',
    ]);
    expect(capByKey(mapped.device, 'energy').haUniqueIds).toEqual([
      '00:15:8d:00:01:02:03:04-1-1794-summation_delivered',
    ]);
    expect(capByKey(mapped.device, 'temperature').haUniqueIds).toEqual(['00:15:8d:00:01:02:03:04-1-1026']);
    expect(capByKey(mapped.device, 'linkquality').haUniqueIds).toEqual(['00:15:8d:00:01:02:03:04-1-0-lqi']);
    expect(capByKey(mapped.device, 'child_lock').haUniqueIds).toBeUndefined();
  });

  it('zigbee: resolves Hue motion sensor endpoint 2 via input clusters or definition default, and omits ambiguous endpoints', () => {
    const motionExposes = [
      new Binary('occupancy', access.STATE, true, false),
      new Numeric('temperature', access.STATE).withUnit('°C'),
      new Numeric('illuminance', access.STATE).withUnit('lx'),
      new Numeric('battery', access.STATE).withUnit('%').withCategory('diagnostic'),
      new Numeric('linkquality', access.STATE).withUnit('lqi').withCategory('diagnostic'),
    ];

    // Hue motion sensor (SML001): endpoint 1 only has Basic (0); sensors live on endpoint 2.
    const withClusters = mapZigbeeDevice({
      ieeeAddr: '0x0017880102030405',
      name: 'Hall Motion',
      manufacturer: 'Philips',
      model: 'SML001',
      endpointIds: { default: 2, ep1: 1, ep2: 2 },
      endpoints: [
        { id: 1, inputClusters: [0] },
        { id: 2, inputClusters: [0, 1, 3, 1024, 1026, 1030] },
      ],
      exposes: motionExposes,
    });
    assertSanitizesCleanly([withClusters.device]);
    expect(capByKey(withClusters.device, 'occupancy').haUniqueIds).toEqual([
      '00:17:88:01:02:03:04:05-2-1030',
      '00:17:88:01:02:03:04:05-2-1280',
    ]);
    expect(capByKey(withClusters.device, 'temperature').haUniqueIds).toEqual([
      '00:17:88:01:02:03:04:05-2-1026',
    ]);
    expect(capByKey(withClusters.device, 'illuminance').haUniqueIds).toEqual([
      '00:17:88:01:02:03:04:05-2-1024',
    ]);
    expect(capByKey(withClusters.device, 'battery').haUniqueIds).toEqual(['00:17:88:01:02:03:04:05-2-1']);
    // Both endpoints advertise Basic (0), so LQI stays unset rather than guessing.
    expect(capByKey(withClusters.device, 'linkquality').haUniqueIds).toBeUndefined();

    // Without cluster lists, definition's `default: 2` resolves the functional sensors to endpoint 2.
    const fromDefault = mapZigbeeDevice({
      ieeeAddr: '0x0017880102030405',
      name: 'Hall Motion',
      manufacturer: 'Philips',
      model: 'SML001',
      endpointIds: { default: 2, ep1: 1, ep2: 2 },
      endpoints: [{ id: 1 }, { id: 2 }],
      exposes: motionExposes,
    });
    assertSanitizesCleanly([fromDefault.device]);
    expect(capByKey(fromDefault.device, 'occupancy').haUniqueIds).toEqual([
      '00:17:88:01:02:03:04:05-2-1030',
      '00:17:88:01:02:03:04:05-2-1280',
    ]);
    expect(capByKey(fromDefault.device, 'temperature').haUniqueIds).toEqual([
      '00:17:88:01:02:03:04:05-2-1026',
    ]);
    expect(capByKey(fromDefault.device, 'illuminance').haUniqueIds).toEqual([
      '00:17:88:01:02:03:04:05-2-1024',
    ]);
    expect(capByKey(fromDefault.device, 'battery').haUniqueIds).toEqual(['00:17:88:01:02:03:04:05-2-1']);
    expect(capByKey(fromDefault.device, 'linkquality').haUniqueIds).toBeUndefined();

    // When several endpoints hold the cluster, or none do, leave haUniqueIds unset.
    const ambiguous = mapZigbeeDevice({
      ieeeAddr: '0x00158d0001020309',
      name: 'Ambiguous node',
      endpoints: [
        { id: 1, inputClusters: [0, 6] },
        { id: 2, inputClusters: [6] },
      ],
      exposes: [
        new Switch().withState('state', true, 'Relay'),
        new Numeric('temperature', access.STATE).withUnit('°C'),
      ],
    });
    assertSanitizesCleanly([ambiguous.device]);
    expect(capByKey(ambiguous.device, 'state').haUniqueIds).toBeUndefined();
    expect(capByKey(ambiguous.device, 'temperature').haUniqueIds).toBeUndefined();
  });

  it('zwave: emits exact zwave_js {homeId}.{nodeId}-{cc}-{ep}-{prop}[-{propKey}] unique_ids', () => {
    const mapped = mapZwaveNode({
      id: 5,
      homeId: 3245146787,
      name: 'Dual relay',
      manufacturer: 'Fibaro',
      model: 'FGS-223',
      status: 'alive',
      values: [
        { commandClass: ZWAVE_CC.BinarySwitch, endpoint: 1, property: 'currentValue', value: true },
        { commandClass: ZWAVE_CC.BinarySwitch, endpoint: 2, property: 'currentValue', value: false },
        {
          commandClass: ZWAVE_CC.Meter,
          endpoint: 1,
          property: 'value',
          propertyKey: 66049,
          value: 42.3,
          metadata: { unit: 'W', ccSpecific: { meterType: 1, scale: 2 } },
        },
        {
          commandClass: ZWAVE_CC.Notification,
          endpoint: 0,
          property: 'Access Control',
          propertyKey: 'Door state',
          value: 23,
          metadata: { states: { '22': 'Window/door is open', '23': 'Window/door is closed' } },
        },
        {
          commandClass: ZWAVE_CC.CentralScene,
          endpoint: 0,
          property: 'scene',
          propertyKey: '001',
          value: null,
        },
        { commandClass: ZWAVE_CC.Battery, endpoint: 0, property: 'level', value: 88 },
      ],
    });

    assertSanitizesCleanly([mapped.device]);
    expect(capByKey(mapped.device, 'node:5:cc37:ep1:currentValue').haUniqueIds).toEqual([
      '3245146787.5-37-1-currentValue',
    ]);
    expect(capByKey(mapped.device, 'node:5:cc37:ep2:currentValue').haUniqueIds).toEqual([
      '3245146787.5-37-2-currentValue',
    ]);
    expect(capByKey(mapped.device, 'node:5:cc50:ep1:value:66049').haUniqueIds).toEqual([
      '3245146787.5-50-1-value-66049',
    ]);
    expect(capByKey(mapped.device, 'node:5:cc113:ep0:Access%20Control:Door%20state').haUniqueIds).toEqual([
      '3245146787.5-113-0-Access Control-Door state.22',
      '3245146787.5-113-0-Access Control-Door state.5632',
    ]);
    expect(capByKey(mapped.device, 'node:5:cc91:ep0:scene:001').haUniqueIds).toEqual([
      '3245146787.5-91-0-scene-001',
    ]);
    expect(capByKey(mapped.device, 'node:5:cc128:ep0:level').haUniqueIds).toEqual([
      '3245146787.5-128-0-level',
    ]);
  });

  it('pairs two relays and power readings of one Shelly to the exact Home Assistant entities', () => {
    const gen2 = mapGen2Devices(
      {
        host: '10.100.0.10',
        port: 80,
        mac: 'A8032AB12345',
        deviceId: 'shellyplus2pm-a8032ab12345',
        generation: 2,
        model: 'SNSW-102P16EU',
        app: 'Plus2PM',
        name: 'Garden box',
        authEnabled: false,
        username: null,
        password: null,
        sleepy: false,
        wakeIntervalSec: null,
        outboundWsToken: null,
        outboundWsUrl: null,
      },
      {
        sys: { device: { name: 'Garden box' } },
        'switch:0': { id: 0, name: null },
        'switch:1': { id: 1, name: null },
      },
      {
        'switch:0': { id: 0, output: true, apower: 15 },
        'switch:1': { id: 1, output: false, apower: 80 },
      },
      [],
      NOW_MS,
    );

    const cleanShelly = must(assertSanitizesCleanly(gen2.devices)[0], 'sanitized shelly device');
    // Home Assistant entities appear in reverse channel order with user-given names that don't match Shelly's.
    const result = matchDeviceCapabilities(
      cleanShelly.key,
      [
        {
          id: 'hcp_gate' as HouseCapabilityId,
          externalId: 'reg-gate',
          entityId: 'switch.garden_gate',
          name: 'Gate',
          kind: 'switch',
          meta: { deviceClass: null, unit: null, haUniqueId: 'a8032ab12345-switch:1' },
        },
        {
          id: 'hcp_porch' as HouseCapabilityId,
          externalId: 'reg-porch',
          entityId: 'switch.porch_light',
          name: 'Porch',
          kind: 'switch',
          meta: { deviceClass: null, unit: null, haUniqueId: 'a8032ab12345-switch:0' },
        },
        {
          id: 'hcp_gate_power' as HouseCapabilityId,
          externalId: 'reg-gate-power',
          entityId: 'sensor.garden_gate_power',
          name: 'Gate power',
          kind: 'energy',
          meta: { deviceClass: 'power', unit: 'W', haUniqueId: 'a8032ab12345-switch:1-power' },
        },
        {
          id: 'hcp_porch_power' as HouseCapabilityId,
          externalId: 'reg-porch-power',
          entityId: 'sensor.porch_power',
          name: 'Porch power',
          kind: 'energy',
          meta: { deviceClass: 'power', unit: 'W', haUniqueId: 'a8032ab12345-switch:0-power' },
        },
      ],
      cleanShelly.capabilities.map((c) => ({
        key: c.key,
        name: c.name,
        kind: c.kind,
        meta: c.meta,
        haUniqueIds: c.haUniqueIds,
        channel: c.channel,
      })),
    );

    expect(result.ambiguous).toEqual([]);
    expect(result.unmatchedHa).toEqual([]);
    expect(result.unmatchedNative).toEqual([]);
    const byHa = new Map(result.matched.map((m) => [m.haEntityId, m.nativeCapabilityKey]));
    expect(byHa.get('switch.porch_light')).toBe('switch:0');
    expect(byHa.get('switch.garden_gate')).toBe('switch:1');
    expect(byHa.get('sensor.porch_power')).toBe('switch:0:power');
    expect(byHa.get('sensor.garden_gate_power')).toBe('switch:1:power');
  });
});
