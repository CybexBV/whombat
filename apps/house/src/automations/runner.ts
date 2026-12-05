// Native house-service automation runner: wires `@whombat/core`'s `HouseAutomationEngine` to
// `HouseStore` (SQLite persistence across restarts) and `HouseHost` (native device states, events,
// actions, and socket sync with the Whombat server).
import {
  HOUSE_SERVICE_ACT_MS,
  HOUSE_SERVICE_DOOR_ACT_MS,
  type HouseActionCommand,
  type HouseActionOutcome,
  type HouseAutomationActionContext,
  type HouseAutomationDeadline,
  HouseAutomationEngine,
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
  HouseRunRecorder,
  type HouseServiceActResult,
  type HouseServiceAutomationNoticeRecord,
  type HouseServiceAutomationRunRecord,
  type HouseServiceAutomationsAckDeadlinesParams,
  type HouseServiceAutomationsAckNoticesParams,
  type HouseServiceAutomationsAckRunsParams,
  type HouseServiceAutomationsAckRunsResult,
  type HouseServiceAutomationsDropDeadlineParams,
  type HouseServiceAutomationsDropDeadlineResult,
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
} from '@whombat/core';
import type { HouseLogger, HousePushPayload } from '../host/host.js';
import type { HouseFailedDeadline, HouseStore } from '../store/store.js';

const LOCAL_CONTEXT_TTL_MS = 5_000;
const SYNC_GATE_TIMEOUT_MS = 5_000;
const LAST_ACTIVE_HEARTBEAT_MS = 30_000;

function nativeKey(instanceId: string, deviceKey: string, capabilityKey: string): string {
  return `${instanceId}\0${deviceKey}\0${capabilityKey}`;
}

function houseCapKey(deviceId: string, capabilityId: string): string {
  return `${deviceId}\0${capabilityId}`;
}

/** One notice, whatever key it was kept under. */
function noticeKeyOf(
  n: Pick<HouseServiceAutomationNoticeRecord, 'automationId' | 'sequenceId' | 'runId' | 'occurredAt'>,
) {
  return `${n.automationId}\0${n.sequenceId}\0${n.runId}\0${n.occurredAt}`;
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
    notAfter: number;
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
  readonly #runs = new HouseRunRecorder();
  readonly #deadlinesById = new Map<string, HouseAutomationDeadline>();
  /** Switch-off times the server's engine handed over with the action that turned the device on. */
  readonly #adoptedDeadlines = new Set<string>();
  readonly #queuedNativeInputs: QueuedNativeInput[] = [];

  #started = false;
  #serverConnected = false;
  /** Triggers are held (and native inputs queued) until the newest revisions arrive or the hold ends. */
  #awaitingSync = false;
  /** A server said hello and will send `automations.sync`. */
  #helloPending = false;
  /**
   * While a sync connects the engine: the notices its answer already carries (not pushed again) and new ones from runs
   * the sync started (kept, and pushed once it is done).
   */
  #syncNotices: { returned: Set<string>; held: HouseServiceAutomationNoticeRecord[] } | null = null;
  #syncGateTimer: NodeJS.Timeout | null = null;
  /** The server's requests, one after another: a sync is never undone by a change answered while it waits. */
  #requests: Promise<unknown> = Promise.resolve();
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
          this.#store.saveDeadline(deadline, this.#adoptedDeadlines.has(deadline.id));
        },
        onDeadlineCleared: (deadlineId) => {
          this.#deadlinesById.delete(deadlineId);
          this.#adoptedDeadlines.delete(deadlineId);
          this.#store.deleteDeadline(deadlineId);
          // However it ended (switched off, replaced, cleared by the server), its alert settles.
          this.#settleFailedDeadline(deadlineId, this.#now());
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

    const timeZone = this.#store.getAutomationTimeZone();
    if (timeZone) this.#engine.setTimeZone(timeZone);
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
    this.#adoptedDeadlines.clear();
    for (const id of this.#store.listAdoptedDeadlineIds()) this.#adoptedDeadlines.add(id);
    this.#store.closeOrphanedAutomationRuns(this.#now());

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
    // What it kept may be older than the server's: nothing starts until the server's first hello (and its sync), or
    // the hold ends without one.
    if (!this.#serverConnected) this.#hold();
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
    // Stopped first, so nothing held starts on the way out.
    this.#awaitingSync = false;
    this.#helloPending = false;
    this.#engine.holdTriggers(false);
    await this.#engine.flush();
    this.#started = false;
    this.#activeRunsByAutomation.clear();
    this.#runs.clear();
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
    if (syncAutomations) {
      this.#helloPending = true;
      this.#hold();
    } else {
      this.#helloPending = false;
      this.#markConnected();
      this.#release();
    }
  }

  /** Called when the last authenticated server peer disconnects. */
  onServerDisconnected(): void {
    this.#helloPending = false;
    this.#serverConnected = false;
    this.#engine.setServerConnected(false);
    // Keep any queued triggers flowing autonomously while the server is down.
    this.#release();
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

  sync(params: HouseServiceAutomationsSyncParams): Promise<HouseServiceAutomationsSyncResult> {
    // Switch-off times taken over before the sync arrived: one taken over later may be missing from its list.
    const adoptedBefore = new Set(this.#adoptedDeadlines);
    return this.#serially(async () => {
      // Held until it is done, whatever happens on the way.
      this.#clearSyncGate();
      try {
        return await this.#sync(params, adoptedBefore);
      } finally {
        this.#helloPending = false;
        this.#release();
      }
    });
  }

  async #sync(
    params: HouseServiceAutomationsSyncParams,
    adoptedBefore: ReadonlySet<string>,
  ): Promise<HouseServiceAutomationsSyncResult> {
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

    if (params.timeZone !== undefined) {
      this.#store.setAutomationTimeZone(params.timeZone);
      this.#engine.setTimeZone(params.timeZone);
    }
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
    if (
      params.presence !== undefined &&
      (params.presenceVersion ?? 0) >= this.#store.getAutomationPresenceVersion()
    ) {
      this.#store.setAutomationPresence(params.presence, params.presenceVersion);
      this.#engine.syncPresence(params.presence);
    }
    // A switch-off time the server handed over and no longer keeps was cleared there while this one didn't hear it.
    if (params.serverDeadlineIds) {
      const kept = new Set<string>(params.serverDeadlineIds);
      for (const id of [...this.#adoptedDeadlines])
        if (adoptedBefore.has(id) && !kept.has(id))
          await this.#engine.dropDeadline(id as HouseAutomationDeadline['id']);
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

    // 6. Mark the server connected. The notices kept while it was away are in this answer, so the engine handing them
    //    over again isn't pushed; a new one from a run the sync started is kept and pushed once this is done. `sync`
    //    then releases the held triggers and replays the native state/event triggers received meanwhile.
    this.#serverConnected = true;
    const notices = {
      returned: new Set(pendingNotices.map(noticeKeyOf)),
      held: [] as HouseServiceAutomationNoticeRecord[],
    };
    this.#syncNotices = notices;
    try {
      this.#engine.setServerConnected(true);
      await this.#engine.flush();
    } finally {
      this.#syncNotices = null;
    }
    for (const notice of notices.held) this.#emitPush({ kind: 'push', event: 'automation_notice', notice });
    this.#pushFailedDeadlines();
    this.#touchLastActive(false);

    return {
      ackRevisions,
      stoppedIds,
      helpers,
      unsyncedRuns,
      pendingNotices,
    };
  }

  upsert(params: HouseServiceAutomationsUpsertParams): Promise<HouseServiceAutomationsUpsertResult> {
    return this.#serially(() => this.#upsert(params));
  }

  async #upsert(params: HouseServiceAutomationsUpsertParams): Promise<HouseServiceAutomationsUpsertResult> {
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

  remove(params: HouseServiceAutomationsRemoveParams): Promise<HouseServiceAutomationsRemoveResult> {
    return this.#serially(() => this.#remove(params));
  }

  async #remove(params: HouseServiceAutomationsRemoveParams): Promise<HouseServiceAutomationsRemoveResult> {
    const removed = this.#store.deleteAutomation(params.automationId);
    this.#engine.removeAutomation(params.automationId);
    await this.#engine.flush();
    return {
      automationId: params.automationId,
      removed,
      stopped: !this.hasActiveRun(params.automationId),
    };
  }

  updatePresence(params: HouseServiceAutomationsPresenceParams): Promise<{ applied: boolean }> {
    return this.#serially(() => this.#updatePresence(params));
  }

  #updatePresence(params: HouseServiceAutomationsPresenceParams): { applied: boolean } {
    if (params.version !== undefined && params.version < this.#store.getAutomationPresenceVersion())
      return { applied: false };
    if (params.all) {
      const prev = this.#store.getAutomationPresence();
      this.#store.setAutomationPresence(params.all, params.version);
      for (const personId of Object.keys(prev)) {
        if (!(personId in params.all)) this.#engine.removePresence(personId);
      }
      this.#engine.syncPresence(params.all);
      return { applied: true };
    }
    if (params.personId && params.state) {
      const current = this.#store.getAutomationPresence();
      current[params.personId] = params.state;
      this.#store.setAutomationPresence(current, params.version);
      this.#engine.onPresenceChange(params.personId, params.state);
      return { applied: true };
    }
    return { applied: false };
  }

  updateSpot(params: HouseServiceAutomationsSpotParams): Promise<{ applied: boolean }> {
    return this.#serially(() => {
      if (params.timeZone !== undefined) {
        this.#store.setAutomationTimeZone(params.timeZone);
        this.#engine.setTimeZone(params.timeZone);
      }
      this.#store.setAutomationSpot(params.spot);
      this.#engine.setSpot(params.spot);
      return { applied: true };
    });
  }

  applyRemoteHelper(
    params: HouseServiceAutomationsHelperParams,
  ): Promise<HouseServiceAutomationsHelperResult> {
    return this.#serially(() => this.#applyRemoteHelper(params));
  }

  async #applyRemoteHelper(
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

  runNow(params: HouseServiceAutomationsRunNowParams): Promise<HouseServiceAutomationsRunNowResult> {
    return this.#serially(() => {
      if (!this.#started) return { started: false };
      return { started: this.#engine.triggerAutomation(params.automationId) };
    });
  }

  /** Recorded runs are marked; with `page`, the next page of finished runs not yet recorded comes back. */
  ackRuns(params: HouseServiceAutomationsAckRunsParams): HouseServiceAutomationsAckRunsResult {
    const acked = this.#store.markAutomationRunsSynced(params.runIds);
    return params.page ? { acked, next: this.#store.listUnsyncedAutomationRuns() } : { acked };
  }

  /** The server recorded these valve and siren alerts: the settled ones can go. */
  ackDeadlines(params: HouseServiceAutomationsAckDeadlinesParams): { acked: number } {
    return { acked: this.#store.deleteSettledFailedDeadlines(params.deadlineIds) };
  }

  /**
   * The server's engine turned a valve or siren on through this service: its switch-off time is kept and enforced
   * here too, so it still goes off while the server is down.
   */
  adoptDeadline(deadline: HouseAutomationDeadline, confirmed: boolean): Promise<void> {
    if (!this.#started) return Promise.resolve();
    this.#adoptedDeadlines.add(deadline.id);
    return this.#engine.adoptDeadline(deadline, confirmed);
  }

  /** The server's engine cleared a switch-off time it handed over: this one goes too. */
  dropDeadline(
    params: HouseServiceAutomationsDropDeadlineParams,
  ): Promise<HouseServiceAutomationsDropDeadlineResult> {
    return this.#serially(async () => {
      if (!this.#adoptedDeadlines.has(params.deadlineId)) return { dropped: false };
      await this.#engine.dropDeadline(params.deadlineId);
      return { dropped: true };
    });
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

  #serially<T>(work: () => T | Promise<T>): Promise<T> {
    const next = this.#requests.then(work, work);
    this.#requests = next.catch(() => undefined);
    return next;
  }

  /** Holds triggers (and queues native inputs) for at most the gate's time; a hello with sync starts it again. */
  #hold(): void {
    this.#clearSyncGate();
    this.#awaitingSync = true;
    this.#engine.holdTriggers(true);
    this.#syncGateTimer = setTimeout(() => {
      this.#syncGateTimer = null;
      // No sync came: a server that said hello is there all the same.
      if (this.#helloPending) {
        this.#helloPending = false;
        this.#markConnected();
      }
      this.#release();
    }, this.#syncGateTimeoutMs);
    this.#syncGateTimer.unref?.();
  }

  #release(): void {
    this.#clearSyncGate();
    if (!this.#awaitingSync) return;
    this.#awaitingSync = false;
    this.#engine.holdTriggers(false);
    this.#replayQueuedNativeInputs();
  }

  #clearSyncGate(): void {
    if (this.#syncGateTimer) {
      clearTimeout(this.#syncGateTimer);
      this.#syncGateTimer = null;
    }
  }

  #markConnected(): void {
    this.#serverConnected = true;
    this.#engine.setServerConnected(true);
    this.#pushFailedDeadlines();
  }

  /** Valve and siren alerts from while the server was away, open or settled: it confirms each (`ackDeadlines`). */
  #pushFailedDeadlines(): void {
    for (const { resolvedAt, ...failed } of this.#store.listFailedDeadlines()) {
      this.#emitPush({
        kind: 'push',
        event: 'automation_deadline_failed',
        ...failed,
        ...(resolvedAt !== null ? { at: resolvedAt, resolved: true } : {}),
      });
    }
  }

  #settleFailedDeadline(deadlineId: string, at: number): void {
    const settled = this.#store.resolveFailedDeadline(deadlineId, at);
    if (settled && this.#serverConnected)
      this.#emitPush({ kind: 'push', event: 'automation_deadline_failed', ...settled, at, resolved: true });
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
    // The same deadline the server gives an action: a door only shortly after the rule decided it, anything else a
    // little later. An action that can't start by then doesn't start at all.
    const notAfter =
      this.#now() + (mapping.info.meta.doorKind ? HOUSE_SERVICE_DOOR_ACT_MS : HOUSE_SERVICE_ACT_MS);
    const res = await this.#act({
      instanceId: mapping.instanceId,
      deviceKey: mapping.deviceKey,
      capabilityKey: mapping.capabilityKey,
      kind: mapping.info.kind,
      action: command,
      notAfter,
    });
    const outcome: HouseActionOutcome = res.outcome;
    return {
      outcome,
      errorCode: res.errorCode,
      ...(mapping.info.deviceEnforcesTimeLimit ? { deviceEnforcedTimeLimit: true } : {}),
    };
  }

  #handleEmitNotice(notice: HouseAutomationNotice): void {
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
    const syncing = this.#syncNotices;
    if (syncing?.returned.has(noticeKeyOf(rec))) return;
    this.#store.savePendingNotice(ownerKey, rec);
    if (syncing) {
      syncing.held.push(rec);
      return;
    }
    if (this.#serverConnected) {
      this.#emitPush({ kind: 'push', event: 'automation_notice', notice: rec });
    }
  }

  #handleRunEvent(event: HouseAutomationRunEvent): void {
    const run = this.#runs.apply(event);
    if (run) {
      const { record, finished } = run;
      if (event.kind === 'run_started' && record.automationId) {
        let set = this.#activeRunsByAutomation.get(record.automationId);
        if (!set) {
          set = new Set();
          this.#activeRunsByAutomation.set(record.automationId, set);
        }
        set.add(record.runId);
      }
      if (finished) {
        this.#clearActiveRun(record.automationId, record.runId);
        this.#persistAndPushRun(record);
      } else if (event.kind === 'run_started') {
        this.#store.saveAutomationRun(record, false);
      }
      return;
    }
    // A valve or siren that is off at last settles through `onDeadlineCleared`, whatever cleared it.
    if (event.kind === 'deadline_enforced' && event.outcome !== 'done') {
      const dl = this.#deadlinesById.get(event.deadlineId);
      const failed: HouseFailedDeadline = {
        deadlineId: event.deadlineId,
        kindOfDeadline: event.kindOfDeadline,
        deviceId: event.deviceId,
        capabilityId: event.capabilityId,
        automationId: dl?.automationId ?? null,
        at: event.at,
      };
      // Each retry fails the same way: Whombat hears it once, when it starts failing.
      if (!this.#store.saveFailedDeadline(failed)) return;
      this.#log?.warn('house automation deadline shutoff failed', {
        deadlineId: event.deadlineId,
        kindOfDeadline: event.kindOfDeadline,
        deviceId: event.deviceId,
        capabilityId: event.capabilityId,
      });
      if (this.#serverConnected)
        this.#emitPush({ kind: 'push', event: 'automation_deadline_failed', ...failed });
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
