/**
 * Context and lookup index types for the pure Home Assistant -> Whombat House automation translator.
 */
import type { HouseClimateLimits, HouseTempUnit } from '../../domain/house.js';
import type {
  HouseHaChange,
  HouseHaImportRecord,
  HouseHaItemKind,
  HouseHaMigrationSnapshot,
  HouseHaPlainSummary,
  HouseHaProposalStatus,
  HouseHaReason,
} from '../../domain/house-ha-automations.js';
import type { HouseDeviceId, HouseGroupId, HouseRoomId, HouseSceneId } from '../../ids.js';
import type { HouseAllowlistLookup } from '../automations/allowlist.js';
import type {
  HouseAutomationCapabilityInfo,
  HouseAutomationProgram,
  HouseHelperDefinition,
  HouseHelperId,
  HouseHelperState,
  HouseSceneDefinition,
  HouseSceneTargetAction,
  HouseSequenceDefinition,
  HouseSequenceId,
} from '../automations/model.js';

export interface HouseHaRoomMapping {
  id: HouseRoomId;
  groupId: HouseGroupId;
  name: string;
  externalAreaId: string | null;
}

export interface HouseHaGroupMapping {
  id: HouseGroupId;
  name: string;
  externalFloorId: string | null;
}

export interface HouseHaPersonMapping {
  haUserId: string;
  haPersonEntityId: string | null;
  haName: string;
  principalId: string | null;
  principalName?: string | null;
  confirmed: boolean;
}

/**
 * A house device and the Home Assistant device it is. One device may be listed more than once: Whombat's alarm stands
 * in for every alarm panel the owner moved onto it, each on its own Home Assistant device.
 */
export interface HouseHaDeviceMapping {
  deviceId: HouseDeviceId;
  roomId: HouseRoomId | null;
  deviceExternalId: string | null;
  entityId: string | null;
  originHaDeviceId?: string | null;
  originHaExternalId?: string | null;
  originHaEntityIds?: readonly string[] | null;
}

export type HouseHaCapabilityInfo = HouseAutomationCapabilityInfo & {
  originHaEntityId?: string | null;
};

export interface HouseHaTranslationContext {
  capabilities: readonly HouseHaCapabilityInfo[];
  devices?: readonly HouseHaDeviceMapping[];
  rooms: readonly HouseHaRoomMapping[];
  groups: readonly HouseHaGroupMapping[];
  people: readonly HouseHaPersonMapping[];
  houseClimateLimits: HouseClimateLimits | null;
  houseTempUnit: HouseTempUnit;
  timeZone: string;
  /** Injected epoch ms for deterministic initial helper states (no ambient Date.now()). */
  nowMs: number;
  /** Already-imported items so helpers/sequences/scenes keep their persisted Whombat ids. */
  existingImports?: readonly HouseHaImportRecord[];
  /** Optional custom id allocator when generating new Whombat ids (e.g. during import commit). */
  allocateId?: (kind: HouseHaItemKind, haEntityId: string) => string;
  /** Snapshot metadata for indirect label/area/name lookups when resolving targets. */
  snapshotMeta?: Pick<
    HouseHaMigrationSnapshot,
    | 'areaNames'
    | 'areaFloorIds'
    | 'areaLabels'
    | 'entityNames'
    | 'entityAreaIds'
    | 'entityLabels'
    | 'deviceLabels'
    | 'entityRegistryIds'
  > &
    Partial<Pick<HouseHaMigrationSnapshot, 'missingParts'>>;
  /** True when the runtime stores Whombat scenes in `house_scenes` directly (false flags pending wiring). */
  runtimeSupportsScenes?: boolean;
}

export interface TranslatedHaHelper {
  kind: 'helper';
  haEntityId: string;
  haSourceId: string | null;
  name: string;
  status: HouseHaProposalStatus;
  changes: HouseHaChange[];
  reasons: HouseHaReason[];
  definition: HouseHelperDefinition | null;
  initialState: HouseHelperState | null;
  /** When a 2-option `input_select` became a `mode` helper, maps option text -> boolean. */
  selectOptionMap: { off: string; on: string; first: string } | null;
  summary: HouseHaPlainSummary;
}

export interface TranslatedHaScene {
  kind: 'scene';
  haEntityId: string;
  haSourceId: string | null;
  name: string;
  configReadable: boolean;
  status: HouseHaProposalStatus;
  changes: HouseHaChange[];
  reasons: HouseHaReason[];
  scene: HouseSceneDefinition | null;
  /** Allowed lock actions split out of the HA scene: Whombat scenes omit locks, so calling automations lock them as steps. */
  automationLockSteps?: HouseSceneTargetAction[];
  summary: HouseHaPlainSummary;
}

export interface TranslatedHaScript {
  kind: 'script';
  haEntityId: string;
  haSourceId: string | null;
  name: string;
  configReadable: boolean;
  sourceMode: string | null;
  status: HouseHaProposalStatus;
  changes: HouseHaChange[];
  reasons: HouseHaReason[];
  sequence: HouseSequenceDefinition | null;
  dependencies: { kind: HouseHaItemKind; haEntityId: string }[];
  summary: HouseHaPlainSummary;
}

export interface TranslatedHaAutomation {
  kind: 'automation';
  haEntityId: string;
  haSourceId: string | null;
  name: string;
  haEnabled: boolean;
  configReadable: boolean;
  sourceMode: string | null;
  status: HouseHaProposalStatus;
  changes: HouseHaChange[];
  reasons: HouseHaReason[];
  program: HouseAutomationProgram | null;
  dependencies: { kind: HouseHaItemKind; haEntityId: string }[];
  summary: HouseHaPlainSummary;
}

export interface TranslatedHaBundle {
  helpers: TranslatedHaHelper[];
  scenes: TranslatedHaScene[];
  scripts: TranslatedHaScript[];
  automations: TranslatedHaAutomation[];
  helperByEntityId: Map<string, TranslatedHaHelper>;
  sceneByEntityId: Map<string, TranslatedHaScene>;
  scriptByEntityId: Map<string, TranslatedHaScript>;
  automationByEntityId: Map<string, TranslatedHaAutomation>;
}

/** Precomputed lookup index built once per house snapshot translation. */
export interface HouseHaLookupIndex {
  ctx: HouseHaTranslationContext;
  byKey: Map<string, HouseAutomationCapabilityInfo>;
  byEntityId: Map<string, HouseAutomationCapabilityInfo>;
  byHaDeviceId: Map<string, HouseAutomationCapabilityInfo[]>;
  byRoomId: Map<HouseRoomId, HouseAutomationCapabilityInfo[]>;
  roomByAreaId: Map<string, HouseHaRoomMapping>;
  roomById: Map<HouseRoomId, HouseHaRoomMapping>;
  groupByFloorId: Map<string, HouseHaGroupMapping>;
  roomsByGroupId: Map<HouseGroupId, HouseHaRoomMapping[]>;
  personByEntityId: Map<string, { principalId: string; name: string }>;
  personById: Map<string, string>;
  helperByEntityId: Map<string, TranslatedHaHelper>;
  helperById: Map<HouseHelperId, TranslatedHaHelper>;
  sceneByEntityId: Map<string, TranslatedHaScene>;
  sceneById: Map<HouseSceneId, TranslatedHaScene>;
  scriptByEntityId: Map<string, TranslatedHaScript>;
  scriptById: Map<HouseSequenceId, TranslatedHaScript>;
  allowlistLookup: HouseAllowlistLookup;
}

export function capabilityLookupKey(deviceId: string, capabilityId: string): string {
  return `${deviceId}:${capabilityId}`;
}

function entityIdMatchesCapabilityKind(
  entityId: string,
  kind: HouseAutomationCapabilityInfo['kind'],
): boolean {
  const dot = entityId.indexOf('.');
  if (dot <= 0) return false;
  const dom = entityId.slice(0, dot).toLowerCase();
  if (dom === 'binary_sensor') return kind === 'binary';
  if (dom === 'media_player') return kind === 'media';
  if (dom === 'alarm_control_panel') return kind === 'alarm';
  return dom === kind;
}

export function buildHouseHaLookupIndex(ctx: HouseHaTranslationContext): HouseHaLookupIndex {
  const byKey = new Map<string, HouseAutomationCapabilityInfo>();
  const byEntityId = new Map<string, HouseAutomationCapabilityInfo>();
  const byHaDeviceId = new Map<string, HouseAutomationCapabilityInfo[]>();
  const byRoomId = new Map<HouseRoomId, HouseAutomationCapabilityInfo[]>();
  const roomByAreaId = new Map<string, HouseHaRoomMapping>();
  const roomById = new Map<HouseRoomId, HouseHaRoomMapping>();
  const groupByFloorId = new Map<string, HouseHaGroupMapping>();
  const roomsByGroupId = new Map<HouseGroupId, HouseHaRoomMapping[]>();
  const personByEntityId = new Map<string, { principalId: string; name: string }>();
  const personById = new Map<string, string>();

  const deviceMetasById = new Map<string, HouseHaDeviceMapping[]>();
  for (const d of ctx.devices ?? []) {
    const list = deviceMetasById.get(d.deviceId);
    if (list) list.push(d);
    else deviceMetasById.set(d.deviceId, [d]);
  }

  for (const g of ctx.groups) {
    if (g.externalFloorId) groupByFloorId.set(g.externalFloorId, g);
  }
  for (const r of ctx.rooms) {
    roomById.set(r.id, r);
    if (r.externalAreaId) roomByAreaId.set(r.externalAreaId, r);
    let list = roomsByGroupId.get(r.groupId);
    if (!list) {
      list = [];
      roomsByGroupId.set(r.groupId, list);
    }
    list.push(r);
  }

  const roomIdByName = new Map<string, HouseRoomId>();
  for (const r of ctx.rooms) roomIdByName.set(r.name.toLowerCase(), r.id);

  const putEntity = (rawEid: string | null | undefined, cap: HouseAutomationCapabilityInfo) => {
    if (!rawEid) return;
    const lower = rawEid.trim().toLowerCase();
    if (!lower) return;
    // Prefer a moved non-HA device over an HA bridge row if both still carry the same entity id.
    const prev = byEntityId.get(lower);
    if (!prev || (prev.engine === 'homeassistant' && cap.engine !== 'homeassistant')) {
      byEntityId.set(lower, cap);
    }
  };

  const addHaDeviceCap = (rawDevId: string | null | undefined, cap: HouseAutomationCapabilityInfo) => {
    const devId = rawDevId?.trim();
    if (!devId) return;
    let list = byHaDeviceId.get(devId);
    if (!list) {
      list = [];
      byHaDeviceId.set(devId, list);
    }
    // If a moved non-HA device took over this HA device id, keep its capabilities instead of stale HA bridge copies.
    if (cap.engine !== 'homeassistant' && list.some((c) => c.engine === 'homeassistant')) {
      const next = list.filter((c) => c.engine !== 'homeassistant');
      byHaDeviceId.set(devId, next);
      list = next;
    } else if (cap.engine === 'homeassistant' && list.some((c) => c.engine !== 'homeassistant')) {
      return;
    }
    if (!list.some((c) => c.deviceId === cap.deviceId && c.capabilityId === cap.capabilityId)) {
      list.push(cap);
    }
  };

  const capsByDeviceId = new Map<string, HouseHaCapabilityInfo[]>();

  for (const cap of ctx.capabilities) {
    byKey.set(capabilityLookupKey(cap.deviceId, cap.capabilityId), cap);
    putEntity(cap.entityId, cap);
    putEntity(cap.originHaEntityId, cap);
    let devCaps = capsByDeviceId.get(cap.deviceId);
    if (!devCaps) {
      devCaps = [];
      capsByDeviceId.set(cap.deviceId, devCaps);
    }
    devCaps.push(cap);

    const devMetas = deviceMetasById.get(cap.deviceId) ?? [];
    for (const devMeta of devMetas) {
      addHaDeviceCap(devMeta.deviceExternalId, cap);
      addHaDeviceCap(devMeta.originHaDeviceId, cap);
      addHaDeviceCap(devMeta.originHaExternalId, cap);
    }
    const rid =
      devMetas[0]?.roomId ?? (cap.roomName ? (roomIdByName.get(cap.roomName.toLowerCase()) ?? null) : null);
    if (rid) {
      let list = byRoomId.get(rid);
      if (!list) {
        list = [];
        byRoomId.set(rid, list);
      }
      list.push(cap);
    }
  }

  // Fallback for device-level `originHaEntityIds` when a moved capability did not record its own `originHaEntityId`:
  // skip controls that already own an HA entity id, and map only when the device has both exactly one not-yet-mapped
  // old HA entity id of that kind AND exactly one unowned control of that kind (so a child-lock or second relay
  // entity never maps onto a plug's power switch or the surviving relay).
  for (const [deviceId, devMetas] of deviceMetasById) {
    const origins = devMetas.flatMap((m) => m.originHaEntityIds ?? []);
    if (!origins.length) continue;
    const devCaps = capsByDeviceId.get(deviceId) ?? [];
    const unownedCaps = devCaps.filter((c) => !c.originHaEntityId?.trim() && !c.entityId?.trim());
    if (unownedCaps.length === 0) continue;

    const unmappedOrigins: string[] = [];
    const seenOrigins = new Set<string>();
    for (const rawEid of origins) {
      const lower = rawEid.trim().toLowerCase();
      if (!lower || seenOrigins.has(lower)) continue;
      seenOrigins.add(lower);
      const existing = byEntityId.get(lower);
      if (existing && existing.engine !== 'homeassistant') continue;
      unmappedOrigins.push(lower);
    }

    for (const lower of unmappedOrigins) {
      const matchingCaps = unownedCaps.filter((c) => entityIdMatchesCapabilityKind(lower, c.kind));
      if (matchingCaps.length !== 1 || !matchingCaps[0]) continue;
      const candidate = matchingCaps[0];
      const matchingOrigins = unmappedOrigins.filter((eid) =>
        entityIdMatchesCapabilityKind(eid, candidate.kind),
      );
      if (matchingOrigins.length === 1) {
        putEntity(lower, candidate);
      }
    }
  }

  for (const p of ctx.people) {
    if (!p.confirmed || !p.principalId) continue;
    const displayName = (p.principalName?.trim() || p.haName).slice(0, 120);
    personById.set(p.principalId, displayName);
    if (p.haPersonEntityId) {
      personByEntityId.set(p.haPersonEntityId.trim().toLowerCase(), {
        principalId: p.principalId,
        name: displayName,
      });
    }
  }

  const helperByEntityId = new Map<string, TranslatedHaHelper>();
  const helperById = new Map<HouseHelperId, TranslatedHaHelper>();
  const sceneByEntityId = new Map<string, TranslatedHaScene>();
  const sceneById = new Map<HouseSceneId, TranslatedHaScene>();
  const scriptByEntityId = new Map<string, TranslatedHaScript>();
  const scriptById = new Map<HouseSequenceId, TranslatedHaScript>();

  const allowlistLookup: HouseAllowlistLookup = {
    getCapability: (deviceId, capabilityId) => byKey.get(capabilityLookupKey(deviceId, capabilityId)),
    getHelper: (helperId) => helperById.get(helperId)?.definition ?? undefined,
    getScene: (sceneId) => sceneById.get(sceneId)?.scene ?? undefined,
    getSequence: (sequenceId) => scriptById.get(sequenceId)?.sequence ?? undefined,
    houseClimateLimits: ctx.houseClimateLimits,
    houseTempUnit: ctx.houseTempUnit,
  };

  return {
    ctx,
    byKey,
    byEntityId,
    byHaDeviceId,
    byRoomId,
    roomByAreaId,
    roomById,
    groupByFloorId,
    roomsByGroupId,
    personByEntityId,
    personById,
    helperByEntityId,
    helperById,
    sceneByEntityId,
    sceneById,
    scriptByEntityId,
    scriptById,
    allowlistLookup,
  };
}
