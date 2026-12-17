/**
 * Approved bounded file browsing, download, and upload inside a dedicated Downloads subfolder (Item 14).
 *
 * Security invariants enforced here:
 * - Strictly confined to `/storage/emulated/0/Download/Whombat` (flat directory, no subdirectories).
 * - Strict readable ASCII filename allowlist; zero traversal, dotfiles, symlinks, hardlinks,
 *   or non-regular files.
 * - Zero user input interpolated into shell commands: binary `AdbSync` protocol plus static
 *   stdin-fed verification/publish scripts.
 * - No silent overwrite (`lstat` + atomic `mv -n` + post-check).
 * - No public file deletion API; only owned temporary `.whombat-tmp-<hex>.part` uploads are
 *   removed on failure, collision, or cancellation.
 * - Bounded entry count, bounded file size, progress callbacks, and immediate cancellation.
 */

import { type AdbSyncStat, LinuxFileType } from '@yume-chan/adb';
import { ReadableStream } from '@yume-chan/stream-extra';
import type { ExpectedPixelDevice } from '../transport';
import { isPixelMaintenanceError, PixelMaintenanceError } from './errors';
import {
  assertSafetyPolicy,
  type PixelCallerSafetyContext,
  type PixelSafetySnapshot,
  readPixelSafetyState,
} from './safety';
import {
  iterKeyValueLines,
  type PixelMaintenanceSessionLike,
  parseIntInRange,
  runBoundedCommand,
  withScopedSync,
} from './shell';

export const PIXEL_FILES_PARENT = '/storage/emulated/0/Download';
export const PIXEL_FILES_ROOT = '/storage/emulated/0/Download/Whombat';
export const PIXEL_MAX_FILE_BYTES = 25 * 1024 * 1024;
export const PIXEL_MAX_FILE_COUNT = 100;
export const PIXEL_MAX_FILENAME_LENGTH = 120;
export const PIXEL_UPLOAD_STORAGE_HEADROOM_BYTES = 64 * 1024 * 1024;

export const DEFAULT_FILES_LIST_TIMEOUT_MS = 10_000;
export const DEFAULT_FILES_TRANSFER_TIMEOUT_MS = 120_000;

const UPLOAD_CHUNK_BYTES = 64 * 1024;
const MAX_DIR_SCAN_ENTRIES = 1_000;
const TEMP_CLEANUP_TIMEOUT_MS = 2_500;

const SAFE_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9 ._()-]{0,119}$/;
const RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i;
const OWNED_TEMP_NAME_RE = /^\.whombat-tmp-[0-9a-f]{16}\.part$/;

export type PixelFileNameRejectionReason =
  | 'empty'
  | 'too_long'
  | 'traversal'
  | 'hidden_or_dotfile'
  | 'invalid_characters'
  | 'reserved_name';

export type PixelFileNameValidation =
  | { readonly ok: true; readonly name: string }
  | { readonly ok: false; readonly reason: PixelFileNameRejectionReason };

/**
 * Strictly validate a single readable filename for `/storage/emulated/0/Download/Whombat`.
 * Rejects path separators, traversal, hidden/dot files, control/shell characters, and reserved names.
 */
export function validatePixelFileName(raw: string): PixelFileNameValidation {
  if (typeof raw !== 'string' || raw.length === 0) {
    return { ok: false, reason: 'empty' };
  }
  if (raw.includes('/') || raw.includes('\\') || raw.includes('\0') || raw.includes('..')) {
    return { ok: false, reason: 'traversal' };
  }
  if (raw.startsWith('.')) {
    return { ok: false, reason: 'hidden_or_dotfile' };
  }
  if (raw.length > PIXEL_MAX_FILENAME_LENGTH) {
    return { ok: false, reason: 'too_long' };
  }
  if (raw !== raw.trim() || raw.endsWith('.')) {
    return { ok: false, reason: 'invalid_characters' };
  }
  if (!SAFE_FILENAME_RE.test(raw)) {
    return { ok: false, reason: 'invalid_characters' };
  }
  if (RESERVED_NAME_RE.test(raw)) {
    return { ok: false, reason: 'reserved_name' };
  }
  return { ok: true, name: raw };
}

export interface PixelFileEntry {
  readonly name: string;
  readonly path: string;
  readonly sizeBytes: number;
  readonly mtimeMs: number;
  readonly exceedsSizeLimit: boolean;
}

export interface PixelFileTransferProgress {
  readonly phase: 'preparing' | 'transferring' | 'verifying';
  readonly transferredBytes: number;
  readonly totalBytes: number;
}

export interface ListPixelFilesOptions {
  readonly context?: PixelCallerSafetyContext;
  readonly expectedDevice?: ExpectedPixelDevice;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  /** @internal Clock override for tests. */
  readonly nowMs?: number;
}

export interface PixelFileListResult {
  readonly rootPath: string;
  readonly exists: boolean;
  readonly entries: readonly PixelFileEntry[];
  readonly totalEntries: number;
  readonly skippedCount: number;
  readonly truncated: boolean;
  readonly maxFileBytes: number;
  readonly maxFileCount: number;
  readonly safety: PixelSafetySnapshot;
}

export interface DownloadPixelFileOptions {
  readonly name: string;
  readonly context?: PixelCallerSafetyContext;
  readonly expectedDevice?: ExpectedPixelDevice;
  readonly onProgress?: (progress: PixelFileTransferProgress) => void;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  /** @internal Clock override for tests. */
  readonly nowMs?: number;
}

export interface PixelFileDownloadResult {
  readonly name: string;
  readonly path: string;
  readonly sizeBytes: number;
  readonly mtimeMs: number;
  readonly bytes: Uint8Array;
  readonly safety: PixelSafetySnapshot;
}

export interface UploadPixelFileOptions {
  readonly name: string;
  readonly data: Uint8Array | ArrayBuffer | Blob;
  /** Must be explicitly true after owner confirmation. */
  readonly confirmed: boolean;
  readonly context?: PixelCallerSafetyContext;
  readonly expectedDevice?: ExpectedPixelDevice;
  readonly onProgress?: (progress: PixelFileTransferProgress) => void;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  /** @internal Clock override for tests. */
  readonly nowMs?: number;
}

export interface PixelFileUploadResult {
  readonly name: string;
  readonly path: string;
  readonly sizeBytes: number;
  readonly mtimeMs: number;
  readonly verified: boolean;
  readonly safety: PixelSafetySnapshot;
}

// ── Static zero-interpolation Android commands ───────────────────────────────────────────

const VERIFY_ROOT_READONLY_CMD =
  'exec 2>/dev/null; ' +
  `P='${PIXEL_FILES_PARENT}'; R='${PIXEL_FILES_ROOT}'; ` +
  `if [ -L "$P" ]; then echo root=parent_symlink; exit 0; fi; ` +
  `if [ ! -d "$P" ]; then echo root=parent_missing; exit 0; fi; ` +
  `if [ -L "$R" ]; then echo root=symlink; exit 0; fi; ` +
  `if [ ! -e "$R" ]; then echo root=missing; exit 0; fi; ` +
  `if [ ! -d "$R" ]; then echo root=not_dir; exit 0; fi; ` +
  `rp=$(realpath "$R"); ` +
  `if [ "$rp" != "$R" ]; then echo root=symlink; exit 0; fi; ` +
  `echo root=ok; true`;

const ENSURE_ROOT_WRITABLE_CMD =
  'exec 2>/dev/null; ' +
  `P='${PIXEL_FILES_PARENT}'; R='${PIXEL_FILES_ROOT}'; ` +
  `if [ -L "$P" ]; then echo root=parent_symlink; exit 0; fi; ` +
  `if [ ! -d "$P" ]; then echo root=parent_missing; exit 0; fi; ` +
  `if [ -L "$R" ]; then echo root=symlink; exit 0; fi; ` +
  `if [ -e "$R" ] && [ ! -d "$R" ]; then echo root=not_dir; exit 0; fi; ` +
  `if [ ! -e "$R" ]; then mkdir -p "$R" || { echo root=mkdir_failed; exit 0; }; fi; ` +
  `if [ -L "$R" ] || [ ! -d "$R" ]; then echo root=symlink; exit 0; fi; ` +
  `rp=$(realpath "$R"); ` +
  `if [ "$rp" != "$R" ]; then echo root=symlink; exit 0; fi; ` +
  `df -k "$R" | sed -nE 's/^([^ \t]+[ \t]+|[ \t]*)[0-9]+[ \t]+[0-9]+[ \t]+([0-9]+)[ \t]+[0-9]{1,3}%.*$/free_kb=\\2/p' | head -n 1; ` +
  `echo root=ok; true`;

/**
 * Reads one validated filename from stdin (never interpolated into the command string) and checks
 * realpath, symlink, regular-file type, and hardlink count (for StatV1 fallback).
 */
const STAT_SINGLE_FILE_STDIN_CMD =
  'exec 2>/dev/null; ' +
  `R='${PIXEL_FILES_ROOT}'; ` +
  `IFS= read -r name || exit 1; ` +
  `case "$name" in ""|.*|*/*|*..*) echo st=invalid; exit 0;; esac; ` +
  `T="$R/$name"; ` +
  `if [ -L "$R" ] || [ ! -d "$R" ]; then echo st=root_bad; exit 0; fi; ` +
  `if [ -L "$T" ]; then echo st=symlink; exit 0; fi; ` +
  `if [ ! -e "$T" ]; then echo st=missing; exit 0; fi; ` +
  `if [ ! -f "$T" ]; then echo st=not_regular; exit 0; fi; ` +
  `rp=$(realpath "$T"); ` +
  `if [ "$rp" != "$T" ]; then echo st=symlink; exit 0; fi; ` +
  `nl=$(stat -c '%h' "$T"); sz=$(stat -c '%s' "$T"); ` +
  `printf 'st=ok\nnlink=%s\nsize=%s\n' "$nl" "$sz"; true`;

/**
 * Reads two lines from stdin: line 1 = owned temp name (`.whombat-tmp-<16hex>.part`),
 * line 2 = validated final filename. Atomically publishes with `mv -n` without silent overwrite.
 */
const PUBLISH_TEMP_FILE_STDIN_CMD =
  'exec 2>/dev/null; ' +
  `R='${PIXEL_FILES_ROOT}'; ` +
  `IFS= read -r tmp || exit 1; ` +
  `IFS= read -r dst || exit 1; ` +
  `case "$tmp" in .whombat-tmp-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f].part) ;; *) echo pub=bad_tmp; exit 0;; esac; ` +
  `case "$dst" in ""|.*|*/*|*..*) echo pub=bad_dst; exit 0;; esac; ` +
  `if [ -L "$R" ] || [ ! -d "$R" ]; then echo pub=root_bad; exit 0; fi; ` +
  `rp=$(realpath "$R"); if [ "$rp" != "$R" ]; then echo pub=symlink; exit 0; fi; ` +
  `S="$R/$tmp"; D="$R/$dst"; ` +
  `if [ -L "$S" ] || [ ! -f "$S" ]; then echo pub=tmp_missing; exit 0; fi; ` +
  `if [ -e "$D" ] || [ -L "$D" ]; then echo pub=exists; exit 0; fi; ` +
  `mv -n -- "$S" "$D" || true; ` +
  `if [ -e "$S" ]; then echo pub=exists; exit 0; fi; ` +
  `if [ -L "$D" ] || [ ! -f "$D" ]; then echo pub=failed; exit 0; fi; ` +
  `echo pub=ok; true`;

/**
 * Reads one owned temporary filename from stdin and removes ONLY matching `.whombat-tmp-<16hex>.part`
 * regular non-symlink files inside `PIXEL_FILES_ROOT`.
 */
const CLEANUP_OWNED_TEMP_STDIN_CMD =
  'exec 2>/dev/null; ' +
  `R='${PIXEL_FILES_ROOT}'; ` +
  `IFS= read -r tmp || exit 1; ` +
  `case "$tmp" in .whombat-tmp-[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f].part) ;; *) echo rm=refused; exit 0;; esac; ` +
  `if [ -L "$R" ] || [ ! -d "$R" ]; then echo rm=root_bad; exit 0; fi; ` +
  `T="$R/$tmp"; ` +
  `if [ ! -L "$T" ] && [ -f "$T" ]; then rm -f -- "$T" && echo rm=ok || echo rm=fail; else echo rm=absent; fi; true`;

function scopedAbortError(signal: AbortSignal, cause?: unknown): PixelMaintenanceError {
  if (isPixelMaintenanceError(signal.reason)) {
    return signal.reason;
  }
  return new PixelMaintenanceError('aborted', cause !== undefined ? { cause } : undefined);
}

function getNlink(stat: AdbSyncStat): number | null {
  if ('nlink' in stat && typeof (stat as { nlink?: unknown }).nlink === 'number') {
    return (stat as { nlink: number }).nlink;
  }
  return null;
}

function statMtimeMs(stat: AdbSyncStat): number {
  const sec = Number(stat.mtime);
  return Number.isFinite(sec) && sec > 0 ? sec * 1000 : 0;
}

function classifySyncError(err: unknown): 'not_found' | 'permission_denied' | 'other' {
  if (!(err instanceof Error)) return 'other';
  const msg = err.message.toLowerCase();
  if (msg === 'enoent' || msg.includes('no such file') || msg === 'lstat error') {
    return 'not_found';
  }
  if (msg === 'eacces' || msg === 'eperm' || msg.includes('permission denied')) {
    return 'permission_denied';
  }
  return 'other';
}

function generateOwnedTempName(): string {
  const bytes = new Uint8Array(8);
  const cryptoObj = globalThis.crypto;
  if (!cryptoObj || typeof cryptoObj.getRandomValues !== 'function') {
    throw new PixelMaintenanceError('protocol_error');
  }
  cryptoObj.getRandomValues(bytes);
  let hex = '';
  for (const b of bytes) {
    hex += b.toString(16).padStart(2, '0');
  }
  const name = `.whombat-tmp-${hex}.part`;
  if (!OWNED_TEMP_NAME_RE.test(name)) {
    throw new PixelMaintenanceError('protocol_error');
  }
  return name;
}

async function resolveUploadBytes(data: Uint8Array | ArrayBuffer | Blob): Promise<Uint8Array> {
  if (
    data instanceof Uint8Array ||
    (ArrayBuffer.isView(data) && Object.prototype.toString.call(data) === '[object Uint8Array]')
  ) {
    const view = data as Uint8Array;
    if (view.byteLength > PIXEL_MAX_FILE_BYTES) {
      throw new PixelMaintenanceError('file_too_large');
    }
    const copy = new Uint8Array(view.byteLength);
    copy.set(view);
    return copy;
  }
  if (data instanceof ArrayBuffer || Object.prototype.toString.call(data) === '[object ArrayBuffer]') {
    const buf = data as ArrayBuffer;
    if (buf.byteLength > PIXEL_MAX_FILE_BYTES) {
      throw new PixelMaintenanceError('file_too_large');
    }
    return new Uint8Array(buf.slice(0));
  }
  if (
    typeof data === 'object' &&
    data !== null &&
    typeof (data as Blob).arrayBuffer === 'function' &&
    typeof (data as Blob).size === 'number'
  ) {
    const blob = data as Blob;
    if (blob.size > PIXEL_MAX_FILE_BYTES) {
      throw new PixelMaintenanceError('file_too_large');
    }
    const buf = await blob.arrayBuffer();
    if (buf.byteLength > PIXEL_MAX_FILE_BYTES) {
      throw new PixelMaintenanceError('file_too_large');
    }
    return new Uint8Array(buf);
  }
  throw new PixelMaintenanceError('protocol_error');
}

interface RootCheckResult {
  readonly status: 'ok' | 'missing';
  readonly freeBytes: number | null;
}

async function verifyFilesRoot(
  session: PixelMaintenanceSessionLike,
  ensureExists: boolean,
  signal: AbortSignal | undefined,
  timeoutMs: number,
): Promise<RootCheckResult> {
  const res = await runBoundedCommand(
    session,
    ensureExists ? ENSURE_ROOT_WRITABLE_CMD : VERIFY_ROOT_READONLY_CMD,
    {
      signal,
      timeoutMs: Math.min(timeoutMs, 5_000),
      maxStdoutBytes: 2_048,
    },
  );

  if (res.stderrPermissionDenied) {
    throw new PixelMaintenanceError('permission_denied');
  }

  let rootState: string | null = null;
  let freeKb: number | null = null;
  for (const [k, v] of iterKeyValueLines(res.stdout)) {
    if (k === 'root' && rootState === null) rootState = v;
    if (k === 'free_kb' && freeKb === null) {
      freeKb = parseIntInRange(v, 0, Number.MAX_SAFE_INTEGER);
    }
  }

  switch (rootState) {
    case 'ok':
      return { status: 'ok', freeBytes: freeKb !== null ? freeKb * 1024 : null };
    case 'missing':
      return { status: 'missing', freeBytes: null };
    case 'symlink':
    case 'parent_symlink':
      throw new PixelMaintenanceError('symlink_rejected');
    case 'not_dir':
    case 'parent_missing':
      throw new PixelMaintenanceError('directory_invalid');
    case 'mkdir_failed':
      throw new PixelMaintenanceError('permission_denied');
    default:
      throw new PixelMaintenanceError('directory_invalid');
  }
}

async function cleanupOwnedTempFile(session: PixelMaintenanceSessionLike, tempName: string): Promise<void> {
  if (!OWNED_TEMP_NAME_RE.test(tempName)) return;
  if (session.state !== 'ready' || session.remainingMs <= 0) return;
  try {
    await runBoundedCommand(session, CLEANUP_OWNED_TEMP_STDIN_CMD, {
      timeoutMs: Math.min(TEMP_CLEANUP_TIMEOUT_MS, session.remainingMs),
      maxStdoutBytes: 512,
      stdinText: `${tempName}\n`,
    });
  } catch {
    // Cleanup is best-effort after transfer failure/cancellation.
  }
}

/**
 * List approved readable regular files in `/storage/emulated/0/Download/Whombat`.
 * Requires unlocked keyguard and user-0 CE storage unlocked.
 */
export async function listPixelFiles(
  session: PixelMaintenanceSessionLike,
  options: ListPixelFilesOptions = {},
): Promise<PixelFileListResult> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_FILES_LIST_TIMEOUT_MS;
  const safety = await readPixelSafetyState(session, {
    context: options.context,
    expectedDevice: options.expectedDevice,
    signal: options.signal,
    timeoutMs: Math.min(timeoutMs, 5_000),
    nowMs: options.nowMs,
  });
  assertSafetyPolicy(safety, 'file_read');

  const root = await verifyFilesRoot(session, false, options.signal, timeoutMs);
  if (root.status === 'missing') {
    return {
      rootPath: PIXEL_FILES_ROOT,
      exists: false,
      entries: [],
      totalEntries: 0,
      skippedCount: 0,
      truncated: false,
      maxFileBytes: PIXEL_MAX_FILE_BYTES,
      maxFileCount: PIXEL_MAX_FILE_COUNT,
      safety,
    };
  }

  return withScopedSync(session, options.signal, timeoutMs, async (sync, scopedSignal) => {
    const rootStat = await sync.lstat(PIXEL_FILES_ROOT);
    if (rootStat.type === LinuxFileType.Link) {
      throw new PixelMaintenanceError('symlink_rejected');
    }
    if (rootStat.type !== LinuxFileType.Directory) {
      throw new PixelMaintenanceError('directory_invalid');
    }

    const eligible: PixelFileEntry[] = [];
    let skippedCount = 0;
    let scanned = 0;
    let scanCapped = false;

    for await (const entry of sync.opendir(PIXEL_FILES_ROOT)) {
      if (scopedSignal.aborted) {
        throw scopedAbortError(scopedSignal);
      }
      if (entry.name === '.' || entry.name === '..') continue;
      scanned += 1;
      if (scanned > MAX_DIR_SCAN_ENTRIES) {
        scanCapped = true;
        break;
      }

      if (entry.type !== LinuxFileType.File) {
        skippedCount += 1;
        continue;
      }

      const nlink = getNlink(entry);
      if (nlink !== null && nlink > 1) {
        skippedCount += 1;
        continue;
      }

      const valid = validatePixelFileName(entry.name);
      if (!valid.ok) {
        skippedCount += 1;
        continue;
      }

      const sizeBig = entry.size;
      if (sizeBig < 0n || sizeBig > BigInt(Number.MAX_SAFE_INTEGER)) {
        skippedCount += 1;
        continue;
      }
      const sizeBytes = Number(sizeBig);
      eligible.push({
        name: valid.name,
        path: `${PIXEL_FILES_ROOT}/${valid.name}`,
        sizeBytes,
        mtimeMs: statMtimeMs(entry),
        exceedsSizeLimit: sizeBytes > PIXEL_MAX_FILE_BYTES,
      });
    }

    eligible.sort((a, b) => a.name.localeCompare(b.name));
    const truncated = scanCapped || eligible.length > PIXEL_MAX_FILE_COUNT;
    const entries =
      eligible.length > PIXEL_MAX_FILE_COUNT ? eligible.slice(0, PIXEL_MAX_FILE_COUNT) : eligible;

    return {
      rootPath: PIXEL_FILES_ROOT,
      exists: true,
      entries,
      totalEntries: eligible.length,
      skippedCount,
      truncated,
      maxFileBytes: PIXEL_MAX_FILE_BYTES,
      maxFileCount: PIXEL_MAX_FILE_COUNT,
      safety,
    };
  });
}

/**
 * Download one validated regular file from `/storage/emulated/0/Download/Whombat` into browser memory.
 * Rejects traversal, symlinks, hardlinks, non-regular files, oversized files, and mid-transfer changes.
 */
export async function downloadPixelFile(
  session: PixelMaintenanceSessionLike,
  options: DownloadPixelFileOptions,
): Promise<PixelFileDownloadResult> {
  const valid = validatePixelFileName(options.name);
  if (!valid.ok) {
    throw new PixelMaintenanceError('invalid_file_name');
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_FILES_TRANSFER_TIMEOUT_MS;
  const safety = await readPixelSafetyState(session, {
    context: options.context,
    expectedDevice: options.expectedDevice,
    signal: options.signal,
    timeoutMs: Math.min(timeoutMs, 5_000),
    nowMs: options.nowMs,
  });
  assertSafetyPolicy(safety, 'file_read');

  const root = await verifyFilesRoot(session, false, options.signal, timeoutMs);
  if (root.status === 'missing') {
    throw new PixelMaintenanceError('file_not_found');
  }

  const fullPath = `${PIXEL_FILES_ROOT}/${valid.name}`;

  // Perform StatV1 fallback check before streaming if needed; inside scoped sync we also check lstat.
  return withScopedSync(session, options.signal, timeoutMs, async (sync, scopedSignal) => {
    const rootStat = await sync.lstat(PIXEL_FILES_ROOT);
    if (rootStat.type === LinuxFileType.Link) {
      throw new PixelMaintenanceError('symlink_rejected');
    }
    if (rootStat.type !== LinuxFileType.Directory) {
      throw new PixelMaintenanceError('directory_invalid');
    }

    let beforeStat: AdbSyncStat;
    try {
      beforeStat = await sync.lstat(fullPath);
    } catch (err) {
      const kind = classifySyncError(err);
      if (kind === 'not_found') throw new PixelMaintenanceError('file_not_found', { cause: err });
      if (kind === 'permission_denied') throw new PixelMaintenanceError('permission_denied', { cause: err });
      throw new PixelMaintenanceError('transport_error', { cause: err });
    }

    if (beforeStat.type === LinuxFileType.Link) {
      throw new PixelMaintenanceError('symlink_rejected');
    }
    if (beforeStat.type !== LinuxFileType.File) {
      throw new PixelMaintenanceError('non_regular_file_rejected');
    }

    const nlink = getNlink(beforeStat);
    if (nlink !== null) {
      if (nlink !== 1) {
        throw new PixelMaintenanceError('hardlink_rejected');
      }
    } else {
      // StatV1 lacks nlink: verify symlink/hardlink/realpath via static stdin-fed stat check.
      const stRes = await runBoundedCommand(session, STAT_SINGLE_FILE_STDIN_CMD, {
        signal: scopedSignal,
        timeoutMs: 4_000,
        maxStdoutBytes: 512,
        stdinText: `${valid.name}\n`,
      });
      if (stRes.stderrPermissionDenied) {
        throw new PixelMaintenanceError('permission_denied');
      }
      let stState: string | null = null;
      let stNlink: number | null = null;
      for (const [k, v] of iterKeyValueLines(stRes.stdout)) {
        if (k === 'st' && stState === null) stState = v;
        if (k === 'nlink' && stNlink === null) stNlink = parseIntInRange(v, 0, 100_000);
      }
      if (stState === 'symlink' || stState === 'root_bad') {
        throw new PixelMaintenanceError('symlink_rejected');
      }
      if (stState === 'missing') throw new PixelMaintenanceError('file_not_found');
      if (stState === 'not_regular') throw new PixelMaintenanceError('non_regular_file_rejected');
      if (stState !== 'ok' || stNlink !== 1) {
        throw new PixelMaintenanceError('hardlink_rejected');
      }
    }

    if (beforeStat.size < 0n || beforeStat.size > BigInt(PIXEL_MAX_FILE_BYTES)) {
      throw new PixelMaintenanceError('file_too_large');
    }
    const expectedSize = Number(beforeStat.size);
    const mtimeMs = statMtimeMs(beforeStat);

    options.onProgress?.({ phase: 'preparing', transferredBytes: 0, totalBytes: expectedSize });

    const stream = sync.read(fullPath);
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let transferred = 0;

    try {
      while (true) {
        if (scopedSignal.aborted) {
          throw scopedAbortError(scopedSignal);
        }
        const { value, done } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;

        if (transferred + value.byteLength > PIXEL_MAX_FILE_BYTES) {
          throw new PixelMaintenanceError('file_too_large');
        }
        if (transferred + value.byteLength > expectedSize) {
          throw new PixelMaintenanceError('file_size_mismatch');
        }
        const copy = new Uint8Array(value.byteLength);
        copy.set(value);
        chunks.push(copy);
        transferred += copy.byteLength;
        options.onProgress?.({
          phase: 'transferring',
          transferredBytes: transferred,
          totalBytes: expectedSize,
        });
      }
    } catch (err) {
      // Disposing sync immediately tears down the ADB sync stream so pull doesn't drain to EOF.
      await sync.dispose().catch(() => {});
      if (isPixelMaintenanceError(err)) throw err;
      if (scopedSignal.aborted) throw scopedAbortError(scopedSignal, err);
      const kind = classifySyncError(err);
      if (kind === 'permission_denied') throw new PixelMaintenanceError('permission_denied', { cause: err });
      if (kind === 'not_found') throw new PixelMaintenanceError('file_not_found', { cause: err });
      throw new PixelMaintenanceError('transport_error', { cause: err });
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Ignore already released lock.
      }
    }

    if (transferred !== expectedSize) {
      throw new PixelMaintenanceError('transfer_incomplete');
    }

    options.onProgress?.({ phase: 'verifying', transferredBytes: transferred, totalBytes: expectedSize });

    // Re-check file metadata after transfer to detect concurrent replacement or symlink swap.
    let afterStat: AdbSyncStat;
    try {
      afterStat = await sync.lstat(fullPath);
    } catch (err) {
      throw new PixelMaintenanceError('file_changed_during_transfer', { cause: err });
    }
    if (afterStat.type === LinuxFileType.Link) {
      throw new PixelMaintenanceError('symlink_rejected');
    }
    if (
      afterStat.type !== LinuxFileType.File ||
      afterStat.size !== beforeStat.size ||
      afterStat.mtime !== beforeStat.mtime
    ) {
      throw new PixelMaintenanceError('file_changed_during_transfer');
    }

    const bytes = new Uint8Array(expectedSize);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }

    return {
      name: valid.name,
      path: fullPath,
      sizeBytes: expectedSize,
      mtimeMs,
      bytes,
      safety,
    };
  });
}

function createChunkedUploadStream(
  bytes: Uint8Array,
  signal: AbortSignal,
  onChunk: (transferred: number) => void,
): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (signal.aborted) {
        controller.error(scopedAbortError(signal));
        return;
      }
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      const end = Math.min(offset + UPLOAD_CHUNK_BYTES, bytes.byteLength);
      const slice = bytes.subarray(offset, end);
      offset = end;
      controller.enqueue(slice);
      onChunk(offset);
    },
  });
}

/**
 * Upload one owner-confirmed file into `/storage/emulated/0/Download/Whombat` without silent overwrite.
 * Streams to an owned temporary file, verifies size, publishes atomically with `mv -n`, and
 * cleans up the temporary file on any failure, collision, or cancellation.
 */
export async function uploadPixelFile(
  session: PixelMaintenanceSessionLike,
  options: UploadPixelFileOptions,
): Promise<PixelFileUploadResult> {
  if (options.confirmed !== true) {
    throw new PixelMaintenanceError('confirmation_required');
  }

  const valid = validatePixelFileName(options.name);
  if (!valid.ok) {
    throw new PixelMaintenanceError('invalid_file_name');
  }

  const payload = await resolveUploadBytes(options.data);
  const totalBytes = payload.byteLength;
  const timeoutMs = options.timeoutMs ?? DEFAULT_FILES_TRANSFER_TIMEOUT_MS;

  const safety = await readPixelSafetyState(session, {
    context: options.context,
    expectedDevice: options.expectedDevice,
    signal: options.signal,
    timeoutMs: Math.min(timeoutMs, 5_000),
    nowMs: options.nowMs,
  });
  assertSafetyPolicy(safety, 'file_write');

  const root = await verifyFilesRoot(session, true, options.signal, timeoutMs);
  if (root.status !== 'ok') {
    throw new PixelMaintenanceError('directory_invalid');
  }
  if (root.freeBytes !== null && root.freeBytes < totalBytes + PIXEL_UPLOAD_STORAGE_HEADROOM_BYTES) {
    throw new PixelMaintenanceError('insufficient_storage');
  }

  const finalPath = `${PIXEL_FILES_ROOT}/${valid.name}`;
  const tempName = generateOwnedTempName();
  const tempPath = `${PIXEL_FILES_ROOT}/${tempName}`;

  let tempCreated = false;
  let published = false;

  try {
    options.onProgress?.({ phase: 'preparing', transferredBytes: 0, totalBytes });

    // Phase 1: check directory count, confirm no existing file, stream owned temp file, verify temp size.
    await withScopedSync(session, options.signal, timeoutMs, async (sync, scopedSignal) => {
      const rootStat = await sync.lstat(PIXEL_FILES_ROOT);
      if (rootStat.type === LinuxFileType.Link) {
        throw new PixelMaintenanceError('symlink_rejected');
      }
      if (rootStat.type !== LinuxFileType.Directory) {
        throw new PixelMaintenanceError('directory_invalid');
      }

      let count = 0;
      let scanned = 0;
      for await (const entry of sync.opendir(PIXEL_FILES_ROOT)) {
        if (scopedSignal.aborted) throw scopedAbortError(scopedSignal);
        if (entry.name === '.' || entry.name === '..') continue;
        scanned += 1;
        if (scanned > MAX_DIR_SCAN_ENTRIES) {
          throw new PixelMaintenanceError('file_count_limit_exceeded');
        }
        if (entry.name === valid.name) {
          throw new PixelMaintenanceError('file_already_exists');
        }
        if (!entry.name.startsWith('.')) {
          count += 1;
          if (count >= PIXEL_MAX_FILE_COUNT) {
            throw new PixelMaintenanceError('file_count_limit_exceeded');
          }
        }
      }

      // Direct lstat on destination to guarantee no silent overwrite (even for dotfiles/symlinks/races).
      let destExists = false;
      try {
        await sync.lstat(finalPath);
        destExists = true;
      } catch (err) {
        const kind = classifySyncError(err);
        if (kind === 'permission_denied') {
          throw new PixelMaintenanceError('permission_denied', { cause: err });
        }
        if (kind !== 'not_found') {
          throw new PixelMaintenanceError('transport_error', { cause: err });
        }
      }
      if (destExists) {
        throw new PixelMaintenanceError('file_already_exists');
      }

      tempCreated = true;
      const uploadStream = createChunkedUploadStream(payload, scopedSignal, (transferredBytes) => {
        options.onProgress?.({ phase: 'transferring', transferredBytes, totalBytes });
      });

      try {
        await sync.write({
          filename: tempPath,
          file: uploadStream,
          type: LinuxFileType.File,
          permission: 0o600,
        });
      } catch (err) {
        await sync.dispose().catch(() => {});
        if (isPixelMaintenanceError(err)) throw err;
        if (scopedSignal.aborted) throw scopedAbortError(scopedSignal, err);
        const kind = classifySyncError(err);
        if (kind === 'permission_denied')
          throw new PixelMaintenanceError('permission_denied', { cause: err });
        throw new PixelMaintenanceError('transport_error', { cause: err });
      }

      if (scopedSignal.aborted) {
        throw scopedAbortError(scopedSignal);
      }

      const tempStat = await sync.lstat(tempPath);
      if (tempStat.type === LinuxFileType.Link) {
        throw new PixelMaintenanceError('symlink_rejected');
      }
      if (tempStat.type !== LinuxFileType.File || tempStat.size !== BigInt(totalBytes)) {
        throw new PixelMaintenanceError('file_size_mismatch');
      }
    });

    // Phase 2: atomic non-overwriting publish via static stdin-fed script.
    options.onProgress?.({ phase: 'verifying', transferredBytes: totalBytes, totalBytes });
    const pubRes = await runBoundedCommand(session, PUBLISH_TEMP_FILE_STDIN_CMD, {
      signal: options.signal,
      timeoutMs: Math.min(timeoutMs, 5_000),
      maxStdoutBytes: 512,
      stdinText: `${tempName}\n${valid.name}\n`,
    });

    if (pubRes.stderrPermissionDenied) {
      throw new PixelMaintenanceError('permission_denied');
    }

    let pubState: string | null = null;
    for (const [k, v] of iterKeyValueLines(pubRes.stdout)) {
      if (k === 'pub' && pubState === null) pubState = v;
    }

    switch (pubState) {
      case 'ok':
        published = true;
        break;
      case 'exists':
        throw new PixelMaintenanceError('file_already_exists');
      case 'symlink':
      case 'root_bad':
        throw new PixelMaintenanceError('symlink_rejected');
      case 'bad_dst':
        throw new PixelMaintenanceError('invalid_file_name');
      case 'tmp_missing':
        throw new PixelMaintenanceError('transfer_incomplete');
      default:
        throw new PixelMaintenanceError('transfer_incomplete');
    }

    // Phase 3: verify final published file via lstat.
    const verifiedStat = await withScopedSync(session, options.signal, 5_000, async (sync) => {
      const st = await sync.lstat(finalPath);
      if (st.type === LinuxFileType.Link) {
        throw new PixelMaintenanceError('symlink_rejected');
      }
      if (st.type !== LinuxFileType.File || st.size !== BigInt(totalBytes)) {
        throw new PixelMaintenanceError('file_size_mismatch');
      }
      return st;
    });

    return {
      name: valid.name,
      path: finalPath,
      sizeBytes: totalBytes,
      mtimeMs: statMtimeMs(verifiedStat),
      verified: true,
      safety,
    };
  } finally {
    if (tempCreated && !published) {
      await cleanupOwnedTempFile(session, tempName);
    }
  }
}
