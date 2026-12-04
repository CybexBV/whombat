/**
 * Whether the disk under a folder is encrypted (docs/decisions/finance.md): Finance's settings show one plain note when
 * the archive's isn't, the bank link when the storage that holds its sealed credentials and the key that opens them
 * isn't or can't be told, and nothing is ever refused because of it. Best effort, read from the kernel's own files
 * under `/sys` (the server runs without the box's `/dev`): the mount that holds the folder, the block devices it stands
 * on (for btrfs, which names no device of its own, every member of the volume it was mounted from), and whether each is
 * a dm-crypt device or built only on them (such as LVM on LUKS). Encrypted only when every device under the folder is;
 * null when the box can't tell (devices it can't all find, a member missing, a container, another system), so the note
 * stays. Never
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

/** All of some answers: false when one is, true when each is, else null (and null for none). */
export function allOf(each: readonly (boolean | null)[]): boolean | null {
  if (each.includes(false)) return false;
  return each.length > 0 && each.every((e) => e === true) ? true : null;
}

/**
 * Whether a block device (`major:minor`) is dm-crypt or built only on dm-crypt devices: true, false, or null when it
 * can't be told (major 0 is a filesystem without one device of its own, such as btrfs or a network share). A device
 * built on several (LVM over two disks) is encrypted only when each of them is: data on the plain one is readable.
 */
export async function deviceEncrypted(
  device: string,
  read: ReadText,
  list: ListDir,
): Promise<boolean | null> {
  if (!/^\d+:\d+$/.test(device) || device.startsWith('0:')) return null;
  const known = new Map<string, Promise<boolean | null>>();
  const walk = (sysPath: string, depth: number): Promise<boolean | null> => {
    const kept = known.get(sysPath);
    if (kept) return kept;
    const answer = (async (): Promise<boolean | null> => {
      if (depth > 8) return null;
      const uuid = await read(`${sysPath}/dm/uuid`);
      if (uuid?.trim().startsWith('CRYPT-')) return true;
      const slaves = await list(`${sysPath}/slaves`);
      if (slaves.length > 0)
        return allOf(await Promise.all(slaves.map((name) => walk(`/sys/class/block/${name}`, depth + 1))));
      // A device the kernel doesn't describe can't be told about.
      if (uuid === null && (await read(`${sysPath}/dev`)) === null) return null;
      return false;
    })();
    known.set(sysPath, answer);
    return answer;
  };
  return walk(`/sys/dev/block/${device}`, 0);
}

const trimmed = (text: string | null) => text?.trim() || null;

/**
 * The `major:minor` of the block device a mount names as its source, read from `/sys/class/block`: by its device-mapper
 * name for `/dev/mapper/<name>`, by its own name for `/dev/<name>`. Null when `/sys` doesn't know it.
 */
async function sourceDevice(source: string, read: ReadText, list: ListDir): Promise<string | null> {
  if (source.startsWith('/dev/mapper/')) {
    const name = source.slice('/dev/mapper/'.length);
    for (const entry of await list('/sys/class/block')) {
      if (!entry.startsWith('dm-')) continue;
      if (trimmed(await read(`/sys/class/block/${entry}/dm/name`)) === name)
        return trimmed(await read(`/sys/class/block/${entry}/dev`));
    }
    return null;
  }
  const name = source.slice('/dev/'.length);
  if (!source.startsWith('/dev/') || name.includes('/') || name === '') return null;
  return trimmed(await read(`/sys/class/block/${name}/dev`));
}

/**
 * Every device of the btrfs volume one of whose devices is `device`, from `/sys/fs/btrfs/<volume>/devices`; null when
 * the volume or one of its devices can't be found, or when the kernel's own list of the volume's members
 * (`devinfo/<id>`, one per member) doesn't say each of them is there. `devices/` names only members that have a block
 * device: one that is missing (a degraded mirror) is in `devinfo/` alone, with `missing` set, and it may be the plain one.
 */
async function btrfsDevices(device: string, read: ReadText, list: ListDir): Promise<string[] | null> {
  for (const volume of await list('/sys/fs/btrfs')) {
    if (volume === 'features') continue;
    const names = await list(`/sys/fs/btrfs/${volume}/devices`);
    const devices = await Promise.all(names.map((n) => read(`/sys/class/block/${n}/dev`).then(trimmed)));
    if (!devices.includes(device)) continue;
    if (!devices.every((d) => d !== null)) return null;
    const members = await list(`/sys/fs/btrfs/${volume}/devinfo`);
    if (members.length !== names.length) return null;
    const missing = await Promise.all(
      members.map((id) => read(`/sys/fs/btrfs/${volume}/devinfo/${id}/missing`).then(trimmed)),
    );
    return missing.every((m) => m === '0') ? (devices as string[]) : null;
  }
  return null;
}

/**
 * The block devices (`major:minor`) a mount stands on: its own device, or for one without (btrfs) every device of the
 * volume it was mounted from. `devOf` finds a source `/sys` doesn't name by its file in `/dev`, where that is visible.
 * Null when they can't all be found.
 */
export async function mountDevices(
  mount: MountFacts,
  read: ReadText,
  list: ListDir,
  devOf: (path: string) => Promise<string | null> = async () => null,
): Promise<string[] | null> {
  if (!mount.device.startsWith('0:')) return [mount.device];
  if (!mount.source.startsWith('/dev/')) return null;
  const source = (await sourceDevice(mount.source, read, list)) ?? (await devOf(mount.source));
  if (!source) return null;
  // A btrfs volume may span several devices, and the mount names only one.
  return mount.fsType === 'btrfs' ? btrfsDevices(source, read, list) : [source];
}

/** Whether the devices a mount stands on are all encrypted (see the header). */
export async function mountEncrypted(
  mount: MountFacts,
  read: ReadText,
  list: ListDir,
  devOf?: (path: string) => Promise<string | null>,
): Promise<boolean | null> {
  const devices = await mountDevices(mount, read, list, devOf);
  if (!devices) return null;
  return allOf(await Promise.all(devices.map((d) => deviceEncrypted(d, read, list))));
}

/** The `major:minor` of a block device file, as Linux packs it into `rdev`. */
export function majorMinor(rdev: bigint): string {
  const major = ((rdev >> 8n) & 0xfffn) | ((rdev >> 32n) & ~0xfffn);
  const minor = (rdev & 0xffn) | ((rdev >> 12n) & ~0xffn);
  return `${major}:${minor}`;
}

/** A block device file's `major:minor`, where `/dev` is visible. */
async function statDevice(path: string): Promise<string | null> {
  const facts = await stat(path, { bigint: true }).catch(() => null);
  return facts?.isBlockDevice() ? majorMinor(facts.rdev) : null;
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
  return mountEncrypted(mount, readText, listDir, statDevice);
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
  return allOf(await Promise.all(dirs.map((d) => diskEncrypted(d, now))));
}
