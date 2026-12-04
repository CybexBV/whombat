/**
 * The runs waiting in a `wait_for`. A wait on triggers gets a stand-in automation entry of its own, matched next to
 * the automations by the same trigger code, so a trigger that must hold for a while (`forSeconds`) works the same in
 * a wait. A wait for a check ends when a change to its device makes the check hold.
 */
import type { ActiveRun } from './engine-executor.js';
import { endRoutine, endRun } from './engine-flow.js';
import { evaluateHouseCondition, type HouseConditionEvalContext } from './evaluate.js';
import { type HouseAutomationEntry, type HouseWaitForStep, MAX_RUNS_PER_HOUR } from './model.js';

/** What waiting needs from the engine. */
export interface HouseWaitingRunsDeps {
  now(): number;
  conditionContext(): HouseConditionEvalContext;
  /** Forgets the held triggers of a stand-in entry. */
  forgetHolds(entryId: string): void;
  /** Runs a run's next steps once its wait is over. */
  resume(run: ActiveRun): void;
  rescheduleWakeup(): void;
}

/** The id of a run's wait, and of its stand-in entry: one for each run and step. */
function waitKey(run: ActiveRun, stepIndex: number): string {
  return `wait:${run.runId}:${stepIndex}`;
}

export class HouseWaitingRuns {
  private readonly runs = new Map<string, ActiveRun>();

  constructor(private readonly deps: HouseWaitingRunsDeps) {}

  /** The stand-in entries of the runs waiting on triggers. */
  entries(): HouseAutomationEntry[] {
    const out: HouseAutomationEntry[] = [];
    for (const run of this.runs.values()) {
      if (run.waitFor?.entry && !run.cancelled) out.push(run.waitFor.entry);
    }
    return out;
  }

  runIds(): string[] {
    return [...this.runs.values()].map((run) => run.runId);
  }

  /** The run waiting behind a wait's id (a stand-in entry whose trigger fired, or whose held trigger came due). */
  get(key: string): ActiveRun | undefined {
    return this.runs.get(key);
  }

  /**
   * Starts a run's wait: false when its check holds already (the run goes straight on). Triggers count only from
   * now on, as in Home Assistant.
   */
  begin(run: ActiveRun, step: HouseWaitForStep, stepIndex: number): boolean {
    if (step.condition && evaluateHouseCondition(step.condition, this.deps.conditionContext())) {
      run.waitTimedOut = false;
      return false;
    }
    const key = waitKey(run, stepIndex);
    const entry: HouseAutomationEntry | null = step.triggers
      ? {
          id: key,
          enabled: true,
          program: {
            revision: 1,
            triggers: step.triggers,
            conditions: [],
            steps: [],
            mode: 'restart',
            maxRunsPerHour: MAX_RUNS_PER_HOUR,
          },
        }
      : null;
    run.waitFor = { step, stepIndex, entry };
    run.waitUntil = this.deps.now() + step.timeoutSeconds * 1000;
    this.runs.set(key, run);
    this.deps.rescheduleWakeup();
    return true;
  }

  /** Ends a run's wait: what it waited for came (`timedOut` false) or its time ran out. */
  finish(run: ActiveRun, timedOut: boolean): void {
    const waitFor = run.waitFor;
    if (!waitFor || run.cancelled) return;
    this.release(run);
    run.waitTimedOut = timedOut;
    if (timedOut && waitFor.step.onTimeout === 'end_run') endRun(run, 'wait_timeout');
    else if (timedOut && waitFor.step.continueOnTimeout === false) endRoutine(run, 'wait_timeout');
    this.deps.resume(run);
  }

  /** Forgets whatever a run waits on: its time, its stand-in entry and that entry's held triggers. */
  release(run: ActiveRun): void {
    run.waitUntil = null;
    const waitFor = run.waitFor;
    if (!waitFor) return;
    run.waitFor = null;
    const key = waitKey(run, waitFor.stepIndex);
    this.runs.delete(key);
    this.deps.forgetHolds(key);
  }

  /** After a device changed: ends the waits whose check on that device holds now. */
  settle(deviceId: string, capabilityId: string): void {
    const ctx = this.deps.conditionContext();
    for (const run of [...this.runs.values()]) {
      const condition = run.waitFor?.step.condition;
      if (condition?.deviceId !== deviceId || condition.capabilityId !== capabilityId) continue;
      if (evaluateHouseCondition(condition, ctx)) this.finish(run, false);
    }
  }

  clear(): void {
    this.runs.clear();
  }
}
