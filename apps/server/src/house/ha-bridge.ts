/**
 * Home Assistant bridge engine for Whombat House, built on the shared live WebSocket pool (`ha-live.ts`).
 *
 * Keeps one shared 4 MiB live socket per Home Assistant connection alongside smart-home triggers:
 * - reads the 4 registries, `config/entity_registry/get_entries`, `get_states`, and `get_config` on a
 *   short-lived 32 MiB read socket (`withReadSocket`), never stalling triggers or marking the live socket down;
 * - follows `area_registry_updated`, `device_registry_updated` and `entity_registry_updated`, debouncing
 *   before triggering a registry re-read, and schedules a re-read after every socket reconnect;
 * - maintains separate `subscribe_entities` subscriptions for House's base set and each watched room,
 *   dropping unwatched room entries from live state when a room is no longer watched;
 * - executes commands via `call_service` through the shared typed planner (`ha-plan.ts`);
 * - fetches cached `logbook/get_events` ±5s around a light's last change for open rooms only when a
 *   `last_changed` context id exists, and never caches failed reads.
 */
import {
  convertClimateLimits,
  convertTemp,
  type HouseSummaryLine,
  type HouseTempUnit,
  parseTempUnit,
} from '@whombat/core';
import { eq } from 'drizzle-orm';
import type { CatalogConnectionRow } from '../connections/types';
import { catalogConnections } from '../db/schema/index';
import type { Services } from '../services';
import { haLivePoolFor } from '../things/kinds/ha-live';
import { assertHaWritable, planHouseHaCall } from '../things/kinds/home/ha-plan';
import type {
  EngineActionRequest,
  EngineActionResult,
  EngineDiscovery,
  EngineHealth,
  HouseEngine,
  LiveCapabilityReading,
} from './engine';
import {
  haDomainOf,
  haFullStatesToRawStates,
  haStateToCapabilityState,
  isIgnoredHaDomain,
  mapHaRegistries,
  type RawHaArea,
  type RawHaDevice,
  type RawHaEntity,
  type RawHaExtendedEntity,
  type RawHaFloor,
  type RawHaState,
} from './ha-mapper';
import { type HaLogbookEntry, LOGBOOK_PAD_MS, LogbookCauseCache, withinRecorderWindow } from './why-on';

const REGISTRY_DEBOUNCE_MS = 2_000;
const REGISTRY_CALL_TIMEOUT_MS = 20_000;
const GET_ENTRIES_BATCH_SIZE = 500;
/**
 * Maximum entities per `subscribe_entities` call on the shared 4 MiB live socket: HA sends the
 * entire first event as one message including attributes, so chunking keeps every frame well below 4 MiB
 * even when many consecutive sensors carry large hourly price-list or forecast attributes.
 */
export const HA_SUBSCRIBE_BATCH_SIZE = 50;

function chunkEntities(ids: readonly string[], size: number): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

const REGISTRY_EVENTS = [
  { key: 'house:reg:area', eventType: 'area_registry_updated' },
  { key: 'house:reg:device', eventType: 'device_registry_updated' },
  { key: 'house:reg:entity', eventType: 'entity_registry_updated' },
] as const;

interface SourceRuntime {
  sourceId: string;
  connectionId: string;
  name: string;
  states: Map<string, RawHaState>;
  temperatureUnit: HouseTempUnit;
  socketConnected: boolean;
  regSubscribed: boolean;
  baseSubKeys: string[];
  baseChunks: Map<string, string>;
  baseSubscribedKeys: Set<string>;
  baseEntities: Set<string>;
  roomSubs: Map<string, { entities: Set<string>; keys: string[] }>;
  testHealthOverride: boolean;
  answering: boolean;
  downSince: Date | null;
  syncOnNextConnect: boolean;
  weatherEntityId: string | null;
  debounceTimer: NodeJS.Timeout | null;
  unsubHealth: (() => void) | null;
}

/**
 * Applies one Home Assistant `subscribe_entities` payload (`a`, `c`, `r`) into `states`.
 * Preserves the context id of `last_changed` across attribute-only (`lu`) updates so "why it's on"
 * never attributes a light's state change to a later brightness/attribute update.
 */
export function applyHaEntityEvent(states: Map<string, RawHaState>, event: unknown): string[] {
  const e = (event ?? {}) as Record<string, unknown>;
  const changed: string[] = [];

  if (e.a && typeof e.a === 'object') {
    for (const [eid, raw] of Object.entries(e.a as Record<string, unknown>)) {
      if (!raw || typeof raw !== 'object') continue;
      const r = raw as Record<string, unknown>;
      const s = typeof r.s === 'string' ? r.s : 'unknown';
      const a = r.a && typeof r.a === 'object' ? { ...(r.a as Record<string, unknown>) } : {};
      const lc = typeof r.lc === 'number' ? r.lc : null;
      const lu = typeof r.lu === 'number' ? r.lu : null;
      // HA omits `lu` when `last_updated == last_changed`. When `lu` differs from `lc`, `c` belongs
      // to the attribute update rather than the last state change.
      const cForLastChanged = lu === null || lc === null || Math.abs(lu - lc) <= 0.001;
      const c = cForLastChanged ? ((r.c ?? null) as RawHaState['c']) : null;
      states.set(eid, { s, a, lc, lu, c });
      changed.push(eid);
    }
  }

  if (e.c && typeof e.c === 'object') {
    for (const [eid, raw] of Object.entries(e.c as Record<string, unknown>)) {
      if (!raw || typeof raw !== 'object') continue;
      const diff = raw as Record<string, unknown>;
      const prev = states.get(eid) ?? { s: 'unknown', a: {}, lc: null, lu: null, c: null };
      const next: RawHaState = {
        s: prev.s,
        a: { ...prev.a },
        lc: prev.lc ?? null,
        lu: prev.lu ?? null,
        c: prev.c ?? null,
      };
      const plus = diff['+'] as Record<string, unknown> | undefined;
      if (plus && typeof plus === 'object') {
        const stateChanged = typeof plus.s === 'string' && plus.s !== prev.s;
        const lcChanged = typeof plus.lc === 'number' && plus.lc !== prev.lc;
        if (typeof plus.s === 'string') next.s = plus.s;
        if (typeof plus.lc === 'number') next.lc = plus.lc;
        if (typeof plus.lu === 'number') next.lu = plus.lu;
        if (stateChanged || lcChanged) {
          next.c = 'c' in plus ? ((plus.c ?? null) as RawHaState['c']) : null;
        }
        if (plus.a && typeof plus.a === 'object') {
          Object.assign(next.a, plus.a as Record<string, unknown>);
        }
      }
      const minus = diff['-'] as Record<string, unknown> | undefined;
      if (minus && typeof minus === 'object' && Array.isArray(minus.a)) {
        for (const attr of minus.a) {
          if (typeof attr === 'string') delete next.a[attr];
        }
      }
      states.set(eid, next);
      changed.push(eid);
    }
  }

  if (Array.isArray(e.r)) {
    for (const eid of e.r) {
      if (typeof eid === 'string' && states.delete(eid)) {
        changed.push(eid);
      }
    }
  }

  return changed;
}

export interface HaBridgeCallbacks {
  onStateChanged?: (sourceId: string, entityIds: string[]) => void;
  onRegistryChanged?: (sourceId: string) => void;
  onHealthChanged?: (sourceId: string, health: EngineHealth) => void;
  debounceMs?: number;
}

export class HomeAssistantBridgeEngine implements HouseEngine {
  readonly kind = 'homeassistant' as const;
  readonly readOnly = false;

  readonly #sources = new Map<string, SourceRuntime>();
  readonly #logbookCache = new LogbookCauseCache();
  readonly #debounceMs: number;

  constructor(
    private readonly services: Services,
    private readonly callbacks: HaBridgeCallbacks = {},
  ) {
    this.#debounceMs = callbacks.debounceMs ?? REGISTRY_DEBOUNCE_MS;
  }

  async #loadConnection(connectionId: string): Promise<CatalogConnectionRow | null> {
    const [row] = await this.services.db
      .select()
      .from(catalogConnections)
      .where(eq(catalogConnections.id, connectionId));
    return row ?? null;
  }

  #ensureRuntime(sourceId: string, connectionId: string, name: string): SourceRuntime {
    let rt = this.#sources.get(sourceId);
    if (!rt) {
      rt = {
        sourceId,
        connectionId,
        name,
        states: new Map(),
        temperatureUnit: 'C',
        socketConnected: false,
        regSubscribed: false,
        baseSubKeys: [],
        baseChunks: new Map(),
        baseSubscribedKeys: new Set(),
        baseEntities: new Set(),
        roomSubs: new Map(),
        testHealthOverride: false,
        answering: false,
        downSince: this.services.clock(),
        syncOnNextConnect: false,
        weatherEntityId: null,
        debounceTimer: null,
        unsubHealth: null,
      };
      this.#sources.set(sourceId, rt);
    } else {
      rt.connectionId = connectionId;
      rt.name = name;
    }
    return rt;
  }

  #recomputeAnswering(rt: SourceRuntime, downSinceHint?: Date | null): void {
    if (rt.testHealthOverride) return;
    const needsBase = rt.baseSubKeys.length > 0;
    const allBaseSubscribed = needsBase && rt.baseSubKeys.every((k) => rt.baseSubscribedKeys.has(k));
    const subscribed = needsBase ? allBaseSubscribed : rt.regSubscribed;
    const nextAnswering = rt.socketConnected && subscribed;
    const nextDownSince = nextAnswering ? null : (rt.downSince ?? downSinceHint ?? this.services.clock());
    const changed = rt.answering !== nextAnswering || rt.downSince?.getTime() !== nextDownSince?.getTime();
    rt.answering = nextAnswering;
    rt.downSince = nextDownSince;
    if (changed) {
      this.callbacks.onHealthChanged?.(rt.sourceId, this.#healthOf(rt));
    }
  }

  #isEntitySubscribed(rt: SourceRuntime, entityId: string): boolean {
    if (rt.baseEntities.has(entityId)) return true;
    for (const entry of rt.roomSubs.values()) {
      if (entry.entities.has(entityId)) return true;
    }
    return false;
  }

  #pruneUnsubscribedStates(rt: SourceRuntime, candidates: Iterable<string>): void {
    for (const eid of candidates) {
      if (!this.#isEntitySubscribed(rt, eid)) {
        rt.states.delete(eid);
      }
    }
  }

  /** Starts holding a shared socket lease + registry update subscriptions for one HA house source. */
  attachSource(
    sourceId: string,
    row: CatalogConnectionRow,
    name: string,
    opts?: { weatherEntityId?: string | null; temperatureUnit?: HouseTempUnit },
  ): void {
    const existing = this.#sources.get(sourceId);
    const sameConn = existing?.connectionId === row.id;
    const rt = this.#ensureRuntime(sourceId, row.id, name);
    rt.testHealthOverride = false;
    if (opts?.weatherEntityId !== undefined) rt.weatherEntityId = opts.weatherEntityId;
    if (opts?.temperatureUnit !== undefined) rt.temperatureUnit = opts.temperatureUnit;

    const pool = haLivePoolFor(this.services);
    pool.acquire(row, `house:${sourceId}`);

    if (!sameConn) {
      const h = pool.health(row.id);
      rt.socketConnected = Boolean(h?.connected);
      rt.regSubscribed = false;
      rt.baseSubscribedKeys.clear();
      this.#recomputeAnswering(rt, h?.downSince ?? null);
    }

    rt.unsubHealth?.();
    rt.unsubHealth = pool.onHealth(row.id, (h) => {
      if (h.connected) {
        rt.socketConnected = true;
        if (rt.syncOnNextConnect) {
          rt.syncOnNextConnect = false;
          this.#scheduleRegistrySync(rt);
        }
        this.#recomputeAnswering(rt);
      } else {
        rt.socketConnected = false;
        rt.regSubscribed = false;
        rt.baseSubscribedKeys.clear();
        rt.syncOnNextConnect = true;
        this.#recomputeAnswering(rt, h.downSince);
      }
    });

    for (const reg of REGISTRY_EVENTS) {
      pool.setSubscription(row, reg.key, {
        type: 'subscribe_events',
        data: { event_type: reg.eventType },
        onEvent: () => this.#scheduleRegistrySync(rt),
        onDisconnected: (downSince) => {
          rt.socketConnected = false;
          rt.regSubscribed = false;
          rt.baseSubscribedKeys.clear();
          rt.syncOnNextConnect = true;
          this.#recomputeAnswering(rt, downSince);
        },
        onSubscribed: () => {
          rt.socketConnected = true;
          rt.regSubscribed = true;
          if (rt.syncOnNextConnect) {
            rt.syncOnNextConnect = false;
            this.#scheduleRegistrySync(rt);
          }
          this.#recomputeAnswering(rt);
        },
      });
    }
  }

  /**
   * Marks a source disconnected and not answering (for example when its connection was removed or
   * switched off), releasing its live socket subscriptions while keeping last-heard base states dimmed.
   */
  markDisconnected(sourceId: string, name?: string, connectionId?: string | null): void {
    const rt = this.#sources.get(sourceId);
    if (!rt) {
      if (!name) return;
      const created = this.#ensureRuntime(sourceId, connectionId ?? '', name);
      created.socketConnected = false;
      created.regSubscribed = false;
      created.baseSubscribedKeys.clear();
      created.answering = false;
      created.downSince = this.services.clock();
      this.callbacks.onHealthChanged?.(sourceId, this.#healthOf(created));
      return;
    }
    if (rt.debounceTimer) {
      clearTimeout(rt.debounceTimer);
      rt.debounceTimer = null;
    }
    rt.unsubHealth?.();
    rt.unsubHealth = null;
    if (rt.connectionId) {
      const pool = haLivePoolFor(this.services);
      for (const reg of REGISTRY_EVENTS) pool.removeSubscription(rt.connectionId, reg.key);
      for (const key of rt.baseSubKeys) pool.removeSubscription(rt.connectionId, key);
      for (const entry of rt.roomSubs.values()) {
        for (const key of entry.keys) pool.removeSubscription(rt.connectionId, key);
      }
      pool.release(rt.connectionId, `house:${sourceId}`);
    }
    const droppedRoomEntities = new Set<string>();
    for (const entry of rt.roomSubs.values()) {
      for (const eid of entry.entities) droppedRoomEntities.add(eid);
    }
    rt.roomSubs.clear();
    rt.baseSubKeys = [];
    rt.baseChunks.clear();
    rt.baseSubscribedKeys.clear();
    this.#pruneUnsubscribedStates(rt, droppedRoomEntities);
    if (name) rt.name = name;
    rt.socketConnected = false;
    rt.regSubscribed = false;
    rt.testHealthOverride = false;
    rt.syncOnNextConnect = true;
    const wasAnswering = rt.answering;
    rt.answering = false;
    rt.downSince ??= this.services.clock();
    if (wasAnswering) {
      this.callbacks.onHealthChanged?.(sourceId, this.#healthOf(rt));
    }
  }

  /** Returns all tracked source ids associated with a Home Assistant connection id. */
  sourcesByConnectionId(connectionId: string): string[] {
    const out: string[] = [];
    for (const rt of this.#sources.values()) {
      if (rt.connectionId === connectionId) out.push(rt.sourceId);
    }
    return out;
  }

  /** Stops all House subscriptions and leases for `sourceId` without affecting smart-home triggers. */
  detachSource(sourceId: string): void {
    const rt = this.#sources.get(sourceId);
    if (!rt) return;
    if (rt.debounceTimer) clearTimeout(rt.debounceTimer);
    rt.unsubHealth?.();
    if (rt.connectionId) {
      const pool = haLivePoolFor(this.services);
      for (const reg of REGISTRY_EVENTS) pool.removeSubscription(rt.connectionId, reg.key);
      for (const key of rt.baseSubKeys) pool.removeSubscription(rt.connectionId, key);
      for (const entry of rt.roomSubs.values()) {
        for (const key of entry.keys) pool.removeSubscription(rt.connectionId, key);
      }
      pool.release(rt.connectionId, `house:${sourceId}`);
    }
    this.#sources.delete(sourceId);
  }

  /**
   * Updates House's base subscription (lights, room temps, doors, Technical, For you, weather),
   * split into bounded `subscribe_entities` batches so no first event approaches the 4 MiB limit.
   */
  setBaseEntities(sourceId: string, row: CatalogConnectionRow, entityIds: readonly string[]): void {
    const rt = this.#ensureRuntime(sourceId, row.id, row.label);
    const pool = haLivePoolFor(this.services);
    const unique = [...new Set(entityIds.filter((e) => e.includes('.')))].sort();
    const nextSet = new Set(unique);
    const prevSet = rt.baseEntities;
    const prevKeys = rt.baseSubKeys;
    const sameSet = prevSet.size === nextSet.size && unique.every((id) => prevSet.has(id));
    rt.baseEntities = nextSet;
    if (!sameSet) {
      this.#pruneUnsubscribedStates(rt, prevSet);
    }

    const chunks = chunkEntities(unique, HA_SUBSCRIBE_BATCH_SIZE);
    const nextKeys = chunks.map((_, idx) => `house:base:${idx}`);
    const nextKeySet = new Set(nextKeys);
    for (const oldKey of prevKeys) {
      if (!nextKeySet.has(oldKey)) {
        pool.removeSubscription(row.id, oldKey);
        rt.baseChunks.delete(oldKey);
        rt.baseSubscribedKeys.delete(oldKey);
      }
    }
    rt.baseSubKeys = nextKeys;

    if (chunks.length === 0) {
      rt.baseChunks.clear();
      rt.baseSubscribedKeys.clear();
      this.#recomputeAnswering(rt);
      return;
    }

    for (let idx = 0; idx < chunks.length; idx += 1) {
      const chunk = chunks[idx] as string[];
      const key = nextKeys[idx] as string;
      const sig = chunk.join('\0');
      if (rt.baseChunks.get(key) !== sig) {
        rt.baseSubscribedKeys.delete(key);
        rt.baseChunks.set(key, sig);
      }
      pool.setSubscription(row, key, {
        type: 'subscribe_entities',
        data: { entity_ids: chunk },
        onSubscribed: () => {
          rt.socketConnected = true;
          rt.baseSubscribedKeys.add(key);
          this.#recomputeAnswering(rt);
        },
        onDisconnected: (downSince) => {
          rt.socketConnected = false;
          rt.baseSubscribedKeys.clear();
          rt.syncOnNextConnect = true;
          this.#recomputeAnswering(rt, downSince);
        },
        onEvent: (ev) => {
          rt.socketConnected = true;
          rt.baseSubscribedKeys.add(key);
          this.#recomputeAnswering(rt);
          const changed = applyHaEntityEvent(rt.states, ev);
          if (changed.length > 0) this.callbacks.onStateChanged?.(sourceId, changed);
        },
      });
    }
    this.#recomputeAnswering(rt);
  }

  /** Adds or updates an independent watched-room subscription (chunked to stay below 4 MiB) on the shared socket. */
  watchRoom(sourceId: string, row: CatalogConnectionRow, roomId: string, entityIds: readonly string[]): void {
    const rt = this.#ensureRuntime(sourceId, row.id, row.label);
    const pool = haLivePoolFor(this.services);
    const unique = [...new Set(entityIds.filter((e) => e.includes('.')))].sort();
    if (unique.length === 0) {
      this.unwatchRoom(sourceId, roomId);
      return;
    }
    const prev = rt.roomSubs.get(roomId);
    const chunks = chunkEntities(unique, HA_SUBSCRIBE_BATCH_SIZE);
    const nextKeys = chunks.map((_, idx) => `house:room:${roomId}:${idx}`);
    const nextKeySet = new Set(nextKeys);
    if (prev) {
      for (const oldKey of prev.keys) {
        if (!nextKeySet.has(oldKey)) pool.removeSubscription(row.id, oldKey);
      }
    }
    rt.roomSubs.set(roomId, { entities: new Set(unique), keys: nextKeys });
    if (prev) this.#pruneUnsubscribedStates(rt, prev.entities);

    for (let idx = 0; idx < chunks.length; idx += 1) {
      const chunk = chunks[idx] as string[];
      const key = nextKeys[idx] as string;
      pool.setSubscription(row, key, {
        type: 'subscribe_entities',
        data: { entity_ids: chunk },
        onEvent: (ev) => {
          const changed = applyHaEntityEvent(rt.states, ev);
          if (changed.length > 0) this.callbacks.onStateChanged?.(sourceId, changed);
        },
      });
    }
  }

  /** Removes a watched-room subscription and drops its non-base live entries so old values never read current. */
  unwatchRoom(sourceId: string, roomId: string): void {
    const rt = this.#sources.get(sourceId);
    if (!rt) return;
    const prev = rt.roomSubs.get(roomId);
    if (!prev) return;
    rt.roomSubs.delete(roomId);
    const pool = haLivePoolFor(this.services);
    for (const key of prev.keys) pool.removeSubscription(rt.connectionId, key);
    this.#pruneUnsubscribedStates(rt, prev.entities);
  }

  /**
   * Reads the 4 HA registries, `config/entity_registry/get_entries`, `get_states`, and `get_config`
   * on a short-lived 32 MiB read socket of its own.
   *
   * Never creates a live runtime for an unattached source and never marks an answering source down on
   * failure/timeout: a failed read simply returns `{ complete: false }` for retry.
   */
  async discover(sourceId: string, connectionId: string | null): Promise<EngineDiscovery> {
    const existingRt = this.#sources.get(sourceId);
    const incomplete = (): EngineDiscovery => ({
      complete: false,
      groups: [],
      rooms: [],
      devices: [],
      people: [],
      temperatureUnit: existingRt?.temperatureUnit ?? 'C',
      weatherEntityId: existingRt?.weatherEntityId ?? null,
    });
    if (!connectionId) return incomplete();
    const row = await this.#loadConnection(connectionId);
    if (row?.catalogId !== 'homeassistant' || row.status !== 'active') return incomplete();

    const pool = haLivePoolFor(this.services);
    try {
      return await pool.withReadSocket(row, REGISTRY_CALL_TIMEOUT_MS, async (ha) => {
        // Home Assistant opens its websocket before integrations finish loading: wait until `RUNNING`.
        const configRes = await ha.call('get_config', {}, REGISTRY_CALL_TIMEOUT_MS);
        if (!configRes.success) return incomplete();
        const haState = (configRes.result as { state?: unknown } | null)?.state;
        if (haState !== 'RUNNING') return incomplete();

        const [areasRes, floorsRes, devicesRes, entitiesRes, statesRes] = await Promise.all([
          ha.call('config/area_registry/list', {}, REGISTRY_CALL_TIMEOUT_MS),
          ha.call('config/floor_registry/list', {}, REGISTRY_CALL_TIMEOUT_MS),
          ha.call('config/device_registry/list', {}, REGISTRY_CALL_TIMEOUT_MS),
          ha.call('config/entity_registry/list', {}, REGISTRY_CALL_TIMEOUT_MS),
          ha.call('get_states', {}, REGISTRY_CALL_TIMEOUT_MS),
        ]);

        if (!areasRes.success || !devicesRes.success || !entitiesRes.success || !statesRes.success) {
          return incomplete();
        }
        if (!floorsRes.success && floorsRes.code !== 'unknown_command') {
          return incomplete();
        }

        const areas = Array.isArray(areasRes.result) ? (areasRes.result as RawHaArea[]) : [];
        const floors =
          floorsRes.success && Array.isArray(floorsRes.result) ? (floorsRes.result as RawHaFloor[]) : [];
        const devices = Array.isArray(devicesRes.result) ? (devicesRes.result as RawHaDevice[]) : [];
        const entities = Array.isArray(entitiesRes.result) ? (entitiesRes.result as RawHaEntity[]) : [];

        // Fetch extended registry entries (device_class, original_device_class, capabilities) in batches.
        const entryIds: string[] = [];
        for (const ent of entities) {
          const eid = typeof ent.entity_id === 'string' ? ent.entity_id : null;
          if (!eid || (ent.disabled_by !== null && ent.disabled_by !== undefined)) continue;
          if (isIgnoredHaDomain(haDomainOf(eid))) continue;
          entryIds.push(eid);
        }

        const extendedEntities: Record<string, RawHaExtendedEntity | null> = {};
        for (let i = 0; i < entryIds.length; i += GET_ENTRIES_BATCH_SIZE) {
          const chunk = entryIds.slice(i, i + GET_ENTRIES_BATCH_SIZE);
          const extRes = await ha.call(
            'config/entity_registry/get_entries',
            { entity_ids: chunk },
            REGISTRY_CALL_TIMEOUT_MS,
          );
          if (!extRes.success) return incomplete();
          if (extRes.result && typeof extRes.result === 'object') {
            Object.assign(extendedEntities, extRes.result as Record<string, RawHaExtendedEntity | null>);
          }
        }

        const rawStates = haFullStatesToRawStates(statesRes.result);
        const unitRaw =
          (configRes.result as { unit_system?: { temperature?: unknown } } | null)?.unit_system
            ?.temperature ?? null;
        const tempUnit = parseTempUnit(typeof unitRaw === 'string' ? unitRaw : null) ?? 'C';

        const discovery = mapHaRegistries({
          floors,
          areas,
          devices,
          entities,
          extendedEntities,
          states: rawStates,
          temperatureUnit: tempUnit,
        });

        // Update metadata on already-attached runtimes without creating new ones for tentative setups.
        if (existingRt) {
          existingRt.temperatureUnit = discovery.temperatureUnit;
          existingRt.weatherEntityId = discovery.weatherEntityId ?? null;
        }
        return discovery;
      });
    } catch {
      return incomplete();
    }
  }

  health(sourceId: string): EngineHealth | null {
    const rt = this.#sources.get(sourceId);
    return rt ? this.#healthOf(rt) : null;
  }

  #healthOf(rt: SourceRuntime): EngineHealth {
    return {
      sourceId: rt.sourceId,
      engine: 'homeassistant',
      connectionId: rt.connectionId || null,
      name: rt.name,
      answering: rt.answering,
      downSince: rt.downSince,
    };
  }

  /** Returns the raw live HA state snapshot for one entity (used by action planning & continuation). */
  rawStateOf(sourceId: string, entityId: string | null): RawHaState | null {
    if (!entityId) return null;
    return this.#sources.get(sourceId)?.states.get(entityId) ?? null;
  }

  stateOf(
    sourceId: string,
    lookup: {
      externalId: string;
      entityId: string | null;
      kind: Parameters<HouseEngine['stateOf']>[1]['kind'];
      meta: Parameters<HouseEngine['stateOf']>[1]['meta'];
    },
  ): LiveCapabilityReading | null {
    const rt = this.#sources.get(sourceId);
    if (!rt) return null;
    const raw = lookup.entityId ? (rt.states.get(lookup.entityId) ?? null) : null;
    const stale = !rt.answering;
    return haStateToCapabilityState(lookup.kind, lookup.meta, raw, stale);
  }

  /** Exposes the primary `weather.*` entity id so House's base subscription includes it when needed. */
  weatherEntityIdOf(sourceId: string): string | null {
    return this.#sources.get(sourceId)?.weatherEntityId ?? null;
  }

  weather(sourceId: string): HouseSummaryLine['outsideWeather'] {
    const rt = this.#sources.get(sourceId);
    if (!rt?.weatherEntityId) return null;
    const raw = rt.states.get(rt.weatherEntityId);
    if (!raw || raw.s === 'unavailable' || raw.s === 'unknown') return null;
    const temp =
      typeof raw.a.temperature === 'number' && Number.isFinite(raw.a.temperature) ? raw.a.temperature : null;
    if (temp === null) return null;
    const unitRaw = typeof raw.a.temperature_unit === 'string' ? raw.a.temperature_unit : rt.temperatureUnit;
    const unit = parseTempUnit(unitRaw) ?? rt.temperatureUnit;
    return {
      temp: Math.round(temp * 10) / 10,
      unit,
      condition: raw.s.trim().slice(0, 80),
      source: 'homeassistant',
    };
  }

  /**
   * Fetches cached `logbook/get_events` entries ±5s around `lastChanged` (within recorder window only).
   * Requires a non-null `contextId` and never caches failed reads.
   */
  async fetchLogbook(
    sourceId: string,
    connectionId: string,
    entityId: string,
    lastChanged: string,
    contextId: string | null,
  ): Promise<HaLogbookEntry[]> {
    if (!contextId) return [];
    const now = this.services.clock();
    if (!withinRecorderWindow(lastChanged, now)) return [];
    const rt = this.#sources.get(sourceId);
    if (rt && !rt.answering) return [];

    const cacheKey = `${sourceId}:${entityId}:${lastChanged}:${contextId}`;
    const cached = this.#logbookCache.get(cacheKey, now.getTime());
    if (cached) return cached;

    const row = await this.#loadConnection(connectionId);
    if (row?.status !== 'active') return [];

    const centerMs = Date.parse(lastChanged);
    if (!Number.isFinite(centerMs)) return [];
    const startTime = new Date(centerMs - LOGBOOK_PAD_MS).toISOString();
    const endTime = new Date(centerMs + LOGBOOK_PAD_MS).toISOString();

    const res = await haLivePoolFor(this.services).call(
      row,
      'logbook/get_events',
      {
        start_time: startTime,
        end_time: endTime,
        entity_ids: [entityId],
        context_id: contextId,
      },
      5_000,
    );
    if (!res.success || !Array.isArray(res.result)) {
      return [];
    }
    const entries = res.result as HaLogbookEntry[];
    this.#logbookCache.set(cacheKey, entries, now.getTime());
    return entries;
  }

  /** Executes a control command via `call_service` on the shared socket, catching all errors. */
  async act(req: EngineActionRequest): Promise<EngineActionResult> {
    try {
      if (!req.connectionId || !req.entityId) {
        return { outcome: 'failed', haContextId: null, error: 'Device has no Home Assistant entity.' };
      }
      const rt = this.#sources.get(req.sourceId);
      if (rt && !rt.answering) {
        return { outcome: 'failed', haContextId: null, error: 'Home Assistant is not answering.' };
      }

      const row = await this.#loadConnection(req.connectionId);
      const writable = assertHaWritable(row, req.expectedCallTarget ?? undefined);

      const rawState = rt?.states.get(req.entityId) ?? null;
      const sourceUnit: HouseTempUnit = req.sourceTempUnit ?? rt?.temperatureUnit ?? 'C';
      const houseUnit: HouseTempUnit = req.houseTempUnit ?? sourceUnit;
      let action = req.action;
      let climateLimits = req.climateLimits;
      if (action.kind === 'set_temperature' && houseUnit !== sourceUnit) {
        action = {
          ...action,
          temperature: convertTemp(action.temperature, houseUnit, sourceUnit),
        };
        climateLimits = convertClimateLimits(climateLimits, houseUnit, sourceUnit);
      }

      const planned = planHouseHaCall({
        entityId: req.entityId,
        capabilityKind: req.capabilityKind,
        doorKind: req.doorKind,
        name: req.name,
        state: rawState ? { s: rawState.s, a: rawState.a } : null,
        action,
        climateLimits,
        temperatureUnit: sourceUnit,
      });

      const res = await haLivePoolFor(this.services).callService(
        writable,
        planned.domain,
        planned.service,
        planned.data,
      );
      if (res.ok) {
        return { outcome: 'done', haContextId: res.contextId, error: null };
      }
      if (res.code === 'not_sent' || res.code === 'unreachable') {
        return {
          outcome: 'failed',
          haContextId: null,
          error: 'Home Assistant could not be reached.',
        };
      }
      if (res.code === 'timeout' || res.code === 'closed') {
        return {
          outcome: 'not_confirmed',
          haContextId: null,
          error: 'Home Assistant did not confirm this action.',
        };
      }
      return {
        outcome: 'failed',
        haContextId: null,
        error: res.message ?? 'Home Assistant refused this action.',
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Action failed.';
      return { outcome: 'failed', haContextId: null, error: msg.slice(0, 300) };
    }
  }

  /** Tests helper: inject live states directly without opening a socket. */
  setTestState(
    sourceId: string,
    connectionId: string,
    name: string,
    entityId: string,
    state: RawHaState,
  ): void {
    const rt = this.#ensureRuntime(sourceId, connectionId, name);
    rt.states.set(entityId, state);
  }

  /** Tests helper: mark a source down or answering. */
  setTestHealth(
    sourceId: string,
    connectionId: string,
    name: string,
    answering: boolean,
    downSince: Date | null,
  ): void {
    const rt = this.#ensureRuntime(sourceId, connectionId, name);
    rt.testHealthOverride = true;
    rt.answering = answering;
    rt.downSince = answering ? null : (downSince ?? this.services.clock());
  }

  #scheduleRegistrySync(rt: SourceRuntime): void {
    if (rt.debounceTimer) clearTimeout(rt.debounceTimer);
    rt.debounceTimer = setTimeout(() => {
      rt.debounceTimer = null;
      this.callbacks.onRegistryChanged?.(rt.sourceId);
    }, this.#debounceMs);
    rt.debounceTimer.unref?.();
  }

  close(): void {
    for (const sourceId of [...this.#sources.keys()]) this.detachSource(sourceId);
    this.#logbookCache.clear();
  }
}
