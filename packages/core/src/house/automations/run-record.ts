/**
 * A house automation's run as one record, built from the engine's run events. The house service and the server's
 * engine both use it, so a run reads the same wherever it ran.
 */
import type { HouseServiceAutomationRunRecord } from '../service-contract.js';
import type { HouseAutomationRunEvent, HouseRunStopReason } from './engine-types.js';

/** The most steps a record keeps (the contract's limit); a longer run keeps its first ones. */
const MAX_RECORDED_STEPS = 100;

const FAILED_STOPS: ReadonlySet<HouseRunStopReason> = new Set([
  'step_error',
  'step_budget_exceeded',
  'repeat_limit_reached',
]);

export class HouseRunRecorder {
  readonly #inFlight = new Map<string, HouseServiceAutomationRunRecord>();

  /**
   * Applies one run event. Returns the run's record when the event is about a run: `finished` once it ended
   * (succeeded, failed or stopped), else it is still running. Null for events about no run.
   */
  apply(
    event: HouseAutomationRunEvent,
  ): { record: HouseServiceAutomationRunRecord; finished: boolean } | null {
    switch (event.kind) {
      case 'run_started': {
        const record: HouseServiceAutomationRunRecord = {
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
        this.#inFlight.set(event.runId, record);
        return { record, finished: false };
      }
      case 'step_executed': {
        const record = this.#inFlight.get(event.runId);
        if (!record) return null;
        if (record.steps.length < MAX_RECORDED_STEPS)
          record.steps.push({
            stepIndex: event.stepIndex,
            actionKind: event.actionKind,
            outcome:
              event.outcome === 'done'
                ? 'succeeded'
                : event.outcome === 'not_confirmed'
                  ? 'uncertain'
                  : 'failed',
            refusalCode: null,
            ...(event.errorCode ? { errorCode: event.errorCode } : {}),
            ...(event.deviceId ? { deviceId: event.deviceId } : {}),
            ...(event.capabilityId ? { capabilityId: event.capabilityId } : {}),
            ...(event.commandKind ? { commandKind: event.commandKind } : {}),
            ...(event.brightness !== undefined ? { brightness: event.brightness } : {}),
            ...(event.sceneId ? { sceneId: event.sceneId } : {}),
            ...(event.targets !== undefined ? { targets: event.targets } : {}),
            at: event.at,
          });
        if (event.outcome === 'failed') record.status = 'failed';
        return { record, finished: false };
      }
      case 'step_refused': {
        const record = this.#inFlight.get(event.runId);
        if (!record) return null;
        if (record.steps.length < MAX_RECORDED_STEPS)
          record.steps.push({
            stepIndex: event.stepIndex,
            actionKind: 'capability',
            outcome: 'refused',
            refusalCode: event.code,
            at: event.at,
          });
        record.refusalCode = event.code;
        record.status = 'failed';
        return { record, finished: false };
      }
      case 'run_completed': {
        const record = this.#inFlight.get(event.runId);
        if (!record) return null;
        this.#inFlight.delete(event.runId);
        const failed = record.steps.some((s) => s.outcome === 'failed' || s.outcome === 'refused');
        record.status = failed ? 'failed' : 'succeeded';
        record.finishedAt = event.at;
        return { record, finished: true };
      }
      case 'run_stopped': {
        const record = this.#inFlight.get(event.runId);
        if (!record) return null;
        this.#inFlight.delete(event.runId);
        // A run stopped by its own steps (an error, too many steps, a loop that never let go) failed; one stopped
        // from outside (a newer version, switched off, removed, a restart) only stopped.
        record.status = FAILED_STOPS.has(event.reason) || record.refusalCode ? 'failed' : 'stopped';
        record.stopReason = event.reason;
        record.finishedAt = event.at;
        return { record, finished: true };
      }
      default:
        return null;
    }
  }

  /** Runs still going, for one automation or all. */
  running(automationId?: string): HouseServiceAutomationRunRecord[] {
    const all = [...this.#inFlight.values()];
    return automationId === undefined ? all : all.filter((r) => r.automationId === automationId);
  }

  clear(): void {
    this.#inFlight.clear();
  }
}
