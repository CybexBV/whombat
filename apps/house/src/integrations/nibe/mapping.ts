// Pure mapping from Nibe CSV registers to Whombat's house model (sensors, energy readings and owner settings).
import type {
  HouseActionCommand,
  HouseActionErrorCode,
  HouseCapabilityKind,
  HouseCapabilityMeta,
  HouseCapabilityState,
} from '@whombat/core';
import type { NativeCapability, NativeDevice } from '../integration.js';
import { type NibeConfig, type NibeRegister, type NibeTransportKind, registerKey } from './schema.js';
import { fitsSize, isDisconnectedSentinel, scaleValue, unscaleValue } from './value.js';

const MAX_MATTER_READINGS = 4;

/** Power units mapped to Whombat's `energy` capability kind with `powerW`. */
function isPowerUnit(unit: string | null): boolean {
  if (!unit) return false;
  const u = unit.trim();
  return u === 'W' || u === 'kW';
}

/** Cumulative energy units mapped to Whombat's `energy` capability kind with `energyKwh`. */
function isEnergyUnit(unit: string | null): boolean {
  if (!unit) return false;
  const u = unit.trim();
  return u === 'Wh' || u === 'kWh' || u === 'MWh';
}

export function isTemperatureUnit(unit: string | null): boolean {
  if (!unit) return false;
  const u = unit.trim();
  return u === '°C' || u === '°F' || u === 'C' || u === 'F';
}

/** Infers a Whombat capability device class from a register's unit and title. */
export function inferDeviceClass(reg: Pick<NibeRegister, 'unit' | 'title'>): string | null {
  const u = reg.unit?.trim() ?? '';
  if (isTemperatureUnit(u)) return 'temperature';
  if (isPowerUnit(u)) return 'power';
  if (isEnergyUnit(u)) return 'energy';
  if (u === 'Hz') return 'frequency';
  if (u === 'A') return 'current';
  if (u === 'V') return 'voltage';
  if (u === 'bar' || u === 'Pa' || u === 'kPa') return 'pressure';
  if (u === '%' && /humid|vocht/i.test(reg.title)) return 'humidity';
  return null;
}

/**
 * Writable registers map to owner settings only when the export defines explicit Min/Max bounds.
 * Rows without Min/Max stay read-only so Whombat never invents a writable range from Info text alone.
 */
export function isWritableOwnerSetting(reg: NibeRegister): boolean {
  if (!reg.writable) return false;
  return reg.rawMin !== null && reg.rawMax !== null && reg.rawMin < reg.rawMax;
}

function searchText(reg: Pick<NibeRegister, 'title' | 'info'>): string {
  return `${reg.title} ${reg.info}`;
}

const PRESELECT_SENSOR_PATTERNS: readonly RegExp[] = [
  // Outdoor temperature (BT1)
  /\bbt1\b|outdoor\s*temp|buitentemp|utetemp/i,
  // Supply temperature (BT2 / BT25)
  /\bbt2\b|\bbt25\b|supply\s*(?:line\s*)?temp|flow\s*line|aanvoertemp|framledning/i,
  // Return temperature (BT3)
  /\bbt3\b|return\s*(?:line\s*)?temp|retourtemp|returtemp/i,
  // Hot water temperature (BT6 / BT7)
  /\bbt6\b|\bbt7\b|hot\s*water\s*(?:top|charging|start|temp)|warm\s*water\s*temp|varmvatten/i,
  // Room temperature (BT50)
  /\bbt50\b|room\s*temp|kamertemp|rumstemp/i,
  // Compressor frequency
  /compressor\s*freq|current\s*comp(?:ressor)?\s*freq|compressorfrequentie|kompressorfrekvens/i,
  // Degree minutes
  /degree\s*min|gradenminuten|gradminuter/i,
  // Heat medium flow (BF1)
  /\bbf1\b|heat\s*medium\s*flow|flow\s*sensor|brine\s*flow/i,
  // Electrical addition
  /electr(?:ic|ical)\s*add|int\.?\s*el\.?\s*add|addition\s*power|bijverwarming|eltillsats/i,
];

const CURRENT_POWER_PATTERN =
  /current\s*power|total\s*power|power\s*(?:usage|consumption)|huidig\s*vermogen|aktuell\s*effekt/i;

const DEGREE_MINUTES_PATTERN = /degree\s*min|gradenminuten|gradminuter/i;

const PRESELECT_SETTING_PATTERNS: readonly RegExp[] = [
  // Hot water boost / temporary lux
  /temporary\s*lux|more\s*hot\s*water|hot\s*water\s*boost|extra\s*(?:hot|warm)\s*water|tijdelijke\s*luxe/i,
  // Heating offset
  /heat(?:ing)?\s*(?:curve\s*)?offset|offset\s*(?:climate|s1|heat)|stooklijn.*verschuiv|förskjutning/i,
];

/** Sensible default preselection for the `choose` setup step, driven purely by the export's own descriptions. */
export function isPreselectedRegister(reg: NibeRegister): boolean {
  const text = searchText(reg);
  if (reg.unit === 'DM' || reg.unit === 'GM' || reg.unit === 'GRD MIN' || DEGREE_MINUTES_PATTERN.test(text)) {
    return true;
  }
  if (isWritableOwnerSetting(reg)) {
    return PRESELECT_SETTING_PATTERNS.some((re) => re.test(text));
  }
  if (CURRENT_POWER_PATTERN.test(text) && isPowerUnit(reg.unit)) {
    return true;
  }
  return PRESELECT_SENSOR_PATTERNS.some((re) => re.test(text));
}

const MATTER_PRIORITY: readonly RegExp[] = [
  /\bbt1\b|outdoor\s*temp|buitentemp/i,
  /\bbt2\b|\bbt25\b|supply\s*(?:line\s*)?temp|aanvoertemp/i,
  /\bbt6\b|\bbt7\b|hot\s*water\s*(?:top|charging|temp)|warm\s*water/i,
  /compressor\s*freq|current\s*power|total\s*power|power\s*(?:usage|consumption)/i,
  /\bbt50\b|room\s*temp|\bbt3\b|return\s*temp/i,
];

/** Picks at most four read-only readings to surface as primary (`matter: true`) on the heat pump card. */
export function selectMatterRegisterKeys(
  transport: NibeTransportKind,
  registers: readonly NibeRegister[],
): Set<string> {
  const readOnly = registers.filter((r) => !isWritableOwnerSetting(r));
  const picked = new Set<string>();

  for (const pattern of MATTER_PRIORITY) {
    if (picked.size >= MAX_MATTER_READINGS) break;
    const match = readOnly.find((r) => !picked.has(registerKey(transport, r)) && pattern.test(searchText(r)));
    if (match) picked.add(registerKey(transport, match));
  }

  for (const reg of readOnly) {
    if (picked.size >= MAX_MATTER_READINGS) break;
    picked.add(registerKey(transport, reg));
  }
  return picked;
}

/** Maps a single imported Nibe register to a Whombat `NativeCapability` (never everyday controls). */
export function registerToCapability(
  transport: NibeTransportKind,
  reg: NibeRegister,
  matter: boolean,
): NativeCapability {
  const key = registerKey(transport, reg);

  if (isWritableOwnerSetting(reg)) {
    const isSelect = Boolean(reg.options && reg.options.length >= 2);
    const meta: Partial<HouseCapabilityMeta> = isSelect
      ? {
          deviceClass: null,
          unit: null,
          min: null,
          max: null,
          step: null,
          haDomain: 'select',
          options: reg.options?.map((o) => o.label),
          matter: false,
        }
      : {
          deviceClass: inferDeviceClass(reg),
          unit: reg.unit,
          min: reg.rawMin !== null ? scaleValue(reg.rawMin, reg.factor) : null,
          max: reg.rawMax !== null ? scaleValue(reg.rawMax, reg.factor) : null,
          step: scaleValue(1, reg.factor),
          haDomain: 'number',
          matter: false,
        };
    return {
      key,
      kind: 'button',
      name: reg.title,
      readOnly: false,
      meta,
    };
  }

  const deviceClass = inferDeviceClass(reg);
  const kind: HouseCapabilityKind = deviceClass === 'power' || deviceClass === 'energy' ? 'energy' : 'sensor';

  return {
    key,
    kind,
    name: reg.title,
    readOnly: true,
    meta: {
      deviceClass,
      unit: reg.unit,
      min: null,
      max: null,
      step: null,
      matter,
    },
  };
}

/** Builds the single Whombat `NativeDevice` representing this configured Nibe heat pump. */
export function buildNibeDevice(config: NibeConfig): NativeDevice {
  const matterKeys = selectMatterRegisterKeys(config.transport, config.registers);
  const capabilities = config.registers.map((reg) => {
    const key = registerKey(config.transport, reg);
    return registerToCapability(config.transport, reg, matterKeys.has(key));
  });

  // Order primary readings first, then extra readings, then owner settings under More detail.
  capabilities.sort((a, b) => {
    const rank = (c: NativeCapability): number => {
      if (c.readOnly && c.meta.matter) return 0;
      if (c.readOnly) return 1;
      return 2;
    };
    return rank(a) - rank(b);
  });

  return {
    key: config.deviceKey,
    name: config.name,
    manufacturer: 'NIBE',
    model: config.model,
    suggestedRoom: null,
    capabilities,
  };
}

/** Translates a decoded raw integer register reading into Whombat's `HouseCapabilityState`. */
export function rawToCapabilityState(
  reg: NibeRegister,
  raw: number,
  nowMs: number,
  stale = false,
): HouseCapabilityState {
  const lastChanged = new Date(nowMs).toISOString();
  const deviceClass = inferDeviceClass(reg);
  const isTemp = deviceClass === 'temperature';
  const writableSetting = isWritableOwnerSetting(reg);
  const sentinelAllowedBySettingBounds =
    writableSetting && reg.rawMin !== null && reg.rawMax !== null && raw >= reg.rawMin && raw <= reg.rawMax;

  if (!sentinelAllowedBySettingBounds && isDisconnectedSentinel(raw, reg.size)) {
    return {
      available: false,
      stale,
      lastChanged,
      value: null,
      ...(isTemp ? { temperature: null } : {}),
      ...(reg.unit ? { unit: reg.unit } : {}),
    };
  }

  if (isWritableOwnerSetting(reg) && reg.options && reg.options.length >= 2) {
    const matched = reg.options.find((o) => o.raw === raw);
    return {
      available: true,
      stale,
      lastChanged,
      value: matched ? matched.label : String(raw),
    };
  }

  const scaled = scaleValue(raw, reg.factor);

  if (isWritableOwnerSetting(reg)) {
    return {
      available: true,
      stale,
      lastChanged,
      value: scaled,
      ...(reg.unit ? { unit: reg.unit } : {}),
    };
  }

  if (deviceClass === 'power') {
    const watts = reg.unit === 'kW' ? Math.round(scaled * 1000) : Math.round(scaled);
    return {
      available: true,
      stale,
      lastChanged,
      value: scaled,
      unit: reg.unit,
      powerW: watts,
      direction: watts > 15 ? 'import' : watts < -15 ? 'export' : 'idle',
    };
  }

  if (deviceClass === 'energy') {
    const kwh = reg.unit === 'Wh' ? scaled / 1000 : reg.unit === 'MWh' ? scaled * 1000 : scaled;
    return {
      available: true,
      stale,
      lastChanged,
      value: scaled,
      unit: reg.unit,
      energyKwh: kwh,
    };
  }

  return {
    available: true,
    stale,
    lastChanged,
    value: scaled,
    ...(reg.unit ? { unit: reg.unit } : {}),
    ...(isTemp ? { temperature: scaled } : {}),
  };
}

export type SettingWriteValidation =
  | { ok: true; raw: number }
  | { ok: false; errorCode: HouseActionErrorCode };

/**
 * Validates an owner setting write against the export's exact bounds and options before sending anything
 * over NibeGW or Modbus TCP. Never allows a value outside the export's documented min/max or choices.
 */
export function validateSettingWrite(reg: NibeRegister, action: HouseActionCommand): SettingWriteValidation {
  if (!isWritableOwnerSetting(reg)) {
    return { ok: false, errorCode: 'read_only' };
  }
  if (action.kind !== 'set_value') {
    return { ok: false, errorCode: 'unsupported' };
  }

  // Select-style owner setting: accept exact option label (case-insensitive) or exact option raw number.
  if (reg.options && reg.options.length >= 2) {
    let matched: { raw: number; label: string } | undefined;
    if (typeof action.value === 'string') {
      const want = action.value.trim().toLowerCase();
      matched = reg.options.find((o) => o.label.toLowerCase() === want);
      if (!matched) return { ok: false, errorCode: 'unsupported' };
    } else if (typeof action.value === 'number' && Number.isInteger(action.value)) {
      matched = reg.options.find((o) => o.raw === action.value);
      if (!matched) return { ok: false, errorCode: 'out_of_range' };
    } else {
      return { ok: false, errorCode: 'unsupported' };
    }
    if (!fitsSize(matched.raw, reg.size)) return { ok: false, errorCode: 'out_of_range' };
    if (reg.rawMin !== null && matched.raw < reg.rawMin) return { ok: false, errorCode: 'out_of_range' };
    if (reg.rawMax !== null && matched.raw > reg.rawMax) return { ok: false, errorCode: 'out_of_range' };
    return { ok: true, raw: matched.raw };
  }

  // Number-style owner setting: require a finite number strictly within the export's min and max.
  if (typeof action.value !== 'number' || !Number.isFinite(action.value)) {
    return { ok: false, errorCode: 'unsupported' };
  }
  if (reg.rawMin === null || reg.rawMax === null || reg.rawMin >= reg.rawMax) {
    return { ok: false, errorCode: 'read_only' };
  }

  const scaledMin = scaleValue(reg.rawMin, reg.factor);
  const scaledMax = scaleValue(reg.rawMax, reg.factor);
  if (action.value < scaledMin - 1e-9 || action.value > scaledMax + 1e-9) {
    return { ok: false, errorCode: 'out_of_range' };
  }

  const raw = unscaleValue(action.value, reg.factor);
  if (raw < reg.rawMin || raw > reg.rawMax || !fitsSize(raw, reg.size)) {
    return { ok: false, errorCode: 'out_of_range' };
  }
  return { ok: true, raw };
}
