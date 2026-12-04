/**
 * Pure device-moving logic for Whombat House:
 * - Shared vs. take-over integration scope (including Nibe Modbus vs. NibeGW).
 * - Strict hardware/protocol identifier matching between Home Assistant devices and native devices
 *   (never guessing by name, room, manufacturer, or model alone).
 * - Deterministic capability matching (controls and readings by kind, deviceClass, and normalized unit)
 *   with explicit unmatched HA and new native capability lists.
 * - Older Whombat automation rewriting (`home_state` trigger and `run_action` step -> house model
 *   triggers and steps), refusing any automation the house model cannot express safely.
 *
 * Pure module: no I/O, no Node-only APIs.
 */
import { EXPR_MAX_LENGTH, type Expr, parseExpr, printExpr } from '../automations/expr.js';
import { templatePaths } from '../automations/template.js';
import { validateDefinition } from '../automations/validate.js';
import type {
  AutomationDefinition,
  AutomationStep,
  AutomationTrigger,
  HouseStep,
  HouseTrigger,
  RunActionStep,
} from '../domain/automation.js';
import type {
  HouseActionCommand,
  HouseCapabilityKind,
  HouseCapabilityMeta,
  HouseClimateLimits,
  HouseTempUnit,
} from '../domain/house.js';
import type {
  HouseCapabilityMatch,
  HouseMoveAutomationRefusalCode,
  HouseMoveIdentifierKind,
  HouseMoveMatchProof,
  HouseUnmatchedHaCapability,
  HouseUnmatchedNativeCapability,
} from '../domain/house-moving.js';
import type {
  HouseIntegrationId,
  HouseIntegrationSharing,
  HouseMoveIntegrationId,
  HouseNativeDeviceIdentifiers,
} from '../domain/house-native.js';
import type { HouseCapabilityId, HouseDeviceId } from '../ids.js';
import { checkCapabilityActionAllowed } from './automations/allowlist.js';
import type { HouseAutomationCapabilityInfo } from './automations/model.js';
import { DOOR_COVER_CLASSES } from './classify.js';
import { HA_DOMAIN_TO_NATIVE } from './inventory-map.js';
import { encodeNativeCapabilityId } from './service-contract.js';

// ---------------------------------------------------------------------------------------------------------------
// 1. Shared vs. take-over integration scope
// ---------------------------------------------------------------------------------------------------------------

const SHARED_INTEGRATIONS: ReadonlySet<HouseMoveIntegrationId> = new Set([
  'hue',
  'shelly',
  'homewizard',
  'esphome',
  'sonos',
  'motionblinds',
  'doorbird',
  'unifi_protect',
]);

const TAKEOVER_INTEGRATIONS: ReadonlySet<HouseMoveIntegrationId> = new Set([
  'knx',
  'zigbee',
  'zwave',
  'matter',
]);

export interface IntegrationScopeInput {
  integration: HouseMoveIntegrationId;
  /** Optional integration-reported sharing mode from the house service. */
  instanceSharing?: HouseIntegrationSharing | null;
  /** Optional transport protocol hint (e.g. `modbus` vs `nibegw` for Nibe). */
  protocol?: string | null;
}

/**
 * Determines whether a native integration moves device-by-device (`shared` / `device`) or as a whole
 * integration (`takeover` / `integration`).
 *
 * Nibe over Modbus TCP/RTU shares access and moves per device; Nibe over NibeGW (UDP) takes over
 * the gateway and moves as a whole integration.
 */
export function integrationMoveScope(input: IntegrationScopeInput): {
  sharing: HouseIntegrationSharing;
  scope: 'device' | 'integration';
} {
  if (input.integration === 'nibe') {
    const proto = input.protocol?.trim().toLowerCase() ?? '';
    if (proto.includes('modbus')) {
      return { sharing: 'shared', scope: 'device' };
    }
    if (proto.includes('nibegw') || proto.includes('udp')) {
      return { sharing: 'takeover', scope: 'integration' };
    }
    if (input.instanceSharing === 'shared') {
      return { sharing: 'shared', scope: 'device' };
    }
    return { sharing: 'takeover', scope: 'integration' };
  }
  if (SHARED_INTEGRATIONS.has(input.integration)) {
    return { sharing: 'shared', scope: 'device' };
  }
  if (TAKEOVER_INTEGRATIONS.has(input.integration)) {
    return { sharing: 'takeover', scope: 'integration' };
  }
  const sharing: HouseIntegrationSharing = input.instanceSharing === 'shared' ? 'shared' : 'takeover';
  return { sharing, scope: sharing === 'shared' ? 'device' : 'integration' };
}

// ---------------------------------------------------------------------------------------------------------------
// 2. Strict hardware / protocol identifier extraction and matching
// ---------------------------------------------------------------------------------------------------------------

const PLACEHOLDER_SERIALS = new Set(['none', 'null', 'unknown', 'unavailable', 'n/a', 'na', '0', '0000']);
const MAC_CLEAN_RE = /^[0-9a-f]{12}$/;
const IEEE_CLEAN_RE = /^[0-9a-f]{16}$/;
const HEX_MAC_WITH_SEP_RE = /^([0-9a-f]{2}[:\-._]){5}[0-9a-f]{2}$/i;
const HEX_IEEE_WITH_SEP_RE = /^(?:0x)?([0-9a-f]{2}[:-]){7}[0-9a-f]{2}$/i;
const HUE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HUE_UNIQUEID_RE = /^([0-9a-f]{2}:){7}[0-9a-f]{2}(?:-[0-9a-f]{2,4})?$/i;
const ZWAVE_NODE_RE = /^(\d+)-(\d+)(?:-[\d:]+)?$/;
const SONOS_RINCON_RE = /^rincon_([0-9a-f]{12})\d*$/i;
const SHELLY_ID_MAC_RE = /^[a-z0-9_]+-([0-9a-f]{12})$/i;
const HOMEWIZARD_MAC_RE = /^[a-z0-9_-]+[_-]([0-9a-f]{12})$/i;
const MOTIONBLINDS_MAC_RE = /^([0-9a-f]{12})(?:[-_][0-9a-f]{4})?$/i;

export function normalizeMac(raw: string): string | null {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[:\-._\s]/g, '');
  if (!MAC_CLEAN_RE.test(cleaned)) return null;
  if (cleaned === '000000000000' || cleaned === 'ffffffffffff') return null;
  return cleaned;
}

export function normalizeZigbeeIeee(raw: string): string | null {
  let cleaned = raw.trim().toLowerCase();
  if (cleaned.startsWith('zigbee2mqtt_')) cleaned = cleaned.slice('zigbee2mqtt_'.length);
  if (cleaned.startsWith('0x')) cleaned = cleaned.slice(2);
  cleaned = cleaned.replace(/[:\-\s]/g, '');
  if (!IEEE_CLEAN_RE.test(cleaned)) return null;
  if (cleaned === '0000000000000000' || cleaned === 'ffffffffffffffff') return null;
  return cleaned;
}

export function normalizeSerial(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.length < 3 || PLACEHOLDER_SERIALS.has(trimmed)) return null;
  return trimmed;
}

export function normalizeZwaveNode(raw: string): string | null {
  const m = ZWAVE_NODE_RE.exec(raw.trim());
  if (!m) return null;
  return `${m[1]}-${m[2]}`;
}

function normalizeMatterUid(raw: string): string | null {
  let s = raw.trim().toLowerCase();
  if (s.startsWith('matter:')) s = s.slice('matter:'.length);
  if (s.startsWith('deviceid_')) s = s.slice('deviceid_'.length);
  return s.length >= 3 ? s : null;
}

function normalizeHueId(raw: string): string | null {
  const s = raw.trim().toLowerCase();
  return s.length >= 6 ? s : null;
}

export interface NormalizedIdentifierSet {
  /** Keyed by `${kind}:${normalizedValue}` -> canonical proof value. */
  tokens: Map<string, HouseMoveMatchProof>;
  /** Move target integrations explicitly implied by the device's identifiers (may be empty). */
  impliedIntegrations: Set<HouseMoveIntegrationId>;
}

function addToken(
  out: Map<string, HouseMoveMatchProof>,
  kind: HouseMoveIdentifierKind,
  value: string | null,
): void {
  if (!value) return;
  const key = `${kind}:${value}`;
  if (!out.has(key)) out.set(key, { kind, value });
}

/** The House integration a Home Assistant integration's devices belong to (`mqtt` with a Zigbee2MQTT id: Zigbee). */
export function mapHaDomainToNative(domain: string, value?: string): HouseIntegrationId | null {
  const lower = domain.trim().toLowerCase();
  if (lower === 'mqtt' && value && value.toLowerCase().startsWith('zigbee2mqtt')) {
    return 'zigbee';
  }
  return HA_DOMAIN_TO_NATIVE[lower] ?? null;
}

/**
 * The House move target integration a Home Assistant integration's devices belong to, including
 * server-run integrations such as UniFi Protect (`unifiprotect` -> `unifi_protect`).
 */
export function mapHaDomainToMoveIntegration(domain: string, value?: string): HouseMoveIntegrationId | null {
  const lower = domain.trim().toLowerCase();
  if (lower === 'unifiprotect') return 'unifi_protect';
  return mapHaDomainToNative(domain, value);
}

export interface HaDeviceMatchCandidate {
  deviceId: HouseDeviceId;
  deviceName: string;
  haDeviceId: string | null;
  haIntegrationDomain?: string | null;
  identifiers?: readonly (readonly [string, string])[];
  connections?: readonly (readonly [string, string])[];
  serialNumber?: string | null;
}

export interface NativeDeviceMatchCandidate {
  nativeSourceId: string;
  nativeIntegration: HouseMoveIntegrationId;
  deviceKey: string;
  deviceName: string;
  identifiers?: HouseNativeDeviceIdentifiers | null;
}

/**
 * Extracts strictly normalized hardware and protocol identifiers from a Home Assistant device.
 * Never reads or hashes device name, room, manufacturer, or model.
 */
export function extractHaDeviceIdentifiers(ha: HaDeviceMatchCandidate): NormalizedIdentifierSet {
  const tokens = new Map<string, HouseMoveMatchProof>();
  const impliedIntegrations = new Set<HouseMoveIntegrationId>();

  if (ha.haIntegrationDomain) {
    const mapped = mapHaDomainToMoveIntegration(ha.haIntegrationDomain);
    if (mapped) impliedIntegrations.add(mapped);
  }

  if (ha.serialNumber) {
    addToken(tokens, 'serial', normalizeSerial(ha.serialNumber));
  }

  for (const [connTypeRaw, connValRaw] of ha.connections ?? []) {
    const connType = connTypeRaw.trim().toLowerCase();
    const connVal = connValRaw.trim();
    if (!connVal) continue;
    if (
      connType === 'mac' ||
      connType === 'bluetooth' ||
      connType === 'wifi' ||
      connType === 'ethernet' ||
      connType === 'network_mac'
    ) {
      addToken(tokens, 'mac', normalizeMac(connVal));
    } else if (connType === 'zigbee') {
      addToken(tokens, 'zigbee_ieee', normalizeZigbeeIeee(connVal));
      impliedIntegrations.add('zigbee');
    } else if (connType === 'serial') {
      addToken(tokens, 'serial', normalizeSerial(connVal));
    }
  }

  for (const [domainRaw, idRaw] of ha.identifiers ?? []) {
    const domain = domainRaw.trim().toLowerCase();
    const idVal = idRaw.trim();
    if (!domain || !idVal) continue;
    const mapped = mapHaDomainToMoveIntegration(domain, idVal);
    if (mapped) {
      impliedIntegrations.add(mapped);
      addToken(tokens, 'integration_uid', `${mapped}:${idVal.toLowerCase()}`);
    }

    if (domain === 'hue') {
      addToken(tokens, 'hue_id', normalizeHueId(idVal));
      if (HEX_MAC_WITH_SEP_RE.test(idVal)) addToken(tokens, 'mac', normalizeMac(idVal));
    } else if (domain === 'matter') {
      addToken(tokens, 'matter_uid', normalizeMatterUid(idVal));
    } else if (
      domain === 'zha' ||
      domain === 'deconz' ||
      (domain === 'mqtt' && idVal.toLowerCase().startsWith('zigbee2mqtt'))
    ) {
      addToken(tokens, 'zigbee_ieee', normalizeZigbeeIeee(idVal));
    } else if (domain === 'zwave_js') {
      addToken(tokens, 'zwave_node', normalizeZwaveNode(idVal));
    } else if (domain === 'shelly') {
      const m = SHELLY_ID_MAC_RE.exec(idVal);
      if (m?.[1]) addToken(tokens, 'mac', normalizeMac(m[1]));
      else addToken(tokens, 'mac', normalizeMac(idVal));
    } else if (domain === 'homewizard') {
      const m = HOMEWIZARD_MAC_RE.exec(idVal);
      if (m?.[1]) addToken(tokens, 'mac', normalizeMac(m[1]));
      else addToken(tokens, 'mac', normalizeMac(idVal));
    } else if (domain === 'sonos') {
      const m = SONOS_RINCON_RE.exec(idVal);
      if (m?.[1]) addToken(tokens, 'mac', normalizeMac(m[1]));
    } else if (domain === 'esphome' || domain === 'doorbird') {
      addToken(tokens, 'mac', normalizeMac(idVal));
    } else if (domain === 'motion_blinds') {
      const m = MOTIONBLINDS_MAC_RE.exec(idVal);
      if (m?.[1]) addToken(tokens, 'mac', normalizeMac(m[1]));
    } else if (domain === 'unifiprotect') {
      addToken(tokens, 'mac', normalizeMac(idVal));
      const sep = idVal.lastIndexOf('_');
      if (sep > 0 && sep < idVal.length - 1) {
        const suffix = idVal.slice(sep + 1).trim();
        if (suffix.length >= 8) {
          addToken(tokens, 'integration_uid', `unifi_protect:${suffix.toLowerCase()}`);
          addToken(tokens, 'mac', normalizeMac(suffix));
        }
      }
    }
  }

  return { tokens, impliedIntegrations };
}

const FOUND_KEY_IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;
const TAKEOVER_TOKEN_PREFIXES = ['mac:', 'serial:', 'integration_uid:'] as const;

/**
 * Extracts normalized hardware/protocol tokens (`mac:...`, `serial:...`, `integration_uid:...`) for a Home Assistant
 * device so owner-only take-over offers can match found devices by proof without sending raw registries to clients.
 */
export function extractHaFoundMatchTokens(ha: HaDeviceMatchCandidate): string[] {
  const { tokens } = extractHaDeviceIdentifiers(ha);
  const out: string[] = [];
  for (const key of tokens.keys()) {
    if (TAKEOVER_TOKEN_PREFIXES.some((p) => key.startsWith(p))) {
      out.push(key);
    }
  }
  out.sort();
  return out.slice(0, 32);
}

/**
 * Extracts normalized hardware/protocol tokens from a discovered device's `key` (or instance `uniqueKey`) using the
 * same MAC, serial, and integration-uid normalisers as strict device matching. Never guesses from names or IP fallbacks.
 */
export function extractFoundKeyTokens(integration: HouseIntegrationId, key: string): string[] {
  const trimmed = key.trim();
  if (!trimmed) return [];
  const lower = trimmed.toLowerCase();
  // Never turn synthetic mDNS or IP-address fallbacks (e.g. DoorBird without MAC) into hardware proof tokens.
  if (lower.startsWith('mdns:') || FOUND_KEY_IPV4_RE.test(lower)) return [];

  const { tokens } = extractNativeDeviceIdentifiers({
    nativeSourceId: '',
    nativeIntegration: integration,
    deviceKey: trimmed,
    deviceName: '',
  });
  const serial = normalizeSerial(trimmed);
  if (serial) addToken(tokens, 'serial', serial);
  const out: string[] = [];
  for (const tok of tokens.keys()) {
    if (TAKEOVER_TOKEN_PREFIXES.some((p) => tok.startsWith(p))) {
      out.push(tok);
    }
  }
  out.sort();
  return out;
}

/**
 * Extracts strictly normalized hardware and protocol identifiers from a native integration device.
 * Never reads or hashes device name, room, manufacturer, or model.
 */
export function extractNativeDeviceIdentifiers(native: NativeDeviceMatchCandidate): NormalizedIdentifierSet {
  const tokens = new Map<string, HouseMoveMatchProof>();
  const impliedIntegrations = new Set<HouseMoveIntegrationId>([native.nativeIntegration]);
  const ids = native.identifiers ?? null;

  if (ids) {
    for (const m of ids.macs ?? []) addToken(tokens, 'mac', normalizeMac(m));
    if (ids.serialNumber) addToken(tokens, 'serial', normalizeSerial(ids.serialNumber));
    if (ids.hueId) addToken(tokens, 'hue_id', normalizeHueId(ids.hueId));
    if (ids.matterUniqueId) addToken(tokens, 'matter_uid', normalizeMatterUid(ids.matterUniqueId));
    if (ids.zigbeeIeee) addToken(tokens, 'zigbee_ieee', normalizeZigbeeIeee(ids.zigbeeIeee));
    if (ids.zwaveNode) addToken(tokens, 'zwave_node', normalizeZwaveNode(ids.zwaveNode));
    for (const uid of ids.uniqueIds ?? []) {
      const clean = uid.trim().toLowerCase();
      if (clean) addToken(tokens, 'integration_uid', `${native.nativeIntegration}:${clean}`);
    }
    // A KNX device is the group addresses it uses: the same addresses Home Assistant builds its entities' ids from.
    for (const ga of ids.groupAddresses ?? []) {
      const clean = ga.trim();
      if (clean) addToken(tokens, 'integration_uid', `${native.nativeIntegration}:${clean}`);
    }
  }

  // Also parse structured hardware/protocol keys from `deviceKey` itself (never from `deviceName`).
  const key = native.deviceKey.trim();
  if (key.length > 0) {
    addToken(tokens, 'integration_uid', `${native.nativeIntegration}:${key.toLowerCase()}`);

    if (HEX_MAC_WITH_SEP_RE.test(key) || MAC_CLEAN_RE.test(key.toLowerCase())) {
      addToken(tokens, 'mac', normalizeMac(key));
    }
    if (native.nativeIntegration === 'hue' && (HUE_UUID_RE.test(key) || HUE_UNIQUEID_RE.test(key))) {
      addToken(tokens, 'hue_id', normalizeHueId(key));
    }
    if (native.nativeIntegration === 'zigbee') {
      if (HEX_IEEE_WITH_SEP_RE.test(key) || IEEE_CLEAN_RE.test(key.toLowerCase().replace(/^0x/, ''))) {
        addToken(tokens, 'zigbee_ieee', normalizeZigbeeIeee(key));
      }
    }
    if (native.nativeIntegration === 'zwave') {
      addToken(tokens, 'zwave_node', normalizeZwaveNode(key));
    }
    if (native.nativeIntegration === 'matter') {
      addToken(tokens, 'matter_uid', normalizeMatterUid(key));
    }
    if (native.nativeIntegration === 'shelly') {
      const m = SHELLY_ID_MAC_RE.exec(key);
      if (m?.[1]) addToken(tokens, 'mac', normalizeMac(m[1]));
    }
    if (native.nativeIntegration === 'homewizard') {
      const m = HOMEWIZARD_MAC_RE.exec(key);
      if (m?.[1]) addToken(tokens, 'mac', normalizeMac(m[1]));
    }
    if (native.nativeIntegration === 'sonos') {
      const m = SONOS_RINCON_RE.exec(key);
      if (m?.[1]) addToken(tokens, 'mac', normalizeMac(m[1]));
    }
    if (native.nativeIntegration === 'motionblinds') {
      const m = MOTIONBLINDS_MAC_RE.exec(key);
      if (m?.[1]) addToken(tokens, 'mac', normalizeMac(m[1]));
    }
    if (native.nativeIntegration === 'unifi_protect') {
      const m = /^protect:(?:camera|sensor|light):(.+)$/i.exec(key);
      if (m?.[1]) {
        const rawId = m[1].trim();
        addToken(tokens, 'integration_uid', `unifi_protect:${rawId.toLowerCase()}`);
        addToken(tokens, 'mac', normalizeMac(rawId));
      }
    }
  }

  return { tokens, impliedIntegrations };
}

export interface StrictDeviceMatchResult {
  haDeviceId: HouseDeviceId;
  status: 'matched' | 'ambiguous' | 'unmatched';
  match: NativeDeviceMatchCandidate | null;
  proofs: HouseMoveMatchProof[];
  candidateKeys: string[];
}

function intersectProofs(a: NormalizedIdentifierSet, b: NormalizedIdentifierSet): HouseMoveMatchProof[] {
  const proofs: HouseMoveMatchProof[] = [];
  for (const [tokenKey, proof] of a.tokens) {
    if (b.tokens.has(tokenKey)) proofs.push(proof);
  }
  return proofs.sort((x, y) => x.kind.localeCompare(y.kind) || x.value.localeCompare(y.value));
}

/**
 * Strictly matches Home Assistant devices to native devices by hardware/protocol identifiers only.
 *
 * - Never matches by name, room, manufacturer, or model.
 * - If an HA device implies specific native integration(s), only candidates from those integration(s)
 *   are eligible.
 * - Any HA device matching more than one native device is marked `ambiguous`.
 * - Any native device matched by more than one HA device marks all those HA devices `ambiguous`.
 */
export function matchHaAndNativeDevices(
  haDevices: readonly HaDeviceMatchCandidate[],
  nativeDevices: readonly NativeDeviceMatchCandidate[],
): StrictDeviceMatchResult[] {
  const haExtracted = haDevices.map((ha) => ({ ha, idSet: extractHaDeviceIdentifiers(ha) }));
  const nativeExtracted = nativeDevices.map((native) => ({
    native,
    compositeKey: `${native.nativeSourceId}\u0000${native.deviceKey}`,
    idSet: extractNativeDeviceIdentifiers(native),
  }));

  const rawMatches = new Map<
    HouseDeviceId,
    { native: NativeDeviceMatchCandidate; compositeKey: string; proofs: HouseMoveMatchProof[] }[]
  >();
  const nativeClaimants = new Map<string, Set<HouseDeviceId>>();

  for (const { ha, idSet: haIds } of haExtracted) {
    const hits: {
      native: NativeDeviceMatchCandidate;
      compositeKey: string;
      proofs: HouseMoveMatchProof[];
    }[] = [];

    if (haIds.tokens.size > 0) {
      for (const { native, compositeKey, idSet: natIds } of nativeExtracted) {
        if (haIds.impliedIntegrations.size > 0 && !haIds.impliedIntegrations.has(native.nativeIntegration)) {
          continue;
        }
        const proofs = intersectProofs(haIds, natIds);
        if (proofs.length === 0) continue;
        hits.push({ native, compositeKey, proofs });
        let claimants = nativeClaimants.get(compositeKey);
        if (!claimants) {
          claimants = new Set();
          nativeClaimants.set(compositeKey, claimants);
        }
        claimants.add(ha.deviceId);
      }
    }

    rawMatches.set(ha.deviceId, hits);
  }

  return haDevices.map((ha) => {
    const hits = rawMatches.get(ha.deviceId) ?? [];
    if (hits.length === 0) {
      return {
        haDeviceId: ha.deviceId,
        status: 'unmatched',
        match: null,
        proofs: [],
        candidateKeys: [],
      };
    }
    if (hits.length > 1) {
      return {
        haDeviceId: ha.deviceId,
        status: 'ambiguous',
        match: null,
        proofs: [],
        candidateKeys: hits.map((h) => h.native.deviceKey).sort(),
      };
    }
    const only = hits[0] as (typeof hits)[number];
    const claimants = nativeClaimants.get(only.compositeKey);
    if (claimants && claimants.size > 1) {
      return {
        haDeviceId: ha.deviceId,
        status: 'ambiguous',
        match: null,
        proofs: [],
        candidateKeys: [only.native.deviceKey],
      };
    }
    return {
      haDeviceId: ha.deviceId,
      status: 'matched',
      match: only.native,
      proofs: only.proofs,
      candidateKeys: [only.native.deviceKey],
    };
  });
}

// ---------------------------------------------------------------------------------------------------------------
// 3. Deterministic capability matching
// ---------------------------------------------------------------------------------------------------------------

const UNIT_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  '°c': 'c',
  '℃': 'c',
  c: 'c',
  celsius: 'c',
  '°f': 'f',
  '℉': 'f',
  f: 'f',
  fahrenheit: 'f',
  w: 'w',
  watt: 'w',
  watts: 'w',
  kw: 'kw',
  wh: 'wh',
  kwh: 'kwh',
  '%': '%',
  percent: '%',
  v: 'v',
  volt: 'v',
  volts: 'v',
  a: 'a',
  amp: 'a',
  amps: 'a',
  ma: 'ma',
  lx: 'lx',
  lux: 'lx',
  ppm: 'ppm',
  ppb: 'ppb',
  hpa: 'hpa',
  mbar: 'hpa',
  pa: 'pa',
  bar: 'bar',
  dbm: 'dbm',
  db: 'db',
  hz: 'hz',
  s: 's',
  sec: 's',
  min: 'min',
  h: 'h',
  'm/s': 'm/s',
  'km/h': 'km/h',
  'm³': 'm3',
  m3: 'm3',
  l: 'l',
  'l/min': 'l/min',
});

export function normalizeCapabilityUnit(unit: string | null | undefined): string | null {
  if (!unit) return null;
  const trimmed = unit.trim().toLowerCase();
  if (!trimmed) return null;
  return UNIT_ALIASES[trimmed] ?? trimmed;
}

function normalizeDeviceClass(dc: string | null | undefined): string | null {
  if (!dc) return null;
  const trimmed = dc.trim().toLowerCase();
  return trimmed || null;
}

const READING_KINDS: ReadonlySet<HouseCapabilityKind> = new Set(['sensor', 'binary', 'energy']);

export interface HaCapabilityMatchInput {
  id: HouseCapabilityId;
  externalId: string;
  entityId: string | null;
  name: string;
  kind: HouseCapabilityKind;
  readOnly?: boolean;
  meta: Pick<HouseCapabilityMeta, 'deviceClass' | 'unit' | 'doorKind' | 'isContact' | 'haUniqueId'>;
}

export interface NativeCapabilityMatchInput {
  key: string;
  /** Exact target capability `externalId` when the target engine does not use `encodeNativeCapabilityId` (e.g. Protect). */
  externalId?: string;
  name: string;
  kind: HouseCapabilityKind;
  readOnly?: boolean;
  meta: Pick<HouseCapabilityMeta, 'deviceClass' | 'unit' | 'doorKind' | 'isContact'>;
  /** Home Assistant's `unique_id`s for this capability's entity, when the native integration can build them. */
  haUniqueIds?: readonly string[];
  /** The channel number in the device's own numbering, as it ends Home Assistant's `unique_id`. */
  channel?: number;
  /** Numeric register/coil address in the device's own protocol table (e.g. Nibe coil `40004`, `47370`). */
  registerAddress?: number;
}

const TRAILING_COIL_RE = /^(?:.+-)?(\d{1,5})$/;

/**
 * Extracts the numeric Nibe coil address from Home Assistant's `nibe_heatpump` entity `unique_id`
 * (`{coordinator.unique_id}-{coil.address}`), returning null for non-coil entities (`-s1`, `-main`) or invalid numbers.
 */
export function extractHaCoilAddress(uniqueId: string | null | undefined): number | null {
  const uid = uniqueId?.trim();
  if (!uid) return null;
  const m = TRAILING_COIL_RE.exec(uid);
  if (!m?.[1]) return null;
  const n = Number(m[1]);
  if (!Number.isInteger(n) || n < 0 || n > 65_535) return null;
  return n;
}

export interface NibeHaPumpCandidate {
  deviceId: HouseDeviceId;
  capabilities: readonly { meta: Pick<HouseCapabilityMeta, 'haUniqueId'> }[];
}

export interface NibeNativePumpCandidate {
  nativeSourceId: string;
  deviceKey: string;
  deviceName: string;
  capabilities: readonly Pick<NativeCapabilityMatchInput, 'registerAddress'>[];
}

export interface SingleNibePumpMatch {
  status: 'matched' | 'ambiguous' | 'none';
  haDeviceId?: HouseDeviceId;
  native?: NibeNativePumpCandidate;
  matchedCoils: number[];
  proofs: HouseMoveMatchProof[];
}

/**
 * Matches a Nibe heat pump when there is exactly one Home Assistant Nibe pump and one native Nibe pump and they share
 * at least one numeric coil address. The owner still confirms the pairing in the move preview before anything switches.
 * Never guesses when either side has more than one Nibe pump or when no coil addresses overlap.
 */
export function matchSingleNibePump(
  haPumps: readonly NibeHaPumpCandidate[],
  nativePumps: readonly NibeNativePumpCandidate[],
): SingleNibePumpMatch {
  if (haPumps.length === 0 || nativePumps.length === 0) {
    return { status: 'none', matchedCoils: [], proofs: [] };
  }
  if (haPumps.length > 1 || nativePumps.length > 1) {
    return { status: 'ambiguous', matchedCoils: [], proofs: [] };
  }
  const haPump = haPumps[0] as NibeHaPumpCandidate;
  const nativePump = nativePumps[0] as NibeNativePumpCandidate;
  const nativeCoils = new Set<number>();
  for (const cap of nativePump.capabilities) {
    if (cap.registerAddress !== undefined) nativeCoils.add(cap.registerAddress);
  }
  if (nativeCoils.size === 0) return { status: 'none', matchedCoils: [], proofs: [] };

  const overlap = new Set<number>();
  for (const cap of haPump.capabilities) {
    const coil = extractHaCoilAddress(cap.meta.haUniqueId);
    if (coil !== null && nativeCoils.has(coil)) overlap.add(coil);
  }
  const matchedCoils = [...overlap].sort((a, b) => a - b);
  if (matchedCoils.length === 0) {
    return { status: 'none', matchedCoils: [], proofs: [] };
  }
  const proofs: HouseMoveMatchProof[] = [
    { kind: 'owner_confirm', value: `nibe:${nativePump.deviceKey}`.slice(0, 200) },
    ...matchedCoils.slice(0, 6).map((c) => ({ kind: 'coil_address' as const, value: String(c) })),
  ];
  return {
    status: 'matched',
    haDeviceId: haPump.deviceId,
    native: nativePump,
    matchedCoils,
    proofs,
  };
}

function isDoorCoverCap(cap: {
  kind: HouseCapabilityKind;
  meta: Pick<HouseCapabilityMeta, 'deviceClass' | 'doorKind'>;
}): boolean {
  if (cap.kind !== 'cover') return false;
  if (cap.meta.doorKind === 'cover') return true;
  const dc = normalizeDeviceClass(cap.meta.deviceClass);
  return Boolean(dc && DOOR_COVER_CLASSES.has(dc));
}

function isContactBinaryCap(cap: {
  kind: HouseCapabilityKind;
  meta: Pick<HouseCapabilityMeta, 'deviceClass' | 'isContact'>;
}): boolean {
  if (cap.kind !== 'binary') return false;
  if (cap.meta.isContact) return true;
  const dc = normalizeDeviceClass(cap.meta.deviceClass);
  return dc === 'door' || dc === 'garage_door' || dc === 'window' || dc === 'opening';
}

/**
 * Whether the two capabilities prove they are the same channel (`same`), prove they aren't (`different`), or say
 * nothing (null). Only Home Assistant's `unique_id` counts: its integration builds it from the device's own ids, in the
 * device's own numbering. Numbers in entity ids and names never count (Home Assistant numbers those from 1, devices
 * often from 0), and neither does a name.
 */
function channelEvidence(
  ha: HaCapabilityMatchInput,
  nat: NativeCapabilityMatchInput,
): 'same' | 'different' | null {
  const uid = ha.meta.haUniqueId?.trim().toLowerCase();
  if (!uid) return null;
  if (nat.haUniqueIds?.length)
    return nat.haUniqueIds.some((u) => u.trim().toLowerCase() === uid) ? 'same' : 'different';
  if (nat.registerAddress !== undefined) {
    const coil = extractHaCoilAddress(uid);
    if (coil === null) return null;
    return coil === nat.registerAddress ? 'same' : 'different';
  }
  if (nat.channel !== undefined) {
    const n = /(\d+)$/.exec(uid)?.[1];
    if (n === undefined) return null;
    return Number(n) === nat.channel ? 'same' : 'different';
  }
  return null;
}

/**
 * Matches one device's Home Assistant capabilities to the native device's capabilities.
 *
 * - Controls match by kind (and compatible cover/door classification).
 * - Readings (`sensor`, `binary`, `energy`) match by kind + deviceClass + normalized unit.
 * - A pair is made only when it can't be another: the two prove it (`channelEvidence`), or each is the other's only
 *   possible partner. Several of one kind without proof stay unmatched, never paired by name, number or id order: a
 *   tap on “Porch” must never drive the gate. Controls left so are `ambiguous` (the move waits for proof); readings
 *   left so are only unmatched (the switch drops one nothing uses).
 * - Returns matched pairs plus explicit lists of unmatched HA capabilities and new native capabilities.
 */
export function matchDeviceCapabilities(
  nativeDeviceKey: string,
  haCapabilities: readonly HaCapabilityMatchInput[],
  nativeCapabilities: readonly NativeCapabilityMatchInput[],
): {
  matched: HouseCapabilityMatch[];
  unmatchedHa: HouseUnmatchedHaCapability[];
  unmatchedNative: HouseUnmatchedNativeCapability[];
  /** Home Assistant controls that could be one of several native ones: the move waits for proof. */
  ambiguous: HouseUnmatchedHaCapability[];
} {
  const matched: HouseCapabilityMatch[] = [];
  const usedHa = new Set<string>();
  const usedNat = new Set<string>();

  const claim = (ha: HaCapabilityMatchInput, nat: NativeCapabilityMatchInput) => {
    usedHa.add(ha.id);
    usedNat.add(nat.key);
    matched.push({
      haCapabilityId: ha.id,
      haExternalId: ha.externalId,
      haEntityId: ha.entityId,
      haName: ha.name,
      nativeCapabilityKey: nat.key,
      nativeExternalId: nat.externalId ?? encodeNativeCapabilityId(nativeDeviceKey, nat.key),
      nativeName: nat.name,
      kind: ha.kind,
      deviceClass: normalizeDeviceClass(nat.meta.deviceClass) ?? normalizeDeviceClass(ha.meta.deviceClass),
      unit: nat.meta.unit ?? ha.meta.unit ?? null,
    });
  };

  const compatible = (
    ha: HaCapabilityMatchInput,
    nat: NativeCapabilityMatchInput,
    pass: 'strict' | 'relaxed',
  ): boolean => {
    if (ha.kind !== nat.kind) return false;
    const ev = channelEvidence(ha, nat);
    if (ev === 'different') return false;

    const haDc = normalizeDeviceClass(ha.meta.deviceClass);
    const natDc = normalizeDeviceClass(nat.meta.deviceClass);
    const haUnit = normalizeCapabilityUnit(ha.meta.unit);
    const natUnit = normalizeCapabilityUnit(nat.meta.unit);

    if (READING_KINDS.has(ha.kind)) {
      if (ha.kind === 'binary' && isContactBinaryCap(ha) !== isContactBinaryCap(nat)) return false;
      if (pass === 'strict') return haDc === natDc && haUnit === natUnit;
      // An exact register/coil address proves the reading is the same channel even when CSV units are localized (e.g. GM vs DM).
      if (nat.registerAddress !== undefined && ev === 'same') return true;
      // Relaxed: never against an explicit class or unit, and only with one of them in common.
      if (haDc && natDc && haDc !== natDc) return false;
      if (haUnit && natUnit && haUnit !== natUnit) return false;
      return Boolean((haDc && haDc === natDc) || (haUnit && haUnit === natUnit));
    }

    // Controls (anything other than readings and cameras): never pair a writable Home Assistant control
    // with a read-only target (e.g. a writable HA floodlight onto read-only Protect), never pair a door
    // cover with a non-door blind, and never pair read-only event buttons with writable buttons.
    if (ha.kind !== 'camera' && ha.readOnly !== true && nat.readOnly === true) return false;
    if (ha.kind === 'cover' && isDoorCoverCap(ha) !== isDoorCoverCap(nat)) return false;
    if (ha.kind === 'button') {
      if (ha.readOnly === true && nat.readOnly !== true) return false;
      if (ha.readOnly === true || nat.readOnly === true) {
        return Boolean(haDc && natDc && haDc === natDc);
      }
    }
    if (pass === 'strict') return haDc === natDc;
    if (nat.registerAddress !== undefined && ev === 'same') return true;
    return !(haDc && natDc && haDc !== natDc);
  };

  for (const pass of ['strict', 'relaxed'] as const) {
    // Proof first: a pair both sides prove, when neither proves itself to another as well.
    for (const ha of haCapabilities) {
      if (usedHa.has(ha.id)) continue;
      const proven = nativeCapabilities.filter(
        (nat) => !usedNat.has(nat.key) && compatible(ha, nat, pass) && channelEvidence(ha, nat) === 'same',
      );
      const nat = proven.length === 1 ? proven[0] : undefined;
      if (!nat) continue;
      const rivals = haCapabilities.filter(
        (other) =>
          other.id !== ha.id &&
          !usedHa.has(other.id) &&
          compatible(other, nat, pass) &&
          channelEvidence(other, nat) === 'same',
      );
      if (rivals.length === 0) claim(ha, nat);
    }
    // Then the pairs that can't be anything else: each is the other's only possible partner. Pairing one can leave
    // another pair with one partner each, so this goes round until nothing changes.
    for (let changed = true; changed; ) {
      changed = false;
      for (const ha of haCapabilities) {
        if (usedHa.has(ha.id)) continue;
        const options = nativeCapabilities.filter(
          (nat) => !usedNat.has(nat.key) && compatible(ha, nat, pass),
        );
        const nat = options.length === 1 ? options[0] : undefined;
        if (!nat) continue;
        const others = haCapabilities.filter(
          (other) => !usedHa.has(other.id) && other.id !== ha.id && compatible(other, nat, pass),
        );
        if (others.length > 0) continue;
        claim(ha, nat);
        changed = true;
      }
    }
  }

  const haOrder = new Map(haCapabilities.map((c, idx) => [c.id, idx]));
  matched.sort((a, b) => (haOrder.get(a.haCapabilityId) ?? 0) - (haOrder.get(b.haCapabilityId) ?? 0));

  const unmatchedOf = (c: HaCapabilityMatchInput): HouseUnmatchedHaCapability => ({
    capabilityId: c.id,
    entityId: c.entityId,
    name: c.name,
    kind: c.kind,
    deviceClass: c.meta.deviceClass ?? null,
    unit: c.meta.unit ?? null,
  });
  const leftHa = haCapabilities.filter((c) => !usedHa.has(c.id));
  const unmatchedHa = leftHa.map(unmatchedOf);
  // A control left over while a native one could still be its partner: unclear, not missing. A reading left so is
  // only unmatched: nothing switches through it, and the switch drops it only when nothing uses it.
  const ambiguous = leftHa
    .filter(
      (ha) =>
        !READING_KINDS.has(ha.kind) &&
        !(ha.kind === 'button' && ha.readOnly === true) &&
        nativeCapabilities.some((nat) => !usedNat.has(nat.key) && compatible(ha, nat, 'relaxed')),
    )
    .map(unmatchedOf);

  const unmatchedNative: HouseUnmatchedNativeCapability[] = nativeCapabilities
    .filter((c) => !usedNat.has(c.key))
    .map((c) => ({
      capabilityKey: c.key,
      name: c.name,
      kind: c.kind,
      deviceClass: c.meta.deviceClass ?? null,
      unit: c.meta.unit ?? null,
    }));

  return { matched, unmatchedHa, unmatchedNative, ambiguous };
}

// ---------------------------------------------------------------------------------------------------------------
// 4. Older Whombat automation rewriting (home_state trigger & run_action step -> house model)
// ---------------------------------------------------------------------------------------------------------------

export interface MovingEntityRewriteTarget {
  haEntityId: string;
  matched: boolean;
  deviceId: HouseDeviceId;
  capabilityId: HouseCapabilityId;
  /** Post-move capability info used to verify state expressibility and allowlist rules. */
  capabilityInfo: HouseAutomationCapabilityInfo | null;
}

export type OlderAutomationRewriteResult =
  | { relevant: false }
  | {
      relevant: true;
      canRewrite: true;
      definition: AutomationDefinition;
    }
  | {
      relevant: true;
      canRewrite: false;
      refusalCode: HouseMoveAutomationRefusalCode;
      entityId: string | null;
      stepId: string | null;
      allowlistCode: string | null;
    };

const COVER_STATES = new Set(['open', 'opening', 'closed', 'closing', 'stopped', 'unavailable']);
const LOCK_STATES = new Set(['locked', 'unlocked', 'locking', 'unlocking', 'jammed', 'unavailable']);
const ALARM_STATES = new Set([
  'disarmed',
  'armed_home',
  'armed_away',
  'armed_night',
  'armed_vacation',
  'armed_custom_bypass',
  'pending',
  'arming',
  'triggered',
  'unavailable',
]);
const MEDIA_STATES = new Set([
  'playing',
  'paused',
  'idle',
  'off',
  'on',
  'standby',
  'buffering',
  'unavailable',
]);
const ENERGY_STATES = new Set(['import', 'export', 'idle', 'unavailable']);

function mapHaStateToHouseToken(cap: HouseAutomationCapabilityInfo, rawState: string): string | null {
  const s = rawState.trim().toLowerCase();
  if (!s) return null;

  switch (cap.kind) {
    case 'light':
    case 'switch':
    case 'fan':
      if (s === 'on' || s === 'off' || s === 'unavailable') return s;
      return null;
    case 'valve':
      if (s === 'open' || s === 'on') return 'on';
      if (s === 'closed' || s === 'off') return 'off';
      if (s === 'unavailable') return 'unavailable';
      return null;
    case 'binary': {
      const contact = isContactBinaryCap(cap);
      if (s === 'unavailable') return 'unavailable';
      if (contact) {
        if (s === 'on' || s === 'open') return 'open';
        if (s === 'off' || s === 'closed') return 'closed';
        return null;
      }
      if (s === 'on' || s === 'off') return s;
      return null;
    }
    case 'cover':
      return COVER_STATES.has(s) ? s : null;
    case 'lock':
      return LOCK_STATES.has(s) ? s : null;
    case 'alarm':
      return ALARM_STATES.has(s) ? s : null;
    case 'climate':
      return s;
    case 'media':
      return MEDIA_STATES.has(s) ? s : null;
    case 'sensor':
      return s;
    case 'energy':
      // House's state of an energy capability is its direction whenever the source gives one, so a watt figure a
      // Home Assistant trigger waited for (“the washer is at 0”) would never come.
      return ENERGY_STATES.has(s) ? s : null;
    case 'camera':
    case 'button':
    case 'scene':
      return null;
  }
}

/**
 * Home Assistant's word for a House state token of a capability that came from Home Assistant: what a moved
 * automation's free text (a message, a prompt, a request body) said before the move. A door contact's `open` is `on`,
 * a valve's `on` is `open` when Home Assistant had it as a valve; everything else has the same word on both sides.
 */
export function haWordForHouseState(
  cap: {
    kind: HouseCapabilityKind;
    meta: Pick<HouseCapabilityMeta, 'deviceClass' | 'isContact' | 'haDomain'>;
  },
  token: string,
): string {
  if (cap.kind === 'binary' && isContactBinaryCap(cap)) {
    if (token === 'open') return 'on';
    if (token === 'closed') return 'off';
  }
  if (cap.kind === 'valve' && cap.meta.haDomain?.toLowerCase() === 'valve') {
    if (token === 'on') return 'open';
    if (token === 'off') return 'closed';
  }
  return token;
}

const HA_TRIGGER_PATHS = new Set(['trigger.entity', 'trigger.connectionId', 'trigger.connection']);

function textUsesHaTriggerField(text: string): boolean {
  for (const path of templatePaths(text)) {
    if (HA_TRIGGER_PATHS.has(path)) return true;
  }
  return false;
}

function exprUsesHaTriggerField(expr: string): boolean {
  try {
    const ast = parseExpr(expr);
    const walk = (node: unknown): boolean => {
      if (!node || typeof node !== 'object') return false;
      const n = node as Record<string, unknown>;
      if (n.k === 'path' && Array.isArray(n.parts)) {
        const joined = n.parts.join('.');
        if (HA_TRIGGER_PATHS.has(joined)) return true;
      }
      for (const v of Object.values(n)) {
        if (Array.isArray(v)) {
          if (v.some((item) => walk(item))) return true;
        } else if (v && typeof v === 'object') {
          if (walk(v)) return true;
        }
      }
      return false;
    };
    return walk(ast);
  } catch {
    return false;
  }
}

const STATE_PATHS = new Set(['trigger.to', 'trigger.from']);

/** Whether a capability's states have other words in House than in Home Assistant (a door contact's `on` is `open`). */
function stateWordsChange(cap: HouseAutomationCapabilityInfo): boolean {
  return cap.kind === 'valve' || (cap.kind === 'binary' && isContactBinaryCap(cap));
}

/**
 * A condition's values compared with `trigger.to` or `trigger.from`, in House's words (`map`), so the condition keeps
 * its meaning after the move. Not ok when a value has no exact word, or the condition uses those fields in another way
 * (a `contains`, an order) while the words change.
 */
function rewriteStateCondition(
  src: string,
  map: (value: string) => string | null,
  wordsChange: boolean,
): { ok: true; text: string } | { ok: false } {
  let ast: Expr;
  try {
    ast = parseExpr(src);
  } catch {
    return { ok: true, text: src };
  }
  let changed = false;
  let bad = false;
  const isStatePath = (n: Expr) => n.k === 'path' && STATE_PATHS.has(n.parts.join('.'));
  const walk = (n: Expr): Expr => {
    if (n.k === 'bin' && (n.op === '==' || n.op === '!=')) {
      const pathFirst = isStatePath(n.a) && n.b.k === 'lit';
      const litFirst = isStatePath(n.b) && n.a.k === 'lit';
      const lit = pathFirst ? n.b : litFirst ? n.a : null;
      if (lit?.k === 'lit') {
        if (typeof lit.v !== 'string') {
          if (wordsChange) bad = true;
          return n;
        }
        const word = map(lit.v);
        if (word === null) {
          bad = true;
          return n;
        }
        if (word === lit.v) return n;
        changed = true;
        const next: Expr = { k: 'lit', v: word };
        return pathFirst ? { ...n, b: next } : { ...n, a: next };
      }
    }
    if (isStatePath(n)) {
      if (wordsChange) bad = true;
      return n;
    }
    if (n.k === 'call') return { ...n, args: n.args.map(walk) };
    if (n.k === 'not') return { ...n, e: walk(n.e) };
    if (n.k === 'bin') return { ...n, a: walk(n.a), b: walk(n.b) };
    return n;
  };
  const out = walk(ast);
  if (bad) return { ok: false };
  if (!changed) return { ok: true, text: src };
  const text = printExpr(out);
  return text.length > EXPR_MAX_LENGTH ? { ok: false } : { ok: true, text };
}

/**
 * The step with each of its free-text fields (templates in messages, prompts, titles, bodies, branch names) passed
 * through `fn`; the same step when none changed. Conditions are expressions, not text: not passed.
 */
function mapStepTexts(step: AutomationStep, fn: (text: string) => string): AutomationStep {
  const opt = (text: string | undefined) => (text === undefined ? undefined : fn(text));
  let next: AutomationStep;
  switch (step.kind) {
    case 'dispatch_agent':
      next = {
        ...step,
        prompt: fn(step.prompt),
        ...(step.workspace
          ? {
              workspace: {
                ...step.workspace,
                ...(step.workspace.branch !== undefined ? { branch: opt(step.workspace.branch) } : {}),
                ...(step.workspace.pullRequest !== undefined
                  ? { pullRequest: opt(step.workspace.pullRequest) }
                  : {}),
              },
            }
          : {}),
      } as AutomationStep;
      break;
    case 'post_message':
      next = { ...step, text: fn(step.text) };
      break;
    case 'request_approval':
      next = {
        ...step,
        title: fn(step.title),
        details: fn(step.details),
        ...(step.bindBranch
          ? { bindBranch: { ...step.bindBranch, branch: fn(step.bindBranch.branch) } }
          : {}),
      };
      break;
    case 'open_pull_request':
      next = { ...step, branch: fn(step.branch), title: fn(step.title), body: fn(step.body) };
      break;
    case 'http_callback':
      next = { ...step, body: fn(step.body) };
      break;
    case 'github_comment':
      next = { ...step, number: fn(step.number), text: fn(step.text) };
      break;
    case 'merge_pull_request':
      next = { ...step, number: fn(step.number) };
      break;
    case 'tracker_update':
    case 'tracker_reply':
    case 'tracker_decision':
      next = { ...step, report: fn(step.report) };
      break;
    case 'condition':
    case 'wait':
    case 'connection_actions':
    case 'run_action':
    case 'house':
      return step;
  }
  return JSON.stringify(next) === JSON.stringify(step) ? step : next;
}

/** Whether a step's text or condition reads a field only a Home Assistant trigger has. */
function stepUsesHaTriggerField(step: AutomationStep): boolean {
  if (step.kind === 'condition') return exprUsesHaTriggerField(step.if);
  let used = false;
  mapStepTexts(step, (text) => {
    if (textUsesHaTriggerField(text)) used = true;
    return text;
  });
  return used;
}

const STATE_PLACEHOLDER = /\{\{\s*trigger\.(to|from)\s*\}\}/g;

/**
 * Free text that showed Home Assistant's word for the trigger's state keeps showing it: `{{trigger.to}}` reads
 * `{{trigger.haTo}}` (and `from` `haFrom`), which a house trigger's run gives in Home Assistant's words.
 */
function withHaStateWords(text: string): string {
  return text.replace(
    STATE_PLACEHOLDER,
    (_m, field: string) => `{{trigger.ha${field === 'to' ? 'To' : 'From'}}}`,
  );
}

function stepMatchesHaEntity(step: AutomationStep, haConnectionId: string): string | null {
  if (step.kind !== 'run_action') return null;
  if (step.thing !== `connection:${haConnectionId}`) return null;
  if (!step.target) return null;
  return step.target.trim().toLowerCase();
}

/**
 * Checks whether an older Whombat automation names any moving device entity on `haConnectionId`,
 * and if so rewrites its matching `home_state` triggers and `run_action` steps into canonical house
 * model triggers and steps.
 *
 * The rewritten definition is structurally equal to one authored directly for the house device after
 * the move. Any unexpressible state, unmatched entity, HA scene/script, disallowed action, or HA
 * trigger template reference stops the move with a structured `refusalCode`.
 */
export function rewriteOlderAutomation(input: {
  definition: AutomationDefinition;
  haConnectionId: string;
  entities: ReadonlyMap<string, MovingEntityRewriteTarget>;
  houseClimateLimits?: HouseClimateLimits | null;
  houseTempUnit?: HouseTempUnit;
}): OlderAutomationRewriteResult {
  const { definition, haConnectionId, entities } = input;
  let relevant = false;
  let rewroteHomeStateTrigger = false;
  /** The capabilities of the rewritten triggers: `trigger.to` and `trigger.from` now carry their words. */
  const movedTriggerCaps: HouseAutomationCapabilityInfo[] = [];

  const nextTriggers: AutomationTrigger[] = [];
  for (const t of definition.triggers) {
    if (t.kind === 'home_state' && t.connectionId === haConnectionId) {
      const entKey = t.entity.trim().toLowerCase();
      const target = entities.get(entKey);
      if (target) {
        relevant = true;
        if (!target.matched || !target.capabilityInfo) {
          return {
            relevant: true,
            canRewrite: false,
            refusalCode: 'unmatched_entity',
            entityId: entKey,
            stepId: null,
            allowlistCode: null,
          };
        }
        const mappedTo = mapHaStateToHouseToken(target.capabilityInfo, t.to);
        const mappedFrom =
          t.from !== undefined ? mapHaStateToHouseToken(target.capabilityInfo, t.from) : null;
        if (mappedTo === null || (t.from !== undefined && mappedFrom === null)) {
          return {
            relevant: true,
            canRewrite: false,
            refusalCode: 'trigger_state_unsupported',
            entityId: entKey,
            stepId: null,
            allowlistCode: null,
          };
        }
        rewroteHomeStateTrigger = true;
        movedTriggerCaps.push(target.capabilityInfo);
        const rewrittenTrigger: HouseTrigger = {
          kind: 'house',
          deviceName: target.capabilityInfo.deviceName,
          trigger: {
            kind: 'state',
            deviceId: target.deviceId,
            capabilityId: target.capabilityId,
            to: mappedTo,
            ...(mappedFrom !== null ? { from: mappedFrom } : {}),
            ...(t.forMinutes !== undefined ? { forSeconds: t.forMinutes * 60 } : {}),
          },
        };
        nextTriggers.push(rewrittenTrigger);
        continue;
      }
    }
    nextTriggers.push(t);
  }

  const nextSteps: AutomationStep[] = [];
  for (const step of definition.steps) {
    const targetEnt = stepMatchesHaEntity(step, haConnectionId);
    if (targetEnt && entities.has(targetEnt)) {
      relevant = true;
      const runStep = step as RunActionStep;
      const domain = targetEnt.slice(0, Math.max(0, targetEnt.indexOf('.')));
      if (domain === 'scene' || domain === 'script') {
        return {
          relevant: true,
          canRewrite: false,
          refusalCode: 'ha_scene_or_script',
          entityId: targetEnt,
          stepId: step.id,
          allowlistCode: 'ha_scene_or_script_not_allowed',
        };
      }
      const target = entities.get(targetEnt) as MovingEntityRewriteTarget;
      if (!target.matched || !target.capabilityInfo) {
        return {
          relevant: true,
          canRewrite: false,
          refusalCode: 'unmatched_entity',
          entityId: targetEnt,
          stepId: step.id,
          allowlistCode: null,
        };
      }
      if (runStep.action !== 'turn_on' && runStep.action !== 'turn_off') {
        return {
          relevant: true,
          canRewrite: false,
          refusalCode: 'unsupported_direct_target',
          entityId: targetEnt,
          stepId: step.id,
          allowlistCode: null,
        };
      }

      const command: HouseActionCommand = { kind: runStep.action };
      const capInfo = target.capabilityInfo;
      const allowRes = checkCapabilityActionAllowed(
        {
          deviceId: target.deviceId,
          capabilityId: target.capabilityId,
          command,
        },
        {
          phase: 'save',
          triggeredByAlarm: false,
          houseClimateLimits: input.houseClimateLimits ?? null,
          houseTempUnit: input.houseTempUnit ?? 'C',
          getCapability: (devId, capId) =>
            devId === target.deviceId && capId === target.capabilityId ? capInfo : undefined,
        },
      );
      if (!allowRes.allowed) {
        return {
          relevant: true,
          canRewrite: false,
          refusalCode: 'action_not_allowed',
          entityId: targetEnt,
          stepId: step.id,
          allowlistCode: allowRes.code,
        };
      }

      const rewrittenStep: HouseStep = {
        id: runStep.id,
        ...(runStep.name !== undefined ? { name: runStep.name } : {}),
        ...(runStep.timeoutMinutes !== undefined ? { timeoutMinutes: runStep.timeoutMinutes } : {}),
        retries: runStep.retries,
        kind: 'house',
        deviceName: capInfo.deviceName,
        step: {
          kind: 'capability',
          deviceId: target.deviceId,
          capabilityId: target.capabilityId,
          command,
          onError: runStep.otherwise === 'skip' ? 'continue' : 'stop',
        },
      };
      nextSteps.push(rewrittenStep);
      continue;
    }
    nextSteps.push(step);
  }

  if (!relevant) return { relevant: false };

  if (rewroteHomeStateTrigger) {
    for (const step of nextSteps) {
      if (stepUsesHaTriggerField(step)) {
        return {
          relevant: true,
          canRewrite: false,
          refusalCode: 'ha_template_reference',
          entityId: null,
          stepId: step.id,
          allowlistCode: null,
        };
      }
    }
    // A condition comparing the trigger's state keeps its meaning: its values get House's words when each moved trigger
    // has exactly one for it; a Home Assistant trigger left beside them still gives Home Assistant's words, so then a
    // value can't change at all. Free text keeps Home Assistant's words (`withHaStateWords`).
    const keepsHaWords = nextTriggers.some((t) => t.kind === 'home_state');
    const wordsChange = movedTriggerCaps.some(stateWordsChange);
    const word = (value: string): string | null => {
      const words = new Set(movedTriggerCaps.map((cap) => mapHaStateToHouseToken(cap, value)));
      const [only] = [...words];
      if (words.size !== 1 || only === null || only === undefined) return null;
      return keepsHaWords && only !== value ? null : only;
    };
    for (const [i, step] of nextSteps.entries()) {
      if (step.kind !== 'condition') {
        // Free text keeps Home Assistant's words; with a Home Assistant trigger beside, one field can't give both.
        if (!wordsChange) continue;
        const text = mapStepTexts(step, withHaStateWords);
        if (text === step) continue;
        if (keepsHaWords)
          return {
            relevant: true,
            canRewrite: false,
            refusalCode: 'ha_template_reference',
            entityId: null,
            stepId: step.id,
            allowlistCode: null,
          };
        nextSteps[i] = text;
        continue;
      }
      const rewritten = rewriteStateCondition(step.if, word, wordsChange);
      if (!rewritten.ok)
        return {
          relevant: true,
          canRewrite: false,
          refusalCode: 'ha_template_reference',
          entityId: null,
          stepId: step.id,
          allowlistCode: null,
        };
      if (rewritten.text !== step.if) nextSteps[i] = { ...step, if: rewritten.text };
    }
  }

  const candidate: AutomationDefinition = {
    ...definition,
    triggers: nextTriggers,
    steps: nextSteps,
  };
  const checked = validateDefinition(candidate);
  if (!checked.ok) {
    return {
      relevant: true,
      canRewrite: false,
      refusalCode: 'unsupported_direct_target',
      entityId: null,
      stepId: null,
      allowlistCode: null,
    };
  }
  return {
    relevant: true,
    canRewrite: true,
    definition: checked.definition,
  };
}
