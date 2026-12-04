/**
 * Crash-surviving deadline tracker for watering valves and sirens: persists new deadlines before
 * replacing old ones, caps continuous extensions and per-firing siren run time, clears only on
 * confirmed shutoff or hardware-enforced limits, silences every siren on alarm disarm, and retries
 * failed shutoffs.
 */
import type { HouseActionCommand, HouseCapabilityState } from '../../domain/house.js';
import { isSirenCapability } from './allowlist.js';
import { capKey, safeHostCall } from './engine-state.js';
import type {
  HouseAutomationActionContext,
  HouseAutomationDeadline,
  HouseAutomationExecuteResult,
  HouseAutomationHost,
  HouseAutomationRunEvent,
  HouseDeadlineClearReason,
  HouseEngineClock,
} from './engine-types.js';
import { type HouseAutomationCapabilityInfo, type HouseDeadlineId, SIREN_MAX_RUN_SECONDS } from './model.js';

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

interface TrackedDeadline {
  deadline: HouseAutomationDeadline;
  /** True while `turn_on` is still in flight; routine `off` polls during start must not clear it. */
  starting: boolean;
  /** Epoch ms once the device is confirmed running (`done` or observed `on`); null while starting or `not_confirmed`. */
  confirmedAt: number | null;
}

export class DeadlineController {
  private readonly deadlines = new Map<string, TrackedDeadline>();
  /**
   * A turn-on in flight, by the deadline it set: the switch-off time of the device already running, kept until the
   * new turn-on went through and put back when it didn't, so a running valve or siren is never left without one.
   */
  private readonly replaces = new Map<HouseDeadlineId, TrackedDeadline>();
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
    // A stop during a turn-on leaves two for one device: the later one is kept, the other goes.
    const kept = new Map<string, HouseAutomationDeadline>();
    const dropped: HouseAutomationDeadline[] = [];
    for (const dl of persisted) {
      const k = capKey(dl.deviceId, dl.capabilityId);
      const other = kept.get(k);
      if (other && other.deadlineAt >= dl.deadlineAt) {
        dropped.push(dl);
        continue;
      }
      if (other) dropped.push(other);
      kept.set(k, dl);
    }
    const overdue: HouseAutomationDeadline[] = [];
    for (const [k, dl] of kept) {
      this.deadlines.set(k, { deadline: dl, starting: false, confirmedAt: dl.startedAt });
      if (dl.deadlineAt <= now) overdue.push(dl);
    }
    for (const dl of dropped) await safeHostCall(() => this.deps.host.onDeadlineCleared?.(dl.id, 'replaced'));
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
   * Registers a crash-surviving deadline before sending a watering or siren `turn_on`. Persists the new deadline first;
   * the one it replaces goes only once the turn-on went through (`reconcileStart`), and comes back when it didn't.
   */
  async registerBeforeTurnOn(input: {
    kind: 'watering' | 'siren';
    deviceId: string;
    capabilityId: string;
    automationId: string | null;
    runId: string;
    durationSeconds: number;
    maxCapSeconds: number;
    firingStartedAt?: number | null;
  }): Promise<HouseAutomationDeadline> {
    const now = this.deps.clock.now();
    const k = capKey(input.deviceId, input.capabilityId);
    const existing = this.deadlines.get(k);
    const limitSeconds = input.kind === 'siren' ? SIREN_MAX_RUN_SECONDS : input.maxCapSeconds;
    // A siren still running from an earlier alarm firing starts afresh for a new one (a fire during a break-in).
    const fromEarlierFiring =
      existing !== undefined &&
      input.kind === 'siren' &&
      input.firingStartedAt != null &&
      existing.deadline.startedAt < input.firingStartedAt;
    const startedAt = existing && !fromEarlierFiring ? existing.deadline.startedAt : now;
    let cappedDeadline = Math.min(now + input.durationSeconds * 1000, startedAt + limitSeconds * 1000);
    if (input.kind === 'siren' && input.firingStartedAt != null) {
      cappedDeadline = Math.min(cappedDeadline, input.firingStartedAt + SIREN_MAX_RUN_SECONDS * 1000);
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

    // Save the new deadline first so a crash between set and clear leaves both rather than neither.
    await this.deps.host.onDeadlineSet?.(created);

    const replaced = this.deadlines.get(k);
    this.deadlines.set(k, { deadline: created, starting: true, confirmedAt: null });
    this.retryAt.delete(k);
    if (replaced && replaced.deadline.id !== created.id) this.replaces.set(created.id, replaced);
    this.deps.rescheduleWakeup();
    return created;
  }

  /**
   * A turn-on that didn't go through (failed, refused, cut short, the device gone for a moment): its deadline goes and
   * the device keeps the switch-off time it had.
   */
  async abandonStart(created: HouseAutomationDeadline): Promise<void> {
    const k = capKey(created.deviceId, created.capabilityId);
    const before = this.replaces.get(created.id);
    this.replaces.delete(created.id);
    if (this.deadlines.get(k)?.deadline.id === created.id) {
      if (before) this.deadlines.set(k, before);
      else this.deadlines.delete(k);
      this.retryAt.delete(k);
    } else {
      // A newer turn-on in flight replaced this one: it replaces what this one replaced.
      for (const [id, tracked] of this.replaces)
        if (tracked.deadline.id === created.id) {
          if (before) this.replaces.set(id, before);
          else this.replaces.delete(id);
        }
    }
    await safeHostCall(() => this.deps.host.onDeadlineCleared?.(created.id, 'failed_start'));
    this.deps.rescheduleWakeup();
  }

  /** A deadline went (its turn-on went through, or the device is off): the ones it replaced go too. */
  private async dropReplaced(id: HouseDeadlineId): Promise<void> {
    let old = this.replaces.get(id);
    this.replaces.delete(id);
    while (old) {
      const gone = old.deadline.id;
      old = this.replaces.get(gone);
      this.replaces.delete(gone);
      await safeHostCall(() => this.deps.host.onDeadlineCleared?.(gone, 'replaced'));
    }
  }

  /**
   * Reconciles a newly registered deadline once `turn_on` settles.
   * Only an explicit `failed` start or a confirmed hardware-enforced timer clears it;
   * `not_confirmed` leaves the deadline armed until enforced.
   */
  async reconcileStart(
    created: HouseAutomationDeadline,
    outcome: HouseAutomationExecuteResult['outcome'],
    deviceEnforced: boolean,
  ): Promise<void> {
    if (outcome === 'failed') return this.abandonStart(created);
    const k = capKey(created.deviceId, created.capabilityId);
    const entry = this.deadlines.get(k);
    if (entry?.deadline.id !== created.id) {
      // Replaced by a newer turn-on still in flight: that one decides; this one only notes how its start went.
      const superseded = [...this.replaces.values()].find((t) => t.deadline.id === created.id);
      if (superseded) {
        superseded.starting = false;
        if (outcome === 'done') superseded.confirmedAt = this.deps.clock.now();
      }
      return;
    }

    entry.starting = false;
    // It went through (or may have): the switch-off time it replaced is no longer needed.
    await this.dropReplaced(created.id);
    if (outcome === 'done' && deviceEnforced) {
      this.deadlines.delete(k);
      this.retryAt.delete(k);
      await safeHostCall(() => this.deps.host.onDeadlineCleared?.(created.id, 'device_enforced'));
    } else if (outcome === 'done') {
      entry.confirmedAt = this.deps.clock.now();
    }
    // `not_confirmed`: leave confirmedAt = null and keep the deadline armed until enforced.
  }

  /**
   * Takes over a deadline the other engine set when it turned the device on through this one, so the device still goes
   * off on time while that engine is away. Kept like this engine's own: saved first, then enforced at its time. One
   * that can't be saved is still kept and enforced while this engine runs; the error is the caller's to log.
   */
  async adopt(dl: HouseAutomationDeadline, confirmed: boolean): Promise<void> {
    const k = capKey(dl.deviceId, dl.capabilityId);
    const replaced = this.deadlines.get(k);
    let notSaved: unknown = null;
    try {
      await this.deps.host.onDeadlineSet?.(dl);
    } catch (err) {
      notSaved = err;
    }
    this.deadlines.set(k, {
      deadline: dl,
      starting: false,
      confirmedAt: confirmed ? this.deps.clock.now() : null,
    });
    this.retryAt.delete(k);
    if (replaced && replaced.deadline.id !== dl.id) {
      await this.dropReplaced(replaced.deadline.id);
      await safeHostCall(() => this.deps.host.onDeadlineCleared?.(replaced.deadline.id, 'replaced'));
    }
    this.deps.rescheduleWakeup();
    if (notSaved) throw notSaved;
  }

  /** Marks an unconfirmed deadline as confirmed running if the device subsequently reports `on: true`. */
  noteObservedOn(deviceId: string, capabilityId: string): void {
    const entry = this.deadlines.get(capKey(deviceId, capabilityId));
    if (!entry || entry.starting || entry.confirmedAt !== null) return;
    entry.confirmedAt = this.deps.clock.now();
  }

  /**
   * Clears an active deadline on an observed `off` state ONLY after start was confirmed and
   * the reported state is not older than when the run started.
   */
  async clearOnObservedOff(
    deviceId: string,
    capabilityId: string,
    lastChanged: string | null,
  ): Promise<void> {
    const k = capKey(deviceId, capabilityId);
    const entry = this.deadlines.get(k);
    if (!entry || entry.starting || entry.confirmedAt === null) return;
    if (lastChanged !== null) {
      const changedMs = Date.parse(lastChanged);
      if (Number.isFinite(changedMs) && changedMs < entry.deadline.startedAt) return;
    }
    this.deadlines.delete(k);
    this.retryAt.delete(k);
    await this.dropReplaced(entry.deadline.id);
    await safeHostCall(() => this.deps.host.onDeadlineCleared?.(entry.deadline.id, 'turned_off'));
  }

  /** Unconditionally clears any active deadline for a capability (e.g. after an explicit `turn_off` succeeded). */
  async clearIfActive(
    deviceId: string,
    capabilityId: string,
    reason: HouseDeadlineClearReason,
  ): Promise<void> {
    const k = capKey(deviceId, capabilityId);
    const entry = this.deadlines.get(k);
    if (!entry) return;
    this.deadlines.delete(k);
    this.retryAt.delete(k);
    await this.dropReplaced(entry.deadline.id);
    await safeHostCall(() => this.deps.host.onDeadlineCleared?.(entry.deadline.id, reason));
  }

  /** Clears a specific deadline by id if it is still the active entry for its capability. */
  async clearById(deadlineId: HouseDeadlineId, reason: HouseDeadlineClearReason): Promise<void> {
    for (const [k, entry] of this.deadlines) {
      if (entry.deadline.id !== deadlineId) continue;
      this.deadlines.delete(k);
      this.retryAt.delete(k);
      await this.dropReplaced(deadlineId);
      await safeHostCall(() => this.deps.host.onDeadlineCleared?.(deadlineId, reason));
      return;
    }
  }

  hasActiveSiren(): boolean {
    for (const entry of this.deadlines.values()) {
      if (entry.deadline.kind === 'siren') return true;
    }
    return false;
  }

  /**
   * Startup reconciliation when the alarm is not armed and firing: switches off every siren that
   * has a saved deadline OR is currently reported `on` (including hardware-timed sirens).
   */
  async shutOffActiveOrOnSirens(
    reason: 'alarm_disarmed' | 'alarm_stopped',
    capabilities: ReadonlyMap<string, HouseAutomationCapabilityInfo>,
    capabilityStates: ReadonlyMap<string, HouseCapabilityState>,
  ): Promise<void> {
    const handled = new Set<string>();
    const activeSirens = [...this.deadlines.values()]
      .map((entry) => entry.deadline)
      .filter((d) => d.kind === 'siren');

    for (const dl of activeSirens) {
      handled.add(capKey(dl.deviceId, dl.capabilityId));
      await this.enforce(dl, reason);
    }

    for (const [k, cap] of capabilities) {
      if (handled.has(k) || cap.readOnly || !isSirenCapability(cap)) continue;
      const st = capabilityStates.get(k);
      if (!st?.available || st.on !== true) continue;
      const contextId = this.deps.registerContext(null);
      const res = await this.deps.safeExecuteCapability({
        deviceId: cap.deviceId,
        capabilityId: cap.capabilityId,
        command: { kind: 'turn_off' },
        context: {
          contextId,
          automationId: null,
          sequenceId: null,
          runId: `siren_shutoff_${cap.capabilityId}`,
          revision: 0,
          stepIndex: -1,
          deadlineAt: null,
          durationSeconds: null,
          isDeadlineShutoff: true,
        },
      });
      if (res.sourceContextId) {
        this.deps.registerExternalContext(res.sourceContextId, null);
      }
    }
  }

  /**
   * Immediately switches off every siren: both active siren deadlines and every writable siren
   * capability (including hardware-timed sirens whose deadline was cleared on start).
   */
  async shutOffAllSirens(
    reason: 'alarm_disarmed' | 'alarm_stopped',
    capabilities: ReadonlyMap<string, HouseAutomationCapabilityInfo>,
  ): Promise<void> {
    const handled = new Set<string>();
    const activeSirens = [...this.deadlines.values()]
      .map((entry) => entry.deadline)
      .filter((d) => d.kind === 'siren');

    for (const dl of activeSirens) {
      handled.add(capKey(dl.deviceId, dl.capabilityId));
      await this.enforce(dl, reason);
    }

    for (const [k, cap] of capabilities) {
      if (handled.has(k) || cap.readOnly || !isSirenCapability(cap)) continue;
      const contextId = this.deps.registerContext(null);
      const res = await this.deps.safeExecuteCapability({
        deviceId: cap.deviceId,
        capabilityId: cap.capabilityId,
        command: { kind: 'turn_off' },
        context: {
          contextId,
          automationId: null,
          sequenceId: null,
          runId: `siren_shutoff_${cap.capabilityId}`,
          revision: 0,
          stepIndex: -1,
          deadlineAt: null,
          durationSeconds: null,
          isDeadlineShutoff: true,
        },
      });
      if (res.sourceContextId) {
        this.deps.registerExternalContext(res.sourceContextId, null);
      }
    }
  }

  /** Returns every deadline due (or due for retry) at `now` that is not already being enforced. */
  collectDue(now: number): HouseAutomationDeadline[] {
    const out: HouseAutomationDeadline[] = [];
    for (const [k, entry] of this.deadlines) {
      const dueAt = this.retryAt.get(k) ?? entry.deadline.deadlineAt;
      if (dueAt <= now && !this.enforcing.has(k)) out.push(entry.deadline);
    }
    return out;
  }

  /** Switches off one deadline's capability, scheduling a retry if the shutoff did not confirm. */
  async enforce(
    dl: HouseAutomationDeadline,
    reason: 'expired' | 'alarm_disarmed' | 'alarm_stopped',
  ): Promise<boolean> {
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
          revision: 0,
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
        if (this.deadlines.get(k)?.deadline.id === dl.id) {
          this.deadlines.delete(k);
          this.retryAt.delete(k);
          await this.dropReplaced(dl.id);
          await safeHostCall(() => this.deps.host.onDeadlineCleared?.(dl.id, reason));
        }
        return true;
      }

      if (this.deadlines.get(k)?.deadline.id === dl.id) {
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
    for (const [k, entry] of this.deadlines) {
      const t = this.retryAt.get(k) ?? entry.deadline.deadlineAt;
      if (earliest === null || t < earliest) earliest = t;
    }
    return earliest;
  }

  snapshot(): HouseAutomationDeadline[] {
    return [...this.deadlines.values()].map((entry) => entry.deadline);
  }
}
