/**
 * Pure Home Assistant inventory mapper: transforms recorded or live Home Assistant API replies
 * (config entries, manifests, device/entity/area registries, states, services, automation/script/scene
 * configs, and HomeKit Bridge filters) into a deterministic `HouseInventoryStoredSnapshot`.
 *
 * No I/O, no Node-only APIs: unit-tested directly against recorded replies.
 */
import type {
  HouseHaKnxUiEntityConfig,
  HouseInventoryAppleHomeBridge,
  HouseInventoryAppleHomeFilter,
  HouseInventoryAutomation,
  HouseInventoryDevice,
  HouseInventoryDeviceRef,
  HouseInventoryHelper,
  HouseInventoryHelperKind,
  HouseInventoryIntegration,
  HouseInventoryMissingPart,
  HouseInventoryNotification,
  HouseInventoryScene,
  HouseInventoryScript,
  HouseInventoryServerKind,
  HouseInventoryStoredSnapshot,
  HouseInventoryTakeover,
} from '../domain/house-inventory.js';
import type { HouseIntegrationId } from '../domain/house-native.js';

// ---------------------------------------------------------------------------------------------------------------
// Domain classification tables
// ---------------------------------------------------------------------------------------------------------------

/** Home Assistant domains covered by Whombat's own native integrations (`HOUSE_INTEGRATIONS`). */
export const HA_DOMAIN_TO_NATIVE: Readonly<Record<string, HouseIntegrationId>> = Object.freeze({
  hue: 'hue',
  shelly: 'shelly',
  homewizard: 'homewizard',
  esphome: 'esphome',
  knx: 'knx',
  nibe_heatpump: 'nibe',
  sonos: 'sonos',
  motion_blinds: 'motionblinds',
  doorbird: 'doorbird',
  matter: 'matter',
  zha: 'zigbee',
  deconz: 'zigbee',
  zwave_js: 'zwave',
});

/** Home Assistant domains covered by the server's own kinds (Victron, UniFi Protect). */
export const HA_DOMAIN_TO_SERVER: Readonly<Record<string, HouseInventoryServerKind>> = Object.freeze({
  victron: 'victron',
  victron_gx: 'victron',
  victron_vrm: 'victron',
  victron_ble: 'victron',
  victron_remote_monitoring: 'victron',
  unifiprotect: 'unifi_protect',
});

/** Home Assistant domains that represent helpers rather than device integrations. */
export const HA_HELPER_DOMAINS: ReadonlySet<string> = new Set<HouseInventoryHelperKind>([
  'input_boolean',
  'input_number',
  'input_select',
  'input_text',
  'input_datetime',
  'input_button',
  'timer',
  'counter',
  'schedule',
  'template',
  'group',
]);

/**
 * Built-in Home Assistant plumbing / system / non-device domains that should not be classified as
 * cloud smart-home makers even when their manifest declares `cloud_polling` or `cloud_push`.
 */
const HA_INTERNAL_META_DOMAINS: ReadonlySet<string> = new Set([
  'analytics',
  'assist_pipeline',
  'backup',
  'bluetooth',
  'cloud',
  'conversation',
  'default_config',
  'dhcp',
  'frontend',
  'hassio',
  'history',
  'homeassistant',
  'homekit',
  'logbook',
  'met',
  'mobile_app',
  'network',
  'person',
  'radio_browser',
  'recorder',
  'repairs',
  'shopping_list',
  'ssdp',
  'stt',
  'sun',
  'supervisor',
  'system_health',
  'tag',
  'tts',
  'usb',
  'version',
  'wake_word',
  'zeroconf',
  'zone',
]);

/**
 * Fallback set of well-known cloud smart-home makers for non-admin reads when `manifest/list`
 * cannot be queried. With an admin token, `manifest.iot_class` (`cloud_push` / `cloud_polling`)
 * classifies built-in cloud makers automatically.
 */
const HA_CLOUD_FALLBACK_DOMAINS: ReadonlySet<string> = new Set([
  'arlo',
  'audi_connect',
  'august',
  'blink',
  'bmw_connected_drive',
  'ecobee',
  'eufy',
  'frank_energie',
  'gardena_smart_system',
  'govee',
  'growatt_server',
  'home_connect',
  'husqvarna_automower',
  'irobot',
  'lg_thinq',
  'melcloud',
  'meross',
  'miele',
  'myq',
  'nest',
  'netatmo',
  'nordpool',
  'nuki',
  'orbit',
  'overkiz',
  'rachio',
  'rainbird',
  'renault',
  'ring',
  'roborock',
  'sensibo',
  'smartthings',
  'solaredge',
  'somfy',
  'switchbot_cloud',
  'tado',
  'teslemetry',
  'tesla',
  'tibber',
  'tuya',
  'volkswagen',
  'volvo_on_call',
  'wallbox',
  'withings',
  'yale',
  'zaptec',
]);

export interface HaIntegrationClassificationInput {
  domain: string;
  custom: boolean;
  iotClass?: string | null;
  zigbee2mqtt?: boolean;
  /** True when an active Whombat device description on the server covers this integration. */
  matchesDeviceDescription?: boolean;
}

export interface HaIntegrationClassification {
  takeover: HouseInventoryTakeover;
  nativeIntegration: HouseIntegrationId | null;
  serverKind: HouseInventoryServerKind | null;
  custom: boolean;
}

/**
 * Classifies one Home Assistant integration into how Whombat can take it over:
 * - Victron domains (`victron`, `victron_gx`, etc.) map to `server` (`victron`) even when installed
 *   as a HACS custom integration (preserving `custom: true`), since Home Assistant's usual Victron
 *   setups are custom integrations covered by Whombat's built-in Victron connector;
 * - all other custom integrations (`is_built_in: false` or missing manifest when manifests were read)
 *   are `none` with `custom: true`;
 * - native integrations (`HOUSE_INTEGRATIONS`, including `deconz` and MQTT Zigbee2MQTT -> `zigbee`) are `native`;
 * - remaining server kinds (UniFi Protect, matched device descriptions) are `server`;
 * - built-in cloud makers (`cloud_push`/`cloud_polling` or known cloud makers) are `cloud`;
 * - everything else is `none`.
 */
export function classifyHaIntegration(input: HaIntegrationClassificationInput): HaIntegrationClassification {
  const domain = input.domain.trim().toLowerCase();
  const serverKind = HA_DOMAIN_TO_SERVER[domain];
  if (serverKind === 'victron') {
    return { takeover: 'server', nativeIntegration: null, serverKind: 'victron', custom: input.custom };
  }
  if (input.custom) {
    return { takeover: 'none', nativeIntegration: null, serverKind: null, custom: true };
  }
  if (domain === 'mqtt' && input.zigbee2mqtt) {
    return { takeover: 'native', nativeIntegration: 'zigbee', serverKind: null, custom: false };
  }
  const native = HA_DOMAIN_TO_NATIVE[domain];
  if (native) {
    return { takeover: 'native', nativeIntegration: native, serverKind: null, custom: false };
  }
  if (serverKind) {
    return { takeover: 'server', nativeIntegration: null, serverKind, custom: false };
  }
  if (input.matchesDeviceDescription) {
    return { takeover: 'server', nativeIntegration: null, serverKind: 'device', custom: false };
  }
  const iot = input.iotClass?.trim().toLowerCase() ?? null;
  const isCloudByManifest = iot === 'cloud_push' || iot === 'cloud_polling';
  if (!HA_INTERNAL_META_DOMAINS.has(domain) && (isCloudByManifest || HA_CLOUD_FALLBACK_DOMAINS.has(domain))) {
    return { takeover: 'cloud', nativeIntegration: null, serverKind: null, custom: false };
  }
  return { takeover: 'none', nativeIntegration: null, serverKind: null, custom: false };
}

// ---------------------------------------------------------------------------------------------------------------
// Raw Home Assistant API reply types
// ---------------------------------------------------------------------------------------------------------------

export interface RawHaConfigEntry {
  entry_id: string;
  domain: string;
  title?: string;
  source?: string;
  state?: string;
  disabled_by?: string | null;
  options?: Record<string, unknown>;
  data?: Record<string, unknown>;
}

export interface RawHaManifest {
  domain: string;
  name?: string;
  is_built_in?: boolean;
  iot_class?: string | null;
  integration_type?: string | null;
}

export interface RawHaInventoryArea {
  area_id: string;
  name?: string;
  floor_id?: string | null;
  labels?: string[];
}

export interface RawHaInventoryDevice {
  id: string;
  name?: string | null;
  name_by_user?: string | null;
  manufacturer?: string | null;
  model?: string | null;
  sw_version?: string | null;
  area_id?: string | null;
  labels?: string[];
  primary_config_entry?: string | null;
  config_entries?: string[];
  identifiers?: unknown[];
  connections?: unknown[];
  serial_number?: string | null;
  via_device_id?: string | null;
  disabled_by?: string | null;
  entry_type?: string | null;
}

export interface RawHaInventoryEntity {
  id?: string;
  entity_id: string;
  name?: string | null;
  original_name?: string | null;
  device_id?: string | null;
  area_id?: string | null;
  labels?: string[];
  config_entry_id?: string | null;
  platform?: string | null;
  unique_id?: string | null;
  disabled_by?: string | null;
  hidden_by?: string | null;
  entity_category?: string | null;
}

export interface RawHaInventoryState {
  entity_id: string;
  state: string;
  attributes?: Record<string, unknown>;
}

export interface RawHaHomeKitDiagnostic {
  mode?: string | null;
  filter?: Record<string, unknown> | null;
  exposedEntityIds?: string[];
}

export interface RawHaInventoryInput {
  haVersion: string | null;
  readWithAdminToken: boolean;
  missingParts: HouseInventoryMissingPart[];
  configEntries: RawHaConfigEntry[] | null;
  manifests: RawHaManifest[] | null;
  areas: RawHaInventoryArea[];
  devices: RawHaInventoryDevice[];
  entities: RawHaInventoryEntity[];
  states: RawHaInventoryState[];
  services: Record<string, Record<string, Record<string, unknown>>> | null;
  /** Map from `automation.<id>` entity_id to its raw config object (`automation/config` result.config). */
  automationConfigs: Record<string, Record<string, unknown> | null>;
  /** Map from `script.<id>` entity_id to its raw config object (`script/config` result.config). */
  scriptConfigs: Record<string, Record<string, unknown> | null>;
  /** Optional map from `scene.<id>` entity_id to its raw config object (`/api/config/scene/config/{id}`). */
  sceneConfigs?: Record<string, Record<string, unknown> | null>;
  /** Optional map from `homekit` config `entry_id` to extracted diagnostic options/filter. */
  homekitDiagnostics?: Record<string, RawHaHomeKitDiagnostic>;
  /** Optional names/hosts of active Whombat device descriptions to match server-covered integrations. */
  deviceDescriptionNames?: readonly string[];
  /** Optional map of UI-created KNX entity configs (`knx/get_entity_config`), keyed by `entity_id`. */
  knxUiEntities?: Record<string, HouseHaKnxUiEntityConfig>;
}

// ---------------------------------------------------------------------------------------------------------------
// Helpers for Zigbee2MQTT, HomeKit filters, and automation/script config extraction
// ---------------------------------------------------------------------------------------------------------------

const MAX_ENTITY_IDS_PER_DEVICE = 80;
const MAX_REFS_PER_AUTOMATION = 60;
const MAX_SAMPLE_ENTITIES_HOMEKIT = 25;
const ENTITY_ID_RE = /^[a-z0-9_]+\.[a-z0-9_]+$/;
const DEVICE_ID_RE = /^[A-Za-z0-9_-]{8,128}$/;

function str(v: unknown, max = 160): string | null {
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed.slice(0, max) : null;
}

function strList(v: unknown, maxItems = 500, maxLen = 256): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of v) {
    const s = str(item, maxLen);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

function pairList(v: unknown, maxItems = 32, maxFirst = 120, maxSecond = 200): [string, string][] {
  if (!Array.isArray(v)) return [];
  const out: [string, string][] = [];
  const seen = new Set<string>();
  for (const item of v) {
    if (!Array.isArray(item) || item.length < 2) continue;
    const a = str(item[0], maxFirst);
    const b = str(item[1], maxSecond);
    if (!a || !b) continue;
    const key = `${a}\u0000${b}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push([a, b]);
    if (out.length >= maxItems) break;
  }
  return out;
}

function domainOf(entityId: string): string {
  const dot = entityId.indexOf('.');
  return dot > 0 ? entityId.slice(0, dot).toLowerCase() : '';
}

function humanizeDomain(domain: string): string {
  return domain
    .split('_')
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function deviceHasZigbee2MqttIdentifier(dev: RawHaInventoryDevice): boolean {
  if (Array.isArray(dev.identifiers)) {
    for (const pair of dev.identifiers) {
      if (Array.isArray(pair)) {
        for (const item of pair) {
          if (typeof item === 'string' && item.toLowerCase().startsWith('zigbee2mqtt')) return true;
        }
      } else if (typeof pair === 'string' && pair.toLowerCase().startsWith('zigbee2mqtt')) {
        return true;
      }
    }
  }
  const mfr = dev.manufacturer?.toLowerCase() ?? '';
  const model = dev.model?.toLowerCase() ?? '';
  if (mfr.includes('zigbee2mqtt') || model.includes('zigbee2mqtt')) return true;
  return false;
}

/** Identifies Zigbee2MQTT devices on an MQTT broker (direct identifier or via_device bridge linkage). */
export function findZigbee2MqttDeviceIds(devices: readonly RawHaInventoryDevice[]): Set<string> {
  const z2m = new Set<string>();
  for (const d of devices) {
    if (deviceHasZigbee2MqttIdentifier(d)) z2m.add(d.id);
  }
  // Propagate through `via_device_id` (devices linked to the Zigbee2MQTT bridge device).
  let grew = true;
  while (grew) {
    grew = false;
    for (const d of devices) {
      if (!z2m.has(d.id) && d.via_device_id && z2m.has(d.via_device_id)) {
        z2m.add(d.id);
        grew = true;
      }
    }
  }
  return z2m;
}

/** Compiles a simple `*`/`?` entity glob safely without nested quantifier backtracking. */
function matchesGlob(value: string, pattern: string): boolean {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  try {
    return new RegExp(`^${escaped}$`, 'i').test(value);
  } catch {
    return false;
  }
}

/**
 * Evaluates Home Assistant's HomeKit Bridge entity filter (`entityfilter.py` precedence) for one entity.
 * Returns true when the entity is exposed by the filter.
 */
export function matchHomeKitFilter(entityId: string, filter: HouseInventoryAppleHomeFilter): boolean {
  const domain = domainOf(entityId);
  const incE = filter.includeEntities;
  const excE = filter.excludeEntities;
  const incD = filter.includeDomains;
  const excD = filter.excludeDomains;
  const incG = filter.includeEntityGlobs;
  const excG = filter.excludeEntityGlobs;

  const hasIncludes = incE.length > 0 || incD.length > 0 || incG.length > 0;
  const hasExcludes = excE.length > 0 || excD.length > 0 || excG.length > 0;

  const inIncE = incE.includes(entityId);
  const inExcE = excE.includes(entityId);
  const inIncD = incD.includes(domain);
  const inExcD = excD.includes(domain);
  const inIncG = incG.some((g) => matchesGlob(entityId, g));
  const inExcG = excG.some((g) => matchesGlob(entityId, g));

  // Case 1: empty filter -> expose all eligible entities.
  if (!hasIncludes && !hasExcludes) return true;
  // Case 2: only includes -> must match at least one include rule.
  if (hasIncludes && !hasExcludes) return inIncE || inIncD || inIncG;
  // Case 3: only excludes -> exposed unless matching an exclude rule.
  if (!hasIncludes && hasExcludes) return !(inExcE || inExcD || inExcG);
  // Case 4: both includes and excludes.
  if (inIncE) return true;
  if (inExcE) return false;
  const hasBroadIncludes = incD.length > 0 || incG.length > 0;
  if (hasBroadIncludes) {
    if (!(inIncD || inIncG)) return false;
    return !(inExcD || inExcG);
  }
  // Only `include_entities` was set alongside excludes: anything else is excluded.
  return false;
}

/** Parses HomeKit's `filter` object from config entry `options`/`data` or diagnostics. */
export function parseHomeKitFilter(raw: unknown): HouseInventoryAppleHomeFilter | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const hasAnyKey =
    'include_domains' in r ||
    'exclude_domains' in r ||
    'include_entities' in r ||
    'exclude_entities' in r ||
    'include_entity_globs' in r ||
    'exclude_entity_globs' in r;
  if (!hasAnyKey && Object.keys(r).length > 0) return null;
  return {
    includeDomains: strList(r.include_domains, 100, 64),
    excludeDomains: strList(r.exclude_domains, 100, 64),
    includeEntities: strList(r.include_entities, 1000, 256),
    excludeEntities: strList(r.exclude_entities, 1000, 256),
    includeEntityGlobs: strList(r.include_entity_globs, 200, 256),
    excludeEntityGlobs: strList(r.exclude_entity_globs, 200, 256),
  };
}

function asObjRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/**
 * Parses Home Assistant's real `/api/diagnostics/config_entry/{entry_id}` JSON for a HomeKit Bridge entry:
 * - `mode` and `filter` live under `data["config-entry"].options` (hyphenated key).
 * - Exposed entity ids live under `data.bridge[<aid>].entity_id` (bridge mode) or `data.accessory.entity_id`
 *   (accessory mode). `data.accessories` (pyhap's raw HAP structure) is ignored.
 */
export function parseHomeKitDiagnostics(json: unknown): RawHaHomeKitDiagnostic | null {
  const root = asObjRecord(json);
  if (!root) return null;
  const data = asObjRecord(root.data) ?? root;
  const ce = asObjRecord(data['config-entry']) ?? asObjRecord(data.config_entry) ?? asObjRecord(data.entry);
  const options = asObjRecord(ce?.options) ?? asObjRecord(data.options);
  const ceData = asObjRecord(ce?.data);
  const filter = asObjRecord(options?.filter) ?? asObjRecord(ceData?.filter) ?? asObjRecord(data.filter);
  const modeVal = options?.mode ?? ceData?.mode ?? data.mode;
  const mode = modeVal === 'bridge' || modeVal === 'accessory' ? modeVal : null;

  const exposed = new Set<string>();
  const bridge = asObjRecord(data.bridge);
  if (bridge) {
    for (const acc of Object.values(bridge)) {
      const rec = asObjRecord(acc);
      const eid = str(rec?.entity_id, 256)?.toLowerCase();
      if (eid && ENTITY_ID_RE.test(eid)) exposed.add(eid);
    }
  }
  const accessory = asObjRecord(data.accessory);
  if (accessory) {
    const eid = str(accessory.entity_id, 256)?.toLowerCase();
    if (eid && ENTITY_ID_RE.test(eid)) exposed.add(eid);
  }
  const exposedEntityIds = [...exposed].sort();

  if (!filter && exposedEntityIds.length === 0 && !mode) return null;
  return {
    mode,
    filter,
    ...(exposedEntityIds.length > 0 ? { exposedEntityIds } : {}),
  };
}

/**
 * Recursively extracts Home Assistant `entity_id`, `device_id`, `area_id`, `floor_id`, and `label_id`
 * references from an automation, script, or scene configuration object (covering modern `target:` and
 * legacy `data:` forms as well as nested `choose` / `if` / `then` / `repeat` / `parallel` blocks).
 */
export function extractRefsFromHaConfig(config: unknown): {
  entityIds: string[];
  deviceIds: string[];
  areaIds: string[];
  floorIds: string[];
  labelIds: string[];
} {
  const entityIds = new Set<string>();
  const deviceIds = new Set<string>();
  const areaIds = new Set<string>();
  const floorIds = new Set<string>();
  const labelIds = new Set<string>();

  const addEntity = (v: unknown) => {
    if (typeof v === 'string') {
      for (const part of v.split(',')) {
        const clean = part.trim().toLowerCase();
        if (ENTITY_ID_RE.test(clean)) entityIds.add(clean);
      }
    } else if (Array.isArray(v)) {
      for (const item of v) addEntity(item);
    }
  };

  const addDevice = (v: unknown) => {
    if (typeof v === 'string') {
      const clean = v.trim();
      if (DEVICE_ID_RE.test(clean)) deviceIds.add(clean);
    } else if (Array.isArray(v)) {
      for (const item of v) addDevice(item);
    }
  };

  const addTargetId = (v: unknown, out: Set<string>) => {
    if (typeof v === 'string') {
      for (const part of v.split(',')) {
        const clean = part.trim();
        if (clean.length > 0 && clean.length <= 160 && clean !== 'none' && clean !== 'all') {
          out.add(clean);
        }
      }
    } else if (Array.isArray(v)) {
      for (const item of v) addTargetId(item, out);
    }
  };

  const walk = (node: unknown, depth: number) => {
    if (depth > 24 || node === null || node === undefined) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth + 1);
      return;
    }
    if (typeof node !== 'object') return;
    const rec = node as Record<string, unknown>;
    if ('entity_id' in rec) addEntity(rec.entity_id);
    if ('device_id' in rec) addDevice(rec.device_id);
    if ('area_id' in rec) addTargetId(rec.area_id, areaIds);
    if ('floor_id' in rec) addTargetId(rec.floor_id, floorIds);
    if ('label_id' in rec) addTargetId(rec.label_id, labelIds);
    // Scene configs carry `entities: { "light.kitchen": { state: "on" }, ... }`.
    if (rec.entities && typeof rec.entities === 'object' && !Array.isArray(rec.entities)) {
      for (const k of Object.keys(rec.entities as Record<string, unknown>)) addEntity(k);
    }
    for (const [k, v] of Object.entries(rec)) {
      if (k === 'entity_id' || k === 'device_id' || k === 'area_id' || k === 'floor_id' || k === 'label_id') {
        continue;
      }
      if (typeof v === 'object' && v !== null) walk(v, depth + 1);
    }
  };

  walk(config, 0);
  return {
    entityIds: [...entityIds].sort().slice(0, MAX_REFS_PER_AUTOMATION),
    deviceIds: [...deviceIds].sort().slice(0, MAX_REFS_PER_AUTOMATION),
    areaIds: [...areaIds].sort().slice(0, MAX_REFS_PER_AUTOMATION),
    floorIds: [...floorIds].sort().slice(0, MAX_REFS_PER_AUTOMATION),
    labelIds: [...labelIds].sort().slice(0, MAX_REFS_PER_AUTOMATION),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Main mapper
// ---------------------------------------------------------------------------------------------------------------

function takeoverSortRank(t: HouseInventoryTakeover, custom: boolean): number {
  if (t === 'native') return 0;
  if (t === 'server') return 1;
  if (t === 'cloud') return 2;
  return custom ? 4 : 3;
}

function buildDeviceRefs(
  entityIds: readonly string[],
  deviceIds: readonly string[],
  entityToDeviceId: ReadonlyMap<string, string>,
  deviceNameById: ReadonlyMap<string, string>,
  entityNameById: ReadonlyMap<string, string>,
): HouseInventoryDeviceRef[] {
  const seen = new Set<string>();
  const out: HouseInventoryDeviceRef[] = [];

  for (const did of deviceIds) {
    if (seen.has(did)) continue;
    seen.add(did);
    out.push({
      haDeviceId: did,
      name: (deviceNameById.get(did) ?? did).slice(0, 160),
    });
  }
  for (const eid of entityIds) {
    const did = entityToDeviceId.get(eid);
    if (did) {
      if (seen.has(did)) continue;
      seen.add(did);
      out.push({
        haDeviceId: did,
        name: (deviceNameById.get(did) ?? did).slice(0, 160),
      });
    } else {
      const refId = `ent:${eid}`;
      if (seen.has(refId)) continue;
      seen.add(refId);
      out.push({
        haDeviceId: refId,
        name: (entityNameById.get(eid) ?? eid).slice(0, 160),
      });
    }
  }
  return out
    .sort((a, b) => a.name.localeCompare(b.name) || a.haDeviceId.localeCompare(b.haDeviceId))
    .slice(0, MAX_REFS_PER_AUTOMATION);
}

/**
 * Maps raw Home Assistant WebSocket and config replies into a normalized `HouseInventoryStoredSnapshot`.
 */
export function mapHaInventoryReplies(input: RawHaInventoryInput): HouseInventoryStoredSnapshot {
  const areaNames: Record<string, string> = {};
  const areaFloorIds: Record<string, string> = {};
  const areaLabels: Record<string, string[]> = {};
  for (const area of input.areas) {
    const id = str(area.area_id, 256);
    if (!id) continue;
    const name = str(area.name, 120);
    if (name) areaNames[id] = name;
    const floorId = str(area.floor_id, 160);
    if (floorId) areaFloorIds[id] = floorId;
    const labels = strList(area.labels, 50, 160);
    if (labels.length > 0) areaLabels[id] = labels;
  }

  const stateByEntity = new Map<string, RawHaInventoryState>();
  const entityNames: Record<string, string> = {};
  for (const st of input.states) {
    const eid = str(st.entity_id, 256);
    if (!eid) continue;
    stateByEntity.set(eid, st);
    const friendly = str(st.attributes?.friendly_name, 160);
    if (friendly) entityNames[eid] = friendly;
  }

  const entityRegById = new Map<string, RawHaInventoryEntity>();
  const entityToDeviceId = new Map<string, string>();
  const entitiesByDeviceId = new Map<string, RawHaInventoryEntity[]>();
  const standaloneEntitiesByEntryId = new Map<string, RawHaInventoryEntity[]>();
  const standaloneEntitiesByPlatform = new Map<string, RawHaInventoryEntity[]>();
  const entityAreaIds: Record<string, string> = {};
  const entityLabels: Record<string, string[]> = {};

  for (const ent of input.entities) {
    const eid = str(ent.entity_id, 256);
    if (!eid) continue;
    entityRegById.set(eid, ent);
    if (!entityNames[eid]) {
      const n = str(ent.name, 160) ?? str(ent.original_name, 160);
      if (n) entityNames[eid] = n;
    }
    const entAreaId = str(ent.area_id, 160);
    if (entAreaId) entityAreaIds[eid] = entAreaId;
    const entLabels = strList(ent.labels, 50, 160);
    if (entLabels.length > 0) entityLabels[eid] = entLabels;
    if (ent.device_id) {
      entityToDeviceId.set(eid, ent.device_id);
      let list = entitiesByDeviceId.get(ent.device_id);
      if (!list) {
        list = [];
        entitiesByDeviceId.set(ent.device_id, list);
      }
      list.push(ent);
    } else if (ent.config_entry_id) {
      let list = standaloneEntitiesByEntryId.get(ent.config_entry_id);
      if (!list) {
        list = [];
        standaloneEntitiesByEntryId.set(ent.config_entry_id, list);
      }
      list.push(ent);
    } else if (ent.platform) {
      const plat = ent.platform.trim().toLowerCase();
      let list = standaloneEntitiesByPlatform.get(plat);
      if (!list) {
        list = [];
        standaloneEntitiesByPlatform.set(plat, list);
      }
      list.push(ent);
    }
  }

  const manifestByDomain = new Map<string, RawHaManifest>();
  for (const m of input.manifests ?? []) {
    const domain = str(m.domain, 120)?.toLowerCase();
    if (domain) manifestByDomain.set(domain, m);
  }

  const deviceNameById = new Map<string, string>();
  for (const dev of input.devices) {
    const name = str(dev.name_by_user, 160) ?? str(dev.name, 160) ?? str(dev.model, 160) ?? dev.id;
    deviceNameById.set(dev.id, name);
  }

  const z2mDeviceIds = findZigbee2MqttDeviceIds(input.devices);
  const descNamesLower = new Set(
    (input.deviceDescriptionNames ?? []).map((n) => n.trim().toLowerCase()).filter(Boolean),
  );

  const toInventoryDevice = (dev: RawHaInventoryDevice): HouseInventoryDevice => {
    const ents = entitiesByDeviceId.get(dev.id) ?? [];
    const eids = ents.map((e) => e.entity_id).sort();
    const areaId = str(dev.area_id, 160);
    return {
      key: `dev:${dev.id}`,
      haDeviceId: dev.id,
      primaryEntityId: eids[0] ?? null,
      name: (deviceNameById.get(dev.id) ?? dev.id).slice(0, 160),
      manufacturer: str(dev.manufacturer, 120),
      model: str(dev.model, 120),
      areaId,
      areaName: areaId ? (areaNames[areaId] ?? null) : null,
      labels: strList(dev.labels, 50, 160),
      entityIds: eids.slice(0, MAX_ENTITY_IDS_PER_DEVICE),
      entityCount: eids.length,
      disabled: dev.disabled_by !== null && dev.disabled_by !== undefined,
      identifiers: pairList(dev.identifiers, 32, 120, 200),
      connections: pairList(dev.connections, 32, 80, 200),
      serialNumber: str(dev.serial_number, 160),
    };
  };

  const toStandaloneDevice = (ent: RawHaInventoryEntity): HouseInventoryDevice => {
    const eid = ent.entity_id;
    const name = entityNames[eid] ?? str(ent.name, 160) ?? str(ent.original_name, 160) ?? eid;
    const areaId = str(ent.area_id, 160);
    return {
      key: `ent:${eid}`,
      haDeviceId: null,
      primaryEntityId: eid,
      name: name.slice(0, 160),
      manufacturer: null,
      model: null,
      areaId,
      areaName: areaId ? (areaNames[areaId] ?? null) : null,
      labels: strList(ent.labels, 50, 160),
      entityIds: [eid],
      entityCount: 1,
      disabled: ent.disabled_by !== null && ent.disabled_by !== undefined,
      identifiers: [],
      connections: [],
      serialNumber: null,
    };
  };

  // -------------------------------------------------------------------------------------------------------------
  // 1. Integrations & HomeKit Bridges & Helper config entries
  // -------------------------------------------------------------------------------------------------------------

  const integrations: HouseInventoryIntegration[] = [];
  const appleHomeBridges: HouseInventoryAppleHomeBridge[] = [];
  const helpers: HouseInventoryHelper[] = [];
  const seenHelperKeys = new Set<string>();

  const matchesDeviceDescription = (domain: string, title: string): boolean => {
    if (descNamesLower.size === 0) return false;
    return descNamesLower.has(domain.toLowerCase()) || descNamesLower.has(title.toLowerCase());
  };

  // Eligible entities for HomeKit Bridge filter evaluation (HA excludes hidden/disabled/config/diagnostic by default).
  const homekitCandidateEntities: { entityId: string; deviceId: string | null }[] = [];
  for (const st of input.states) {
    const eid = str(st.entity_id, 256);
    if (!eid) continue;
    const reg = entityRegById.get(eid);
    if (reg?.disabled_by || reg?.hidden_by) continue;
    if (reg?.entity_category === 'config' || reg?.entity_category === 'diagnostic') continue;
    homekitCandidateEntities.push({ entityId: eid, deviceId: reg?.device_id ?? null });
  }

  const missingPartsSet = new Set<HouseInventoryMissingPart>(input.missingParts);

  if (input.configEntries !== null) {
    // Count each device once by `primary_config_entry`, falling back to its first active integration entry.
    const integrationEntryIds = new Set<string>();
    for (const entry of input.configEntries) {
      if (entry.source === 'ignore') continue;
      const dom = entry.domain.trim().toLowerCase();
      if (dom === 'homekit' || HA_HELPER_DOMAINS.has(dom)) continue;
      integrationEntryIds.add(entry.entry_id);
    }

    const devicesByEntryId = new Map<string, RawHaInventoryDevice[]>();
    for (const dev of input.devices) {
      const primary =
        dev.primary_config_entry && integrationEntryIds.has(dev.primary_config_entry)
          ? dev.primary_config_entry
          : null;
      const ownerEntryId =
        primary ?? (dev.config_entries ?? []).find((ceId) => integrationEntryIds.has(ceId)) ?? null;
      if (!ownerEntryId) continue;
      let list = devicesByEntryId.get(ownerEntryId);
      if (!list) {
        list = [];
        devicesByEntryId.set(ownerEntryId, list);
      }
      list.push(dev);
    }

    for (const entry of input.configEntries) {
      if (entry.source === 'ignore') continue;
      const domain = entry.domain.trim().toLowerCase();
      const title = str(entry.title, 160) ?? manifestByDomain.get(domain)?.name ?? humanizeDomain(domain);
      const disabled = entry.disabled_by !== null && entry.disabled_by !== undefined;

      // Apple Home bridge (`homekit`) lives in `appleHomeBridges`, not `integrations`.
      if (domain === 'homekit') {
        const diag = input.homekitDiagnostics?.[entry.entry_id];
        const rawFilter =
          (entry.options && typeof entry.options === 'object'
            ? (entry.options as Record<string, unknown>).filter
            : null) ??
          (entry.data && typeof entry.data === 'object'
            ? (entry.data as Record<string, unknown>).filter
            : null) ??
          diag?.filter ??
          null;
        const filter = parseHomeKitFilter(rawFilter);
        const rawMode = str(entry.options?.mode, 32) ?? str(entry.data?.mode, 32) ?? str(diag?.mode, 32);
        const mode = rawMode === 'bridge' || rawMode === 'accessory' ? rawMode : null;

        let exposedEntityCount: number | null = null;
        let exposedDeviceCount: number | null = null;
        let sampleEntities: string[] = [];
        let filterReadable = filter !== null;

        if (diag?.exposedEntityIds && diag.exposedEntityIds.length > 0) {
          filterReadable = true;
          const unique = [...new Set(diag.exposedEntityIds)].sort();
          exposedEntityCount = unique.length;
          const matchedDevices = new Set<string>();
          for (const eid of unique) {
            const did = entityToDeviceId.get(eid);
            matchedDevices.add(did ? `dev:${did}` : `ent:${eid}`);
          }
          exposedDeviceCount = matchedDevices.size;
          sampleEntities = unique.slice(0, MAX_SAMPLE_ENTITIES_HOMEKIT);
        } else if (filter) {
          const matchedEntities = homekitCandidateEntities.filter((e) =>
            matchHomeKitFilter(e.entityId, filter),
          );
          exposedEntityCount = matchedEntities.length;
          const matchedDevices = new Set<string>();
          for (const m of matchedEntities) {
            matchedDevices.add(m.deviceId ? `dev:${m.deviceId}` : `ent:${m.entityId}`);
          }
          exposedDeviceCount = matchedDevices.size;
          sampleEntities = matchedEntities
            .map((m) => m.entityId)
            .sort()
            .slice(0, MAX_SAMPLE_ENTITIES_HOMEKIT);
        } else {
          missingPartsSet.add('homekit_filters');
        }

        appleHomeBridges.push({
          key: `homekit:${entry.entry_id}`,
          entryId: entry.entry_id,
          title,
          mode,
          state: str(entry.state, 64),
          disabled,
          filterReadable,
          filter,
          exposedEntityCount,
          exposedDeviceCount,
          sampleEntities,
        });
        continue;
      }

      // Helper config entries (`template`, `group`, `input_*`, `timer`, `counter`, `schedule`) live in `helpers`.
      if (HA_HELPER_DOMAINS.has(domain)) {
        const helperKey = `helper:entry:${entry.entry_id}`;
        if (!seenHelperKeys.has(helperKey)) {
          seenHelperKeys.add(helperKey);
          const linkedEnts = standaloneEntitiesByEntryId.get(entry.entry_id) ?? [];
          helpers.push({
            key: helperKey,
            entityId: linkedEnts[0]?.entity_id ?? null,
            entryId: entry.entry_id,
            kind: domain as HouseInventoryHelperKind,
            name: title,
          });
        }
        continue;
      }

      const manifestsRead = input.manifests !== null;
      const manifest = manifestByDomain.get(domain);
      const custom = manifest ? manifest.is_built_in === false : manifestsRead;
      const iotClass = str(manifest?.iot_class, 64);

      const rawDevs = devicesByEntryId.get(entry.entry_id) ?? [];
      const standalone = (standaloneEntitiesByEntryId.get(entry.entry_id) ?? []).filter(
        (e) => !HA_HELPER_DOMAINS.has(domainOf(e.entity_id)),
      );

      // Special handling for MQTT: split Zigbee2MQTT devices when mixed with non-Z2M MQTT devices.
      if (domain === 'mqtt') {
        const z2mDevs = rawDevs.filter((d) => z2mDeviceIds.has(d.id));
        const otherDevs = rawDevs.filter((d) => !z2mDeviceIds.has(d.id));
        const hasZ2m = z2mDevs.length > 0;
        const hasOther = otherDevs.length > 0 || standalone.length > 0;

        if (hasZ2m && hasOther) {
          const z2mMapped = z2mDevs
            .map(toInventoryDevice)
            .sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
          const z2mCls = classifyHaIntegration({ domain: 'mqtt', custom, iotClass, zigbee2mqtt: true });
          integrations.push({
            key: `entry:${entry.entry_id}:zigbee2mqtt`,
            entryId: entry.entry_id,
            domain: 'mqtt',
            title: `${title} · Zigbee2MQTT`.slice(0, 160),
            state: str(entry.state, 64),
            source: str(entry.source, 64),
            disabled,
            custom: z2mCls.custom,
            iotClass,
            takeover: z2mCls.takeover,
            nativeIntegration: z2mCls.nativeIntegration,
            serverKind: z2mCls.serverKind,
            zigbee2mqtt: true,
            entityCount: z2mMapped.reduce((sum, d) => sum + d.entityCount, 0),
            devices: z2mMapped,
          });

          const otherMapped = [
            ...otherDevs.map(toInventoryDevice),
            ...standalone.map(toStandaloneDevice),
          ].sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
          const otherCls = classifyHaIntegration({
            domain: 'mqtt',
            custom,
            iotClass,
            zigbee2mqtt: false,
            matchesDeviceDescription: matchesDeviceDescription(domain, title),
          });
          integrations.push({
            key: `entry:${entry.entry_id}`,
            entryId: entry.entry_id,
            domain: 'mqtt',
            title,
            state: str(entry.state, 64),
            source: str(entry.source, 64),
            disabled,
            custom: otherCls.custom,
            iotClass,
            takeover: otherCls.takeover,
            nativeIntegration: otherCls.nativeIntegration,
            serverKind: otherCls.serverKind,
            zigbee2mqtt: false,
            entityCount: otherMapped.reduce((sum, d) => sum + d.entityCount, 0),
            devices: otherMapped,
          });
          continue;
        }

        const mapped = [...rawDevs.map(toInventoryDevice), ...standalone.map(toStandaloneDevice)].sort(
          (a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key),
        );
        const cls = classifyHaIntegration({
          domain: 'mqtt',
          custom,
          iotClass,
          zigbee2mqtt: hasZ2m,
          matchesDeviceDescription: !hasZ2m && matchesDeviceDescription(domain, title),
        });
        integrations.push({
          key: `entry:${entry.entry_id}`,
          entryId: entry.entry_id,
          domain: 'mqtt',
          title,
          state: str(entry.state, 64),
          source: str(entry.source, 64),
          disabled,
          custom: cls.custom,
          iotClass,
          takeover: cls.takeover,
          nativeIntegration: cls.nativeIntegration,
          serverKind: cls.serverKind,
          zigbee2mqtt: hasZ2m,
          entityCount: mapped.reduce((sum, d) => sum + d.entityCount, 0),
          devices: mapped,
        });
        continue;
      }

      const mapped = [...rawDevs.map(toInventoryDevice), ...standalone.map(toStandaloneDevice)].sort(
        (a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key),
      );
      const cls = classifyHaIntegration({
        domain,
        custom,
        iotClass,
        matchesDeviceDescription: matchesDeviceDescription(domain, title),
      });
      integrations.push({
        key: `entry:${entry.entry_id}`,
        entryId: entry.entry_id,
        domain,
        title,
        state: str(entry.state, 64),
        source: str(entry.source, 64),
        disabled,
        custom: cls.custom,
        iotClass,
        takeover: cls.takeover,
        nativeIntegration: cls.nativeIntegration,
        serverKind: cls.serverKind,
        zigbee2mqtt: false,
        entityCount: mapped.reduce((sum, d) => sum + d.entityCount, 0),
        devices: mapped,
      });
    }
  } else {
    // Non-admin fallback: infer integrations from entity platforms & devices when `config_entries/get` was denied.
    const devicesByPlatform = new Map<string, RawHaInventoryDevice[]>();
    const seenDeviceInPlatform = new Set<string>();

    for (const dev of input.devices) {
      const ents = entitiesByDeviceId.get(dev.id) ?? [];
      const firstPlat =
        ents
          .find((e) => e.platform)
          ?.platform?.trim()
          .toLowerCase() ?? null;
      const identDomain =
        Array.isArray(dev.identifiers) &&
        Array.isArray(dev.identifiers[0]) &&
        typeof dev.identifiers[0][0] === 'string'
          ? dev.identifiers[0][0].trim().toLowerCase()
          : null;
      const plat = firstPlat ?? identDomain ?? 'unknown';
      if (HA_HELPER_DOMAINS.has(plat) || plat === 'homekit') continue;
      let list = devicesByPlatform.get(plat);
      if (!list) {
        list = [];
        devicesByPlatform.set(plat, list);
      }
      list.push(dev);
      seenDeviceInPlatform.add(dev.id);
    }

    // Entities with a config entry but no device (KNX's YAML entities, template entities made in the UI) belong to
    // that entry's integration, which their platform names here.
    const standaloneByPlatform = new Map<string, RawHaInventoryEntity[]>();
    const addStandalone = (plat: string, ent: RawHaInventoryEntity) => {
      let list = standaloneByPlatform.get(plat);
      if (!list) {
        list = [];
        standaloneByPlatform.set(plat, list);
      }
      list.push(ent);
    };
    for (const [plat, list] of standaloneEntitiesByPlatform) for (const ent of list) addStandalone(plat, ent);
    for (const list of standaloneEntitiesByEntryId.values()) {
      for (const ent of list) {
        const plat = ent.platform?.trim().toLowerCase();
        if (plat) addStandalone(plat, ent);
      }
    }

    // Zones and people are Home Assistant's own records, not integrations that bring devices.
    const notIntegrations = new Set(['homekit', 'automation', 'script', 'scene', 'zone', 'person']);
    const allPlatforms = new Set<string>([
      ...devicesByPlatform.keys(),
      ...[...standaloneByPlatform.keys()].filter((p) => !HA_HELPER_DOMAINS.has(p) && !notIntegrations.has(p)),
    ]);

    for (const plat of allPlatforms) {
      const rawDevs = devicesByPlatform.get(plat) ?? [];
      const standalone = (standaloneByPlatform.get(plat) ?? []).filter(
        (e) => !HA_HELPER_DOMAINS.has(domainOf(e.entity_id)) && !notIntegrations.has(domainOf(e.entity_id)),
      );
      if (rawDevs.length === 0 && standalone.length === 0) continue;

      const manifestsRead = input.manifests !== null;
      const manifest = manifestByDomain.get(plat);
      const custom = manifest ? manifest.is_built_in === false : manifestsRead;
      const iotClass = str(manifest?.iot_class, 64);
      const title = manifest?.name ?? humanizeDomain(plat);

      if (plat === 'mqtt') {
        const z2mDevs = rawDevs.filter((d) => z2mDeviceIds.has(d.id));
        const otherDevs = rawDevs.filter((d) => !z2mDeviceIds.has(d.id));
        if (z2mDevs.length > 0) {
          const z2mMapped = z2mDevs
            .map(toInventoryDevice)
            .sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
          const z2mCls = classifyHaIntegration({ domain: 'mqtt', custom, iotClass, zigbee2mqtt: true });
          integrations.push({
            key: 'platform:mqtt:zigbee2mqtt',
            entryId: null,
            domain: 'mqtt',
            title: 'Zigbee2MQTT',
            state: null,
            source: null,
            disabled: false,
            custom: z2mCls.custom,
            iotClass,
            takeover: z2mCls.takeover,
            nativeIntegration: z2mCls.nativeIntegration,
            serverKind: z2mCls.serverKind,
            zigbee2mqtt: true,
            entityCount: z2mMapped.reduce((sum, d) => sum + d.entityCount, 0),
            devices: z2mMapped,
          });
        }
        if (otherDevs.length > 0 || standalone.length > 0) {
          const otherMapped = [
            ...otherDevs.map(toInventoryDevice),
            ...standalone.map(toStandaloneDevice),
          ].sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
          const otherCls = classifyHaIntegration({
            domain: 'mqtt',
            custom,
            iotClass,
            zigbee2mqtt: false,
            matchesDeviceDescription: matchesDeviceDescription(plat, title),
          });
          integrations.push({
            key: 'platform:mqtt',
            entryId: null,
            domain: 'mqtt',
            title,
            state: null,
            source: null,
            disabled: false,
            custom: otherCls.custom,
            iotClass,
            takeover: otherCls.takeover,
            nativeIntegration: otherCls.nativeIntegration,
            serverKind: otherCls.serverKind,
            zigbee2mqtt: false,
            entityCount: otherMapped.reduce((sum, d) => sum + d.entityCount, 0),
            devices: otherMapped,
          });
        }
        continue;
      }

      const mapped = [...rawDevs.map(toInventoryDevice), ...standalone.map(toStandaloneDevice)].sort(
        (a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key),
      );
      const cls = classifyHaIntegration({
        domain: plat,
        custom,
        iotClass,
        matchesDeviceDescription: matchesDeviceDescription(plat, title),
      });
      integrations.push({
        key: `platform:${plat}`,
        entryId: null,
        domain: plat,
        title,
        state: null,
        source: null,
        disabled: false,
        custom: cls.custom,
        iotClass,
        takeover: cls.takeover,
        nativeIntegration: cls.nativeIntegration,
        serverKind: cls.serverKind,
        zigbee2mqtt: false,
        entityCount: mapped.reduce((sum, d) => sum + d.entityCount, 0),
        devices: mapped,
      });
    }
  }

  integrations.sort(
    (a, b) =>
      takeoverSortRank(a.takeover, a.custom) - takeoverSortRank(b.takeover, b.custom) ||
      a.title.localeCompare(b.title) ||
      a.key.localeCompare(b.key),
  );
  appleHomeBridges.sort((a, b) => a.title.localeCompare(b.title) || a.key.localeCompare(b.key));

  // -------------------------------------------------------------------------------------------------------------
  // 2. Automations, scripts, scenes
  // -------------------------------------------------------------------------------------------------------------

  const entityNameMap = new Map<string, string>(Object.entries(entityNames));
  const automations: HouseInventoryAutomation[] = [];
  const scripts: HouseInventoryScript[] = [];
  const scenes: HouseInventoryScene[] = [];

  const allAutomationIds = new Set<string>();
  const allScriptIds = new Set<string>();
  const allSceneIds = new Set<string>();

  for (const st of input.states) {
    const dom = domainOf(st.entity_id);
    if (dom === 'automation') allAutomationIds.add(st.entity_id);
    else if (dom === 'script') allScriptIds.add(st.entity_id);
    else if (dom === 'scene') allSceneIds.add(st.entity_id);
  }
  for (const ent of input.entities) {
    const dom = domainOf(ent.entity_id);
    if (dom === 'automation') allAutomationIds.add(ent.entity_id);
    else if (dom === 'script') allScriptIds.add(ent.entity_id);
    else if (dom === 'scene') allSceneIds.add(ent.entity_id);
  }

  for (const eid of [...allAutomationIds].sort()) {
    const st = stateByEntity.get(eid);
    const cfg = input.automationConfigs[eid] ?? null;
    const refs = cfg
      ? extractRefsFromHaConfig(cfg)
      : { entityIds: [], deviceIds: [], areaIds: [], floorIds: [], labelIds: [] };
    const alias =
      str(cfg?.alias, 160) ?? str(st?.attributes?.friendly_name, 160) ?? entityNameMap.get(eid) ?? eid;
    automations.push({
      key: `automation:${eid}`,
      entityId: eid,
      alias,
      enabled: st ? st.state !== 'off' : entityRegById.get(eid)?.disabled_by == null,
      configReadable: cfg !== null,
      deviceRefs: buildDeviceRefs(
        refs.entityIds,
        refs.deviceIds,
        entityToDeviceId,
        deviceNameById,
        entityNameMap,
      ),
      entityIds: refs.entityIds,
      areaIds: refs.areaIds,
      floorIds: refs.floorIds,
      labelIds: refs.labelIds,
    });
  }

  for (const eid of [...allScriptIds].sort()) {
    const st = stateByEntity.get(eid);
    const cfg = input.scriptConfigs[eid] ?? null;
    const refs = cfg
      ? extractRefsFromHaConfig(cfg)
      : { entityIds: [], deviceIds: [], areaIds: [], floorIds: [], labelIds: [] };
    const alias =
      str(cfg?.alias, 160) ?? str(st?.attributes?.friendly_name, 160) ?? entityNameMap.get(eid) ?? eid;
    scripts.push({
      key: `script:${eid}`,
      entityId: eid,
      alias,
      configReadable: cfg !== null,
      deviceRefs: buildDeviceRefs(
        refs.entityIds,
        refs.deviceIds,
        entityToDeviceId,
        deviceNameById,
        entityNameMap,
      ),
      entityIds: refs.entityIds,
      areaIds: refs.areaIds,
      floorIds: refs.floorIds,
      labelIds: refs.labelIds,
    });
  }

  for (const eid of [...allSceneIds].sort()) {
    const st = stateByEntity.get(eid);
    const cfg = input.sceneConfigs?.[eid] ?? null;
    const stateEntityIds = strList(st?.attributes?.entity_id, MAX_REFS_PER_AUTOMATION, 256);
    const cfgRefs = cfg
      ? extractRefsFromHaConfig(cfg)
      : { entityIds: [], deviceIds: [], areaIds: [], floorIds: [], labelIds: [] };
    const mergedEntityIds = [...new Set([...stateEntityIds, ...cfgRefs.entityIds])]
      .sort()
      .slice(0, MAX_REFS_PER_AUTOMATION);
    const name =
      str(cfg?.name, 160) ?? str(st?.attributes?.friendly_name, 160) ?? entityNameMap.get(eid) ?? eid;
    const configReadable = cfg !== null || stateEntityIds.length > 0;
    scenes.push({
      key: `scene:${eid}`,
      entityId: eid,
      name,
      configReadable,
      deviceRefs: buildDeviceRefs(
        mergedEntityIds,
        cfgRefs.deviceIds,
        entityToDeviceId,
        deviceNameById,
        entityNameMap,
      ),
      entityIds: mergedEntityIds,
      areaIds: cfgRefs.areaIds,
      floorIds: cfgRefs.floorIds,
      labelIds: cfgRefs.labelIds,
    });
  }

  automations.sort((a, b) => a.alias.localeCompare(b.alias) || a.key.localeCompare(b.key));
  scripts.sort((a, b) => a.alias.localeCompare(b.alias) || a.key.localeCompare(b.key));
  scenes.sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));

  // -------------------------------------------------------------------------------------------------------------
  // 3. Helpers (`input_*`, `timer`, `counter`, `schedule`, `template`, `group`)
  // -------------------------------------------------------------------------------------------------------------

  const helperEntryIdsCovered = new Set(helpers.map((h) => h.entryId).filter((x): x is string => x !== null));
  const helperEntityIdsCovered = new Set(
    helpers.map((h) => h.entityId).filter((x): x is string => x !== null),
  );

  // Add entity-backed helpers from states and entity registry (covers YAML and storage helpers).
  const candidateHelperEntities = new Set<string>();
  for (const st of input.states) candidateHelperEntities.add(st.entity_id);
  for (const ent of input.entities) candidateHelperEntities.add(ent.entity_id);

  for (const eid of [...candidateHelperEntities].sort()) {
    if (helperEntityIdsCovered.has(eid)) continue;
    const reg = entityRegById.get(eid);
    if (reg?.config_entry_id && helperEntryIdsCovered.has(reg.config_entry_id)) continue;

    const dom = domainOf(eid);
    const plat = reg?.platform?.trim().toLowerCase() ?? null;
    let kind: HouseInventoryHelperKind | null = null;
    if (HA_HELPER_DOMAINS.has(dom)) {
      kind = dom as HouseInventoryHelperKind;
    } else if (plat === 'template' || plat === 'group') {
      kind = plat;
    }
    if (!kind) continue;

    const key = `helper:ent:${eid}`;
    if (seenHelperKeys.has(key)) continue;
    seenHelperKeys.add(key);
    const name = entityNames[eid] ?? str(reg?.name, 160) ?? str(reg?.original_name, 160) ?? eid;
    helpers.push({
      key,
      entityId: eid,
      entryId: reg?.config_entry_id ?? null,
      kind,
      name,
    });
  }
  helpers.sort(
    (a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name) || a.key.localeCompare(b.key),
  );

  // -------------------------------------------------------------------------------------------------------------
  // 4. Notifications (`notify.*` services from `get_services` + `notify.*` entities)
  // -------------------------------------------------------------------------------------------------------------

  const notifications: HouseInventoryNotification[] = [];
  const seenNotify = new Set<string>();
  const notifyDomain = input.services?.notify;
  if (notifyDomain && typeof notifyDomain === 'object') {
    for (const [svcName, meta] of Object.entries(notifyDomain)) {
      const cleanSvc = svcName.trim();
      if (!cleanSvc) continue;
      // `notify.send_message` is Home Assistant's generic base service for `notify.*` entities; keep concrete services
      // and include `notify.send_message` only if no specific services/entities exist or alongside notify entities.
      const fullService = `notify.${cleanSvc}`;
      if (cleanSvc === 'send_message') continue;
      if (seenNotify.has(fullService)) continue;
      seenNotify.add(fullService);
      notifications.push({
        key: `notify:${fullService}`,
        service: fullService,
        name: str(meta?.name, 160) ?? cleanSvc,
        description: str(meta?.description, 240),
      });
    }
  }
  // Modern HA notify entities (`notify.*` entities invoked via `notify.send_message`).
  for (const st of input.states) {
    if (domainOf(st.entity_id) !== 'notify') continue;
    if (seenNotify.has(st.entity_id)) continue;
    seenNotify.add(st.entity_id);
    notifications.push({
      key: `notify:${st.entity_id}`,
      service: st.entity_id,
      name: str(st.attributes?.friendly_name, 160) ?? st.entity_id,
      description: null,
    });
  }
  notifications.sort((a, b) => a.name.localeCompare(b.name) || a.service.localeCompare(b.service));

  return {
    haVersion: input.haVersion,
    readWithAdminToken: input.readWithAdminToken,
    missingParts: [...missingPartsSet].sort(),
    integrations,
    automations,
    scripts,
    scenes,
    helpers,
    notifications,
    appleHomeBridges,
    areaNames,
    areaFloorIds,
    areaLabels,
    entityNames,
    entityAreaIds,
    entityLabels,
    ...(input.knxUiEntities && Object.keys(input.knxUiEntities).length > 0
      ? { knxUiEntities: input.knxUiEntities }
      : {}),
  };
}
