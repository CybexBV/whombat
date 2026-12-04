/**
 * Moving an integration whose Home Assistant entities move one by one (KNX): most of its entities have no Home
 * Assistant device, and its devices there are groupings, not hardware. Each entity pairs by its unique id
 * (`matchHaEntitiesByUniqueId` in `@whombat/core`); this is the preview's side of it: which House devices that covers,
 * their match items and pairs, what stays with Home Assistant, and what stops the move.
 */
import {
  ENTITY_MATCHED_INTEGRATIONS,
  type EntityMatchNativeDevice,
  type EntityStaying,
  type EntityUnclear,
  type HouseCapabilityMatch,
  type HouseDeviceMoveOffer,
  type HouseHaKnxUiEntityConfig,
  type HouseIntegrationId,
  type HouseInventoryStoredSnapshot,
  type HouseMoveBlock,
  type HouseMoveDevicePlan,
  type HouseMoveEntities,
  type HouseMoveIntegrationId,
  type HouseMoveMatchItem,
  type HouseMoveScope,
  type HouseServiceNativeDevice,
  type HouseUnmatchedHaCapability,
  type HouseUnmatchedNativeCapability,
  integrationMoveScope,
  isNativePart,
  mapHaDomainToNative,
  matchHaEntitiesByUniqueId,
  nativeDeviceRoles,
} from '@whombat/core';
import { and, eq, isNotNull } from 'drizzle-orm';
import type { Db } from '../db/client';
import { type houseCapabilities, houseDevices, type houseSources } from '../db/schema/index';
import { guardedControl } from './move-plan';

type DeviceRow = typeof houseDevices.$inferSelect;
type CapabilityRow = typeof houseCapabilities.$inferSelect;
type SourceRow = typeof houseSources.$inferSelect;

/**
 * The integration each Home Assistant House device's entities come from, for a device whose own Home Assistant device
 * doesn't say (an entity without a device): the platform the Home Assistant sync recorded on its capabilities, else the
 * integration the stored inventory lists the entity under. Only integrations whose entities move one by one: for the
 * others an entity without a device takes no part in a move, as before.
 */
export function entityIntegrations(
  devices: readonly DeviceRow[],
  capabilities: readonly CapabilityRow[],
  snapshots: Iterable<HouseInventoryStoredSnapshot | null>,
): Map<string, HouseIntegrationId> {
  const byEntity = new Map<string, HouseIntegrationId>();
  for (const snap of snapshots)
    for (const integ of snap?.integrations ?? []) {
      const native = integ.nativeIntegration ?? mapHaDomainToNative(integ.domain);
      if (!native || !ENTITY_MATCHED_INTEGRATIONS.has(native)) continue;
      for (const dev of integ.devices)
        if (!dev.haDeviceId && dev.primaryEntityId) byEntity.set(dev.primaryEntityId.toLowerCase(), native);
    }
  const out = new Map<string, HouseIntegrationId>();
  const capsByDevice = groupByDevice(capabilities);
  for (const d of devices) {
    for (const c of capsByDevice.get(d.id) ?? []) {
      const platform = c.meta.haPlatform ? mapHaDomainToNative(c.meta.haPlatform) : null;
      const found =
        (platform && ENTITY_MATCHED_INTEGRATIONS.has(platform) ? platform : null) ??
        (c.entityId ? byEntity.get(c.entityId.toLowerCase()) : undefined);
      if (found) {
        out.set(d.id, found);
        break;
      }
    }
  }
  return out;
}

function groupByDevice(capabilities: readonly CapabilityRow[]): Map<string, CapabilityRow[]> {
  const out = new Map<string, CapabilityRow[]>();
  for (const c of capabilities) {
    const list = out.get(c.deviceId);
    if (list) list.push(c);
    else out.set(c.deviceId, [c]);
  }
  return out;
}

export interface EntityMatches {
  /** The House devices of an integration whose entities move one by one, for which these matches stand. */
  deviceIds: Set<string>;
  /** Their match items, in place of the hardware matches (Home Assistant's KNX devices carry no hardware ids). */
  items: Map<string, HouseMoveMatchItem>;
  offers: Map<string, HouseDeviceMoveOffer>;
  pairs: Map<string, HouseCapabilityMatch[]>;
  staying: EntityStaying[];
  unclear: EntityUnclear[];
}

/** Home Assistant's own device for its KNX connection (`_<config entry id>_interface`). */
const isHaConnectionDevice = (d: DeviceRow) =>
  (d.haIdentifiers ?? []).some(([domain, id]) => domain === 'knx' && /^_.+_interface$/.test(id));

/** Pairs the entities of every integration that moves them one by one, against that integration's native devices. */
export function matchEntitiesForHouse(input: {
  haDevices: readonly DeviceRow[];
  haCapabilities: readonly CapabilityRow[];
  haIntegrationByDeviceId: ReadonlyMap<string, HouseMoveIntegrationId>;
  haDomainByDeviceId: ReadonlyMap<string, string | null>;
  nativeSources: readonly SourceRow[];
  nativeDevicesBySource: ReadonlyMap<string, HouseServiceNativeDevice[]>;
  activeMoveByDeviceId: ReadonlyMap<string, string>;
  /** Group-address configs read from HA `knx/get_entity_config` for UI-created KNX entities, keyed by `entity_id`. */
  knxUiConfigs?: Readonly<Record<string, HouseHaKnxUiEntityConfig>>;
}): EntityMatches {
  const out: EntityMatches = {
    deviceIds: new Set(),
    items: new Map(),
    offers: new Map(),
    pairs: new Map(),
    staying: [],
    unclear: [],
  };
  const capsByDevice = groupByDevice(input.haCapabilities);

  for (const integration of ENTITY_MATCHED_INTEGRATIONS) {
    const sources = input.nativeSources.filter((s) => s.nativeIntegration === integration);
    if (sources.length === 0) continue;
    const haDevices = input.haDevices.filter((d) => input.haIntegrationByDeviceId.get(d.id) === integration);
    const natives: EntityMatchNativeDevice[] = sources.flatMap((s) =>
      (input.nativeDevicesBySource.get(s.id) ?? []).map((dev) => ({
        nativeSourceId: s.id,
        nativeIntegration: integration,
        deviceKey: dev.key,
        deviceName: dev.name,
        identifiers: dev.identifiers ?? null,
        capabilities: dev.capabilities,
      })),
    );
    const result = matchHaEntitiesByUniqueId(
      haDevices.map((d) => ({
        deviceId: d.id,
        deviceName: d.name,
        haConnection: isHaConnectionDevice(d),
        capabilities: (capsByDevice.get(d.id) ?? [])
          .sort((a, b) => a.position - b.position)
          .map((c) => ({
            id: c.id,
            externalId: c.externalId,
            entityId: c.entityId,
            name: c.name,
            kind: c.kind,
            meta: c.meta,
          })),
      })),
      natives,
      input.knxUiConfigs ? { knxUiConfigs: input.knxUiConfigs } : undefined,
    );
    out.staying.push(...result.staying);
    out.unclear.push(...result.unclear);
    const { sharing, scope } = integrationMoveScope({ integration });
    for (const d of haDevices) {
      out.deviceIds.add(d.id);
      const m = result.devices.find((r) => r.deviceId === d.id);
      const native = m?.status === 'matched' ? m.native : null;
      const activeMoveId = input.activeMoveByDeviceId.get(d.id) ?? null;
      out.items.set(d.id, {
        deviceId: d.id,
        deviceName: d.name,
        haSourceId: d.sourceId,
        haDeviceId: d.deviceExternalId,
        haIntegrationDomain: input.haDomainByDeviceId.get(d.id) ?? integration,
        nativeSourceId: native?.nativeSourceId ?? null,
        nativeIntegration: native ? integration : null,
        sharing: native ? sharing : null,
        scope: native ? scope : null,
        status: m?.status ?? 'unmatched',
        nativeDeviceKey: native?.deviceKey ?? null,
        nativeDeviceName: native?.deviceName ?? null,
        proofs: m?.proofs ?? [],
        candidateKeys: m?.candidateKeys ?? [],
        activeMoveId,
      });
      if (!native || !m) continue;
      out.pairs.set(d.id, m.pairs);
      out.offers.set(d.id, {
        haSourceId: d.sourceId,
        nativeSourceId: native.nativeSourceId,
        nativeIntegration: integration,
        nativeDeviceKey: native.deviceKey,
        nativeDeviceName: native.deviceName,
        sharing,
        scope,
        activeMoveId,
      });
    }
  }
  return out;
}

/** A moving device's capabilities as its entity pairs say: the pairs, and what of it has no native partner. */
export function entityCapabilityMatch(
  pairs: readonly HouseCapabilityMatch[],
  haCaps: readonly CapabilityRow[],
): { matched: HouseCapabilityMatch[]; unmatchedHa: HouseUnmatchedHaCapability[] } {
  const paired = new Set(pairs.map((p) => p.haCapabilityId));
  return {
    matched: [...pairs],
    unmatchedHa: haCaps
      .filter((c) => !paired.has(c.id))
      .map((c) => ({
        capabilityId: c.id,
        entityId: c.entityId,
        name: c.name,
        kind: c.kind,
        deviceClass: c.meta.deviceClass ?? null,
        unit: c.meta.unit ?? null,
      })),
  };
}

/**
 * The native capabilities no moving device pairs with go to the device that keeps the native key; its parts list none.
 * Plans of other integrations keep what `matchDeviceCapabilities` gave them.
 */
function shareNativeLeftovers(
  plans: HouseMoveDevicePlan[],
  entityDeviceIds: ReadonlySet<string>,
  nativeDevicesByKey: ReadonlyMap<string, HouseServiceNativeDevice>,
): void {
  const roles = nativeDeviceRoles(plans);
  const byDevice = new Map(plans.map((p) => [p.deviceId, p]));
  for (const plan of plans) {
    if (!entityDeviceIds.has(plan.deviceId)) continue;
    const role = roles.get(plan.deviceId);
    if (!role?.main) {
      plan.unmatchedNativeCapabilities = [];
      continue;
    }
    const taken = new Set(
      role.group.flatMap(
        (id) => byDevice.get(id)?.matchedCapabilities.map((m) => m.nativeCapabilityKey) ?? [],
      ),
    );
    plan.unmatchedNativeCapabilities = (nativeDevicesByKey.get(plan.nativeDeviceKey)?.capabilities ?? [])
      .filter((c) => !taken.has(c.key))
      .map(
        (c): HouseUnmatchedNativeCapability => ({
          capabilityKey: c.key,
          name: c.name,
          kind: c.kind,
          deviceClass: c.meta.deviceClass ?? null,
          unit: c.meta.unit ?? null,
        }),
      );
  }
}

interface EntityPreviewInput {
  matches: EntityMatches;
  scope: HouseMoveScope;
  haSource: Pick<SourceRow, 'id' | 'readOnly'>;
  integration: HouseMoveIntegrationId;
  devices: readonly DeviceRow[];
  capabilities: ReadonlyMap<string, readonly CapabilityRow[]>;
  roomNames: ReadonlyMap<string, string>;
  /** The preview's device plans: their native leftovers are shared out here. */
  plans: HouseMoveDevicePlan[];
  nativeDevicesByKey: ReadonlyMap<string, HouseServiceNativeDevice>;
  haIntegrationByDeviceId: ReadonlyMap<string, HouseMoveIntegrationId>;
}

/**
 * The preview's part for an integration whose entities move one by one, or null for any other: what stops the take-over
 * and how many entities move. What no moving device pairs with is shared out first (`shareNativeLeftovers`).
 */
export function entityPreview(
  input: EntityPreviewInput,
): { blocks: HouseMoveBlock[]; entities: HouseMoveEntities } | null {
  shareNativeLeftovers(input.plans, input.matches.deviceIds, input.nativeDevicesByKey);
  if (
    input.scope !== 'integration' ||
    input.integration === 'unifi_protect' ||
    !ENTITY_MATCHED_INTEGRATIONS.has(input.integration)
  )
    return null;
  const mine = new Set(
    input.devices
      .filter(
        (d) =>
          d.sourceId === input.haSource.id &&
          input.matches.deviceIds.has(d.id) &&
          input.haIntegrationByDeviceId.get(d.id) === input.integration,
      )
      .map((d) => d.id),
  );
  return { blocks: entityBlocks(input, mine), entities: entityCounts(input, mine) };
}

/**
 * What stops a take-over for its entities: two Home Assistant entities naming one native capability (neither can be
 * told apart), and a door, lock, gate, alarm or climate control that would stay behind on Home Assistant. Named.
 */
function entityBlocks(input: EntityPreviewInput, mine: ReadonlySet<string>): HouseMoveBlock[] {
  const devices = new Map(input.devices.map((d) => [d.id, d]));
  const blocks: HouseMoveBlock[] = [];
  for (const u of input.matches.unclear) {
    if (!mine.has(u.deviceId)) continue;
    blocks.push({
      code: 'ambiguous_capability_match',
      deviceId: u.deviceId,
      deviceName: u.deviceName.slice(0, 120),
      ...(u.entityId ? { entityId: u.entityId } : {}),
    });
  }
  for (const s of input.matches.staying) {
    // An unclear one stops the move above already.
    if (s.reason === 'unclear') continue;
    const dev = devices.get(s.deviceId);
    const cap = input.capabilities.get(s.deviceId)?.find((c) => c.id === s.capabilityId);
    if (!dev || !cap || !mine.has(s.deviceId)) continue;
    const roomName = dev.roomId ? (input.roomNames.get(dev.roomId) ?? null) : null;
    if (!guardedControl(dev, cap, roomName, input.haSource.readOnly)) continue;
    blocks.push({
      code: 'move_unmatched_control',
      deviceId: dev.id,
      deviceName: dev.name.slice(0, 120),
      capabilityId: cap.id,
      capabilityName: cap.name.slice(0, 120),
      ...(cap.entityId ? { entityId: cap.entityId } : {}),
    });
  }
  return blocks;
}

/** How many of the integration's Home Assistant entities move, and which stay with Home Assistant and why. */
function entityCounts(input: EntityPreviewInput, mine: ReadonlySet<string>): HouseMoveEntities {
  return {
    total: [...mine].reduce((n, id) => n + (input.capabilities.get(id)?.length ?? 0), 0),
    moving: input.plans
      .filter((p) => mine.has(p.deviceId))
      .reduce((n, p) => n + p.matchedCapabilities.length, 0),
    staying: input.matches.staying
      .filter((s) => mine.has(s.deviceId))
      .slice(0, 2000)
      .map((s) => ({ ...s, name: s.name.slice(0, 120) })),
  };
}

/** The native devices an earlier move already took over, each by the moved House device that holds its key. */
export interface MovedNativeHolders {
  byKey: Map<string, { id: string; name: string }>;
  /** Every moved row and part on the source: nothing a later move does may touch them or their capabilities. */
  ids: string[];
}

/**
 * The rows earlier moves left on a native source (a moved device, or a part of one): a second move onto the same native
 * device would absorb the first one's row and delete its capabilities, so it waits (`device_already_moved`).
 */
export async function movedNativeHolders(db: Db, nativeSourceId: string): Promise<MovedNativeHolders> {
  const rows = await db
    .select({
      id: houseDevices.id,
      name: houseDevices.name,
      externalId: houseDevices.externalId,
      deviceExternalId: houseDevices.deviceExternalId,
    })
    .from(houseDevices)
    .where(
      // A row the native integration hasn't reported for a while is marked gone but still belongs to its move: it
      // comes back when the device does, so it counts until it is moved back or removed.
      and(eq(houseDevices.sourceId, nativeSourceId), isNotNull(houseDevices.originHaSourceId)),
    );
  const byKey = new Map<string, { id: string; name: string }>();
  // The device under the native key names it, before any of its parts.
  for (const r of [...rows].sort((a, b) => Number(isNativePart(a)) - Number(isNativePart(b)))) {
    const key = isNativePart(r) ? r.deviceExternalId : r.externalId;
    if (key && !byKey.has(key)) byKey.set(key, { id: r.id, name: r.name });
  }
  return { byKey, ids: rows.map((r) => r.id) };
}

/** A block for each moved device whose native device a planned device would move onto, once each. */
export function movedNativeBlocks(
  plans: readonly Pick<HouseMoveDevicePlan, 'nativeDeviceKey'>[],
  holders: MovedNativeHolders,
): HouseMoveBlock[] {
  const named = new Map<string, HouseMoveBlock>();
  for (const p of plans) {
    const holder = holders.byKey.get(p.nativeDeviceKey);
    if (holder && !named.has(holder.id))
      named.set(holder.id, {
        code: 'device_already_moved',
        deviceId: holder.id,
        deviceName: holder.name.slice(0, 120),
      });
  }
  return [...named.values()];
}
