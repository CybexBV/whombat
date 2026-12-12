/**
 * `@whombat/core/devices/framework` — pure, dependency-free device integration primitives shared
 * between Whombat and Whombat Home (docs/platform/plan.md, docs/decisions/shared-platform.md).
 *
 * This module intentionally has zero external imports and uses no Node-only APIs (`Buffer`,
 * `process`, `node:*`) so it can be copied byte-for-byte into Whombat Home by `sync-platform`.
 * It carries only read-only hardware facts, canonical units, pure conversions, typed capability
 * descriptors, model/value validation, and RFC 6901 JSON pointer helpers. Device IDs, polling
 * schedules, user choices, auditing, and write guards stay in each product.
 */

/* Canonical units and normalization -------------------------------------------------------------- */

/** Units supported directly on the Home API reading contract. */
export const HOME_CANONICAL_UNITS = [
  '°C',
  '%',
  'W',
  'kWh',
  'V',
  'A',
  'lx',
  'm/s',
  'mm/h',
  'h',
  'K',
  'm³',
] as const;
export type HomeCanonicalUnit = (typeof HOME_CANONICAL_UNITS)[number];

/** Additional hardware telemetry units used across Whombat device integrations. */
export const DEVICE_EXTENDED_UNITS = [
  'kW',
  'Wh',
  'Ah',
  'VA',
  'var',
  'Hz',
  's',
  'min',
  'dBm',
  'bar',
  'Pa',
  'kPa',
  'ppm',
  'µg/m³',
  'L',
  'L/min',
  'm³/h',
  'W/m²',
  'RPM',
  'km/h',
] as const;
export type DeviceExtendedUnit = (typeof DEVICE_EXTENDED_UNITS)[number];

export const DEVICE_UNITS = [...HOME_CANONICAL_UNITS, ...DEVICE_EXTENDED_UNITS] as const;
export type DeviceUnit = (typeof DEVICE_UNITS)[number];

const HOME_CANONICAL_UNIT_SET: ReadonlySet<string> = new Set(HOME_CANONICAL_UNITS);
const DEVICE_UNIT_SET: ReadonlySet<string> = new Set(DEVICE_UNITS);

export function isHomeCanonicalUnit(unit: string): unit is HomeCanonicalUnit {
  return HOME_CANONICAL_UNIT_SET.has(unit);
}

export function isDeviceUnit(unit: string): unit is DeviceUnit {
  return DEVICE_UNIT_SET.has(unit);
}

const UNIT_ALIASES: Readonly<Record<string, string | null>> = {
  // Power & energy
  w: 'W',
  watt: 'W',
  watts: 'W',
  kw: 'kW',
  wh: 'Wh',
  kwh: 'kWh',
  va: 'VA',
  var: 'var',
  // Electrical
  v: 'V',
  'v dc': 'V',
  'v ac': 'V',
  volt: 'V',
  volts: 'V',
  a: 'A',
  'a dc': 'A',
  'a ac': 'A',
  amp: 'A',
  amps: 'A',
  ah: 'Ah',
  hz: 'Hz',
  // Temperature & light
  '°c': '°C',
  '℃': '°C',
  degc: '°C',
  'deg c': '°C',
  c: '°C',
  'degrees celsius': '°C',
  celsius: '°C',
  k: 'K',
  kelvin: 'K',
  lx: 'lx',
  lux: 'lx',
  // Ratio & time
  '%': '%',
  pct: '%',
  percent: '%',
  s: 's',
  sec: 's',
  secs: 's',
  seconds: 's',
  min: 'min',
  mins: 'min',
  minutes: 'min',
  h: 'h',
  hr: 'h',
  hrs: 'h',
  hour: 'h',
  hours: 'h',
  // Flow, volume, environment, mechanics
  'm³': 'm³',
  m3: 'm³',
  'm³/h': 'm³/h',
  'm3/h': 'm³/h',
  'w/m²': 'W/m²',
  'w/m2': 'W/m²',
  'm/s': 'm/s',
  'mm/h': 'mm/h',
  'km/h': 'km/h',
  l: 'L',
  'l/min': 'L/min',
  dbm: 'dBm',
  bar: 'bar',
  pa: 'Pa',
  kpa: 'kPa',
  ppm: 'ppm',
  'µg/m³': 'µg/m³',
  'ug/m3': 'µg/m³',
  rpm: 'RPM',
  // Dimensionless / non-unit labels
  count: null,
  none: null,
  '-': null,
};

/**
 * Normalizes a raw vendor unit string (e.g. `V DC`, `Degrees celsius`, `m3`, `lux`, `W/m2`)
 * into a canonical unit symbol. Returns `null` for empty, dimensionless, enum-encoded (`0=Off;1=On`),
 * or excessively long descriptions.
 */
export function normalizeDeviceUnit(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('=')) return null;
  const key = trimmed.toLowerCase();
  if (Object.hasOwn(UNIT_ALIASES, key)) {
    return UNIT_ALIASES[key] ?? null;
  }
  return trimmed.length <= 12 ? trimmed : null;
}

/* Numeric and unit conversion primitives --------------------------------------------------------- */

/** Clamps a finite number to `[min, max]`. */
export function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Clamps a finite number to `[0, 100]`. */
export function clampPercent(value: number): number {
  return clampNumber(value, 0, 100);
}

/** Rounds `value` to `decimals` decimal places and normalizes `-0` to `0`. */
export function roundTo(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return value;
  const d = Math.max(0, Math.min(10, Math.trunc(decimals)));
  const factor = 10 ** d;
  const rounded = Math.round(value * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Strips binary floating-point scaling noise (e.g. `215 * 0.1 = 21.500000000000004` → `21.5`). */
export function tidyNumber(value: number, precision = 12): number {
  if (!Number.isFinite(value)) return value;
  const cleaned = Number.parseFloat(value.toPrecision(precision));
  return Object.is(cleaned, -0) ? 0 : cleaned;
}

/** Converts Watt-hours (`Wh`) to kilowatt-hours (`kWh`). Returns `null` for non-finite inputs. */
export function whToKwh(wh: number, decimals = 3): number | null {
  if (!Number.isFinite(wh)) return null;
  return roundTo(wh / 1_000, decimals);
}

/** Converts Watt-minutes (`W·min`, used by Shelly Gen 1 `meters[].total` & CoIoT 4103/4104) to `kWh`. */
export function wattMinutesToKwh(wattMinutes: number, decimals = 3): number | null {
  if (!Number.isFinite(wattMinutes)) return null;
  return roundTo(wattMinutes / 60_000, decimals);
}

/** Converts kilowatts (`kW`) to watts (`W`). */
export function kwToW(kw: number, decimals = 1): number | null {
  if (!Number.isFinite(kw)) return null;
  return roundTo(kw * 1_000, decimals);
}

/** Converts watts (`W`) to kilowatts (`kW`). */
export function wToKw(w: number, decimals = 3): number | null {
  if (!Number.isFinite(w)) return null;
  return roundTo(w / 1_000, decimals);
}

/** Inverts a `0..100` percentage (e.g. cover open % ↔ closed %). */
export function invertPercent(percent: number, decimals = 0): number | null {
  if (!Number.isFinite(percent)) return null;
  return roundTo(100 - clampPercent(percent), decimals);
}

/** Maps a Kelvin colour temperature within `[minK, maxK]` onto a `0..100` percentage. */
export function kelvinToPercent(kelvin: number, minK: number, maxK: number): number | null {
  if (!Number.isFinite(kelvin) || !Number.isFinite(minK) || !Number.isFinite(maxK) || maxK <= minK) {
    return null;
  }
  const clamped = clampNumber(kelvin, minK, maxK);
  return Math.round(((clamped - minK) / (maxK - minK)) * 100);
}

/** Maps a `0..100` percentage onto a Kelvin colour temperature within `[minK, maxK]`. */
export function percentToKelvin(percent: number, minK: number, maxK: number): number | null {
  if (!Number.isFinite(percent) || !Number.isFinite(minK) || !Number.isFinite(maxK) || maxK <= minK) {
    return null;
  }
  const clamped = clampPercent(percent);
  return Math.round(minK + (clamped / 100) * (maxK - minK));
}

/** Converts micro-reciprocal degrees (mireds) to Kelvin (`1_000_000 / mired`). */
export function miredToKelvin(mired: number): number | null {
  if (!Number.isFinite(mired) || mired <= 0) return null;
  return Math.round(1_000_000 / mired);
}

/** Converts Kelvin to micro-reciprocal degrees (mireds) (`1_000_000 / kelvin`). */
export function kelvinToMired(kelvin: number): number | null {
  if (!Number.isFinite(kelvin) || kelvin <= 0) return null;
  return Math.round(1_000_000 / kelvin);
}

export type ConvertibleUnit = 'W' | 'kW' | 'Wh' | 'kWh' | 'Wmin' | '°C' | 'K' | 'mired' | 's' | 'min' | 'h';

/**
 * Pure conversion between physically compatible device units.
 * Returns `null` when the conversion pair is unsupported or input is invalid.
 */
export function convertDeviceUnit(
  value: number,
  from: ConvertibleUnit,
  to: ConvertibleUnit,
  decimals?: number,
): number | null {
  if (!Number.isFinite(value)) return null;
  if (from === to) return decimals !== undefined ? roundTo(value, decimals) : tidyNumber(value);

  let result: number | null = null;
  if (from === 'kW' && to === 'W') result = value * 1_000;
  else if (from === 'W' && to === 'kW') result = value / 1_000;
  else if (from === 'Wh' && to === 'kWh') result = value / 1_000;
  else if (from === 'kWh' && to === 'Wh') result = value * 1_000;
  else if (from === 'Wmin' && to === 'kWh') result = value / 60_000;
  else if (from === 'Wmin' && to === 'Wh') result = value / 60;
  else if (from === '°C' && to === 'K') result = value + 273.15;
  else if (from === 'K' && to === '°C') result = value - 273.15;
  else if (from === 'mired' && to === 'K') return miredToKelvin(value);
  else if (from === 'K' && to === 'mired') return kelvinToMired(value);
  else if (from === 's' && to === 'min') result = value / 60;
  else if (from === 's' && to === 'h') result = value / 3_600;
  else if (from === 'min' && to === 's') result = value * 60;
  else if (from === 'min' && to === 'h') result = value / 60;
  else if (from === 'h' && to === 's') result = value * 3_600;
  else if (from === 'h' && to === 'min') result = value * 60;

  if (result === null || !Number.isFinite(result)) return null;
  return decimals !== undefined ? roundTo(result, decimals) : tidyNumber(result);
}

/* Pure colour-space conversions ------------------------------------------------------------------ */

export interface HsColour {
  readonly hue: number;
  readonly saturation: number;
}

export interface RgbColour {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface RgbwColour extends RgbColour {
  readonly w: number;
}

export interface XyColour {
  readonly x: number;
  readonly y: number;
}

export interface MatterHsColour {
  readonly currentHue: number;
  readonly currentSaturation: number;
}

/** Normalizes a `{ hue, saturation }` pair into finite canonical bounds (`hue` 0..359, `saturation` 0..100). */
export function normalizeHs(hue: number, saturation: number): HsColour {
  const rawHue = Number.isFinite(hue) ? ((hue % 360) + 360) % 360 : 0;
  const h = Math.round(rawHue) % 360;
  const s = Number.isFinite(saturation) ? Math.round(clampPercent(saturation)) : 0;
  return { hue: h, saturation: s };
}

/** Converts canonical HS (`hue` 0..360°, `saturation` 0..100 %, V = 1) to 8-bit sRGB (0..255). */
export function hsToRgb(hue: number, saturation: number): RgbColour {
  const h = Number.isFinite(hue) ? ((hue % 360) + 360) % 360 : 0;
  const s = Number.isFinite(saturation) ? clampPercent(saturation) / 100 : 0;
  const c = s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = 1 - c;

  let r1 = 0;
  let g1 = 0;
  let b1 = 0;
  if (h < 60) {
    r1 = c;
    g1 = x;
  } else if (h < 120) {
    r1 = x;
    g1 = c;
  } else if (h < 180) {
    g1 = c;
    b1 = x;
  } else if (h < 240) {
    g1 = x;
    b1 = c;
  } else if (h < 300) {
    r1 = x;
    b1 = c;
  } else {
    r1 = c;
    b1 = x;
  }

  return {
    r: Math.round(clampNumber((r1 + m) * 255, 0, 255)),
    g: Math.round(clampNumber((g1 + m) * 255, 0, 255)),
    b: Math.round(clampNumber((b1 + m) * 255, 0, 255)),
  };
}

/** Converts 8-bit sRGB (0..255 each) to canonical HS (`hue` 0..359°, `saturation` 0..100 %). */
export function rgbToHs(r: number, g: number, b: number): HsColour {
  const rn = clampNumber(r, 0, 255) / 255;
  const gn = clampNumber(g, 0, 255) / 255;
  const bn = clampNumber(b, 0, 255) / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;

  if (max === 0 || delta === 0) {
    return { hue: 0, saturation: 0 };
  }

  let h = 0;
  if (max === rn) {
    h = 60 * (((gn - bn) / delta) % 6);
  } else if (max === gn) {
    h = 60 * ((bn - rn) / delta + 2);
  } else {
    h = 60 * ((rn - gn) / delta + 4);
  }
  if (h < 0) h += 360;

  return {
    hue: Math.round(h) % 360,
    saturation: Math.round(clampPercent((delta / max) * 100)),
  };
}

/** Converts canonical HS to 8-bit RGBW (0..255 each) by extracting the common white floor `w = min(r, g, b)`. */
export function hsToRgbw(hue: number, saturation: number): RgbwColour {
  const { r, g, b } = hsToRgb(hue, saturation);
  const w = Math.min(r, g, b);
  return { r: r - w, g: g - w, b: b - w, w };
}

/** Converts 8-bit RGBW (0..255 each) back to canonical HS (`hue` 0..359°, `saturation` 0..100 %). */
export function rgbwToHs(r: number, g: number, b: number, w: number): HsColour {
  const wClamped = clampNumber(w, 0, 255);
  return rgbToHs(
    Math.min(255, clampNumber(r, 0, 255) + wClamped),
    Math.min(255, clampNumber(g, 0, 255) + wClamped),
    Math.min(255, clampNumber(b, 0, 255) + wClamped),
  );
}

function srgbToLinear(channel01: number): number {
  return channel01 <= 0.04045 ? channel01 / 12.92 : ((channel01 + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(channelLin: number): number {
  const c = clampNumber(channelLin, 0, 1);
  return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
}

/** Converts canonical HS to CIE 1931 xy chromaticity (`0..1` each, D65 sRGB). */
export function hsToXy(hue: number, saturation: number): XyColour {
  const { r, g, b } = hsToRgb(hue, saturation);
  const rl = srgbToLinear(r / 255);
  const gl = srgbToLinear(g / 255);
  const bl = srgbToLinear(b / 255);

  const X = 0.4124564 * rl + 0.3575761 * gl + 0.1804375 * bl;
  const Y = 0.2126729 * rl + 0.7151522 * gl + 0.072175 * bl;
  const Z = 0.0193339 * rl + 0.119192 * gl + 0.9503041 * bl;
  const sum = X + Y + Z;
  if (sum <= 0) {
    return { x: 0.3127, y: 0.329 };
  }
  return {
    x: clampNumber(roundTo(X / sum, 4), 0, 1),
    y: clampNumber(roundTo(Y / sum, 4), 0, 1),
  };
}

/** Converts CIE 1931 xy chromaticity (`0..1` each, D65 sRGB) to canonical HS. */
export function xyToHs(x: number, y: number): HsColour {
  if (!Number.isFinite(x) || !Number.isFinite(y) || y <= 0) {
    return { hue: 0, saturation: 0 };
  }
  const xc = clampNumber(x, 0, 1);
  const yc = clampNumber(y, 1e-6, 1);
  const Y = 1;
  const X = (Y / yc) * xc;
  const Z = (Y / yc) * Math.max(0, 1 - xc - yc);

  let rl = 3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z;
  let gl = -0.969266 * X + 1.8760108 * Y + 0.041556 * Z;
  let bl = 0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z;

  rl = Math.max(0, rl);
  gl = Math.max(0, gl);
  bl = Math.max(0, bl);

  const maxLin = Math.max(rl, gl, bl);
  if (maxLin <= 0) {
    return { hue: 0, saturation: 0 };
  }
  rl /= maxLin;
  gl /= maxLin;
  bl /= maxLin;

  return rgbToHs(
    Math.round(linearToSrgb(rl) * 255),
    Math.round(linearToSrgb(gl) * 255),
    Math.round(linearToSrgb(bl) * 255),
  );
}

/** Converts canonical HS to Matter/Zigbee 8-bit HS (`0..254` each). */
export function hsToMatterHs(hue: number, saturation: number): MatterHsColour {
  const h = Number.isFinite(hue) ? ((hue % 360) + 360) % 360 : 0;
  const s = Number.isFinite(saturation) ? clampPercent(saturation) : 0;
  return {
    currentHue: Math.round(clampNumber((h / 360) * 254, 0, 254)),
    currentSaturation: Math.round(clampNumber((s / 100) * 254, 0, 254)),
  };
}

/** Converts Matter/Zigbee 8-bit HS (`0..254` each) to canonical HS. */
export function matterHsToHs(rawHue: number, rawSaturation: number): HsColour {
  const h = Math.round((clampNumber(rawHue, 0, 254) / 254) * 360) % 360;
  const s = Math.round((clampNumber(rawSaturation, 0, 254) / 254) * 100);
  return { hue: h, saturation: s };
}

/** True when two canonical HS readings match within quantization tolerance (360° wrap + low saturation). */
export function coloursMatch(a: HsColour, b: HsColour, tolerance = 3): boolean {
  if (Math.abs(a.saturation - b.saturation) > tolerance) return false;
  if (a.saturation <= tolerance && b.saturation <= tolerance) return true;
  const rawDiff = Math.abs((((a.hue - b.hue) % 360) + 360) % 360);
  const hueDiff = Math.min(rawDiff, 360 - rawDiff);
  return hueDiff <= tolerance;
}

/* Typed capabilities, observations, and model descriptors ---------------------------------------- */

export type DeviceFamilyId = 'victron' | 'modbus' | 'http_json' | 'shelly' | 'homewizard' | (string & {});

/** Hardware capability classification. Read-only metadata: never grants a write permission. */
export type DeviceCapabilityKind =
  | 'switch'
  | 'light'
  | 'cct'
  | 'rgb'
  | 'rgbw'
  | 'cover'
  | 'power_meter'
  | 'energy_meter'
  | 'gas_meter'
  | 'water_meter'
  | 'sensor'
  | 'contact'
  | 'flood'
  | 'climate'
  | 'inverter'
  | 'battery'
  | 'ev_charger'
  | 'solar_charger'
  | 'ventilation'
  | 'relay';

export type DeviceReadingKind = 'number' | 'on' | 'open' | 'presence' | 'state' | 'colour' | 'string';

export type DeviceObservationValue =
  | { readonly kind: 'number'; readonly value: number; readonly unit: string | null }
  | { readonly kind: 'on'; readonly on: boolean }
  | { readonly kind: 'open'; readonly open: boolean }
  | { readonly kind: 'presence'; readonly present: boolean }
  | { readonly kind: 'state'; readonly state: string }
  | { readonly kind: 'colour'; readonly hue: number; readonly saturation: number }
  | { readonly kind: 'string'; readonly text: string };

/**
 * Product-neutral hardware observation emitted by shared family decoders.
 * Each product maps `key` onto its own device/value IDs without altering history or schemas.
 */
export interface DeviceObservation {
  readonly key: string;
  readonly reading: DeviceObservationValue;
  /** Optional hardware-reported timestamp (e.g. gas meter timestamp) when distinct from poll time. */
  readonly observedAt?: string | null;
}

export interface DeviceChoiceSpec {
  readonly value: number | string | boolean;
  readonly label: string;
}

export interface DeviceNumberBounds {
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly integer?: boolean;
}

export interface DeviceCapabilityDescriptor {
  readonly kind: DeviceCapabilityKind;
  readonly channel?: number;
  readonly phases?: 1 | 3;
  readonly features?: readonly string[];
  /** Hardware fact only ("hardware exposes a controllable endpoint"); never authorizes a write. */
  readonly controllableHardware?: boolean;
}

export interface DeviceReadingSpec {
  readonly key: string;
  readonly kind: DeviceReadingKind;
  readonly unit?: string | null;
  readonly bounds?: DeviceNumberBounds;
  readonly states?: readonly string[];
  readonly choices?: readonly DeviceChoiceSpec[];
}

export interface DeviceModelDescriptor {
  readonly family: DeviceFamilyId;
  readonly model: string;
  readonly modelId?: string | null;
  readonly generation?: number | null;
  readonly firmware?: string | null;
  readonly serial?: string | null;
  readonly capabilities: readonly DeviceCapabilityDescriptor[];
  readonly readings?: readonly DeviceReadingSpec[];
}

/* Pure validation helpers ------------------------------------------------------------------------ */

export interface DeviceValidationIssue {
  readonly code: string;
  readonly path: string;
  readonly message: string;
}

const DEVICE_KEY_RE = /^[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?$/;
const STATE_WORD_RE = /^[a-z][a-z0-9_]{0,39}$/;
const JSON_POINTER_RE = /^(\/([^~/]|~[01])*)+$/;

export function isValidDeviceKey(key: string): boolean {
  return DEVICE_KEY_RE.test(key);
}

export function isValidStateWord(word: string): boolean {
  return STATE_WORD_RE.test(word);
}

/** Validates a relative local HTTP path (starts with `/`, no `..`, whitespace, or `#`, max 300 chars). */
export function isValidHttpPath(path: string): boolean {
  return (
    path.length >= 1 &&
    path.length <= 300 &&
    path.startsWith('/') &&
    !path.includes('..') &&
    !/[\s#]/.test(path)
  );
}

/** Validates an RFC 6901 JSON pointer (`""` or `/segment/...` with valid `~0`/`~1` escapes, max 300 chars). */
export function isValidJsonPointer(pointer: string): boolean {
  if (pointer.length > 300) return false;
  return pointer === '' || JSON_POINTER_RE.test(pointer);
}

export type NumberBoundsValidation =
  | { readonly ok: true; readonly value: number }
  | {
      readonly ok: false;
      readonly reason: 'not_number' | 'not_integer' | 'below_min' | 'above_max' | 'off_step';
      readonly message: string;
    };

/** Validates a numeric candidate against optional min, max, integer, and step bounds. */
export function validateNumberBounds(value: unknown, bounds: DeviceNumberBounds): NumberBoundsValidation {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return { ok: false, reason: 'not_number', message: 'Value must be a finite number.' };
  }
  if (bounds.integer && !Number.isInteger(value)) {
    return { ok: false, reason: 'not_integer', message: 'Value must be an integer.' };
  }
  if (bounds.min !== undefined && value < bounds.min) {
    return { ok: false, reason: 'below_min', message: `Value ${value} is below minimum ${bounds.min}.` };
  }
  if (bounds.max !== undefined && value > bounds.max) {
    return { ok: false, reason: 'above_max', message: `Value ${value} is above maximum ${bounds.max}.` };
  }
  if (bounds.step !== undefined && bounds.step > 0) {
    const base = bounds.min ?? 0;
    const steps = (value - base) / bounds.step;
    if (Math.abs(steps - Math.round(steps)) > 1e-6) {
      return {
        ok: false,
        reason: 'off_step',
        message: `Value ${value} must align to steps of ${bounds.step}.`,
      };
    }
  }
  return { ok: true, value };
}

export type ChoiceValidation =
  | { readonly ok: true; readonly choice: DeviceChoiceSpec }
  | { readonly ok: false; readonly reason: 'unknown_choice'; readonly message: string };

/** Checks whether `value` matches one of the declared choices (exact value match). */
export function validateChoiceValue(value: unknown, choices: readonly DeviceChoiceSpec[]): ChoiceValidation {
  const hit = choices.find((c) => c.value === value);
  if (hit) return { ok: true, choice: hit };
  return {
    ok: false,
    reason: 'unknown_choice',
    message: `Value is not one of the allowed choices (${choices.map((c) => c.label).join(', ')}).`,
  };
}

/** Validates a single reading specification for structural and unit consistency. */
export function validateReadingSpec(spec: DeviceReadingSpec, basePath = 'reading'): DeviceValidationIssue[] {
  const issues: DeviceValidationIssue[] = [];
  if (!isValidDeviceKey(spec.key)) {
    issues.push({
      code: 'invalid_key',
      path: `${basePath}.key`,
      message: `Reading key "${spec.key}" is invalid.`,
    });
  }
  if (spec.unit !== undefined && spec.unit !== null) {
    if (spec.kind !== 'number') {
      issues.push({
        code: 'unit_on_non_number',
        path: `${basePath}.unit`,
        message: `Reading "${spec.key}" specifies unit "${spec.unit}" for non-numeric kind "${spec.kind}".`,
      });
    } else if (spec.unit.length > 16 || spec.unit.trim().length === 0) {
      issues.push({
        code: 'invalid_unit',
        path: `${basePath}.unit`,
        message: `Reading "${spec.key}" has an invalid unit "${spec.unit}".`,
      });
    }
  }
  if (spec.bounds) {
    const { min, max, step } = spec.bounds;
    if (min !== undefined && !Number.isFinite(min)) {
      issues.push({ code: 'invalid_bound', path: `${basePath}.bounds.min`, message: 'min must be finite.' });
    }
    if (max !== undefined && !Number.isFinite(max)) {
      issues.push({ code: 'invalid_bound', path: `${basePath}.bounds.max`, message: 'max must be finite.' });
    }
    if (min !== undefined && max !== undefined && min > max) {
      issues.push({
        code: 'bound_order',
        path: `${basePath}.bounds`,
        message: `min (${min}) exceeds max (${max}).`,
      });
    }
    if (step !== undefined && (!Number.isFinite(step) || step <= 0)) {
      issues.push({
        code: 'invalid_step',
        path: `${basePath}.bounds.step`,
        message: 'step must be a finite positive number.',
      });
    }
  }
  if (spec.states) {
    if (spec.kind !== 'state') {
      issues.push({
        code: 'states_on_non_state',
        path: `${basePath}.states`,
        message: `Reading "${spec.key}" declares states for non-state kind "${spec.kind}".`,
      });
    }
    const seen = new Set<string>();
    for (const [idx, s] of spec.states.entries()) {
      if (!isValidStateWord(s)) {
        issues.push({
          code: 'invalid_state_word',
          path: `${basePath}.states.${idx}`,
          message: `State word "${s}" is invalid.`,
        });
      }
      if (seen.has(s)) {
        issues.push({
          code: 'duplicate_state_word',
          path: `${basePath}.states.${idx}`,
          message: `Duplicate state word "${s}".`,
        });
      }
      seen.add(s);
    }
  }
  if (spec.choices) {
    const seen = new Set<string>();
    for (const [idx, ch] of spec.choices.entries()) {
      const k = `${typeof ch.value}:${String(ch.value)}`;
      if (seen.has(k)) {
        issues.push({
          code: 'duplicate_choice',
          path: `${basePath}.choices.${idx}`,
          message: `Duplicate choice value ${JSON.stringify(ch.value)}.`,
        });
      }
      seen.add(k);
    }
  }
  return issues;
}

/** Validates a device model descriptor (identity, capabilities, and optional reading definitions). */
export function validateDeviceModelDescriptor(descriptor: DeviceModelDescriptor): DeviceValidationIssue[] {
  const issues: DeviceValidationIssue[] = [];
  if (!descriptor.family || descriptor.family.trim().length === 0) {
    issues.push({ code: 'missing_family', path: 'family', message: 'Device family is required.' });
  }
  if (!descriptor.model || descriptor.model.trim().length === 0) {
    issues.push({ code: 'missing_model', path: 'model', message: 'Device model is required.' });
  }
  const seenCap = new Set<string>();
  for (const [idx, cap] of descriptor.capabilities.entries()) {
    if (
      cap.channel !== undefined &&
      (!Number.isInteger(cap.channel) || cap.channel < 0 || cap.channel > 64)
    ) {
      issues.push({
        code: 'invalid_channel',
        path: `capabilities.${idx}.channel`,
        message: `Capability channel ${cap.channel} must be an integer between 0 and 64.`,
      });
    }
    const capKey = `${cap.kind}:${cap.channel ?? ''}`;
    if (seenCap.has(capKey)) {
      issues.push({
        code: 'duplicate_capability',
        path: `capabilities.${idx}`,
        message: `Duplicate capability "${capKey}".`,
      });
    }
    seenCap.add(capKey);
  }
  if (descriptor.readings) {
    const seenKeys = new Set<string>();
    for (const [idx, reading] of descriptor.readings.entries()) {
      if (seenKeys.has(reading.key)) {
        issues.push({
          code: 'duplicate_reading',
          path: `readings.${idx}.key`,
          message: `Duplicate reading key "${reading.key}".`,
        });
      }
      seenKeys.add(reading.key);
      issues.push(...validateReadingSpec(reading, `readings.${idx}`));
    }
  }
  return issues;
}

/* RFC 6901 JSON Pointer helpers ------------------------------------------------------------------ */

const FORBIDDEN_POINTER_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

function decodePointerToken(token: string): string {
  return token.replace(/~1/g, '/').replace(/~0/g, '~');
}

/**
 * Evaluates an RFC 6901 JSON Pointer (`""`, `"/a/b"`, `"/items/0/value"`, `~1` → `/`, `~0` → `~`)
 * against a decoded JSON value. Returns `undefined` when missing or traversing a non-container.
 */
export function atJsonPointer(doc: unknown, pointer: string): unknown {
  if (pointer === '') return doc;
  if (!pointer.startsWith('/')) return undefined;
  let cur: unknown = doc;
  for (const raw of pointer.slice(1).split('/')) {
    const key = decodePointerToken(raw);
    if (Array.isArray(cur)) {
      if (!/^(?:0|[1-9][0-9]*)$/.test(key)) return undefined;
      cur = cur[Number(key)];
    } else if (cur !== null && typeof cur === 'object') {
      if (!Object.hasOwn(cur, key)) return undefined;
      cur = (cur as Record<string, unknown>)[key];
    } else {
      return undefined;
    }
  }
  return cur;
}

export type SetJsonPointerResult =
  | { readonly ok: true; readonly value: unknown }
  | {
      readonly ok: false;
      readonly reason: 'invalid_pointer' | 'forbidden_key' | 'invalid_index';
      readonly message: string;
    };

/**
 * Pure immutable RFC 6901 JSON Pointer setter: returns a shallow-cloned structure along the path
 * with `value` written at `pointer`. Refuses prototype-pollution keys (`__proto__`, `constructor`,
 * `prototype`) and invalid array indices.
 */
export function setJsonPointer(doc: unknown, pointer: string, value: unknown): SetJsonPointerResult {
  if (pointer === '') return { ok: true, value };
  if (!pointer.startsWith('/')) {
    return { ok: false, reason: 'invalid_pointer', message: `Invalid JSON Pointer: ${pointer}` };
  }
  const keys = pointer.slice(1).split('/').map(decodePointerToken);
  for (const key of keys) {
    if (FORBIDDEN_POINTER_KEYS.has(key)) {
      return { ok: false, reason: 'forbidden_key', message: `Forbidden JSON Pointer key: ${key}` };
    }
  }

  let error: SetJsonPointerResult | null = null;
  const set = (cur: unknown, i: number): unknown => {
    const key = keys[i] as string;
    const last = i === keys.length - 1;
    if (Array.isArray(cur)) {
      if (!/^(?:0|[1-9][0-9]*)$/.test(key)) {
        error = { ok: false, reason: 'invalid_index', message: `${pointer} is not a usable array index.` };
        return cur;
      }
      const at = Number(key);
      const copy = [...cur];
      copy[at] = last ? value : set(copy[at], i + 1);
      return copy;
    }
    const obj = cur !== null && typeof cur === 'object' ? { ...(cur as Record<string, unknown>) } : {};
    obj[key] = last ? value : set(obj[key], i + 1);
    return obj;
  };

  const next = set(doc, 0);
  if (error) return error;
  return { ok: true, value: next };
}

/* Safe raw value coercion and portable byte decoding --------------------------------------------- */

export function asRecord(val: unknown): Record<string, unknown> | null {
  return typeof val === 'object' && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null;
}

export function asFiniteNumber(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

export function asNonEmptyString(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function isUint16Word(word: unknown): word is number {
  return typeof word === 'number' && Number.isInteger(word) && word >= 0 && word <= 0xffff;
}

/** Coerces common boolean wire representations (`boolean`, numeric `0`/`!=0`, common strings). */
export function coerceBoolean(raw: unknown): boolean | null {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw !== 0;
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase();
    if (
      lower === 'true' ||
      lower === 'on' ||
      lower === '1' ||
      lower === 'yes' ||
      lower === 'open' ||
      lower === 'detected' ||
      lower === 'home'
    ) {
      return true;
    }
    if (
      lower === 'false' ||
      lower === 'off' ||
      lower === '0' ||
      lower === 'no' ||
      lower === 'closed' ||
      lower === 'clear' ||
      lower === 'away'
    ) {
      return false;
    }
  }
  return null;
}

/** Lossy UTF-8 decoder (replaces malformed byte sequences with U+FFFD), without `Buffer` or `TextDecoder`. */
export function decodeUtf8Bytes(bytes: ArrayLike<number>): string {
  const out: string[] = [];
  let i = 0;
  while (i < bytes.length) {
    const b0 = (bytes[i] ?? 0) & 0xff;
    if (b0 < 0x80) {
      out.push(String.fromCharCode(b0));
      i += 1;
      continue;
    }
    if (b0 >= 0xc2 && b0 <= 0xdf) {
      const b1 = bytes[i + 1];
      if (b1 !== undefined && (b1 & 0xc0) === 0x80) {
        out.push(String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f)));
        i += 2;
        continue;
      }
      out.push('\ufffd');
      i += 1;
      continue;
    }
    if (b0 >= 0xe0 && b0 <= 0xef) {
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      const b1Min = b0 === 0xe0 ? 0xa0 : 0x80;
      const b1Max = b0 === 0xed ? 0x9f : 0xbf;
      if (b1 !== undefined && b1 >= b1Min && b1 <= b1Max) {
        if (b2 !== undefined && (b2 & 0xc0) === 0x80) {
          out.push(String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f)));
          i += 3;
        } else {
          out.push('\ufffd');
          i += 2;
        }
        continue;
      }
      out.push('\ufffd');
      i += 1;
      continue;
    }
    if (b0 >= 0xf0 && b0 <= 0xf4) {
      const b1 = bytes[i + 1];
      const b2 = bytes[i + 2];
      const b3 = bytes[i + 3];
      const b1Min = b0 === 0xf0 ? 0x90 : 0x80;
      const b1Max = b0 === 0xf4 ? 0x8f : 0xbf;
      if (b1 !== undefined && b1 >= b1Min && b1 <= b1Max) {
        if (b2 !== undefined && (b2 & 0xc0) === 0x80) {
          if (b3 !== undefined && (b3 & 0xc0) === 0x80) {
            const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
            out.push(String.fromCodePoint(cp));
            i += 4;
          } else {
            out.push('\ufffd');
            i += 3;
          }
        } else {
          out.push('\ufffd');
          i += 2;
        }
        continue;
      }
      out.push('\ufffd');
      i += 1;
      continue;
    }
    out.push('\ufffd');
    i += 1;
  }
  return out.join('');
}
