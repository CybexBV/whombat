/**
 * Central coordinator for Whombat House on one server instance (`houseServiceFor(services)`):
 * - owns the Home Assistant bridge engine and the read-only Victron engine;
 * - tracks per-session watched rooms (`house.watch`), attaching/detaching per-room HA subscriptions
 *   on the shared live socket without disturbing triggers or base subscriptions;
 * - throttles and projects live `house.update` frames (~1 frame/sec) and emits `house.reset` frames
 *   on the ephemeral `house:<burrowId>` topic;
 * - triggers debounced registry syncs via a registered sync handler.
 */
import {
  type HouseOverview,
  type HouseSummaryLine,
  type HouseViewer,
  projectOverview,
  projectRoom,
  type RealtimeEventOf,
  topics,
} from '@whombat/core';
import { and, eq } from 'drizzle-orm';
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

interface WatchEntry {
  burrowId: string;
  roomId: string;
}

export type SnapshotLoader = (
  services: Services,
  burrowId: string,
  options?: { resolveCausesForRoomId?: string | null },
) => Promise<import('@whombat/core').HouseSnapshot | null>;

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

  #syncHandler: ((sourceId: string) => Promise<void>) | null = null;
  #snapshotLoader: SnapshotLoader | null = null;
  #closed = false;

  constructor(
    private readonly services: Services,
    options: { debounceMs?: number; victronReader?: VictronReader } = {},
  ) {
    this.ha = new HomeAssistantBridgeEngine(services, {
      debounceMs: options.debounceMs,
      onStateChanged: (sourceId) => {
        void this.#onSourceStateChanged(sourceId);
      },
      onRegistryChanged: (sourceId) => {
        if (this.#closed || !this.#syncHandler) return;
        void this.#syncHandler(sourceId).catch((err) => {
          this.services.log.warn(
            { sourceId, err: err instanceof Error ? err.message : String(err) },
            'house registry sync failed',
          );
        });
      },
      onHealthChanged: (sourceId) => {
        void this.#onSourceStateChanged(sourceId);
      },
    });
    this.victron = new VictronHouseEngine(services, options.victronReader);
  }

  /** Registers the commit-pipeline sync handler and snapshot builder (wired once by `house/index.ts`). */
  bind(hooks: { syncSource: (sourceId: string) => Promise<void>; loadSnapshot: SnapshotLoader }): void {
    this.#syncHandler = hooks.syncSource;
    this.#snapshotLoader = hooks.loadSnapshot;
  }

  engineFor(kind: string): HouseEngine | null {
    if (kind === 'homeassistant') return this.ha;
    if (kind === 'victron') return this.victron;
    return null;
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
      if (src.engine === 'homeassistant' && src.connectionId) {
        const [conn] = await this.services.db
          .select()
          .from(catalogConnections)
          .where(eq(catalogConnections.id, src.connectionId));
        if (conn?.status !== 'active') {
          this.ha.detachSource(src.id);
          continue;
        }
        this.ha.attachSource(src.id, conn, src.name);

        // Compute base subscription entities: lights, room summary temps/humidity, doors + contacts,
        // Technical entities, inside sensors, For you device entities, and HA weather fallback.
        const baseEntities: string[] = [];
        const roomEntityMap = new Map<string, string[]>();
        const weatherEid = this.ha.weatherEntityIdOf(src.id);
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
      } else if (src.engine === 'victron' && src.connectionId) {
        void this.victron.refresh(src.id, src.connectionId);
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
      if (s.engine === 'homeassistant') this.ha.detachSource(s.id);
      else if (s.engine === 'victron') this.victron.detachSource(s.id);
    }
  }

  /** Updates which room a session currently watches (`house.watch`). */
  async setWatch(sessionKey: string, burrowId: string, roomId: string | null): Promise<void> {
    const prev = this.#watches.get(sessionKey);
    if (!roomId) {
      this.#watches.delete(sessionKey);
    } else {
      this.#watches.set(sessionKey, { burrowId, roomId });
    }

    // Release previous room subscription if no remaining session watches it.
    if (prev && prev.roomId !== roomId) {
      const stillWatched = [...this.#watches.values()].some(
        (w) => w.burrowId === prev.burrowId && w.roomId === prev.roomId,
      );
      if (!stillWatched) await this.#unwatchRoomInBurrow(prev.burrowId, prev.roomId);
    }

    if (roomId) {
      await this.#watchRoomInBurrow(burrowId, roomId);
    }
  }

  /** Clears a disconnecting session's watched room and throttle bookkeeping. */
  clearSession(sessionKey: string): void {
    this.#sessionLastFrame.delete(sessionKey);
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

  async #watchRoomInBurrow(burrowId: string, roomId: string): Promise<void> {
    const [house] = await this.services.db
      .select({ id: houses.id })
      .from(houses)
      .where(eq(houses.burrowId, burrowId));
    if (!house) return;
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
    if (sources.length === 0) return;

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
    if (activeIds.size === 0) return;

    const caps = await this.services.db
      .select()
      .from(houseCapabilities)
      .where(eq(houseCapabilities.houseId, house.id));

    for (const src of sources) {
      if (!src.connectionId) continue;
      const [conn] = await this.services.db
        .select()
        .from(catalogConnections)
        .where(eq(catalogConnections.id, src.connectionId));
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
    // Resetting clears per-session throttle so the next update after reset goes out promptly.
    this.#sessionLastFrame.clear();
    this.services.bus.publish({
      topic: topics.house(burrowId),
      event: { type: 'house.reset', revision },
      eventId: null,
      at: this.services.clock().toISOString(),
      outboxId: 0,
    });
  }

  /** Schedules a throttled ephemeral `house.update` broadcast (~1/sec) for `burrowId`. */
  scheduleUpdate(burrowId: string): void {
    if (this.#closed) return;
    const now = this.services.clock().getTime();
    let st = this.#emitState.get(burrowId);
    if (!st) {
      st = { lastSentAt: 0, timer: null, pending: false };
      this.#emitState.set(burrowId, st);
    }
    const elapsed = now - st.lastSentAt;
    if (elapsed >= HOUSE_FRAME_THROTTLE_MS && !st.timer) {
      st.lastSentAt = now;
      st.pending = false;
      this.#publishUpdateTrigger(burrowId);
      return;
    }
    st.pending = true;
    if (!st.timer) {
      const wait = Math.max(50, HOUSE_FRAME_THROTTLE_MS - elapsed);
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
    // Placeholder event on the bus: `SessionEventLog` replaces it with a per-session projected frame at send time.
    const empty: RealtimeEventOf<'house.update'> = {
      type: 'house.update',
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
      watchedRoom: null,
      doors: null,
      technical: null,
      sourcesNotAnswering: [],
    };
    this.services.bus.publish({
      topic: topics.house(burrowId),
      event: empty,
      eventId: null,
      at: this.services.clock().toISOString(),
      outboxId: 0,
    });
  }

  /**
   * Projects a `house.update` frame for one receiving session at send time using the viewer's current
   * permissions and that session's currently watched room (`house.watch`).
   */
  async projectLiveFrame(
    burrowId: string,
    viewer: HouseViewer,
    sessionKey?: string,
  ): Promise<RealtimeEventOf<'house.update'> | null> {
    if (this.#closed || !this.#snapshotLoader) return null;
    if (sessionKey) {
      const now = this.services.clock().getTime();
      const last = this.#sessionLastFrame.get(sessionKey) ?? 0;
      if (now - last < HOUSE_FRAME_THROTTLE_MS / 2) return null;
      this.#sessionLastFrame.set(sessionKey, now);
    }

    const watchedRoomId = this.watchedRoomFor(sessionKey, burrowId);
    const snapshot = await this.#snapshotLoader(this.services, burrowId, {
      resolveCausesForRoomId: watchedRoomId,
    });
    if (!snapshot) return null;

    const overview: HouseOverview | null = projectOverview(snapshot, viewer, []);
    if (!overview) return null;

    const rooms = overview.groups.flatMap((g) => g.rooms);
    const watchedRoom = watchedRoomId ? projectRoom(snapshot, watchedRoomId, viewer) : null;

    return {
      type: 'house.update',
      revision: overview.revision,
      summary: overview.summary,
      rooms,
      watchedRoom,
      doors: overview.doors,
      technical: overview.technical,
      sourcesNotAnswering: overview.sourcesNotAnswering,
    };
  }

  async #onSourceStateChanged(sourceId: string): Promise<void> {
    if (this.#closed) return;
    const [src] = await this.services.db
      .select({ burrowId: houseSources.burrowId })
      .from(houseSources)
      .where(eq(houseSources.id, sourceId));
    if (src) this.scheduleUpdate(src.burrowId);
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const st of this.#emitState.values()) {
      if (st.timer) clearTimeout(st.timer);
    }
    this.#emitState.clear();
    this.#watches.clear();
    this.#sessionLastFrame.clear();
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
