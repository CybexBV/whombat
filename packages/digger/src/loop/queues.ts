/**
 * Steering and follow-up queues for a running Digger turn.
 *
 * - Steering messages (`steer`) join between model calls and report `{ type: 'steered', id }`.
 * - Follow-up messages (`followUp`) wait until the agent would otherwise stop after answering,
 *   then continue the turn in the outer loop before `answered` is emitted.
 * - `close()` atomically rejects subsequent pushes so late messages run as their own turn instead of
 *   racing with `answered`.
 */
import type { QueueDrainMode, QueuedMessage, SteerMessage } from './types.js';

export class LoopMessageQueue {
  readonly #steers: SteerMessage[] = [];
  readonly #followUps: QueuedMessage[] = [];
  #closed = false;

  get isClosed(): boolean {
    return this.#closed;
  }

  get pendingSteerCount(): number {
    return this.#steers.length;
  }

  get pendingFollowUpCount(): number {
    return this.#followUps.length;
  }

  /** Enqueues a steering message; returns false once the turn can no longer accept follow-ups. */
  steer(message: SteerMessage): boolean {
    if (this.#closed) return false;
    this.#steers.push(message);
    return true;
  }

  /** Enqueues a follow-up message to run after the agent finishes its current work. */
  followUp(message: QueuedMessage): boolean {
    if (this.#closed) return false;
    this.#followUps.push(message);
    return true;
  }

  /** Drains queued steering messages according to `mode` (`'all'` or `'one-at-a-time'`). */
  drainSteer(mode: QueueDrainMode = 'all'): SteerMessage[] {
    if (this.#steers.length === 0) return [];
    if (mode === 'one-at-a-time') {
      const next = this.#steers.shift();
      return next ? [next] : [];
    }
    return this.#steers.splice(0, this.#steers.length);
  }

  /** Drains queued follow-up messages according to `mode` (`'all'` or `'one-at-a-time'`). */
  drainFollowUp(mode: QueueDrainMode = 'all'): QueuedMessage[] {
    if (this.#followUps.length === 0) return [];
    if (mode === 'one-at-a-time') {
      const next = this.#followUps.shift();
      return next ? [next] : [];
    }
    return this.#followUps.splice(0, this.#followUps.length);
  }

  /** Closes the queue permanently and returns any undelivered messages that were not consumed. */
  close(): { remainingSteers: SteerMessage[]; remainingFollowUps: QueuedMessage[] } {
    this.#closed = true;
    return {
      remainingSteers: this.#steers.splice(0, this.#steers.length),
      remainingFollowUps: this.#followUps.splice(0, this.#followUps.length),
    };
  }
}
