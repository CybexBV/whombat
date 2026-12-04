/**
 * Step execution helpers for `HouseAutomationEngine`: executes capability, scene, helper, notify,
 * foreign, and nested-sequence steps with pre- and post-write allowlist and revision re-checks, wherever they sit
 * (inside branches and loops too).
 */
import type {
  HouseActionCommand,
  HouseActionErrorCode,
  HouseActionOutcome,
  HouseCapabilityKind,
  HouseCapabilityState,
} from '../../domain/house.js';
import type { HouseSceneId } from '../../ids.js';
import {
  checkCapabilityActionAllowed,
  checkHouseAutomationAction,
  checkSceneAllowed,
  type HouseAllowlistCheckContext,
  isSirenCapability,
} from './allowlist.js';
import type { DeadlineController } from './engine-deadlines.js';
import { frameFits, type HouseRunEarlyEnd } from './engine-flow.js';
import { capKey, type OfflineNoticeBuffer, safeHostCall } from './engine-state.js';
import type {
  HouseAutomationActionContext,
  HouseAutomationDeadline,
  HouseAutomationExecuteResult,
  HouseAutomationHost,
  HouseAutomationNotice,
  HouseAutomationRunEvent,
  HouseAutomationRunStepTarget,
  HouseEngineClock,
  HouseRunStopReason,
} from './engine-types.js';
import type {
  HouseAlarmStatus,
  HouseAutomationCapabilityInfo,
  HouseAutomationEntry,
  HouseAutomationStep,
  HouseHelperId,
  HouseHelperOperation,
  HouseHelperState,
  HouseRepeatStep,
  HouseSceneDefinition,
  HouseSequenceDefinition,
  HouseSequenceId,
  HouseWaitForStep,
} from './model.js';
import { renderNotifyMessage } from './notify-format.js';

export interface RunFrame {
  /** The run's own steps, a named sequence it calls, the path a branch took, or one round of a `repeat`. */
  kind: 'root' | 'sequence' | 'branch' | 'repeat';
  steps: readonly HouseAutomationStep[];
  index: number;
  sequenceId: HouseSequenceId | null;
  sequenceRevision: number | null;
  /**
   * For a `repeat` frame: the loop, which round runs now (from 1), and the loop step's own index; whether this round
   * sent a device command, waited, or already paused before the next round.
   */
  repeat?: {
    step: HouseRepeatStep;
    round: number;
    stepIndex: number;
    sent?: boolean;
    waited?: boolean;
    paused?: boolean;
  };
}

/** A run waiting in a `wait_for` step. */
export interface ActiveWaitFor {
  step: HouseWaitForStep;
  stepIndex: number;
  /** The stand-in entry whose triggers are the step's; trigger matching treats it like an automation. */
  entry: HouseAutomationEntry | null;
}

export interface ActiveRun {
  runId: string;
  ownerKey: string;
  automationId: string | null;
  sequenceId: HouseSequenceId | null;
  revision: number;
  triggeredByAlarm: boolean;
  /** The `id` of the trigger that started this run, or null when unnamed / started by hand. */
  triggerId: string | null;
  /** The device capability whose trigger started this run, or null for time/presence/helper/manual runs. */
  triggerDevice: { deviceId: string; capabilityId: string } | null;
  frames: RunFrame[];
  stepCounter: number;
  waitUntil: number | null;
  /** Set while the run waits in a `wait_for` (then `waitUntil` is when its time runs out). */
  waitFor: ActiveWaitFor | null;
  /** How the latest `wait_for` ended: true when its time ran out; null before any. */
  waitTimedOut: boolean | null;
  /** Set when the run ended quietly before its last step (a check that didn't hold, a wait that gave up). */
  endedBy: HouseRunEarlyEnd | null;
  cancelled: boolean;
  cancelReason: HouseRunStopReason | null;
  running: boolean;
}

/** The steps the executor runs; waits, checks, branches and loops are the engine's own. */
export type HouseActionStep = Extract<
  HouseAutomationStep,
  { kind: 'capability' | 'scene' | 'helper' | 'notify' | 'foreign' | 'sequence' }
>;

export interface StepExecutorDeps {
  clock: HouseEngineClock;
  host: HouseAutomationHost;
  deadlines: DeadlineController;
  offlineNotices: OfflineNoticeBuffer;
  capabilities: ReadonlyMap<string, HouseAutomationCapabilityInfo>;
  scenes: ReadonlyMap<HouseSceneId, HouseSceneDefinition>;
  sequences: ReadonlyMap<HouseSequenceId, HouseSequenceDefinition>;
  soundedSirens: Set<string>;
  isServerConnected(): boolean;
  currentAlarmStatus(): HouseAlarmStatus;
  buildAllowlistContext(phase: 'save' | 'run', triggeredByAlarm: boolean): HouseAllowlistCheckContext;
  checkRunRevisionFresh(run: ActiveRun): 'ok' | 'revision_changed' | 'disabled' | 'removed';
  registerContext(automationId: string | null, sequenceId: HouseSequenceId | null): string;
  registerExternalContext(
    contextId: string,
    automationId: string | null,
    sequenceId: HouseSequenceId | null,
  ): void;
  safeExecuteCapability(req: {
    deviceId: string;
    capabilityId: string;
    command: HouseActionCommand;
    context: HouseAutomationActionContext;
  }): Promise<HouseAutomationExecuteResult>;
  applyHelperAction(
    helperId: HouseHelperId,
    op: HouseHelperOperation,
    originAutomationId: string | null,
  ): Promise<void>;
  getCapabilityState(
    deviceId: string,
    capabilityId: string,
  ): { kind: HouseCapabilityKind; state: HouseCapabilityState } | undefined;
  getHelperState(helperId: HouseHelperId): HouseHelperState | undefined;
  emitEvent(event: HouseAutomationRunEvent): void;
}

interface CapabilityExecOutcome {
  outcome: HouseActionOutcome;
  /** The target was unavailable, so no command was sent. */
  unavailable?: boolean;
  refused?: boolean;
  aborted?: boolean;
  /** Why the device (or Whombat's own alarm) said no, when it did. */
  errorCode?: HouseActionErrorCode | null;
}

/** Executes one non-wait step of an active run, returning whether the run may continue to the next step. */
export async function executeAutomationStep(
  deps: StepExecutorDeps,
  run: ActiveRun,
  step: HouseActionStep,
  stepIndex: number,
): Promise<boolean> {
  const now = deps.clock.now();
  const allowCtx = deps.buildAllowlistContext('run', run.triggeredByAlarm);

  if (step.kind === 'capability') {
    const check = checkCapabilityActionAllowed(step, allowCtx);
    if (!check.allowed) {
      deps.emitEvent({
        kind: 'step_refused',
        runId: run.runId,
        automationId: run.automationId,
        stepIndex,
        code: check.code,
        at: now,
      });
      return step.onError !== 'stop';
    }
    const res = await executeAllowedCapability(deps, run, {
      deviceId: step.deviceId,
      capabilityId: step.capabilityId,
      command: step.command,
      requestedDurationSeconds: step.durationSeconds,
      durationSeconds: check.effectiveDurationSeconds,
      deadlineKind: check.deadlineKind,
      resolvedTemperature: check.resolvedTemperature,
      stepIndex,
    });
    if (res.aborted) return true;
    if (res.refused) return step.onError !== 'stop';
    deps.emitEvent({
      kind: 'step_executed',
      runId: run.runId,
      automationId: run.automationId,
      stepIndex,
      actionKind: 'capability',
      outcome: res.outcome,
      deviceId: step.deviceId,
      capabilityId: step.capabilityId,
      commandKind: step.command.kind,
      ...(step.command.kind === 'set_brightness' && typeof step.command.brightness === 'number'
        ? { brightness: step.command.brightness }
        : {}),
      ...(res.outcome !== 'done' && res.errorCode ? { errorCode: res.errorCode } : {}),
      at: deps.clock.now(),
    });
    return (
      res.outcome === 'done' ||
      step.onError !== 'stop' ||
      (res.unavailable === true && step.skipUnavailable === true)
    );
  }

  if (step.kind === 'scene') {
    const scene = deps.scenes.get(step.sceneId);
    if (!scene) {
      deps.emitEvent({
        kind: 'step_refused',
        runId: run.runId,
        automationId: run.automationId,
        stepIndex,
        code: 'scene_not_found',
        at: now,
      });
      return step.onError !== 'stop';
    }
    const check = checkSceneAllowed(scene, allowCtx);
    if (!check.allowed) {
      deps.emitEvent({
        kind: 'step_refused',
        runId: run.runId,
        automationId: run.automationId,
        stepIndex,
        code: check.code,
        nestedCode: check.nestedCode,
        at: now,
      });
      return step.onError !== 'stop';
    }
    let allOk = true;
    const executedTargets: HouseAutomationRunStepTarget[] = [];
    for (const target of scene.actions) {
      if (run.cancelled || deps.checkRunRevisionFresh(run) !== 'ok') return true;
      const targetCheck = checkCapabilityActionAllowed(
        target,
        deps.buildAllowlistContext('run', run.triggeredByAlarm),
      );
      if (!targetCheck.allowed) {
        allOk = false;
        deps.emitEvent({
          kind: 'step_refused',
          runId: run.runId,
          automationId: run.automationId,
          stepIndex,
          code: 'scene_action_not_allowed',
          nestedCode: targetCheck.code,
          at: deps.clock.now(),
        });
        if (step.onError === 'stop') return false;
        continue;
      }
      const res = await executeAllowedCapability(deps, run, {
        deviceId: target.deviceId,
        capabilityId: target.capabilityId,
        command: target.command,
        requestedDurationSeconds: target.durationSeconds,
        durationSeconds: targetCheck.effectiveDurationSeconds,
        deadlineKind: targetCheck.deadlineKind,
        resolvedTemperature: targetCheck.resolvedTemperature,
        stepIndex,
      });
      if (res.aborted) return true;
      if (res.unavailable && step.skipUnavailable) continue;
      if (!res.refused && (res.outcome === 'done' || res.outcome === 'not_confirmed')) {
        executedTargets.push({
          deviceId: target.deviceId,
          capabilityId: target.capabilityId,
          commandKind: target.command.kind,
          ...(target.command.kind === 'set_brightness' && typeof target.command.brightness === 'number'
            ? { brightness: target.command.brightness }
            : {}),
        });
      }
      if (res.refused || res.outcome !== 'done') {
        allOk = false;
        if (step.onError === 'stop') {
          if (res.refused) return false;
          break;
        }
      }
    }
    deps.emitEvent({
      kind: 'step_executed',
      runId: run.runId,
      automationId: run.automationId,
      stepIndex,
      actionKind: 'scene',
      outcome: allOk ? 'done' : 'failed',
      sceneId: step.sceneId,
      targets: executedTargets,
      at: deps.clock.now(),
    });
    return allOk || step.onError !== 'stop';
  }

  if (step.kind === 'helper') {
    const check = checkHouseAutomationAction(step, allowCtx);
    if (!check.allowed) {
      deps.emitEvent({
        kind: 'step_refused',
        runId: run.runId,
        automationId: run.automationId,
        stepIndex,
        code: check.code,
        at: now,
      });
      return step.onError !== 'stop';
    }
    await deps.applyHelperAction(step.helperId, step.operation, run.automationId);
    deps.emitEvent({
      kind: 'step_executed',
      runId: run.runId,
      automationId: run.automationId,
      stepIndex,
      actionKind: 'helper',
      outcome: 'done',
      at: deps.clock.now(),
    });
    return true;
  }

  if (step.kind === 'notify') {
    const triggerCap = run.triggerDevice
      ? deps.capabilities.get(capKey(run.triggerDevice.deviceId, run.triggerDevice.capabilityId))
      : undefined;
    const notice: HouseAutomationNotice = {
      automationId: run.automationId,
      sequenceId: run.sequenceId,
      runId: run.runId,
      occurredAt: now,
      ...(step.title !== undefined ? { title: step.title } : {}),
      message: renderNotifyMessage(step, {
        getCapabilityState: (d, c) => deps.getCapabilityState(d, c),
        getHelperState: (h) => deps.getHelperState(h),
        triggerDevice: triggerCap
          ? { deviceName: triggerCap.deviceName, roomName: triggerCap.roomName ?? null }
          : null,
      }),
      ...(step.roomId !== undefined ? { roomId: step.roomId } : {}),
      severity: step.severity,
    };
    let outcome: HouseActionOutcome = 'done';
    if (deps.isServerConnected()) {
      try {
        await deps.host.emitNotice(notice);
      } catch {
        // Buffer failed notices so they are not lost, and keep executing subsequent steps.
        deps.offlineNotices.record(run.ownerKey, notice);
        await safeHostCall(() => deps.host.onPendingNoticeSet?.(run.ownerKey, notice));
        outcome = 'not_confirmed';
      }
    } else {
      deps.offlineNotices.record(run.ownerKey, notice);
      await safeHostCall(() => deps.host.onPendingNoticeSet?.(run.ownerKey, notice));
    }
    deps.emitEvent({
      kind: 'step_executed',
      runId: run.runId,
      automationId: run.automationId,
      stepIndex,
      actionKind: 'notify',
      outcome,
      at: deps.clock.now(),
    });
    return true;
  }

  if (step.kind === 'foreign') {
    if (!deps.host.runForeignStep) {
      deps.emitEvent({
        kind: 'step_refused',
        runId: run.runId,
        automationId: run.automationId,
        stepIndex,
        code: 'foreign_step_unsupported',
        at: now,
      });
      return step.onError !== 'stop';
    }
    let outcome: HouseActionOutcome;
    try {
      const res = await deps.host.runForeignStep({
        runId: run.runId,
        automationId: run.automationId,
        revision: run.revision,
        stepIndex,
        ...(step.id !== undefined ? { stepId: step.id } : {}),
        stepKind: step.stepKind,
        payload: step.payload,
      });
      if (res.refusalCode) {
        deps.emitEvent({
          kind: 'step_refused',
          runId: run.runId,
          automationId: run.automationId,
          stepIndex,
          code: res.refusalCode,
          at: deps.clock.now(),
        });
        return step.onError !== 'stop';
      }
      outcome = res.outcome;
    } catch {
      outcome = 'failed';
    }
    deps.emitEvent({
      kind: 'step_executed',
      runId: run.runId,
      automationId: run.automationId,
      stepIndex,
      actionKind: 'foreign',
      outcome,
      at: deps.clock.now(),
    });
    return outcome === 'done' || step.onError !== 'stop';
  }

  if (!frameFits(run)) {
    deps.emitEvent({
      kind: 'step_refused',
      runId: run.runId,
      automationId: run.automationId,
      stepIndex,
      code: 'sequence_depth_exceeded',
      at: now,
    });
    return step.onError !== 'stop';
  }
  if (run.frames.some((f) => f.sequenceId === step.sequenceId)) {
    deps.emitEvent({
      kind: 'step_refused',
      runId: run.runId,
      automationId: run.automationId,
      stepIndex,
      code: 'sequence_cycle',
      at: now,
    });
    return step.onError !== 'stop';
  }
  const seq = deps.sequences.get(step.sequenceId);
  if (!seq) {
    deps.emitEvent({
      kind: 'step_refused',
      runId: run.runId,
      automationId: run.automationId,
      stepIndex,
      code: 'sequence_not_found',
      at: now,
    });
    return step.onError !== 'stop';
  }
  run.frames.push({
    kind: 'sequence',
    steps: seq.steps,
    index: 0,
    sequenceId: seq.id,
    sequenceRevision: seq.revision,
  });
  return true;
}

async function executeAllowedCapability(
  deps: StepExecutorDeps,
  run: ActiveRun,
  input: {
    deviceId: string;
    capabilityId: string;
    command: HouseActionCommand;
    requestedDurationSeconds?: number;
    durationSeconds?: number;
    deadlineKind?: 'watering' | 'siren';
    resolvedTemperature?: number;
    stepIndex: number;
  },
): Promise<CapabilityExecOutcome> {
  const now = deps.clock.now();
  const k = capKey(input.deviceId, input.capabilityId);
  const cap = deps.capabilities.get(k);
  if (!cap?.available) return { outcome: 'failed', unavailable: true };

  const contextId = deps.registerContext(run.automationId, run.sequenceId);
  let createdDeadline: HouseAutomationDeadline | null = null;

  if (input.deadlineKind && input.durationSeconds !== undefined) {
    createdDeadline = await deps.deadlines.registerBeforeTurnOn({
      kind: input.deadlineKind,
      deviceId: input.deviceId,
      capabilityId: input.capabilityId,
      automationId: run.automationId,
      runId: run.runId,
      durationSeconds: input.durationSeconds,
      maxCapSeconds: cap.wateringMaxRunSeconds ?? input.durationSeconds,
      firingStartedAt: input.deadlineKind === 'siren' ? deps.currentAlarmStatus().firingStartedAt : null,
    });
  }

  try {
    await deps.host.onPendingActionStarted?.({
      runId: run.runId,
      automationId: run.automationId,
      sequenceId: run.sequenceId,
      revision: run.revision,
      stepIndex: input.stepIndex,
      deviceId: input.deviceId,
      capabilityId: input.capabilityId,
      command: input.command,
      contextId,
      startedAt: now,
      durationSeconds: input.durationSeconds ?? null,
    });
  } catch (err) {
    if (createdDeadline) {
      await deps.deadlines.abandonStart(createdDeadline).catch(() => undefined);
    }
    throw err;
  }

  // Re-check run revision, availability, and allowlist right before sending the command
  // with zero awaits in between (guards against alarm disarm or edit races during writes).
  if (run.cancelled || deps.checkRunRevisionFresh(run) !== 'ok') {
    await safeHostCall(() => deps.host.onPendingActionSettled?.(run.runId, input.stepIndex, 'stale'));
    if (createdDeadline) await deps.deadlines.abandonStart(createdDeadline);
    return { outcome: 'failed', aborted: true };
  }

  const freshCap = deps.capabilities.get(k);
  if (!freshCap?.available) {
    await safeHostCall(() => deps.host.onPendingActionSettled?.(run.runId, input.stepIndex, 'failed'));
    if (createdDeadline) await deps.deadlines.abandonStart(createdDeadline);
    return { outcome: 'failed', unavailable: true };
  }

  const freshCheck = checkCapabilityActionAllowed(
    {
      deviceId: input.deviceId,
      capabilityId: input.capabilityId,
      command: input.command,
      durationSeconds: input.requestedDurationSeconds,
    },
    deps.buildAllowlistContext('run', run.triggeredByAlarm),
  );
  if (!freshCheck.allowed) {
    deps.emitEvent({
      kind: 'step_refused',
      runId: run.runId,
      automationId: run.automationId,
      stepIndex: input.stepIndex,
      code: freshCheck.code,
      at: deps.clock.now(),
    });
    await safeHostCall(() => deps.host.onPendingActionSettled?.(run.runId, input.stepIndex, 'failed'));
    if (createdDeadline) await deps.deadlines.abandonStart(createdDeadline);
    return { outcome: 'failed', refused: true };
  }

  if (isSirenCapability(freshCap) && input.command.kind === 'turn_on') {
    deps.soundedSirens.add(k);
  }

  const effectiveDuration =
    freshCheck.effectiveDurationSeconds !== undefined && input.durationSeconds !== undefined
      ? Math.min(input.durationSeconds, freshCheck.effectiveDurationSeconds)
      : (freshCheck.effectiveDurationSeconds ?? input.durationSeconds ?? null);

  const res = await deps.safeExecuteCapability({
    deviceId: input.deviceId,
    capabilityId: input.capabilityId,
    command: input.command,
    context: {
      contextId,
      automationId: run.automationId,
      sequenceId: run.sequenceId,
      runId: run.runId,
      revision: run.revision,
      stepIndex: input.stepIndex,
      deadlineAt: createdDeadline ? createdDeadline.deadlineAt : null,
      durationSeconds: effectiveDuration,
      ...(freshCheck.resolvedTemperature !== undefined
        ? { resolvedTemperature: freshCheck.resolvedTemperature }
        : input.resolvedTemperature !== undefined
          ? { resolvedTemperature: input.resolvedTemperature }
          : {}),
    },
  });
  if (res.sourceContextId) {
    deps.registerExternalContext(res.sourceContextId, run.automationId, run.sequenceId);
  }

  await safeHostCall(() => deps.host.onPendingActionSettled?.(run.runId, input.stepIndex, res.outcome));

  if (createdDeadline) {
    await deps.deadlines.reconcileStart(
      createdDeadline,
      res.outcome,
      Boolean(res.deviceEnforcedTimeLimit || freshCap.deviceEnforcesTimeLimit),
    );
  }
  if (input.deadlineKind === 'siren' && res.outcome !== 'failed') {
    const afterAlarm = deps.currentAlarmStatus();
    if (!afterAlarm.firing) {
      deps.soundedSirens.clear();
      await deps.deadlines.shutOffAllSirens(
        afterAlarm.armed ? 'alarm_stopped' : 'alarm_disarmed',
        deps.capabilities,
      );
    }
  }
  if (res.outcome === 'done' && input.command.kind === 'turn_off') {
    deps.soundedSirens.delete(k);
    await deps.deadlines.clearIfActive(input.deviceId, input.capabilityId, 'turned_off');
  }
  return { outcome: res.outcome, ...(res.errorCode ? { errorCode: res.errorCode } : {}) };
}
