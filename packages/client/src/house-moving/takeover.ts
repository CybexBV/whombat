/**
 * Guided "Let Whombat take over" offers for a house that uses Home Assistant: identifies Home Assistant
 * integrations Whombat can run directly (side by side with Home Assistant) and pairs them with hubs found on
 * the network or already running on Whombat, so the owner can connect and move all matched devices in one flow.
 */
import {
  type HouseIntegrationId,
  type HouseMoveMatchItem,
  type HouseNativeFound,
  type HouseNativeInstanceSummary,
  integrationMoveScope,
  mapHaDomainToNative,
} from '@whombat/core';
import { integrationName } from '../houseNative/index';

export type HouseTakeoverMode = 'move_matched' | 'attach_and_move' | 'setup_and_move';

export interface HouseTakeoverOffer {
  /** Stable key for React lists and selection. */
  key: string;
  /**
   * - `move_matched`: native hub is already set up, answering and in House with matched HA devices ready to move.
   * - `attach_and_move`: native hub is set up and answering in the house service, needs joining to House, then move.
   * - `setup_and_move`: hub was found on the network, needs native setup + joining to House, then move all matched.
   */
  mode: HouseTakeoverMode;
  integration: HouseIntegrationId;
  title: string;
  host: string | null;
  /** Network discovery payload when `mode === 'setup_and_move'`. */
  found: HouseNativeFound | null;
  /** Native instance id when already set up (`move_matched` or `attach_and_move`). */
  instanceId: string | null;
  /** House source id when already joined (`move_matched`). */
  nativeSourceId: string | null;
  /** Home Assistant source holding the devices to move. */
  haSourceId: string;
  /** Unmoved HA devices for this integration that can be considered for this offer. */
  haDeviceCount: number;
  /** Devices already strictly matched on `nativeSourceId` (non-zero for `move_matched`). */
  matchedDeviceCount: number;
}

/** True for integrations that run side by side with Home Assistant (never take-over networks like Zigbee/Z-Wave/NibeGW). */
export function isSharedTakeoverIntegration(integration: HouseIntegrationId): boolean {
  return integrationMoveScope({ integration }).sharing === 'shared';
}

function mappedIntegrationOf(item: HouseMoveMatchItem): HouseIntegrationId | null {
  if (item.nativeIntegration) return item.nativeIntegration;
  if (item.haIntegrationDomain) return mapHaDomainToNative(item.haIntegrationDomain);
  return null;
}

/**
 * True when Home Assistant holds at least one unmoved device belonging to a shared integration Whombat can
 * run itself. Used to decide whether to ask the house service what hubs are on the network.
 */
export function hasSharedHaDevices(matches: readonly HouseMoveMatchItem[]): boolean {
  for (const item of matches) {
    if (item.activeMoveId) continue;
    const integration = mappedIntegrationOf(item);
    if (integration && isSharedTakeoverIntegration(integration)) return true;
  }
  return false;
}

const MODE_ORDER: Record<HouseTakeoverMode, number> = {
  move_matched: 0,
  attach_and_move: 1,
  setup_and_move: 2,
};

/**
 * Computes calm, owner-only take-over offers from Home Assistant device matches, network discovery, and running
 * native instances:
 * - Only shared integrations that leave Home Assistant running side by side.
 * - Never offers take-over protocols (Zigbee, Z-Wave, Matter, KNX, Nibe) or integrations absent from HA.
 * - Skips down or disabled native instances.
 * - Offers `setup_and_move` / `attach_and_move` only while unmoved HA devices of that integration remain unmatched.
 */
export function houseTakeoverOffers(input: {
  matches: readonly HouseMoveMatchItem[];
  found: readonly HouseNativeFound[];
  instances: readonly HouseNativeInstanceSummary[];
}): HouseTakeoverOffer[] {
  const { matches, found, instances } = input;
  if (matches.length === 0) return [];

  // Group unmoved HA devices belonging to shared integrations.
  const allByIntegration = new Map<HouseIntegrationId, HouseMoveMatchItem[]>();
  const matchedBySource = new Map<string, HouseMoveMatchItem[]>();
  const unmatchedByIntegration = new Map<HouseIntegrationId, HouseMoveMatchItem[]>();

  for (const item of matches) {
    if (item.activeMoveId) continue;
    const integration = mappedIntegrationOf(item);
    if (!integration || !isSharedTakeoverIntegration(integration)) continue;

    const all = allByIntegration.get(integration) ?? [];
    all.push(item);
    allByIntegration.set(integration, all);

    if (item.status === 'matched' && item.nativeSourceId) {
      const bySrc = matchedBySource.get(item.nativeSourceId) ?? [];
      bySrc.push(item);
      matchedBySource.set(item.nativeSourceId, bySrc);
    } else {
      const unm = unmatchedByIntegration.get(integration) ?? [];
      unm.push(item);
      unmatchedByIntegration.set(integration, unm);
    }
  }

  if (allByIntegration.size === 0) return [];

  const foundByKey = new Map<string, HouseNativeFound>();
  for (const f of found) foundByKey.set(`${f.integration}:${f.key}`, f);

  const offers: HouseTakeoverOffer[] = [];
  const seenFoundKeys = new Set<string>();

  // 1. Running, answering native instances already attached to House with matched HA devices.
  for (const inst of instances) {
    if (!inst.enabled || !inst.answering || !isSharedTakeoverIntegration(inst.integration)) continue;
    if (inst.sourceId) {
      const matched = matchedBySource.get(inst.sourceId) ?? [];
      if (matched.length === 0) continue;
      const first = matched[0];
      if (!first) continue;
      const matchedFound = foundByKey.get(`${inst.integration}:${inst.uniqueKey}`);
      offers.push({
        key: `source:${inst.sourceId}`,
        mode: 'move_matched',
        integration: inst.integration,
        title: inst.title || integrationName(inst.integration),
        host: matchedFound?.host ?? null,
        found: null,
        instanceId: inst.id,
        nativeSourceId: inst.sourceId,
        haSourceId: first.haSourceId,
        haDeviceCount: (allByIntegration.get(inst.integration) ?? matched).length,
        matchedDeviceCount: matched.length,
      });
    } else {
      // 2. Answering native instance not yet joined to House, while unmatched HA devices exist for its integration.
      const unmatched = unmatchedByIntegration.get(inst.integration) ?? [];
      if (unmatched.length === 0) continue;
      const first = unmatched[0];
      if (!first) continue;
      const matchedFound = foundByKey.get(`${inst.integration}:${inst.uniqueKey}`);
      offers.push({
        key: `instance:${inst.id}`,
        mode: 'attach_and_move',
        integration: inst.integration,
        title: inst.title || integrationName(inst.integration),
        host: matchedFound?.host ?? null,
        found: null,
        instanceId: inst.id,
        nativeSourceId: null,
        haSourceId: first.haSourceId,
        haDeviceCount: unmatched.length,
        matchedDeviceCount: 0,
      });
    }
  }

  // 3. Hubs found on the network that are not set up yet, for shared integrations with unmatched HA devices.
  for (const f of found) {
    if (f.alreadySetUp || !isSharedTakeoverIntegration(f.integration)) continue;
    const unmatched = unmatchedByIntegration.get(f.integration) ?? [];
    if (unmatched.length === 0) continue;
    const first = unmatched[0];
    if (!first) continue;
    const dedupeKey = `${f.integration}:${f.key}`;
    if (seenFoundKeys.has(dedupeKey)) continue;
    seenFoundKeys.add(dedupeKey);
    offers.push({
      key: `found:${dedupeKey}`,
      mode: 'setup_and_move',
      integration: f.integration,
      title: f.name || integrationName(f.integration),
      host: f.host ?? null,
      found: f,
      instanceId: null,
      nativeSourceId: null,
      haSourceId: first.haSourceId,
      haDeviceCount: unmatched.length,
      matchedDeviceCount: 0,
    });
  }

  offers.sort(
    (a, b) =>
      MODE_ORDER[a.mode] - MODE_ORDER[b.mode] ||
      integrationName(a.integration).localeCompare(integrationName(b.integration)) ||
      a.title.localeCompare(b.title),
  );
  return offers;
}
