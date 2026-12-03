// Pure mapping between zigbee-herdsman-converters `exposes` / state dictionaries and Whombat's house model.
// Aligns device classes, capability kinds, units, states, cover polarity (100 = open), door locks, and the
// 1-4 primary readings cap (`matter: true`) with `apps/server/src/house/ha-mapper.ts` and `@whombat/core`.
import type { HouseCapabilityMeta } from '@whombat/core';
import type {
  Binary as ZhcBinary,
  Climate as ZhcClimate,
  Cover as ZhcCover,
  Definition as ZhcDefinition,
  Enum as ZhcEnum,
  Expose as ZhcExpose,
  Fan as ZhcFan,
  Feature as ZhcFeature,
  Light as ZhcLight,
  Lock as ZhcLock,
  Numeric as ZhcNumeric,
  Switch as ZhcSwitch,
} from 'zigbee-herdsman-converters';
import type { NativeCapability, NativeDevice } from '../integration.js';
import { normalizeIeeeAddr } from './backup.js';
import { miredsToKelvin } from './state-actions.js';

export {
  type ActionPayloadResult,
  buildCapabilityState,
  buildZigbeeActionPayload,
  hsToRgb,
  kelvinToMireds,
  miredsToKelvin,
  xyToRgb,
} from './state-actions.js';

const ACCESS_SET = 0b010;
const MAX_MATTER_READINGS = 4;

export const COORDINATOR_PERMIT_JOIN_KEY = 'permit_join';
export const COORDINATOR_PAIRING_OPEN_KEY = 'pairing_open';

export interface CapabilityBinding {
  capability: NativeCapability;
  exposeType: ZhcExpose['type'] | 'coordinator_permit_join' | 'coordinator_pairing_open';
  endpointName?: string;
  properties: string[];
  featureProps: {
    state?: string;
    brightness?: string;
    colorTemp?: string;
    color?: string;
    position?: string;
    tilt?: string;
    localTemp?: string;
    setpoint?: string;
    systemMode?: string;
    runningState?: string;
    lockState?: string;
    speed?: string;
    fanMode?: string;
    value?: string;
  };
  binaryOn?: string | boolean;
  binaryOff?: string | boolean;
  minMireds?: number;
  maxMireds?: number;
  valueMin?: number;
  valueMax?: number;
  isAction?: boolean;
  readingPriority?: number;
}

export interface MappedZigbeeDevice {
  device: NativeDevice;
  bindings: Map<string, CapabilityBinding>;
}

// ---------------------------------------------------------------------------------------------------------------
// Expose classification helpers
// ---------------------------------------------------------------------------------------------------------------

function humanizeName(raw: string): string {
  const spaced = raw.replace(/[_-]+/g, ' ').trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : raw;
}

function labelForExpose(
  expose: { label?: string; name?: string; property?: string; endpoint?: string },
  fallback: string,
): string {
  const base = (expose.label || expose.name || expose.property || fallback).trim();
  const pretty = base.includes('_') ? humanizeName(base) : base;
  if (expose.endpoint && !pretty.toLowerCase().includes(expose.endpoint.toLowerCase())) {
    return `${pretty} (${expose.endpoint})`.slice(0, 120);
  }
  return pretty.slice(0, 120);
}

const BINARY_SENSOR_MAP: Record<string, { deviceClass: string; priority?: number }> = {
  water_leak: { deviceClass: 'moisture', priority: 1 },
  water: { deviceClass: 'moisture', priority: 1 },
  smoke: { deviceClass: 'smoke', priority: 1 },
  carbon_monoxide: { deviceClass: 'carbon_monoxide', priority: 1 },
  gas: { deviceClass: 'gas', priority: 1 },
  sos: { deviceClass: 'safety', priority: 1 },
  contact: { deviceClass: 'opening', priority: 2 },
  window_open: { deviceClass: 'window', priority: 2 },
  occupancy: { deviceClass: 'occupancy', priority: 2 },
  presence: { deviceClass: 'presence', priority: 2 },
  motion: { deviceClass: 'motion', priority: 2 },
  vibration: { deviceClass: 'vibration', priority: 2 },
  moving: { deviceClass: 'vibration', priority: 2 },
  rain: { deviceClass: 'moisture', priority: 3 },
  noise_detected: { deviceClass: 'sound', priority: 3 },
  consumer_connected: { deviceClass: 'plug' },
  battery_low: { deviceClass: 'battery' },
  tamper: { deviceClass: 'tamper' },
};

const NUMERIC_SENSOR_MAP: Record<
  string,
  { kind: 'sensor' | 'energy'; deviceClass: string; defaultUnit?: string; priority?: number }
> = {
  temperature: { kind: 'sensor', deviceClass: 'temperature', defaultUnit: '°C', priority: 2 },
  local_temperature: { kind: 'sensor', deviceClass: 'temperature', defaultUnit: '°C', priority: 2 },
  humidity: { kind: 'sensor', deviceClass: 'humidity', defaultUnit: '%', priority: 2 },
  illuminance: { kind: 'sensor', deviceClass: 'illuminance', defaultUnit: 'lx', priority: 2 },
  co2: { kind: 'sensor', deviceClass: 'carbon_dioxide', defaultUnit: 'ppm', priority: 2 },
  eco2: { kind: 'sensor', deviceClass: 'carbon_dioxide', defaultUnit: 'ppm', priority: 2 },
  co: { kind: 'sensor', deviceClass: 'carbon_monoxide', defaultUnit: 'ppm', priority: 2 },
  pm25: { kind: 'sensor', deviceClass: 'pm25', defaultUnit: 'µg/m³', priority: 2 },
  aqi: { kind: 'sensor', deviceClass: 'aqi', priority: 2 },
  power: { kind: 'energy', deviceClass: 'power', defaultUnit: 'W', priority: 3 },
  power_phase_b: { kind: 'energy', deviceClass: 'power', defaultUnit: 'W' },
  power_phase_c: { kind: 'energy', deviceClass: 'power', defaultUnit: 'W' },
  power_apparent: { kind: 'energy', deviceClass: 'apparent_power', defaultUnit: 'VA' },
  power_apparent_phase_b: { kind: 'energy', deviceClass: 'apparent_power', defaultUnit: 'VA' },
  power_apparent_phase_c: { kind: 'energy', deviceClass: 'apparent_power', defaultUnit: 'VA' },
  power_reactive: { kind: 'energy', deviceClass: 'reactive_power', defaultUnit: 'VAR' },
  power_reactive_phase_b: { kind: 'energy', deviceClass: 'reactive_power', defaultUnit: 'VAR' },
  power_reactive_phase_c: { kind: 'energy', deviceClass: 'reactive_power', defaultUnit: 'VAR' },
  energy: { kind: 'energy', deviceClass: 'energy', defaultUnit: 'kWh', priority: 3 },
  energy_produced: { kind: 'energy', deviceClass: 'energy', defaultUnit: 'kWh', priority: 3 },
  produced_energy: { kind: 'energy', deviceClass: 'energy', defaultUnit: 'kWh', priority: 3 },
  pressure: { kind: 'sensor', deviceClass: 'pressure', defaultUnit: 'hPa', priority: 3 },
  soil_moisture: { kind: 'sensor', deviceClass: 'moisture', defaultUnit: '%', priority: 3 },
  pm10: { kind: 'sensor', deviceClass: 'pm10', defaultUnit: 'µg/m³', priority: 3 },
  pm1: { kind: 'sensor', deviceClass: 'pm1', defaultUnit: 'µg/m³', priority: 3 },
  voc: { kind: 'sensor', deviceClass: 'volatile_organic_compounds', defaultUnit: 'µg/m³', priority: 3 },
  noise: { kind: 'sensor', deviceClass: 'sound_pressure', defaultUnit: 'dBA', priority: 3 },
  battery: { kind: 'sensor', deviceClass: 'battery', defaultUnit: '%', priority: 4 },
  voltage: { kind: 'sensor', deviceClass: 'voltage', defaultUnit: 'V' },
  voltage_phase_b: { kind: 'sensor', deviceClass: 'voltage', defaultUnit: 'V' },
  voltage_phase_c: { kind: 'sensor', deviceClass: 'voltage', defaultUnit: 'V' },
  current: { kind: 'sensor', deviceClass: 'current', defaultUnit: 'A' },
  current_phase_b: { kind: 'sensor', deviceClass: 'current', defaultUnit: 'A' },
  current_phase_c: { kind: 'sensor', deviceClass: 'current', defaultUnit: 'A' },
  ac_frequency: { kind: 'sensor', deviceClass: 'frequency', defaultUnit: 'Hz' },
  device_temperature: { kind: 'sensor', deviceClass: 'temperature', defaultUnit: '°C' },
  cpu_temperature: { kind: 'sensor', deviceClass: 'temperature', defaultUnit: '°C' },
  illuminance_raw: { kind: 'sensor', deviceClass: 'illuminance' },
};

const CONFIG_SWITCH_NAMES = new Set([
  'auto_lock',
  'away_mode',
  'window_detection',
  'valve_detection',
  'child_lock',
  'button_lock',
  'eco_mode',
  'open_window',
]);

function isExplicitSmartPlug(expose: ZhcSwitch, description: string): boolean {
  if (expose.homeassistant?.deviceClass === 'outlet') return true;
  if (expose.category === 'config' || expose.category === 'diagnostic') return false;
  if (/\b(door|gate|garage|lock|relay|in-wall|switch\s+module)\b/i.test(description)) return false;
  return /\b(smart\s+)?(plug|outlet|wall\s+plug|power\s+plug|socket\s+plug)\b/i.test(description);
}

function inferCoverDeviceClass(expose: ZhcCover, description: string): string | null {
  if (expose.homeassistant?.deviceClass) return expose.homeassistant.deviceClass;
  const d = description.toLowerCase();
  if (/\bgarage\b/.test(d)) return 'garage';
  if (/\bgate\b/.test(d)) return 'gate';
  if (/\bcurtain\b/.test(d)) return 'curtain';
  if (/\bshutter\b/.test(d)) return 'shutter';
  if (/\bshade\b/.test(d)) return 'shade';
  if (/\bblind\b/.test(d)) return 'blind';
  if (/\bawning\b/.test(d)) return 'awning';
  return null;
}

function uniqueCapKey(used: Set<string>, preferred: string, fallbackType: string): string {
  const base = preferred.trim() || fallbackType;
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  const typed = `${base}_${fallbackType}`;
  if (!used.has(typed)) {
    used.add(typed);
    return typed;
  }
  let n = 2;
  while (used.has(`${base}_${n}`)) n++;
  const finalKey = `${base}_${n}`;
  used.add(finalKey);
  return finalKey;
}

function findFeature<T extends ZhcFeature>(
  features: readonly ZhcFeature[],
  names: readonly string[],
): T | undefined {
  return features.find((f) => names.includes(f.name)) as T | undefined;
}

/**
 * Resolves a definition's exposes list (handling both static arrays and dynamic functions) and maps it to a
 * Whombat `NativeDevice` plus per-capability bindings for state translation and action execution.
 */
export function mapZigbeeDevice(input: {
  ieeeAddr: string;
  name?: string | null;
  manufacturer?: string | null;
  model?: string | null;
  description?: string | null;
  exposes: readonly ZhcExpose[];
}): MappedZigbeeDevice {
  const deviceKey = normalizeIeeeAddr(input.ieeeAddr);
  const description = input.description ?? '';
  const deviceName = (
    input.name?.trim() ||
    input.description?.trim() ||
    input.model?.trim() ||
    deviceKey
  ).slice(0, 120);
  const usedKeys = new Set<string>();
  const bindingsList: CapabilityBinding[] = [];

  for (const expose of input.exposes) {
    const binding = mapSingleExpose(expose, description, usedKeys);
    if (binding) bindingsList.push(binding);
  }

  // Enforce the 1-4 `matter: true` cap on reading capabilities (sensor / binary / energy), ordered by priority.
  const readingBindings = bindingsList.filter(
    (b) => b.capability.kind === 'sensor' || b.capability.kind === 'binary' || b.capability.kind === 'energy',
  );
  const eligibleReadings = readingBindings
    .map((b, idx) => ({ b, idx }))
    .filter(({ b }) => b.readingPriority !== undefined)
    .sort((a, b) => (a.b.readingPriority ?? 99) - (b.b.readingPriority ?? 99) || a.idx - b.idx);

  const matterWinners = new Set(
    eligibleReadings.slice(0, MAX_MATTER_READINGS).map((e) => e.b.capability.key),
  );
  for (const b of readingBindings) {
    b.capability.meta.matter = matterWinners.has(b.capability.key);
  }

  // If the device only has actions (a physical button/remote) and no primary controls, mark actions matter: true.
  const hasPrimaryControl = bindingsList.some(
    (b) =>
      !b.isAction &&
      b.capability.kind !== 'sensor' &&
      b.capability.kind !== 'binary' &&
      b.capability.kind !== 'energy' &&
      b.capability.meta.matter !== false,
  );
  for (const b of bindingsList) {
    if (b.isAction) {
      b.capability.meta.matter = !hasPrimaryControl;
    }
  }

  // Order capabilities like `ha-mapper.ts`: primary controls, primary readings (by priority), secondary controls, extra readings.
  const indexed = bindingsList.map((b, idx) => ({ b, idx }));
  const capRank = (b: CapabilityBinding): number => {
    const reading =
      b.capability.kind === 'sensor' || b.capability.kind === 'binary' || b.capability.kind === 'energy';
    const secondary = b.capability.meta.matter === false;
    if (!secondary && !reading) return 0;
    if (!secondary && reading) return 1;
    if (secondary && !reading) return 2;
    return 3;
  };
  indexed.sort((x, y) => {
    const rx = capRank(x.b);
    const ry = capRank(y.b);
    if (rx !== ry) return rx - ry;
    if (rx === 1) {
      const px = x.b.readingPriority ?? 99;
      const py = y.b.readingPriority ?? 99;
      if (px !== py) return px - py;
    }
    return x.idx - y.idx;
  });

  const orderedBindings = indexed.map((item) => item.b);
  const bindings = new Map<string, CapabilityBinding>();
  for (const b of orderedBindings) bindings.set(b.capability.key, b);

  return {
    device: {
      key: deviceKey,
      name: deviceName,
      manufacturer: input.manufacturer?.trim().slice(0, 120) || null,
      model: input.model?.trim().slice(0, 120) || null,
      suggestedRoom: null,
      capabilities: orderedBindings.map((b) => b.capability),
    },
    bindings,
  };
}

function mapSingleExpose(
  expose: ZhcExpose,
  description: string,
  usedKeys: Set<string>,
): CapabilityBinding | null {
  switch (expose.type) {
    case 'light':
      return mapLightExpose(expose, usedKeys);
    case 'switch':
      return mapSwitchExpose(expose, description, usedKeys);
    case 'cover':
      return mapCoverExpose(expose, description, usedKeys);
    case 'climate':
      return mapClimateExpose(expose, usedKeys);
    case 'lock':
      return mapLockExpose(expose, usedKeys);
    case 'fan':
      return mapFanExpose(expose, usedKeys);
    case 'binary':
      return mapBinaryExpose(expose, usedKeys);
    case 'numeric':
      return mapNumericExpose(expose, usedKeys);
    case 'enum':
      return mapEnumExpose(expose, usedKeys);
    case 'composite':
      // Siren warning composite maps to owner-only siren switch.
      if (expose.name === 'warning') {
        const key = uniqueCapKey(usedKeys, expose.property, 'switch');
        return {
          capability: {
            key,
            kind: 'switch',
            name: labelForExpose(expose, 'Siren'),
            readOnly: false,
            meta: { haDomain: 'siren', matter: false },
          },
          exposeType: 'composite',
          endpointName: expose.endpoint,
          properties: [expose.property],
          featureProps: { state: expose.property },
        };
      }
      return null;
    case 'list':
    case 'text':
      return null;
  }
}

function mapLightExpose(expose: ZhcLight, usedKeys: Set<string>): CapabilityBinding {
  const features = expose.features ?? [];
  const stateF = findFeature<ZhcBinary>(features, ['state']);
  const brightnessF = findFeature<ZhcNumeric>(features, ['brightness']);
  const colorTempF = findFeature<ZhcNumeric>(features, ['color_temp']);
  const colorF = features.find(
    (f) => f.name === 'color_xy' || f.name === 'color_hs' || f.property === 'color',
  );

  const stateProp = stateF?.property ?? (expose.endpoint ? `state_${expose.endpoint}` : 'state');
  const key = uniqueCapKey(usedKeys, stateProp, 'light');

  const minMireds = colorTempF?.value_min;
  const maxMireds = colorTempF?.value_max;
  const meta: Partial<HouseCapabilityMeta> = {
    supportsBrightness: Boolean(brightnessF),
    supportsColorTemp: Boolean(colorTempF),
    supportsColor: Boolean(colorF),
    ...(maxMireds && maxMireds > 0 ? { minColorTempK: miredsToKelvin(maxMireds) } : {}),
    ...(minMireds && minMireds > 0 ? { maxColorTempK: miredsToKelvin(minMireds) } : {}),
    matter: true,
  };

  const properties = [stateProp, brightnessF?.property, colorTempF?.property, colorF?.property].filter(
    (p): p is string => Boolean(p),
  );

  return {
    capability: {
      key,
      kind: 'light',
      name: labelForExpose({ label: expose.label || 'Light', endpoint: expose.endpoint }, 'Light'),
      readOnly: false,
      meta,
    },
    exposeType: 'light',
    endpointName: expose.endpoint,
    properties,
    featureProps: {
      state: stateProp,
      brightness: brightnessF?.property,
      colorTemp: colorTempF?.property,
      color: colorF?.property,
    },
    binaryOn: stateF?.value_on ?? 'ON',
    binaryOff: stateF?.value_off ?? 'OFF',
    minMireds,
    maxMireds,
  };
}

function mapSwitchExpose(expose: ZhcSwitch, description: string, usedKeys: Set<string>): CapabilityBinding {
  const features = expose.features ?? [];
  const stateF =
    features.find((f): f is ZhcBinary => f.type === 'binary') ?? (features[0] as ZhcBinary | undefined);
  const stateProp =
    stateF?.property ?? expose.property ?? (expose.endpoint ? `state_${expose.endpoint}` : 'state');
  const key = uniqueCapKey(usedKeys, stateProp, 'switch');
  const isConfig =
    expose.category === 'config' ||
    expose.category === 'diagnostic' ||
    (stateF !== undefined && CONFIG_SWITCH_NAMES.has(stateF.name));
  const isValve = expose.homeassistant?.type === 'valve';
  const isSiren = expose.homeassistant?.type === 'siren';
  const isPlug = !isValve && !isSiren && stateF?.name === 'state' && isExplicitSmartPlug(expose, description);
  const access = stateF?.access ?? expose.access ?? ACCESS_SET;
  const readOnly = (access & ACCESS_SET) === 0;

  return {
    capability: {
      key,
      kind: isValve ? 'valve' : 'switch',
      name: labelForExpose(
        {
          label: expose.label || (isPlug ? 'Plug' : isValve ? 'Valve' : stateF?.label || 'Switch'),
          endpoint: expose.endpoint,
        },
        'Switch',
      ),
      readOnly,
      meta: {
        deviceClass: isPlug ? 'outlet' : (expose.homeassistant?.deviceClass ?? null),
        ...(isSiren ? { haDomain: 'siren' } : {}),
        matter: !isConfig && !isSiren,
      },
    },
    exposeType: 'switch',
    endpointName: expose.endpoint,
    properties: [stateProp],
    featureProps: { state: stateProp },
    binaryOn: stateF?.value_on ?? 'ON',
    binaryOff: stateF?.value_off ?? 'OFF',
  };
}

function mapCoverExpose(expose: ZhcCover, description: string, usedKeys: Set<string>): CapabilityBinding {
  const features = expose.features ?? [];
  const stateF = findFeature<ZhcEnum>(features, ['state']);
  const positionF = findFeature<ZhcNumeric>(features, ['position']);
  const tiltF = findFeature<ZhcNumeric>(features, ['tilt']);

  const preferredKey =
    positionF?.property ??
    tiltF?.property ??
    stateF?.property ??
    (expose.endpoint ? `cover_${expose.endpoint}` : 'position');
  const key = uniqueCapKey(usedKeys, preferredKey, 'cover');
  const supportsStop = stateF?.values ? stateF.values.some((v) => String(v).toUpperCase() === 'STOP') : true;

  const properties = [stateF?.property, positionF?.property, tiltF?.property].filter((p): p is string =>
    Boolean(p),
  );

  return {
    capability: {
      key,
      kind: 'cover',
      name: labelForExpose({ label: expose.label || 'Cover', endpoint: expose.endpoint }, 'Cover'),
      readOnly: false,
      meta: {
        deviceClass: inferCoverDeviceClass(expose, description),
        supportsPosition: Boolean(positionF),
        supportsTilt: Boolean(tiltF),
        supportsStop,
        matter: true,
      },
    },
    exposeType: 'cover',
    endpointName: expose.endpoint,
    properties,
    featureProps: {
      state: stateF?.property,
      position: positionF?.property,
      tilt: tiltF?.property,
    },
  };
}

function mapClimateExpose(expose: ZhcClimate, usedKeys: Set<string>): CapabilityBinding {
  const features = expose.features ?? [];
  const localTempF = findFeature<ZhcNumeric>(features, ['local_temperature']);
  const setpointF = findFeature<ZhcNumeric>(features, [
    'occupied_heating_setpoint',
    'current_heating_setpoint',
    'occupied_cooling_setpoint',
  ]);
  const systemModeF = findFeature<ZhcEnum>(features, ['system_mode']);
  const runningStateF = findFeature<ZhcEnum>(features, ['running_state']);

  const preferredKey =
    setpointF?.property ??
    systemModeF?.property ??
    (expose.endpoint ? `climate_${expose.endpoint}` : 'climate');
  const key = uniqueCapKey(usedKeys, preferredKey, 'climate');
  const properties = [
    localTempF?.property,
    setpointF?.property,
    systemModeF?.property,
    runningStateF?.property,
  ].filter((p): p is string => Boolean(p));

  return {
    capability: {
      key,
      kind: 'climate',
      name: labelForExpose({ label: expose.label || 'Thermostat', endpoint: expose.endpoint }, 'Thermostat'),
      readOnly: false,
      meta: {
        unit: setpointF?.unit ?? localTempF?.unit ?? '°C',
        min: setpointF?.value_min ?? null,
        max: setpointF?.value_max ?? null,
        step: setpointF?.value_step ?? 0.5,
        ...(systemModeF?.values ? { hvacModes: systemModeF.values.map(String) } : {}),
        matter: true,
      },
    },
    exposeType: 'climate',
    endpointName: expose.endpoint,
    properties,
    featureProps: {
      localTemp: localTempF?.property,
      setpoint: setpointF?.property,
      systemMode: systemModeF?.property,
      runningState: runningStateF?.property,
    },
    valueMin: setpointF?.value_min,
    valueMax: setpointF?.value_max,
  };
}

function mapLockExpose(expose: ZhcLock, usedKeys: Set<string>): CapabilityBinding {
  const features = expose.features ?? [];
  const stateF = findFeature<ZhcBinary>(features, ['state']);
  const lockStateF = findFeature<ZhcEnum>(features, ['lock_state']);

  const preferredKey =
    lockStateF?.property ?? stateF?.property ?? (expose.endpoint ? `lock_${expose.endpoint}` : 'lock_state');
  const key = uniqueCapKey(usedKeys, preferredKey, 'lock');
  const access = stateF?.access ?? expose.access ?? ACCESS_SET;
  const readOnly = (access & ACCESS_SET) === 0;
  const properties = [stateF?.property, lockStateF?.property].filter((p): p is string => Boolean(p));

  return {
    capability: {
      key,
      kind: 'lock',
      name: labelForExpose({ label: expose.label || 'Lock', endpoint: expose.endpoint }, 'Lock'),
      readOnly,
      meta: {
        deviceClass: 'lock',
        doorKind: 'lock',
        needsCode: false,
        matter: true,
      },
    },
    exposeType: 'lock',
    endpointName: expose.endpoint,
    properties,
    featureProps: {
      state: stateF?.property ?? 'state',
      lockState: lockStateF?.property,
    },
    binaryOn: stateF?.value_on ?? 'LOCK',
    binaryOff: stateF?.value_off ?? 'UNLOCK',
  };
}

function mapFanExpose(expose: ZhcFan, usedKeys: Set<string>): CapabilityBinding {
  const features = expose.features ?? [];
  const stateF = findFeature<ZhcBinary>(features, ['state', 'fan_state']);
  const speedF = findFeature<ZhcNumeric>(features, ['speed']);
  const modeF = findFeature<ZhcEnum>(features, ['mode', 'fan_mode']);

  const preferredKey =
    stateF?.property ??
    modeF?.property ??
    speedF?.property ??
    (expose.endpoint ? `fan_${expose.endpoint}` : 'fan_state');
  const key = uniqueCapKey(usedKeys, preferredKey, 'fan');
  const properties = [stateF?.property, speedF?.property, modeF?.property].filter((p): p is string =>
    Boolean(p),
  );

  return {
    capability: {
      key,
      kind: 'fan',
      name: labelForExpose({ label: expose.label || 'Fan', endpoint: expose.endpoint }, 'Fan'),
      readOnly: false,
      meta: {
        min: speedF?.value_min ?? null,
        max: speedF?.value_max ?? null,
        ...(modeF?.values ? { options: modeF.values.map(String) } : {}),
        matter: true,
      },
    },
    exposeType: 'fan',
    endpointName: expose.endpoint,
    properties,
    featureProps: {
      state: stateF?.property,
      speed: speedF?.property,
      fanMode: modeF?.property,
    },
    binaryOn: stateF?.value_on ?? 'ON',
    binaryOff: stateF?.value_off ?? 'OFF',
    valueMin: speedF?.value_min,
    valueMax: speedF?.value_max,
  };
}

function mapBinaryExpose(expose: ZhcBinary, usedKeys: Set<string>): CapabilityBinding {
  const writable = (expose.access & ACCESS_SET) !== 0;
  const key = uniqueCapKey(usedKeys, expose.property, 'binary');

  if (
    writable &&
    (expose.name === 'valve_switch' ||
      expose.homeassistant?.type === 'valve' ||
      (expose.name === 'state' && expose.value_on === 'OPEN'))
  ) {
    return {
      capability: {
        key,
        kind: 'valve',
        name: labelForExpose(expose, 'Valve'),
        readOnly: false,
        meta: { matter: true },
      },
      exposeType: 'binary',
      endpointName: expose.endpoint,
      properties: [expose.property],
      featureProps: { state: expose.property },
      binaryOn: expose.value_on,
      binaryOff: expose.value_off,
    };
  }

  if (writable) {
    const isConfig =
      expose.category === 'config' ||
      expose.category === 'diagnostic' ||
      CONFIG_SWITCH_NAMES.has(expose.name);
    return {
      capability: {
        key,
        kind: 'switch',
        name: labelForExpose(expose, expose.name),
        readOnly: false,
        meta: {
          deviceClass: expose.homeassistant?.deviceClass ?? null,
          matter: !isConfig,
        },
      },
      exposeType: 'binary',
      endpointName: expose.endpoint,
      properties: [expose.property],
      featureProps: { state: expose.property },
      binaryOn: expose.value_on,
      binaryOff: expose.value_off,
    };
  }

  const mapped = BINARY_SENSOR_MAP[expose.name];
  const deviceClass = expose.homeassistant?.deviceClass ?? mapped?.deviceClass ?? null;
  const isDiagnostic = expose.category === 'config' || expose.category === 'diagnostic';
  return {
    capability: {
      key,
      kind: 'binary',
      name: labelForExpose(expose, expose.name),
      readOnly: true,
      meta: {
        deviceClass,
        matter: false,
      },
    },
    exposeType: 'binary',
    endpointName: expose.endpoint,
    properties: [expose.property],
    featureProps: { state: expose.property },
    binaryOn: expose.value_on,
    binaryOff: expose.value_off,
    readingPriority: isDiagnostic ? undefined : mapped?.priority,
  };
}

function mapNumericExpose(expose: ZhcNumeric, usedKeys: Set<string>): CapabilityBinding {
  const writable = (expose.access & ACCESS_SET) !== 0;
  const key = uniqueCapKey(usedKeys, expose.property, 'numeric');

  if (writable) {
    return {
      capability: {
        key,
        kind: 'button',
        name: labelForExpose(expose, expose.name),
        readOnly: false,
        meta: {
          unit: expose.unit ?? null,
          min: expose.value_min ?? null,
          max: expose.value_max ?? null,
          step: expose.value_step ?? null,
          haDomain: 'number',
          matter: false,
        },
      },
      exposeType: 'numeric',
      endpointName: expose.endpoint,
      properties: [expose.property],
      featureProps: { value: expose.property },
      valueMin: expose.value_min,
      valueMax: expose.value_max,
    };
  }

  const mapped = NUMERIC_SENSOR_MAP[expose.name];
  const kind = mapped?.kind ?? 'sensor';
  const deviceClass = expose.homeassistant?.deviceClass ?? mapped?.deviceClass ?? null;
  const unit = expose.unit ?? mapped?.defaultUnit ?? null;
  // ZHC marks `battery` as diagnostic, but percentage battery readings are eligible at priority tier 4.
  const isBatteryPercent = expose.name === 'battery' && (unit === '%' || unit === null);
  const isDiagnostic =
    (expose.category === 'config' || expose.category === 'diagnostic') && !isBatteryPercent;

  return {
    capability: {
      key,
      kind,
      name: labelForExpose(expose, expose.name),
      readOnly: true,
      meta: {
        deviceClass,
        unit,
        min: expose.value_min ?? null,
        max: expose.value_max ?? null,
        step: expose.value_step ?? null,
        matter: false,
      },
    },
    exposeType: 'numeric',
    endpointName: expose.endpoint,
    properties: [expose.property],
    featureProps: { value: expose.property },
    readingPriority: isDiagnostic ? undefined : mapped?.priority,
  };
}

function mapEnumExpose(expose: ZhcEnum, usedKeys: Set<string>): CapabilityBinding | null {
  const key = uniqueCapKey(usedKeys, expose.property, 'enum');

  if (expose.name === 'action' || expose.property === 'action' || expose.property.startsWith('action_')) {
    return {
      capability: {
        key,
        kind: 'button',
        name: labelForExpose(expose, 'Button'),
        readOnly: true,
        meta: {
          options: expose.values.map(String).slice(0, 64),
          matter: false,
        },
      },
      exposeType: 'enum',
      endpointName: expose.endpoint,
      properties: [expose.property],
      featureProps: { value: expose.property },
      isAction: true,
    };
  }

  const writable = (expose.access & ACCESS_SET) !== 0;
  if (writable) {
    return {
      capability: {
        key,
        kind: 'button',
        name: labelForExpose(expose, expose.name),
        readOnly: false,
        meta: {
          options: expose.values.map(String).slice(0, 64),
          haDomain: 'select',
          matter: false,
        },
      },
      exposeType: 'enum',
      endpointName: expose.endpoint,
      properties: [expose.property],
      featureProps: { value: expose.property },
    };
  }

  return {
    capability: {
      key,
      kind: 'sensor',
      name: labelForExpose(expose, expose.name),
      readOnly: true,
      meta: { matter: false },
    },
    exposeType: 'enum',
    endpointName: expose.endpoint,
    properties: [expose.property],
    featureProps: { value: expose.property },
  };
}

/** Builds the Zigbee coordinator device exposing bounded pairing controls for the owner. */
export function buildCoordinatorDevice(input: {
  ieeeAddr: string;
  name: string;
  model: string | null;
}): MappedZigbeeDevice {
  const deviceKey = normalizeIeeeAddr(input.ieeeAddr);
  const permitJoinCap: NativeCapability = {
    key: COORDINATOR_PERMIT_JOIN_KEY,
    kind: 'button',
    name: 'Allow new devices',
    readOnly: false,
    meta: { matter: false },
  };
  const pairingOpenCap: NativeCapability = {
    key: COORDINATOR_PAIRING_OPEN_KEY,
    kind: 'binary',
    name: 'Pairing open',
    readOnly: true,
    meta: { deviceClass: 'running', matter: true },
  };

  const bindings = new Map<string, CapabilityBinding>([
    [
      COORDINATOR_PERMIT_JOIN_KEY,
      {
        capability: permitJoinCap,
        exposeType: 'coordinator_permit_join',
        properties: [COORDINATOR_PERMIT_JOIN_KEY],
        featureProps: {},
      },
    ],
    [
      COORDINATOR_PAIRING_OPEN_KEY,
      {
        capability: pairingOpenCap,
        exposeType: 'coordinator_pairing_open',
        properties: [COORDINATOR_PAIRING_OPEN_KEY],
        featureProps: { state: COORDINATOR_PAIRING_OPEN_KEY },
        binaryOn: true,
        binaryOff: false,
      },
    ],
  ]);

  return {
    device: {
      key: deviceKey,
      name: input.name.slice(0, 120),
      manufacturer: null,
      model: input.model?.slice(0, 120) ?? null,
      suggestedRoom: null,
      capabilities: [permitJoinCap, pairingOpenCap],
    },
    bindings,
  };
}

/** Resolves exposes from a ZHC `Definition` (which may be a static array or a function of the device). */
export function resolveDefinitionExposes(definition: ZhcDefinition, device: unknown): ZhcExpose[] {
  if (typeof definition.exposes === 'function') {
    return definition.exposes(device as never, {});
  }
  return definition.exposes ?? [];
}
