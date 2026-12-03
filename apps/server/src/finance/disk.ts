/**
 * Whether the disk under a folder is encrypted (docs/decisions/finance.md): Finance's settings show one plain note when
 * the archive's isn't, the bank link when the storage that holds its sealed credentials and the key that opens them
 * isn't or can't be told, and nothing is ever refused because of it. Best effort, read from the kernel's own files: the
 * mount that holds the folder, its block device (for a filesystem such as btrfs, which names no one device of its own,
 * the device it was mounted from), and whether that device (or one it is built on, such as LVM on LUKS) is a dm-crypt
 * device. Null when the box can't tell (a filesystem without one block device, a container, another system). Never
 * called inside a transaction; the answer is kept for an hour.
 */
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { dirname } from 'node:path';

export interface MountFacts {
  /** `major:minor` of the device the mount is on. */
  device: string;
  mountPoint: string;
  fsType: string;
  /** What it was mounted from (`/dev/mapper/…` for a disk). */
  source: string;
}

/** Undoes mountinfo's octal escapes (`\040` is a space). */
function unescapeOctal(field: string): string {
  return field.replace(/\\([0-7]{3})/g, (_, oct: string) => String.fromCharCode(Number.parseInt(oct, 8)));
}

/** The mount in `/proc/self/mountinfo` text that holds `path` (the longest mount point that contains it). */
export function mountFor(mountinfo: string, path: string): MountFacts | null {
  let best: MountFacts | null = null;
  for (const line of mountinfo.split('\n')) {
    const parts = line.split(' ');
    const dash = parts.indexOf('-');
    if (dash < 6 || parts.length < dash + 3) continue;
    const device = parts[2] ?? '';
    const mountPoint = unescapeOctal(parts[4] ?? '');
    const fsType = parts[dash + 1] ?? '';
    const source = unescapeOctal(parts[dash + 2] ?? '');
    const inside =
      path === mountPoint ||
      mountPoint === '/' ||
      path.startsWith(mountPoint.endsWith('/') ? mountPoint : `${mountPoint}/`);
    if (!inside) continue;
    // A later line for the same mount point is mounted over the earlier one.
    if (!best || mountPoint.length >= best.mountPoint.length) best = { device, mountPoint, fsType, source };
  }
  return best;
}

export type ReadText = (path: string) => Promise<string | null>;
export type ListDir = (path: string) => Promise<string[]>;

/**
 * Whether a block device (`major:minor`) is dm-crypt or sits on one: true, false, or null when it can't be told
 * (major 0 is a filesystem without one device of its own, such as btrfs or a network share).
 */
export async function deviceEncrypted(
  device: string,
  read: ReadText,
  list: ListDir,
): Promise<boolean | null> {
  if (!/^\d+:\d+$/.test(device) || device.startsWith('0:')) return null;
  const seen = new Set<string>();
  const walk = async (sysPath: string, depth: number): Promise<boolean | null> => {
    if (depth > 8 || seen.has(sysPath)) return false;
    seen.add(sysPath);
    const uuid = await read(`${sysPath}/dm/uuid`);
    if (uuid?.trim().startsWith('CRYPT-')) return true;
    const slaves = await list(`${sysPath}/slaves`);
    let unknown = false;
    for (const name of slaves) {
      const below = await walk(`/sys/class/block/${name}`, depth + 1);
      if (below === true) return true;
      if (below === null) unknown = true;
    }
    // A device the kernel doesn't describe can't be told about.
    if (uuid === null && slaves.length === 0 && (await read(`${sysPath}/dev`)) === null) return null;
    return unknown ? null : false;
  };
  return walk(`/sys/dev/block/${device}`, 0);
}

/** The `major:minor` of a block device file, as Linux packs it into `rdev`. */
export function majorMinor(rdev: bigint): string {
  const major = ((rdev >> 8n) & 0xfffn) | ((rdev >> 32n) & ~0xfffn);
  const minor = (rdev & 0xffn) | ((rdev >> 12n) & ~0xffn);
  return `${major}:${minor}`;
}

/** The device a mount stands on: its own, or for one without (btrfs), the block device it was mounted from. */
async function deviceOf(mount: MountFacts): Promise<string> {
  if (!mount.device.startsWith('0:') || !mount.source.startsWith('/dev/')) return mount.device;
  const facts = await stat(mount.source, { bigint: true }).catch(() => null);
  return facts?.isBlockDevice() ? majorMinor(facts.rdev) : mount.device;
}

const readText: ReadText = (path) => readFile(path, 'utf8').catch(() => null);
const listDir: ListDir = (path) => readdir(path).catch(() => []);

/** The nearest folder of `path` that exists, as its real path. */
async function existing(path: string): Promise<string | null> {
  let at = path;
  for (let i = 0; i < 64; i++) {
    const real = await realpath(at).catch(() => null);
    if (real) return real;
    const up = dirname(at);
    if (up === at) return null;
    at = up;
  }
  return null;
}

/** Whether the disk under `dir` is encrypted: true, false, or null when the box can't tell. */
export async function diskEncryptedAt(dir: string): Promise<boolean | null> {
  if (process.platform !== 'linux') return null;
  const at = await existing(dir);
  const info = await readText('/proc/self/mountinfo');
  if (!at || !info) return null;
  const mount = mountFor(info, at);
  if (!mount) return null;
  return deviceEncrypted(await deviceOf(mount), readText, listDir);
}

const KEEP_MS = 60 * 60 * 1000;
const cache = new Map<string, { at: number; value: Promise<boolean | null> }>();

/** `diskEncryptedAt`, kept for an hour per folder. */
export function diskEncrypted(dir: string, now = Date.now()): Promise<boolean | null> {
  const kept = cache.get(dir);
  if (kept && now - kept.at < KEEP_MS) return kept.value;
  const value = diskEncryptedAt(dir).catch(() => null);
  cache.set(dir, { at: now, value });
  return value;
}

/**
 * Whether every one of some folders is on an encrypted disk: false when one isn't, true only when each is known to be,
 * null otherwise (and for no folders at all).
 */
export async function allEncrypted(dirs: readonly string[], now = Date.now()): Promise<boolean | null> {
  if (dirs.length === 0) return null;
  const each = await Promise.all(dirs.map((d) => diskEncrypted(d, now)));
  if (each.includes(false)) return false;
  return each.every((e) => e === true) ? true : null;
}
