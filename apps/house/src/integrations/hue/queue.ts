// Rate-limited command queue for Philips Hue bridges:
// - Individual light / switch commands pace at most 10 per second (100 ms spacing).
// - Group (`grouped_light`) and scene recall commands pace at most 1 per second (1,000 ms spacing).
// - Concurrency across both lanes stays capped at 2 in-flight requests so the bridge's ~3-connection ceiling
//   keeps headroom for the event stream and health probes.
// - Explicit bridge overload replies (HTTP 429 / 503) back off and retry a few times; network errors after
//   dispatch never retry so unconfirmed writes are not sent twice.
// - A command for an action leaves the queue unsent once the action's deadline passes or its signal fires, and is never
//   retried past that deadline.
import { type ActionDeadline, ActionTooLateError, tooLate } from '../deadline.js';
import type { IntegrationContext } from '../integration.js';
import type { HueHttpResponse } from './transport.js';

export type HueCommandLane = 'light' | 'group';

export const HUE_LIGHT_MIN_INTERVAL_MS = 100;
export const HUE_GROUP_MIN_INTERVAL_MS = 1_000;
const DEFAULT_MAX_QUEUED_PER_LANE = 64;
const DEFAULT_MAX_CONCURRENT = 2;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RETRY_BASE_MS = 250;
const MAX_RETRY_AFTER_MS = 5_000;

export class HueQueueError extends Error {
  readonly code: 'queue_full' | 'closed';
  constructor(code: 'queue_full' | 'closed', message: string) {
    super(message);
    this.name = 'HueQueueError';
    this.code = code;
  }
}

interface QueuedTask {
  lane: HueCommandLane;
  run: () => Promise<HueHttpResponse>;
  resolve: (res: HueHttpResponse) => void;
  reject: (err: unknown) => void;
  deadline: ActionDeadline | null;
  /** Takes the task's listener off its action's signal. */
  release: () => void;
}

interface LaneState {
  minIntervalMs: number;
  lastDispatchedAt: number;
  queue: QueuedTask[];
  timer: { cancel(): void } | null;
}

function parseRetryAfterMs(headers: Record<string, string>): number | null {
  const raw = headers['retry-after'];
  if (!raw) return null;
  const secs = Number(raw.trim());
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.round(secs * 1000));
  }
  return null;
}

export interface HueCommandQueueOptions {
  lightIntervalMs?: number;
  groupIntervalMs?: number;
  maxQueuedPerLane?: number;
  maxConcurrent?: number;
  maxRetries?: number;
  retryBaseMs?: number;
}

export class HueCommandQueue {
  readonly #ctx: IntegrationContext;
  readonly #lanes: Record<HueCommandLane, LaneState>;
  readonly #maxQueuedPerLane: number;
  readonly #maxConcurrent: number;
  readonly #maxRetries: number;
  readonly #retryBaseMs: number;
  readonly #retryCancels = new Set<() => void>();
  #inFlight = 0;
  #closed = false;

  constructor(ctx: IntegrationContext, options: HueCommandQueueOptions = {}) {
    this.#ctx = ctx;
    this.#maxQueuedPerLane = options.maxQueuedPerLane ?? DEFAULT_MAX_QUEUED_PER_LANE;
    this.#maxConcurrent = options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
    this.#maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.#retryBaseMs = options.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
    this.#lanes = {
      light: {
        minIntervalMs: options.lightIntervalMs ?? HUE_LIGHT_MIN_INTERVAL_MS,
        lastDispatchedAt: Number.NEGATIVE_INFINITY,
        queue: [],
        timer: null,
      },
      group: {
        minIntervalMs: options.groupIntervalMs ?? HUE_GROUP_MIN_INTERVAL_MS,
        lastDispatchedAt: Number.NEGATIVE_INFINITY,
        queue: [],
        timer: null,
      },
    };
  }

  /**
   * Queues a command. With `deadline`, it is sent only before the action's `notAfter` and while its signal is quiet:
   * otherwise it leaves the queue unsent and rejects with `ActionTooLateError`.
   */
  enqueue(
    lane: HueCommandLane,
    run: () => Promise<HueHttpResponse>,
    deadline: ActionDeadline | null = null,
  ): Promise<HueHttpResponse> {
    if (this.#closed || this.#ctx.signal.aborted) {
      return Promise.reject(new HueQueueError('closed', 'Hue command queue is closed.'));
    }
    if (deadline && tooLate(deadline, this.#ctx.now())) {
      return Promise.reject(new ActionTooLateError());
    }
    const state = this.#lanes[lane];
    if (state.queue.length >= this.#maxQueuedPerLane) {
      return Promise.reject(new HueQueueError('queue_full', 'Hue bridge command queue is full.'));
    }
    return new Promise<HueHttpResponse>((resolve, reject) => {
      const task: QueuedTask = {
        lane,
        run,
        resolve: (res) => {
          task.release();
          resolve(res);
        },
        reject: (err) => {
          task.release();
          reject(err);
        },
        deadline,
        release: () => {},
      };
      if (deadline) {
        // Given up while it waits: it leaves the queue at once, unsent.
        const onAbort = () => {
          const at = state.queue.indexOf(task);
          if (at >= 0) {
            state.queue.splice(at, 1);
            task.reject(new ActionTooLateError());
          }
        };
        deadline.signal.addEventListener('abort', onAbort, { once: true });
        task.release = () => deadline.signal.removeEventListener('abort', onAbort);
      }
      state.queue.push(task);
      this.#pump(lane);
    });
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    for (const lane of Object.values(this.#lanes)) {
      lane.timer?.cancel();
      lane.timer = null;
      const err = new HueQueueError('closed', 'Hue command queue is closed.');
      while (lane.queue.length > 0) {
        lane.queue.shift()?.reject(err);
      }
    }
    for (const cancel of [...this.#retryCancels]) {
      cancel();
    }
    this.#retryCancels.clear();
  }

  #pump(lane: HueCommandLane): void {
    if (this.#closed || this.#ctx.signal.aborted) return;
    const state = this.#lanes[lane];
    if (state.queue.length === 0) return;
    if (this.#inFlight >= this.#maxConcurrent) return;

    const now = this.#ctx.now();
    const waitMs = state.lastDispatchedAt + state.minIntervalMs - now;
    if (waitMs > 0) {
      if (!state.timer) {
        state.timer = this.#ctx.setTimeout(() => {
          state.timer = null;
          this.#pump(lane);
        }, waitMs);
      }
      return;
    }

    const task = state.queue.shift();
    if (!task) return;
    if (task.deadline && tooLate(task.deadline, now)) {
      // Its action's deadline passed while it waited: never sent, and the next one may go in its place.
      task.reject(new ActionTooLateError());
      this.#pump(lane);
      return;
    }

    state.lastDispatchedAt = now;
    this.#inFlight += 1;
    void this.#execute(task);

    // Schedule the next item in this lane if another slot is waiting.
    if (state.queue.length > 0 && !state.timer) {
      state.timer = this.#ctx.setTimeout(() => {
        state.timer = null;
        this.#pump(lane);
      }, state.minIntervalMs);
    }
  }

  #pumpAll(): void {
    this.#pump('light');
    this.#pump('group');
  }

  async #execute(task: QueuedTask): Promise<void> {
    try {
      let attempt = 0;
      for (;;) {
        const res = await task.run();
        if ((res.status === 429 || res.status === 503) && attempt < this.#maxRetries && !this.#closed) {
          attempt += 1;
          const retryAfter = parseRetryAfterMs(res.headers);
          const delayMs = retryAfter ?? this.#retryBaseMs * 2 ** (attempt - 1);
          // The bridge turned it away; a retry past the action's deadline would come too late, so its answer stands.
          if (task.deadline && tooLate(task.deadline, this.#ctx.now() + delayMs)) {
            task.resolve(res);
            return;
          }
          const continued = await this.#sleep(delayMs, task.deadline?.signal ?? null);
          if (!continued) {
            if (task.deadline && !this.#closed && !this.#ctx.signal.aborted) {
              task.resolve(res);
              return;
            }
            task.reject(new HueQueueError('closed', 'Hue command queue is closed.'));
            return;
          }
          if (task.deadline && tooLate(task.deadline, this.#ctx.now())) {
            task.resolve(res);
            return;
          }
          continue;
        }
        task.resolve(res);
        return;
      }
    } catch (err) {
      task.reject(err);
    } finally {
      this.#inFlight -= 1;
      this.#pumpAll();
    }
  }

  /** Waits `ms`; false when the queue closed or `actionSignal` fired first. */
  #sleep(ms: number, actionSignal: AbortSignal | null): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      if (this.#closed || this.#ctx.signal.aborted || actionSignal?.aborted) {
        resolve(false);
        return;
      }
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        timer.cancel();
        this.#retryCancels.delete(onCancel);
        this.#ctx.signal.removeEventListener('abort', onCancel);
        actionSignal?.removeEventListener('abort', onCancel);
        resolve(ok);
      };
      const onCancel = () => done(false);
      const timer = this.#ctx.setTimeout(() => done(!this.#closed), ms);
      this.#retryCancels.add(onCancel);
      this.#ctx.signal.addEventListener('abort', onCancel, { once: true });
      actionSignal?.addEventListener('abort', onCancel, { once: true });
    });
  }
}
