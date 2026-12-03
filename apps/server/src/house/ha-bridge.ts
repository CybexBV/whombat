/**
 * Home Assistant bridge engine for Whombat House, built on the shared live WebSocket pool (`ha-live.ts`).
 *
 * Keeps one shared socket per Home Assistant connection alongside smart-home triggers:
 * - reads the area, floor, device and entity registries (up to 32 MiB, non-admin allowed);
 * - follows `area_registry_updated`, `device_registry_updated` and `entity_registry_updated`, debouncing
 *   before triggering a registry re-read;
 * - maintains separate `subscribe_entities` subscriptions for House's base set and each watched room;
 * - executes commands via `call_service` through the shared typed planner (`ha-plan.ts`);
 * - fetches cached `logbook/get_events` ±5s around a light's last change for open rooms only.
 */
import type { HouseSummaryLine } from '@whombat/core';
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
  haStateToCapabilityState,
  mapHaRegistries,
  type RawHaArea,
  type RawHaDevice,
  type RawHaEntity,
  type RawHaFloor,
  type RawHaState,
} from './ha-mapper';
import { type HaLogbookEntry, LOGBOOK_PAD_MS, LogbookCauseCache, withinRecorderWindow } from './why-on';

const REGISTRY_DEBOUNCE_MS = 2_000;
const REGISTRY_CALL_TIMEOUT_MS = 20_000;
const WEATHER_DOMAINS_LIMIT = 5;
const PERSON_DOMAINS_LIMIT = 50;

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
  temperatureUnit: 'C' | 'F';
  answering: boolean;
  downSince: Date | null;
  weatherEntityId: string | null;
  debounceTimer: NodeJS.Timeout | null;
  roomSubs: Set<string>;
  unsubHealth: (() => void) | null;
}

/** Applies one Home Assistant `subscribe_entities` payload (`a`, `c`, `r`) into `states`. Returns changed entity ids. */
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
      const c = (r.c ?? null) as RawHaState['c'];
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
        if (typeof plus.s === 'string') next.s = plus.s;
        if (typeof plus.lc === 'number') next.lc = plus.lc;
        if (typeof plus.lu === 'number') next.lu = plus.lu;
        if ('c' in plus) next.c = (plus.c ?? null) as RawHaState['c'];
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
        answering: true,
        downSince: null,
        weatherEntityId: null,
        debounceTimer: null,
        roomSubs: new Set(),
        unsubHealth: null,
      };
      this.#sources.set(sourceId, rt);
    } else {
      rt.connectionId = connectionId;
      rt.name = name;
    }
    return rt;
  }

  /** Starts holding a shared socket lease + registry update subscriptions for one HA house source. */
  attachSource(sourceId: string, row: CatalogConnectionRow, name: string): void {
    const rt = this.#ensureRuntime(sourceId, row.id, name);
    const pool = haLivePoolFor(this.services);
    pool.acquire(row, `house:${sourceId}`);

    rt.unsubHealth?.();
    rt.unsubHealth = pool.onHealth(row.id, (h) => {
      const answering = h.connected || h.downSince === null;
      const changed = rt.answering !== answering || rt.downSince?.getTime() !== h.downSince?.getTime();
      rt.answering = answering;
      rt.downSince = answering ? null : (h.downSince ?? this.services.clock());
      if (changed) {
        this.callbacks.onHealthChanged?.(sourceId, this.#healthOf(rt));
      }
    });

    for (const reg of REGISTRY_EVENTS) {
      pool.setSubscription(row, reg.key, {
        type: 'subscribe_events',
        data: { event_type: reg.eventType },
        onEvent: () => this.#scheduleRegistrySync(rt),
        onDisconnected: (downSince) => {
          rt.answering = false;
          rt.downSince ??= downSince;
          this.callbacks.onHealthChanged?.(sourceId, this.#healthOf(rt));
        },
        onSubscribed: () => {
          const wasDown = !rt.answering;
          rt.answering = true;
          rt.downSince = null;
          if (wasDown) this.callbacks.onHealthChanged?.(sourceId, this.#healthOf(rt));
        },
      });
    }
  }

  /** Stops all House subscriptions and leases for `sourceId` without affecting smart-home triggers. */
  detachSource(sourceId: string): void {
    const rt = this.#sources.get(sourceId);
    if (!rt) return;
    if (rt.debounceTimer) clearTimeout(rt.debounceTimer);
    rt.unsubHealth?.();
    const pool = haLivePoolFor(this.services);
    for (const reg of REGISTRY_EVENTS) pool.removeSubscription(rt.connectionId, reg.key);
    pool.removeSubscription(rt.connectionId, 'house:base');
    for (const roomId of rt.roomSubs) {
      pool.removeSubscription(rt.connectionId, `house:room:${roomId}`);
    }
    pool.release(rt.connectionId, `house:${sourceId}`);
    this.#sources.delete(sourceId);
  }

  /** Updates House's base subscription (lights, room temps, doors, Technical, For you, weather). */
  setBaseEntities(sourceId: string, row: CatalogConnectionRow, entityIds: readonly string[]): void {
    const rt = this.#ensureRuntime(sourceId, row.id, row.label);
    const pool = haLivePoolFor(this.services);
    const unique = [...new Set(entityIds.filter((e) => e.includes('.')))].sort();
    if (unique.length === 0) {
      pool.removeSubscription(row.id, 'house:base');
      return;
    }
    pool.setSubscription(row, 'house:base', {
      type: 'subscribe_entities',
      data: { entity_ids: unique },
      onEvent: (ev) => {
        const changed = applyHaEntityEvent(rt.states, ev);
        if (changed.length > 0) this.callbacks.onStateChanged?.(sourceId, changed);
      },
    });
  }

  /** Adds or updates an independent watched-room subscription on the shared socket. */
  watchRoom(sourceId: string, row: CatalogConnectionRow, roomId: string, entityIds: readonly string[]): void {
    const rt = this.#ensureRuntime(sourceId, row.id, row.label);
    const pool = haLivePoolFor(this.services);
    const unique = [...new Set(entityIds.filter((e) => e.includes('.')))].sort();
    if (unique.length === 0) {
      this.unwatchRoom(sourceId, roomId);
      return;
    }
    rt.roomSubs.add(roomId);
    pool.setSubscription(row, `house:room:${roomId}`, {
      type: 'subscribe_entities',
      data: { entity_ids: unique },
      onEvent: (ev) => {
        const changed = applyHaEntityEvent(rt.states, ev);
        if (changed.length > 0) this.callbacks.onStateChanged?.(sourceId, changed);
      },
    });
  }

  /** Removes a watched-room subscription without touching base or trigger subscriptions. */
  unwatchRoom(sourceId: string, roomId: string): void {
    const rt = this.#sources.get(sourceId);
    if (!rt?.roomSubs.has(roomId)) return;
    rt.roomSubs.delete(roomId);
    haLivePoolFor(this.services).removeSubscription(rt.connectionId, `house:room:${roomId}`);
  }

  /** Reads the 4 HA registries over the 32 MiB socket (non-admin allowed). */
  async discover(sourceId: string, connectionId: string | null): Promise<EngineDiscovery> {
    if (!connectionId) {
      return { complete: false, groups: [], rooms: [], devices: [], people: [], temperatureUnit: 'C' };
    }
    const row = await this.#loadConnection(connectionId);
    if (row?.catalogId !== 'homeassistant' || row.status !== 'active') {
      return { complete: false, groups: [], rooms: [], devices: [], people: [], temperatureUnit: 'C' };
    }
    const rt = this.#ensureRuntime(sourceId, row.id, row.label);
    const pool = haLivePoolFor(this.services);

    const [areasRes, floorsRes, devicesRes, entitiesRes, configRes] = await Promise.all([
      pool.call(row, 'config/area_registry/list', {}, REGISTRY_CALL_TIMEOUT_MS),
      pool.call(row, 'config/floor_registry/list', {}, REGISTRY_CALL_TIMEOUT_MS),
      pool.call(row, 'config/device_registry/list', {}, REGISTRY_CALL_TIMEOUT_MS),
      pool.call(row, 'config/entity_registry/list', {}, REGISTRY_CALL_TIMEOUT_MS),
      pool.call(row, 'get_config', {}, REGISTRY_CALL_TIMEOUT_MS),
    ]);

    if (!areasRes.success || !devicesRes.success || !entitiesRes.success) {
      rt.answering = false;
      rt.downSince ??= this.services.clock();
      this.callbacks.onHealthChanged?.(sourceId, this.#healthOf(rt));
      return {
        complete: false,
        groups: [],
        rooms: [],
        devices: [],
        people: [],
        temperatureUnit: rt.temperatureUnit,
      };
    }

    rt.answering = true;
    rt.downSince = null;

    const areas = Array.isArray(areasRes.result) ? (areasRes.result as RawHaArea[]) : [];
    const floors =
      floorsRes.success && Array.isArray(floorsRes.result) ? (floorsRes.result as RawHaFloor[]) : [];
    const devices = Array.isArray(devicesRes.result) ? (devicesRes.result as RawHaDevice[]) : [];
    const entities = Array.isArray(entitiesRes.result) ? (entitiesRes.result as RawHaEntity[]) : [];
    const unitRaw = configRes.success
      ? ((configRes.result as { unit_system?: { temperature?: unknown } } | null)?.unit_system?.temperature ??
        null)
      : null;
    const tempUnit = typeof unitRaw === 'string' && unitRaw.includes('F') ? 'F' : 'C';
    rt.temperatureUnit = tempUnit;

    // Collect person.* and weather.* entity ids for user_id labels and outside weather fallback.
    const personIds: string[] = [];
    const weatherIds: string[] = [];
    for (const ent of entities) {
      const eid = typeof ent.entity_id === 'string' ? ent.entity_id : null;
      if (!eid || ent.disabled_by) continue;
      if (eid.startsWith('person.') && personIds.length < PERSON_DOMAINS_LIMIT) personIds.push(eid);
      if (eid.startsWith('weather.') && weatherIds.length < WEATHER_DOMAINS_LIMIT) weatherIds.push(eid);
    }
    rt.weatherEntityId = weatherIds[0] ?? null;

    // Read current states for person.* and weather.* entities via targeted subscription snapshot if any exist.
    const auxIds = [...personIds, ...weatherIds];
    if (auxIds.length > 0) {
      await this.#snapshotEntities(rt, row, auxIds);
    }

    const statesObj: Record<string, RawHaState> = {};
    for (const [k, v] of rt.states.entries()) statesObj[k] = v;

    return mapHaRegistries({
      floors,
      areas,
      devices,
      entities,
      states: statesObj,
      temperatureUnit: tempUnit,
    });
  }

  /** Captures one snapshot of specific entity ids via a short-lived subscription on the shared socket. */
  async #snapshotEntities(
    rt: SourceRuntime,
    row: CatalogConnectionRow,
    entityIds: readonly string[],
  ): Promise<void> {
    if (entityIds.length === 0) return;
    const pool = haLivePoolFor(this.services);
    const subKey = `house:snap:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`;
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        pool.removeSubscription(row.id, subKey);
        resolve();
      };
      const timer = setTimeout(done, 4_000);
      pool.setSubscription(row, subKey, {
        type: 'subscribe_entities',
        data: { entity_ids: [...entityIds] },
        onEvent: (ev) => {
          applyHaEntityEvent(rt.states, ev);
          done();
        },
        onDisconnected: done,
      });
    });
  }

  health(sourceId: string): EngineHealth | null {
    const rt = this.#sources.get(sourceId);
    return rt ? this.#healthOf(rt) : null;
  }

  #healthOf(rt: SourceRuntime): EngineHealth {
    return {
      sourceId: rt.sourceId,
      engine: 'homeassistant',
      connectionId: rt.connectionId,
      name: rt.name,
      answering: rt.answering,
      downSince: rt.downSince,
    };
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
    const unit: 'C' | 'F' = unitRaw.includes('F') ? 'F' : 'C';
    const condition = raw.s.replace(/[-_]/g, ' ');
    return {
      temp: Math.round(temp * 10) / 10,
      unit,
      condition: (condition.charAt(0).toUpperCase() + condition.slice(1)).slice(0, 80),
      source: 'homeassistant',
    };
  }

  /** Fetches cached `logbook/get_events` entries ±5s around `lastChanged` (within recorder window only). */
  async fetchLogbook(
    sourceId: string,
    connectionId: string,
    entityId: string,
    lastChanged: string,
  ): Promise<HaLogbookEntry[]> {
    const now = this.services.clock();
    if (!withinRecorderWindow(lastChanged, now)) return [];
    const rt = this.#sources.get(sourceId);
    if (rt && !rt.answering) return [];

    const cacheKey = `${sourceId}:${entityId}:${lastChanged}`;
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
      },
      5_000,
    );
    const entries = res.success && Array.isArray(res.result) ? (res.result as HaLogbookEntry[]) : [];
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
      const planned = planHouseHaCall({
        entityId: req.entityId,
        capabilityKind: req.capabilityKind,
        doorKind: req.doorKind,
        name: req.name,
        state: rawState ? { s: rawState.s, a: rawState.a } : null,
        action: req.action,
        climateLimits: req.climateLimits,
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
