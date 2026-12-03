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
  type HouseRgb,
  inferDeviceClass,
  isReadingThatMatters,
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
}

export interface RawHaEntity {
  id?: unknown;
  entity_id?: unknown;
  device_id?: unknown;
  area_id?: unknown;
  name?: unknown;
  original_name?: unknown;
  device_class?: unknown;
  original_device_class?: unknown;
  unit_of_measurement?: unknown;
  entity_category?: unknown;
  hidden_by?: unknown;
  disabled_by?: unknown;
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
  'event',
  'tag',
  'device_tracker',
  'group',
  'weather',
]);

const ENERGY_CLASSES = new Set(['power', 'energy', 'apparent_power', 'reactive_power']);

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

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
  state?: RawHaState | null;
}): HouseCapabilityMeta {
  const a = input.state?.a ?? {};
  const dc = input.deviceClass ?? str(a.device_class);
  const unit = input.unit ?? str(a.unit_of_measurement);
  const features = num(a.supported_features) ?? 0;
  const colorModes = Array.isArray(a.supported_color_modes)
    ? a.supported_color_modes.filter((x): x is string => typeof x === 'string')
    : [];

  const meta: HouseCapabilityMeta = {
    deviceClass: dc,
    unit,
    min: num(a.min_temp) ?? num(a.min) ?? null,
    max: num(a.max_temp) ?? num(a.max) ?? null,
    step: num(a.target_temp_step) ?? num(a.step) ?? null,
    haDomain: input.domain,
    matter: isReadingThatMatters({
      kind: input.kind,
      entityCategory: input.entityCategory,
      hiddenBy: input.hiddenBy,
      disabledBy: input.disabledBy,
      deviceClass: dc,
    }),
  };

  if (input.kind === 'light') {
    const supportsBrightness =
      colorModes.some((m) => m !== 'onoff' && m !== 'unknown') || num(a.brightness) !== null;
    const supportsColorTemp = colorModes.includes('color_temp') || num(a.color_temp_kelvin) !== null;
    const supportsColor = colorModes.some((m) => ['rgb', 'rgbw', 'rgbww', 'hs', 'xy'].includes(m));
    meta.supportsBrightness = supportsBrightness;
    meta.supportsColorTemp = supportsColorTemp;
    meta.supportsColor = supportsColor;
    const minK =
      num(a.min_color_temp_kelvin) ??
      (num(a.max_mireds) ? Math.round(1_000_000 / (num(a.max_mireds) as number)) : null);
    const maxK =
      num(a.max_color_temp_kelvin) ??
      (num(a.min_mireds) ? Math.round(1_000_000 / (num(a.min_mireds) as number)) : null);
    if (minK) meta.minColorTempK = minK;
    if (maxK) meta.maxColorTempK = maxK;
  }

  if (input.kind === 'cover') {
    meta.supportsPosition = Boolean(features & 4) || num(a.current_position) !== null;
    meta.supportsTilt = Boolean(features & 128) || num(a.current_tilt_position) !== null;
    meta.supportsStop = features === 0 ? true : Boolean(features & 8);
  }

  if (input.kind === 'climate') {
    if (Array.isArray(a.hvac_modes)) {
      meta.hvacModes = a.hvac_modes.filter((m): m is string => typeof m === 'string');
    }
  }

  if (input.kind === 'lock' || input.kind === 'alarm') {
    meta.needsCode = Boolean(str(a.code_format));
  }

  if ((input.domain === 'select' || input.domain === 'input_select') && Array.isArray(a.options)) {
    meta.options = a.options.filter((o): o is string => typeof o === 'string').slice(0, 64);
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
 * Maps Home Assistant's 4 registries (plus optional live states for unregistered entities, people, and
 * state attributes) into an `EngineDiscovery`. Pure.
 */
export function mapHaRegistries(input: {
  floors: readonly RawHaFloor[];
  areas: readonly RawHaArea[];
  devices: readonly RawHaDevice[];
  entities: readonly RawHaEntity[];
  states?: Readonly<Record<string, RawHaState>>;
  temperatureUnit?: string | null;
}): EngineDiscovery {
  const states = input.states ?? {};
  const tempUnit: 'C' | 'F' = input.temperatureUnit === '°F' || input.temperatureUnit === 'F' ? 'F' : 'C';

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
    { id: string; name: string; areaId: string | null; disabled: boolean }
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
    capabilities: DiscoveredCapability[];
  }
  const buckets = new Map<string, Bucket>();

  for (const raw of input.entities) {
    const entityId = str(raw.entity_id);
    if (!entityId) continue;
    registeredEntityIds.add(entityId);
    if (raw.disabled_by !== null && raw.disabled_by !== undefined) continue;

    const domain = haDomainOf(entityId);
    if (!domain || IGNORED_DOMAINS.has(domain)) continue;

    const liveState = states[entityId] ?? null;
    const deviceClass =
      str(raw.device_class) ?? str(raw.original_device_class) ?? str(liveState?.a.device_class);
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
      unit: str(raw.unit_of_measurement),
      entityCategory: str(raw.entity_category),
      hiddenBy: str(raw.hidden_by),
      disabledBy: str(raw.disabled_by),
      state: liveState,
    });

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
      readOnly: isReading || Boolean(meta.needsCode),
      meta,
      position: bucket.capabilities.length,
    });
  }

  // Entities present in live states without any entity registry entry: keyed by entity_id and marked unregistered.
  for (const [entityId, liveState] of Object.entries(states)) {
    if (registeredEntityIds.has(entityId)) continue;
    const domain = haDomainOf(entityId);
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
      capabilities: [
        {
          externalId: entityId,
          deviceExternalId: null,
          entityId,
          unregistered: true,
          ambiguous: false,
          kind,
          name: capName,
          readOnly: isReading || Boolean(meta.needsCode),
          meta,
          position: 0,
        },
      ],
    });
  }

  const devices: DiscoveredDevice[] = [];
  for (const b of buckets.values()) {
    if (b.capabilities.length === 0) continue;
    // Order controls before readings so primary capabilities come first.
    b.capabilities.sort((x, y) => {
      const rx = x.kind === 'sensor' || x.kind === 'binary' || x.kind === 'energy' ? 1 : 0;
      const ry = y.kind === 'sensor' || y.kind === 'binary' || y.kind === 'energy' ? 1 : 0;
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
      haDomain: cap.meta.haDomain,
      name: cap.name,
      entityId: cap.entityId,
      roomName,
      readOnly: cap.readOnly,
      needsCode: cap.meta.needsCode,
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
    if (br !== null) state.brightness = Math.round((br / 255) * 100);
    const k =
      num(a.color_temp_kelvin) ??
      (num(a.color_temp) ? Math.round(1_000_000 / (num(a.color_temp) as number)) : null);
    if (k !== null && k > 0) state.colorTempK = Math.round(k);
    if (Array.isArray(a.rgb_color) && a.rgb_color.length === 3) {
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
  } else if (kind === 'button') {
    if (available && s !== 'unknown') {
      const numeric = Number(s);
      state.value = s !== '' && Number.isFinite(numeric) ? numeric : s.slice(0, 200);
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
  placement: HouseDevicePlacement;
  roomId: string | null;
  deviceClass: HouseDeviceClass;
  ownerSetClass: boolean;
  ambiguous: boolean;
  unregistered: boolean;
  missingSince: Date | null;
  goneAt: Date | null;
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
 * When `discovery.complete` is false, nothing is marked missing or gone ("a source that doesn't answer proves nothing").
 */
export function diffSourceDiscovery(input: {
  existingDevices: readonly ExistingDeviceRow[];
  knownAreaIds: ReadonlySet<string>;
  discovery: EngineDiscovery;
  now: Date;
}): DiffResult {
  const { existingDevices, knownAreaIds, discovery, now } = input;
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

  const byExternalId = new Map(existingDevices.map((d) => [d.externalId, d]));
  const byEntityId = new Map<string, ExistingDeviceRow[]>();
  for (const d of existingDevices) {
    if (d.entityId) {
      const list = byEntityId.get(d.entityId) ?? [];
      list.push(d);
      byEntityId.set(d.entityId, list);
    }
  }

  const matchedExistingIds = new Set<string>();
  const matchedDevices: { existing: ExistingDeviceRow; discovered: DiscoveredDevice }[] = [];
  const newDevices: DiscoveredDevice[] = [];
  const reappearedIds: string[] = [];

  for (const disc of discovery.devices) {
    let existing = byExternalId.get(disc.externalId);
    if (!existing && disc.entityId) {
      const candidates = byEntityId.get(disc.entityId) ?? [];
      const firstCandidate = candidates[0];
      if (candidates.length === 1 && firstCandidate && !matchedExistingIds.has(firstCandidate.id)) {
        existing = firstCandidate;
      } else if (candidates.length > 1) {
        // Ambiguous match across multiple stored devices.
        for (const c of candidates) {
          matchedExistingIds.add(c.id);
          matchedDevices.push({ existing: c, discovered: { ...disc, ambiguous: true } });
        }
        continue;
      }
    }
    if (existing) {
      matchedExistingIds.add(existing.id);
      if (existing.missingSince !== null || existing.goneAt !== null) reappearedIds.push(existing.id);
      matchedDevices.push({ existing, discovered: disc });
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
    newAreas.length > 0 ||
    matchedDevices.some(
      ({ existing, discovered }) =>
        existing.ambiguous !== discovered.ambiguous ||
        existing.unregistered !== discovered.unregistered ||
        existing.entityId !== discovered.entityId,
    );

  return { changed, newDevices, matchedDevices, missingUpdates, reappearedIds, newAreas };
}
