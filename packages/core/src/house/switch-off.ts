/**
 * What still needs Home Assistant (pure): counts every Home Assistant entity the household uses through House one by
 * one, Home Assistant's own automations, scripts, scenes, helpers and Apple Home bridges by their real state, and takes
 * the Whombat things that still use Home Assistant (found by the server) as they are. The owner's list and the removal
 * check both use it, so what the list says is what the removal refuses on.
 */
import type {
  HouseInventoryDecision,
  HouseInventoryDecisionRecord,
  HouseInventoryItemKind,
  HouseInventoryStoredSnapshot,
} from '../domain/house-inventory.js';
import {
  HOUSE_HA_BLOCKERS_NAMED,
  HOUSE_HA_NEED_ENTITY_IDS_MAX,
  HOUSE_HA_NEED_KINDS,
  HOUSE_HA_NEEDS_DEFAULT_LIMIT,
  HOUSE_HA_NEEDS_MAX_BYTES,
  HOUSE_HA_NEEDS_MAX_LIMIT,
  type HouseHaBlocker,
  type HouseHaNeedItem,
  type HouseHaNeedKind,
  type HouseHaNeedReason,
  type HouseHaNeedsTotals,
  type HouseHaNeedTally,
  type HouseHaNeedTodo,
} from '../domain/house-switch-off.js';
import { utf8ByteLength } from '../text/utf8.js';

/**
 * One Home Assistant entity the household uses through House:
 * - `on_ha`: its House capability still comes from Home Assistant;
 * - `replaced`: a House capability on another engine took it over (it keeps the entity as its origin);
 * - `dropped_in_move`: a move left it behind (the native device had nothing for it).
 */
export interface HaNeedsEntity {
  entityId: string;
  /** Its inventory key: `dev:<Home Assistant device id>`, or `ent:<entity id>` for one without a device. */
  key: string;
  /** The device's name in House (or Home Assistant's, for one a move left behind). */
  name: string;
  state: 'on_ha' | 'replaced' | 'dropped_in_move';
  deviceId: string | null;
  roomName: string | null;
}

/** A House device as the switch-off counting needs it. */
export interface HaNeedsDeviceRow {
  id: string;
  sourceId: string;
  name: string;
  roomId: string | null;
  goneAt: Date | string | null;
  deviceExternalId: string | null;
  originHaSourceId: string | null;
  originHaDeviceId: string | null;
}

/** A House capability as the switch-off counting needs it. */
export interface HaNeedsCapabilityRow {
  id: string;
  deviceId: string;
  sourceId: string;
  entityId: string | null;
  deviceExternalId: string | null;
  originHaEntityId: string | null;
}

/** A reading a move left behind in Home Assistant (the native device had no place for it). */
export interface HaNeedsLeftBehind {
  entityId: string;
  key: string;
  name: string;
  deviceId: string | null;
  roomId: string | null;
}

/** The inventory key of a Home Assistant entity: its device's, or its own when it has no device. */
const inventoryKeyOf = (haDeviceId: string | null | undefined, entityId: string): string =>
  haDeviceId ? `dev:${haDeviceId}` : `ent:${entityId}`;

/**
 * Every Home Assistant entity of this source the household uses through House: still served by Home Assistant, taken
 * over by a device on another engine (only while that device is there), or left behind by a move.
 */
export function haNeedsEntitiesOf(input: {
  sourceId: string;
  devices: readonly HaNeedsDeviceRow[];
  capabilities: readonly HaNeedsCapabilityRow[];
  roomNames: ReadonlyMap<string, string>;
  leftBehind: readonly HaNeedsLeftBehind[];
}): HaNeedsEntity[] {
  const devById = new Map(input.devices.map((d) => [d.id, d]));
  const roomOf = (roomId: string | null) => (roomId ? (input.roomNames.get(roomId) ?? null) : null);
  const out: HaNeedsEntity[] = [];
  for (const c of input.capabilities) {
    const dev = devById.get(c.deviceId);
    if (!dev) continue;
    if (c.sourceId === input.sourceId) {
      if (dev.goneAt !== null || !c.entityId) continue;
      out.push({
        entityId: c.entityId,
        // A capability that doesn't carry its Home Assistant device id has its device's.
        key: inventoryKeyOf(c.deviceExternalId ?? dev.deviceExternalId, c.entityId),
        name: dev.name,
        state: 'on_ha',
        deviceId: dev.id,
        roomName: roomOf(dev.roomId),
      });
    } else if (c.originHaEntityId && dev.originHaSourceId === input.sourceId) {
      out.push({
        entityId: c.originHaEntityId,
        key: inventoryKeyOf(dev.originHaDeviceId, c.originHaEntityId),
        name: dev.name,
        // Replaced only while the device it moved to is still there; once that is gone, nothing serves it but Home
        // Assistant, so it needs moving again or leaving behind.
        state: dev.goneAt === null ? 'replaced' : 'on_ha',
        deviceId: dev.id,
        roomName: roomOf(dev.roomId),
      });
    }
  }
  for (const e of input.leftBehind) {
    out.push({
      entityId: e.entityId,
      key: e.key,
      name: e.name,
      state: 'dropped_in_move',
      deviceId: e.deviceId,
      roomName: roomOf(e.roomId),
    });
  }
  return out;
}

/** A Home Assistant automation, script, scene or helper House brought over, as it stands in Whombat. */
export interface HaNeedsImport {
  itemKind: 'automation' | 'script' | 'scene' | 'helper';
  haEntityId: string;
  id: string;
  name: string;
  /** It became a Whombat automation, sequence, scene or helper (and wasn't deleted). */
  adopted: boolean;
  /** For an automation: turned on in Whombat. */
  on: boolean;
  /** For an automation: Home Assistant's original is off (Whombat switched it off, or it was off when last seen). */
  haOff: boolean;
}

export interface HaNeedsInput {
  /** The saved Home Assistant read; null when none was saved yet. */
  snapshot: HouseInventoryStoredSnapshot | null;
  decisions: readonly HouseInventoryDecisionRecord[];
  entities: readonly HaNeedsEntity[];
  imports: readonly HaNeedsImport[];
  /** Whombat things still using Home Assistant, moves not finished, history still copying: listed as they are. */
  others: readonly HouseHaNeedItem[];
}

export interface HaNeeds {
  totals: HouseHaNeedsTotals;
  /** Every item that still needs Home Assistant, in the list's order. */
  items: HouseHaNeedItem[];
}

const emptyTally = (): HouseHaNeedTally => ({ total: 0, moved: 0, dropped: 0, needed: 0 });

const KIND_ORDER = new Map<HouseHaNeedKind, number>(HOUSE_HA_NEED_KINDS.map((k, i) => [k, i]));

/** The owner's decision for an inventory item, or null. */
function decisionLookup(decisions: readonly HouseInventoryDecisionRecord[]) {
  const map = new Map<string, HouseInventoryDecision>();
  for (const d of decisions) map.set(`${d.itemKind}:${d.itemKey}`, d.decision);
  return (kind: HouseInventoryItemKind, key: string) => map.get(`${kind}:${key}`) ?? null;
}

/** The integration each inventory device key belongs to, from the saved read. */
function integrationOfDevice(snapshot: HouseInventoryStoredSnapshot | null): Map<string, string> {
  const out = new Map<string, string>();
  for (const integ of snapshot?.integrations ?? []) {
    for (const dev of integ.devices) if (!out.has(dev.key)) out.set(dev.key, integ.key);
  }
  return out;
}

/** The Home Assistant device or entity name the saved read has for an inventory key. */
function snapshotDeviceNames(snapshot: HouseInventoryStoredSnapshot | null): Map<string, string> {
  const out = new Map<string, string>();
  for (const integ of snapshot?.integrations ?? []) {
    for (const dev of integ.devices) if (!out.has(dev.key)) out.set(dev.key, dev.name);
  }
  return out;
}

/**
 * The inventory key of a Home Assistant automation, script, scene or helper brought over: the saved read's when it
 * still lists it, else the key the read gives one of its kind.
 */
export function haImportInventoryKey(
  snapshot: HouseInventoryStoredSnapshot | null,
  itemKind: HaNeedsImport['itemKind'],
  haEntityId: string,
): string {
  const eid = haEntityId.toLowerCase();
  const list =
    itemKind === 'automation'
      ? snapshot?.automations
      : itemKind === 'script'
        ? snapshot?.scripts
        : itemKind === 'scene'
          ? snapshot?.scenes
          : snapshot?.helpers;
  const hit = (list ?? []).find((i: { entityId: string | null }) => i.entityId?.toLowerCase() === eid);
  if (hit) return hit.key;
  return itemKind === 'helper' ? `helper:ent:${haEntityId}` : `${itemKind}:${haEntityId}`;
}

/**
 * The owner's decision for a Home Assistant device by its inventory key: its own, else its integration's (from the
 * saved read); null when neither was decided.
 */
export function haDeviceDecisionOf(
  snapshot: HouseInventoryStoredSnapshot | null,
  decisions: readonly HouseInventoryDecisionRecord[],
): (key: string) => HouseInventoryDecision | null {
  const decisionOf = decisionLookup(decisions);
  const integrationOf = integrationOfDevice(snapshot);
  return (key) =>
    decisionOf('device', key) ??
    (integrationOf.has(key) ? decisionOf('integration', integrationOf.get(key) as string) : null);
}

/** Counts and lists what still needs Home Assistant. */
export function computeHouseHaNeeds(input: HaNeedsInput): HaNeeds {
  const decisionOf = decisionLookup(input.decisions);
  const haNames = snapshotDeviceNames(input.snapshot);
  const items: HouseHaNeedItem[] = [];

  // A device's own decision wins over its integration's; the owner's drop of either lets its entities go.
  const deviceDecision = haDeviceDecisionOf(input.snapshot, input.decisions);

  // Entities, one by one; what still needs Home Assistant is listed by its device.
  const entities = emptyTally();
  const seen = new Set<string>();
  const needing = new Map<string, { entities: HaNeedsEntity[]; decision: HouseInventoryDecision | null }>();
  // An entity known twice counts once, as the most settled: taken over, else still on Home Assistant, else left behind.
  const rank = { replaced: 0, on_ha: 1, dropped_in_move: 2 } as const;
  const ordered = [...input.entities].sort((a, b) => rank[a.state] - rank[b.state]);
  for (const e of ordered) {
    const id = e.entityId.toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    entities.total += 1;
    if (e.state === 'replaced') {
      entities.moved += 1;
      continue;
    }
    const decision = deviceDecision(e.key);
    if (decision === 'drop') {
      entities.dropped += 1;
      continue;
    }
    entities.needed += 1;
    const group = needing.get(e.key) ?? { entities: [], decision };
    group.entities.push(e);
    needing.set(e.key, group);
  }
  for (const [key, group] of needing) {
    const first = group.entities[0] as HaNeedsEntity;
    const allLeftBehind = group.entities.every((e) => e.state === 'dropped_in_move');
    const reason: HouseHaNeedReason =
      group.decision === 'keep_in_ha' ? 'kept_in_ha' : allLeftBehind ? 'dropped_in_move' : 'on_ha';
    const todo: HouseHaNeedTodo =
      reason === 'kept_in_ha' ? 'decide' : reason === 'dropped_in_move' ? 'drop' : 'move';
    const ids = group.entities.map((e) => e.entityId).sort();
    items.push({
      kind: 'device',
      key,
      name: (first.name || haNames.get(key) || key).slice(0, 160),
      reason,
      todo,
      deviceId: group.entities.find((e) => e.deviceId)?.deviceId ?? null,
      roomName: group.entities.find((e) => e.roomName)?.roomName ?? null,
      entityIds: ids.slice(0, HOUSE_HA_NEED_ENTITY_IDS_MAX),
      entityCount: ids.length,
      decide: { itemKind: 'device', itemKey: key },
    });
  }

  // Home Assistant's own automations, scripts, scenes and helpers, from the saved read, by what Whombat made of them.
  const importOf = new Map<string, HaNeedsImport>();
  for (const imp of input.imports) importOf.set(`${imp.itemKind}:${imp.haEntityId.toLowerCase()}`, imp);

  const tallyHaItems = (
    kind: 'automation' | 'script' | 'scene' | 'helper',
    list: readonly { key: string; entityId: string | null; name: string; enabled?: boolean }[],
  ): HouseHaNeedTally => {
    const tally = emptyTally();
    for (const item of list) {
      tally.total += 1;
      const imp = item.entityId ? importOf.get(`${kind}:${item.entityId.toLowerCase()}`) : undefined;
      const moved = imp?.adopted === true && (kind !== 'automation' || (imp.on && imp.haOff));
      if (moved) {
        tally.moved += 1;
        continue;
      }
      const decision = decisionOf(kind, item.key);
      if (decision === 'drop') {
        tally.dropped += 1;
        continue;
      }
      tally.needed += 1;
      let reason: HouseHaNeedReason;
      let todo: HouseHaNeedTodo;
      if (decision === 'keep_in_ha') {
        reason = 'kept_in_ha';
        todo = 'decide';
      } else if (kind === 'automation' && imp?.adopted && imp.on) {
        reason = 'both_on';
        todo = 'switch_off_in_ha';
      } else if (imp) {
        reason = 'not_adopted';
        // Scenes brought over can't run in Whombat yet: the owner makes the scene in Whombat and drops this one.
        todo = kind === 'scene' ? 'drop' : 'adopt';
      } else if (item.enabled === false) {
        reason = 'off_in_ha';
        todo = 'drop';
      } else {
        reason = 'on_ha';
        todo = 'move';
      }
      items.push({
        kind,
        key: item.key,
        name: item.name.slice(0, 160),
        reason,
        todo,
        ...(imp ? { refId: imp.id } : {}),
        decide: { itemKind: kind, itemKey: item.key },
      });
    }
    return tally;
  };

  const snap = input.snapshot;
  const automations = tallyHaItems(
    'automation',
    (snap?.automations ?? []).map((a) => ({
      key: a.key,
      entityId: a.entityId,
      name: a.alias,
      enabled: a.enabled,
    })),
  );
  const scripts = tallyHaItems(
    'script',
    (snap?.scripts ?? []).map((s) => ({ key: s.key, entityId: s.entityId, name: s.alias })),
  );
  const scenes = tallyHaItems(
    'scene',
    (snap?.scenes ?? []).map((s) => ({ key: s.key, entityId: s.entityId, name: s.name })),
  );
  const helpers = tallyHaItems(
    'helper',
    (snap?.helpers ?? []).map((h) => ({ key: h.key, entityId: h.entityId, name: h.name })),
  );

  // A copy brought over of something the saved read no longer has: never turned on, it would vanish with the source.
  const listed = new Set<string>();
  for (const [kind, list] of [
    ['automation', snap?.automations ?? []],
    ['script', snap?.scripts ?? []],
    ['scene', snap?.scenes ?? []],
    ['helper', snap?.helpers ?? []],
  ] as const) {
    for (const item of list) if (item.entityId) listed.add(`${kind}:${item.entityId.toLowerCase()}`);
  }
  const tallies = { automation: automations, script: scripts, scene: scenes, helper: helpers };
  for (const imp of input.imports) {
    if (imp.adopted || listed.has(`${imp.itemKind}:${imp.haEntityId.toLowerCase()}`)) continue;
    const key = haImportInventoryKey(null, imp.itemKind, imp.haEntityId);
    const tally = tallies[imp.itemKind];
    tally.total += 1;
    if (decisionOf(imp.itemKind, key) === 'drop') {
      tally.dropped += 1;
      continue;
    }
    tally.needed += 1;
    items.push({
      kind: imp.itemKind,
      key,
      name: (imp.name || imp.haEntityId).slice(0, 160),
      reason: 'not_adopted',
      todo: imp.itemKind === 'scene' ? 'drop' : 'adopt',
      refId: imp.id,
      decide: { itemKind: imp.itemKind, itemKey: key },
    });
  }

  // Home Assistant's Apple Home bridges: what Apple Home shows through them goes with Home Assistant.
  const appleHome = emptyTally();
  for (const bridge of snap?.appleHomeBridges ?? []) {
    if (bridge.disabled) continue;
    appleHome.total += 1;
    const decision = decisionOf('apple_home', bridge.key);
    if (decision === 'drop') {
      appleHome.dropped += 1;
      continue;
    }
    appleHome.needed += 1;
    items.push({
      kind: 'apple_home',
      key: bridge.key,
      name: bridge.title.slice(0, 160),
      reason: decision === 'keep_in_ha' ? 'kept_in_ha' : 'on_ha',
      todo: decision === 'keep_in_ha' ? 'decide' : 'drop',
      decide: { itemKind: 'apple_home', itemKey: bridge.key },
    });
  }

  let references = 0;
  let moves = 0;
  let historyImports = 0;
  for (const other of input.others) {
    if (other.kind === 'reference') references += 1;
    else if (other.kind === 'move') moves += 1;
    else if (other.kind === 'history_import') historyImports += 1;
    items.push(other);
  }

  items.sort(
    (a, b) =>
      (KIND_ORDER.get(a.kind) ?? 99) - (KIND_ORDER.get(b.kind) ?? 99) ||
      a.name.localeCompare(b.name) ||
      a.key.localeCompare(b.key),
  );

  return {
    totals: {
      entities,
      devices: needing.size,
      automations,
      scripts,
      scenes,
      helpers,
      appleHome,
      references,
      moves,
      historyImports,
      needed: items.length,
    },
    items,
  };
}

/** The first few things a refused removal names. */
export function houseHaBlockers(items: readonly HouseHaNeedItem[]): HouseHaBlocker[] {
  return items.slice(0, HOUSE_HA_BLOCKERS_NAMED).map((i) => ({
    kind: i.kind,
    name: i.name,
    ...(i.refKind ? { refKind: i.refKind } : {}),
  }));
}

export interface HouseHaNeedsPage {
  items: HouseHaNeedItem[];
  nextCursor: string | null;
  total: number;
}

/** Decodes a page cursor (an offset); null when it isn't one. */
export function decodeHaNeedsCursor(cursor: string | null | undefined): number | null {
  if (cursor === null || cursor === undefined) return 0;
  if (!/^\d{1,6}$/.test(cursor)) return null;
  return Number.parseInt(cursor, 10);
}

/**
 * One page of the list, of one kind or all: at most `limit` items and never more bytes than the reply may carry beside
 * its envelope.
 */
export function pageHouseHaNeeds(
  items: readonly HouseHaNeedItem[],
  query: { kind?: HouseHaNeedKind | null; offset: number; limit?: number; envelopeBytes?: number },
): HouseHaNeedsPage {
  const filtered = query.kind ? items.filter((i) => i.kind === query.kind) : items;
  const limit = Math.min(Math.max(query.limit ?? HOUSE_HA_NEEDS_DEFAULT_LIMIT, 1), HOUSE_HA_NEEDS_MAX_LIMIT);
  const budget = HOUSE_HA_NEEDS_MAX_BYTES - (query.envelopeBytes ?? 0);
  const out: HouseHaNeedItem[] = [];
  let bytes = 2;
  let i = query.offset;
  while (i < filtered.length && out.length < limit) {
    const item = filtered[i] as HouseHaNeedItem;
    const size = utf8ByteLength(JSON.stringify(item)) + 1;
    if (out.length > 0 && bytes + size > budget) break;
    out.push(item);
    bytes += size;
    i += 1;
  }
  return { items: out, nextCursor: i < filtered.length ? String(i) : null, total: filtered.length };
}
