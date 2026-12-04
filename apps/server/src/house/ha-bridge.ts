/**
 * Home Assistant bridge engine for Whombat House, built on the shared live WebSocket pool (`ha-live.ts`).
 *
 * Keeps one shared 4 MiB live socket per Home Assistant connection alongside smart-home triggers:
 * - reads the 4 registries, `config/entity_registry/get_entries`, `get_states`, `get_config` and `energy/get_prefs` on a
 *   short-lived 32 MiB read socket (`withReadSocket`), never stalling triggers or marking the live socket down;
 * - follows `area_registry_updated`, `device_registry_updated` and `entity_registry_updated`, debouncing
 *   before triggering a registry re-read, and schedules a re-read after every socket reconnect;
 * - maintains separate `subscribe_entities` subscriptions for House's base set and each watched room,
 *   dropping unwatched room entries from live state when a room is no longer watched;
 * - follows the `automation.*` originals of brought-over automations on one more `subscribe_entities`, handing each
 *   one seen on or off, with who turned it on, to `onOriginalsSeen` (a fresh look after every reconnect);
 * - executes commands via `call_service` through the shared typed planner (`ha-plan.ts`);
 * - fetches cached `logbook/get_events` ±5s around a light's last change for open rooms only when a
 *   `last_changed` context id exists (sending only `start_time`, `end_time`, and `context_id` and
 *   filtering by `entity_id` in code), backing off after a failed read instead of hammering Home Assistant.
 */
import { type HouseSummaryLine, type HouseTempUnit, parseHaEnergyPrefs, parseTempUnit } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { externalEffect } from '../commit/scope';
import { signedConnectionFetch } from '../connections/http';
import type { CatalogConnectionRow } from '../connections/types';
import { catalogConnections } from '../db/schema/index';
import type { Services } from '../services';
import { IMAGE_DEADLINE_MS, IMAGE_MAX_BYTES } from '../things/images';
import { haLivePoolFor } from '../things/kinds/ha-live';
import { assertHaWritable, houseActionErrorCodeOf, planHouseHaCall } from '../things/kinds/home/ha-plan';
import type {
  EngineActionRequest,
  EngineActionResult,
  EngineCameraStill,
  EngineDiscovery,
  EngineHealth,
  HouseEngine,
  LiveCapabilityReading,
} from './engine';
import { applyHaOriginalsEvent, type HaOriginalLive, type HaOriginalSeen } from './ha-automations-originals';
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
/** The energy setup is a nicety: a Home Assistant slow to give it doesn't hold the registry read for long. */
const ENERGY_PREFS_TIMEOUT_MS = 5_000;
const GET_ENTRIES_BATCH_SIZE = 500;
const LOGBOOK_FAILURE_BACKOFF_MS = 60_000;
const LOGBOOK_FAILURE_MAX = 400;
/** Empty logbook answers younger than this aren't cached (HA's recorder saves every few seconds). */
export const LOGBOOK_EMPTY_FRESH_MS = 15_000;
/** Reconnect grace after a size split before marking the source not answering. */
export const SPLIT_RECONNECT_GRACE_MS = 10_000;
/** Excluded oversized entities are retried automatically after this interval (1 day). */
export const EXCLUSION_RETRY_MS = 24 * 60 * 60_000;
/**
 * Maximum entities per `subscribe_entities` call on the shared 4 MiB live socket: HA sends the
 * entire first event as one message including attributes, so batching keeps every frame well below 4 MiB
 * even when many consecutive sensors carry large hourly price-list or forecast attributes.
 */
export const HA_SUBSCRIBE_BATCH_SIZE = 50;

const REGISTRY_EVENTS = [
  { key: 'house:reg:area', eventType: 'area_registry_updated' },
  { key: 'house:reg:device', eventType: 'device_registry_updated' },
  { key: 'house:reg:entity', eventType: 'entity_registry_updated' },
] as const;

/** The subscription that follows Home Assistant's own copies of brought-over automations. */
const originalsKey = (sourceId: string) => `house:originals:${sourceId}`;

export interface ExcludedEntityRecord {
  entityId: string;
  excludedAt: Date;
}

interface SubBatch {
  scope: 'base' | 'room';
  roomId: string | null;
  key: string;
  entities: string[];
  maxSize: number;
  signature: string;
  /** True while registered on `HaLivePool`. */
  activeOnPool: boolean;
}

interface StableBatchScope {
  prefix: string;
  scope: 'base' | 'room';
  roomId: string | null;
  nextId: number;
  batches: Map<string, SubBatch>;
  entityToBatch: Map<string, string>;
  desiredEntities: Set<string>;
}

function createBatchScope(prefix: string, scope: 'base' | 'room', roomId: string | null): StableBatchScope {
  return {
    prefix,
    scope,
    roomId,
    nextId: 1,
    batches: new Map(),
    entityToBatch: new Map(),
    desiredEntities: new Set(),
  };
}

interface SourceRuntime {
  sourceId: string;
  connectionId: string;
  row: CatalogConnectionRow | null;
  name: string;
  states: Map<string, RawHaState>;
  temperatureUnit: HouseTempUnit;
  socketConnected: boolean;
  baseScope: StableBatchScope;
  roomScopes: Map<string, StableBatchScope>;
  /** Single entities proven to exceed the 4 MiB live socket limit on their own, with exclusion timestamp. */
  excludedOversizedEntities: Map<string, Date>;
  testHealthOverride: boolean;
  answering: boolean;
  downSince: Date | null;
  syncOnNextConnect: boolean;
  weatherEntityId: string | null;
  debounceTimer: NodeJS.Timeout | null;
  /** Entity ids named by `entity_registry_updated` events waiting to be probed on a short-lived socket. */
  pendingRetryEntities: Set<string>;
  /** Excluded entities currently being probed on a short-lived 4 MiB socket. */
  probingEntities: Set<string>;
  splitGraceTimer: NodeJS.Timeout | null;
  unsubHealth: (() => void) | null;
  /** Home Assistant's own copies of brought-over automations, as last seen (`followOriginals`). */
  originals: Map<string, HaOriginalLive>;
}

/** Extracts `action` and entity ids named by a Home Assistant `entity_registry_updated` event. */
function parseEntityRegistryEvent(event: unknown): { action: string | null; entityIds: string[] } {
  const rec = (event ?? {}) as Record<string, unknown>;
  const data = rec.data && typeof rec.data === 'object' ? (rec.data as Record<string, unknown>) : rec;
  const action = typeof data.action === 'string' ? data.action : null;
  const ids = new Set<string>();
  if (typeof data.entity_id === 'string' && data.entity_id.includes('.')) ids.add(data.entity_id);
  if (typeof data.old_entity_id === 'string' && data.old_entity_id.includes('.')) {
    ids.add(data.old_entity_id);
  }
  return { action, entityIds: [...ids] };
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

const HA_CAMERA_ENTITY_RE = /^camera\.[a-z0-9_]{1,180}$/;

export type HaCameraStillFetcher = (
  services: Services,
  row: CatalogConnectionRow,
  entityId: string,
) => Promise<EngineCameraStill | null>;

async function fetchHaCameraProxy(
  services: Services,
  row: CatalogConnectionRow,
  entityId: string,
): Promise<EngineCameraStill | null> {
  const url = `${row.baseUrl.replace(/\/+$/, '')}/api/camera_proxy/${encodeURIComponent(entityId)}`;
  const res = await externalEffect(
    'house.image',
    () =>
      signedConnectionFetch(
        services,
        row,
        {
          method: 'GET',
          url,
          headers: { Accept: 'image/webp,image/png,image/jpeg' },
        },
        { maxBytes: IMAGE_MAX_BYTES, deadlineMs: IMAGE_DEADLINE_MS },
      ),
    { idempotent: true },
  );
  if (res.status < 200 || res.status >= 300 || res.body.length === 0) return null;
  return {
    bytes: res.body,
    contentType: res.headers['content-type'] ?? null,
  };
}

export interface HaBridgeCallbacks {
  onStateChanged?: (sourceId: string, entityIds: string[]) => void;
  onRegistryChanged?: (sourceId: string) => void;
  onHealthChanged?: (sourceId: string, health: EngineHealth) => void;
  onExclusionsChanged?: (sourceId: string, excluded: ExcludedEntityRecord[]) => void;
  /** Home Assistant's own copy of a brought-over automation was seen on or off (`followOriginals`). */
  onOriginalsSeen?: (sourceId: string, seen: HaOriginalSeen[]) => void;
  stillFetcher?: HaCameraStillFetcher;
  debounceMs?: number;
  /** Override for failure backoff after a failed `logbook/get_events` call (default 60 s). */
  logbookFailureBackoffMs?: number;
  /** Override for fresh empty logbook no-cache window (default 15 s). */
  logbookEmptyFreshMs?: number;
  /** Override for reconnect grace during size splits (default 10 s). */
  splitGraceMs?: number;
  /** Override for automatic daily retry interval for excluded oversized entities (default 24 h). */
  exclusionRetryMs?: number;
  /** Override for max entities per `subscribe_entities` batch (default `HA_SUBSCRIBE_BATCH_SIZE`). */
  subscribeBatchSize?: number;
}

export class HomeAssistantBridgeEngine implements HouseEngine {
  readonly kind = 'homeassistant' as const;
  readonly readOnly = false;

  readonly #sources = new Map<string, SourceRuntime>();
  readonly #logbookCache = new LogbookCauseCache();
  readonly #logbookInFlight = new Map<string, Promise<HaLogbookEntry[]>>();
  readonly #logbookFailedUntil = new Map<string, number>();
  readonly #debounceMs: number;
  readonly #logbookFailureBackoffMs: number;
  readonly #logbookEmptyFreshMs: number;
  readonly #splitGraceMs: number;
  readonly #exclusionRetryMs: number;
  readonly #batchSize: number;

  constructor(
    private readonly services: Services,
    private readonly callbacks: HaBridgeCallbacks = {},
  ) {
    this.#debounceMs = callbacks.debounceMs ?? REGISTRY_DEBOUNCE_MS;
    this.#logbookFailureBackoffMs = callbacks.logbookFailureBackoffMs ?? LOGBOOK_FAILURE_BACKOFF_MS;
    this.#logbookEmptyFreshMs = callbacks.logbookEmptyFreshMs ?? LOGBOOK_EMPTY_FRESH_MS;
    this.#splitGraceMs = callbacks.splitGraceMs ?? SPLIT_RECONNECT_GRACE_MS;
    this.#exclusionRetryMs = callbacks.exclusionRetryMs ?? EXCLUSION_RETRY_MS;
    this.#batchSize = Math.max(1, callbacks.subscribeBatchSize ?? HA_SUBSCRIBE_BATCH_SIZE);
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
        row: null,
        name,
        states: new Map(),
        temperatureUnit: 'C',
        socketConnected: false,
        baseScope: createBatchScope('house:base', 'base', null),
        roomScopes: new Map(),
        excludedOversizedEntities: new Map(),
        testHealthOverride: false,
        answering: false,
        downSince: null,
        syncOnNextConnect: false,
        weatherEntityId: null,
        debounceTimer: null,
        pendingRetryEntities: new Set(),
        probingEntities: new Set(),
        splitGraceTimer: null,
        unsubHealth: null,
        originals: new Map(),
      };
      this.#sources.set(sourceId, rt);
    } else {
      rt.connectionId = connectionId;
      rt.name = name;
    }
    return rt;
  }

  #clearSplitGrace(rt: SourceRuntime): void {
    if (rt.splitGraceTimer) {
      clearTimeout(rt.splitGraceTimer);
      rt.splitGraceTimer = null;
    }
  }

  /**
   * Source health tracks only whether the live socket is up: re-subscribing an entity batch on an open
   * socket never marks the source not answering.
   */
  #recomputeAnswering(rt: SourceRuntime, downSinceHint?: Date | null): void {
    if (rt.testHealthOverride) return;
    const nextAnswering = rt.socketConnected;
    const nextDownSince = nextAnswering ? null : (rt.downSince ?? downSinceHint ?? null);
    const changed = rt.answering !== nextAnswering || rt.downSince?.getTime() !== nextDownSince?.getTime();
    rt.answering = nextAnswering;
    rt.downSince = nextDownSince;
    if (changed) {
      this.callbacks.onHealthChanged?.(rt.sourceId, this.#healthOf(rt));
    }
  }

  #isEntitySubscribed(rt: SourceRuntime, entityId: string): boolean {
    if (rt.baseScope.entityToBatch.has(entityId)) return true;
    for (const scope of rt.roomScopes.values()) {
      if (scope.entityToBatch.has(entityId)) return true;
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

  #allBatches(rt: SourceRuntime): SubBatch[] {
    const out: SubBatch[] = [...rt.baseScope.batches.values()];
    for (const scope of rt.roomScopes.values()) {
      for (const b of scope.batches.values()) out.push(b);
    }
    return out;
  }

  #scopeOf(rt: SourceRuntime, batch: SubBatch): StableBatchScope | null {
    if (batch.scope === 'base') return rt.baseScope;
    return batch.roomId ? (rt.roomScopes.get(batch.roomId) ?? null) : null;
  }

  #createBatch(scope: StableBatchScope, entities: string[], maxSize: number): SubBatch {
    const sorted = [...entities].sort();
    const batch: SubBatch = {
      scope: scope.scope,
      roomId: scope.roomId,
      key: `${scope.prefix}:b${scope.nextId++}`,
      entities: sorted,
      maxSize: Math.max(1, maxSize),
      signature: sorted.join('\0'),
      activeOnPool: false,
    };
    scope.batches.set(batch.key, batch);
    for (const eid of sorted) scope.entityToBatch.set(eid, batch.key);
    return batch;
  }

  #findBatchByKey(rt: SourceRuntime, key: string): SubBatch | null {
    const inBase = rt.baseScope.batches.get(key);
    if (inBase) return inBase;
    for (const scope of rt.roomScopes.values()) {
      const found = scope.batches.get(key);
      if (found) return found;
    }
    return null;
  }

  #subscribeBatch(rt: SourceRuntime, batch: SubBatch): void {
    if (!rt.row || batch.entities.length === 0) return;
    const pool = haLivePoolFor(this.services);
    batch.activeOnPool = true;
    const expectedSig = batch.signature;
    pool.setSubscription(rt.row, batch.key, {
      type: 'subscribe_entities',
      data: { entity_ids: [...batch.entities] },
      onEvent: (ev) => {
        if (batch.signature !== expectedSig) return;
        const changed = applyHaEntityEvent(rt.states, ev);
        if (changed.length > 0) this.callbacks.onStateChanged?.(rt.sourceId, changed);
      },
    });
  }

  /**
   * Handles a `maxPayload` socket close: splits or excludes ONLY when the pool's culprit key names
   * one of this source's own batches; leaves every other subscriber's failures alone. Returns true
   * when a fast reconnect was scheduled for a House split/exclusion.
   */
  #handlePayloadTooLarge(rt: SourceRuntime, culpritKey: string | null): boolean {
    if (!culpritKey) return false;
    const culprit = this.#findBatchByKey(rt, culpritKey);
    if (!culprit?.activeOnPool) return false;

    const scope = this.#scopeOf(rt, culprit);
    const pool = haLivePoolFor(this.services);

    if (culprit.entities.length <= 1) {
      pool.removeSubscription(rt.connectionId, culprit.key);
      culprit.activeOnPool = false;
      const entityId = culprit.entities[0];
      if (scope) {
        scope.batches.delete(culprit.key);
        if (entityId) scope.entityToBatch.delete(entityId);
      }
      if (entityId) {
        const excludedAt = this.services.clock();
        rt.excludedOversizedEntities.set(entityId, excludedAt);
        rt.states.delete(entityId);
        this.services.log.warn(
          { sourceId: rt.sourceId, connectionId: rt.connectionId, entityId },
          'excluding Home Assistant entity whose live state exceeds the 4 MiB socket limit',
        );
        this.callbacks.onExclusionsChanged?.(rt.sourceId, this.excludedEntityRecordsOf(rt.sourceId));
      }
    } else {
      const mid = Math.ceil(culprit.entities.length / 2);
      const leftEntities = culprit.entities.slice(0, mid);
      const rightEntities = culprit.entities.slice(mid);
      // Add the split halves BEFORE removing the culprit so the pool never drops idle and resets its reconnect cap.
      if (scope) {
        const left = this.#createBatch(scope, leftEntities, leftEntities.length);
        const right = this.#createBatch(scope, rightEntities, rightEntities.length);
        this.#subscribeBatch(rt, left);
        this.#subscribeBatch(rt, right);
        scope.batches.delete(culprit.key);
      }
      pool.removeSubscription(rt.connectionId, culprit.key);
      culprit.activeOnPool = false;
    }

    return pool.scheduleFastReconnect(rt.connectionId);
  }

  /**
   * Reconciles a scope's desired entities against its stable batches so adding or removing an entity
   * only changes and re-subscribes the batch that owns it, leaving every other batch untouched.
   */
  #reconcileScope(rt: SourceRuntime, scope: StableBatchScope, entityIds: readonly string[]): void {
    const pool = haLivePoolFor(this.services);
    const prevDesired = scope.desiredEntities;
    const nextDesired = new Set(entityIds.filter((e) => e.includes('.')));
    scope.desiredEntities = nextDesired;

    const dirtyKeys = new Set<string>();

    // 1. Remove entities no longer desired or currently excluded for exceeding `maxPayload`.
    for (const [eid, batchKey] of [...scope.entityToBatch.entries()]) {
      if (!nextDesired.has(eid) || rt.excludedOversizedEntities.has(eid)) {
        scope.entityToBatch.delete(eid);
        const batch = scope.batches.get(batchKey);
        if (batch) {
          batch.entities = batch.entities.filter((x) => x !== eid);
          dirtyKeys.add(batchKey);
        }
      }
    }

    // 2. Prune emptied batches and unsubscribe only those removed batches.
    for (const batchKey of [...dirtyKeys]) {
      const batch = scope.batches.get(batchKey);
      if (!batch || batch.entities.length === 0) {
        dirtyKeys.delete(batchKey);
        if (batch) {
          scope.batches.delete(batchKey);
          if (batch.activeOnPool) {
            pool.removeSubscription(rt.connectionId, batch.key);
            batch.activeOnPool = false;
          }
        }
      }
    }

    // 3. Assign newly added entities to a single batch with open capacity (preferring an already-dirty batch).
    const added = [...nextDesired]
      .filter((eid) => !rt.excludedOversizedEntities.has(eid) && !scope.entityToBatch.has(eid))
      .sort();
    for (const eid of added) {
      let target: SubBatch | null = null;
      for (const batchKey of dirtyKeys) {
        const candidate = scope.batches.get(batchKey);
        if (candidate && candidate.entities.length < candidate.maxSize) {
          target = candidate;
          break;
        }
      }
      if (!target) {
        for (const candidate of scope.batches.values()) {
          if (candidate.entities.length < candidate.maxSize) {
            target = candidate;
            break;
          }
        }
      }
      if (!target) {
        target = this.#createBatch(scope, [eid], this.#batchSize);
        dirtyKeys.add(target.key);
      } else {
        target.entities.push(eid);
        scope.entityToBatch.set(eid, target.key);
        dirtyKeys.add(target.key);
      }
    }

    // 4. Re-subscribe ONLY the batches whose membership actually changed.
    for (const batchKey of dirtyKeys) {
      const batch = scope.batches.get(batchKey);
      if (!batch || batch.entities.length === 0) continue;
      batch.entities.sort();
      batch.signature = batch.entities.join('\0');
      this.#subscribeBatch(rt, batch);
    }

    this.#pruneUnsubscribedStates(rt, prevDesired);
  }

  /**
   * Tests excluded oversized entities on a short-lived 4 MiB socket of their own so the shared live
   * socket (and any automations on it) never drops for a retry. Removes an exclusion only when the
   * probe succeeds within 4 MiB or proves the entity is gone from Home Assistant.
   */
  retryExclusions(sourceId: string, entityIds?: readonly string[]): boolean {
    const rt = this.#sources.get(sourceId);
    if (!rt || rt.excludedOversizedEntities.size === 0 || !rt.row) return false;
    const targets = (
      entityIds
        ? entityIds.filter((eid) => rt.excludedOversizedEntities.has(eid))
        : [...rt.excludedOversizedEntities.keys()]
    ).filter((eid) => !rt.probingEntities.has(eid));
    if (targets.length === 0) return false;

    for (const eid of targets) {
      rt.probingEntities.add(eid);
      void this.#probeExcludedEntity(rt, eid);
    }
    return true;
  }

  async #probeExcludedEntity(rt: SourceRuntime, entityId: string): Promise<void> {
    try {
      const row = rt.row;
      if (!row || this.#sources.get(rt.sourceId) !== rt) return;
      const pool = haLivePoolFor(this.services);
      const res = await pool.probeEntityWithinLimit(row, entityId);
      if (this.#sources.get(rt.sourceId) !== rt) return;
      if (!rt.excludedOversizedEntities.has(entityId)) return;

      if (res.status === 'oversized') {
        // Still over 4 MiB: keep excluded and bump timestamp so daily retry waits another full interval.
        rt.excludedOversizedEntities.set(entityId, this.services.clock());
        this.callbacks.onExclusionsChanged?.(rt.sourceId, this.excludedEntityRecordsOf(rt.sourceId));
        return;
      }
      if (res.status !== 'ok') return;

      // Fits within 4 MiB (or entity is gone from HA): drop exclusion and subscribe if currently desired.
      rt.excludedOversizedEntities.delete(entityId);
      this.callbacks.onExclusionsChanged?.(rt.sourceId, this.excludedEntityRecordsOf(rt.sourceId));
      if (!res.present || !rt.row) return;

      const scopes: StableBatchScope[] = [rt.baseScope, ...rt.roomScopes.values()];
      let attached = false;
      for (const scope of scopes) {
        if (!scope.desiredEntities.has(entityId) || scope.entityToBatch.has(entityId)) continue;
        const single = this.#createBatch(scope, [entityId], 1);
        this.#subscribeBatch(rt, single);
        attached = true;
      }
      if (attached) {
        const changed = applyHaEntityEvent(rt.states, res.event);
        if (changed.length > 0) this.callbacks.onStateChanged?.(rt.sourceId, changed);
      }
    } finally {
      rt.probingEntities.delete(entityId);
    }
  }

  /** Retries excluded entities whose exclusion is at least `exclusionRetryMs` (default 24 hours) old. */
  retryDueExclusions(sourceId?: string): boolean {
    const nowMs = this.services.clock().getTime();
    let retried = false;
    const list = sourceId
      ? ([this.#sources.get(sourceId)].filter(Boolean) as SourceRuntime[])
      : [...this.#sources.values()];
    for (const rt of list) {
      const due: string[] = [];
      for (const [eid, at] of rt.excludedOversizedEntities.entries()) {
        if (nowMs - at.getTime() >= this.#exclusionRetryMs) due.push(eid);
      }
      if (due.length > 0 && this.retryExclusions(rt.sourceId, due)) retried = true;
    }
    return retried;
  }

  /** Starts holding a shared socket lease + registry update subscriptions for one HA house source. */
  attachSource(
    sourceId: string,
    row: CatalogConnectionRow,
    name: string,
    opts?: {
      weatherEntityId?: string | null;
      temperatureUnit?: HouseTempUnit;
      excludedEntities?: readonly { entityId: string; excludedAt: Date | string }[];
    },
  ): void {
    const existing = this.#sources.get(sourceId);
    const sameConn = existing?.connectionId === row.id;
    const rt = this.#ensureRuntime(sourceId, row.id, name);
    rt.row = row;
    rt.testHealthOverride = false;
    if (opts?.weatherEntityId !== undefined) rt.weatherEntityId = opts.weatherEntityId;
    if (opts?.temperatureUnit !== undefined) rt.temperatureUnit = opts.temperatureUnit;
    if (opts?.excludedEntities && (!existing || rt.excludedOversizedEntities.size === 0)) {
      for (const item of opts.excludedEntities) {
        const parsed = item.excludedAt instanceof Date ? item.excludedAt : new Date(item.excludedAt);
        if (Number.isFinite(parsed.getTime()) && !rt.excludedOversizedEntities.has(item.entityId)) {
          rt.excludedOversizedEntities.set(item.entityId, parsed);
        }
      }
    }

    const pool = haLivePoolFor(this.services);
    pool.acquire(row, `house:${sourceId}`);

    if (!sameConn) {
      const h = pool.health(row.id);
      rt.socketConnected = Boolean(h?.connected);
      this.#recomputeAnswering(rt, h?.downSince ?? null);
    }

    rt.unsubHealth?.();
    rt.unsubHealth = pool.onHealth(row.id, (h) => {
      if (h.connected) {
        rt.socketConnected = true;
        this.#clearSplitGrace(rt);
        if (rt.syncOnNextConnect) {
          rt.syncOnNextConnect = false;
          this.#scheduleRegistrySync(rt);
        }
        this.#recomputeAnswering(rt);
      } else {
        rt.socketConnected = false;
        const splitFastScheduled = h.payloadTooLarge
          ? this.#handlePayloadTooLarge(rt, h.payloadTooLargeKey ?? null)
          : false;
        const fastReconnectActive = splitFastScheduled || pool.isFastReconnecting(row.id);
        if (h.payloadTooLarge && fastReconnectActive && rt.answering && !rt.testHealthOverride) {
          // A reconnect caused by a size split keeps the source answering for a short grace window
          // so the house does not flicker dimmed while batches finish splitting.
          if (!rt.splitGraceTimer) {
            const downSinceAtStart = h.downSince ?? this.services.clock();
            rt.splitGraceTimer = setTimeout(() => {
              rt.splitGraceTimer = null;
              if (!rt.socketConnected) {
                rt.syncOnNextConnect = true;
                this.#recomputeAnswering(rt, downSinceAtStart);
              }
            }, this.#splitGraceMs);
            rt.splitGraceTimer.unref?.();
          }
        } else if (rt.splitGraceTimer && rt.answering && !rt.testHealthOverride) {
          // Still inside an active split grace window; let the grace timer decide if it stays down.
        } else {
          this.#clearSplitGrace(rt);
          rt.syncOnNextConnect = true;
          this.#recomputeAnswering(rt, h.downSince ?? this.services.clock());
        }
      }
    });

    for (const reg of REGISTRY_EVENTS) {
      pool.setSubscription(row, reg.key, {
        type: 'subscribe_events',
        data: { event_type: reg.eventType },
        onEvent: (ev) => {
          if (reg.eventType === 'entity_registry_updated') {
            const { action, entityIds } = parseEntityRegistryEvent(ev);
            if (action === 'remove') {
              let removed = false;
              for (const eid of entityIds) {
                if (rt.excludedOversizedEntities.delete(eid)) removed = true;
              }
              if (removed) {
                this.callbacks.onExclusionsChanged?.(rt.sourceId, this.excludedEntityRecordsOf(rt.sourceId));
              }
            } else {
              for (const eid of entityIds) {
                if (rt.excludedOversizedEntities.has(eid)) rt.pendingRetryEntities.add(eid);
              }
            }
          }
          this.#scheduleRegistrySync(rt);
        },
        onSubscribed: () => {
          if (!rt.socketConnected) {
            rt.socketConnected = true;
            this.#clearSplitGrace(rt);
            if (rt.syncOnNextConnect) {
              rt.syncOnNextConnect = false;
              this.#scheduleRegistrySync(rt);
            }
            this.#recomputeAnswering(rt);
          }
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
      created.answering = false;
      created.downSince = this.services.clock();
      this.callbacks.onHealthChanged?.(sourceId, this.#healthOf(created));
      return;
    }
    if (rt.debounceTimer) {
      clearTimeout(rt.debounceTimer);
      rt.debounceTimer = null;
    }
    rt.pendingRetryEntities.clear();
    rt.probingEntities.clear();
    this.#clearSplitGrace(rt);
    rt.unsubHealth?.();
    rt.unsubHealth = null;
    if (rt.connectionId) {
      const pool = haLivePoolFor(this.services);
      for (const reg of REGISTRY_EVENTS) pool.removeSubscription(rt.connectionId, reg.key);
      for (const batch of this.#allBatches(rt)) {
        if (batch.activeOnPool) pool.removeSubscription(rt.connectionId, batch.key);
      }
      pool.removeSubscription(rt.connectionId, originalsKey(sourceId));
      pool.release(rt.connectionId, `house:${sourceId}`);
    }
    rt.originals.clear();
    const droppedRoomEntities = new Set<string>();
    for (const scope of rt.roomScopes.values()) {
      for (const eid of scope.desiredEntities) droppedRoomEntities.add(eid);
    }
    rt.roomScopes.clear();
    rt.baseScope.batches.clear();
    rt.baseScope.entityToBatch.clear();
    for (const eid of droppedRoomEntities) {
      if (!rt.baseScope.desiredEntities.has(eid)) rt.states.delete(eid);
    }
    if (name) rt.name = name;
    rt.row = null;
    rt.socketConnected = false;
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

  /** Returns the entity ids currently excluded from live subscriptions for exceeding 4 MiB on their own. */
  excludedOversizedEntitiesOf(sourceId: string): string[] {
    return [...(this.#sources.get(sourceId)?.excludedOversizedEntities.keys() ?? [])].sort();
  }

  /** Returns excluded entities with their exclusion timestamps (sorted by entity id). */
  excludedEntityRecordsOf(sourceId: string): ExcludedEntityRecord[] {
    const map = this.#sources.get(sourceId)?.excludedOversizedEntities;
    if (!map) return [];
    return [...map.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([entityId, excludedAt]) => ({ entityId, excludedAt }));
  }

  /** Stops all House subscriptions and leases for `sourceId` without affecting smart-home triggers. */
  detachSource(sourceId: string): void {
    const rt = this.#sources.get(sourceId);
    if (!rt) return;
    if (rt.debounceTimer) clearTimeout(rt.debounceTimer);
    this.#clearSplitGrace(rt);
    rt.unsubHealth?.();
    if (rt.connectionId) {
      const pool = haLivePoolFor(this.services);
      for (const reg of REGISTRY_EVENTS) pool.removeSubscription(rt.connectionId, reg.key);
      for (const batch of this.#allBatches(rt)) {
        if (batch.activeOnPool) pool.removeSubscription(rt.connectionId, batch.key);
      }
      pool.removeSubscription(rt.connectionId, originalsKey(sourceId));
      pool.release(rt.connectionId, `house:${sourceId}`);
    }
    for (const key of [...this.#logbookFailedUntil.keys()]) {
      if (key.startsWith(`${sourceId}:`)) this.#logbookFailedUntil.delete(key);
    }
    for (const key of [...this.#logbookInFlight.keys()]) {
      if (key.startsWith(`${sourceId}:`)) this.#logbookInFlight.delete(key);
    }
    this.#sources.delete(sourceId);
  }

  /**
   * Updates House's base subscription (lights, room temps, doors, Technical, For you, weather),
   * keeping stable batches so adding or removing an entity re-subscribes only its own batch.
   */
  setBaseEntities(sourceId: string, row: CatalogConnectionRow, entityIds: readonly string[]): void {
    const rt = this.#ensureRuntime(sourceId, row.id, row.label);
    rt.row = row;
    this.#reconcileScope(rt, rt.baseScope, entityIds);
  }

  /**
   * Follows Home Assistant's own copies of brought-over automations on a subscription of their own, so their changes
   * reach `onOriginalsSeen` with who made them and never touch House's live frames. Each (re)subscribe starts with
   * their states as they are, which is how a Home Assistant restart shows. Unchanged ids keep the subscription.
   */
  followOriginals(sourceId: string, row: CatalogConnectionRow, entityIds: readonly string[]): void {
    const rt = this.#sources.get(sourceId);
    if (!rt?.row) return;
    const pool = haLivePoolFor(this.services);
    const ids = [...new Set(entityIds.filter((e) => e.startsWith('automation.')))].sort();
    if (ids.length === 0) {
      pool.removeSubscription(row.id, originalsKey(sourceId));
      rt.originals.clear();
      return;
    }
    pool.setSubscription(row, originalsKey(sourceId), {
      type: 'subscribe_entities',
      data: { entity_ids: ids },
      onEvent: (ev) => {
        const seen = applyHaOriginalsEvent(rt.originals, ev);
        if (seen.length > 0) this.callbacks.onOriginalsSeen?.(sourceId, seen);
      },
    });
  }

  /** Adds or updates an independent watched-room subscription with stable batches on the shared socket. */
  watchRoom(sourceId: string, row: CatalogConnectionRow, roomId: string, entityIds: readonly string[]): void {
    const rt = this.#ensureRuntime(sourceId, row.id, row.label);
    rt.row = row;
    const valid = entityIds.filter((e) => e.includes('.'));
    if (valid.length === 0) {
      this.unwatchRoom(sourceId, roomId);
      return;
    }
    let scope = rt.roomScopes.get(roomId);
    if (!scope) {
      scope = createBatchScope(`house:room:${roomId}`, 'room', roomId);
      rt.roomScopes.set(roomId, scope);
    }
    this.#reconcileScope(rt, scope, valid);
  }

  /** Whether a room someone has open on this source shows `entityId`. */
  inWatchedRoom(sourceId: string, entityId: string): boolean {
    const rt = this.#sources.get(sourceId);
    if (!rt) return false;
    for (const scope of rt.roomScopes.values()) if (scope.desiredEntities.has(entityId)) return true;
    return false;
  }

  /** Removes a watched-room subscription and drops its non-base live entries so old values never read current. */
  unwatchRoom(sourceId: string, roomId: string): void {
    const rt = this.#sources.get(sourceId);
    if (!rt) return;
    const scope = rt.roomScopes.get(roomId);
    if (!scope) return;
    rt.roomScopes.delete(roomId);
    const pool = haLivePoolFor(this.services);
    for (const batch of scope.batches.values()) {
      if (batch.activeOnPool) {
        pool.removeSubscription(rt.connectionId, batch.key);
        batch.activeOnPool = false;
      }
    }
    this.#pruneUnsubscribedStates(rt, scope.desiredEntities);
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

        // Home Assistant's own energy setup says which counters are the grid's, the sun's and the battery's. One it
        // doesn't have (or an energy integration it doesn't run) is none; one it didn't answer stays as it was.
        const prefsRes = await ha.call('energy/get_prefs', {}, ENERGY_PREFS_TIMEOUT_MS);
        if (prefsRes.success) discovery.energyPrefs = parseHaEnergyPrefs(prefsRes.result);
        else if (prefsRes.code === 'not_found' || prefsRes.code === 'unknown_command')
          discovery.energyPrefs = null;

        // Update metadata on already-attached runtimes without creating new ones for tentative setups,
        // and prune any excluded entities that are genuinely gone from Home Assistant while keeping
        // exclusions for entities nobody watches right now.
        if (existingRt) {
          existingRt.temperatureUnit = discovery.temperatureUnit;
          existingRt.weatherEntityId = discovery.weatherEntityId ?? null;
          if (existingRt.excludedOversizedEntities.size > 0) {
            const presentInHa = new Set<string>(Object.keys(rawStates));
            for (const ent of entities) {
              if (typeof ent.entity_id === 'string') presentInHa.add(ent.entity_id);
            }
            let pruned = false;
            for (const eid of [...existingRt.excludedOversizedEntities.keys()]) {
              if (!presentInHa.has(eid)) {
                existingRt.excludedOversizedEntities.delete(eid);
                pruned = true;
              }
            }
            if (pruned) {
              this.callbacks.onExclusionsChanged?.(
                existingRt.sourceId,
                this.excludedEntityRecordsOf(existingRt.sourceId),
              );
            }
          }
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
   * Home Assistant refuses `context_id` together with `entity_ids`/`device_ids`, so we query with
   * `start_time`, `end_time`, and `context_id` only and filter to `entityId` in code. Failed reads
   * back off for ~1 minute per light instead of retrying on every read.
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
    const nowMs = now.getTime();
    if (!withinRecorderWindow(lastChanged, now)) return [];
    const rt = this.#sources.get(sourceId);
    if (rt && !rt.answering) return [];

    const cacheKey = `${sourceId}:${entityId}:${lastChanged}:${contextId}`;
    const cached = this.#logbookCache.get(cacheKey, nowMs);
    if (cached) return cached;

    const existingInFlight = this.#logbookInFlight.get(cacheKey);
    if (existingInFlight) return existingInFlight;

    const failKey = `${sourceId}:${entityId}`;
    const failedUntil = this.#logbookFailedUntil.get(failKey);
    if (failedUntil !== undefined) {
      if (nowMs < failedUntil) return [];
      this.#logbookFailedUntil.delete(failKey);
    }

    const centerMs = Date.parse(lastChanged);
    if (!Number.isFinite(centerMs)) return [];

    const run = (async (): Promise<HaLogbookEntry[]> => {
      const row = await this.#loadConnection(connectionId);
      if (row?.status !== 'active') return [];

      const startTime = new Date(centerMs - LOGBOOK_PAD_MS).toISOString();
      const endTime = new Date(centerMs + LOGBOOK_PAD_MS).toISOString();

      const recordFailure = () => {
        const failNow = this.services.clock().getTime();
        if (this.#logbookFailedUntil.size >= LOGBOOK_FAILURE_MAX) {
          const oldest = this.#logbookFailedUntil.keys().next().value;
          if (oldest !== undefined) this.#logbookFailedUntil.delete(oldest);
        }
        this.#logbookFailedUntil.set(failKey, failNow + this.#logbookFailureBackoffMs);
      };

      let res: Awaited<ReturnType<ReturnType<typeof haLivePoolFor>['call']>>;
      try {
        res = await haLivePoolFor(this.services).call(
          row,
          'logbook/get_events',
          {
            start_time: startTime,
            end_time: endTime,
            context_id: contextId,
          },
          5_000,
        );
      } catch {
        recordFailure();
        return [];
      }
      if (!res.success || !Array.isArray(res.result)) {
        recordFailure();
        return [];
      }
      this.#logbookFailedUntil.delete(failKey);
      const entries = (res.result as HaLogbookEntry[]).filter(
        (e) => typeof e?.entity_id === 'string' && e.entity_id.trim() === entityId,
      );
      const finishMs = this.services.clock().getTime();
      const clockAheadMs = haLivePoolFor(this.services).health(connectionId)?.clockAheadMs ?? null;
      const haNowMs = clockAheadMs !== null ? finishMs + clockAheadMs : finishMs;
      // Home Assistant's recorder writes every few seconds: judge age on Home Assistant's own clock
      // (using the live pool's clock offset) so clock skew never prematurely caches an empty reply.
      if (entries.length > 0 || haNowMs - centerMs >= this.#logbookEmptyFreshMs) {
        this.#logbookCache.set(cacheKey, entries, finishMs);
      }
      return entries;
    })();

    this.#logbookInFlight.set(cacheKey, run);
    try {
      return await run;
    } finally {
      if (this.#logbookInFlight.get(cacheKey) === run) {
        this.#logbookInFlight.delete(cacheKey);
      }
    }
  }

  /** Fetches a fresh camera still via Home Assistant's `/api/camera_proxy/<entity_id>`. */
  async still(
    sourceId: string,
    lookup: {
      connectionId: string | null;
      externalId: string;
      deviceExternalId: string | null;
      entityId: string | null;
    },
  ): Promise<EngineCameraStill | null> {
    const entityId = lookup.entityId;
    if (!entityId || !HA_CAMERA_ENTITY_RE.test(entityId)) return null;
    const rt = this.#sources.get(sourceId);
    if (rt && !rt.answering) return null;
    const connectionId = lookup.connectionId ?? rt?.connectionId ?? null;
    if (!connectionId) return null;
    const row = await this.#loadConnection(connectionId);
    if (row?.catalogId !== 'homeassistant' || row.status !== 'active') return null;
    const fetcher = this.callbacks.stillFetcher ?? fetchHaCameraProxy;
    try {
      return await fetcher(this.services, row, entityId);
    } catch {
      return null;
    }
  }

  /** Executes a control command via `call_service` on the shared socket, returning structured error codes. */
  async act(req: EngineActionRequest): Promise<EngineActionResult> {
    try {
      if (!req.connectionId || !req.entityId) {
        return { outcome: 'failed', haContextId: null, errorCode: 'no_entity', detail: null };
      }
      const rt = this.#sources.get(req.sourceId);
      if (rt && !rt.answering) {
        return { outcome: 'failed', haContextId: null, errorCode: 'not_answering', detail: null };
      }

      const row = await this.#loadConnection(req.connectionId);
      const writable = assertHaWritable(row, req.expectedCallTarget ?? undefined);

      const rawState = rt?.states.get(req.entityId) ?? null;
      const sourceUnit: HouseTempUnit = req.sourceTempUnit ?? rt?.temperatureUnit ?? 'C';
      const houseUnit: HouseTempUnit = req.houseTempUnit ?? sourceUnit;

      const planned = planHouseHaCall({
        entityId: req.entityId,
        capabilityKind: req.capabilityKind,
        doorKind: req.doorKind,
        name: req.name,
        state: rawState ? { s: rawState.s, a: rawState.a } : null,
        action: req.action,
        deviceClimateLimits: req.deviceClimateLimits ?? null,
        houseClimateLimits: req.houseClimateLimits ?? null,
        isOwner: req.isOwner ?? false,
        targetTemperatureUnit: houseUnit,
        temperatureUnit: sourceUnit,
        entityCategory: req.capabilityMeta?.entityCategory,
        haPlatform: req.capabilityMeta?.haPlatform,
        mediaSources: req.capabilityMeta?.mediaSources,
      });

      const res = await haLivePoolFor(this.services).callService(
        writable,
        planned.domain,
        planned.service,
        planned.data,
      );
      if (res.ok) {
        return { outcome: 'done', haContextId: res.contextId, errorCode: null, detail: null };
      }
      if (res.code === 'not_sent' || res.code === 'unreachable') {
        return {
          outcome: 'failed',
          haContextId: null,
          errorCode: 'not_reached',
          detail: null,
        };
      }
      if (res.code === 'target_changed') {
        return {
          outcome: 'failed',
          haContextId: null,
          errorCode: 'target_changed',
          detail: null,
        };
      }
      if (res.code === 'timeout' || res.code === 'closed') {
        return {
          outcome: 'not_confirmed',
          haContextId: null,
          errorCode: 'not_confirmed',
          detail: null,
        };
      }
      return {
        outcome: 'failed',
        haContextId: null,
        errorCode: 'refused',
        detail: res.message ? res.message.slice(0, 300) : null,
      };
    } catch (err) {
      return {
        outcome: 'failed',
        haContextId: null,
        errorCode: houseActionErrorCodeOf(err),
        detail: null,
      };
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
      const retryIds = [...rt.pendingRetryEntities];
      rt.pendingRetryEntities.clear();
      if (retryIds.length > 0) this.retryExclusions(rt.sourceId, retryIds);
      this.callbacks.onRegistryChanged?.(rt.sourceId);
    }, this.#debounceMs);
    rt.debounceTimer.unref?.();
  }

  close(): void {
    for (const sourceId of [...this.#sources.keys()]) this.detachSource(sourceId);
    this.#logbookCache.clear();
    this.#logbookInFlight.clear();
    this.#logbookFailedUntil.clear();
  }
}
