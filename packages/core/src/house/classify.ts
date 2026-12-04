/**
 * Capability classification, permission rules, reading selection, temperature conversion, and climate target limits.
 *
 * Each capability is judged on its own so a mixed device (for example an outlet paired with a door contact)
 * exposes each capability only to viewers who hold its required permission. Door classes and door words run
 * before everyday defaults so a relay named "Poort" starts as a door until the owner decides otherwise; a setting
 * (Home Assistant's `config` or `diagnostic` entities) is never a door. Unmapped Home Assistant domains stay owner-only, the owner's device class
 * applies to every capability of that device (readings included), and Technical placement only tightens
 * visibility without loosening a capability's own gate.
 */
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

/**
 * Whole words that name a door control: lock(s), unlock(ed), gate, door, garage, hek and slot, and Dutch words ending
 * in `deur` or `poort` (`Voordeur`, `Garagepoort`, `Deuropener`, never `Deurbel`). An entity id's words count too, as
 * it carries the device's name. Alarms and sirens aren't door words: an alarm panel is known by its domain, and a
 * switch or sensor named for one (“Car alarm detection”) is not a door.
 */
const DOOR_WORD_RE =
  /(^|[^a-z])(un)?lock(s|ed)?([^a-z]|$)|(^|[^a-z])(gate|door|garage|hek|slot)([^a-z]|$)|(?<![\p{L}])\p{L}*(?:deur|poort)(?:en|tje|je|opener|slot|motor)?(?![\p{L}])/iu;

/**
 * Compound-aware multilingual door, gate, lock, and barrier matcher layered on top of `DOOR_WORD_RE`:
 * - English: door(s)/gate(s) compounds (`Frontdoor`, `Drivewaygate`, `Dooropener`, `Doorlock`, `Doorstrike`,
 *   `Doorrelease`, `Gateopener`), `barrier`, excluding `doorbell`, `outdoor`, `indoor`, `irrigate`, `gateway`.
 * - German: standalone `Tor` and `-tor` compounds unless preceded by `a/i/o/u/k/c` (keeps `Motor`, `Rotor`, `Aktor`,
 *   `Faktor`, `Detector`, `Ventilator`, `Radiator`, `Monitor` out, and requires ≥2 leading letters so `Store`/`Stores` stay out),
 *   with `Tor`/`Tür` endings (`steuerung`, `kontakt`, `status`, `position`, `öffner`, `antrieb`, `schloss`, `verriegelung`, …);
 *   `Tür`/`Tuer` (not `Türkis`, `natürlich`, `Türme`, `Ouvertüre`, `Statuer`); `Pforte`, `Schranke` (not `Schrank`), `Schloss`, `Verriegelung`.
 * - Dutch: `-hek` (`Tuinhek`, `Toegangshek`, `Oprithek`, never `-thek`/`Bibliotheek`/`Apotheke`), `poort`, `deur`, `slagboom`.
 * - French: `porte`, `portail`, `portillon`, `serrure`, `verrou`, `barrière`.
 */
const TOR_TUR_ENDINGS =
  '(?:e|es|en|s|öffner|oeffner|antrieb(?:e|s)?|steuerung|kontakt|status|position|schloss|schloß|verriegelung|riegel|sensor|melder|summer|magnet|alarm)';

const COMPOUND_DOOR_WORD_RE = new RegExp(
  [
    // English door/gate compounds, one-word opener/lock/strike/release forms, and barrier.
    '(?<![\\p{L}])(?:front|back|side|main|entry|entrance|patio|garden|garage|cellar|basement|hall|yard|screen|storm|sliding|trap|roller)?doors?(?:opener|lock|strike|release)?(?![\\p{L}])',
    '(?<![\\p{L}])(?:driveway|garden|front|back|side|main|entry|entrance|yard|farm|garage|estate|courtyard|sliding|swing|pedestrian|wicket)?gates?(?:opener|lock|strike|release)?(?![\\p{L}])',
    '(?<![\\p{L}])barri(?:er|[èe]re)s?(?![\\p{L}])',
    // German -tor gates (≥2 leading letters so Store/Stores don't match, never preceded by a/i/o/u/k/c),
    // plus standalone Tor and Tor/Tür compounds.
    `[\\p{L}]{2,}(?<![aioukc])tor${TOR_TUR_ENDINGS}?(?![\\p{L}])`,
    `(?<![\\p{L}])tor(?:auf|zu|${TOR_TUR_ENDINGS.slice(3)}?(?![\\p{L}])`,
    `(?:(?<!ouver)tür|(?<!sta)tuer)${TOR_TUR_ENDINGS}?(?![\\p{L}])`,
    // German Pforte, Schranke (not Schrank), Schloss, Verriegelung.
    'pforte(?:n|öffner|oeffner|kontakt)?(?![\\p{L}])',
    'schranke(?:n(?:anlage|antrieb|steuerung)?)?(?![\\p{L}])',
    'schlo(?:ss|ß)(?:antrieb|kontakt|steuerung)?(?![\\p{L}])',
    '(?:ver|ent)riegel(?:ung|n)?(?![\\p{L}])',
    // Dutch -hek (excluding -thek such as Bibliothek/Apotheke/Mediathek) and slagboom.
    '(?:(?<!t)hek|(?:inrit|oprit)hek)(?:ken|je|jes|opener|motor|slot|werk)?(?![\\p{L}])',
    'slagb(?:oom|omen)(?![\\p{L}])',
    // French porte, portail, portillon, serrure, verrou.
    '(?<![\\p{L}])(?:portes?|portails?|portillons?|serrures?|(?:d[ée])?verrou(?:s|ill\\p{L}*)?)(?![\\p{L}])',
  ].join('|'),
  'iu',
);

/** Which kind of door a control's name says it is: why it starts as a door, in the viewer's own words. */
export type HouseDoorWord = 'garage' | 'gate' | 'lock' | 'door';

const GARAGE_WORD_RE = /garage/iu;
const GATE_WORD_RE =
  /(?<!irri)gates?(?!way)|poort|(?<!t)hek|slagb(?:oom|omen)|pforte|schranke|portail|portillon|barri(?:er|[èe]re)|(?<![\p{L}])tor(?![\p{L}])/iu;
const LOCK_WORD_RE = /lock|slot|schlo(?:ss|ß)|riegel|serrure|verrou/iu;

/**
 * The kind of door word in a name `matchesDoorWords` took for a door (`Garage knop` a garage, `Poort relais` and
 * `Tuinhek` a gate, `Voordeur slot` a lock, anything else a door), for the setup to say why it starts as one.
 */
export function houseDoorWord(name: string): HouseDoorWord {
  const v = name.normalize('NFC');
  if (GARAGE_WORD_RE.test(v)) return 'garage';
  if (GATE_WORD_RE.test(v)) return 'gate';
  if (LOCK_WORD_RE.test(v)) return 'lock';
  return 'door';
}

export const DOOR_COVER_CLASSES: ReadonlySet<string> = new Set(['door', 'gate', 'garage']);

export const EVERYDAY_COVER_CLASSES: ReadonlySet<string> = new Set([
  'blind',
  'shade',
  'curtain',
  'shutter',
  'awning',
  'window',
]);

export const DOOR_CONTACT_CLASSES: ReadonlySet<string> = new Set([
  'door',
  'garage_door',
  'garage',
  'gate',
  'lock',
]);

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

/** True when any of the given strings (name, entity id, room name) has a door, gate or lock word. */
export function matchesDoorWords(...values: readonly (string | null | undefined)[]): boolean {
  for (const raw of values) {
    if (!raw) continue;
    const v = raw.normalize('NFC');
    if (DOOR_WORD_RE.test(v) || COMPOUND_DOOR_WORD_RE.test(v)) return true;
  }
  return false;
}

/** Home Assistant's `config` and `diagnostic` entities are a device's settings and readouts, not its controls. */
export function isSettingEntityCategory(entityCategory: string | null | undefined): boolean {
  const cat = entityCategory?.trim().toLowerCase();
  return cat === 'config' || cat === 'diagnostic';
}

/**
 * Whether the names of a switch, button or cover make it a door control. A setting never is; otherwise a door word in
 * its own name, its device's name (inside the entity id too) or its room makes it one, whatever its class says: a
 * relay on a device named “Gate” is the gate.
 */
export function namesADoor(input: {
  entityCategory?: string | null;
  names: readonly (string | null | undefined)[];
}): boolean {
  return !isSettingEntityCategory(input.entityCategory) && matchesDoorWords(...input.names);
}

/**
 * Whether a capability is a door by what it is rather than by its name: a lock, the alarm, a cover of a door, gate or
 * garage class, or anything its integration reports as a door, gate, garage door or lock (`doorKind`). The owner's
 * mark never takes such a door out of Doors and gates; only a door found by its name, or one the owner marked, is
 * theirs to take out.
 */
export function reportsADoor(input: {
  kind: HouseCapabilityKind;
  entityDeviceClass?: string | null;
  doorKind?: HouseDoorKind | null;
}): boolean {
  if (input.kind === 'lock' || input.kind === 'alarm') return true;
  if (input.doorKind) return true;
  const dc = input.entityDeviceClass?.toLowerCase() ?? null;
  return isClassifiableKind(input.kind) && Boolean(dc && DOOR_COVER_CLASSES.has(dc));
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
  /** Source-declared door kind (e.g. `lock`, `cover`, `pulse`, `alarm` on a native capability). */
  doorKind?: HouseDoorKind | null;
  /** Original Home Assistant domain when bridged (e.g. `switch`, `siren`, `number`, `script`). */
  haDomain?: string | null;
  name?: string | null;
  entityId?: string | null;
  /** Device name when the capability has no entity id (native integrations), counted in door-word checks. */
  deviceName?: string | null;
  roomName?: string | null;
  readOnly?: boolean;
  needsCode?: boolean;
  /**
   * The control still waits on the owner to mark it, whatever its class or kind says: a control that moved off Home
   * Assistant before the owner marked it stays owner-only until they do.
   */
  needsClass?: boolean;
  /** Home Assistant's entity category: a `config` or `diagnostic` entity is an owner's setting, never a door. */
  entityCategory?: string | null;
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
  const isSetting = isSettingEntityCategory(input.entityCategory);
  const names = [input.name, input.entityId, input.deviceName, input.roomName];

  // Door contacts check the device and room names for door words just like switches, buttons and covers.
  const isDoorContact =
    input.kind === 'binary' &&
    (Boolean(dc && DOOR_CONTACT_CLASSES.has(dc)) ||
      (dc === 'opening' && matchesDoorWords(input.name, input.entityId, input.deviceName, input.roomName)));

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
  } else if (input.kind === 'button' && input.readOnly && !haDomain) {
    // Native physical button inputs are readings; doorbells and door-word matches still require `doors`.
    const doorish =
      dc === 'doorbell' || matchesDoorWords(input.name, input.entityId, input.deviceName, input.roomName);
    seen = { seenWith: doorish ? 'doors' : 'see', alsoSeenWith: [] };
    actedWith = 'none';
    effectiveReadOnly = true;
  } else if (isSetting && (input.kind === 'switch' || input.kind === 'button' || input.kind === 'cover')) {
    // A device's settings (a camera's privacy mode, a status light) are the owner's, whatever the device is called.
    seen = { seenWith: 'owner', alsoSeenWith: [] };
    actedWith = baseReadOnly ? 'none' : 'owner';
  } else if (input.kind === 'switch' || input.kind === 'button' || input.kind === 'cover') {
    const explicitDoorKind = input.doorKind ?? null;
    const doorByClass = Boolean(dc && DOOR_COVER_CLASSES.has(dc));
    const doorByWords = namesADoor({ names });
    if (explicitDoorKind !== null || doorByClass || doorByWords) {
      const resolvedDoorKind = explicitDoorKind ?? (input.kind === 'cover' ? 'cover' : 'pulse');
      const cantAct =
        baseReadOnly ||
        ((resolvedDoorKind === 'lock' || resolvedDoorKind === 'alarm') && Boolean(input.needsCode));
      seen = { seenWith: 'doors', alsoSeenWith: [] };
      actedWith = cantAct ? 'none' : 'doors';
      doorKind = resolvedDoorKind;
      effectiveReadOnly = cantAct;
    } else if (!input.needsClass && isEverydayByDefault(input.kind, dc)) {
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
    const nativeReadOnlyButton = input.kind === 'button' && Boolean(input.readOnly) && !haDomain;
    const classifiable =
      !ownerDomain && !nativeReadOnlyButton && !isSetting && isClassifiableKind(input.kind);
    if (input.deviceClass === 'owner') {
      seen = { seenWith: 'owner', alsoSeenWith: [] };
      actedWith = actedWith === 'none' ? 'none' : 'owner';
      if (modeActedWith !== undefined) modeActedWith = baseReadOnly ? 'none' : 'owner';
      needsClass = false;
    } else if (input.deviceClass === 'door') {
      seen = tightenSeen(seen, 'doors');
      if (classifiable) {
        const resolvedDoorKind = input.doorKind ?? (input.kind === 'cover' ? 'cover' : 'pulse');
        const cantAct =
          baseReadOnly ||
          ((resolvedDoorKind === 'lock' || resolvedDoorKind === 'alarm') && Boolean(input.needsCode));
        doorKind = resolvedDoorKind;
        seen = { seenWith: 'doors', alsoSeenWith: [] };
        actedWith = cantAct ? 'none' : 'doors';
        effectiveReadOnly = cantAct;
      } else if (actedWith === 'use') {
        actedWith = 'doors';
      }
      needsClass = false;
    } else if (input.deviceClass === 'everyday') {
      if (classifiable || nativeReadOnlyButton) {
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

/** Converts a temperature reading or setpoint between Celsius and Fahrenheit without rounding. */
export function convertTempExact(value: number, from: HouseTempUnit, to: HouseTempUnit): number {
  if (from === to) return value;
  if (from === 'C' && to === 'F') return (value * 9) / 5 + 32;
  return ((value - 32) * 5) / 9;
}

/** Converts a temperature reading or setpoint between Celsius and Fahrenheit, rounded to 0.1°. */
export function convertTemp(value: number, from: HouseTempUnit, to: HouseTempUnit): number {
  if (from === to) return value;
  return Math.round(convertTempExact(value, from, to) * 10) / 10;
}

/** Converts a temperature step size between Celsius and Fahrenheit. */
export function convertTempStep(step: number, from: HouseTempUnit, to: HouseTempUnit): number {
  if (from === to) return step;
  if (from === 'C' && to === 'F') return Math.round(((step * 9) / 5) * 10) / 10;
  return Math.round(((step * 5) / 9) * 10) / 10;
}

/**
 * Effective climate target range for a viewer:
 * - `HouseClimateLimits`: bounded non-empty range (`minTemp <= maxTemp`, with its own `unit`);
 * - `null`: unbounded (no device, house, or capability min/max configured);
 * - `'none'`: empty range (`minTemp > maxTemp` after intersecting), so members cannot change the target.
 */
export type EffectiveClimateLimits = HouseClimateLimits | 'none' | null;

function clampClimateLimit(value: number): number {
  return Math.min(150, Math.max(-40, value));
}

/** Converts climate min/max limits from their stored unit to `to`, rounded to 0.1° and clamped to schema bounds. */
export function convertClimateLimits(
  limits: HouseClimateLimits | null,
  to: HouseTempUnit,
): HouseClimateLimits | null;
export function convertClimateLimits(
  limits: EffectiveClimateLimits,
  to: HouseTempUnit,
): EffectiveClimateLimits;
export function convertClimateLimits(
  limits: EffectiveClimateLimits,
  to: HouseTempUnit,
): EffectiveClimateLimits {
  if (!limits || limits === 'none') return limits;
  if (limits.unit === to) return limits;
  return {
    minTemp: limits.minTemp !== null ? clampClimateLimit(convertTemp(limits.minTemp, limits.unit, to)) : null,
    maxTemp: limits.maxTemp !== null ? clampClimateLimit(convertTemp(limits.maxTemp, limits.unit, to)) : null,
    unit: to,
  };
}

/** Converts a temperature bound between °C and °F, rounding inward (up) to 0.1° for a minimum limit. */
function convertTempInwardMin(value: number, from: HouseTempUnit, to: HouseTempUnit): number {
  if (from === to) return value;
  return Math.ceil(convertTempExact(value, from, to) * 10 - FLOAT_EPS) / 10;
}

/** Converts a temperature bound between °C and °F, rounding inward (down) to 0.1° for a maximum limit. */
function convertTempInwardMax(value: number, from: HouseTempUnit, to: HouseTempUnit): number {
  if (from === to) return value;
  return Math.floor(convertTempExact(value, from, to) * 10 + FLOAT_EPS) / 10;
}

/**
 * Merges device-level and house-level climate limits (each converted inward from its own stored `unit` to
 * 0.1° so shown member bounds never sit outside the real limit) with the capability's own min/max bounds
 * (in `capabilityUnit`), returning the effective range in `houseUnit`.
 * Never widens: when the merged minimum exceeds the maximum, returns `'none'` (no allowed range for members).
 */
export function effectiveClimateLimits(
  deviceLimits: HouseClimateLimits | null,
  houseLimits: HouseClimateLimits | null,
  capMin: number | null,
  capMax: number | null,
  units?: {
    houseUnit: HouseTempUnit;
    capabilityUnit: HouseTempUnit;
    /** Device step in `capabilityUnit`; when positive, a range holding no step-aligned value returns `'none'`. */
    step?: number | null;
  },
): EffectiveClimateLimits {
  const capUnit = units?.capabilityUnit ?? 'C';
  const toUnit = units?.houseUnit ?? capUnit;
  const step =
    typeof units?.step === 'number' && Number.isFinite(units.step) && units.step > 0 ? units.step : null;
  const convertedMin =
    typeof capMin === 'number' && Number.isFinite(capMin) ? convertTemp(capMin, capUnit, toUnit) : null;
  const convertedMax =
    typeof capMax === 'number' && Number.isFinite(capMax) ? convertTemp(capMax, capUnit, toUnit) : null;

  const limitMin =
    deviceLimits?.minTemp !== null && deviceLimits?.minTemp !== undefined
      ? convertTempInwardMin(deviceLimits.minTemp, deviceLimits.unit, toUnit)
      : houseLimits?.minTemp !== null && houseLimits?.minTemp !== undefined
        ? convertTempInwardMin(houseLimits.minTemp, houseLimits.unit, toUnit)
        : null;
  const limitMax =
    deviceLimits?.maxTemp !== null && deviceLimits?.maxTemp !== undefined
      ? convertTempInwardMax(deviceLimits.maxTemp, deviceLimits.unit, toUnit)
      : houseLimits?.maxTemp !== null && houseLimits?.maxTemp !== undefined
        ? convertTempInwardMax(houseLimits.maxTemp, houseLimits.unit, toUnit)
        : null;

  const minCandidates = [limitMin, convertedMin].filter(
    (n): n is number => typeof n === 'number' && Number.isFinite(n),
  );
  const maxCandidates = [limitMax, convertedMax].filter(
    (n): n is number => typeof n === 'number' && Number.isFinite(n),
  );
  const minTemp = minCandidates.length > 0 ? Math.max(...minCandidates) : null;
  const maxTemp = maxCandidates.length > 0 ? Math.min(...maxCandidates) : null;
  if (minTemp === null && maxTemp === null) return null;
  if (minTemp !== null && maxTemp !== null && minTemp > maxTemp) {
    return 'none';
  }

  // If the device steps in discrete increments and no step-aligned value fits inside the effective
  // bounds, report `'none'` so viewers are not shown a range every value of which would be refused.
  if (step !== null) {
    const rawLimitMin =
      deviceLimits?.minTemp !== null && deviceLimits?.minTemp !== undefined
        ? convertTempExact(deviceLimits.minTemp, deviceLimits.unit, capUnit)
        : houseLimits?.minTemp !== null && houseLimits?.minTemp !== undefined
          ? convertTempExact(houseLimits.minTemp, houseLimits.unit, capUnit)
          : null;
    const rawLimitMax =
      deviceLimits?.maxTemp !== null && deviceLimits?.maxTemp !== undefined
        ? convertTempExact(deviceLimits.maxTemp, deviceLimits.unit, capUnit)
        : houseLimits?.maxTemp !== null && houseLimits?.maxTemp !== undefined
          ? convertTempExact(houseLimits.maxTemp, houseLimits.unit, capUnit)
          : null;
    const rawMinCandidates = [rawLimitMin, capMin].filter(
      (n): n is number => typeof n === 'number' && Number.isFinite(n),
    );
    const rawMaxCandidates = [rawLimitMax, capMax].filter(
      (n): n is number => typeof n === 'number' && Number.isFinite(n),
    );
    const rawMin = rawMinCandidates.length > 0 ? Math.max(...rawMinCandidates) : null;
    const rawMax = rawMaxCandidates.length > 0 ? Math.min(...rawMaxCandidates) : null;
    if (rawMin !== null && rawMax !== null) {
      const firstStep = Math.ceil(rawMin / step - FLOAT_EPS) * step;
      const lastStep = Math.floor(rawMax / step + FLOAT_EPS) * step;
      if (firstStep > lastStep + FLOAT_EPS) {
        return 'none';
      }
    }
  }

  return { minTemp, maxTemp, unit: toUnit };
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

const BOUND_SNAP_EPSILON = 0.1;
const FLOAT_EPS = 1e-9;

function cleanTemp(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export interface ResolveClimateTargetInput {
  /** Requested target temperature, expressed in `targetUnit`. */
  target: number;
  /** Unit of `target` (typically the house's display unit). */
  targetUnit: HouseTempUnit;
  /** Unit spoken by the source/device (`deviceMin`, `deviceMax`, `step`, and the resolved temperature). */
  sourceUnit: HouseTempUnit;
  /** Device's own minimum temperature in `sourceUnit`. */
  deviceMin?: number | null;
  /** Device's own maximum temperature in `sourceUnit`. */
  deviceMax?: number | null;
  /** Device's own step in `sourceUnit`. When positive, the target is rounded to this step before checking. */
  step?: number | null;
  /** Device-level member limits (in their own stored unit). Ignored when `isOwner` is true. */
  deviceLimits?: HouseClimateLimits | null;
  /** House-level member limits (in their own stored unit). Ignored when `isOwner` is true. */
  houseLimits?: HouseClimateLimits | null;
  /** True when acting as the box owner (member limits do not apply; device bounds still hold). */
  isOwner?: boolean;
}

export type ResolveClimateTargetResult =
  | { ok: true; temperature: number }
  | { ok: false; reason: 'device_range' | 'member_limits' };

/**
 * Converts a requested climate target to `sourceUnit`, snaps values within 0.1° of a device bound after
 * unit conversion so the displayed min/max stays selectable, rounds to the device's step (stepping back
 * inside the allowed range if rounding pushed an in-range value out), and checks the exact value that
 * will be sent to the source.
 */
export function resolveClimateTarget(input: ResolveClimateTargetInput): ResolveClimateTargetResult {
  if (!Number.isFinite(input.target)) return { ok: false, reason: 'device_range' };

  const raw = convertTempExact(input.target, input.targetUnit, input.sourceUnit);
  const devMin =
    typeof input.deviceMin === 'number' && Number.isFinite(input.deviceMin) ? input.deviceMin : null;
  const devMax =
    typeof input.deviceMax === 'number' && Number.isFinite(input.deviceMax) ? input.deviceMax : null;

  if (devMin !== null && devMax !== null && devMin > devMax + FLOAT_EPS) {
    return { ok: false, reason: 'device_range' };
  }

  let memMin: number | null = null;
  let memMax: number | null = null;
  let memMinUnit: HouseTempUnit | null = null;
  let memMaxUnit: HouseTempUnit | null = null;
  if (!input.isOwner) {
    if (input.deviceLimits?.minTemp !== null && input.deviceLimits?.minTemp !== undefined) {
      memMin = convertTempExact(input.deviceLimits.minTemp, input.deviceLimits.unit, input.sourceUnit);
      memMinUnit = input.deviceLimits.unit;
    } else if (input.houseLimits?.minTemp !== null && input.houseLimits?.minTemp !== undefined) {
      memMin = convertTempExact(input.houseLimits.minTemp, input.houseLimits.unit, input.sourceUnit);
      memMinUnit = input.houseLimits.unit;
    }
    if (input.deviceLimits?.maxTemp !== null && input.deviceLimits?.maxTemp !== undefined) {
      memMax = convertTempExact(input.deviceLimits.maxTemp, input.deviceLimits.unit, input.sourceUnit);
      memMaxUnit = input.deviceLimits.unit;
    } else if (input.houseLimits?.maxTemp !== null && input.houseLimits?.maxTemp !== undefined) {
      memMax = convertTempExact(input.houseLimits.maxTemp, input.houseLimits.unit, input.sourceUnit);
      memMaxUnit = input.houseLimits.unit;
    }
  }

  const allowedMin = devMin !== null && memMin !== null ? Math.max(devMin, memMin) : (devMin ?? memMin);
  const allowedMax = devMax !== null && memMax !== null ? Math.min(devMax, memMax) : (devMax ?? memMax);
  if (allowedMin !== null && allowedMax !== null && allowedMin > allowedMax + FLOAT_EPS) {
    return { ok: false, reason: 'member_limits' };
  }

  // After converting between °C and °F, a value within 0.1° of a device bound counts as that exact bound
  // (when that bound is allowed for this viewer) so the displayed min/max can always be chosen.
  let candidate: number | null = null;
  if (input.targetUnit !== input.sourceUnit) {
    const distMin = devMin !== null ? Math.abs(raw - devMin) : Number.POSITIVE_INFINITY;
    const distMax = devMax !== null ? Math.abs(raw - devMax) : Number.POSITIVE_INFINITY;
    if (distMin <= BOUND_SNAP_EPSILON + FLOAT_EPS || distMax <= BOUND_SNAP_EPSILON + FLOAT_EPS) {
      const bound = distMin <= distMax ? devMin : devMax;
      if (
        bound !== null &&
        (allowedMin === null || bound >= allowedMin - FLOAT_EPS) &&
        (allowedMax === null || bound <= allowedMax + FLOAT_EPS)
      ) {
        candidate = cleanTemp(bound);
      }
    }
  }

  if (candidate === null) {
    // When unit conversion applies to a member limit, a target within 0.1° outside that member bound
    // counts as that exact bound before step rounding and pull-back so rounded UI bounds stay selectable.
    let effectiveRaw = raw;
    if (!input.isOwner) {
      const memMinConverted =
        memMin !== null && (memMinUnit !== input.targetUnit || input.targetUnit !== input.sourceUnit);
      if (memMin !== null && memMinConverted && effectiveRaw < memMin) {
        const diffSource = memMin - effectiveRaw;
        const diffTarget = convertTempExact(memMin, input.sourceUnit, input.targetUnit) - input.target;
        if (diffSource <= BOUND_SNAP_EPSILON + FLOAT_EPS || diffTarget <= BOUND_SNAP_EPSILON + FLOAT_EPS) {
          effectiveRaw = memMin;
        }
      }
      const memMaxConverted =
        memMax !== null && (memMaxUnit !== input.targetUnit || input.targetUnit !== input.sourceUnit);
      if (memMax !== null && memMaxConverted && effectiveRaw > memMax) {
        const diffSource = effectiveRaw - memMax;
        const diffTarget = input.target - convertTempExact(memMax, input.sourceUnit, input.targetUnit);
        if (diffSource <= BOUND_SNAP_EPSILON + FLOAT_EPS || diffTarget <= BOUND_SNAP_EPSILON + FLOAT_EPS) {
          effectiveRaw = memMax;
        }
      }
    }

    const step =
      typeof input.step === 'number' && Number.isFinite(input.step) && input.step > 0 ? input.step : null;
    const rawInside =
      (allowedMin === null || effectiveRaw >= allowedMin - FLOAT_EPS) &&
      (allowedMax === null || effectiveRaw <= allowedMax + FLOAT_EPS);

    let rounded = step !== null ? Math.round(effectiveRaw / step) * step : Math.round(effectiveRaw * 10) / 10;

    if (rawInside) {
      if (allowedMax !== null && rounded > allowedMax + FLOAT_EPS) {
        rounded =
          step !== null
            ? Math.floor(allowedMax / step + FLOAT_EPS) * step
            : Math.floor(allowedMax * 10 + FLOAT_EPS) / 10;
      }
      if (allowedMin !== null && rounded < allowedMin - FLOAT_EPS) {
        rounded =
          step !== null
            ? Math.ceil(allowedMin / step - FLOAT_EPS) * step
            : Math.ceil(allowedMin * 10 - FLOAT_EPS) / 10;
      }
    }
    candidate = cleanTemp(rounded);
  }

  if (
    (devMin !== null && candidate < devMin - FLOAT_EPS) ||
    (devMax !== null && candidate > devMax + FLOAT_EPS)
  ) {
    return { ok: false, reason: 'device_range' };
  }
  if (
    (memMin !== null && candidate < memMin - FLOAT_EPS) ||
    (memMax !== null && candidate > memMax + FLOAT_EPS)
  ) {
    return { ok: false, reason: 'member_limits' };
  }
  return { ok: true, temperature: candidate };
}
