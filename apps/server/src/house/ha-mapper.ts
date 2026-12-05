/**
 * Pure Home Assistant registry mapping, state translation, and registry diffing.
 *
 * Rules:
 * - Floors and areas map to Whombat groups and rooms once at initial setup; after that, new HA areas are
 *   recorded as discovered areas offered in House settings and never overwrite the owner's layout.
 * - A Whombat device is a Home Assistant device's entities that share an area. An entity placed in a
 *   different area than its device, or an entity without a device, becomes a device of its own.
 * - Capability external ids use Home Assistant's entity registry `id` (surviving entity renames) alongside
 *   `deviceExternalId`. Entities without a registry entry are keyed by `entity_id` and marked `unregistered`.
 * - Ambiguous matches are marked `ambiguous` (unavailable until the owner places them).
 * - On a complete read, a missing device becomes unavailable (`missingSince`) and after 7 days of complete
 *   reads without it is marked `goneAt`. A failed/incomplete read proves nothing.
 */
import {
  classifyCapability,
  type HouseCapabilityKind,
  type HouseCapabilityMeta,
  type HouseCapabilityState,
  type HouseCoverState,
  type HouseDeviceClass,
  type HouseDevicePlacement,
  type HouseLockState,
  type HouseNameKey,
  type HouseRgb,
  haBrightnessPct,
  inferDeviceClass,
  isReadingThatMatters,
  parseTempUnit,
} from '@whombat/core';
import type {
  DiscoveredCapability,
  DiscoveredDevice,
  DiscoveredGroup,
  DiscoveredPerson,
  DiscoveredRoom,
  EngineDiscovery,
} from './engine';

/** Devices missing across complete reads for this long are listed as gone in House settings. */
export const HOUSE_GONE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

export interface RawHaArea {
  area_id?: unknown;
  name?: unknown;
  floor_id?: unknown;
  icon?: unknown;
}

export interface RawHaFloor {
  floor_id?: unknown;
  name?: unknown;
  level?: unknown;
}

export interface RawHaDevice {
  id?: unknown;
  name?: unknown;
  name_by_user?: unknown;
  area_id?: unknown;
  disabled_by?: unknown;
  identifiers?: unknown;
  connections?: unknown;
  serial_number?: unknown;
}

/** Short entity entry returned by Home Assistant's `config/entity_registry/list` (no device_class, capabilities, or unit). */
export interface RawHaEntity {
  id?: unknown;
  entity_id?: unknown;
  device_id?: unknown;
  area_id?: unknown;
  categories?: unknown;
  config_entry_id?: unknown;
  name?: unknown;
  original_name?: unknown;
  entity_category?: unknown;
  hidden_by?: unknown;
  disabled_by?: unknown;
  icon?: unknown;
  labels?: unknown;
  options?: unknown;
  platform?: unknown;
  translation_key?: unknown;
  unique_id?: unknown;
}

/** Extended entity entry returned by Home Assistant's `config/entity_registry/get_entries`. */
export interface RawHaExtendedEntity extends RawHaEntity {
  device_class?: unknown;
  original_device_class?: unknown;
  capabilities?: unknown;
  aliases?: unknown;
  original_icon?: unknown;
}

/** Full state item returned by Home Assistant's `get_states`. */
export interface RawHaFullState {
  entity_id?: unknown;
  state?: unknown;
  attributes?: unknown;
  last_changed?: unknown;
  last_updated?: unknown;
  context?: unknown;
}

export interface RawHaState {
  s: string;
  a: Record<string, unknown>;
  lc?: number | null;
  lu?: number | null;
  c?: string | { id?: string } | null;
}

const IGNORED_DOMAINS = new Set([
  'person',
  'zone',
  'sun',
  'update',
  'automation',
  'tts',
  'stt',
  'conversation',
  'todo',
  'calendar',
  'persistent_notification',
  'tag',
  'device_tracker',
  'group',
  'weather',
]);

export function isIgnoredHaDomain(domain: string): boolean {
  return !domain || IGNORED_DOMAINS.has(domain.toLowerCase());
}

/** Converts Home Assistant's `get_states` result array into `Record<entity_id, RawHaState>`. */
export function haFullStatesToRawStates(raw: unknown): Record<string, RawHaState> {
  const out: Record<string, RawHaState> = {};
  if (!Array.isArray(raw)) return out;
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as RawHaFullState;
    const entityId = str(rec.entity_id);
    if (!entityId) continue;
    const s = typeof rec.state === 'string' ? rec.state : 'unknown';
    const a =
      rec.attributes && typeof rec.attributes === 'object'
        ? { ...(rec.attributes as Record<string, unknown>) }
        : {};
    const lcMs = typeof rec.last_changed === 'string' ? Date.parse(rec.last_changed) : Number.NaN;
    const luMs = typeof rec.last_updated === 'string' ? Date.parse(rec.last_updated) : Number.NaN;
    const lc = Number.isFinite(lcMs) ? lcMs / 1000 : null;
    const lu = Number.isFinite(luMs) ? luMs / 1000 : null;
    // Context on a full state belongs to `last_updated`; keep it for `last_changed` only when both match.
    const cForLastChanged = lu === null || lc === null || Math.abs(lu - lc) <= 0.001;
    const c = cForLastChanged ? extractHaContextId(rec.context) : null;
    out[entityId] = { s, a, lc, lu, c };
  }
  return out;
}

const ENERGY_CLASSES = new Set(['power', 'energy', 'apparent_power', 'reactive_power']);

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function extractHaPairs(raw: unknown, maxItems = 32, maxA = 120, maxB = 200): [string, string][] {
  if (!Array.isArray(raw)) return [];
  const out: [string, string][] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!Array.isArray(item) || item.length < 2) continue;
    const a = str(item[0])?.slice(0, maxA);
    const b = str(item[1])?.slice(0, maxB);
    if (!a || !b) continue;
    const k = `${a}\u0000${b}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push([a, b]);
    if (out.length >= maxItems) break;
  }
  return out;
}

export function haDomainOf(entityId: string): string {
  const dot = entityId.indexOf('.');
  return dot > 0 ? entityId.slice(0, dot).toLowerCase() : '';
}

function humanizeEntityId(entityId: string): string {
  const dot = entityId.indexOf('.');
  const body = dot > 0 ? entityId.slice(dot + 1) : entityId;
  const spaced = body.replace(/_/g, ' ').trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : entityId;
}

export function mapHaDomainToKind(domain: string, deviceClass: string | null): HouseCapabilityKind | null {
  switch (domain) {
    case 'light':
      return 'light';
    case 'switch':
    case 'input_boolean':
    case 'siren':
      return 'switch';
    case 'fan':
      return 'fan';
    case 'cover':
      return 'cover';
    case 'climate':
      return 'climate';
    case 'lock':
      return 'lock';
    case 'alarm_control_panel':
      return 'alarm';
    case 'valve':
      return 'valve';
    case 'binary_sensor':
      return 'binary';
    case 'camera':
      return 'camera';
    case 'media_player':
      return 'media';
    case 'button':
    case 'input_button':
    case 'event':
      return 'button';
    case 'scene':
    case 'script':
      return 'scene';
    case 'sensor':
      return deviceClass && ENERGY_CLASSES.has(deviceClass.toLowerCase()) ? 'energy' : 'sensor';
    case 'number':
    case 'input_number':
    case 'select':
    case 'input_select':
    case 'text':
    case 'input_text':
      return 'button';
    default:
      return null;
  }
}

function buildCapabilityMeta(input: {
  domain: string;
  kind: HouseCapabilityKind;
  deviceClass: string | null;
  unit: string | null;
  entityCategory: string | null;
  hiddenBy: string | null;
  disabledBy: string | null;
  capabilities?: Record<string, unknown> | null;
  state?: RawHaState | null;
}): HouseCapabilityMeta {
  const a = input.state?.a ?? {};
  const caps = input.capabilities ?? {};
  const dc = input.deviceClass ?? str(a.device_class) ?? (input.domain === 'siren' ? 'siren' : null);
  const unit = input.unit ?? str(a.unit_of_measurement);
  const features = num(a.supported_features) ?? 0;
  const rawColorModes = Array.isArray(a.supported_color_modes)
    ? a.supported_color_modes
    : Array.isArray(caps.supported_color_modes)
      ? caps.supported_color_modes
      : [];
  const colorModes = rawColorModes.filter((x): x is string => typeof x === 'string');

  const meta: HouseCapabilityMeta = {
    deviceClass: dc,
    unit,
    min: num(a.min_temp) ?? num(a.min) ?? num(caps.min_temp) ?? num(caps.min) ?? null,
    max: num(a.max_temp) ?? num(a.max) ?? num(caps.max_temp) ?? num(caps.max) ?? null,
    step: num(a.target_temp_step) ?? num(a.step) ?? num(caps.target_temp_step) ?? num(caps.step) ?? null,
    haDomain: input.domain,
    matter: isReadingThatMatters({
      kind: input.kind,
      entityCategory: input.entityCategory,
      hiddenBy: input.hiddenBy,
      disabledBy: input.disabledBy,
      deviceClass: dc,
    }),
    ...(input.entityCategory ? { entityCategory: input.entityCategory.slice(0, 32) } : {}),
  };

  // What Home Assistant keeps statistics for, and what it marks as a diagnostic or a setting: House keeps the history
  // of the first and never of the second.
  if (input.kind === 'sensor' || input.kind === 'energy') {
    const stateClass = str(a.state_class) ?? str(caps.state_class);
    if (stateClass === 'measurement' || stateClass === 'total' || stateClass === 'total_increasing') {
      meta.stateClass = stateClass;
    }
  }
  if (input.entityCategory === 'diagnostic' || input.entityCategory === 'config') meta.diagnostic = true;

  if (input.kind === 'light') {
    const supportsBrightness =
      colorModes.some((m) => m !== 'onoff' && m !== 'unknown') || num(a.brightness) !== null;
    const supportsColorTemp = colorModes.includes('color_temp') || num(a.color_temp_kelvin) !== null;
    const supportsColor = colorModes.some((m) => ['rgb', 'rgbw', 'rgbww', 'hs', 'xy'].includes(m));
    const supportsWhite = colorModes.some((m) => m === 'rgbw' || m === 'rgbww');
    meta.supportsBrightness = supportsBrightness;
    meta.supportsColorTemp = supportsColorTemp;
    meta.supportsColor = supportsColor;
    if (supportsWhite) meta.supportsWhite = true;
    const minK =
      num(a.min_color_temp_kelvin) ??
      num(caps.min_color_temp_kelvin) ??
      (num(a.max_mireds) ? Math.round(1_000_000 / (num(a.max_mireds) as number)) : null);
    const maxK =
      num(a.max_color_temp_kelvin) ??
      num(caps.max_color_temp_kelvin) ??
      (num(a.min_mireds) ? Math.round(1_000_000 / (num(a.min_mireds) as number)) : null);
    if (minK) meta.minColorTempK = minK;
    if (maxK) meta.maxColorTempK = maxK;
  }

  if (input.kind === 'cover') {
    meta.supportsPosition = Boolean(features & 4) || num(a.current_position) !== null;
    meta.supportsTilt = Boolean(features & 128) || num(a.current_tilt_position) !== null;
    meta.supportsStop = Boolean(features & 8);
  }

  if (input.kind === 'climate') {
    const modesRaw = Array.isArray(a.hvac_modes)
      ? a.hvac_modes
      : Array.isArray(caps.hvac_modes)
        ? caps.hvac_modes
        : null;
    if (modesRaw) {
      meta.hvacModes = modesRaw.filter((m): m is string => typeof m === 'string');
    }
  }

  if (input.kind === 'media') {
    const rawSources = Array.isArray(a.source_list)
      ? a.source_list
      : Array.isArray(caps.source_list)
        ? caps.source_list
        : null;
    if (rawSources) {
      const sources = rawSources
        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
        .map((s) => s.trim().slice(0, 120))
        .slice(0, 64);
      if (sources.length > 0) meta.mediaSources = sources;
    }
  }

  if (input.kind === 'lock' || input.kind === 'alarm') {
    meta.needsCode = Boolean(str(a.code_format));
  }
  if (input.kind === 'alarm' && features & 4) {
    meta.supportsArmNight = true;
  }

  if (input.domain === 'select' || input.domain === 'input_select') {
    const optsRaw = Array.isArray(a.options) ? a.options : Array.isArray(caps.options) ? caps.options : null;
    if (optsRaw) {
      meta.options = optsRaw.filter((o): o is string => typeof o === 'string').slice(0, 64);
    }
  }

  if (input.domain === 'event') {
    const evTypesRaw = Array.isArray(a.event_types)
      ? a.event_types
      : Array.isArray(caps.event_types)
        ? caps.event_types
        : null;
    if (evTypesRaw) {
      const types = evTypesRaw
        .filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
        .map((t) => t.trim().slice(0, 64))
        .slice(0, 32);
      if (types.length > 0) meta.eventTypes = types;
    }
  }

  return meta;
}

/** Extracts `person.*` entities' `user_id` labels (labels only, never presence). */
export function extractHaPeople(states: Readonly<Record<string, RawHaState>>): DiscoveredPerson[] {
  const seen = new Map<string, DiscoveredPerson>();
  for (const [entityId, state] of Object.entries(states)) {
    if (!entityId.startsWith('person.')) continue;
    const userId = str(state.a.user_id);
    if (!userId || seen.has(userId)) continue;
    const name = str(state.a.friendly_name) ?? humanizeEntityId(entityId);
    seen.set(userId, { haUserId: userId, haPersonEntityId: entityId, haName: name.slice(0, 120) });
  }
  return [...seen.values()].sort((a, b) => a.haName.localeCompare(b.haName));
}

/**
 * Maps Home Assistant's 4 registries, extended entity entries (`config/entity_registry/get_entries`), and
 * full states (`get_states`) into an `EngineDiscovery`. Pure.
 */
export function mapHaRegistries(input: {
  floors: readonly RawHaFloor[];
  areas: readonly RawHaArea[];
  devices: readonly RawHaDevice[];
  entities: readonly RawHaEntity[];
  extendedEntities?: Readonly<Record<string, RawHaExtendedEntity | null>>;
  states?: Readonly<Record<string, RawHaState>>;
  temperatureUnit?: string | null;
}): EngineDiscovery {
  const states = input.states ?? {};
  const extendedEntities = input.extendedEntities ?? {};
  const tempUnit = parseTempUnit(input.temperatureUnit) ?? 'C';

  // Floors → groups ordered by level then name.
  const rawFloors = input.floors
    .map((f) => ({
      id: str(f.floor_id),
      name: str(f.name),
      level: num(f.level) ?? 0,
    }))
    .filter((f): f is { id: string; name: string; level: number } => Boolean(f.id && f.name))
    .sort((a, b) => a.level - b.level || a.name.localeCompare(b.name));

  const groups: DiscoveredGroup[] = rawFloors.map((f, idx) => ({
    externalFloorId: f.id,
    name: f.name.slice(0, 80),
    position: idx,
  }));

  // Areas → rooms.
  const rooms: DiscoveredRoom[] = [];
  const areaNames = new Map<string, string>();
  let roomPos = 0;
  for (const raw of input.areas) {
    const id = str(raw.area_id);
    const name = str(raw.name);
    if (!id || !name) continue;
    areaNames.set(id, name);
    rooms.push({
      externalAreaId: id,
      externalFloorId: str(raw.floor_id),
      name: name.slice(0, 80),
      icon: str(raw.icon)?.slice(0, 40) ?? null,
      position: roomPos++,
    });
  }

  // Devices map.
  const deviceById = new Map<
    string,
    {
      id: string;
      name: string;
      areaId: string | null;
      disabled: boolean;
      identifiers: [string, string][];
      connections: [string, string][];
      serialNumber: string | null;
    }
  >();
  for (const raw of input.devices) {
    const id = str(raw.id);
    if (!id) continue;
    const name = str(raw.name_by_user) ?? str(raw.name) ?? id;
    deviceById.set(id, {
      id,
      name: name.slice(0, 120),
      areaId: str(raw.area_id),
      disabled: raw.disabled_by !== null && raw.disabled_by !== undefined,
      identifiers: extractHaPairs(raw.identifiers, 32, 120, 200),
      connections: extractHaPairs(raw.connections, 32, 80, 200),
      serialNumber: str(raw.serial_number)?.slice(0, 160) ?? null,
    });
  }

  // Track duplicates to mark ambiguous matches.
  const seenExtIds = new Map<string, number>();
  for (const raw of input.entities) {
    const ext = str(raw.id) ?? str(raw.entity_id);
    if (ext) seenExtIds.set(ext, (seenExtIds.get(ext) ?? 0) + 1);
  }

  const registeredEntityIds = new Set<string>();

  interface Bucket {
    externalId: string;
    deviceExternalId: string | null;
    entityId: string | null;
    unregistered: boolean;
    ambiguous: boolean;
    name: string;
    externalAreaId: string | null;
    haIdentifiers: [string, string][];
    haConnections: [string, string][];
    haSerialNumber: string | null;
    capabilities: DiscoveredCapability[];
  }
  const buckets = new Map<string, Bucket>();

  let weatherEntityId: string | null = null;

  for (const raw of input.entities) {
    const entityId = str(raw.entity_id);
    if (!entityId) continue;
    registeredEntityIds.add(entityId);
    if (raw.disabled_by !== null && raw.disabled_by !== undefined) continue;

    const domain = haDomainOf(entityId);
    if (domain === 'weather' && !weatherEntityId) weatherEntityId = entityId;
    if (!domain || IGNORED_DOMAINS.has(domain)) continue;

    const liveState = states[entityId] ?? null;
    const ext = extendedEntities[entityId] ?? null;
    const extCaps =
      ext?.capabilities && typeof ext.capabilities === 'object'
        ? (ext.capabilities as Record<string, unknown>)
        : null;
    const deviceClass =
      str(ext?.device_class) ?? str(ext?.original_device_class) ?? str(liveState?.a.device_class);
    const kind = mapHaDomainToKind(domain, deviceClass);
    if (!kind) continue;

    const regId = str(raw.id);
    const externalId = regId ?? entityId;
    const unregistered = regId === null;
    const duplicate = (seenExtIds.get(externalId) ?? 0) > 1;

    const devId = str(raw.device_id);
    const parentDev = devId ? (deviceById.get(devId) ?? null) : null;
    if (parentDev?.disabled) continue;

    const entityAreaId = str(raw.area_id);
    const deviceAreaId = parentDev?.areaId ?? null;
    const effectiveAreaId = entityAreaId ?? deviceAreaId;

    const capName = (
      str(raw.name) ??
      str(raw.original_name) ??
      str(liveState?.a.friendly_name) ??
      humanizeEntityId(entityId)
    ).slice(0, 120);

    const meta = buildCapabilityMeta({
      domain,
      kind,
      deviceClass,
      unit: str(liveState?.a.unit_of_measurement),
      entityCategory: str(raw.entity_category),
      hiddenBy: str(raw.hidden_by),
      disabledBy: str(raw.disabled_by),
      capabilities: extCaps,
      state: liveState,
    });
    const uniqueId = str(raw.unique_id);
    if (uniqueId) meta.haUniqueId = uniqueId.slice(0, 255);
    // Which integration made the entity: a KNX entity without a device moves by its unique id, and only a KNX one.
    const platform = str(raw.platform);
    if (platform) meta.haPlatform = platform.toLowerCase().slice(0, 64);

    const isReading = kind === 'sensor' || kind === 'binary' || kind === 'energy' || kind === 'camera';

    // Grouping rule: a HA device's entities that share its area become one Whombat device;
    // an entity explicitly placed in another area than its device, or without a device, becomes a device of its own.
    const sameAreaAsDevice = parentDev !== null && (entityAreaId === null || entityAreaId === deviceAreaId);

    let bucketKey: string;
    let bucketName: string;
    let bucketEntityId: string | null;
    if (parentDev && sameAreaAsDevice) {
      bucketKey = `dev:${parentDev.id}`;
      bucketName = parentDev.name;
      bucketEntityId = null;
    } else if (parentDev && entityAreaId !== null && deviceAreaId === null) {
      // Parent device has no area, group entities of the same device that share this area together.
      bucketKey = `dev:${parentDev.id}:area:${entityAreaId}`;
      bucketName = parentDev.name;
      bucketEntityId = null;
    } else {
      bucketKey = unregistered ? `raw:${entityId}` : `ent:${externalId}`;
      bucketName = capName;
      bucketEntityId = entityId;
    }

    let bucket = buckets.get(bucketKey);
    if (!bucket) {
      bucket = {
        externalId: bucketKey,
        deviceExternalId: parentDev?.id ?? null,
        entityId: bucketEntityId,
        unregistered,
        ambiguous: duplicate,
        name: bucketName,
        externalAreaId: effectiveAreaId,
        haIdentifiers: parentDev?.identifiers ?? [],
        haConnections: parentDev?.connections ?? [],
        haSerialNumber: parentDev?.serialNumber ?? null,
        capabilities: [],
      };
      buckets.set(bucketKey, bucket);
    } else if (duplicate) {
      bucket.ambiguous = true;
    }

    const capExternalId = duplicate ? `${externalId}#${entityId}` : externalId;
    bucket.capabilities.push({
      externalId: capExternalId,
      deviceExternalId: parentDev?.id ?? null,
      entityId,
      unregistered,
      ambiguous: duplicate,
      kind,
      name: capName,
      readOnly: isReading || domain === 'event' || Boolean(meta.needsCode),
      meta,
      position: bucket.capabilities.length,
    });
  }

  // Entities present in live states without any entity registry entry: keyed by entity_id and marked unregistered.
  for (const [entityId, liveState] of Object.entries(states)) {
    if (registeredEntityIds.has(entityId)) continue;
    const domain = haDomainOf(entityId);
    if (domain === 'weather' && !weatherEntityId) weatherEntityId = entityId;
    if (!domain || IGNORED_DOMAINS.has(domain)) continue;
    const deviceClass = str(liveState.a.device_class);
    const kind = mapHaDomainToKind(domain, deviceClass);
    if (!kind) continue;

    const capName = (str(liveState.a.friendly_name) ?? humanizeEntityId(entityId)).slice(0, 120);
    const meta = buildCapabilityMeta({
      domain,
      kind,
      deviceClass,
      unit: str(liveState.a.unit_of_measurement),
      entityCategory: null,
      hiddenBy: null,
      disabledBy: null,
      state: liveState,
    });
    const isReading = kind === 'sensor' || kind === 'binary' || kind === 'energy' || kind === 'camera';
    const key = `raw:${entityId}`;
    buckets.set(key, {
      externalId: key,
      deviceExternalId: null,
      entityId,
      unregistered: true,
      ambiguous: false,
      name: capName,
      externalAreaId: null,
      haIdentifiers: [],
      haConnections: [],
      haSerialNumber: null,
      capabilities: [
        {
          externalId: entityId,
          deviceExternalId: null,
          entityId,
          unregistered: true,
          ambiguous: false,
          kind,
          name: capName,
          readOnly: isReading || domain === 'event' || Boolean(meta.needsCode),
          meta,
          position: 0,
        },
      ],
    });
  }

  const devices: DiscoveredDevice[] = [];
  for (const b of buckets.values()) {
    if (b.capabilities.length === 0) continue;
    // Order primary controls, primary readings, then category/hidden controls and extra readings.
    const capRank = (c: DiscoveredCapability): number => {
      const reading = c.kind === 'sensor' || c.kind === 'binary' || c.kind === 'energy';
      const secondary = c.meta.matter === false;
      if (!secondary && !reading) return 0;
      if (!secondary && reading) return 1;
      if (secondary && !reading) return 2;
      return 3;
    };
    b.capabilities.sort((x, y) => {
      const rx = capRank(x);
      const ry = capRank(y);
      if (rx !== ry) return rx - ry;
      return x.position - y.position;
    });
    b.capabilities.forEach((c, i) => {
      c.position = i;
    });
    devices.push({
      externalId: b.externalId,
      deviceExternalId: b.deviceExternalId,
      entityId: b.entityId ?? (b.capabilities.length === 1 ? (b.capabilities[0]?.entityId ?? null) : null),
      unregistered: b.unregistered,
      ambiguous: b.ambiguous,
      name: b.name,
      externalAreaId: b.externalAreaId,
      defaultPlacement: b.externalAreaId && areaNames.has(b.externalAreaId) ? 'room' : 'unplaced',
      ...(b.haIdentifiers.length > 0 ? { haIdentifiers: b.haIdentifiers } : {}),
      ...(b.haConnections.length > 0 ? { haConnections: b.haConnections } : {}),
      ...(b.haSerialNumber ? { haSerialNumber: b.haSerialNumber } : {}),
      capabilities: b.capabilities,
    });
  }

  return {
    complete: true,
    groups,
    rooms,
    devices,
    people: extractHaPeople(states),
    temperatureUnit: tempUnit,
    weatherEntityId,
  };
}

/** Computes initial classification for a newly discovered device. */
export function initialClassForDevice(
  device: DiscoveredDevice,
  placement: HouseDevicePlacement,
  roomName: string | null,
  engine: 'homeassistant' | 'victron' | 'protect' | 'device' | 'native',
): HouseDeviceClass {
  const classes = device.capabilities.map((cap) =>
    classifyCapability({
      kind: cap.kind,
      engine,
      placement,
      deviceClass: 'everyday',
      ownerSetClass: false,
      entityDeviceClass: cap.meta.deviceClass,
      doorKind: cap.meta.doorKind,
      haDomain: cap.meta.haDomain,
      name: cap.name,
      entityId: cap.entityId,
      roomName,
      readOnly: cap.readOnly,
      needsCode: cap.meta.needsCode,
      entityCategory: cap.meta.entityCategory,
    }),
  );
  return inferDeviceClass(classes);
}

/** Extracts context id string from HA's compressed `subscribe_entities` `c` field. */
export function extractHaContextId(c: unknown): string | null {
  if (typeof c === 'string' && c.trim()) return c.trim();
  if (c && typeof c === 'object') {
    const id = (c as { id?: unknown }).id;
    if (typeof id === 'string' && id.trim()) return id.trim();
  }
  return null;
}

/** Converts a live Home Assistant entity state into Whombat's `HouseCapabilityState`. Pure. */
export function haStateToCapabilityState(
  kind: HouseCapabilityKind,
  meta: HouseCapabilityMeta,
  raw: RawHaState | null,
  stale: boolean,
): { state: HouseCapabilityState; contextId: string | null } {
  if (!raw) {
    return {
      state: { available: false, stale, lastChanged: null },
      contextId: null,
    };
  }
  const s = raw.s;
  const a = raw.a ?? {};
  const available = s !== 'unavailable' && !(s === 'unknown' && kind !== 'button' && kind !== 'scene');
  const lastChanged =
    typeof raw.lc === 'number' && Number.isFinite(raw.lc) && raw.lc > 0
      ? new Date(raw.lc * 1000).toISOString()
      : null;
  const contextId = extractHaContextId(raw.c);

  const state: HouseCapabilityState = {
    available,
    stale,
    lastChanged,
  };

  if (kind === 'light') {
    state.on = s === 'on';
    const br = num(a.brightness);
    if (br !== null) state.brightness = haBrightnessPct(br);
    const k =
      num(a.color_temp_kelvin) ??
      (num(a.color_temp) ? Math.round(1_000_000 / (num(a.color_temp) as number)) : null);
    if (k !== null && k > 0) state.colorTempK = Math.round(k);
    if (Array.isArray(a.rgbw_color) && a.rgbw_color.length === 4) {
      const [r, g, b, w] = a.rgbw_color;
      if (typeof r === 'number' && typeof g === 'number' && typeof b === 'number' && typeof w === 'number') {
        state.rgb = [
          Math.min(255, Math.max(0, Math.round(r))),
          Math.min(255, Math.max(0, Math.round(g))),
          Math.min(255, Math.max(0, Math.round(b))),
        ] as HouseRgb;
        state.white = Math.min(255, Math.max(0, Math.round(w)));
      }
    } else if (Array.isArray(a.rgbww_color) && a.rgbww_color.length === 5) {
      const [r, g, b, cw, ww] = a.rgbww_color;
      if (
        typeof r === 'number' &&
        typeof g === 'number' &&
        typeof b === 'number' &&
        typeof cw === 'number' &&
        typeof ww === 'number'
      ) {
        state.rgb = [
          Math.min(255, Math.max(0, Math.round(r))),
          Math.min(255, Math.max(0, Math.round(g))),
          Math.min(255, Math.max(0, Math.round(b))),
        ] as HouseRgb;
        state.white = Math.min(255, Math.max(0, Math.round(Math.max(cw, ww))));
      }
    } else if (Array.isArray(a.rgb_color) && a.rgb_color.length === 3) {
      const [r, g, b] = a.rgb_color;
      if (typeof r === 'number' && typeof g === 'number' && typeof b === 'number') {
        state.rgb = [
          Math.min(255, Math.max(0, Math.round(r))),
          Math.min(255, Math.max(0, Math.round(g))),
          Math.min(255, Math.max(0, Math.round(b))),
        ] as HouseRgb;
      }
    }
  } else if (kind === 'switch' || kind === 'fan' || kind === 'valve') {
    state.on = s === 'on' || s === 'open';
    if (kind === 'fan' && num(a.percentage) !== null) state.value = num(a.percentage);
  } else if (kind === 'cover') {
    const valid: readonly HouseCoverState[] = ['open', 'opening', 'closed', 'closing', 'stopped', 'unknown'];
    state.coverState = valid.includes(s as HouseCoverState) ? (s as HouseCoverState) : 'unknown';
    const pos = num(a.current_position);
    if (pos !== null) state.position = Math.min(100, Math.max(0, Math.round(pos)));
    const tilt = num(a.current_tilt_position);
    if (tilt !== null) state.tilt = Math.min(100, Math.max(0, Math.round(tilt)));
  } else if (kind === 'climate') {
    state.hvacMode = s;
    const cur = num(a.current_temperature);
    if (cur !== null) state.temperature = cur;
    const target = num(a.temperature);
    if (target !== null) state.targetTemp = target;
    const act = str(a.hvac_action);
    if (act) state.hvacAction = act;
    state.on = s !== 'off';
  } else if (kind === 'lock') {
    const valid: readonly HouseLockState[] = [
      'locked',
      'unlocked',
      'locking',
      'unlocking',
      'jammed',
      'unknown',
    ];
    state.lockState = valid.includes(s as HouseLockState) ? (s as HouseLockState) : 'unknown';
  } else if (kind === 'alarm') {
    state.alarmState = s;
  } else if (kind === 'binary') {
    state.on = s === 'on';
    if (
      meta.isContact ||
      meta.deviceClass === 'door' ||
      meta.deviceClass === 'garage_door' ||
      meta.deviceClass === 'window' ||
      meta.deviceClass === 'opening'
    ) {
      state.contactOpen = s === 'on';
    }
    state.value = s === 'on';
  } else if (kind === 'energy') {
    const numeric = Number(s);
    const unit = str(a.unit_of_measurement) ?? meta.unit;
    if (unit) state.unit = unit;
    if (Number.isFinite(numeric)) {
      state.value = numeric;
      const dc = (meta.deviceClass ?? str(a.device_class) ?? '').toLowerCase();
      if (dc === 'power' || unit === 'W' || unit === 'kW') {
        const watts = unit === 'kW' ? Math.round(numeric * 1000) : Math.round(numeric);
        state.powerW = watts;
        state.direction = watts > 15 ? 'import' : watts < -15 ? 'export' : 'idle';
      } else if (dc === 'energy' || unit === 'kWh' || unit === 'Wh') {
        state.energyKwh = unit === 'Wh' ? numeric / 1000 : numeric;
      }
    }
  } else if (kind === 'sensor') {
    const numeric = Number(s);
    const unit = str(a.unit_of_measurement) ?? meta.unit;
    if (unit) state.unit = unit;
    if (s !== '' && Number.isFinite(numeric)) {
      state.value = numeric;
      if (meta.deviceClass === 'temperature') state.temperature = numeric;
    } else if (available) {
      state.value = s.slice(0, 200);
    }
  } else if (kind === 'media') {
    state.mediaState = s;
    state.on = s !== 'off' && s !== 'standby';
    const title = str(a.media_title);
    if (title) state.mediaTitle = title.slice(0, 160);
    const artist = str(a.media_artist);
    if (artist) state.mediaArtist = artist.slice(0, 160);
    const source = str(a.source);
    if (source) state.mediaSource = source.slice(0, 120);
    const volumeLevel = num(a.volume_level);
    if (volumeLevel !== null) {
      state.volume = Math.round(Math.min(100, Math.max(0, volumeLevel * 100)));
    }
    if (typeof a.is_volume_muted === 'boolean') {
      state.muted = a.is_volume_muted;
    }
  } else if (kind === 'button') {
    if (available && s !== 'unknown') {
      const isPressButton =
        meta.haDomain === 'button' || meta.haDomain === 'input_button' || meta.haDomain === 'event';
      if ((isPressButton || !meta.haDomain) && /^\d{4}-\d{2}-\d{2}T/.test(s)) {
        const parsed = Date.parse(s);
        if (Number.isFinite(parsed)) {
          state.lastPressedAt = new Date(parsed).toISOString();
        }
      } else if (!isPressButton) {
        const numeric = Number(s);
        state.value = s !== '' && Number.isFinite(numeric) ? numeric : s.slice(0, 200);
      }
      if (meta.haDomain === 'event') {
        const evType = str(a.event_type);
        if (evType) state.lastEventKind = evType.slice(0, 64);
      }
    }
  }

  return { state, contextId };
}

/* Registry diffing ----------------------------------------------------------------------------------------------- */

export interface ExistingDeviceRow {
  id: string;
  externalId: string;
  deviceExternalId: string | null;
  entityId: string | null;
  name: string;
  nameKey?: HouseNameKey | null;
  nameNumber?: number | null;
  ownerSetName?: boolean;
  placement: HouseDevicePlacement;
  roomId: string | null;
  deviceClass: HouseDeviceClass;
  ownerSetClass: boolean;
  ambiguous: boolean;
  unregistered: boolean;
  missingSince: Date | null;
  goneAt: Date | null;
  /** Home Assistant's registry identifiers, connections and serial number, kept for matching a device when it moves. */
  haIdentifiers?: [string, string][];
  haConnections?: [string, string][];
  haSerialNumber?: string | null;
}

export interface ExistingCapabilityRef {
  id: string;
  deviceId: string;
  externalId: string;
  entityId: string | null;
  unregistered: boolean;
}

export interface DeviceLifecycleChange {
  id: string;
  missingSince: Date | null;
  goneAt: Date | null;
  ambiguous: boolean;
}

export interface DiffResult {
  changed: boolean;
  newDevices: DiscoveredDevice[];
  matchedDevices: { existing: ExistingDeviceRow; discovered: DiscoveredDevice }[];
  missingUpdates: DeviceLifecycleChange[];
  reappearedIds: string[];
  newAreas: DiscoveredRoom[];
}

/**
 * Pure diff between stored source devices/rooms and a freshly read `EngineDiscovery`.
 * Matches in three passes so every stored device is matched at most once:
 * 1. Exact device `externalId` match.
 * 2. Registered capability registry `id` match (keeps a renamed entity on its device even if grouping changed).
 * 3. Entity id fallback match (rewrites the stored row's external ids when unambiguous, or marks ambiguous).
 * When `discovery.complete` is false, nothing is marked missing or gone ("a source that doesn't answer proves nothing").
 */
export function diffSourceDiscovery(input: {
  existingDevices: readonly ExistingDeviceRow[];
  existingCapabilities?: readonly ExistingCapabilityRef[];
  knownAreaIds: ReadonlySet<string>;
  discovery: EngineDiscovery;
  now: Date;
}): DiffResult {
  const { existingDevices, existingCapabilities = [], knownAreaIds, discovery, now } = input;
  if (!discovery.complete) {
    return {
      changed: false,
      newDevices: [],
      matchedDevices: [],
      missingUpdates: [],
      reappearedIds: [],
      newAreas: [],
    };
  }

  const existingById = new Map(existingDevices.map((d) => [d.id, d]));
  const byExternalId = new Map(existingDevices.map((d) => [d.externalId, d]));
  const byCapRegId = new Map<string, ExistingDeviceRow[]>();
  const byEntityId = new Map<string, ExistingDeviceRow[]>();

  const addUnique = (map: Map<string, ExistingDeviceRow[]>, key: string, dev: ExistingDeviceRow) => {
    const list = map.get(key) ?? [];
    if (!list.some((x) => x.id === dev.id)) list.push(dev);
    map.set(key, list);
  };

  for (const d of existingDevices) {
    if (d.entityId) addUnique(byEntityId, d.entityId, d);
  }
  for (const cap of existingCapabilities) {
    const dev = existingById.get(cap.deviceId);
    if (!dev) continue;
    if (!cap.unregistered && cap.externalId) addUnique(byCapRegId, cap.externalId, dev);
    if (cap.entityId) addUnique(byEntityId, cap.entityId, dev);
  }

  const matchedExistingIds = new Set<string>();
  const matchedDiscIndexes = new Set<number>();
  const matchedDevices: { existing: ExistingDeviceRow; discovered: DiscoveredDevice }[] = [];
  const newDevices: DiscoveredDevice[] = [];
  const reappearedIds: string[] = [];

  const recordMatch = (existing: ExistingDeviceRow, disc: DiscoveredDevice, discIdx: number) => {
    matchedExistingIds.add(existing.id);
    matchedDiscIndexes.add(discIdx);
    if (existing.missingSince !== null || existing.goneAt !== null) reappearedIds.push(existing.id);
    matchedDevices.push({ existing, discovered: disc });
  };

  // Pass 1: exact `externalId` match (always takes priority over fallback matching).
  for (let i = 0; i < discovery.devices.length; i += 1) {
    const disc = discovery.devices[i];
    if (!disc) continue;
    const existing = byExternalId.get(disc.externalId);
    if (existing && !matchedExistingIds.has(existing.id)) {
      recordMatch(existing, disc, i);
    }
  }

  // Pass 2: match by registered capability registry `id` among remaining unmatched rows.
  for (let i = 0; i < discovery.devices.length; i += 1) {
    if (matchedDiscIndexes.has(i)) continue;
    const disc = discovery.devices[i];
    if (!disc) continue;
    const candidateMap = new Map<string, ExistingDeviceRow>();
    for (const cap of disc.capabilities) {
      if (cap.unregistered || !cap.externalId) continue;
      for (const dev of byCapRegId.get(cap.externalId) ?? []) {
        if (!matchedExistingIds.has(dev.id)) candidateMap.set(dev.id, dev);
      }
    }
    const candidates = [...candidateMap.values()];
    if (candidates.length === 1 && candidates[0]) {
      recordMatch(candidates[0], disc, i);
    } else if (candidates.length > 1) {
      matchedDiscIndexes.add(i);
      for (const c of candidates) {
        matchedExistingIds.add(c.id);
        matchedDevices.push({ existing: c, discovered: { ...disc, ambiguous: true } });
      }
    }
  }

  // Pass 3: entity id fallback match among remaining unmatched rows only (each row matched at most once).
  for (let i = 0; i < discovery.devices.length; i += 1) {
    if (matchedDiscIndexes.has(i)) continue;
    const disc = discovery.devices[i];
    if (!disc) continue;
    const candidateMap = new Map<string, ExistingDeviceRow>();
    const entityIds = new Set<string>();
    if (disc.entityId) entityIds.add(disc.entityId);
    for (const cap of disc.capabilities) {
      if (cap.entityId) entityIds.add(cap.entityId);
    }
    for (const eid of entityIds) {
      for (const dev of byEntityId.get(eid) ?? []) {
        if (!matchedExistingIds.has(dev.id)) candidateMap.set(dev.id, dev);
      }
    }
    const candidates = [...candidateMap.values()];
    if (candidates.length === 1 && candidates[0]) {
      recordMatch(candidates[0], disc, i);
    } else if (candidates.length > 1) {
      matchedDiscIndexes.add(i);
      for (const c of candidates) {
        matchedExistingIds.add(c.id);
        matchedDevices.push({ existing: c, discovered: { ...disc, ambiguous: true } });
      }
    } else {
      newDevices.push(disc);
    }
  }

  const missingUpdates: DeviceLifecycleChange[] = [];
  for (const existing of existingDevices) {
    if (matchedExistingIds.has(existing.id)) continue;
    const missingSince = existing.missingSince ?? now;
    const elapsed = now.getTime() - missingSince.getTime();
    const goneAt = elapsed >= HOUSE_GONE_AFTER_MS ? (existing.goneAt ?? now) : null;
    if (
      existing.missingSince?.getTime() !== missingSince.getTime() ||
      existing.goneAt?.getTime() !== goneAt?.getTime()
    ) {
      missingUpdates.push({ id: existing.id, missingSince, goneAt, ambiguous: existing.ambiguous });
    }
  }

  const newAreas = discovery.rooms.filter((r) => !knownAreaIds.has(r.externalAreaId));

  const changed =
    newDevices.length > 0 ||
    missingUpdates.length > 0 ||
    reappearedIds.length > 0 ||
    matchedDevices.some(
      ({ existing, discovered }) =>
        existing.externalId !== discovered.externalId ||
        existing.deviceExternalId !== discovered.deviceExternalId ||
        existing.ambiguous !== discovered.ambiguous ||
        existing.unregistered !== discovered.unregistered ||
        existing.entityId !== discovered.entityId,
    );

  return { changed, newDevices, matchedDevices, missingUpdates, reappearedIds, newAreas };
}
