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
  HouseAutomationAction,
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
  version: number;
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
  | 'device_enforced'
  | 'failed_start'
  | 'replaced';

export interface HouseAutomationPendingAction {
  runId: string;
  automationId: string | null;
  sequenceId: HouseSequenceId | null;
  version: number;
  stepIndex: number;
  deviceId: string;
  capabilityId: string;
  command: HouseActionCommand;
  contextId: string;
  startedAt: number;
  durationSeconds?: number | null;
}

export type HouseAutomationRunEvent =
  | {
      kind: 'run_started';
      runId: string;
      automationId: string | null;
      sequenceId: HouseSequenceId | null;
      version: number;
      triggerKind: string;
      at: number;
    }
  | {
      kind: 'run_completed';
      runId: string;
      automationId: string | null;
      sequenceId: HouseSequenceId | null;
      at: number;
    }
  | {
      kind: 'run_stopped';
      runId: string;
      automationId: string | null;
      sequenceId: HouseSequenceId | null;
      reason: 'restarted' | 'version_changed' | 'disabled' | 'removed' | 'stopped' | 'step_error';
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
      limit: number;
      at: number;
    }
  | {
      kind: 'step_executed';
      runId: string;
      automationId: string | null;
      stepIndex: number;
      actionKind: HouseAutomationAction['kind'];
      outcome: HouseActionOutcome;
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

export interface HouseAutomationHost {
  executeCapabilityAction(req: {
    deviceId: string;
    capabilityId: string;
    command: HouseActionCommand;
    context: HouseAutomationActionContext;
  }): Promise<HouseAutomationExecuteResult>;
  emitNotice(notice: HouseAutomationNotice): void | Promise<void>;
  onDeadlineSet?(deadline: HouseAutomationDeadline): void | Promise<void>;
  onDeadlineCleared?(deadlineId: HouseDeadlineId, reason: HouseDeadlineClearReason): void | Promise<void>;
  onPendingActionStarted?(action: HouseAutomationPendingAction): void | Promise<void>;
  onPendingActionSettled?(
    runId: string,
    stepIndex: number,
    outcome: HouseActionOutcome | 'uncertain' | 'stale',
  ): void | Promise<void>;
  onHelperChanged?(helperId: HouseHelperId, state: HouseHelperState): void | Promise<void>;
  onRunEvent?(event: HouseAutomationRunEvent): void;
}

export interface HouseAutomationRecoveryState {
  /** Deadlines persisted before the process stopped; overdue ones are switched off first on start. */
  deadlines?: readonly HouseAutomationDeadline[];
  /** Actions left mid-flight when the process stopped; only idempotent ones replay. */
  pendingActions?: readonly HouseAutomationPendingAction[];
  /** Persisted helper runtime states. */
  helperStates?: Readonly<Record<string, HouseHelperState>>;
  /** Last timestamp the engine was active before stopping (used to report missed schedules without running them). */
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
}

export interface HouseStateChangeInput {
  deviceId: string;
  capabilityId: string;
  state: HouseCapabilityState;
  /** Action context id or source context id when known (used to ignore self-made changes). */
  contextId?: string | null;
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
}
