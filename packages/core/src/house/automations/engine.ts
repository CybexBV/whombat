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
import type { HouseSceneId } from '../../ids.js';
import {
  automationHasOnlyAlarmTriggers,
  checkCapabilityActionAllowed,
  checkHouseAutomationAction,
  checkSceneAllowed,
  type HouseAllowlistCheckContext,
} from './allowlist.js';
import { DeadlineController } from './engine-deadlines.js';
import { recoverInterruptedAction, restorePersistedHelpers } from './engine-recovery.js';
import {
  ActionContextRegistry,
  capKey,
  computeNextTimeTrigger,
  deriveAlarmStatus,
  firstMissedTimeTrigger,
  HourlyRunLimiter,
  OfflineNoticeBuffer,
  runOwnerKey,
} from './engine-state.js';
import {
  holdStillValid,
  type PendingHold,
  presenceTriggerHolds,
  processCapabilityEvent,
  processCapabilityStateChange,
  processHelperStateChange,
  processHelperTimerEvent,
  processPresenceTransition,
} from './engine-triggers.js';
import type {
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
  HouseStateChangeInput,
} from './engine-types.js';
import { evaluateHouseConditions, type HouseConditionEvalContext } from './evaluate.js';
import { applyHelperOperationTransition } from './helpers.js';
import {
  type HouseAlarmStatus,
  type HouseAutomationAction,
  type HouseAutomationCapabilityInfo,
  type HouseAutomationDefinition,
  type HouseAutomationMode,
  type HouseDeadlineId,
  type HouseHelperDefinition,
  type HouseHelperId,
  type HouseHelperOperation,
  type HouseHelperState,
  type HousePresenceState,
  type HouseSceneDefinition,
  type HouseSequenceDefinition,
  type HouseSequenceId,
  type HouseSpot,
  initialHelperState,
  MAX_SEQUENCE_DEPTH,
  MISSED_SCHEDULE_GRACE_MS,
  SIREN_MAX_RUN_SECONDS,
} from './model.js';

export * from './engine-types.js';

/** Clamp timer delays safely below Node's 32-bit signed setTimeout ceiling (~24.8 days). */
const MAX_TIMEOUT_MS = 1_000_000_000;
const DEFAULT_CONTEXT_TTL_MS = 5 * 60_000;
const DEFAULT_DEADLINE_RETRY_MS = 30_000;

interface RunFrame {
  steps: readonly HouseAutomationAction[];
  index: number;
  sequenceId: HouseSequenceId | null;
  sequenceVersion: number | null;
}

interface ActiveRun {
  runId: string;
  ownerKey: string;
  automationId: string | null;
  sequenceId: HouseSequenceId | null;
  version: number;
  triggeredByAlarm: boolean;
  frames: RunFrame[];
  stepCounter: number;
  waitUntil: number | null;
  cancelled: boolean;
  cancelReason: 'restarted' | 'version_changed' | 'disabled' | 'removed' | 'stopped' | 'step_error' | null;
  running: boolean;
}

interface ScheduledTrigger {
  key: string;
  automationId: string;
  automationVersion: number;
  triggerIndex: number;
  nextFireAt: number | null;
  anchor: number;
}

export class HouseAutomationEngine {
  private readonly clock: HouseEngineClock;
  private readonly timers: HouseEngineTimers;
  private readonly host: HouseAutomationHost;
  private readonly missedScheduleGraceMs: number;
  private readonly contexts: ActionContextRegistry;
  private readonly rateLimiter = new HourlyRunLimiter();
  private readonly offlineNotices = new OfflineNoticeBuffer();
  private readonly deadlines: DeadlineController;

  private started = false;
  private seqCounter = 0;
  private wakeHandle: HouseEngineTimerHandle | null = null;
  private wakeAt: number | null = null;

  private spot: HouseSpot | null = null;
  private houseClimateLimits: HouseClimateLimits | null = null;
  private houseTempUnit: HouseTempUnit = 'C';
  private explicitAlarmStatus: HouseAlarmStatus | null = null;
  private serverConnected = true;

  private readonly automations = new Map<string, HouseAutomationDefinition>();
  private readonly sequences = new Map<HouseSequenceId, HouseSequenceDefinition>();
  private readonly scenes = new Map<HouseSceneId, HouseSceneDefinition>();
  private readonly capabilities = new Map<string, HouseAutomationCapabilityInfo>();
  private readonly capabilityStates = new Map<string, HouseCapabilityState>();
  private readonly helperDefs = new Map<HouseHelperId, HouseHelperDefinition>();
  private readonly helperStates = new Map<HouseHelperId, HouseHelperState>();
  private readonly presence = new Map<string, HousePresenceState>();

  private readonly activeRuns = new Map<string, ActiveRun>();
  private readonly holds = new Map<string, PendingHold>();
  private readonly schedules = new Map<string, ScheduledTrigger>();
  private readonly inflightTasks = new Set<Promise<void>>();

  constructor(options: HouseAutomationEngineOptions) {
    this.clock = options.clock;
    this.timers = options.timers;
    this.host = options.host;
    this.missedScheduleGraceMs = options.missedScheduleGraceMs ?? MISSED_SCHEDULE_GRACE_MS;
    this.contexts = new ActionContextRegistry(options.contextTtlMs ?? DEFAULT_CONTEXT_TTL_MS);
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
    };

    // 1. Restore persisted helper states (expired timers settle to idle without firing late).
    await restorePersistedHelpers({
      persisted: recovery.helperStates,
      helperDefs: this.helperDefs,
      helperStates: this.helperStates,
      host: this.host,
      now,
    });

    // 2. Enforce overdue watering/siren deadlines FIRST before any replay or new automation starts.
    report.enforcedDeadlines = await this.deadlines.restoreAndEnforceOverdue(recovery.deadlines ?? [], now);

    // 3. Reconcile interrupted actions: replay only idempotent, current-version, allowlist-permitted ones.
    for (const pending of recovery.pendingActions ?? []) {
      await recoverInterruptedAction({
        pending,
        now,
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

    // 4. Schedule future cron/interval/sun triggers strictly after `now` (skipping any missed ones).
    this.started = true;
    for (const automation of this.automations.values()) {
      if (!automation.enabled) continue;
      if (recovery.lastActiveAt !== undefined && recovery.lastActiveAt < now) {
        automation.triggers.forEach((trigger, idx) => {
          const dueAt = firstMissedTimeTrigger(trigger, recovery.lastActiveAt as number, now, this.spot);
          if (dueAt !== null) {
            report.missedSchedules.push({ automationId: automation.id, triggerIndex: idx, dueAt });
            this.emitEvent({
              kind: 'schedule_missed',
              automationId: automation.id,
              triggerIndex: idx,
              dueAt,
              at: now,
            });
          }
        });
      }
      this.rebuildSchedulesForAutomation(automation);
    }

    this.rescheduleWakeup();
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
    this.holds.clear();
  }

  async flush(): Promise<void> {
    while (this.inflightTasks.size > 0) await Promise.all([...this.inflightTasks]);
  }

  // -------------------------------------------------------------------------------------------------------------
  // Configuration & World Sync
  // -------------------------------------------------------------------------------------------------------------

  setSpot(spot: HouseSpot | null): void {
    this.spot = spot;
    if (!this.started) return;
    for (const automation of this.automations.values()) {
      if (automation.enabled) this.rebuildSchedulesForAutomation(automation);
    }
    this.rescheduleWakeup();
  }

  setHouseClimateLimits(
    limits: HouseClimateLimits | null,
    tempUnit: HouseTempUnit = this.houseTempUnit,
  ): void {
    this.houseClimateLimits = limits;
    this.houseTempUnit = tempUnit;
  }

  setAlarmStatus(status: HouseAlarmStatus | null): void {
    this.explicitAlarmStatus = status;
    if (status && !status.armed) this.trackTask(this.deadlines.shutOffActiveSirens('alarm_disarmed'));
  }

  /**
   * Sounds a configured siren for the house alarm mode through this engine's crash-surviving deadline
   * tracker (strictly capped at `SIREN_MAX_RUN_SECONDS` = 5 minutes and permitted only while firing).
   */
  async soundAlarmSiren(req: {
    deviceId: string;
    capabilityId: string;
    durationSeconds?: number;
    runId?: string;
  }): Promise<HouseActionOutcome> {
    const status = deriveAlarmStatus(this.explicitAlarmStatus, this.capabilities, this.capabilityStates);
    if (!status.armed || !status.firing) return 'failed';
    const raw = req.durationSeconds ?? SIREN_MAX_RUN_SECONDS;
    const durationSeconds = Math.min(SIREN_MAX_RUN_SECONDS, Math.max(1, Math.trunc(raw)));
    const runId = req.runId ?? this.nextId('alm');
    const contextId = this.registerContext(null, null);
    const created = await this.deadlines.registerBeforeTurnOn({
      kind: 'siren',
      deviceId: req.deviceId,
      capabilityId: req.capabilityId,
      automationId: null,
      runId,
      durationSeconds,
      maxCapSeconds: SIREN_MAX_RUN_SECONDS,
    });
    const res = await this.safeExecuteCapability({
      deviceId: req.deviceId,
      capabilityId: req.capabilityId,
      command: { kind: 'turn_on' },
      context: {
        contextId,
        automationId: null,
        sequenceId: null,
        runId,
        version: 0,
        stepIndex: 0,
        deadlineAt: created.deadlineAt,
        durationSeconds,
      },
    });
    if (res.sourceContextId) {
      this.contexts.register(res.sourceContextId, null, null, this.clock.now());
    }
    const cap = this.capabilities.get(capKey(req.deviceId, req.capabilityId));
    await this.deadlines.reconcileStart(
      created,
      res.outcome,
      Boolean(res.deviceEnforcedTimeLimit || cap?.deviceEnforcesTimeLimit),
    );
    return res.outcome;
  }

  /** Immediately switches off every active siren tracked by this engine's deadlines. */
  async silenceAlarmSirens(): Promise<void> {
    await this.deadlines.shutOffActiveSirens('alarm_disarmed');
  }

  setServerConnected(connected: boolean): void {
    this.serverConnected = connected;
    if (connected && this.offlineNotices.size > 0) {
      const queued = this.offlineNotices.drainSorted();
      this.trackTask(
        (async () => {
          for (const notice of queued) await this.host.emitNotice(notice);
        })(),
      );
    }
  }

  pendingNotices(): HouseAutomationNotice[] {
    return this.offlineNotices.peekSorted();
  }

  syncCapabilities(
    entries: readonly { info: HouseAutomationCapabilityInfo; state?: HouseCapabilityState }[],
  ): void {
    this.capabilities.clear();
    for (const entry of entries) this.upsertCapability(entry.info, entry.state);
  }

  upsertCapability(info: HouseAutomationCapabilityInfo, state?: HouseCapabilityState): void {
    const k = capKey(info.deviceId, info.capabilityId);
    this.capabilities.set(k, info);
    if (state) this.capabilityStates.set(k, state);
  }

  syncScenes(scenes: readonly HouseSceneDefinition[]): void {
    this.scenes.clear();
    for (const s of scenes) this.scenes.set(s.id, s);
  }

  syncHelpers(
    defs: readonly HouseHelperDefinition[],
    states?: Readonly<Record<string, HouseHelperState>>,
  ): void {
    const now = this.clock.now();
    const keep = new Set<HouseHelperId>();
    for (const def of defs) {
      keep.add(def.id);
      this.helperDefs.set(def.id, def);
      const provided = states?.[def.id];
      if (provided) this.helperStates.set(def.id, provided);
      else if (!this.helperStates.has(def.id)) this.helperStates.set(def.id, initialHelperState(def, now));
    }
    for (const id of [...this.helperDefs.keys()]) {
      if (!keep.has(id)) {
        this.helperDefs.delete(id);
        this.helperStates.delete(id);
      }
    }
    if (this.started) this.rescheduleWakeup();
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
    if (existing && sequence.version < existing.version) return false;
    this.sequences.set(sequence.id, sequence);
    if (existing && sequence.version > existing.version) {
      this.cancelRunsUsingSequenceVersion(sequence.id, sequence.version);
    }
    return true;
  }

  removeSequence(sequenceId: HouseSequenceId): void {
    this.sequences.delete(sequenceId);
    this.cancelRunsUsingSequenceVersion(sequenceId, Number.POSITIVE_INFINITY);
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

  upsertAutomation(automation: HouseAutomationDefinition): boolean {
    const existing = this.automations.get(automation.id);
    if (existing && automation.version < existing.version) return false;
    this.automations.set(automation.id, automation);

    const versionAdvanced = existing !== undefined && automation.version > existing.version;
    const disabled = !automation.enabled;
    if (versionAdvanced || disabled) {
      this.clearHoldsForAutomation(automation.id);
      this.stopActiveRunForOwner(
        runOwnerKey(automation.id, null),
        disabled ? 'disabled' : 'version_changed',
        {
          onlyBelowVersion: disabled ? undefined : automation.version,
        },
      );
    }

    if (this.started) {
      if (automation.enabled) this.rebuildSchedulesForAutomation(automation);
      else this.clearSchedulesForAutomation(automation.id);
      this.rescheduleWakeup();
    }
    return true;
  }

  removeAutomation(automationId: string): void {
    this.automations.delete(automationId);
    this.clearHoldsForAutomation(automationId);
    this.clearSchedulesForAutomation(automationId);
    this.stopActiveRunForOwner(runOwnerKey(automationId, null), 'removed');
    if (this.started) this.rescheduleWakeup();
  }

  syncAutomations(automations: readonly HouseAutomationDefinition[]): void {
    const incoming = new Set<string>();
    for (const a of automations) {
      incoming.add(a.id);
      this.upsertAutomation(a);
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
    const k = capKey(change.deviceId, change.capabilityId);
    const prevState = this.capabilityStates.get(k) ?? null;
    this.capabilityStates.set(k, change.state);

    const capInfo = this.capabilities.get(k);
    if (!capInfo) return;

    if (change.state.available && change.state.on === false) {
      this.trackTask(this.deadlines.clearIfActive(change.deviceId, change.capabilityId, 'turned_off'));
    }
    if (capInfo.kind === 'alarm' && change.state.alarmState?.toLowerCase() === 'disarmed') {
      this.trackTask(this.deadlines.shutOffActiveSirens('alarm_disarmed'));
    }
    if (!this.started) return;

    const origin = this.contexts.lookup(change.contextId, now);
    processCapabilityStateChange({
      change,
      prevState,
      capInfo,
      originAutomationId: origin?.automationId ?? null,
      now,
      holds: this.holds,
      automations: this.automations.values(),
      cb: this.triggerCallbacks(),
    });
    this.rescheduleWakeup();
  }

  onEvent(event: HouseCapabilityEventInput): void {
    if (!this.started) return;
    const origin = this.contexts.lookup(event.contextId, this.clock.now());
    processCapabilityEvent({
      event,
      originAutomationId: origin?.automationId ?? null,
      automations: this.automations.values(),
      startAutomation: (automation, kind) => this.maybeStartAutomation(automation, kind),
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
      automations: this.automations.values(),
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
    const automation = this.automations.get(automationId);
    if (!automation?.enabled) return false;
    return this.maybeStartAutomation(automation, 'manual', opts.skipConditions === true);
  }

  runSequence(sequenceId: HouseSequenceId): boolean {
    if (!this.started) return false;
    const seq = this.sequences.get(sequenceId);
    if (!seq) return false;
    return this.startOwnerRun({
      automationId: null,
      sequenceId: seq.id,
      version: seq.version,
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
    let earliest: number | null = this.deadlines.nextWakeAt();
    const consider = (t: number | null) => {
      if (t !== null && (earliest === null || t < earliest)) earliest = t;
    };
    for (const hs of this.helperStates.values()) {
      if (hs.kind === 'timer' && hs.status === 'running' && hs.endsAt !== null) consider(hs.endsAt);
    }
    for (const hold of this.holds.values()) consider(hold.dueAt);
    for (const run of this.activeRuns.values()) {
      if (!run.cancelled && run.waitUntil !== null) consider(run.waitUntil);
    }
    for (const sched of this.schedules.values()) consider(sched.nextFireAt);
    return earliest;
  }

  tick(): void {
    if (!this.started) return;
    const now = this.clock.now();
    this.contexts.prune(now);

    for (const dl of this.deadlines.collectDue(now)) {
      this.trackTask(this.deadlines.enforce(dl, 'expired').then(() => undefined));
    }

    for (const [helperId, hs] of [...this.helperStates]) {
      if (hs.kind === 'timer' && hs.status === 'running' && hs.endsAt !== null && hs.endsAt <= now) {
        const finished: HouseHelperState = {
          kind: 'timer',
          status: 'idle',
          durationSeconds: hs.durationSeconds,
          endsAt: null,
          remainingMs: null,
          changedAt: now,
        };
        this.helperStates.set(helperId, finished);
        this.trackTask(Promise.resolve(this.host.onHelperChanged?.(helperId, finished)));
        processHelperTimerEvent({
          helperId,
          event: 'finished',
          originAutomationId: null,
          automations: this.automations.values(),
          startAutomation: (automation, kind) => this.maybeStartAutomation(automation, kind),
        });
      }
    }

    const world = {
      capabilities: this.capabilities,
      capabilityStates: this.capabilityStates,
      helperStates: this.helperStates,
      presence: this.presence,
    };
    for (const [holdKey, hold] of [...this.holds]) {
      if (hold.dueAt > now) continue;
      this.holds.delete(holdKey);
      const automation = this.automations.get(hold.automationId);
      if (!automation?.enabled || automation.version !== hold.automationVersion) continue;
      if (!holdStillValid(hold, world)) continue;
      this.maybeStartAutomation(automation, hold.trigger.kind);
    }

    for (const run of [...this.activeRuns.values()]) {
      if (run.cancelled || run.running || run.waitUntil === null || run.waitUntil > now) continue;
      run.waitUntil = null;
      this.trackTask(this.driveRun(run));
    }

    for (const sched of [...this.schedules.values()]) {
      if (sched.nextFireAt === null || sched.nextFireAt > now) continue;
      const dueAt = sched.nextFireAt;
      const automation = this.automations.get(sched.automationId);
      if (!automation?.enabled || automation.version !== sched.automationVersion) {
        this.schedules.delete(sched.key);
        continue;
      }
      const trigger = automation.triggers[sched.triggerIndex];
      if (!trigger || (trigger.kind !== 'schedule' && trigger.kind !== 'sun')) {
        this.schedules.delete(sched.key);
        continue;
      }
      sched.nextFireAt = computeNextTimeTrigger(trigger, now, sched.anchor, this.spot);
      if (now - dueAt > this.missedScheduleGraceMs) {
        this.emitEvent({
          kind: 'schedule_missed',
          automationId: automation.id,
          triggerIndex: sched.triggerIndex,
          dueAt,
          at: now,
        });
        continue;
      }
      this.maybeStartAutomation(automation, trigger.kind);
    }

    this.rescheduleWakeup();
  }

  snapshotDeadlines(): HouseAutomationDeadline[] {
    return this.deadlines.snapshot();
  }

  snapshotHelperStates(): Record<HouseHelperId, HouseHelperState> {
    const out: Record<string, HouseHelperState> = {};
    for (const [id, st] of this.helperStates) out[id] = st;
    return out as Record<HouseHelperId, HouseHelperState>;
  }

  activeRunIds(): string[] {
    return [...this.activeRuns.values()].filter((r) => !r.cancelled).map((r) => r.runId);
  }

  // -------------------------------------------------------------------------------------------------------------
  // Internal Execution & Helpers
  // -------------------------------------------------------------------------------------------------------------

  private nextId(prefix: string): string {
    this.seqCounter += 1;
    return `${prefix}_${this.seqCounter}`;
  }

  private trackTask(p: Promise<void>): void {
    const wrapped = p.finally(() => {
      this.inflightTasks.delete(wrapped);
    });
    this.inflightTasks.add(wrapped);
  }

  private emitEvent(event: HouseAutomationRunEvent): void {
    this.host.onRunEvent?.(event);
  }

  private triggerCallbacks() {
    return {
      setHold: (hold: PendingHold) => this.holds.set(hold.key, hold),
      deleteHold: (key: string) => this.holds.delete(key),
      startAutomation: (automation: HouseAutomationDefinition, kind: string) =>
        this.maybeStartAutomation(automation, kind),
    };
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

  private buildConditionContext(): HouseConditionEvalContext {
    return {
      nowMs: this.clock.now(),
      spot: this.spot,
      presence: this.presence,
      getCapabilityState: (deviceId, capabilityId) => {
        const k = capKey(deviceId, capabilityId);
        const info = this.capabilities.get(k);
        const state = this.capabilityStates.get(k);
        return info && state ? { kind: info.kind, state } : undefined;
      },
      getHelperState: (helperId) => this.helperStates.get(helperId),
    };
  }

  private buildAllowlistContext(
    phase: 'save' | 'run',
    triggeredByAlarm: boolean,
  ): HouseAllowlistCheckContext {
    return {
      phase,
      triggeredByAlarm,
      alarmStatus:
        phase === 'run'
          ? deriveAlarmStatus(this.explicitAlarmStatus, this.capabilities, this.capabilityStates)
          : null,
      houseClimateLimits: this.houseClimateLimits,
      houseTempUnit: this.houseTempUnit,
      getCapability: (deviceId, capabilityId) => this.capabilities.get(capKey(deviceId, capabilityId)),
      getScene: (sceneId) => this.scenes.get(sceneId),
      getSequence: (sequenceId) => this.sequences.get(sequenceId),
      getHelper: (helperId) => this.helperDefs.get(helperId),
    };
  }

  private rebuildSchedulesForAutomation(automation: HouseAutomationDefinition): void {
    this.clearSchedulesForAutomation(automation.id);
    const now = this.clock.now();
    automation.triggers.forEach((trigger, triggerIndex) => {
      if (trigger.kind !== 'schedule' && trigger.kind !== 'sun') return;
      const key = `${automation.id}:${triggerIndex}`;
      this.schedules.set(key, {
        key,
        automationId: automation.id,
        automationVersion: automation.version,
        triggerIndex,
        nextFireAt: computeNextTimeTrigger(trigger, now, now, this.spot),
        anchor: now,
      });
    });
  }

  private clearSchedulesForAutomation(automationId: string): void {
    for (const [key, sched] of this.schedules) {
      if (sched.automationId === automationId) this.schedules.delete(key);
    }
  }

  private clearHoldsForAutomation(automationId: string): void {
    for (const [key, hold] of this.holds) {
      if (hold.automationId === automationId) this.holds.delete(key);
    }
  }

  private stopActiveRunForOwner(
    owner: string,
    reason: 'version_changed' | 'disabled' | 'removed',
    opts: { onlyBelowVersion?: number } = {},
  ): void {
    const run = this.activeRuns.get(owner);
    if (!run) return;
    if (opts.onlyBelowVersion !== undefined && run.version >= opts.onlyBelowVersion) return;
    run.cancelled = true;
    run.cancelReason = reason;
    if (run.waitUntil !== null) {
      run.waitUntil = null;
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
    automation: HouseAutomationDefinition,
    triggerKind: string,
    skipConditions = false,
  ): boolean {
    if (!automation.enabled) return false;
    if (!skipConditions && !evaluateHouseConditions(automation.conditions, this.buildConditionContext()))
      return false;
    const triggeredByAlarm = automationHasOnlyAlarmTriggers(automation, {
      getCapability: (d, c) => this.capabilities.get(capKey(d, c)),
    });
    return this.startOwnerRun({
      automationId: automation.id,
      sequenceId: null,
      version: automation.version,
      mode: automation.mode,
      maxRunsPerHour: automation.maxRunsPerHour,
      steps: automation.actions,
      triggeredByAlarm,
      triggerKind,
    });
  }

  private startOwnerRun(input: {
    automationId: string | null;
    sequenceId: HouseSequenceId | null;
    version: number;
    mode: HouseAutomationMode;
    maxRunsPerHour: number;
    steps: readonly HouseAutomationAction[];
    triggeredByAlarm: boolean;
    triggerKind: string;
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

    if (!this.rateLimiter.tryConsume(owner, input.maxRunsPerHour, now)) {
      this.emitEvent({
        kind: 'rate_limited',
        automationId: input.automationId,
        sequenceId: input.sequenceId,
        limit: input.maxRunsPerHour,
        at: now,
      });
      return false;
    }

    if (existing && !existing.cancelled) {
      existing.cancelled = true;
      existing.cancelReason = 'restarted';
      existing.waitUntil = null;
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
      version: input.version,
      triggeredByAlarm: input.triggeredByAlarm,
      frames: [
        {
          steps: input.steps,
          index: 0,
          sequenceId: input.sequenceId,
          sequenceVersion: input.sequenceId ? input.version : null,
        },
      ],
      stepCounter: 0,
      waitUntil: null,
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
      version: run.version,
      triggerKind: input.triggerKind,
      at: now,
    });
    this.trackTask(this.driveRun(run));
    return true;
  }

  private cancelRunsUsingSequenceVersion(sequenceId: HouseSequenceId, newVersion: number): void {
    const now = this.clock.now();
    for (const [owner, run] of [...this.activeRuns]) {
      const usesStale = run.frames.some(
        (f) => f.sequenceId === sequenceId && f.sequenceVersion !== null && f.sequenceVersion < newVersion,
      );
      if (!usesStale) continue;
      run.cancelled = true;
      run.cancelReason = newVersion === Number.POSITIVE_INFINITY ? 'removed' : 'version_changed';
      if (run.waitUntil !== null) {
        run.waitUntil = null;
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

  private checkRunVersionFresh(run: ActiveRun): 'ok' | 'version_changed' | 'disabled' | 'removed' {
    if (run.automationId !== null) {
      const current = this.automations.get(run.automationId);
      if (!current) return 'removed';
      if (!current.enabled) return 'disabled';
      if (current.version !== run.version) return 'version_changed';
    }
    for (const frame of run.frames) {
      if (frame.sequenceId !== null && frame.sequenceVersion !== null) {
        const seq = this.sequences.get(frame.sequenceId);
        if (!seq) return 'removed';
        if (seq.version !== frame.sequenceVersion) return 'version_changed';
      }
    }
    return 'ok';
  }

  private async driveRun(run: ActiveRun): Promise<void> {
    if (run.running) return;
    run.running = true;

    try {
      while (run.frames.length > 0) {
        if (run.cancelled) {
          this.finishCancelledRun(run);
          return;
        }
        const freshness = this.checkRunVersionFresh(run);
        if (freshness !== 'ok') {
          run.cancelled = true;
          run.cancelReason = freshness;
          this.finishCancelledRun(run);
          return;
        }

        const top = run.frames[run.frames.length - 1] as RunFrame;
        if (top.index >= top.steps.length) {
          run.frames.pop();
          continue;
        }

        const action = top.steps[top.index] as HouseAutomationAction;
        top.index += 1;
        const stepIndex = run.stepCounter;
        run.stepCounter += 1;

        if (action.kind === 'wait') {
          run.waitUntil = this.clock.now() + action.seconds * 1000;
          this.rescheduleWakeup();
          return;
        }

        const shouldContinue = await this.executeStep(run, action, stepIndex);
        if (!shouldContinue) {
          run.cancelled = true;
          run.cancelReason = 'step_error';
          this.finishCancelledRun(run);
          return;
        }
      }

      if (this.activeRuns.get(run.ownerKey)?.runId === run.runId) this.activeRuns.delete(run.ownerKey);
      this.emitEvent({
        kind: 'run_completed',
        runId: run.runId,
        automationId: run.automationId,
        sequenceId: run.sequenceId,
        at: this.clock.now(),
      });
    } finally {
      run.running = false;
      this.rescheduleWakeup();
    }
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

  private async executeStep(
    run: ActiveRun,
    action: Exclude<HouseAutomationAction, { kind: 'wait' }>,
    stepIndex: number,
  ): Promise<boolean> {
    const now = this.clock.now();
    const allowCtx = this.buildAllowlistContext('run', run.triggeredByAlarm);

    if (action.kind === 'capability') {
      const check = checkCapabilityActionAllowed(action, allowCtx);
      if (!check.allowed) {
        this.emitEvent({
          kind: 'step_refused',
          runId: run.runId,
          automationId: run.automationId,
          stepIndex,
          code: check.code,
          at: now,
        });
        return action.onError !== 'stop';
      }
      const outcome = await this.executeAllowedCapability(run, {
        deviceId: action.deviceId,
        capabilityId: action.capabilityId,
        command: action.command,
        durationSeconds: check.effectiveDurationSeconds,
        deadlineKind: check.deadlineKind,
        resolvedTemperature: check.resolvedTemperature,
        stepIndex,
      });
      this.emitEvent({
        kind: 'step_executed',
        runId: run.runId,
        automationId: run.automationId,
        stepIndex,
        actionKind: 'capability',
        outcome,
        at: this.clock.now(),
      });
      return outcome === 'done' || action.onError !== 'stop';
    }

    if (action.kind === 'scene') {
      const scene = this.scenes.get(action.sceneId);
      if (!scene) {
        this.emitEvent({
          kind: 'step_refused',
          runId: run.runId,
          automationId: run.automationId,
          stepIndex,
          code: 'scene_not_found',
          at: now,
        });
        return action.onError !== 'stop';
      }
      const check = checkSceneAllowed(scene, allowCtx);
      if (!check.allowed) {
        this.emitEvent({
          kind: 'step_refused',
          runId: run.runId,
          automationId: run.automationId,
          stepIndex,
          code: check.code,
          nestedCode: check.nestedCode,
          at: now,
        });
        return action.onError !== 'stop';
      }
      let allOk = true;
      for (const target of scene.actions) {
        if (run.cancelled || this.checkRunVersionFresh(run) !== 'ok') return true;
        const targetCheck = checkCapabilityActionAllowed(
          target,
          this.buildAllowlistContext('run', run.triggeredByAlarm),
        );
        if (!targetCheck.allowed) {
          allOk = false;
          this.emitEvent({
            kind: 'step_refused',
            runId: run.runId,
            automationId: run.automationId,
            stepIndex,
            code: 'scene_action_not_allowed',
            nestedCode: targetCheck.code,
            at: this.clock.now(),
          });
          if (action.onError === 'stop') return false;
          continue;
        }
        const outcome = await this.executeAllowedCapability(run, {
          deviceId: target.deviceId,
          capabilityId: target.capabilityId,
          command: target.command,
          durationSeconds: targetCheck.effectiveDurationSeconds,
          deadlineKind: targetCheck.deadlineKind,
          resolvedTemperature: targetCheck.resolvedTemperature,
          stepIndex,
        });
        if (outcome !== 'done') {
          allOk = false;
          if (action.onError === 'stop') return false;
        }
      }
      this.emitEvent({
        kind: 'step_executed',
        runId: run.runId,
        automationId: run.automationId,
        stepIndex,
        actionKind: 'scene',
        outcome: allOk ? 'done' : 'failed',
        at: this.clock.now(),
      });
      return allOk || action.onError !== 'stop';
    }

    if (action.kind === 'helper') {
      const check = checkHouseAutomationAction(action, allowCtx);
      if (!check.allowed) {
        this.emitEvent({
          kind: 'step_refused',
          runId: run.runId,
          automationId: run.automationId,
          stepIndex,
          code: check.code,
          at: now,
        });
        return action.onError !== 'stop';
      }
      await this.applyHelperAction(action.helperId, action.operation, run.automationId);
      this.emitEvent({
        kind: 'step_executed',
        runId: run.runId,
        automationId: run.automationId,
        stepIndex,
        actionKind: 'helper',
        outcome: 'done',
        at: this.clock.now(),
      });
      return true;
    }

    if (action.kind === 'notify') {
      const notice: HouseAutomationNotice = {
        automationId: run.automationId,
        sequenceId: run.sequenceId,
        runId: run.runId,
        occurredAt: now,
        ...(action.title !== undefined ? { title: action.title } : {}),
        message: action.message,
        ...(action.roomId !== undefined ? { roomId: action.roomId } : {}),
        severity: action.severity,
      };
      if (this.serverConnected) await this.host.emitNotice(notice);
      else this.offlineNotices.record(run.ownerKey, notice);
      this.emitEvent({
        kind: 'step_executed',
        runId: run.runId,
        automationId: run.automationId,
        stepIndex,
        actionKind: 'notify',
        outcome: 'done',
        at: this.clock.now(),
      });
      return true;
    }

    if (run.frames.length >= MAX_SEQUENCE_DEPTH + 1) {
      this.emitEvent({
        kind: 'step_refused',
        runId: run.runId,
        automationId: run.automationId,
        stepIndex,
        code: 'sequence_depth_exceeded',
        at: now,
      });
      return action.onError !== 'stop';
    }
    if (run.frames.some((f) => f.sequenceId === action.sequenceId)) {
      this.emitEvent({
        kind: 'step_refused',
        runId: run.runId,
        automationId: run.automationId,
        stepIndex,
        code: 'sequence_cycle',
        at: now,
      });
      return action.onError !== 'stop';
    }
    const seq = this.sequences.get(action.sequenceId);
    if (!seq) {
      this.emitEvent({
        kind: 'step_refused',
        runId: run.runId,
        automationId: run.automationId,
        stepIndex,
        code: 'sequence_not_found',
        at: now,
      });
      return action.onError !== 'stop';
    }
    run.frames.push({ steps: seq.steps, index: 0, sequenceId: seq.id, sequenceVersion: seq.version });
    return true;
  }

  private async executeAllowedCapability(
    run: ActiveRun,
    input: {
      deviceId: string;
      capabilityId: string;
      command: HouseActionCommand;
      durationSeconds?: number;
      deadlineKind?: 'watering' | 'siren';
      resolvedTemperature?: number;
      stepIndex: number;
    },
  ): Promise<HouseActionOutcome> {
    const now = this.clock.now();
    const cap = this.capabilities.get(capKey(input.deviceId, input.capabilityId));
    if (!cap?.available) return 'failed';

    const contextId = this.registerContext(run.automationId, run.sequenceId);
    let createdDeadline: HouseAutomationDeadline | null = null;

    if (input.deadlineKind && input.durationSeconds !== undefined) {
      createdDeadline = await this.deadlines.registerBeforeTurnOn({
        kind: input.deadlineKind,
        deviceId: input.deviceId,
        capabilityId: input.capabilityId,
        automationId: run.automationId,
        runId: run.runId,
        durationSeconds: input.durationSeconds,
        maxCapSeconds: cap.wateringMaxRunSeconds ?? input.durationSeconds,
      });
    }

    await this.host.onPendingActionStarted?.({
      runId: run.runId,
      automationId: run.automationId,
      sequenceId: run.sequenceId,
      version: run.version,
      stepIndex: input.stepIndex,
      deviceId: input.deviceId,
      capabilityId: input.capabilityId,
      command: input.command,
      contextId,
      startedAt: now,
      durationSeconds: input.durationSeconds ?? null,
    });

    const res = await this.safeExecuteCapability({
      deviceId: input.deviceId,
      capabilityId: input.capabilityId,
      command: input.command,
      context: {
        contextId,
        automationId: run.automationId,
        sequenceId: run.sequenceId,
        runId: run.runId,
        version: run.version,
        stepIndex: input.stepIndex,
        deadlineAt: createdDeadline ? createdDeadline.deadlineAt : null,
        durationSeconds: input.durationSeconds ?? null,
        ...(input.resolvedTemperature !== undefined
          ? { resolvedTemperature: input.resolvedTemperature }
          : {}),
      },
    });
    if (res.sourceContextId) {
      this.contexts.register(res.sourceContextId, run.automationId, run.sequenceId, this.clock.now());
    }

    await this.host.onPendingActionSettled?.(run.runId, input.stepIndex, res.outcome);

    if (createdDeadline) {
      await this.deadlines.reconcileStart(
        createdDeadline,
        res.outcome,
        Boolean(res.deviceEnforcedTimeLimit || cap.deviceEnforcesTimeLimit),
      );
    }
    if (res.outcome === 'done' && input.command.kind === 'turn_off') {
      await this.deadlines.clearIfActive(input.deviceId, input.capabilityId, 'turned_off');
    }
    return res.outcome;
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
      return { outcome: 'failed', errorCode: 'failed' };
    }
  }

  private isPendingActionStillCurrent(pending: HouseAutomationPendingAction): boolean {
    if (pending.automationId !== null) {
      const automation = this.automations.get(pending.automationId);
      return Boolean(automation?.enabled && automation.version === pending.version);
    }
    if (pending.sequenceId !== null) {
      const seq = this.sequences.get(pending.sequenceId);
      return Boolean(seq && seq.version === pending.version);
    }
    return false;
  }

  private async applyHelperAction(
    helperId: HouseHelperId,
    op: HouseHelperOperation,
    originAutomationId: string | null,
  ): Promise<void> {
    const def = this.helperDefs.get(helperId);
    if (!def) return;
    const now = this.clock.now();
    const prev = this.helperStates.get(helperId) ?? initialHelperState(def, now);
    const { next, timerEvent } = applyHelperOperationTransition(def, prev, op, now);
    if (!next) return;

    this.helperStates.set(helperId, next);
    await this.host.onHelperChanged?.(helperId, next);
    if (timerEvent) {
      processHelperTimerEvent({
        helperId,
        event: timerEvent,
        originAutomationId,
        automations: this.automations.values(),
        startAutomation: (automation, kind) => this.maybeStartAutomation(automation, kind),
      });
    } else {
      processHelperStateChange({
        helperId,
        prev,
        next,
        originAutomationId,
        now,
        holds: this.holds,
        automations: this.automations.values(),
        cb: this.triggerCallbacks(),
      });
    }
    this.rescheduleWakeup();
  }
}
