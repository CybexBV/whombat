/**
 * The hub's records in the skills folder, written as Hermes 1.0.2 writes them so older releases and Digger read them
 * the same: the lock (`.hub/lock.json`: where each hub skill came from, its trust, scan and content hash), the audit log
 * (`.hub/audit.log`, one line per install, block and uninstall) and the usage record (`.usage.json`, which says a skill
 * was installed, not written by the agent). Each file is written beside itself and renamed over, never half-written.
 */
import { randomBytes } from 'node:crypto';
import { appendFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { normalizeLockInstallPath, pyIsoNow, validateSkillName } from './skill-hub-models';

export const HUB_DIR = '.hub';
const LOCK_FILE = 'lock.json';
const AUDIT_FILE = 'audit.log';
const USAGE_FILE = '.usage.json';

export interface HubLock {
  version?: unknown;
  installed: Record<string, Record<string, unknown>>;
  [key: string]: unknown;
}

const lockPath = (shared: string) => join(shared, HUB_DIR, LOCK_FILE);

/** Only a missing lock means a new library. An unreadable lock might be the only copy of install history. */
export async function readLock(shared: string): Promise<HubLock> {
  let text: string;
  try {
    text = await readFile(lockPath(shared), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { version: 1, installed: {} };
    throw err;
  }
  const lock = JSON.parse(text.replace(/^\uFEFF/, '')) as HubLock;
  if (!lock?.installed || typeof lock.installed !== 'object' || Array.isArray(lock.installed))
    throw new Error('Could not read the skill install history.');
  return lock;
}

/** One installed entry with its name. */
export function installedEntry(
  lock: HubLock,
  name: string,
): (Record<string, unknown> & { name: string }) | null {
  const entry = Object.hasOwn(lock.installed, name) ? lock.installed[name] : undefined;
  return entry && typeof entry === 'object' ? { name, ...entry } : null;
}

/** Writes text beside a file and renames it over (keeping the file's mode). */
async function writeAtomic(path: string, text: string, fallbackMode = 0o644): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const mode = (await stat(path).catch(() => null))?.mode;
  const tmp = join(dirname(path), `.${randomBytes(6).toString('hex')}.tmp`);
  try {
    await writeFile(tmp, text, { mode: mode !== undefined ? mode & 0o777 : fallbackMode });
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

/** Python's `json.dumps(…, indent=2)`; keys sorted at every level when `sortKeys`. */
function pyJson(data: unknown, sortKeys = false): string {
  const sorted = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(sorted);
    if (v && typeof v === 'object')
      return Object.fromEntries(
        Object.keys(v as object)
          .sort()
          .map((k) => [k, sorted((v as Record<string, unknown>)[k])]),
      );
    return v;
  };
  return JSON.stringify(sortKeys ? sorted(data) : data, null, 2);
}

/** Re-reads the lock, changes it and writes it back (only when `mutate` says it changed). */
export async function updateLock(shared: string, mutate: (lock: HubLock) => boolean): Promise<void> {
  const lock = await readLock(shared);
  if (mutate(lock)) await writeAtomic(lockPath(shared), `${pyJson(lock)}\n`);
}

export interface InstallRecord {
  name: string;
  source: string;
  identifier: string;
  trustLevel: string;
  scanVerdict: string;
  contentHash: string;
  installPath: string;
  files: string[];
  metadata: Record<string, unknown>;
  scanProvenance: Record<string, unknown>;
}

/** Records an install or an update (`HubLockFile.record_install`: both times are now, as Hermes writes them). */
export async function recordInstall(shared: string, r: InstallRecord): Promise<void> {
  const name = validateSkillName(r.name);
  const installPath = normalizeLockInstallPath(r.installPath, name);
  const now = pyIsoNow();
  await updateLock(shared, (lock) => {
    lock.version ??= 1;
    lock.installed[name] = {
      source: r.source,
      identifier: r.identifier,
      trust_level: r.trustLevel,
      scan_verdict: r.scanVerdict,
      content_hash: r.contentHash,
      install_path: installPath,
      files: r.files,
      metadata: r.metadata,
      scan_provenance: r.scanProvenance,
      installed_at: now,
      updated_at: now,
    };
    return true;
  });
}

export async function recordUninstall(shared: string, name: string): Promise<void> {
  await updateLock(shared, (lock) => {
    delete lock.installed[name];
    return true;
  });
}

/** One audit line (`append_audit_log`), best effort. */
export async function appendAudit(
  shared: string,
  action: string,
  name: string,
  source: string,
  trust: string,
  verdict: string,
  extra = '',
): Promise<void> {
  const stamp = `${new Date().toISOString().slice(0, 19)}Z`;
  const parts = [stamp, action, name, `${source}:${trust}`, verdict, ...(extra ? [extra] : [])];
  try {
    await mkdir(join(shared, HUB_DIR), { recursive: true });
    await appendFile(join(shared, HUB_DIR, AUDIT_FILE), `${parts.join(' ')}\n`, 'utf8');
  } catch {
    // The log is a record, never a reason for a step to fail.
  }
}

/**
 * Marks a skill as installed from the hub in the usage record (`skill_usage.record_installed`), best effort; an
 * unreadable record is left as it is.
 */
export async function recordInstalledUsage(shared: string, name: string): Promise<void> {
  const path = join(shared, USAGE_FILE);
  let data: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    data = parsed as Record<string, unknown>;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') return;
  }
  const now = pyIsoNow();
  const existing = data[name];
  const rec: Record<string, unknown> =
    existing && typeof existing === 'object' && !Array.isArray(existing)
      ? (existing as Record<string, unknown>)
      : {
          created_by: null,
          use_count: 0,
          view_count: 0,
          last_used_at: null,
          last_viewed_at: null,
          patch_count: 0,
          patch_generation: 0,
          last_reused_patch_generation: 0,
          last_patched_at: null,
          created_at: now,
          state: 'active',
          pinned: false,
          archived_at: null,
          first_seen_at: null,
        };
  Object.assign(rec, { created_by: 'installed', state: 'active', archived_at: null });
  data[name] = rec;
  await writeAtomic(path, pyJson(data, true)).catch(() => {});
}
