/**
 * Unit tests for the Home Assistant inventory mapper, takeover classifier, HomeKit Bridge filter
 * evaluator, decision/moved status projection, summary counts, and 48 KiB byte-budgeted paging.
 *
 * Uses made-up house data and recorded Home Assistant reply shapes only (no network, no real devices).
 */
import { describe, expect, it } from 'vitest';
import type { HouseInventoryDecisionRecord } from '../domain/house-inventory.js';
import { HOUSE_INTEGRATIONS } from '../domain/house-native.js';
import { utf8ByteLength } from '../text/utf8.js';
import {
  computeInventorySummary,
  decodeInventoryCursor,
  EMPTY_INVENTORY_MOVED_CONTEXT,
  findIndirectTargetsInSnapshot,
  HOUSE_INVENTORY_INLINE_DEVICES_MAX,
  HOUSE_INVENTORY_MAX_BYTES,
  type HouseInventoryMovedContext,
  projectHouseInventory,
} from './inventory.js';
import {
  classifyHaIntegration,
  extractRefsFromHaConfig,
  HA_DOMAIN_TO_NATIVE,
  mapHaInventoryReplies,
  matchHomeKitFilter,
  parseHomeKitDiagnostics,
  parseHomeKitFilter,
  type RawHaConfigEntry,
  type RawHaInventoryDevice,
  type RawHaInventoryEntity,
  type RawHaInventoryInput,
  type RawHaInventoryState,
  type RawHaManifest,
} from './inventory-map.js';

function recordedMapleHouseInput(): RawHaInventoryInput {
  const configEntries: RawHaConfigEntry[] = [
    { entry_id: 'ce_hue', domain: 'hue', title: 'Hue Bridge Maple', state: 'loaded', source: 'zeroconf' },
    {
      entry_id: 'ce_shelly',
      domain: 'shelly',
      title: 'Shelly Kitchen Plug',
      state: 'loaded',
      source: 'zeroconf',
    },
    { entry_id: 'ce_hw', domain: 'homewizard', title: 'HomeWizard P1', state: 'loaded', source: 'zeroconf' },
    { entry_id: 'ce_esphome', domain: 'esphome', title: 'Garage Relay', state: 'loaded', source: 'user' },
    { entry_id: 'ce_knx', domain: 'knx', title: 'KNX Bus', state: 'loaded', source: 'user' },
    {
      entry_id: 'ce_nibe',
      domain: 'nibe_heatpump',
      title: 'Nibe Heat Pump',
      state: 'loaded',
      source: 'user',
    },
    { entry_id: 'ce_sonos', domain: 'sonos', title: 'Sonos Living Room', state: 'loaded', source: 'ssdp' },
    {
      entry_id: 'ce_blinds',
      domain: 'motion_blinds',
      title: 'Motion Blinds Hub',
      state: 'loaded',
      source: 'user',
    },
    {
      entry_id: 'ce_doorbird',
      domain: 'doorbird',
      title: 'Front Gate DoorBird',
      state: 'loaded',
      source: 'user',
    },
    { entry_id: 'ce_matter', domain: 'matter', title: 'Matter Server', state: 'loaded', source: 'user' },
    { entry_id: 'ce_zha', domain: 'zha', title: 'Zigbee Coordinator', state: 'loaded', source: 'user' },
    { entry_id: 'ce_zwave', domain: 'zwave_js', title: 'Z-Wave Controller', state: 'loaded', source: 'user' },
    { entry_id: 'ce_mqtt', domain: 'mqtt', title: 'Mosquitto Broker', state: 'loaded', source: 'user' },
    { entry_id: 'ce_victron', domain: 'victron_gx', title: 'Cerbo GX', state: 'loaded', source: 'user' },
    {
      entry_id: 'ce_protect',
      domain: 'unifiprotect',
      title: 'Maple Protect NVR',
      state: 'loaded',
      source: 'user',
    },
    { entry_id: 'ce_tado', domain: 'tado', title: 'Tado Heating', state: 'loaded', source: 'user' },
    { entry_id: 'ce_ipp', domain: 'ipp', title: 'Study Printer', state: 'loaded', source: 'zeroconf' },
    {
      entry_id: 'ce_custom',
      domain: 'solar_forecast_custom',
      title: 'Solar Forecast Custom',
      state: 'loaded',
      source: 'user',
    },
    { entry_id: 'ce_ignored', domain: 'cast', title: 'Guest TV', state: 'not_loaded', source: 'ignore' },
    {
      entry_id: 'ce_disabled',
      domain: 'dlna_dmr',
      title: 'Old Speaker',
      state: 'not_loaded',
      source: 'ssdp',
      disabled_by: 'user',
    },
    {
      entry_id: 'ce_homekit',
      domain: 'homekit',
      title: 'Maple HomeKit Bridge',
      state: 'loaded',
      source: 'user',
    },
    {
      entry_id: 'ce_tpl_helper',
      domain: 'template',
      title: 'House power balance',
      state: 'loaded',
      source: 'user',
    },
    {
      entry_id: 'ce_grp_helper',
      domain: 'group',
      title: 'Downstairs lights',
      state: 'loaded',
      source: 'user',
    },
  ];

  const manifests: RawHaManifest[] = [
    { domain: 'hue', name: 'Philips Hue', is_built_in: true, iot_class: 'local_push' },
    { domain: 'shelly', name: 'Shelly', is_built_in: true, iot_class: 'local_push' },
    { domain: 'homewizard', name: 'HomeWizard Energy', is_built_in: true, iot_class: 'local_polling' },
    { domain: 'esphome', name: 'ESPHome', is_built_in: true, iot_class: 'local_push' },
    { domain: 'knx', name: 'KNX', is_built_in: true, iot_class: 'local_push' },
    { domain: 'nibe_heatpump', name: 'Nibe Heat Pump', is_built_in: true, iot_class: 'local_polling' },
    { domain: 'sonos', name: 'Sonos', is_built_in: true, iot_class: 'local_push' },
    { domain: 'motion_blinds', name: 'Motionblinds', is_built_in: true, iot_class: 'local_push' },
    { domain: 'doorbird', name: 'DoorBird', is_built_in: true, iot_class: 'local_push' },
    { domain: 'matter', name: 'Matter', is_built_in: true, iot_class: 'local_push' },
    { domain: 'zha', name: 'Zigbee Home Automation', is_built_in: true, iot_class: 'local_push' },
    { domain: 'zwave_js', name: 'Z-Wave', is_built_in: true, iot_class: 'local_push' },
    { domain: 'mqtt', name: 'MQTT', is_built_in: true, iot_class: 'local_push' },
    { domain: 'victron_gx', name: 'Victron GX', is_built_in: true, iot_class: 'local_polling' },
    { domain: 'unifiprotect', name: 'UniFi Protect', is_built_in: true, iot_class: 'local_push' },
    { domain: 'tado', name: 'Tado', is_built_in: true, iot_class: 'cloud_polling' },
    { domain: 'ipp', name: 'Internet Printing Protocol', is_built_in: true, iot_class: 'local_polling' },
    {
      domain: 'solar_forecast_custom',
      name: 'Solar Forecast Custom',
      is_built_in: false,
      iot_class: 'cloud_polling',
    },
    { domain: 'dlna_dmr', name: 'DLNA Digital Media Renderer', is_built_in: true, iot_class: 'local_push' },
    { domain: 'homekit', name: 'HomeKit Bridge', is_built_in: true, iot_class: 'local_push' },
  ];

  const areas = [
    { area_id: 'kitchen', name: 'Kitchen' },
    { area_id: 'living', name: 'Living room' },
    { area_id: 'garage', name: 'Garage' },
    { area_id: 'utility', name: 'Utility room' },
  ];

  const devices: RawHaInventoryDevice[] = [
    {
      id: 'dev_hue_lamp_1',
      name: 'Kitchen ceiling',
      manufacturer: 'Signify',
      model: 'LCT015',
      area_id: 'kitchen',
      config_entries: ['ce_hue'],
    },
    {
      id: 'dev_hue_lamp_2',
      name: 'Garage bench',
      manufacturer: 'Signify',
      model: 'LWB010',
      area_id: 'garage',
      config_entries: ['ce_hue'],
    },
    {
      id: 'dev_z2m_bridge',
      name: 'Zigbee2MQTT Bridge',
      manufacturer: 'Zigbee2MQTT',
      model: 'Bridge',
      area_id: 'utility',
      config_entries: ['ce_mqtt'],
      identifiers: [['mqtt', 'zigbee2mqtt_bridge_0x00124b0019361234']],
    },
    {
      id: 'dev_z2m_sensor',
      name: 'Living Temp Sensor',
      manufacturer: 'Aqara',
      model: 'WSDCGQ11LM',
      area_id: 'living',
      config_entries: ['ce_mqtt'],
      identifiers: [['mqtt', 'zigbee2mqtt_0x00158d0001d82999']],
      via_device_id: 'dev_z2m_bridge',
    },
    {
      id: 'dev_mqtt_tasmota',
      name: 'Attic Fan Relay',
      manufacturer: 'Tasmota',
      model: 'Sonoff Basic',
      area_id: 'utility',
      config_entries: ['ce_mqtt'],
      identifiers: [['mqtt', 'tasmota_AABBCC']],
    },
    {
      id: 'dev_nibe_1',
      name: 'Nibe F1255',
      manufacturer: 'Nibe',
      model: 'F1255',
      area_id: 'utility',
      config_entries: ['ce_nibe'],
    },
    {
      id: 'dev_tado_1',
      name: 'Living Radiator Valve',
      manufacturer: 'Tado',
      model: 'SRT01',
      area_id: 'living',
      config_entries: ['ce_tado'],
    },
    {
      id: 'dev_victron_cerbo',
      name: 'Cerbo GX',
      manufacturer: 'Victron Energy',
      model: 'Cerbo GX',
      area_id: 'utility',
      primary_config_entry: 'ce_victron',
      config_entries: ['ce_victron'],
    },
  ];

  const entities: RawHaInventoryEntity[] = [
    {
      entity_id: 'light.kitchen_ceiling',
      device_id: 'dev_hue_lamp_1',
      config_entry_id: 'ce_hue',
      platform: 'hue',
    },
    {
      entity_id: 'light.garage_bench',
      device_id: 'dev_hue_lamp_2',
      config_entry_id: 'ce_hue',
      platform: 'hue',
    },
    {
      entity_id: 'sensor.living_temp',
      device_id: 'dev_z2m_sensor',
      config_entry_id: 'ce_mqtt',
      platform: 'mqtt',
    },
    {
      entity_id: 'switch.attic_fan',
      device_id: 'dev_mqtt_tasmota',
      config_entry_id: 'ce_mqtt',
      platform: 'mqtt',
    },
    {
      entity_id: 'climate.nibe_supply',
      device_id: 'dev_nibe_1',
      config_entry_id: 'ce_nibe',
      platform: 'nibe_heatpump',
    },
    {
      entity_id: 'climate.living_trv',
      device_id: 'dev_tado_1',
      config_entry_id: 'ce_tado',
      platform: 'tado',
    },
    { entity_id: 'sensor.house_power_balance', config_entry_id: 'ce_tpl_helper', platform: 'template' },
    { entity_id: 'light.downstairs_lights', config_entry_id: 'ce_grp_helper', platform: 'group' },
    { entity_id: 'sensor.yaml_average_temp', platform: 'template' },
  ];

  const states: RawHaInventoryState[] = [
    { entity_id: 'light.kitchen_ceiling', state: 'on', attributes: { friendly_name: 'Kitchen ceiling' } },
    { entity_id: 'light.garage_bench', state: 'off', attributes: { friendly_name: 'Garage bench' } },
    {
      entity_id: 'sensor.living_temp',
      state: '20.5',
      attributes: { friendly_name: 'Living room temperature' },
    },
    { entity_id: 'switch.attic_fan', state: 'off', attributes: { friendly_name: 'Attic fan' } },
    { entity_id: 'climate.nibe_supply', state: 'heat', attributes: { friendly_name: 'Nibe supply' } },
    { entity_id: 'climate.living_trv', state: 'heat', attributes: { friendly_name: 'Living TRV' } },
    {
      entity_id: 'automation.lights_sunset',
      state: 'on',
      attributes: { friendly_name: 'Lights on at sunset' },
    },
    { entity_id: 'script.bedtime_all_off', state: 'off', attributes: { friendly_name: 'Bedtime all off' } },
    {
      entity_id: 'scene.dinner_warm',
      state: '2026-12-01T18:00:00+00:00',
      attributes: {
        friendly_name: 'Dinner warm',
        entity_id: ['light.kitchen_ceiling'],
      },
    },
    { entity_id: 'input_boolean.guest_mode', state: 'off', attributes: { friendly_name: 'Guest mode' } },
    { entity_id: 'input_number.night_temp', state: '17', attributes: { friendly_name: 'Night temperature' } },
    {
      entity_id: 'timer.garden_water',
      state: 'idle',
      attributes: { friendly_name: 'Garden watering timer' },
    },
    { entity_id: 'counter.mail_deliveries', state: '0', attributes: { friendly_name: 'Mail deliveries' } },
    { entity_id: 'schedule.heating_hours', state: 'on', attributes: { friendly_name: 'Heating schedule' } },
    {
      entity_id: 'sensor.yaml_average_temp',
      state: '20.1',
      attributes: { friendly_name: 'YAML average temp' },
    },
    { entity_id: 'notify.doorbell_chime', state: 'unknown', attributes: { friendly_name: 'Doorbell chime' } },
  ];

  return {
    haVersion: '2026.11.1',
    readWithAdminToken: true,
    missingParts: [],
    configEntries,
    manifests,
    areas,
    devices,
    entities,
    states,
    services: {
      notify: {
        send_message: { name: 'Send message', description: 'Generic notify entity service' },
        mobile_app_sam_phone: { name: 'Sam’s phone', description: 'Send push to Sam’s phone' },
        family_group: { name: 'Family group', description: 'Notify all household phones' },
      },
    },
    automationConfigs: {
      'automation.lights_sunset': {
        alias: 'Lights on at sunset',
        triggers: [{ trigger: 'sun', event: 'sunset' }],
        actions: [
          {
            action: 'light.turn_on',
            target: { entity_id: ['light.kitchen_ceiling'] },
          },
          {
            choose: [
              {
                conditions: [{ condition: 'numeric_state', entity_id: 'sensor.living_temp', below: 19 }],
                sequence: [{ device_id: 'dev_tado_1', domain: 'climate', type: 'set_hvac_mode' }],
              },
            ],
          },
        ],
      },
    },
    scriptConfigs: {
      'script.bedtime_all_off': {
        alias: 'Bedtime all off',
        sequence: [
          { action: 'light.turn_off', target: { entity_id: 'light.kitchen_ceiling' } },
          { action: 'switch.turn_off', target: { entity_id: 'switch.attic_fan' } },
        ],
      },
    },
    homekitDiagnostics: {
      ce_homekit: parseHomeKitDiagnostics({
        data: {
          'config-entry': {
            entry_id: 'ce_homekit',
            domain: 'homekit',
            options: {
              mode: 'bridge',
              filter: {
                include_domains: ['light', 'lock'],
                exclude_entities: ['light.garage_bench'],
                include_entities: ['sensor.living_temp'],
                exclude_domains: [],
                include_entity_globs: [],
                exclude_entity_globs: [],
              },
            },
          },
          bridge: {
            '1': { aid: 1, display_name: 'Maple HomeKit Bridge' },
            '1001': { aid: 1001, entity_id: 'light.kitchen_ceiling', display_name: 'Kitchen ceiling' },
            '1002': { aid: 1002, entity_id: 'sensor.living_temp', display_name: 'Living temperature' },
          },
          accessories: [{ aid: 99, entity_id: 'light.pyhap_noise_must_ignore', services: [] }],
        },
      }) ?? { mode: null, filter: null },
    },
  };
}

describe('Home Assistant inventory classification and mapping', () => {
  it('covers every native integration in HOUSE_INTEGRATIONS and maps deCONZ to zigbee', () => {
    const mappedNativeIds = new Set(Object.values(HA_DOMAIN_TO_NATIVE));
    for (const id of HOUSE_INTEGRATIONS) {
      expect(mappedNativeIds.has(id), id).toBe(true);
    }
    expect(classifyHaIntegration({ domain: 'deconz', custom: false, iotClass: 'local_push' })).toEqual({
      takeover: 'native',
      nativeIntegration: 'zigbee',
      serverKind: null,
      custom: false,
    });
  });

  it('does not classify modbus as server/device unless matched by a device description name', () => {
    const raw = recordedMapleHouseInput();
    raw.configEntries = [
      {
        entry_id: 'ce_modbus',
        domain: 'modbus',
        title: 'Solar Inverter Modbus',
        state: 'loaded',
        source: 'user',
      },
    ];
    raw.manifests = [{ domain: 'modbus', name: 'Modbus', is_built_in: true, iot_class: 'local_polling' }];
    raw.devices = [];
    raw.entities = [];
    raw.states = [];
    raw.deviceDescriptionNames = ['Water Meter'];
    const unmatched = mapHaInventoryReplies(raw);
    expect(unmatched.integrations[0]).toMatchObject({
      domain: 'modbus',
      takeover: 'none',
      serverKind: null,
    });

    raw.deviceDescriptionNames = ['Solar Inverter Modbus'];
    const matched = mapHaInventoryReplies(raw);
    expect(matched.integrations[0]).toMatchObject({
      domain: 'modbus',
      takeover: 'server',
      serverKind: 'device',
    });
  });

  it('counts a device belonging to multiple config entries once by primary_config_entry', () => {
    const raw = recordedMapleHouseInput();
    raw.configEntries = [
      { entry_id: 'ce_other', domain: 'ipp', title: 'Other Entry', state: 'loaded', source: 'user' },
      { entry_id: 'ce_hue', domain: 'hue', title: 'Hue Bridge', state: 'loaded', source: 'user' },
    ];
    raw.devices = [
      {
        id: 'dev_shared_primary',
        name: 'Shared Lamp',
        primary_config_entry: 'ce_hue',
        config_entries: ['ce_other', 'ce_hue'],
      },
      {
        id: 'dev_shared_fallback',
        name: 'Fallback Device',
        primary_config_entry: null,
        config_entries: ['ce_other', 'ce_hue'],
      },
    ];
    raw.entities = [
      {
        entity_id: 'light.shared',
        device_id: 'dev_shared_primary',
        config_entry_id: 'ce_hue',
        platform: 'hue',
      },
      {
        entity_id: 'sensor.fallback',
        device_id: 'dev_shared_fallback',
        config_entry_id: 'ce_other',
        platform: 'ipp',
      },
    ];
    raw.states = [];
    const snap = mapHaInventoryReplies(raw);
    const hue = snap.integrations.find((i) => i.entryId === 'ce_hue');
    const other = snap.integrations.find((i) => i.entryId === 'ce_other');
    expect(hue?.devices.map((d) => d.haDeviceId)).toEqual(['dev_shared_primary']);
    expect(other?.devices.map((d) => d.haDeviceId)).toEqual(['dev_shared_fallback']);
    const summary = computeInventorySummary(snap, [], EMPTY_INVENTORY_MOVED_CONTEXT);
    expect(summary.devices.total).toBe(2);
  });

  it('parses real Home Assistant HomeKit diagnostics (bridge and accessory mode) and ignores pyhap accessories', () => {
    const bridge = parseHomeKitDiagnostics({
      data: {
        'config-entry': {
          entry_id: 'ce_hk_bridge',
          domain: 'homekit',
          options: {
            mode: 'bridge',
            filter: { include_domains: ['light'], exclude_entities: ['light.garage'] },
          },
        },
        bridge: {
          '1': { aid: 1, display_name: 'HASS Bridge' },
          '42': { aid: 42, entity_id: 'light.kitchen', display_name: 'Kitchen' },
          '43': { aid: 43, entity_id: 'light.hall', display_name: 'Hall' },
        },
        accessories: [
          { aid: 1, entity_id: 'light.pyhap_fake_1', services: [] },
          { aid: 99, entity_id: 'switch.pyhap_fake_2', services: [] },
        ],
      },
    });
    expect(bridge).toEqual({
      mode: 'bridge',
      filter: { include_domains: ['light'], exclude_entities: ['light.garage'] },
      exposedEntityIds: ['light.hall', 'light.kitchen'],
    });

    const accessory = parseHomeKitDiagnostics({
      data: {
        'config-entry': {
          entry_id: 'ce_hk_acc',
          domain: 'homekit',
          options: { mode: 'accessory' },
        },
        accessory: { aid: 1, entity_id: 'camera.front_door', display_name: 'Front door' },
        accessories: [{ aid: 1, entity_id: 'camera.pyhap_ignored' }],
      },
    });
    expect(accessory).toEqual({
      mode: 'accessory',
      filter: null,
      exposedEntityIds: ['camera.front_door'],
    });
  });

  it('classifies custom integrations as none with custom: true, except HACS Victron which maps to server/victron, and treats domains missing a manifest as custom', () => {
    expect(classifyHaIntegration({ domain: 'hue', custom: true, iotClass: 'local_push' })).toEqual({
      takeover: 'none',
      nativeIntegration: null,
      serverKind: null,
      custom: true,
    });

    expect(
      classifyHaIntegration({ domain: 'my_cloud_hacs', custom: true, iotClass: 'cloud_polling' }),
    ).toEqual({ takeover: 'none', nativeIntegration: null, serverKind: null, custom: true });

    // Real Home Assistant Victron setups are HACS custom integrations (`victron`, `victron_gx`):
    // map them to server kind `victron` while preserving `custom: true`.
    expect(classifyHaIntegration({ domain: 'victron', custom: true, iotClass: 'local_polling' })).toEqual({
      takeover: 'server',
      nativeIntegration: null,
      serverKind: 'victron',
      custom: true,
    });

    // A domain without a manifest when manifests were read counts as custom.
    const raw = recordedMapleHouseInput();
    raw.configEntries = [
      {
        entry_id: 'ce_nomani',
        domain: 'unlisted_hacs_component',
        title: 'Unlisted',
        state: 'loaded',
        source: 'user',
      },
      { entry_id: 'ce_vic_hacs', domain: 'victron', title: 'Victron HACS', state: 'loaded', source: 'user' },
    ];
    raw.manifests = [{ domain: 'victron', name: 'Victron', is_built_in: false, iot_class: 'local_polling' }];
    raw.devices = [];
    raw.entities = [];
    raw.states = [];
    const withManifests = mapHaInventoryReplies(raw);
    expect(withManifests.integrations.find((i) => i.domain === 'unlisted_hacs_component')).toMatchObject({
      custom: true,
      takeover: 'none',
    });
    expect(withManifests.integrations.find((i) => i.domain === 'victron')).toMatchObject({
      custom: true,
      takeover: 'server',
      serverKind: 'victron',
    });

    // When manifests were NOT read (`null`), missing manifests stay non-custom (unknown).
    raw.manifests = null;
    const withoutManifests = mapHaInventoryReplies(raw);
    expect(withoutManifests.integrations.find((i) => i.domain === 'unlisted_hacs_component')).toMatchObject({
      custom: false,
      takeover: 'none',
    });
  });

  it('maps a recorded made-up house across native, server, cloud, custom, mixed MQTT/Zigbee2MQTT, automations, scripts, scenes, helpers, notifications, and Apple Home', () => {
    const snap = mapHaInventoryReplies(recordedMapleHouseInput());

    expect(snap.haVersion).toBe('2026.11.1');
    expect(snap.readWithAdminToken).toBe(true);
    expect(snap.missingParts).toEqual([]);

    // Ignored config entry omitted; homekit & template/group helpers excluded from integrations list.
    const domains = snap.integrations.map((i) => i.domain);
    expect(domains).not.toContain('cast');
    expect(domains).not.toContain('homekit');
    expect(domains).not.toContain('template');
    expect(domains).not.toContain('group');

    // Mixed MQTT splits into Zigbee2MQTT (native zigbee) and plain MQTT (none).
    const mqttZ2m = snap.integrations.find((i) => i.key === 'entry:ce_mqtt:zigbee2mqtt');
    const mqttOther = snap.integrations.find((i) => i.key === 'entry:ce_mqtt');
    expect(mqttZ2m).toMatchObject({ takeover: 'native', nativeIntegration: 'zigbee', zigbee2mqtt: true });
    expect(mqttZ2m?.devices.map((d) => d.haDeviceId).sort()).toEqual(['dev_z2m_bridge', 'dev_z2m_sensor']);
    expect(mqttOther).toMatchObject({ takeover: 'none', nativeIntegration: null, zigbee2mqtt: false });
    expect(mqttOther?.devices.map((d) => d.haDeviceId)).toEqual(['dev_mqtt_tasmota']);

    // Server kinds, cloud makers, custom, local none, and disabled entries.
    expect(snap.integrations.find((i) => i.domain === 'victron_gx')).toMatchObject({
      takeover: 'server',
      serverKind: 'victron',
    });
    expect(snap.integrations.find((i) => i.domain === 'unifiprotect')).toMatchObject({
      takeover: 'server',
      serverKind: 'unifi_protect',
    });
    expect(snap.integrations.find((i) => i.domain === 'tado')).toMatchObject({
      takeover: 'cloud',
      custom: false,
    });
    expect(snap.integrations.find((i) => i.domain === 'ipp')).toMatchObject({
      takeover: 'none',
      custom: false,
    });
    expect(snap.integrations.find((i) => i.domain === 'solar_forecast_custom')).toMatchObject({
      takeover: 'none',
      custom: true,
    });
    expect(snap.integrations.find((i) => i.domain === 'dlna_dmr')?.disabled).toBe(true);

    // Automations, scripts, scenes resolve the devices they use.
    expect(snap.automations).toHaveLength(1);
    expect(snap.automations[0]?.deviceRefs.map((r) => r.haDeviceId).sort()).toEqual([
      'dev_hue_lamp_1',
      'dev_tado_1',
      'dev_z2m_sensor',
    ]);
    expect(snap.scripts).toHaveLength(1);
    expect(snap.scripts[0]?.deviceRefs.map((r) => r.haDeviceId).sort()).toEqual([
      'dev_hue_lamp_1',
      'dev_mqtt_tasmota',
    ]);
    expect(snap.scenes).toHaveLength(1);
    expect(snap.scenes[0]?.deviceRefs.map((r) => r.haDeviceId)).toEqual(['dev_hue_lamp_1']);

    // Helpers include input_*, timer, counter, schedule, config-entry template/group, and YAML template.
    const helperKinds = new Set(snap.helpers.map((h) => h.kind));
    expect(helperKinds).toEqual(
      new Set(['input_boolean', 'input_number', 'timer', 'counter', 'schedule', 'template', 'group']),
    );

    // Notifications include notify.* services (without generic send_message) plus notify.* entities.
    expect(snap.notifications.map((n) => n.service).sort()).toEqual([
      'notify.doorbell_chime',
      'notify.family_group',
      'notify.mobile_app_sam_phone',
    ]);

    // Apple Home bridge evaluates its filter accurately: kitchen ceiling + living temp exposed, garage bench excluded.
    expect(snap.appleHomeBridges).toHaveLength(1);
    expect(snap.appleHomeBridges[0]).toMatchObject({
      entryId: 'ce_homekit',
      mode: 'bridge',
      filterReadable: true,
      exposedEntityCount: 2,
      exposedDeviceCount: 2,
    });
    expect(snap.appleHomeBridges[0]?.sampleEntities).toEqual(['light.kitchen_ceiling', 'sensor.living_temp']);
  });

  it('keeps an all-Zigbee2MQTT broker as a single native zigbee integration', () => {
    const raw = recordedMapleHouseInput();
    raw.devices = raw.devices.filter((d) => d.id !== 'dev_mqtt_tasmota');
    raw.entities = raw.entities.filter((e) => e.entity_id !== 'switch.attic_fan');
    const snap = mapHaInventoryReplies(raw);

    const mqttEntries = snap.integrations.filter((i) => i.domain === 'mqtt');
    expect(mqttEntries).toHaveLength(1);
    expect(mqttEntries[0]).toMatchObject({
      key: 'entry:ce_mqtt',
      takeover: 'native',
      nativeIntegration: 'zigbee',
      zigbee2mqtt: true,
    });
  });

  it('infers integrations from device/entity platforms when config_entries and manifests were denied', () => {
    const raw = recordedMapleHouseInput();
    raw.readWithAdminToken = false;
    raw.configEntries = null;
    raw.manifests = null;
    raw.automationConfigs = {};
    raw.scriptConfigs = {};
    raw.missingParts = [
      'config_entries',
      'manifests',
      'automation_configs',
      'script_configs',
      'homekit_filters',
    ];

    const snap = mapHaInventoryReplies(raw);
    expect(snap.readWithAdminToken).toBe(false);
    expect(snap.missingParts).toContain('config_entries');
    expect(snap.integrations.find((i) => i.domain === 'hue')).toMatchObject({
      key: 'platform:hue',
      takeover: 'native',
      nativeIntegration: 'hue',
    });
    expect(snap.integrations.find((i) => i.key === 'platform:mqtt:zigbee2mqtt')).toMatchObject({
      takeover: 'native',
      nativeIntegration: 'zigbee',
    });
    expect(snap.integrations.find((i) => i.domain === 'tado')?.takeover).toBe('cloud');
    expect(snap.automations[0]?.configReadable).toBe(false);
    // Scenes still know their entities from state attributes even without admin!
    expect(snap.scenes[0]?.configReadable).toBe(true);
    expect(snap.scenes[0]?.entityIds).toEqual(['light.kitchen_ceiling']);
  });

  it('counts device-less entities under their integration and leaves zones and people out without config entries', () => {
    const raw = recordedMapleHouseInput();
    raw.readWithAdminToken = false;
    raw.configEntries = null;
    raw.missingParts = ['config_entries'];
    raw.devices = [
      ...raw.devices,
      { id: 'dev_example_knx', name: 'Example KNX actuator', area_id: null, config_entries: ['entry_knx'] },
    ];
    raw.entities = [
      ...raw.entities,
      {
        entity_id: 'switch.example_knx_actuator',
        device_id: 'dev_example_knx',
        config_entry_id: 'entry_knx',
        platform: 'knx',
      },
      { entity_id: 'light.example_knx_lamp', device_id: null, config_entry_id: 'entry_knx', platform: 'knx' },
      {
        entity_id: 'switch.example_knx_relay',
        device_id: null,
        config_entry_id: 'entry_knx',
        platform: 'knx',
      },
      { entity_id: 'zone.example_work', device_id: null, config_entry_id: null, platform: 'zone' },
      { entity_id: 'person.example_alex', device_id: null, config_entry_id: null, platform: 'person' },
    ];

    const snap = mapHaInventoryReplies(raw);
    expect(snap.integrations.find((i) => i.key === 'platform:knx')?.entityCount).toBe(3);
    expect(snap.integrations.some((i) => i.domain === 'zone' || i.domain === 'person')).toBe(false);
  });

  it('evaluates HomeKit Bridge entity filter rules faithfully', () => {
    const parse = (raw: Record<string, unknown>) => {
      const f = parseHomeKitFilter(raw);
      if (!f) throw new Error('expected filter');
      return f;
    };
    const empty = parse({ include_domains: [] });
    expect(matchHomeKitFilter('light.hall', empty)).toBe(true);

    const includeOnly = parse({
      include_domains: ['light'],
      include_entities: ['sensor.hall_temp'],
      include_entity_globs: ['binary_sensor.*_door'],
    });
    expect(matchHomeKitFilter('light.hall', includeOnly)).toBe(true);
    expect(matchHomeKitFilter('sensor.hall_temp', includeOnly)).toBe(true);
    expect(matchHomeKitFilter('binary_sensor.front_door', includeOnly)).toBe(true);
    expect(matchHomeKitFilter('switch.pump', includeOnly)).toBe(false);

    const excludeOnly = parse({
      exclude_domains: ['sensor'],
      exclude_entity_globs: ['light.test_*'],
    });
    expect(matchHomeKitFilter('light.hall', excludeOnly)).toBe(true);
    expect(matchHomeKitFilter('light.test_1', excludeOnly)).toBe(false);
    expect(matchHomeKitFilter('sensor.cpu', excludeOnly)).toBe(false);

    const mixed = parse({
      include_domains: ['light'],
      exclude_entities: ['light.garage'],
      include_entities: ['sensor.living_temp'],
      exclude_domains: ['sensor'],
    });
    expect(matchHomeKitFilter('light.kitchen', mixed)).toBe(true);
    expect(matchHomeKitFilter('light.garage', mixed)).toBe(false);
    // Explicit include_entities overrides exclude_domains.
    expect(matchHomeKitFilter('sensor.living_temp', mixed)).toBe(true);
    expect(matchHomeKitFilter('sensor.other', mixed)).toBe(false);
  });

  it('extracts entity, device, area, floor, and label refs from target: and legacy data: HA configs', () => {
    const rawConfig = JSON.parse(
      '{"trigger":[{"platform":"state","entity_id":"binary_sensor.front_door, binary_sensor.back_door"}],"action":[{"if":[{"condition":"device","device_id":"dev_abc12345678"}],"then":[{"service":"light.turn_on","target":{"entity_id":["light.hall"],"area_id":"living","floor_id":["downstairs"]}},{"service":"light.turn_off","data":{"area_id":"kitchen, utility","label_id":"night_lights"}}]}]}',
    ) as Record<string, unknown>;
    const refs = extractRefsFromHaConfig(rawConfig);
    expect(refs.entityIds).toEqual(['binary_sensor.back_door', 'binary_sensor.front_door', 'light.hall']);
    expect(refs.deviceIds).toEqual(['dev_abc12345678']);
    expect(refs.areaIds).toEqual(['kitchen', 'living', 'utility']);
    expect(refs.floorIds).toEqual(['downstairs']);
    expect(refs.labelIds).toEqual(['night_lights']);
  });

  it('matches area, floor, and label targets against a device, its entities, and its area floor', () => {
    const snap = mapHaInventoryReplies({
      haVersion: '2026.11.2',
      readWithAdminToken: true,
      missingParts: [],
      configEntries: [{ entry_id: 'ce_hue', domain: 'hue', title: 'Hue', state: 'loaded', source: 'user' }],
      manifests: [{ domain: 'hue', name: 'Hue', is_built_in: true, iot_class: 'local_push' }],
      areas: [
        { area_id: 'living', name: 'Living room', floor_id: 'ground_floor', labels: ['downstairs_zone'] },
        { area_id: 'hall', name: 'Hallway', floor_id: 'ground_floor' },
        { area_id: 'attic', name: 'Attic', floor_id: 'top_floor' },
      ],
      devices: [
        {
          id: 'dev_living_lamp',
          name: 'Living floor lamp',
          area_id: 'living',
          labels: ['cozy'],
          primary_config_entry: 'ce_hue',
          config_entries: ['ce_hue'],
        },
        {
          id: 'dev_attic_lamp',
          name: 'Attic lamp',
          area_id: 'attic',
          primary_config_entry: 'ce_hue',
          config_entries: ['ce_hue'],
        },
      ],
      entities: [
        {
          entity_id: 'light.living_floor_lamp',
          device_id: 'dev_living_lamp',
          config_entry_id: 'ce_hue',
          platform: 'hue',
          labels: ['night_lights'],
        },
        {
          entity_id: 'sensor.living_lamp_hall_override',
          device_id: 'dev_living_lamp',
          area_id: 'hall',
          config_entry_id: 'ce_hue',
          platform: 'hue',
        },
        {
          entity_id: 'light.attic_lamp',
          device_id: 'dev_attic_lamp',
          config_entry_id: 'ce_hue',
          platform: 'hue',
        },
      ],
      states: [
        {
          entity_id: 'light.living_floor_lamp',
          state: 'on',
          attributes: { friendly_name: 'Living floor lamp' },
        },
        { entity_id: 'light.attic_lamp', state: 'off', attributes: { friendly_name: 'Attic lamp' } },
        {
          entity_id: 'automation.living_lights_off',
          state: 'on',
          attributes: { friendly_name: 'Turn off all lights in the living room' },
        },
        {
          entity_id: 'automation.hall_night',
          state: 'on',
          attributes: { friendly_name: 'Hallway entity area rule' },
        },
        {
          entity_id: 'script.ground_floor_all_off',
          state: 'off',
          attributes: { friendly_name: 'Ground floor all off' },
        },
        {
          entity_id: 'automation.night_label_dim',
          state: 'on',
          attributes: { friendly_name: 'Dim night lights' },
        },
        {
          entity_id: 'automation.attic_only',
          state: 'on',
          attributes: { friendly_name: 'Attic only' },
        },
      ],
      services: null,
      automationConfigs: {
        'automation.living_lights_off': {
          alias: 'Turn off all lights in the living room',
          actions: [{ action: 'light.turn_off', target: { area_id: 'living' } }],
        },
        'automation.hall_night': {
          alias: 'Hallway entity area rule',
          action: [{ service: 'light.turn_off', data: { area_id: 'hall' } }],
        },
        'automation.night_label_dim': {
          alias: 'Dim night lights',
          actions: [{ action: 'light.turn_on', target: { label_id: 'night_lights' } }],
        },
        'automation.attic_only': {
          alias: 'Attic only',
          actions: [{ action: 'light.turn_off', target: { area_id: 'attic' } }],
        },
      },
      scriptConfigs: {
        'script.ground_floor_all_off': {
          alias: 'Ground floor all off',
          sequence: [{ action: 'light.turn_off', target: { floor_id: 'ground_floor' } }],
        },
      },
    });

    const livingMatches = findIndirectTargetsInSnapshot(snap, {
      haDeviceId: 'dev_living_lamp',
      entityIds: ['light.living_floor_lamp', 'sensor.living_lamp_hall_override'],
    });
    expect(livingMatches.automations.sort()).toEqual([
      'automation.hall_night',
      'automation.living_lights_off',
      'automation.night_label_dim',
    ]);
    expect(livingMatches.scripts).toEqual(['script.ground_floor_all_off']);

    const atticMatches = findIndirectTargetsInSnapshot(snap, {
      haDeviceId: 'dev_attic_lamp',
      entityIds: ['light.attic_lamp'],
    });
    expect(atticMatches.automations).toEqual(['automation.attic_only']);
    expect(atticMatches.scripts).toEqual([]);
  });
});

describe('Home Assistant inventory status projection, decisions, and paging', () => {
  it('resolves moved > decided > blocking precedence, integration inheritance, and summary invariants', () => {
    const snap = mapHaInventoryReplies(recordedMapleHouseInput());
    const moved: HouseInventoryMovedContext = {
      movedHaDeviceIds: new Set(['dev_hue_lamp_1']),
      movedEntityIds: new Set(['light.kitchen_ceiling']),
      whombatDeviceByHaDeviceId: new Map([['dev_hue_lamp_1', 'hdv_kitchen1234']]),
      whombatDeviceByEntityId: new Map(),
    };
    const decisions: HouseInventoryDecisionRecord[] = [
      {
        itemKind: 'integration',
        itemKey: 'entry:ce_hue',
        decision: 'keep_in_ha',
        note: 'Move after bedrooms are done',
        updatedAt: '2026-12-03T18:00:00.000Z',
      },
      {
        itemKind: 'device',
        itemKey: 'dev:dev_hue_lamp_2',
        decision: 'drop',
        note: 'Retiring garage lamp',
        updatedAt: '2026-12-03T18:05:00.000Z',
      },
      {
        itemKind: 'automation',
        itemKey: 'automation:automation.lights_sunset',
        decision: 'keep_in_ha',
        note: null,
        updatedAt: '2026-12-03T18:10:00.000Z',
      },
    ];

    const summary = computeInventorySummary(snap, decisions, moved);
    // Invariants across every count bucket.
    for (const bucket of [
      summary.overall,
      summary.integrations,
      summary.devices,
      summary.automations,
      summary.scripts,
      summary.scenes,
      summary.helpers,
      summary.notifications,
      summary.appleHomeBridges,
    ]) {
      expect(bucket.moved + bucket.decided + bucket.blocking).toBe(bucket.total);
      expect(bucket.keepInHa + bucket.drop).toBe(bucket.decided);
    }

    const { page } = projectHouseInventory(snap, decisions, moved, { section: 'integrations', limit: 50 });
    expect(page.section).toBe('integrations');
    if (page.section !== 'integrations') throw new Error('expected integrations page');

    // Victron has takeover 'server', but stays blocking until Whombat actually serves its devices on another engine.
    const victron = page.integrations.find((i) => i.domain === 'victron_gx');
    expect(victron?.takeover).toBe('server');
    expect(victron?.status).toBe('blocking');
    expect(victron?.moved).toBe(false);

    // Once its device has a non-HA Whombat device row, both the device and the integration become moved.
    const movedWithVictron: HouseInventoryMovedContext = {
      movedHaDeviceIds: new Set(['dev_hue_lamp_1', 'dev_victron_cerbo']),
      movedEntityIds: new Set(['light.kitchen_ceiling']),
      whombatDeviceByHaDeviceId: new Map([
        ['dev_hue_lamp_1', 'hdv_kitchen1234'],
        ['dev_victron_cerbo', 'hdv_victron_1'],
      ]),
      whombatDeviceByEntityId: new Map(),
    };
    const victronAfter = projectHouseInventory(snap, decisions, movedWithVictron, {
      section: 'integrations',
      limit: 50,
    });
    if (victronAfter.page.section !== 'integrations') throw new Error('expected integrations page');
    const movedVictron = victronAfter.page.integrations.find((i) => i.domain === 'victron_gx');
    expect(movedVictron?.moved).toBe(true);
    expect(movedVictron?.status).toBe('moved');

    // Hue has 1 moved device and 1 explicitly dropped device -> integration is decided.
    const hue = page.integrations.find((i) => i.key === 'entry:ce_hue');
    expect(hue?.status).toBe('decided');
    expect(hue?.decision).toBe('keep_in_ha');
    const lamp1 = hue?.devices.find((d) => d.haDeviceId === 'dev_hue_lamp_1');
    const lamp2 = hue?.devices.find((d) => d.haDeviceId === 'dev_hue_lamp_2');
    expect(lamp1).toMatchObject({
      status: 'moved',
      moved: true,
      whombatDeviceId: 'hdv_kitchen1234',
      exposedToAppleHome: true,
    });
    expect(lamp2).toMatchObject({
      status: 'decided',
      decision: 'drop',
      decisionInherited: false,
      exposedToAppleHome: false,
    });

    // Tado has no decision and is not moved -> blocking.
    expect(page.integrations.find((i) => i.domain === 'tado')?.status).toBe('blocking');
  });

  it('doesn’t call a device moved while its move left readings behind that the owner kept', () => {
    const snap = mapHaInventoryReplies(recordedMapleHouseInput());
    const moved: HouseInventoryMovedContext = {
      movedHaDeviceIds: new Set(['dev_hue_lamp_1']),
      movedEntityIds: new Set(),
      whombatDeviceByHaDeviceId: new Map([['dev_hue_lamp_1', 'hdv_kitchen1234']]),
      whombatDeviceByEntityId: new Map(),
    };
    const lamp = (ctx: HouseInventoryMovedContext) => {
      const { page } = projectHouseInventory(snap, [], ctx, { section: 'integrations', limit: 50 });
      if (page.section !== 'integrations') throw new Error('expected integrations page');
      return page.integrations.flatMap((i) => i.devices).find((d) => d.haDeviceId === 'dev_hue_lamp_1');
    };
    expect(lamp(moved)?.moved).toBe(true);
    expect(lamp({ ...moved, partlyMovedKeys: new Set(['dev:dev_hue_lamp_1']) })).toMatchObject({
      moved: false,
      status: 'blocking',
    });
  });

  it('calls it moved again once the owner drops the device or its whole integration, as the switch-off list does', () => {
    const snap = mapHaInventoryReplies(recordedMapleHouseInput());
    const moved: HouseInventoryMovedContext = {
      movedHaDeviceIds: new Set(['dev_hue_lamp_1']),
      movedEntityIds: new Set(),
      whombatDeviceByHaDeviceId: new Map([['dev_hue_lamp_1', 'hdv_kitchen1234']]),
      whombatDeviceByEntityId: new Map(),
      partlyMovedKeys: new Set(['dev:dev_hue_lamp_1']),
    };
    const integrationKey = snap.integrations.find((i) =>
      i.devices.some((d) => d.key === 'dev:dev_hue_lamp_1'),
    )?.key as string;
    const lamp = (decisions: HouseInventoryDecisionRecord[]) => {
      const { page } = projectHouseInventory(snap, decisions, moved, { section: 'integrations', limit: 50 });
      if (page.section !== 'integrations') throw new Error('expected integrations page');
      return page.integrations.flatMap((i) => i.devices).find((d) => d.haDeviceId === 'dev_hue_lamp_1');
    };
    const decided = (itemKind: 'device' | 'integration', itemKey: string, decision: 'drop' | 'keep_in_ha') =>
      ({ itemKind, itemKey, decision, note: null }) as HouseInventoryDecisionRecord;
    expect(lamp([decided('device', 'dev:dev_hue_lamp_1', 'drop')])?.moved).toBe(true);
    expect(lamp([decided('integration', integrationKey, 'drop')])?.moved).toBe(true);
    // The device's own choice wins over its integration's.
    expect(
      lamp([
        decided('integration', integrationKey, 'drop'),
        decided('device', 'dev:dev_hue_lamp_1', 'keep_in_ha'),
      ])?.moved,
    ).toBe(false);
  });

  it('keeps every page under 48 KiB on a 6,000-entity house and pages large integrations cleanly', () => {
    const configEntries: RawHaConfigEntry[] = [
      { entry_id: 'ce_knx_big', domain: 'knx', title: 'Whole House KNX', state: 'loaded', source: 'user' },
    ];
    for (let i = 0; i < 60; i++) {
      configEntries.push({
        entry_id: `ce_shelly_${String(i).padStart(3, '0')}`,
        domain: 'shelly',
        title: `Shelly Switch Node ${i} in Building Wing`,
        state: 'loaded',
        source: 'zeroconf',
      });
    }

    const devices: RawHaInventoryDevice[] = [];
    const entities: RawHaInventoryEntity[] = [];
    // 300 KNX devices * 20 entities = 6,000 entities in one single integration!
    for (let d = 0; d < 300; d++) {
      const did = `knx_dev_${String(d).padStart(4, '0')}`;
      devices.push({
        id: did,
        name: `KNX Actuator Channel ${d} Floor West`,
        manufacturer: 'MDT',
        model: 'AKD-0401.02',
        area_id: 'living',
        config_entries: ['ce_knx_big'],
      });
      for (let e = 0; e < 20; e++) {
        entities.push({
          entity_id: `sensor.knx_${d}_${e}`,
          device_id: did,
          config_entry_id: 'ce_knx_big',
          platform: 'knx',
        });
      }
    }
    for (let i = 0; i < 60; i++) {
      const did = `shelly_dev_${String(i).padStart(3, '0')}`;
      devices.push({
        id: did,
        name: `Shelly Relay ${i}`,
        manufacturer: 'Shelly',
        model: 'Plus 1PM',
        area_id: 'kitchen',
        config_entries: [`ce_shelly_${String(i).padStart(3, '0')}`],
      });
      entities.push({
        entity_id: `switch.shelly_${i}`,
        device_id: did,
        config_entry_id: `ce_shelly_${String(i).padStart(3, '0')}`,
        platform: 'shelly',
      });
    }

    const snap = mapHaInventoryReplies({
      haVersion: '2026.11.1',
      readWithAdminToken: true,
      missingParts: [],
      configEntries,
      manifests: [
        { domain: 'knx', name: 'KNX', is_built_in: true, iot_class: 'local_push' },
        { domain: 'shelly', name: 'Shelly', is_built_in: true, iot_class: 'local_push' },
      ],
      areas: [
        { area_id: 'living', name: 'Living room' },
        { area_id: 'kitchen', name: 'Kitchen' },
      ],
      devices,
      entities,
      states: [],
      services: null,
      automationConfigs: {},
      scriptConfigs: {},
    });

    // Walk all integration pages and verify every single page stays under 48 KiB with no duplicates/gaps.
    const seenKeys = new Set<string>();
    let cursor: string | null = null;
    let pages = 0;
    do {
      const res = projectHouseInventory(snap, [], EMPTY_INVENTORY_MOVED_CONTEXT, {
        section: 'integrations',
        cursor,
        limit: 50,
      });
      expect(utf8ByteLength(JSON.stringify(res))).toBeLessThanOrEqual(HOUSE_INVENTORY_MAX_BYTES);
      expect(res.page.section).toBe('integrations');
      if (res.page.section !== 'integrations') throw new Error('expected integrations');
      expect(res.page.integrations.length).toBeGreaterThan(0);
      for (const integ of res.page.integrations) {
        expect(seenKeys.has(integ.key)).toBe(false);
        seenKeys.add(integ.key);
        if (integ.key === 'entry:ce_knx_big') {
          expect(integ.deviceCount).toBe(300);
          expect(integ.devices.length).toBeLessThanOrEqual(HOUSE_INVENTORY_INLINE_DEVICES_MAX);
          expect(integ.devicesTruncated).toBe(true);
        }
      }
      cursor = res.page.nextCursor;
      pages += 1;
    } while (cursor !== null);

    expect(pages).toBeGreaterThan(1);
    expect(seenKeys.size).toBe(61);

    // Page all 300 devices inside the huge KNX integration via `section: 'devices'`.
    const seenDevices = new Set<string>();
    let devCursor: string | null = null;
    do {
      const res = projectHouseInventory(snap, [], EMPTY_INVENTORY_MOVED_CONTEXT, {
        section: 'devices',
        integrationKey: 'entry:ce_knx_big',
        cursor: devCursor,
        limit: 50,
      });
      expect(utf8ByteLength(JSON.stringify(res))).toBeLessThanOrEqual(HOUSE_INVENTORY_MAX_BYTES);
      if (res.page.section !== 'devices') throw new Error('expected devices');
      for (const d of res.page.devices) {
        expect(seenDevices.has(d.key)).toBe(false);
        seenDevices.add(d.key);
      }
      devCursor = res.page.nextCursor;
    } while (devCursor !== null);
    expect(seenDevices.size).toBe(300);

    // Cursor validation rejects malformed strings.
    expect(decodeInventoryCursor('0')).toBe(0);
    expect(decodeInventoryCursor('42')).toBe(42);
    expect(decodeInventoryCursor('-1')).toBeNull();
    expect(decodeInventoryCursor('abc')).toBeNull();
    expect(decodeInventoryCursor('')).toBeNull();
  });
});
