// Native house-service automation runner: wires `@whombat/core`'s `HouseAutomationEngine` to
// `HouseStore` (SQLite persistence across restarts) and `HouseHost` (native device states, events,
// actions, and socket sync with the Whombat server).
import {
  type HouseActionCommand,
  type HouseActionOutcome,
  type HouseAutomationActionContext,
  type HouseAutomationDeadline,
  HouseAutomationEngine,
  type HouseAutomationEntry,
  type HouseAutomationExecuteResult,
  type HouseAutomationNotice,
  type HouseAutomationPendingAction,
  type HouseAutomationRecoveryState,
  type HouseAutomationRunEvent,
  type HouseAutomationStartupReport,
  type HouseCapabilityKind,
  type HouseCapabilityState,
  type HouseEngineTimers,
  type HouseHelperState,
  type HousePresenceState,
  type HouseServiceActResult,
  type HouseServiceAutomationNoticeRecord,
  type HouseServiceAutomationRunRecord,
  type HouseServiceAutomationsAckNoticesParams,
  type HouseServiceAutomationsAckRunsParams,
  type HouseServiceAutomationsHelperParams,
  type HouseServiceAutomationsHelperResult,
  type HouseServiceAutomationsPresenceParams,
  type HouseServiceAutomationsRemoveParams,
  type HouseServiceAutomationsRemoveResult,
  type HouseServiceAutomationsRunNowParams,
  type HouseServiceAutomationsRunNowResult,
  type HouseServiceAutomationsSpotParams,
  type HouseServiceAutomationsSyncParams,
  type HouseServiceAutomationsSyncResult,
  type HouseServiceAutomationsUpsertParams,
  type HouseServiceAutomationsUpsertResult,
  type HouseServiceCapabilityMapping,
  type HouseSpot,
} from '@whombat/core';
import type { HouseLogger, HousePushPayload } from '../host/host.js';
import type { HouseStore } from '../store/store.js';

const LOCAL_CONTEXT_TTL_MS = 5_000;
const SYNC_GATE_TIMEOUT_MS = 5_000;
const LAST_ACTIVE_HEARTBEAT_MS = 30_000;

function nativeKey(instanceId: string, deviceKey: string, capabilityKey: string): string {
  return `${instanceId}\0${deviceKey}\0${capabilityKey}`;
}

function houseCapKey(deviceId: string, capabilityId: string): string {
  return `${deviceId}\0${capabilityId}`;
}

function ownerKeyFor(automationId: string | null, sequenceId: string | null): string {
  if (automationId) return `auto:${automationId}`;
  if (sequenceId) return `seq:${sequenceId}`;
  return 'house';
}

export interface HouseServiceAutomationsOptions {
  store: HouseStore;
  act: (params: {
    instanceId: string;
    deviceKey: string;
    capabilityKey: string;
    kind: HouseCapabilityKind;
    action: HouseActionCommand;
  }) => Promise<HouseServiceActResult>;
  getNativeState: (
    instanceId: string,
    deviceKey: string,
    capabilityKey: string,
  ) => HouseCapabilityState | null;
  emitPush: (push: HousePushPayload) => void;
  now?: () => number;
  timers?: HouseEngineTimers;
  log?: HouseLogger;
  syncGateTimeoutMs?: number;
}

type QueuedNativeInput =
  | {
      kind: 'state';
      instanceId: string;
      deviceKey: string;
      capabilityKey: string;
      state: HouseCapabilityState;
    }
  | {
      kind: 'event';
      instanceId: string;
      deviceKey: string;
      capabilityKey: string;
      eventKind: string;
      at: number;
    };

export class HouseServiceAutomations {
  readonly #store: HouseStore;
  readonly #act: HouseServiceAutomationsOptions['act'];
  readonly #getNativeState: HouseServiceAutomationsOptions['getNativeState'];
  readonly #emitPush: HouseServiceAutomationsOptions['emitPush'];
  readonly #now: () => number;
  readonly #log?: HouseLogger;
  readonly #syncGateTimeoutMs: number;
  readonly #engine: HouseAutomationEngine;

  readonly #byNative = new Map<string, HouseServiceCapabilityMapping>();
  readonly #byHouse = new Map<string, HouseServiceCapabilityMapping>();
  readonly #recentContexts = new Map<string, { contextId: string; expiresAt: number }>();
  readonly #activeRunsByAutomation = new Map<string, Set<string>>();
  readonly #inFlightRuns = new Map<string, HouseServiceAutomationRunRecord>();
  readonly #deadlinesById = new Map<string, HouseAutomationDeadline>();
  readonly #failedDeadlines = new Map<
    string,
    {
      deadlineId: HouseAutomationDeadline['id'];
      kindOfDeadline: 'watering' | 'siren';
      deviceId: HouseAutomationDeadline['deviceId'];
      capabilityId: HouseAutomationDeadline['capabilityId'];
      automationId: HouseAutomationDeadline['automationId'];
      at: number;
    }
  >();
  readonly #queuedNativeInputs: QueuedNativeInput[] = [];

  #started = false;
  #serverConnected = false;
  #awaitingSync = false;
  #suppressNoticePushDuringSync = false;
  #syncGateTimer: NodeJS.Timeout | null = null;
  #heartbeatTimer: NodeJS.Timeout | null = null;
  #lastActiveSavedAt = 0;

  constructor(options: HouseServiceAutomationsOptions) {
    this.#store = options.store;
    this.#act = options.act;
    this.#getNativeState = options.getNativeState;
    this.#emitPush = options.emitPush;
    this.#now = options.now ?? (() => Date.now());
    this.#log = options.log;
    this.#syncGateTimeoutMs = options.syncGateTimeoutMs ?? SYNC_GATE_TIMEOUT_MS;

    const timers: HouseEngineTimers = options.timers ?? {
      setTimeout: (fn, ms) => {
        const handle = setTimeout(fn, ms);
        handle.unref?.();
        return { cancel: () => clearTimeout(handle) };
      },
    };
    const engineOptions: ConstructorParameters<typeof HouseAutomationEngine>[0] = {
      clock: { now: () => this.#now() },
      timers,
      host: {
        executeCapabilityAction: (req) => this.#executeCapabilityAction(req),
        emitNotice: (notice) => this.#handleEmitNotice(notice),
        onDeadlineSet: (deadline) => {
          this.#deadlinesById.set(deadline.id, deadline);
          this.#store.saveDeadline(deadline);
        },
        onDeadlineCleared: (deadlineId) => {
          this.#deadlinesById.delete(deadlineId);
          this.#failedDeadlines.delete(deadlineId);
          this.#store.deleteDeadline(deadlineId);
        },
        onPendingActionStarted: (action: HouseAutomationPendingAction) => {
          this.#store.savePendingAction(action);
        },
        onPendingActionSettled: (runId, stepIndex) => {
          this.#store.deletePendingAction(runId, stepIndex);
        },
        onHelperChanged: (helperId, state, changedAt) => {
          this.#store.updateHelperState(helperId, state, changedAt);
          if (this.#serverConnected) {
            this.#emitPush({
              kind: 'push',
              event: 'automation_helper',
              helperId,
              state,
              changedAt,
            });
          }
        },
        onScheduleAnchorSet: (key, anchor) => {
          this.#store.saveScheduleAnchor(key, anchor);
        },
        onPendingNoticeSet: (ownerKey, notice) => {
          const rec: HouseServiceAutomationNoticeRecord = {
            ownerKey,
            automationId: notice.automationId,
            sequenceId: notice.sequenceId,
            runId: notice.runId,
            occurredAt: notice.occurredAt,
            ...(notice.title ? { title: notice.title } : {}),
            message: notice.message,
            roomId: notice.roomId ?? null,
            severity: notice.severity,
            delayed: true,
          };
          this.#store.savePendingNotice(ownerKey, rec);
        },
        onPendingNoticeCleared: () => {
          // Deletion from SQLite waits for explicit `automations.ackNotices` from the server so a
          // disconnect during reconnect catch-up cannot lose a notice.
        },
        onAlarmFiringChanged: (firingStartedAt) => {
          this.#store.setAutomationAlarmFiringStartedAt(firingStartedAt);
        },
        onRunEvent: (event) => this.#handleRunEvent(event),
      },
    };
    this.#engine = new HouseAutomationEngine(engineOptions);
  }

  get started(): boolean {
    return this.#started;
  }

  hasActiveRun(automationId: string): boolean {
    return (this.#activeRunsByAutomation.get(automationId)?.size ?? 0) > 0;
  }

  /**
   * Restores persisted definitions, capabilities, helpers, deadlines, pending actions, notices, and
   * schedule anchors from SQLite, then starts the engine (enforcing overdue deadlines first).
   */
  async start(): Promise<HouseAutomationStartupReport | null> {
    if (this.#started) return null;

    const mappings = this.#store.listCapabilityMappings();
    this.#loadCapabilityMaps(mappings);

    const capEntries = mappings.map((m) => {
      const state = this.#getNativeState(m.instanceId, m.deviceKey, m.capabilityKey) ?? undefined;
      return { info: m.info, ...(state ? { state } : {}) };
    });
    this.#engine.syncCapabilities(capEntries);

    const scenes = this.#store.listScenes();
    this.#engine.syncScenes(scenes);

    const sequences = this.#store.listSequences();
    this.#engine.syncSequences(sequences);

    const storedHelpers = this.#store.listHelpers();
    const helperDefs = storedHelpers.map((h) => h.definition);
    const helperStates: Record<string, HouseHelperState> = {};
    for (const h of storedHelpers) helperStates[h.definition.id] = h.state;
    this.#engine.syncHelpers(helperDefs);

    const spot = this.#store.getAutomationSpot();
    this.#engine.setSpot(spot);

    const presence = this.#store.getAutomationPresence();
    this.#engine.syncPresence(presence);

    const climate = this.#store.getAutomationClimateLimits();
    this.#engine.setHouseClimateLimits(climate.limits, climate.tempUnit);

    const automations = this.#store.listAutomations();
    this.#engine.syncAutomations(automations);

    const deadlines = this.#store.listDeadlines();
    this.#deadlinesById.clear();
    for (const d of deadlines) this.#deadlinesById.set(d.id, d);

    const pendingActions = this.#store.listPendingActions();
    const pendingNotices = this.#store.listPendingNotices().map((n) => ({
      automationId: n.automationId,
      sequenceId: n.sequenceId,
      runId: n.runId,
      occurredAt: n.occurredAt,
      ...(n.title ? { title: n.title } : {}),
      message: n.message,
      roomId: n.roomId ?? null,
      severity: n.severity,
    }));
    const scheduleAnchors = this.#store.loadScheduleAnchors();
    const alarmFiringStartedAt = this.#store.getAutomationAlarmFiringStartedAt();
    const lastActiveAt = this.#store.getAutomationLastActiveAt();

    const recovery: HouseAutomationRecoveryState = {
      deadlines,
      pendingActions,
      helperStates,
      pendingNotices,
      scheduleAnchors,
      alarmFiringStartedAt,
      ...(lastActiveAt !== null ? { lastActiveAt } : {}),
    };

    this.#started = true;
    this.#engine.setServerConnected(this.#serverConnected);
    const report = await this.#engine.start(recovery);
    this.#touchLastActive(true);
    this.#heartbeatTimer = setInterval(() => this.#touchLastActive(true), LAST_ACTIVE_HEARTBEAT_MS);
    this.#heartbeatTimer.unref?.();
    return report;
  }

  /** Stops all active timers and runs cleanly (e.g. quarantine pause or shutdown). */
  async stop(): Promise<void> {
    if (!this.#started) return;
    this.#clearSyncGate();
    if (this.#heartbeatTimer) {
      clearInterval(this.#heartbeatTimer);
      this.#heartbeatTimer = null;
    }
    this.#touchLastActive(true);
    this.#engine.stop();
    await this.#engine.flush();
    this.#started = false;
    this.#activeRunsByAutomation.clear();
    this.#inFlightRuns.clear();
    this.#queuedNativeInputs.length = 0;
  }

  /** Waits for any in-flight asynchronous automation steps to finish (used by tests and stop checks). */
  async flush(): Promise<void> {
    await this.#engine.flush();
  }

  /**
   * Called when an authenticated server peer finishes `hello`.
   * When `syncAutomations` is true, holds new automation triggers briefly until `automations.sync`
   * delivers the newest revisions (deadlines always enforce immediately).
   */
  onServerHello(syncAutomations: boolean): void {
    this.#clearSyncGate();
    if (syncAutomations) {
      this.#awaitingSync = true;
      this.#syncGateTimer = setTimeout(() => {
        this.#syncGateTimer = null;
        if (this.#awaitingSync) {
          this.#awaitingSync = false;
          this.#serverConnected = true;
          this.#engine.setServerConnected(true);
          this.#replayQueuedNativeInputs();
        }
      }, this.#syncGateTimeoutMs);
      this.#syncGateTimer.unref?.();
    } else {
      this.#serverConnected = true;
      this.#engine.setServerConnected(true);
    }
  }

  /** Called when the last authenticated server peer disconnects. */
  onServerDisconnected(): void {
    this.#clearSyncGate();
    this.#serverConnected = false;
    this.#engine.setServerConnected(false);
    // Keep any queued triggers flowing autonomously while the server is down.
    this.#replayQueuedNativeInputs();
  }

  /** Feeds a live native capability state change into the automation engine. */
  onNativeStateChanged(
    instanceId: string,
    deviceKey: string,
    capabilityKey: string,
    state: HouseCapabilityState,
  ): void {
    if (!this.#started) return;
    if (this.#awaitingSync) {
      this.#queuedNativeInputs.push({ kind: 'state', instanceId, deviceKey, capabilityKey, state });
      return;
    }
    this.#dispatchNativeState(instanceId, deviceKey, capabilityKey, state);
  }

  /** Feeds a live native discrete device event (e.g. button press, chime) into the automation engine. */
  onNativeDeviceEvent(
    instanceId: string,
    deviceKey: string,
    capabilityKey: string,
    eventKind: string,
    at: number,
  ): void {
    if (!this.#started) return;
    if (this.#awaitingSync) {
      this.#queuedNativeInputs.push({ kind: 'event', instanceId, deviceKey, capabilityKey, eventKind, at });
      return;
    }
    this.#dispatchNativeEvent(instanceId, deviceKey, capabilityKey, eventKind, at);
  }

  // -------------------------------------------------------------------------------------------------------------
  // RPC handlers (`automations.*`)
  // -------------------------------------------------------------------------------------------------------------

  async sync(params: HouseServiceAutomationsSyncParams): Promise<HouseServiceAutomationsSyncResult> {
    this.#clearSyncGate();

    // 1. Update capability mappings and seed current native states before applying definitions.
    this.#loadCapabilityMaps(params.capabilities);
    this.#store.replaceCapabilityMappings(params.capabilities);
    const capEntries = params.capabilities.map((m) => {
      const state = this.#getNativeState(m.instanceId, m.deviceKey, m.capabilityKey) ?? undefined;
      return { info: m.info, ...(state ? { state } : {}) };
    });
    this.#engine.syncCapabilities(capEntries);

    // 2. Sync scenes, sequences, spot, climate limits, alarm status, and presence.
    this.#store.replaceScenes(params.scenes);
    this.#engine.syncScenes(params.scenes);

    this.#store.replaceSequences(params.sequences);
    this.#engine.syncSequences(params.sequences);

    if (params.spot !== undefined) {
      this.#store.setAutomationSpot(params.spot);
      this.#engine.setSpot(params.spot);
    }
    if (params.climateLimits !== undefined || params.tempUnit !== undefined) {
      const current = this.#store.getAutomationClimateLimits();
      const nextLimits = params.climateLimits !== undefined ? params.climateLimits : current.limits;
      const nextUnit = params.tempUnit ?? current.tempUnit;
      this.#store.setAutomationClimateLimits(nextLimits, nextUnit);
      this.#engine.setHouseClimateLimits(nextLimits, nextUnit);
    }
    if (params.alarmStatus !== undefined) {
      this.#engine.setAlarmStatus(params.alarmStatus);
    }
    if (params.presence !== undefined) {
      this.#store.setAutomationPresence(params.presence);
      this.#engine.syncPresence(params.presence);
    }

    // 3. Remove any deleted/moved-away automations and apply the newest revisions first.
    const removedSet = new Set(params.removedIds);
    for (const id of removedSet) {
      this.#engine.removeAutomation(id);
      this.#store.deleteAutomation(id);
    }

    const activeEntries = params.automations.filter((e) => !removedSet.has(e.id));
    this.#store.replaceAutomations(activeEntries);
    this.#engine.syncAutomations(activeEntries);

    // Wait for any runs superseded by newer revisions or removals to settle cleanly.
    await this.#engine.flush();

    // 4. LWW-merge helpers: register definitions and compare timestamps so newer side wins.
    const localHelpers = new Map(this.#store.listHelpers().map((h) => [h.definition.id, h]));
    const serverHelperIds = new Set(params.helpers.map((h) => h.definition.id));
    for (const localId of localHelpers.keys()) {
      if (!serverHelperIds.has(localId)) {
        this.#store.deleteHelper(localId);
        localHelpers.delete(localId);
      }
    }
    this.#engine.syncHelpers(params.helpers.map((h) => h.definition));
    for (const incoming of params.helpers) {
      const local = localHelpers.get(incoming.definition.id);
      if (local && local.state.changedAt > incoming.state.changedAt) {
        // Local house-service helper value is newer; keep it in engine & SQLite and return it to server.
        this.#engine.applyHelper({
          helperId: incoming.definition.id,
          state: local.state,
          changedAt: local.state.changedAt,
        });
        this.#store.saveHelper(incoming.definition, local.state);
      } else {
        this.#engine.applyHelper({
          helperId: incoming.definition.id,
          state: incoming.state,
          changedAt: incoming.state.changedAt,
        });
        const merged = this.#engine.snapshotHelperStates()[incoming.definition.id] ?? incoming.state;
        this.#store.saveHelper(incoming.definition, merged);
      }
    }

    // 5. Snapshot responses BEFORE enabling live pushes so buffered items aren't double-delivered.
    const ackRevisions: Record<string, number> = {};
    for (const entry of activeEntries) {
      ackRevisions[entry.id] = entry.program.revision;
    }

    const stoppedIds: string[] = [];
    for (const id of removedSet) {
      if (!this.hasActiveRun(id)) stoppedIds.push(id);
    }
    for (const entry of activeEntries) {
      if (!entry.enabled && !this.hasActiveRun(entry.id)) {
        stoppedIds.push(entry.id);
      }
    }

    const helpers = this.#engine.snapshotHelperStates();
    const unsyncedRuns = this.#store.listUnsyncedAutomationRuns();
    const pendingNotices = this.#store.listPendingNotices().map((n) => ({ ...n, delayed: true }));

    // 6. Release sync gate, mark server connected (suppressing duplicate push of notices just returned),
    //    and replay any native state/event triggers received during the brief handshake window.
    this.#serverConnected = true;
    this.#suppressNoticePushDuringSync = true;
    try {
      this.#engine.setServerConnected(true);
      await this.#engine.flush();
    } finally {
      this.#suppressNoticePushDuringSync = false;
    }
    this.#replayQueuedNativeInputs();
    for (const failed of this.#failedDeadlines.values()) {
      this.#emitPush({ kind: 'push', event: 'automation_deadline_failed', ...failed });
    }
    this.#touchLastActive(false);

    return {
      ackRevisions,
      stoppedIds,
      helpers,
      unsyncedRuns,
      pendingNotices,
    };
  }

  async upsert(params: HouseServiceAutomationsUpsertParams): Promise<HouseServiceAutomationsUpsertResult> {
    if (params.capabilities && params.capabilities.length > 0) {
      this.#store.upsertCapabilityMappings(params.capabilities);
      for (const m of params.capabilities) {
        this.#byNative.set(nativeKey(m.instanceId, m.deviceKey, m.capabilityKey), m);
        this.#byHouse.set(houseCapKey(m.info.deviceId, m.info.capabilityId), m);
        const state = this.#getNativeState(m.instanceId, m.deviceKey, m.capabilityKey) ?? undefined;
        this.#engine.upsertCapability(m.info, state);
      }
    }
    this.#store.saveAutomation(params.entry);
    this.#engine.upsertAutomation(params.entry);
    await this.#engine.flush();
    return {
      automationId: params.entry.id,
      revision: params.entry.program.revision,
      stopped: !this.hasActiveRun(params.entry.id),
    };
  }

  async remove(params: HouseServiceAutomationsRemoveParams): Promise<HouseServiceAutomationsRemoveResult> {
    const removed = this.#store.deleteAutomation(params.automationId);
    this.#engine.removeAutomation(params.automationId);
    await this.#engine.flush();
    return {
      automationId: params.automationId,
      removed,
      stopped: !this.hasActiveRun(params.automationId),
    };
  }

  updatePresence(params: HouseServiceAutomationsPresenceParams): { applied: boolean } {
    if (params.all) {
      this.#store.setAutomationPresence(params.all);
      this.#engine.syncPresence(params.all);
      return { applied: true };
    }
    if (params.personId && params.state) {
      const current = this.#store.getAutomationPresence();
      current[params.personId] = params.state;
      this.#store.setAutomationPresence(current);
      this.#engine.onPresenceChange(params.personId, params.state);
      return { applied: true };
    }
    return { applied: false };
  }

  updateSpot(params: HouseServiceAutomationsSpotParams): { applied: boolean } {
    this.#store.setAutomationSpot(params.spot);
    this.#engine.setSpot(params.spot);
    return { applied: true };
  }

  async applyRemoteHelper(
    params: HouseServiceAutomationsHelperParams,
  ): Promise<HouseServiceAutomationsHelperResult> {
    if (params.remove) {
      this.#store.deleteHelper(params.helperId);
      const remaining = this.#store.listHelpers().map((h) => h.definition);
      this.#engine.syncHelpers(remaining);
      return { applied: true, state: null };
    }

    if (params.definition) {
      const existing = this.#store.listHelpers();
      const map = new Map(existing.map((h) => [h.definition.id, h.definition]));
      map.set(params.definition.id, params.definition);
      this.#engine.syncHelpers([...map.values()]);
      const currentState = this.#engine.snapshotHelperStates()[params.definition.id];
      if (currentState) {
        this.#store.saveHelper(params.definition, currentState);
      }
    }

    if (params.operation) {
      const res = await this.#engine.applyHelperOperation(params.helperId, params.operation);
      const nextState = this.#engine.snapshotHelperStates()[params.helperId] ?? null;
      if (res.allowed && nextState) {
        const def =
          params.definition ??
          this.#store.listHelpers().find((h) => h.definition.id === params.helperId)?.definition;
        if (def) this.#store.saveHelper(def, nextState);
      }
      return { applied: res.allowed, state: nextState };
    }

    if (params.state) {
      const changedAt = params.changedAt ?? params.state.changedAt;
      const res = this.#engine.applyHelper({
        helperId: params.helperId,
        state: params.state,
        changedAt,
      });
      const def =
        params.definition ??
        this.#store.listHelpers().find((h) => h.definition.id === params.helperId)?.definition;
      if (res.state && def) {
        this.#store.saveHelper(def, res.state);
      }
      return { applied: res.applied, state: res.state };
    }

    return {
      applied: Boolean(params.definition),
      state: this.#engine.snapshotHelperStates()[params.helperId] ?? null,
    };
  }

  async runNow(params: HouseServiceAutomationsRunNowParams): Promise<HouseServiceAutomationsRunNowResult> {
    if (!this.#started) return { started: false };
    const started = this.#engine.triggerAutomation(params.automationId);
    return { started };
  }

  ackRuns(params: HouseServiceAutomationsAckRunsParams): { acked: number } {
    return { acked: this.#store.markAutomationRunsSynced(params.runIds) };
  }

  ackNotices(params: HouseServiceAutomationsAckNoticesParams): { acked: number } {
    let acked = 0;
    for (const key of params.ownerKeys) {
      if (this.#store.deletePendingNotice(key)) acked += 1;
    }
    return { acked };
  }

  // -------------------------------------------------------------------------------------------------------------
  // Internal helpers
  // -------------------------------------------------------------------------------------------------------------

  #loadCapabilityMaps(mappings: readonly HouseServiceCapabilityMapping[]): void {
    this.#byNative.clear();
    this.#byHouse.clear();
    for (const m of mappings) {
      this.#byNative.set(nativeKey(m.instanceId, m.deviceKey, m.capabilityKey), m);
      this.#byHouse.set(houseCapKey(m.info.deviceId, m.info.capabilityId), m);
    }
  }

  #clearSyncGate(): void {
    this.#awaitingSync = false;
    if (this.#syncGateTimer) {
      clearTimeout(this.#syncGateTimer);
      this.#syncGateTimer = null;
    }
  }

  #replayQueuedNativeInputs(): void {
    if (this.#queuedNativeInputs.length === 0) return;
    const queued = this.#queuedNativeInputs.splice(0, this.#queuedNativeInputs.length);
    for (const item of queued) {
      if (item.kind === 'state') {
        this.#dispatchNativeState(item.instanceId, item.deviceKey, item.capabilityKey, item.state);
      } else {
        this.#dispatchNativeEvent(
          item.instanceId,
          item.deviceKey,
          item.capabilityKey,
          item.eventKind,
          item.at,
        );
      }
    }
  }

  #dispatchNativeState(
    instanceId: string,
    deviceKey: string,
    capabilityKey: string,
    state: HouseCapabilityState,
  ): void {
    const mapping = this.#byNative.get(nativeKey(instanceId, deviceKey, capabilityKey));
    if (!mapping) return;
    const hKey = houseCapKey(mapping.info.deviceId, mapping.info.capabilityId);
    const now = this.#now();
    const recent = this.#recentContexts.get(hKey);
    let contextId: string | undefined;
    if (recent) {
      if (recent.expiresAt >= now) contextId = recent.contextId;
      else this.#recentContexts.delete(hKey);
    }
    this.#engine.onStateChange({
      deviceId: mapping.info.deviceId,
      capabilityId: mapping.info.capabilityId,
      state,
      ...(contextId ? { contextId } : {}),
    });
    this.#touchLastActive(false);
  }

  #dispatchNativeEvent(
    instanceId: string,
    deviceKey: string,
    capabilityKey: string,
    eventKind: string,
    at: number,
  ): void {
    const mapping = this.#byNative.get(nativeKey(instanceId, deviceKey, capabilityKey));
    if (!mapping) return;
    this.#engine.onEvent({
      deviceId: mapping.info.deviceId,
      capabilityId: mapping.info.capabilityId,
      eventKind,
      at,
    });
    this.#touchLastActive(false);
  }

  async #executeCapabilityAction(req: {
    deviceId: string;
    capabilityId: string;
    command: HouseActionCommand;
    context: HouseAutomationActionContext;
  }): Promise<HouseAutomationExecuteResult> {
    const mapping = this.#byHouse.get(houseCapKey(req.deviceId, req.capabilityId));
    if (!mapping) {
      return { outcome: 'failed', errorCode: 'unavailable' };
    }
    const hKey = houseCapKey(req.deviceId, req.capabilityId);
    this.#recentContexts.set(hKey, {
      contextId: req.context.contextId,
      expiresAt: this.#now() + LOCAL_CONTEXT_TTL_MS,
    });
    const command: HouseActionCommand =
      req.command.kind === 'set_temperature' && req.context.resolvedTemperature != null
        ? { kind: 'set_temperature', temperature: req.context.resolvedTemperature }
        : req.command;
    const res = await this.#act({
      instanceId: mapping.instanceId,
      deviceKey: mapping.deviceKey,
      capabilityKey: mapping.capabilityKey,
      kind: mapping.info.kind,
      action: command,
    });
    const outcome: HouseActionOutcome = res.outcome;
    return {
      outcome,
      errorCode: res.errorCode,
      ...(mapping.info.deviceEnforcesTimeLimit ? { deviceEnforcedTimeLimit: true } : {}),
    };
  }

  #handleEmitNotice(notice: HouseAutomationNotice): void {
    if (this.#suppressNoticePushDuringSync) return;
    const ownerKey = ownerKeyFor(notice.automationId, notice.sequenceId);
    const rec: HouseServiceAutomationNoticeRecord = {
      ownerKey,
      automationId: notice.automationId,
      sequenceId: notice.sequenceId,
      runId: notice.runId,
      occurredAt: notice.occurredAt,
      ...(notice.title ? { title: notice.title } : {}),
      message: notice.message,
      roomId: notice.roomId ?? null,
      severity: notice.severity,
      delayed: false,
    };
    this.#store.savePendingNotice(ownerKey, rec);
    if (this.#serverConnected) {
      this.#emitPush({ kind: 'push', event: 'automation_notice', notice: rec });
    }
  }

  #handleRunEvent(event: HouseAutomationRunEvent): void {
    switch (event.kind) {
      case 'run_started': {
        if (event.automationId) {
          let set = this.#activeRunsByAutomation.get(event.automationId);
          if (!set) {
            set = new Set();
            this.#activeRunsByAutomation.set(event.automationId, set);
          }
          set.add(event.runId);
        }
        const rec: HouseServiceAutomationRunRecord = {
          runId: event.runId,
          automationId: event.automationId,
          sequenceId: event.sequenceId,
          revision: event.revision,
          triggerKind: event.triggerKind,
          status: 'running',
          stopReason: null,
          refusalCode: null,
          startedAt: event.at,
          finishedAt: null,
          steps: [],
        };
        this.#inFlightRuns.set(event.runId, rec);
        this.#store.saveAutomationRun(rec, false);
        break;
      }
      case 'step_executed': {
        const rec = this.#inFlightRuns.get(event.runId);
        if (rec) {
          rec.steps.push({
            stepIndex: event.stepIndex,
            actionKind: event.actionKind,
            outcome: event.outcome === 'done' ? 'succeeded' : event.outcome === 'not_confirmed' ? 'uncertain' : 'failed',
            refusalCode: null,
            at: event.at,
          });
          if (event.outcome === 'failed') {
            rec.status = 'failed';
          }
        }
        break;
      }
      case 'step_refused': {
        const rec = this.#inFlightRuns.get(event.runId);
        if (rec) {
          rec.steps.push({
            stepIndex: event.stepIndex,
            actionKind: 'capability',
            outcome: 'refused',
            refusalCode: event.code,
            at: event.at,
          });
          rec.refusalCode = event.code;
          rec.status = 'failed';
        }
        break;
      }
      case 'run_completed': {
        this.#clearActiveRun(event.automationId, event.runId);
        const rec = this.#inFlightRuns.get(event.runId);
        if (rec) {
          this.#inFlightRuns.delete(event.runId);
          const hasFailure = rec.steps.some((s) => s.outcome === 'failed' || s.outcome === 'refused');
          rec.status = hasFailure ? 'failed' : 'succeeded';
          rec.finishedAt = event.at;
          this.#persistAndPushRun(rec);
        }
        break;
      }
      case 'run_stopped': {
        this.#clearActiveRun(event.automationId, event.runId);
        const rec = this.#inFlightRuns.get(event.runId);
        if (rec) {
          this.#inFlightRuns.delete(event.runId);
          rec.status = event.reason === 'step_error' ? 'failed' : 'stopped';
          rec.stopReason = event.reason;
          rec.finishedAt = event.at;
          this.#persistAndPushRun(rec);
        }
        break;
      }
      case 'deadline_enforced': {
        if (event.outcome === 'done') {
          this.#failedDeadlines.delete(event.deadlineId);
        } else {
          const dl = this.#deadlinesById.get(event.deadlineId);
          const payload = {
            deadlineId: event.deadlineId,
            kindOfDeadline: event.kindOfDeadline,
            deviceId: event.deviceId,
            capabilityId: event.capabilityId,
            automationId: dl?.automationId ?? null,
            at: event.at,
          };
          this.#failedDeadlines.set(event.deadlineId, payload);
          this.#log?.warn('house automation deadline shutoff failed', {
            deadlineId: event.deadlineId,
            kindOfDeadline: event.kindOfDeadline,
            deviceId: event.deviceId,
            capabilityId: event.capabilityId,
          });
          if (this.#serverConnected) {
            this.#emitPush({ kind: 'push', event: 'automation_deadline_failed', ...payload });
          }
        }
        break;
      }
      default:
        break;
    }
  }

  #clearActiveRun(automationId: string | null, runId: string): void {
    if (!automationId) return;
    const set = this.#activeRunsByAutomation.get(automationId);
    if (!set) return;
    set.delete(runId);
    if (set.size === 0) this.#activeRunsByAutomation.delete(automationId);
  }

  #persistAndPushRun(rec: HouseServiceAutomationRunRecord): void {
    this.#store.saveAutomationRun(rec, false);
    if (this.#serverConnected) {
      this.#emitPush({ kind: 'push', event: 'automation_run', run: rec });
    }
  }

  #touchLastActive(force: boolean): void {
    const now = this.#now();
    if (!force && now - this.#lastActiveSavedAt < 5_000) return;
    this.#lastActiveSavedAt = now;
    try {
      this.#store.setAutomationLastActiveAt(now);
    } catch {
      // Ignore if store is closing.
    }
  }
}
