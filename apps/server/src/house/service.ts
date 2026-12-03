/**
 * Central coordinator for Whombat House on one server instance (`houseServiceFor(services)`):
 * - owns the Home Assistant bridge engine and the read-only Victron engine;
 * - subscribes to connection lifecycle events so removed or disabled HA/Victron connections immediately
 *   mark their sources not answering and refresh House;
 * - tracks per-session watched rooms (`house.watch`), attaching/detaching per-room HA subscriptions
 *   on the shared live socket without disturbing triggers or base subscriptions, and guarding against
 *   sessions closing mid-watch;
 * - shares ONE snapshot load per update trigger across all subscribed sessions, emitting compact
 *   diffed `house.update` frames (~1 frame/sec, well under 64 KiB) and `house.reset` frames on
 *   `house:<burrowId>`;
 * - triggers debounced registry syncs via a registered sync handler.
 */
import { randomBytes } from 'node:crypto';
import {
  classifyCapability,
  type HouseOverview,
  type HouseSnapshot,
  type HouseSummaryLine,
  type HouseViewer,
  type HouseWatchedRoomUpdate,
  projectOverview,
  projectRoomScreenLiveSection,
  projectWatchedRoom,
  type RealtimeEventOf,
  topics,
  utf8ByteLength,
} from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import { onConnectionLifecycle } from '../connections/lifecycle';
import {
  catalogConnections,
  houseCapabilities,
  houseDevices,
  houseForYou,
  houseRooms,
  houseScenes,
  houseSources,
  houses,
} from '../db/schema/index';
import type { Services } from '../services';
import type { EngineHealth, HouseEngine } from './engine';
import { type ExcludedEntityRecord, HomeAssistantBridgeEngine } from './ha-bridge';
import { VictronHouseEngine, type VictronReader } from './victron-engine';

/** Minimum interval between live `house.update` frames per burrow / session (~1 frame/sec). */
export const HOUSE_FRAME_THROTTLE_MS = 1_000;
/** Soft byte budget for a live `house.update` frame (safely below the 64 KiB session frame limit). */
const HOUSE_LIVE_FRAME_MAX_BYTES = 52 * 1024;

interface WatchEntry {
  burrowId: string;
  roomId: string;
}

interface SubFrameState {
  burrowId: string;
  revision: number;
  watchedRoomId: string | null;
  watchedDeviceHashes: Map<string, string>;
  watchedSourcesHash: string | null;
  doorsHash: string | null;
  technicalHash: string | null;
  sourcesHash: string | null;
}

export type HouseLiveFrameTarget = string | { sessionKey?: string; subKey: string };

const READING_CAPABILITY_KINDS = new Set(['sensor', 'binary', 'energy', 'camera']);

/**
 * Decides whether a Home Assistant capability joins House's always-on base subscription set.
 * Classifies each capability the same way `snapshot.ts` does so contact sensors only subscribe
 * their contact entities (not battery, voltage, or link quality) while doors, contacts, and
 * controls on owner-marked door devices stay subscribed from startup.
 */
export function isBaseHouseCapability(params: {
  cap: Pick<typeof houseCapabilities.$inferSelect, 'id' | 'kind' | 'name' | 'entityId' | 'readOnly' | 'meta'>;
  dev: Pick<
    typeof houseDevices.$inferSelect,
    'id' | 'engine' | 'placement' | 'deviceClass' | 'ownerSetClass'
  >;
  sourceReadOnly: boolean;
  roomName: string | null;
  insideSensorSet: ReadonlySet<string>;
  forYouDeviceIds: ReadonlySet<string>;
  sceneCapIds: ReadonlySet<string>;
}): boolean {
  const { cap, dev, sourceReadOnly, roomName, insideSensorSet, forYouDeviceIds, sceneCapIds } = params;
  const classification = classifyCapability({
    kind: cap.kind,
    engine: dev.engine,
    placement: dev.placement,
    deviceClass: dev.deviceClass,
    ownerSetClass: dev.ownerSetClass,
    entityDeviceClass: cap.meta.deviceClass,
    haDomain: cap.meta.haDomain,
    name: cap.name,
    entityId: cap.entityId,
    roomName,
    readOnly: cap.readOnly || sourceReadOnly,
    needsCode: cap.meta.needsCode,
  });
  const isOwnerMarkedDoorControl =
    dev.ownerSetClass && dev.deviceClass === 'door' && !READING_CAPABILITY_KINDS.has(cap.kind);

  return (
    cap.kind === 'light' ||
    cap.kind === 'lock' ||
    cap.kind === 'alarm' ||
    classification.doorKind !== null ||
    classification.isContact ||
    isOwnerMarkedDoorControl ||
    dev.placement === 'technical' ||
    insideSensorSet.has(cap.id) ||
    forYouDeviceIds.has(dev.id) ||
    sceneCapIds.has(cap.id) ||
    cap.kind === 'climate' ||
    (cap.kind === 'sensor' && (cap.meta.deviceClass === 'temperature' || cap.meta.deviceClass === 'humidity'))
  );
}

export interface PreparedLiveFrame {
  event: RealtimeEventOf<'house.update'>;
  /** Advances session sequence, throttle timestamp, and diff baselines once the frame is accepted for send. */
  commit: () => void;
}

export type SnapshotLoader = (
  services: Services,
  burrowId: string,
  options?: {
    resolveCausesForRoomId?: string | null;
    resolveCausesForRoomIds?: readonly string[];
  },
) => Promise<HouseSnapshot | null>;

export class HouseService {
  /** Fresh id per server start so clients clear their live version store across clock-behind restarts. */
  readonly serverStartId: string = `srv_${randomBytes(6).toString('base64url')}`;
  readonly ha: HomeAssistantBridgeEngine;
  readonly victron: VictronHouseEngine;

  /** sessionKey → currently watched room. */
  readonly #watches = new Map<string, WatchEntry>();
  /** sessionKey → active subscription keys belonging to that session. */
  readonly #sessionSubs = new Map<string, Set<string>>();
  /** subKey → owning sessionKey (for cleanup). */
  readonly #subSession = new Map<string, string>();
  /** burrowId → monotonic per-house live version (seeded from clock so restarts never move backwards). */
  readonly #liveVersions = new Map<string, number>();
  /** burrowId → throttle state for emitting live `house.update` notifications onto the bus. */
  readonly #emitState = new Map<
    string,
    { lastSentAt: number; timer: NodeJS.Timeout | null; pending: boolean }
  >();
  /** subKey → timestamp when the last delivered `house.update` frame STARTED (per-subscription throttle). */
  readonly #subLastFrame = new Map<string, number>();
  /** subKey → per-subscription monotonic sequence number (starts at 1 only when `house` is new to the sub). */
  readonly #subSeq = new Map<string, number>();
  /** subKey → trailing timer scheduled when an update arrived inside the per-subscription throttle window. */
  readonly #subTrailingTimers = new Map<string, { timer: NodeJS.Timeout; burrowId: string }>();
  /** subKey → digests of last delivered sections for compact live frames. */
  readonly #subFrameState = new Map<string, SubFrameState>();
  /** Trigger event object → shared snapshot load promise (one DB read per update trigger across all sessions). */
  readonly #triggerSnapshots = new WeakMap<object, Promise<HouseSnapshot | null>>();
  /** In-memory sourceId → burrowId cache so live HA state updates need zero DB queries to schedule frames. */
  readonly #sourceBurrows = new Map<string, string>();
  /** Sources whose connection is currently missing or inactive so re-enabling/re-attaching triggers a sync. */
  readonly #disconnectedSources = new Set<string>();
  readonly #frameThrottleMs: number;

  #syncHandler: ((sourceId: string) => Promise<void>) | null = null;
  #cancelSyncRetry: ((sourceId: string) => void) | null = null;
  #saveExclusions: ((sourceId: string, excluded: ExcludedEntityRecord[]) => Promise<void>) | null = null;
  #snapshotLoader: SnapshotLoader | null = null;
  #stopConnLifecycle: (() => void) | null = null;
  #closed = false;

  constructor(
    private readonly services: Services,
    options: {
      debounceMs?: number;
      frameThrottleMs?: number;
      splitGraceMs?: number;
      exclusionRetryMs?: number;
      victronReader?: VictronReader;
      onStateChanged?: (sourceId: string) => void;
    } = {},
  ) {
    this.#frameThrottleMs = options.frameThrottleMs ?? HOUSE_FRAME_THROTTLE_MS;
    this.ha = new HomeAssistantBridgeEngine(services, {
      debounceMs: options.debounceMs,
      splitGraceMs: options.splitGraceMs,
      exclusionRetryMs: options.exclusionRetryMs,
      onStateChanged: (sourceId) => {
        options.onStateChanged?.(sourceId);
        void this.#onSourceStateChanged(sourceId).catch(() => undefined);
      },
      onRegistryChanged: (sourceId) => {
        this.#triggerSync(sourceId);
      },
      onHealthChanged: (sourceId) => {
        void this.#onSourceStateChanged(sourceId).catch(() => undefined);
      },
      onExclusionsChanged: (sourceId, excluded) => {
        if (this.#closed || !this.#saveExclusions) return;
        void this.#saveExclusions(sourceId, excluded).catch((err) => {
          this.services.log.warn(
            { sourceId, err: err instanceof Error ? err.message : String(err) },
            'house excluded entities persist failed',
          );
        });
      },
    });
    this.victron = new VictronHouseEngine(services, options.victronReader);

    this.#stopConnLifecycle = onConnectionLifecycle(services, (event) => {
      if (event.type === 'tiers' || this.#closed) return;
      void this.#onConnectionLifecycle(event.type, event.connectionId).catch((err) => {
        this.services.log.warn(
          { connectionId: event.connectionId, err: err instanceof Error ? err.message : String(err) },
          'house connection lifecycle handler failed',
        );
      });
    });
  }

  /** Registers the commit-pipeline sync handler, retry canceller, exclusion saver, and snapshot builder. */
  bind(hooks: {
    syncSource: (sourceId: string) => Promise<void>;
    cancelSyncRetry?: (sourceId: string) => void;
    saveExclusions?: (sourceId: string, excluded: ExcludedEntityRecord[]) => Promise<void>;
    loadSnapshot: SnapshotLoader;
  }): void {
    this.#syncHandler = hooks.syncSource;
    this.#cancelSyncRetry = hooks.cancelSyncRetry ?? null;
    this.#saveExclusions = hooks.saveExclusions ?? null;
    this.#snapshotLoader = hooks.loadSnapshot;
  }

  #triggerSync(sourceId: string): void {
    if (this.#closed || !this.#syncHandler) return;
    void this.#syncHandler(sourceId).catch((err) => {
      this.services.log.warn(
        { sourceId, err: err instanceof Error ? err.message : String(err) },
        'house registry sync failed',
      );
    });
  }

  engineFor(kind: string): HouseEngine | null {
    if (kind === 'homeassistant') return this.ha;
    if (kind === 'victron') return this.victron;
    return null;
  }

  async #onConnectionLifecycle(type: 'removed' | 'credential', connectionId: string): Promise<void> {
    if (this.#closed) return;
    // Check both DB and in-memory engines because ON DELETE SET NULL may already have cleared `connection_id`.
    const haTracked = this.ha.sourcesByConnectionId(connectionId);
    const vicTracked = this.victron.sourcesByConnectionId(connectionId);
    const trackedIds = [...new Set([...haTracked, ...vicTracked])];

    const dbRowsByConn = await this.services.db
      .select()
      .from(houseSources)
      .where(eq(houseSources.connectionId, connectionId));
    const dbRowsByTracked =
      trackedIds.length > 0
        ? await this.services.db.select().from(houseSources).where(inArray(houseSources.id, trackedIds))
        : [];

    const affected = new Map<string, (typeof dbRowsByConn)[number]>();
    for (const r of [...dbRowsByConn, ...dbRowsByTracked]) affected.set(r.id, r);
    if (affected.size === 0 && trackedIds.length === 0) return;

    let active = false;
    if (type !== 'removed') {
      const [conn] = await this.services.db
        .select({ status: catalogConnections.status })
        .from(catalogConnections)
        .where(eq(catalogConnections.id, connectionId));
      active = conn?.status === 'active';
    }

    if (!active) {
      for (const sid of trackedIds) {
        this.#disconnectedSources.add(sid);
        this.#cancelSyncRetry?.(sid);
      }
      for (const sid of haTracked) this.ha.markDisconnected(sid);
      for (const sid of vicTracked) this.victron.markDisconnected(sid);
      for (const src of affected.values()) {
        this.#disconnectedSources.add(src.id);
        this.#cancelSyncRetry?.(src.id);
        if (src.engine === 'homeassistant') {
          this.ha.markDisconnected(src.id, src.name, src.connectionId);
        } else if (src.engine === 'victron') {
          this.victron.markDisconnected(src.id, src.name, src.connectionId);
        }
      }
    }

    const burrows = new Set([...affected.values()].map((s) => s.burrowId));
    for (const burrowId of burrows) {
      await this.refreshBurrow(burrowId);
      this.scheduleUpdate(burrowId);
    }
  }

  /** Attaches all active sources for a burrow and refreshes base + watched-room subscriptions. */
  async refreshBurrow(burrowId: string): Promise<void> {
    if (this.#closed) return;
    const [house] = await this.services.db.select().from(houses).where(eq(houses.burrowId, burrowId));
    if (!house) {
      await this.detachBurrowSources(burrowId);
      return;
    }

    const sources = await this.services.db
      .select()
      .from(houseSources)
      .where(and(eq(houseSources.houseId, house.id), eq(houseSources.enabled, true)));

    const devices = await this.services.db
      .select()
      .from(houseDevices)
      .where(eq(houseDevices.houseId, house.id));
    const roomRows = await this.services.db
      .select({ id: houseRooms.id, name: houseRooms.name })
      .from(houseRooms)
      .where(eq(houseRooms.houseId, house.id));
    const caps = await this.services.db
      .select()
      .from(houseCapabilities)
      .where(eq(houseCapabilities.houseId, house.id));
    const forYouRows = await this.services.db
      .select()
      .from(houseForYou)
      .where(eq(houseForYou.houseId, house.id));
    const sceneRows = await this.services.db
      .select({ actions: houseScenes.actions })
      .from(houseScenes)
      .where(eq(houseScenes.houseId, house.id));

    const forYouDeviceIds = new Set<string>();
    for (const fy of forYouRows) {
      for (const tile of fy.tiles) {
        if (tile.kind === 'device' || tile.kind === 'door') forYouDeviceIds.add(tile.deviceId);
      }
    }
    const sceneCapIds = new Set<string>();
    for (const scene of sceneRows) {
      for (const item of scene.actions) sceneCapIds.add(item.capabilityId);
    }
    const insideSensorSet = new Set(house.insideSensorIds);
    const deviceById = new Map(devices.map((d) => [d.id, d]));
    const roomNameById = new Map(roomRows.map((r) => [r.id, r.name]));

    // Watched rooms for this burrow.
    const watchedRoomIds = new Set<string>();
    for (const w of this.#watches.values()) {
      if (w.burrowId === burrowId) watchedRoomIds.add(w.roomId);
    }

    for (const src of sources) {
      this.#sourceBurrows.set(src.id, burrowId);
      if (src.engine === 'homeassistant') {
        if (!src.connectionId) {
          this.#disconnectedSources.add(src.id);
          this.#cancelSyncRetry?.(src.id);
          this.ha.markDisconnected(src.id, src.name, null);
          continue;
        }
        const [conn] = await this.services.db
          .select()
          .from(catalogConnections)
          .where(eq(catalogConnections.id, src.connectionId));
        if (conn?.status !== 'active') {
          this.#disconnectedSources.add(src.id);
          this.#cancelSyncRetry?.(src.id);
          this.ha.markDisconnected(src.id, src.name, src.connectionId);
          continue;
        }
        const wasDisconnected = this.#disconnectedSources.delete(src.id);
        this.ha.attachSource(src.id, conn, src.name, {
          weatherEntityId: src.weatherEntityId,
          temperatureUnit: src.temperatureUnit,
          excludedEntities: src.excludedEntities,
        });

        // Compute base subscription entities: lights, room summary temps/humidity, doors + contacts,
        // Technical entities, inside sensors, For you device entities, and HA weather fallback.
        const baseEntities: string[] = [];
        const roomEntityMap = new Map<string, string[]>();
        const weatherEid = this.ha.weatherEntityIdOf(src.id) ?? src.weatherEntityId;
        if (weatherEid) baseEntities.push(weatherEid);

        for (const cap of caps) {
          if (cap.sourceId !== src.id || !cap.entityId) continue;
          const dev = deviceById.get(cap.deviceId);
          if (!dev || dev.hidden || dev.goneAt) continue;

          const roomName = dev.roomId ? (roomNameById.get(dev.roomId) ?? null) : null;
          if (
            isBaseHouseCapability({
              cap,
              dev,
              sourceReadOnly: src.readOnly,
              roomName,
              insideSensorSet,
              forYouDeviceIds,
              sceneCapIds,
            })
          ) {
            baseEntities.push(cap.entityId);
          }

          if (dev.placement === 'room' && dev.roomId && watchedRoomIds.has(dev.roomId)) {
            const list = roomEntityMap.get(dev.roomId) ?? [];
            list.push(cap.entityId);
            roomEntityMap.set(dev.roomId, list);
          }
        }

        this.ha.setBaseEntities(src.id, conn, baseEntities);

        // Sync watched room subscriptions independently.
        for (const roomId of watchedRoomIds) {
          const entities = roomEntityMap.get(roomId) ?? [];
          if (entities.length > 0) this.ha.watchRoom(src.id, conn, roomId, entities);
          else this.ha.unwatchRoom(src.id, roomId);
        }

        if (wasDisconnected) this.#triggerSync(src.id);
      } else if (src.engine === 'victron') {
        if (!src.connectionId) {
          this.#disconnectedSources.add(src.id);
          this.#cancelSyncRetry?.(src.id);
          this.victron.markDisconnected(src.id, src.name, null);
          continue;
        }
        const [conn] = await this.services.db
          .select({ status: catalogConnections.status })
          .from(catalogConnections)
          .where(eq(catalogConnections.id, src.connectionId));
        if (conn?.status !== 'active') {
          this.#disconnectedSources.add(src.id);
          this.#cancelSyncRetry?.(src.id);
          this.victron.markDisconnected(src.id, src.name, src.connectionId);
          continue;
        }
        const wasDisconnected = this.#disconnectedSources.delete(src.id);
        void this.victron.refresh(src.id, src.connectionId);
        if (wasDisconnected) this.#triggerSync(src.id);
      }
    }
  }

  /** Detaches all HA/Victron runtime subscriptions for sources belonging to a removed house. */
  async detachBurrowSources(burrowId: string): Promise<void> {
    const sources = await this.services.db
      .select({ id: houseSources.id, engine: houseSources.engine })
      .from(houseSources)
      .where(eq(houseSources.burrowId, burrowId));
    for (const s of sources) {
      this.#sourceBurrows.delete(s.id);
      this.#disconnectedSources.delete(s.id);
      this.#cancelSyncRetry?.(s.id);
      if (s.engine === 'homeassistant') this.ha.detachSource(s.id);
      else if (s.engine === 'victron') this.victron.detachSource(s.id);
    }
  }

  /**
   * Allocates the next monotonic live version for `burrowId`, starting from the wall clock * 100 so versions
   * strictly increase across both rapid snapshots and server restarts.
   */
  nextLiveVersion(burrowId: string): number {
    const prev = this.#liveVersions.get(burrowId) ?? 0;
    const clockBase = Math.max(1, Math.floor(this.services.clock().getTime()) * 100);
    const next = Math.max(prev + 1, clockBase);
    this.#liveVersions.set(burrowId, next);
    return next;
  }

  /** Associates a subscription key with its owning session without resetting sequence or diff state. */
  trackSubscription(subKey: string, sessionKey?: string): void {
    if (!sessionKey) return;
    let set = this.#sessionSubs.get(sessionKey);
    if (!set) {
      set = new Set();
      this.#sessionSubs.set(sessionKey, set);
    }
    set.add(subKey);
    this.#subSession.set(subKey, sessionKey);
  }

  /**
   * Restarts per-subscription House sequence numbering at 1 when the `house:` topic is newly granted to
   * that subscription, and clears overview diff baselines while keeping any watched-room baseline intact.
   * Any pending trailing timer is rescheduled immediately instead of dropped.
   */
  resetSubscription(subKey: string, sessionKey?: string): void {
    this.trackSubscription(subKey, sessionKey);
    this.#subSeq.delete(subKey);
    this.#subLastFrame.delete(subKey);
    this.#clearSubTrailingTimer(subKey, { schedule: true });
    const prev = this.#subFrameState.get(subKey);
    if (prev) {
      prev.doorsHash = null;
      prev.technicalHash = null;
      prev.sourcesHash = null;
    }
  }

  /** Clears all per-subscription sequence, throttle, timer, and diff state when a subscription closes or drops `house:`. */
  clearSubscription(subKey: string): void {
    this.#subSeq.delete(subKey);
    this.#subLastFrame.delete(subKey);
    this.#clearSubTrailingTimer(subKey, { schedule: false });
    this.#subFrameState.delete(subKey);
    const sessionKey = this.#subSession.get(subKey);
    if (sessionKey) {
      this.#subSession.delete(subKey);
      const set = this.#sessionSubs.get(sessionKey);
      if (set) {
        set.delete(subKey);
        if (set.size === 0) this.#sessionSubs.delete(sessionKey);
      }
    }
  }

  #clearSubTrailingTimer(subKey: string, opts?: { schedule?: boolean }): void {
    const entry = this.#subTrailingTimers.get(subKey);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.#subTrailingTimers.delete(subKey);
    if (opts?.schedule && !this.#closed) {
      this.scheduleUpdate(entry.burrowId);
    }
  }

  #scheduleSubTrailing(subKey: string, burrowId: string, delayMs: number): void {
    if (this.#closed || this.#subTrailingTimers.has(subKey)) return;
    const timer = setTimeout(() => {
      this.#subTrailingTimers.delete(subKey);
      if (!this.#closed) this.scheduleUpdate(burrowId);
    }, delayMs);
    timer.unref?.();
    this.#subTrailingTimers.set(subKey, { timer, burrowId });
  }

  #subKeysForSession(sessionKey: string): string[] {
    const out = new Set<string>(this.#sessionSubs.get(sessionKey) ?? []);
    if (
      this.#subSeq.has(sessionKey) ||
      this.#subLastFrame.has(sessionKey) ||
      this.#subTrailingTimers.has(sessionKey) ||
      this.#subFrameState.has(sessionKey)
    ) {
      out.add(sessionKey);
    }
    return [...out];
  }

  /**
   * Updates which room a session currently watches (`house.watch`), guarding against mid-watch disconnects.
   * When starting to watch a room (new watch, room switch, or re-watch after a reconnect), clears the
   * watched-room diff baseline and schedules an immediate update so the first frame carries every visible
   * device of that room (over multiple frames if the size cap needs it).
   */
  async setWatch(
    sessionKey: string,
    burrowId: string,
    roomId: string | null,
    opts?: { isClosed?: () => boolean },
  ): Promise<void> {
    if (this.#closed || opts?.isClosed?.()) {
      this.clearSession(sessionKey);
      return;
    }
    const prev = this.#watches.get(sessionKey);
    if (!roomId) {
      this.#clearWatchedBaseline(sessionKey);
      this.#watches.delete(sessionKey);
      if (prev) {
        const stillWatched = [...this.#watches.values()].some(
          (w) => w.burrowId === prev.burrowId && w.roomId === prev.roomId,
        );
        if (!stillWatched) await this.#unwatchRoomInBurrow(prev.burrowId, prev.roomId);
      }
      return;
    }

    this.#watches.set(sessionKey, { burrowId, roomId });
    // Clear watched-room baseline and per-subscription throttle so the immediate first frame carries the whole room.
    this.#clearWatchedBaseline(sessionKey);
    for (const subKey of this.#subKeysForSession(sessionKey)) {
      this.#subLastFrame.delete(subKey);
      this.#clearSubTrailingTimer(subKey, { schedule: false });
    }

    // Release previous room subscription if no remaining session watches it.
    if (prev && (prev.burrowId !== burrowId || prev.roomId !== roomId)) {
      const stillWatched = [...this.#watches.values()].some(
        (w) => w.burrowId === prev.burrowId && w.roomId === prev.roomId,
      );
      if (!stillWatched) await this.#unwatchRoomInBurrow(prev.burrowId, prev.roomId);
    }

    if (this.#closed || opts?.isClosed?.()) {
      this.clearSession(sessionKey);
      return;
    }
    await this.#watchRoomInBurrow(burrowId, roomId);
    if (this.#closed || opts?.isClosed?.()) {
      this.clearSession(sessionKey);
      return;
    }
    const active = this.#watches.get(sessionKey);
    if (!active || active.burrowId !== burrowId || active.roomId !== roomId) return;
    this.scheduleUpdate(burrowId, { immediate: true });
  }

  #clearWatchedBaseline(sessionKey: string): void {
    for (const subKey of this.#subKeysForSession(sessionKey)) {
      const state = this.#subFrameState.get(subKey);
      if (state) {
        state.watchedRoomId = null;
        state.watchedDeviceHashes = new Map();
        state.watchedSourcesHash = null;
      }
    }
  }

  /**
   * Clears only a session's watched room (leaving its subscription sequences, throttle state, and overview
   * baselines intact). Used when a watched room or house is gone.
   */
  clearWatch(sessionKey: string): void {
    this.#clearWatchedBaseline(sessionKey);
    const prev = this.#watches.get(sessionKey);
    if (!prev) return;
    this.#watches.delete(sessionKey);
    const stillWatched = [...this.#watches.values()].some(
      (w) => w.burrowId === prev.burrowId && w.roomId === prev.roomId,
    );
    if (!stillWatched) {
      void this.#unwatchRoomInBurrow(prev.burrowId, prev.roomId).catch(() => undefined);
    }
  }

  /** Clears a disconnecting session's watched room and every subscription belonging to it. */
  clearSession(sessionKey: string): void {
    for (const subKey of this.#subKeysForSession(sessionKey)) {
      this.clearSubscription(subKey);
    }
    this.#sessionSubs.delete(sessionKey);
    this.clearWatch(sessionKey);
  }

  watchedRoomFor(sessionKey: string | undefined, burrowId: string): string | null {
    if (!sessionKey) return null;
    const entry = this.#watches.get(sessionKey);
    return entry && entry.burrowId === burrowId ? entry.roomId : null;
  }

  #isRoomWatched(burrowId: string, roomId: string): boolean {
    if (this.#closed) return false;
    for (const w of this.#watches.values()) {
      if (w.burrowId === burrowId && w.roomId === roomId) return true;
    }
    return false;
  }

  async #watchRoomInBurrow(burrowId: string, roomId: string): Promise<void> {
    if (!this.#isRoomWatched(burrowId, roomId)) return;
    const [house] = await this.services.db
      .select({ id: houses.id })
      .from(houses)
      .where(eq(houses.burrowId, burrowId));
    if (!house || !this.#isRoomWatched(burrowId, roomId)) return;
    const sources = await this.services.db
      .select()
      .from(houseSources)
      .where(
        and(
          eq(houseSources.houseId, house.id),
          eq(houseSources.engine, 'homeassistant'),
          eq(houseSources.enabled, true),
        ),
      );
    if (sources.length === 0 || !this.#isRoomWatched(burrowId, roomId)) return;

    const roomDevices = await this.services.db
      .select()
      .from(houseDevices)
      .where(
        and(
          eq(houseDevices.houseId, house.id),
          eq(houseDevices.placement, 'room'),
          eq(houseDevices.roomId, roomId),
        ),
      );
    const activeIds = new Set(roomDevices.filter((d) => !d.hidden && !d.goneAt).map((d) => d.id));
    if (activeIds.size === 0 || !this.#isRoomWatched(burrowId, roomId)) return;

    const caps = await this.services.db
      .select()
      .from(houseCapabilities)
      .where(eq(houseCapabilities.houseId, house.id));
    if (!this.#isRoomWatched(burrowId, roomId)) return;

    for (const src of sources) {
      if (!src.connectionId) continue;
      const [conn] = await this.services.db
        .select()
        .from(catalogConnections)
        .where(eq(catalogConnections.id, src.connectionId));
      // Final check right before subscribing so a session closing during DB awaits leaves no subscription.
      if (!this.#isRoomWatched(burrowId, roomId)) {
        this.ha.unwatchRoom(src.id, roomId);
        return;
      }
      if (conn?.status !== 'active') continue;
      const entities = caps
        .filter((c) => c.sourceId === src.id && activeIds.has(c.deviceId) && c.entityId)
        .map((c) => c.entityId as string);
      if (entities.length > 0) this.ha.watchRoom(src.id, conn, roomId, entities);
    }
  }

  async #unwatchRoomInBurrow(burrowId: string, roomId: string): Promise<void> {
    const sources = await this.services.db
      .select({ id: houseSources.id })
      .from(houseSources)
      .where(and(eq(houseSources.burrowId, burrowId), eq(houseSources.engine, 'homeassistant')));
    for (const src of sources) {
      this.ha.unwatchRoom(src.id, roomId);
    }
  }

  /** Collects current health for all sources of a house. */
  sourceHealthFor(sourceId: string, engine: string): EngineHealth | null {
    return this.engineFor(engine)?.health(sourceId) ?? null;
  }

  /** Grid power figure from any enabled Victron source in the house. */
  gridPowerFor(sources: readonly { id: string; engine: string }[]): HouseSummaryLine['gridPower'] {
    for (const src of sources) {
      if (src.engine === 'victron') {
        const g = this.victron.gridPower(src.id);
        if (g) return g;
      }
    }
    return null;
  }

  /** Home Assistant weather fallback from any enabled Home Assistant source. */
  haWeatherFor(sources: readonly { id: string; engine: string }[]): HouseSummaryLine['outsideWeather'] {
    for (const src of sources) {
      if (src.engine === 'homeassistant') {
        const w = this.ha.weather(src.id);
        if (w) return w;
      }
    }
    return null;
  }

  /** Emits an ephemeral `house.reset` frame on the `house:<burrowId>` topic when house structure changes. */
  emitReset(burrowId: string, revision: number, houseId: string): void {
    if (this.#closed) return;
    // Bump live version past any pre-reset frame and clear compact diff baselines / throttle windows for this burrow.
    this.nextLiveVersion(burrowId);
    for (const [subKey, state] of this.#subFrameState) {
      if (state.burrowId === burrowId) {
        this.#subFrameState.delete(subKey);
        this.#subLastFrame.delete(subKey);
        this.#clearSubTrailingTimer(subKey, { schedule: false });
      }
    }
    this.services.bus.publish({
      topic: topics.house(burrowId),
      event: { type: 'house.reset', houseId, serverStartId: this.serverStartId, revision },
      eventId: null,
      at: this.services.clock().toISOString(),
      outboxId: 0,
    });
  }

  /**
   * Schedules a throttled ephemeral `house.update` broadcast (~1/sec) with trailing delivery for `burrowId`.
   * Pass `{ immediate: true }` when a session starts watching a room so its whole-room frame goes out at once
   * while other sessions remain guarded by their own per-subscription throttle.
   */
  scheduleUpdate(burrowId: string, opts?: { immediate?: boolean }): void {
    if (this.#closed) return;
    const now = this.services.clock().getTime();
    let st = this.#emitState.get(burrowId);
    if (!st) {
      st = { lastSentAt: 0, timer: null, pending: false };
      this.#emitState.set(burrowId, st);
    }
    if (opts?.immediate) {
      if (st.timer) {
        clearTimeout(st.timer);
        st.timer = null;
      }
      st.lastSentAt = now;
      st.pending = false;
      this.#publishUpdateTrigger(burrowId);
      return;
    }
    const elapsed = now - st.lastSentAt;
    if (elapsed >= this.#frameThrottleMs && !st.timer) {
      st.lastSentAt = now;
      st.pending = false;
      this.#publishUpdateTrigger(burrowId);
      return;
    }
    st.pending = true;
    if (!st.timer) {
      const wait = Math.max(1, this.#frameThrottleMs - elapsed);
      st.timer = setTimeout(() => {
        if (!st) return;
        st.timer = null;
        if (!this.#closed && st.pending) {
          st.lastSentAt = this.services.clock().getTime();
          st.pending = false;
          this.#publishUpdateTrigger(burrowId);
        }
      }, wait);
      st.timer.unref?.();
    }
  }

  #publishUpdateTrigger(burrowId: string): void {
    // Placeholder event on the bus: `SessionEventLog` passes this exact event object to `prepareLiveFrame`
    // so every subscribed session shares ONE snapshot load and projects its own compact frame.
    const empty: RealtimeEventOf<'house.update'> = {
      type: 'house.update',
      houseId: 'hse_000000000000',
      serverStartId: this.serverStartId,
      seq: 1,
      revision: 1,
      liveVersion: 1,
      summary: {
        lightsOn: 0,
        lightsTotal: 0,
        insideTemp: null,
        outsideWeather: null,
        gridPower: null,
        needsLookCount: null,
      },
      rooms: [],
    };
    this.services.bus.publish({
      topic: topics.house(burrowId),
      event: empty,
      eventId: null,
      at: this.services.clock().toISOString(),
      outboxId: 0,
    });
  }

  #loadSharedSnapshot(
    burrowId: string,
    watchedRoomId: string | null,
    triggerEvent?: object,
  ): Promise<HouseSnapshot | null> {
    if (!this.#snapshotLoader) return Promise.resolve(null);
    if (triggerEvent) {
      let cached = this.#triggerSnapshots.get(triggerEvent);
      if (!cached) {
        const allWatched = new Set<string>();
        if (watchedRoomId) allWatched.add(watchedRoomId);
        for (const w of this.#watches.values()) {
          if (w.burrowId === burrowId) allWatched.add(w.roomId);
        }
        cached = this.#snapshotLoader(this.services, burrowId, {
          resolveCausesForRoomIds: [...allWatched],
        });
        this.#triggerSnapshots.set(triggerEvent, cached);
      }
      return cached;
    }
    return this.#snapshotLoader(this.services, burrowId, {
      resolveCausesForRoomId: watchedRoomId,
    });
  }

  /**
   * Prepares a compact `house.update` frame for one receiving session without advancing session state.
   * The caller invokes `commit()` only after `subscriber.send` accepts the frame: a dropped frame
   * leaves sequence numbers, throttle timestamps, and diff baselines untouched so nothing is missed.
   *
   * Watched rooms are projected in memory across every visible device (no paging), carrying only
   * devices whose projection changed by id wherever they sit. Any device exceeding the 52 KiB cap
   * stays unrecorded and triggers a trailing follow-up frame once committed.
   */
  async prepareLiveFrame(
    burrowId: string,
    viewer: HouseViewer,
    target?: HouseLiveFrameTarget,
    triggerEvent?: object,
  ): Promise<PreparedLiveFrame | null> {
    if (this.#closed || !this.#snapshotLoader) return null;
    const sessionKey = typeof target === 'string' ? target : target?.sessionKey;
    const subKey = typeof target === 'string' ? target : target?.subKey;
    if (subKey && sessionKey) this.trackSubscription(subKey, sessionKey);

    // Throttle counts from when this update started, not from when it finishes sending.
    const startedAt = this.services.clock().getTime();
    const minSubInterval = Math.floor(this.#frameThrottleMs / 2);
    if (subKey && minSubInterval > 0) {
      const last = this.#subLastFrame.get(subKey) ?? 0;
      const elapsed = startedAt - last;
      if (last > 0 && elapsed < minSubInterval) {
        // Never drop changes inside the throttle window: schedule a trailing frame for when it ends.
        this.#scheduleSubTrailing(subKey, burrowId, Math.max(1, minSubInterval - elapsed));
        return null;
      }
    }

    const watchedRoomId = this.watchedRoomFor(sessionKey, burrowId);
    const snapshot = await this.#loadSharedSnapshot(burrowId, watchedRoomId, triggerEvent);
    if (!snapshot || this.#closed) return null;

    const overview: HouseOverview | null = projectOverview(snapshot, viewer, []);
    if (!overview) return null;

    const rooms = overview.groups.flatMap((g) => g.rooms);
    const prevRaw = subKey ? this.#subFrameState.get(subKey) : undefined;
    const prev =
      prevRaw && prevRaw.burrowId === burrowId && prevRaw.revision === overview.revision
        ? prevRaw
        : undefined;

    const doorsHash = JSON.stringify(overview.doors);
    const technicalHash = JSON.stringify(overview.technical);
    const sourcesHash = JSON.stringify(overview.sourcesNotAnswering);

    const includeDoors = !prev || prev.doorsHash !== doorsHash;
    const includeTechnical = !prev || prev.technicalHash !== technicalHash;
    const includeSources = !prev || prev.sourcesHash !== sourcesHash;

    let watchedRoom: HouseWatchedRoomUpdate | null | undefined;
    let nextWatchedHashes = new Map<string, string>();
    let nextWatchedRoomId: string | null = null;
    let nextWatchedSourcesHash: string | null = null;

    if (watchedRoomId) {
      const watched = projectWatchedRoom(snapshot, watchedRoomId, viewer);
      if (watched) {
        nextWatchedRoomId = watched.room.id;
        nextWatchedHashes = new Map(watched.devices.map((d) => [d.id, JSON.stringify(d)]));
        nextWatchedSourcesHash = JSON.stringify(watched.sourcesNotAnswering);
        const baselineHashes = prev?.watchedRoomId === watched.room.id ? prev.watchedDeviceHashes : undefined;
        const baselineSourcesHash =
          prev?.watchedRoomId === watched.room.id ? prev.watchedSourcesHash : undefined;
        const hasBaseline = baselineHashes !== undefined;
        const changedDevices = hasBaseline
          ? watched.devices.filter((d) => baselineHashes.get(d.id) !== nextWatchedHashes.get(d.id))
          : watched.devices;
        const includeWatchedSources = !hasBaseline || baselineSourcesHash !== nextWatchedSourcesHash;
        watchedRoom = {
          room: watched.room,
          devices: changedDevices,
          ...(includeWatchedSources ? { sourcesNotAnswering: watched.sourcesNotAnswering } : {}),
        };
      } else {
        watchedRoom = null;
      }
    } else if (prev?.watchedRoomId !== null && prev !== undefined) {
      watchedRoom = null;
    }

    const nextSeq = subKey ? (this.#subSeq.get(subKey) ?? 0) + 1 : 1;
    const frame: RealtimeEventOf<'house.update'> = {
      type: 'house.update',
      houseId: overview.houseId,
      serverStartId: overview.serverStartId,
      seq: nextSeq,
      revision: overview.revision,
      liveVersion: overview.liveVersion,
      summary: overview.summary,
      rooms,
      ...(watchedRoom !== undefined ? { watchedRoom } : {}),
      ...(includeDoors ? { doors: overview.doors } : {}),
      ...(includeTechnical ? { technical: overview.technical } : {}),
      ...(includeSources ? { sourcesNotAnswering: overview.sourcesNotAnswering } : {}),
    };

    // Guard total encoded frame size well below the 64 KiB control message limit in one linear pass
    // (never re-encoding the whole frame per removed device). Devices that don't fit stay unrecorded
    // in `nextWatchedHashes` so a trailing follow-up frame carries them.
    let hasDeferred = false;
    let keptCount = 0;
    if (frame.watchedRoom && frame.watchedRoom.devices.length > 0) {
      const candidates = frame.watchedRoom.devices;
      frame.watchedRoom.devices = [];
      let totalBytes = utf8ByteLength(JSON.stringify(frame));
      const kept: typeof candidates = [];
      const priorHashes = prev?.watchedRoomId === nextWatchedRoomId ? prev.watchedDeviceHashes : undefined;
      for (const dev of candidates) {
        const devJson = nextWatchedHashes.get(dev.id) ?? JSON.stringify(dev);
        const addBytes = utf8ByteLength(devJson) + (kept.length > 0 ? 1 : 0);
        if (totalBytes + addBytes <= HOUSE_LIVE_FRAME_MAX_BYTES) {
          kept.push(dev);
          totalBytes += addBytes;
        } else {
          hasDeferred = true;
          const priorHash = priorHashes?.get(dev.id);
          if (priorHash !== undefined) nextWatchedHashes.set(dev.id, priorHash);
          else nextWatchedHashes.delete(dev.id);
        }
      }
      keptCount = kept.length;
      frame.watchedRoom.devices = kept;
    }

    const canMakeProgress = keptCount > 0 || includeDoors || includeTechnical || includeSources;
    let committed = false;
    return {
      event: frame,
      commit: () => {
        if (committed || this.#closed) return;
        committed = true;
        if (subKey) {
          this.#subSeq.set(subKey, nextSeq);
          this.#subLastFrame.set(subKey, startedAt);
          this.#clearSubTrailingTimer(subKey, { schedule: false });
          this.#subFrameState.set(subKey, {
            burrowId,
            revision: overview.revision,
            watchedRoomId: nextWatchedRoomId,
            watchedDeviceHashes: nextWatchedHashes,
            watchedSourcesHash: nextWatchedSourcesHash,
            doorsHash,
            technicalHash,
            sourcesHash,
          });
          if (hasDeferred && canMakeProgress) {
            this.#scheduleSubTrailing(subKey, burrowId, Math.max(1, minSubInterval));
          }
        } else if (hasDeferred && canMakeProgress) {
          this.scheduleUpdate(burrowId);
        }
      },
    };
  }

  /** Convenience helper that prepares and immediately commits one live frame (for direct callers/tests). */
  async projectLiveFrame(
    burrowId: string,
    viewer: HouseViewer,
    target?: HouseLiveFrameTarget,
    triggerEvent?: object,
  ): Promise<RealtimeEventOf<'house.update'> | null> {
    const prepared = await this.prepareLiveFrame(burrowId, viewer, target, triggerEvent);
    if (!prepared) return null;
    prepared.commit();
    return prepared.event;
  }

  /**
   * Prepares a strictly room-scoped `house.update` frame for one room screen's read-only `house` subscription:
   * carries only that room's lights, everyday non-door blinds, room temp/humidity, outside weather, and
   * outages for sources visible on that screen. Doors, locks, alarms, other rooms, Technical, and causes are
   * always omitted (`doors: null`, `technical: null`).
   */
  async prepareRoomScreenLiveFrame(
    screen: {
      burrowId: string;
      roomId: string | null;
      cameraSourceId?: string | null;
    },
    target?: HouseLiveFrameTarget,
    triggerEvent?: object,
  ): Promise<PreparedLiveFrame | null> {
    if (this.#closed || !this.#snapshotLoader) return null;
    const { burrowId, roomId } = screen;
    const sessionKey = typeof target === 'string' ? target : target?.sessionKey;
    const subKey = typeof target === 'string' ? target : target?.subKey;
    if (subKey && sessionKey) this.trackSubscription(subKey, sessionKey);

    const startedAt = this.services.clock().getTime();
    const minSubInterval = Math.floor(this.#frameThrottleMs / 2);
    if (subKey && minSubInterval > 0) {
      const last = this.#subLastFrame.get(subKey) ?? 0;
      const elapsed = startedAt - last;
      if (last > 0 && elapsed < minSubInterval) {
        this.#scheduleSubTrailing(subKey, burrowId, Math.max(1, minSubInterval - elapsed));
        return null;
      }
    }

    const snapshot = await this.#loadSharedSnapshot(burrowId, null, triggerEvent);
    if (!snapshot || this.#closed) return null;

    const extraSources = screen.cameraSourceId ? [screen.cameraSourceId] : [];
    const section = projectRoomScreenLiveSection(snapshot, roomId, extraSources);
    const liveVersion = snapshot.liveVersion ?? this.nextLiveVersion(burrowId);
    const serverStartId = snapshot.serverStartId ?? this.serverStartId;

    const prevRaw = subKey ? this.#subFrameState.get(subKey) : undefined;
    const prev =
      prevRaw && prevRaw.burrowId === burrowId && prevRaw.revision === snapshot.revision
        ? prevRaw
        : undefined;

    const doorsHash = 'null';
    const technicalHash = 'null';
    const sourcesHash = JSON.stringify(section.sourcesNotAnswering);

    const includeDoors = !prev || prev.doorsHash !== doorsHash;
    const includeTechnical = !prev || prev.technicalHash !== technicalHash;
    const includeSources = !prev || prev.sourcesHash !== sourcesHash;

    let watchedRoom: HouseWatchedRoomUpdate | null | undefined;
    let nextWatchedHashes = new Map<string, string>();
    let nextWatchedRoomId: string | null = null;
    let nextWatchedSourcesHash: string | null = null;

    if (section.watchedRoom) {
      nextWatchedRoomId = section.watchedRoom.room.id;
      nextWatchedHashes = new Map(section.watchedRoom.devices.map((d) => [d.id, JSON.stringify(d)]));
      nextWatchedSourcesHash = JSON.stringify(section.watchedRoom.sourcesNotAnswering ?? []);
      const baselineHashes =
        prev?.watchedRoomId === section.watchedRoom.room.id ? prev.watchedDeviceHashes : undefined;
      const baselineSourcesHash =
        prev?.watchedRoomId === section.watchedRoom.room.id ? prev.watchedSourcesHash : undefined;
      const hasBaseline = baselineHashes !== undefined;
      const changedDevices = hasBaseline
        ? section.watchedRoom.devices.filter((d) => baselineHashes.get(d.id) !== nextWatchedHashes.get(d.id))
        : section.watchedRoom.devices;
      const includeWatchedSources = !hasBaseline || baselineSourcesHash !== nextWatchedSourcesHash;
      watchedRoom = {
        room: section.watchedRoom.room,
        devices: changedDevices,
        ...(includeWatchedSources ? { sourcesNotAnswering: section.sourcesNotAnswering } : {}),
      };
    } else if (prev?.watchedRoomId !== null && prev !== undefined) {
      watchedRoom = null;
    }

    const nextSeq = subKey ? (this.#subSeq.get(subKey) ?? 0) + 1 : 1;
    const frame: RealtimeEventOf<'house.update'> = {
      type: 'house.update',
      houseId: snapshot.houseId,
      serverStartId,
      seq: nextSeq,
      revision: snapshot.revision,
      liveVersion,
      summary: section.summary,
      rooms: section.rooms,
      ...(watchedRoom !== undefined ? { watchedRoom } : {}),
      ...(includeDoors ? { doors: null } : {}),
      ...(includeTechnical ? { technical: null } : {}),
      ...(includeSources ? { sourcesNotAnswering: section.sourcesNotAnswering } : {}),
    };

    let hasDeferred = false;
    let keptCount = 0;
    if (frame.watchedRoom && frame.watchedRoom.devices.length > 0) {
      const candidates = frame.watchedRoom.devices;
      frame.watchedRoom.devices = [];
      let totalBytes = utf8ByteLength(JSON.stringify(frame));
      const kept: typeof candidates = [];
      const priorHashes = prev?.watchedRoomId === nextWatchedRoomId ? prev.watchedDeviceHashes : undefined;
      for (const dev of candidates) {
        const devJson = nextWatchedHashes.get(dev.id) ?? JSON.stringify(dev);
        const addBytes = utf8ByteLength(devJson) + (kept.length > 0 ? 1 : 0);
        if (totalBytes + addBytes <= HOUSE_LIVE_FRAME_MAX_BYTES) {
          kept.push(dev);
          totalBytes += addBytes;
        } else {
          hasDeferred = true;
          const priorHash = priorHashes?.get(dev.id);
          if (priorHash !== undefined) nextWatchedHashes.set(dev.id, priorHash);
          else nextWatchedHashes.delete(dev.id);
        }
      }
      keptCount = kept.length;
      frame.watchedRoom.devices = kept;
    }

    const canMakeProgress = keptCount > 0 || includeDoors || includeTechnical || includeSources;
    let committed = false;
    return {
      event: frame,
      commit: () => {
        if (committed || this.#closed) return;
        committed = true;
        if (subKey) {
          this.#subSeq.set(subKey, nextSeq);
          this.#subLastFrame.set(subKey, startedAt);
          this.#clearSubTrailingTimer(subKey, { schedule: false });
          this.#subFrameState.set(subKey, {
            burrowId,
            revision: snapshot.revision,
            watchedRoomId: nextWatchedRoomId,
            watchedDeviceHashes: nextWatchedHashes,
            watchedSourcesHash: nextWatchedSourcesHash,
            doorsHash,
            technicalHash,
            sourcesHash,
          });
          if (hasDeferred && canMakeProgress) {
            this.#scheduleSubTrailing(subKey, burrowId, Math.max(1, minSubInterval));
          }
        } else if (hasDeferred && canMakeProgress) {
          this.scheduleUpdate(burrowId);
        }
      },
    };
  }

  async #onSourceStateChanged(sourceId: string): Promise<void> {
    if (this.#closed) return;
    const cached = this.#sourceBurrows.get(sourceId);
    if (cached) {
      this.scheduleUpdate(cached);
      return;
    }
    const [src] = await this.services.db
      .select({ burrowId: houseSources.burrowId })
      .from(houseSources)
      .where(eq(houseSources.id, sourceId));
    if (src && !this.#closed) {
      this.#sourceBurrows.set(sourceId, src.burrowId);
      this.scheduleUpdate(src.burrowId);
    }
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#stopConnLifecycle?.();
    this.#stopConnLifecycle = null;
    for (const st of this.#emitState.values()) {
      if (st.timer) clearTimeout(st.timer);
    }
    for (const entry of this.#subTrailingTimers.values()) clearTimeout(entry.timer);
    this.#subTrailingTimers.clear();
    this.#emitState.clear();
    this.#watches.clear();
    this.#sessionSubs.clear();
    this.#subSession.clear();
    this.#liveVersions.clear();
    this.#subLastFrame.clear();
    this.#subSeq.clear();
    this.#subFrameState.clear();
    this.#sourceBurrows.clear();
    this.#disconnectedSources.clear();
    this.ha.close();
    this.victron.close();
  }
}

const instances = new WeakMap<Services, HouseService>();

/** Returns the server's House service (one per `Services`). */
export function houseServiceFor(services: Services): HouseService {
  let svc = instances.get(services);
  if (!svc) {
    svc = new HouseService(services);
    instances.set(services, svc);
  }
  return svc;
}

/** Tests only: replaces the server's HouseService with custom options (e.g. short debounce, fake Victron). */
export function setHouseServiceForTest(services: Services, svc: HouseService): void {
  instances.get(services)?.close();
  instances.set(services, svc);
}
