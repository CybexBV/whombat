/**
 * Cross-process advisory file lock on `auth.lock` beside `auth.json`, sharing the exact kernel
 * `flock(2)` lock taken by Hermes (`hermes_cli/auth.py`) and Whombat's Hermes plugin
 * (`packages/hermes-whombat/whombat_hermes/codex_auth.py`).
 *
 * Node opens `auth.lock` with `O_NOFOLLOW` and checks that it is a plain regular file with a
 * single link, then invokes util-linux `flock` on that inherited file descriptor so the lock
 * stays bound to the open file description for the duration of the async callback and releases
 * cleanly on close (or process exit) with no background child process kept alive.
 */
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { type FileHandle, open, unlink } from 'node:fs/promises';
import { join } from 'node:path';

export const AUTH_LOCK_FILE = 'auth.lock';
export const DEFAULT_AUTH_LOCK_WAIT_MS = 30_000;
const CONFLICT_EXIT_CODE = 75;

export class AuthLockError extends Error {
  readonly code: 'busy' | 'invalid' | 'cancelled' | 'failed';

  constructor(
    code: 'busy' | 'invalid' | 'cancelled' | 'failed',
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'AuthLockError';
    this.code = code;
  }
}

export interface AuthLockOptions {
  /** Maximum milliseconds to wait for `auth.lock` before failing as busy (default `30000`). */
  waitMs?: number;
  /** Cancels waiting on `auth.lock`. */
  signal?: AbortSignal;
  /** Override path to the `flock` executable (default `'flock'`). */
  flockBin?: string;
}

/**
 * Opens `lockPath` without following symlinks and verifies it is a plain regular file with
 * `nlink === 1`, unlinking a planted symlink or extra hard link once (matching `codex_auth.py`).
 */
async function openSafeLockHandle(lockPath: string): Promise<FileHandle> {
  const flags = constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW;
  for (let attempt = 1; attempt <= 2; attempt++) {
    let fh: FileHandle;
    try {
      fh = await open(lockPath, flags, 0o600);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ELOOP' && attempt === 1) {
        await unlink(lockPath).catch(() => undefined);
        continue;
      }
      throw new AuthLockError('failed', `Could not open auth lock file: ${String(err)}`, { cause: err });
    }

    try {
      const info = await fh.stat();
      if (info.isFile() && info.nlink === 1) {
        return fh;
      }
      await fh.close();
      if (attempt === 2) {
        throw new AuthLockError('invalid', "Hermes's auth lock in this profile isn't a plain file.");
      }
      await unlink(lockPath).catch(() => undefined);
    } catch (err) {
      await fh.close().catch(() => undefined);
      if (err instanceof AuthLockError) throw err;
      throw new AuthLockError('failed', `Could not inspect auth lock file: ${String(err)}`, { cause: err });
    }
  }
  throw new AuthLockError('invalid', "Hermes's auth lock in this profile isn't a plain file.");
}

/** Acquires an exclusive kernel `flock(2)` on the open file description of `fd` via util-linux `flock`. */
async function acquireKernelFlock(
  fd: number,
  options: { waitMs: number; signal?: AbortSignal; flockBin: string },
): Promise<void> {
  if (options.signal?.aborted) {
    throw new AuthLockError('cancelled', 'Cancelled while waiting for auth lock.');
  }

  const args = ['--exclusive', '--conflict-exit-code', String(CONFLICT_EXIT_CODE)];
  if (options.waitMs <= 0) {
    args.push('--nonblock');
  } else {
    const secs = Math.max(0.01, options.waitMs / 1000);
    args.push('--timeout', secs.toFixed(3));
  }
  args.push('3');

  await new Promise<void>((resolve, reject) => {
    const child = spawn(options.flockBin, args, {
      stdio: ['ignore', 'ignore', 'pipe', fd],
    });
    const stderrChunks: Buffer[] = [];
    child.stderr?.on('data', (chunk: Buffer) => stderrChunks.push(chunk));

    let settled = false;
    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      options.signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve();
    };

    const onAbort = () => {
      child.kill('SIGKILL');
      finish(new AuthLockError('cancelled', 'Cancelled while waiting for auth lock.'));
    };

    options.signal?.addEventListener('abort', onAbort, { once: true });

    child.once('error', (err) => {
      finish(new AuthLockError('failed', `Failed to run flock: ${err.message}`, { cause: err }));
    });

    child.once('close', (code) => {
      if (code === 0) {
        finish();
        return;
      }
      if (code === CONFLICT_EXIT_CODE) {
        finish(new AuthLockError('busy', 'Hermes kept its sign-in file busy; try again.'));
        return;
      }
      const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
      finish(
        new AuthLockError('failed', `flock exited with code ${String(code)}${stderr ? `: ${stderr}` : ''}`),
      );
    });
  });
}

/**
 * Runs `fn` while holding an exclusive `flock(2)` on `<profileDir>/auth.lock`.
 * Closing the file handle in `finally` releases the kernel lock automatically.
 */
export async function withAuthStoreLock<T>(
  profileDir: string,
  fn: () => Promise<T>,
  options: AuthLockOptions = {},
): Promise<T> {
  const lockPath = join(profileDir, AUTH_LOCK_FILE);
  const waitMs = options.waitMs ?? DEFAULT_AUTH_LOCK_WAIT_MS;
  const flockBin = options.flockBin ?? 'flock';

  const fh = await openSafeLockHandle(lockPath);
  try {
    await acquireKernelFlock(fh.fd, { waitMs, signal: options.signal, flockBin });
    return await fn();
  } finally {
    await fh.close().catch(() => undefined);
  }
}
