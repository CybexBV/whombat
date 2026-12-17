/**
 * Internal bounded ADB shell execution, safe value parsers, and single-task coordination.
 *
 * This module is intentionally NOT re-exported from `index.ts` so callers cannot execute
 * arbitrary shell commands. Every command sent to Android is a fixed internal constant.
 */

import type { Adb, AdbBanner, AdbSync } from '@yume-chan/adb';
import type { ReadableStream } from '@yume-chan/stream-extra';
import { isPixelTransportError, type PixelAdbSession, type PixelAdbSessionState } from '../transport';
import { isPixelMaintenanceError, PixelMaintenanceError } from './errors';

/**
 * SHA-256 of Link Gateway's application ID, matching `appliance/network/linkgateway/adbcheck/check.go`.
 * The literal package name stays on Android and is never hardcoded in source or emitted to logs.
 */
export const LINK_GATEWAY_PACKAGE_DIGEST = '07753460de21e629627642d9cae83c11510756409752b112c1b8424c5bf6542c';

export const DEFAULT_COMMAND_TIMEOUT_MS = 8_000;
export const DEFAULT_MAX_STDOUT_BYTES = 64 * 1024;
export const DEFAULT_MAX_STDERR_BYTES = 8 * 1024;
export const MAX_INT32 = 2_147_483_647;

const KILL_BOUND_MS = 1_500;

/**
 * Minimal structural subset of `PixelAdbSession` required by maintenance engines.
 * Any live `PixelAdbSession` satisfies this directly; tests can provide lightweight fakes.
 */
export interface PixelMaintenanceSessionLike {
  readonly adb: Pick<Adb, 'subprocess' | 'sync'>;
  readonly banner: Pick<AdbBanner, 'model' | 'device'>;
  readonly state: PixelAdbSessionState;
  readonly remainingMs: number;
  registerCleanup(cleanup: () => Promise<void> | void): () => void;
}

/** Compile-time assertion that `PixelAdbSession` satisfies `PixelMaintenanceSessionLike`. */
export type _AssertPixelAdbSessionCompatible = PixelAdbSession extends PixelMaintenanceSessionLike
  ? true
  : never;

export type PixelMaintenanceTaskKind =
  | 'apps_inventory'
  | 'files_list'
  | 'files_download'
  | 'files_upload'
  | 'update_status'
  | 'update_preflight'
  | 'update_open_screen'
  | 'network_test'
  | 'recovery_status'
  | 'recovery_open_screen'
  | 'hardware_check';

export interface PixelMaintenanceTaskInfo {
  readonly id: number;
  readonly kind: PixelMaintenanceTaskKind;
  readonly startedAtMs: number;
}

export type PixelMaintenanceTaskListener = (task: PixelMaintenanceTaskInfo | null) => void;

export interface BoundedCommandOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly maxStdoutBytes?: number;
  readonly maxStderrBytes?: number;
  /** Optional single-value stdin payload passed over ADB shell v2 stdin (never interpolated into shell). */
  readonly stdinText?: string;
}

export interface BoundedCommandResult {
  readonly stdout: string;
  readonly exitCode: number | null;
  readonly stderrPermissionDenied: boolean;
}

export function assertSessionReady(session: PixelMaintenanceSessionLike): void {
  if (session.state === 'closed' || session.state === 'closing') {
    throw new PixelMaintenanceError('session_closed');
  }
  if (session.state !== 'ready') {
    throw new PixelMaintenanceError('session_not_ready');
  }
  if (session.remainingMs <= 0) {
    throw new PixelMaintenanceError('session_expired');
  }
}

export function mapUnknownError(
  err: unknown,
  fallback: 'transport_error' | 'protocol_error' = 'transport_error',
): PixelMaintenanceError {
  if (isPixelMaintenanceError(err)) return err;
  if (isPixelTransportError(err)) {
    switch (err.code) {
      case 'session_expired':
        return new PixelMaintenanceError('session_expired', { cause: err });
      case 'session_closed':
        return new PixelMaintenanceError('session_closed', { cause: err });
      case 'aborted':
        return new PixelMaintenanceError('aborted', { cause: err });
      case 'device_mismatch':
        return new PixelMaintenanceError('device_mismatch', { cause: err });
      case 'protocol_error':
        return new PixelMaintenanceError('protocol_error', { cause: err });
      default:
        return new PixelMaintenanceError('transport_error', { cause: err });
    }
  }
  if (
    typeof err === 'object' &&
    err !== null &&
    'name' in err &&
    (err as { name?: unknown }).name === 'AbortError'
  ) {
    return new PixelMaintenanceError('aborted', { cause: err });
  }
  return new PixelMaintenanceError(fallback, { cause: err });
}

export function computeEffectiveTimeoutMs(
  session: PixelMaintenanceSessionLike,
  requestedMs: number,
  minMs = 250,
): number {
  const remaining = session.remainingMs;
  if (remaining <= 0) {
    throw new PixelMaintenanceError('session_expired');
  }
  const bounded = Math.max(minMs, Math.round(requestedMs));
  return Math.min(bounded, remaining);
}

/** Combine an optional external AbortSignal with an optional deadline into a managed AbortController. */
export function createScopedAbort(
  signal: AbortSignal | undefined,
  timeoutMs: number | undefined,
): {
  readonly controller: AbortController;
  readonly timedOut: () => boolean;
  readonly dispose: () => void;
} {
  const controller = new AbortController();
  let didTimeout = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const onExternalAbort = () => {
    if (!controller.signal.aborted) {
      controller.abort(new PixelMaintenanceError('aborted'));
    }
  };

  if (signal) {
    if (signal.aborted) {
      controller.abort(new PixelMaintenanceError('aborted'));
    } else {
      signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  if (timeoutMs !== undefined && !controller.signal.aborted) {
    timer = setTimeout(
      () => {
        didTimeout = true;
        if (!controller.signal.aborted) {
          controller.abort(new PixelMaintenanceError('timeout'));
        }
      },
      Math.max(1, timeoutMs),
    );
  }

  return {
    controller,
    timedOut: () => didTimeout,
    dispose() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      signal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

async function boundedAwait(fn: () => PromiseLike<void> | void, limitMs = KILL_BOUND_MS): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      Promise.resolve().then(fn),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, limitMs);
      }),
    ]);
  } catch {
    // Best-effort cleanup must not mask the original outcome.
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function readStreamBounded(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
  signal: AbortSignal,
  onOverflow: () => void,
): Promise<{ bytes: Uint8Array; overflowed: boolean }> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let overflowed = false;

  const cancelReader = () => {
    void reader.cancel().catch(() => {});
  };

  signal.addEventListener('abort', cancelReader, { once: true });
  try {
    while (true) {
      if (signal.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      if (total + value.byteLength > maxBytes) {
        overflowed = true;
        onOverflow();
        await boundedAwait(() => reader.cancel());
        break;
      }
      // Copy slice in case underlying stream reuses backing buffers.
      const copy = new Uint8Array(value.byteLength);
      copy.set(value);
      chunks.push(copy);
      total += copy.byteLength;
    }
  } catch (err) {
    if (!signal.aborted && !overflowed) {
      throw err;
    }
  } finally {
    signal.removeEventListener('abort', cancelReader);
    try {
      reader.releaseLock();
    } catch {
      // Ignore already released lock.
    }
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes: merged, overflowed };
}

async function drainStderrBounded(
  stream: ReadableStream<Uint8Array>,
  maxBytes: number,
  signal: AbortSignal,
): Promise<{ permissionDenied: boolean }> {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let sample = '';

  const cancelReader = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', cancelReader, { once: true });

  try {
    while (true) {
      if (signal.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (total < maxBytes) {
        const take = Math.min(value.byteLength, maxBytes - total);
        sample += decoder.decode(value.subarray(0, take), { stream: true });
        total += take;
      }
    }
    sample += decoder.decode();
  } catch {
    // Stderr read failures do not override stdout or exit handling.
  } finally {
    signal.removeEventListener('abort', cancelReader);
    try {
      reader.releaseLock();
    } catch {
      // Ignore already released lock.
    }
  }

  const lower = sample.toLowerCase();
  const permissionDenied =
    lower.includes('permission denied') ||
    lower.includes('securityexception') ||
    lower.includes('operation not permitted');
  return { permissionDenied };
}

/**
 * Execute a fixed internal Android command with strict stdout/stderr caps, deadline, and abort support.
 * Uses `shellProtocol` (shell v2) when available, passing `[command]` as a 1-element array so
 * `@yume-chan/adb` sends the command verbatim without re-splitting shell quotes.
 */
export async function runBoundedCommand(
  session: PixelMaintenanceSessionLike,
  command: string,
  options: BoundedCommandOptions = {},
): Promise<BoundedCommandResult> {
  assertSessionReady(session);

  if (options.signal?.aborted) {
    throw new PixelMaintenanceError('aborted');
  }

  const timeoutMs = computeEffectiveTimeoutMs(session, options.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS);
  const maxStdoutBytes = options.maxStdoutBytes ?? DEFAULT_MAX_STDOUT_BYTES;
  const maxStderrBytes = options.maxStderrBytes ?? DEFAULT_MAX_STDERR_BYTES;

  const scoped = createScopedAbort(options.signal, timeoutMs);
  const decoder = new TextDecoder('utf-8', { fatal: false });

  try {
    const shellProtocol = session.adb.subprocess.shellProtocol;
    if (shellProtocol) {
      const proc = await shellProtocol.spawn([command], scoped.controller.signal);
      let overflowed = false;
      const killProc = () => {
        void boundedAwait(() => proc.kill());
      };

      const onAbort = () => {
        killProc();
      };
      scoped.controller.signal.addEventListener('abort', onAbort, { once: true });

      try {
        const writeStdin = async () => {
          if (options.stdinText === undefined) return;
          const writer = proc.stdin.getWriter();
          try {
            await writer.write(new TextEncoder().encode(options.stdinText));
            await writer.close();
          } finally {
            try {
              writer.releaseLock();
            } catch {
              // Ignore release after close/abort.
            }
          }
        };

        const [stdoutRes, stderrRes, exitResult] = await Promise.all([
          readStreamBounded(proc.stdout, maxStdoutBytes, scoped.controller.signal, () => {
            overflowed = true;
            killProc();
          }),
          drainStderrBounded(proc.stderr, maxStderrBytes, scoped.controller.signal),
          Promise.all([
            writeStdin().catch((err) => {
              if (!scoped.controller.signal.aborted && !overflowed) {
                throw err;
              }
            }),
            proc.exited.catch((err) => {
              if (scoped.controller.signal.aborted || overflowed) {
                return null;
              }
              throw err;
            }),
          ]),
        ]);

        if (overflowed || stdoutRes.overflowed) {
          throw new PixelMaintenanceError('output_limit_exceeded');
        }
        if (scoped.timedOut()) {
          throw new PixelMaintenanceError('timeout');
        }
        if (scoped.controller.signal.aborted) {
          throw new PixelMaintenanceError('aborted');
        }

        const exitCode = typeof exitResult[1] === 'number' ? exitResult[1] : null;
        return {
          stdout: decoder.decode(stdoutRes.bytes),
          exitCode,
          stderrPermissionDenied: stderrRes.permissionDenied,
        };
      } finally {
        scoped.controller.signal.removeEventListener('abort', onAbort);
        if (scoped.controller.signal.aborted || overflowed) {
          await boundedAwait(() => proc.kill());
        }
      }
    }

    // Fallback to noneProtocol only when no stdinText is needed.
    if (options.stdinText !== undefined) {
      throw new PixelMaintenanceError('protocol_error');
    }

    const proc = await session.adb.subprocess.noneProtocol.spawn([command], scoped.controller.signal);
    let overflowed = false;
    const killProc = () => {
      void boundedAwait(() => proc.kill());
    };
    const onAbort = () => {
      killProc();
    };
    scoped.controller.signal.addEventListener('abort', onAbort, { once: true });

    try {
      const [outRes] = await Promise.all([
        readStreamBounded(proc.output, maxStdoutBytes, scoped.controller.signal, () => {
          overflowed = true;
          killProc();
        }),
        proc.exited.catch((err) => {
          if (scoped.controller.signal.aborted || overflowed) return;
          throw err;
        }),
      ]);

      if (overflowed || outRes.overflowed) {
        throw new PixelMaintenanceError('output_limit_exceeded');
      }
      if (scoped.timedOut()) {
        throw new PixelMaintenanceError('timeout');
      }
      if (scoped.controller.signal.aborted) {
        throw new PixelMaintenanceError('aborted');
      }

      return {
        stdout: decoder.decode(outRes.bytes),
        exitCode: 0,
        stderrPermissionDenied: false,
      };
    } finally {
      scoped.controller.signal.removeEventListener('abort', onAbort);
      if (scoped.controller.signal.aborted || overflowed) {
        await boundedAwait(() => proc.kill());
      }
    }
  } catch (err) {
    if (isPixelMaintenanceError(err)) throw err;
    if (scoped.timedOut()) throw new PixelMaintenanceError('timeout', { cause: err });
    if (scoped.controller.signal.aborted) throw new PixelMaintenanceError('aborted', { cause: err });
    assertSessionReady(session);
    throw mapUnknownError(err);
  } finally {
    scoped.dispose();
  }
}

/** Open a scoped `AdbSync` handle and guarantee bounded disposal even on abort or timeout. */
export async function withScopedSync<T>(
  session: PixelMaintenanceSessionLike,
  signal: AbortSignal | undefined,
  timeoutMs: number,
  fn: (sync: AdbSync, scopedSignal: AbortSignal) => Promise<T>,
): Promise<T> {
  assertSessionReady(session);
  if (signal?.aborted) {
    throw new PixelMaintenanceError('aborted');
  }

  const effectiveTimeoutMs = computeEffectiveTimeoutMs(session, timeoutMs);
  const scoped = createScopedAbort(signal, effectiveTimeoutMs);
  let sync: AdbSync | null = null;
  let disposed = false;

  const disposeSync = async () => {
    if (disposed || !sync) return;
    disposed = true;
    const handle = sync;
    await boundedAwait(() => handle.dispose());
  };

  const onAbort = () => {
    void disposeSync();
  };
  scoped.controller.signal.addEventListener('abort', onAbort, { once: true });

  try {
    sync = await Promise.race([
      session.adb.sync(),
      new Promise<never>((_resolve, reject) => {
        if (scoped.controller.signal.aborted) {
          reject(new PixelMaintenanceError(scoped.timedOut() ? 'timeout' : 'aborted'));
          return;
        }
        scoped.controller.signal.addEventListener(
          'abort',
          () => reject(new PixelMaintenanceError(scoped.timedOut() ? 'timeout' : 'aborted')),
          { once: true },
        );
      }),
    ]);

    if (scoped.controller.signal.aborted) {
      await disposeSync();
      throw new PixelMaintenanceError(scoped.timedOut() ? 'timeout' : 'aborted');
    }

    return await fn(sync, scoped.controller.signal);
  } catch (err) {
    await disposeSync();
    if (isPixelMaintenanceError(err)) throw err;
    if (scoped.timedOut()) throw new PixelMaintenanceError('timeout', { cause: err });
    if (scoped.controller.signal.aborted) throw new PixelMaintenanceError('aborted', { cause: err });
    assertSessionReady(session);
    throw mapUnknownError(err);
  } finally {
    scoped.controller.signal.removeEventListener('abort', onAbort);
    await disposeSync();
    scoped.dispose();
  }
}

/**
 * Single-task coordinator enforcing "manage only one task at a time; screen can stay open".
 * Registers session teardown cleanup so session expiry, close, or key deletion cancels any
 * running maintenance task immediately.
 */
export class TaskCoordinator {
  #active: {
    readonly info: PixelMaintenanceTaskInfo;
    readonly controller: AbortController;
  } | null = null;
  #nextId = 1;
  #disposed = false;
  readonly #listeners = new Set<PixelMaintenanceTaskListener>();
  #unregisterCleanup: (() => void) | null = null;

  constructor(session: PixelMaintenanceSessionLike) {
    this.#unregisterCleanup = session.registerCleanup(() => {
      this.cancelActiveTask();
    });
  }

  get activeTask(): PixelMaintenanceTaskInfo | null {
    return this.#active?.info ?? null;
  }

  get busy(): boolean {
    return this.#active !== null;
  }

  onTaskChange(listener: PixelMaintenanceTaskListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  cancelActiveTask(): void {
    if (this.#active && !this.#active.controller.signal.aborted) {
      this.#active.controller.abort(new PixelMaintenanceError('aborted'));
    }
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.cancelActiveTask();
    this.#unregisterCleanup?.();
    this.#unregisterCleanup = null;
    this.#listeners.clear();
  }

  async runExclusive<T>(
    kind: PixelMaintenanceTaskKind,
    externalSignal: AbortSignal | undefined,
    fn: (taskSignal: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (this.#disposed) {
      throw new PixelMaintenanceError('session_closed');
    }
    if (externalSignal?.aborted) {
      throw new PixelMaintenanceError('aborted');
    }
    if (this.#active !== null) {
      throw new PixelMaintenanceError('task_already_running');
    }

    const controller = new AbortController();
    const info: PixelMaintenanceTaskInfo = {
      id: this.#nextId++,
      kind,
      startedAtMs: Date.now(),
    };
    this.#active = { info, controller };
    this.#emit(info);

    const onExternalAbort = () => {
      if (!controller.signal.aborted) {
        controller.abort(new PixelMaintenanceError('aborted'));
      }
    };
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

    try {
      return await fn(controller.signal);
    } finally {
      externalSignal?.removeEventListener('abort', onExternalAbort);
      if (this.#active?.info.id === info.id) {
        this.#active = null;
        this.#emit(null);
      }
    }
  }

  #emit(task: PixelMaintenanceTaskInfo | null): void {
    for (const listener of [...this.#listeners]) {
      try {
        listener(task);
      } catch {
        // Ignore observer errors so task lifecycle stays clean.
      }
    }
  }
}

// ── Shared pure parsing helpers ──────────────────────────────────────────────────────────

export function* iterKeyValueLines(output: string): Generator<readonly [string, string], void, void> {
  const lines = output.split(/\r?\n/);
  for (const line of lines) {
    if (!line) continue;
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    yield [line.slice(0, idx), line.slice(idx + 1)] as const;
  }
}

export function parseKeyValueLines(output: string, visit: (key: string, value: string) => void): void {
  for (const [key, value] of iterKeyValueLines(output)) {
    visit(key, value);
  }
}

export function parseStrictBool(value: string): boolean | null {
  switch (value) {
    case 'true':
    case '1':
    case 'enabled':
      return true;
    case 'false':
    case '0':
    case 'disabled':
      return false;
    default:
      return null;
  }
}

export function parseIntInRange(value: string, min: number, max: number): number | null {
  if (!/^-?[0-9]+$/.test(value)) return null;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < min || n > max) return null;
  return n;
}

export function parseDeciInRange(value: string, min: number, max: number): number | null {
  const match = /^(-?)([0-9]{1,5})(?:\.([0-9]+))?$/.exec(value);
  if (!match) return null;
  const neg = match[1] === '-';
  const whole = Number(match[2]);
  const fracDigit = match[3] ? Number(match[3][0]) : 0;
  if (!Number.isSafeInteger(whole) || !Number.isSafeInteger(fracDigit)) return null;
  let deci = whole * 10 + fracDigit;
  if (neg) deci = -deci;
  if (deci < min || deci > max) return null;
  return deci;
}

export function parseCentiInRange(value: string, min: number, max: number): number | null {
  const match = /^([0-9]{1,4})\.([0-9]{2})$/.exec(value);
  if (!match) return null;
  const val = Number(match[1]) * 100 + Number(match[2]);
  if (!Number.isSafeInteger(val) || val < min || val > max) return null;
  return val;
}

export function parseFloatInRange(value: string, min: number, max: number): number | null {
  if (!/^-?[0-9]+(?:\.[0-9]+)?$/.test(value)) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

/**
 * On-device shell snippet that resolves Link Gateway's package ID via its pinned SHA-256 digest.
 * Never echoes the package name to stdout; sets `$pkg` on match, or prints `gw.pkg=missing` / `gw.pkg=mismatch`.
 */
export const GATEWAY_PINNED_LOOKUP_SNIPPET =
  `pkg=$(cmd package list packages --user 0 .link.gateway | sed -nE 's/^package:([a-z][a-z0-9_.]*\\.link\\.gateway)$/\\1/p'); ` +
  `if [ -z "$pkg" ]; then echo gw.pkg=missing; else ` +
  `d=$(printf '%s' "$pkg" | sha256sum); ` +
  `if [ "\${d%% *}" = ${LINK_GATEWAY_PACKAGE_DIGEST} ]; then echo gw.pkg=ok; else pkg=""; echo gw.pkg=mismatch; fi; fi; `;
