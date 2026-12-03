/**
 * Capability classification, permission rules, reading selection, and climate target limits.
 *
 * Each capability is judged on its own so a mixed device (for example an outlet paired with a door contact)
 * exposes each capability only to viewers who hold its required permission. Door classes and door words
 * (`HA_SENSITIVE_WORDS`) run before everyday defaults so a relay named "Poort" starts as a door until the
 * owner decides otherwise.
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

/** Home Assistant domains that represent owner-only settings or safety actuators. */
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
  'input_datetime',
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
  actedWith: HouseCapabilityGate;
  modeActedWith?: HouseCapabilityGate;
  doorKind: HouseDoorKind | null;
  isContact: boolean;
  needsClass: boolean;
  readOnly: boolean;
}

/**
 * Classifies one capability into its `seenWith` and `actedWith` permission gates, door kind, and whether
 * it still waits on the owner to mark it everyday, door, or owner.
 */
export function classifyCapability(input: ClassifyCapabilityInput): CapabilityClassification {
  const dc = input.entityDeviceClass?.toLowerCase() ?? null;
  const haDomain = input.haDomain?.toLowerCase() ?? null;
  const engineReadOnly = READ_ONLY_ENGINES.has(input.engine);
  const readOnly = Boolean(input.readOnly) || engineReadOnly;

  const isDoorContact =
    input.kind === 'binary' &&
    (Boolean(dc && DOOR_CONTACT_CLASSES.has(dc)) ||
      (dc === 'opening' && matchesDoorWords(input.name, input.entityId)));

  // Unplaced devices stay owner-only until placed in a room or Technical.
  if (input.placement === 'unplaced') {
    const doorKind = inferDoorKind(input, dc);
    const needsClass =
      !input.ownerSetClass &&
      isClassifiableKind(input.kind, haDomain) &&
      !doorKind &&
      !isEverydayByDefault(input.kind, dc);
    return {
      seenWith: 'owner',
      actedWith: readOnly || isReadingKind(input.kind) || input.needsCode ? 'none' : 'owner',
      ...(input.kind === 'climate' ? { modeActedWith: readOnly ? 'none' : 'owner' } : {}),
      doorKind,
      isContact: isDoorContact,
      needsClass,
      readOnly: readOnly || isReadingKind(input.kind),
    };
  }

  // Devices placed in Technical are visible to `technical`, acted on by owner only (or nobody for read-only engines).
  if (input.placement === 'technical') {
    const isReading = isReadingKind(input.kind);
    return {
      seenWith: 'technical',
      actedWith: readOnly || isReading ? 'none' : 'owner',
      ...(input.kind === 'climate' ? { modeActedWith: readOnly ? 'none' : 'owner' } : {}),
      doorKind: null,
      isContact: isDoorContact,
      needsClass: false,
      readOnly: readOnly || isReading,
    };
  }

  // Room placement: evaluate each capability on its own.
  if (input.kind === 'camera') {
    return {
      seenWith: 'cameras',
      actedWith: 'none',
      doorKind: null,
      isContact: false,
      needsClass: false,
      readOnly: true,
    };
  }

  if (input.kind === 'lock') {
    const cantAct = readOnly || Boolean(input.needsCode);
    return {
      seenWith: 'doors',
      actedWith: cantAct ? 'none' : 'doors',
      doorKind: 'lock',
      isContact: false,
      needsClass: false,
      readOnly: cantAct,
    };
  }

  if (input.kind === 'alarm') {
    const cantAct = readOnly || Boolean(input.needsCode);
    return {
      seenWith: 'doors',
      actedWith: cantAct ? 'none' : 'doors',
      doorKind: 'alarm',
      isContact: false,
      needsClass: false,
      readOnly: cantAct,
    };
  }

  if (input.kind === 'binary') {
    return {
      seenWith: isDoorContact ? 'doors' : 'see',
      actedWith: 'none',
      doorKind: null,
      isContact: isDoorContact,
      needsClass: false,
      readOnly: true,
    };
  }

  if (input.kind === 'sensor' || input.kind === 'energy') {
    return {
      seenWith: 'see',
      actedWith: 'none',
      doorKind: null,
      isContact: false,
      needsClass: false,
      readOnly: true,
    };
  }

  if (input.kind === 'valve' || input.kind === 'scene' || (haDomain && OWNER_ONLY_HA_DOMAINS.has(haDomain))) {
    return {
      seenWith: 'owner',
      actedWith: readOnly ? 'none' : 'owner',
      doorKind: null,
      isContact: false,
      needsClass: false,
      readOnly,
    };
  }

  // Switches, buttons and covers: door classes and door words run BEFORE everyday defaults.
  if (input.kind === 'switch' || input.kind === 'button' || input.kind === 'cover') {
    const doorByClass = input.kind === 'cover' && Boolean(dc && DOOR_COVER_CLASSES.has(dc));
    const doorByWords = matchesDoorWords(input.name, input.entityId, input.roomName);

    if (input.ownerSetClass) {
      if (input.deviceClass === 'door') {
        return {
          seenWith: 'doors',
          actedWith: readOnly ? 'none' : 'doors',
          doorKind: input.kind === 'cover' ? 'cover' : 'pulse',
          isContact: false,
          needsClass: false,
          readOnly,
        };
      }
      if (input.deviceClass === 'everyday') {
        return {
          seenWith: 'see',
          actedWith: readOnly ? 'none' : 'use',
          doorKind: null,
          isContact: false,
          needsClass: false,
          readOnly,
        };
      }
      return {
        seenWith: 'owner',
        actedWith: readOnly ? 'none' : 'owner',
        doorKind: null,
        isContact: false,
        needsClass: false,
        readOnly,
      };
    }

    if (doorByClass || doorByWords) {
      return {
        seenWith: 'doors',
        actedWith: readOnly ? 'none' : 'doors',
        doorKind: input.kind === 'cover' ? 'cover' : 'pulse',
        isContact: false,
        needsClass: false,
        readOnly,
      };
    }

    if (isEverydayByDefault(input.kind, dc)) {
      return {
        seenWith: 'see',
        actedWith: readOnly ? 'none' : 'use',
        doorKind: null,
        isContact: false,
        needsClass: false,
        readOnly,
      };
    }

    // Unclassified switch, button or cover waits for the owner.
    return {
      seenWith: 'owner',
      actedWith: readOnly ? 'none' : 'owner',
      doorKind: null,
      isContact: false,
      needsClass: true,
      readOnly,
    };
  }

  // Climate: visible with `see`, target temperature acted on with `use` within limits, mode is owner-only.
  if (input.kind === 'climate') {
    if (input.ownerSetClass && input.deviceClass === 'owner') {
      return {
        seenWith: 'owner',
        actedWith: readOnly ? 'none' : 'owner',
        modeActedWith: readOnly ? 'none' : 'owner',
        doorKind: null,
        isContact: false,
        needsClass: false,
        readOnly,
      };
    }
    return {
      seenWith: 'see',
      actedWith: readOnly ? 'none' : 'use',
      modeActedWith: readOnly ? 'none' : 'owner',
      doorKind: null,
      isContact: false,
      needsClass: false,
      readOnly,
    };
  }

  // Lights, fans, media.
  if (input.ownerSetClass && input.deviceClass === 'owner') {
    return {
      seenWith: 'owner',
      actedWith: readOnly ? 'none' : 'owner',
      doorKind: null,
      isContact: false,
      needsClass: false,
      readOnly,
    };
  }
  return {
    seenWith: 'see',
    actedWith: readOnly ? 'none' : 'use',
    doorKind: null,
    isContact: false,
    needsClass: false,
    readOnly,
  };
}

function isReadingKind(kind: HouseCapabilityKind): boolean {
  return kind === 'sensor' || kind === 'binary' || kind === 'energy' || kind === 'camera';
}

function isClassifiableKind(kind: HouseCapabilityKind, haDomain: string | null): boolean {
  if (haDomain && OWNER_ONLY_HA_DOMAINS.has(haDomain)) return false;
  return kind === 'switch' || kind === 'button' || kind === 'cover';
}

function isEverydayByDefault(kind: HouseCapabilityKind, dc: string | null): boolean {
  if (kind === 'switch') return dc === 'outlet';
  if (kind === 'cover') return Boolean(dc && EVERYDAY_COVER_CLASSES.has(dc));
  return false;
}

function inferDoorKind(input: ClassifyCapabilityInput, dc: string | null): HouseDoorKind | null {
  if (input.kind === 'lock') return 'lock';
  if (input.kind === 'alarm') return 'alarm';
  if (
    input.kind === 'cover' &&
    (Boolean(dc && DOOR_COVER_CLASSES.has(dc)) ||
      matchesDoorWords(input.name, input.entityId, input.roomName))
  ) {
    return 'cover';
  }
  if (
    (input.kind === 'switch' || input.kind === 'button') &&
    matchesDoorWords(input.name, input.entityId, input.roomName)
  ) {
    return 'pulse';
  }
  return null;
}

/**
 * Default device class inferred from its capabilities when the owner hasn't explicitly chosen one.
 * Door takes precedence if any controllable capability is a door; otherwise everyday if any capability is
 * everyday; otherwise owner.
 */
export function inferDeviceClass(classifications: readonly CapabilityClassification[]): HouseDeviceClass {
  if (classifications.some((c) => c.doorKind !== null)) return 'door';
  if (classifications.some((c) => c.seenWith === 'see')) return 'everyday';
  return 'owner';
}

/**
 * Decides whether a bridged reading entity counts among "the few readings that matter" shown on cards
 * (as opposed to More detail only): no entity_category, not hidden or disabled, and a recognised device class.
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

/** Merges device-level and house-level climate limits with device min/max bounds. */
export function effectiveClimateLimits(
  deviceLimits: HouseClimateLimits | null,
  houseLimits: HouseClimateLimits | null,
  capMin: number | null,
  capMax: number | null,
): HouseClimateLimits | null {
  const minCandidates = [deviceLimits?.minTemp ?? houseLimits?.minTemp, capMin].filter(
    (n): n is number => typeof n === 'number' && Number.isFinite(n),
  );
  const maxCandidates = [deviceLimits?.maxTemp ?? houseLimits?.maxTemp, capMax].filter(
    (n): n is number => typeof n === 'number' && Number.isFinite(n),
  );
  const minTemp = minCandidates.length > 0 ? Math.max(...minCandidates) : null;
  const maxTemp = maxCandidates.length > 0 ? Math.min(...maxCandidates) : null;
  if (minTemp === null && maxTemp === null) return null;
  return { minTemp, maxTemp };
}

/** Checks whether a target temperature lies within the allowed limits (when set). */
export function withinClimateLimits(temperature: number, limits: HouseClimateLimits | null): boolean {
  if (!Number.isFinite(temperature)) return false;
  if (!limits) return true;
  if (limits.minTemp !== null && temperature < limits.minTemp) return false;
  if (limits.maxTemp !== null && temperature > limits.maxTemp) return false;
  return true;
}
