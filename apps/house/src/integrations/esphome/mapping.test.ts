import { describe, expect, it } from 'vitest';
import {
  capabilityKeyFor,
  detectImageContentType,
  mapEsphomeDevice,
  mapEsphomeState,
  planEsphomeAction,
} from './mapping.js';
import {
  AlarmControlPanelFeature,
  AlarmControlPanelState,
  ClimateAction,
  ClimateFeature,
  ClimateMode,
  ColorMode,
  CoverOperation,
  type DeviceInfoResponseMsg,
  EntityCategory,
  type EsphomeEntity,
  LockState,
  MediaPlayerFeature,
  MediaPlayerState,
  MSG,
  TemperatureUnit,
  ValveOperation,
} from './messages.js';
import { ProtoReader } from './protobuf.js';

const NOW = '2026-01-15T12:00:00.000Z';

function baseInfo(overrides: Partial<DeviceInfoResponseMsg> = {}): DeviceInfoResponseMsg {
  return {
    usesPassword: false,
    name: 'hallway-panel',
    macAddress: '02:00:00:11:22:33',
    esphomeVersion: '2026.2.0',
    compilationTime: 'Feb 01 2026, 12:00:00',
    model: 'esp32dev',
    hasDeepSleep: false,
    projectName: '',
    projectVersion: '',
    manufacturer: 'Espressif',
    friendlyName: 'Hallway panel',
    suggestedArea: 'Hallway',
    area: { areaId: 7, name: 'Front hall' },
    ...overrides,
  };
}

function sampleEntities(): EsphomeEntity[] {
  return [
    {
      type: 'light',
      objectId: 'ceiling_light',
      key: 10,
      name: 'Ceiling light',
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
      objectId: 'coffee_plug',
      key: 11,
      name: 'Coffee plug',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      assumedState: false,
      deviceClass: 'outlet',
    },
    {
      type: 'fan',
      objectId: 'extractor',
      key: 12,
      name: 'Extractor',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      supportsOscillation: false,
      supportsSpeed: true,
      supportsDirection: false,
      supportedSpeedCount: 4,
      supportedPresetModes: ['Auto', 'Boost'],
    },
    {
      type: 'cover',
      objectId: 'roller_blind',
      key: 13,
      name: 'Roller blind',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      assumedState: false,
      supportsPosition: true,
      supportsTilt: true,
      supportsStop: true,
      deviceClass: 'blind',
    },
    {
      type: 'climate',
      objectId: 'thermostat',
      key: 14,
      name: 'Thermostat',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      supportsCurrentTemperature: true,
      supportsTwoPointTargetTemperature: false,
      supportsAction: true,
      supportedModes: [ClimateMode.Off, ClimateMode.Heat, ClimateMode.Cool],
      visualMinTemperature: 10,
      visualMaxTemperature: 28,
      visualTargetTemperatureStep: 0.5,
      featureFlags: ClimateFeature.SupportsCurrentTemperature | ClimateFeature.SupportsAction,
      temperatureUnit: TemperatureUnit.Celsius,
    },
    {
      type: 'lock',
      objectId: 'front_lock',
      key: 15,
      name: 'Front lock',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      assumedState: false,
      supportsOpen: true,
      requiresCode: false,
      codeFormat: '',
    },
    {
      type: 'valve',
      objectId: 'garden_valve',
      key: 16,
      name: 'Garden valve',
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
      objectId: 'room_temp',
      key: 17,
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
      type: 'sensor',
      objectId: 'power_draw',
      key: 18,
      name: 'Power',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      unitOfMeasurement: 'W',
      accuracyDecimals: 0,
      deviceClass: 'power',
      stateClass: 1,
    },
    {
      type: 'binary_sensor',
      objectId: 'front_door',
      key: 19,
      name: 'Front door',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      deviceClass: 'door',
      isStatusBinarySensor: false,
    },
    {
      type: 'text_sensor',
      objectId: 'wifi_ssid',
      key: 20,
      name: 'Wi-Fi SSID',
      disabledByDefault: false,
      entityCategory: EntityCategory.Diagnostic,
      deviceId: 0,
      deviceClass: '',
    },
    {
      type: 'button',
      objectId: 'restart_node',
      key: 21,
      name: 'Restart',
      disabledByDefault: false,
      entityCategory: EntityCategory.Config,
      deviceId: 0,
      deviceClass: 'restart',
    },
    {
      type: 'number',
      objectId: 'led_timeout',
      key: 22,
      name: 'LED timeout',
      disabledByDefault: false,
      entityCategory: EntityCategory.Config,
      deviceId: 0,
      minValue: 5,
      maxValue: 300,
      step: 5,
      unitOfMeasurement: 's',
      deviceClass: 'duration',
    },
    {
      type: 'select',
      objectId: 'led_mode',
      key: 23,
      name: 'LED mode',
      disabledByDefault: false,
      entityCategory: EntityCategory.Config,
      deviceId: 0,
      options: ['Auto', 'Always on', 'Off'],
    },
    {
      type: 'alarm_control_panel',
      objectId: 'house_alarm',
      key: 24,
      name: 'House alarm',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      supportedFeatures: AlarmControlPanelFeature.ArmHome | AlarmControlPanelFeature.ArmAway,
      requiresCode: false,
      requiresCodeToArm: false,
    },
    {
      type: 'media_player',
      objectId: 'hall_speaker',
      key: 25,
      name: 'Hall speaker',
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
      objectId: 'wall_button',
      key: 26,
      name: 'Wall button',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      deviceClass: 'button',
      eventTypes: ['single', 'double', 'long'],
    },
    {
      type: 'camera',
      objectId: 'porch_cam',
      key: 27,
      name: 'Porch camera',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
    },
  ];
}

describe('ESPHome entity & device mapping', () => {
  it('maps one device per node with area as suggestedRoom and marks config/diagnostic as More detail', () => {
    const entities = sampleEntities();
    const device = mapEsphomeDevice(baseInfo(), entities, 'fallback');

    expect(device.key).toBe('esphome:020000112233');
    expect(device.name).toBe('Hallway panel');
    expect(device.manufacturer).toBe('Espressif');
    expect(device.model).toBe('esp32dev');
    expect(device.suggestedRoom).toBe('Front hall');
    expect(device.capabilities).toHaveLength(entities.length);

    // Falls back to suggestedArea when area submessage is absent.
    const older = mapEsphomeDevice(baseInfo({ area: null, suggestedArea: 'Kitchen' }), [], 'fallback');
    expect(older.suggestedRoom).toBe('Kitchen');

    const byKey = new Map(device.capabilities.map((c) => [c.key, c]));
    expect(byKey.get('light:10')).toMatchObject({
      kind: 'light',
      readOnly: false,
      meta: {
        supportsBrightness: true,
        supportsColorTemp: true,
        supportsColor: true,
        minColorTempK: 2000,
        maxColorTempK: 6536,
        matter: true,
      },
    });
    expect(byKey.get('switch:11')).toMatchObject({
      kind: 'switch',
      meta: { deviceClass: 'outlet', matter: true },
    });
    expect(byKey.get('fan:12')).toMatchObject({
      kind: 'fan',
      meta: { min: 0, max: 100, step: 25, options: ['Auto', 'Boost'], matter: true },
    });
    expect(byKey.get('cover:13')).toMatchObject({
      kind: 'cover',
      meta: {
        deviceClass: 'blind',
        supportsPosition: true,
        supportsTilt: true,
        supportsStop: true,
        matter: true,
      },
    });
    expect(byKey.get('climate:14')).toMatchObject({
      kind: 'climate',
      meta: { unit: '°C', min: 10, max: 28, step: 0.5, hvacModes: ['off', 'heat', 'cool'], matter: true },
    });
    expect(byKey.get('lock:15')).toMatchObject({
      kind: 'lock',
      readOnly: false,
      meta: { doorKind: 'lock', needsCode: false, matter: true },
    });
    expect(byKey.get('valve:16')).toMatchObject({
      kind: 'valve',
      meta: { deviceClass: 'water', supportsPosition: true, supportsStop: true, matter: true },
    });
    expect(byKey.get('sensor:17')).toMatchObject({
      kind: 'sensor',
      readOnly: true,
      meta: { deviceClass: 'temperature', unit: '°C', matter: true },
    });
    expect(byKey.get('sensor:18')).toMatchObject({
      kind: 'energy',
      readOnly: true,
      meta: { deviceClass: 'power', unit: 'W', matter: true },
    });
    expect(byKey.get('binary_sensor:19')).toMatchObject({
      kind: 'binary',
      readOnly: true,
      meta: { deviceClass: 'door', isContact: true, matter: true },
    });
    // Config and diagnostic entities go under More detail (`matter: false`).
    expect(byKey.get('text_sensor:20')?.meta.matter).toBe(false);
    expect(byKey.get('button:21')?.meta.matter).toBe(false);
    expect(byKey.get('number:22')).toMatchObject({
      kind: 'button',
      meta: { haDomain: 'number', min: 5, max: 300, step: 5, unit: 's', matter: false },
    });
    expect(byKey.get('select:23')).toMatchObject({
      kind: 'button',
      meta: { haDomain: 'select', options: ['Auto', 'Always on', 'Off'], matter: false },
    });
    expect(byKey.get('alarm_control_panel:24')).toMatchObject({
      kind: 'alarm',
      readOnly: false,
      meta: { doorKind: 'alarm', needsCode: false, matter: true },
    });
    expect(byKey.get('media_player:25')).toMatchObject({
      kind: 'media',
      meta: { min: 0, max: 100, step: 1, unit: '%', matter: true },
    });
    expect(byKey.get('event:26')).toMatchObject({
      kind: 'button',
      readOnly: true,
      meta: { haDomain: 'event', options: ['single', 'double', 'long'], matter: true },
    });
    expect(byKey.get('camera:27')).toMatchObject({
      kind: 'camera',
      readOnly: true,
      meta: { matter: true },
    });
  });

  it('namespaces capability keys by entity type and sub-device id', () => {
    expect(capabilityKeyFor({ type: 'sensor', key: 42, deviceId: 0 })).toBe('sensor:42');
    expect(capabilityKeyFor({ type: 'switch', key: 42, deviceId: 0 })).toBe('switch:42');
    expect(capabilityKeyFor({ type: 'sensor', key: 42, deviceId: 3 })).toBe('sensor:3:42');
  });

  it('maps live states for every entity type including float32 rounding and missing_state', () => {
    const byType = new Map(sampleEntities().map((e) => [e.key, e]));

    expect(
      mapEsphomeState(
        byType.get(10) as EsphomeEntity,
        {
          type: 'light',
          key: 10,
          deviceId: 0,
          state: true,
          brightness: 0.75,
          colorMode: ColorMode.RgbColorTemperature,
          colorBrightness: 1,
          red: 1,
          green: 0.5,
          blue: 0,
          white: 0,
          colorTemperature: 250,
          coldWhite: 0,
          warmWhite: 0,
          effect: '',
        },
        NOW,
      ),
    ).toMatchObject({
      available: true,
      on: true,
      brightness: 75,
      colorTempK: 4000,
      rgb: [255, 128, 0],
    });

    expect(
      mapEsphomeState(
        byType.get(13) as EsphomeEntity,
        {
          type: 'cover',
          key: 13,
          deviceId: 0,
          legacyState: 0,
          hasPosition: true,
          position: 0.4,
          tilt: 0.6,
          currentOperation: CoverOperation.IsOpening,
        },
        NOW,
      ),
    ).toMatchObject({ available: true, coverState: 'opening', position: 40, tilt: 60 });

    expect(
      mapEsphomeState(
        byType.get(14) as EsphomeEntity,
        {
          type: 'climate',
          key: 14,
          deviceId: 0,
          mode: ClimateMode.Heat,
          currentTemperature: 19.600000381469727,
          hasCurrentTemperature: true,
          targetTemperature: 21,
          hasTargetTemperature: true,
          action: ClimateAction.Heating,
          missingState: false,
        },
        NOW,
      ),
    ).toMatchObject({
      available: true,
      on: true,
      hvacMode: 'heat',
      temperature: 19.6,
      targetTemp: 21,
      hvacAction: 'heating',
    });

    expect(
      mapEsphomeState(
        byType.get(15) as EsphomeEntity,
        { type: 'lock', key: 15, deviceId: 0, state: LockState.Locked },
        NOW,
      ),
    ).toMatchObject({ available: true, lockState: 'locked' });

    expect(
      mapEsphomeState(
        byType.get(16) as EsphomeEntity,
        {
          type: 'valve',
          key: 16,
          deviceId: 0,
          position: 0.5,
          currentOperation: ValveOperation.Idle,
        },
        NOW,
      ),
    ).toMatchObject({ available: true, on: true, position: 50, coverState: 'open' });

    expect(
      mapEsphomeState(
        byType.get(17) as EsphomeEntity,
        { type: 'sensor', key: 17, deviceId: 0, state: 21.200000762939453, missingState: false },
        NOW,
      ),
    ).toMatchObject({ available: true, value: 21.2, temperature: 21.2, unit: '°C' });

    expect(
      mapEsphomeState(
        byType.get(17) as EsphomeEntity,
        { type: 'sensor', key: 17, deviceId: 0, state: Number.NaN, missingState: true },
        NOW,
      ),
    ).toMatchObject({ available: false, value: null });

    expect(
      mapEsphomeState(
        byType.get(18) as EsphomeEntity,
        { type: 'sensor', key: 18, deviceId: 0, state: 340.4, missingState: false },
        NOW,
      ),
    ).toMatchObject({ available: true, value: 340, powerW: 340, direction: 'import', unit: 'W' });

    expect(
      mapEsphomeState(
        byType.get(19) as EsphomeEntity,
        { type: 'binary_sensor', key: 19, deviceId: 0, state: true, missingState: false },
        NOW,
      ),
    ).toMatchObject({ available: true, on: true, value: true, contactOpen: true });

    expect(
      mapEsphomeState(
        byType.get(24) as EsphomeEntity,
        { type: 'alarm_control_panel', key: 24, deviceId: 0, state: AlarmControlPanelState.ArmedAway },
        NOW,
      ),
    ).toMatchObject({ available: true, alarmState: 'armed_away' });

    expect(
      mapEsphomeState(
        byType.get(25) as EsphomeEntity,
        {
          type: 'media_player',
          key: 25,
          deviceId: 0,
          state: MediaPlayerState.Playing,
          volume: 0.65,
          muted: false,
        },
        NOW,
      ),
    ).toMatchObject({ available: true, on: true, mediaState: 'playing', value: 65, unit: '%' });

    expect(
      mapEsphomeState(
        byType.get(26) as EsphomeEntity,
        { type: 'event', key: 26, deviceId: 0, eventType: 'double' },
        NOW,
      ),
    ).toMatchObject({ available: true, lastPressedAt: NOW, value: 'double' });
  });

  it('plans commands and rejects invalid ranges, read-only entities, and code-protected doors', () => {
    const byKey = new Map(sampleEntities().map((e) => [e.key, e]));

    // Sensor is read-only.
    expect(planEsphomeAction(byKey.get(17) as EsphomeEntity, null, { kind: 'turn_on' })).toEqual({
      ok: false,
      errorCode: 'read_only',
      detail: null,
    });

    // Climate out of range and invalid mode.
    expect(
      planEsphomeAction(byKey.get(14) as EsphomeEntity, null, { kind: 'set_temperature', temperature: 35 }),
    ).toEqual({ ok: false, errorCode: 'out_of_range', detail: null });
    expect(
      planEsphomeAction(byKey.get(14) as EsphomeEntity, null, { kind: 'set_climate_mode', mode: 'dry' }),
    ).toEqual({ ok: false, errorCode: 'unsupported', detail: null });

    // Lock with requires_code refuses actions.
    const codedLock: EsphomeEntity = {
      ...(byKey.get(15) as Extract<EsphomeEntity, { type: 'lock' }>),
      requiresCode: true,
    };
    expect(planEsphomeAction(codedLock, null, { kind: 'door', command: 'unlock' })).toEqual({
      ok: false,
      errorCode: 'needs_code',
      detail: null,
    });
    expect(planEsphomeAction(codedLock, null, { kind: 'turn_on' })).toEqual({
      ok: false,
      errorCode: 'not_allowed',
      detail: null,
    });

    // Alarm with requiresCodeToArm allows disarm only if !requiresCode; requiresCode blocks all.
    const codedAlarm: EsphomeEntity = {
      ...(byKey.get(24) as Extract<EsphomeEntity, { type: 'alarm_control_panel' }>),
      requiresCode: true,
    };
    expect(planEsphomeAction(codedAlarm, null, { kind: 'door', command: 'disarm' })).toEqual({
      ok: false,
      errorCode: 'needs_code',
      detail: null,
    });

    // Number range check & valid encode.
    expect(
      planEsphomeAction(byKey.get(22) as EsphomeEntity, null, { kind: 'set_value', value: 500 }),
    ).toEqual({ ok: false, errorCode: 'out_of_range', detail: null });
    const numCmd = planEsphomeAction(byKey.get(22) as EsphomeEntity, null, {
      kind: 'set_value',
      value: 60,
    });
    expect(numCmd.ok).toBe(true);
    if (numCmd.ok) {
      expect(numCmd.messageId).toBe(MSG.NumberCommandRequest);
      const r = new ProtoReader(numCmd.payload);
      r.readTag();
      expect(r.readFixed32()).toBe(22);
      r.readTag();
      expect(r.readFloat()).toBe(60);
    }

    // Select option check.
    expect(
      planEsphomeAction(byKey.get(23) as EsphomeEntity, null, { kind: 'set_value', value: 'Unknown' }),
    ).toEqual({ ok: false, errorCode: 'unsupported', detail: null });

    // Media player volume check.
    expect(
      planEsphomeAction(byKey.get(25) as EsphomeEntity, null, { kind: 'set_value', value: 120 }),
    ).toEqual({ ok: false, errorCode: 'out_of_range', detail: null });

    // Image content-type sniffing.
    expect(detectImageContentType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(detectImageContentType(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(
      'image/png',
    );
  });

  it('handles CWWW lights, Fahrenheit climate with NaN temperature, and legacy cover/media flags', () => {
    const cwww: EsphomeEntity = {
      type: 'light',
      objectId: 'strip',
      key: 601,
      name: 'LED strip',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      supportedColorModes: [ColorMode.ColdWarmWhite],
      legacySupportsBrightness: false,
      legacySupportsRgb: false,
      legacySupportsWhiteValue: false,
      legacySupportsColorTemperature: false,
      minMireds: 150,
      maxMireds: 500,
      effects: [],
    };
    const st = mapEsphomeState(
      cwww,
      {
        type: 'light',
        key: 601,
        deviceId: 0,
        state: true,
        brightness: 1,
        colorMode: ColorMode.ColdWarmWhite,
        colorBrightness: 0,
        red: 0,
        green: 0,
        blue: 0,
        white: 0,
        colorTemperature: 0,
        coldWhite: 0.5,
        warmWhite: 0.5,
        effect: '',
      },
      NOW,
    );
    expect(st?.colorTempK).toBe(Math.round(1_000_000 / 325));
    const ctCmd = planEsphomeAction(cwww, st, { kind: 'set_color_temp', colorTempK: 3000 });
    expect(ctCmd.ok).toBe(true);

    const fClimate: EsphomeEntity = {
      type: 'climate',
      objectId: 'us_tstat',
      key: 602,
      name: 'Den thermostat',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      supportsCurrentTemperature: true,
      supportsTwoPointTargetTemperature: false,
      supportsAction: false,
      supportedModes: [ClimateMode.Off, ClimateMode.Heat],
      visualMinTemperature: 50,
      visualMaxTemperature: 85,
      visualTargetTemperatureStep: 1,
      featureFlags: ClimateFeature.SupportsCurrentTemperature,
      temperatureUnit: TemperatureUnit.Fahrenheit,
    };
    const dev = mapEsphomeDevice(baseInfo(), [fClimate], 'den', 8);
    expect(dev.capabilities[0]?.meta.unit).toBe('°F');
    const cState = mapEsphomeState(
      fClimate,
      {
        type: 'climate',
        key: 602,
        deviceId: 0,
        mode: ClimateMode.Heat,
        currentTemperature: Number.NaN,
        hasCurrentTemperature: true,
        targetTemperature: 70,
        hasTargetTemperature: true,
        action: ClimateAction.Idle,
        missingState: false,
      },
      NOW,
    );
    expect(cState?.temperature).toBeUndefined();
    expect(cState?.targetTemp).toBe(70);

    // Legacy cover (API < 1.9) allows stop even when supportsStop was omitted.
    const legacyCover: EsphomeEntity = {
      type: 'cover',
      objectId: 'garage',
      key: 603,
      name: 'Garage door',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      assumedState: false,
      supportsPosition: false,
      supportsTilt: false,
      supportsStop: false,
      deviceClass: 'garage',
    };
    expect(planEsphomeAction(legacyCover, null, { kind: 'door', command: 'stop' }, 8).ok).toBe(true);
    expect(planEsphomeAction(legacyCover, null, { kind: 'door', command: 'stop' }, 14).ok).toBe(false);

    // Legacy media player with featureFlags === 0 honours supportsPause and base volume control.
    const legacyMedia: EsphomeEntity = {
      type: 'media_player',
      objectId: 'radio',
      key: 604,
      name: 'Kitchen radio',
      disabledByDefault: false,
      entityCategory: EntityCategory.None,
      deviceId: 0,
      supportsPause: true,
      featureFlags: 0,
    };
    expect(planEsphomeAction(legacyMedia, null, { kind: 'set_value', value: 'pause' }).ok).toBe(true);
    expect(planEsphomeAction(legacyMedia, null, { kind: 'set_value', value: 50 }).ok).toBe(true);
  });
});
