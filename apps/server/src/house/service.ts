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
import {
  type HouseOverview,
  type HouseSnapshot,
  type HouseSummaryLine,
  type HouseViewer,
  type HouseWatchedRoomUpdate,
  projectOverview,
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
  houseSources,
  houses,
} from '../db/schema/index';
import type { Services } from '../services';
import type { EngineHealth, HouseEngine } from './engine';
import { HomeAssistantBridgeEngine } from './ha-bridge';
import { VictronHouseEngine, type VictronReader } from './victron-engine';

/** Minimum interval between live `house.update` frames per burrow / session (~1 frame/sec). */
export const HOUSE_FRAME_THROTTLE_MS = 1_000;
/** Soft byte budget for a live `house.update` frame (safely below the 64 KiB session frame limit). */
const HOUSE_LIVE_FRAME_MAX_BYTES = 52 * 1024;

interface WatchEntry {
  burrowId: string;
  roomId: string;
}

interface SessionFrameState {
  burrowId: string;
  revision: number;
  watchedRoomId: string | null;
  watchedDeviceHashes: Map<string, string>;
  watchedSourcesHash: string | null;
  doorsHash: string | null;
  technicalHash: string | null;
  sourcesHash: string | null;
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
  readonly ha: HomeAssistantBridgeEngine;
  readonly victron: VictronHouseEngine;

  /** sessionKey → currently watched room. */
  readonly #watches = new Map<string, WatchEntry>();
  /** burrowId → throttle state for emitting live `house.update` notifications onto the bus. */
  readonly #emitState = new Map<
    string,
    { lastSentAt: number; timer: NodeJS.Timeout | null; pending: boolean }
  >();
  /** sessionKey → timestamp of last delivered `house.update` frame (per-session throttle). */
  readonly #sessionLastFrame = new Map<string, number>();
  /** sessionKey → per-session monotonic sequence number (restarts at 1 when the house subscription restarts). */
  readonly #sessionSeq = new Map<string, number>();
  /** sessionKey → trailing timer scheduled when an update arrived inside the per-session throttle window. */
  readonly #sessionTrailingTimers = new Map<string, NodeJS.Timeout>();
  /** sessionKey → digests of last delivered sections for compact live frames. */
  readonly #sessionFrameState = new Map<string, SessionFrameState>();
  /** Trigger event object → shared snapshot load promise (one DB read per update trigger across all sessions). */
  readonly #triggerSnapshots = new WeakMap<object, Promise<HouseSnapshot | null>>();
  /** In-memory sourceId → burrowId cache so live HA state updates need zero DB queries to schedule frames. */
  readonly #sourceBurrows = new Map<string, string>();
  /** Sources whose connection is currently missing or inactive so re-enabling/re-attaching triggers a sync. */
  readonly #disconnectedSources = new Set<string>();
  readonly #frameThrottleMs: number;

  #syncHandler: ((sourceId: string) => Promise<void>) | null = null;
  #cancelSyncRetry: ((sourceId: string) => void) | null = null;
  #snapshotLoader: SnapshotLoader | null = null;
  #stopConnLifecycle: (() => void) | null = null;
  #closed = false;

  constructor(
    private readonly services: Services,
    options: { debounceMs?: number; frameThrottleMs?: number; victronReader?: VictronReader } = {},
  ) {
    this.#frameThrottleMs = options.frameThrottleMs ?? HOUSE_FRAME_THROTTLE_MS;
    this.ha = new HomeAssistantBridgeEngine(services, {
      debounceMs: options.debounceMs,
      onStateChanged: (sourceId) => {
        void this.#onSourceStateChanged(sourceId).catch(() => undefined);
      },
      onRegistryChanged: (sourceId) => {
        this.#triggerSync(sourceId);
      },
      onHealthChanged: (sourceId) => {
        void this.#onSourceStateChanged(sourceId).catch(() => undefined);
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

  /** Registers the commit-pipeline sync handler, retry canceller, and snapshot builder (wired once by `house/index.ts`). */
  bind(hooks: {
    syncSource: (sourceId: string) => Promise<void>;
    cancelSyncRetry?: (sourceId: string) => void;
    loadSnapshot: SnapshotLoader;
  }): void {
    this.#syncHandler = hooks.syncSource;
    this.#cancelSyncRetry = hooks.cancelSyncRetry ?? null;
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
    const caps = await this.services.db
      .select()
      .from(houseCapabilities)
      .where(eq(houseCapabilities.houseId, house.id));
    const forYouRows = await this.services.db
      .select()
      .from(houseForYou)
      .where(eq(houseForYou.houseId, house.id));

    const forYouDeviceIds = new Set<string>();
    for (const fy of forYouRows) {
      for (const tile of fy.tiles) {
        if (tile.kind === 'device' || tile.kind === 'door') forYouDeviceIds.add(tile.deviceId);
      }
    }
    const insideSensorSet = new Set(house.insideSensorIds);
    const deviceById = new Map(devices.map((d) => [d.id, d]));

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

          const isBase =
            cap.kind === 'light' ||
            cap.kind === 'lock' ||
            cap.kind === 'alarm' ||
            cap.meta.doorKind != null ||
            cap.meta.isContact === true ||
            dev.placement === 'technical' ||
            insideSensorSet.has(cap.id) ||
            forYouDeviceIds.has(dev.id) ||
            cap.kind === 'climate' ||
            (cap.kind === 'sensor' &&
              (cap.meta.deviceClass === 'temperature' || cap.meta.deviceClass === 'humidity'));

          if (isBase) baseEntities.push(cap.entityId);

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
   * Restarts per-session House sequence numbering at 1 when the session's `house:` subscription (re)starts,
   * and clears overview diff baselines while keeping any active seeded watched-room baseline intact.
   */
  resetSessionSubscription(sessionKey: string): void {
    this.#sessionSeq.delete(sessionKey);
    this.#sessionLastFrame.delete(sessionKey);
    this.#clearSessionTrailingTimer(sessionKey);
    const prev = this.#sessionFrameState.get(sessionKey);
    if (prev) {
      prev.doorsHash = null;
      prev.technicalHash = null;
      prev.sourcesHash = null;
    }
  }

  #clearSessionTrailingTimer(sessionKey: string): void {
    const timer = this.#sessionTrailingTimers.get(sessionKey);
    if (timer) {
      clearTimeout(timer);
      this.#sessionTrailingTimers.delete(sessionKey);
    }
  }

  #scheduleSessionTrailing(sessionKey: string, burrowId: string, delayMs: number): void {
    if (this.#closed || this.#sessionTrailingTimers.has(sessionKey)) return;
    const timer = setTimeout(() => {
      this.#sessionTrailingTimers.delete(sessionKey);
      if (!this.#closed) this.scheduleUpdate(burrowId);
    }, delayMs);
    timer.unref?.();
    this.#sessionTrailingTimers.set(sessionKey, timer);
  }

  /**
   * Updates which room a session currently watches (`house.watch`), guarding against mid-watch disconnects,
   * and seeds the session's full unpaged watched-room baseline once watching succeeds.
   */
  async setWatch(
    sessionKey: string,
    burrowId: string,
    roomId: string | null,
    opts?: { isClosed?: () => boolean; viewer?: HouseViewer },
  ): Promise<void> {
    if (this.#closed || opts?.isClosed?.()) {
      this.clearSession(sessionKey);
      return;
    }
    const prev = this.#watches.get(sessionKey);
    if (!roomId) {
      this.#watches.delete(sessionKey);
      const state = this.#sessionFrameState.get(sessionKey);
      if (state) {
        state.watchedRoomId = null;
        state.watchedDeviceHashes = new Map();
        state.watchedSourcesHash = null;
      }
    } else {
      this.#watches.set(sessionKey, { burrowId, roomId });
    }
    // Switching rooms resets per-session throttle so the newly watched room updates promptly.
    if (prev?.roomId !== roomId) {
      this.#sessionLastFrame.delete(sessionKey);
      this.#clearSessionTrailingTimer(sessionKey);
    }

    // Release previous room subscription if no remaining session watches it.
    if (prev && prev.roomId !== roomId) {
      const stillWatched = [...this.#watches.values()].some(
        (w) => w.burrowId === prev.burrowId && w.roomId === prev.roomId,
      );
      if (!stillWatched) await this.#unwatchRoomInBurrow(prev.burrowId, prev.roomId);
    }

    if (roomId) {
      if (this.#closed || opts?.isClosed?.()) {
        this.clearSession(sessionKey);
        return;
      }
      await this.#watchRoomInBurrow(burrowId, roomId);
      if (this.#closed || opts?.isClosed?.()) {
        this.clearSession(sessionKey);
        return;
      }
      await this.#seedWatchedRoomState(
        sessionKey,
        burrowId,
        roomId,
        opts?.viewer ?? { role: 'owner' },
        opts?.isClosed,
      );
    }
  }

  async #seedWatchedRoomState(
    sessionKey: string,
    burrowId: string,
    roomId: string,
    viewer: HouseViewer,
    isClosed?: () => boolean,
  ): Promise<void> {
    if (!this.#snapshotLoader || this.#closed || isClosed?.()) return;
    const snapshot = await this.#loadSharedSnapshot(burrowId, roomId);
    if (this.#closed || isClosed?.()) {
      this.clearSession(sessionKey);
      return;
    }
    if (!snapshot) return;
    const active = this.#watches.get(sessionKey);
    if (!active || active.burrowId !== burrowId || active.roomId !== roomId) return;

    const watched = projectWatchedRoom(snapshot, roomId, viewer);
    const prev = this.#sessionFrameState.get(sessionKey);
    const keepOverview = prev && prev.burrowId === burrowId && prev.revision === snapshot.revision;
    this.#sessionFrameState.set(sessionKey, {
      burrowId,
      revision: snapshot.revision,
      watchedRoomId: watched ? watched.room.id : null,
      watchedDeviceHashes: watched
        ? new Map(watched.devices.map((d) => [d.id, JSON.stringify(d)]))
        : new Map(),
      watchedSourcesHash: watched ? JSON.stringify(watched.sourcesNotAnswering) : null,
      doorsHash: keepOverview ? prev.doorsHash : null,
      technicalHash: keepOverview ? prev.technicalHash : null,
      sourcesHash: keepOverview ? prev.sourcesHash : null,
    });
  }

  /** Clears a disconnecting session's watched room, compact frame cache, sequence, and throttle timers. */
  clearSession(sessionKey: string): void {
    this.#sessionLastFrame.delete(sessionKey);
    this.#sessionSeq.delete(sessionKey);
    this.#clearSessionTrailingTimer(sessionKey);
    this.#sessionFrameState.delete(sessionKey);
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
  emitReset(burrowId: string, revision: number): void {
    if (this.#closed) return;
    // Clear compact diff baselines and throttle windows for sessions of this burrow; keep per-session `seq` monotonic.
    for (const [sessionKey, state] of this.#sessionFrameState) {
      if (state.burrowId === burrowId) {
        this.#sessionFrameState.delete(sessionKey);
        this.#sessionLastFrame.delete(sessionKey);
        this.#clearSessionTrailingTimer(sessionKey);
      }
    }
    this.services.bus.publish({
      topic: topics.house(burrowId),
      event: { type: 'house.reset', revision },
      eventId: null,
      at: this.services.clock().toISOString(),
      outboxId: 0,
    });
  }

  /** Schedules a throttled ephemeral `house.update` broadcast (~1/sec) with trailing delivery for `burrowId`. */
  scheduleUpdate(burrowId: string): void {
    if (this.#closed) return;
    const now = this.services.clock().getTime();
    let st = this.#emitState.get(burrowId);
    if (!st) {
      st = { lastSentAt: 0, timer: null, pending: false };
      this.#emitState.set(burrowId, st);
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
      seq: 1,
      revision: 1,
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
    sessionKey?: string,
    triggerEvent?: object,
  ): Promise<PreparedLiveFrame | null> {
    if (this.#closed || !this.#snapshotLoader) return null;
    const minSessionInterval = Math.floor(this.#frameThrottleMs / 2);
    if (sessionKey && minSessionInterval > 0) {
      const now = this.services.clock().getTime();
      const last = this.#sessionLastFrame.get(sessionKey) ?? 0;
      const elapsed = now - last;
      if (last > 0 && elapsed < minSessionInterval) {
        // Never drop changes inside the throttle window: schedule a trailing frame for when it ends.
        this.#scheduleSessionTrailing(sessionKey, burrowId, Math.max(1, minSessionInterval - elapsed));
        return null;
      }
    }

    const watchedRoomId = this.watchedRoomFor(sessionKey, burrowId);
    const snapshot = await this.#loadSharedSnapshot(burrowId, watchedRoomId, triggerEvent);
    if (!snapshot || this.#closed) return null;

    const overview: HouseOverview | null = projectOverview(snapshot, viewer, []);
    if (!overview) return null;

    const rooms = overview.groups.flatMap((g) => g.rooms);
    const prevRaw = sessionKey ? this.#sessionFrameState.get(sessionKey) : undefined;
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
        const sameRoom = prev?.watchedRoomId === watched.room.id;
        const changedDevices = sameRoom
          ? watched.devices.filter((d) => prev.watchedDeviceHashes.get(d.id) !== nextWatchedHashes.get(d.id))
          : watched.devices;
        const includeWatchedSources = !sameRoom || prev.watchedSourcesHash !== nextWatchedSourcesHash;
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

    const nextSeq = sessionKey ? (this.#sessionSeq.get(sessionKey) ?? 0) + 1 : 1;
    const frame: RealtimeEventOf<'house.update'> = {
      type: 'house.update',
      seq: nextSeq,
      revision: overview.revision,
      summary: overview.summary,
      rooms,
      ...(watchedRoom !== undefined ? { watchedRoom } : {}),
      ...(includeDoors ? { doors: overview.doors } : {}),
      ...(includeTechnical ? { technical: overview.technical } : {}),
      ...(includeSources ? { sourcesNotAnswering: overview.sourcesNotAnswering } : {}),
    };

    // Guard total encoded frame size well below the 64 KiB control message limit.
    // Devices that don't fit stay unrecorded in `nextWatchedHashes` so the next frame carries them.
    let hasDeferred = false;
    if (frame.watchedRoom && frame.watchedRoom.devices.length > 0) {
      while (
        frame.watchedRoom.devices.length > 0 &&
        utf8ByteLength(JSON.stringify(frame)) > HOUSE_LIVE_FRAME_MAX_BYTES
      ) {
        const dropped = frame.watchedRoom.devices.pop();
        if (dropped) {
          hasDeferred = true;
          const priorHash =
            prev?.watchedRoomId === nextWatchedRoomId ? prev.watchedDeviceHashes.get(dropped.id) : undefined;
          if (priorHash !== undefined) nextWatchedHashes.set(dropped.id, priorHash);
          else nextWatchedHashes.delete(dropped.id);
        }
      }
    }

    let committed = false;
    return {
      event: frame,
      commit: () => {
        if (committed || this.#closed) return;
        committed = true;
        if (sessionKey) {
          this.#sessionSeq.set(sessionKey, nextSeq);
          this.#sessionLastFrame.set(sessionKey, this.services.clock().getTime());
          this.#clearSessionTrailingTimer(sessionKey);
          this.#sessionFrameState.set(sessionKey, {
            burrowId,
            revision: overview.revision,
            watchedRoomId: nextWatchedRoomId,
            watchedDeviceHashes: nextWatchedHashes,
            watchedSourcesHash: nextWatchedSourcesHash,
            doorsHash,
            technicalHash,
            sourcesHash,
          });
          if (hasDeferred) {
            this.#scheduleSessionTrailing(sessionKey, burrowId, Math.max(1, minSessionInterval));
          }
        } else if (hasDeferred) {
          this.scheduleUpdate(burrowId);
        }
      },
    };
  }

  /** Convenience helper that prepares and immediately commits one live frame (for direct callers/tests). */
  async projectLiveFrame(
    burrowId: string,
    viewer: HouseViewer,
    sessionKey?: string,
    triggerEvent?: object,
  ): Promise<RealtimeEventOf<'house.update'> | null> {
    const prepared = await this.prepareLiveFrame(burrowId, viewer, sessionKey, triggerEvent);
    if (!prepared) return null;
    prepared.commit();
    return prepared.event;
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
    for (const timer of this.#sessionTrailingTimers.values()) clearTimeout(timer);
    this.#sessionTrailingTimers.clear();
    this.#emitState.clear();
    this.#watches.clear();
    this.#sessionLastFrame.clear();
    this.#sessionSeq.clear();
    this.#sessionFrameState.clear();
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
