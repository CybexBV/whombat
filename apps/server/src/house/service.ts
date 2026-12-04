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
  houseSources,
  houses,
} from '../db/schema/index';
import type { Services } from '../services';
import { onProtectStreamConnected, onProtectStreamEvent } from '../things/kinds/home/protect-events';
import { protocolKnowsHousePresenceAlerts, snapshotForProtocol } from './access';
import { type HouseAlarmChange, HouseAlarmManager } from './alarm-runtime';
import { registerHouseAlertPushResolver } from './alerts';
import { AppleHomeFeeder } from './apple-home-feeder';
import { haSubscriptionsForSource, loadHouseSubscriptionContext } from './base-capabilities';
import type { EngineHealth, HouseEngine, HouseEngineEvent } from './engine';
import { haOriginalEntityIds } from './ha-automations-context';
import { houseHaOriginalsSeen } from './ha-automations-hook';
import { type ExcludedEntityRecord, type HaCameraStillFetcher, HomeAssistantBridgeEngine } from './ha-bridge';
import {
  type HouseDeviceMovedEvent,
  type ImportHaStatisticsOptions,
  importHaStatistics,
  onHouseDeviceMoved,
} from './history-import';
import { houseHistoryRecorderFor } from './history-recorder';
import { type HouseServiceAutomationPush, NativeHouseEngine } from './native-engine';
import { ProtectHouseEngine, type ProtectReader, type ProtectStillFetcher } from './protect-engine';
import { clearHouseStillCache } from './stills';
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
  peopleHash: string | null;
  alertsHash: string | null;
  sourcesHash: string | null;
}

export type HouseLiveFrameTarget =
  | string
  | { sessionKey?: string; subKey: string; protocolMinor?: number; roomScreen?: boolean };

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
    deviceIds?: readonly string[];
  },
) => Promise<HouseSnapshot | null>;

export interface HouseMemberResetEvent {
  burrowId: string;
  principalId: string;
  houseId: string;
  revision: number;
  serverStartId: string;
  hasSee: boolean;
  at: string;
}

type MemberResetListener = (event: HouseMemberResetEvent) => void;

const memberResetListeners = new WeakMap<Services, Set<MemberResetListener>>();

/** Subscribes to per-member House permission reset notifications for `services` (survives service swaps in tests). */
export function onHouseMemberReset(services: Services, listener: MemberResetListener): () => void {
  let set = memberResetListeners.get(services);
  if (!set) {
    set = new Set();
    memberResetListeners.set(services, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
  };
}

/** What the house automations listen to: the house service connected, what it says about them, a source's states and events. */
export interface HouseAutomationHooks {
  onConnected(): void;
  onPush(push: HouseServiceAutomationPush): void;
  onStateChanged(sourceId: string): void;
  onEvent?(sourceId: string, event: HouseEngineEvent): void;
  /** Whombat's own alarm changed state: the state it changed to, and the automation that changed it, if one did. */
  onAlarmChanged?(burrowId: string, change: HouseAlarmChange): void;
}

export class HouseService {
  /** Fresh id per server start so clients clear their live version store across clock-behind restarts. */
  readonly serverStartId: string = `srv_${randomBytes(6).toString('base64url')}`;
  readonly ha: HomeAssistantBridgeEngine;
  readonly victron: VictronHouseEngine;
  readonly native: NativeHouseEngine;
  readonly alarm: HouseAlarmManager;
  readonly protect: ProtectHouseEngine;
  /** Whombat's Apple Home bridge, as the server feeds it and runs its writes. */
  readonly appleHome: AppleHomeFeeder;

  /** Extra registered engines (e.g. native integrations) keyed by `HouseEngine.kind`. */
  readonly #customEngines = new Map<string, HouseEngine>();

  /** sessionKey → currently watched room. */
  readonly #watches = new Map<string, WatchEntry>();
  /**
   * sessionKey → how many times its watch changed. A frame made before a change is sent after it, so this tells
   * its commit not to hold back or shrink the frame the new watch asked for.
   */
  readonly #watchChanges = new Map<string, number>();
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
  /**
   * sourceId → the Home Assistant entities followed only to keep their history (a meter in no room House shows live):
   * a change of only those, outside every room someone has open, is recorded and sends nobody a live update.
   */
  readonly #historyOnlyEntities = new Map<string, Set<string>>();
  readonly #frameThrottleMs: number;

  #syncHandler: ((sourceId: string) => Promise<void>) | null = null;
  #cancelSyncRetry: ((sourceId: string) => void) | null = null;
  #saveExclusions: ((sourceId: string, excluded: ExcludedEntityRecord[]) => Promise<void>) | null = null;
  #snapshotLoader: SnapshotLoader | null = null;
  /** Called with the burrow whenever one of its sources says its state changed (automation triggers listen). */
  readonly #stateListeners = new Set<(burrowId: string) => void>();
  #stopConnLifecycle: (() => void) | null = null;
  #stopAlertResolver: (() => void) | null = null;
  #stopProtectEvents: (() => void) | null = null;
  #stopProtectConnected: (() => void) | null = null;
  #automations: HouseAutomationHooks | null = null;
  #closed = false;

  constructor(
    private readonly services: Services,
    options: {
      debounceMs?: number;
      frameThrottleMs?: number;
      splitGraceMs?: number;
      exclusionRetryMs?: number;
      victronReader?: VictronReader;
      nativeSocketPath?: string | null;
      nativeReconnectFirstMs?: number;
      nativeReconnectMaxMs?: number;
      /** How long the owner's first Add a source waits for a house service that is starting (20 s). */
      nativeStartWaitMs?: number;
      onStateChanged?: (sourceId: string) => void;
      protectReader?: ProtectReader;
      protectStillFetcher?: ProtectStillFetcher;
      haStillFetcher?: HaCameraStillFetcher;
      appleHomeThrottleMs?: number;
      appleHomeRetryTiming?: { firstMs: number; maxMs: number };
    } = {},
  ) {
    this.#frameThrottleMs = options.frameThrottleMs ?? HOUSE_FRAME_THROTTLE_MS;
    this.ha = new HomeAssistantBridgeEngine(services, {
      debounceMs: options.debounceMs,
      splitGraceMs: options.splitGraceMs,
      exclusionRetryMs: options.exclusionRetryMs,
      stillFetcher: options.haStillFetcher,
      onStateChanged: (sourceId, entityIds) => {
        houseHistoryRecorderFor(this.services).recordSourceStates(sourceId, this.ha, entityIds);
        options.onStateChanged?.(sourceId);
        // A room someone opens after the set was made shows its readings live, so the open rooms are asked now.
        const historyOnly = this.#historyOnlyEntities.get(sourceId);
        if (
          historyOnly &&
          entityIds.length > 0 &&
          entityIds.every((id) => historyOnly.has(id) && !this.ha.inWatchedRoom(sourceId, id))
        ) {
          return;
        }
        void this.#onSourceStateChanged(sourceId, entityIds).catch(() => undefined);
      },
      onRegistryChanged: (sourceId) => {
        this.#triggerSync(sourceId);
      },
      onHealthChanged: (sourceId) => {
        void this.#onSourceStateChanged(sourceId).catch(() => undefined);
      },
      onOriginalsSeen: (sourceId, seen) => houseHaOriginalsSeen(services, sourceId, seen),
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
    this.victron = new VictronHouseEngine(services, options.victronReader, (sourceId) => {
      houseHistoryRecorderFor(this.services).recordSourceStates(sourceId, this.victron);
      void this.#onSourceStateChanged(sourceId).catch(() => undefined);
    });
    this.native = new NativeHouseEngine(services, {
      socketPath: options.nativeSocketPath,
      reconnectFirstMs: options.nativeReconnectFirstMs,
      reconnectMaxMs: options.nativeReconnectMaxMs,
      startWaitMs: options.nativeStartWaitMs,
      onStateChanged: (sourceId, capabilityIds) => {
        houseHistoryRecorderFor(this.services).recordSourceStates(sourceId, this.native, capabilityIds);
        void this.#onSourceStateChanged(sourceId, capabilityIds).catch(() => undefined);
      },
      onRegistryChanged: (sourceId) => {
        this.#triggerSync(sourceId);
      },
      onHealthChanged: (sourceId) => {
        void this.#onSourceStateChanged(sourceId).catch(() => undefined);
      },
      syncAutomations: () => this.#automations !== null,
      onConnected: () => this.#automations?.onConnected(),
      onAutomationPush: (push) => this.#automations?.onPush(push),
    });
    this.alarm = new HouseAlarmManager(services, {
      engineFor: (kind) => this.engineFor(kind),
      onStateUpdated: (burrowId, change) => {
        this.scheduleUpdate(burrowId, { immediate: true });
        this.#automations?.onAlarmChanged?.(burrowId, change);
      },
    });
    this.protect = new ProtectHouseEngine(services, options.protectReader, options.protectStillFetcher, {
      onStateChanged: (sourceId, capabilityIds) => {
        this.notifyEngineStateChanged(sourceId, this.protect, capabilityIds);
      },
      onEvent: (sourceId, event) => {
        this.notifyEngineEvent(sourceId, event);
      },
      onHealthChanged: (sourceId) => {
        void this.#onSourceStateChanged(sourceId).catch(() => undefined);
      },
    });
    this.#stopProtectEvents = onProtectStreamEvent(services, (connectionId, event) => {
      if (this.#closed) return;
      this.protect.handleStreamEvent(connectionId, event);
    });
    this.#stopProtectConnected = onProtectStreamConnected(services, (connectionId) => {
      if (this.#closed) return;
      void this.protect.handleStreamConnected(connectionId).catch((err) => {
        this.services.log.warn(
          { connectionId, err: err instanceof Error ? err.message : String(err) },
          'house protect reconnect refresh failed',
        );
      });
    });
    this.#stopAlertResolver = registerHouseAlertPushResolver(services);
    this.appleHome = new AppleHomeFeeder(services, this.native, {
      loadSnapshot: (burrowId, deviceIds) =>
        this.#snapshotLoader
          ? this.#snapshotLoader(services, burrowId, { deviceIds })
          : Promise.resolve(null),
      throttleMs: options.appleHomeThrottleMs,
      retryTiming: options.appleHomeRetryTiming,
    });
    this.native.setAppleHomeListener(this.appleHome);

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

  /** House automations listen here: the house service connected, what it says about them, a source's states. */
  bindAutomations(hooks: HouseAutomationHooks | null): void {
    this.#automations = hooks;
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

  /** Registers an external engine implementation (for example the native house integration host). */
  registerEngine(engine: HouseEngine): () => void {
    this.#customEngines.set(engine.kind, engine);
    return () => {
      if (this.#customEngines.get(engine.kind) === engine) {
        this.#customEngines.delete(engine.kind);
      }
    };
  }

  engineFor(kind: string): HouseEngine | null {
    const custom = this.#customEngines.get(kind);
    if (custom) return custom;
    if (kind === 'homeassistant') return this.ha;
    if (kind === 'victron') return this.victron;
    if (kind === 'native') return this.native;
    if (kind === 'protect') return this.protect;
    return null;
  }

  /**
   * Unified live-state notification entry point for any House engine (including Protect or device
   * engines): records numeric-with-unit readings into the bounded history accumulator and schedules
   * a throttled live update frame.
   */
  notifyEngineStateChanged(sourceId: string, engine: HouseEngine, changedIds?: readonly string[]): void {
    houseHistoryRecorderFor(this.services).recordSourceStates(sourceId, engine, changedIds);
    void this.#onSourceStateChanged(sourceId, changedIds).catch(() => undefined);
  }

  /** Delivers a discrete engine event (e.g. Protect doorbell ring or smart detection) to House automations. */
  notifyEngineEvent(sourceId: string, event: HouseEngineEvent): void {
    if (this.#closed) return;
    this.#automations?.onEvent?.(sourceId, event);
  }

  /** Convenience entry point for importing Home Assistant long-term hourly statistics for a device. */
  importHaStatistics(deviceId: string, haEntityIds?: readonly string[], options?: ImportHaStatisticsOptions) {
    return importHaStatistics(this.services, deviceId, haEntityIds, options);
  }

  /** Device-move hook: schedules Home Assistant long-term statistics import for a moved device. */
  onDeviceMoved(event: HouseDeviceMovedEvent) {
    return onHouseDeviceMoved(this.services, event);
  }

  async #onConnectionLifecycle(type: 'removed' | 'credential', connectionId: string): Promise<void> {
    if (this.#closed) return;
    // Check both DB and in-memory engines because ON DELETE SET NULL may already have cleared `connection_id`.
    const haTracked = this.ha.sourcesByConnectionId(connectionId);
    const vicTracked = this.victron.sourcesByConnectionId(connectionId);
    const protTracked = this.protect.sourcesByConnectionId(connectionId);
    const trackedIds = [...new Set([...haTracked, ...vicTracked, ...protTracked])];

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
      for (const sid of protTracked) this.protect.markDisconnected(sid);
      for (const src of affected.values()) {
        this.#disconnectedSources.add(src.id);
        this.#cancelSyncRetry?.(src.id);
        if (src.engine === 'homeassistant') {
          this.ha.markDisconnected(src.id, src.name, src.connectionId);
        } else if (src.engine === 'victron') {
          this.victron.markDisconnected(src.id, src.name, src.connectionId);
        } else if (src.engine === 'protect') {
          this.protect.markDisconnected(src.id, src.name, src.connectionId);
        }
      }
    }

    for (const src of affected.values()) this.appleHome.sourceChanged(src.id);
    const burrows = new Set([...affected.values()].map((s) => s.burrowId));
    for (const burrowId of burrows) {
      await this.refreshBurrow(burrowId);
      this.scheduleUpdate(burrowId);
    }
  }

  /** Attaches all active sources for a burrow, refreshes base + watched-room subscriptions and the alarm's sensors. */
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

    const subs = await loadHouseSubscriptionContext(this.services, burrowId, house);

    // Watched rooms for this burrow.
    const watchedRoomIds = new Set<string>();
    for (const w of this.#watches.values()) {
      if (w.burrowId === burrowId) watchedRoomIds.add(w.roomId);
    }

    const recorder = houseHistoryRecorderFor(this.services);
    for (const src of sources) {
      this.#sourceBurrows.set(src.id, burrowId);
      recorder.invalidateSource(src.id);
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

        const {
          baseEntities,
          roomEntities: roomEntityMap,
          historyOnly,
        } = haSubscriptionsForSource(subs, src, watchedRoomIds);
        const weatherEid = this.ha.weatherEntityIdOf(src.id) ?? src.weatherEntityId;
        if (weatherEid) baseEntities.unshift(weatherEid);

        const alarmEntities = await this.alarm.subscribedEntityIdsForSource(house.id, src.id);
        for (const eid of alarmEntities) baseEntities.push(eid);
        for (const eid of alarmEntities) historyOnly.delete(eid);

        this.ha.setBaseEntities(src.id, conn, baseEntities);
        this.#historyOnlyEntities.set(src.id, historyOnly);
        this.ha.followOriginals(src.id, conn, await haOriginalEntityIds(this.services.db, house.id, src.id));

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
      } else if (src.engine === 'native' && src.nativeInstanceId) {
        this.native.attachSource(src.id, src.nativeInstanceId, src.name);
      } else if (src.engine === 'protect') {
        if (!src.connectionId) {
          this.#disconnectedSources.add(src.id);
          this.#cancelSyncRetry?.(src.id);
          this.protect.markDisconnected(src.id, src.name, null);
          continue;
        }
        const [conn] = await this.services.db
          .select({ status: catalogConnections.status })
          .from(catalogConnections)
          .where(eq(catalogConnections.id, src.connectionId));
        if (conn?.status !== 'active') {
          this.#disconnectedSources.add(src.id);
          this.#cancelSyncRetry?.(src.id);
          this.protect.markDisconnected(src.id, src.name, src.connectionId);
          continue;
        }
        const wasDisconnected = this.#disconnectedSources.delete(src.id);
        this.protect.attachSource(src.id, src.connectionId, src.name);
        void this.protect.refresh(src.id, src.connectionId, { force: wasDisconnected });
        if (wasDisconnected) this.#triggerSync(src.id);
      }
    }

    // Whatever changed the house (a sync, a device edit, an exclusion, the alarm's settings) may have changed the
    // alarm's sensors, their names and rooms: it takes them now, not at its next restart.
    await this.alarm.reloadBurrow(burrowId).catch((err: unknown) => {
      this.services.log.warn(
        { burrowId, err: err instanceof Error ? err.name : typeof err },
        'house alarm reload failed',
      );
    });
  }

  /** Detaches all HA/Victron/native/Protect runtime subscriptions for sources belonging to a removed house. */
  async detachBurrowSources(burrowId: string): Promise<void> {
    this.alarm.stopBurrow(burrowId);
    const sources = await this.services.db
      .select({ id: houseSources.id, engine: houseSources.engine })
      .from(houseSources)
      .where(eq(houseSources.burrowId, burrowId));
    const recorder = houseHistoryRecorderFor(this.services);
    for (const s of sources) {
      this.#sourceBurrows.delete(s.id);
      this.#disconnectedSources.delete(s.id);
      this.#cancelSyncRetry?.(s.id);
      recorder.forgetSource(s.id);
      if (s.engine === 'homeassistant') this.ha.detachSource(s.id);
      else if (s.engine === 'victron') this.victron.detachSource(s.id);
      else if (s.engine === 'native') this.native.detachSource(s.id);
      else if (s.engine === 'protect') this.protect.detachSource(s.id);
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
      prev.peopleHash = null;
      prev.alertsHash = null;
      prev.sourcesHash = null;
    }
  }

  /** Clears one subscription's diff baseline, throttle window, and trailing timer (and optionally its session watch). */
  resetSubscriptionForMemberChange(
    subKey: string,
    sessionKey: string | undefined,
    opts?: { clearWatch?: boolean },
  ): void {
    this.#subFrameState.delete(subKey);
    this.#subLastFrame.delete(subKey);
    this.#clearSubTrailingTimer(subKey, { schedule: false });
    if (opts?.clearWatch && sessionKey) {
      this.clearWatch(sessionKey);
    }
  }

  /**
   * Notifies the session event log that one member's House permissions changed so only that member's
   * queued House frames are dropped and their open `house:` views receive a targeted `house.reset`.
   */
  notifyMemberChanged(input: {
    burrowId: string;
    principalId: string;
    houseId: string;
    revision: number;
    hasSee: boolean;
  }): void {
    if (this.#closed) return;
    this.nextLiveVersion(input.burrowId);
    const listeners = memberResetListeners.get(this.services);
    if (!listeners || listeners.size === 0) return;
    const event: HouseMemberResetEvent = {
      ...input,
      serverStartId: this.serverStartId,
      at: this.services.clock().toISOString(),
    };
    for (const fn of [...listeners]) {
      fn(event);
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
    this.#watchChanges.set(sessionKey, (this.#watchChanges.get(sessionKey) ?? 0) + 1);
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
    this.#watchChanges.delete(sessionKey);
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
    this.appleHome.houseChanged(burrowId);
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
    if ((elapsed < 0 || elapsed >= this.#frameThrottleMs) && !st.timer) {
      st.lastSentAt = now;
      st.pending = false;
      this.#publishUpdateTrigger(burrowId);
      return;
    }
    st.pending = true;
    if (!st.timer) {
      const wait = Math.min(this.#frameThrottleMs, Math.max(1, this.#frameThrottleMs - Math.max(0, elapsed)));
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
    const protocolMinor = typeof target === 'string' ? undefined : target?.protocolMinor;
    const roomScreen =
      Boolean(viewer.roomScreen) || (typeof target === 'string' ? false : Boolean(target?.roomScreen));
    const knowsPresenceAlerts = protocolKnowsHousePresenceAlerts(protocolMinor);
    if (subKey && sessionKey) this.trackSubscription(subKey, sessionKey);

    // Throttle counts from when this update started, not from when it finishes sending.
    const startedAt = this.services.clock().getTime();
    const minSubInterval = Math.floor(this.#frameThrottleMs / 2);
    if (subKey && minSubInterval > 0) {
      const last = this.#subLastFrame.get(subKey) ?? 0;
      const elapsed = startedAt - last;
      if (last > 0 && elapsed >= 0 && elapsed < minSubInterval) {
        // Never drop changes inside the throttle window: schedule a trailing frame for when it ends.
        this.#scheduleSubTrailing(subKey, burrowId, Math.max(1, minSubInterval - elapsed));
        return null;
      }
    }

    const watchedRoomId = this.watchedRoomFor(sessionKey, burrowId);
    const watchChange = sessionKey ? (this.#watchChanges.get(sessionKey) ?? 0) : 0;
    const rawSnapshot = await this.#loadSharedSnapshot(burrowId, watchedRoomId, triggerEvent);
    if (!rawSnapshot || this.#closed) return null;
    const snapshot = snapshotForProtocol(rawSnapshot, protocolMinor);

    const overview: HouseOverview | null = projectOverview(snapshot, viewer, [], { roomScreen });
    if (!overview) return null;

    const rawRooms = overview.groups.flatMap((g) => g.rooms);
    const rooms = knowsPresenceAlerts ? rawRooms : rawRooms.map(({ alerts: _ra, ...roomRest }) => roomRest);
    const prevRaw = subKey ? this.#subFrameState.get(subKey) : undefined;
    const prev =
      prevRaw && prevRaw.burrowId === burrowId && prevRaw.revision === overview.revision
        ? prevRaw
        : undefined;

    const doorsHash = JSON.stringify(overview.doors);
    const technicalHash = JSON.stringify(overview.technical);
    const peopleHash =
      knowsPresenceAlerts && overview.people !== undefined ? JSON.stringify(overview.people) : null;
    const alertsHash =
      knowsPresenceAlerts && overview.alerts !== undefined ? JSON.stringify(overview.alerts) : null;
    const sourcesHash = JSON.stringify(overview.sourcesNotAnswering);

    const includeDoors = !prev || prev.doorsHash !== doorsHash;
    const includeTechnical = !prev || prev.technicalHash !== technicalHash;
    const includePeople =
      knowsPresenceAlerts && overview.people !== undefined && (!prev || prev.peopleHash !== peopleHash);
    const includeAlerts =
      knowsPresenceAlerts && overview.alerts !== undefined && (!prev || prev.alertsHash !== alertsHash);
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
        const watchedRoomSummary = knowsPresenceAlerts
          ? watched.room
          : (({ alerts: _ra, ...roomRest }) => roomRest)(watched.room);
        watchedRoom = {
          room: watchedRoomSummary,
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
      ...(includePeople && overview.people !== undefined ? { people: overview.people } : {}),
      ...(includeAlerts && overview.alerts !== undefined ? { alerts: overview.alerts } : {}),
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

    const canMakeProgress =
      keptCount > 0 || includeDoors || includeTechnical || includePeople || includeAlerts || includeSources;
    let committed = false;
    return {
      event: frame,
      commit: () => {
        if (committed || this.#closed) return;
        committed = true;
        if (subKey) {
          // The session's watch changed while this frame was being made: the watch already asked for a frame of
          // its own, which must go out at once and carry the whole room, so this older frame neither starts the
          // throttle window nor becomes the room baseline.
          const watchMoved =
            sessionKey !== undefined && (this.#watchChanges.get(sessionKey) ?? 0) !== watchChange;
          this.#subSeq.set(subKey, nextSeq);
          if (!watchMoved) this.#subLastFrame.set(subKey, startedAt);
          this.#clearSubTrailingTimer(subKey, { schedule: false });
          this.#subFrameState.set(subKey, {
            burrowId,
            revision: overview.revision,
            watchedRoomId: watchMoved ? null : nextWatchedRoomId,
            watchedDeviceHashes: watchMoved ? new Map() : nextWatchedHashes,
            watchedSourcesHash: watchMoved ? null : nextWatchedSourcesHash,
            doorsHash,
            technicalHash,
            peopleHash,
            alertsHash,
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
    const protocolMinor = typeof target === 'string' ? undefined : target?.protocolMinor;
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

    const rawSnapshot = await this.#loadSharedSnapshot(burrowId, null, triggerEvent);
    if (!rawSnapshot || this.#closed) return null;
    const snapshot = snapshotForProtocol(rawSnapshot, protocolMinor);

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
            // Room screens never receive who is home or house alerts.
            peopleHash: null,
            alertsHash: null,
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

  /** Listens to state changes by burrow; returns its removal. */
  onStateChanged(listener: (burrowId: string) => void): () => void {
    this.#stateListeners.add(listener);
    return () => this.#stateListeners.delete(listener);
  }

  #stateChangedIn(burrowId: string): void {
    this.scheduleUpdate(burrowId);
    for (const listener of this.#stateListeners) {
      try {
        listener(burrowId);
      } catch (err) {
        this.services.log.warn(
          { err: err instanceof Error ? err.name : 'error' },
          'house state listener failed',
        );
      }
    }
  }

  /** `changedKeys`: the entities (Home Assistant) or native capabilities that changed, when the engine knows them. */
  async #onSourceStateChanged(sourceId: string, changedKeys?: readonly string[]): Promise<void> {
    if (this.#closed) return;
    this.#automations?.onStateChanged(sourceId);
    this.appleHome.sourceChanged(sourceId, changedKeys);
    let burrowId = this.#sourceBurrows.get(sourceId);
    if (!burrowId) {
      const [src] = await this.services.db
        .select({ burrowId: houseSources.burrowId })
        .from(houseSources)
        .where(eq(houseSources.id, sourceId));
      if (!src || this.#closed) return;
      burrowId = src.burrowId;
      this.#sourceBurrows.set(sourceId, burrowId);
    }
    this.#stateChangedIn(burrowId);
    await this.alarm.onSourceStateChanged(burrowId, sourceId, changedKeys);
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#stopConnLifecycle?.();
    this.#stopConnLifecycle = null;
    this.#stopAlertResolver?.();
    this.#stopAlertResolver = null;
    this.#stopProtectEvents?.();
    this.#stopProtectEvents = null;
    this.#stopProtectConnected?.();
    this.#stopProtectConnected = null;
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
    this.alarm.close();
    this.#stateListeners.clear();
    this.#customEngines.clear();
    clearHouseStillCache(this.services);
    this.ha.close();
    this.victron.close();
    this.appleHome.close();
    this.native.close();
    this.protect.close();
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
