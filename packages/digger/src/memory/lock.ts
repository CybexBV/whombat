/**
 * Cross-process exclusive file locking via util-linux `flock`, sharing Hermes's `.lock` files (`MEMORY.md.lock`,
 * `USER.md.lock`). Because `flock(1)` uses the kernel's `flock(2)` syscall on the same lock inode, it is mutually
 * exclusive with Hermes's Python `fcntl.flock(fd, LOCK_EX)` as well as other Digger or shell processes.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

/** Exit code passed to `flock -E` so a timeout or contention failure is distinct from spawn errors. */
const CONFLICT_EXIT_CODE = 75;

/** Default maximum wait for a memory file lock before giving up (seconds). */
const DEFAULT_LOCK_TIMEOUT_MS = 30_000;

export interface FileLockOptions {
  /** Path or name of util-linux `flock` (default `WHOMBAT_FLOCK_BIN` or `'flock'`). */
  flockBin?: string;
  /** POSIX shell kept alive while the lock is held (default `'/bin/sh'`). */
  shBin?: string;
  /** Maximum wait to acquire the lock in milliseconds (default 30 s; 0 = non-blocking). */
  timeoutMs?: number;
}

/** Raised when the exclusive file lock could not be acquired within the timeout. */
export class FileLockTimeoutError extends Error {
  readonly lockPath: string;

  constructor(lockPath: string, timeoutMs: number) {
    super(`Could not acquire lock ${lockPath} within ${timeoutMs} ms.`);
    this.name = 'FileLockTimeoutError';
    this.lockPath = lockPath;
  }
}

/** Hermes's lock file path beside a memory file (`MEMORY.md` -> `MEMORY.md.lock`). */
export function memoryLockPath(filePath: string): string {
  return `${filePath}.lock`;
}

/**
 * Ensures the lock file exists as a real owner-only file (rejecting symlinks via `O_NOFOLLOW`, tightening mode to
 * `0o600` on the open descriptor to match Hermes's lock hardening).
 */
async function ensureLockFile(lockPath: string): Promise<void> {
  await mkdir(dirname(lockPath), { recursive: true, mode: 0o700 });
  const flags = fsConstants.O_RDWR | fsConstants.O_CREAT | (fsConstants.O_NOFOLLOW ?? 0);
  const handle = await open(lockPath, flags, 0o600);
  try {
    await handle.chmod(0o600);
  } finally {
    await handle.close();
  }
}

interface HeldFlock {
  release(): Promise<void>;
}

function acquireFlock(lockPath: string, options: FileLockOptions): Promise<HeldFlock> {
  const flockBin = options.flockBin ?? process.env.WHOMBAT_FLOCK_BIN ?? 'flock';
  const shBin = options.shBin ?? '/bin/sh';
  const timeoutMs = options.timeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;

  const args: string[] = ['-x', '-F', '-E', String(CONFLICT_EXIT_CODE)];
  if (timeoutMs <= 0) {
    args.push('-n');
  } else {
    // util-linux flock accepts fractional seconds; keep at least 0.01s so sub-second timeouts work in tests.
    const seconds = Math.max(0.01, timeoutMs / 1000).toFixed(3);
    args.push('-w', seconds);
  }
  args.push(lockPath, shBin, '-c', 'printf "LOCKED\\n"; IFS= read -r _');

  return new Promise<HeldFlock>((resolveAcquire, rejectAcquire) => {
    let child: ChildProcess;
    try {
      child = spawn(flockBin, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      rejectAcquire(err);
      return;
    }

    let settled = false;
    let stdout = '';
    let stderr = '';
    let exited = false;
    const exitPromise = new Promise<void>((resolveExit) => {
      child.once('close', () => {
        exited = true;
        resolveExit();
      });
    });

    const release = async (): Promise<void> => {
      if (exited) return;
      try {
        child.stdin?.end();
      } catch {
        // Ignore broken pipe if child already exited.
      }
      const killTimer = setTimeout(() => {
        if (!exited) {
          try {
            child.kill('SIGKILL');
          } catch {
            // Already gone.
          }
        }
      }, 2000);
      killTimer.unref?.();
      try {
        await exitPromise;
      } finally {
        clearTimeout(killTimer);
      }
    };

    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.stdout?.on('data', (chunk: Buffer) => {
      if (settled) return;
      stdout += chunk.toString('utf8');
      if (stdout.includes('LOCKED\n')) {
        settled = true;
        resolveAcquire({ release });
      }
    });

    child.once('error', (err) => {
      if (settled) return;
      settled = true;
      rejectAcquire(err);
    });

    child.once('close', (code) => {
      if (settled) return;
      settled = true;
      if (code === CONFLICT_EXIT_CODE) {
        rejectAcquire(new FileLockTimeoutError(lockPath, timeoutMs));
        return;
      }
      const detail = stderr.trim();
      rejectAcquire(
        new Error(`flock failed for ${lockPath} (exit ${code ?? 'signal'})${detail ? `: ${detail}` : ''}`),
      );
    });
  });
}

/**
 * Runs `fn` while holding an exclusive kernel `flock(2)` on `lockPath`. Each call spawns its own `flock` helper with
 * its own open file description, so concurrent calls within this process and across other processes (including Hermes's
 * Python `fcntl.flock`) mutually exclude one another while honouring each caller's own timeout. If the process dies
 * while `fn` runs, closing the pipe causes the helper to exit and the kernel releases the lock automatically.
 */
export async function withFileLock<T>(
  lockPath: string,
  fn: () => Promise<T>,
  options: FileLockOptions = {},
): Promise<T> {
  const canonical = resolve(lockPath);
  await ensureLockFile(canonical);
  const held = await acquireFlock(canonical, options);
  try {
    return await fn();
  } finally {
    await held.release();
  }
}
