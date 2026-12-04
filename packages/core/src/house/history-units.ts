/**
 * Unit normalization, conversion, and numeric-with-unit capability classification for Whombat House history.
 *
 * Pure ES2023 (no I/O, no Node-only APIs). Canonical storage units keep energy sums consistent across
 * mixed devices (`Wh`/`kWh`/`MWh`), let Home Assistant imports merge cleanly across unit differences,
 * and let a house switch display temperature unit (`°C` ↔ `°F`) without rewriting stored rows.
 */
import type {
  HouseCapabilityKind,
  HouseCapabilityMeta,
  HouseCapabilityState,
  HouseEngineKind,
  HouseTempUnit,
} from '../domain/house.js';
import type { HouseHistoryStatKind } from '../domain/house-history.js';
import type { HouseNameKey } from '../domain/house-names.js';
import { formatTempUnit, parseTempUnit } from './classify.js';

export type HouseUnitFamily =
  | 'energy'
  | 'power'
  | 'temperature'
  | 'volume'
  | 'voltage'
  | 'current'
  | 'pressure'
  | 'frequency'
  | 'speed'
  | 'other';

interface LinearUnitSpec {
  family: Exclude<HouseUnitFamily, 'other'>;
  canonicalUnit: string;
  /** Converts a value from this unit to canonical: `value * scale + offset`. */
  toCanonical: (v: number) => number;
  /** Converts a value from canonical to this unit. */
  fromCanonical: (v: number) => number;
  /** Converts a difference/delta from this unit to canonical (no offset). */
  deltaToCanonical: (d: number) => number;
  /** Converts a difference/delta from canonical to this unit (no offset). */
  deltaFromCanonical: (d: number) => number;
}

function ratioUnit(
  family: Exclude<HouseUnitFamily, 'other' | 'temperature'>,
  canonicalUnit: string,
  factorToCanonical: number,
): LinearUnitSpec {
  return {
    family,
    canonicalUnit,
    toCanonical: (v) => v * factorToCanonical,
    fromCanonical: (v) => v / factorToCanonical,
    deltaToCanonical: (d) => d * factorToCanonical,
    deltaFromCanonical: (d) => d / factorToCanonical,
  };
}

const TEMP_C: LinearUnitSpec = {
  family: 'temperature',
  canonicalUnit: '°C',
  toCanonical: (v) => v,
  fromCanonical: (v) => v,
  deltaToCanonical: (d) => d,
  deltaFromCanonical: (d) => d,
};

const TEMP_F: LinearUnitSpec = {
  family: 'temperature',
  canonicalUnit: '°C',
  toCanonical: (v) => ((v - 32) * 5) / 9,
  fromCanonical: (v) => (v * 9) / 5 + 32,
  deltaToCanonical: (d) => (d * 5) / 9,
  deltaFromCanonical: (d) => (d * 9) / 5,
};

const TEMP_K: LinearUnitSpec = {
  family: 'temperature',
  canonicalUnit: '°C',
  toCanonical: (v) => v - 273.15,
  fromCanonical: (v) => v + 273.15,
  deltaToCanonical: (d) => d,
  deltaFromCanonical: (d) => d,
};

/** Lookup keyed by normalized unit key (trimmed; case-sensitive where SI prefixes differ, e.g. `mW` vs `MW`). */
const UNIT_SPECS: Readonly<Record<string, LinearUnitSpec>> = {
  // Energy → kWh
  Wh: ratioUnit('energy', 'kWh', 0.001),
  wh: ratioUnit('energy', 'kWh', 0.001),
  kWh: ratioUnit('energy', 'kWh', 1),
  kwh: ratioUnit('energy', 'kWh', 1),
  KWh: ratioUnit('energy', 'kWh', 1),
  MWh: ratioUnit('energy', 'kWh', 1_000),
  GWh: ratioUnit('energy', 'kWh', 1_000_000),
  J: ratioUnit('energy', 'kWh', 1 / 3_600_000),
  kJ: ratioUnit('energy', 'kWh', 1 / 3_600),
  MJ: ratioUnit('energy', 'kWh', 1 / 3.6),
  GJ: ratioUnit('energy', 'kWh', 1_000 / 3.6),

  // Power → W
  mW: ratioUnit('power', 'W', 0.001),
  W: ratioUnit('power', 'W', 1),
  w: ratioUnit('power', 'W', 1),
  kW: ratioUnit('power', 'W', 1_000),
  kw: ratioUnit('power', 'W', 1_000),
  KW: ratioUnit('power', 'W', 1_000),
  MW: ratioUnit('power', 'W', 1_000_000),

  // Temperature → °C
  '°C': TEMP_C,
  C: TEMP_C,
  '℃': TEMP_C,
  '°F': TEMP_F,
  F: TEMP_F,
  '℉': TEMP_F,
  K: TEMP_K,

  // Volume (water / gas) → m³
  'm³': ratioUnit('volume', 'm³', 1),
  m3: ratioUnit('volume', 'm³', 1),
  L: ratioUnit('volume', 'm³', 0.001),
  l: ratioUnit('volume', 'm³', 0.001),
  gal: ratioUnit('volume', 'm³', 0.003785411784),
  'ft³': ratioUnit('volume', 'm³', 0.028316846592),
  ft3: ratioUnit('volume', 'm³', 0.028316846592),
  CCF: ratioUnit('volume', 'm³', 2.8316846592),
  ccf: ratioUnit('volume', 'm³', 2.8316846592),

  // Voltage → V
  mV: ratioUnit('voltage', 'V', 0.001),
  V: ratioUnit('voltage', 'V', 1),
  kV: ratioUnit('voltage', 'V', 1_000),

  // Current → A
  mA: ratioUnit('current', 'A', 0.001),
  A: ratioUnit('current', 'A', 1),

  // Pressure → hPa
  Pa: ratioUnit('pressure', 'hPa', 0.01),
  hPa: ratioUnit('pressure', 'hPa', 1),
  mbar: ratioUnit('pressure', 'hPa', 1),
  kPa: ratioUnit('pressure', 'hPa', 10),
  bar: ratioUnit('pressure', 'hPa', 1_000),
  psi: ratioUnit('pressure', 'hPa', 68.94757293168),

  // Frequency → Hz
  Hz: ratioUnit('frequency', 'Hz', 1),
  kHz: ratioUnit('frequency', 'Hz', 1_000),
  MHz: ratioUnit('frequency', 'Hz', 1_000_000),

  // Speed → km/h
  'm/s': ratioUnit('speed', 'km/h', 3.6),
  'km/h': ratioUnit('speed', 'km/h', 1),
  mph: ratioUnit('speed', 'km/h', 1.609344),
};

function cleanUnit(unit: string | null | undefined): string | null {
  if (typeof unit !== 'string') return null;
  const trimmed = unit.trim();
  return trimmed.length > 0 && trimmed.length <= 32 ? trimmed : null;
}

function specFor(unit: string | null | undefined): LinearUnitSpec | null {
  const cleaned = cleanUnit(unit);
  if (!cleaned) return null;
  return UNIT_SPECS[cleaned] ?? null;
}

/** Returns the unit family and canonical storage unit for a raw unit string, or null if empty. */
export function describeUnit(unit: string | null | undefined): {
  family: HouseUnitFamily;
  canonicalUnit: string;
} | null {
  const cleaned = cleanUnit(unit);
  if (!cleaned) return null;
  const spec = UNIT_SPECS[cleaned];
  if (spec) return { family: spec.family, canonicalUnit: spec.canonicalUnit };
  return { family: 'other', canonicalUnit: cleaned };
}

/** True when `fromUnit` can be losslessly converted into `toUnit`. */
export function unitsCompatible(
  fromUnit: string | null | undefined,
  toUnit: string | null | undefined,
): boolean {
  const a = cleanUnit(fromUnit);
  const b = cleanUnit(toUnit);
  if (!a || !b) return false;
  if (a === b) return true;
  const sa = UNIT_SPECS[a];
  const sb = UNIT_SPECS[b];
  if (sa && sb) return sa.family === sb.family;
  return a.toLowerCase() === b.toLowerCase();
}

/** Converts a reading value from `fromUnit` into `toUnit`, returning null when incompatible or non-finite. */
export function convertUnitValue(
  value: number,
  fromUnit: string | null | undefined,
  toUnit: string | null | undefined,
): number | null {
  if (!Number.isFinite(value)) return null;
  const a = cleanUnit(fromUnit);
  const b = cleanUnit(toUnit);
  if (!a || !b) return null;
  if (a === b) return value;
  const sa = UNIT_SPECS[a];
  const sb = UNIT_SPECS[b];
  if (sa && sb) {
    if (sa.family !== sb.family) return null;
    return sb.fromCanonical(sa.toCanonical(value));
  }
  return a.toLowerCase() === b.toLowerCase() ? value : null;
}

/** Converts a difference/delta (e.g. energy `change` or `sum`) without applying temperature offsets. */
export function convertUnitDelta(
  delta: number,
  fromUnit: string | null | undefined,
  toUnit: string | null | undefined,
): number | null {
  if (!Number.isFinite(delta)) return null;
  const a = cleanUnit(fromUnit);
  const b = cleanUnit(toUnit);
  if (!a || !b) return null;
  if (a === b) return delta;
  const sa = UNIT_SPECS[a];
  const sb = UNIT_SPECS[b];
  if (sa && sb) {
    if (sa.family !== sb.family) return null;
    return sb.deltaFromCanonical(sa.deltaToCanonical(delta));
  }
  return a.toLowerCase() === b.toLowerCase() ? delta : null;
}

/** Converts a raw `(value, unit)` reading into its canonical storage unit. */
export function canonicalizeReading(
  value: number,
  unit: string | null | undefined,
): { value: number; unit: string; family: HouseUnitFamily } | null {
  if (!Number.isFinite(value)) return null;
  const cleaned = cleanUnit(unit);
  if (!cleaned) return null;
  const spec = UNIT_SPECS[cleaned];
  if (spec) {
    return { value: spec.toCanonical(value), unit: spec.canonicalUnit, family: spec.family };
  }
  return { value, unit: cleaned, family: 'other' };
}

/** Converts a stored history value for display (converting canonical `°C` into the house's temperature unit). */
export function displayUnitForHistory(
  storedUnit: string | null,
  houseTempUnit: HouseTempUnit,
): string | null {
  const cleaned = cleanUnit(storedUnit);
  if (!cleaned) return null;
  if (specFor(cleaned)?.family === 'temperature') {
    return formatTempUnit(houseTempUnit);
  }
  return cleaned;
}

const TOTAL_DEVICE_CLASSES = new Set(['energy', 'water', 'gas', 'volume']);
/** What a battery or tank holds now: a level that goes up and down, never a counter. */
const STORED_DEVICE_CLASSES = new Set(['energy_storage', 'volume_storage']);
const TOTAL_NAME_KEYS: ReadonlySet<HouseNameKey> = new Set([
  'energy_in',
  'energy_out',
  'daily_yield',
  'session_energy',
  'total',
]);

/**
 * Whether House keeps a capability's history at all. From Home Assistant only what Home Assistant keeps long-term
 * statistics for itself (a reading with a state class) and a thermostat's temperature; from any engine never a reading
 * marked diagnostic or configuration (battery level, signal strength, link quality). Hundreds of such readings would
 * fill a small box's disk with history nobody opens.
 */
export function capabilityKeepsHistory(input: {
  kind: HouseCapabilityKind;
  meta: Pick<HouseCapabilityMeta, 'stateClass' | 'diagnostic'>;
  engine: HouseEngineKind;
}): boolean {
  if (input.meta.diagnostic) return false;
  if (input.engine === 'homeassistant' && input.kind !== 'climate') return Boolean(input.meta.stateClass);
  return true;
}

/**
 * Determines whether a capability records history as `measurement` (mean/min/max), `total` (sum/state/change),
 * or `null` (not a numeric reading with a unit). Home Assistant's own state class decides when the reading has one.
 */
export function classifyCapabilityStatKind(input: {
  kind: HouseCapabilityKind;
  meta: Pick<HouseCapabilityMeta, 'deviceClass' | 'unit' | 'nameKey' | 'stateClass'>;
  unitOverride?: string | null;
  stateClass?: string | null;
  sourceTempUnit?: HouseTempUnit;
}): { statKind: HouseHistoryStatKind; canonicalUnit: string; family: HouseUnitFamily } | null {
  const { kind, meta } = input;
  if (kind !== 'sensor' && kind !== 'energy' && kind !== 'climate') return null;

  let rawUnit = cleanUnit(input.unitOverride ?? meta.unit);
  if (!rawUnit && kind === 'climate') {
    rawUnit = formatTempUnit(input.sourceTempUnit ?? 'C');
  }
  if (!rawUnit && kind === 'energy') {
    const dc = meta.deviceClass?.toLowerCase();
    if (dc === 'energy') rawUnit = 'kWh';
    else if (dc === 'power') rawUnit = 'W';
  }
  if (!rawUnit) return null;

  const described = describeUnit(rawUnit);
  if (!described) return null;

  const sc = (input.stateClass ?? input.meta.stateClass)?.toLowerCase();
  if (sc === 'total' || sc === 'total_increasing') {
    return { statKind: 'total', canonicalUnit: described.canonicalUnit, family: described.family };
  }
  if (sc === 'measurement') {
    return { statKind: 'measurement', canonicalUnit: described.canonicalUnit, family: described.family };
  }

  const dc = meta.deviceClass?.toLowerCase() ?? '';
  if (STORED_DEVICE_CLASSES.has(dc)) {
    return { statKind: 'measurement', canonicalUnit: described.canonicalUnit, family: described.family };
  }
  if (
    TOTAL_DEVICE_CLASSES.has(dc) ||
    (meta.nameKey && TOTAL_NAME_KEYS.has(meta.nameKey)) ||
    described.family === 'energy' ||
    described.family === 'volume'
  ) {
    return { statKind: 'total', canonicalUnit: described.canonicalUnit, family: described.family };
  }

  return { statKind: 'measurement', canonicalUnit: described.canonicalUnit, family: described.family };
}

export interface ExtractedNumericReading {
  rawValue: number;
  rawUnit: string;
  canonicalValue: number;
  canonicalUnit: string;
  family: HouseUnitFamily;
  statKind: HouseHistoryStatKind;
}

/**
 * Extracts a numeric reading with a unit from a capability's live state and normalizes it to its
 * canonical storage unit. Returns null for unavailable, stale, non-numeric, or unitless states.
 */
export function extractNumericCapabilityReading(input: {
  kind: HouseCapabilityKind;
  meta: Pick<HouseCapabilityMeta, 'deviceClass' | 'unit' | 'nameKey' | 'stateClass'>;
  state: HouseCapabilityState;
  sourceTempUnit?: HouseTempUnit;
}): ExtractedNumericReading | null {
  const { kind, meta, state } = input;
  if (!state.available || state.stale) return null;

  let rawValue: number | null = null;
  let rawUnit: string | null = cleanUnit(state.unit ?? meta.unit);

  if (kind === 'climate') {
    if (typeof state.temperature === 'number' && Number.isFinite(state.temperature)) {
      rawValue = state.temperature;
      const tempUnit = parseTempUnit(rawUnit) ?? input.sourceTempUnit ?? 'C';
      rawUnit = formatTempUnit(tempUnit);
    }
  } else if (kind === 'energy') {
    if (typeof state.value === 'number' && Number.isFinite(state.value) && rawUnit) {
      rawValue = state.value;
    } else if (typeof state.energyKwh === 'number' && Number.isFinite(state.energyKwh)) {
      rawValue = state.energyKwh;
      rawUnit = 'kWh';
    } else if (typeof state.powerW === 'number' && Number.isFinite(state.powerW)) {
      rawValue = state.powerW;
      rawUnit = 'W';
    }
  } else if (kind === 'sensor') {
    if (typeof state.value === 'number' && Number.isFinite(state.value)) {
      rawValue = state.value;
      if (!rawUnit && meta.deviceClass?.toLowerCase() === 'temperature') {
        rawUnit = formatTempUnit(input.sourceTempUnit ?? 'C');
      }
    } else if (typeof state.temperature === 'number' && Number.isFinite(state.temperature)) {
      rawValue = state.temperature;
      const tempUnit = parseTempUnit(rawUnit) ?? input.sourceTempUnit ?? 'C';
      rawUnit = formatTempUnit(tempUnit);
    }
  } else {
    return null;
  }

  if (rawValue === null || !rawUnit) return null;

  const classified = classifyCapabilityStatKind({
    kind,
    meta,
    unitOverride: rawUnit,
    sourceTempUnit: input.sourceTempUnit,
  });
  if (!classified) return null;

  const canonical = canonicalizeReading(rawValue, rawUnit);
  if (!canonical) return null;

  return {
    rawValue,
    rawUnit,
    canonicalValue: canonical.value,
    canonicalUnit: canonical.unit,
    family: canonical.family,
    statKind: classified.statKind,
  };
}
