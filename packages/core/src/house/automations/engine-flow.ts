/**
 * Running a `HouseAutomationEngine` run's steps: branches, loops, waits and early ends. A run is a stack of frames:
 * its own steps, a named sequence it calls, the path an `if` or `choose` took, or one round of a `repeat`. Every step
 * inside a frame runs through the same executor as a top-level step, so the allowlist, deadlines and siren rules
 * apply there too.
 */
import type { ActiveRun, HouseActionStep, RunFrame } from './engine-executor.js';
import type { HouseAutomationRunEvent, HouseRunStopReason } from './engine-types.js';
import {
  type HouseAutomationCondition,
  type HouseAutomationStep,
  type HouseBlockStep,
  type HouseWaitForStep,
  MAX_REPEAT_ROUNDS,
  MAX_SEQUENCE_DEPTH,
} from './model.js';

/**
 * How long a loop round that sent a device command without waiting pauses before the next round, so a tight loop
 * can't flood a slow radio network (Zigbee, KNX) with commands.
 */
export const REPEAT_ROUND_PAUSE_MS = 250;

/** Whether every one of a list of checks holds now, for this run. */
export type ChecksHold = (conditions: readonly HouseAutomationCondition[]) => boolean;

/** Why a run, or the named sequence it is in, ended before its last step without failing. */
export type HouseRunEarlyEnd = 'condition' | 'wait_timeout';

/** True while another frame fits on the run's stack (branches and named sequences share one depth). */
export function frameFits(run: ActiveRun): boolean {
  return run.frames.length < MAX_SEQUENCE_DEPTH + 1;
}

/**
 * Enters an `if`, `choose` or `repeat`: pushes the frame of the path it takes, or nothing when no path applies
 * (a false `if` without `else`, no `choose` option and no default, a `while` that doesn't hold at the start).
 * `too_deep` when the frame would sit deeper than a run allows.
 */
export function enterBlock(
  run: ActiveRun,
  step: HouseBlockStep,
  stepIndex: number,
  holds: ChecksHold,
): 'entered' | 'skipped' | 'too_deep' {
  let steps: readonly HouseAutomationStep[] | undefined;
  let repeat: RunFrame['repeat'];
  switch (step.kind) {
    case 'if':
      steps = holds(step.conditions) ? step.then : step.else;
      break;
    case 'choose':
      steps = step.options.find((o) => holds(o.conditions))?.steps ?? step.default;
      break;
    case 'repeat':
      if (step.while !== undefined && !holds(step.while)) return 'skipped';
      steps = step.steps;
      repeat = { step, round: 1, stepIndex };
      break;
  }
  if (!steps || steps.length === 0) return 'skipped';
  if (!frameFits(run)) return 'too_deep';
  run.frames.push({
    kind: repeat ? 'repeat' : 'branch',
    steps,
    index: 0,
    sequenceId: null,
    sequenceRevision: null,
    ...(repeat ? { repeat } : {}),
  });
  return 'entered';
}

/**
 * At the end of a `repeat` round: `again` starts the next round, `done` leaves the loop, and `limit` means a
 * `while` or `until` loop ran `MAX_REPEAT_ROUNDS` rounds without its check letting it go (the run stops there).
 */
export function nextRepeatRound(frame: RunFrame, holds: ChecksHold): 'again' | 'done' | 'limit' {
  const r = frame.repeat;
  if (!r) return 'done';
  const step = r.step;
  if (step.count !== undefined) return r.round < step.count ? 'again' : 'done';
  if (step.until !== undefined && holds(step.until)) return 'done';
  if (step.while !== undefined && !holds(step.while)) return 'done';
  return r.round >= MAX_REPEAT_ROUNDS ? 'limit' : 'again';
}

/**
 * Ends the steps the run is in after a check that doesn't hold or a wait that gave up: the named sequence it is
 * in (the steps that called it go on), or else the whole run, quietly. Branch and round frames on the way end too.
 */
export function endRoutine(run: ActiveRun, why: HouseRunEarlyEnd): void {
  while (run.frames.length > 0) {
    const frame = run.frames.pop() as RunFrame;
    if (frame.kind === 'sequence') return;
    if (frame.kind === 'root') {
      run.endedBy = why;
      return;
    }
  }
}

/** Notes on every loop round the run is in that it sent a device command, or waited. */
function markRounds(run: ActiveRun, what: 'sent' | 'waited'): void {
  for (const frame of run.frames) {
    if (frame.repeat) frame.repeat[what] = true;
  }
}

/** Ends the whole run quietly, whichever named sequence it is in. */
export function endRun(run: ActiveRun, why: HouseRunEarlyEnd): void {
  run.frames.length = 0;
  run.endedBy = why;
}

/** What running a run's steps needs from the engine. */
export interface HouseRunDriverDeps {
  maxStepsPerRun: number;
  now(): number;
  checkRunRevisionFresh(run: ActiveRun): 'ok' | 'revision_changed' | 'disabled' | 'removed';
  checksHold(run: ActiveRun, conditions: readonly HouseAutomationCondition[]): boolean;
  /** Starts a `wait_for`; false when there is nothing to wait for (its check holds already). */
  beginWaitFor(run: ActiveRun, step: HouseWaitForStep, stepIndex: number): boolean;
  executeStep(run: ActiveRun, step: HouseActionStep, stepIndex: number): Promise<boolean>;
  emitEvent(event: HouseAutomationRunEvent): void;
  completeRun(run: ActiveRun): void;
  finishCancelledRun(run: ActiveRun): void;
  releaseWait(run: ActiveRun): void;
  rescheduleWakeup(): void;
}

/**
 * Runs a run's steps until it waits, ends or stops. A wait (`wait`, `wait_for`) returns; the engine calls this again
 * when the wait is over.
 */
export async function driveHouseRun(deps: HouseRunDriverDeps, run: ActiveRun): Promise<void> {
  if (run.running) return;
  run.running = true;
  const stop = (reason: HouseRunStopReason) => {
    run.cancelled = true;
    run.cancelReason = reason;
    deps.finishCancelledRun(run);
  };
  const holds: ChecksHold = (conditions) => deps.checksHold(run, conditions);

  try {
    while (run.frames.length > 0) {
      if (run.cancelled) {
        deps.finishCancelledRun(run);
        return;
      }
      const freshness = deps.checkRunRevisionFresh(run);
      if (freshness !== 'ok') return stop(freshness);

      const top = run.frames[run.frames.length - 1] as RunFrame;
      if (top.index >= top.steps.length) {
        const next = top.repeat ? nextRepeatRound(top, holds) : 'done';
        if (next === 'limit') return stop('repeat_limit_reached');
        if (next === 'again' && top.repeat) {
          const r = top.repeat;
          if (r.sent && !r.waited && !r.paused) {
            // The loop's checks are read again after the pause, as they stand then.
            r.paused = true;
            run.waitUntil = deps.now() + REPEAT_ROUND_PAUSE_MS;
            deps.rescheduleWakeup();
            return;
          }
          top.index = 0;
          r.round += 1;
          r.sent = false;
          r.waited = false;
          r.paused = false;
        } else {
          run.frames.pop();
        }
        continue;
      }

      if (run.stepCounter >= deps.maxStepsPerRun) return stop('step_budget_exceeded');

      const step = top.steps[top.index] as HouseAutomationStep;
      top.index += 1;
      const stepIndex = run.stepCounter;
      run.stepCounter += 1;

      switch (step.kind) {
        case 'wait':
          markRounds(run, 'waited');
          run.waitUntil = deps.now() + step.seconds * 1000;
          deps.rescheduleWakeup();
          return;
        case 'wait_for':
          if (deps.beginWaitFor(run, step, stepIndex)) {
            markRounds(run, 'waited');
            return;
          }
          break;
        case 'condition':
          if (!holds(step.conditions)) endRoutine(run, 'condition');
          break;
        case 'if':
        case 'choose':
        case 'repeat':
          if (enterBlock(run, step, stepIndex, holds) === 'too_deep') {
            // Only a named sequence changed after saving can make this; stop rather than skip a whole path.
            deps.emitEvent({
              kind: 'step_refused',
              runId: run.runId,
              automationId: run.automationId,
              stepIndex,
              code: 'sequence_depth_exceeded',
              at: deps.now(),
            });
            return stop('step_error');
          }
          break;
        default:
          if (step.kind === 'capability' || step.kind === 'scene' || step.kind === 'foreign') {
            markRounds(run, 'sent');
          }
          if (!(await deps.executeStep(run, step, stepIndex))) return stop('step_error');
      }
    }
    deps.completeRun(run);
  } catch {
    deps.releaseWait(run);
    stop('step_error');
  } finally {
    run.running = false;
    deps.rescheduleWakeup();
  }
}
