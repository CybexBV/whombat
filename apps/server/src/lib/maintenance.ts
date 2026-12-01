/**
 * The drain gate (docs/decisions/managed-runtime.md MR-15; `@whombat/control-contracts/local` `DrainRequest`).
 *
 * - scope `all` (updates, network changes): no new agent turn is handed to a runner, no approved action starts
 *   executing, the automation engine starts no step, the GitHub poller rests; session commands answer
 *   `unavailable` (reads still work). Everything waiting is already durable (dispatches, approvals, automation
 *   runs, jobs), so resuming picks it up where it was.
 * - scope `writes` (a backup checkpoint): a write barrier. New writes wait, in the commit pipeline and outside it
 *   (`db/writes.ts` `dbWrite`), the ones in flight finish, file-moving workers pause; running turns continue (their
 *   writes wait too).
 * - a backup's scope `all` (the copy fallback on a filesystem without snapshots): the drain first, and once the
 *   running work it waits for has finished, the write barrier too (`holdWritesOnceDrained`), so the database dump and
 *   the copied files agree. Writes flow while work drains: a running turn that has to write must be able to finish.
 *
 * The caller holds it with a lease: without a renewal (the same request id) the gate opens again by itself, so a
 * crashed manager or backup service never leaves the runtime drained.
 */

export type DrainScope = 'all' | 'writes';

export interface DrainHold {
  requestId: string;
  scope: DrainScope;
  reason: string;
  since: Date;
  leaseUntil: Date;
}

/** How long an update's question about running work counts as an update waiting (`MaintenanceGate.updateWaits`). */
export const UPDATE_WAITS_MS = 2 * 60_000;

export class MaintenanceGate {
  #hold: DrainHold | null = null;
  /**
   * Quarantine (a restored replacement, appliance BK-13; `WHOMBAT_QUARANTINE_FILE` exists): no schedules,
   * automations, runner turns, approved executions, poller or outbound effects until the person releases it.
   */
  quarantined = false;
  #leaseTimer: NodeJS.Timeout | null = null;
  #barrierWaiters: (() => void)[] = [];
  /** A backup's scope `all` holds writes too, from the moment its running work had drained. */
  #writesLatched = false;
  /** Writes in flight (`dbWrite` counts them, the commit pipeline's among them). */
  activeWrites = 0;
  /**
   * How long a person's command waits for a drain to end before it is turned away: while an update waits for running
   * work, the manager drains only for the moment it takes to ask, and a command sent then must not fail.
   */
  settleMs = 5_000;
  readonly #listeners = new Set<(draining: boolean) => void>();
  /** When an update last asked what still runs and found work it waits for (`noteUpdateWaits`). */
  #updateWaitsAt: number | null = null;

  /**
   * An update asked what still runs and some of it holds the update: a turn that only waits for a T3 Code thread hands
   * that wait to Whombat (`updateWaits`), so the update needn't wait for the whole fix.
   */
  noteUpdateWaits(now: Date): void {
    this.#updateWaitsAt = now.getTime();
  }

  /** Whether an update waited for running work in the last `UPDATE_WAITS_MS` (it asks again every few seconds). */
  updateWaits(now: Date): boolean {
    return this.#updateWaitsAt !== null && now.getTime() - this.#updateWaitsAt < UPDATE_WAITS_MS;
  }

  /** Scope `all` is held: no new turns, executions, automation steps or session commands. */
  get draining(): boolean {
    return this.#hold?.scope === 'all';
  }

  /** Background effects must wait: drained (scope `all`) or quarantined. */
  get paused(): boolean {
    return this.draining || this.quarantined;
  }

  /**
   * A backup holds writes now (scope `writes`, or its drained scope `all`). Synchronous, so a write can see the barrier
   * open and count itself in one step, with no moment between them for a backup to take its hold (`db/writes.ts`).
   */
  get writesHeld(): boolean {
    return this.#hold?.scope === 'writes' || (this.#hold?.scope === 'all' && this.#writesLatched);
  }

  /**
   * A backup's scope `all` found no running work left: from now on writes wait as well, until it resumes. Holds of
   * other reasons (an update, a network change) never hold writes: the runtime stops or carries on after them.
   */
  holdWritesOnceDrained(): void {
    if (this.#hold?.scope === 'all' && this.#hold.reason === 'backup') this.#writesLatched = true;
  }

  /** Any drain (either scope) is held. */
  get held(): DrainHold | null {
    return this.#hold;
  }

  get since(): Date | null {
    return this.#hold?.since ?? null;
  }

  get reason(): string | null {
    return this.#hold?.reason ?? null;
  }

  /** Whether the gate is open, or opens within `settleMs`. */
  async opened(): Promise<boolean> {
    if (!this.draining) return true;
    return new Promise((resolve) => {
      const done = (open: boolean) => {
        clearTimeout(timer);
        off();
        resolve(open);
      };
      const timer = setTimeout(() => done(false), this.settleMs);
      timer.unref?.();
      const off = this.onChange((draining) => {
        if (!draining) done(true);
      });
    });
  }

  /**
   * New writes wait here while a write barrier is held. A drain of scope `all` holds them only for a backup and only
   * once its running work has drained; before that, and for an update, it stops the work that starts most of them
   * instead (turns, automation steps, session commands).
   */
  async writeBarrier(): Promise<void> {
    while (this.writesHeld) await new Promise<void>((resolve) => this.#barrierWaiters.push(resolve));
  }

  /**
   * Takes or renews a hold. Returns `busy` when another request id holds it. A simple `drain(reason, now)` (tests,
   * scripts) holds scope `all` without a lease.
   */
  drain(
    reason: string,
    now: Date,
    options: { requestId?: string; scope?: DrainScope; leaseMs?: number } = {},
  ): 'held' | 'busy' {
    const requestId = options.requestId ?? 'local';
    if (this.#hold && this.#hold.requestId !== requestId) return 'busy';
    const leaseMs = options.leaseMs ?? 24 * 3600_000;
    const wasDraining = this.draining;
    const scope = options.scope ?? this.#hold?.scope ?? 'all';
    // A renewal keeps the latch; a new hold, or another scope or reason, starts without it.
    if (!this.#hold || this.#hold.scope !== scope || this.#hold.reason !== reason) this.#writesLatched = false;
    this.#hold = {
      requestId,
      scope,
      reason,
      since: this.#hold?.since ?? now,
      leaseUntil: new Date(now.getTime() + leaseMs),
    };
    // Writes that waited at a barrier this hold no longer has go on now, not only at the resume.
    if (!this.writesHeld) for (const w of this.#barrierWaiters.splice(0)) w();
    if (this.#leaseTimer) clearTimeout(this.#leaseTimer);
    this.#leaseTimer = setTimeout(() => this.resume(), leaseMs);
    this.#leaseTimer.unref?.();
    if (wasDraining !== this.draining) for (const l of this.#listeners) l(this.draining);
    return 'held';
  }

  /** Opens the gate (`requestId` must match the holder when given). */
  resume(requestId?: string): 'resumed' | 'busy' {
    if (!this.#hold) return 'resumed';
    if (requestId !== undefined && this.#hold.requestId !== requestId && this.#hold.requestId !== 'local')
      return 'busy';
    const wasDraining = this.draining;
    this.#hold = null;
    this.#writesLatched = false;
    if (this.#leaseTimer) clearTimeout(this.#leaseTimer);
    this.#leaseTimer = null;
    for (const w of this.#barrierWaiters.splice(0)) w();
    if (wasDraining) for (const l of this.#listeners) l(false);
    return 'resumed';
  }

  onChange(listener: (draining: boolean) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
}
