/**
 * Moving an integration whose Home Assistant entities move one by one (KNX). Most of Home Assistant's KNX entities have
 * no device, and its KNX devices are groupings made in Home Assistant, not hardware: each entity is paired by the
 * `unique_id` Home Assistant builds from its group addresses, against the ids the native integration gives its
 * capabilities (`haUniqueIds`). That is exact proof; nothing is guessed from a name, a room or an order.
 *
 * Several Home Assistant entities may pair with parts of one native device (a thermostat and its temperature reading):
 * each keeps its own House device, one of them under the native device's key and the others as its parts.
 *
 * Pure module: no I/O, no Node-only APIs.
 */
import type { HouseCapabilityKind } from '../domain/house.js';
import type { HouseHaKnxUiEntityConfig } from '../domain/house-inventory.js';
import type {
  HouseCapabilityMatch,
  HouseMoveDevicePlan,
  HouseMoveMatchProof,
  HouseMoveStayingReason,
} from '../domain/house-moving.js';
import type { HouseIntegrationId, HouseNativeDeviceIdentifiers } from '../domain/house-native.js';
import type { HouseCapabilityId, HouseDeviceId } from '../ids.js';
import {
  extractNativeDeviceIdentifiers,
  type HaCapabilityMatchInput,
  type NativeCapabilityMatchInput,
} from './moving.js';
import { decodeNativeCapabilityId, encodeNativeCapabilityId } from './service-contract.js';

/** Take-over integrations whose Home Assistant entities move one by one, paired by Home Assistant's unique id. */
export const ENTITY_MATCHED_INTEGRATIONS: ReadonlySet<HouseIntegrationId> = new Set(['knx']);

const READING_KINDS: ReadonlySet<HouseCapabilityKind> = new Set(['sensor', 'binary', 'energy']);

function isGroupAddress(part: string): boolean {
  const m = /^(\d{1,2})\/(\d)\/(\d{1,3})$/.exec(part);
  return Boolean(m && Number(m[1]) <= 31 && Number(m[2]) <= 7 && Number(m[3]) <= 255);
}

export type KnxHaUniqueIdShape =
  | { kind: 'group_addresses'; addresses: string[] }
  | { kind: 'made_in_ha_ui' }
  | { kind: 'ha_connection' }
  | { kind: 'own' };

/**
 * What a Home Assistant KNX entity's `unique_id` says: the group addresses Home Assistant built it from (a YAML entity),
 * or why it has none: made in Home Assistant's screens (`knx_es_<ULID>`), Home Assistant's own reading about its KNX
 * connection (`_<config entry id>_<key>`), or an id the owner set in YAML.
 */
export function knxHaUniqueIdShape(uniqueId: string | null | undefined): KnxHaUniqueIdShape {
  const uid = uniqueId?.trim() ?? '';
  if (/^knx_es_[0-9a-z]{26}$/i.test(uid)) return { kind: 'made_in_ha_ui' };
  if (/^_[0-9a-z]{20,40}_[a-z][a-z_]*$/i.test(uid)) return { kind: 'ha_connection' };
  const parts = uid.split('_');
  const addresses: string[] = [];
  for (const [i, part] of parts.entries()) {
    if (isGroupAddress(part)) addresses.push(part);
    // `None` stands for an address the entity doesn't have; a number last is a scene number or a button's payload.
    else if (part === 'None' || (i > 0 && i === parts.length - 1 && /^\d{1,6}$/.test(part))) continue;
    else return { kind: 'own' };
  }
  return addresses.length > 0 ? { kind: 'group_addresses', addresses } : { kind: 'own' };
}

export interface EntityMatchHaDevice {
  deviceId: HouseDeviceId;
  deviceName: string;
  /** Home Assistant's own device for its KNX connection: its readings are about Home Assistant and stay there. */
  haConnection?: boolean;
  capabilities: readonly HaCapabilityMatchInput[];
}

export interface EntityMatchNativeDevice {
  nativeSourceId: string;
  nativeIntegration: HouseIntegrationId;
  deviceKey: string;
  deviceName: string;
  identifiers?: HouseNativeDeviceIdentifiers | null;
  capabilities: readonly NativeCapabilityMatchInput[];
}

export interface EntityDeviceMatch {
  deviceId: HouseDeviceId;
  /** `ambiguous`: its entities pair with parts of several native devices, which one House device can't follow. */
  status: 'matched' | 'ambiguous' | 'unmatched';
  native: EntityMatchNativeDevice | null;
  /** Each paired Home Assistant capability with the native capability Home Assistant's unique id proves it is. */
  pairs: HouseCapabilityMatch[];
  proofs: HouseMoveMatchProof[];
  candidateKeys: string[];
}

/** A Home Assistant entity that stays with Home Assistant: its House device has no part on the native side. */
export interface EntityStaying {
  deviceId: HouseDeviceId;
  capabilityId: HouseCapabilityId;
  name: string;
  entityId: string | null;
  kind: HouseCapabilityKind;
  reason: HouseMoveStayingReason;
}

/** A Home Assistant entity whose unique id names a native capability another entity names too, or several at once. */
export interface EntityUnclear {
  deviceId: HouseDeviceId;
  deviceName: string;
  capabilityId: HouseCapabilityId;
  capabilityName: string;
  entityId: string | null;
}

export interface EntityMatchResult {
  devices: EntityDeviceMatch[];
  staying: EntityStaying[];
  unclear: EntityUnclear[];
}

const lowerOrNull = (s: string | null | undefined): string | null => {
  const t = s?.trim().toLowerCase();
  return t ? t : null;
};

/**
 * Pairs Home Assistant entities with native capabilities by Home Assistant's unique id, of the same kind only (a
 * Home Assistant `light` on an address Whombat reads as a switch stays: its automations and tiles mean a light).
 *
 * - An entity whose id one native capability lists pairs with it; the House device goes to the native device that has
 *   it, and several House devices may go to parts of one native device.
 * - Two entities naming the same native capability, or one naming several, are `unclear`: neither moves.
 * - A House device whose entities pair with several native devices is `ambiguous`.
 * - A House device with nothing paired stays with Home Assistant, each entity with the reason; so does one with only
 *   some paired: the whole device stays, its paired entities `with_its_device`.
 */
export interface KnxUiEntityMatchInfo {
  /** Canonical YAML-shape `unique_id`s derived from the UI config's group addresses. */
  uniqueIds: string[];
  /** All valid group addresses referenced by the UI config, in order. */
  addresses: string[];
  /** True when this UI climate entity drives its thermostat through a setpoint shift address. */
  usesSetpointShift: boolean;
  setpointShiftStep?: number;
  setpointShiftMin?: number;
  setpointShiftMax?: number;
}

function validGa(raw: string | null | undefined): string | null {
  const s = raw?.trim() ?? '';
  return isGroupAddress(s) ? s : null;
}

/**
 * Translates a Home Assistant KNX UI entity config (`knx/get_entity_config`) into the canonical YAML-shape
 * `unique_id`(s) Home Assistant uses for those exact group addresses, so UI-created entities (`knx_es_<ULID>`) pair
 * against native KNX capabilities by group address proof just like YAML entities.
 */
export function knxUiEntityToMatchInfo(config: HouseHaKnxUiEntityConfig): KnxUiEntityMatchInfo {
  const addresses: string[] = [];
  const seenAddr = new Set<string>();
  const addAddr = (raw: string | null | undefined) => {
    const ga = validGa(raw);
    if (!ga || seenAddr.has(ga)) return;
    seenAddr.add(ga);
    addresses.push(ga);
  };
  for (const gaCfg of Object.values(config.addresses)) {
    addAddr(gaCfg.write);
    addAddr(gaCfg.state);
    for (const p of gaCfg.passive ?? []) addAddr(p);
  }

  const writeOf = (key: string): string | null => validGa(config.addresses[key]?.write);
  const stateOf = (key: string): string | null => validGa(config.addresses[key]?.state);
  const uniqueIds: string[] = [];
  const addUid = (uid: string | null) => {
    if (uid && !uniqueIds.includes(uid)) uniqueIds.push(uid);
  };

  let usesSetpointShift = false;
  const platform = config.platform.trim().toLowerCase();

  switch (platform) {
    case 'light': {
      addUid(writeOf('ga_switch') ?? writeOf('ga_brightness'));
      break;
    }
    case 'switch': {
      addUid(writeOf('ga_switch'));
      break;
    }
    case 'cover': {
      const upDown = writeOf('ga_up_down');
      const pos = writeOf('ga_position_set');
      if (upDown || pos) addUid(`${upDown ?? 'None'}_${pos ?? 'None'}`);
      break;
    }
    case 'climate': {
      const temp = stateOf('ga_temperature_current') ?? writeOf('ga_temperature_current');
      const targetState = stateOf('ga_temperature_target');
      const targetWrite = writeOf('ga_temperature_target');
      const shiftWrite = writeOf('ga_setpoint_shift');
      if (shiftWrite && !targetWrite) usesSetpointShift = true;
      if (temp || targetState || targetWrite || shiftWrite) {
        addUid(`${temp ?? 'None'}_${targetState ?? 'None'}_${targetWrite ?? 'None'}_${shiftWrite ?? 'None'}`);
      }
      break;
    }
    case 'binary_sensor':
    case 'sensor': {
      addUid(stateOf('ga_sensor') ?? writeOf('ga_sensor'));
      break;
    }
    case 'scene': {
      const ga = writeOf('ga_scene');
      if (ga && config.sceneNumber != null) addUid(`${ga}_${config.sceneNumber}`);
      break;
    }
    case 'button': {
      const ga = writeOf('ga_send');
      if (ga && config.buttonPayload) addUid(`${ga}_${config.buttonPayload}`);
      break;
    }
    default:
      break;
  }

  return {
    uniqueIds,
    addresses,
    usesSetpointShift,
    ...(config.setpointShiftStep != null ? { setpointShiftStep: config.setpointShiftStep } : {}),
    ...(config.setpointShiftMin != null ? { setpointShiftMin: config.setpointShiftMin } : {}),
    ...(config.setpointShiftMax != null ? { setpointShiftMax: config.setpointShiftMax } : {}),
  };
}

/**
 * Determines whether Home Assistant drove a matched KNX climate entity by absolute setpoint (`'setpoint'`)
 * or by setpoint shift (`'shift'`), based strictly on the matched HA unique id shape (`_None` vs `_<shift>`)
 * or UI-created entity config (`ga_setpoint_shift` vs `ga_temperature_target.write`). Returns null if unclear.
 */
export function knxClimateControlModeFromHa(
  haUniqueId: string | null | undefined,
  uiConfig?: HouseHaKnxUiEntityConfig | null,
): 'setpoint' | 'shift' | null {
  if (uiConfig && uiConfig.platform.trim().toLowerCase() === 'climate') {
    const shiftWrite = validGa(uiConfig.addresses.ga_setpoint_shift?.write);
    if (shiftWrite) return 'shift';
    const targetWrite = validGa(uiConfig.addresses.ga_temperature_target?.write);
    if (targetWrite) return 'setpoint';
    return null;
  }
  const uid = haUniqueId?.trim() ?? '';
  if (!uid) return null;
  const parts = uid.split('_');
  if (parts.length !== 4) return null;
  const writePart = parts[2];
  const shiftPart = parts[3];
  if (shiftPart && isGroupAddress(shiftPart)) return 'shift';
  if (shiftPart === 'None' && writePart && isGroupAddress(writePart)) return 'setpoint';
  return null;
}

export interface MatchHaEntitiesOptions {
  /** Group-address configs read from HA `knx/get_entity_config` for UI-created KNX entities, keyed by `entity_id`. */
  knxUiConfigs?: Readonly<Record<string, HouseHaKnxUiEntityConfig>>;
}

export function matchHaEntitiesByUniqueId(
  haDevices: readonly EntityMatchHaDevice[],
  nativeDevices: readonly EntityMatchNativeDevice[],
  options?: MatchHaEntitiesOptions,
): EntityMatchResult {
  const byUid = new Map<string, { native: EntityMatchNativeDevice; cap: NativeCapabilityMatchInput }[]>();
  const heldTokens = new Set<string>();
  for (const native of nativeDevices) {
    for (const token of extractNativeDeviceIdentifiers({
      ...native,
      identifiers: native.identifiers ?? null,
    }).tokens.keys())
      heldTokens.add(token);
    for (const cap of native.capabilities)
      for (const raw of cap.haUniqueIds ?? []) {
        const uid = lowerOrNull(raw);
        if (!uid) continue;
        const list = byUid.get(uid) ?? [];
        list.push({ native, cap });
        byUid.set(uid, list);
      }
  }

  interface Claim {
    dev: EntityMatchHaDevice;
    cap: HaCapabilityMatchInput;
    native: EntityMatchNativeDevice;
    natCap: NativeCapabilityMatchInput;
    uid: string;
  }
  const claims: Claim[] = [];
  const unclear: EntityUnclear[] = [];
  const stayingByDevice = new Map<HouseDeviceId, EntityStaying[]>();
  const unclearStaying = new Map<HouseDeviceId, EntityStaying[]>();
  const stayingOf = (
    dev: EntityMatchHaDevice,
    cap: HaCapabilityMatchInput,
    reason: HouseMoveStayingReason,
  ): EntityStaying => ({
    deviceId: dev.deviceId,
    capabilityId: cap.id,
    name: cap.name,
    entityId: cap.entityId,
    kind: cap.kind,
    reason,
  });
  // Named twice: as what stops the move, and as what stays, so the preview's counts add up.
  const unclearOf = (dev: EntityMatchHaDevice, cap: HaCapabilityMatchInput): EntityUnclear => {
    unclearStaying.set(dev.deviceId, [
      ...(unclearStaying.get(dev.deviceId) ?? []),
      stayingOf(dev, cap, 'unclear'),
    ]);
    return {
      deviceId: dev.deviceId,
      deviceName: dev.deviceName,
      capabilityId: cap.id,
      capabilityName: cap.name,
      entityId: cap.entityId,
    };
  };

  const knxUiConfigs = options?.knxUiConfigs;

  for (const dev of haDevices) {
    for (const cap of dev.capabilities) {
      const rawUid = lowerOrNull(cap.meta.haUniqueId);
      const uiConfig =
        knxHaUniqueIdShape(cap.meta.haUniqueId).kind === 'made_in_ha_ui' && cap.entityId && knxUiConfigs
          ? knxUiConfigs[cap.entityId]
          : undefined;
      const uiInfo = uiConfig ? knxUiEntityToMatchInfo(uiConfig) : null;

      const candidateUids: string[] = [];
      if (uiInfo) {
        for (const u of uiInfo.uniqueIds) {
          const lower = lowerOrNull(u);
          if (lower && !candidateUids.includes(lower)) candidateUids.push(lower);
        }
      } else if (rawUid) {
        candidateUids.push(rawUid);
      }

      const hits: { native: EntityMatchNativeDevice; cap: NativeCapabilityMatchInput; matchedUid: string }[] =
        [];
      const seenHit = new Set<string>();
      for (const uid of candidateUids) {
        for (const h of byUid.get(uid) ?? []) {
          const hitKey = `${h.native.nativeSourceId}\u0000${h.native.deviceKey}\u0000${h.cap.key}`;
          if (seenHit.has(hitKey)) continue;
          seenHit.add(hitKey);
          hits.push({ ...h, matchedUid: uid });
        }
      }

      const sameKind = hits.filter((h) => h.cap.kind === cap.kind);
      const [only] = sameKind;
      if (only && sameKind.length === 1) {
        claims.push({ dev, cap, native: only.native, natCap: only.cap, uid: only.matchedUid });
        continue;
      }
      if (sameKind.length > 1) {
        unclear.push(unclearOf(dev, cap));
        continue;
      }
      const list = stayingByDevice.get(dev.deviceId) ?? [];
      const reason = stayingReason(
        dev,
        cap,
        hits.length > 0,
        heldTokens,
        nativeDevices[0]?.nativeIntegration,
        uiInfo,
      );
      list.push(stayingOf(dev, cap, reason));
      stayingByDevice.set(dev.deviceId, list);
    }
  }

  // One native capability, one Home Assistant entity: two naming the same one can't both be it.
  const claimants = new Map<string, Claim[]>();
  for (const c of claims) {
    const key = `${c.native.nativeSourceId}\u0000${c.native.deviceKey}\u0000${c.natCap.key}`;
    const list = claimants.get(key) ?? [];
    list.push(c);
    claimants.set(key, list);
  }
  const kept: Claim[] = [];
  for (const list of claimants.values()) {
    if (list.length === 1) kept.push(...list);
    else for (const c of list) unclear.push(unclearOf(c.dev, c.cap));
  }

  const devices: EntityDeviceMatch[] = [];
  const staying: EntityStaying[] = [];
  for (const dev of haDevices) {
    const mine = kept.filter((c) => c.dev.deviceId === dev.deviceId);
    const natives = new Map(
      mine.map((c) => [`${c.native.nativeSourceId}\u0000${c.native.deviceKey}`, c.native]),
    );
    if (natives.size === 0) {
      devices.push({
        deviceId: dev.deviceId,
        status: 'unmatched',
        native: null,
        pairs: [],
        proofs: [],
        candidateKeys: [],
      });
      staying.push(...(stayingByDevice.get(dev.deviceId) ?? []), ...(unclearStaying.get(dev.deviceId) ?? []));
      continue;
    }
    const candidateKeys = [...natives.values()].map((n) => n.deviceKey).sort();
    const [native] = natives.values();
    // Half a Home Assistant device on Whombat and half on Home Assistant would split one thing the person knows as
    // one: it stays whole, and every entity of it is named.
    const unpaired = [
      ...(stayingByDevice.get(dev.deviceId) ?? []),
      ...(unclearStaying.get(dev.deviceId) ?? []),
    ];
    if (natives.size === 1 && unpaired.length > 0) {
      devices.push({
        deviceId: dev.deviceId,
        status: 'unmatched',
        native: null,
        pairs: [],
        proofs: [],
        candidateKeys,
      });
      staying.push(...unpaired, ...mine.map((c) => stayingOf(dev, c.cap, 'with_its_device')));
      continue;
    }
    if (natives.size > 1 || !native) {
      // It can't follow one native device: all of it stays, the paired entities as unclear as the device.
      staying.push(...unpaired, ...mine.map((c) => stayingOf(dev, c.cap, 'unclear')));
      devices.push({
        deviceId: dev.deviceId,
        status: 'ambiguous',
        native: null,
        pairs: [],
        proofs: [],
        candidateKeys,
      });
      continue;
    }
    const order = new Map(dev.capabilities.map((c, i) => [c.id, i]));
    mine.sort((a, b) => (order.get(a.cap.id) ?? 0) - (order.get(b.cap.id) ?? 0));
    devices.push({
      deviceId: dev.deviceId,
      status: 'matched',
      native,
      pairs: mine.map((c) => ({
        haCapabilityId: c.cap.id,
        haExternalId: c.cap.externalId,
        haEntityId: c.cap.entityId,
        haName: c.cap.name,
        nativeCapabilityKey: c.natCap.key,
        nativeExternalId: encodeNativeCapabilityId(native.deviceKey, c.natCap.key),
        nativeName: c.natCap.name,
        kind: c.cap.kind,
        deviceClass: lowerOrNull(c.natCap.meta.deviceClass) ?? lowerOrNull(c.cap.meta.deviceClass),
        unit: c.natCap.meta.unit ?? c.cap.meta.unit ?? null,
      })),
      proofs: mine.map((c) => ({
        kind: 'integration_uid' as const,
        value: `${native.nativeIntegration}:${c.uid}`.slice(0, 200),
      })),
      candidateKeys,
    });
  }
  return { devices, staying, unclear };
}

function stayingReason(
  dev: EntityMatchHaDevice,
  cap: HaCapabilityMatchInput,
  idKnown: boolean,
  heldTokens: ReadonlySet<string>,
  integration: HouseIntegrationId | undefined,
  uiInfo: KnxUiEntityMatchInfo | null,
): HouseMoveStayingReason {
  if (dev.haConnection) return 'ha_connection';
  // The native side has this very id, for another kind of thing.
  if (idKnown) return 'read_differently';
  const isHeld = (ga: string) => heldTokens.has(`integration_uid:${integration ?? 'knx'}:${ga}`);
  if (uiInfo) {
    if (!uiInfo.addresses.some(isHeld)) return 'not_in_project';
    if (cap.kind !== 'climate') return 'read_differently';
    if (uiInfo.usesSetpointShift) return 'setpoint_shift';
    return 'setpoint_differs';
  }
  const shape = knxHaUniqueIdShape(cap.meta.haUniqueId);
  if (shape.kind === 'made_in_ha_ui') return 'made_in_ha_ui';
  if (shape.kind === 'ha_connection') return 'ha_connection';
  if (shape.kind === 'own') return 'own_unique_id';
  // A native device uses one of its addresses, in another way than Home Assistant does.
  if (!shape.addresses.some(isHeld)) return 'not_in_project';
  if (cap.kind !== 'climate') return 'read_differently';
  // Home Assistant's climate id ends in its setpoint shift address, or `None`.
  const shift = cap.meta.haUniqueId?.trim().split('_')[3];
  if (shift && isGroupAddress(shift)) return 'setpoint_shift';
  return 'setpoint_differs';
}

/** A moved device's place on its native device: the one under the native device's own key, or one of its parts. */
export interface NativeDeviceRole {
  /** True for the House device that keeps the native device's own key and takes what no other one pairs with. */
  main: boolean;
  /** The House device's `externalId` once moved: the native key, or a part's native capability id. */
  externalId: string;
  /** Every moving device on the same native device, the main one first. */
  group: HouseDeviceId[];
}

type RolePlan = Pick<
  HouseMoveDevicePlan,
  'deviceId' | 'deviceName' | 'nativeSourceId' | 'nativeDeviceKey' | 'matchedCapabilities'
>;

/**
 * Where each moving House device goes on its native device. One per native device takes its key: one with a control
 * before one with only readings (the lamp, not its reading), then by name and id. Each other one is a part, under the
 * native id of the first capability it holds.
 */
export function nativeDeviceRoles(plans: readonly RolePlan[]): Map<HouseDeviceId, NativeDeviceRole> {
  const groups = new Map<string, RolePlan[]>();
  for (const p of plans) {
    const key = `${p.nativeSourceId}\u0000${p.nativeDeviceKey}`;
    const list = groups.get(key) ?? [];
    list.push(p);
    groups.set(key, list);
  }
  const hasControl = (p: RolePlan) => p.matchedCapabilities.some((m) => !READING_KINDS.has(m.kind));
  const out = new Map<HouseDeviceId, NativeDeviceRole>();
  for (const list of groups.values()) {
    const sorted = [...list].sort(
      (a, b) =>
        Number(hasControl(b)) - Number(hasControl(a)) ||
        a.deviceName.localeCompare(b.deviceName) ||
        a.deviceId.localeCompare(b.deviceId),
    );
    const group = sorted.map((p) => p.deviceId);
    for (const [i, p] of sorted.entries()) {
      const main = i === 0;
      // A part holds at least the capability it pairs with; one without (no plan makes one) keeps its own id apart.
      const held = p.matchedCapabilities[0]?.nativeCapabilityKey ?? `~${p.deviceId}`;
      out.set(p.deviceId, {
        main,
        externalId: main ? p.nativeDeviceKey : encodeNativeCapabilityId(p.nativeDeviceKey, held),
        group,
      });
    }
  }
  return out;
}

/** Whether a native House device row is a part of a native device (its `externalId` names one of its capabilities). */
export function isNativePart(row: { externalId: string; deviceExternalId: string | null }): boolean {
  if (!row.deviceExternalId || row.externalId === row.deviceExternalId) return false;
  return decodeNativeCapabilityId(row.externalId)?.deviceKey === row.deviceExternalId;
}
