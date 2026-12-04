/**
 * Guided "Let Whombat take over" offers for a house that uses Home Assistant: identifies Home Assistant
 * integrations Whombat can run directly (side by side with Home Assistant) and pairs them with hubs or devices
 * found on the network or already running on Whombat, so the owner can connect and move all matched devices in one flow.
 */
import {
  extractFoundKeyTokens,
  type HouseIntegrationId,
  type HouseMoveIntegrationId,
  type HouseMoveMatchItem,
  type HouseNativeFound,
  type HouseNativeInstanceSummary,
  integrationMoveScope,
  mapHaDomainToNative,
} from '@whombat/core';
import { integrationName } from '../houseNative/index';
import { houseMoveSourceView } from './index';

export type HouseTakeoverMode = 'move_matched' | 'attach_and_move' | 'setup_and_move';

export interface HouseTakeoverOffer {
  /** Stable key for React lists and selection. */
  key: string;
  /**
   * - `move_matched`: native hub/device is already set up, answering and in House with movable matched HA devices.
   * - `attach_and_move`: native hub/device is set up and answering in the house service, needs joining to House, then move.
   * - `setup_and_move`: hub/device was found on the network, needs native setup + joining to House, then move all matched.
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
  /** Unmoved HA devices for this offer that can be considered. */
  haDeviceCount: number;
  /** Movable devices strictly matched on `nativeSourceId` (non-zero for `move_matched`). */
  matchedDeviceCount: number;
}

export interface HouseTakeoverGroup {
  integration: HouseIntegrationId;
  label: string;
  offers: HouseTakeoverOffer[];
}

/** Hub integrations whose child devices live behind one bridge (so a second hub isn't offered once one runs). */
const HUB_TAKEOVER_INTEGRATIONS: ReadonlySet<HouseIntegrationId> = new Set(['hue', 'motionblinds']);

/** True for integrations that run side by side with Home Assistant (never take-over networks like Zigbee/Z-Wave/NibeGW). */
export function isSharedTakeoverIntegration(integration: HouseIntegrationId): boolean {
  return integrationMoveScope({ integration }).sharing === 'shared';
}

/** True for hub integrations (`hue`, `motionblinds`); false for per-device integrations (`shelly`, `esphome`, etc.). */
export function isHubTakeoverIntegration(integration: HouseIntegrationId): boolean {
  return HUB_TAKEOVER_INTEGRATIONS.has(integration);
}

/**
 * The house service integration a move target stands for. UniFi Protect devices move onto the Protect connection
 * instead, which this card doesn't set up, so they stay in the moving section.
 */
function serviceIntegrationOf(integration: HouseMoveIntegrationId): HouseIntegrationId | null {
  return integration === 'unifi_protect' ? null : integration;
}

function mappedIntegrationOf(item: HouseMoveMatchItem): HouseIntegrationId | null {
  if (item.nativeIntegration) return serviceIntegrationOf(item.nativeIntegration);
  if (item.haIntegrationDomain) return mapHaDomainToNative(item.haIntegrationDomain);
  return null;
}

/**
 * True when Home Assistant holds at least one unmoved, actionable device belonging to a shared integration Whombat can
 * run itself (excluding matched devices that already need attention on their own). Used to decide whether to ask the
 * house service what hubs/devices are on the network.
 */
export function hasSharedHaDevices(matches: readonly HouseMoveMatchItem[]): boolean {
  for (const item of matches) {
    if (item.activeMoveId) continue;
    if (item.status === 'matched' && item.needsAttention) continue;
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

function matchingUnmatchedForKey(
  integration: HouseIntegrationId,
  key: string,
  unmatched: readonly HouseMoveMatchItem[],
): HouseMoveMatchItem[] {
  const keyTokens = extractFoundKeyTokens(integration, key);
  if (keyTokens.length === 0) return [];
  const tokenSet = new Set(keyTokens);
  return unmatched.filter((item) => {
    const haTokens = item.haTokens;
    if (!haTokens || haTokens.length === 0) return false;
    return haTokens.some((tok) => tokenSet.has(tok));
  });
}

/**
 * Computes calm, owner-only take-over offers from Home Assistant device matches, network discovery, and running
 * native instances:
 * - Only shared integrations that leave Home Assistant running side by side.
 * - `move_matched` counts only devices that can actually move (matching `houseMoveSourceView`, excluding `needsAttention`).
 * - Hub integrations (`hue`, `motionblinds`) never offer another hub once one of that integration already runs.
 * - Device integrations (`shelly`, `esphome`, `sonos`, `homewizard`, `doorbird`) offer a found/unattached device only
 *   when its normalized MAC/serial/key matches an unmoved Home Assistant device's identifiers or connections.
 */
export function houseTakeoverOffers(input: {
  matches: readonly HouseMoveMatchItem[];
  found: readonly HouseNativeFound[];
  instances: readonly HouseNativeInstanceSummary[];
}): HouseTakeoverOffer[] {
  const { matches, found, instances } = input;
  if (matches.length === 0) return [];

  // Movable matched groups follow `houseMoveSourceView`, further excluding per-device `needsAttention` items so the
  // card goes quiet once everything movable has moved.
  const sourceView = houseMoveSourceView(matches);
  const movableByNativeSource = new Map<string, HouseMoveMatchItem[]>();
  for (const group of sourceView.groups) {
    const integration = serviceIntegrationOf(group.integration);
    if (!integration || !isSharedTakeoverIntegration(integration)) continue;
    const movable = group.devices.filter((d) => !d.needsAttention);
    if (movable.length > 0) movableByNativeSource.set(group.nativeSourceId, movable);
  }

  // Group unmoved HA devices belonging to shared integrations. Matched devices (including `needsAttention`) are
  // never treated as unmatched, so they never trigger phantom found-hub offers.
  const allByIntegration = new Map<HouseIntegrationId, HouseMoveMatchItem[]>();
  const unmatchedByIntegration = new Map<HouseIntegrationId, HouseMoveMatchItem[]>();
  for (const item of matches) {
    if (item.activeMoveId) continue;
    const integration = mappedIntegrationOf(item);
    if (!integration || !isSharedTakeoverIntegration(integration)) continue;

    const all = allByIntegration.get(integration) ?? [];
    all.push(item);
    allByIntegration.set(integration, all);

    if (item.status !== 'matched') {
      const unm = unmatchedByIntegration.get(integration) ?? [];
      unm.push(item);
      unmatchedByIntegration.set(integration, unm);
    }
  }

  if (allByIntegration.size === 0) return [];

  const foundByKey = new Map<string, HouseNativeFound>();
  for (const f of found) foundByKey.set(`${f.integration}:${f.key}`, f);

  const runningHubIntegrations = new Set<HouseIntegrationId>();
  const attachedHubIntegrations = new Set<HouseIntegrationId>();
  for (const inst of instances) {
    if (!inst.enabled || !isHubTakeoverIntegration(inst.integration)) continue;
    runningHubIntegrations.add(inst.integration);
    if (inst.sourceId) attachedHubIntegrations.add(inst.integration);
  }

  const offers: HouseTakeoverOffer[] = [];
  const seenFoundKeys = new Set<string>();

  // 1. Running, answering native instances already attached to House with movable matched HA devices.
  for (const inst of instances) {
    if (!inst.enabled || !inst.answering || !isSharedTakeoverIntegration(inst.integration)) continue;
    if (inst.sourceId) {
      const movable = movableByNativeSource.get(inst.sourceId) ?? [];
      if (movable.length === 0) continue;
      const first = movable[0];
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
        haDeviceCount: (allByIntegration.get(inst.integration) ?? movable).length,
        matchedDeviceCount: movable.length,
      });
    } else {
      // 2. Answering native instance not yet joined to House.
      const unmatched = unmatchedByIntegration.get(inst.integration) ?? [];
      if (unmatched.length === 0) continue;
      if (isHubTakeoverIntegration(inst.integration)) {
        if (attachedHubIntegrations.has(inst.integration)) continue;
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
      } else {
        const matchedHa = matchingUnmatchedForKey(inst.integration, inst.uniqueKey, unmatched);
        const first = matchedHa[0];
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
          haDeviceCount: matchedHa.length,
          matchedDeviceCount: 0,
        });
      }
    }
  }

  // 3. Hubs or devices found on the network that are not set up yet.
  for (const f of found) {
    if (f.alreadySetUp || !isSharedTakeoverIntegration(f.integration)) continue;
    const unmatched = unmatchedByIntegration.get(f.integration) ?? [];
    if (unmatched.length === 0) continue;
    const dedupeKey = `${f.integration}:${f.key}`;
    if (seenFoundKeys.has(dedupeKey)) continue;

    if (isHubTakeoverIntegration(f.integration)) {
      // Never offer a second hub once one of that hub integration already runs.
      if (runningHubIntegrations.has(f.integration)) continue;
      const first = unmatched[0];
      if (!first) continue;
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
    } else {
      // Device integrations match strictly by normalized MAC / serial / integration key against HA's devices.
      const matchedHa = matchingUnmatchedForKey(f.integration, f.key, unmatched);
      const first = matchedHa[0];
      if (!first) continue;
      seenFoundKeys.add(dedupeKey);
      offers.push({
        key: `found:${dedupeKey}`,
        mode: 'setup_and_move',
        integration: f.integration,
        title: f.name || first.deviceName || integrationName(f.integration),
        host: f.host ?? null,
        found: f,
        instanceId: null,
        nativeSourceId: null,
        haSourceId: first.haSourceId,
        haDeviceCount: matchedHa.length,
        matchedDeviceCount: 0,
      });
    }
  }

  offers.sort(
    (a, b) =>
      MODE_ORDER[a.mode] - MODE_ORDER[b.mode] ||
      integrationName(a.integration).localeCompare(integrationName(b.integration)) ||
      a.title.localeCompare(b.title),
  );
  return offers;
}

/** Groups take-over offers by integration so multiple devices of one integration sit together under its name. */
export function groupTakeoverOffers(offers: readonly HouseTakeoverOffer[]): HouseTakeoverGroup[] {
  const byInteg = new Map<HouseIntegrationId, HouseTakeoverOffer[]>();
  for (const offer of offers) {
    const list = byInteg.get(offer.integration) ?? [];
    list.push(offer);
    byInteg.set(offer.integration, list);
  }
  return [...byInteg.entries()]
    .map(([integration, list]) => ({
      integration,
      label: integrationName(integration),
      offers: [...list].sort(
        (a, b) => MODE_ORDER[a.mode] - MODE_ORDER[b.mode] || a.title.localeCompare(b.title),
      ),
    }))
    .sort((a, b) => {
      const minA = Math.min(...a.offers.map((o) => MODE_ORDER[o.mode]));
      const minB = Math.min(...b.offers.map((o) => MODE_ORDER[o.mode]));
      return minA - minB || a.label.localeCompare(b.label);
    });
}
