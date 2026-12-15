/**
 * Runs `Grep`'s regular expression off the engine's thread. A pattern the model writes can backtrack for minutes or
 * forever (`(a+)+$` on a long line), and run on the engine's own thread it would freeze every turn in the pod and keep
 * Stop from landing. In a worker it can be cut off: at a deadline, or at once on Stop.
 *
 * `LineMatcher` gives one standalone search a dedicated worker. `GrepWorkerPool` keeps a small, lazily spawned set of
 * isolated workers warm across searches on the same profile, evicts idle workers after a timeout, and terminates any
 * worker whose job is cancelled, times out, or fails.
 */
import { availableParallelism } from 'node:os';
import { type ResourceLimits, Worker } from 'node:worker_threads';

/** How long one search may spend matching lines, in total, before it is cut off. */
export const DEFAULT_GREP_DEADLINE_MS = 30_000;
/** Default upper bound on warm background workers in a `GrepWorkerPool`. */
export const DEFAULT_GREP_POOL_SIZE = 4;
/** Hard upper bound on workers in a single `GrepWorkerPool`. */
export const MAX_GREP_POOL_SIZE = 8;
/** Default idle timeout before an unused pool worker is terminated to release its memory (1 minute). */
export const DEFAULT_GREP_POOL_IDLE_MS = 60_000;
/** Default maximum number of pending match jobs waiting in a `GrepWorkerPool` queue. */
export const DEFAULT_GREP_POOL_MAX_QUEUE = 256;

// Room for the largest file Grep reads (5 MB) split into lines, and no more: the pod's memory is shared.
const WORKER_RESOURCE_LIMITS: ResourceLimits = {
  maxOldGenerationSizeMb: 64,
  maxYoungGenerationSizeMb: 16,
  stackSizeMb: 4,
};

/**
 * The worker's code, given as source so it needs no file of its own next to the engine's bundle. It reads a file's
 * text line by line exactly as `Grep` splits it (`splitLines` in `files.ts`: a `\r\n` ends a line like `\n`, and a
 * final line break starts no empty line), so the numbers it returns point at the same lines. It takes one line at a
 * time rather than splitting the whole text, so a large file of short lines never needs an array of all of them.
 */
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const MAX_CACHED_SOURCE = 16384;
const CLEAR_RE = /^/;
let cachedKey = workerData ? workerData.flags + '\\0' + workerData.source : '';
let cachedRe = workerData ? new RegExp(workerData.source, workerData.flags) : null;
parentPort.on('message', (job) => {
  try {
    let re = cachedRe;
    if (job.source !== undefined) {
      const key = job.flags + '\\0' + job.source;
      if (key === cachedKey && cachedRe) {
        re = cachedRe;
      } else {
        re = new RegExp(job.source, job.flags);
        if (job.source.length <= MAX_CACHED_SOURCE) {
          cachedRe = re;
          cachedKey = key;
        } else {
          cachedRe = null;
          cachedKey = '';
        }
      }
    }
    const stateful = re.global || re.sticky;
    const text = job.text;
    const found = [];
    let start = 0;
    for (let index = 0; found.length < job.max; index += 1) {
      let end = text.indexOf('\\n', start);
      const last = end === -1;
      if (last) {
        if (start === text.length) break;
        end = text.length;
      }
      let line = text.slice(start, end);
      if (!last && line.endsWith('\\r')) line = line.slice(0, -1);
      if (stateful) re.lastIndex = 0;
      if (re.test(line)) found.push(index);
      if (last) break;
      start = end + 1;
    }
    parentPort.postMessage({ id: job.id, found });
  } catch (err) {
    parentPort.postMessage({ id: job.id, error: err instanceof Error ? err.message : String(err) });
  } finally {
    // Clear V8's legacy RegExp static input/capture slots so matched slices cannot pin a large file string.
    CLEAR_RE.test('');
  }
});
`;

interface WorkerReply {
  readonly id: number;
  readonly found?: number[];
  readonly error?: string;
}

function spawnMatchWorker(workerData?: { source: string; flags: string }): Worker {
  // Pass an empty env and execArgv so the worker never inherits parent secrets or extra Node loaders/flags.
  return new Worker(WORKER_SOURCE, {
    eval: true,
    env: {},
    execArgv: [],
    ...(workerData ? { workerData } : {}),
    resourceLimits: WORKER_RESOURCE_LIMITS,
  });
}

export type LineMatchStopReason = 'deadline' | 'cancelled' | 'failed';

/** Why a search's matching ended before it finished. */
export class LineMatchStopped extends Error {
  readonly reason: LineMatchStopReason;

  constructor(reason: LineMatchStopReason, message: string) {
    super(message);
    this.name = 'LineMatchStopped';
    this.reason = reason;
  }
}

export interface LineMatcherOptions {
  /** The regular expression's source, already checked to compile. */
  readonly source: string;
  readonly flags: string;
  /** Longest total time spent matching, across every file of the search. */
  readonly deadlineMs: number;
  /** Stop: ends the matching at once. */
  readonly signal: AbortSignal;
}

interface PendingJob {
  readonly id: number;
  readonly resolve: (found: number[]) => void;
  readonly reject: (err: LineMatchStopped) => void;
}

/**
 * One search's line matcher: one worker, started on the first file and ended by `close()`, a deadline or Stop. Files
 * are matched one at a time, as `Grep` reads them.
 */
export class LineMatcher {
  readonly #options: LineMatcherOptions;
  #worker: Worker | null = null;
  #online: Promise<void> | null = null;
  #pending: PendingJob | null = null;
  #stopped: LineMatchStopped | null = null;
  #budgetMs: number;
  #nextId = 0;
  readonly #onAbort = () => this.#stop(new LineMatchStopped('cancelled', 'cancelled'));

  constructor(options: LineMatcherOptions) {
    this.#options = options;
    this.#budgetMs = options.deadlineMs;
    if (options.signal.aborted) this.#onAbort();
    else options.signal.addEventListener('abort', this.#onAbort, { once: true });
  }

  /** The 0-based numbers of the first `max` lines of `text` that match, in order. */
  async matchingLines(text: string, max: number): Promise<number[]> {
    if (this.#stopped) throw this.#stopped;
    if (max <= 0) return [];
    const worker = this.#start();
    worker.ref();
    // The worker's start-up is not matching time, so the deadline starts counting once it is running.
    await this.#online;
    if (this.#stopped) throw this.#stopped;
    if (this.#budgetMs <= 0) {
      const err = new LineMatchStopped('deadline', 'matching took too long');
      this.#stop(err);
      throw err;
    }

    const id = ++this.#nextId;
    const startedAt = performance.now();
    return new Promise<number[]>((resolve, reject) => {
      const timer = setTimeout(
        () => this.#stop(new LineMatchStopped('deadline', 'matching took too long')),
        Math.max(0, this.#budgetMs),
      );
      this.#pending = {
        id,
        resolve: (found) => {
          clearTimeout(timer);
          this.#budgetMs -= performance.now() - startedAt;
          if (this.#worker === worker) worker.unref();
          resolve(found);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      worker.postMessage({ id, text, max });
    });
  }

  /** Ends the worker; safe to call more than once. */
  close(): void {
    this.#options.signal.removeEventListener('abort', this.#onAbort);
    this.#stop(new LineMatchStopped('cancelled', 'finished'));
  }

  #start(): Worker {
    if (this.#worker) return this.#worker;
    const worker = spawnMatchWorker({ source: this.#options.source, flags: this.#options.flags });
    this.#worker = worker;
    this.#online = new Promise<void>((resolve) => {
      worker.once('online', resolve);
      // A worker that never comes up settles this through `#stop`, which rejects the job waiting on it.
      worker.once('error', () => resolve());
      worker.once('exit', () => resolve());
    });
    worker.on('message', (reply: WorkerReply) => {
      const pending = this.#pending;
      if (!pending || pending.id !== reply.id) return;
      if (reply.error !== undefined) {
        this.#stop(new LineMatchStopped('failed', reply.error));
        return;
      }
      this.#pending = null;
      pending.resolve(reply.found ?? []);
    });
    worker.once('error', (err: unknown) => {
      this.#stop(new LineMatchStopped('failed', err instanceof Error ? err.message : String(err)));
    });
    worker.once('exit', () => {
      if (this.#worker === worker) {
        this.#stop(new LineMatchStopped('failed', 'the matching stopped unexpectedly'));
      }
    });
    return worker;
  }

  #stop(reason: LineMatchStopped): void {
    if (!this.#stopped) this.#stopped = reason;
    const pending = this.#pending;
    this.#pending = null;
    pending?.reject(this.#stopped);
    const worker = this.#worker;
    this.#worker = null;
    if (worker) void worker.terminate();
  }
}

/**
 * Cumulative active-matching budget shared across every file of one pooled `Grep` call.
 * Only intervals while at least one job of the search is actively matching in a worker (or waiting in
 * the queue behind already-running workers) count against `budgetMs`; folder walking, path checks,
 * file reads between batches, and cold worker startup do not. Overlapping parallel jobs of the same
 * search count once (union of active matching intervals), so parallelism never cuts off a search
 * earlier than the sequential `LineMatcher` while still capping total matching wall time at
 * `budgetMs`.
 */
export class GrepDeadline {
  readonly budgetMs: number;
  #remainingMs: number;
  #activeCount = 0;
  #activeSince: number | null = null;

  constructor(budgetMs: number) {
    const normalized = Math.max(0, Number.isFinite(budgetMs) ? budgetMs : DEFAULT_GREP_DEADLINE_MS);
    this.budgetMs = normalized;
    this.#remainingMs = normalized;
  }

  /** True while at least one job is actively consuming this budget. */
  get active(): boolean {
    return this.#activeCount > 0;
  }

  /** Marks a job as entering an active matching (or queued-behind-running) interval. */
  enter(now = performance.now()): number {
    if (this.#activeCount === 0) this.#activeSince = now;
    this.#activeCount += 1;
    return this.remainingMs(now);
  }

  /** Marks a job as leaving an active interval; pauses the clock when the last active job leaves. */
  leave(now = performance.now()): number {
    if (this.#activeCount === 0) return this.#remainingMs;
    this.#activeCount -= 1;
    if (this.#activeCount === 0 && this.#activeSince !== null) {
      this.#remainingMs = Math.max(0, this.#remainingMs - Math.max(0, now - this.#activeSince));
      this.#activeSince = null;
    }
    return this.remainingMs(now);
  }

  /** Remaining matching budget in milliseconds at `now`. */
  remainingMs(now = performance.now()): number {
    if (this.#activeSince === null) return this.#remainingMs;
    return Math.max(0, this.#remainingMs - Math.max(0, now - this.#activeSince));
  }
}

export interface GrepWorkerPoolOptions {
  /** Maximum concurrent worker threads (default `min(4, availableParallelism())`, clamped to `1..8`). */
  readonly size?: number;
  /** Milliseconds an idle worker stays alive before termination (default 60 s; `0` disables idle eviction). */
  readonly idleMs?: number;
  /** Maximum waiting jobs allowed in the queue (default 256). */
  readonly maxQueueSize?: number;
}

export interface GrepMatchLinesParams {
  readonly source: string;
  readonly flags: string;
  readonly text: string;
  readonly max: number;
  readonly deadline: GrepDeadline;
  readonly signal: AbortSignal;
}

interface PoolSlot {
  readonly worker: Worker;
  readonly ready: Promise<void>;
  started: boolean;
  busy: boolean;
  dead: boolean;
  retireAfterJob: boolean;
  deathReason: string | null;
  postedJobId: number;
  currentJob: PoolJob | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
}

interface PoolJob {
  id: number;
  readonly source: string;
  readonly flags: string;
  text: string;
  readonly max: number;
  readonly deadline: GrepDeadline;
  readonly signal: AbortSignal;
  readonly resolve: (found: number[]) => void;
  readonly reject: (err: LineMatchStopped) => void;
  readonly onAbort: () => void;
  timer: ReturnType<typeof setTimeout> | null;
  activeSlot: PoolSlot | null;
  budgetHeld: boolean;
  settled: boolean;
  retried: boolean;
}

function defaultPoolSize(): number {
  try {
    return Math.max(1, Math.min(DEFAULT_GREP_POOL_SIZE, availableParallelism()));
  } catch {
    return DEFAULT_GREP_POOL_SIZE;
  }
}

function normalizePoolSize(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return defaultPoolSize();
  return Math.max(1, Math.min(MAX_GREP_POOL_SIZE, Math.floor(value)));
}

/**
 * Bounded, lazily spawned pool of isolated `worker_threads` for `Grep`.
 * Workers hold only an empty environment, a 64 MiB V8 old-generation cap, and at most one compiled
 * `RegExp` (<= 16 KiB). Idle workers are `unref()`ed so they never pin process exit and are
 * terminated automatically after `idleMs`.
 */
export class GrepWorkerPool {
  readonly #size: number;
  readonly #idleMs: number;
  readonly #maxQueueSize: number;
  readonly #slots: PoolSlot[] = [];
  readonly #queue: PoolJob[] = [];
  #closed = false;
  #closing: Promise<void> | null = null;
  #warmupWaiters = 0;
  #nextId = 0;

  constructor(options: GrepWorkerPoolOptions = {}) {
    this.#size = normalizePoolSize(options.size);
    const idleMs = options.idleMs;
    this.#idleMs =
      idleMs !== undefined && Number.isFinite(idleMs) ? Math.max(0, idleMs) : DEFAULT_GREP_POOL_IDLE_MS;
    const maxQ = options.maxQueueSize;
    this.#maxQueueSize =
      maxQ !== undefined && Number.isFinite(maxQ)
        ? Math.max(1, Math.floor(maxQ))
        : DEFAULT_GREP_POOL_MAX_QUEUE;
  }

  /** Configured maximum number of workers. */
  get size(): number {
    return this.#size;
  }

  /** Number of currently live worker threads (spawns lazily from 0 up to `size`). */
  get activeWorkerCount(): number {
    return this.#slots.length;
  }

  /** Number of workers currently assigned to a search job. */
  get busyWorkerCount(): number {
    let n = 0;
    for (let i = 0; i < this.#slots.length; i += 1) {
      if (this.#slots[i]?.busy) n += 1;
    }
    return n;
  }

  /** Number of jobs currently waiting for a free worker. */
  get queuedCount(): number {
    return this.#queue.length;
  }

  /** Eagerly starts workers up to `size` and waits for them to come online (left idle and `unref()`ed). */
  async warmup(): Promise<void> {
    if (this.#closed) return;
    while (this.#slots.length < this.#size) {
      this.#slots.push(this.#spawnSlot());
    }
    const snapshot = [...this.#slots];
    this.#warmupWaiters += 1;
    // Keep booting workers ref'd while warmup is awaited so an otherwise-idle process does not
    // exit early with an unsettled await before `online` fires.
    for (const slot of snapshot) {
      if (!slot.dead && !slot.started) slot.worker.ref();
    }
    try {
      await Promise.all(snapshot.map((s) => s.ready));
    } finally {
      this.#warmupWaiters -= 1;
    }
    if (this.#warmupWaiters === 0) {
      for (const slot of this.#slots) {
        if (!slot.busy && !slot.dead && !this.#closed) {
          slot.worker.unref();
          this.#armIdleTimer(slot);
        }
      }
    }
  }

  /** Runs a line match on an isolated worker thread, returning the 0-based matching line numbers in order. */
  matchLines(params: GrepMatchLinesParams): Promise<number[]> {
    if (this.#closed) return Promise.reject(new LineMatchStopped('cancelled', 'pool closed'));
    if (params.signal.aborted) return Promise.reject(new LineMatchStopped('cancelled', 'cancelled'));
    if (params.max <= 0) return Promise.resolve([]);
    if (params.deadline.remainingMs() <= 0) {
      return Promise.reject(new LineMatchStopped('deadline', 'matching took too long'));
    }
    if (this.#queue.length >= this.#maxQueueSize) {
      return Promise.reject(new LineMatchStopped('failed', 'too many searches are queued'));
    }

    return new Promise<number[]>((resolve, reject) => {
      const job: PoolJob = {
        id: 0,
        source: params.source,
        flags: params.flags,
        text: params.text,
        max: params.max,
        deadline: params.deadline,
        signal: params.signal,
        resolve,
        reject,
        onAbort: () => this.#abortJob(job, new LineMatchStopped('cancelled', 'cancelled')),
        timer: null,
        activeSlot: null,
        budgetHeld: false,
        settled: false,
        retried: false,
      };
      params.signal.addEventListener('abort', job.onAbort, { once: true });
      this.#queue.push(job);
      this.#pump();
      if (!job.settled && job.activeSlot === null) {
        this.#armQueueTimer(job);
      }
    });
  }

  /**
   * Terminates all idle workers immediately and retires busy workers once their current job finishes.
   * Used when forgetting a session so cached patterns or worker heap pages are not retained.
   */
  discardIdle(): void {
    for (const slot of [...this.#slots]) {
      if (slot.busy) {
        slot.retireAfterJob = true;
      } else {
        this.#removeSlot(slot);
      }
    }
  }

  /** Cancels all queued and active jobs and terminates every worker; safe to call more than once. */
  close(): Promise<void> {
    this.#closing ??= (async () => {
      this.#closed = true;
      for (const job of this.#queue.splice(0)) {
        this.#settleJobError(job, new LineMatchStopped('cancelled', 'pool closed'));
      }
      const terms: Promise<number>[] = [];
      for (const slot of this.#slots.splice(0)) {
        slot.dead = true;
        this.#clearIdleTimer(slot);
        const job = slot.currentJob;
        slot.currentJob = null;
        slot.busy = false;
        if (job) {
          this.#settleJobError(job, new LineMatchStopped('cancelled', 'pool closed'));
        }
        // Ref before terminate so awaiting `close()` stays alive until the worker exits.
        slot.worker.ref();
        terms.push(slot.worker.terminate());
      }
      await Promise.allSettled(terms);
    })();
    return this.#closing;
  }

  #enterDeadline(job: PoolJob): void {
    if (!job.budgetHeld) {
      job.budgetHeld = true;
      job.deadline.enter();
    }
  }

  #leaveDeadline(job: PoolJob): void {
    if (job.budgetHeld) {
      job.budgetHeld = false;
      job.deadline.leave();
    }
  }

  #settleJobOk(job: PoolJob, found: number[]): void {
    if (job.settled) return;
    job.settled = true;
    job.text = '';
    this.#leaveDeadline(job);
    if (job.timer) {
      clearTimeout(job.timer);
      job.timer = null;
    }
    job.signal.removeEventListener('abort', job.onAbort);
    job.resolve(found);
  }

  #settleJobError(job: PoolJob, err: LineMatchStopped): void {
    if (job.settled) return;
    job.settled = true;
    job.text = '';
    this.#leaveDeadline(job);
    if (job.timer) {
      clearTimeout(job.timer);
      job.timer = null;
    }
    job.signal.removeEventListener('abort', job.onAbort);
    job.reject(err);
  }

  #abortJob(job: PoolJob, err: LineMatchStopped): void {
    if (job.settled) return;
    const qIdx = this.#queue.indexOf(job);
    if (qIdx !== -1) this.#queue.splice(qIdx, 1);
    const slot = job.activeSlot;
    job.activeSlot = null;
    this.#settleJobError(job, err);
    if (!slot || slot.dead) return;
    if (slot.postedJobId === job.id && job.id !== 0) {
      // Terminate the worker running this job so a backtracking pattern stops immediately.
      slot.currentJob = null;
      slot.busy = false;
      this.#removeSlot(slot);
      if (!this.#closed) this.#pump();
    } else if (slot.currentJob === job) {
      slot.currentJob = null;
      slot.busy = false;
      this.#releaseIdleOrPump(slot);
    }
  }

  #clearIdleTimer(slot: PoolSlot): void {
    if (slot.idleTimer) {
      clearTimeout(slot.idleTimer);
      slot.idleTimer = null;
    }
  }

  #armIdleTimer(slot: PoolSlot): void {
    this.#clearIdleTimer(slot);
    if (this.#idleMs <= 0 || slot.dead || slot.busy || this.#closed) return;
    slot.idleTimer = setTimeout(() => {
      slot.idleTimer = null;
      if (!slot.busy && !slot.dead) this.#removeSlot(slot);
    }, this.#idleMs);
    slot.idleTimer.unref();
  }

  #releaseIdleOrPump(slot: PoolSlot): void {
    if (this.#closed || slot.retireAfterJob) {
      this.#removeSlot(slot);
      if (!this.#closed) this.#pump();
      return;
    }
    this.#pump();
    if (!slot.busy && !slot.dead && this.#warmupWaiters === 0) {
      slot.worker.unref();
      this.#armIdleTimer(slot);
    }
  }

  #removeSlot(slot: PoolSlot): void {
    slot.dead = true;
    this.#clearIdleTimer(slot);
    const idx = this.#slots.indexOf(slot);
    if (idx !== -1) this.#slots.splice(idx, 1);
    void slot.worker.terminate();
  }

  #canArmQueueTimers(): boolean {
    return this.#slots.length > 0 && !this.#slots.some((s) => !s.started);
  }

  #armQueueTimer(job: PoolJob): void {
    if (job.settled || job.activeSlot !== null || job.timer !== null) return;
    if (!this.#canArmQueueTimers()) return;
    this.#enterDeadline(job);
    const remaining = Math.max(0, job.deadline.remainingMs());
    job.timer = setTimeout(() => {
      job.timer = null;
      this.#abortJob(job, new LineMatchStopped('deadline', 'matching took too long'));
    }, remaining);
    job.timer.unref();
  }

  #armPendingQueueTimers(): void {
    if (this.#queue.length === 0 || !this.#canArmQueueTimers()) return;
    for (let i = 0; i < this.#queue.length; i += 1) {
      this.#armQueueTimer(this.#queue[i] as PoolJob);
    }
  }

  #spawnSlot(): PoolSlot {
    const worker = spawnMatchWorker();
    let resolveReady: (() => void) | null = null;
    const ready = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    const finishReady = () => {
      resolveReady?.();
      resolveReady = null;
    };
    const slot: PoolSlot = {
      worker,
      ready,
      started: false,
      busy: false,
      dead: false,
      retireAfterJob: false,
      deathReason: null,
      postedJobId: 0,
      currentJob: null,
      idleTimer: null,
    };
    worker.once('online', () => {
      slot.started = true;
      finishReady();
      this.#armPendingQueueTimers();
    });
    worker.on('message', (reply: WorkerReply) => {
      const job = slot.currentJob;
      if (!job || job.id !== reply.id) return;
      slot.currentJob = null;
      slot.postedJobId = 0;
      slot.busy = false;
      job.activeSlot = null;
      if (reply.error !== undefined) {
        this.#settleJobError(job, new LineMatchStopped('failed', reply.error));
      } else {
        this.#settleJobOk(job, reply.found ?? []);
      }
      this.#releaseIdleOrPump(slot);
    });
    const failSlot = (msg: string) => {
      if (slot.dead) return;
      slot.dead = true;
      slot.deathReason = msg;
      this.#clearIdleTimer(slot);
      const idx = this.#slots.indexOf(slot);
      if (idx !== -1) this.#slots.splice(idx, 1);
      finishReady();
      const job = slot.currentJob;
      slot.currentJob = null;
      slot.busy = false;
      if (job && !job.settled && slot.postedJobId === job.id && job.id !== 0) {
        job.activeSlot = null;
        this.#settleJobError(job, new LineMatchStopped('failed', msg));
      }
      void worker.terminate();
      if (this.#closed) return;
      if (!slot.started && this.#slots.length === 0) {
        // Avoid spinning in a respawn storm when workers cannot boot at all.
        for (const queued of this.#queue.splice(0)) {
          this.#settleJobError(queued, new LineMatchStopped('failed', msg));
        }
        return;
      }
      this.#pump(slot.started);
      this.#armPendingQueueTimers();
    };
    worker.once('error', (err: unknown) => failSlot(err instanceof Error ? err.message : String(err)));
    worker.once('exit', () => failSlot('the matching stopped unexpectedly'));
    return slot;
  }

  #pump(allowSpawn = true): void {
    if (this.#closed || this.#queue.length === 0) return;
    for (let i = 0; i < this.#slots.length && this.#queue.length > 0; i += 1) {
      const slot = this.#slots[i] as PoolSlot;
      if (slot.busy || slot.dead) continue;
      this.#assignNext(slot);
    }
    while (allowSpawn && this.#slots.length < this.#size && this.#queue.length > 0) {
      const slot = this.#spawnSlot();
      this.#slots.push(slot);
      this.#assignNext(slot);
      if (!slot.busy && !slot.dead && this.#warmupWaiters === 0) {
        slot.worker.unref();
        this.#armIdleTimer(slot);
      }
    }
  }

  #assignNext(slot: PoolSlot): void {
    while (this.#queue.length > 0) {
      const job = this.#queue.shift() as PoolJob;
      if (job.settled) continue;
      if (job.signal.aborted) {
        this.#settleJobError(job, new LineMatchStopped('cancelled', 'cancelled'));
        continue;
      }
      if (job.deadline.remainingMs() <= 0) {
        this.#settleJobError(job, new LineMatchStopped('deadline', 'matching took too long'));
        continue;
      }
      slot.busy = true;
      slot.currentJob = job;
      job.activeSlot = slot;
      this.#dispatch(slot, job);
      return;
    }
  }

  #dispatch(slot: PoolSlot, job: PoolJob): void {
    this.#clearIdleTimer(slot);
    if (job.timer) {
      clearTimeout(job.timer);
      job.timer = null;
    }
    slot.worker.ref();
    if (!slot.started) {
      // Pause matching budget while waiting for a freshly spawned worker to come online.
      this.#leaveDeadline(job);
      void slot.ready.then(() => this.#postOnReady(slot, job));
      return;
    }
    this.#postOnReady(slot, job);
  }

  #postOnReady(slot: PoolSlot, job: PoolJob): void {
    if (job.settled) {
      if (slot.currentJob === job) {
        slot.currentJob = null;
        slot.busy = false;
        if (!slot.dead) this.#releaseIdleOrPump(slot);
      }
      return;
    }
    if (this.#closed) {
      job.activeSlot = null;
      this.#settleJobError(job, new LineMatchStopped('cancelled', 'pool closed'));
      return;
    }
    if (slot.dead) {
      job.activeSlot = null;
      if (!slot.started || job.retried) {
        this.#settleJobError(
          job,
          new LineMatchStopped('failed', slot.deathReason ?? 'the matching stopped unexpectedly'),
        );
        return;
      }
      this.#leaveDeadline(job);
      job.retried = true;
      this.#queue.unshift(job);
      this.#pump();
      if (!job.settled && job.activeSlot === null) this.#armQueueTimer(job);
      return;
    }

    const remainingMs = job.deadline.remainingMs();
    if (job.signal.aborted || remainingMs <= 0) {
      slot.currentJob = null;
      slot.busy = false;
      job.activeSlot = null;
      this.#settleJobError(
        job,
        job.signal.aborted
          ? new LineMatchStopped('cancelled', 'cancelled')
          : new LineMatchStopped('deadline', 'matching took too long'),
      );
      this.#releaseIdleOrPump(slot);
      return;
    }

    this.#enterDeadline(job);

    const id = ++this.#nextId;
    job.id = id;
    slot.postedJobId = id;
    const text = job.text;
    job.text = '';
    job.timer = setTimeout(
      () => {
        job.timer = null;
        this.#abortJob(job, new LineMatchStopped('deadline', 'matching took too long'));
      },
      Math.max(0, remainingMs),
    );
    slot.worker.postMessage({ id, source: job.source, flags: job.flags, text, max: job.max });
  }
}
