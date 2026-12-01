/**
 * Subprocess stdin/stdout framing, idle-timeout queues, fast-return eligibility, and
 * background drain handoff for Claude Code model calls.
 */
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { AdmissionRelay } from './admission.js';
import type { Slot } from './concurrency.js';
import { killProcessTree, registerDrainingProcess, unregisterDrainingProcess } from './process-tree.js';

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Formats captured stderr tail lines for error messages. */
export function stderrTail(lines: readonly string[]): string {
  const text = lines
    .map((l) => l.trim())
    .filter(Boolean)
    .join(' ');
  return text ? ` (native stderr: ${text.slice(0, 400)})` : '';
}

/**
 * Returns true when the admission relay has already captured a complete HTTP 200 response
 * and we can return immediately while the child drains in the background.
 */
export function isFastEligible(
  result: Obj,
  admission: AdmissionRelay,
  stopped: boolean,
  nativeError: string | null,
): boolean {
  if (
    !admission.used ||
    admission.status !== 200 ||
    !admission.capture.complete ||
    !stopped ||
    nativeError !== null ||
    admission.denied !== 0
  ) {
    return false;
  }
  const captured = admission.capture.message;
  if (!captured || captured.stop_reason === 'refusal') return false;
  if (result.subtype === 'success' && !result.is_error) return true;
  if (result.subtype === 'error_max_turns') {
    const content = Array.isArray(captured.content) ? captured.content : [];
    const hasToolUse = content.some((b) => isObj(b) && b.type === 'tool_use');
    return hasToolUse || admission.capture.unparsedIndices.length > 0;
  }
  return false;
}

export interface LineQueueItem {
  kind: 'event' | 'parse_error' | 'eof';
  event?: Obj;
  error?: Error;
}

/** Async line queue fed by `child.stdout` so we can enforce idle timeouts and cancellation cleanly. */
export class StdoutEventQueue {
  readonly #items: LineQueueItem[] = [];
  readonly #waiters: ((item: LineQueueItem) => void)[] = [];
  #ended = false;
  #buffer = '';

  attach(child: ChildProcessWithoutNullStreams): void {
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      this.#buffer += chunk;
      let nl = this.#buffer.indexOf('\n');
      while (nl !== -1) {
        const line = this.#buffer.slice(0, nl).replace(/\r$/, '');
        this.#buffer = this.#buffer.slice(nl + 1);
        if (line.length > 0) this.#pushLine(line);
        nl = this.#buffer.indexOf('\n');
      }
    });
    child.stdout.on('end', () => {
      if (this.#buffer.trim().length > 0) {
        this.#pushLine(this.#buffer.replace(/\r$/, ''));
        this.#buffer = '';
      }
      this.#finish();
    });
    child.stdout.on('error', () => {
      this.#finish();
    });
  }

  #pushLine(line: string): void {
    try {
      const parsed = JSON.parse(line) as unknown;
      if (isObj(parsed)) {
        this.#enqueue({ kind: 'event', event: parsed });
      } else {
        this.#enqueue({ kind: 'parse_error', error: new Error(line.slice(0, 300)) });
      }
    } catch (err) {
      const e = new Error(line.slice(0, 300));
      (e as { cause?: unknown }).cause = err;
      this.#enqueue({ kind: 'parse_error', error: e });
    }
  }

  #finish(): void {
    if (this.#ended) return;
    this.#ended = true;
    this.#enqueue({ kind: 'eof' });
  }

  #enqueue(item: LineQueueItem): void {
    const waiter = this.#waiters.shift();
    if (waiter) waiter(item);
    else this.#items.push(item);
  }

  next(timeoutMs: number, signal?: AbortSignal): Promise<LineQueueItem | 'timeout' | 'aborted'> {
    if (signal?.aborted) return Promise.resolve('aborted');
    const queued = this.#items.shift();
    if (queued) return Promise.resolve(queued);
    if (this.#ended) return Promise.resolve({ kind: 'eof' });

    return new Promise((resolve) => {
      let settled = false;
      const done = (val: LineQueueItem | 'timeout' | 'aborted') => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        const idx = this.#waiters.indexOf(onItem);
        if (idx !== -1) this.#waiters.splice(idx, 1);
        resolve(val);
      };
      const onItem = (item: LineQueueItem) => done(item);
      const onAbort = () => done('aborted');
      const timer = setTimeout(() => done('timeout'), Math.max(1, timeoutMs));
      timer.unref?.();
      this.#waiters.push(onItem);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }
}

const guardedStdins = new WeakSet<object>();

/**
 * Keeps one quiet error listener on a child's stdin for good. A write still queued when the child is killed (Stop, a
 * stall) fails with EPIPE after the call that made it has given up and dropped its own listener; with no listener left,
 * that error would be thrown and take the whole engine down.
 */
function guardStdinErrors(stdin: ChildProcessWithoutNullStreams['stdin']): void {
  if (guardedStdins.has(stdin)) return;
  guardedStdins.add(stdin);
  stdin.on('error', () => {});
}

/** Writes data to `child.stdin` with backpressure, abort, and stall-timeout protection. */
export async function writeStdinWithTimeout(
  child: ChildProcessWithoutNullStreams,
  data: string | null,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  onStall: () => void,
): Promise<'ok' | 'timeout' | 'aborted'> {
  if (signal?.aborted) return 'aborted';
  const stdin = child.stdin;
  guardStdinErrors(stdin);
  return await new Promise<'ok' | 'timeout' | 'aborted'>((resolve, reject) => {
    let settled = false;
    const finish = (result: 'ok' | 'timeout' | 'aborted' | Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      stdin.off('error', onErr);
      if (result instanceof Error) reject(result);
      else resolve(result);
    };
    const onAbort = () => {
      onStall();
      finish('aborted');
    };
    const onErr = (err: Error) => {
      if (signal?.aborted) finish('aborted');
      else finish(err);
    };
    const timer = setTimeout(
      () => {
        // Settle first: `onStall` cancels the call, and that abort would otherwise report the stall as a Stop.
        finish('timeout');
        onStall();
      },
      Math.max(1, timeoutMs),
    );
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
    stdin.once('error', onErr);

    if (data === null) {
      stdin.end(() => finish('ok'));
      return;
    }
    const ok = stdin.write(data, 'utf8', (err) => {
      if (err) {
        if (signal?.aborted) finish('aborted');
        else finish(err);
      } else if (ok) {
        finish('ok');
      }
    });
    if (!ok) {
      stdin.once('drain', () => finish('ok'));
    }
  });
}

export function waitForExit(
  child: ChildProcessWithoutNullStreams,
  timeoutMs: number,
): Promise<number | null> {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(child.exitCode);
  }
  return new Promise((resolve) => {
    let settled = false;
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off('exit', onExit);
      resolve(code);
    };
    const onExit = (code: number | null) => finish(code);
    const timer = setTimeout(() => finish(null), Math.max(1, timeoutMs));
    timer.unref?.();
    child.once('exit', onExit);
  });
}

/**
 * Lets a completed Claude Code child exit cleanly in the background while keeping its
 * concurrency slot held and its pipes drained, killing the tree if it exceeds `graceMs`.
 */
export function handOffToBackgroundDrain(
  child: ChildProcessWithoutNullStreams,
  relay: AdmissionRelay,
  slot: Slot,
  graceMs: number,
  cleanupDirs: readonly (() => void)[],
): void {
  registerDrainingProcess(child);
  // Keep draining stdout/stderr so a chatty exiting child never blocks on a full pipe buffer.
  child.stdout.resume();
  child.stderr.resume();

  void (async () => {
    try {
      const code = await waitForExit(child, graceMs);
      if (code === null && child.exitCode === null && child.signalCode === null) {
        await killProcessTree(child, { graceMs: 0, hardWaitMs: 2000 });
        await waitForExit(child, 2000);
      }
    } finally {
      try {
        await relay.close();
      } catch {
        // ignore
      }
      try {
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
      } catch {
        // ignore
      }
      for (const fn of cleanupDirs) {
        try {
          fn();
        } catch {
          // ignore
        }
      }
      unregisterDrainingProcess(child);
      slot.release();
    }
  })();
}
