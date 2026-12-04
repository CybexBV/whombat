// Pure mapper for Shelly Gen2 / Gen3 / Gen4 RPC configs, statuses, and dynamic BTHome (BLU) components.
import type {
  HouseCapabilityState,
  HouseCoverState,
  HouseNameKey,
  HousePhase,
  HouseRgb,
} from '@whombat/core';
import type { NativeCapability, NativeDevice } from '../integration.js';
import { defaultDeviceName, friendlyModelName, isPlugModel, normalizeMac, shortMac } from './models.js';
import type { ShellyConfig } from './types.js';

export type Gen2LightPrefix = 'Light' | 'CCT' | 'RGB' | 'RGBW' | 'RGBCCT';

export interface Gen2ChannelSpec {
  component: 'Switch' | 'Cover' | Gen2LightPrefix;
  id: number;
  supportsPosition?: boolean;
  supportsTilt?: boolean;
  supportsColor?: boolean;
  supportsColorTemp?: boolean;
  minColorTempK?: number;
  maxColorTempK?: number;
}

export interface Gen2DynamicComponent {
  key: string;
  config: Record<string, unknown>;
  status: Record<string, unknown>;
}

export interface Gen2Mapped {
  devices: NativeDevice[];
  /** Device key -> (capability key -> state). */
  states: Map<string, Map<string, HouseCapabilityState>>;
  /** Capability key on the primary device -> RPC action metadata. */
  channels: Map<string, Gen2ChannelSpec>;
  /** Sleep wakeup_period reported by `sys` status/config, in seconds. */
  wakeIntervalSec: number | null;
  /** Per-BLU-device last-updated timestamp in ms (from BTHome `last_updated_ts`). */
  bluLastSeenMs: Map<string, number>;
  /** Maps `bthomedevice:<id>` and `bthomesensor:<id>` keys to `{ deviceKey, capabilityKey }` for NotifyEvent. */
  bluEventTargets: Map<string, { deviceKey: string; capabilityKey: string }>;
}

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function asNum(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function asStr(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function powerDirection(watts: number): 'import' | 'export' | 'idle' {
  if (watts > 15) return 'import';
  if (watts < -15) return 'export';
  return 'idle';
}

function readingMeta(opts: {
  deviceClass: string | null;
  unit: string | null;
  matter: boolean;
  nameKey?: HouseNameKey | null;
  nameNumber?: number;
  phase?: HousePhase;
  isContact?: boolean;
}): NativeCapability['meta'] {
  return {
    deviceClass: opts.deviceClass,
    unit: opts.unit,
    matter: opts.matter,
    ...(opts.nameKey ? { nameKey: opts.nameKey } : {}),
    ...(opts.nameNumber !== undefined ? { nameNumber: opts.nameNumber } : {}),
    ...(opts.phase ? { phase: opts.phase } : {}),
    ...(opts.isContact ? { isContact: true } : {}),
  };
}

function parseCompKey(key: string): { type: string; id: number } | null {
  const colon = key.indexOf(':');
  if (colon <= 0) return null;
  const type = key.slice(0, colon).toLowerCase();
  const id = Number.parseInt(key.slice(colon + 1), 10);
  if (!Number.isSafeInteger(id) || id < 0) return null;
  return { type, id };
}

/** Formats a Shelly MAC as 12 uppercase hex chars (matching HA `shelly` `coordinator.mac`). */
function haShellyMac(raw: string): string | null {
  const norm = normalizeMac(raw);
  return norm ? norm.toUpperCase() : null;
}

/** Formats a 12-hex BLE MAC as uppercase colon-separated hex (matching HA `bthome` `address`). */
function haColonMac(norm12: string): string {
  const u = norm12.toUpperCase();
  return `${u.slice(0, 2)}:${u.slice(2, 4)}:${u.slice(4, 6)}:${u.slice(6, 8)}:${u.slice(8, 10)}:${u.slice(10, 12)}`;
}

// Home Assistant 2026.12.0 (`homeassistant/components/shelly/sensor.py`, `RPC_SENSORS`):
// metering sensors on switch/cover keep short legacy suffixes (`-power`, `-energy`, `-voltage`, `-current`, `-freq`,
// `-temperature`, `-ret_energy`), while light/cct/rgb/rgbw/rgbcct/pm1 append `_{component}` (e.g. `-power_pm1`).
function rpcMeterHaUniqueId(
  haMac: string | null,
  prefix: string,
  compType: string,
  metric: 'power' | 'energy' | 'ret_energy' | 'voltage' | 'current' | 'frequency' | 'temperature',
): string | null {
  if (!haMac) return null;
  const legacyShort = compType === 'switch' || compType === 'cover';
  switch (metric) {
    case 'power':
      return `${haMac}-${prefix}-${legacyShort ? 'power' : `power_${compType}`}`;
    case 'energy':
      return `${haMac}-${prefix}-${legacyShort ? 'energy' : `energy_${compType}`}`;
    case 'ret_energy':
      if (compType === 'switch') return `${haMac}-${prefix}-ret_energy`;
      if (compType === 'pm1') return `${haMac}-${prefix}-ret_energy_pm1`;
      return null;
    case 'voltage':
      if (legacyShort) return `${haMac}-${prefix}-voltage`;
      if (compType === 'rgbcct') return null;
      return `${haMac}-${prefix}-voltage_${compType}`;
    case 'current':
      if (legacyShort) return `${haMac}-${prefix}-current`;
      if (compType === 'rgbcct') return null;
      return `${haMac}-${prefix}-current_${compType}`;
    case 'frequency':
      if (legacyShort) return `${haMac}-${prefix}-freq`;
      if (compType === 'pm1') return `${haMac}-${prefix}-freq_pm1`;
      return null;
    case 'temperature':
      if (legacyShort) return `${haMac}-${prefix}-temperature`;
      if (compType === 'pm1' || compType === 'rgbcct') return null;
      return `${haMac}-${prefix}-temperature_${compType}`;
  }
}

function mapCoverState(raw: unknown): HouseCoverState {
  const s = asStr(raw)?.toLowerCase();
  if (s === 'open' || s === 'opening' || s === 'closed' || s === 'closing' || s === 'stopped') return s;
  return 'unknown';
}

function extractRgb(raw: unknown): HouseRgb | null {
  if (!Array.isArray(raw) || raw.length !== 3) return null;
  const r = asNum(raw[0]);
  const g = asNum(raw[1]);
  const b = asNum(raw[2]);
  if (r === null || g === null || b === null) return null;
  return [Math.round(clamp(r, 0, 255)), Math.round(clamp(g, 0, 255)), Math.round(clamp(b, 0, 255))];
}

function extractCtRange(cfg: Record<string, unknown> | null): { min?: number; max?: number } {
  const range = cfg?.ct_range;
  if (Array.isArray(range) && range.length >= 2) {
    const lo = asNum(range[0]);
    const hi = asNum(range[1]);
    if (lo !== null && hi !== null && lo > 0 && hi >= lo) {
      return { min: Math.round(lo), max: Math.round(hi) };
    }
  }
  return { min: 2700, max: 6500 };
}

function addMeteringSubCaps(
  prefix: string,
  opts: {
    haMac: string | null;
    compType: string;
    customLabel: string | null;
    nameNumber?: number;
    energyMatters: boolean;
    energyNameKey: 'energy' | 'energy_in';
  },
  st: Record<string, unknown>,
  nowIso: string,
  capabilities: NativeCapability[],
  states: Map<string, HouseCapabilityState>,
): void {
  const numOpt = !opts.customLabel && opts.nameNumber !== undefined ? { nameNumber: opts.nameNumber } : {};
  const labelText = (fallback: string): string => {
    if (opts.customLabel) return `${opts.customLabel} ${fallback.toLowerCase()}`;
    return opts.nameNumber !== undefined ? `${fallback} ${opts.nameNumber}` : fallback;
  };
  const keyOpt = (nameKey: HouseNameKey): { nameKey?: HouseNameKey; nameNumber?: number } =>
    opts.customLabel ? {} : { nameKey, ...numOpt };
  const meterUid = (
    metric: 'power' | 'energy' | 'ret_energy' | 'voltage' | 'current' | 'frequency' | 'temperature',
  ): { haUniqueIds?: string[] } => {
    const uid = rpcMeterHaUniqueId(opts.haMac, prefix, opts.compType, metric);
    return uid ? { haUniqueIds: [uid] } : {};
  };

  const apower = asNum(st.apower);
  if (apower !== null) {
    const key = `${prefix}:power`;
    capabilities.push({
      key,
      kind: 'energy',
      name: labelText('Power'),
      readOnly: true,
      meta: readingMeta({ deviceClass: 'power', unit: 'W', matter: true, ...keyOpt('power') }),
      ...meterUid('power'),
    });
    states.set(key, {
      available: true,
      stale: false,
      lastChanged: nowIso,
      value: apower,
      unit: 'W',
      powerW: Math.round(apower),
      direction: powerDirection(apower),
    });
  }

  const aenergy = asObj(st.aenergy);
  const totalWh = asNum(aenergy?.total);
  if (totalWh !== null) {
    const kwh = round3(totalWh / 1000);
    const key = `${prefix}:energy`;
    capabilities.push({
      key,
      kind: 'energy',
      name: labelText('Energy'),
      readOnly: true,
      meta: readingMeta({
        deviceClass: 'energy',
        unit: 'kWh',
        matter: opts.energyMatters,
        ...keyOpt(opts.energyNameKey),
      }),
      ...meterUid('energy'),
    });
    states.set(key, {
      available: true,
      stale: false,
      lastChanged: nowIso,
      value: kwh,
      unit: 'kWh',
      energyKwh: kwh,
    });
  }

  const retEnergy = asObj(st.ret_aenergy);
  const retWh = asNum(retEnergy?.total);
  if (retWh !== null) {
    const kwh = round3(retWh / 1000);
    const key = `${prefix}:ret_energy`;
    capabilities.push({
      key,
      kind: 'energy',
      name: labelText('Returned energy'),
      readOnly: true,
      meta: readingMeta({ deviceClass: 'energy', unit: 'kWh', matter: false, ...keyOpt('energy_out') }),
      ...meterUid('ret_energy'),
    });
    states.set(key, {
      available: true,
      stale: false,
      lastChanged: nowIso,
      value: kwh,
      unit: 'kWh',
      energyKwh: kwh,
    });
  }

  const voltage = asNum(st.voltage);
  if (voltage !== null) {
    const key = `${prefix}:voltage`;
    capabilities.push({
      key,
      kind: 'sensor',
      name: labelText('Voltage'),
      readOnly: true,
      meta: readingMeta({ deviceClass: 'voltage', unit: 'V', matter: false, ...keyOpt('voltage') }),
      ...meterUid('voltage'),
    });
    states.set(key, { available: true, stale: false, lastChanged: nowIso, value: voltage, unit: 'V' });
  }

  const current = asNum(st.current);
  if (current !== null) {
    const key = `${prefix}:current`;
    capabilities.push({
      key,
      kind: 'sensor',
      name: labelText('Current'),
      readOnly: true,
      meta: readingMeta({ deviceClass: 'current', unit: 'A', matter: false, ...keyOpt('current') }),
      ...meterUid('current'),
    });
    states.set(key, { available: true, stale: false, lastChanged: nowIso, value: current, unit: 'A' });
  }

  const freq = asNum(st.freq);
  if (freq !== null) {
    const key = `${prefix}:frequency`;
    capabilities.push({
      key,
      kind: 'sensor',
      name: labelText('Frequency'),
      readOnly: true,
      meta: readingMeta({ deviceClass: 'frequency', unit: 'Hz', matter: false, ...keyOpt('frequency') }),
      ...meterUid('frequency'),
    });
    states.set(key, { available: true, stale: false, lastChanged: nowIso, value: freq, unit: 'Hz' });
  }

  const tempObj = asObj(st.temperature);
  const tC = asNum(tempObj?.tC);
  if (tC !== null) {
    const key = `${prefix}:temperature`;
    capabilities.push({
      key,
      kind: 'sensor',
      name: labelText('Device temperature'),
      readOnly: true,
      meta: readingMeta({
        deviceClass: 'temperature',
        unit: '°C',
        matter: false,
        ...keyOpt('device_temperature'),
      }),
      ...meterUid('temperature'),
    });
    states.set(key, {
      available: true,
      stale: false,
      lastChanged: nowIso,
      value: tC,
      temperature: tC,
      unit: '°C',
    });
  }
}

interface BtHomeObjectSpec {
  kind: 'sensor' | 'binary' | 'button';
  name: string;
  /** Exact key suffix in HA 2026.12.0 `homeassistant/components/bthome` (`bthome-ble==3.25.0`). */
  haKey: string;
  deviceClass: string | null;
  unit: string | null;
  nameKey?: HouseNameKey;
  isContact?: boolean;
  matter: boolean;
}

const BTHOME_SPECS: Readonly<Record<number, BtHomeObjectSpec>> = {
  1: {
    kind: 'sensor',
    name: 'Battery',
    haKey: 'battery',
    deviceClass: 'battery',
    unit: '%',
    nameKey: 'battery',
    matter: true,
  },
  2: {
    kind: 'sensor',
    name: 'Temperature',
    haKey: 'temperature',
    deviceClass: 'temperature',
    unit: '°C',
    nameKey: 'temperature',
    matter: true,
  },
  69: {
    kind: 'sensor',
    name: 'Temperature',
    haKey: 'temperature',
    deviceClass: 'temperature',
    unit: '°C',
    nameKey: 'temperature',
    matter: true,
  },
  3: {
    kind: 'sensor',
    name: 'Humidity',
    haKey: 'humidity',
    deviceClass: 'humidity',
    unit: '%',
    nameKey: 'humidity',
    matter: true,
  },
  46: {
    kind: 'sensor',
    name: 'Humidity',
    haKey: 'humidity',
    deviceClass: 'humidity',
    unit: '%',
    nameKey: 'humidity',
    matter: true,
  },
  5: {
    kind: 'sensor',
    name: 'Illuminance',
    haKey: 'illuminance',
    deviceClass: 'illuminance',
    unit: 'lx',
    nameKey: 'illuminance',
    matter: false,
  },
  17: {
    kind: 'binary',
    name: 'Contact',
    haKey: 'opening',
    deviceClass: 'opening',
    unit: null,
    nameKey: 'contact',
    isContact: true,
    matter: true,
  },
  26: {
    kind: 'binary',
    name: 'Door',
    haKey: 'door',
    deviceClass: 'door',
    unit: null,
    nameKey: 'contact',
    isContact: true,
    matter: true,
  },
  32: {
    kind: 'binary',
    name: 'Water leak',
    haKey: 'moisture',
    deviceClass: 'moisture',
    unit: null,
    nameKey: 'water_leak',
    matter: true,
  },
  33: {
    kind: 'binary',
    name: 'Motion',
    haKey: 'motion',
    deviceClass: 'motion',
    unit: null,
    nameKey: 'motion',
    matter: true,
  },
  41: {
    kind: 'binary',
    name: 'Smoke',
    haKey: 'smoke',
    deviceClass: 'smoke',
    unit: null,
    nameKey: 'smoke',
    matter: true,
  },
  45: {
    kind: 'binary',
    name: 'Window',
    haKey: 'window',
    deviceClass: 'window',
    unit: null,
    nameKey: 'contact',
    isContact: true,
    matter: true,
  },
  58: {
    kind: 'button',
    name: 'Button',
    haKey: 'button',
    deviceClass: null,
    unit: null,
    nameKey: 'button',
    matter: true,
  },
  63: {
    kind: 'sensor',
    name: 'Tilt',
    haKey: 'rotation',
    deviceClass: null,
    unit: '°',
    nameKey: 'tilt',
    matter: false,
  },
};

const LIGHT_PREFIXES: Readonly<Record<string, Gen2LightPrefix>> = {
  light: 'Light',
  cct: 'CCT',
  rgb: 'RGB',
  rgbw: 'RGBW',
  rgbcct: 'RGBCCT',
};

/** Maps Shelly Gen2/3/4 config, status, and optional dynamic BTHome components into Whombat's house model. */
export function mapGen2Devices(
  config: ShellyConfig,
  configMap: Record<string, unknown>,
  statusMap: Record<string, unknown>,
  dynamicComponents: readonly Gen2DynamicComponent[],
  nowMs: number,
  prevStates?: ReadonlyMap<string, ReadonlyMap<string, HouseCapabilityState>>,
): Gen2Mapped {
  const nowIso = new Date(nowMs).toISOString();
  const sysCfg = asObj(configMap.sys);
  const sysDev = asObj(sysCfg?.device);
  const sysStatus = asObj(statusMap.sys);

  const customDeviceName = asStr(sysDev?.name);
  const primaryName =
    customDeviceName ?? config.name ?? defaultDeviceName(config.model, config.mac, config.app);
  const isPlug = isPlugModel(config.model, config.app);
  // Home Assistant 2026.12.0 (`homeassistant/components/shelly/{entity,switch,cover,light,sensor,binary_sensor,event}.py`):
  // RPC entities set `_attr_unique_id` to `{MAC_UPPER}-{key}` (controls/events) or `{MAC_UPPER}-{key}-{desc.key}`.
  const haMac = haShellyMac(config.mac);

  const capabilities: NativeCapability[] = [];
  const primaryStates = new Map<string, HouseCapabilityState>();
  const channels = new Map<string, Gen2ChannelSpec>();

  const allKeys = new Set<string>([...Object.keys(statusMap), ...Object.keys(configMap)]);
  const parsedKeys = [...allKeys]
    .map((key) => ({ key, parsed: parseCompKey(key) }))
    .filter((item): item is { key: string; parsed: { type: string; id: number } } => item.parsed !== null)
    .sort((a, b) => a.parsed.type.localeCompare(b.parsed.type) || a.parsed.id - b.parsed.id);

  const switchKeys = parsedKeys.filter((k) => k.parsed.type === 'switch');
  const coverKeys = parsedKeys.filter((k) => k.parsed.type === 'cover');
  const lightKeys = parsedKeys.filter((k) => k.parsed.type in LIGHT_PREFIXES);
  const inputKeys = parsedKeys.filter((k) => k.parsed.type === 'input');
  const pm1Keys = parsedKeys.filter((k) => k.parsed.type === 'pm1');
  const em1Keys = parsedKeys.filter((k) => k.parsed.type === 'em1');
  const emKeys = parsedKeys.filter((k) => k.parsed.type === 'em');
  const tempKeys = parsedKeys.filter((k) => k.parsed.type === 'temperature');
  const humKeys = parsedKeys.filter((k) => k.parsed.type === 'humidity');
  const smokeKeys = parsedKeys.filter((k) => k.parsed.type === 'smoke');
  const floodKeys = parsedKeys.filter((k) => k.parsed.type === 'flood');
  const devPowerKeys = parsedKeys.filter((k) => k.parsed.type === 'devicepower');

  const hasPrimaryControl = switchKeys.length > 0 || coverKeys.length > 0 || lightKeys.length > 0;

  // 1. Switches / plugs.
  for (const { key, parsed } of switchKeys) {
    const st = asObj(statusMap[key]);
    const cfg = asObj(configMap[key]);
    if (!st) continue;
    const customName = asStr(cfg?.name);
    const label = customName ?? (switchKeys.length === 1 ? primaryName : `Relay ${parsed.id + 1}`);
    const relayNaming = customName
      ? {}
      : switchKeys.length > 1
        ? { nameKey: 'relay' as const, nameNumber: parsed.id + 1 }
        : customDeviceName
          ? {}
          : { nameKey: 'relay' as const };
    capabilities.push({
      key,
      kind: 'switch',
      name: label,
      readOnly: false,
      meta: { deviceClass: isPlug ? 'outlet' : null, matter: true, ...relayNaming },
      ...(haMac ? { haUniqueIds: [`${haMac}-${key}`] } : {}),
      channel: parsed.id,
    });
    primaryStates.set(key, {
      available: true,
      stale: false,
      lastChanged: nowIso,
      on: Boolean(st.output),
    });
    channels.set(key, { component: 'Switch', id: parsed.id });
    addMeteringSubCaps(
      key,
      {
        haMac,
        compType: parsed.type,
        customLabel: switchKeys.length > 1 ? customName : null,
        nameNumber: switchKeys.length > 1 ? parsed.id + 1 : undefined,
        energyMatters: switchKeys.length <= 2,
        energyNameKey: 'energy',
      },
      st,
      nowIso,
      capabilities,
      primaryStates,
    );
  }

  // 2. Covers (roller shutters, venetian blinds with optional slat tilt).
  for (const { key, parsed } of coverKeys) {
    const st = asObj(statusMap[key]);
    const cfg = asObj(configMap[key]);
    if (!st) continue;
    const customName = asStr(cfg?.name);
    const label = customName ?? (coverKeys.length === 1 ? primaryName : `Cover ${parsed.id + 1}`);
    const coverNaming = customName
      ? {}
      : coverKeys.length > 1
        ? { nameKey: 'cover' as const, nameNumber: parsed.id + 1 }
        : customDeviceName
          ? {}
          : { nameKey: 'cover' as const };
    const supportsPosition = Boolean(st.pos_control);
    const slatCfg = asObj(cfg?.slat);
    const supportsTilt = Boolean(slatCfg?.enable) || asNum(st.slat_pos) !== null;
    capabilities.push({
      key,
      kind: 'cover',
      name: label,
      readOnly: false,
      meta: {
        deviceClass: null,
        supportsPosition,
        supportsTilt,
        supportsStop: true,
        matter: true,
        ...coverNaming,
      },
      ...(haMac ? { haUniqueIds: [`${haMac}-${key}`] } : {}),
      channel: parsed.id,
    });
    const rawPos = asNum(st.current_pos);
    const rawTilt = asNum(st.slat_pos);
    primaryStates.set(key, {
      available: true,
      stale: false,
      lastChanged: nowIso,
      coverState: mapCoverState(st.state),
      ...(supportsPosition && rawPos !== null ? { position: Math.round(clamp(rawPos, 0, 100)) } : {}),
      ...(supportsTilt && rawTilt !== null ? { tilt: Math.round(clamp(rawTilt, 0, 100)) } : {}),
    });
    channels.set(key, { component: 'Cover', id: parsed.id, supportsPosition, supportsTilt });
    addMeteringSubCaps(
      key,
      {
        haMac,
        compType: parsed.type,
        customLabel: coverKeys.length > 1 ? customName : null,
        nameNumber: coverKeys.length > 1 ? parsed.id + 1 : undefined,
        energyMatters: false,
        energyNameKey: 'energy',
      },
      st,
      nowIso,
      capabilities,
      primaryStates,
    );
  }

  // 3. Lights (`light`, `cct`, `rgb`, `rgbw`, `rgbcct`).
  for (const { key, parsed } of lightKeys) {
    const st = asObj(statusMap[key]);
    const cfg = asObj(configMap[key]);
    if (!st) continue;
    const prefix = LIGHT_PREFIXES[parsed.type] as Gen2LightPrefix;
    const customName = asStr(cfg?.name);
    const label = customName ?? (lightKeys.length === 1 ? primaryName : `Light ${parsed.id + 1}`);
    const lightNaming = customName
      ? {}
      : lightKeys.length > 1
        ? { nameKey: 'light' as const, nameNumber: parsed.id + 1 }
        : customDeviceName
          ? {}
          : { nameKey: 'light' as const };
    const supportsColor = prefix === 'RGB' || prefix === 'RGBW' || prefix === 'RGBCCT';
    const supportsColorTemp = prefix === 'CCT' || prefix === 'RGBCCT';
    const ctRange = supportsColorTemp ? extractCtRange(cfg) : {};

    capabilities.push({
      key,
      kind: 'light',
      name: label,
      readOnly: false,
      meta: {
        deviceClass: null,
        supportsBrightness: true,
        supportsColor,
        supportsColorTemp,
        ...(ctRange.min !== undefined ? { minColorTempK: ctRange.min } : {}),
        ...(ctRange.max !== undefined ? { maxColorTempK: ctRange.max } : {}),
        matter: true,
        ...lightNaming,
      },
      ...(haMac ? { haUniqueIds: [`${haMac}-${key}`] } : {}),
      channel: parsed.id,
    });
    const br = asNum(st.brightness);
    const rgb = supportsColor ? extractRgb(st.rgb) : null;
    const ct = supportsColorTemp ? asNum(st.ct) : null;
    primaryStates.set(key, {
      available: true,
      stale: false,
      lastChanged: nowIso,
      on: Boolean(st.output),
      ...(br !== null ? { brightness: Math.round(clamp(br, 0, 100)) } : {}),
      ...(rgb ? { rgb } : {}),
      ...(ct !== null && ct > 0 ? { colorTempK: Math.round(ct) } : {}),
    });
    channels.set(key, {
      component: prefix,
      id: parsed.id,
      supportsColor,
      supportsColorTemp,
      minColorTempK: ctRange.min,
      maxColorTempK: ctRange.max,
    });
    addMeteringSubCaps(
      key,
      {
        haMac,
        compType: parsed.type,
        customLabel: lightKeys.length > 1 ? customName : null,
        nameNumber: lightKeys.length > 1 ? parsed.id + 1 : undefined,
        energyMatters: false,
        energyNameKey: 'energy',
      },
      st,
      nowIso,
      capabilities,
      primaryStates,
    );
  }

  // 4. Inputs (buttons, switch inputs, analog inputs).
  const prevPrimary = prevStates?.get(config.mac);
  for (const { key, parsed } of inputKeys) {
    const st = asObj(statusMap[key]);
    const cfg = asObj(configMap[key]);
    if (!st) continue;
    const customName = asStr(cfg?.name);
    const inputType =
      asStr(cfg?.type)?.toLowerCase() ??
      (st.state === null && asNum(st.percent) === null ? 'button' : 'switch');
    if (inputType === 'button') {
      const label = customName ?? (inputKeys.length === 1 ? 'Button' : `Button ${parsed.id + 1}`);
      const prevBtn = prevPrimary?.get(key);
      capabilities.push({
        key,
        kind: 'button',
        name: label,
        readOnly: true,
        meta: {
          matter: !hasPrimaryControl,
          ...(customName
            ? {}
            : { nameKey: 'button', ...(inputKeys.length > 1 ? { nameNumber: parsed.id + 1 } : {}) }),
        },
        ...(haMac ? { haUniqueIds: [`${haMac}-${key}`] } : {}),
        channel: parsed.id,
      });
      primaryStates.set(key, {
        available: true,
        stale: false,
        lastChanged: prevBtn?.lastChanged ?? nowIso,
        ...(prevBtn?.lastPressedAt ? { lastPressedAt: prevBtn.lastPressedAt } : {}),
      });
    } else if (inputType === 'analog' || asNum(st.percent) !== null) {
      const label = customName ?? `Input ${parsed.id + 1}`;
      const pct = asNum(st.percent);
      capabilities.push({
        key,
        kind: 'sensor',
        name: label,
        readOnly: true,
        meta: readingMeta({
          deviceClass: null,
          unit: '%',
          matter: !hasPrimaryControl,
          ...(customName
            ? {}
            : { nameKey: 'sensor', ...(inputKeys.length > 1 ? { nameNumber: parsed.id + 1 } : {}) }),
        }),
        ...(haMac ? { haUniqueIds: [`${haMac}-${key}-analoginput`] } : {}),
      });
      primaryStates.set(key, {
        available: pct !== null,
        stale: false,
        lastChanged: nowIso,
        ...(pct !== null ? { value: pct, unit: '%' } : {}),
      });
    } else {
      const label = customName ?? (inputKeys.length === 1 ? 'Input' : `Input ${parsed.id + 1}`);
      const active = Boolean(st.state);
      capabilities.push({
        key,
        kind: 'binary',
        name: label,
        readOnly: true,
        meta: readingMeta({
          deviceClass: null,
          unit: null,
          matter: !hasPrimaryControl,
          ...(customName
            ? {}
            : { nameKey: 'digital_input', ...(inputKeys.length > 1 ? { nameNumber: parsed.id + 1 } : {}) }),
        }),
        ...(haMac ? { haUniqueIds: [`${haMac}-${key}-input`] } : {}),
      });
      primaryStates.set(key, {
        available: true,
        stale: false,
        lastChanged: nowIso,
        on: active,
        value: active,
      });
    }
  }

  // 5. PM1 single-channel power/energy meters.
  for (const { key, parsed } of pm1Keys) {
    const st = asObj(statusMap[key]);
    const cfg = asObj(configMap[key]);
    if (!st) continue;
    const hasReturned = asObj(st.ret_aenergy) !== null;
    addMeteringSubCaps(
      key,
      {
        haMac,
        compType: parsed.type,
        customLabel: asStr(cfg?.name),
        nameNumber: pm1Keys.length > 1 ? parsed.id + 1 : undefined,
        energyMatters: true,
        energyNameKey: hasReturned ? 'energy_in' : 'energy',
      },
      st,
      nowIso,
      capabilities,
      primaryStates,
    );
  }

  // 6. EM1 single-phase CT meters (paired with `em1data:<id>`).
  for (const { key, parsed } of em1Keys) {
    const st = asObj(statusMap[key]);
    const cfg = asObj(configMap[key]);
    const dataSt = asObj(statusMap[`em1data:${parsed.id}`]);
    if (!st) continue;
    const customName = asStr(cfg?.name);
    const numOpt = !customName && em1Keys.length > 1 ? { nameNumber: parsed.id + 1 } : {};
    const labelText = (fallback: string): string => {
      if (customName) return `${customName} ${fallback.toLowerCase()}`;
      return em1Keys.length > 1 ? `${fallback} ${parsed.id + 1}` : fallback;
    };
    const keyOpt = (nameKey: HouseNameKey): { nameKey?: HouseNameKey; nameNumber?: number } =>
      customName ? {} : { nameKey, ...numOpt };

    const actPower = asNum(st.act_power);
    if (actPower !== null) {
      const capKey = `${key}:power`;
      capabilities.push({
        key: capKey,
        kind: 'energy',
        name: labelText('Power'),
        readOnly: true,
        meta: readingMeta({ deviceClass: 'power', unit: 'W', matter: true, ...keyOpt('power') }),
        ...(haMac ? { haUniqueIds: [`${haMac}-${key}-power_em1`] } : {}),
      });
      primaryStates.set(capKey, {
        available: true,
        stale: false,
        lastChanged: nowIso,
        value: actPower,
        unit: 'W',
        powerW: Math.round(actPower),
        direction: powerDirection(actPower),
      });
    }

    const totalWh = asNum(dataSt?.total_act_energy);
    if (totalWh !== null) {
      const kwh = round3(totalWh / 1000);
      const capKey = `${key}:energy`;
      capabilities.push({
        key: capKey,
        kind: 'energy',
        name: labelText('Energy'),
        readOnly: true,
        meta: readingMeta({
          deviceClass: 'energy',
          unit: 'kWh',
          matter: em1Keys.length <= 2,
          ...keyOpt('energy_in'),
        }),
        ...(haMac ? { haUniqueIds: [`${haMac}-em1data:${parsed.id}-total_act_energy`] } : {}),
      });
      primaryStates.set(capKey, {
        available: true,
        stale: false,
        lastChanged: nowIso,
        value: kwh,
        unit: 'kWh',
        energyKwh: kwh,
      });
    }

    const retWh = asNum(dataSt?.total_act_ret_energy);
    if (retWh !== null) {
      const kwh = round3(retWh / 1000);
      const capKey = `${key}:ret_energy`;
      capabilities.push({
        key: capKey,
        kind: 'energy',
        name: labelText('Returned energy'),
        readOnly: true,
        meta: readingMeta({ deviceClass: 'energy', unit: 'kWh', matter: false, ...keyOpt('energy_out') }),
        ...(haMac ? { haUniqueIds: [`${haMac}-em1data:${parsed.id}-total_act_ret_energy`] } : {}),
      });
      primaryStates.set(capKey, {
        available: true,
        stale: false,
        lastChanged: nowIso,
        value: kwh,
        unit: 'kWh',
        energyKwh: kwh,
      });
    }

    const voltage = asNum(st.voltage);
    if (voltage !== null) {
      const capKey = `${key}:voltage`;
      capabilities.push({
        key: capKey,
        kind: 'sensor',
        name: labelText('Voltage'),
        readOnly: true,
        meta: readingMeta({ deviceClass: 'voltage', unit: 'V', matter: false, ...keyOpt('voltage') }),
        ...(haMac ? { haUniqueIds: [`${haMac}-${key}-voltage_em1`] } : {}),
      });
      primaryStates.set(capKey, {
        available: true,
        stale: false,
        lastChanged: nowIso,
        value: voltage,
        unit: 'V',
      });
    }
    const current = asNum(st.current);
    if (current !== null) {
      const capKey = `${key}:current`;
      capabilities.push({
        key: capKey,
        kind: 'sensor',
        name: labelText('Current'),
        readOnly: true,
        meta: readingMeta({ deviceClass: 'current', unit: 'A', matter: false, ...keyOpt('current') }),
        ...(haMac ? { haUniqueIds: [`${haMac}-${key}-current_em1`] } : {}),
      });
      primaryStates.set(capKey, {
        available: true,
        stale: false,
        lastChanged: nowIso,
        value: current,
        unit: 'A',
      });
    }
    const freq = asNum(st.freq);
    if (freq !== null) {
      const capKey = `${key}:frequency`;
      capabilities.push({
        key: capKey,
        kind: 'sensor',
        name: labelText('Frequency'),
        readOnly: true,
        meta: readingMeta({ deviceClass: 'frequency', unit: 'Hz', matter: false, ...keyOpt('frequency') }),
        ...(haMac ? { haUniqueIds: [`${haMac}-${key}-freq_em1`] } : {}),
      });
      primaryStates.set(capKey, {
        available: true,
        stale: false,
        lastChanged: nowIso,
        value: freq,
        unit: 'Hz',
      });
    }
  }

  // 7. EM 3-phase CT meters (Pro 3EM / 3EM Gen3, paired with `emdata:<id>`).
  const phaseDefs: readonly { field: 'a' | 'b' | 'c'; phase: HousePhase }[] = [
    { field: 'a', phase: 'L1' },
    { field: 'b', phase: 'L2' },
    { field: 'c', phase: 'L3' },
  ];
  for (const { key, parsed } of emKeys) {
    const st = asObj(statusMap[key]);
    const dataSt = asObj(statusMap[`emdata:${parsed.id}`]);
    if (!st) continue;

    const totalPower = asNum(st.total_act_power);
    if (totalPower !== null) {
      const capKey = `${key}:total_power`;
      capabilities.push({
        key: capKey,
        kind: 'energy',
        name: 'Power',
        readOnly: true,
        meta: readingMeta({ deviceClass: 'power', unit: 'W', matter: true, nameKey: 'power' }),
        ...(haMac ? { haUniqueIds: [`${haMac}-${key}-total_act_power`] } : {}),
      });
      primaryStates.set(capKey, {
        available: true,
        stale: false,
        lastChanged: nowIso,
        value: totalPower,
        unit: 'W',
        powerW: Math.round(totalPower),
        direction: powerDirection(totalPower),
      });
    }

    for (const { field, phase } of phaseDefs) {
      const p = asNum(st[`${field}_act_power`]);
      if (p !== null) {
        const capKey = `${key}:${field}_power`;
        capabilities.push({
          key: capKey,
          kind: 'energy',
          name: `Power ${phase}`,
          readOnly: true,
          meta: readingMeta({ deviceClass: 'power', unit: 'W', phase, matter: true, nameKey: 'power' }),
          ...(haMac ? { haUniqueIds: [`${haMac}-${key}-${field}_act_power`] } : {}),
        });
        primaryStates.set(capKey, {
          available: true,
          stale: false,
          lastChanged: nowIso,
          value: p,
          unit: 'W',
          powerW: Math.round(p),
          direction: powerDirection(p),
        });
      }
    }

    const totalWh = asNum(dataSt?.total_act);
    if (totalWh !== null) {
      const kwh = round3(totalWh / 1000);
      const capKey = `${key}:total_energy`;
      capabilities.push({
        key: capKey,
        kind: 'energy',
        name: 'Energy',
        readOnly: true,
        meta: readingMeta({ deviceClass: 'energy', unit: 'kWh', matter: false, nameKey: 'energy_in' }),
        ...(haMac ? { haUniqueIds: [`${haMac}-emdata:${parsed.id}-total_act`] } : {}),
      });
      primaryStates.set(capKey, {
        available: true,
        stale: false,
        lastChanged: nowIso,
        value: kwh,
        unit: 'kWh',
        energyKwh: kwh,
      });
    }

    const totalRetWh = asNum(dataSt?.total_act_ret);
    if (totalRetWh !== null) {
      const kwh = round3(totalRetWh / 1000);
      const capKey = `${key}:total_ret_energy`;
      capabilities.push({
        key: capKey,
        kind: 'energy',
        name: 'Returned energy',
        readOnly: true,
        meta: readingMeta({ deviceClass: 'energy', unit: 'kWh', matter: false, nameKey: 'energy_out' }),
        ...(haMac ? { haUniqueIds: [`${haMac}-emdata:${parsed.id}-total_act_ret`] } : {}),
      });
      primaryStates.set(capKey, {
        available: true,
        stale: false,
        lastChanged: nowIso,
        value: kwh,
        unit: 'kWh',
        energyKwh: kwh,
      });
    }

    for (const { field, phase } of phaseDefs) {
      const eWh = asNum(dataSt?.[`${field}_total_act_energy`]);
      if (eWh !== null) {
        const kwh = round3(eWh / 1000);
        const capKey = `${key}:${field}_energy`;
        capabilities.push({
          key: capKey,
          kind: 'energy',
          name: `Energy ${phase}`,
          readOnly: true,
          meta: readingMeta({
            deviceClass: 'energy',
            unit: 'kWh',
            phase,
            matter: false,
            nameKey: 'energy_in',
          }),
          ...(haMac ? { haUniqueIds: [`${haMac}-emdata:${parsed.id}-${field}_total_act_energy`] } : {}),
        });
        primaryStates.set(capKey, {
          available: true,
          stale: false,
          lastChanged: nowIso,
          value: kwh,
          unit: 'kWh',
          energyKwh: kwh,
        });
      }
      const v = asNum(st[`${field}_voltage`]);
      if (v !== null) {
        const capKey = `${key}:${field}_voltage`;
        capabilities.push({
          key: capKey,
          kind: 'sensor',
          name: `Voltage ${phase}`,
          readOnly: true,
          meta: readingMeta({ deviceClass: 'voltage', unit: 'V', phase, matter: false, nameKey: 'voltage' }),
          ...(haMac ? { haUniqueIds: [`${haMac}-${key}-${field}_voltage`] } : {}),
        });
        primaryStates.set(capKey, {
          available: true,
          stale: false,
          lastChanged: nowIso,
          value: v,
          unit: 'V',
        });
      }
      const cur = asNum(st[`${field}_current`]);
      if (cur !== null) {
        const capKey = `${key}:${field}_current`;
        capabilities.push({
          key: capKey,
          kind: 'sensor',
          name: `Current ${phase}`,
          readOnly: true,
          meta: readingMeta({ deviceClass: 'current', unit: 'A', phase, matter: false, nameKey: 'current' }),
          ...(haMac ? { haUniqueIds: [`${haMac}-${key}-${field}_current`] } : {}),
        });
        primaryStates.set(capKey, {
          available: true,
          stale: false,
          lastChanged: nowIso,
          value: cur,
          unit: 'A',
        });
      }
    }
  }

  // 8. Temperature, Humidity, Smoke, Flood, DevicePower (battery).
  tempKeys.forEach(({ key, parsed }, idx) => {
    const st = asObj(statusMap[key]);
    const cfg = asObj(configMap[key]);
    if (!st) return;
    const tC = asNum(st.tC);
    const customName = asStr(cfg?.name);
    const isExternalProbe = parsed.id >= 100;
    const defaultNameKey: HouseNameKey = isExternalProbe ? 'external_temperature' : 'temperature';
    const label = customName ?? (tempKeys.length === 1 ? 'Temperature' : `Temperature ${idx + 1}`);
    capabilities.push({
      key,
      kind: 'sensor',
      name: label,
      readOnly: true,
      meta: readingMeta({
        deviceClass: 'temperature',
        unit: '°C',
        matter: true,
        ...(customName
          ? {}
          : { nameKey: defaultNameKey, ...(tempKeys.length > 1 ? { nameNumber: idx + 1 } : {}) }),
      }),
      // HA 2026.12.0 (`shelly/utils.py`) migrated `-temperature_0` to `-temperature_tc`.
      ...(haMac ? { haUniqueIds: [`${haMac}-${key}-temperature_tc`, `${haMac}-${key}-temperature_0`] } : {}),
    });
    primaryStates.set(key, {
      available: tC !== null,
      stale: false,
      lastChanged: nowIso,
      ...(tC !== null ? { value: tC, temperature: tC, unit: '°C' } : {}),
    });
  });

  humKeys.forEach(({ key }, idx) => {
    const st = asObj(statusMap[key]);
    const cfg = asObj(configMap[key]);
    if (!st) return;
    const rh = asNum(st.rh);
    const customName = asStr(cfg?.name);
    const label = customName ?? (humKeys.length === 1 ? 'Humidity' : `Humidity ${idx + 1}`);
    capabilities.push({
      key,
      kind: 'sensor',
      name: label,
      readOnly: true,
      meta: readingMeta({
        deviceClass: 'humidity',
        unit: '%',
        matter: true,
        ...(customName
          ? {}
          : { nameKey: 'humidity', ...(humKeys.length > 1 ? { nameNumber: idx + 1 } : {}) }),
      }),
      ...(haMac ? { haUniqueIds: [`${haMac}-${key}-humidity_rh`, `${haMac}-${key}-humidity_0`] } : {}),
    });
    primaryStates.set(key, {
      available: rh !== null,
      stale: false,
      lastChanged: nowIso,
      ...(rh !== null ? { value: rh, unit: '%' } : {}),
    });
  });

  for (const { key, parsed } of smokeKeys) {
    const st = asObj(statusMap[key]);
    const cfg = asObj(configMap[key]);
    if (!st) continue;
    const alarm = Boolean(st.alarm);
    const customName = asStr(cfg?.name);
    const label = customName ?? (smokeKeys.length === 1 ? 'Smoke' : `Smoke ${parsed.id + 1}`);
    capabilities.push({
      key,
      kind: 'binary',
      name: label,
      readOnly: true,
      meta: readingMeta({
        deviceClass: 'smoke',
        unit: null,
        matter: true,
        ...(customName
          ? {}
          : { nameKey: 'smoke', ...(smokeKeys.length > 1 ? { nameNumber: parsed.id + 1 } : {}) }),
      }),
      ...(haMac ? { haUniqueIds: [`${haMac}-${key}-smoke`] } : {}),
    });
    primaryStates.set(key, { available: true, stale: false, lastChanged: nowIso, on: alarm, value: alarm });
  }

  for (const { key, parsed } of floodKeys) {
    const st = asObj(statusMap[key]);
    const cfg = asObj(configMap[key]);
    if (!st) continue;
    const alarm = Boolean(st.alarm);
    const customName = asStr(cfg?.name);
    const label = customName ?? (floodKeys.length === 1 ? 'Water leak' : `Water leak ${parsed.id + 1}`);
    capabilities.push({
      key,
      kind: 'binary',
      name: label,
      readOnly: true,
      meta: readingMeta({
        deviceClass: 'moisture',
        unit: null,
        matter: true,
        ...(customName
          ? {}
          : { nameKey: 'water_leak', ...(floodKeys.length > 1 ? { nameNumber: parsed.id + 1 } : {}) }),
      }),
      ...(haMac ? { haUniqueIds: [`${haMac}-${key}-flood`] } : {}),
    });
    primaryStates.set(key, { available: true, stale: false, lastChanged: nowIso, on: alarm, value: alarm });
  }

  for (const { key } of devPowerKeys) {
    const st = asObj(statusMap[key]);
    if (!st) continue;
    const bat = asObj(st.battery);
    const pct = asNum(bat?.percent);
    if (pct !== null) {
      const capKey = `${key}:battery`;
      capabilities.push({
        key: capKey,
        kind: 'sensor',
        name: 'Battery',
        readOnly: true,
        meta: readingMeta({ deviceClass: 'battery', unit: '%', matter: true, nameKey: 'battery' }),
        ...(haMac ? { haUniqueIds: [`${haMac}-${key}-battery`] } : {}),
      });
      primaryStates.set(capKey, {
        available: true,
        stale: false,
        lastChanged: nowIso,
        value: pct,
        unit: '%',
      });
    }
    const ext = asObj(st.external);
    if (typeof ext?.present === 'boolean') {
      const capKey = `${key}:external`;
      capabilities.push({
        key: capKey,
        kind: 'binary',
        name: 'External power',
        readOnly: true,
        meta: readingMeta({ deviceClass: 'plug', unit: null, matter: false, nameKey: 'external_power' }),
        ...(haMac ? { haUniqueIds: [`${haMac}-${key}-external_power`] } : {}),
      });
      primaryStates.set(capKey, {
        available: true,
        stale: false,
        lastChanged: nowIso,
        on: ext.present,
        value: ext.present,
      });
    }
  }

  const devices: NativeDevice[] = [
    {
      key: config.mac,
      name: primaryName,
      manufacturer: 'Shelly',
      model: friendlyModelName(config.model, config.app),
      suggestedRoom: null,
      capabilities,
    },
  ];
  const states = new Map<string, Map<string, HouseCapabilityState>>([[config.mac, primaryStates]]);
  const bluLastSeenMs = new Map<string, number>();
  const bluEventTargets = new Map<string, { deviceKey: string; capabilityKey: string }>();

  // 9. Dynamic BTHome / Shelly BLU sub-devices reachable through this Gen2+/3/4 device.
  const btDevices: Gen2DynamicComponent[] = [];
  const btSensors: Gen2DynamicComponent[] = [];
  for (const comp of dynamicComponents) {
    const parsed = parseCompKey(comp.key);
    if (!parsed) continue;
    if (parsed.type === 'bthomedevice') btDevices.push(comp);
    else if (parsed.type === 'bthomesensor') btSensors.push(comp);
  }

  for (const btDev of btDevices) {
    const addr = normalizeMac(btDev.config.addr);
    if (!addr) continue;
    const bluKey = `blu:${addr}`;
    const devStatus = asObj(statusMap[btDev.key]) ?? btDev.status;
    const uiMeta = asObj(asObj(btDev.config.meta)?.ui);
    const localName = asStr(uiMeta?.local_name);
    const devName =
      asStr(btDev.config.name) ??
      (localName ? `${localName} (${shortMac(addr)})` : `Shelly BLU (${shortMac(addr)})`);
    const bluCaps: NativeCapability[] = [];
    const bluStates = new Map<string, HouseCapabilityState>();
    const prevBlu = prevStates?.get(bluKey);

    let lastSeenMs = 0;
    const devTs = asNum(devStatus.last_updated_ts);
    if (devTs !== null && devTs > 0) lastSeenMs = Math.max(lastSeenMs, Math.round(devTs * 1000));

    let hasBatterySensor = false;
    let firstButtonCapKey: string | null = null;
    const objIdCounts = new Map<number, number>();
    for (const btSen of btSensors) {
      if (normalizeMac(btSen.config.addr) !== addr) continue;
      const oid = asNum(btSen.config.obj_id);
      if (oid !== null && oid in BTHOME_SPECS) objIdCounts.set(oid, (objIdCounts.get(oid) ?? 0) + 1);
    }
    const objIdSeen = new Map<number, number>();

    const bluColonMac = haColonMac(addr);
    for (const btSen of btSensors) {
      const senAddr = normalizeMac(btSen.config.addr);
      if (senAddr !== addr) continue;
      const objId = asNum(btSen.config.obj_id);
      if (objId === null) continue;
      const spec = BTHOME_SPECS[objId];
      if (!spec) continue;
      const occ = objIdSeen.get(objId) ?? 0;
      objIdSeen.set(objId, occ + 1);
      const multipleOfKind = (objIdCounts.get(objId) ?? 1) > 1;
      const senIdx = asNum(btSen.config.idx);
      const numForKind = multipleOfKind ? (senIdx !== null && senIdx >= 0 ? senIdx + 1 : occ + 1) : undefined;

      const senStatus = asObj(statusMap[btSen.key]) ?? btSen.status;
      const senTs = asNum(senStatus.last_updated_ts);
      if (senTs !== null && senTs > 0) lastSeenMs = Math.max(lastSeenMs, Math.round(senTs * 1000));

      const customSenName = asStr(btSen.config.name);
      const capName = customSenName ?? (numForKind !== undefined ? `${spec.name} ${numForKind}` : spec.name);
      if (objId === 1) hasBatterySensor = true;
      if (spec.kind === 'button' && !firstButtonCapKey) firstButtonCapKey = btSen.key;

      // Home Assistant 2026.12.0 (`homeassistant/components/bthome/{sensor,binary_sensor,event}.py` and
      // `bluetooth/passive_update_processor.py`) builds `{AA:BB:CC:DD:EE:FF}-{key}[_{n}]`.
      const bthomeSuffix = numForKind !== undefined ? `${spec.haKey}_${numForKind}` : spec.haKey;
      bluCaps.push({
        key: btSen.key,
        kind: spec.kind,
        name: capName,
        readOnly: true,
        meta: readingMeta({
          deviceClass: spec.deviceClass,
          unit: spec.unit,
          isContact: spec.isContact,
          matter: spec.matter,
          ...(customSenName
            ? {}
            : {
                nameKey: spec.nameKey,
                ...(numForKind !== undefined ? { nameNumber: numForKind } : {}),
              }),
        }),
        haUniqueIds: [`${bluColonMac}-${bthomeSuffix}`],
      });

      const val = senStatus.value;
      const tsIso = senTs !== null && senTs > 0 ? new Date(Math.round(senTs * 1000)).toISOString() : nowIso;
      if (spec.kind === 'binary') {
        const active = typeof val === 'boolean' ? val : typeof val === 'number' ? val !== 0 : null;
        bluStates.set(btSen.key, {
          available: active !== null,
          stale: false,
          lastChanged: tsIso,
          ...(active !== null
            ? { on: active, value: active, ...(spec.isContact ? { contactOpen: active } : {}) }
            : {}),
        });
      } else if (spec.kind === 'button') {
        const prevBtn = prevBlu?.get(btSen.key);
        bluStates.set(btSen.key, {
          available: true,
          stale: false,
          lastChanged: prevBtn?.lastChanged ?? tsIso,
          ...(prevBtn?.lastPressedAt ? { lastPressedAt: prevBtn.lastPressedAt } : {}),
        });
        bluEventTargets.set(btSen.key, { deviceKey: bluKey, capabilityKey: btSen.key });
      } else {
        const numVal = asNum(val);
        bluStates.set(btSen.key, {
          available: numVal !== null,
          stale: false,
          lastChanged: tsIso,
          ...(numVal !== null
            ? {
                value: numVal,
                ...(spec.unit ? { unit: spec.unit } : {}),
                ...(spec.deviceClass === 'temperature' ? { temperature: numVal } : {}),
              }
            : {}),
        });
      }
    }

    if (!hasBatterySensor) {
      const batPct = asNum(devStatus.battery);
      if (batPct !== null) {
        const batKey = `${btDev.key}:battery`;
        bluCaps.push({
          key: batKey,
          kind: 'sensor',
          name: 'Battery',
          readOnly: true,
          meta: readingMeta({ deviceClass: 'battery', unit: '%', matter: true, nameKey: 'battery' }),
          haUniqueIds: [`${bluColonMac}-battery`],
        });
        bluStates.set(batKey, {
          available: true,
          stale: false,
          lastChanged: nowIso,
          value: batPct,
          unit: '%',
        });
      }
    }

    if (firstButtonCapKey) {
      bluEventTargets.set(btDev.key, { deviceKey: bluKey, capabilityKey: firstButtonCapKey });
    }

    if (bluCaps.length > 0) {
      devices.push({
        key: bluKey,
        name: devName,
        manufacturer: 'Shelly',
        model: localName ?? 'Shelly BLU',
        suggestedRoom: null,
        capabilities: bluCaps,
      });
      states.set(bluKey, bluStates);
      bluLastSeenMs.set(bluKey, lastSeenMs > 0 ? lastSeenMs : nowMs);
    }
  }

  const wakeFromStatus = asNum(sysStatus?.wakeup_period);
  const wakeFromCfg = asNum(asObj(sysCfg?.sleep)?.wakeup_period);
  const wakeIntervalSec =
    wakeFromStatus !== null && wakeFromStatus > 0
      ? Math.round(wakeFromStatus)
      : wakeFromCfg !== null && wakeFromCfg > 0
        ? Math.round(wakeFromCfg)
        : null;

  return { devices, states, channels, wakeIntervalSec, bluLastSeenMs, bluEventTargets };
}

/** Merges a partial `NotifyStatus` / `NotifyFullStatus` params object into the cached Gen2+ status map. */
export function mergeGen2Status(target: Record<string, unknown>, delta: Record<string, unknown>): boolean {
  let updated = false;
  for (const [key, val] of Object.entries(delta)) {
    if (key === 'ts') continue;
    const patch = asObj(val);
    if (!patch) continue;
    const existing = asObj(target[key]);
    target[key] = existing ? { ...existing, ...patch } : { ...patch };
    updated = true;
  }
  return updated;
}
