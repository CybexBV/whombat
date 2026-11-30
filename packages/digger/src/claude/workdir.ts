/**
 * Stable private working directory for spawned Claude Code processes.
 * Claude Code embeds its cwd in the environment block near the top of every request; keeping one
 * constant private directory across calls preserves the prompt-cache prefix across turns.
 */
import {
  closeSync,
  fchmodSync,
  constants as fsConstants,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  rmSync,
  statSync,
  utimesSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

let processCwd: string | null = null;
let exitCleanupRegistered = false;

function isPrivateDir(dirPath: string): boolean {
  try {
    const info = lstatSync(dirPath);
    if (!info.isDirectory()) return false;
    if (typeof process.getuid === 'function') {
      if (info.uid !== process.getuid()) return false;
      if ((info.mode & 0o077) !== 0) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Tightens permissions on a directory this process just created, opening without following symlinks
 * so a swapped link in a shared temp directory can never have its target chmodded.
 */
function tightenDir(dirPath: string): string {
  if (typeof process.getuid !== 'function') return dirPath;
  let fd: number | null = null;
  try {
    fd = openSync(dirPath, fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW);
    fchmodSync(fd, 0o700);
  } catch {
    // Best effort; the `isPrivateDir` check that follows decides whether the directory is safe.
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
  return dirPath;
}

function createPrivate(dirPath: string): boolean {
  try {
    mkdirSync(dirPath, { mode: 0o700 });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw err;
  }
  tightenDir(dirPath);
  return true;
}

/**
 * Returns one stable private directory per OS user inside `baseTmpDir` (default `os.tmpdir()`),
 * or null if the parent directory is unsafe or another user owns the path.
 */
export function sharedWorkdir(baseTmpDir: string = tmpdir()): string | null {
  if (typeof process.getuid !== 'function') return null;
  const dirPath = join(baseTmpDir, `digger-claude-cwd-${process.getuid()}`);
  try {
    const parent = statSync(dirname(dirPath));
    // A parent writable by others must be sticky so nobody else can rename our directory out.
    if ((parent.mode & 0o022) !== 0 && (parent.mode & 0o1000) === 0) return null;
    createPrivate(dirPath);
    if (!isPrivateDir(dirPath)) return null;
    const now = new Date();
    utimesSync(dirPath, now, now);
    return dirPath;
  } catch {
    return null;
  }
}

/**
 * Returns one private directory for the lifetime of this Node process when `sharedWorkdir` is refused.
 */
export function processWorkdir(baseTmpDir: string = tmpdir()): string {
  if (processCwd !== null) {
    try {
      createPrivate(processCwd);
      if (isPrivateDir(processCwd)) {
        const now = new Date();
        utimesSync(processCwd, now, now);
        return processCwd;
      }
    } catch {
      // Fall through to allocate a fresh private directory.
    }
  }
  processCwd = tightenDir(mkdtempSync(join(baseTmpDir, 'digger-claude-cwd-')));
  if (!exitCleanupRegistered) {
    exitCleanupRegistered = true;
    process.once('exit', () => {
      if (processCwd) {
        try {
          rmSync(processCwd, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
    });
  }
  return processCwd;
}

/** Returns the shared per-user workdir if safe, else the per-process private workdir. */
export function stableWorkdir(baseTmpDir?: string): string {
  return sharedWorkdir(baseTmpDir) ?? processWorkdir(baseTmpDir);
}

/** Resets cached per-process workdir state (tests only). */
export function resetProcessWorkdir(): void {
  processCwd = null;
}
