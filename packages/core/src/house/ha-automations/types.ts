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
}

export interface HouseHaTranslationContext {
  capabilities: readonly HouseAutomationCapabilityInfo[];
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

  for (const cap of ctx.capabilities) {
    byKey.set(capabilityLookupKey(cap.deviceId, cap.capabilityId), cap);
    if (cap.entityId) {
      const lower = cap.entityId.trim().toLowerCase();
      // Prefer a moved non-HA device over an HA bridge row if both still carry the same entity id.
      const prev = byEntityId.get(lower);
      if (!prev || (prev.engine === 'homeassistant' && cap.engine !== 'homeassistant')) {
        byEntityId.set(lower, cap);
      }
    }
    const devMetas = deviceMetasById.get(cap.deviceId) ?? [];
    for (const devMeta of devMetas) {
      if (!devMeta.deviceExternalId) continue;
      let list = byHaDeviceId.get(devMeta.deviceExternalId);
      if (!list) {
        list = [];
        byHaDeviceId.set(devMeta.deviceExternalId, list);
      }
      // A capability listed under several entity ids (Whombat's alarm, once per panel) is on each device once.
      if (!list.some((c) => c.deviceId === cap.deviceId && c.capabilityId === cap.capabilityId))
        list.push(cap);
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
