/**
 * Runs `Grep`'s regular expression off the engine's thread. A pattern the model writes can backtrack for minutes or
 * forever (`(a+)+$` on a long line), and run on the engine's own thread it would freeze every turn in the pod and keep
 * Stop from landing. In a worker it can be cut off: at a deadline, or at once on Stop.
 */
import { Worker } from 'node:worker_threads';

/** How long one search may spend matching lines, in total, before it is cut off. */
export const DEFAULT_GREP_DEADLINE_MS = 30_000;

/**
 * The worker's code, given as source so it needs no file of its own next to the engine's bundle. It reads a file's
 * text line by line exactly as `Grep` splits it (`splitLines` in `files.ts`: a `\r\n` ends a line like `\n`, and a
 * final line break starts no empty line), so the numbers it returns point at the same lines. It takes one line at a
 * time rather than splitting the whole text, so a large file of short lines never needs an array of all of them.
 */
const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const pattern = new RegExp(workerData.source, workerData.flags);
parentPort.on('message', (job) => {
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
    if (pattern.test(line)) found.push(index);
    if (last) break;
    start = end + 1;
  }
  parentPort.postMessage({ id: job.id, found });
});
`;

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
    // The worker's start-up is not matching time, so the deadline starts counting once it is running.
    await this.#online;
    if (this.#stopped) throw this.#stopped;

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
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: { source: this.#options.source, flags: this.#options.flags },
      // Room for the largest file Grep reads (5 MB) split into lines, and no more: the pod's memory is shared.
      resourceLimits: { maxOldGenerationSizeMb: 64 },
    });
    this.#worker = worker;
    this.#online = new Promise<void>((resolve) => {
      worker.once('online', resolve);
      // A worker that never comes up settles this through `#stop`, which rejects the job waiting on it.
      worker.once('exit', () => resolve());
    });
    worker.on('message', (reply: { id: number; found: number[] }) => {
      const pending = this.#pending;
      if (!pending || pending.id !== reply.id) return;
      this.#pending = null;
      pending.resolve(reply.found);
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
