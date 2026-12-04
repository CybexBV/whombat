/**
 * Pure projection, status resolution, summary counting, filtering, and byte-budgeted paging for the
 * Home Assistant inventory (`house.inventory.read`).
 *
 * Guarantees every paged reply stays under 48 KiB UTF-8 (well below the 64 KiB session result limit)
 * even on a 6,000-entity house with hundreds of devices in a single integration.
 */
import type {
  HouseInventoryAppleHomeBridgeView,
  HouseInventoryAutomationView,
  HouseInventoryDecision,
  HouseInventoryDecisionRecord,
  HouseInventoryDevice,
  HouseInventoryDeviceView,
  HouseInventoryHelperView,
  HouseInventoryIntegrationView,
  HouseInventoryItemKind,
  HouseInventoryNotificationView,
  HouseInventoryPage,
  HouseInventoryRelatedRef,
  HouseInventorySceneView,
  HouseInventoryScriptView,
  HouseInventorySection,
  HouseInventoryStatus,
  HouseInventoryStatusCounts,
  HouseInventoryStatusFilter,
  HouseInventoryStoredSnapshot,
  HouseInventorySummary,
  HouseInventoryTakeoverCounts,
  HouseInventoryTakeoverFilter,
} from '../domain/house-inventory.js';
import { utf8ByteLength } from '../text/utf8.js';
import { matchHomeKitFilter } from './inventory-map.js';

export const HOUSE_INVENTORY_PAGE_DEFAULT = 20;
export const HOUSE_INVENTORY_PAGE_MAX = 50;
export const HOUSE_INVENTORY_INLINE_DEVICES_MAX = 25;
/** Safe UTF-8 JSON byte budget for one `house.inventory.read` reply, well below the 64 KiB session limit. */
export const HOUSE_INVENTORY_MAX_BYTES = 48 * 1024;

export interface HouseInventoryMovedContext {
  /** Home Assistant device registry ids whose Whombat device already runs on a non-HA engine. */
  movedHaDeviceIds: ReadonlySet<string>;
  /** Home Assistant entity ids whose Whombat device already runs on a non-HA engine. */
  movedEntityIds: ReadonlySet<string>;
  /** Mapping from HA device registry id to Whombat `HouseDeviceId`. */
  whombatDeviceByHaDeviceId: ReadonlyMap<string, string>;
  /** Mapping from HA entity id to Whombat `HouseDeviceId`. */
  whombatDeviceByEntityId: ReadonlyMap<string, string>;
  /** HA automation entity ids replaced by an enabled Whombat automation with HA switched off. */
  movedAutomationEntityIds?: ReadonlySet<string>;
  /** HA script entity ids brought over as Whombat sequences. */
  movedScriptEntityIds?: ReadonlySet<string>;
  /** HA scene entity ids brought over as Whombat scenes. */
  movedSceneEntityIds?: ReadonlySet<string>;
  /** HA helper entity ids brought over as Whombat house helpers. */
  movedHelperEntityIds?: ReadonlySet<string>;
  /**
   * Inventory device keys (`dev:<id>`, `ent:<id>`) whose move left readings behind in Home Assistant: not moved yet,
   * whatever else of them moved, until the owner drops the device or its integration.
   */
  partlyMovedKeys?: ReadonlySet<string>;
}

export const EMPTY_INVENTORY_MOVED_CONTEXT: HouseInventoryMovedContext = {
  movedHaDeviceIds: new Set(),
  movedEntityIds: new Set(),
  whombatDeviceByHaDeviceId: new Map(),
  whombatDeviceByEntityId: new Map(),
};

export interface ProjectInventoryQuery {
  section?: HouseInventorySection;
  integrationKey?: string | null;
  takeover?: HouseInventoryTakeoverFilter;
  status?: HouseInventoryStatusFilter;
  q?: string | null;
  cursor?: string | null;
  limit?: number;
  /** Byte size of the surrounding response envelope (metadata + summary + sources) to budget against. */
  envelopeBytes?: number;
}

export function encodeInventoryCursor(offset: number): string {
  return String(offset);
}

export function decodeInventoryCursor(cursor: string): number | null {
  if (!/^\d+$/.test(cursor)) return null;
  const n = Number.parseInt(cursor, 10);
  if (!Number.isSafeInteger(n) || n < 0) return null;
  return n;
}

function decisionMapKey(kind: HouseInventoryItemKind, key: string): string {
  return `${kind}:${key}`;
}

function emptyStatusCounts(): HouseInventoryStatusCounts {
  return { moved: 0, decided: 0, keepInHa: 0, drop: 0, blocking: 0, total: 0 };
}

function addStatusCount(
  counts: HouseInventoryStatusCounts,
  status: HouseInventoryStatus,
  decision: HouseInventoryDecision | null,
): void {
  counts.total += 1;
  if (status === 'moved') {
    counts.moved += 1;
  } else if (status === 'decided') {
    counts.decided += 1;
    if (decision === 'drop') counts.drop += 1;
    else counts.keepInHa += 1;
  } else {
    counts.blocking += 1;
  }
}

function sumStatusCounts(list: readonly HouseInventoryStatusCounts[]): HouseInventoryStatusCounts {
  const out = emptyStatusCounts();
  for (const c of list) {
    out.moved += c.moved;
    out.decided += c.decided;
    out.keepInHa += c.keepInHa;
    out.drop += c.drop;
    out.blocking += c.blocking;
    out.total += c.total;
  }
  return out;
}

/** Returns all enabled Apple Home bridges whose filter or diagnostic list exposes any of `entityIds`. */
export function appleHomeBridgesForEntities(
  snapshot: HouseInventoryStoredSnapshot,
  entityIds: readonly string[],
): HouseInventoryRelatedRef[] {
  if (entityIds.length === 0 || snapshot.appleHomeBridges.length === 0) return [];
  const out: HouseInventoryRelatedRef[] = [];
  for (const bridge of snapshot.appleHomeBridges) {
    if (bridge.disabled) continue;
    const filter = bridge.filter;
    const exposed = filter
      ? entityIds.some((eid) => matchHomeKitFilter(eid, filter))
      : entityIds.some((eid) => bridge.sampleEntities.includes(eid));
    if (exposed) {
      out.push({ id: bridge.entryId, name: bridge.title });
    }
  }
  return out;
}

/**
 * Matches automations, scripts, and scenes stored in `snapshot` that target a device or entity
 * indirectly via its area, its entities' areas, those areas' floors, or labels on the device, its
 * entities, or its areas. Complements Home Assistant's `search/related`, which does not expand
 * area/floor/label targets when searching a device.
 */
export function findIndirectTargetsInSnapshot(
  snapshot: HouseInventoryStoredSnapshot,
  target: {
    haDeviceId?: string | null;
    entityIds: readonly string[];
    relatedAreaIds?: readonly string[];
  },
): { automations: string[]; scripts: string[]; scenes: string[] } {
  const matchedAreas = new Set<string>();
  const matchedFloors = new Set<string>();
  const matchedLabels = new Set<string>();
  const allEntityIds = new Set<string>();

  for (const eid of target.entityIds) {
    allEntityIds.add(eid);
    allEntityIds.add(eid.toLowerCase());
  }
  for (const aid of target.relatedAreaIds ?? []) {
    if (aid) matchedAreas.add(aid);
  }

  for (const integ of snapshot.integrations) {
    for (const dev of integ.devices) {
      const hitDevice =
        (target.haDeviceId && dev.haDeviceId === target.haDeviceId) ||
        (!target.haDeviceId && dev.primaryEntityId && allEntityIds.has(dev.primaryEntityId));
      if (!hitDevice) continue;
      if (dev.areaId) matchedAreas.add(dev.areaId);
      for (const lbl of dev.labels ?? []) matchedLabels.add(lbl);
      for (const eid of dev.entityIds) {
        allEntityIds.add(eid);
        allEntityIds.add(eid.toLowerCase());
      }
    }
  }

  const entityAreaIds = snapshot.entityAreaIds ?? {};
  const entityLabels = snapshot.entityLabels ?? {};
  for (const eid of allEntityIds) {
    const aid = entityAreaIds[eid];
    if (aid) matchedAreas.add(aid);
    for (const lbl of entityLabels[eid] ?? []) matchedLabels.add(lbl);
  }

  const areaFloorIds = snapshot.areaFloorIds ?? {};
  const areaLabels = snapshot.areaLabels ?? {};
  for (const aid of matchedAreas) {
    const fid = areaFloorIds[aid];
    if (fid) matchedFloors.add(fid);
    for (const lbl of areaLabels[aid] ?? []) matchedLabels.add(lbl);
  }

  if (matchedAreas.size === 0 && matchedFloors.size === 0 && matchedLabels.size === 0) {
    return { automations: [], scripts: [], scenes: [] };
  }

  const matches = (item: { areaIds?: string[]; floorIds?: string[]; labelIds?: string[] }) =>
    (item.areaIds?.some((a) => matchedAreas.has(a)) ?? false) ||
    (item.floorIds?.some((f) => matchedFloors.has(f)) ?? false) ||
    (item.labelIds?.some((l) => matchedLabels.has(l)) ?? false);

  return {
    automations: snapshot.automations.filter(matches).map((a) => a.entityId),
    scripts: snapshot.scripts.filter(matches).map((s) => s.entityId),
    scenes: snapshot.scenes.filter(matches).map((sc) => sc.entityId),
  };
}

function isDeviceMoved(
  device: HouseInventoryDevice,
  moved: HouseInventoryMovedContext,
  decision: HouseInventoryDecision | null,
): boolean {
  // Readings its move left behind keep it from counting as moved, as the switch-off list counts them, until dropped.
  if (moved.partlyMovedKeys?.has(device.key) && decision !== 'drop') return false;
  if (device.haDeviceId && moved.movedHaDeviceIds.has(device.haDeviceId)) return true;
  if (device.entityIds.length > 0 && device.entityIds.every((eid) => moved.movedEntityIds.has(eid))) {
    return true;
  }
  if (!device.haDeviceId && device.primaryEntityId && moved.movedEntityIds.has(device.primaryEntityId)) {
    return true;
  }
  return false;
}

function resolveWhombatDeviceId(
  device: HouseInventoryDevice,
  moved: HouseInventoryMovedContext,
): string | null {
  if (device.haDeviceId) {
    const byDev = moved.whombatDeviceByHaDeviceId.get(device.haDeviceId);
    if (byDev) return byDev;
  }
  for (const eid of device.entityIds) {
    const byEnt = moved.whombatDeviceByEntityId.get(eid);
    if (byEnt) return byEnt;
  }
  if (device.primaryEntityId) {
    return moved.whombatDeviceByEntityId.get(device.primaryEntityId) ?? null;
  }
  return null;
}

interface ProjectedInventory {
  integrations: { full: HouseInventoryIntegrationView; allDevices: HouseInventoryDeviceView[] }[];
  allDevices: HouseInventoryDeviceView[];
  automations: HouseInventoryAutomationView[];
  scripts: HouseInventoryScriptView[];
  scenes: HouseInventorySceneView[];
  helpers: HouseInventoryHelperView[];
  notifications: HouseInventoryNotificationView[];
  appleHomeBridges: HouseInventoryAppleHomeBridgeView[];
  summary: HouseInventorySummary;
}

function projectAll(
  snapshot: HouseInventoryStoredSnapshot,
  decisions: readonly HouseInventoryDecisionRecord[],
  moved: HouseInventoryMovedContext,
): ProjectedInventory {
  const decisionMap = new Map<string, HouseInventoryDecisionRecord>();
  for (const d of decisions) {
    decisionMap.set(decisionMapKey(d.itemKind, d.itemKey), d);
  }

  const integrationCounts = emptyStatusCounts();
  const deviceCounts = emptyStatusCounts();
  const byTakeover: HouseInventoryTakeoverCounts = { native: 0, server: 0, cloud: 0, none: 0, custom: 0 };

  const integrations: { full: HouseInventoryIntegrationView; allDevices: HouseInventoryDeviceView[] }[] = [];
  const allDevices: HouseInventoryDeviceView[] = [];

  for (const integ of snapshot.integrations) {
    if (integ.takeover === 'native') byTakeover.native += 1;
    else if (integ.takeover === 'server') byTakeover.server += 1;
    else if (integ.takeover === 'cloud') byTakeover.cloud += 1;
    else byTakeover.none += 1;
    if (integ.custom) byTakeover.custom += 1;

    const intDec = decisionMap.get(decisionMapKey('integration', integ.key)) ?? null;
    const perIntDeviceCounts = emptyStatusCounts();
    const deviceViews: HouseInventoryDeviceView[] = [];

    for (const dev of integ.devices) {
      const devDec = decisionMap.get(decisionMapKey('device', dev.key)) ?? null;
      const effectiveDec = devDec?.decision ?? intDec?.decision ?? null;
      const devMoved = isDeviceMoved(dev, moved, effectiveDec);
      const decisionInherited = devDec === null && intDec !== null;
      const devStatus: HouseInventoryStatus = devMoved
        ? 'moved'
        : effectiveDec !== null
          ? 'decided'
          : 'blocking';
      const exposedToAppleHome = appleHomeBridgesForEntities(snapshot, dev.entityIds).length > 0;

      const dv: HouseInventoryDeviceView = {
        key: dev.key,
        integrationKey: integ.key,
        haDeviceId: dev.haDeviceId,
        primaryEntityId: dev.primaryEntityId,
        name: dev.name,
        manufacturer: dev.manufacturer,
        model: dev.model,
        areaName: dev.areaName,
        entityCount: dev.entityCount,
        disabled: dev.disabled,
        whombatDeviceId: resolveWhombatDeviceId(dev, moved),
        moved: devMoved,
        exposedToAppleHome,
        status: devStatus,
        decision: effectiveDec,
        decisionInherited,
        note: devDec?.note ?? intDec?.note ?? null,
      };
      deviceViews.push(dv);
      allDevices.push(dv);
      addStatusCount(perIntDeviceCounts, devStatus, effectiveDec);
      addStatusCount(deviceCounts, devStatus, effectiveDec);
    }

    const allDevsMoved = deviceViews.length > 0 && deviceViews.every((d) => d.moved);
    const integMoved = allDevsMoved;
    const allDevsHandled =
      deviceViews.length > 0 && deviceViews.every((d) => d.status === 'moved' || d.status === 'decided');

    let integStatus: HouseInventoryStatus;
    let effectiveIntDecision: HouseInventoryDecision | null = intDec?.decision ?? null;
    if (integMoved) {
      integStatus = 'moved';
    } else if (intDec) {
      integStatus = 'decided';
    } else if (allDevsHandled) {
      integStatus = 'decided';
      const nonMoved = deviceViews.filter((d) => !d.moved);
      effectiveIntDecision =
        nonMoved.length > 0 && nonMoved.every((d) => d.decision === 'drop') ? 'drop' : 'keep_in_ha';
    } else {
      integStatus = 'blocking';
    }

    addStatusCount(integrationCounts, integStatus, effectiveIntDecision);

    const inlineDevices = deviceViews.slice(0, HOUSE_INVENTORY_INLINE_DEVICES_MAX);
    const full: HouseInventoryIntegrationView = {
      key: integ.key,
      entryId: integ.entryId,
      domain: integ.domain,
      title: integ.title,
      state: integ.state,
      source: integ.source,
      disabled: integ.disabled,
      custom: integ.custom,
      iotClass: integ.iotClass,
      takeover: integ.takeover,
      nativeIntegration: integ.nativeIntegration,
      serverKind: integ.serverKind,
      zigbee2mqtt: integ.zigbee2mqtt,
      entityCount: integ.entityCount,
      deviceCount: deviceViews.length,
      devicesCounts: perIntDeviceCounts,
      devicesTruncated: deviceViews.length > inlineDevices.length,
      devices: inlineDevices,
      moved: integMoved,
      status: integStatus,
      decision: intDec?.decision ?? null,
      note: intDec?.note ?? null,
    };
    integrations.push({ full, allDevices: deviceViews });
  }

  const projectSimple = <T extends { key: string; entityId?: string | null }>(
    items: readonly T[],
    kind: HouseInventoryItemKind,
    movedEntityIds?: ReadonlySet<string>,
  ): {
    views: (T & {
      status: HouseInventoryStatus;
      decision: HouseInventoryDecision | null;
      note: string | null;
    })[];
    counts: HouseInventoryStatusCounts;
  } => {
    const counts = emptyStatusCounts();
    const views = items.map((item) => {
      const dec = decisionMap.get(decisionMapKey(kind, item.key)) ?? null;
      const eid = typeof item.entityId === 'string' ? item.entityId.toLowerCase() : null;
      const isMoved = eid !== null && movedEntityIds?.has(eid) === true;
      const status: HouseInventoryStatus = isMoved ? 'moved' : dec ? 'decided' : 'blocking';
      addStatusCount(counts, status, isMoved ? null : (dec?.decision ?? null));
      return {
        ...item,
        status,
        decision: dec?.decision ?? null,
        note: dec?.note ?? null,
      };
    });
    return { views, counts };
  };

  const automationsRes = projectSimple(snapshot.automations, 'automation', moved.movedAutomationEntityIds);
  const scriptsRes = projectSimple(snapshot.scripts, 'script', moved.movedScriptEntityIds);
  const scenesRes = projectSimple(snapshot.scenes, 'scene', moved.movedSceneEntityIds);
  const helpersRes = projectSimple(snapshot.helpers, 'helper', moved.movedHelperEntityIds);
  const notificationsRes = projectSimple(snapshot.notifications, 'notification');
  const appleHomeRes = projectSimple(snapshot.appleHomeBridges, 'apple_home');

  const summary: HouseInventorySummary = {
    overall: sumStatusCounts([
      integrationCounts,
      automationsRes.counts,
      scriptsRes.counts,
      scenesRes.counts,
      helpersRes.counts,
      notificationsRes.counts,
      appleHomeRes.counts,
    ]),
    integrations: integrationCounts,
    devices: deviceCounts,
    byTakeover,
    automations: automationsRes.counts,
    scripts: scriptsRes.counts,
    scenes: scenesRes.counts,
    helpers: helpersRes.counts,
    notifications: notificationsRes.counts,
    appleHomeBridges: appleHomeRes.counts,
  };

  return {
    integrations,
    allDevices,
    automations: automationsRes.views,
    scripts: scriptsRes.views,
    scenes: scenesRes.views,
    helpers: helpersRes.views,
    notifications: notificationsRes.views,
    appleHomeBridges: appleHomeRes.views,
    summary,
  };
}

/** Computes only the summary counts for a stored snapshot + decisions + moved state. */
export function computeInventorySummary(
  snapshot: HouseInventoryStoredSnapshot,
  decisions: readonly HouseInventoryDecisionRecord[],
  moved: HouseInventoryMovedContext = EMPTY_INVENTORY_MOVED_CONTEXT,
): HouseInventorySummary {
  return projectAll(snapshot, decisions, moved).summary;
}

/** Resolves the current status of one specific item after a decision change. */
export function resolveInventoryItemStatus(
  snapshot: HouseInventoryStoredSnapshot | null,
  decisions: readonly HouseInventoryDecisionRecord[],
  moved: HouseInventoryMovedContext,
  itemKind: HouseInventoryItemKind,
  itemKey: string,
): HouseInventoryStatus {
  if (!snapshot) {
    const has = decisions.some((d) => d.itemKind === itemKind && d.itemKey === itemKey);
    return has ? 'decided' : 'blocking';
  }
  const proj = projectAll(snapshot, decisions, moved);
  switch (itemKind) {
    case 'integration':
      return proj.integrations.find((i) => i.full.key === itemKey)?.full.status ?? 'blocking';
    case 'device':
      return proj.allDevices.find((d) => d.key === itemKey)?.status ?? 'blocking';
    case 'automation':
      return proj.automations.find((a) => a.key === itemKey)?.status ?? 'blocking';
    case 'script':
      return proj.scripts.find((s) => s.key === itemKey)?.status ?? 'blocking';
    case 'scene':
      return proj.scenes.find((s) => s.key === itemKey)?.status ?? 'blocking';
    case 'helper':
      return proj.helpers.find((h) => h.key === itemKey)?.status ?? 'blocking';
    case 'notification':
      return proj.notifications.find((n) => n.key === itemKey)?.status ?? 'blocking';
    case 'apple_home':
      return proj.appleHomeBridges.find((b) => b.key === itemKey)?.status ?? 'blocking';
  }
}

function pageWithByteBudget<T>(
  items: readonly T[],
  offset: number,
  limit: number,
  budgetBytes: number,
  shrinkFirst?: (item: T, budget: number) => T,
): { page: T[]; nextCursor: string | null } {
  const page: T[] = [];
  let used = 2; // `[]`
  for (let i = offset; i < items.length && page.length < limit; i++) {
    let item = items[i] as T;
    let size = utf8ByteLength(JSON.stringify(item)) + (page.length > 0 ? 1 : 0);
    if (used + size > budgetBytes) {
      if (page.length === 0) {
        if (shrinkFirst) {
          item = shrinkFirst(item, budgetBytes - used);
          size = utf8ByteLength(JSON.stringify(item));
        }
        page.push(item);
        used += size;
      }
      break;
    }
    page.push(item);
    used += size;
  }
  const nextOffset = offset + page.length;
  return {
    page,
    nextCursor: nextOffset < items.length ? encodeInventoryCursor(nextOffset) : null,
  };
}

function shrinkIntegrationToFit(
  integ: HouseInventoryIntegrationView,
  budgetBytes: number,
): HouseInventoryIntegrationView {
  if (integ.devices.length === 0) return integ;
  let lo = 0;
  let hi = integ.devices.length;
  let best = { ...integ, devices: [] as HouseInventoryDeviceView[], devicesTruncated: true };
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const candidate: HouseInventoryIntegrationView = {
      ...integ,
      devices: integ.devices.slice(0, mid),
      devicesTruncated: mid < integ.deviceCount,
    };
    if (utf8ByteLength(JSON.stringify(candidate)) <= budgetBytes) {
      best = candidate;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

function emptyPageFor(section: HouseInventorySection, integrationKey: string | null): HouseInventoryPage {
  switch (section) {
    case 'integrations':
      return { section: 'integrations', integrations: [], nextCursor: null, total: 0 };
    case 'devices':
      return { section: 'devices', integrationKey, devices: [], nextCursor: null, total: 0 };
    case 'automations':
      return { section: 'automations', automations: [], nextCursor: null, total: 0 };
    case 'scripts':
      return { section: 'scripts', scripts: [], nextCursor: null, total: 0 };
    case 'scenes':
      return { section: 'scenes', scenes: [], nextCursor: null, total: 0 };
    case 'helpers':
      return { section: 'helpers', helpers: [], nextCursor: null, total: 0 };
    case 'notifications':
      return { section: 'notifications', notifications: [], nextCursor: null, total: 0 };
    case 'apple_home':
      return { section: 'apple_home', appleHomeBridges: [], nextCursor: null, total: 0 };
  }
}

/**
 * Projects a stored Home Assistant inventory snapshot with owner decisions and moved status,
 * returning summary counts and one byte-budgeted page for the requested section.
 */
export function projectHouseInventory(
  snapshot: HouseInventoryStoredSnapshot | null,
  decisions: readonly HouseInventoryDecisionRecord[],
  moved: HouseInventoryMovedContext,
  query: ProjectInventoryQuery = {},
): { summary: HouseInventorySummary | null; page: HouseInventoryPage } {
  const section: HouseInventorySection = query.section ?? 'integrations';
  const integrationKey = query.integrationKey ?? null;
  if (!snapshot) {
    return { summary: null, page: emptyPageFor(section, integrationKey) };
  }

  const proj = projectAll(snapshot, decisions, moved);
  const offset = query.cursor ? (decodeInventoryCursor(query.cursor) ?? 0) : 0;
  const limit = Math.max(1, Math.min(HOUSE_INVENTORY_PAGE_MAX, query.limit ?? HOUSE_INVENTORY_PAGE_DEFAULT));
  const statusFilter: HouseInventoryStatusFilter = query.status ?? 'all';
  const takeoverFilter: HouseInventoryTakeoverFilter = query.takeover ?? 'all';
  const q = query.q?.trim().toLowerCase() ?? '';

  const summaryBytes = utf8ByteLength(JSON.stringify(proj.summary));
  const envelopeBytes = (query.envelopeBytes ?? 2_048) + summaryBytes + 256;
  const itemBudget = Math.max(4_096, HOUSE_INVENTORY_MAX_BYTES - envelopeBytes);

  const matchesStatus = (s: HouseInventoryStatus) => statusFilter === 'all' || s === statusFilter;

  switch (section) {
    case 'integrations': {
      const filtered = proj.integrations
        .filter(({ full, allDevices }) => {
          if (!matchesStatus(full.status)) return false;
          if (takeoverFilter === 'custom') {
            if (!full.custom) return false;
          } else if (takeoverFilter !== 'all') {
            if (full.takeover !== takeoverFilter) return false;
          }
          if (q) {
            const hitSelf =
              full.title.toLowerCase().includes(q) ||
              full.domain.toLowerCase().includes(q) ||
              (full.nativeIntegration?.toLowerCase().includes(q) ?? false);
            if (hitSelf) return true;
            return allDevices.some(
              (d) =>
                d.name.toLowerCase().includes(q) ||
                (d.areaName?.toLowerCase().includes(q) ?? false) ||
                (d.manufacturer?.toLowerCase().includes(q) ?? false) ||
                (d.model?.toLowerCase().includes(q) ?? false),
            );
          }
          return true;
        })
        .map((x) => x.full);

      const { page, nextCursor } = pageWithByteBudget(
        filtered,
        offset,
        limit,
        itemBudget,
        shrinkIntegrationToFit,
      );
      return {
        summary: proj.summary,
        page: { section: 'integrations', integrations: page, nextCursor, total: filtered.length },
      };
    }

    case 'devices': {
      const base = integrationKey
        ? (proj.integrations.find((i) => i.full.key === integrationKey)?.allDevices ?? [])
        : proj.allDevices;
      const filtered = base.filter((d) => {
        if (!matchesStatus(d.status)) return false;
        if (q) {
          return (
            d.name.toLowerCase().includes(q) ||
            (d.areaName?.toLowerCase().includes(q) ?? false) ||
            (d.manufacturer?.toLowerCase().includes(q) ?? false) ||
            (d.model?.toLowerCase().includes(q) ?? false) ||
            (d.primaryEntityId?.toLowerCase().includes(q) ?? false)
          );
        }
        return true;
      });
      const { page, nextCursor } = pageWithByteBudget(filtered, offset, limit, itemBudget);
      return {
        summary: proj.summary,
        page: { section: 'devices', integrationKey, devices: page, nextCursor, total: filtered.length },
      };
    }

    case 'automations': {
      const filtered = proj.automations.filter((a) => {
        if (!matchesStatus(a.status)) return false;
        if (!q) return true;
        return (
          a.alias.toLowerCase().includes(q) ||
          a.entityId.toLowerCase().includes(q) ||
          a.deviceRefs.some((r) => r.name.toLowerCase().includes(q))
        );
      });
      const { page, nextCursor } = pageWithByteBudget(filtered, offset, limit, itemBudget);
      return {
        summary: proj.summary,
        page: { section: 'automations', automations: page, nextCursor, total: filtered.length },
      };
    }

    case 'scripts': {
      const filtered = proj.scripts.filter((s) => {
        if (!matchesStatus(s.status)) return false;
        if (!q) return true;
        return (
          s.alias.toLowerCase().includes(q) ||
          s.entityId.toLowerCase().includes(q) ||
          s.deviceRefs.some((r) => r.name.toLowerCase().includes(q))
        );
      });
      const { page, nextCursor } = pageWithByteBudget(filtered, offset, limit, itemBudget);
      return {
        summary: proj.summary,
        page: { section: 'scripts', scripts: page, nextCursor, total: filtered.length },
      };
    }

    case 'scenes': {
      const filtered = proj.scenes.filter((s) => {
        if (!matchesStatus(s.status)) return false;
        if (!q) return true;
        return (
          s.name.toLowerCase().includes(q) ||
          s.entityId.toLowerCase().includes(q) ||
          s.deviceRefs.some((r) => r.name.toLowerCase().includes(q))
        );
      });
      const { page, nextCursor } = pageWithByteBudget(filtered, offset, limit, itemBudget);
      return {
        summary: proj.summary,
        page: { section: 'scenes', scenes: page, nextCursor, total: filtered.length },
      };
    }

    case 'helpers': {
      const filtered = proj.helpers.filter((h) => {
        if (!matchesStatus(h.status)) return false;
        if (!q) return true;
        return (
          h.name.toLowerCase().includes(q) ||
          h.kind.toLowerCase().includes(q) ||
          (h.entityId?.toLowerCase().includes(q) ?? false)
        );
      });
      const { page, nextCursor } = pageWithByteBudget(filtered, offset, limit, itemBudget);
      return {
        summary: proj.summary,
        page: { section: 'helpers', helpers: page, nextCursor, total: filtered.length },
      };
    }

    case 'notifications': {
      const filtered = proj.notifications.filter((n) => {
        if (!matchesStatus(n.status)) return false;
        if (!q) return true;
        return (
          n.name.toLowerCase().includes(q) ||
          n.service.toLowerCase().includes(q) ||
          (n.description?.toLowerCase().includes(q) ?? false)
        );
      });
      const { page, nextCursor } = pageWithByteBudget(filtered, offset, limit, itemBudget);
      return {
        summary: proj.summary,
        page: { section: 'notifications', notifications: page, nextCursor, total: filtered.length },
      };
    }

    case 'apple_home': {
      const filtered = proj.appleHomeBridges.filter((b) => {
        if (!matchesStatus(b.status)) return false;
        if (!q) return true;
        return b.title.toLowerCase().includes(q) || b.sampleEntities.some((e) => e.toLowerCase().includes(q));
      });
      const { page, nextCursor } = pageWithByteBudget(filtered, offset, limit, itemBudget);
      return {
        summary: proj.summary,
        page: { section: 'apple_home', appleHomeBridges: page, nextCursor, total: filtered.length },
      };
    }
  }
}
