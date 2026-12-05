import { describe, expect, it } from 'vitest';
import { evaluateCondition, parseExpr, printExpr } from '../automations/expr.js';
import { validateDefinition } from '../automations/validate.js';
import type { AutomationDefinition } from '../domain/automation.js';
import type { HouseAutomationCapabilityInfo } from './automations/model.js';
import {
  extractFoundKeyTokens,
  extractHaCoilAddress,
  extractHaFoundMatchTokens,
  type HaCapabilityMatchInput,
  type HaDeviceMatchCandidate,
  haWordForHouseState,
  integrationMoveScope,
  type MovingEntityRewriteTarget,
  mapHaDomainToMoveIntegration,
  matchDeviceCapabilities,
  matchHaAndNativeDevices,
  matchSingleNibePump,
  type NativeCapabilityMatchInput,
  type NativeDeviceMatchCandidate,
  normalizeCapabilityUnit,
  rewriteOlderAutomation,
} from './moving.js';

const CONV_ID = 'cnv_house_chat_01';
const HA_CONN = 'con_homeassist_01';
const DEV_LAMP = 'hdv_living_lamp';
const CAP_LIGHT = 'hcp_lamp_light';
const DEV_DOOR = 'hdv_front_contact';
const CAP_CONTACT = 'hcp_front_contact';

function capInfo(overrides: Partial<HouseAutomationCapabilityInfo> = {}): HouseAutomationCapabilityInfo {
  return {
    deviceId: DEV_LAMP,
    capabilityId: CAP_LIGHT,
    deviceName: 'Living room lamp',
    capabilityName: 'Light',
    roomName: 'Living room',
    entityId: 'light.living_lamp',
    kind: 'light',
    engine: 'native',
    placement: 'room',
    deviceClass: 'everyday',
    ownerSetClass: false,
    available: true,
    readOnly: false,
    seenWith: 'see',
    actedWith: 'use',
    meta: {
      deviceClass: null,
      unit: null,
      min: null,
      max: null,
      step: null,
      supportsBrightness: true,
    },
    ...overrides,
  };
}

describe('integrationMoveScope', () => {
  it('classifies shared integrations as per-device moves', () => {
    for (const integration of [
      'hue',
      'shelly',
      'homewizard',
      'esphome',
      'sonos',
      'motionblinds',
      'doorbird',
    ] as const) {
      expect(integrationMoveScope({ integration })).toEqual({ sharing: 'shared', scope: 'device' });
    }
  });

  it('classifies take-over integrations as whole-integration moves', () => {
    for (const integration of ['knx', 'zigbee', 'zwave', 'matter'] as const) {
      expect(integrationMoveScope({ integration })).toEqual({
        sharing: 'takeover',
        scope: 'integration',
      });
    }
  });

  it('treats Nibe over Modbus as shared per-device and Nibe over NibeGW as whole-integration takeover', () => {
    expect(integrationMoveScope({ integration: 'nibe', protocol: 'modbus' })).toEqual({
      sharing: 'shared',
      scope: 'device',
    });
    expect(integrationMoveScope({ integration: 'nibe', protocol: 'nibegw' })).toEqual({
      sharing: 'takeover',
      scope: 'integration',
    });
    expect(integrationMoveScope({ integration: 'nibe' })).toEqual({
      sharing: 'takeover',
      scope: 'integration',
    });
  });
});

describe('matchHaAndNativeDevices', () => {
  it('matches by hardware/protocol identifiers across Hue, Shelly, Zigbee, Z-Wave, Matter, and Sonos', () => {
    const haDevices: HaDeviceMatchCandidate[] = [
      {
        deviceId: 'hdv_hue_01',
        deviceName: 'Desk Lamp HA',
        haDeviceId: 'ha_dev_hue_01',
        haIntegrationDomain: 'hue',
        identifiers: [['hue', '00:17:88:01:02:03:04:05-0b']],
      },
      {
        deviceId: 'hdv_shelly_01',
        deviceName: 'Plug HA',
        haDeviceId: 'ha_dev_shelly_01',
        haIntegrationDomain: 'shelly',
        connections: [['mac', 'AA:BB:CC:11:22:33']],
      },
      {
        deviceId: 'hdv_z2m_01',
        deviceName: 'Motion HA',
        haDeviceId: 'ha_dev_z2m_01',
        haIntegrationDomain: 'mqtt',
        identifiers: [['mqtt', 'zigbee2mqtt_0x00158d0001234567']],
      },
      {
        deviceId: 'hdv_zwave_01',
        deviceName: 'Thermostat HA',
        haDeviceId: 'ha_dev_zwave_01',
        haIntegrationDomain: 'zwave_js',
        identifiers: [['zwave_js', '3456789012-14-0:1']],
      },
      {
        deviceId: 'hdv_matter_01',
        deviceName: 'Matter Bulb HA',
        haDeviceId: 'ha_dev_matter_01',
        haIntegrationDomain: 'matter',
        identifiers: [['matter', 'deviceid_0000000000000001-0000000000000009']],
      },
      {
        deviceId: 'hdv_sonos_01',
        deviceName: 'Kitchen Speaker',
        haDeviceId: 'ha_dev_sonos_01',
        haIntegrationDomain: 'sonos',
        identifiers: [['sonos', 'RINCON_48A6B811223301400']],
      },
    ];

    const nativeDevices: NativeDeviceMatchCandidate[] = [
      {
        nativeSourceId: 'hsr_hue',
        nativeIntegration: 'hue',
        deviceKey: 'hue-clip-01',
        deviceName: 'Completely Different Native Name',
        identifiers: { hueId: '00:17:88:01:02:03:04:05-0b' },
      },
      {
        nativeSourceId: 'hsr_shelly',
        nativeIntegration: 'shelly',
        deviceKey: 'shellyplus1pm-aabbcc112233',
        deviceName: 'Renamed Plug',
      },
      {
        nativeSourceId: 'hsr_zigbee',
        nativeIntegration: 'zigbee',
        deviceKey: '00:15:8d:00:01:23:45:67',
        deviceName: 'Hallway Motion',
      },
      {
        nativeSourceId: 'hsr_zwave',
        nativeIntegration: 'zwave',
        deviceKey: 'node-14',
        deviceName: 'Radiator Valve',
        identifiers: { zwaveNode: '3456789012-14' },
      },
      {
        nativeSourceId: 'hsr_matter',
        nativeIntegration: 'matter',
        deviceKey: 'matter-node-9',
        deviceName: 'Bulb 9',
        identifiers: { matterUniqueId: '0000000000000001-0000000000000009' },
      },
      {
        nativeSourceId: 'hsr_sonos',
        nativeIntegration: 'sonos',
        deviceKey: 'sonos-kitchen',
        deviceName: 'Sonos One',
        identifiers: { macs: ['48-a6-b8-11-22-33'] },
      },
    ];

    const results = matchHaAndNativeDevices(haDevices, nativeDevices);
    expect(results.map((r) => [r.haDeviceId, r.status, r.match?.deviceKey])).toEqual([
      ['hdv_hue_01', 'matched', 'hue-clip-01'],
      ['hdv_shelly_01', 'matched', 'shellyplus1pm-aabbcc112233'],
      ['hdv_z2m_01', 'matched', '00:15:8d:00:01:23:45:67'],
      ['hdv_zwave_01', 'matched', 'node-14'],
      ['hdv_matter_01', 'matched', 'matter-node-9'],
      ['hdv_sonos_01', 'matched', 'sonos-kitchen'],
    ]);
    expect(results[0]?.proofs).toContainEqual({ kind: 'hue_id', value: '00:17:88:01:02:03:04:05-0b' });
    expect(results[1]?.proofs).toContainEqual({ kind: 'mac', value: 'aabbcc112233' });
  });

  it('never guesses a match by device name alone or placeholder serial numbers', () => {
    const haDevices: HaDeviceMatchCandidate[] = [
      {
        deviceId: 'hdv_same_name',
        deviceName: 'Living Room Ceiling Light',
        haDeviceId: 'ha_dev_same_name',
        haIntegrationDomain: 'hue',
        serialNumber: 'unknown',
      },
    ];
    const nativeDevices: NativeDeviceMatchCandidate[] = [
      {
        nativeSourceId: 'hsr_hue',
        nativeIntegration: 'hue',
        deviceKey: 'hue-different-id',
        deviceName: 'Living Room Ceiling Light',
        identifiers: { serialNumber: 'unknown' },
      },
    ];

    const [res] = matchHaAndNativeDevices(haDevices, nativeDevices);
    expect(res?.status).toBe('unmatched');
    expect(res?.match).toBeNull();
    expect(res?.proofs).toEqual([]);
  });

  it('marks one-to-many and many-to-one identifier collisions as ambiguous', () => {
    const haDevices: HaDeviceMatchCandidate[] = [
      {
        deviceId: 'hdv_one_to_two',
        deviceName: 'Shared Serial',
        haDeviceId: 'ha_1',
        haIntegrationDomain: 'shelly',
        serialNumber: 'SN-998877',
      },
      {
        deviceId: 'hdv_two_to_one_a',
        deviceName: 'Dup A',
        haDeviceId: 'ha_2a',
        haIntegrationDomain: 'shelly',
        connections: [['mac', 'aa:bb:cc:dd:ee:01']],
      },
      {
        deviceId: 'hdv_two_to_one_b',
        deviceName: 'Dup B',
        haDeviceId: 'ha_2b',
        haIntegrationDomain: 'shelly',
        connections: [['mac', 'aa:bb:cc:dd:ee:01']],
      },
    ];
    const nativeDevices: NativeDeviceMatchCandidate[] = [
      {
        nativeSourceId: 'hsr_shelly',
        nativeIntegration: 'shelly',
        deviceKey: 'nat-a',
        deviceName: 'Nat A',
        identifiers: { serialNumber: 'SN-998877' },
      },
      {
        nativeSourceId: 'hsr_shelly',
        nativeIntegration: 'shelly',
        deviceKey: 'nat-b',
        deviceName: 'Nat B',
        identifiers: { serialNumber: 'SN-998877' },
      },
      {
        nativeSourceId: 'hsr_shelly',
        nativeIntegration: 'shelly',
        deviceKey: 'nat-shared',
        deviceName: 'Nat Shared',
        identifiers: { macs: ['aa:bb:cc:dd:ee:01'] },
      },
    ];

    const results = matchHaAndNativeDevices(haDevices, nativeDevices);
    expect(results.map((r) => [r.haDeviceId, r.status, r.match])).toEqual([
      ['hdv_one_to_two', 'ambiguous', null],
      ['hdv_two_to_one_a', 'ambiguous', null],
      ['hdv_two_to_one_b', 'ambiguous', null],
    ]);
  });

  it('extracts normalized found-key and HA tokens for device integrations without IP or mDNS fallbacks', () => {
    const hwHa = extractHaFoundMatchTokens({
      deviceId: 'hdv_hw_1',
      deviceName: 'P1 Meter',
      haDeviceId: 'ha_hw_1',
      haIntegrationDomain: 'homewizard',
      identifiers: [['homewizard', 'HWE-P1_5c2faf112233']],
    });
    expect(hwHa).toContain('mac:5c2faf112233');
    expect(extractFoundKeyTokens('homewizard', 'hwe-p1-5c2faf112233')).toContain('mac:5c2faf112233');

    expect(extractFoundKeyTokens('shelly', 'aabbccddeeff')).toContain('mac:aabbccddeeff');
    expect(extractFoundKeyTokens('esphome', 'aa:bb:cc:11:22:33')).toContain('mac:aabbcc112233');
    expect(extractFoundKeyTokens('esphome', 'mdns:office-plug.local')).toEqual([]);
    const sonosTokens = extractFoundKeyTokens('sonos', 'RINCON_000E58A1B2C301400');
    expect(sonosTokens).toContain('integration_uid:sonos:rincon_000e58a1b2c301400');
    expect(sonosTokens).toContain('mac:000e58a1b2c3');
    expect(extractFoundKeyTokens('doorbird', '1ccae3701122')).toContain('mac:1ccae3701122');
    expect(extractFoundKeyTokens('doorbird', '192.0.2.55')).toEqual([]);
  });
});

describe('matchDeviceCapabilities', () => {
  it('normalizes equivalent units and matches controls and readings while listing unmatched gaps', () => {
    expect(normalizeCapabilityUnit('°C')).toBe('c');
    expect(normalizeCapabilityUnit('C')).toBe('c');
    expect(normalizeCapabilityUnit('watts')).toBe('w');
    expect(normalizeCapabilityUnit('percent')).toBe('%');

    const haCaps: HaCapabilityMatchInput[] = [
      {
        id: 'hcp_light_1',
        externalId: 'reg_light',
        entityId: 'light.desk',
        name: 'Desk light',
        kind: 'light',
        meta: { deviceClass: null, unit: null },
      },
      {
        id: 'hcp_temp_1',
        externalId: 'reg_temp',
        entityId: 'sensor.desk_temp',
        name: 'Temperature',
        kind: 'sensor',
        meta: { deviceClass: 'temperature', unit: '°C' },
      },
      {
        id: 'hcp_power_1',
        externalId: 'reg_power',
        entityId: 'sensor.desk_power',
        name: 'Power',
        kind: 'sensor',
        meta: { deviceClass: 'power', unit: 'W' },
      },
      {
        id: 'hcp_rssi_1',
        externalId: 'reg_rssi',
        entityId: 'sensor.desk_rssi',
        name: 'Signal strength',
        kind: 'sensor',
        meta: { deviceClass: 'signal_strength', unit: 'dBm' },
      },
    ];

    const natCaps: NativeCapabilityMatchInput[] = [
      {
        key: 'main_light',
        name: 'Desk',
        kind: 'light',
        meta: { deviceClass: null, unit: null },
      },
      {
        key: 'temp_c',
        name: 'Temp',
        kind: 'sensor',
        meta: { deviceClass: 'temperature', unit: 'C' },
      },
      {
        key: 'watts',
        name: 'Watts',
        kind: 'sensor',
        meta: { deviceClass: 'power', unit: 'W' },
      },
      {
        key: 'energy_total',
        name: 'Total energy',
        kind: 'sensor',
        meta: { deviceClass: 'energy', unit: 'kWh' },
      },
    ];

    const res = matchDeviceCapabilities('shelly-01', haCaps, natCaps);
    expect(res.matched.map((m) => [m.haCapabilityId, m.nativeCapabilityKey])).toEqual([
      ['hcp_light_1', 'main_light'],
      ['hcp_temp_1', 'temp_c'],
      ['hcp_power_1', 'watts'],
    ]);
    expect(res.unmatchedHa.map((u) => u.capabilityId)).toEqual(['hcp_rssi_1']);
    expect(res.unmatchedNative.map((u) => u.capabilityKey)).toEqual(['energy_total']);
  });

  it('never pairs a door cover with a window blind or a contact binary sensor with motion', () => {
    const res = matchDeviceCapabilities(
      'dev-1',
      [
        {
          id: 'hcp_garage',
          externalId: 'reg_garage',
          entityId: 'cover.garage',
          name: 'Garage door',
          kind: 'cover',
          meta: { deviceClass: 'garage', unit: null, doorKind: 'cover' },
        },
        {
          id: 'hcp_contact',
          externalId: 'reg_contact',
          entityId: 'binary_sensor.door',
          name: 'Door',
          kind: 'binary',
          meta: { deviceClass: 'door', unit: null, isContact: true },
        },
      ],
      [
        {
          key: 'blind',
          name: 'Blind',
          kind: 'cover',
          meta: { deviceClass: 'blind', unit: null },
        },
        {
          key: 'motion',
          name: 'Motion',
          kind: 'binary',
          meta: { deviceClass: 'motion', unit: null, isContact: false },
        },
      ],
    );
    expect(res.matched).toEqual([]);
    expect(res.unmatchedHa).toHaveLength(2);
    expect(res.unmatchedNative).toHaveLength(2);
  });
});

describe('rewriteOlderAutomation', () => {
  it('rewrites an older home_state + run_action automation to equal one authored directly after the move', () => {
    const contactInfo = capInfo({
      deviceId: DEV_DOOR,
      capabilityId: CAP_CONTACT,
      deviceName: 'Front door sensor',
      capabilityName: 'Contact',
      entityId: 'binary_sensor.front_door',
      kind: 'binary',
      readOnly: true,
      actedWith: 'none',
      meta: { deviceClass: 'door', unit: null, min: null, max: null, step: null, isContact: true },
    });
    const lightInfo = capInfo();

    const entities = new Map<string, MovingEntityRewriteTarget>([
      [
        'binary_sensor.front_door',
        {
          haEntityId: 'binary_sensor.front_door',
          matched: true,
          deviceId: DEV_DOOR,
          capabilityId: CAP_CONTACT,
          capabilityInfo: contactInfo,
        },
      ],
      [
        'light.living_lamp',
        {
          haEntityId: 'light.living_lamp',
          matched: true,
          deviceId: DEV_LAMP,
          capabilityId: CAP_LIGHT,
          capabilityInfo: lightInfo,
        },
      ],
    ]);

    const madeBeforeMove: AutomationDefinition = {
      version: 1,
      conversationId: CONV_ID,
      triggers: [
        {
          kind: 'home_state',
          connectionId: HA_CONN,
          entity: 'binary_sensor.front_door',
          entityName: 'Front door',
          to: 'on',
          from: 'off',
          forMinutes: 2,
        },
      ],
      steps: [
        {
          id: 'lamp_on',
          name: 'Turn on living room lamp',
          kind: 'run_action',
          thing: `connection:${HA_CONN}`,
          thingName: 'Home Assistant',
          action: 'turn_on',
          target: 'light.living_lamp',
          targetName: 'Living room lamp',
          otherwise: 'fail',
          retries: 0,
        },
      ],
      limits: {
        runTimeoutMinutes: 60,
        maxConcurrentRuns: 1,
        maxRunsPerDay: 50,
      },
    };

    const madeAfterMove: AutomationDefinition = {
      version: 1,
      conversationId: CONV_ID,
      triggers: [
        {
          kind: 'house',
          deviceName: 'Front door sensor',
          trigger: {
            kind: 'state',
            deviceId: DEV_DOOR,
            capabilityId: CAP_CONTACT,
            to: 'open',
            from: 'closed',
            forSeconds: 120,
          },
        },
      ],
      steps: [
        {
          id: 'lamp_on',
          name: 'Turn on living room lamp',
          kind: 'house',
          deviceName: 'Living room lamp',
          retries: 0,
          step: {
            kind: 'capability',
            deviceId: DEV_LAMP,
            capabilityId: CAP_LIGHT,
            command: { kind: 'turn_on' },
            onError: 'stop',
          },
        },
      ],
      limits: {
        runTimeoutMinutes: 60,
        maxConcurrentRuns: 1,
        maxRunsPerDay: 50,
      },
    };

    const res = rewriteOlderAutomation({
      definition: madeBeforeMove,
      haConnectionId: HA_CONN,
      entities,
    });
    // Saved the way an automation made today is saved: the same checks and defaults.
    const madeToday = validateDefinition(madeAfterMove);
    expect(madeToday.ok).toBe(true);
    expect(res).toEqual({
      relevant: true,
      canRewrite: true,
      definition: madeToday.ok ? madeToday.definition : null,
    });
  });

  it('refuses when an automation names an unmatched entity, HA scene, disallowed switch, unsupported state, or HA trigger template', () => {
    const baseLimits = { runTimeoutMinutes: 60, maxConcurrentRuns: 1, maxRunsPerDay: 50 };

    // 1. Unmatched HA capability
    const unmatched = rewriteOlderAutomation({
      definition: {
        version: 1,
        conversationId: CONV_ID,
        triggers: [{ kind: 'home_state', connectionId: HA_CONN, entity: 'sensor.legacy_diag', to: 'on' }],
        steps: [
          {
            id: 'notify',
            kind: 'post_message',
            text: 'Diagnostic changed',
            conversation: 'run',
            thread: 'run',
            attachFrom: [],
            retries: 0,
          },
        ],
        limits: baseLimits,
      },
      haConnectionId: HA_CONN,
      entities: new Map([
        [
          'sensor.legacy_diag',
          {
            haEntityId: 'sensor.legacy_diag',
            matched: false,
            deviceId: DEV_LAMP,
            capabilityId: CAP_LIGHT,
            capabilityInfo: null,
          },
        ],
      ]),
    });
    expect(unmatched).toMatchObject({ relevant: true, canRewrite: false, refusalCode: 'unmatched_entity' });

    // 2. HA scene in run_action
    const scene = rewriteOlderAutomation({
      definition: {
        version: 1,
        conversationId: CONV_ID,
        triggers: [{ kind: 'manual' }],
        steps: [
          {
            id: 'run_scene',
            kind: 'run_action',
            thing: `connection:${HA_CONN}`,
            thingName: 'Home Assistant',
            action: 'turn_on',
            target: 'scene.movie_night',
            otherwise: 'fail',
            retries: 0,
          },
        ],
        limits: baseLimits,
      },
      haConnectionId: HA_CONN,
      entities: new Map([
        [
          'scene.movie_night',
          {
            haEntityId: 'scene.movie_night',
            matched: true,
            deviceId: DEV_LAMP,
            capabilityId: CAP_LIGHT,
            capabilityInfo: capInfo({ kind: 'scene' }),
          },
        ],
      ]),
    });
    expect(scene).toMatchObject({ relevant: true, canRewrite: false, refusalCode: 'ha_scene_or_script' });

    // 3. A switch the owner keeps to themselves, disallowed by the house automation allowlist
    const unmarkedSwitch = rewriteOlderAutomation({
      definition: {
        version: 1,
        conversationId: CONV_ID,
        triggers: [{ kind: 'manual' }],
        steps: [
          {
            id: 'flip',
            kind: 'run_action',
            thing: `connection:${HA_CONN}`,
            thingName: 'Home Assistant',
            action: 'turn_on',
            target: 'switch.unknown_relay',
            otherwise: 'fail',
            retries: 0,
          },
        ],
        limits: baseLimits,
      },
      haConnectionId: HA_CONN,
      entities: new Map([
        [
          'switch.unknown_relay',
          {
            haEntityId: 'switch.unknown_relay',
            matched: true,
            deviceId: DEV_LAMP,
            capabilityId: CAP_LIGHT,
            capabilityInfo: capInfo({
              kind: 'switch',
              entityId: 'switch.unknown_relay',
              deviceClass: 'owner',
              ownerSetClass: true,
              seenWith: 'owner',
              actedWith: 'owner',
              meta: { deviceClass: null, unit: null, min: null, max: null, step: null },
            }),
          },
        ],
      ]),
    });
    expect(unmarkedSwitch).toMatchObject({
      relevant: true,
      canRewrite: false,
      refusalCode: 'action_not_allowed',
      allowlistCode: 'owner_only_capability',
    });

    // 4. Unsupported trigger state on light
    const badState = rewriteOlderAutomation({
      definition: {
        version: 1,
        conversationId: CONV_ID,
        triggers: [
          { kind: 'home_state', connectionId: HA_CONN, entity: 'light.living_lamp', to: 'flashing' },
        ],
        steps: [
          {
            id: 'notify',
            kind: 'post_message',
            text: 'Light flashed',
            conversation: 'run',
            thread: 'run',
            attachFrom: [],
            retries: 0,
          },
        ],
        limits: baseLimits,
      },
      haConnectionId: HA_CONN,
      entities: new Map([
        [
          'light.living_lamp',
          {
            haEntityId: 'light.living_lamp',
            matched: true,
            deviceId: DEV_LAMP,
            capabilityId: CAP_LIGHT,
            capabilityInfo: capInfo(),
          },
        ],
      ]),
    });
    expect(badState).toMatchObject({
      relevant: true,
      canRewrite: false,
      refusalCode: 'trigger_state_unsupported',
    });

    // 5. Template references {{trigger.entity}}
    const haTemplate = rewriteOlderAutomation({
      definition: {
        version: 1,
        conversationId: CONV_ID,
        triggers: [{ kind: 'home_state', connectionId: HA_CONN, entity: 'light.living_lamp', to: 'on' }],
        steps: [
          {
            id: 'notify',
            kind: 'post_message',
            text: 'Changed {{trigger.entity}}',
            conversation: 'run',
            thread: 'run',
            attachFrom: [],
            retries: 0,
          },
        ],
        limits: baseLimits,
      },
      haConnectionId: HA_CONN,
      entities: new Map([
        [
          'light.living_lamp',
          {
            haEntityId: 'light.living_lamp',
            matched: true,
            deviceId: DEV_LAMP,
            capabilityId: CAP_LIGHT,
            capabilityInfo: capInfo(),
          },
        ],
      ]),
    });
    expect(haTemplate).toMatchObject({
      relevant: true,
      canRewrite: false,
      refusalCode: 'ha_template_reference',
    });
  });
});

describe('pairing a device’s channels when it moves', () => {
  const relay = (
    id: string,
    name: string,
    entityId: string,
    haUniqueId?: string,
  ): HaCapabilityMatchInput => ({
    id,
    externalId: `reg_${id}`,
    entityId,
    name,
    kind: 'switch',
    meta: { deviceClass: null, unit: null, ...(haUniqueId ? { haUniqueId } : {}) },
  });
  const channel = (
    key: string,
    extra: Partial<NativeCapabilityMatchInput> = {},
  ): NativeCapabilityMatchInput => ({
    key,
    name: `Relay ${key}`,
    kind: 'switch',
    meta: { deviceClass: null, unit: null },
    ...extra,
  });

  it('never pairs Home Assistant’s channel 1 with the device’s relay 1: without proof both wait', () => {
    // Home Assistant numbers the porch relay 1 and the gate relay 2; the device calls them relay 0 and relay 1.
    const res = matchDeviceCapabilities(
      'shelly-2pm',
      [
        relay('hcp_porch', 'Porch', 'switch.shelly_relay_1'),
        relay('hcp_gate', 'Gate', 'switch.shelly_relay_2'),
      ],
      [channel('relay:0'), channel('relay:1')],
    );
    expect(res.matched).toEqual([]);
    expect(res.ambiguous.map((a) => a.capabilityId)).toEqual(['hcp_porch', 'hcp_gate']);
  });

  it('pairs them on Home Assistant’s unique id, in the device’s own numbering', () => {
    const ha = [
      relay('hcp_porch', 'Porch', 'switch.shelly_relay_1', 'a4cf12f00d01-switch:0'),
      relay('hcp_gate', 'Gate', 'switch.shelly_relay_2', 'a4cf12f00d01-switch:1'),
    ];
    const byChannel = matchDeviceCapabilities('shelly-2pm', ha, [
      channel('relay:1', { channel: 1 }),
      channel('relay:0', { channel: 0 }),
    ]);
    expect(byChannel.matched.map((m) => [m.haName, m.nativeCapabilityKey])).toEqual([
      ['Porch', 'relay:0'],
      ['Gate', 'relay:1'],
    ]);
    const byUniqueId = matchDeviceCapabilities('shelly-2pm', ha, [
      channel('b', { haUniqueIds: ['a4cf12f00d01-switch:1'] }),
      channel('a', { haUniqueIds: ['a4cf12f00d01-switch:0'] }),
    ]);
    expect(byUniqueId.matched.map((m) => [m.haName, m.nativeCapabilityKey])).toEqual([
      ['Porch', 'a'],
      ['Gate', 'b'],
    ]);
    expect(byUniqueId.ambiguous).toEqual([]);
  });

  it('never breaks a tie by id order: the same two channels wait whichever ids they have', () => {
    for (const [first, second] of [
      ['hcp_aaa', 'hcp_zzz'],
      ['hcp_zzz', 'hcp_aaa'],
    ] as const) {
      const res = matchDeviceCapabilities(
        'dev',
        [relay(first, 'Left', 'switch.left'), relay(second, 'Right', 'switch.right')],
        [channel('x'), channel('y')],
      );
      expect(res.matched).toEqual([]);
      expect(res.ambiguous).toHaveLength(2);
    }
  });

  it('still pairs the one control of a kind each side has', () => {
    const res = matchDeviceCapabilities(
      'dev',
      [relay('hcp_only', 'Pump', 'switch.pump')],
      [channel('relay:0')],
    );
    expect(res.matched.map((m) => m.nativeCapabilityKey)).toEqual(['relay:0']);
    expect(res.ambiguous).toEqual([]);
  });
});

describe('a condition on the trigger’s state after the move', () => {
  const contact = capInfo({
    deviceId: DEV_DOOR,
    capabilityId: CAP_CONTACT,
    deviceName: 'Front door sensor',
    capabilityName: 'Contact',
    entityId: 'binary_sensor.front_door',
    kind: 'binary',
    readOnly: true,
    actedWith: 'none',
    meta: { deviceClass: 'door', unit: null, min: null, max: null, step: null, isContact: true },
  });
  const rewriteWith = (condition: string) =>
    rewriteOlderAutomation({
      definition: {
        version: 1,
        conversationId: CONV_ID,
        triggers: [
          { kind: 'home_state', connectionId: HA_CONN, entity: 'binary_sensor.front_door', to: 'on' },
        ],
        steps: [
          { id: 'check', kind: 'condition', if: condition, else: 'stop', retries: 0 },
          {
            id: 'tell',
            kind: 'post_message',
            text: 'The front door opened',
            conversation: 'run',
            thread: 'run',
            attachFrom: [],
            retries: 0,
          },
        ],
        limits: { runTimeoutMinutes: 60, maxConcurrentRuns: 1, maxRunsPerDay: 50 },
      },
      haConnectionId: HA_CONN,
      entities: new Map([
        [
          'binary_sensor.front_door',
          {
            haEntityId: 'binary_sensor.front_door',
            matched: true,
            deviceId: DEV_DOOR,
            capabilityId: CAP_CONTACT,
            capabilityInfo: contact,
          },
        ],
      ]),
    });
  const conditionOf = (res: ReturnType<typeof rewriteWith>) =>
    res.relevant && res.canRewrite
      ? (res.definition.steps.find((s) => s.kind === 'condition') as { if: string } | undefined)?.if
      : null;

  it('compares with House’s words: a door contact’s on is open', () => {
    const res = rewriteWith("trigger.to == 'on' && trigger.from != 'on'");
    const text = conditionOf(res);
    expect(text).toContain("'open'");
    expect(text).not.toContain("'on'");
    expect(evaluateCondition(text as string, { trigger: { to: 'open', from: 'closed' } })).toBe(true);
    expect(evaluateCondition(text as string, { trigger: { to: 'closed', from: 'open' } })).toBe(false);
  });

  it('stops the move when a value has no exact word or the state is used another way', () => {
    expect(rewriteWith("trigger.to == 'jammed'")).toMatchObject({ refusalCode: 'ha_template_reference' });
    expect(rewriteWith("contains(trigger.to, 'on')")).toMatchObject({ refusalCode: 'ha_template_reference' });
    expect(rewriteWith("trigger.entity == 'binary_sensor.front_door'")).toMatchObject({
      refusalCode: 'ha_template_reference',
    });
  });

  it('writes a condition back that parses to the same thing', () => {
    const src = "!(trigger.to == 'it\\'s') || (length(steps.a.text) > 3 && trigger.from != null)";
    expect(parseExpr(printExpr(parseExpr(src)))).toEqual(parseExpr(src));
  });
});

describe('a socket’s readings without proof', () => {
  it('leave the move free: two energy totals of one kind stay unmatched, not unclear', () => {
    // HomeWizard's socket: Home Assistant's two kWh totals can't be told apart from the native ones without proof.
    const total = (id: string, entityId: string): HaCapabilityMatchInput => ({
      id,
      externalId: `reg_${id}`,
      entityId,
      name: id,
      kind: 'energy',
      meta: { deviceClass: 'energy', unit: 'kWh' },
    });
    const res = matchDeviceCapabilities(
      'hwe-skt',
      [
        { ...total('c_sw', 'switch.socket'), kind: 'switch', meta: { deviceClass: 'outlet', unit: null } },
        total('c_imp', 'sensor.socket_energy_import'),
        total('c_exp', 'sensor.socket_energy_export'),
      ],
      [
        { key: 'switch', name: 'Switch', kind: 'switch', meta: { deviceClass: 'outlet', unit: null } },
        {
          key: 'energy_import',
          name: 'Import',
          kind: 'energy',
          meta: { deviceClass: 'energy', unit: 'kWh' },
        },
        {
          key: 'energy_export',
          name: 'Export',
          kind: 'energy',
          meta: { deviceClass: 'energy', unit: 'kWh' },
        },
      ],
    );
    expect(res.matched.map((m) => m.haEntityId)).toEqual(['switch.socket']);
    expect(res.ambiguous).toEqual([]);
    expect(res.unmatchedHa.map((u) => u.entityId)).toEqual([
      'sensor.socket_energy_import',
      'sensor.socket_energy_export',
    ]);
  });
});

describe('a washer’s power trigger', () => {
  it('can’t move onto an energy capability, whose state is its direction, not its watts', () => {
    const power = capInfo({
      deviceId: 'hdv_washer01',
      capabilityId: 'hcp_power01',
      deviceName: 'Washer',
      capabilityName: 'Power',
      entityId: null,
      kind: 'energy',
      readOnly: true,
      actedWith: 'none',
      meta: { deviceClass: 'power', unit: 'W', min: null, max: null, step: null },
    });
    const res = rewriteOlderAutomation({
      definition: {
        version: 1,
        conversationId: CONV_ID,
        triggers: [{ kind: 'home_state', connectionId: HA_CONN, entity: 'sensor.washer_power', to: '0' }],
        steps: [
          {
            id: 'tell',
            kind: 'post_message',
            text: 'The washer is done.',
            conversation: 'run',
            thread: 'run',
            attachFrom: [],
            retries: 0,
          },
        ],
        limits: { runTimeoutMinutes: 60, maxConcurrentRuns: 1, maxRunsPerDay: 50 },
      },
      haConnectionId: HA_CONN,
      entities: new Map([
        [
          'sensor.washer_power',
          {
            haEntityId: 'sensor.washer_power',
            matched: true,
            deviceId: 'hdv_washer01',
            capabilityId: 'hcp_power01',
            capabilityInfo: power,
          },
        ],
      ]),
    });
    expect(res).toMatchObject({ canRewrite: false, refusalCode: 'trigger_state_unsupported' });
  });
});

describe('free text about the trigger’s state after the move', () => {
  const contact = capInfo({
    deviceId: DEV_DOOR,
    capabilityId: CAP_CONTACT,
    deviceName: 'Front door sensor',
    capabilityName: 'Contact',
    entityId: 'binary_sensor.front_door',
    kind: 'binary',
    readOnly: true,
    actedWith: 'none',
    meta: { deviceClass: 'door', unit: null, min: null, max: null, step: null, isContact: true },
  });
  const message = (text: string) => ({
    id: 'tell',
    kind: 'post_message' as const,
    text,
    conversation: 'run' as const,
    thread: 'run' as const,
    attachFrom: [],
    retries: 0,
  });
  const rewriteWith = (text: string, extraTrigger = false) =>
    rewriteOlderAutomation({
      definition: {
        version: 1,
        conversationId: CONV_ID,
        triggers: [
          { kind: 'home_state', connectionId: HA_CONN, entity: 'binary_sensor.front_door', to: 'on' },
          ...(extraTrigger
            ? [
                {
                  kind: 'home_state' as const,
                  connectionId: HA_CONN,
                  entity: 'binary_sensor.back_door',
                  to: 'on',
                },
              ]
            : []),
        ],
        steps: [
          message(text),
          {
            id: 'call',
            kind: 'http_callback',
            url: 'https://hooks.example.com/door',
            body: '{"state":"{{ trigger.to }}"}',
            retries: 0,
          },
        ],
        limits: { runTimeoutMinutes: 60, maxConcurrentRuns: 1, maxRunsPerDay: 50 },
      } as AutomationDefinition,
      haConnectionId: HA_CONN,
      entities: new Map([
        [
          'binary_sensor.front_door',
          {
            haEntityId: 'binary_sensor.front_door',
            matched: true,
            deviceId: DEV_DOOR,
            capabilityId: CAP_CONTACT,
            capabilityInfo: contact,
          },
        ],
      ]),
    });

  it('keeps Home Assistant’s word: the message and the request body read the state as it was', () => {
    const res = rewriteWith('The front door went {{trigger.to}} (was {{trigger.from}}).');
    if (!res.relevant || !res.canRewrite) throw new Error('not rewritten');
    expect(res.definition.steps[0]).toMatchObject({
      text: 'The front door went {{trigger.haTo}} (was {{trigger.haFrom}}).',
    });
    expect(res.definition.steps[1]).toMatchObject({ body: '{"state":"{{trigger.haTo}}"}' });
    expect(haWordForHouseState(contact, 'open')).toBe('on');
    expect(haWordForHouseState(contact, 'closed')).toBe('off');
  });

  it('stops the move when a Home Assistant trigger stays beside it: one field can’t give both words', () => {
    expect(rewriteWith('The door went {{trigger.to}}.', true)).toMatchObject({
      canRewrite: false,
      refusalCode: 'ha_template_reference',
    });
  });

  it('leaves text alone where the words don’t change', () => {
    expect(haWordForHouseState({ kind: 'light', meta: { deviceClass: null } }, 'on')).toBe('on');
    expect(haWordForHouseState({ kind: 'valve', meta: { deviceClass: null, haDomain: 'valve' } }, 'on')).toBe(
      'open',
    );
    expect(
      haWordForHouseState({ kind: 'valve', meta: { deviceClass: null, haDomain: 'switch' } }, 'on'),
    ).toBe('on');
  });
});

describe('UniFi Protect device and capability matching', () => {
  it('treats UniFi Protect as a shared per-device move target mapped from unifiprotect', () => {
    expect(mapHaDomainToMoveIntegration('unifiprotect')).toBe('unifi_protect');
    expect(integrationMoveScope({ integration: 'unifi_protect' })).toEqual({
      sharing: 'shared',
      scope: 'device',
    });
  });

  it('matches HA unifiprotect devices strictly by MAC, Protect 24-hex id, or <nvrId>_<id>', () => {
    const haDevices: HaDeviceMatchCandidate[] = [
      {
        deviceId: 'hdv_prot_cam_1',
        deviceName: 'Front Doorbell',
        haDeviceId: 'ha_dev_cam_1',
        haIntegrationDomain: 'unifiprotect',
        identifiers: [['unifiprotect', '74ACB9112233']],
        connections: [['mac', '74:ac:b9:11:22:33']],
      },
      {
        deviceId: 'hdv_prot_sens_1',
        deviceName: 'Side Door Sensor',
        haDeviceId: 'ha_dev_sens_1',
        haIntegrationDomain: 'unifiprotect',
        identifiers: [['unifiprotect', 'nvr01abc_65b1234500a1b2c3d4e5f601']],
      },
      {
        deviceId: 'hdv_prot_unmatched',
        deviceName: 'Front Doorbell',
        haDeviceId: 'ha_dev_unmatched',
        haIntegrationDomain: 'unifiprotect',
        identifiers: [['unifiprotect', 'ffffffff1122']],
      },
    ];
    const protectDevices: NativeDeviceMatchCandidate[] = [
      {
        nativeSourceId: 'hsr_protect_1',
        nativeIntegration: 'unifi_protect',
        deviceKey: 'protect:camera:cam_doorbell_1',
        deviceName: 'G4 Doorbell Pro',
        identifiers: {
          macs: ['74:ac:b9:11:22:33'],
          uniqueIds: ['cam_doorbell_1'],
        },
      },
      {
        nativeSourceId: 'hsr_protect_1',
        nativeIntegration: 'unifi_protect',
        deviceKey: 'protect:sensor:65b1234500a1b2c3d4e5f601',
        deviceName: 'Side Door',
        identifiers: {
          uniqueIds: ['65b1234500a1b2c3d4e5f601', 'nvr01abc_65b1234500a1b2c3d4e5f601'],
        },
      },
    ];

    const res = matchHaAndNativeDevices(haDevices, protectDevices);
    expect(res[0]).toMatchObject({
      haDeviceId: 'hdv_prot_cam_1',
      status: 'matched',
      match: { deviceKey: 'protect:camera:cam_doorbell_1', nativeIntegration: 'unifi_protect' },
    });
    expect(res[1]).toMatchObject({
      haDeviceId: 'hdv_prot_sens_1',
      status: 'matched',
      match: { deviceKey: 'protect:sensor:65b1234500a1b2c3d4e5f601', nativeIntegration: 'unifi_protect' },
    });
    expect(res[2]).toMatchObject({
      haDeviceId: 'hdv_prot_unmatched',
      status: 'unmatched',
      match: null,
    });
  });

  it('preserves exact Protect capability externalIds and never mispairs read-only event buttons with writable buttons', () => {
    const haCaps: HaCapabilityMatchInput[] = [
      {
        id: 'hcp_ha_cam',
        externalId: 'reg_cam_1',
        entityId: 'camera.front_door',
        name: 'Front door',
        kind: 'camera',
        readOnly: true,
        meta: { deviceClass: null, unit: null },
      },
      {
        id: 'hcp_ha_motion',
        externalId: 'reg_mot_1',
        entityId: 'binary_sensor.front_door_motion',
        name: 'Motion',
        kind: 'binary',
        readOnly: true,
        meta: { deviceClass: 'motion', unit: null },
      },
      {
        id: 'hcp_ha_chime',
        externalId: 'reg_btn_chime',
        entityId: 'button.front_door_chime',
        name: 'Chime',
        kind: 'button',
        readOnly: false,
        meta: { deviceClass: null, unit: null },
      },
      {
        id: 'hcp_ha_reboot',
        externalId: 'reg_btn_reboot',
        entityId: 'button.front_door_reboot',
        name: 'Reboot',
        kind: 'button',
        readOnly: false,
        meta: { deviceClass: 'restart', unit: null },
      },
    ];
    const protectCaps: NativeCapabilityMatchInput[] = [
      {
        key: 'protect:camera:cam_1',
        externalId: 'protect:camera:cam_1',
        name: 'Front door',
        kind: 'camera',
        readOnly: true,
        meta: { deviceClass: null, unit: null },
      },
      {
        key: 'protect:camera:cam_1:motion',
        externalId: 'protect:camera:cam_1:motion',
        name: 'Motion',
        kind: 'binary',
        readOnly: true,
        meta: { deviceClass: 'motion', unit: null },
      },
      {
        key: 'protect:camera:cam_1:ring',
        externalId: 'protect:camera:cam_1:ring',
        name: 'Doorbell',
        kind: 'button',
        readOnly: true,
        meta: { deviceClass: 'doorbell', unit: null },
      },
      {
        key: 'protect:camera:cam_1:detection',
        externalId: 'protect:camera:cam_1:detection',
        name: 'Smart detection',
        kind: 'button',
        readOnly: true,
        meta: { deviceClass: 'detection', unit: null },
      },
    ];

    const res = matchDeviceCapabilities('protect:camera:cam_1', haCaps, protectCaps);
    expect(res.ambiguous).toEqual([]);
    expect(res.matched.map((m) => [m.haCapabilityId, m.nativeExternalId])).toEqual([
      ['hcp_ha_cam', 'protect:camera:cam_1'],
      ['hcp_ha_motion', 'protect:camera:cam_1:motion'],
    ]);
    expect(res.unmatchedHa.map((u) => u.capabilityId)).toEqual(['hcp_ha_chime', 'hcp_ha_reboot']);
    expect(res.unmatchedNative.map((u) => u.capabilityKey)).toEqual([
      'protect:camera:cam_1:ring',
      'protect:camera:cam_1:detection',
    ]);
  });

  it('never pairs a writable HA floodlight control with a read-only Protect floodlight target', () => {
    const haCaps: HaCapabilityMatchInput[] = [
      {
        id: 'hcp_ha_flood',
        externalId: 'reg_light_flood',
        entityId: 'light.driveway_floodlight',
        name: 'Driveway floodlight',
        kind: 'light',
        readOnly: false,
        meta: { deviceClass: null, unit: null },
      },
      {
        id: 'hcp_ha_flood_motion',
        externalId: 'reg_bin_flood_motion',
        entityId: 'binary_sensor.driveway_floodlight_motion',
        name: 'Driveway motion',
        kind: 'binary',
        readOnly: true,
        meta: { deviceClass: 'motion', unit: null },
      },
    ];
    const protectCaps: NativeCapabilityMatchInput[] = [
      {
        key: 'protect:light:light_1',
        externalId: 'protect:light:light_1',
        name: 'Driveway floodlight',
        kind: 'light',
        readOnly: true,
        meta: { deviceClass: null, unit: null },
      },
      {
        key: 'protect:light:light_1:motion',
        externalId: 'protect:light:light_1:motion',
        name: 'Driveway floodlight motion',
        kind: 'binary',
        readOnly: true,
        meta: { deviceClass: 'motion', unit: null },
      },
    ];

    const res = matchDeviceCapabilities('protect:light:light_1', haCaps, protectCaps);
    expect(res.ambiguous).toEqual([]);
    expect(res.matched.map((m) => [m.haCapabilityId, m.nativeExternalId])).toEqual([
      ['hcp_ha_flood_motion', 'protect:light:light_1:motion'],
    ]);
    expect(res.unmatchedHa.map((u) => u.capabilityId)).toEqual(['hcp_ha_flood']);
    expect(res.unmatchedNative.map((u) => u.capabilityKey)).toEqual(['protect:light:light_1']);
  });
});

describe('Nibe coil-address matching and single-pump proof', () => {
  it('extracts numeric coil addresses from Home Assistant nibe_heatpump unique ids', () => {
    expect(extractHaCoilAddress('01abcde234567890-40004')).toBe(40004);
    expect(extractHaCoilAddress('entry-id-47370')).toBe(47370);
    expect(extractHaCoilAddress('40004')).toBe(40004);
    expect(extractHaCoilAddress('entry-id-s1')).toBeNull();
    expect(extractHaCoilAddress('entry-id-main')).toBeNull();
    expect(extractHaCoilAddress('entry-id-99999')).toBeNull();
    expect(extractHaCoilAddress(null)).toBeNull();
  });

  it('pairs one HA Nibe pump with one native Nibe pump when coil addresses overlap and refuses ambiguous sets', () => {
    const haPump = {
      deviceId: 'hdv_nibe_ha',
      capabilities: [
        { meta: { haUniqueId: 'cfg123-40004' } },
        { meta: { haUniqueId: 'cfg123-43005' } },
        { meta: { haUniqueId: 'cfg123-47011' } },
      ],
    };
    const nativePump = {
      nativeSourceId: 'hsr_nibe_1',
      deviceKey: 'nibegw_10_100_0_20',
      deviceName: 'Nibe F1255',
      capabilities: [{ registerAddress: 40004 }, { registerAddress: 47011 }],
    };

    const ok = matchSingleNibePump([haPump], [nativePump]);
    expect(ok.status).toBe('matched');
    expect(ok.haDeviceId).toBe('hdv_nibe_ha');
    expect(ok.matchedCoils).toEqual([40004, 47011]);
    expect(ok.proofs).toContainEqual({ kind: 'owner_confirm', value: 'nibe:nibegw_10_100_0_20' });
    expect(ok.proofs).toContainEqual({ kind: 'coil_address', value: '40004' });

    // No shared coil addresses: never guesses by device count alone.
    expect(
      matchSingleNibePump([haPump], [{ ...nativePump, capabilities: [{ registerAddress: 40012 }] }]).status,
    ).toBe('none');

    // More than one pump on either side: ambiguous.
    expect(matchSingleNibePump([haPump, { ...haPump, deviceId: 'hdv_nibe_2' }], [nativePump]).status).toBe(
      'ambiguous',
    );
    expect(matchSingleNibePump([haPump], [nativePump, { ...nativePump, deviceKey: 'nibegw_2' }]).status).toBe(
      'ambiguous',
    );
  });

  it('pairs Nibe readings and multiple button settings by coil address with zero ambiguity', () => {
    const haCaps: HaCapabilityMatchInput[] = [
      {
        id: 'hcp_bt1',
        externalId: 'reg_bt1',
        entityId: 'sensor.nibe_bt1',
        name: 'Outdoor temp',
        kind: 'sensor',
        meta: { deviceClass: 'temperature', unit: '°C', haUniqueId: 'cfg123-40004' },
      },
      {
        id: 'hcp_dm',
        externalId: 'reg_dm',
        entityId: 'sensor.nibe_dm',
        name: 'Degree minutes',
        kind: 'sensor',
        meta: { deviceClass: null, unit: 'DM', haUniqueId: 'cfg123-43005' },
      },
      {
        id: 'hcp_offset',
        externalId: 'reg_offset',
        entityId: 'number.nibe_offset',
        name: 'Heating offset',
        kind: 'button',
        meta: { deviceClass: null, unit: null, haUniqueId: 'cfg123-47011' },
      },
      {
        id: 'hcp_lux',
        externalId: 'reg_lux',
        entityId: 'select.nibe_lux',
        name: 'Temporary lux',
        kind: 'button',
        meta: { deviceClass: null, unit: null, haUniqueId: 'cfg123-48043' },
      },
      {
        id: 'hcp_extra',
        externalId: 'reg_extra',
        entityId: 'number.nibe_extra',
        name: 'Extra setting not in native',
        kind: 'button',
        meta: { deviceClass: null, unit: null, haUniqueId: 'cfg123-47999' },
      },
    ];
    const nativeCaps: NativeCapabilityMatchInput[] = [
      {
        key: 'reg_40004',
        name: 'BT1 Outdoor',
        kind: 'sensor',
        meta: { deviceClass: 'temperature', unit: '°C' },
        registerAddress: 40004,
      },
      {
        key: 'reg_43005',
        name: 'Gradenminuten',
        kind: 'sensor',
        meta: { deviceClass: null, unit: 'GM' },
        registerAddress: 43005,
      },
      {
        key: 'reg_48043',
        name: 'Tijdelijke luxe',
        kind: 'button',
        meta: { deviceClass: null, unit: null },
        registerAddress: 48043,
      },
      {
        key: 'reg_47011',
        name: 'Stooklijn verschuiving',
        kind: 'button',
        meta: { deviceClass: null, unit: null },
        registerAddress: 47011,
      },
      {
        key: 'reg_47041',
        name: 'Hot water mode',
        kind: 'button',
        meta: { deviceClass: null, unit: null },
        registerAddress: 47041,
      },
    ];

    const res = matchDeviceCapabilities('nibegw_10_100_0_20', haCaps, nativeCaps);
    expect(res.matched.map((m) => [m.haCapabilityId, m.nativeCapabilityKey])).toEqual([
      ['hcp_bt1', 'reg_40004'],
      ['hcp_dm', 'reg_43005'],
      ['hcp_offset', 'reg_47011'],
      ['hcp_lux', 'reg_48043'],
    ]);
    expect(res.ambiguous).toEqual([]);
    expect(res.unmatchedHa.map((u) => u.capabilityId)).toEqual(['hcp_extra']);
    expect(res.unmatchedNative.map((u) => u.capabilityKey)).toEqual(['reg_47041']);
  });
});
