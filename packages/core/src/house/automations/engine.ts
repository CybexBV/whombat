/**
 * Pure house automation engine shared by the house service (`apps/house`) and the server's
 * direct-automation path. Clock, timers, and host effects are injected; no Node-only APIs or I/O.
 */
import type {
  HouseActionCommand,
  HouseActionOutcome,
  HouseCapabilityState,
  HouseClimateLimits,
  HouseTempUnit,
} from '../../domain/house.js';
import { type HouseSceneId, randomIdBody } from '../../ids.js';
import {
  automationHasOnlyAlarmTriggers,
  checkHouseAutomationAction,
  type HouseAllowlistCheckContext,
} from './allowlist.js';
import { DeadlineController } from './engine-deadlines.js';
import { type ActiveRun, executeAutomationStep, type HouseActionStep } from './engine-executor.js';
import { driveHouseRun, type HouseRunDriverDeps } from './engine-flow.js';
import { recoverInterruptedAction, restorePersistedHelpers } from './engine-recovery.js';
import {
  clearScheduleAnchors,
  clearSchedules,
  firstMissedClockTrigger,
  forgetChangedAnchors,
  type HelperScheduleLookup,
  planSchedules,
  type ScheduledTrigger,
} from './engine-schedules.js';
import { executeSoundAlarmSiren, type SoundAlarmSirenRequest } from './engine-siren.js';
import {
  ActionContextRegistry,
  capKey,
  deriveAlarmStatus,
  firedBySoundingAlarm,
  OfflineNoticeBuffer,
  RunRateLimiter,
  runOwnerKey,
  safeHostCall,
} from './engine-state.js';
import {
  applyEngineHelperAction,
  applyRemoteEngineHelper,
  computeNextEngineWake,
  runEngineTick,
  syncEngineHelpers,
  syncEngineScheduleHelpers,
} from './engine-tick.js';
import {
  type PendingHold,
  presenceTriggerHolds,
  processCapabilityEvent,
  processCapabilityStateChange,
  processPresenceTransition,
  rebuildHoldsOnStart,
  type TriggerDeviceRef,
} from './engine-triggers.js';
import type {
  HouseApplyHelperResult,
  HouseAutomationActionContext,
  HouseAutomationDeadline,
  HouseAutomationEngineOptions,
  HouseAutomationExecuteResult,
  HouseAutomationHost,
  HouseAutomationNotice,
  HouseAutomationPendingAction,
  HouseAutomationRecoveryState,
  HouseAutomationRunEvent,
  HouseAutomationStartupReport,
  HouseCapabilityEventInput,
  HouseEngineClock,
  HouseEngineTimerHandle,
  HouseEngineTimers,
  HouseRemoteHelperUpdate,
  HouseStateChangeInput,
} from './engine-types.js';
import { HouseWaitingRuns } from './engine-waits.js';
import { evaluateHouseConditions, type HouseConditionEvalContext } from './evaluate.js';
import {
  BURST_WINDOW_MS,
  DEFAULT_MAX_RUNS_PER_BURST,
  EVENT_FRESHNESS_MS,
  type HouseAlarmStatus,
  type HouseAutomationCapabilityInfo,
  type HouseAutomationCondition,
  type HouseAutomationEntry,
  type HouseAutomationMode,
  type HouseAutomationSpot,
  type HouseAutomationStep,
  type HouseDeadlineId,
  type HouseHelperDefinition,
  type HouseHelperId,
  type HouseHelperOperation,
  type HouseHelperState,
  type HousePresenceState,
  type HouseSceneDefinition,
  type HouseSequenceDefinition,
  type HouseSequenceId,
  MAX_EXPANDED_STEPS,
  MAX_RECOVERY_REPLAY_AGE_MS,
  MISSED_SCHEDULE_GRACE_MS,
} from './model.js';

export * from './engine-types.js';

/** Clamp timer delays safely below Node's 32-bit signed setTimeout ceiling (~24.8 days). */
const MAX_TIMEOUT_MS = 1_000_000_000;
const DEFAULT_CONTEXT_TTL_MS = 5 * 60_000;
const DEFAULT_DEADLINE_RETRY_MS = 30_000;

export class HouseAutomationEngine {
  private readonly clock: HouseEngineClock;
  private readonly timers: HouseEngineTimers;
  private readonly host: HouseAutomationHost;
  private readonly missedScheduleGraceMs: number;
  private readonly maxStepsPerRun: number;
  private readonly recoveryReplayMaxAgeMs: number;
  private readonly eventFreshnessMs: number;
  private readonly idGenerator: (prefix: string) => string;
  private readonly contexts: ActionContextRegistry;
  private readonly rateLimiter: RunRateLimiter;
  private readonly offlineNotices = new OfflineNoticeBuffer();
  private readonly deadlines: DeadlineController;
  private readonly runDeps: HouseRunDriverDeps;

  private started = false;
  private wakeHandle: HouseEngineTimerHandle | null = null;
  private wakeAt: number | null = null;

  private spot: HouseAutomationSpot | null = null;
  private timeZone: string | null = null;
  private houseClimateLimits: HouseClimateLimits | null = null;
  private houseTempUnit: HouseTempUnit = 'C';
  private explicitAlarmStatus: HouseAlarmStatus | null = null;
  private alarmFiringStartedAt: number | null = null;
  private serverConnected = true;
  /** Trigger starts held until the newest revisions arrive (`holdTriggers`). */
  private heldStarts: Map<
    string,
    {
      id: string;
      kind: string;
      revision: number;
      triggerId: string | null;
      triggerDevice: TriggerDeviceRef | null;
    }
  > | null = null;

  private readonly automations = new Map<string, HouseAutomationEntry>();
  private readonly sequences = new Map<HouseSequenceId, HouseSequenceDefinition>();
  private readonly scenes = new Map<HouseSceneId, HouseSceneDefinition>();
  private readonly capabilities = new Map<string, HouseAutomationCapabilityInfo>();
  private readonly capabilityStates = new Map<string, HouseCapabilityState>();
  private readonly helperDefs = new Map<HouseHelperId, HouseHelperDefinition>();
  private readonly helperStates = new Map<HouseHelperId, HouseHelperState>();
  private readonly presence = new Map<string, HousePresenceState>();

  private readonly activeRuns = new Map<string, ActiveRun>();
  /** Runs waiting in a `wait_for`, by the id of their stand-in trigger entry. */
  private readonly waits = new HouseWaitingRuns({
    now: () => this.clock.now(),
    conditionContext: () => this.buildConditionContext(),
    forgetHolds: (entryId) => this.clearHoldsForAutomation(entryId),
    resume: (run) => this.trackTask(this.driveRun(run)),
    rescheduleWakeup: () => this.rescheduleWakeup(),
  });
  private readonly holds = new Map<string, PendingHold>();
  private readonly schedules = new Map<string, ScheduledTrigger>();
  private readonly scheduleAnchors = new Map<string, number>();
  private readonly soundedSirens = new Set<string>();
  private readonly inflightTasks = new Set<Promise<void>>();

  constructor(options: HouseAutomationEngineOptions) {
    this.clock = options.clock;
    this.timers = options.timers;
    this.host = options.host;
    this.missedScheduleGraceMs = options.missedScheduleGraceMs ?? MISSED_SCHEDULE_GRACE_MS;
    this.maxStepsPerRun = options.maxStepsPerRun ?? MAX_EXPANDED_STEPS;
    this.recoveryReplayMaxAgeMs = options.recoveryReplayMaxAgeMs ?? MAX_RECOVERY_REPLAY_AGE_MS;
    this.eventFreshnessMs = options.eventFreshnessMs ?? EVENT_FRESHNESS_MS;
    this.idGenerator = options.idGenerator ?? ((prefix) => `${prefix}_${randomIdBody(12)}`);
    this.contexts = new ActionContextRegistry(options.contextTtlMs ?? DEFAULT_CONTEXT_TTL_MS);
    this.rateLimiter = new RunRateLimiter(
      options.maxRunsPerBurst ?? DEFAULT_MAX_RUNS_PER_BURST,
      options.burstWindowMs ?? BURST_WINDOW_MS,
    );
    this.deadlines = new DeadlineController({
      clock: this.clock,
      host: this.host,
      retryIntervalMs: options.deadlineRetryIntervalMs ?? DEFAULT_DEADLINE_RETRY_MS,
      nextDeadlineId: () => this.nextId('hdl') as HouseDeadlineId,
      registerContext: (automationId) => this.registerContext(automationId, null),
      registerExternalContext: (contextId, automationId) =>
        this.contexts.register(contextId, automationId, null, this.clock.now()),
      safeExecuteCapability: (req) => this.safeExecuteCapability(req),
      emitEvent: (ev) => this.emitEvent(ev),
      rescheduleWakeup: () => this.rescheduleWakeup(),
    });
    this.runDeps = {
      maxStepsPerRun: this.maxStepsPerRun,
      now: () => this.clock.now(),
      checkRunRevisionFresh: (run) => this.checkRunRevisionFresh(run),
      checksHold: (run, conditions) => this.checksHold(run, conditions),
      beginWaitFor: (run, step, stepIndex) => this.waits.begin(run, step, stepIndex),
      executeStep: (run, step, stepIndex) => this.executeStep(run, step, stepIndex),
      emitEvent: (ev) => this.emitEvent(ev),
      completeRun: (run) => this.completeRun(run),
      finishCancelledRun: (run) => this.finishCancelledRun(run),
      releaseWait: (run) => this.waits.release(run),
      rescheduleWakeup: () => this.rescheduleWakeup(),
    };
  }

  // -------------------------------------------------------------------------------------------------------------
  // Lifecycle & Crash Recovery
  // -------------------------------------------------------------------------------------------------------------

  async start(recovery: HouseAutomationRecoveryState = {}): Promise<HouseAutomationStartupReport> {
    const now = this.clock.now();
    const report: HouseAutomationStartupReport = {
      enforcedDeadlines: [],
      replayedActions: [],
      uncertainActions: [],
      skippedStaleActions: [],
      missedSchedules: [],
      rebuiltHolds: 0,
      firedOverdueHolds: 0,
    };

    try {
      // 1. Enforce overdue watering/siren deadlines FIRST before any save hook or recovery work.
      report.enforcedDeadlines = await this.deadlines.restoreAndEnforceOverdue(recovery.deadlines ?? [], now);

      if (recovery.scheduleAnchors) {
        for (const [key, anchor] of Object.entries(recovery.scheduleAnchors)) {
          this.scheduleAnchors.set(key, anchor);
        }
      }

      if (recovery.pendingNotices) {
        for (const notice of recovery.pendingNotices) {
          this.offlineNotices.record(runOwnerKey(notice.automationId, notice.sequenceId), notice);
        }
      }

      // 2. Restore persisted helper states with newest-wins (settling expired running timers to idle).
      await restorePersistedHelpers({
        persisted: recovery.helperStates,
        helperDefs: this.helperDefs,
        helperStates: this.helperStates,
        host: this.host,
        now,
      });
      this.syncScheduleHelperStates(now, false);

      // 3. Reconcile alarm firing start: prefer the alarm's own start time when newer than saved,
      //    and persist what start() settles on (or clear a stale saved start when not firing).
      const initialAlarm = this.currentAlarmStatus();
      const savedFiringStart =
        recovery.alarmFiringStartedAt != null ? Math.min(recovery.alarmFiringStartedAt, now) : null;
      if (initialAlarm.firing) {
        const ownStart = this.alarmOwnFiringStart(now);
        if (ownStart !== null && savedFiringStart !== null) {
          this.alarmFiringStartedAt = Math.max(ownStart, savedFiringStart);
        } else {
          this.alarmFiringStartedAt = ownStart ?? savedFiringStart ?? now;
        }
        await safeHostCall(() => this.host.onAlarmFiringChanged?.(this.alarmFiringStartedAt));
      } else {
        this.alarmFiringStartedAt = null;
        if (recovery.alarmFiringStartedAt != null) {
          await safeHostCall(() => this.host.onAlarmFiringChanged?.(null));
        }
      }

      // 4. Reconcile interrupted actions: replay only recent, current-revision, idempotent, permitted ones.
      for (const pending of recovery.pendingActions ?? []) {
        await recoverInterruptedAction({
          pending,
          now,
          maxReplayAgeMs: this.recoveryReplayMaxAgeMs,
          report,
          isCurrent: this.isPendingActionStillCurrent(pending),
          capabilities: this.capabilities,
          allowlistCtx: this.buildAllowlistContext('run', false),
          host: this.host,
          registerContext: (autId, seqId) => this.registerContext(autId, seqId),
          registerExternalContext: (ctxId, autId, seqId) =>
            this.contexts.register(ctxId, autId, seqId, this.clock.now()),
          safeExecuteCapability: (req) => this.safeExecuteCapability(req),
          emitEvent: (ev) => this.emitEvent(ev),
        });
      }

      // 5. Mark started, silence any sirens that should not be sounding, and flush offline notices.
      this.started = true;
      const alarmAtStart = this.currentAlarmStatus();
      if (!(alarmAtStart.armed && alarmAtStart.firing)) {
        this.soundedSirens.clear();
        await this.deadlines.shutOffActiveOrOnSirens(
          alarmAtStart.armed ? 'alarm_stopped' : 'alarm_disarmed',
          this.capabilities,
          this.capabilityStates,
        );
      }

      if (this.serverConnected && this.offlineNotices.size > 0) {
        await this.flushOfflineNoticesSafe();
      }

      // 6. Report missed schedules and schedule future time triggers.
      for (const entry of this.automations.values()) {
        if (!entry.enabled) continue;
        if (recovery.lastActiveAt !== undefined && recovery.lastActiveAt < now) {
          entry.program.triggers.forEach((trigger, idx) => {
            const key = `${entry.id}:${idx}`;
            const dueAt = firstMissedClockTrigger(
              trigger,
              recovery.lastActiveAt as number,
              now,
              this.spot,
              this.scheduleAnchors.get(key),
              this.helperScheduleLookup(),
              this.effectiveTimeZone(),
            );
            if (dueAt !== null) {
              report.missedSchedules.push({ automationId: entry.id, triggerIndex: idx, dueAt });
              this.emitEvent({
                kind: 'schedule_missed',
                automationId: entry.id,
                triggerIndex: idx,
                dueAt,
                at: now,
              });
            }
          });
        }
        this.rebuildSchedulesForAutomation(entry);
      }

      // 7. Rebuild held triggers (`forSeconds`) from current state `lastChanged` and helper `changedAt`.
      const holdStats = rebuildHoldsOnStart({
        automations: this.automations.values(),
        world: this.worldView(),
        now,
        lastActiveAt: recovery.lastActiveAt,
        cb: this.triggerCallbacks(),
      });
      report.rebuiltHolds = holdStats.rebuiltHolds;
      report.firedOverdueHolds = holdStats.firedOverdueHolds;
    } finally {
      this.started = true;
      this.rescheduleWakeup();
    }

    return report;
  }

  stop(): void {
    this.started = false;
    this.cancelWakeup();
    const now = this.clock.now();
    for (const run of this.activeRuns.values()) {
      run.cancelled = true;
      run.cancelReason = 'stopped';
      run.waitUntil = null;
      // A run waiting in a `wait_for` ends with the engine like one in a `wait`: nothing resumes it at the next start.
      run.waitFor = null;
      this.emitEvent({
        kind: 'run_stopped',
        runId: run.runId,
        automationId: run.automationId,
        sequenceId: run.sequenceId,
        reason: 'stopped',
        at: now,
      });
    }
    this.activeRuns.clear();
    this.waits.clear();
    this.holds.clear();
  }

  async flush(): Promise<void> {
    while (this.inflightTasks.size > 0) await Promise.all([...this.inflightTasks]);
  }

  // -------------------------------------------------------------------------------------------------------------
  // Configuration & World Sync
  // -------------------------------------------------------------------------------------------------------------

  setSpot(spot: HouseAutomationSpot | null): void {
    this.spot = spot;
    if (!this.started) return;
    this.syncScheduleHelperStates(this.clock.now(), false);
    for (const entry of this.automations.values()) {
      if (entry.enabled) this.rebuildSchedulesForAutomation(entry);
    }
    this.rescheduleWakeup();
  }

  /** Sets the fallback IANA time zone used when the house has no geographic place (`spot`) set. */
  setTimeZone(timeZone: string | null): void {
    this.timeZone = timeZone;
    if (!this.started) return;
    this.syncScheduleHelperStates(this.clock.now(), false);
    for (const entry of this.automations.values()) {
      if (entry.enabled) this.rebuildSchedulesForAutomation(entry);
    }
    this.rescheduleWakeup();
  }

  private effectiveTimeZone(): string | null {
    return this.spot?.timeZone ?? this.timeZone;
  }

  setHouseClimateLimits(
    limits: HouseClimateLimits | null,
    tempUnit: HouseTempUnit = this.houseTempUnit,
  ): void {
    this.houseClimateLimits = limits;
    this.houseTempUnit = tempUnit;
  }

  setAlarmStatus(status: HouseAlarmStatus | null): void {
    const prev = this.currentAlarmStatus();
    this.explicitAlarmStatus = status;
    this.handleAlarmTransition(prev, this.clock.now(), this.started);
  }

  /**
   * Sounds a configured siren for the house alarm mode through this engine's crash-surviving deadline
   * tracker (strictly capped at `SIREN_MAX_RUN_SECONDS` = 5 minutes per alarm firing).
   */
  soundAlarmSiren(req: SoundAlarmSirenRequest): Promise<HouseActionOutcome> {
    return executeSoundAlarmSiren(
      {
        clock: this.clock,
        deadlines: this.deadlines,
        capabilities: this.capabilities,
        soundedSirens: this.soundedSirens,
        currentAlarmStatus: () => this.currentAlarmStatus(),
        getAlarmFiringStartedAt: () => this.alarmFiringStartedAt,
        nextId: (prefix) => this.nextId(prefix),
        registerContext: (automationId, sequenceId) => this.registerContext(automationId, sequenceId),
        registerExternalContext: (contextId) =>
          this.contexts.register(contextId, null, null, this.clock.now()),
        safeExecuteCapability: (execReq) => this.safeExecuteCapability(execReq),
      },
      req,
    );
  }

  /** Immediately switches off every siren capability and clears active siren deadlines. */
  async silenceAlarmSirens(reason: 'alarm_disarmed' | 'alarm_stopped' = 'alarm_disarmed'): Promise<void> {
    this.soundedSirens.clear();
    await this.deadlines.shutOffAllSirens(reason, this.capabilities);
  }

  /**
   * A new cause while the alarm already sounds (a fire during a break-in alarm) is a firing of its own: the sirens'
   * five minutes start again from it, also for a siren still sounding from the first one.
   */
  restartAlarmFiring(firingStartedAt: number): void {
    if (!this.currentAlarmStatus().firing) return;
    this.alarmFiringStartedAt = Math.min(firingStartedAt, this.clock.now());
    if (this.started) {
      this.trackSafeCall(() => this.host.onAlarmFiringChanged?.(this.alarmFiringStartedAt));
    }
  }

  /** Drops the deadlines of sirens that left the house with their source; nothing can switch them any more. */
  async forgetSirenDeadlines(sirens: readonly { deviceId: string; capabilityId: string }[]): Promise<void> {
    for (const s of sirens) {
      this.soundedSirens.delete(capKey(s.deviceId, s.capabilityId));
      await this.deadlines.clearIfActive(s.deviceId, s.capabilityId, 'removed');
    }
  }

  setServerConnected(connected: boolean): void {
    this.serverConnected = connected;
    if (connected && this.offlineNotices.size > 0) {
      this.trackTask(this.flushOfflineNoticesSafe());
    }
  }

  /**
   * Holds every trigger start (state, events, schedules, sun, intervals, timers) until released, then starts each held
   * automation once if it is still the same revision. A restarted or reconnected engine holds until it has the newest
   * revisions, so an older copy never runs once more, nor starts a changed one at its own time. Starting one by hand
   * isn't held.
   */
  holdTriggers(held: boolean): void {
    if (held) {
      this.heldStarts ??= new Map();
      return;
    }
    const pending = this.heldStarts;
    this.heldStarts = null;
    if (!pending || !this.started) return;
    for (const item of pending.values()) {
      const entry = this.automations.get(item.id);
      // Only the copy whose trigger fired starts: a changed one has its own triggers and times.
      if (
        entry?.enabled &&
        entry.program.revision === item.revision &&
        entry.program.triggers.some((t) => t.kind === item.kind)
      )
        this.maybeStartAutomation(entry, item.kind, false, item.triggerId, item.triggerDevice);
    }
    this.rescheduleWakeup();
  }

  /** A valve's or siren's switch-off time the other engine set when it turned it on here (`DeadlineController.adopt`). */
  adoptDeadline(deadline: HouseAutomationDeadline, confirmed: boolean): Promise<void> {
    return this.deadlines.adopt(deadline, confirmed);
  }

  /** Drops an adopted switch-off time once the engine that set it cleared it. */
  dropDeadline(deadlineId: HouseDeadlineId): Promise<void> {
    return this.deadlines.clearById(deadlineId, 'cleared_elsewhere');
  }

  pendingNotices(): HouseAutomationNotice[] {
    return this.offlineNotices.peekSorted();
  }

  snapshotScheduleAnchors(): Record<string, number> {
    return Object.fromEntries(this.scheduleAnchors);
  }

  syncCapabilities(
    entries: readonly { info: HouseAutomationCapabilityInfo; state?: HouseCapabilityState }[],
  ): void {
    const prevAlarm = this.currentAlarmStatus();
    this.capabilities.clear();
    for (const entry of entries) {
      const k = capKey(entry.info.deviceId, entry.info.capabilityId);
      this.capabilities.set(k, entry.info);
      if (entry.state) this.capabilityStates.set(k, entry.state);
    }
    this.handleAlarmTransition(prevAlarm, this.clock.now(), this.started);
  }

  upsertCapability(info: HouseAutomationCapabilityInfo, state?: HouseCapabilityState): void {
    const prevAlarm = info.kind === 'alarm' ? this.currentAlarmStatus() : null;
    const k = capKey(info.deviceId, info.capabilityId);
    this.capabilities.set(k, info);
    if (state) this.capabilityStates.set(k, state);
    if (prevAlarm) this.handleAlarmTransition(prevAlarm, this.clock.now(), this.started);
  }

  syncScenes(scenes: readonly HouseSceneDefinition[]): void {
    this.scenes.clear();
    for (const s of scenes) this.scenes.set(s.id, s);
  }

  syncHelpers(
    defs: readonly HouseHelperDefinition[],
    states?: Readonly<Record<string, HouseHelperState>>,
  ): void {
    syncEngineHelpers(
      {
        now: this.clock.now(),
        spot: this.spot,
        timeZone: this.effectiveTimeZone(),
        helperDefs: this.helperDefs,
        helperStates: this.helperStates,
      },
      defs,
      states,
    );
    if (this.started) {
      this.syncScheduleHelperStates(this.clock.now(), false);
      this.rebuildSchedulesForDatetimeHelpers();
      this.rescheduleWakeup();
    }
  }

  /**
   * Applies a remote helper state update using last-writer-wins (`changedAt`).
   * Newer remote updates win, update local triggers without echoing back to `onHelperChanged`;
   * equal or older remote updates are ignored.
   */
  applyHelper(remote: HouseRemoteHelperUpdate): HouseApplyHelperResult {
    return applyRemoteEngineHelper(
      {
        now: this.clock.now(),
        helperDefs: this.helperDefs,
        helperStates: this.helperStates,
        holds: this.holds,
        triggerEntries: () => this.triggerEntries(),
        triggerCallbacks: () => this.triggerCallbacks(),
        onTriggerFired: (entry, kind, tid) => this.onTriggerFired(entry, kind, tid),
        started: this.started,
        rebuildDatetimeSchedules: (id) => this.rebuildSchedulesForDatetimeHelpers(id),
        rescheduleWakeup: () => this.rescheduleWakeup(),
      },
      remote,
    );
  }

  syncPresence(snapshot: Readonly<Record<string, HousePresenceState>>): void {
    this.presence.clear();
    for (const [personId, state] of Object.entries(snapshot)) this.presence.set(personId, state);
  }

  removePresence(personId: string): void {
    this.presence.delete(personId);
    for (const [holdKey, hold] of [...this.holds]) {
      if (hold.trigger.kind !== 'presence') continue;
      if (
        hold.personId === personId ||
        hold.trigger.personId === personId ||
        !presenceTriggerHolds(this.presence, hold.trigger, hold.personId)
      ) {
        this.holds.delete(holdKey);
      }
    }
    if (this.started) this.rescheduleWakeup();
  }

  upsertSequence(sequence: HouseSequenceDefinition): boolean {
    const existing = this.sequences.get(sequence.id);
    if (existing && sequence.revision < existing.revision) return false;
    this.sequences.set(sequence.id, sequence);
    if (existing && sequence.revision > existing.revision) {
      this.cancelRunsUsingSequenceRevision(sequence.id, sequence.revision);
    }
    return true;
  }

  removeSequence(sequenceId: HouseSequenceId): void {
    this.sequences.delete(sequenceId);
    this.rateLimiter.clear(runOwnerKey(null, sequenceId));
    this.cancelRunsUsingSequenceRevision(sequenceId, Number.POSITIVE_INFINITY);
  }

  syncSequences(sequences: readonly HouseSequenceDefinition[]): void {
    const incoming = new Set<HouseSequenceId>();
    for (const s of sequences) {
      incoming.add(s.id);
      this.upsertSequence(s);
    }
    for (const id of [...this.sequences.keys()]) {
      if (!incoming.has(id)) this.removeSequence(id);
    }
  }

  upsertAutomation(entry: HouseAutomationEntry): boolean {
    const existing = this.automations.get(entry.id);
    if (existing && entry.program.revision < existing.program.revision) return false;
    this.automations.set(entry.id, entry);

    const revisionAdvanced = existing !== undefined && entry.program.revision > existing.program.revision;
    const disabled = !entry.enabled;
    if (revisionAdvanced || disabled) {
      this.clearHoldsForAutomation(entry.id);
      this.stopActiveRunForOwner(runOwnerKey(entry.id, null), disabled ? 'disabled' : 'revision_changed', {
        onlyBelowRevision: disabled ? undefined : entry.program.revision,
      });
    }

    const scheduleRelevantChange =
      !existing ||
      existing.enabled !== entry.enabled ||
      existing.program.revision !== entry.program.revision ||
      JSON.stringify(existing.program.triggers) !== JSON.stringify(entry.program.triggers);

    if (this.started && scheduleRelevantChange) {
      if (existing) {
        forgetChangedAnchors(
          this.scheduleAnchors,
          entry.id,
          existing.program.triggers,
          entry.program.triggers,
        );
      }
      if (entry.enabled) this.rebuildSchedulesForAutomation(entry);
      else clearSchedules(this.schedules, entry.id);
      this.rescheduleWakeup();
    }
    return true;
  }

  removeAutomation(automationId: string): void {
    this.automations.delete(automationId);
    this.rateLimiter.clear(runOwnerKey(automationId, null));
    this.clearHoldsForAutomation(automationId);
    clearSchedules(this.schedules, automationId);
    clearScheduleAnchors(this.scheduleAnchors, automationId);
    this.stopActiveRunForOwner(runOwnerKey(automationId, null), 'removed');
    if (this.started) this.rescheduleWakeup();
  }

  syncAutomations(entries: readonly HouseAutomationEntry[]): void {
    const incoming = new Set<string>();
    for (const entry of entries) {
      incoming.add(entry.id);
      this.upsertAutomation(entry);
    }
    for (const id of [...this.automations.keys()]) {
      if (!incoming.has(id)) this.removeAutomation(id);
    }
  }

  // -------------------------------------------------------------------------------------------------------------
  // Live Inputs
  // -------------------------------------------------------------------------------------------------------------

  onStateChange(change: HouseStateChangeInput): void {
    const now = this.clock.now();
    const prevAlarm = this.currentAlarmStatus();
    const k = capKey(change.deviceId, change.capabilityId);
    const prevState = this.capabilityStates.get(k) ?? null;
    this.capabilityStates.set(k, change.state);

    const capInfo = this.capabilities.get(k);
    if (!capInfo) return;

    if (change.state.available && change.state.on === true) {
      this.deadlines.noteObservedOn(change.deviceId, change.capabilityId);
    }
    if (change.state.available && change.state.on === false) {
      this.trackTask(
        this.deadlines.clearOnObservedOff(change.deviceId, change.capabilityId, change.state.lastChanged),
      );
    }
    if (capInfo.kind === 'alarm') {
      this.handleAlarmTransition(prevAlarm, now, this.started);
    }
    if (!this.started) return;

    const origin = this.contexts.lookup(change.contextId, now);
    processCapabilityStateChange({
      change,
      prevState,
      capInfo,
      originAutomationId: change.originAutomationId ?? origin?.automationId ?? null,
      now,
      holds: this.holds,
      automations: this.triggerEntries(),
      cb: this.triggerCallbacks(),
    });
    this.waits.settle(change.deviceId, change.capabilityId);
    this.rescheduleWakeup();
  }

  onEvent(event: HouseCapabilityEventInput): void {
    if (!this.started) return;
    const now = this.clock.now();
    const origin = this.contexts.lookup(event.contextId, now);
    processCapabilityEvent({
      event,
      now,
      eventFreshnessMs: this.eventFreshnessMs,
      originAutomationId: origin?.automationId ?? null,
      automations: this.triggerEntries(),
      startAutomation: (entry, kind, tid, td) => this.onTriggerFired(entry, kind, tid, td),
    });
    this.rescheduleWakeup();
  }

  onPresenceChange(personId: string, state: HousePresenceState): void {
    const prev = new Map(this.presence);
    this.presence.set(personId, state);
    if (!this.started) return;

    processPresenceTransition({
      prev,
      next: this.presence,
      now: this.clock.now(),
      holds: this.holds,
      automations: this.triggerEntries(),
      cb: this.triggerCallbacks(),
    });
    this.rescheduleWakeup();
  }

  async applyHelperOperation(
    helperId: HouseHelperId,
    operation: HouseHelperOperation,
  ): Promise<ReturnType<typeof checkHouseAutomationAction>> {
    const check = checkHouseAutomationAction(
      { kind: 'helper', helperId, operation, onError: 'stop' },
      this.buildAllowlistContext('run', false),
    );
    if (!check.allowed) return check;
    await this.applyHelperAction(helperId, operation, null);
    return check;
  }

  triggerAutomation(automationId: string, opts: { skipConditions?: boolean } = {}): boolean {
    if (!this.started) return false;
    const entry = this.automations.get(automationId);
    if (!entry?.enabled) return false;
    return this.maybeStartAutomation(entry, 'manual', opts.skipConditions === true);
  }

  runSequence(sequenceId: HouseSequenceId): boolean {
    if (!this.started) return false;
    const seq = this.sequences.get(sequenceId);
    if (!seq) return false;
    return this.startOwnerRun({
      automationId: null,
      sequenceId: seq.id,
      revision: seq.revision,
      mode: seq.mode,
      maxRunsPerHour: seq.maxRunsPerHour,
      steps: seq.steps,
      triggeredByAlarm: false,
      triggerKind: 'sequence',
    });
  }

  // -------------------------------------------------------------------------------------------------------------
  // Clock Ticks & Inspection
  // -------------------------------------------------------------------------------------------------------------

  nextWakeAt(): number | null {
    return computeNextEngineWake({
      now: this.clock.now(),
      spot: this.spot,
      timeZone: this.effectiveTimeZone(),
      deadlines: this.deadlines,
      helperDefs: this.helperDefs,
      helperStates: this.helperStates,
      holds: this.holds,
      activeRuns: this.activeRuns,
      schedules: this.schedules,
    });
  }

  tick(): void {
    if (!this.started) return;
    const now = this.clock.now();
    try {
      runEngineTick({
        now,
        spot: this.spot,
        timeZone: this.effectiveTimeZone(),
        missedScheduleGraceMs: this.missedScheduleGraceMs,
        host: this.host,
        contexts: this.contexts,
        deadlines: this.deadlines,
        waits: this.waits,
        automations: this.automations,
        helperDefs: this.helperDefs,
        helperStates: this.helperStates,
        holds: this.holds,
        activeRuns: this.activeRuns,
        schedules: this.schedules,
        worldView: () => this.worldView(),
        triggerEntries: () => this.triggerEntries(),
        triggerCallbacks: () => this.triggerCallbacks(),
        helperScheduleLookup: () => this.helperScheduleLookup(),
        onTriggerFired: (entry, kind, tid, td) => this.onTriggerFired(entry, kind, tid, td),
        maybeStartAutomation: (entry, kind, skip, tid, td) =>
          this.maybeStartAutomation(entry, kind, skip, tid, td),
        driveRun: (run) => this.driveRun(run),
        trackTask: (p) => this.trackTask(p),
        trackSafeCall: (fn) => this.trackSafeCall(fn),
        emitEvent: (ev) => this.emitEvent(ev),
      });
    } finally {
      this.rescheduleWakeup();
    }
  }

  /** Whether a run is still going and not told to stop (a step waiting on a person ends its wait when it isn't). */
  isRunLive(runId: string): boolean {
    for (const run of this.activeRuns.values()) if (run.runId === runId) return !run.cancelled;
    return false;
  }

  snapshotDeadlines(): HouseAutomationDeadline[] {
    return this.deadlines.snapshot();
  }

  snapshotHelperStates(): Record<HouseHelperId, HouseHelperState> {
    return Object.fromEntries(this.helperStates) as Record<HouseHelperId, HouseHelperState>;
  }

  activeRunIds(): string[] {
    return [...this.activeRuns.values()].filter((r) => !r.cancelled).map((r) => r.runId);
  }

  /** The runs waiting in a `wait_for`, also ones nothing would resume any more. */
  waitingRunIds(): string[] {
    return this.waits.runIds();
  }

  // -------------------------------------------------------------------------------------------------------------
  // Internal Execution & Helpers
  // -------------------------------------------------------------------------------------------------------------

  private nextId(prefix: string): string {
    return this.idGenerator(prefix);
  }

  private trackTask(p: Promise<unknown>): void {
    const wrapped = p
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        this.inflightTasks.delete(wrapped);
      });
    this.inflightTasks.add(wrapped);
  }

  private trackSafeCall(fn: () => unknown): void {
    this.trackTask(safeHostCall(fn));
  }

  private emitEvent(event: HouseAutomationRunEvent): void {
    try {
      this.host.onRunEvent?.(event);
    } catch {
      // Host observers must never break engine state transitions.
    }
  }

  private worldView() {
    return {
      capabilities: this.capabilities,
      capabilityStates: this.capabilityStates,
      helperStates: this.helperStates,
      presence: this.presence,
    };
  }

  private triggerCallbacks() {
    return {
      setHold: (hold: PendingHold) => this.holds.set(hold.key, hold),
      deleteHold: (key: string) => this.holds.delete(key),
      startAutomation: (
        entry: HouseAutomationEntry,
        kind: string,
        tid?: string | null,
        td?: TriggerDeviceRef | null,
      ) => this.onTriggerFired(entry, kind, tid, td),
    };
  }

  private currentAlarmStatus(): HouseAlarmStatus {
    return deriveAlarmStatus(
      this.explicitAlarmStatus,
      this.capabilities,
      this.capabilityStates,
      this.alarmFiringStartedAt,
    );
  }

  private alarmOwnFiringStart(now: number): number | null {
    if (this.explicitAlarmStatus?.firing && this.explicitAlarmStatus.firingStartedAt != null) {
      return Math.min(this.explicitAlarmStatus.firingStartedAt, now);
    }
    let latest: number | null = null;
    for (const [k, info] of this.capabilities) {
      if (info.kind !== 'alarm') continue;
      const st = this.capabilityStates.get(k);
      if (!st?.available || st.alarmState?.toLowerCase() !== 'triggered' || !st.lastChanged) continue;
      const parsed = Date.parse(st.lastChanged);
      if (!Number.isFinite(parsed)) continue;
      const clamped = Math.min(parsed, now);
      if (latest === null || clamped > latest) latest = clamped;
    }
    return latest;
  }

  private handleAlarmTransition(prev: HouseAlarmStatus, now: number, allowShutoff: boolean): void {
    const next = this.currentAlarmStatus();
    if (!prev.firing && next.firing) {
      this.alarmFiringStartedAt = this.alarmOwnFiringStart(now) ?? now;
      if (this.started) {
        this.trackSafeCall(() => this.host.onAlarmFiringChanged?.(this.alarmFiringStartedAt));
      }
    } else if (prev.firing && !next.firing) {
      this.alarmFiringStartedAt = null;
      if (this.started) {
        this.trackSafeCall(() => this.host.onAlarmFiringChanged?.(null));
      }
    }

    if (!allowShutoff) return;
    // Switch sirens off only on an actual alarm disarm or stop-firing transition;
    // startup handles prior states once, and deadline retries handle offline devices.
    if (prev.armed && !next.armed) {
      this.soundedSirens.clear();
      this.trackTask(this.deadlines.shutOffAllSirens('alarm_disarmed', this.capabilities));
    } else if (prev.firing && !next.firing) {
      this.soundedSirens.clear();
      this.trackTask(this.deadlines.shutOffAllSirens('alarm_stopped', this.capabilities));
    }
  }

  private async flushOfflineNoticesSafe(): Promise<void> {
    const entries = this.offlineNotices.entriesSorted();
    for (const [ownerKey, notice] of entries) {
      if (!this.serverConnected) break;
      try {
        await this.host.emitNotice(notice);
        if (this.offlineNotices.get(ownerKey) === notice) {
          this.offlineNotices.delete(ownerKey);
          await safeHostCall(() => this.host.onPendingNoticeCleared?.(ownerKey));
        }
      } catch {
        // Leave undelivered notice buffered for the next connection cycle.
      }
    }
  }

  private cancelWakeup(): void {
    if (this.wakeHandle) {
      this.wakeHandle.cancel();
      this.wakeHandle = null;
    }
    this.wakeAt = null;
  }

  private rescheduleWakeup(): void {
    if (!this.started) {
      this.cancelWakeup();
      return;
    }
    const target = this.nextWakeAt();
    if (target === null) {
      this.cancelWakeup();
      return;
    }
    if (this.wakeHandle && this.wakeAt === target) return;
    this.cancelWakeup();
    this.wakeAt = target;
    const delay = Math.min(Math.max(0, target - this.clock.now()), MAX_TIMEOUT_MS);
    this.wakeHandle = this.timers.setTimeout(() => {
      this.wakeHandle = null;
      this.wakeAt = null;
      this.tick();
    }, delay);
  }

  private registerContext(automationId: string | null, sequenceId: HouseSequenceId | null): string {
    const contextId = this.nextId('hctx');
    this.contexts.register(contextId, automationId, sequenceId, this.clock.now());
    return contextId;
  }

  private readCapForEval(deviceId: string, capabilityId: string) {
    const k = capKey(deviceId, capabilityId);
    const info = this.capabilities.get(k);
    const state = this.capabilityStates.get(k);
    return info && state ? { kind: info.kind, state } : undefined;
  }

  private buildConditionContext(triggerId: string | null = null): HouseConditionEvalContext {
    return {
      nowMs: this.clock.now(),
      spot: this.spot,
      timeZone: this.effectiveTimeZone(),
      presence: this.presence,
      getCapabilityState: (d, c) => this.readCapForEval(d, c),
      getHelperState: (helperId) => this.helperStates.get(helperId),
      getHelperDefinition: (helperId) => this.helperDefs.get(helperId),
      triggerId,
    };
  }

  private buildAllowlistContext(
    phase: 'save' | 'run',
    triggeredByAlarm: boolean,
  ): HouseAllowlistCheckContext {
    return {
      phase,
      triggeredByAlarm,
      alarmStatus: phase === 'run' ? this.currentAlarmStatus() : null,
      nowMs: this.clock.now(),
      houseClimateLimits: this.houseClimateLimits,
      houseTempUnit: this.houseTempUnit,
      getCapability: (deviceId, capabilityId) => this.capabilities.get(capKey(deviceId, capabilityId)),
      getScene: (sceneId) => this.scenes.get(sceneId),
      getSequence: (sequenceId) => this.sequences.get(sequenceId),
      getHelper: (helperId) => this.helperDefs.get(helperId),
    };
  }

  private helperScheduleLookup(): HelperScheduleLookup {
    return {
      getHelperDef: (helperId) => this.helperDefs.get(helperId),
      getHelperState: (helperId) => this.helperStates.get(helperId),
    };
  }

  private rebuildSchedulesForAutomation(entry: HouseAutomationEntry): void {
    planSchedules(
      this.schedules,
      this.scheduleAnchors,
      entry,
      this.clock.now(),
      this.spot,
      (key, anchor) => {
        if (this.host.onScheduleAnchorSet)
          this.trackSafeCall(() => this.host.onScheduleAnchorSet?.(key, anchor));
      },
      this.helperScheduleLookup(),
      this.effectiveTimeZone(),
    );
  }

  private rebuildSchedulesForDatetimeHelpers(helperId?: HouseHelperId): void {
    for (const entry of this.automations.values()) {
      if (!entry.enabled) continue;
      const usesDatetime = entry.program.triggers.some(
        (t) =>
          t.kind === 'helper' &&
          t.change === 'datetime_at' &&
          (helperId === undefined || t.helperId === helperId),
      );
      if (usesDatetime) this.rebuildSchedulesForAutomation(entry);
    }
  }

  private syncScheduleHelperStates(now: number, emitTransitions: boolean): void {
    syncEngineScheduleHelpers(
      {
        spot: this.spot,
        timeZone: this.effectiveTimeZone(),
        host: this.host,
        helperDefs: this.helperDefs,
        helperStates: this.helperStates,
        holds: this.holds,
        triggerEntries: () => this.triggerEntries(),
        triggerCallbacks: () => this.triggerCallbacks(),
        trackSafeCall: (fn) => this.trackSafeCall(fn),
      },
      now,
      emitTransitions,
    );
  }

  private clearHoldsForAutomation(automationId: string): void {
    for (const [key, hold] of this.holds) {
      if (hold.automationId === automationId) this.holds.delete(key);
    }
  }

  private stopActiveRunForOwner(
    owner: string,
    reason: 'revision_changed' | 'disabled' | 'removed',
    opts: { onlyBelowRevision?: number } = {},
  ): void {
    const run = this.activeRuns.get(owner);
    if (!run) return;
    if (opts.onlyBelowRevision !== undefined && run.revision >= opts.onlyBelowRevision) return;
    run.cancelled = true;
    run.cancelReason = reason;
    if (run.waitUntil !== null) {
      this.waits.release(run);
      this.activeRuns.delete(owner);
      this.emitEvent({
        kind: 'run_stopped',
        runId: run.runId,
        automationId: run.automationId,
        sequenceId: run.sequenceId,
        reason,
        at: this.clock.now(),
      });
    }
  }

  private maybeStartAutomation(
    entry: HouseAutomationEntry,
    triggerKind: string,
    skipConditions = false,
    triggerId: string | null = null,
    triggerDevice: TriggerDeviceRef | null = null,
  ): boolean {
    if (!entry.enabled) return false;
    if (this.heldStarts && triggerKind !== 'manual') {
      this.heldStarts.set(`${entry.id}\0${triggerKind}\0${entry.program.revision}\0${triggerId ?? ''}`, {
        id: entry.id,
        kind: triggerKind,
        revision: entry.program.revision,
        triggerId,
        triggerDevice,
      });
      return false;
    }
    if (
      !skipConditions &&
      !evaluateHouseConditions(entry.program.conditions, this.buildConditionContext(triggerId))
    ) {
      return false;
    }
    const triggeredByAlarm =
      triggerKind === 'state' &&
      automationHasOnlyAlarmTriggers(entry.program, {
        getCapability: (d, c) => this.capabilities.get(capKey(d, c)),
      }) &&
      firedBySoundingAlarm(entry.program, this.capabilities, this.capabilityStates);
    return this.startOwnerRun({
      automationId: entry.id,
      sequenceId: null,
      revision: entry.program.revision,
      mode: entry.program.mode,
      maxRunsPerHour: entry.program.maxRunsPerHour,
      steps: entry.program.steps,
      triggeredByAlarm,
      triggerKind,
      triggerId,
      triggerDevice,
    });
  }

  private startOwnerRun(input: {
    automationId: string | null;
    sequenceId: HouseSequenceId | null;
    revision: number;
    mode: HouseAutomationMode;
    maxRunsPerHour: number;
    steps: readonly HouseAutomationStep[];
    triggeredByAlarm: boolean;
    triggerKind: string;
    triggerId?: string | null;
    triggerDevice?: TriggerDeviceRef | null;
  }): boolean {
    const now = this.clock.now();
    const owner = runOwnerKey(input.automationId, input.sequenceId);
    const existing = this.activeRuns.get(owner);

    if (existing && !existing.cancelled && input.mode === 'ignore') {
      this.emitEvent({
        kind: 'run_ignored',
        automationId: input.automationId,
        sequenceId: input.sequenceId,
        at: now,
      });
      return false;
    }

    const rate = this.rateLimiter.tryConsume(owner, input.maxRunsPerHour, now);
    if (!rate.allowed) {
      this.emitEvent({
        kind: 'rate_limited',
        automationId: input.automationId,
        sequenceId: input.sequenceId,
        window: rate.window,
        limit: rate.limit,
        at: now,
      });
      return false;
    }

    if (existing && !existing.cancelled) {
      existing.cancelled = true;
      existing.cancelReason = 'restarted';
      this.waits.release(existing);
      this.emitEvent({
        kind: 'run_stopped',
        runId: existing.runId,
        automationId: existing.automationId,
        sequenceId: existing.sequenceId,
        reason: 'restarted',
        at: now,
      });
    }

    const run: ActiveRun = {
      runId: this.nextId('hrun'),
      ownerKey: owner,
      automationId: input.automationId,
      sequenceId: input.sequenceId,
      revision: input.revision,
      triggeredByAlarm: input.triggeredByAlarm,
      triggerId: input.triggerId ?? null,
      triggerDevice: input.triggerDevice ?? null,
      frames: [
        {
          kind: 'root',
          steps: input.steps,
          index: 0,
          sequenceId: input.sequenceId,
          sequenceRevision: input.sequenceId ? input.revision : null,
        },
      ],
      stepCounter: 0,
      waitUntil: null,
      waitFor: null,
      waitTimedOut: null,
      endedBy: null,
      cancelled: false,
      cancelReason: null,
      running: false,
    };

    this.activeRuns.set(owner, run);
    this.emitEvent({
      kind: 'run_started',
      runId: run.runId,
      automationId: run.automationId,
      sequenceId: run.sequenceId,
      revision: run.revision,
      triggerKind: input.triggerKind,
      at: now,
    });
    this.trackTask(this.driveRun(run));
    return true;
  }

  private cancelRunsUsingSequenceRevision(sequenceId: HouseSequenceId, newRevision: number): void {
    const now = this.clock.now();
    for (const [owner, run] of [...this.activeRuns]) {
      const usesStale = run.frames.some(
        (f) => f.sequenceId === sequenceId && f.sequenceRevision !== null && f.sequenceRevision < newRevision,
      );
      if (!usesStale) continue;
      run.cancelled = true;
      run.cancelReason = newRevision === Number.POSITIVE_INFINITY ? 'removed' : 'revision_changed';
      if (run.waitUntil !== null) {
        this.waits.release(run);
        this.activeRuns.delete(owner);
        this.emitEvent({
          kind: 'run_stopped',
          runId: run.runId,
          automationId: run.automationId,
          sequenceId: run.sequenceId,
          reason: run.cancelReason,
          at: now,
        });
      }
    }
  }

  private checkRunRevisionFresh(run: ActiveRun): 'ok' | 'revision_changed' | 'disabled' | 'removed' {
    if (run.automationId !== null) {
      const current = this.automations.get(run.automationId);
      if (!current) return 'removed';
      if (!current.enabled) return 'disabled';
      if (current.program.revision !== run.revision) return 'revision_changed';
    }
    for (const frame of run.frames) {
      if (frame.sequenceId !== null && frame.sequenceRevision !== null) {
        const seq = this.sequences.get(frame.sequenceId);
        if (!seq) return 'removed';
        if (seq.revision !== frame.sequenceRevision) return 'revision_changed';
      }
    }
    return 'ok';
  }

  private driveRun(run: ActiveRun): Promise<void> {
    return driveHouseRun(this.runDeps, run);
  }

  private completeRun(run: ActiveRun): void {
    if (this.activeRuns.get(run.ownerKey)?.runId === run.runId) this.activeRuns.delete(run.ownerKey);
    this.emitEvent({
      kind: 'run_completed',
      runId: run.runId,
      automationId: run.automationId,
      sequenceId: run.sequenceId,
      ...(run.endedBy ? { endedBy: run.endedBy } : {}),
      at: this.clock.now(),
    });
  }

  /** Whether every check holds now, for this run (a `wait_timed_out` check reads the run's latest wait). */
  private checksHold(run: ActiveRun, conditions: readonly HouseAutomationCondition[]): boolean {
    return evaluateHouseConditions(conditions, {
      ...this.buildConditionContext(run.triggerId),
      waitTimedOut: run.waitTimedOut,
    });
  }

  /** The automations, then a stand-in entry for each run waiting in a `wait_for` on triggers (fixed for one change). */
  private triggerEntries(): HouseAutomationEntry[] {
    return [...this.automations.values(), ...this.waits.entries()];
  }

  /** A trigger fired: a waiting run's stand-in entry ends that run's wait, anything else may start an automation. */
  private onTriggerFired(
    entry: HouseAutomationEntry,
    kind: string,
    triggerId: string | null = null,
    triggerDevice: TriggerDeviceRef | null = null,
  ): boolean {
    const waiting = this.waits.get(entry.id);
    if (waiting) {
      this.waits.finish(waiting, false);
      return true;
    }
    // A wait dropped while its trigger was being matched (its run restarted by the same change) starts nothing.
    if (this.automations.get(entry.id) !== entry) return false;
    return this.maybeStartAutomation(entry, kind, false, triggerId, triggerDevice);
  }

  private finishCancelledRun(run: ActiveRun): void {
    if (this.activeRuns.get(run.ownerKey)?.runId === run.runId) this.activeRuns.delete(run.ownerKey);
    if (run.cancelReason && run.cancelReason !== 'restarted') {
      this.emitEvent({
        kind: 'run_stopped',
        runId: run.runId,
        automationId: run.automationId,
        sequenceId: run.sequenceId,
        reason: run.cancelReason,
        at: this.clock.now(),
      });
    }
  }

  private executeStep(run: ActiveRun, step: HouseActionStep, stepIndex: number): Promise<boolean> {
    return executeAutomationStep(
      {
        clock: this.clock,
        host: this.host,
        deadlines: this.deadlines,
        offlineNotices: this.offlineNotices,
        capabilities: this.capabilities,
        scenes: this.scenes,
        sequences: this.sequences,
        soundedSirens: this.soundedSirens,
        isServerConnected: () => this.serverConnected,
        currentAlarmStatus: () => this.currentAlarmStatus(),
        buildAllowlistContext: (phase, triggeredByAlarm) =>
          this.buildAllowlistContext(phase, triggeredByAlarm),
        checkRunRevisionFresh: (activeRun) => this.checkRunRevisionFresh(activeRun),
        registerContext: (autId, seqId) => this.registerContext(autId, seqId),
        registerExternalContext: (ctxId, autId, seqId) =>
          this.contexts.register(ctxId, autId, seqId, this.clock.now()),
        safeExecuteCapability: (req) => this.safeExecuteCapability(req),
        applyHelperAction: (helperId, op, originAutomationId) =>
          this.applyHelperAction(helperId, op, originAutomationId),
        getCapabilityState: (d, c) => this.readCapForEval(d, c),
        getHelperState: (helperId) => this.helperStates.get(helperId),
        emitEvent: (ev) => this.emitEvent(ev),
      },
      run,
      step,
      stepIndex,
    );
  }

  private async safeExecuteCapability(req: {
    deviceId: string;
    capabilityId: string;
    command: HouseActionCommand;
    context: HouseAutomationActionContext;
  }): Promise<HouseAutomationExecuteResult> {
    try {
      return await this.host.executeCapabilityAction(req);
    } catch {
      // A thrown transport error or timeout leaves device state uncertain; never clear deadlines as failed.
      return { outcome: 'not_confirmed', errorCode: 'not_confirmed' };
    }
  }

  private isPendingActionStillCurrent(pending: HouseAutomationPendingAction): boolean {
    if (pending.automationId !== null) {
      const entry = this.automations.get(pending.automationId);
      return Boolean(entry?.enabled && entry.program.revision === pending.revision);
    }
    if (pending.sequenceId !== null) {
      const seq = this.sequences.get(pending.sequenceId);
      return Boolean(seq && seq.revision === pending.revision);
    }
    return false;
  }

  private applyHelperAction(
    helperId: HouseHelperId,
    op: HouseHelperOperation,
    originAutomationId: string | null,
  ): Promise<void> {
    return applyEngineHelperAction(
      {
        now: this.clock.now(),
        host: this.host,
        helperDefs: this.helperDefs,
        helperStates: this.helperStates,
        holds: this.holds,
        triggerEntries: () => this.triggerEntries(),
        triggerCallbacks: () => this.triggerCallbacks(),
        onTriggerFired: (entry, kind, tid) => this.onTriggerFired(entry, kind, tid),
        started: this.started,
        rebuildDatetimeSchedules: (id) => this.rebuildSchedulesForDatetimeHelpers(id),
        rescheduleWakeup: () => this.rescheduleWakeup(),
      },
      helperId,
      op,
      originAutomationId,
    );
  }
}
