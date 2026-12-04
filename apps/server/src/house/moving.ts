/**
 * Orchestrators for moving devices off Home Assistant onto Whombat's native integrations
 * (session minor 57, owner only):
 * - Strict hardware/protocol matching (`house.move.matches` and `moveOffer` on device detail/inventory)
 * - Preview with capability diffs, HA `search/related` + indirect targets, and Whombat dependants
 * - Four-step durable move flow (`prepare`, `switch`, `check`, `confirm`) + `rollback` ("Move back")
 * - Replacement-automation hook (`notifyHaAutomationReplacementOn` / `Off`) and owner-confirmed HA
 *   automation turn-off (`automation.turn_off` with held admin token or manual fallback)
 */
import {
  appleHomeBridgesForEntities,
  findIndirectTargetsInSnapshot,
  type HaDeviceMatchCandidate,
  type HouseDeviceMoveOffer,
  type HouseHaAutomationHandoff,
  type HouseInventoryRelatedRef,
  type HouseInventoryStoredSnapshot,
  type HouseMoveBlock,
  type HouseMoveCheckResult,
  type HouseMoveDependants,
  type HouseMoveDevicePlan,
  type HouseMoveIntegrationId,
  type HouseMoveListResponse,
  type HouseMoveMatchesResponse,
  type HouseMoveMatchItem,
  type HouseMovePrepareBody,
  type HouseMovePreview,
  type HouseMoveRecord,
  type HouseMoveScope,
  type HouseServiceNativeDevice,
  integrationMoveScope,
  mapHaDomainToMoveIntegration,
  matchDeviceCapabilities,
  matchHaAndNativeDevices,
  type NativeDeviceMatchCandidate,
} from '@whombat/core';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { BurrowAccess } from '../auth/request';
import { smartHomePrincipal } from '../automations/home-triggers';
import {
  catalogConnections,
  houseCapabilities,
  houseDevices,
  houseForYou,
  houseHaAutomationHandoffs,
  houseInventories,
  houseMoves,
  houseRooms,
  houseSources,
  houses,
  screens,
} from '../db/schema/index';
import { ApiError, notFound } from '../lib/errors';
import { ok } from '../routes/define';
import type { Services } from '../services';
import { protocolKnowsHouseMoving, protocolKnowsHouseProtect, requireHouseOwner } from './access';
import { houseInventoryPruneTokens } from './commands-inventory';
import {
  ACTIVE_MOVE_STATES,
  formatHouseMoveRecord,
  houseMoveCheck,
  houseMoveConfirm,
  houseMoveHaAutomationHandoffSet,
  houseMoveHaAutomationTurnOffRecord,
  houseMovePrepare,
  houseMoveRollback,
  houseMoveSwitch,
} from './commands-moving';
import { registerHouseHaReplacementListener } from './ha-automations-hook';
import {
  type EntityMatches,
  entityCapabilityMatch,
  entityIntegrations,
  entityPreview,
  matchEntitiesForHouse,
  movedNativeBlocks,
  movedNativeHolders,
} from './move-entities';
import { houseMoveGatesFor } from './move-gates';
import { importMovedDevicesHistory } from './move-history';

export {
  type HouseMoveGates,
  registerHouseAppleHomeBridgeReady,
  registerHouseAutomationsReady,
  setHouseMoveGatesForTest,
} from './move-gates';

import { type SwitchOffHaInHaOutcome, switchOffHaAutomationInHa } from './ha-automations-reader';
import { openInventoryAdminToken, readHaRelatedMany, relatedItemKey, relatedItemOf } from './ha-inventory';
import {
  droppedCapabilitiesOf,
  haAnsweringDeviceIdsFor,
  leftoverBlocks,
  movedCapability,
  moveRewriteTargets,
  olderAutomationPlans,
  olderAutomationRewrites,
} from './move-plan';
import { houseServiceFor } from './service';

// ---------------------------------------------------------------------------------------------------------------
// Internal helpers: house, sources, held admin token, live native devices, strict matches
// ---------------------------------------------------------------------------------------------------------------

async function loadHouseId(
  services: Services,
  burrowId: string,
): Promise<{
  id: string;
  climateLimits: (typeof houses.$inferSelect)['climateLimits'];
  temperatureUnit: (typeof houses.$inferSelect)['temperatureUnit'];
}> {
  const [house] = await services.db
    .select({
      id: houses.id,
      climateLimits: houses.climateLimits,
      temperatureUnit: houses.temperatureUnit,
    })
    .from(houses)
    .where(eq(houses.burrowId, burrowId));
  if (!house) throw notFound('House');
  return house;
}

async function resolveHeldTokenForSource(
  services: Services,
  burrowId: string,
  houseId: string,
  haSourceId: string,
): Promise<{ active: boolean; token: string | null }> {
  const [invRow] = await services.db
    .select()
    .from(houseInventories)
    .where(and(eq(houseInventories.houseId, houseId), eq(houseInventories.sourceId, haSourceId)));
  if (!invRow?.adminTokenEnc) return { active: false, token: null };
  const now = services.clock();
  if (!invRow.adminTokenExpiresAt || invRow.adminTokenExpiresAt.getTime() <= now.getTime()) {
    if (services.schemaAccess !== 'read-only') {
      const actorId = await smartHomePrincipal.ensure(services, burrowId);
      await services.pipeline
        .commit(
          houseInventoryPruneTokens,
          { before: now.toISOString(), sourceId: haSourceId },
          { burrowId, actorId },
        )
        .catch(() => undefined);
    }
    return { active: false, token: null };
  }
  const unsealed = openInventoryAdminToken(services.custody, houseId, haSourceId, invRow.adminTokenEnc);
  return unsealed ? { active: true, token: unsealed } : { active: false, token: null };
}

function moveIntegrationOfSource(
  src: Pick<typeof houseSources.$inferSelect, 'engine' | 'nativeIntegration' | 'connectionId'>,
): HouseMoveIntegrationId | null {
  if (src.engine === 'native') return src.nativeIntegration ?? null;
  if (src.engine === 'protect' && src.connectionId) return 'unifi_protect';
  return null;
}

async function loadNativeDevicesForSources(
  services: Services,
  nativeSources: readonly (typeof houseSources.$inferSelect)[],
  refreshLive: boolean,
): Promise<Map<string, HouseServiceNativeDevice[]>> {
  const svc = houseServiceFor(services);
  const bySource = new Map<string, HouseServiceNativeDevice[]>();

  for (const src of nativeSources) {
    if (src.engine === 'protect') {
      if (!src.connectionId) {
        bySource.set(src.id, []);
        continue;
      }
      if (refreshLive) {
        const fresh = await svc.protect.fetchMoveDevices(src.id, src.connectionId);
        if (fresh) {
          bySource.set(src.id, fresh);
          continue;
        }
      }
      const cached = svc.protect.getCachedMoveDevices(src.id);
      if (cached.length > 0) {
        bySource.set(src.id, cached);
        continue;
      }
      const fresh = await svc.protect.fetchMoveDevices(src.id, src.connectionId);
      bySource.set(src.id, fresh ?? []);
      continue;
    }
    if (!src.nativeInstanceId) {
      bySource.set(src.id, []);
      continue;
    }
    if (refreshLive && svc.native.connected) {
      const fresh = await svc.native.fetchInstanceDevices(src.nativeInstanceId);
      if (fresh) {
        bySource.set(src.id, fresh.devices);
        continue;
      }
    }
    const cached = svc.native.getCachedDevices(src.nativeInstanceId);
    if (cached.length > 0) {
      bySource.set(src.id, cached);
      continue;
    }
    if (svc.native.connected) {
      const fresh = await svc.native.fetchInstanceDevices(src.nativeInstanceId);
      if (fresh) {
        bySource.set(src.id, fresh.devices);
        continue;
      }
    }
    bySource.set(src.id, []);
  }
  return bySource;
}

interface HouseMatchContext {
  matches: HouseMoveMatchItem[];
  offersByDeviceId: Map<string, HouseDeviceMoveOffer>;
  offersByHaDeviceId: Map<string, HouseDeviceMoveOffer>;
  nativeDevicesBySource: Map<string, HouseServiceNativeDevice[]>;
  snapshotByHaSource: Map<string, HouseInventoryStoredSnapshot | null>;
  haSources: (typeof houseSources.$inferSelect)[];
  nativeSources: (typeof houseSources.$inferSelect)[];
  haDeviceRows: (typeof houseDevices.$inferSelect)[];
  haCapRows: (typeof houseCapabilities.$inferSelect)[];
  activeMoveByDeviceId: Map<string, string>;
  /** The House move target integration each Home Assistant device's own integration stands for, when it has one. */
  haIntegrationByDeviceId: Map<string, HouseMoveIntegrationId>;
  /** The devices of integrations whose entities move one by one (KNX), matched by Home Assistant's unique ids. */
  entities: EntityMatches;
}

async function collectMatchesForHouse(
  services: Services,
  houseId: string,
  options: {
    haSourceId?: string;
    nativeSourceId?: string;
    refreshNative?: boolean;
    includeProtect?: boolean;
  } = {},
): Promise<HouseMatchContext> {
  const includeProtect = options.includeProtect ?? true;
  const [allSources, allDevices, allCaps, invRows, activeMoves] = await Promise.all([
    services.db.select().from(houseSources).where(eq(houseSources.houseId, houseId)),
    services.db
      .select()
      .from(houseDevices)
      .where(and(eq(houseDevices.houseId, houseId), isNull(houseDevices.goneAt))),
    services.db.select().from(houseCapabilities).where(eq(houseCapabilities.houseId, houseId)),
    services.db.select().from(houseInventories).where(eq(houseInventories.houseId, houseId)),
    services.db
      .select({ id: houseMoves.id, deviceIds: houseMoves.deviceIds })
      .from(houseMoves)
      .where(and(eq(houseMoves.houseId, houseId), inArray(houseMoves.state, [...ACTIVE_MOVE_STATES]))),
  ]);

  const haSources = allSources.filter(
    (s) => s.engine === 'homeassistant' && s.enabled && (!options.haSourceId || s.id === options.haSourceId),
  );
  const nativeSources = allSources.filter((s) => {
    if (!s.enabled) return false;
    if (options.nativeSourceId && s.id !== options.nativeSourceId) return false;
    if (s.engine === 'native') return Boolean(s.nativeIntegration);
    if (s.engine === 'protect') return includeProtect && Boolean(s.connectionId);
    return false;
  });

  const haSourceIds = new Set(haSources.map((s) => s.id));
  const haDeviceRows = allDevices.filter((d) => d.engine === 'homeassistant' && haSourceIds.has(d.sourceId));
  const haDeviceIdsSet = new Set(haDeviceRows.map((d) => d.id));
  const haCapRows = allCaps.filter((c) => haDeviceIdsSet.has(c.deviceId));

  const snapshotByHaSource = new Map<string, HouseInventoryStoredSnapshot | null>();
  for (const inv of invRows) {
    snapshotByHaSource.set(inv.sourceId, inv.snapshot ?? null);
  }

  // Enrich HA devices with inventory snapshot identifiers/connections/serial and integration domain when available.
  const invDevBySourceAndHaDevId = new Map<
    string,
    {
      domain: string;
      identifiers: [string, string][];
      connections: [string, string][];
      serialNumber: string | null;
    }
  >();
  for (const [srcId, snap] of snapshotByHaSource) {
    if (!snap) continue;
    for (const integ of snap.integrations) {
      for (const dev of integ.devices) {
        if (!dev.haDeviceId) continue;
        invDevBySourceAndHaDevId.set(`${srcId}\u0000${dev.haDeviceId}`, {
          domain: integ.domain,
          identifiers: dev.identifiers ?? [],
          connections: dev.connections ?? [],
          serialNumber: dev.serialNumber ?? null,
        });
      }
    }
  }

  const activeMoveByDeviceId = new Map<string, string>();
  for (const m of activeMoves) {
    for (const did of m.deviceIds) activeMoveByDeviceId.set(did, m.id);
  }

  const nativeDevicesBySource = await loadNativeDevicesForSources(
    services,
    nativeSources,
    options.refreshNative ?? false,
  );

  const nativeCandidates: NativeDeviceMatchCandidate[] = [];
  const nativeMetaBySourceAndKey = new Map<
    string,
    {
      source: typeof houseSources.$inferSelect;
      device: HouseServiceNativeDevice;
    }
  >();

  for (const nSrc of nativeSources) {
    const targetIntegration = moveIntegrationOfSource(nSrc);
    if (!targetIntegration) continue;
    const devs = nativeDevicesBySource.get(nSrc.id) ?? [];
    for (const dev of devs) {
      nativeCandidates.push({
        nativeSourceId: nSrc.id,
        nativeIntegration: targetIntegration,
        deviceKey: dev.key,
        deviceName: dev.name,
        identifiers: dev.identifiers ?? null,
      });
      nativeMetaBySourceAndKey.set(`${nSrc.id}\u0000${dev.key}`, { source: nSrc, device: dev });
    }
  }

  const haCandidates: HaDeviceMatchCandidate[] = [];
  const haDomainByDeviceId = new Map<string, string | null>();
  const haIntegrationByDeviceId = new Map<string, HouseMoveIntegrationId>();
  for (const d of haDeviceRows) {
    const invInfo = d.deviceExternalId
      ? invDevBySourceAndHaDevId.get(`${d.sourceId}\u0000${d.deviceExternalId}`)
      : undefined;
    const mergedIdentifiers: [string, string][] = [
      ...(d.haIdentifiers ?? []),
      ...(invInfo?.identifiers ?? []),
    ];
    const mergedConnections: [string, string][] = [
      ...(d.haConnections ?? []),
      ...(invInfo?.connections ?? []),
    ];
    const serialNumber = d.haSerialNumber ?? invInfo?.serialNumber ?? null;
    const domain = invInfo?.domain ?? mergedIdentifiers[0]?.[0] ?? null;
    haDomainByDeviceId.set(d.id, domain);
    const integration =
      (domain ? mapHaDomainToMoveIntegration(domain) : null) ??
      mergedIdentifiers
        .map(([dom, value]) => mapHaDomainToMoveIntegration(dom, value))
        .find((i) => i !== null) ??
      null;
    if (integration) haIntegrationByDeviceId.set(d.id, integration);

    haCandidates.push({
      deviceId: d.id,
      deviceName: d.name,
      haDeviceId: d.deviceExternalId,
      haIntegrationDomain: domain,
      identifiers: mergedIdentifiers,
      connections: mergedConnections,
      serialNumber,
    });
  }

  // An entity without a device has no Home Assistant device to name its integration: its own platform does.
  const noIntegration = haDeviceRows.filter((d) => !haIntegrationByDeviceId.has(d.id));
  for (const [id, integration] of entityIntegrations(noIntegration, haCapRows, snapshotByHaSource.values()))
    haIntegrationByDeviceId.set(id, integration);

  const strictResults = matchHaAndNativeDevices(haCandidates, nativeCandidates);
  const resultByDeviceId = new Map(strictResults.map((r) => [r.haDeviceId, r]));

  const matches: HouseMoveMatchItem[] = [];
  const offersByDeviceId = new Map<string, HouseDeviceMoveOffer>();
  const offersByHaDeviceId = new Map<string, HouseDeviceMoveOffer>();

  // Home Assistant's KNX devices are groupings with no hardware ids: their entities pair one by one instead.
  const entities = matchEntitiesForHouse({
    haDevices: haDeviceRows,
    haCapabilities: haCapRows,
    haIntegrationByDeviceId,
    haDomainByDeviceId,
    nativeSources,
    nativeDevicesBySource,
    activeMoveByDeviceId,
  });

  for (const d of haDeviceRows) {
    const entityItem = entities.items.get(d.id);
    if (entityItem) {
      matches.push(entityItem);
      const offer = entities.offers.get(d.id);
      if (offer) offersByDeviceId.set(d.id, offer);
      if (offer && d.deviceExternalId) offersByHaDeviceId.set(d.deviceExternalId, offer);
      continue;
    }
    const res = resultByDeviceId.get(d.id);
    const activeMoveId = activeMoveByDeviceId.get(d.id) ?? null;
    const haDomain = haDomainByDeviceId.get(d.id) ?? null;

    if (res?.status === 'matched' && res.match) {
      const meta = nativeMetaBySourceAndKey.get(`${res.match.nativeSourceId}\u0000${res.match.deviceKey}`);
      const scopeInfo = integrationMoveScope({
        integration: res.match.nativeIntegration,
        protocol: meta?.device.identifiers?.protocol ?? null,
      });
      matches.push({
        deviceId: d.id,
        deviceName: d.name,
        haSourceId: d.sourceId,
        haDeviceId: d.deviceExternalId,
        haIntegrationDomain: haDomain,
        nativeSourceId: res.match.nativeSourceId,
        nativeIntegration: res.match.nativeIntegration,
        sharing: scopeInfo.sharing,
        scope: scopeInfo.scope,
        status: 'matched',
        nativeDeviceKey: res.match.deviceKey,
        nativeDeviceName: res.match.deviceName,
        proofs: res.proofs,
        candidateKeys: res.candidateKeys,
        activeMoveId,
      });
      const offer: HouseDeviceMoveOffer = {
        haSourceId: d.sourceId,
        nativeSourceId: res.match.nativeSourceId,
        nativeIntegration: res.match.nativeIntegration,
        nativeDeviceKey: res.match.deviceKey,
        nativeDeviceName: res.match.deviceName,
        sharing: scopeInfo.sharing,
        scope: scopeInfo.scope,
        activeMoveId,
      };
      offersByDeviceId.set(d.id, offer);
      if (d.deviceExternalId) offersByHaDeviceId.set(d.deviceExternalId, offer);
    } else {
      matches.push({
        deviceId: d.id,
        deviceName: d.name,
        haSourceId: d.sourceId,
        haDeviceId: d.deviceExternalId,
        haIntegrationDomain: haDomain,
        nativeSourceId: null,
        nativeIntegration: null,
        sharing: null,
        scope: null,
        status: res?.status ?? 'unmatched',
        nativeDeviceKey: null,
        nativeDeviceName: null,
        proofs: [],
        candidateKeys: res?.candidateKeys ?? [],
        activeMoveId,
      });
    }
  }

  matches.sort((a, b) => a.deviceName.localeCompare(b.deviceName) || a.deviceId.localeCompare(b.deviceId));

  return {
    matches,
    offersByDeviceId,
    offersByHaDeviceId,
    nativeDevicesBySource,
    snapshotByHaSource,
    haSources,
    nativeSources,
    haDeviceRows,
    haCapRows,
    activeMoveByDeviceId,
    haIntegrationByDeviceId,
    entities,
  };
}

/**
 * Computes unambiguous `HouseDeviceMoveOffer` maps for a house, used by device detail and inventory reads.
 * Only ever returns offers for strict 1-to-1 hardware/protocol identifier matches.
 */
export async function computeMoveOffersForHouse(
  services: Services,
  houseId: string,
  protocolMinor?: number,
): Promise<{
  byDeviceId: Map<string, HouseDeviceMoveOffer>;
  byHaDeviceId: Map<string, HouseDeviceMoveOffer>;
}> {
  const ctx = await collectMatchesForHouse(services, houseId, {
    refreshNative: false,
    includeProtect: protocolKnowsHouseProtect(protocolMinor),
  });
  return { byDeviceId: ctx.offersByDeviceId, byHaDeviceId: ctx.offersByHaDeviceId };
}

// ---------------------------------------------------------------------------------------------------------------
// Dependants collection (Home Assistant + Whombat)
// ---------------------------------------------------------------------------------------------------------------

function jsonMentionsAny(node: unknown, needles: ReadonlySet<string>, depth = 0): boolean {
  if (depth > 16 || node === null || node === undefined) return false;
  if (typeof node === 'string') return needles.has(node);
  if (Array.isArray(node)) return node.some((item) => jsonMentionsAny(item, needles, depth + 1));
  if (typeof node === 'object') {
    for (const v of Object.values(node as Record<string, unknown>)) {
      if (jsonMentionsAny(v, needles, depth + 1)) return true;
    }
  }
  return false;
}

async function collectDependantsForMove(
  services: Services,
  params: {
    burrowId: string;
    houseId: string;
    houseClimateLimits: (typeof houses.$inferSelect)['climateLimits'];
    houseTempUnit: (typeof houses.$inferSelect)['temperatureUnit'];
    haSource: typeof houseSources.$inferSelect;
    nativeSource: typeof houseSources.$inferSelect;
    devicePlans: readonly HouseMoveDevicePlan[];
    deviceRowsById: ReadonlyMap<string, typeof houseDevices.$inferSelect>;
    capsByDeviceId: ReadonlyMap<string, (typeof houseCapabilities.$inferSelect)[]>;
    nativeDevicesByKey: ReadonlyMap<string, HouseServiceNativeDevice>;
    snapshot: HouseInventoryStoredSnapshot | null;
    reuseRelated: boolean;
  },
): Promise<{ dependants: HouseMoveDependants; blocks: HouseMoveBlock[] }> {
  const {
    burrowId,
    houseId,
    haSource,
    nativeSource,
    devicePlans,
    deviceRowsById,
    capsByDeviceId,
    nativeDevicesByKey,
    snapshot,
  } = params;

  const autoNames = new Map<string, string>();
  const scriptNames = new Map<string, string>();
  const sceneNames = new Map<string, string>();
  const areaNames = new Map<string, string>(Object.entries(snapshot?.areaNames ?? {}));
  const entityNames = new Map<string, string>(Object.entries(snapshot?.entityNames ?? {}));
  if (snapshot) {
    for (const a of snapshot.automations) autoNames.set(a.entityId, a.alias);
    for (const s of snapshot.scripts) scriptNames.set(s.entityId, s.alias);
    for (const sc of snapshot.scenes) sceneNames.set(sc.entityId, sc.name);
  }

  const haAutoIds = new Set<string>();
  const haScriptIds = new Set<string>();
  const haSceneIds = new Set<string>();
  const haGroupIds = new Set<string>();
  const haAreaIds = new Set<string>();
  const appleHomeMap = new Map<string, HouseInventoryRelatedRef>();
  let haAccessDenied = false;

  // Query HA `search/related` (same bridge path as `house.inventory.related`) when HA connection is active.
  let connRow: typeof catalogConnections.$inferSelect | null = null;
  if (haSource.connectionId) {
    const [row] = await services.db
      .select()
      .from(catalogConnections)
      .where(eq(catalogConnections.id, haSource.connectionId));
    if (row?.catalogId === 'homeassistant' && row.status === 'active') connRow = row;
  }
  const heldTok = await resolveHeldTokenForSource(services, burrowId, houseId, haSource.id);
  // One read for every moving device; what Home Assistant didn't answer in time comes from the stored list below.
  const live = connRow
    ? await readHaRelatedMany(services, connRow, {
        adminToken: heldTok.token,
        items: devicePlans.flatMap((p) => relatedItemOf(p) ?? []),
        reuse: params.reuseRelated,
      })
    : null;
  if (live?.accessDenied) haAccessDenied = true;

  for (const plan of devicePlans) {
    const relatedAreaIds: string[] = [];
    const item = relatedItemOf(plan);
    const related = item && !live?.accessDenied ? live?.related.get(relatedItemKey(item)) : undefined;
    if (related) {
      for (const id of related.automation ?? []) haAutoIds.add(id);
      for (const id of related.script ?? []) haScriptIds.add(id);
      for (const id of related.scene ?? []) haSceneIds.add(id);
      for (const id of related.group ?? []) haGroupIds.add(id);
      for (const id of related.area ?? []) {
        haAreaIds.add(id);
        relatedAreaIds.push(id);
      }
    }

    if (snapshot) {
      // Direct snapshot references from automation/script/scene configs as fallback when HA access is denied or offline.
      const entSet = new Set(plan.haEntityIds.map((e) => e.toLowerCase()));
      for (const a of snapshot.automations) {
        if (
          (plan.haDeviceId && a.deviceRefs.some((r) => r.haDeviceId === plan.haDeviceId)) ||
          a.entityIds.some((e) => entSet.has(e.toLowerCase()))
        ) {
          haAutoIds.add(a.entityId);
        }
      }
      for (const s of snapshot.scripts) {
        if (
          (plan.haDeviceId && s.deviceRefs.some((r) => r.haDeviceId === plan.haDeviceId)) ||
          s.entityIds.some((e) => entSet.has(e.toLowerCase()))
        ) {
          haScriptIds.add(s.entityId);
        }
      }
      for (const sc of snapshot.scenes) {
        if (
          (plan.haDeviceId && sc.deviceRefs.some((r) => r.haDeviceId === plan.haDeviceId)) ||
          sc.entityIds.some((e) => entSet.has(e.toLowerCase()))
        ) {
          haSceneIds.add(sc.entityId);
        }
      }
      // Indirect area/floor/label targets.
      const indirect = findIndirectTargetsInSnapshot(snapshot, {
        haDeviceId: plan.haDeviceId,
        entityIds: plan.haEntityIds,
        relatedAreaIds,
      });
      for (const id of indirect.automations) haAutoIds.add(id);
      for (const id of indirect.scripts) haScriptIds.add(id);
      for (const id of indirect.scenes) haSceneIds.add(id);

      for (const br of appleHomeBridgesForEntities(snapshot, plan.haEntityIds)) {
        appleHomeMap.set(br.id, br);
      }
    }
  }

  const toRefs = (
    ids: ReadonlySet<string>,
    lookup: ReadonlyMap<string, string>,
  ): HouseInventoryRelatedRef[] =>
    [...ids].sort().map((id) => ({ id, name: (lookup.get(id) ?? entityNames.get(id) ?? id).slice(0, 160) }));

  // Whombat dependants: For you tiles, room screens, scenes, and older Whombat automations.
  const movingDeviceIds = new Set(devicePlans.map((d) => d.deviceId));
  const movingRoomIds = new Set<string>();
  for (const did of movingDeviceIds) {
    const dev = deviceRowsById.get(did);
    if (dev?.roomId) movingRoomIds.add(dev.roomId);
  }
  const screenNeedles = new Set<string>([...movingDeviceIds, ...movingRoomIds]);

  const [forYouRows, screenRows, roomRows] = await Promise.all([
    services.db.select().from(houseForYou).where(eq(houseForYou.houseId, houseId)),
    services.db
      .select({ id: screens.id, name: screens.name, layout: screens.layout })
      .from(screens)
      .where(eq(screens.burrowId, burrowId)),
    services.db
      .select({ id: houseRooms.id, name: houseRooms.name })
      .from(houseRooms)
      .where(eq(houseRooms.houseId, houseId)),
  ]);
  const roomNameById = new Map(roomRows.map((r) => [r.id, r.name]));

  let whombatForYouCount = 0;
  for (const row of forYouRows) {
    for (const tile of row.tiles) {
      if ((tile.kind === 'device' || tile.kind === 'door') && movingDeviceIds.has(tile.deviceId)) {
        whombatForYouCount += 1;
      }
    }
  }

  const whombatScreens = screenRows
    .filter((s) => jsonMentionsAny(s.layout, screenNeedles))
    .map((s) => ({ id: s.id, name: s.name }))
    .sort((a, b) => a.name.localeCompare(b.name));

  // Older Whombat automations (`home_state` triggers and `run_action` steps): the same rewrite the switch commits.
  const targets = moveRewriteTargets({
    plans: devicePlans,
    devices: deviceRowsById,
    capabilities: capsByDeviceId,
    roomNames: roomNameById,
    nativeTempUnit: nativeSource.temperatureUnit,
    haSourceReadOnly: haSource.readOnly,
    nativeSourceReadOnly: nativeSource.readOnly,
    targetEngine: nativeSource.engine,
    nativeNow: (deviceKey, capabilityKey) => {
      const cap = nativeDevicesByKey.get(deviceKey)?.capabilities.find((c) => c.key === capabilityKey);
      return cap ? { name: cap.name, readOnly: cap.readOnly, meta: cap.meta } : null;
    },
  });
  const nativeKeys = devicePlans.map((p) => p.nativeDeviceKey);
  const nativeCopies = nativeKeys.length
    ? await services.db
        .select({ id: houseDevices.id })
        .from(houseDevices)
        .where(and(eq(houseDevices.sourceId, nativeSource.id), inArray(houseDevices.externalId, nativeKeys)))
    : [];
  const rewrites = await olderAutomationRewrites(services.db, {
    burrowId,
    haConnectionId: haSource.connectionId,
    entities: targets,
    house: { climateLimits: params.houseClimateLimits, temperatureUnit: params.houseTempUnit },
    nativeCopyDeviceIds: new Set(nativeCopies.map((c) => c.id)),
    droppedCapabilities: droppedCapabilitiesOf(devicePlans, capsByDeviceId),
  });
  const { plans: whombatAutomations, blocks } = olderAutomationPlans(rewrites);
  // What the native device has no partner for: a control that matters, or one a For you tile shows, keeps it.
  blocks.push(
    ...(await leftoverBlocks(services.db, {
      houseId,
      plans: devicePlans,
      devices: deviceRowsById,
      capabilities: capsByDeviceId,
      roomNames: roomNameById,
      haSourceReadOnly: haSource.readOnly,
    })),
  );

  return {
    dependants: {
      haAccessDenied,
      ...(live && !live.complete ? { haFromStoredList: true } : {}),
      haAutomations: toRefs(haAutoIds, autoNames),
      haScripts: toRefs(haScriptIds, scriptNames),
      haScenes: toRefs(haSceneIds, sceneNames),
      haGroups: toRefs(haGroupIds, entityNames),
      haAreas: toRefs(haAreaIds, areaNames),
      appleHomeBridges: [...appleHomeMap.values()].sort((a, b) => a.name.localeCompare(b.name)),
      whombatScenes: [],
      whombatForYouCount,
      whombatScreens,
      whombatAutomations,
    },
    blocks,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Endpoint orchestrators
// ---------------------------------------------------------------------------------------------------------------

export async function readHouseMoveMatches(
  services: Services,
  access: BurrowAccess,
  query: { haSourceId?: string; nativeSourceId?: string },
  protocolMinor?: number,
): Promise<HouseMoveMatchesResponse> {
  if (!protocolKnowsHouseMoving(protocolMinor)) throw notFound('House move');
  await requireHouseOwner(services.db, access);

  const house = await loadHouseId(services, access.burrow.id);
  const ctx = await collectMatchesForHouse(services, house.id, {
    haSourceId: query.haSourceId,
    nativeSourceId: query.nativeSourceId,
    refreshNative: true,
    includeProtect: protocolKnowsHouseProtect(protocolMinor),
  });
  return { houseId: house.id, matches: ctx.matches };
}

export async function readHouseMovePreview(
  services: Services,
  access: BurrowAccess,
  query: {
    scope: HouseMoveScope;
    haSourceId?: string;
    nativeSourceId: string;
    deviceId?: string;
  },
  protocolMinor?: number,
  /** Prepare reuses what the preview just read of Home Assistant; a preview of its own asks again. */
  options: { reuseRelated?: boolean } = {},
): Promise<HouseMovePreview> {
  if (!protocolKnowsHouseMoving(protocolMinor)) throw notFound('House move');
  await requireHouseOwner(services.db, access);

  const house = await loadHouseId(services, access.burrow.id);
  const ctx = await collectMatchesForHouse(services, house.id, {
    haSourceId: query.haSourceId,
    nativeSourceId: query.nativeSourceId,
    refreshNative: true,
    includeProtect: protocolKnowsHouseProtect(protocolMinor),
  });

  const nativeSource = ctx.nativeSources.find((s) => s.id === query.nativeSourceId);
  const targetIntegration = nativeSource ? moveIntegrationOfSource(nativeSource) : null;
  if (!nativeSource || !targetIntegration) {
    throw new ApiError('not_found', 'Native integration source not found.', {
      details: { code: 'native_instance_not_found' },
    });
  }
  const haSource = query.haSourceId ? ctx.haSources.find((s) => s.id === query.haSourceId) : ctx.haSources[0];
  if (!haSource) {
    throw new ApiError('bad_request', 'Home Assistant source not found.', {
      details: { code: 'no_ha_source' },
    });
  }

  const nativeDevices = ctx.nativeDevicesBySource.get(nativeSource.id) ?? [];
  const nativeDevicesByKey = new Map(nativeDevices.map((d) => [d.key, d]));
  const firstProtocol = nativeDevices.find((d) => d.identifiers?.protocol)?.identifiers?.protocol ?? null;
  const scopeInfo = integrationMoveScope({
    integration: targetIntegration,
    protocol: firstProtocol,
  });

  const effectiveScope: HouseMoveScope = scopeInfo.sharing === 'takeover' ? 'integration' : query.scope;
  const blocks: HouseMoveBlock[] = [];
  const gates = houseMoveGatesFor(services);

  if (scopeInfo.sharing === 'takeover' && !gates.houseAutomationsReady) {
    blocks.push({ code: 'house_automations_required' });
  }
  if (!(await services.newerAutomations.houseMovingReady())) blocks.push({ code: 'release_gate_closed' });

  const svc = houseServiceFor(services);
  const nativeHealth =
    nativeSource.engine === 'protect'
      ? svc.protect.health(nativeSource.id)
      : svc.native.health(nativeSource.id);
  if (nativeHealth && !nativeHealth.answering) {
    blocks.push({ code: 'native_source_not_answering' });
  }

  const matchByDeviceId = new Map(ctx.matches.map((m) => [m.deviceId, m]));
  const haDevById = new Map(ctx.haDeviceRows.map((d) => [d.id, d]));
  const capsByDeviceId = new Map<string, (typeof ctx.haCapRows)[number][]>();
  for (const c of ctx.haCapRows) {
    const list = capsByDeviceId.get(c.deviceId) ?? [];
    list.push(c);
    capsByDeviceId.set(c.deviceId, list);
  }
  const snapshot = ctx.snapshotByHaSource.get(haSource.id) ?? null;

  let targetMatchItems: HouseMoveMatchItem[] = [];
  let existingMoveId: string | null = null;

  if (effectiveScope === 'device') {
    if (!query.deviceId) {
      throw new ApiError('bad_request', 'Specify a device to preview.', {
        details: { code: 'invalid_target' },
      });
    }
    const existingRow = await services.db
      .select()
      .from(houseDevices)
      .where(and(eq(houseDevices.id, query.deviceId), eq(houseDevices.houseId, house.id)));
    if (!existingRow[0] || existingRow[0].goneAt !== null) {
      throw notFound('Device');
    }
    if (existingRow[0].engine !== 'homeassistant') {
      blocks.push({
        code: 'device_already_moved',
        deviceId: existingRow[0].id,
        deviceName: existingRow[0].name,
      });
    } else {
      const m = matchByDeviceId.get(query.deviceId);
      if (!m || m.status === 'unmatched' || m.nativeSourceId !== nativeSource.id) {
        blocks.push({
          code: 'no_device_match',
          deviceId: existingRow[0].id,
          deviceName: existingRow[0].name,
        });
      } else if (m.status === 'ambiguous') {
        blocks.push({
          code: 'ambiguous_device_match',
          deviceId: existingRow[0].id,
          deviceName: existingRow[0].name,
        });
      } else {
        targetMatchItems = [m];
      }
    }
  } else {
    // Take-over / whole-integration move: gather all devices matched to this native source plus any ambiguous ones.
    targetMatchItems = ctx.matches.filter(
      (m) => m.haSourceId === haSource.id && m.status === 'matched' && m.nativeSourceId === nativeSource.id,
    );
    const ambiguousForInteg = ctx.matches.filter(
      (m) => m.haSourceId === haSource.id && m.status === 'ambiguous',
    );
    for (const amb of ambiguousForInteg) {
      blocks.push({
        code: 'ambiguous_device_match',
        deviceId: amb.deviceId,
        deviceName: amb.deviceName,
      });
    }
    // The whole integration moves or none of it: a device of it Whombat can't find natively would be left behind on
    // a network Home Assistant no longer runs.
    for (const m of ctx.matches) {
      if (m.haSourceId !== haSource.id || m.status !== 'unmatched') continue;
      if (ctx.haIntegrationByDeviceId.get(m.deviceId) !== targetIntegration) continue;
      // A KNX entity without a partner stays in Home Assistant and is named in the preview; only a door, lock, gate,
      // alarm or climate control left behind stops the move (one made in Home Assistant's screens never pairs).
      if (ctx.entities.deviceIds.has(m.deviceId)) continue;
      blocks.push({ code: 'integration_device_unmatched', deviceId: m.deviceId, deviceName: m.deviceName });
    }
    if (targetMatchItems.length === 0 && ambiguousForInteg.length === 0) {
      blocks.push({ code: 'no_devices_to_move' });
    }
  }

  const roomNames = new Map(
    (
      await services.db
        .select({ id: houseRooms.id, name: houseRooms.name })
        .from(houseRooms)
        .where(eq(houseRooms.houseId, house.id))
    ).map((r) => [r.id, r.name]),
  );
  const devicePlans: HouseMoveDevicePlan[] = [];
  for (const item of targetMatchItems) {
    if (item.activeMoveId) {
      existingMoveId = existingMoveId ?? item.activeMoveId;
      blocks.push({
        code: 'move_already_in_progress',
        deviceId: item.deviceId,
        deviceName: item.deviceName,
      });
    }
    const devRow = haDevById.get(item.deviceId);
    const natDev = item.nativeDeviceKey ? nativeDevicesByKey.get(item.nativeDeviceKey) : undefined;
    if (!devRow || !natDev) continue;

    const haCaps = (capsByDeviceId.get(devRow.id) ?? []).sort((a, b) => a.position - b.position);
    const haEntityIds = haCaps.map((c) => c.entityId).filter((e): e is string => Boolean(e));
    if (devRow.entityId && !haEntityIds.includes(devRow.entityId)) {
      haEntityIds.unshift(devRow.entityId);
    }

    const entityPairs = ctx.entities.pairs.get(devRow.id);
    const capMatch = entityPairs
      ? { ...entityCapabilityMatch(entityPairs, haCaps), ambiguous: [], unmatchedNative: [] }
      : matchDeviceCapabilities(
          natDev.key,
          haCaps.map((c) => ({
            id: c.id,
            externalId: c.externalId,
            entityId: c.entityId,
            name: c.name,
            kind: c.kind,
            readOnly: c.readOnly,
            meta: c.meta,
          })),
          natDev.capabilities.map((c) => ({
            key: c.key,
            ...(nativeSource.engine === 'protect' ? { externalId: c.key } : {}),
            name: c.name,
            kind: c.kind,
            readOnly: c.readOnly,
            meta: c.meta,
            ...(c.haUniqueIds ? { haUniqueIds: c.haUniqueIds } : {}),
            ...(c.channel !== undefined ? { channel: c.channel } : {}),
          })),
        );
    const [unclear] = capMatch.ambiguous;
    if (unclear)
      blocks.push({
        code: 'ambiguous_capability_match',
        deviceId: devRow.id,
        deviceName: devRow.name,
        ...(unclear.entityId ? { entityId: unclear.entityId } : {}),
      });
    const roomName = devRow.roomId ? (roomNames.get(devRow.roomId) ?? null) : null;
    const loosened = capMatch.matched.some((m) => {
      const cap = haCaps.find((c) => c.id === m.haCapabilityId);
      const native = natDev.capabilities.find((c) => c.key === m.nativeCapabilityKey);
      return (
        cap &&
        native &&
        movedCapability({
          dev: devRow,
          cap,
          native,
          match: m,
          roomName,
          haSourceReadOnly: haSource.readOnly,
          nativeSourceReadOnly: nativeSource.readOnly,
          targetEngine: nativeSource.engine,
        }).looser
      );
    });
    if (loosened)
      blocks.push({ code: 'move_would_loosen_access', deviceId: devRow.id, deviceName: devRow.name });

    const exposedToAppleHome = snapshot
      ? appleHomeBridgesForEntities(snapshot, haEntityIds).length > 0
      : false;
    if (exposedToAppleHome && !gates.appleHomeBridgeReady) {
      blocks.push({
        code: 'apple_home_bridge_required',
        deviceId: devRow.id,
        deviceName: devRow.name,
      });
    }

    devicePlans.push({
      deviceId: devRow.id,
      deviceName: devRow.name,
      haDeviceId: devRow.deviceExternalId,
      haExternalId: devRow.externalId,
      haEntityIds,
      nativeSourceId: nativeSource.id,
      nativeIntegration: targetIntegration,
      nativeDeviceKey: natDev.key,
      nativeDeviceName: natDev.name,
      proofs: item.proofs,
      matchedCapabilities: capMatch.matched,
      unmatchedHaCapabilities: capMatch.unmatchedHa,
      unmatchedNativeCapabilities: capMatch.unmatchedNative,
      exposedToAppleHome,
    });
  }

  const byEntity = entityPreview({
    matches: ctx.entities,
    scope: effectiveScope,
    haSource,
    integration: targetIntegration,
    devices: ctx.haDeviceRows,
    capabilities: capsByDeviceId,
    roomNames,
    plans: devicePlans,
    nativeDevicesByKey,
    haIntegrationByDeviceId: ctx.haIntegrationByDeviceId,
  });
  if (byEntity) blocks.push(...byEntity.blocks);
  blocks.push(...movedNativeBlocks(devicePlans, await movedNativeHolders(services.db, nativeSource.id)));

  const { dependants, blocks: depBlocks } = await collectDependantsForMove(services, {
    burrowId: access.burrow.id,
    houseId: house.id,
    houseClimateLimits: house.climateLimits,
    houseTempUnit: house.temperatureUnit,
    haSource,
    nativeSource,
    devicePlans,
    deviceRowsById: haDevById,
    capsByDeviceId,
    nativeDevicesByKey,
    snapshot,
    reuseRelated: options.reuseRelated ?? false,
  });
  blocks.push(...depBlocks);

  return {
    houseId: house.id,
    scope: effectiveScope,
    haSourceId: haSource.id,
    nativeSourceId: nativeSource.id,
    nativeIntegration: targetIntegration,
    sharing: scopeInfo.sharing,
    moveBack: scopeInfo.sharing === 'takeover' ? 'needs_home_assistant' : 'until_confirmed',
    canProceed: blocks.length === 0 && devicePlans.length > 0,
    blocks,
    devices: devicePlans,
    dependants,
    existingMoveId,
    ...(byEntity ? { entities: byEntity.entities } : {}),
  };
}

export async function listHouseMoves(
  services: Services,
  access: BurrowAccess,
  query: { activeOnly?: boolean },
  protocolMinor?: number,
): Promise<HouseMoveListResponse> {
  if (!protocolKnowsHouseMoving(protocolMinor)) throw notFound('House move');
  await requireHouseOwner(services.db, access);

  const house = await loadHouseId(services, access.burrow.id);
  const rows = await services.db
    .select()
    .from(houseMoves)
    .where(
      query.activeOnly
        ? and(eq(houseMoves.houseId, house.id), inArray(houseMoves.state, [...ACTIVE_MOVE_STATES]))
        : eq(houseMoves.houseId, house.id),
    )
    .orderBy(desc(houseMoves.createdAt));

  const knowsProtect = protocolKnowsHouseProtect(protocolMinor);
  const visibleRows = knowsProtect ? rows : rows.filter((r) => r.nativeIntegration !== 'unifi_protect');
  if (visibleRows.length === 0) return { houseId: house.id, moves: [] };

  const handoffRows = await services.db
    .select()
    .from(houseHaAutomationHandoffs)
    .where(
      inArray(
        houseHaAutomationHandoffs.moveId,
        visibleRows.map((r) => r.id),
      ),
    );
  const handoffsByMove = new Map<string, (typeof handoffRows)[number][]>();
  for (const h of handoffRows) {
    const list = handoffsByMove.get(h.moveId) ?? [];
    list.push(h);
    handoffsByMove.set(h.moveId, list);
  }

  return {
    houseId: house.id,
    moves: visibleRows.map((r) => formatHouseMoveRecord(r, handoffsByMove.get(r.id) ?? [])),
  };
}

export async function getHouseMove(
  services: Services,
  access: BurrowAccess,
  moveId: string,
  protocolMinor?: number,
): Promise<{ move: HouseMoveRecord }> {
  if (!protocolKnowsHouseMoving(protocolMinor)) throw notFound('House move');
  await requireHouseOwner(services.db, access);

  const house = await loadHouseId(services, access.burrow.id);
  const [row] = await services.db
    .select()
    .from(houseMoves)
    .where(and(eq(houseMoves.id, moveId), eq(houseMoves.houseId, house.id)));
  if (!row || (row.nativeIntegration === 'unifi_protect' && !protocolKnowsHouseProtect(protocolMinor))) {
    throw new ApiError('not_found', 'Move record not found.', {
      details: { code: 'move_not_found' },
    });
  }
  const handoffs = await services.db
    .select()
    .from(houseHaAutomationHandoffs)
    .where(eq(houseHaAutomationHandoffs.moveId, row.id));
  return { move: formatHouseMoveRecord(row, handoffs) };
}

export async function prepareHouseMove(
  services: Services,
  access: BurrowAccess,
  body: HouseMovePrepareBody,
  protocolMinor?: number,
): Promise<{ move: HouseMoveRecord }> {
  const preview = await readHouseMovePreview(services, access, body, protocolMinor, { reuseRelated: true });
  if (!preview.canProceed) {
    const first = preview.blocks[0];
    const code = first?.code ?? 'move_invalid_state';
    throw new ApiError('conflict', 'This move cannot start yet.', {
      details: { code, blocks: preview.blocks },
    });
  }

  return ok(
    await services.pipeline.commit(
      houseMovePrepare,
      {
        scope: preview.scope,
        haSourceId: preview.haSourceId,
        nativeSourceId: preview.nativeSourceId,
        nativeIntegration: preview.nativeIntegration,
        sharing: preview.sharing,
        devices: preview.devices,
        dependants: preview.dependants,
      },
      { burrowId: access.burrow.id, actorId: access.principal.id },
    ),
  );
}

export async function switchHouseMove(
  services: Services,
  access: BurrowAccess,
  moveId: string,
  protocolMinor?: number,
): Promise<{ move: HouseMoveRecord }> {
  if (!protocolKnowsHouseMoving(protocolMinor)) throw notFound('House move');
  await requireHouseOwner(services.db, access);

  const house = await loadHouseId(services, access.burrow.id);
  const [move] = await services.db
    .select()
    .from(houseMoves)
    .where(and(eq(houseMoves.id, moveId), eq(houseMoves.houseId, house.id)));
  if (!move || (move.nativeIntegration === 'unifi_protect' && !protocolKnowsHouseProtect(protocolMinor))) {
    throw new ApiError('not_found', 'Move record not found.', {
      details: { code: 'move_not_found' },
    });
  }

  await requireHouseMovingGate(services);

  // What the target engine reports for these devices now: the switch writes exactly that, as its next read would.
  // Only a read that succeeds now counts: a device switched to a source that isn't answering would go dark.
  const [nativeSource] = await services.db
    .select()
    .from(houseSources)
    .where(eq(houseSources.id, move.nativeSourceId));
  const wanted = new Set(move.plan.map((p) => p.nativeDeviceKey));
  const svc = houseServiceFor(services);
  let freshDevices: HouseServiceNativeDevice[] | null = null;
  if (nativeSource?.engine === 'protect') {
    freshDevices = await svc.protect.fetchMoveDevices(nativeSource.id, nativeSource.connectionId);
  } else if (nativeSource?.nativeInstanceId && svc.native.connected) {
    const fresh = await svc.native.fetchInstanceDevices(nativeSource.nativeInstanceId);
    freshDevices = fresh?.devices ?? null;
  }
  if (!freshDevices)
    throw new ApiError('conflict', 'The native integration isn’t answering now: try again in a moment.', {
      details: { code: 'native_source_not_answering' },
    });
  const nativeDevices = freshDevices
    .filter((d) => wanted.has(d.key))
    .map((d) => ({ key: d.key, name: d.name, capabilities: d.capabilities }));

  const switched = ok(
    await services.pipeline.commit(
      houseMoveSwitch,
      { moveId: move.id, nativeDevices },
      { burrowId: access.burrow.id, actorId: access.principal.id },
    ),
  );
  await importMovedDevicesHistory(services, switched.move);
  return switched;
}

/** Refuses a switch while the release the box would go back to can't read what a move writes. */
async function requireHouseMovingGate(services: Services): Promise<void> {
  if (await services.newerAutomations.houseMovingReady()) return;
  throw new ApiError('conflict', 'Moving devices to Whombat becomes available after the next update.', {
    details: { code: 'release_gate_closed' },
  });
}

export async function checkHouseMove(
  services: Services,
  access: BurrowAccess,
  moveId: string,
  protocolMinor?: number,
): Promise<{ move: HouseMoveRecord }> {
  if (!protocolKnowsHouseMoving(protocolMinor)) throw notFound('House move');
  await requireHouseOwner(services.db, access);

  const house = await loadHouseId(services, access.burrow.id);
  const [move] = await services.db
    .select()
    .from(houseMoves)
    .where(and(eq(houseMoves.id, moveId), eq(houseMoves.houseId, house.id)));
  if (!move || (move.nativeIntegration === 'unifi_protect' && !protocolKnowsHouseProtect(protocolMinor))) {
    throw new ApiError('not_found', 'Move record not found.', {
      details: { code: 'move_not_found' },
    });
  }
  if (move.state !== 'switched' && move.state !== 'checked') {
    throw new ApiError('conflict', 'Check is only available after switching to Whombat.', {
      details: { code: 'move_invalid_state', state: move.state },
    });
  }

  const [nativeSource] = await services.db
    .select()
    .from(houseSources)
    .where(eq(houseSources.id, move.nativeSourceId));
  const svc = houseServiceFor(services);

  const isProtect = nativeSource?.engine === 'protect';
  if (isProtect && nativeSource) {
    await svc.protect.refresh(nativeSource.id, nativeSource.connectionId, { force: true });
  } else if (nativeSource?.nativeInstanceId && svc.native.connected) {
    await svc.native.fetchInstanceDevices(nativeSource.nativeInstanceId);
  }
  const health = isProtect ? svc.protect.health(move.nativeSourceId) : svc.native.health(move.nativeSourceId);
  const nativeAnswering = health ? health.answering : true;

  const [devRows, capRows] = await Promise.all([
    services.db
      .select()
      .from(houseDevices)
      .where(and(eq(houseDevices.houseId, house.id), inArray(houseDevices.id, move.deviceIds))),
    services.db
      .select()
      .from(houseCapabilities)
      .where(
        and(eq(houseCapabilities.houseId, house.id), inArray(houseCapabilities.deviceId, move.deviceIds)),
      ),
  ]);

  const capsByDev = new Map<string, (typeof capRows)[number][]>();
  for (const c of capRows) {
    const list = capsByDev.get(c.deviceId) ?? [];
    list.push(c);
    capsByDev.set(c.deviceId, list);
  }

  // Every moved capability has to answer through Whombat (one live reading doesn't mean the switch works); a device
  // that moved none counts its new ones.
  const deviceChecks: HouseMoveCheckResult['devices'] = devRows.map((d) => {
    const all = capsByDev.get(d.id) ?? [];
    const moved = all.filter((c) => c.originHaEntityId !== null);
    const caps = moved.length ? moved : all;
    let liveCapabilities = 0;
    let latestChanged: string | null = null;
    for (const c of caps) {
      const reading = isProtect
        ? svc.protect.stateOf(move.nativeSourceId, { externalId: c.externalId })
        : svc.native.stateOf(move.nativeSourceId, { externalId: c.externalId });
      if (reading?.state.available) {
        liveCapabilities += 1;
        if (reading.state.lastChanged && (!latestChanged || reading.state.lastChanged > latestChanged)) {
          latestChanged = reading.state.lastChanged;
        }
      }
    }
    return {
      deviceId: d.id,
      name: d.name,
      available:
        nativeAnswering && d.goneAt === null && d.missingSince === null && liveCapabilities === caps.length,
      liveCapabilities,
      totalCapabilities: caps.length,
      lastChanged: latestChanged,
    };
  });

  const checkResult: HouseMoveCheckResult = {
    checkedAt: services.clock().toISOString(),
    nativeAnswering,
    devices: deviceChecks,
  };

  return ok(
    await services.pipeline.commit(
      houseMoveCheck,
      { moveId: move.id, checkResult },
      { burrowId: access.burrow.id, actorId: access.principal.id },
    ),
  );
}

export async function confirmHouseMove(
  services: Services,
  access: BurrowAccess,
  moveId: string,
  protocolMinor?: number,
): Promise<{ move: HouseMoveRecord }> {
  if (!protocolKnowsHouseMoving(protocolMinor)) throw notFound('House move');
  await requireHouseOwner(services.db, access);

  if (!protocolKnowsHouseProtect(protocolMinor)) {
    const house = await loadHouseId(services, access.burrow.id);
    const [existing] = await services.db
      .select({ nativeIntegration: houseMoves.nativeIntegration })
      .from(houseMoves)
      .where(and(eq(houseMoves.id, moveId), eq(houseMoves.houseId, house.id)));
    if (existing?.nativeIntegration === 'unifi_protect') {
      throw new ApiError('not_found', 'Move record not found.', {
        details: { code: 'move_not_found' },
      });
    }
  }

  const confirmed = ok(
    await services.pipeline.commit(
      houseMoveConfirm,
      { moveId },
      { burrowId: access.burrow.id, actorId: access.principal.id },
    ),
  );
  await importMovedDevicesHistory(services, confirmed.move);
  return confirmed;
}

export async function rollbackHouseMove(
  services: Services,
  access: BurrowAccess,
  moveId: string,
  protocolMinor?: number,
): Promise<{ move: HouseMoveRecord }> {
  if (!protocolKnowsHouseMoving(protocolMinor)) throw notFound('House move');
  await requireHouseOwner(services.db, access);

  // A take-over move goes back only once Home Assistant answers for its devices again: read it now.
  const house = await loadHouseId(services, access.burrow.id);
  const [move] = await services.db
    .select()
    .from(houseMoves)
    .where(and(eq(houseMoves.id, moveId), eq(houseMoves.houseId, house.id)));
  if (move?.nativeIntegration === 'unifi_protect' && !protocolKnowsHouseProtect(protocolMinor)) {
    throw new ApiError('not_found', 'Move record not found.', {
      details: { code: 'move_not_found' },
    });
  }
  const haAnsweringDeviceIds = move ? await haAnsweringDeviceIdsFor(services, move) : null;
  return ok(
    await services.pipeline.commit(
      houseMoveRollback,
      { moveId, ...(haAnsweringDeviceIds ? { haAnsweringDeviceIds } : {}) },
      { burrowId: access.burrow.id, actorId: access.principal.id },
    ),
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Home Assistant automation replacement hook & owner-confirmed turn-off
// ---------------------------------------------------------------------------------------------------------------

/**
 * Moves follow brought-over automations: one turned on or off moves the handoff of every move that holds Home
 * Assistant's original, so the original is offered for switching off only while its replacement runs. Returns the
 * unsubscribe.
 */
export function followHaAutomationReplacements(services: Services): () => void {
  return registerHouseHaReplacementListener(services, async (e) => {
    const input = {
      burrowId: e.burrowId,
      haAutomationEntityId: e.haEntityId,
      replacementAutomationId: e.whombatId,
    };
    if (e.on) await notifyHaAutomationReplacementOn(services, input);
    else await notifyHaAutomationReplacementOff(services, input);
  });
}

/**
 * Hook for the Home Assistant automation replacement builder: call when a Whombat automation
 * replacing Home Assistant automation `haAutomationEntityId` is switched on, so Whombat offers
 * switching off the Home Assistant automation to the owner.
 */
export async function notifyHaAutomationReplacementOn(
  services: Services,
  input: {
    burrowId: string;
    haAutomationEntityId: string;
    replacementAutomationId: string;
  },
): Promise<{ updated: number }> {
  const actorId = await smartHomePrincipal.ensure(services, input.burrowId);
  return ok(
    await services.pipeline.commit(
      houseMoveHaAutomationHandoffSet,
      {
        haAutomationEntityId: input.haAutomationEntityId,
        replacementAutomationId: input.replacementAutomationId,
        replacementOn: true,
      },
      { burrowId: input.burrowId, actorId },
    ),
  );
}

/**
 * Inverse hook: call if the Whombat replacement automation is turned off or deleted before the
 * owner switches off the Home Assistant automation, returning the handoff to `waiting_replacement`.
 */
export async function notifyHaAutomationReplacementOff(
  services: Services,
  input: {
    burrowId: string;
    haAutomationEntityId: string;
    replacementAutomationId?: string | null;
  },
): Promise<{ updated: number }> {
  const actorId = await smartHomePrincipal.ensure(services, input.burrowId);
  return ok(
    await services.pipeline.commit(
      houseMoveHaAutomationHandoffSet,
      {
        haAutomationEntityId: input.haAutomationEntityId,
        replacementAutomationId: input.replacementAutomationId ?? null,
        replacementOn: false,
      },
      { burrowId: input.burrowId, actorId },
    ),
  );
}

/** What switching a Home Assistant automation off did to a move's handoff, and how Home Assistant answered. */
export interface HaAutomationSwitchOffForMove {
  move: HouseMoveRecord;
  handoff: HouseHaAutomationHandoff;
  outcome: 'turned_off' | 'manual_required';
  haOutcome: Exclude<SwitchOffHaInHaOutcome, 'ha_unreachable'>;
}

/**
 * How Whombat switches a Home Assistant automation off while a move holds it, commit-then-act: the intent is committed
 * first (it checks, under the move's lock, that the Whombat replacement is on), then Home Assistant is called the way
 * every switch-off calls it (`switchOffHaAutomationInHa`), then what happened is committed. A call that fails before
 * Home Assistant answers leaves the intent, and the owner's next try calls again (switching off twice is the same).
 * The owner's yes is the caller's to have asked: `house.haAutomations.switchOffHa` is the one op that does.
 */
export async function switchOffHaAutomationForMove(
  services: Services,
  input: {
    burrowId: string;
    actorId: string;
    houseId: string;
    move: typeof houseMoves.$inferSelect;
    entityId: string;
  },
): Promise<HaAutomationSwitchOffForMove> {
  const { move, entityId } = input;
  const as = { burrowId: input.burrowId, actorId: input.actorId };
  const record = async (status: 'turning_off' | 'turned_off' | 'manual_required') =>
    ok(
      await services.pipeline.commit(
        houseMoveHaAutomationTurnOffRecord,
        {
          moveId: move.id,
          haAutomationEntityId: entityId,
          status,
          haContextId: null,
          turnedOffAt: status === 'turned_off' ? services.clock().toISOString() : null,
        },
        as,
      ),
    );
  const settled = async (
    haOutcome: HaAutomationSwitchOffForMove['haOutcome'],
  ): Promise<HaAutomationSwitchOffForMove> => {
    const outcome = haOutcome === 'switched_off' ? 'turned_off' : 'manual_required';
    const saved = await record(outcome);
    return { move: saved.move, handoff: saved.handoff, outcome, haOutcome };
  };

  await record('turning_off');

  const [haSrc] = await services.db.select().from(houseSources).where(eq(houseSources.id, move.haSourceId));
  const [connRow] = haSrc?.connectionId
    ? await services.db.select().from(catalogConnections).where(eq(catalogConnections.id, haSrc.connectionId))
    : [];
  if (connRow?.catalogId !== 'homeassistant' || connRow.status !== 'active') {
    throw new ApiError('bad_request', 'Home Assistant connection is unavailable.', {
      details: { code: 'source_unavailable' },
    });
  }
  const heldTok = await resolveHeldTokenForSource(services, input.burrowId, input.houseId, move.haSourceId);
  const haOutcome = await switchOffHaAutomationInHa(services, connRow, {
    adminToken: heldTok.active ? heldTok.token : null,
    haEntityId: entityId,
  });
  if (haOutcome === 'ha_unreachable') {
    throw new ApiError('bad_request', 'Home Assistant could not switch off the automation.', {
      details: { code: 'source_unavailable' },
    });
  }
  return settled(haOutcome);
}
