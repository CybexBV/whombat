/**
 * Capability classification, permission rules, reading selection, temperature conversion, and climate target limits.
 *
 * Each capability is judged on its own so a mixed device (for example an outlet paired with a door contact)
 * exposes each capability only to viewers who hold its required permission. Door classes and door words
 * (`HA_SENSITIVE_WORDS`) run before everyday defaults so a relay named "Poort" starts as a door until the
 * owner decides otherwise. Unmapped Home Assistant domains stay owner-only, the owner's device class
 * applies to every capability of that device (readings included), and Technical placement only tightens
 * visibility without loosening a capability's own gate.
 */
import { HA_SENSITIVE_WORDS } from '../domain/connections-catalog/homeassistant.js';
import type {
  HouseCapabilityGate,
  HouseCapabilityKind,
  HouseClimateLimits,
  HouseDeviceClass,
  HouseDevicePlacement,
  HouseDoorKind,
  HouseEngineKind,
  HouseTempUnit,
} from '../domain/house.js';

const DOOR_WORD_RE = new RegExp(HA_SENSITIVE_WORDS, 'i');

export const DOOR_COVER_CLASSES: ReadonlySet<string> = new Set(['door', 'gate', 'garage']);

export const EVERYDAY_COVER_CLASSES: ReadonlySet<string> = new Set([
  'blind',
  'shade',
  'curtain',
  'shutter',
  'awning',
  'window',
]);

export const DOOR_CONTACT_CLASSES: ReadonlySet<string> = new Set(['door', 'garage_door', 'lock']);

export const READ_ONLY_ENGINES: ReadonlySet<HouseEngineKind> = new Set(['victron', 'protect', 'device']);

/**
 * Home Assistant domains explicitly mapped to everyday, door, camera, or reading rules.
 * Any other Home Assistant domain (helpers, settings, appliances, scenes, scripts, unmapped domains)
 * stays owner-only.
 */
export const MAPPED_HA_DOMAINS: ReadonlySet<string> = new Set([
  'light',
  'switch',
  'fan',
  'cover',
  'climate',
  'lock',
  'alarm_control_panel',
  'sensor',
  'binary_sensor',
  'camera',
  'media_player',
  'button',
]);

/** Known Home Assistant domains that are always owner-only (in addition to any domain outside `MAPPED_HA_DOMAINS`). */
export const OWNER_ONLY_HA_DOMAINS: ReadonlySet<string> = new Set([
  'valve',
  'siren',
  'number',
  'select',
  'text',
  'scene',
  'script',
  'input_number',
  'input_select',
  'input_text',
  'input_boolean',
  'input_button',
  'input_datetime',
  'automation',
  'remote',
  'update',
  'lawn_mower',
  'vacuum',
  'water_heater',
  'humidifier',
  'timer',
  'counter',
  'schedule',
  'date',
  'time',
  'datetime',
]);

/** Sensor device classes that matter for room and technical summaries. */
export const MATTER_SENSOR_CLASSES: ReadonlySet<string> = new Set([
  'temperature',
  'humidity',
  'power',
  'energy',
  'battery',
  'illuminance',
  'co2',
  'carbon_dioxide',
  'carbon_monoxide',
  'pm25',
  'aqi',
  'pressure',
  'moisture',
  'gas',
  'water',
  'voltage',
  'current',
]);

/** Binary sensor device classes that matter for room and technical summaries. */
export const MATTER_BINARY_CLASSES: ReadonlySet<string> = new Set([
  'door',
  'garage_door',
  'window',
  'opening',
  'lock',
  'motion',
  'occupancy',
  'presence',
  'moisture',
  'smoke',
  'gas',
  'carbon_monoxide',
  'problem',
  'safety',
  'heat',
  'cold',
  'connectivity',
  'battery',
  'plug',
  'power',
  'running',
]);

/** True when any of the given strings (name, entity id, room name) matches a door/lock/gate/alarm word. */
export function matchesDoorWords(...values: readonly (string | null | undefined)[]): boolean {
  for (const v of values) {
    if (v && DOOR_WORD_RE.test(v)) return true;
  }
  return false;
}

/** True when `haDomain` is set and not explicitly mapped to an everyday, door, camera or reading domain. */
export function isOwnerOnlyHaDomain(haDomain: string | null | undefined): boolean {
  if (!haDomain) return false;
  const d = haDomain.toLowerCase();
  return OWNER_ONLY_HA_DOMAINS.has(d) || !MAPPED_HA_DOMAINS.has(d);
}

export interface ClassifyCapabilityInput {
  kind: HouseCapabilityKind;
  engine: HouseEngineKind;
  placement: HouseDevicePlacement;
  /** The device's class; applied when the owner explicitly chose it (`ownerSetClass: true`). */
  deviceClass: HouseDeviceClass;
  ownerSetClass: boolean;
  /** Entity device_class from Home Assistant or native driver (e.g. `outlet`, `blind`, `garage`, `door`). */
  entityDeviceClass?: string | null;
  /** Original Home Assistant domain when bridged (e.g. `switch`, `siren`, `number`, `script`). */
  haDomain?: string | null;
  name?: string | null;
  entityId?: string | null;
  roomName?: string | null;
  readOnly?: boolean;
  needsCode?: boolean;
}

export interface CapabilityClassification {
  seenWith: HouseCapabilityGate;
  alsoSeenWith?: HouseCapabilityGate[];
  actedWith: HouseCapabilityGate;
  modeActedWith?: HouseCapabilityGate;
  doorKind: HouseDoorKind | null;
  isContact: boolean;
  needsClass: boolean;
  readOnly: boolean;
}

interface SeenGates {
  seenWith: HouseCapabilityGate;
  alsoSeenWith: HouseCapabilityGate[];
}

/** Tightens visibility by requiring `extra` in addition to `current` without loosening any existing gate. */
function tightenSeen(current: SeenGates, extra: HouseCapabilityGate): SeenGates {
  if (current.seenWith === 'none' || extra === 'none') {
    return { seenWith: 'none', alsoSeenWith: [] };
  }
  if (current.seenWith === 'owner' || extra === 'owner') {
    return { seenWith: 'owner', alsoSeenWith: [] };
  }
  if (extra === 'see') {
    return current;
  }
  if (current.seenWith === 'see') {
    return {
      seenWith: extra,
      alsoSeenWith: current.alsoSeenWith.filter((g) => g !== extra),
    };
  }
  if (current.seenWith === extra || current.alsoSeenWith.includes(extra)) {
    return current;
  }
  return {
    seenWith: current.seenWith,
    alsoSeenWith: [...current.alsoSeenWith, extra],
  };
}

/**
 * Classifies one capability into its `seenWith` (and optional `alsoSeenWith`) and `actedWith` permission
 * gates, door kind, and whether it still waits on the owner to mark it everyday, door, or owner.
 */
export function classifyCapability(input: ClassifyCapabilityInput): CapabilityClassification {
  const dc = input.entityDeviceClass?.toLowerCase() ?? null;
  const haDomain = input.haDomain?.toLowerCase() ?? null;
  const engineReadOnly = READ_ONLY_ENGINES.has(input.engine);
  const isReading = isReadingKind(input.kind);
  const baseReadOnly = Boolean(input.readOnly) || engineReadOnly || isReading;
  const ownerDomain = isOwnerOnlyHaDomain(haDomain);

  // Door contacts check the room name for door words just like switches, buttons and covers.
  const isDoorContact =
    input.kind === 'binary' &&
    (Boolean(dc && DOOR_CONTACT_CLASSES.has(dc)) ||
      (dc === 'opening' && matchesDoorWords(input.name, input.entityId, input.roomName)));

  // Step 1: Intrinsic capability classification (before explicit owner device class and placement).
  let seen: SeenGates = { seenWith: 'see', alsoSeenWith: [] };
  let actedWith: HouseCapabilityGate = 'none';
  let modeActedWith: HouseCapabilityGate | undefined;
  let doorKind: HouseDoorKind | null = null;
  let needsClass = false;
  let effectiveReadOnly = baseReadOnly;

  if (ownerDomain || input.kind === 'valve' || input.kind === 'scene') {
    seen = { seenWith: 'owner', alsoSeenWith: [] };
    actedWith = baseReadOnly ? 'none' : 'owner';
    if (input.kind === 'climate') modeActedWith = baseReadOnly ? 'none' : 'owner';
  } else if (input.kind === 'camera') {
    seen = { seenWith: 'cameras', alsoSeenWith: [] };
    actedWith = 'none';
    effectiveReadOnly = true;
  } else if (input.kind === 'lock') {
    const cantAct = baseReadOnly || Boolean(input.needsCode);
    seen = { seenWith: 'doors', alsoSeenWith: [] };
    actedWith = cantAct ? 'none' : 'doors';
    doorKind = 'lock';
    effectiveReadOnly = cantAct;
  } else if (input.kind === 'alarm') {
    const cantAct = baseReadOnly || Boolean(input.needsCode);
    seen = { seenWith: 'doors', alsoSeenWith: [] };
    actedWith = cantAct ? 'none' : 'doors';
    doorKind = 'alarm';
    effectiveReadOnly = cantAct;
  } else if (input.kind === 'binary') {
    seen = { seenWith: isDoorContact ? 'doors' : 'see', alsoSeenWith: [] };
    actedWith = 'none';
    effectiveReadOnly = true;
  } else if (input.kind === 'sensor' || input.kind === 'energy') {
    seen = { seenWith: 'see', alsoSeenWith: [] };
    actedWith = 'none';
    effectiveReadOnly = true;
  } else if (input.kind === 'switch' || input.kind === 'button' || input.kind === 'cover') {
    const doorByClass = input.kind === 'cover' && Boolean(dc && DOOR_COVER_CLASSES.has(dc));
    const doorByWords = matchesDoorWords(input.name, input.entityId, input.roomName);
    if (doorByClass || doorByWords) {
      seen = { seenWith: 'doors', alsoSeenWith: [] };
      actedWith = baseReadOnly ? 'none' : 'doors';
      doorKind = input.kind === 'cover' ? 'cover' : 'pulse';
    } else if (isEverydayByDefault(input.kind, dc)) {
      seen = { seenWith: 'see', alsoSeenWith: [] };
      actedWith = baseReadOnly ? 'none' : 'use';
    } else {
      seen = { seenWith: 'owner', alsoSeenWith: [] };
      actedWith = baseReadOnly ? 'none' : 'owner';
      needsClass = true;
    }
  } else if (input.kind === 'climate') {
    seen = { seenWith: 'see', alsoSeenWith: [] };
    actedWith = baseReadOnly ? 'none' : 'use';
    modeActedWith = baseReadOnly ? 'none' : 'owner';
  } else {
    // Lights, fans, media.
    seen = { seenWith: 'see', alsoSeenWith: [] };
    actedWith = baseReadOnly ? 'none' : 'use';
  }

  // Step 2: Explicit owner device class applies across every capability on the device (readings included).
  if (input.ownerSetClass) {
    const classifiable = !ownerDomain && isClassifiableKind(input.kind);
    if (input.deviceClass === 'owner') {
      seen = { seenWith: 'owner', alsoSeenWith: [] };
      actedWith = actedWith === 'none' ? 'none' : 'owner';
      if (modeActedWith !== undefined) modeActedWith = baseReadOnly ? 'none' : 'owner';
      needsClass = false;
    } else if (input.deviceClass === 'door') {
      seen = tightenSeen(seen, 'doors');
      if (classifiable) {
        doorKind = input.kind === 'cover' ? 'cover' : 'pulse';
        seen = { seenWith: 'doors', alsoSeenWith: [] };
        actedWith = baseReadOnly ? 'none' : 'doors';
      } else if (actedWith === 'use') {
        actedWith = 'doors';
      }
      needsClass = false;
    } else if (input.deviceClass === 'everyday') {
      if (classifiable) {
        seen = { seenWith: 'see', alsoSeenWith: [] };
        actedWith = baseReadOnly ? 'none' : 'use';
        doorKind = null;
        needsClass = false;
      }
    }
  }

  // Step 3: Placement only tightens a capability's own rule (never loosens it).
  if (input.placement === 'unplaced') {
    seen = { seenWith: 'owner', alsoSeenWith: [] };
    actedWith = actedWith === 'none' ? 'none' : 'owner';
    if (modeActedWith !== undefined) modeActedWith = baseReadOnly ? 'none' : 'owner';
  } else if (input.placement === 'technical') {
    seen = tightenSeen(seen, 'technical');
    actedWith = actedWith === 'none' ? 'none' : 'owner';
    if (modeActedWith !== undefined) modeActedWith = baseReadOnly ? 'none' : 'owner';
    needsClass = false;
  }

  return {
    seenWith: seen.seenWith,
    ...(seen.alsoSeenWith.length > 0 ? { alsoSeenWith: seen.alsoSeenWith } : {}),
    actedWith,
    ...(modeActedWith !== undefined ? { modeActedWith } : {}),
    doorKind,
    isContact: isDoorContact,
    needsClass,
    readOnly: effectiveReadOnly,
  };
}

function isReadingKind(kind: HouseCapabilityKind): boolean {
  return kind === 'sensor' || kind === 'binary' || kind === 'energy' || kind === 'camera';
}

function isClassifiableKind(kind: HouseCapabilityKind): boolean {
  return kind === 'switch' || kind === 'button' || kind === 'cover';
}

function isEverydayByDefault(kind: HouseCapabilityKind, dc: string | null): boolean {
  if (kind === 'switch') return dc === 'outlet';
  if (kind === 'cover') return Boolean(dc && EVERYDAY_COVER_CLASSES.has(dc));
  return false;
}

/**
 * Default device class inferred from its capabilities when the owner hasn't explicitly chosen one.
 * Door takes precedence if any capability is a door control or door contact; otherwise everyday if any
 * capability is everyday; otherwise owner.
 */
export function inferDeviceClass(classifications: readonly CapabilityClassification[]): HouseDeviceClass {
  if (classifications.some((c) => c.doorKind !== null || c.isContact)) return 'door';
  if (classifications.some((c) => c.seenWith === 'see')) return 'everyday';
  return 'owner';
}

/**
 * Decides whether a bridged entity belongs on room / technical cards rather than only under More detail:
 * no entity_category (config/diagnostic), not hidden or disabled, and for readings a recognised device class.
 */
export function isReadingThatMatters(input: {
  kind: HouseCapabilityKind;
  entityCategory?: string | null;
  hiddenBy?: string | null;
  disabledBy?: string | null;
  deviceClass?: string | null;
}): boolean {
  if (input.entityCategory || input.hiddenBy || input.disabledBy) return false;
  const dc = input.deviceClass?.toLowerCase() ?? null;
  if (input.kind === 'energy') return true;
  if (input.kind === 'sensor') return Boolean(dc && MATTER_SENSOR_CLASSES.has(dc));
  if (input.kind === 'binary') return Boolean(dc && MATTER_BINARY_CLASSES.has(dc));
  return true;
}

// ---------------------------------------------------------------------------------------------------------------
// Temperature units & climate limits
// ---------------------------------------------------------------------------------------------------------------

export function parseTempUnit(unit: string | null | undefined): HouseTempUnit | null {
  if (!unit) return null;
  const u = unit.trim();
  if (u === '°F' || u === 'F') return 'F';
  if (u === '°C' || u === 'C') return 'C';
  return null;
}

export function formatTempUnit(unit: HouseTempUnit): '°C' | '°F' {
  return unit === 'F' ? '°F' : '°C';
}

/** Converts a temperature reading or setpoint between Celsius and Fahrenheit, rounded to 0.1°. */
export function convertTemp(value: number, from: HouseTempUnit, to: HouseTempUnit): number {
  if (from === to) return value;
  if (from === 'C' && to === 'F') return Math.round(((value * 9) / 5 + 32) * 10) / 10;
  return Math.round((((value - 32) * 5) / 9) * 10) / 10;
}

/** Converts a temperature step size between Celsius and Fahrenheit. */
export function convertTempStep(step: number, from: HouseTempUnit, to: HouseTempUnit): number {
  if (from === to) return step;
  if (from === 'C' && to === 'F') return Math.round(((step * 9) / 5) * 10) / 10;
  return Math.round(((step * 5) / 9) * 10) / 10;
}

/**
 * Effective climate target range for a viewer:
 * - `HouseClimateLimits`: bounded non-empty range (`minTemp <= maxTemp`);
 * - `null`: unbounded (no device, house, or capability min/max configured);
 * - `'none'`: empty range (`minTemp > maxTemp` after intersecting), so members cannot change the target.
 */
export type EffectiveClimateLimits = HouseClimateLimits | 'none' | null;

function clampClimateLimit(value: number): number {
  return Math.min(150, Math.max(-40, value));
}

/** Converts climate min/max limits between Celsius and Fahrenheit, rounded to 0.1° and clamped to schema bounds. */
export function convertClimateLimits(
  limits: HouseClimateLimits | null,
  from: HouseTempUnit,
  to: HouseTempUnit,
): HouseClimateLimits | null;
export function convertClimateLimits(
  limits: EffectiveClimateLimits,
  from: HouseTempUnit,
  to: HouseTempUnit,
): EffectiveClimateLimits;
export function convertClimateLimits(
  limits: EffectiveClimateLimits,
  from: HouseTempUnit,
  to: HouseTempUnit,
): EffectiveClimateLimits {
  if (!limits || limits === 'none' || from === to) return limits;
  return {
    minTemp: limits.minTemp !== null ? clampClimateLimit(convertTemp(limits.minTemp, from, to)) : null,
    maxTemp: limits.maxTemp !== null ? clampClimateLimit(convertTemp(limits.maxTemp, from, to)) : null,
  };
}

/**
 * Merges device-level and house-level climate limits (in `houseUnit`) with the capability's own min/max
 * bounds (in `capabilityUnit`), converting bounds when the capability uses a different temperature unit so
 * Celsius and Fahrenheit values are never mixed. Never widens: when the merged minimum exceeds the maximum,
 * returns `'none'` (no allowed range for members).
 */
export function effectiveClimateLimits(
  deviceLimits: HouseClimateLimits | null,
  houseLimits: HouseClimateLimits | null,
  capMin: number | null,
  capMax: number | null,
  units?: {
    houseUnit: HouseTempUnit;
    capabilityUnit: HouseTempUnit;
  },
): EffectiveClimateLimits {
  const fromUnit = units?.capabilityUnit ?? 'C';
  const toUnit = units?.houseUnit ?? fromUnit;
  const convertedMin =
    typeof capMin === 'number' && Number.isFinite(capMin) ? convertTemp(capMin, fromUnit, toUnit) : null;
  const convertedMax =
    typeof capMax === 'number' && Number.isFinite(capMax) ? convertTemp(capMax, fromUnit, toUnit) : null;

  const minCandidates = [deviceLimits?.minTemp ?? houseLimits?.minTemp, convertedMin].filter(
    (n): n is number => typeof n === 'number' && Number.isFinite(n),
  );
  const maxCandidates = [deviceLimits?.maxTemp ?? houseLimits?.maxTemp, convertedMax].filter(
    (n): n is number => typeof n === 'number' && Number.isFinite(n),
  );
  const minTemp = minCandidates.length > 0 ? Math.max(...minCandidates) : null;
  const maxTemp = maxCandidates.length > 0 ? Math.min(...maxCandidates) : null;
  if (minTemp === null && maxTemp === null) return null;
  if (minTemp !== null && maxTemp !== null && minTemp > maxTemp) {
    return 'none';
  }
  return { minTemp, maxTemp };
}

/** Checks whether a target temperature lies within the allowed limits (`'none'` refuses every value). */
export function withinClimateLimits(temperature: number, limits: EffectiveClimateLimits): boolean {
  if (!Number.isFinite(temperature)) return false;
  if (limits === 'none') return false;
  if (!limits) return true;
  if (limits.minTemp !== null && temperature < limits.minTemp) return false;
  if (limits.maxTemp !== null && temperature > limits.maxTemp) return false;
  return true;
}
