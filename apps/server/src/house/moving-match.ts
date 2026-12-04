/**
 * Match collection, dependant lookup, and protocol backward-compatibility projections for moving devices off
 * Home Assistant onto Whombat's native integrations.
 */
import {
  appleHomeBridgesForEntities,
  extractHaFoundMatchTokens,
  findIndirectTargetsInSnapshot,
  type HaDeviceMatchCandidate,
  type HouseDeviceMoveOffer,
  type HouseHaKnxUiEntityConfig,
  type HouseIntegrationId,
  type HouseInventoryRelatedRef,
  type HouseInventoryStoredSnapshot,
  type HouseMoveBlock,
  type HouseMoveDependants,
  type HouseMoveDevicePlan,
  type HouseMoveMatchItem,
  type HouseMoveMatchProof,
  type HouseMovePreview,
  type HouseMoveRecord,
  type HouseServiceNativeDevice,
  integrationMoveScope,
  knxHaUniqueIdShape,
  mapHaDomainToNative,
  matchDeviceCapabilities,
  matchHaAndNativeDevices,
  matchSingleNibePump,
  type NativeDeviceMatchCandidate,
} from '@whombat/core';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { smartHomePrincipal } from '../automations/home-triggers';
import {
  catalogConnections,
  houseCapabilities,
  houseDevices,
  houseForYou,
  houseInventories,
  houseMoves,
  houseRooms,
  houseSources,
  houses,
  screens,
} from '../db/schema/index';
import { notFound } from '../lib/errors';
import type { Services } from '../services';
import { protocolKnowsHouseHeatingMoves, protocolKnowsHouseSetupFirst } from './access';
import { houseInventoryPruneTokens } from './commands-inventory';
import { ACTIVE_MOVE_STATES } from './commands-moving';
import {
  openInventoryAdminToken,
  readHaKnxUiEntityConfigs,
  readHaRelatedMany,
  relatedItemKey,
  relatedItemOf,
} from './ha-inventory';
import {
  type EntityMatches,
  entityIntegrations,
  matchEntitiesForHouse,
  movedNativeHolders,
} from './move-entities';
import { houseMoveGatesFor } from './move-gates';
import {
  droppedCapabilitiesOf,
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

export async function loadHouseId(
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

export async function resolveHeldTokenForSource(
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

export async function loadNativeDevicesForSources(
  services: Services,
  nativeSources: readonly (typeof houseSources.$inferSelect)[],
  refreshLive: boolean,
): Promise<Map<string, HouseServiceNativeDevice[]>> {
  const svc = houseServiceFor(services);
  const bySource = new Map<string, HouseServiceNativeDevice[]>();

  for (const src of nativeSources) {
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

export interface HouseMatchContext {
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
  /** The House integration each Home Assistant device's own integration stands for, when it has one. */
  haIntegrationByDeviceId: Map<string, HouseIntegrationId>;
  /** The devices of integrations whose entities move one by one (KNX), matched by Home Assistant's unique ids. */
  entities: EntityMatches;
  /** Group-address configs read from HA `knx/get_entity_config` for UI-created KNX entities, keyed by `entity_id`. */
  knxUiConfigs: Record<string, HouseHaKnxUiEntityConfig>;
}

export async function collectMatchesForHouse(
  services: Services,
  houseId: string,
  options: { burrowId?: string; haSourceId?: string; nativeSourceId?: string; refreshNative?: boolean } = {},
): Promise<HouseMatchContext> {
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
  const nativeSources = allSources.filter(
    (s) =>
      s.engine === 'native' &&
      s.enabled &&
      Boolean(s.nativeIntegration) &&
      (!options.nativeSourceId || s.id === options.nativeSourceId),
  );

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
    if (!nSrc.nativeIntegration) continue;
    const devs = nativeDevicesBySource.get(nSrc.id) ?? [];
    for (const dev of devs) {
      nativeCandidates.push({
        nativeSourceId: nSrc.id,
        nativeIntegration: nSrc.nativeIntegration,
        deviceKey: dev.key,
        deviceName: dev.name,
        identifiers: dev.identifiers ?? null,
      });
      nativeMetaBySourceAndKey.set(`${nSrc.id}\u0000${dev.key}`, { source: nSrc, device: dev });
    }
  }

  const haCandidates: HaDeviceMatchCandidate[] = [];
  const haDomainByDeviceId = new Map<string, string | null>();
  const haIntegrationByDeviceId = new Map<string, HouseIntegrationId>();
  const haTokensByDeviceId = new Map<string, string[]>();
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
      (domain ? mapHaDomainToNative(domain) : null) ??
      mergedIdentifiers.map(([dom, value]) => mapHaDomainToNative(dom, value)).find((i) => i !== null) ??
      null;
    if (integration) haIntegrationByDeviceId.set(d.id, integration);

    const candidate: HaDeviceMatchCandidate = {
      deviceId: d.id,
      deviceName: d.name,
      haDeviceId: d.deviceExternalId,
      haIntegrationDomain: domain,
      identifiers: mergedIdentifiers,
      connections: mergedConnections,
      serialNumber,
    };
    haCandidates.push(candidate);
    const tokens = extractHaFoundMatchTokens(candidate);
    if (tokens.length > 0) haTokensByDeviceId.set(d.id, tokens);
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

  // Merge stored UI-made KNX entity configs (`knx_es_<ULID>`) from HA inventory snapshots, and read any missing ones
  // live from Home Assistant when refreshing for matches/preview.
  const knxUiConfigs: Record<string, HouseHaKnxUiEntityConfig> = {};
  for (const snap of snapshotByHaSource.values()) {
    if (!snap?.knxUiEntities) continue;
    for (const [eid, cfg] of Object.entries(snap.knxUiEntities)) {
      knxUiConfigs[eid] = cfg;
    }
  }
  const hasKnxNative = nativeSources.some((s) => s.nativeIntegration === 'knx');
  if (hasKnxNative && options.refreshNative) {
    const missingBySource = new Map<string, string[]>();
    for (const c of haCapRows) {
      if (!c.entityId || knxUiConfigs[c.entityId]) continue;
      if (knxHaUniqueIdShape(c.meta.haUniqueId).kind !== 'made_in_ha_ui') continue;
      const list = missingBySource.get(c.sourceId) ?? [];
      list.push(c.entityId);
      missingBySource.set(c.sourceId, list);
    }
    for (const [srcId, entityIds] of missingBySource) {
      const haSrc = haSources.find((s) => s.id === srcId);
      if (!haSrc?.connectionId) continue;
      const [connRow] = await services.db
        .select()
        .from(catalogConnections)
        .where(eq(catalogConnections.id, haSrc.connectionId));
      if (connRow?.catalogId !== 'homeassistant' || connRow.status !== 'active') continue;
      const heldTok = options.burrowId
        ? await resolveHeldTokenForSource(services, options.burrowId, houseId, haSrc.id)
        : { active: false, token: null };
      const liveConfigs = await readHaKnxUiEntityConfigs(services, connRow, {
        adminToken: heldTok.token,
        entityIds,
      });
      Object.assign(knxUiConfigs, liveConfigs);
    }
  }

  // Home Assistant's KNX devices are groupings with no hardware ids: their entities pair one by one instead.
  const entities = matchEntitiesForHouse({
    haDevices: haDeviceRows,
    haCapabilities: haCapRows,
    haIntegrationByDeviceId,
    haDomainByDeviceId,
    nativeSources,
    nativeDevicesBySource,
    activeMoveByDeviceId,
    ...(Object.keys(knxUiConfigs).length > 0 ? { knxUiConfigs } : {}),
  });

  // Nibe heat pumps carry no shared serial/MAC across Home Assistant (`nibe_heatpump`) and NibeGW/Modbus TCP:
  // match when there is one Nibe pump on each side and their coil addresses overlap; the owner confirms in preview.
  const capsByHaDevId = new Map<string, (typeof haCapRows)[number][]>();
  for (const c of haCapRows) {
    const list = capsByHaDevId.get(c.deviceId) ?? [];
    list.push(c);
    capsByHaDevId.set(c.deviceId, list);
  }
  const nibeNativeSources = nativeSources.filter((s) => s.nativeIntegration === 'nibe');
  const nibeMatchedByDeviceId = new Map<
    string,
    { nativeSourceId: string; deviceKey: string; deviceName: string; proofs: HouseMoveMatchProof[] }
  >();
  const nibeAmbiguousByDeviceId = new Map<string, string[]>();
  if (nibeNativeSources.length > 0) {
    const nativeNibePumps = nibeNativeSources.flatMap((s) =>
      (nativeDevicesBySource.get(s.id) ?? []).map((dev) => ({
        nativeSourceId: s.id,
        deviceKey: dev.key,
        deviceName: dev.name,
        capabilities: dev.capabilities.map((c) => ({ registerAddress: c.registerAddress })),
      })),
    );
    for (const haSrc of haSources) {
      const haNibeDevs = haDeviceRows.filter(
        (d) =>
          d.sourceId === haSrc.id &&
          haIntegrationByDeviceId.get(d.id) === 'nibe' &&
          resultByDeviceId.get(d.id)?.status !== 'matched',
      );
      if (haNibeDevs.length === 0) continue;
      const single = matchSingleNibePump(
        haNibeDevs.map((d) => ({
          deviceId: d.id,
          capabilities: (capsByHaDevId.get(d.id) ?? []).map((c) => ({ meta: c.meta })),
        })),
        nativeNibePumps,
      );
      if (single.status === 'matched' && single.haDeviceId && single.native) {
        nibeMatchedByDeviceId.set(single.haDeviceId, {
          nativeSourceId: single.native.nativeSourceId,
          deviceKey: single.native.deviceKey,
          deviceName: single.native.deviceName,
          proofs: single.proofs,
        });
      } else if (single.status === 'ambiguous') {
        const candidateKeys = nativeNibePumps.map((p) => p.deviceKey).sort();
        for (const d of haNibeDevs) {
          nibeAmbiguousByDeviceId.set(d.id, candidateKeys);
        }
      }
    }
  }

  // Identify matched shared-integration devices that have a per-device problem (`needs_attention` in Move all matched)
  // using local DB + native capability checks (no Home Assistant network calls) so take-over cards stay quiet once
  // everything movable has moved.
  const needsAttentionByDeviceId = new Set<string>();
  const haSourceById = new Map(haSources.map((s) => [s.id, s]));
  const haDevById = new Map(haDeviceRows.map((d) => [d.id, d]));
  const sharedMatchedEntries: {
    dev: (typeof haDeviceRows)[number];
    haSource: (typeof haSources)[number];
    nativeSource: (typeof nativeSources)[number];
    natDev: HouseServiceNativeDevice;
    proofs: HouseMoveMatchProof[];
  }[] = [];
  for (const d of haDeviceRows) {
    if (entities.items.has(d.id) || activeMoveByDeviceId.has(d.id)) continue;
    const res = resultByDeviceId.get(d.id);
    if (res?.status !== 'matched' || !res.match) continue;
    const meta = nativeMetaBySourceAndKey.get(`${res.match.nativeSourceId}\u0000${res.match.deviceKey}`);
    if (!meta) continue;
    const scopeInfo = integrationMoveScope({
      integration: res.match.nativeIntegration,
      protocol: meta.device.identifiers?.protocol ?? null,
    });
    if (scopeInfo.sharing !== 'shared') continue;
    const haSource = haSourceById.get(d.sourceId);
    if (!haSource) continue;
    sharedMatchedEntries.push({
      dev: d,
      haSource,
      nativeSource: meta.source,
      natDev: meta.device,
      proofs: res.proofs,
    });
  }

  if (sharedMatchedEntries.length > 0) {
    const uniqueNativeSourceIds = [...new Set(sharedMatchedEntries.map((e) => e.nativeSource.id))];
    const [roomRows, houseRows, holdersEntries] = await Promise.all([
      services.db
        .select({ id: houseRooms.id, name: houseRooms.name })
        .from(houseRooms)
        .where(eq(houseRooms.houseId, houseId)),
      options.burrowId
        ? services.db
            .select({ climateLimits: houses.climateLimits, temperatureUnit: houses.temperatureUnit })
            .from(houses)
            .where(eq(houses.id, houseId))
        : Promise.resolve([]),
      Promise.all(
        uniqueNativeSourceIds.map(async (id) => [id, await movedNativeHolders(services.db, id)] as const),
      ),
    ]);
    const roomNameById = new Map(roomRows.map((r) => [r.id, r.name]));
    const houseRow = houseRows[0] ?? null;
    const holdersByNativeSource = new Map(holdersEntries);
    const gates = houseMoveGatesFor(services);
    const plansByPair = new Map<
      string,
      {
        haSource: (typeof haSources)[number];
        nativeSource: (typeof nativeSources)[number];
        plans: HouseMoveDevicePlan[];
      }
    >();

    for (const entry of sharedMatchedEntries) {
      const { dev, haSource, nativeSource, natDev, proofs } = entry;
      if (!nativeSource.nativeIntegration) continue;
      const holder = holdersByNativeSource.get(nativeSource.id)?.byKey.get(natDev.key);
      if (holder && holder.id !== dev.id) {
        needsAttentionByDeviceId.add(dev.id);
        continue;
      }
      const haCaps = (capsByHaDevId.get(dev.id) ?? []).sort((a, b) => a.position - b.position);
      const haEntityIds = haCaps.map((c) => c.entityId).filter((e): e is string => Boolean(e));
      if (dev.entityId && !haEntityIds.includes(dev.entityId)) haEntityIds.unshift(dev.entityId);

      const capMatch = matchDeviceCapabilities(
        natDev.key,
        haCaps.map((c) => ({
          id: c.id,
          externalId: c.externalId,
          entityId: c.entityId,
          name: c.name,
          kind: c.kind,
          meta: c.meta,
        })),
        natDev.capabilities.map((c) => ({
          key: c.key,
          name: c.name,
          kind: c.kind,
          meta: c.meta,
          ...(c.haUniqueIds ? { haUniqueIds: c.haUniqueIds } : {}),
          ...(c.channel !== undefined ? { channel: c.channel } : {}),
          ...(c.registerAddress !== undefined ? { registerAddress: c.registerAddress } : {}),
        })),
      );
      if (capMatch.ambiguous.length > 0) {
        needsAttentionByDeviceId.add(dev.id);
        continue;
      }
      const roomName = dev.roomId ? (roomNameById.get(dev.roomId) ?? null) : null;
      const loosened = capMatch.matched.some((m) => {
        const cap = haCaps.find((c) => c.id === m.haCapabilityId);
        const nativeCap = natDev.capabilities.find((c) => c.key === m.nativeCapabilityKey);
        return (
          cap &&
          nativeCap &&
          movedCapability({
            dev,
            cap,
            native: nativeCap,
            match: m,
            roomName,
            haSourceReadOnly: haSource.readOnly,
            nativeSourceReadOnly: nativeSource.readOnly,
          }).looser
        );
      });
      if (loosened) {
        needsAttentionByDeviceId.add(dev.id);
        continue;
      }
      const snapshot = snapshotByHaSource.get(haSource.id) ?? null;
      const exposedToAppleHome = snapshot
        ? appleHomeBridgesForEntities(snapshot, haEntityIds).length > 0
        : false;
      if (exposedToAppleHome && !gates.appleHomeBridgeReady) {
        needsAttentionByDeviceId.add(dev.id);
        continue;
      }
      const pairKey = `${haSource.id}\u0000${nativeSource.id}`;
      const bucket = plansByPair.get(pairKey) ?? { haSource, nativeSource, plans: [] };
      bucket.plans.push({
        deviceId: dev.id,
        deviceName: dev.name,
        haDeviceId: dev.deviceExternalId,
        haExternalId: dev.externalId,
        haEntityIds,
        nativeSourceId: nativeSource.id,
        nativeIntegration: nativeSource.nativeIntegration,
        nativeDeviceKey: natDev.key,
        nativeDeviceName: natDev.name,
        proofs,
        matchedCapabilities: capMatch.matched,
        unmatchedHaCapabilities: capMatch.unmatchedHa,
        unmatchedNativeCapabilities: capMatch.unmatchedNative,
        exposedToAppleHome,
      });
      plansByPair.set(pairKey, bucket);
    }

    for (const { haSource, nativeSource, plans } of plansByPair.values()) {
      const lBlocks = await leftoverBlocks(services.db, {
        houseId,
        plans,
        devices: haDevById,
        capabilities: capsByHaDevId,
        roomNames: roomNameById,
        haSourceReadOnly: haSource.readOnly,
      });
      for (const b of lBlocks) {
        if (b.deviceId) needsAttentionByDeviceId.add(b.deviceId);
      }

      if (options.burrowId && houseRow) {
        const nativeDevsByKey = new Map(
          (nativeDevicesBySource.get(nativeSource.id) ?? []).map((nd) => [nd.key, nd]),
        );
        const targets = moveRewriteTargets({
          plans,
          devices: haDevById,
          capabilities: capsByHaDevId,
          roomNames: roomNameById,
          nativeTempUnit: nativeSource.temperatureUnit,
          haSourceReadOnly: haSource.readOnly,
          nativeSourceReadOnly: nativeSource.readOnly,
          nativeNow: (deviceKey, capabilityKey) => {
            const cap = nativeDevsByKey.get(deviceKey)?.capabilities.find((c) => c.key === capabilityKey);
            return cap ? { name: cap.name, readOnly: cap.readOnly, meta: cap.meta } : null;
          },
        });
        const nativeKeys = plans.map((p) => p.nativeDeviceKey);
        const haDeviceIdByNativeKey = new Map(plans.map((p) => [p.nativeDeviceKey, p.deviceId]));
        const nativeCopies = nativeKeys.length
          ? await services.db
              .select({ id: houseDevices.id, externalId: houseDevices.externalId })
              .from(houseDevices)
              .where(
                and(eq(houseDevices.sourceId, nativeSource.id), inArray(houseDevices.externalId, nativeKeys)),
              )
          : [];
        const nativeCopyToHaDeviceId = new Map<string, string>();
        for (const c of nativeCopies) {
          const haDevId = haDeviceIdByNativeKey.get(c.externalId);
          if (haDevId) nativeCopyToHaDeviceId.set(c.id, haDevId);
        }
        const droppedCapabilities = droppedCapabilitiesOf(plans, capsByHaDevId);
        const droppedCapabilityToDeviceId = new Map<string, string>();
        for (const plan of plans) {
          const kept = new Set(plan.matchedCapabilities.map((m) => m.haCapabilityId));
          for (const c of capsByHaDevId.get(plan.deviceId) ?? []) {
            if (!kept.has(c.id)) droppedCapabilityToDeviceId.set(c.id, plan.deviceId);
          }
        }
        const rewrites = await olderAutomationRewrites(services.db, {
          burrowId: options.burrowId,
          haConnectionId: haSource.connectionId,
          entities: targets,
          house: { climateLimits: houseRow.climateLimits, temperatureUnit: houseRow.temperatureUnit },
          nativeCopyDeviceIds: new Set(nativeCopies.map((c) => c.id)),
          nativeCopyToHaDeviceId,
          droppedCapabilities,
          droppedCapabilityToDeviceId,
        });
        for (const b of olderAutomationPlans(rewrites).blocks) {
          if (b.deviceId) needsAttentionByDeviceId.add(b.deviceId);
        }
      }
    }
  }

  for (const d of haDeviceRows) {
    const haTokens = haTokensByDeviceId.get(d.id);
    const tokensField = haTokens && haTokens.length > 0 ? { haTokens } : {};
    const entityItem = entities.items.get(d.id);
    if (entityItem) {
      matches.push({ ...entityItem, ...tokensField });
      const offer = entities.offers.get(d.id);
      if (offer) offersByDeviceId.set(d.id, offer);
      if (offer && d.deviceExternalId) offersByHaDeviceId.set(d.deviceExternalId, offer);
      continue;
    }
    const activeMoveId = activeMoveByDeviceId.get(d.id) ?? null;
    const haDomain = haDomainByDeviceId.get(d.id) ?? null;

    const nibeMatch = nibeMatchedByDeviceId.get(d.id);
    if (nibeMatch) {
      const meta = nativeMetaBySourceAndKey.get(`${nibeMatch.nativeSourceId}\u0000${nibeMatch.deviceKey}`);
      const scopeInfo = integrationMoveScope({
        integration: 'nibe',
        protocol: meta?.device.identifiers?.protocol ?? null,
      });
      matches.push({
        deviceId: d.id,
        deviceName: d.name,
        haSourceId: d.sourceId,
        haDeviceId: d.deviceExternalId,
        haIntegrationDomain: haDomain,
        nativeSourceId: nibeMatch.nativeSourceId,
        nativeIntegration: 'nibe',
        sharing: scopeInfo.sharing,
        scope: scopeInfo.scope,
        status: 'matched',
        nativeDeviceKey: nibeMatch.deviceKey,
        nativeDeviceName: nibeMatch.deviceName,
        proofs: nibeMatch.proofs,
        candidateKeys: [],
        activeMoveId,
        requiresOwnerConfirm: true,
        ...tokensField,
      });
      const offer: HouseDeviceMoveOffer = {
        haSourceId: d.sourceId,
        nativeSourceId: nibeMatch.nativeSourceId,
        nativeIntegration: 'nibe',
        nativeDeviceKey: nibeMatch.deviceKey,
        nativeDeviceName: nibeMatch.deviceName,
        sharing: scopeInfo.sharing,
        scope: scopeInfo.scope,
        activeMoveId,
      };
      offersByDeviceId.set(d.id, offer);
      if (d.deviceExternalId) offersByHaDeviceId.set(d.deviceExternalId, offer);
      continue;
    }

    const nibeAmb = nibeAmbiguousByDeviceId.get(d.id);
    if (nibeAmb) {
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
        status: 'ambiguous',
        nativeDeviceKey: null,
        nativeDeviceName: null,
        proofs: [],
        candidateKeys: nibeAmb,
        activeMoveId,
        ...tokensField,
      });
      continue;
    }

    const res = resultByDeviceId.get(d.id);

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
        ...(needsAttentionByDeviceId.has(d.id) ? { needsAttention: true } : {}),
        ...tokensField,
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
        ...tokensField,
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
    knxUiConfigs,
  };
}

/**
 * Computes unambiguous `HouseDeviceMoveOffer` maps for a house, used by device detail and inventory reads.
 * Only ever returns offers for strict 1-to-1 hardware/protocol identifier matches.
 */
export async function computeMoveOffersForHouse(
  services: Services,
  houseId: string,
): Promise<{
  byDeviceId: Map<string, HouseDeviceMoveOffer>;
  byHaDeviceId: Map<string, HouseDeviceMoveOffer>;
}> {
  const ctx = await collectMatchesForHouse(services, houseId, { refreshNative: false });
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

export async function collectDependantsForMove(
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
    nativeNow: (deviceKey, capabilityKey) => {
      const cap = nativeDevicesByKey.get(deviceKey)?.capabilities.find((c) => c.key === capabilityKey);
      return cap ? { name: cap.name, readOnly: cap.readOnly, meta: cap.meta } : null;
    },
  });
  const nativeKeys = devicePlans.map((p) => p.nativeDeviceKey);
  const haDeviceIdByNativeKey = new Map(devicePlans.map((p) => [p.nativeDeviceKey, p.deviceId]));
  const nativeCopies = nativeKeys.length
    ? await services.db
        .select({ id: houseDevices.id, externalId: houseDevices.externalId })
        .from(houseDevices)
        .where(and(eq(houseDevices.sourceId, nativeSource.id), inArray(houseDevices.externalId, nativeKeys)))
    : [];
  const nativeCopyToHaDeviceId = new Map<string, string>();
  for (const c of nativeCopies) {
    const haDevId = haDeviceIdByNativeKey.get(c.externalId);
    if (haDevId) nativeCopyToHaDeviceId.set(c.id, haDevId);
  }
  const droppedCapabilities = droppedCapabilitiesOf(devicePlans, capsByDeviceId);
  const droppedCapabilityToDeviceId = new Map<string, string>();
  for (const plan of devicePlans) {
    const kept = new Set(plan.matchedCapabilities.map((m) => m.haCapabilityId));
    for (const c of capsByDeviceId.get(plan.deviceId) ?? []) {
      if (!kept.has(c.id)) droppedCapabilityToDeviceId.set(c.id, plan.deviceId);
    }
  }
  const rewrites = await olderAutomationRewrites(services.db, {
    burrowId,
    haConnectionId: haSource.connectionId,
    entities: targets,
    house: { climateLimits: params.houseClimateLimits, temperatureUnit: params.houseTempUnit },
    nativeCopyDeviceIds: new Set(nativeCopies.map((c) => c.id)),
    nativeCopyToHaDeviceId,
    droppedCapabilities,
    droppedCapabilityToDeviceId,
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
// Protocol backward-compatibility projections (< HOUSE_HEATING_MOVES_MINOR)
// ---------------------------------------------------------------------------------------------------------------

function projectProofsForProtocol(
  proofs: readonly HouseMoveMatchProof[],
  protocolMinor?: number,
): HouseMoveMatchProof[] {
  if (protocolKnowsHouseHeatingMoves(protocolMinor)) return [...proofs];
  return proofs.map((p) =>
    p.kind === 'coil_address' || p.kind === 'owner_confirm' ? { ...p, kind: 'integration_uid' as const } : p,
  );
}

export function projectMatchItemForProtocol(
  item: HouseMoveMatchItem,
  protocolMinor?: number,
): HouseMoveMatchItem {
  if (protocolKnowsHouseSetupFirst(protocolMinor)) return item;
  const { needsAttention: _na, haTokens: _ht, ...withoutSetupFirst } = item;
  if (protocolKnowsHouseHeatingMoves(protocolMinor)) return withoutSetupFirst;
  const { requiresOwnerConfirm: _omit, ...rest } = withoutSetupFirst;
  return { ...rest, proofs: projectProofsForProtocol(item.proofs, protocolMinor) };
}

function projectDevicePlanForProtocol(
  plan: HouseMoveDevicePlan,
  protocolMinor?: number,
): HouseMoveDevicePlan {
  if (protocolKnowsHouseHeatingMoves(protocolMinor)) return plan;
  const { handover: _omit, ...rest } = plan;
  return { ...rest, proofs: projectProofsForProtocol(plan.proofs, protocolMinor) };
}

export function projectBlocksForProtocol(
  blocks: readonly HouseMoveBlock[],
  protocolMinor?: number,
): HouseMoveBlock[] {
  if (protocolKnowsHouseHeatingMoves(protocolMinor)) return [...blocks];
  return blocks.map((b) =>
    b.code === 'owner_confirmation_required' ? { ...b, code: 'no_device_match' as const } : b,
  );
}

export function projectPreviewForProtocol(
  preview: HouseMovePreview,
  protocolMinor?: number,
): HouseMovePreview {
  if (protocolKnowsHouseHeatingMoves(protocolMinor)) return preview;
  const { stayingDevices: _s, ownerConfirm: _o, handover: _h, ...rest } = preview;
  return {
    ...rest,
    scope: preview.scope === 'matched' ? 'integration' : preview.scope,
    blocks: projectBlocksForProtocol(preview.blocks, protocolMinor),
    devices: preview.devices.map((p) => projectDevicePlanForProtocol(p, protocolMinor)),
  };
}

export function projectMoveRecordForProtocol(move: HouseMoveRecord, protocolMinor?: number): HouseMoveRecord {
  if (protocolKnowsHouseHeatingMoves(protocolMinor)) return move;
  const { handover: _h, ...rest } = move;
  return {
    ...rest,
    scope: move.scope === 'matched' ? 'integration' : move.scope,
    devices: move.devices.map((p) => projectDevicePlanForProtocol(p, protocolMinor)),
    checkResult: move.checkResult
      ? {
          ...move.checkResult,
          devices: move.checkResult.devices.map(
            ({ liveReadings: _lr, totalReadings: _tr, liveSettings: _ls, totalSettings: _ts, ...d }) => d,
          ),
        }
      : null,
  };
}
