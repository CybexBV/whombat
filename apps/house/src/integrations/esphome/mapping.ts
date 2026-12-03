// Pure mapping between ESPHome native API descriptors/states/commands and Whombat's house model.
import {
  type HouseCapabilityKind,
  type HouseCapabilityState,
  type HouseCoverState,
  type HouseLockState,
  type HouseRgb,
  isReadingThatMatters,
} from '@whombat/core';
import type { NativeCapability, NativeDevice } from '../integration.js';
import {
  AlarmControlPanelState,
  ClimateAction,
  ClimateFeature,
  ClimateMode,
  CoverOperation,
  type DeviceInfoResponseMsg,
  EntityCategory,
  type EsphomeEntity,
  type EsphomeStateMessage,
  type LightEntity,
  LockState,
  type MediaPlayerEntity,
  MediaPlayerFeature,
  MediaPlayerState,
  TemperatureUnit,
  ValveOperation,
} from './messages.js';

const ENERGY_DEVICE_CLASSES = new Set(['power', 'energy', 'apparent_power', 'reactive_power']);
const CONTACT_BINARY_CLASSES = new Set(['door', 'garage_door', 'window', 'opening', 'lock']);

const COLOR_CAP_BRIGHTNESS = 1 << 1;
const COLOR_CAP_COLOR_TEMP = 1 << 3;
const COLOR_CAP_COLD_WARM_WHITE = 1 << 4;
const COLOR_CAP_RGB = 1 << 5;

/** Normalises a MAC address into lowercase hex without separators (`aabbccddeeff`). */
export function normalizeMac(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^0-9a-f]/g, '');
}

/** Stable Whombat device key for an ESPHome node. */
export function deviceKeyForNode(mac: string, fallbackName: string): string {
  const norm = normalizeMac(mac);
  if (norm.length >= 6) return `esphome:${norm}`;
  const clean = fallbackName.trim().toLowerCase().replace(/\s+/g, '_');
  return `esphome:${clean || 'node'}`;
}

/**
 * Stable capability key within an ESPHome instance.
 * ESPHome's `api.proto` guarantees `key` uniqueness only within `(platform, device_id)`.
 */
export function capabilityKeyFor(entity: { type: string; key: number; deviceId: number }): string {
  const ukey = entity.key >>> 0;
  return entity.deviceId ? `${entity.type}:${entity.deviceId}:${ukey}` : `${entity.type}:${ukey}`;
}

export function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

function roundDecimals(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return value;
  const d = Math.min(6, Math.max(0, Math.trunc(decimals)));
  const factor = 10 ** d;
  return Math.round(value * factor) / factor;
}

function roundByStep(value: number, step: number): number {
  if (!Number.isFinite(value)) return value;
  if (!Number.isFinite(step) || step <= 0) return roundDecimals(value, 3);
  const decimals = Math.min(6, Math.max(0, Math.ceil(-Math.log10(step))));
  return roundDecimals(value, decimals);
}

function entityCategoryString(category: number): string | null {
  if (category === EntityCategory.Config) return 'config';
  if (category === EntityCategory.Diagnostic) return 'diagnostic';
  return null;
}

export function lightCapabilities(entity: LightEntity): {
  supportsBrightness: boolean;
  supportsColorTemp: boolean;
  supportsColor: boolean;
  minColorTempK?: number;
  maxColorTempK?: number;
} {
  const modes = entity.supportedColorModes;
  let supportsBrightness = entity.legacySupportsBrightness;
  let supportsColorTemp = entity.legacySupportsColorTemperature;
  let supportsColor = entity.legacySupportsRgb;
  if (modes.length > 0) {
    supportsBrightness = modes.some((m) => (m & COLOR_CAP_BRIGHTNESS) !== 0);
    supportsColorTemp = modes.some((m) => (m & (COLOR_CAP_COLOR_TEMP | COLOR_CAP_COLD_WARM_WHITE)) !== 0);
    supportsColor = modes.some((m) => (m & COLOR_CAP_RGB) !== 0);
  }
  const minColorTempK =
    entity.maxMireds > 0 && Number.isFinite(entity.maxMireds)
      ? Math.round(1_000_000 / entity.maxMireds)
      : undefined;
  const maxColorTempK =
    entity.minMireds > 0 && Number.isFinite(entity.minMireds)
      ? Math.round(1_000_000 / entity.minMireds)
      : undefined;
  return {
    supportsBrightness,
    supportsColorTemp,
    supportsColor,
    ...(minColorTempK !== undefined ? { minColorTempK } : {}),
    ...(maxColorTempK !== undefined ? { maxColorTempK } : {}),
  };
}

export function effectiveMediaPlayerFeatures(entity: MediaPlayerEntity): number {
  if (entity.featureFlags !== 0) {
    return entity.featureFlags | (entity.supportsPause ? MediaPlayerFeature.Pause : 0);
  }
  return (
    MediaPlayerFeature.Play |
    MediaPlayerFeature.Stop |
    MediaPlayerFeature.VolumeSet |
    MediaPlayerFeature.VolumeMute |
    (entity.supportsPause ? MediaPlayerFeature.Pause : 0)
  );
}

const CLIMATE_MODE_TO_NAME: Readonly<Record<number, string>> = {
  [ClimateMode.Off]: 'off',
  [ClimateMode.HeatCool]: 'heat_cool',
  [ClimateMode.Cool]: 'cool',
  [ClimateMode.Heat]: 'heat',
  [ClimateMode.FanOnly]: 'fan_only',
  [ClimateMode.Dry]: 'dry',
  [ClimateMode.Auto]: 'auto',
};

export const CLIMATE_NAME_TO_MODE: Readonly<Record<string, number>> = {
  off: ClimateMode.Off,
  heat_cool: ClimateMode.HeatCool,
  cool: ClimateMode.Cool,
  heat: ClimateMode.Heat,
  fan_only: ClimateMode.FanOnly,
  dry: ClimateMode.Dry,
  auto: ClimateMode.Auto,
};

const CLIMATE_ACTION_TO_NAME: Readonly<Record<number, string>> = {
  [ClimateAction.Off]: 'off',
  [ClimateAction.Cooling]: 'cooling',
  [ClimateAction.Heating]: 'heating',
  [ClimateAction.Idle]: 'idle',
  [ClimateAction.Drying]: 'drying',
  [ClimateAction.Fan]: 'fan',
  [ClimateAction.Defrosting]: 'defrosting',
};

const LOCK_STATE_TO_NAME: Readonly<Record<number, HouseLockState>> = {
  [LockState.None]: 'unknown',
  [LockState.Locked]: 'locked',
  [LockState.Unlocked]: 'unlocked',
  [LockState.Jammed]: 'jammed',
  [LockState.Locking]: 'locking',
  [LockState.Unlocking]: 'unlocking',
  [LockState.Opening]: 'unlocking',
  [LockState.Open]: 'unlocked',
};

const ALARM_STATE_TO_NAME: Readonly<Record<number, string>> = {
  [AlarmControlPanelState.Disarmed]: 'disarmed',
  [AlarmControlPanelState.ArmedHome]: 'armed_home',
  [AlarmControlPanelState.ArmedAway]: 'armed_away',
  [AlarmControlPanelState.ArmedNight]: 'armed_night',
  [AlarmControlPanelState.ArmedVacation]: 'armed_vacation',
  [AlarmControlPanelState.ArmedCustomBypass]: 'armed_custom_bypass',
  [AlarmControlPanelState.Pending]: 'pending',
  [AlarmControlPanelState.Arming]: 'arming',
  [AlarmControlPanelState.Disarming]: 'disarming',
  [AlarmControlPanelState.Triggered]: 'triggered',
};

const MEDIA_STATE_TO_NAME: Readonly<Record<number, string>> = {
  [MediaPlayerState.None]: 'idle',
  [MediaPlayerState.Idle]: 'idle',
  [MediaPlayerState.Playing]: 'playing',
  [MediaPlayerState.Paused]: 'paused',
  [MediaPlayerState.Announcing]: 'announcing',
  [MediaPlayerState.Off]: 'off',
  [MediaPlayerState.On]: 'on',
};

function mapEntityToCapability(entity: EsphomeEntity, apiMinor: number): NativeCapability {
  const key = capabilityKeyFor(entity);
  const name = (entity.name.trim() || entity.objectId.trim() || `${entity.type} ${entity.key >>> 0}`).slice(
    0,
    120,
  );
  const category = entityCategoryString(entity.entityCategory);
  const disabledBy = entity.disabledByDefault ? 'integration' : null;

  const computeMatter = (kind: HouseCapabilityKind, deviceClass: string | null): boolean =>
    isReadingThatMatters({
      kind,
      entityCategory: category,
      disabledBy,
      deviceClass,
    });

  switch (entity.type) {
    case 'light': {
      const lc = lightCapabilities(entity);
      return {
        key,
        kind: 'light',
        name,
        readOnly: false,
        meta: {
          haDomain: 'light',
          ...lc,
          matter: computeMatter('light', null),
        },
      };
    }
    case 'switch': {
      const dc = entity.deviceClass.trim().toLowerCase() || null;
      return {
        key,
        kind: 'switch',
        name,
        readOnly: false,
        meta: {
          haDomain: 'switch',
          deviceClass: dc,
          matter: computeMatter('switch', dc),
        },
      };
    }
    case 'fan': {
      const hasSpeed = entity.supportsSpeed && entity.supportedSpeedCount > 0;
      return {
        key,
        kind: 'fan',
        name,
        readOnly: false,
        meta: {
          haDomain: 'fan',
          unit: hasSpeed ? '%' : null,
          min: hasSpeed ? 0 : null,
          max: hasSpeed ? 100 : null,
          step: hasSpeed ? roundDecimals(100 / entity.supportedSpeedCount, 1) : null,
          ...(entity.supportedPresetModes.length > 0
            ? { options: entity.supportedPresetModes.slice(0, 64) }
            : {}),
          matter: computeMatter('fan', null),
        },
      };
    }
    case 'cover': {
      const dc = entity.deviceClass.trim().toLowerCase() || null;
      const supportsStop = entity.supportsStop || apiMinor < 9;
      return {
        key,
        kind: 'cover',
        name,
        readOnly: false,
        meta: {
          haDomain: 'cover',
          deviceClass: dc,
          supportsPosition: entity.supportsPosition,
          supportsTilt: entity.supportsTilt,
          supportsStop,
          matter: computeMatter('cover', dc),
        },
      };
    }
    case 'climate': {
      const unit = entity.temperatureUnit === TemperatureUnit.Fahrenheit ? '°F' : '°C';
      const modes = entity.supportedModes
        .map((m) => CLIMATE_MODE_TO_NAME[m])
        .filter((m): m is string => Boolean(m));
      const min =
        entity.visualMinTemperature !== null && Number.isFinite(entity.visualMinTemperature)
          ? roundDecimals(entity.visualMinTemperature, 1)
          : null;
      const max =
        entity.visualMaxTemperature !== null && Number.isFinite(entity.visualMaxTemperature)
          ? roundDecimals(entity.visualMaxTemperature, 1)
          : null;
      const step =
        entity.visualTargetTemperatureStep !== null &&
        Number.isFinite(entity.visualTargetTemperatureStep) &&
        entity.visualTargetTemperatureStep > 0
          ? roundDecimals(entity.visualTargetTemperatureStep, 2)
          : null;
      return {
        key,
        kind: 'climate',
        name,
        readOnly: false,
        meta: {
          haDomain: 'climate',
          unit,
          min,
          max,
          step,
          ...(modes.length > 0 ? { hvacModes: modes } : {}),
          matter: computeMatter('climate', null),
        },
      };
    }
    case 'lock': {
      const needsCode = entity.requiresCode || entity.codeFormat.trim().length > 0;
      return {
        key,
        kind: 'lock',
        name,
        readOnly: needsCode,
        meta: {
          haDomain: 'lock',
          doorKind: 'lock',
          needsCode,
          matter: computeMatter('lock', null),
        },
      };
    }
    case 'valve': {
      const dc = entity.deviceClass.trim().toLowerCase() || null;
      return {
        key,
        kind: 'valve',
        name,
        readOnly: false,
        meta: {
          haDomain: 'valve',
          deviceClass: dc,
          supportsPosition: entity.supportsPosition,
          supportsStop: entity.supportsStop,
          matter: computeMatter('valve', dc),
        },
      };
    }
    case 'sensor': {
      const dc = entity.deviceClass.trim().toLowerCase() || null;
      const unit = entity.unitOfMeasurement.trim() || null;
      const kind: HouseCapabilityKind = dc && ENERGY_DEVICE_CLASSES.has(dc) ? 'energy' : 'sensor';
      return {
        key,
        kind,
        name,
        readOnly: true,
        meta: {
          haDomain: 'sensor',
          deviceClass: dc,
          unit,
          matter: computeMatter(kind, dc),
        },
      };
    }
    case 'binary_sensor': {
      const dc = entity.deviceClass.trim().toLowerCase() || null;
      const isContact = Boolean(dc && CONTACT_BINARY_CLASSES.has(dc));
      return {
        key,
        kind: 'binary',
        name,
        readOnly: true,
        meta: {
          haDomain: 'binary_sensor',
          deviceClass: dc,
          ...(isContact ? { isContact: true } : {}),
          matter: computeMatter('binary', dc),
        },
      };
    }
    case 'text_sensor': {
      const dc = entity.deviceClass.trim().toLowerCase() || null;
      return {
        key,
        kind: 'sensor',
        name,
        readOnly: true,
        meta: {
          haDomain: 'text_sensor',
          deviceClass: dc,
          matter: computeMatter('sensor', dc),
        },
      };
    }
    case 'button': {
      const dc = entity.deviceClass.trim().toLowerCase() || null;
      return {
        key,
        kind: 'button',
        name,
        readOnly: false,
        meta: {
          haDomain: 'button',
          deviceClass: dc,
          matter: computeMatter('button', dc),
        },
      };
    }
    case 'number': {
      const dc = entity.deviceClass.trim().toLowerCase() || null;
      const unit = entity.unitOfMeasurement.trim() || null;
      return {
        key,
        kind: 'button',
        name,
        readOnly: false,
        meta: {
          haDomain: 'number',
          deviceClass: dc,
          unit,
          min: Number.isFinite(entity.minValue) ? roundDecimals(entity.minValue, 3) : null,
          max: Number.isFinite(entity.maxValue) ? roundDecimals(entity.maxValue, 3) : null,
          step: Number.isFinite(entity.step) && entity.step > 0 ? roundDecimals(entity.step, 3) : null,
          matter: computeMatter('button', dc),
        },
      };
    }
    case 'select': {
      return {
        key,
        kind: 'button',
        name,
        readOnly: false,
        meta: {
          haDomain: 'select',
          options: entity.options.slice(0, 64),
          matter: computeMatter('button', null),
        },
      };
    }
    case 'alarm_control_panel': {
      const needsCode = entity.requiresCode;
      return {
        key,
        kind: 'alarm',
        name,
        readOnly: needsCode,
        meta: {
          haDomain: 'alarm_control_panel',
          doorKind: 'alarm',
          needsCode,
          matter: computeMatter('alarm', null),
        },
      };
    }
    case 'media_player': {
      return {
        key,
        kind: 'media',
        name,
        readOnly: false,
        meta: {
          haDomain: 'media_player',
          unit: '%',
          min: 0,
          max: 100,
          step: 1,
          matter: computeMatter('media', null),
        },
      };
    }
    case 'event': {
      const dc = entity.deviceClass.trim().toLowerCase() || null;
      return {
        key,
        kind: 'button',
        name,
        readOnly: true,
        meta: {
          haDomain: 'event',
          deviceClass: dc,
          ...(entity.eventTypes.length > 0 ? { options: entity.eventTypes.slice(0, 64) } : {}),
          matter: computeMatter('button', dc),
        },
      };
    }
    case 'camera': {
      return {
        key,
        kind: 'camera',
        name,
        readOnly: true,
        meta: {
          haDomain: 'camera',
          matter: computeMatter('camera', null),
        },
      };
    }
  }
}

/** Maps one ESPHome node (`DeviceInfoResponse`) and its entities into a single Whombat `NativeDevice`. */
export function mapEsphomeDevice(
  deviceInfo: DeviceInfoResponseMsg,
  entities: readonly EsphomeEntity[],
  fallbackName: string,
  apiMinor = 14,
): NativeDevice {
  const capabilities = entities.map((e, index) => ({
    cap: mapEntityToCapability(e, apiMinor),
    index,
  }));

  // Order primary controls, primary readings, then More-detail (config/diagnostic/secondary) items.
  const rank = (c: NativeCapability): number => {
    const reading = c.kind === 'sensor' || c.kind === 'binary' || c.kind === 'energy';
    const secondary = c.meta.matter === false;
    if (!secondary && !reading) return 0;
    if (!secondary && reading) return 1;
    if (secondary && !reading) return 2;
    return 3;
  };
  capabilities.sort((a, b) => rank(a.cap) - rank(b.cap) || a.index - b.index);

  const areaName = deviceInfo.area?.name.trim() || deviceInfo.suggestedArea.trim() || null;
  const displayName = (
    deviceInfo.friendlyName.trim() ||
    deviceInfo.name.trim() ||
    fallbackName.trim() ||
    'ESPHome device'
  ).slice(0, 120);

  return {
    key: deviceKeyForNode(deviceInfo.macAddress, deviceInfo.name || fallbackName),
    name: displayName,
    manufacturer: deviceInfo.manufacturer.trim().slice(0, 120) || null,
    model: (deviceInfo.model.trim() || deviceInfo.projectName.trim()).slice(0, 120) || null,
    suggestedRoom: areaName ? areaName.slice(0, 80) : null,
    capabilities: capabilities.map((item) => item.cap),
  };
}

/** Translates a live ESPHome state message into Whombat's `HouseCapabilityState`. */
export function mapEsphomeState(
  entity: EsphomeEntity,
  msg: EsphomeStateMessage,
  nowIso: string,
): HouseCapabilityState | null {
  const base: HouseCapabilityState = {
    available: true,
    stale: false,
    lastChanged: nowIso,
  };

  if (entity.type === 'light' && msg.type === 'light') {
    const lc = lightCapabilities(entity);
    const state: HouseCapabilityState = { ...base, on: msg.state };
    if (lc.supportsBrightness) {
      state.brightness = Math.round(clamp01(msg.brightness) * 100);
    }
    if (lc.supportsColorTemp) {
      if (msg.colorTemperature > 0 && Number.isFinite(msg.colorTemperature)) {
        state.colorTempK = Math.round(1_000_000 / msg.colorTemperature);
      } else if (
        msg.coldWhite + msg.warmWhite > 0 &&
        entity.minMireds > 0 &&
        entity.maxMireds > entity.minMireds
      ) {
        const ratio = clamp01(msg.warmWhite / (msg.coldWhite + msg.warmWhite));
        const mireds = entity.minMireds + ratio * (entity.maxMireds - entity.minMireds);
        state.colorTempK = Math.round(1_000_000 / mireds);
      }
    }
    if (lc.supportsColor && (msg.colorMode === 0 || (msg.colorMode & COLOR_CAP_RGB) !== 0)) {
      state.rgb = [
        Math.round(clamp01(msg.red) * 255),
        Math.round(clamp01(msg.green) * 255),
        Math.round(clamp01(msg.blue) * 255),
      ] as HouseRgb;
    }
    return state;
  }

  if (entity.type === 'switch' && msg.type === 'switch') {
    if (msg.missingState) return { ...base, available: false, on: null };
    return { ...base, on: msg.state };
  }

  if (entity.type === 'fan' && msg.type === 'fan') {
    const state: HouseCapabilityState = { ...base, on: msg.state };
    if (entity.supportsSpeed && entity.supportedSpeedCount > 0) {
      const level = Math.min(entity.supportedSpeedCount, Math.max(0, msg.speedLevel));
      state.value = msg.state ? Math.round((level / entity.supportedSpeedCount) * 100) : 0;
      state.unit = '%';
    } else if (msg.presetMode) {
      state.value = msg.presetMode.slice(0, 200);
    }
    return state;
  }

  if (entity.type === 'cover' && msg.type === 'cover') {
    const pos = msg.hasPosition ? clamp01(msg.position) : msg.legacyState === 1 ? 0 : 1;
    let coverState: HouseCoverState;
    if (msg.currentOperation === CoverOperation.IsOpening) coverState = 'opening';
    else if (msg.currentOperation === CoverOperation.IsClosing) coverState = 'closing';
    else if (pos <= 0) coverState = 'closed';
    else coverState = 'open';
    const state: HouseCapabilityState = { ...base, coverState };
    if (entity.supportsPosition) state.position = Math.round(pos * 100);
    if (entity.supportsTilt) state.tilt = Math.round(clamp01(msg.tilt) * 100);
    return state;
  }

  if (entity.type === 'climate' && msg.type === 'climate') {
    if (msg.missingState) return { ...base, available: false };
    const hvacMode = CLIMATE_MODE_TO_NAME[msg.mode] ?? 'off';
    const state: HouseCapabilityState = {
      ...base,
      hvacMode,
      on: msg.mode !== ClimateMode.Off,
    };
    if (msg.hasCurrentTemperature && Number.isFinite(msg.currentTemperature)) {
      state.temperature = roundDecimals(msg.currentTemperature, 1);
    }
    if (msg.hasTargetTemperature && Number.isFinite(msg.targetTemperature)) {
      state.targetTemp = roundDecimals(msg.targetTemperature, 1);
    }
    const supportsAction =
      entity.supportsAction || (entity.featureFlags & ClimateFeature.SupportsAction) !== 0;
    if (supportsAction && CLIMATE_ACTION_TO_NAME[msg.action]) {
      state.hvacAction = CLIMATE_ACTION_TO_NAME[msg.action];
    }
    return state;
  }

  if (entity.type === 'lock' && msg.type === 'lock') {
    return { ...base, lockState: LOCK_STATE_TO_NAME[msg.state] ?? 'unknown' };
  }

  if (entity.type === 'valve' && msg.type === 'valve') {
    const pos = clamp01(msg.position);
    const coverState: HouseCoverState =
      msg.currentOperation === ValveOperation.IsOpening
        ? 'opening'
        : msg.currentOperation === ValveOperation.IsClosing
          ? 'closing'
          : pos <= 0
            ? 'closed'
            : 'open';
    const state: HouseCapabilityState = {
      ...base,
      on: pos > 0,
      coverState,
    };
    if (entity.supportsPosition) state.position = Math.round(pos * 100);
    return state;
  }

  if (entity.type === 'sensor' && msg.type === 'sensor') {
    const unit = entity.unitOfMeasurement.trim() || null;
    if (msg.missingState || !Number.isFinite(msg.state)) {
      return { ...base, available: false, value: null, ...(unit ? { unit } : {}) };
    }
    const val = roundDecimals(msg.state, entity.accuracyDecimals);
    const dc = entity.deviceClass.trim().toLowerCase();
    const state: HouseCapabilityState = {
      ...base,
      value: val,
      ...(unit ? { unit } : {}),
    };
    if (dc === 'temperature') state.temperature = val;
    if (ENERGY_DEVICE_CLASSES.has(dc)) {
      if (dc === 'power' || unit === 'W' || unit === 'kW') {
        const watts = unit === 'kW' ? Math.round(val * 1000) : Math.round(val);
        state.powerW = watts;
        state.direction = watts > 15 ? 'import' : watts < -15 ? 'export' : 'idle';
      } else if (dc === 'energy' || unit === 'kWh' || unit === 'Wh') {
        state.energyKwh = unit === 'Wh' ? val / 1000 : val;
      }
    }
    return state;
  }

  if (entity.type === 'binary_sensor' && msg.type === 'binary_sensor') {
    if (msg.missingState) return { ...base, available: false, on: null, value: null };
    const dc = entity.deviceClass.trim().toLowerCase();
    const isContact = CONTACT_BINARY_CLASSES.has(dc);
    return {
      ...base,
      on: msg.state,
      value: msg.state,
      ...(isContact ? { contactOpen: msg.state } : {}),
    };
  }

  if (entity.type === 'text_sensor' && msg.type === 'text_sensor') {
    if (msg.missingState) return { ...base, available: false, value: null };
    return { ...base, value: msg.state.slice(0, 200) };
  }

  if (entity.type === 'number' && msg.type === 'number') {
    const unit = entity.unitOfMeasurement.trim() || null;
    if (msg.missingState || !Number.isFinite(msg.state)) {
      return { ...base, available: false, value: null, ...(unit ? { unit } : {}) };
    }
    return {
      ...base,
      value: roundByStep(msg.state, entity.step),
      ...(unit ? { unit } : {}),
    };
  }

  if (entity.type === 'select' && msg.type === 'select') {
    if (msg.missingState) return { ...base, available: false, value: null };
    return { ...base, value: msg.state.slice(0, 200) };
  }

  if (entity.type === 'alarm_control_panel' && msg.type === 'alarm_control_panel') {
    return { ...base, alarmState: ALARM_STATE_TO_NAME[msg.state] ?? 'disarmed' };
  }

  if (entity.type === 'media_player' && msg.type === 'media_player') {
    const mediaState = MEDIA_STATE_TO_NAME[msg.state] ?? 'idle';
    return {
      ...base,
      mediaState,
      on: mediaState !== 'off',
      value: Math.round(clamp01(msg.volume) * 100),
      unit: '%',
    };
  }

  if (entity.type === 'event' && msg.type === 'event') {
    return {
      ...base,
      lastPressedAt: nowIso,
      value: msg.eventType.slice(0, 200) || null,
    };
  }

  return null;
}

export { type PlannedCommand, planEsphomeAction } from './actions.js';

/** Sniffs camera still image format from magic bytes (ESPHome esp32_camera streams JPEG by default). */
export function detectImageContentType(bytes: Uint8Array): string {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return 'image/png';
  }
  return 'image/jpeg';
}
