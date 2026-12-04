import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HouseNativeFound, HouseSetupStep, HouseTextKey } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { actionRequest, fakeContext, recordEvents } from '../testing.js';
import { FakeEsphomeNode } from './fake-node.js';
import { createEsphomeIntegration, esphome } from './index.js';
import {
  AlarmControlPanelFeature,
  AlarmControlPanelState,
  ClimateAction,
  ClimateFeature,
  ClimateMode,
  ColorMode,
  CoverOperation,
  type DeviceInfoResponseMsg,
  DisconnectReason,
  EntityCategory,
  type EsphomeEntity,
  LockState,
  MediaPlayerFeature,
  MediaPlayerState,
  MSG,
  TemperatureUnit,
  TextMode,
  ValveOperation,
} from './messages.js';
import { ZERO_NOISE_PSK } from './noise.js';
import { ProtoReader } from './protobuf.js';
import type { EsphomeConfig } from './setup.js';
import { type EsphomeDialer, EsphomeError } from './transport.js';

const KEY_VALID = Buffer.alloc(32, 0x2a).toString('base64');
const KEY_WRONG = Buffer.alloc(32, 0x99).toString('base64');

const flush = async () => {
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
};

function makeInfo(overrides: Partial<DeviceInfoResponseMsg> = {}): DeviceInfoResponseMsg {
  return {
    usesPassword: false,
    name: 'porch-controller',
    macAddress: '02:00:00:aa:bb:cc',
    esphomeVersion: '2026.2.0',
    compilationTime: 'Feb 01 2026, 09:00:00',
    model: 'esp32-s3-devkitc-1',
    hasDeepSleep: false,
    projectName: '',
    projectVersion: '',
    manufacturer: 'Espressif',
    friendlyName: 'Porch controller',
    suggestedArea: 'Porch',
    devices: [],
    areas: [],
    area: { areaId: 3, name: 'Porch' },
    apiEncryptionProvisionable: false,
    ...overrides,
  };
}

function fullEntities(): EsphomeEntity[] {
  return [
    {
      type: 'light',
      objectId: 'porch_light',
      key: 101,
      name: 'Porch light',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      supportedColorModes: [ColorMode.RgbColorTemperature],
      legacySupportsBrightness: false,
      legacySupportsRgb: false,
      legacySupportsWhiteValue: false,
      legacySupportsColorTemperature: false,
      minMireds: 153,
      maxMireds: 500,
      effects: [],
    },
    {
      type: 'switch',
      objectId: 'heater_outlet',
      key: 102,
      name: 'Heater outlet',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      assumedState: false,
      deviceClass: 'outlet',
    },
    {
      type: 'fan',
      objectId: 'porch_fan',
      key: 103,
      name: 'Porch fan',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      supportsOscillation: false,
      supportsSpeed: true,
      supportsDirection: false,
      supportedSpeedCount: 4,
      supportedPresetModes: ['Low', 'High'],
    },
    {
      type: 'cover',
      objectId: 'awning',
      key: 104,
      name: 'Awning',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      assumedState: false,
      supportsPosition: true,
      supportsTilt: true,
      supportsStop: true,
      deviceClass: 'awning',
    },
    {
      type: 'climate',
      objectId: 'porch_heat',
      key: 105,
      name: 'Porch heater',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      supportsCurrentTemperature: true,
      supportsTwoPointTargetTemperature: false,
      supportsAction: true,
      supportedModes: [ClimateMode.Off, ClimateMode.Heat, ClimateMode.Auto],
      visualMinTemperature: 10,
      visualMaxTemperature: 28,
      visualTargetTemperatureStep: 0.5,
      featureFlags: ClimateFeature.SupportsCurrentTemperature | ClimateFeature.SupportsAction,
      temperatureUnit: TemperatureUnit.Celsius,
    },
    {
      type: 'lock',
      objectId: 'side_lock',
      key: 106,
      name: 'Side door lock',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      assumedState: false,
      supportsOpen: false,
      requiresCode: false,
      codeFormat: '',
    },
    {
      type: 'valve',
      objectId: 'drip_valve',
      key: 107,
      name: 'Drip watering',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      deviceClass: 'water',
      assumedState: false,
      supportsPosition: true,
      supportsStop: true,
    },
    {
      type: 'sensor',
      objectId: 'outside_temp',
      key: 108,
      name: 'Temperature',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      unitOfMeasurement: '°C',
      accuracyDecimals: 1,
      deviceClass: 'temperature',
      stateClass: 1,
    },
    {
      type: 'binary_sensor',
      objectId: 'motion',
      key: 109,
      name: 'Motion',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      deviceClass: 'motion',
      isStatusBinarySensor: false,
    },
    {
      type: 'button',
      objectId: 'chime_test',
      key: 110,
      name: 'Test chime',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      deviceClass: '',
    },
    {
      type: 'number',
      objectId: 'motion_hold',
      key: 111,
      name: 'Motion hold',
      disabledByDefault: false,
      entityCategory: EntityCategory.Config,
      deviceId: 0,
      minValue: 10,
      maxValue: 600,
      step: 10,
      unitOfMeasurement: 's',
      deviceClass: 'duration',
    },
    {
      type: 'select',
      objectId: 'chime_tone',
      key: 112,
      name: 'Chime tone',
      disabledByDefault: false,
      entityCategory: EntityCategory.Config,
      deviceId: 0,
      options: ['Ding', 'Bell'],
    },
    {
      type: 'text_sensor',
      objectId: 'firmware_ver',
      key: 113,
      name: 'Firmware',
      disabledByDefault: false,
      entityCategory: EntityCategory.Diagnostic,
      deviceId: 0,
      deviceClass: '',
    },
    {
      type: 'alarm_control_panel',
      objectId: 'porch_alarm',
      key: 114,
      name: 'Porch alarm',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      supportedFeatures: AlarmControlPanelFeature.ArmHome | AlarmControlPanelFeature.ArmAway,
      requiresCode: false,
      requiresCodeToArm: false,
    },
    {
      type: 'media_player',
      objectId: 'porch_speaker',
      key: 115,
      name: 'Porch speaker',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      supportsPause: true,
      featureFlags:
        MediaPlayerFeature.Play |
        MediaPlayerFeature.Pause |
        MediaPlayerFeature.Stop |
        MediaPlayerFeature.VolumeSet |
        MediaPlayerFeature.VolumeMute,
    },
    {
      type: 'event',
      objectId: 'doorbell_btn',
      key: 116,
      name: 'Doorbell',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      deviceClass: 'doorbell',
      eventTypes: ['press', 'double_press'],
    },
    {
      type: 'camera',
      objectId: 'porch_cam',
      key: 117,
      name: 'Porch camera',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
    },
    {
      type: 'siren',
      objectId: 'porch_siren',
      key: 118,
      name: 'Porch siren',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      tones: ['Chime', 'Alarm'],
      supportsDuration: false,
      supportsVolume: false,
    },
    {
      type: 'text',
      objectId: 'porch_note',
      key: 119,
      name: 'Porch note',
      disabledByDefault: false,
      entityCategory: EntityCategory.Config,
      deviceId: 0,
      minLength: 0,
      maxLength: 50,
      pattern: '',
      mode: TextMode.Text,
    },
  ];
}

describe('esphome integration metadata', () => {
  it('declares shared sharing, mDNS _esphomelib._tcp, port 6053, and documented textKeys', () => {
    expect(esphome.id).toBe('esphome');
    expect(esphome.sharing).toBe('shared');
    expect(esphome.network).toEqual({ mdns: ['_esphomelib._tcp'], homePorts: [6053] });
    expect(esphome.textKeys.length).toBeGreaterThan(0);

    const textDoc = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'TEXT.md'), 'utf8');
    for (const key of esphome.textKeys) {
      expect(() => HouseTextKey.parse(key)).not.toThrow();
      expect(textDoc).toContain(`\`${key}\``);
    }
  });
});

describe('esphome discovery', () => {
  it('discovers _esphomelib._tcp devices, deduplicates by MAC, and prefers IPv4', async () => {
    const ctx = fakeContext([], undefined, {
      mdns: {
        '_esphomelib._tcp': [
          {
            name: 'porch-controller._esphomelib._tcp.local.',
            host: 'porch-controller.local.',
            addresses: ['fe80::1', '192.0.2.50'],
            port: 6053,
            txt: {
              mac: '02:00:00:AA:BB:CC',
              friendly_name: 'Porch controller',
              board: 'esp32-s3-devkitc-1',
              platform: 'ESP32',
              api_encryption: 'Noise_NNpsk0_25519_ChaChaPoly_SHA256',
            },
          },
          {
            name: 'porch-controller._esphomelib._tcp.local.',
            host: 'porch-controller.local.',
            addresses: ['192.0.2.50'],
            port: 6053,
            txt: { mac: '020000aabbcc', friendly_name: 'Porch controller' },
          },
          {
            name: 'attic-sensor',
            host: 'attic-sensor.local',
            addresses: ['198.51.100.12'],
            port: 6053,
            txt: { mac: '020000ddeeff', platform: 'ESP8266' },
          },
        ],
      },
    });

    const found = await esphome.discover?.(ctx);
    expect(found).toHaveLength(2);
    for (const item of found ?? []) {
      expect(() => HouseNativeFound.parse(item)).not.toThrow();
    }
    expect(found?.[0]).toMatchObject({
      integration: 'esphome',
      key: '020000aabbcc',
      name: 'Porch controller',
      model: 'esp32-s3-devkitc-1',
      host: '192.0.2.50',
      port: 6053,
    });
    expect(found?.[1]).toMatchObject({
      integration: 'esphome',
      key: '020000ddeeff',
      name: 'attic-sensor',
      model: 'ESP8266',
      host: '198.51.100.12',
      port: 6053,
    });
  });
});

describe('esphome setup', () => {
  it('sets up an encrypted node from discovery, rejecting bad and wrong keys with wrong_code', async () => {
    const node = new FakeEsphomeNode({
      encryptionKey: KEY_VALID,
      deviceInfo: makeInfo(),
      entities: [],
    });
    const integration = createEsphomeIntegration(node.dialer);
    const ctx = fakeContext([], undefined, {
      mdns: {
        '_esphomelib._tcp': [
          {
            name: 'porch-controller',
            host: 'porch-controller.local',
            addresses: ['192.0.2.50'],
            port: 6053,
            txt: {
              mac: '020000aabbcc',
              friendly_name: 'Porch controller',
              api_encryption: 'Noise_NNpsk0_25519_ChaChaPoly_SHA256',
            },
          },
        ],
      },
    });

    const [found] = (await integration.discover?.(ctx)) ?? [];
    expect(found).toBeDefined();

    const step1 = await integration.beginSetup(ctx, { found: found ?? null, host: null });
    expect(step1.kind).toBe('step');
    if (step1.kind !== 'step') return;
    expect(() => HouseSetupStep.parse(step1.step)).not.toThrow();
    expect(step1.step.kind).toBe('form');
    if (step1.step.kind === 'form') {
      expect(step1.step.stepKey).toBe('esphome.encryption_key');
      expect(step1.step.fields[0]?.kind).toBe('secret');
      expect(integration.textKeys).toContain(step1.step.stepKey);
      expect(integration.textKeys).toContain(step1.step.fields[0]?.labelKey);
    }

    // Malformed key fails immediately with wrong_code.
    const badFormat = await integration.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: { encryptionKey: 'not-a-valid-key' },
    });
    expect(badFormat.kind).toBe('error');
    if (badFormat.kind === 'error') expect(badFormat.errorCode).toBe('wrong_code');

    // Wrong 32-byte key fails Noise handshake with wrong_code and the device's own rejection detail.
    const wrongKey = await integration.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: { encryptionKey: KEY_WRONG },
    });
    expect(wrongKey.kind).toBe('error');
    if (wrongKey.kind !== 'error') return;
    expect(wrongKey.errorCode).toBe('wrong_code');
    expect(wrongKey.detail).toContain('Handshake MAC failure');

    // Valid key completes setup.
    const done = await integration.continueSetup(ctx, wrongKey.state, {
      kind: 'form',
      values: { encryptionKey: KEY_VALID },
    });
    expect(done.kind).toBe('done');
    if (done.kind !== 'done') return;
    expect(done.title).toBe('Porch controller');
    expect(done.uniqueKey).toBe('020000aabbcc');
    expect(integration.configSchema.parse(done.config)).toMatchObject({
      host: '192.0.2.50',
      port: 6053,
      encryptionKey: KEY_VALID,
      password: null,
      mac: '020000aabbcc',
    });
  });

  it('sets up an encrypted node from a typed address even when plaintext probes close silently, and restricts port to 6053', async () => {
    const node = new FakeEsphomeNode({
      encryptionKey: KEY_VALID,
      silentRejectPlaintext: true,
      deviceInfo: makeInfo(),
      entities: [],
    });
    const integration = createEsphomeIntegration(node.dialer);
    const ctx = fakeContext();

    // Non-6053 ports are rejected (firewall only opens port 6053).
    const wrongPort = await integration.beginSetup(ctx, { found: null, host: '203.0.113.10:6054' });
    expect(wrongPort.kind).toBe('error');
    if (wrongPort.kind === 'error') expect(wrongPort.errorCode).toBe('not_found');

    const step1 = await integration.beginSetup(ctx, { found: null, host: '203.0.113.10:6053' });
    expect(step1.kind).toBe('step');
    if (step1.kind !== 'step') return;
    expect(step1.step.stepKey).toBe('esphome.encryption_key');

    const done = await integration.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: { encryptionKey: KEY_VALID },
    });
    expect(done.kind).toBe('done');
    if (done.kind === 'done') {
      expect((done.config as EsphomeConfig).port).toBe(6053);
    }
  });

  it('never finishes setup on the all-zeros key or api_encryption_provisionable, returning esphome.needs_own_key instead', async () => {
    const zeroKeyNode = new FakeEsphomeNode({
      encryptionKey: ZERO_NOISE_PSK,
      deviceInfo: makeInfo({
        friendlyName: 'Unprovisioned Node',
        macAddress: '02:00:00:cc:dd:ee',
        apiEncryptionProvisionable: true,
      }),
      entities: [],
    });
    const integration = createEsphomeIntegration(zeroKeyNode.dialer);
    const ctx = fakeContext([], undefined, {
      mdns: {
        '_esphomelib._tcp': [
          {
            name: 'unprovisioned-node',
            host: 'unprovisioned-node.local',
            addresses: ['192.0.2.66'],
            port: 6053,
            txt: {
              mac: '020000ccddee',
              friendly_name: 'Unprovisioned Node',
              api_encryption_supported: 'Noise_NNpsk0_25519_ChaChaPoly_SHA256',
              api_provisioning: 'zero-psk',
            },
          },
        ],
      },
    });

    // Discovered via api_provisioning=zero-psk -> asks the person to set a real key first.
    const [found] = (await integration.discover?.(ctx)) ?? [];
    const fromMdns = await integration.beginSetup(ctx, { found: found ?? null, host: null });
    expect(fromMdns.kind).toBe('step');
    if (fromMdns.kind !== 'step') return;
    expect(fromMdns.step).toMatchObject({
      kind: 'form',
      stepKey: 'esphome.encryption_key',
      fields: [{ key: 'encryptionKey', kind: 'secret', hintKey: 'esphome.needs_own_key' }],
    });

    // Manual IP for a Noise-only unkeyed node (only zero-key works) -> also returns key step with needs_own_key.
    const fromManual = await integration.beginSetup(ctx, { found: null, host: '203.0.113.66' });
    expect(fromManual.kind).toBe('step');
    if (fromManual.kind !== 'step') return;
    expect(fromManual.step).toMatchObject({
      kind: 'form',
      stepKey: 'esphome.encryption_key',
      fields: [{ key: 'encryptionKey', hintKey: 'esphome.needs_own_key' }],
    });

    // Entering the all-zeros key manually is refused (and configSchema rejects it too).
    const manualZero = await integration.continueSetup(ctx, fromManual.state, {
      kind: 'form',
      values: { encryptionKey: ZERO_NOISE_PSK },
    });
    expect(manualZero.kind).toBe('error');
    if (manualZero.kind === 'error') {
      expect(manualZero.errorCode).toBe('wrong_code');
      expect(manualZero.step).toMatchObject({
        kind: 'form',
        fields: [{ key: 'encryptionKey', hintKey: 'esphome.needs_own_key' }],
      });
    }
    expect(
      integration.configSchema.safeParse({
        host: '203.0.113.66',
        port: 6053,
        encryptionKey: ZERO_NOISE_PSK,
        password: null,
        mac: '020000ccddee',
        nodeName: 'unprovisioned',
        friendlyName: null,
      }).success,
    ).toBe(false);

    // Plaintext node reporting DeviceInfo field 26 api_encryption_provisionable=true also prompts with needs_own_key.
    const plainProvisionable = new FakeEsphomeNode({
      encryptionKey: null,
      deviceInfo: makeInfo({ apiEncryptionProvisionable: true }),
      entities: [],
    });
    const fromPlainProv = await createEsphomeIntegration(plainProvisionable.dialer).beginSetup(ctx, {
      found: null,
      host: '203.0.113.67',
    });
    expect(fromPlainProv.kind).toBe('step');
    if (fromPlainProv.kind === 'step') {
      expect(fromPlainProv.step).toMatchObject({
        kind: 'form',
        stepKey: 'esphome.encryption_key',
        fields: [{ key: 'encryptionKey', hintKey: 'esphome.needs_own_key' }],
      });
    }

    // Once the person sets a real key on the device and enters it here, setup finishes cleanly.
    zeroKeyNode.opts.encryptionKey = KEY_VALID;
    zeroKeyNode.opts.deviceInfo.apiEncryptionProvisionable = false;
    const finished = await integration.continueSetup(ctx, fromMdns.state, {
      kind: 'form',
      values: { encryptionKey: KEY_VALID },
    });
    expect(finished.kind).toBe('done');
    if (finished.kind === 'done') {
      expect((finished.config as EsphomeConfig).encryptionKey).toBe(KEY_VALID);
    }
    // Never sends NoiseEncryptionSetKeyRequest (message id 124).
    expect(zeroKeyNode.commands).toHaveLength(0);
  });

  it('surfaces DisconnectRequest PROVISIONING_CLOSED as a clear refused error during setup', async () => {
    const closedProvNode = new FakeEsphomeNode({
      encryptionKey: ZERO_NOISE_PSK,
      disconnectReasonAfterHello: DisconnectReason.ProvisioningClosed,
      deviceInfo: makeInfo({ apiEncryptionProvisionable: true }),
      entities: [],
    });
    const ctx = fakeContext();
    const res = await createEsphomeIntegration(closedProvNode.dialer).beginSetup(ctx, {
      found: null,
      host: '192.0.2.73',
    });
    expect(res.kind).toBe('error');
    if (res.kind === 'error') {
      expect(res.errorCode).toBe('refused');
      expect(res.detail).toMatch(/provisioning window closed/i);
    }
  });

  it('maps non-MAC Noise handshake refusals to refused and mid-handshake socket drops to not_reached', async () => {
    const refusedNode = new FakeEsphomeNode({
      encryptionKey: KEY_VALID,
      handshakeRejectReason: 'Bad handshake error byte',
      deviceInfo: makeInfo(),
      entities: [],
    });
    const ctx = fakeContext();
    const refusedRes = await createEsphomeIntegration(refusedNode.dialer).beginSetup(ctx, {
      found: null,
      host: '192.0.2.71',
    });
    expect(refusedRes.kind).toBe('error');
    if (refusedRes.kind === 'error') {
      expect(refusedRes.errorCode).toBe('refused');
      expect(refusedRes.detail).toBe('Bad handshake error byte');
    }

    const droppedNode = new FakeEsphomeNode({
      encryptionKey: KEY_VALID,
      dropDuringHandshake: true,
      deviceInfo: makeInfo(),
      entities: [],
    });
    const droppedRes = await createEsphomeIntegration(droppedNode.dialer).beginSetup(ctx, {
      found: null,
      host: '192.0.2.72',
    });
    expect(droppedRes.kind).toBe('error');
    if (droppedRes.kind === 'error') {
      expect(droppedRes.errorCode).toBe('not_reached');
    }
  });

  it('asks for an API password on legacy API <= 1.13 nodes without blocking, and skips login at API >= 1.14', async () => {
    const legacyNode = new FakeEsphomeNode({
      encryptionKey: null,
      password: 'legacy-secret',
      apiVersionMinor: 13,
      deviceInfo: makeInfo({ usesPassword: true, friendlyName: 'Old Relay' }),
      entities: [],
    });
    const legacyIntegration = createEsphomeIntegration(legacyNode.dialer);
    const ctx = fakeContext();

    const step1 = await legacyIntegration.beginSetup(ctx, { found: null, host: '198.51.100.20' });
    expect(step1.kind).toBe('step');
    if (step1.kind !== 'step') return;
    expect(step1.step.stepKey).toBe('esphome.password');
    expect(step1.step.kind === 'form' && step1.step.fields[0]?.kind).toBe('secret');

    const wrong = await legacyIntegration.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: { password: 'wrong' },
    });
    expect(wrong.kind).toBe('error');
    if (wrong.kind !== 'error') return;
    expect(wrong.errorCode).toBe('wrong_code');

    const done = await legacyIntegration.continueSetup(ctx, wrong.state, {
      kind: 'form',
      values: { password: 'legacy-secret' },
    });
    expect(done.kind).toBe('done');
    if (done.kind === 'done') {
      expect((done.config as EsphomeConfig).password).toBe('legacy-secret');
      expect((done.config as EsphomeConfig).encryptionKey).toBeNull();
    }
    expect(legacyNode.authRequestsReceived).toBe(3);

    // API 1.14+ ignores AuthenticationRequest; client must skip login completely.
    const modernNode = new FakeEsphomeNode({
      encryptionKey: null,
      apiVersionMinor: 14,
      deviceInfo: makeInfo({ friendlyName: 'Modern Node' }),
      entities: [],
    });
    const modernRes = await createEsphomeIntegration(modernNode.dialer).beginSetup(ctx, {
      found: null,
      host: '198.51.100.21',
    });
    expect(modernRes.kind).toBe('done');
    expect(modernNode.authRequestsReceived).toBe(0);
  });

  it('sets up an open unencrypted node directly with no port field and reports not_reached / not_found refusals', async () => {
    const openNode = new FakeEsphomeNode({
      encryptionKey: null,
      deviceInfo: makeInfo({ friendlyName: 'Open Sensor' }),
      entities: [],
    });
    const openIntegration = createEsphomeIntegration(openNode.dialer);
    const ctx = fakeContext();

    // No host yet -> asks for connect form (without a port field).
    const formTurn = await openIntegration.beginSetup(ctx, { found: null, host: null });
    expect(formTurn.kind).toBe('step');
    if (formTurn.kind !== 'step') return;
    expect(formTurn.step.stepKey).toBe('esphome.connect');
    if (formTurn.step.kind === 'form') {
      expect(formTurn.step.fields.map((f) => f.key)).toEqual(['host', 'encryptionKey']);
    }
    const done = await openIntegration.continueSetup(ctx, formTurn.state, {
      kind: 'form',
      values: { host: '192.0.2.77' },
    });
    expect(done.kind).toBe('done');

    // Offline host -> not_reached.
    const offlineNode = new FakeEsphomeNode({ offline: true, deviceInfo: makeInfo(), entities: [] });
    const offlineRes = await createEsphomeIntegration(offlineNode.dialer).beginSetup(ctx, {
      found: null,
      host: '192.0.2.99',
    });
    expect(offlineRes.kind).toBe('error');
    if (offlineRes.kind === 'error') expect(offlineRes.errorCode).toBe('not_reached');

    // Non-ESPHome HTTP port -> not_found.
    const httpNode = new FakeEsphomeNode({ httpGarbage: true, deviceInfo: makeInfo(), entities: [] });
    const httpRes = await createEsphomeIntegration(httpNode.dialer).beginSetup(ctx, {
      found: null,
      host: '192.0.2.88',
    });
    expect(httpRes.kind).toBe('error');
    if (httpRes.kind === 'error') expect(httpRes.errorCode).toBe('not_found');
  });
});

describe('esphome live instance, actions, stills, reconnect, and deep sleep', () => {
  it('pushes states, emits event presses, captures camera stills, answers time, and executes actions', async () => {
    const jpegChunks = [
      new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
      new Uint8Array([0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]),
    ];
    const node = new FakeEsphomeNode({
      encryptionKey: KEY_VALID,
      deviceInfo: makeInfo(),
      entities: fullEntities(),
      initialStates: [
        {
          type: 'light',
          key: 101,
          deviceId: 0,
          state: false,
          brightness: 0.5,
          colorMode: ColorMode.RgbColorTemperature,
          colorBrightness: 1,
          red: 1,
          green: 1,
          blue: 1,
          white: 0,
          colorTemperature: 333,
          coldWhite: 0,
          warmWhite: 0,
          effect: '',
        },
        { type: 'switch', key: 102, deviceId: 0, state: false, missingState: false },
        {
          type: 'fan',
          key: 103,
          deviceId: 0,
          state: true,
          oscillating: false,
          direction: 0,
          speedLevel: 2,
          presetMode: '',
        },
        {
          type: 'cover',
          key: 104,
          deviceId: 0,
          legacyState: 0,
          position: 0,
          tilt: 0.5,
          currentOperation: CoverOperation.Idle,
        },
        {
          type: 'climate',
          key: 105,
          deviceId: 0,
          mode: ClimateMode.Heat,
          currentTemperature: 0,
          targetTemperature: 20,
          action: ClimateAction.Heating,
          missingState: false,
        },
        { type: 'lock', key: 106, deviceId: 0, state: LockState.Locked },
        { type: 'valve', key: 107, deviceId: 0, position: 0, currentOperation: ValveOperation.Idle },
        { type: 'sensor', key: 108, deviceId: 0, state: 14.3, missingState: false },
        { type: 'binary_sensor', key: 109, deviceId: 0, state: false, missingState: false },
        { type: 'number', key: 111, deviceId: 0, state: 60, missingState: false },
        { type: 'select', key: 112, deviceId: 0, state: 'Ding', missingState: false },
        { type: 'text_sensor', key: 113, deviceId: 0, state: '2026.2.0', missingState: false },
        { type: 'alarm_control_panel', key: 114, deviceId: 0, state: AlarmControlPanelState.Disarmed },
        {
          type: 'media_player',
          key: 115,
          deviceId: 0,
          state: MediaPlayerState.Playing,
          volume: 0.4,
          muted: false,
        },
        { type: 'siren', key: 118, deviceId: 0, state: false },
        { type: 'text', key: 119, deviceId: 0, state: 'Ready', missingState: false },
      ],
      cameraFrames: [{ key: 117, chunks: jpegChunks }],
    });

    const integration = createEsphomeIntegration(node.dialer);
    const ctx = fakeContext([], Date.UTC(2026, 0, 15, 12, 0, 0));
    const events = recordEvents();
    const config: EsphomeConfig = {
      host: '192.0.2.50',
      port: 6053,
      encryptionKey: KEY_VALID,
      password: null,
      mac: '020000aabbcc',
      nodeName: 'porch-controller',
      friendlyName: 'Porch controller',
    };

    const instance = await integration.start(ctx, config, events);
    await flush();

    expect(events.healths).toEqual([true]);
    expect(instance.devices()).toHaveLength(1);
    const devKey = instance.devices()[0]?.key as string;
    expect(devKey).toBe('esphome:020000aabbcc');
    expect(instance.stateOf(devKey, 'sensor:108')?.temperature).toBe(14.3);
    expect(instance.stateOf(devKey, 'media_player:115')?.value).toBe(40);
    // Zero-omitted wire values decode cleanly: closed cover (position 0) and 0 °C climate reading.
    expect(instance.stateOf(devKey, 'cover:104')).toMatchObject({ coverState: 'closed', position: 0 });
    expect(instance.stateOf(devKey, 'climate:105')).toMatchObject({ temperature: 0, targetTemp: 20 });
    expect(instance.stateOf(devKey, 'siren:118')).toMatchObject({ available: true, on: false });
    expect(instance.stateOf(devKey, 'text:119')).toMatchObject({ available: true, value: 'Ready' });

    // Unknown future message IDs (e.g. id 199) must not disrupt the live connection.
    node.sendRawMessage(199, new Uint8Array([0x08, 0x01]));
    // GetTimeRequest is answered with ctx.now().
    node.sendRawMessage(MSG.GetTimeRequest, new Uint8Array(0));
    // Push an event press and a live sensor update.
    node.pushState({ type: 'event', key: 116, deviceId: 0, eventType: 'press' });
    node.pushState({ type: 'sensor', key: 108, deviceId: 0, state: 15.1, missingState: false });
    await flush();

    expect(node.receivedTimes).toEqual([Math.floor(ctx.now() / 1000)]);
    expect(events.pressed).toEqual([
      { deviceKey: devKey, capabilityKey: 'event:116', kind: 'press', at: ctx.now() },
    ]);
    expect(instance.stateOf(devKey, 'sensor:108')?.value).toBe(15.1);

    // Camera still capture reassembles chunks into a JPEG.
    const still = await instance.still?.(devKey, 'camera:117');
    expect(still?.contentType).toBe('image/jpeg');
    expect([...(still?.bytes ?? [])]).toEqual([...(jpegChunks[0] ?? []), ...(jpegChunks[1] ?? [])]);

    // Execute commands across entity kinds and verify confirmed outcomes.
    expect(
      await instance.act(
        actionRequest({
          deviceKey: devKey,
          capabilityKey: 'light:101',
          kind: 'light',
          action: { kind: 'turn_on', brightness: 80, colorTempK: 3000 },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    expect(
      await instance.act(
        actionRequest({
          deviceKey: devKey,
          capabilityKey: 'switch:102',
          kind: 'switch',
          action: { kind: 'toggle' },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    expect(
      await instance.act(
        actionRequest({
          deviceKey: devKey,
          capabilityKey: 'fan:103',
          kind: 'fan',
          action: { kind: 'set_value', value: 75 },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    expect(
      await instance.act(
        actionRequest({
          deviceKey: devKey,
          capabilityKey: 'cover:104',
          kind: 'cover',
          action: { kind: 'set_cover', position: 50, tilt: 25 },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    expect(
      await instance.act(
        actionRequest({
          deviceKey: devKey,
          capabilityKey: 'climate:105',
          kind: 'climate',
          action: { kind: 'set_temperature', temperature: 21.5 },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    expect(
      await instance.act(
        actionRequest({
          deviceKey: devKey,
          capabilityKey: 'lock:106',
          kind: 'lock',
          action: { kind: 'door', command: 'unlock' },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    expect(
      await instance.act(
        actionRequest({
          deviceKey: devKey,
          capabilityKey: 'valve:107',
          kind: 'valve',
          action: { kind: 'turn_on' },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    expect(
      await instance.act(
        actionRequest({
          deviceKey: devKey,
          capabilityKey: 'button:110',
          kind: 'button',
          action: { kind: 'press' },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(instance.stateOf(devKey, 'button:110')?.lastPressedAt).toBe(new Date(ctx.now()).toISOString());

    expect(
      await instance.act(
        actionRequest({
          deviceKey: devKey,
          capabilityKey: 'number:111',
          kind: 'button',
          action: { kind: 'set_value', value: 120 },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    expect(
      await instance.act(
        actionRequest({
          deviceKey: devKey,
          capabilityKey: 'select:112',
          kind: 'button',
          action: { kind: 'set_value', value: 'Bell' },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    expect(
      await instance.act(
        actionRequest({
          deviceKey: devKey,
          capabilityKey: 'alarm_control_panel:114',
          kind: 'alarm',
          action: { kind: 'door', command: 'arm_away' },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    expect(
      await instance.act(
        actionRequest({
          deviceKey: devKey,
          capabilityKey: 'media_player:115',
          kind: 'media',
          action: { kind: 'toggle' },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    expect(
      await instance.act(
        actionRequest({
          deviceKey: devKey,
          capabilityKey: 'media_player:115',
          kind: 'media',
          action: { kind: 'set_value', value: 55 },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    expect(
      await instance.act(
        actionRequest({
          deviceKey: devKey,
          capabilityKey: 'siren:118',
          kind: 'switch',
          action: { kind: 'turn_on' },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    expect(
      await instance.act(
        actionRequest({
          deviceKey: devKey,
          capabilityKey: 'text:119',
          kind: 'button',
          action: { kind: 'set_value', value: 'Away' },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    expect(node.commands.map((c) => c.messageId)).toEqual([
      MSG.LightCommandRequest,
      MSG.SwitchCommandRequest,
      MSG.FanCommandRequest,
      MSG.CoverCommandRequest,
      MSG.ClimateCommandRequest,
      MSG.LockCommandRequest,
      MSG.ValveCommandRequest,
      MSG.ButtonCommandRequest,
      MSG.NumberCommandRequest,
      MSG.SelectCommandRequest,
      MSG.AlarmControlPanelCommandRequest,
      MSG.MediaPlayerCommandRequest,
      MSG.MediaPlayerCommandRequest,
      MSG.SirenCommandRequest,
      MSG.TextCommandRequest,
    ]);

    // Unknown entity and read-only entity errors.
    expect(
      await instance.act(
        actionRequest({
          deviceKey: devKey,
          capabilityKey: 'switch:999',
          kind: 'switch',
          action: { kind: 'turn_on' },
        }),
      ),
    ).toEqual({ outcome: 'failed', errorCode: 'no_entity', detail: null });
    expect(
      await instance.act(
        actionRequest({
          deviceKey: devKey,
          capabilityKey: 'event:116',
          kind: 'button',
          action: { kind: 'press' },
        }),
      ),
    ).toEqual({ outcome: 'failed', errorCode: 'read_only', detail: null });

    // Clean stop sends DisconnectRequest and prevents further timers.
    await instance.stop();
    await flush();
    expect(node.disconnectRequests).toBe(1);
    const connectsBefore = node.connectCount;
    ctx.advance(60_000);
    await flush();
    expect(node.connectCount).toBe(connectsBefore);
  });

  it('reports not_confirmed without resending when a door command goes unanswered', async () => {
    const node = new FakeEsphomeNode({
      encryptionKey: KEY_VALID,
      dropOnCommand: true,
      deviceInfo: makeInfo(),
      entities: [
        {
          type: 'lock',
          objectId: 'gate_lock',
          key: 201,
          name: 'Gate lock',
          disabledByDefault: false,
          entityCategory: EntityCategory.None,
          deviceId: 0,
          assumedState: false,
          supportsOpen: false,
          requiresCode: false,
          codeFormat: '',
        },
      ],
    });
    const integration = createEsphomeIntegration(node.dialer);
    const ctx = fakeContext();
    const events = recordEvents();
    const instance = await integration.start(
      ctx,
      {
        host: '192.0.2.50',
        port: 6053,
        encryptionKey: KEY_VALID,
        password: null,
        mac: '020000aabbcc',
        nodeName: 'porch-controller',
        friendlyName: null,
      },
      events,
    );
    await flush();

    const result = await instance.act(
      actionRequest({
        deviceKey: 'esphome:020000aabbcc',
        capabilityKey: 'lock:201',
        kind: 'lock',
        action: { kind: 'door', command: 'unlock' },
      }),
    );
    expect(result.outcome).toBe('not_confirmed');
    expect(result.errorCode).toBe('not_confirmed');
    // Verify the lock command was sent exactly once and never resent.
    expect(node.commands).toHaveLength(1);
    await instance.stop();
  });

  it('writes no lock command once its deadline passed or its signal fired', async () => {
    const node = new FakeEsphomeNode({
      encryptionKey: KEY_VALID,
      deviceInfo: makeInfo(),
      entities: [
        {
          type: 'lock',
          objectId: 'gate_lock',
          key: 201,
          name: 'Gate lock',
          disabledByDefault: false,
          entityCategory: EntityCategory.None,
          deviceId: 0,
          assumedState: false,
          supportsOpen: false,
          requiresCode: false,
          codeFormat: '',
        },
      ],
    });
    const ctx = fakeContext();
    const instance = await createEsphomeIntegration(node.dialer).start(
      ctx,
      {
        host: '192.0.2.50',
        port: 6053,
        encryptionKey: KEY_VALID,
        password: null,
        mac: '020000aabbcc',
        nodeName: 'porch-controller',
        friendlyName: null,
      },
      recordEvents(),
    );
    await flush();
    const unlock = (extra: { notAfter?: number; signal?: AbortSignal }) =>
      instance.act(
        actionRequest({
          deviceKey: 'esphome:020000aabbcc',
          capabilityKey: 'lock:201',
          kind: 'lock',
          action: { kind: 'door', command: 'unlock' },
          ...extra,
        }),
      );
    const notReached = { outcome: 'failed', errorCode: 'not_reached', detail: null };

    expect(await unlock({ notAfter: ctx.now() })).toEqual(notReached);
    const gaveUp = new AbortController();
    gaveUp.abort();
    expect(await unlock({ signal: gaveUp.signal })).toEqual(notReached);
    expect(node.commands).toHaveLength(0);
    await instance.stop();
  });

  it('marks unhealthy on disconnect and reconnects with exponential backoff when the node returns', async () => {
    const node = new FakeEsphomeNode({
      encryptionKey: KEY_VALID,
      deviceInfo: makeInfo(),
      entities: [
        {
          type: 'switch',
          objectId: 'lamp',
          key: 301,
          name: 'Lamp',
          disabledByDefault: false,
          entityCategory: EntityCategory.None,
          deviceId: 0,
          assumedState: false,
          deviceClass: 'outlet',
        },
      ],
      initialStates: [{ type: 'switch', key: 301, deviceId: 0, state: true, missingState: false }],
    });

    const integration = createEsphomeIntegration(node.dialer);
    const ctx = fakeContext();
    const events = recordEvents();
    const instance = await integration.start(
      ctx,
      {
        host: '192.0.2.50',
        port: 6053,
        encryptionKey: KEY_VALID,
        password: null,
        mac: '020000aabbcc',
        nodeName: 'porch-controller',
        friendlyName: null,
      },
      events,
    );
    await flush();
    expect(events.healths).toEqual([true]);
    expect(node.connectCount).toBe(1);

    // Node drops off the network.
    node.dropConnections(true);
    await flush();
    expect(events.healths).toEqual([true, false]);
    expect(instance.stateOf('esphome:020000aabbcc', 'switch:301')).toMatchObject({
      available: false,
      stale: true,
    });
    expect(
      await instance.act(
        actionRequest({
          deviceKey: 'esphome:020000aabbcc',
          capabilityKey: 'switch:301',
          kind: 'switch',
          action: { kind: 'turn_off' },
        }),
      ),
    ).toEqual({ outcome: 'failed', errorCode: 'not_answering', detail: null });

    // Backoff schedule: 1 s -> attempt 2, 2 s -> attempt 3, 4 s -> attempt 4.
    ctx.advance(999);
    await flush();
    expect(node.connectCount).toBe(1);

    ctx.advance(1);
    await flush();
    expect(node.connectCount).toBe(2);

    ctx.advance(1_999);
    await flush();
    expect(node.connectCount).toBe(2);

    ctx.advance(1);
    await flush();
    expect(node.connectCount).toBe(3);

    // Node comes back before the 4 s retry.
    node.opts.offline = false;
    ctx.advance(4_000);
    await flush();
    expect(node.connectCount).toBe(4);
    expect(events.healths).toEqual([true, false, true]);
    expect(instance.stateOf('esphome:020000aabbcc', 'switch:301')).toMatchObject({
      available: true,
      stale: false,
      on: true,
    });

    await instance.stop();
  });

  it('keeps a deep-sleep node available while asleep and marks it unavailable only after it misses its own interval', async () => {
    const node = new FakeEsphomeNode({
      encryptionKey: KEY_VALID,
      deviceInfo: makeInfo({
        name: 'garden-soil',
        friendlyName: 'Garden soil sensor',
        macAddress: '02:00:00:dd:ee:ff',
        hasDeepSleep: true,
      }),
      entities: [
        {
          type: 'sensor',
          objectId: 'moisture',
          key: 401,
          name: 'Moisture',
          disabledByDefault: false,
          entityCategory: EntityCategory.None,
          deviceId: 0,
          unitOfMeasurement: '%',
          accuracyDecimals: 0,
          deviceClass: 'moisture',
          stateClass: 1,
        },
        {
          type: 'button',
          objectId: 'wake_ping',
          key: 402,
          name: 'Ping',
          disabledByDefault: false,
          entityCategory: EntityCategory.None,
          deviceId: 0,
          deviceClass: '',
        },
      ],
      initialStates: [{ type: 'sensor', key: 401, deviceId: 0, state: 42, missingState: false }],
    });

    const integration = createEsphomeIntegration(node.dialer);
    const ctx = fakeContext();
    const events = recordEvents();
    const instance = await integration.start(
      ctx,
      {
        host: '198.51.100.40',
        port: 6053,
        encryptionKey: KEY_VALID,
        password: null,
        mac: '020000ddeeff',
        nodeName: 'garden-soil',
        friendlyName: 'Garden soil sensor',
      },
      events,
    );
    await flush();

    // Wake 1 at t = 0: sensor reports 42%, then enters deep sleep via DisconnectRequest.
    expect(events.healths).toEqual([true]);
    expect(instance.stateOf('esphome:020000ddeeff', 'sensor:401')).toMatchObject({
      available: true,
      value: 42,
    });

    ctx.advance(2_000);
    node.requestDisconnect(true);
    await flush();

    // Still healthy and available while sleeping!
    expect(events.healths).toEqual([true]);
    expect(instance.stateOf('esphome:020000ddeeff', 'sensor:401')).toMatchObject({
      available: true,
      stale: false,
      value: 42,
    });

    // Actions while asleep fail immediately as `unavailable` (never buffered).
    expect(
      await instance.act(
        actionRequest({
          deviceKey: 'esphome:020000ddeeff',
          capabilityKey: 'button:402',
          kind: 'button',
          action: { kind: 'press' },
        }),
      ),
    ).toEqual({ outcome: 'failed', errorCode: 'unavailable', detail: null });

    // Wake 2 after 120 s (node's own interval = 120 s): reconnects cleanly without any outage!
    ctx.advance(118_000);
    await flush();
    node.opts.initialStates = [{ type: 'sensor', key: 401, deviceId: 0, state: 45, missingState: false }];
    node.opts.offline = false;
    ctx.advance(30_000);
    await flush();

    expect(events.healths).toEqual([true]);
    expect(instance.stateOf('esphome:020000ddeeff', 'sensor:401')).toMatchObject({
      available: true,
      value: 45,
    });

    // Enters sleep again; learned interval is ~150 s (grace deadline = interval + 25% = ~187.5 s).
    ctx.advance(2_000);
    await flush();
    node.requestDisconnect(true);
    await flush();

    // Still within its own interval + margin -> stays healthy and available.
    ctx.advance(160_000);
    await flush();
    expect(events.healths).toEqual([true]);
    expect(instance.stateOf('esphome:020000ddeeff', 'sensor:401')?.available).toBe(true);

    // Misses its own wake interval (advance past ~187.5 s) -> now marked unavailable!
    ctx.advance(40_000);
    await flush();
    expect(events.healths).toEqual([true, false]);
    expect(instance.stateOf('esphome:020000ddeeff', 'sensor:401')).toMatchObject({
      available: false,
      stale: true,
      value: 45,
    });

    // Eventually wakes up -> recovers cleanly.
    node.opts.offline = false;
    ctx.advance(30_000);
    await flush();
    expect(events.healths).toEqual([true, false, true]);
    expect(instance.stateOf('esphome:020000ddeeff', 'sensor:401')?.available).toBe(true);

    // Aborting context signal stops cleanly.
    ctx.abort();
    await flush();
    expect(node.disconnectRequests).toBeGreaterThanOrEqual(1);
  });

  it('respects configured deepSleepIntervalSec from the first sleep and returns null still when disconnected', async () => {
    const node = new FakeEsphomeNode({
      encryptionKey: KEY_VALID,
      deviceInfo: makeInfo({
        name: 'mailbox-cam',
        friendlyName: 'Mailbox camera',
        macAddress: '02:00:00:12:34:56',
        hasDeepSleep: true,
      }),
      entities: [
        {
          type: 'camera',
          objectId: 'cam',
          key: 501,
          name: 'Mailbox cam',
          disabledByDefault: false,
          entityCategory: EntityCategory.None,
          deviceId: 0,
        },
      ],
    });

    const integration = createEsphomeIntegration(node.dialer);
    const ctx = fakeContext();
    const events = recordEvents();
    const instance = await integration.start(
      ctx,
      {
        host: '203.0.113.55',
        port: 6053,
        encryptionKey: KEY_VALID,
        password: null,
        mac: '020000123456',
        nodeName: 'mailbox-cam',
        friendlyName: 'Mailbox camera',
        deepSleepIntervalSec: 60,
      },
      events,
    );
    await flush();

    // Enters sleep right after wake 1: grace is 60 s + 30 s min margin = 90 s.
    node.requestDisconnect(true);
    await flush();
    expect(events.healths).toEqual([true]);
    // Still returns null while asleep/disconnected.
    expect(await instance.still?.('esphome:020000123456', 'camera:501')).toBeNull();

    ctx.advance(80_000);
    await flush();
    expect(events.healths).toEqual([true]);

    ctx.advance(15_000);
    await flush();
    expect(events.healths).toEqual([true, false]);

    await instance.stop();
  });

  it('closes the session on command-ping timeout so a late reply never confirms a later command', async () => {
    const node = new FakeEsphomeNode({
      encryptionKey: KEY_VALID,
      deviceInfo: makeInfo(),
      entities: [
        {
          type: 'switch',
          objectId: 'relay',
          key: 202,
          name: 'Relay',
          disabledByDefault: false,
          entityCategory: EntityCategory.None,
          deviceId: 0,
          assumedState: false,
          deviceClass: 'outlet',
        },
      ],
    });
    const integration = createEsphomeIntegration(node.dialer);
    const ctx = fakeContext();
    const events = recordEvents();
    const instance = await integration.start(
      ctx,
      {
        host: '192.0.2.50',
        port: 6053,
        encryptionKey: KEY_VALID,
        password: null,
        mac: '020000aabbcc',
        nodeName: 'porch-controller',
        friendlyName: null,
      },
      events,
    );
    await flush();

    // Drop ping replies so the command's confirmation ping times out after 5 s.
    node.opts.dropPings = true;
    const actPromise = instance.act(
      actionRequest({
        deviceKey: 'esphome:020000aabbcc',
        capabilityKey: 'switch:202',
        kind: 'switch',
        action: { kind: 'turn_on' },
      }),
    );
    await flush();
    ctx.advance(5_000);
    const first = await actPromise;
    expect(first).toEqual({ outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: null });

    // Session was closed immediately on timeout (health turned false), so a late PingResponse cannot
    // arrive on the old connection and a subsequent command fails fast as not_answering until reconnect.
    expect(events.healths).toEqual([true, false]);
    node.sendRawMessage(MSG.PingResponse, new Uint8Array(0));
    await flush();
    expect(
      await instance.act(
        actionRequest({
          deviceKey: 'esphome:020000aabbcc',
          capabilityKey: 'switch:202',
          kind: 'switch',
          action: { kind: 'turn_off' },
        }),
      ),
    ).toEqual({ outcome: 'failed', errorCode: 'not_answering', detail: null });
    expect(node.commands).toHaveLength(1);

    await instance.stop();
  });

  it('re-emits availability for button/camera/event on reconnect and keeps lastChanged on unchanged state', async () => {
    const node = new FakeEsphomeNode({
      encryptionKey: KEY_VALID,
      deviceInfo: makeInfo(),
      entities: [
        {
          type: 'sensor',
          objectId: 'temp',
          key: 310,
          name: 'Temp',
          disabledByDefault: false,
          entityCategory: EntityCategory.None,
          deviceId: 0,
          unitOfMeasurement: '°C',
          accuracyDecimals: 1,
          deviceClass: 'temperature',
          stateClass: 1,
        },
        {
          type: 'button',
          objectId: 'reboot',
          key: 311,
          name: 'Reboot',
          disabledByDefault: false,
          entityCategory: EntityCategory.None,
          deviceId: 0,
          deviceClass: '',
        },
        {
          type: 'camera',
          objectId: 'cam',
          key: 312,
          name: 'Cam',
          disabledByDefault: false,
          entityCategory: EntityCategory.None,
          deviceId: 0,
        },
        {
          type: 'event',
          objectId: 'bell',
          key: 313,
          name: 'Bell',
          disabledByDefault: false,
          entityCategory: EntityCategory.None,
          deviceId: 0,
          deviceClass: 'doorbell',
          eventTypes: ['ring'],
        },
      ],
      initialStates: [{ type: 'sensor', key: 310, deviceId: 0, state: 21.5, missingState: false }],
    });

    const integration = createEsphomeIntegration(node.dialer);
    const startMs = Date.UTC(2026, 0, 15, 12, 0, 0);
    const ctx = fakeContext([], startMs);
    const events = recordEvents();
    const instance = await integration.start(
      ctx,
      {
        host: '192.0.2.50',
        port: 6053,
        encryptionKey: KEY_VALID,
        password: null,
        mac: '020000aabbcc',
        nodeName: 'porch-controller',
        friendlyName: null,
      },
      events,
    );
    await flush();

    const devKey = 'esphome:020000aabbcc';
    const initialLastChanged = instance.stateOf(devKey, 'sensor:310')?.lastChanged;
    expect(initialLastChanged).toBe(new Date(startMs).toISOString());
    const sensorEventsBefore = events.states.filter((s) => s.capabilityKey === 'sensor:310').length;

    // Pushing the exact same reading later must not emit a duplicate state event or move lastChanged.
    ctx.advance(10_000);
    node.pushState({ type: 'sensor', key: 310, deviceId: 0, state: 21.5, missingState: false });
    await flush();
    expect(events.states.filter((s) => s.capabilityKey === 'sensor:310').length).toBe(sensorEventsBefore);
    expect(instance.stateOf(devKey, 'sensor:310')?.lastChanged).toBe(initialLastChanged);

    // Drop connection -> button, camera, event, and sensor all become unavailable.
    node.dropConnections(true);
    await flush();
    for (const capKey of ['sensor:310', 'button:311', 'camera:312', 'event:313']) {
      expect(instance.stateOf(devKey, capKey)).toMatchObject({ available: false, stale: true });
    }

    // Reconnect -> button, camera, and event re-emit available=true via events.state,
    // and the unchanged sensor reading keeps its original lastChanged while flipping available=true.
    const eventsBeforeReconnect = events.states.length;
    node.opts.offline = false;
    ctx.advance(1_000);
    await flush();

    const afterReconnect = events.states.slice(eventsBeforeReconnect);
    for (const capKey of ['button:311', 'camera:312', 'event:313']) {
      expect(
        afterReconnect.some(
          (e) =>
            e.deviceKey === devKey &&
            e.capabilityKey === capKey &&
            e.state.available === true &&
            !e.state.stale,
        ),
      ).toBe(true);
    }
    expect(instance.stateOf(devKey, 'sensor:310')).toMatchObject({
      available: true,
      stale: false,
      value: 21.5,
      lastChanged: initialLastChanged,
    });

    // A genuinely new value advances lastChanged and emits.
    ctx.advance(5_000);
    node.pushState({ type: 'sensor', key: 310, deviceId: 0, state: 22.0, missingState: false });
    await flush();
    expect(instance.stateOf(devKey, 'sensor:310')).toMatchObject({
      value: 22.0,
      lastChanged: new Date(ctx.now()).toISOString(),
    });

    await instance.stop();
  });

  it('exposes sub-devices (fields 20 and 21) as separate NativeDevices and routes their states and commands', async () => {
    const node = new FakeEsphomeNode({
      encryptionKey: KEY_VALID,
      deviceInfo: makeInfo({
        area: { areaId: 1, name: 'Hallway' },
        areas: [
          { areaId: 1, name: 'Hallway' },
          { areaId: 2, name: 'Garage' },
        ],
        devices: [{ deviceId: 5, name: 'Garage opener', areaId: 2, relation: 1 }],
      }),
      entities: [
        {
          type: 'cover',
          objectId: 'garage_door',
          key: 701,
          name: 'Garage door',
          disabledByDefault: false,
          entityCategory: EntityCategory.None,
          deviceId: 5,
          assumedState: false,
          supportsPosition: true,
          supportsTilt: false,
          supportsStop: true,
          deviceClass: 'garage',
        },
      ],
      initialStates: [
        {
          type: 'cover',
          key: 701,
          deviceId: 5,
          legacyState: 0,
          position: 0,
          tilt: 0,
          currentOperation: CoverOperation.Idle,
        },
      ],
    });

    const integration = createEsphomeIntegration(node.dialer);
    const ctx = fakeContext();
    const events = recordEvents();
    const instance = await integration.start(
      ctx,
      {
        host: '192.0.2.50',
        port: 6053,
        encryptionKey: KEY_VALID,
        password: null,
        mac: '020000aabbcc',
        nodeName: 'porch-controller',
        friendlyName: 'Porch controller',
      },
      events,
    );
    await flush();

    expect(instance.devices()).toHaveLength(2);
    const subDev = instance.devices()[1];
    expect(subDev).toMatchObject({
      key: 'esphome:020000aabbcc:dev:5',
      name: 'Garage opener',
      suggestedRoom: 'Garage',
    });
    // Closed garage door with position 0 omitted on wire decodes as closed on the sub-device.
    expect(instance.stateOf('esphome:020000aabbcc:dev:5', 'cover:5:701')).toMatchObject({
      available: true,
      coverState: 'closed',
      position: 0,
    });

    const res = await instance.act(
      actionRequest({
        deviceKey: 'esphome:020000aabbcc:dev:5',
        capabilityKey: 'cover:5:701',
        kind: 'cover',
        action: { kind: 'door', command: 'open' },
      }),
    );
    expect(res).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(node.commands).toHaveLength(1);
    const firstCmd = node.commands[0];
    expect(firstCmd).toBeDefined();
    if (!firstCmd) return;
    // Verify encoded CoverCommandRequest carries device_id = 5 on field 9.
    const r = new ProtoReader(firstCmd.payload);
    let encodedDeviceId = 0;
    for (let tag = r.readTag(); tag; tag = r.readTag()) {
      if (tag.field === 9) encodedDeviceId = r.readUint32();
      else r.skip(tag.wireType);
    }
    expect(encodedDeviceId).toBe(5);

    await instance.stop();
  });

  it('refuses mismatched MAC on Noise and DeviceInfo, re-looks up by MAC via mDNS, and emits events.config', async () => {
    const wrongNode = new FakeEsphomeNode({
      encryptionKey: null,
      deviceInfo: makeInfo({ name: 'intruder', macAddress: '02:00:00:99:99:99' }),
      entities: [],
    });
    const movedNode = new FakeEsphomeNode({
      encryptionKey: null,
      deviceInfo: makeInfo({ name: 'porch-controller', macAddress: '02:00:00:aa:bb:cc' }),
      entities: [],
    });
    const multiDialer: EsphomeDialer = (host, port, timeoutMs, signal) => {
      if (host === '192.0.2.50') return wrongNode.dialer(host, port, timeoutMs, signal);
      if (host === '192.0.2.99') return movedNode.dialer(host, port, timeoutMs, signal);
      return Promise.reject(new EsphomeError('not_reached', 'ECONNREFUSED'));
    };

    const mdnsServices = [
      {
        name: 'porch-controller',
        host: 'porch-controller.local',
        addresses: ['192.0.2.99'],
        port: 6053,
        txt: { mac: '02:00:00:aa:bb:cc', friendly_name: 'Porch controller' },
      },
    ];
    const ctx = fakeContext([], undefined, { mdns: { '_esphomelib._tcp': mdnsServices } });
    const events = recordEvents();
    const updatedConfigs: unknown[] = [];
    events.config = (cfg) => updatedConfigs.push(cfg);

    const instance = await createEsphomeIntegration(multiDialer).start(
      ctx,
      {
        host: '192.0.2.50',
        port: 6053,
        encryptionKey: null,
        password: null,
        mac: '020000aabbcc',
        nodeName: 'porch-controller',
        friendlyName: 'Porch controller',
      },
      events,
    );
    await flush();

    // Mismatched MAC at 192.0.2.50 was refused (no devices/healthy emitted for the wrong node),
    // mDNS lookup immediately found 192.0.2.99 and reported the updated config via events.config.
    expect(events.healths).toEqual([false]);
    expect(events.deviceLists).toHaveLength(0);
    expect(updatedConfigs).toHaveLength(1);
    expect(updatedConfigs[0]).toMatchObject({ host: '192.0.2.99', port: 6053, mac: '020000aabbcc' });

    // Next backoff retry (1 s) connects cleanly to the moved node at 192.0.2.99.
    ctx.advance(1_000);
    await flush();
    expect(events.healths).toEqual([false, true]);
    expect(instance.devices()[0]?.key).toBe('esphome:020000aabbcc');

    await instance.stop();

    // Also verify Noise ServerHello MAC mismatch is refused before handshake completes.
    const wrongNoiseNode = new FakeEsphomeNode({
      encryptionKey: KEY_VALID,
      deviceInfo: makeInfo({ name: 'other-noise', macAddress: '02:00:00:88:88:88' }),
      entities: [],
    });
    const ctxNoise = fakeContext();
    const eventsNoise = recordEvents();
    const instanceNoise = await createEsphomeIntegration(wrongNoiseNode.dialer).start(
      ctxNoise,
      {
        host: '192.0.2.50',
        port: 6053,
        encryptionKey: KEY_VALID,
        password: null,
        mac: '020000aabbcc',
        nodeName: 'porch-controller',
        friendlyName: null,
      },
      eventsNoise,
    );
    await flush();
    expect(eventsNoise.healths).toEqual([false]);
    expect(eventsNoise.deviceLists).toHaveLength(0);
    await instanceNoise.stop();

    // Also verify repeated offline failures (3 attempts) trigger mDNS re-lookup and emit events.config.
    const movedAfterOutage = new FakeEsphomeNode({
      encryptionKey: KEY_VALID,
      deviceInfo: makeInfo({ name: 'porch-controller', macAddress: '02:00:00:aa:bb:cc' }),
      entities: [],
    });
    let mdnsAvailable = false;
    const ctx2 = fakeContext([], undefined, {
      mdns: {
        '_esphomelib._tcp': [],
      },
    });
    const origMdns = ctx2.mdns;
    ctx2.mdns = async (svc, wait) => (mdnsAvailable ? mdnsServices : origMdns(svc, wait));
    const events2 = recordEvents();
    const configs2: unknown[] = [];
    events2.config = (cfg) => configs2.push(cfg);
    const dialer2: EsphomeDialer = (host, port, timeoutMs, signal) => {
      if (host === '192.0.2.99') return movedAfterOutage.dialer(host, port, timeoutMs, signal);
      return Promise.reject(new EsphomeError('not_reached', 'ECONNREFUSED'));
    };

    const instance2 = await createEsphomeIntegration(dialer2).start(
      ctx2,
      {
        host: '192.0.2.50',
        port: 6053,
        encryptionKey: KEY_VALID,
        password: null,
        mac: '020000aabbcc',
        nodeName: 'porch-controller',
        friendlyName: null,
      },
      events2,
    );
    await flush(); // failure 1
    ctx2.advance(1_000);
    await flush(); // failure 2
    expect(configs2).toHaveLength(0);

    mdnsAvailable = true;
    ctx2.advance(2_000);
    await flush(); // failure 3 -> triggers mDNS re-lookup
    expect(configs2).toHaveLength(1);
    expect(configs2[0]).toMatchObject({ host: '192.0.2.99' });

    ctx2.advance(1_000);
    await flush();
    expect(events2.healths).toEqual([false, true]);
    await instance2.stop();
  });

  it('reports health(false, auth_revoked) on a later Handshake MAC failure and logs PROVISIONING_CLOSED clearly', async () => {
    const node = new FakeEsphomeNode({
      encryptionKey: KEY_VALID,
      deviceInfo: makeInfo(),
      entities: [],
    });
    const warnings: { msg: string; fields?: Record<string, unknown> }[] = [];
    const ctx = fakeContext();
    ctx.log.warn = (msg, fields) => warnings.push({ msg, fields });

    const healthCalls: { answering: boolean; reason?: 'unreachable' | 'auth_revoked' }[] = [];
    const events = recordEvents();
    events.health = (answering, reason) => {
      events.healths.push(answering);
      healthCalls.push({ answering, ...(reason !== undefined ? { reason } : {}) });
    };

    const instance = await createEsphomeIntegration(node.dialer).start(
      ctx,
      {
        host: '192.0.2.62',
        port: 6053,
        encryptionKey: KEY_VALID,
        password: null,
        mac: '020000aabbcc',
        nodeName: 'porch-controller',
        friendlyName: null,
      },
      events,
    );
    await flush();
    expect(healthCalls).toEqual([{ answering: true }]);

    // Node receives a new encryption key and drops the old session -> reconnect fails with Handshake MAC failure.
    node.opts.encryptionKey = KEY_WRONG;
    node.dropConnections(false);
    await flush();
    ctx.advance(1_000);
    await flush();

    expect(healthCalls).toContainEqual({ answering: false, reason: 'auth_revoked' });
    expect(warnings.some((w) => w.msg.includes('rejected'))).toBe(true);

    // Restore key so it reconnects cleanly, then test DisconnectRequest(PROVISIONING_CLOSED) on live session.
    node.opts.encryptionKey = KEY_VALID;
    ctx.advance(2_000);
    await flush();
    expect(healthCalls[healthCalls.length - 1]).toEqual({ answering: true });

    warnings.length = 0;
    node.requestDisconnect(false, DisconnectReason.ProvisioningClosed);
    await flush();
    expect(healthCalls[healthCalls.length - 1]).toEqual({ answering: false });
    expect(
      warnings.some(
        (w) =>
          w.msg.includes('refused') &&
          typeof w.fields?.detail === 'string' &&
          /provisioning window closed/i.test(w.fields.detail),
      ),
    ).toBe(true);

    await instance.stop();
  });

  it('detects a silent half-open connection via 90 s keepalive ping timeout and reconnects', async () => {
    const node = new FakeEsphomeNode({
      encryptionKey: KEY_VALID,
      deviceInfo: makeInfo(),
      entities: [],
    });
    const integration = createEsphomeIntegration(node.dialer);
    const ctx = fakeContext();
    const events = recordEvents();
    const instance = await integration.start(
      ctx,
      {
        host: '192.0.2.61',
        port: 6053,
        encryptionKey: KEY_VALID,
        password: null,
        mac: '020000aabbcc',
        nodeName: 'porch-controller',
        friendlyName: null,
      },
      events,
    );
    await flush();
    expect(events.healths).toEqual([true]);

    // Stop answering pings (simulates silent half-open TCP link): ping at 20 s, timeout at +90 s.
    node.opts.dropPings = true;
    ctx.advance(20_000);
    await flush();
    ctx.advance(89_000);
    await flush();
    expect(events.healths).toEqual([true]);

    ctx.advance(1_000);
    await flush();
    expect(events.healths).toEqual([true, false]);

    // Node resumes answering pings; backoff reconnect succeeds.
    node.opts.dropPings = false;
    ctx.advance(1_000);
    await flush();
    expect(events.healths).toEqual([true, false, true]);

    await instance.stop();
  });
});
