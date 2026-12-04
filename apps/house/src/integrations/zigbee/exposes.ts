// Pure mapping between zigbee-herdsman-converters `exposes` / state dictionaries and Whombat's house model.
// Aligns device classes, capability kinds, `meta.nameKey`, owner-only setting `meta.haDomain`, cover polarity
// (100 = open), door locks / garage openers, and the 1-4 primary readings cap (`matter: true`) with `@whombat/core`.
import type { HouseCapabilityMeta, HouseNameKey, HousePhase } from '@whombat/core';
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

export const COORDINATOR_PAIRING_OPEN_KEY = 'pairing_open';

export interface CapabilityBinding {
  capability: NativeCapability;
  exposeType: ZhcExpose['type'] | 'coordinator_pairing_open';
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

export interface ZigbeeEndpointDescriptor {
  id: number;
  inputClusters?: readonly number[];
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

/** Extracts a 1-based channel/outlet number from a ZHC endpoint name (`l1`, `l2`, `1`, `button_2`). */
function extractEndpointNumber(endpointName?: string): number | undefined {
  if (!endpointName) return undefined;
  const match = /^(?:l|ch|ep|out|relay|switch|button)?[_-]?(\d+)$/i.exec(endpointName.trim());
  if (!match?.[1]) return undefined;
  const num = Number.parseInt(match[1], 10);
  return Number.isInteger(num) && num >= 1 ? num : undefined;
}

/** Formats a normalized Zigbee IEEE address (`0x00158d0001234567`) in ZHA's colon form (`00:15:8d:00:01:23:45:67`). */
function formatZhaIeee(ieeeAddr: string): string | null {
  const hex = normalizeIeeeAddr(ieeeAddr).replace(/^0x/i, '').toLowerCase();
  if (!/^[0-9a-f]{16}$/.test(hex)) return null;
  return hex.match(/.{2}/g)?.join(':') ?? null;
}

function isValidEndpointId(id: unknown): id is number {
  return typeof id === 'number' && Number.isInteger(id) && id >= 1 && id !== 242;
}

/**
 * Resolves the numeric Zigbee endpoint id for one expose without guessing:
 * 1. Explicit named endpoint on the expose (`endpointIds[name]` or numeric string).
 * 2. When device endpoints carry `inputClusters`, the unique non-Green-Power endpoint whose input clusters
 *    hold one of the entity's ZCL clusters (omits the id if zero or several fit).
 * 3. Without cluster lists, `endpointIds.default` (omitted for Basic-cluster `linkquality` when multiple endpoints exist).
 */
function resolveExposeEndpointId(
  endpointName: string | undefined,
  endpointIds: Readonly<Record<string, number>> | undefined,
  endpoints: readonly ZigbeeEndpointDescriptor[] | undefined,
  clusterIds: readonly number[],
  isDeviceBasicSensor: boolean,
): number | undefined {
  if (endpointName) {
    const mapped = endpointIds?.[endpointName];
    if (isValidEndpointId(mapped)) return mapped;
    if (/^\d+$/.test(endpointName.trim())) {
      const parsed = Number.parseInt(endpointName.trim(), 10);
      if (isValidEndpointId(parsed)) return parsed;
    }
    return undefined;
  }

  const activeEndpoints = (endpoints ?? []).filter((ep) => isValidEndpointId(ep.id));
  const hasClusterInfo = activeEndpoints.some((ep) => (ep.inputClusters?.length ?? 0) > 0);
  if (hasClusterInfo) {
    const matching = activeEndpoints.filter((ep) =>
      ep.inputClusters?.some((clusterId) => clusterIds.includes(clusterId)),
    );
    return matching.length === 1 ? matching[0]?.id : undefined;
  }

  const defaultEp = endpointIds?.default;
  if (!isValidEndpointId(defaultEp)) return undefined;
  if (isDeviceBasicSensor) {
    const knownEpIds = new Set<number>(activeEndpoints.map((ep) => ep.id));
    for (const id of Object.values(endpointIds ?? {})) {
      if (isValidEndpointId(id)) knownEpIds.add(id);
    }
    if (knownEpIds.size > 1) return undefined;
  }
  return defaultEp;
}

// Home Assistant 2026.12.0 (`homeassistant/components/zha/entity.py` + `zha==2.5.2` `zha/application/platforms/`):
// standard ZCL entities set `_attr_unique_id` to `{ieee}-{ep}`, `{ieee}-{ep}-{clusterId}`, or
// `{ieee}-{ep}-{clusterId}-{suffix}` (with lowercase colon-separated IEEE). Quirk-defined config switches,
// valves, buttons, numbers, selects, and non-standard sensors are left unset because their ids come from ZHA quirks.
const ZHA_NUMERIC_SENSOR_SUFFIXES: Readonly<Record<string, readonly string[]>> = {
  temperature: ['1026'],
  local_temperature: ['1026'],
  device_temperature: ['2'],
  cpu_temperature: ['2'],
  humidity: ['1029'],
  pressure: ['1027'],
  illuminance: ['1024'],
  illuminance_raw: ['1024'],
  battery: ['1'],
  linkquality: ['0-lqi'],
  power: ['2820', '1794', '2820-total_active_power'],
  power_phase_b: ['2820-active_power_ph_b'],
  power_phase_c: ['2820-active_power_ph_c'],
  power_apparent: ['2820-apparent_power'],
  energy: ['1794-summation_delivered'],
  energy_produced: ['1794-summation_received'],
  produced_energy: ['1794-summation_received'],
  voltage: ['2820-rms_voltage'],
  voltage_phase_b: ['2820-rms_voltage_ph_b'],
  voltage_phase_c: ['2820-rms_voltage_ph_c'],
  current: ['2820-rms_current'],
  current_phase_b: ['2820-rms_current_ph_b'],
  current_phase_c: ['2820-rms_current_ph_c'],
  ac_frequency: ['2820-ac_frequency'],
  co2: ['1037'],
  eco2: ['1037'],
  pm25: ['1066'],
  soil_moisture: ['1032'],
};

const ZHA_BINARY_SENSOR_SUFFIXES: Readonly<Record<string, readonly string[]>> = {
  contact: ['1280', '6'],
  occupancy: ['1030', '1280'],
  motion: ['1280', '1030', '6'],
  water_leak: ['1280'],
  water: ['1280'],
  smoke: ['1280'],
  carbon_monoxide: ['1280'],
  vibration: ['1280'],
  moving: ['1280'],
};

function suffixClusterIds(suffixes: readonly string[]): number[] {
  const clusters: number[] = [];
  for (const suffix of suffixes) {
    const clusterId = Number.parseInt(suffix.split('-')[0] ?? '', 10);
    if (Number.isInteger(clusterId) && !clusters.includes(clusterId)) {
      clusters.push(clusterId);
    }
  }
  return clusters;
}

interface ZhaExposeSpec {
  clusterIds: readonly number[];
  isDeviceBasicSensor?: boolean;
  build: (base: string) => string[];
}

function zhaSpecForExpose(expose: ZhcExpose, binding: CapabilityBinding): ZhaExposeSpec | null {
  switch (expose.type) {
    case 'light':
      return { clusterIds: [6, 8, 768], build: (base) => [base] };
    case 'switch':
      if (binding.capability.kind === 'valve') return null;
      if (binding.capability.meta.haDomain === 'siren') {
        return { clusterIds: [1282], build: (base) => [`${base}-1282`, base] };
      }
      if (binding.capability.meta.haDomain === 'input_boolean') return null;
      return { clusterIds: [6], build: (base) => [`${base}-6`, base] };
    case 'cover':
      return { clusterIds: [258], build: (base) => [`${base}-258`, base] };
    case 'climate':
      return { clusterIds: [513], build: (base) => [base, `${base}-513`] };
    case 'lock':
      return { clusterIds: [257], build: (base) => [`${base}-257`] };
    case 'fan':
      return { clusterIds: [514, 64637], build: (base) => [`${base}-514`, `${base}-64637`] };
    case 'composite':
      return expose.name === 'warning'
        ? { clusterIds: [1282], build: (base) => [`${base}-1282`, base] }
        : null;
    case 'numeric': {
      if ((expose.access & ACCESS_SET) !== 0) return null;
      const suffixes = ZHA_NUMERIC_SENSOR_SUFFIXES[expose.name];
      if (!suffixes) return null;
      return {
        clusterIds: suffixClusterIds(suffixes),
        isDeviceBasicSensor: expose.name === 'linkquality',
        build: (base) => suffixes.map((s) => `${base}-${s}`),
      };
    }
    case 'binary': {
      if ((expose.access & ACCESS_SET) !== 0) return null;
      const suffixes = ZHA_BINARY_SENSOR_SUFFIXES[expose.name];
      if (!suffixes) return null;
      return {
        clusterIds: suffixClusterIds(suffixes),
        build: (base) => suffixes.map((s) => `${base}-${s}`),
      };
    }
    default:
      return null;
  }
}

function buildZhaHaUniqueIds(
  expose: ZhcExpose,
  binding: CapabilityBinding,
  zhaIeee: string | null,
  endpointIds: Readonly<Record<string, number>> | undefined,
  endpoints: readonly ZigbeeEndpointDescriptor[] | undefined,
): string[] | undefined {
  if (!zhaIeee) return undefined;
  const spec = zhaSpecForExpose(expose, binding);
  if (!spec) return undefined;
  const ep = resolveExposeEndpointId(
    expose.endpoint,
    endpointIds,
    endpoints,
    spec.clusterIds,
    Boolean(spec.isDeviceBasicSensor),
  );
  if (ep === undefined) return undefined;
  return spec.build(`${zhaIeee}-${ep}`);
}

const BINARY_SENSOR_MAP: Record<string, { deviceClass: string; nameKey: HouseNameKey; priority?: number }> = {
  water_leak: { deviceClass: 'moisture', nameKey: 'water_leak', priority: 1 },
  water: { deviceClass: 'moisture', nameKey: 'water_leak', priority: 1 },
  smoke: { deviceClass: 'smoke', nameKey: 'smoke', priority: 1 },
  carbon_monoxide: { deviceClass: 'carbon_monoxide', nameKey: 'co', priority: 1 },
  gas: { deviceClass: 'gas', nameKey: 'gas', priority: 1 },
  sos: { deviceClass: 'safety', nameKey: 'safety', priority: 1 },
  contact: { deviceClass: 'opening', nameKey: 'contact', priority: 2 },
  window_open: { deviceClass: 'window', nameKey: 'window_open', priority: 2 },
  occupancy: { deviceClass: 'occupancy', nameKey: 'occupancy', priority: 2 },
  presence: { deviceClass: 'presence', nameKey: 'presence', priority: 2 },
  motion: { deviceClass: 'motion', nameKey: 'motion', priority: 2 },
  vibration: { deviceClass: 'vibration', nameKey: 'vibration', priority: 2 },
  moving: { deviceClass: 'vibration', nameKey: 'vibration', priority: 2 },
  rain: { deviceClass: 'moisture', nameKey: 'rain', priority: 3 },
  noise_detected: { deviceClass: 'sound', nameKey: 'noise', priority: 3 },
  consumer_connected: { deviceClass: 'plug', nameKey: 'outlet' },
  battery_low: { deviceClass: 'battery', nameKey: 'battery_low' },
  tamper: { deviceClass: 'tamper', nameKey: 'tamper' },
};

const NUMERIC_SENSOR_MAP: Record<
  string,
  {
    kind: 'sensor' | 'energy';
    deviceClass: string | null;
    nameKey: HouseNameKey;
    phase?: HousePhase;
    defaultUnit?: string;
    priority?: number;
  }
> = {
  temperature: {
    kind: 'sensor',
    deviceClass: 'temperature',
    nameKey: 'temperature',
    defaultUnit: '°C',
    priority: 2,
  },
  local_temperature: {
    kind: 'sensor',
    deviceClass: 'temperature',
    nameKey: 'temperature',
    defaultUnit: '°C',
    priority: 2,
  },
  humidity: { kind: 'sensor', deviceClass: 'humidity', nameKey: 'humidity', defaultUnit: '%', priority: 2 },
  illuminance: {
    kind: 'sensor',
    deviceClass: 'illuminance',
    nameKey: 'illuminance',
    defaultUnit: 'lx',
    priority: 2,
  },
  co2: { kind: 'sensor', deviceClass: 'carbon_dioxide', nameKey: 'co2', defaultUnit: 'ppm', priority: 2 },
  eco2: { kind: 'sensor', deviceClass: 'carbon_dioxide', nameKey: 'co2', defaultUnit: 'ppm', priority: 2 },
  co: {
    kind: 'sensor',
    deviceClass: 'carbon_monoxide',
    nameKey: 'co',
    defaultUnit: 'ppm',
    priority: 2,
  },
  pm25: { kind: 'sensor', deviceClass: 'pm25', nameKey: 'pm25', defaultUnit: 'µg/m³', priority: 2 },
  aqi: { kind: 'sensor', deviceClass: 'aqi', nameKey: 'air_quality', priority: 2 },
  power: { kind: 'energy', deviceClass: 'power', nameKey: 'power', defaultUnit: 'W', priority: 3 },
  power_phase_b: { kind: 'energy', deviceClass: 'power', nameKey: 'power', phase: 'L2', defaultUnit: 'W' },
  power_phase_c: { kind: 'energy', deviceClass: 'power', nameKey: 'power', phase: 'L3', defaultUnit: 'W' },
  power_apparent: { kind: 'energy', deviceClass: 'apparent_power', nameKey: 'power', defaultUnit: 'VA' },
  power_apparent_phase_b: {
    kind: 'energy',
    deviceClass: 'apparent_power',
    nameKey: 'power',
    phase: 'L2',
    defaultUnit: 'VA',
  },
  power_apparent_phase_c: {
    kind: 'energy',
    deviceClass: 'apparent_power',
    nameKey: 'power',
    phase: 'L3',
    defaultUnit: 'VA',
  },
  power_reactive: { kind: 'energy', deviceClass: 'reactive_power', nameKey: 'power', defaultUnit: 'VAR' },
  power_reactive_phase_b: {
    kind: 'energy',
    deviceClass: 'reactive_power',
    nameKey: 'power',
    phase: 'L2',
    defaultUnit: 'VAR',
  },
  power_reactive_phase_c: {
    kind: 'energy',
    deviceClass: 'reactive_power',
    nameKey: 'power',
    phase: 'L3',
    defaultUnit: 'VAR',
  },
  energy: { kind: 'energy', deviceClass: 'energy', nameKey: 'energy', defaultUnit: 'kWh', priority: 3 },
  energy_produced: {
    kind: 'energy',
    deviceClass: 'energy',
    nameKey: 'energy',
    defaultUnit: 'kWh',
    priority: 3,
  },
  produced_energy: {
    kind: 'energy',
    deviceClass: 'energy',
    nameKey: 'energy',
    defaultUnit: 'kWh',
    priority: 3,
  },
  pressure: { kind: 'sensor', deviceClass: 'pressure', nameKey: 'pressure', defaultUnit: 'hPa', priority: 3 },
  soil_moisture: {
    kind: 'sensor',
    deviceClass: 'moisture',
    nameKey: 'soil_moisture',
    defaultUnit: '%',
    priority: 3,
  },
  pm10: { kind: 'sensor', deviceClass: 'pm10', nameKey: 'pm10', defaultUnit: 'µg/m³', priority: 3 },
  pm1: { kind: 'sensor', deviceClass: 'pm1', nameKey: 'pm1', defaultUnit: 'µg/m³', priority: 3 },
  voc: {
    kind: 'sensor',
    deviceClass: 'volatile_organic_compounds',
    nameKey: 'voc',
    defaultUnit: 'µg/m³',
    priority: 3,
  },
  noise: { kind: 'sensor', deviceClass: 'sound_pressure', nameKey: 'noise', defaultUnit: 'dBA', priority: 3 },
  battery: { kind: 'sensor', deviceClass: 'battery', nameKey: 'battery', defaultUnit: '%', priority: 4 },
  voltage: { kind: 'sensor', deviceClass: 'voltage', nameKey: 'voltage', defaultUnit: 'V' },
  voltage_phase_b: {
    kind: 'sensor',
    deviceClass: 'voltage',
    nameKey: 'voltage',
    phase: 'L2',
    defaultUnit: 'V',
  },
  voltage_phase_c: {
    kind: 'sensor',
    deviceClass: 'voltage',
    nameKey: 'voltage',
    phase: 'L3',
    defaultUnit: 'V',
  },
  current: { kind: 'sensor', deviceClass: 'current', nameKey: 'current', defaultUnit: 'A' },
  current_phase_b: {
    kind: 'sensor',
    deviceClass: 'current',
    nameKey: 'current',
    phase: 'L2',
    defaultUnit: 'A',
  },
  current_phase_c: {
    kind: 'sensor',
    deviceClass: 'current',
    nameKey: 'current',
    phase: 'L3',
    defaultUnit: 'A',
  },
  ac_frequency: { kind: 'sensor', deviceClass: 'frequency', nameKey: 'frequency', defaultUnit: 'Hz' },
  device_temperature: {
    kind: 'sensor',
    deviceClass: 'temperature',
    nameKey: 'temperature',
    defaultUnit: '°C',
  },
  cpu_temperature: { kind: 'sensor', deviceClass: 'temperature', nameKey: 'temperature', defaultUnit: '°C' },
  illuminance_raw: { kind: 'sensor', deviceClass: 'illuminance', nameKey: 'illuminance' },
  linkquality: { kind: 'sensor', deviceClass: null, nameKey: 'link_quality', defaultUnit: 'lqi' },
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
  'led',
  'led_disabled_night',
  'led_indication',
  'indicator',
  'indicator_mode',
  'power_outage_memory',
  'do_not_disturb',
  'inching_control',
  'overload_protection',
  'backlight',
  'flip_indicator_light',
  'detach_relay',
  'decoupled',
  'auto_off',
  'calibration',
  'reverse_direction',
  'motor_reversal',
  'boost_heating',
  'frost_protection',
  'scale_protection',
  'beep',
  'tamper_alarm',
]);

const CONFIG_SETTING_NAME_RE =
  /(child_lock|button_lock|auto_lock|indicator|backlight|^led$|led_|_led$|power_outage|window_detection|valve_detection|calibration|decoupled|detach_relay|overload_protection|do_not_disturb|inching|frost_protection|scale_protection|reverse_direction|motor_reversal)/i;

function isDeviceSettingSwitch(category: string | undefined, ...names: Array<string | undefined>): boolean {
  if (category === 'config' || category === 'diagnostic') return true;
  for (const name of names) {
    if (name && (CONFIG_SWITCH_NAMES.has(name) || CONFIG_SETTING_NAME_RE.test(name))) {
      return true;
    }
  }
  return false;
}

function isExplicitSmartPlug(expose: ZhcSwitch, description: string): boolean {
  if (expose.homeassistant?.deviceClass === 'outlet') return true;
  if (expose.category === 'config' || expose.category === 'diagnostic') return false;
  if (/\b(door|gate|garage|lock|relay|in-wall|switch\s+module)\b/i.test(description)) return false;
  return /\b(smart\s+)?(plug|outlet|wall\s+plug|power\s+plug|socket\s+plug)\b/i.test(description);
}

/** Detects garage door or gate openers exposed as a writable binary (such as Tuya `trigger`) or switch. */
function detectGarageOrGateOpener(
  expose: { name?: string; property?: string; homeassistant?: { deviceClass?: string }; category?: string },
  description: string,
): 'garage' | 'gate' | null {
  if (expose.category === 'config' || expose.category === 'diagnostic') return null;
  const haDc = expose.homeassistant?.deviceClass?.toLowerCase();
  if (haDc === 'garage') return 'garage';
  if (haDc === 'gate') return 'gate';

  const name = (expose.name ?? expose.property ?? '').toLowerCase();
  if (
    name !== 'trigger' &&
    name !== 'state' &&
    name !== 'open' &&
    name !== 'garage_door_opener' &&
    name !== 'door' &&
    name !== 'garage'
  ) {
    return null;
  }
  if (/\bgarage(\s+door)?\b/i.test(description)) return 'garage';
  if (/\bgate(\s+(opener|controller|motor))?\b/i.test(description)) return 'gate';
  return null;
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
  /** Named Zigbee endpoint map from `definition.endpoint(device)` (e.g. `{ l1: 1, l2: 2 }` or `{ default: 2, ep1: 1, ep2: 2 }`). */
  endpointIds?: Readonly<Record<string, number>>;
  /** Device endpoints with their ZCL input clusters, used to find the unique endpoint for unnamed exposes. */
  endpoints?: readonly ZigbeeEndpointDescriptor[];
}): MappedZigbeeDevice {
  const deviceKey = normalizeIeeeAddr(input.ieeeAddr);
  const zhaIeee = formatZhaIeee(input.ieeeAddr);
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
    if (binding) {
      const haUniqueIds = buildZhaHaUniqueIds(
        expose,
        binding,
        zhaIeee,
        input.endpointIds,
        input.endpoints,
      );
      if (haUniqueIds) binding.capability.haUniqueIds = haUniqueIds;
      bindingsList.push(binding);
    }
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
      return mapBinaryExpose(expose, description, usedKeys);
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
            meta: { haDomain: 'siren', nameKey: 'siren', matter: false },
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
  const nameNumber = extractEndpointNumber(expose.endpoint);

  const minMireds = colorTempF?.value_min;
  const maxMireds = colorTempF?.value_max;
  const meta: Partial<HouseCapabilityMeta> = {
    nameKey: 'light',
    ...(nameNumber !== undefined ? { nameNumber } : {}),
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
  const isConfig = isDeviceSettingSwitch(
    expose.category ?? stateF?.category,
    stateF?.name,
    stateF?.property,
    expose.name,
    expose.property,
  );
  const isValve = expose.homeassistant?.type === 'valve';
  const isSiren = expose.homeassistant?.type === 'siren';
  const garageOrGate =
    !isConfig && !isValve && !isSiren
      ? detectGarageOrGateOpener(
          {
            name: stateF?.name ?? expose.name,
            property: stateProp,
            homeassistant: expose.homeassistant,
            category: expose.category,
          },
          description,
        )
      : null;
  const isPlug =
    !isConfig &&
    !isValve &&
    !isSiren &&
    !garageOrGate &&
    stateF?.name === 'state' &&
    isExplicitSmartPlug(expose, description);
  const access = stateF?.access ?? expose.access ?? ACCESS_SET;
  const readOnly = (access & ACCESS_SET) === 0;
  const nameNumber = extractEndpointNumber(expose.endpoint);

  let nameKey: HouseNameKey | undefined;
  if (isValve) nameKey = 'valve';
  else if (isSiren) nameKey = 'siren';
  else if (garageOrGate === 'garage') nameKey = 'garage_door';
  else if (garageOrGate === 'gate') nameKey = 'gate';
  else if (isPlug) nameKey = 'outlet';
  else if (!isConfig) nameKey = 'switch';

  const fallbackLabel =
    garageOrGate === 'garage'
      ? 'Garage door'
      : garageOrGate === 'gate'
        ? 'Gate'
        : isPlug
          ? 'Plug'
          : isValve
            ? 'Valve'
            : stateF?.label || 'Switch';

  return {
    capability: {
      key,
      kind: isValve ? 'valve' : 'switch',
      name: labelForExpose(
        { label: garageOrGate ? fallbackLabel : expose.label || fallbackLabel, endpoint: expose.endpoint },
        fallbackLabel,
      ),
      readOnly,
      meta: {
        deviceClass: garageOrGate ?? (isPlug ? 'outlet' : (expose.homeassistant?.deviceClass ?? null)),
        ...(garageOrGate ? { doorKind: 'pulse' } : {}),
        ...(isSiren ? { haDomain: 'siren' } : isConfig ? { haDomain: 'input_boolean' } : {}),
        ...(nameKey ? { nameKey } : {}),
        ...(nameNumber !== undefined ? { nameNumber } : {}),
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
  const deviceClass = inferCoverDeviceClass(expose, description);
  const nameNumber = extractEndpointNumber(expose.endpoint);
  const nameKey: HouseNameKey =
    deviceClass === 'garage' ? 'garage_door' : deviceClass === 'gate' ? 'gate' : 'cover';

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
        deviceClass,
        nameKey,
        ...(nameNumber !== undefined ? { nameNumber } : {}),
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
  const nameNumber = extractEndpointNumber(expose.endpoint);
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
        nameKey: 'thermostat',
        ...(nameNumber !== undefined ? { nameNumber } : {}),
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
  const nameNumber = extractEndpointNumber(expose.endpoint);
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
        nameKey: 'lock',
        ...(nameNumber !== undefined ? { nameNumber } : {}),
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
  const nameNumber = extractEndpointNumber(expose.endpoint);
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
        nameKey: 'fan',
        ...(nameNumber !== undefined ? { nameNumber } : {}),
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

function mapBinaryExpose(expose: ZhcBinary, description: string, usedKeys: Set<string>): CapabilityBinding {
  const writable = (expose.access & ACCESS_SET) !== 0;
  const key = uniqueCapKey(usedKeys, expose.property, 'binary');
  const nameNumber = extractEndpointNumber(expose.endpoint);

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
        meta: {
          nameKey: 'valve',
          ...(nameNumber !== undefined ? { nameNumber } : {}),
          matter: true,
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

  if (writable) {
    // Garage door and gate openers exposed as a writable binary (e.g. Tuya `trigger`) classify as pulse doors.
    const garageOrGate = detectGarageOrGateOpener(expose, description);
    if (garageOrGate) {
      const label = garageOrGate === 'garage' ? 'Garage door' : 'Gate';
      const nameKey: HouseNameKey = garageOrGate === 'garage' ? 'garage_door' : 'gate';
      return {
        capability: {
          key,
          kind: 'switch',
          name: labelForExpose({ label, endpoint: expose.endpoint }, label),
          readOnly: false,
          meta: {
            deviceClass: garageOrGate,
            doorKind: 'pulse',
            nameKey,
            ...(nameNumber !== undefined ? { nameNumber } : {}),
            matter: true,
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

    const isConfig = isDeviceSettingSwitch(expose.category, expose.name, expose.property);
    return {
      capability: {
        key,
        kind: 'switch',
        name: labelForExpose(expose, expose.name),
        readOnly: false,
        meta: {
          deviceClass: expose.homeassistant?.deviceClass ?? null,
          ...(isConfig ? { haDomain: 'input_boolean' } : {}),
          ...(nameNumber !== undefined ? { nameNumber } : {}),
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
        ...(mapped?.nameKey ? { nameKey: mapped.nameKey } : {}),
        ...(nameNumber !== undefined ? { nameNumber } : {}),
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
  const nameNumber = extractEndpointNumber(expose.endpoint);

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
          ...(nameNumber !== undefined ? { nameNumber } : {}),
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
        ...(mapped?.nameKey ? { nameKey: mapped.nameKey } : {}),
        ...(mapped?.phase ? { phase: mapped.phase } : {}),
        ...(nameNumber !== undefined ? { nameNumber } : {}),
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
  const nameNumber = extractEndpointNumber(expose.endpoint);

  if (expose.name === 'action' || expose.property === 'action' || expose.property.startsWith('action_')) {
    return {
      capability: {
        key,
        kind: 'button',
        name: labelForExpose(expose, 'Button'),
        readOnly: true,
        meta: {
          nameKey: 'button',
          ...(nameNumber !== undefined ? { nameNumber } : {}),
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
          ...(nameNumber !== undefined ? { nameNumber } : {}),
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
      meta: {
        ...(nameNumber !== undefined ? { nameNumber } : {}),
        matter: false,
      },
    },
    exposeType: 'enum',
    endpointName: expose.endpoint,
    properties: [expose.property],
    featureProps: { value: expose.property },
  };
}

/**
 * Builds the Zigbee coordinator device exposing only the read-only `pairing_open` reading.
 * Opening a pairing window happens exclusively through the running instance's owner-initiated `beginSetup`.
 */
export function buildCoordinatorDevice(input: {
  ieeeAddr: string;
  name: string;
  model: string | null;
}): MappedZigbeeDevice {
  const deviceKey = normalizeIeeeAddr(input.ieeeAddr);
  const pairingOpenCap: NativeCapability = {
    key: COORDINATOR_PAIRING_OPEN_KEY,
    kind: 'binary',
    name: 'Pairing open',
    readOnly: true,
    meta: { deviceClass: 'running', nameKey: 'pairing_open', matter: true },
  };

  const bindings = new Map<string, CapabilityBinding>([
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
      capabilities: [pairingOpenCap],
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
