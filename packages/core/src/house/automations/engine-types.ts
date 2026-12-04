/**
 * Public interfaces, contracts, events, and recovery types for `HouseAutomationEngine`.
 * Kept separate from the engine implementation so callers (house service, server, tests) can
 * import the host contract cleanly and every source file stays small and readable.
 */
import type {
  HouseActionCommand,
  HouseActionErrorCode,
  HouseActionOutcome,
  HouseCapabilityState,
} from '../../domain/house.js';
import type { HouseRoomId } from '../../ids.js';
import type { HouseAllowlistRefusalCode } from './allowlist.js';
import type {
  HouseAutomationStep,
  HouseDeadlineId,
  HouseHelperId,
  HouseHelperState,
  HouseNoticeSeverity,
  HouseSequenceId,
} from './model.js';

export interface HouseEngineClock {
  now(): number;
}

export interface HouseEngineTimerHandle {
  cancel(): void;
}

export interface HouseEngineTimers {
  setTimeout(fn: () => void, ms: number): HouseEngineTimerHandle;
}

export interface HouseAutomationActionContext {
  /** Unique context id assigned by the engine to recognize and ignore self-made changes. */
  contextId: string;
  automationId: string | null;
  sequenceId: HouseSequenceId | null;
  runId: string;
  revision: number;
  stepIndex: number;
  /** Epoch ms when a watering valve or siren must switch off; null for unbounded actions. */
  deadlineAt: number | null;
  /** Requested run time in seconds (passed to devices that enforce their own hardware timer). */
  durationSeconds: number | null;
  /** Resolved source-unit target temperature for climate `set_temperature` actions (step-rounded and checked). */
  resolvedTemperature?: number | null;
  /** True when turning off a watering valve or siren due to deadline expiry or alarm disarm. */
  isDeadlineShutoff?: boolean;
}

export interface HouseAutomationExecuteResult {
  outcome: HouseActionOutcome;
  errorCode?: HouseActionErrorCode | null;
  /** Optional external context id returned by the source (e.g. Home Assistant `context.id`). */
  sourceContextId?: string | null;
  /** True when the device accepted and enforces the time limit on its own hardware. */
  deviceEnforcedTimeLimit?: boolean;
}

export interface HouseForeignStepRequest {
  runId: string;
  automationId: string | null;
  revision: number;
  stepIndex: number;
  stepId?: string;
  stepKind: string;
  payload: Record<string, unknown>;
}

export interface HouseForeignStepResult {
  outcome: HouseActionOutcome;
  /** The server refused the step when it was about to run it (it reaches for a house device, or isn't allowed). */
  refusalCode?: HouseAllowlistRefusalCode;
}

export interface HouseAutomationNotice {
  automationId: string | null;
  sequenceId: HouseSequenceId | null;
  runId: string;
  occurredAt: number;
  title?: string;
  message: string;
  roomId?: HouseRoomId | null;
  severity: HouseNoticeSeverity;
}

export interface HouseAutomationDeadline {
  id: HouseDeadlineId;
  kind: 'watering' | 'siren';
  deviceId: string;
  capabilityId: string;
  automationId: string | null;
  runId: string | null;
  startedAt: number;
  deadlineAt: number;
  shutoffCommand: HouseActionCommand;
}

export type HouseDeadlineClearReason =
  | 'expired'
  | 'turned_off'
  | 'alarm_disarmed'
  | 'alarm_stopped'
  | 'device_enforced'
  | 'failed_start'
  | 'replaced'
  /** The device left the house (its source was removed): nothing can switch it any more. */
  | 'removed'
  /** The other engine, which set it, cleared it. */
  | 'cleared_elsewhere';

export interface HouseAutomationPendingAction {
  runId: string;
  automationId: string | null;
  sequenceId: HouseSequenceId | null;
  revision: number;
  stepIndex: number;
  deviceId: string;
  capabilityId: string;
  command: HouseActionCommand;
  contextId: string;
  startedAt: number;
  durationSeconds?: number | null;
}

export type HouseRunStopReason =
  | 'restarted'
  | 'revision_changed'
  | 'disabled'
  | 'removed'
  | 'stopped'
  | 'step_error'
  | 'step_budget_exceeded'
  /** A `while` or `until` loop ran its most rounds without its check letting it go. */
  | 'repeat_limit_reached';

export interface HouseAutomationRunStepTarget {
  deviceId: string;
  capabilityId: string;
  commandKind?: string;
  brightness?: number;
}

export type HouseAutomationRunEvent =
  | {
      kind: 'run_started';
      runId: string;
      automationId: string | null;
      sequenceId: HouseSequenceId | null;
      revision: number;
      triggerKind: string;
      at: number;
    }
  | {
      kind: 'run_completed';
      runId: string;
      automationId: string | null;
      sequenceId: HouseSequenceId | null;
      /** Set when the run ended quietly before its last step: a check that didn't hold, a wait that gave up. */
      endedBy?: 'condition' | 'wait_timeout';
      at: number;
    }
  | {
      kind: 'run_stopped';
      runId: string;
      automationId: string | null;
      sequenceId: HouseSequenceId | null;
      reason: HouseRunStopReason;
      at: number;
    }
  | {
      kind: 'run_ignored';
      automationId: string | null;
      sequenceId: HouseSequenceId | null;
      at: number;
    }
  | {
      kind: 'rate_limited';
      automationId: string | null;
      sequenceId: HouseSequenceId | null;
      window: 'burst' | 'hour';
      limit: number;
      at: number;
    }
  | {
      kind: 'step_executed';
      runId: string;
      automationId: string | null;
      stepIndex: number;
      actionKind: HouseAutomationStep['kind'];
      outcome: HouseActionOutcome;
      /** Why a capability step didn't work, as the device (or Whombat's own alarm) said. */
      errorCode?: HouseActionErrorCode | null;
      /** Device and control a capability step acted on. */
      deviceId?: string;
      capabilityId?: string;
      commandKind?: string;
      brightness?: number;
      /** Scene a scene step ran, and the device controls it actually executed. */
      sceneId?: string;
      targets?: HouseAutomationRunStepTarget[];
      at: number;
    }
  | {
      kind: 'step_refused';
      runId: string;
      automationId: string | null;
      stepIndex: number;
      code: HouseAllowlistRefusalCode;
      nestedCode?: HouseAllowlistRefusalCode;
      at: number;
    }
  | {
      kind: 'deadline_enforced';
      deadlineId: HouseDeadlineId;
      kindOfDeadline: 'watering' | 'siren';
      deviceId: string;
      capabilityId: string;
      outcome: HouseActionOutcome;
      at: number;
    }
  | {
      kind: 'schedule_missed';
      automationId: string;
      triggerIndex: number;
      dueAt: number;
      at: number;
    }
  | {
      kind: 'action_recovered';
      runId: string;
      stepIndex: number;
      resolution: 'replayed' | 'uncertain' | 'stale' | 'refused';
      outcome?: HouseActionOutcome;
      refusalCode?: HouseAllowlistRefusalCode;
      at: number;
    };

export interface HouseRemoteHelperUpdate {
  helperId: HouseHelperId;
  state: HouseHelperState;
  /** Optional explicit last-writer-wins timestamp (epoch ms); defaults to `state.changedAt`. */
  changedAt?: number;
}

export interface HouseApplyHelperResult {
  applied: boolean;
  state: HouseHelperState | null;
}

export interface HouseAutomationHost {
  executeCapabilityAction(req: {
    deviceId: string;
    capabilityId: string;
    command: HouseActionCommand;
    context: HouseAutomationActionContext;
  }): Promise<HouseAutomationExecuteResult>;
  emitNotice(notice: HouseAutomationNotice): void | Promise<void>;
  /** Executes a non-house step (for mixed automations running in the server). */
  runForeignStep?(req: HouseForeignStepRequest): Promise<HouseForeignStepResult> | HouseForeignStepResult;
  onDeadlineSet?(deadline: HouseAutomationDeadline): void | Promise<void>;
  onDeadlineCleared?(deadlineId: HouseDeadlineId, reason: HouseDeadlineClearReason): void | Promise<void>;
  onPendingActionStarted?(action: HouseAutomationPendingAction): void | Promise<void>;
  onPendingActionSettled?(
    runId: string,
    stepIndex: number,
    outcome: HouseActionOutcome | 'uncertain' | 'stale',
  ): void | Promise<void>;
  /** Called on local helper state changes so the host can persist and LWW-sync with the peer copy. */
  onHelperChanged?(helperId: HouseHelperId, state: HouseHelperState, changedAt: number): void | Promise<void>;
  /** Called when an interval schedule establishes or updates its persisted anchor (keyed by `automationId:triggerIndex`). */
  onScheduleAnchorSet?(key: string, anchor: number): void | Promise<void>;
  /** Called when a notice is buffered while the server link is down so it survives a restart. */
  onPendingNoticeSet?(ownerKey: string, notice: HouseAutomationNotice): void | Promise<void>;
  /** Called after a buffered offline notice has been delivered and cleared. */
  onPendingNoticeCleared?(ownerKey: string): void | Promise<void>;
  /** Called when the current alarm firing window starts (`number`) or ends (`null`). */
  onAlarmFiringChanged?(firingStartedAt: number | null): void | Promise<void>;
  onRunEvent?(event: HouseAutomationRunEvent): void;
}

export interface HouseAutomationRecoveryState {
  /** Deadlines persisted before the process stopped; overdue ones are switched off first on start. */
  deadlines?: readonly HouseAutomationDeadline[];
  /** Actions left mid-flight when the process stopped; only recent, current-revision, idempotent ones replay. */
  pendingActions?: readonly HouseAutomationPendingAction[];
  /** Persisted helper runtime states. */
  helperStates?: Readonly<Record<string, HouseHelperState>>;
  /** Persisted notices buffered while the server link was down. */
  pendingNotices?: readonly HouseAutomationNotice[];
  /** Persisted interval schedule anchors keyed by `${automationId}:${triggerIndex}`. */
  scheduleAnchors?: Readonly<Record<string, number>>;
  /** Persisted start epoch ms of an in-progress alarm firing (bounds total siren time across restart). */
  alarmFiringStartedAt?: number | null;
  /**
   * Last timestamp the engine was active before stopping.
   * Used to report missed schedules without running them and to fire holds that matured during `(lastActiveAt, now]`.
   */
  lastActiveAt?: number;
}

export interface HouseAutomationStartupReport {
  enforcedDeadlines: Array<{
    deadlineId: HouseDeadlineId;
    deviceId: string;
    capabilityId: string;
    status: 'turned_off' | 'retry_scheduled';
  }>;
  replayedActions: Array<{
    runId: string;
    stepIndex: number;
    outcome: HouseActionOutcome;
  }>;
  uncertainActions: Array<{
    runId: string;
    stepIndex: number;
    reason: 'not_idempotent' | 'refused';
    refusalCode?: HouseAllowlistRefusalCode;
  }>;
  skippedStaleActions: Array<{
    runId: string;
    stepIndex: number;
  }>;
  missedSchedules: Array<{
    automationId: string;
    triggerIndex: number;
    dueAt: number;
  }>;
  rebuiltHolds: number;
  firedOverdueHolds: number;
}

export interface HouseStateChangeInput {
  deviceId: string;
  capabilityId: string;
  state: HouseCapabilityState;
  /** Action context id or source context id when known (used to ignore self-made changes). */
  contextId?: string | null;
  /**
   * The automation that made this change, when the caller knows it without a context id (Whombat's own alarm names
   * the automation that armed or disarmed it): that automation isn't started by its own change.
   */
  originAutomationId?: string | null;
}

export interface HouseCapabilityEventInput {
  deviceId: string;
  capabilityId: string;
  eventKind: string;
  at: number;
  contextId?: string | null;
}

export interface HouseAutomationEngineOptions {
  clock: HouseEngineClock;
  timers: HouseEngineTimers;
  host: HouseAutomationHost;
  /** Maximum delay (ms) past a schedule's due time before treating it as missed. Default: 60s. */
  missedScheduleGraceMs?: number;
  /** Retry interval (ms) if a deadline shutoff fails because a device is offline. Default: 30s. */
  deadlineRetryIntervalMs?: number;
  /** How long recent self-made action contexts are remembered (ms). Default: 5 minutes. */
  contextTtlMs?: number;
  /** Maximum runs within `burstWindowMs` per automation or sequence. Default: 10. */
  maxRunsPerBurst?: number;
  /** Sliding burst window duration (ms). Default: 10 seconds. */
  burstWindowMs?: number;
  /** Maximum total steps executed in a single run (across nested sequences). Default: 500. */
  maxStepsPerRun?: number;
  /** Maximum age (ms) of an interrupted action eligible for startup replay. Default: 60 seconds. */
  recoveryReplayMaxAgeMs?: number;
  /** Maximum age (ms) of a capability event accepted by event triggers. Default: 2 minutes. */
  eventFreshnessMs?: number;
  /** Optional id generator override (defaults to cryptographically random ids via `randomIdBody`). */
  idGenerator?: (prefix: string) => string;
}
