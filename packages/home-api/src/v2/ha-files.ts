/**
 * Home API 2.19: Bring in reads Home Assistant's folder through the person's own Whombat (docs/decisions/home.md
 * HOM-275).
 *
 * The Home box's own Home Assistant connection shows Bring in what Home Assistant tells an administrator: no YAML, and of
 * the people's own settings only those of the user it signs in as. Home Assistant's folder holds more: the dashboard
 * each user opens first (`.storage/frontend.user_data_<user>`), so each person starts on their own, and the covers,
 * switches and groups set up in YAML, so Home knows which switch opens a gate or a door. A Whombat whose Vault holds an
 * SSH server at a Home Assistant's address reads that folder for its owner:
 *
 * - `ha.candidates` says so on that Home Assistant (`HaCandidate.files`), tested as it is asked: the Whombat signs in
 *   with the server's own key, only when the server shows the host key the owner trusted, and finds Home Assistant's
 *   folder there (a `configuration.yaml` beside a `.storage`, whose place in `.storage/core.config` is that Home
 *   Assistant's when it keeps one there). A Home Assistant the Whombat has no such server for has `files: null`.
 * - The person's app then has the Whombat read it (Whombat's session export `homeBox.haFiles`): a zip of only what
 *   Bring in opens (`haFolderFileAllowed`): `configuration.yaml`, the YAML files it includes in the parts Bring in
 *   reads and the `.storage` files named here. Never `secrets.yaml`, the login files (`.storage/auth*`), the database, SSH keys or anything else. The
 *   Whombat only reads, and keeps nothing of it.
 * - The app gives the zip to the Home box's Bring in as it would give a zip the person made (`import.preview` from
 *   `{kind: 'zip'}`). The Whombat and the Home box still never talk to each other.
 *
 * `files` is absent from an older Whombat's answer, and the Whombat leaves it out for an asker below 2.19.
 */
import { z } from 'zod';
import { Name, Timestamp } from '../common.js';

/** The minor of major 2 whose `ha.candidates` says whether the Whombat reads that Home Assistant's folder too. */
export const HOME_HA_FILES_MINOR = 19;

/**
 * Why the Whombat can't read the folder now: the server doesn't answer (or the Whombat may not reach it), it refused
 * the key, it showed another host key than the trusted one (or none is trusted yet), or Home Assistant's folder isn't
 * there.
 */
export const HaFilesProblem = z.enum(['unreachable', 'refused', 'host_key', 'no_folder']);
export type HaFilesProblem = z.infer<typeof HaFilesProblem>;

/**
 * Whether the Whombat reads this Home Assistant's folder, by the SSH server it would use (`server`, its name in the
 * Vault), as it went just now.
 */
export const HaFiles = z.discriminatedUnion('state', [
  z.object({ state: z.literal('ready'), server: Name, checked: Timestamp }),
  z.object({ state: z.literal('cant_read'), server: Name, checked: Timestamp, problem: HaFilesProblem }),
]);
export type HaFiles = z.infer<typeof HaFiles>;

/* What the Whombat reads ----------------------------------------------------------------------------------------- */

/** The folder's own settings file, where every other YAML file is included from. */
export const HA_FOLDER_CONFIGURATION = 'configuration.yaml';

/**
 * The `.storage` files Bring in reads by name: the registries, the home's place, people and their phones, the
 * dashboards and which one opens first for everyone.
 */
export const HA_FOLDER_STORAGE_FILES = [
  '.storage/core.area_registry',
  '.storage/core.floor_registry',
  '.storage/core.device_registry',
  '.storage/core.entity_registry',
  '.storage/core.config_entries',
  '.storage/core.config',
  '.storage/person',
  '.storage/lovelace',
  '.storage/lovelace_dashboards',
  '.storage/frontend.system_data',
] as const;

/** One dashboard's layout (`lovelace.<dashboard id>`), never a backup copy with more dots in its name. */
const LOVELACE_DASHBOARD = /^\.storage\/lovelace\.[A-Za-z0-9_-]{1,64}$/;
/** A user's own frontend settings, of which Bring in reads only the dashboard they open first. */
const FRONTEND_USER_DATA = /^\.storage\/frontend\.user_data_[0-9a-f]{32}$/;

/** The most bytes of one YAML file Bring in reads. */
export const HA_FOLDER_YAML_MAX_BYTES = 1024 * 1024;
/** The most bytes of one `.storage` file Bring in reads (a large home's entity registry is a few megabytes). */
export const HA_FOLDER_STORAGE_MAX_BYTES = 32 * 1024 * 1024;
/** The most bytes of all files of one read together, before the zip packs them. */
export const HA_FOLDER_TOTAL_MAX_BYTES = 64 * 1024 * 1024;
/** The most files of one read. */
export const HA_FOLDER_FILES_MAX = 2000;

/** A path relative to the folder with nothing that could step out of it: no absolute path, `..`, `.`, empty segment, backslash or control character. */
export function haFolderPathSafe(path: string): boolean {
  if (path.length === 0 || path.length > 1024) return false;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this refuses
  if (/[\u0000-\u001f\u007f\\]/.test(path)) return false;
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) return false;
  return path.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}

/**
 * A YAML file of the folder the Whombat may read when `configuration.yaml` includes it: `.yaml` or `.yml`, not in a
 * dot folder or named with a dot first (so nothing in `.storage`), not `secrets.yaml`, not under `ssh_keys`.
 */
export function haFolderYamlAllowed(path: string): boolean {
  if (!haFolderPathSafe(path)) return false;
  const segments = path.split('/');
  if (segments.some((seg) => seg.startsWith('.') || seg.toLowerCase() === 'ssh_keys')) return false;
  const base = (segments.at(-1) ?? '').toLowerCase();
  if (base === 'secrets.yaml' || base === 'secrets.yml') return false;
  return base.endsWith('.yaml') || base.endsWith('.yml');
}

/** A `.storage` file the Whombat may read: one named in `HA_FOLDER_STORAGE_FILES`, a dashboard's or a user's frontend settings. */
export function haFolderStorageAllowed(path: string): boolean {
  return (
    (HA_FOLDER_STORAGE_FILES as readonly string[]).includes(path) ||
    LOVELACE_DASHBOARD.test(path) ||
    FRONTEND_USER_DATA.test(path)
  );
}

/** Whether a file of the folder may be in the zip at all. */
export function haFolderFileAllowed(path: string): boolean {
  return haFolderStorageAllowed(path) || haFolderYamlAllowed(path);
}

/** The most bytes the Whombat reads of this file. */
export function haFolderMaxBytes(path: string): number {
  return haFolderStorageAllowed(path) ? HA_FOLDER_STORAGE_MAX_BYTES : HA_FOLDER_YAML_MAX_BYTES;
}
