/**
 * The files of a Home Assistant configuration that Bring in may open, and the one shape every file source (a GitHub
 * repository, an uploaded zip) gives them in. Only `configuration.yaml`, the YAML its `knx:` part includes and five
 * registries are ever read: never `secrets.yaml`, the login files, the database, SSH keys or anything else. Each source
 * checks this list itself before it reads a byte, and `guardedFiles` checks it again, so one slip doesn't open a file.
 */
import { posix } from 'node:path';

/** A file of the configuration: its bytes, not there, or bigger than Bring in reads. */
export type HaConfigFile = { kind: 'file'; bytes: Uint8Array } | { kind: 'missing' } | { kind: 'too_big' };

/** A Home Assistant configuration, by paths relative to the folder that holds its `configuration.yaml`. */
export interface HaConfigFiles {
  read(path: string): Promise<HaConfigFile>;
  /** Every file under `dir` (`''` is the configuration's own folder), at any depth, by full relative path; null when there is no such folder. */
  list(dir: string): Promise<string[] | null>;
}

export const CONFIGURATION_YAML = 'configuration.yaml';

export const REGISTRY_FILES = {
  areas: '.storage/core.area_registry',
  floors: '.storage/core.floor_registry',
  devices: '.storage/core.device_registry',
  entities: '.storage/core.entity_registry',
  configEntries: '.storage/core.config_entries',
} as const;

const REGISTRY_PATHS: ReadonlySet<string> = new Set(Object.values(REGISTRY_FILES));

/** Biggest YAML file Bring in reads; a KNX configuration is a few hundred kilobytes at most. */
export const YAML_MAX_BYTES = 1024 * 1024;
/** Biggest registry file Bring in reads (a large home's entity registry is a few megabytes). */
export const REGISTRY_MAX_BYTES = 32 * 1024 * 1024;
/** All files of one Bring in together. */
export const TOTAL_MAX_BYTES = 192 * 1024 * 1024;

/**
 * A relative path with nothing that could step outside the folder it is relative to: no absolute path, drive letter,
 * backslash, NUL, empty, `.` or `..` segment.
 */
export function isSafeRelativePath(path: string): boolean {
  if (path.length === 0 || path.length > 1024) return false;
  if (path.includes('\0') || path.includes('\\')) return false;
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) return false;
  return path.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}

/** A YAML file `configuration.yaml`'s `knx:` part may include: no dotfile or dot folder (so nothing in `.storage`), no secrets, no SSH keys. */
export function isAllowedYamlPath(path: string): boolean {
  if (!isSafeRelativePath(path)) return false;
  const segments = path.split('/');
  if (segments.some((seg) => seg.startsWith('.') || seg.toLowerCase() === 'ssh_keys')) return false;
  const base = (segments.at(-1) ?? '').toLowerCase();
  if (base === 'secrets.yaml' || base === 'secrets.yml') return false;
  return base.endsWith('.yaml') || base.endsWith('.yml');
}

export function isRegistryPath(path: string): boolean {
  return REGISTRY_PATHS.has(path);
}

/** Whether Bring in may open this file of the configuration at all. */
export function isAllowedConfigPath(path: string): boolean {
  return isRegistryPath(path) || isAllowedYamlPath(path);
}

/** The most Bring in reads of this file. */
export function maxBytesFor(path: string): number {
  return isRegistryPath(path) ? REGISTRY_MAX_BYTES : YAML_MAX_BYTES;
}

/**
 * The folder that holds the configuration in a repository or zip: the one of the shallowest `configuration.yaml`
 * (`''` at the top, else `'dir/'`), the first by name when two are as shallow; null when there is none.
 */
export function findConfigRoot(paths: Iterable<string>): string | null {
  let best: { prefix: string; depth: number } | null = null;
  for (const path of paths) {
    if (!isSafeRelativePath(path)) continue;
    const segments = path.split('/');
    if (segments.at(-1) !== CONFIGURATION_YAML) continue;
    if (segments.slice(0, -1).some((seg) => seg.startsWith('.'))) continue;
    const prefix = segments.slice(0, -1).join('/');
    const candidate = { prefix: prefix === '' ? '' : `${prefix}/`, depth: segments.length };
    if (
      !best ||
      candidate.depth < best.depth ||
      (candidate.depth === best.depth && candidate.prefix < best.prefix)
    )
      best = candidate;
  }
  return best ? best.prefix : null;
}

/** The files under `dir` among `paths` (all relative to the configuration's folder), at any depth. */
export function filesUnder(paths: Iterable<string>, dir: string): string[] | null {
  const prefix = dir === '' ? '' : `${dir}/`;
  const found: string[] = [];
  for (const path of paths) if (path.startsWith(prefix) && path.length > prefix.length) found.push(path);
  return found.length > 0 ? found.sort() : null;
}

/** Joins an include's argument to the folder of the file it is in; null when it would leave the configuration. */
export function resolveInclude(fromFile: string, target: string): string | null {
  const arg = target.trim();
  if (arg === '' || arg.includes('\0') || arg.includes('\\') || arg.startsWith('/') || /^[A-Za-z]:/.test(arg))
    return null;
  const joined = posix.normalize(posix.join(posix.dirname(fromFile), arg)).replace(/\/+$/, '');
  if (joined === '.' || joined === '') return '';
  if (joined === '..' || joined.startsWith('../')) return null;
  return isSafeRelativePath(joined) ? joined : null;
}

/** The same files, with the allow-list checked again before every read and on every listing. */
export function guardedFiles(files: HaConfigFiles): HaConfigFiles {
  return {
    async read(path) {
      if (!isAllowedConfigPath(path)) return { kind: 'missing' };
      const file = await files.read(path);
      if (file.kind === 'file' && file.bytes.byteLength > maxBytesFor(path)) return { kind: 'too_big' };
      return file;
    },
    async list(dir) {
      if (dir !== '' && !isSafeRelativePath(dir)) return null;
      const listed = await files.list(dir);
      if (!listed) return null;
      const prefix = dir === '' ? '' : `${dir}/`;
      return listed.filter((path) => path.startsWith(prefix) && isAllowedYamlPath(path)).sort();
    },
  };
}
