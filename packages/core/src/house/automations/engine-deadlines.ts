/**
 * Crash-surviving deadline tracker for watering valves and sirens: persists deadlines before
 * activation, caps continuous extensions on already-running devices, clears on confirmed shutoff
 * or hardware-enforced limits, silences sirens on alarm disarm, and retries failed shutoffs.
 */
import type { HouseActionCommand } from '../../domain/house.js';
import { capKey } from './engine-state.js';
import type {
  HouseAutomationActionContext,
  HouseAutomationDeadline,
  HouseAutomationExecuteResult,
  HouseAutomationHost,
  HouseAutomationRunEvent,
  HouseDeadlineClearReason,
  HouseEngineClock,
} from './engine-types.js';
import { type HouseDeadlineId, SIREN_MAX_RUN_SECONDS } from './model.js';

export interface DeadlineControllerDeps {
  clock: HouseEngineClock;
  host: HouseAutomationHost;
  retryIntervalMs: number;
  nextDeadlineId(): HouseDeadlineId;
  registerContext(automationId: string | null): string;
  registerExternalContext(contextId: string, automationId: string | null): void;
  safeExecuteCapability(req: {
    deviceId: string;
    capabilityId: string;
    command: HouseActionCommand;
    context: HouseAutomationActionContext;
  }): Promise<HouseAutomationExecuteResult>;
  emitEvent(event: HouseAutomationRunEvent): void;
  rescheduleWakeup(): void;
}

export class DeadlineController {
  private readonly deadlines = new Map<string, HouseAutomationDeadline>();
  private readonly retryAt = new Map<string, number>();
  private readonly enforcing = new Set<string>();

  constructor(private readonly deps: DeadlineControllerDeps) {}

  /** Loads persisted deadlines at startup and immediately switches off any that already passed. */
  async restoreAndEnforceOverdue(
    persisted: readonly HouseAutomationDeadline[],
    now: number,
  ): Promise<
    Array<{
      deadlineId: HouseDeadlineId;
      deviceId: string;
      capabilityId: string;
      status: 'turned_off' | 'retry_scheduled';
    }>
  > {
    const overdue: HouseAutomationDeadline[] = [];
    for (const dl of persisted) {
      this.deadlines.set(capKey(dl.deviceId, dl.capabilityId), dl);
      if (dl.deadlineAt <= now) overdue.push(dl);
    }
    const results: Array<{
      deadlineId: HouseDeadlineId;
      deviceId: string;
      capabilityId: string;
      status: 'turned_off' | 'retry_scheduled';
    }> = [];
    for (const dl of overdue) {
      const turnedOff = await this.enforce(dl, 'expired');
      results.push({
        deadlineId: dl.id,
        deviceId: dl.deviceId,
        capabilityId: dl.capabilityId,
        status: turnedOff ? 'turned_off' : 'retry_scheduled',
      });
    }
    return results;
  }

  /**
   * Registers a crash-surviving deadline before sending a watering or siren `turn_on`.
   * Repeated activations on an already-running capability never extend past `startedAt + maxCapSeconds`.
   */
  async registerBeforeTurnOn(input: {
    kind: 'watering' | 'siren';
    deviceId: string;
    capabilityId: string;
    automationId: string | null;
    runId: string;
    durationSeconds: number;
    maxCapSeconds: number;
  }): Promise<HouseAutomationDeadline> {
    const now = this.deps.clock.now();
    const k = capKey(input.deviceId, input.capabilityId);
    const existing = this.deadlines.get(k);
    const limitSeconds = input.kind === 'siren' ? SIREN_MAX_RUN_SECONDS : input.maxCapSeconds;
    const startedAt = existing ? existing.startedAt : now;
    const cappedDeadline = Math.min(now + input.durationSeconds * 1000, startedAt + limitSeconds * 1000);
    if (existing) {
      await this.deps.host.onDeadlineCleared?.(existing.id, 'replaced');
    }
    const created: HouseAutomationDeadline = {
      id: this.deps.nextDeadlineId(),
      kind: input.kind,
      deviceId: input.deviceId,
      capabilityId: input.capabilityId,
      automationId: input.automationId,
      runId: input.runId,
      startedAt,
      deadlineAt: cappedDeadline,
      shutoffCommand: { kind: 'turn_off' },
    };
    this.deadlines.set(k, created);
    this.retryAt.delete(k);
    await this.deps.host.onDeadlineSet?.(created);
    this.deps.rescheduleWakeup();
    return created;
  }

  /** Clears a newly registered deadline when start failed or hardware enforces the timer itself. */
  async reconcileStart(
    created: HouseAutomationDeadline,
    outcome: HouseAutomationExecuteResult['outcome'],
    deviceEnforced: boolean,
  ): Promise<void> {
    const k = capKey(created.deviceId, created.capabilityId);
    if (this.deadlines.get(k)?.id !== created.id) return;
    if (outcome === 'failed') {
      this.deadlines.delete(k);
      await this.deps.host.onDeadlineCleared?.(created.id, 'failed_start');
    } else if (outcome === 'done' && deviceEnforced) {
      this.deadlines.delete(k);
      await this.deps.host.onDeadlineCleared?.(created.id, 'device_enforced');
    }
  }

  /** Clears any active deadline when the capability turns off cleanly. */
  async clearIfActive(
    deviceId: string,
    capabilityId: string,
    reason: HouseDeadlineClearReason,
  ): Promise<void> {
    const k = capKey(deviceId, capabilityId);
    const active = this.deadlines.get(k);
    if (!active) return;
    this.deadlines.delete(k);
    this.retryAt.delete(k);
    await this.deps.host.onDeadlineCleared?.(active.id, reason);
  }

  /** Immediately switches off all active sirens (used when the house alarm disarms). */
  async shutOffActiveSirens(reason: 'alarm_disarmed'): Promise<void> {
    const sirens = [...this.deadlines.values()].filter((d) => d.kind === 'siren');
    for (const dl of sirens) {
      await this.enforce(dl, reason);
    }
  }

  /** Returns every deadline due (or due for retry) at `now` that is not already being enforced. */
  collectDue(now: number): HouseAutomationDeadline[] {
    const out: HouseAutomationDeadline[] = [];
    for (const [k, dl] of this.deadlines) {
      const dueAt = this.retryAt.get(k) ?? dl.deadlineAt;
      if (dueAt <= now && !this.enforcing.has(k)) out.push(dl);
    }
    return out;
  }

  /** Switches off one deadline's capability, scheduling a retry if the shutoff did not confirm. */
  async enforce(dl: HouseAutomationDeadline, reason: 'expired' | 'alarm_disarmed'): Promise<boolean> {
    const k = capKey(dl.deviceId, dl.capabilityId);
    if (this.enforcing.has(k)) return false;
    this.enforcing.add(k);

    try {
      const now = this.deps.clock.now();
      const contextId = this.deps.registerContext(dl.automationId);
      const res = await this.deps.safeExecuteCapability({
        deviceId: dl.deviceId,
        capabilityId: dl.capabilityId,
        command: dl.shutoffCommand,
        context: {
          contextId,
          automationId: dl.automationId,
          sequenceId: null,
          runId: dl.runId ?? dl.id,
          version: 0,
          stepIndex: -1,
          deadlineAt: dl.deadlineAt,
          durationSeconds: null,
          isDeadlineShutoff: true,
        },
      });
      if (res.sourceContextId) {
        this.deps.registerExternalContext(res.sourceContextId, dl.automationId);
      }

      this.deps.emitEvent({
        kind: 'deadline_enforced',
        deadlineId: dl.id,
        kindOfDeadline: dl.kind,
        deviceId: dl.deviceId,
        capabilityId: dl.capabilityId,
        outcome: res.outcome,
        at: now,
      });

      if (res.outcome === 'done') {
        if (this.deadlines.get(k)?.id === dl.id) {
          this.deadlines.delete(k);
          this.retryAt.delete(k);
          await this.deps.host.onDeadlineCleared?.(dl.id, reason);
        }
        return true;
      }

      if (this.deadlines.get(k)?.id === dl.id) {
        this.retryAt.set(k, this.deps.clock.now() + this.deps.retryIntervalMs);
      }
      return false;
    } finally {
      this.enforcing.delete(k);
      this.deps.rescheduleWakeup();
    }
  }

  nextWakeAt(): number | null {
    let earliest: number | null = null;
    for (const [k, dl] of this.deadlines) {
      const t = this.retryAt.get(k) ?? dl.deadlineAt;
      if (earliest === null || t < earliest) earliest = t;
    }
    return earliest;
  }

  snapshot(): HouseAutomationDeadline[] {
    return [...this.deadlines.values()];
  }
}
