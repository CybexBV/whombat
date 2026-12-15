/**
 * Home Assistant's folder, read over the Whombat's own SSH key for Home's Bring in (docs/decisions/home.md HOM-275;
 * Home API 2.19 `ha-files.ts`, session minor 138). For the Whombat's owner only, and only from a Vault SSH server of
 * theirs whose address is the Home Assistant's and whose host key they trusted.
 *
 * - **Which server**: the owner's own `ssh` entries in their burrows, each server whose host is the Home Assistant
 *   connection's host or resolves to one of its addresses; trusted ones first. A server without a trusted key is never
 *   signed in to (`host_key`).
 * - **Which folder**: the one Home Assistant names (`get_config`'s `config_dir`), the usual places of Home Assistant OS,
 *   Supervised, Container and Core installs, and the `/config` of a running Home Assistant container; each must hold a
 *   `configuration.yaml` beside a `.storage`. When Home Assistant keeps its place in `.storage/core.config`, the folder
 *   whose place is the one it says, so a second Home Assistant on the same machine is never read for the first.
 * - **What**: only what Home's Bring in opens (`haFolderFileAllowed`): `configuration.yaml`, the YAML files it includes
 *   (`!include`, `!include_dir_*`), followed from file to file, and the `.storage` files Home API names, of
 *   `core.config_entries` only what Bring in reads (never an integration's logins or tokens). Never `secrets.yaml`, the
 *   login files, the database, SSH keys, anything in a dot folder but those `.storage` files, a path that steps out of
 *   the folder, or a link that leads out of it; a file that holds the Vault key itself is left out. Each file up to its
 *   limit, all of them up to `HA_FOLDER_TOTAL_MAX_BYTES` and `HA_FOLDER_FILES_MAX`, within `HA_FOLDER_READ_MS`.
 * - **How**: fixed POSIX shell commands without a PTY (`[ -f ]`, `readlink -f`, `find`, `head -c`), every path
 *   single-quoted, so it works where SFTP is off (Home Assistant's own SSH add-ons); nothing is written on the server.
 *   `docker ps` and `docker inspect` only list containers and read where their `/config` is.
 * - **What stays**: nothing. The files go into a zip in memory, the zip to the owner's app, and the log says only how
 *   many files and bytes.
 */
import { posix } from 'node:path';
import {
  HA_FOLDER_CONFIGURATION,
  HA_FOLDER_FILES_MAX,
  HA_FOLDER_TOTAL_MAX_BYTES,
  type HaFiles,
  type HaFilesProblem,
  haFolderFileAllowed,
  haFolderMaxBytes,
  haFolderPathSafe,
  haFolderStorageAllowed,
  haFolderYamlAllowed,
} from '@whombat/home-api/v2';
import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import { Zip, ZipDeflate } from 'fflate';
import type { Client, ClientChannel } from 'ssh2';
import { vaultEntries, vaultSshServers } from '../db/schema/index';
import type { Services } from '../services';
import { callDeadlineMs } from '../vault/net';
import { openSsh, resolveSshHost, SshFailure } from '../vault/ssh';
import { pinOf, targetOf } from '../vault/ssh-check';
import { holdsSshKey, type SshKeyForms, sshKeyForms } from '../vault/ssh-keys';
import { type VaultEntryRow, type VaultSshServerRow, vaultSecretAad } from '../vault/store';

/* The machine Home Assistant runs on ------------------------------------------------------------------------------ */

/** What the reader needs of the machine Home Assistant runs on (over SSH in production, a fake in tests). */
export interface HaFolderHost {
  /** Of `candidates` (absolute folders), those that hold a `configuration.yaml` beside a `.storage`, in that order. */
  findFolders(candidates: readonly string[]): Promise<string[]>;
  /** The `/config` folders of running containers whose image is Home Assistant's (absolute; none without Docker). */
  containerFolders(): Promise<string[]>;
  /**
   * The plain files under the folder `rel` of `root`, at most `depth` folders deep, by path relative to `rel`; [] when
   * there is none, or when `rel` is a link that leaves `root`. Links in it aren't followed.
   */
  list(root: string, rel: string, depth: number): Promise<string[]>;
  /**
   * The bytes of the file `rel` of `root`; `too_big` past `max`, null when it isn't there, isn't a plain file, can't be
   * read, or is a link that leaves `root`.
   */
  read(root: string, rel: string, max: number): Promise<Uint8Array | 'too_big' | null>;
}

/** Where Home Assistant's folder usually is, besides where it says it is: OS and Supervised, Container, Core. */
export const HA_FOLDER_PLACES = [
  '/homeassistant',
  '/config',
  '/usr/share/hassio/homeassistant',
  '/opt/homeassistant/config',
  '/opt/homeassistant',
  '/srv/homeassistant/config',
  '/srv/homeassistant',
  '/root/homeassistant',
  '/root/.homeassistant',
  '/home/homeassistant/.homeassistant',
  '/var/lib/homeassistant',
] as const;

/** An absolute folder the commands may name: no `..`, `.` or empty segment past the root, no control character. */
export function safeAbsoluteFolder(path: string): boolean {
  if (!path.startsWith('/') || path.length > 512) return false;
  const rest = path.replace(/\/+$/, '').slice(1);
  return rest === '' ? false : haFolderPathSafe(rest);
}

/** A POSIX shell word for `text`, single-quoted: nothing in it is expanded. */
export function shellWord(text: string): string {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

/** One command's output, up to `max` bytes (`over` past it, the channel closed then). */
interface ExecResult {
  code: number | null;
  out: Buffer;
  over: boolean;
}

/** What the login shell is asked to run: `sh`, reading its command from stdin. */
export const SH = 'exec /bin/sh -s';

/** Runs one command on an exec channel without a PTY, collecting stdout; stderr is dropped. */
function execCollect(client: Client, command: string, max: number, timeoutMs: number): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    let done = false;
    const fail = (reason: 'timeout' | 'unreachable') => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      client.removeListener('close', ended);
      reject(new SshFailure(reason));
    };
    const timer = setTimeout(() => {
      client.end();
      fail('timeout');
    }, timeoutMs);
    // A connection that ends before the command answers fails it now, not at its timer.
    const ended = () => fail('unreachable');
    client.once('close', ended);
    const settle = (result: ExecResult) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      client.removeListener('close', ended);
      resolve(result);
    };
    try {
      // The account's login shell (zsh, fish, csh…) reads only `exec /bin/sh -s`; `sh` reads the command from stdin,
      // so no other shell ever parses a name in it.
      client.exec(SH, {}, (err, stream: ClientChannel) => {
        if (err) {
          fail('unreachable');
          return;
        }
        if (done) {
          stream.close();
          return;
        }
        const parts: Buffer[] = [];
        let size = 0;
        let over = false;
        let code: number | null = null;
        stream.on('data', (chunk: Buffer) => {
          if (over) return;
          size += chunk.length;
          if (size > max) {
            // Past the most it reads: answered at once with what came within it, and the channel closed.
            over = true;
            const within = Buffer.concat(parts);
            parts.length = 0;
            settle({ code: null, out: within, over: true });
            stream.close();
            return;
          }
          parts.push(chunk);
        });
        stream.stderr.on('data', () => undefined);
        stream.on('exit', (exit: number | null) => {
          if (typeof exit === 'number') code = exit;
        });
        stream.on('error', () => undefined);
        stream.on('close', () => settle({ code, out: Buffer.concat(parts), over }));
        // In a group without stdin, so nothing it runs reads the rest of the script.
        stream.end(`{ ${command}; } </dev/null\n`);
      });
    } catch {
      // The connection ended already: `exec` throws at once.
      fail('unreachable');
    }
  });
}

/** The most bytes a listing or the folder search answers. */
const LIST_MAX_BYTES = 1024 * 1024;
/** How long one command may take. */
const EXEC_MS = 20_000;
/** A container's image that is Home Assistant's (`ghcr.io/home-assistant/home-assistant:stable`, `homeassistant/…`). */
const HA_IMAGE = /(?:^|[/:])home-?assistant(?:[/:@]|$)/i;

/**
 * Shell that sets `$r` to the folder `root` really is and `$p` to what `rel` in it really is (`readlink -f`, links
 * resolved), and goes on only when `$p` is `rel` in `$r` itself: no link in the folder is followed, so none takes a
 * read or a listing out of it or to a file under another name (`secrets.yaml`, `.storage/core.config_entries`
 * unscrubbed). The folder itself may be a link.
 */
function inside(root: string, rel: string, then: string): string {
  return `r=$(readlink -f -- ${shellWord(root)}) && p=$(readlink -f -- ${shellWord(`${root}/${rel}`)}) && if [ "$p" = "$r"/${shellWord(rel)} ]; then ${then}; else exit 3; fi`;
}

/**
 * The machine behind an open SSH connection, through fixed shell commands. Each command within `execMs`, and none past
 * `until` (a time in ms); with `until`, a file's read may take all the time left to it.
 */
export function sshFolderHost(
  client: Client,
  options: { docker?: boolean; execMs?: number; until?: number } = {},
): HaFolderHost {
  const execMs = options.execMs ?? EXEC_MS;
  const { until } = options;
  const ms = (file = false) => {
    if (until === undefined) return execMs;
    const left = Math.max(1, until - Date.now());
    return file ? left : Math.min(execMs, left);
  };
  /** An answer's whole lines: when it was cut at its most, the last, cut short, is dropped. */
  const lines = (res: ExecResult) => {
    const text = res.out.toString('utf8');
    return (res.over ? text.slice(0, text.lastIndexOf('\n') + 1) : text)
      .split('\n')
      .filter((l) => l.length > 0);
  };
  const relOk = (root: string, rel: string) => safeAbsoluteFolder(root) && haFolderPathSafe(rel);
  return {
    async findFolders(candidates) {
      const safe = [...new Set(candidates.map((c) => c.replace(/\/+$/, '')))].filter(safeAbsoluteFolder);
      if (safe.length === 0) return [];
      const command = `for d in ${safe.map(shellWord).join(' ')}; do if [ -f "$d/configuration.yaml" ] && [ ! -L "$d/configuration.yaml" ] && [ -r "$d/configuration.yaml" ] && [ -d "$d/.storage" ] && [ ! -L "$d/.storage" ] && [ -r "$d/.storage" ] && [ -x "$d/.storage" ]; then printf '%s\\n' "$d"; fi; done`;
      const res = await execCollect(client, command, LIST_MAX_BYTES, ms());
      const found = new Set(lines(res));
      // Only folders it was asked about: anything else a login script printed is not an answer.
      return safe.filter((d) => found.has(d));
    },
    async containerFolders() {
      if (options.docker === false) return [];
      // A tab between the image and the folder: a folder's name may hold a space.
      const format = `{{.Config.Image}}\t{{range .Mounts}}{{if eq .Destination "/config"}}{{.Source}}{{end}}{{end}}`;
      const command = `if command -v docker >/dev/null 2>&1; then docker ps -q 2>/dev/null | xargs docker inspect --format ${shellWord(format)} 2>/dev/null; fi; true`;
      const res = await execCollect(client, command, LIST_MAX_BYTES, ms());
      const out: string[] = [];
      for (const line of lines(res)) {
        const tab = line.indexOf('\t');
        if (tab < 0) continue;
        const image = line.slice(0, tab);
        const source = line.slice(tab + 1);
        if (HA_IMAGE.test(image) && safeAbsoluteFolder(source)) out.push(source);
      }
      return out;
    },
    async list(root, rel, depth) {
      if (!relOk(root, rel)) return [];
      // `find .` in the folder as it really is: paths come back relative, and links in it aren't followed.
      const levels = Math.max(1, Math.min(depth, 16));
      const command = inside(root, rel, `cd -- "$p" && find . -maxdepth ${levels} -type f 2>/dev/null`);
      const res = await execCollect(client, command, LIST_MAX_BYTES, ms());
      const out: string[] = [];
      for (const line of lines(res)) {
        if (!line.startsWith('./')) continue;
        const name = line.slice(2);
        if (haFolderPathSafe(name)) out.push(name);
      }
      return out.sort();
    },
    async read(root, rel, max) {
      if (!relOk(root, rel)) return null;
      const command = inside(root, rel, `[ -f "$p" ] && exec head -c ${max + 1} -- "$p"`);
      const res = await execCollect(client, command, max + 1, ms(true));
      if (res.over || res.out.length > max) return 'too_big';
      if (res.code !== 0) return null;
      return new Uint8Array(res.out);
    },
  };
}

/* Which folder ---------------------------------------------------------------------------------------------------- */

/** Where Home Assistant says its home is (`get_config`), when it keeps that in `.storage/core.config`. */
export interface HaPlaceHint {
  name: string | null;
  latitude: number | null;
  longitude: number | null;
  timeZone: string | null;
}

/** What Home Assistant said of itself: its folder and its home's place, as far as it said. */
export interface HaHint {
  configDir: string | null;
  place: HaPlaceHint | null;
}

export const NO_HA_HINT: HaHint = { configDir: null, place: null };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** The place a `.storage/core.config` file names, or null. */
export function placeOfCoreConfig(bytes: Uint8Array): HaPlaceHint | null {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    const data = isRecord(parsed) && isRecord(parsed.data) ? parsed.data : null;
    if (!data) return null;
    return {
      name: typeof data.location_name === 'string' ? data.location_name : null,
      latitude: typeof data.latitude === 'number' ? data.latitude : null,
      longitude: typeof data.longitude === 'number' ? data.longitude : null,
      timeZone: typeof data.time_zone === 'string' ? data.time_zone : null,
    };
  } catch {
    return null;
  }
}

/** Whether a place has a spot set: both its coordinates, and not Home Assistant's unset 0, 0. */
const spotted = (p: HaPlaceHint) =>
  p.latitude !== null && p.longitude !== null && !(p.latitude === 0 && p.longitude === 0);

/**
 * Whether a folder's place is the one Home Assistant says: the same time zone, and the same spot; only where one of
 * them has no spot set, the same name (many keep Home Assistant's own "Home").
 */
export function samePlace(a: HaPlaceHint, b: HaPlaceHint): boolean {
  if (a.timeZone !== b.timeZone) return false;
  if (spotted(a) && spotted(b))
    return (
      Math.abs((a.latitude as number) - (b.latitude as number)) < 1e-4 &&
      Math.abs((a.longitude as number) - (b.longitude as number)) < 1e-4
    );
  return a.name !== null && a.name === b.name;
}

/**
 * Home Assistant's own folder on the machine: of where it says it is, the usual places and its container's `/config`,
 * one that holds its settings. When Home Assistant keeps its place in `.storage/core.config` (and says it), the folder
 * whose place is that one; a folder with another place is another Home Assistant's and never read. Null when none is.
 */
export async function findHaFolder(host: HaFolderHost, hint: HaHint): Promise<string | null> {
  const place = hint.place;
  /** Of `folders`, the one whose place is Home Assistant's, and the first whose place isn't known. */
  const pick = async (folders: readonly string[]) => {
    let unsure: string | null = null;
    for (const folder of folders) {
      if (!place) return { match: folder, unsure };
      const bytes = await host.read(folder, '.storage/core.config', 64 * 1024);
      const there = bytes instanceof Uint8Array ? placeOfCoreConfig(bytes) : null;
      if (!there) unsure ??= folder;
      else if (samePlace(there, place)) return { match: folder, unsure };
    }
    return { match: null, unsure };
  };
  const said = hint.configDir && safeAbsoluteFolder(hint.configDir) ? [hint.configDir] : [];
  const places = await host.findFolders([...said, ...HA_FOLDER_PLACES]);
  const inPlace = await pick(places);
  if (inPlace.match) return inPlace.match;
  // None in a usual place matches: a running container's own `/config` may, before a folder whose place isn't known.
  const containers = (await host.containerFolders()).filter((c) => !places.includes(c));
  const inContainer = containers.length > 0 ? await pick(await host.findFolders(containers)) : null;
  return inContainer?.match ?? inPlace.unsure ?? inContainer?.unsure ?? null;
}

/* What it reads --------------------------------------------------------------------------------------------------- */

type IncludeTag =
  | 'include'
  | 'include_dir_list'
  | 'include_dir_named'
  | 'include_dir_merge_list'
  | 'include_dir_merge_named';

const INCLUDE_RE =
  /!(include(?:_dir_(?:list|named|merge_list|merge_named))?)[ \t]+(?:'([^'\n]*)'|"([^"\n]*)"|([^\s#,\]}]+))/g;

/**
 * Where a YAML file sits in what Bring in reads: `configuration.yaml`; `homeassistant:` in a file of its own (`core`);
 * packages by name (`packages`); one package; or inside a part Bring in reads (`section`), where every include is read.
 */
export type YamlPlace = 'configuration' | 'core' | 'packages' | 'package' | 'section';

/** The parts of the configuration Bring in reads, each a domain (`automation`) or a domain and a label (`automation ui`). */
const BRING_IN_SECTIONS: ReadonlySet<string> = new Set([
  'automation',
  'binary_sensor',
  'cover',
  'group',
  'knx',
  'light',
  'modbus',
  'notify',
  'scene',
  'script',
  'switch',
  'template',
  'zone',
]);

const bringInSection = (key: string | undefined) =>
  key !== undefined && BRING_IN_SECTIONS.has(key.split(' ')[0] ?? key);

/**
 * Where an include brings its files, by the keys it is under (`path`) in a file at `place`; null when Bring in doesn't
 * read that part (`http:`, `mqtt:`, `recorder:`…), so a password written there in place never leaves the machine.
 */
function includedPlace(place: YamlPlace, path: readonly string[], tag: IncludeTag): YamlPlace | null {
  const [first, ...rest] = path;
  switch (place) {
    case 'section':
      return 'section';
    case 'configuration':
      if (first === 'homeassistant') return includedPlace('core', rest, tag);
      return bringInSection(first) ? 'section' : null;
    case 'core':
      if (first === undefined) return 'core';
      return first === 'packages' ? includedPlace('packages', rest, tag) : null;
    case 'packages':
      // `packages:` itself: a file of packages by name, or a package in each file of a folder.
      if (first === undefined)
        return tag === 'include' || tag === 'include_dir_merge_named' ? 'packages' : 'package';
      return rest.length === 0 ? 'package' : includedPlace('package', rest, tag);
    case 'package':
      return bringInSection(first) ? 'section' : null;
  }
}

/** A line without its comment: from a `#` that starts a word, outside a quoted value. */
function withoutComment(line: string): string {
  let quote: string | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    const before = i === 0 ? ' ' : (line[i - 1] as string);
    if (quote) {
      if (c === quote) quote = null;
    } else if ((c === "'" || c === '"') && /[\s:[{,-]/.test(before)) quote = c;
    else if (c === '#' && /\s/.test(before)) return line.slice(0, i);
  }
  return line;
}

/**
 * A mapping key at the start of a line (after its indent and list dashes): `automation ui:`, its end trimmed after. One
 * lazy run and nothing else before the colon, so a long run of spaces costs no more than reading it.
 */
const KEY_RE = /^([^\s'"#!&*[\]{}|>%@`,-][^:#]*?):(?:[ \t]|$)/;

/**
 * The `!include` tags of the YAML text of a file at `place`, outside comments, that Bring in reads: the tag, what it
 * names and where that sits. Which keys an include is under comes from the lines' indents.
 */
export function includesOf(
  text: string,
  place: YamlPlace = 'section',
): { tag: IncludeTag; target: string; place: YamlPlace }[] {
  const out: { tag: IncludeTag; target: string; place: YamlPlace }[] = [];
  const keys: { indent: number; key: string }[] = [];
  for (const raw of text.split('\n')) {
    const line = withoutComment(raw.replace(/\r$/, ''));
    if (line.trim() === '') continue;
    let indent = line.length - line.trimStart().length;
    let rest = line.slice(indent);
    // A list item's content sits past its dash.
    while (rest === '-' || rest.startsWith('- ')) {
      const after = rest.slice(1);
      const trimmed = after.trimStart();
      indent += 1 + after.length - trimmed.length;
      rest = trimmed;
    }
    while (keys.length > 0 && (keys[keys.length - 1] as { indent: number }).indent >= indent) keys.pop();
    const key = KEY_RE.exec(rest)?.[1]?.trimEnd();
    if (key !== undefined) keys.push({ indent, key });
    for (const m of rest.matchAll(INCLUDE_RE)) {
      const target = (m[2] ?? m[3] ?? m[4] ?? '').trim();
      const tag = m[1] as IncludeTag;
      const to = target
        ? includedPlace(
            place,
            keys.map((k) => k.key),
            tag,
          )
        : null;
      if (to) out.push({ tag, target, place: to });
    }
  }
  return out;
}

/** What an include names, relative to the folder: joined to the including file's folder; null when it would leave it. */
export function joinInclude(fromFile: string, target: string): string | null {
  if (target.startsWith('/') || target.includes('\\') || /^[A-Za-z]:/.test(target)) return null;
  const joined = posix.normalize(posix.join(posix.dirname(fromFile), target)).replace(/\/+$/, '');
  if (joined === '' || joined === '.' || joined === '..' || joined.startsWith('../')) return null;
  return haFolderPathSafe(joined) ? joined : null;
}

const CONFIG_ENTRIES = '.storage/core.config_entries';
/** Integrations whose entry's `data.host` Bring in reads (where the KNX interface or a Shelly is). */
const ENTRY_HOST_DOMAINS: ReadonlySet<string> = new Set(['knx', 'shelly']);
/** Helpers whose entry's `options` are what Bring in brings in (a group, a switch as a light, a template cover). */
const ENTRY_OPTIONS_DOMAINS: ReadonlySet<string> = new Set(['group', 'switch_as_x', 'template']);
/** Of a helper's `options`, whether Bring in reads them: a template helper's only when it is a cover. */
const optionsRead = (domain: string, options: Record<string, unknown>) =>
  ENTRY_OPTIONS_DOMAINS.has(domain) && (domain !== 'template' || options.template_type === 'cover');
const ENTRY_FIELDS = ['entry_id', 'domain', 'title', 'source', 'disabled_by', 'state'] as const;

/**
 * `.storage/core.config_entries` with only what Bring in reads of each integration: its id, domain, title and whether
 * it is on; the host of a KNX interface or a Shelly; a helper's own settings. Never an integration's logins, tokens or
 * keys (`data` holds them). Null when it isn't such a file.
 */
export function scrubConfigEntries(bytes: Uint8Array): Uint8Array | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !isRecord(parsed.data) || !Array.isArray(parsed.data.entries)) return null;
  const entries = parsed.data.entries.filter(isRecord).map((e) => {
    const out: Record<string, unknown> = {};
    for (const field of ENTRY_FIELDS) if (field in e) out[field] = e[field];
    const domain = typeof e.domain === 'string' ? e.domain : '';
    if (ENTRY_HOST_DOMAINS.has(domain) && isRecord(e.data) && typeof e.data.host === 'string')
      out.data = { host: e.data.host };
    if (isRecord(e.options) && optionsRead(domain, e.options)) out.options = e.options;
    return out;
  });
  const kept = {
    version: parsed.version,
    minor_version: parsed.minor_version,
    key: parsed.key,
    data: { entries },
  };
  return new TextEncoder().encode(JSON.stringify(kept));
}

/** What one read found: the files by path in the folder, and how many it left out (too big, past the limits, a key). */
export interface HaFolderFiles {
  files: Map<string, Uint8Array>;
  bytes: number;
  leftOut: number;
}

/** Runs `fn` over `items`, at most `width` at a time, in order of the answers' places. */
async function inTurns<T, R>(items: readonly T[], width: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, worker));
  return out;
}

/** The most folders one read lists for `!include_dir_*`. */
const HA_FOLDER_LISTINGS_MAX = 64;

/** A folder an include may list: none in a dot folder or `ssh_keys`, whose files are never read anyway. */
const listable = (folder: string) =>
  folder.split('/').every((seg) => !seg.startsWith('.') && seg.toLowerCase() !== 'ssh_keys');

/** The `.storage` files Home API names come before the many dashboards' and people's own. */
const storageOrder = (a: string, b: string) =>
  Number(/\.storage\/(?:lovelace\.|frontend\.user_data_)/.test(a)) -
    Number(/\.storage\/(?:lovelace\.|frontend\.user_data_)/.test(b)) || a.localeCompare(b);

/**
 * Reads what Bring in opens of the folder at `root`: `configuration.yaml` and the YAML files it includes, file by file,
 * then the `.storage` files Home API names. `forms`: the Vault key's own forms, so a file that holds it is left out.
 * Never more than `HA_FOLDER_FILES_MAX` files and `HA_FOLDER_TOTAL_MAX_BYTES` held or being read at once; past `until`
 * (a time in ms) it stops with `SshFailure('timeout')`.
 */
export async function readHaFolderFiles(
  host: HaFolderHost,
  root: string,
  forms: SshKeyForms | null,
  options: { until?: number; signal?: AbortSignal } = {},
): Promise<HaFolderFiles> {
  const files = new Map<string, Uint8Array>();
  let bytes = 0;
  /** Bytes the reads under way may still bring. */
  let reserved = 0;
  let leftOut = 0;
  const seen = new Set<string>();
  const decoder = new TextDecoder();
  const inTime = () => {
    if (options.signal?.aborted || (options.until !== undefined && Date.now() > options.until))
      throw new SshFailure('timeout');
  };
  /** Folders an `!include_dir_*` named, each listed once, and at most `HA_FOLDER_LISTINGS_MAX` of them. */
  const listed = new Set<string>();

  const waiting: (() => void)[] = [];
  /**
   * Takes room for a read of up to `want` bytes, in the same step it looks: all of it, or once no other read is under
   * way whatever is left (0: none). A read that would pass the total while others are under way waits for them.
   */
  const room = async (want: number): Promise<number> => {
    for (;;) {
      const left = HA_FOLDER_TOTAL_MAX_BYTES - bytes - reserved;
      if (left >= want || reserved === 0) {
        const max = Math.max(0, Math.min(want, left));
        reserved += max;
        return max;
      }
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
  };

  /** Reads one file within what is left of the limits and keeps it when it may go in: its text, or null. */
  const fetch = async (path: string): Promise<string | null> => {
    inTime();
    const max = await room(haFolderMaxBytes(path));
    // No room or no file left: not read, and left out.
    let got: Uint8Array | 'too_big' | null = 'too_big';
    try {
      inTime();
      if (max > 0 && files.size < HA_FOLDER_FILES_MAX) got = await host.read(root, path, max);
    } finally {
      reserved -= max;
      for (const wake of waiting.splice(0)) wake();
    }
    inTime();
    if (got === null) return null;
    const kept = got === 'too_big' ? null : path === CONFIG_ENTRIES ? scrubConfigEntries(got) : got;
    if (!kept || files.size >= HA_FOLDER_FILES_MAX || bytes + kept.byteLength > HA_FOLDER_TOTAL_MAX_BYTES) {
      leftOut++;
      return null;
    }
    const text = decoder.decode(kept);
    if (forms && holdsSshKey(text, forms)) {
      leftOut++;
      return null;
    }
    files.set(path, kept);
    bytes += kept.byteLength;
    return text;
  };

  type Yaml = { path: string; place: YamlPlace };
  let wave: Yaml[] = [{ path: HA_FOLDER_CONFIGURATION, place: 'configuration' }];
  while (wave.length > 0 && seen.size < HA_FOLDER_FILES_MAX) {
    const now: Yaml[] = [];
    for (const file of wave) {
      if (seen.has(file.path) || !haFolderYamlAllowed(file.path) || seen.size >= HA_FOLDER_FILES_MAX)
        continue;
      seen.add(file.path);
      now.push(file);
    }
    const texts = await inTurns(
      now.map((f) => f.path),
      4,
      fetch,
    );
    const next: Yaml[] = [];
    for (const [i, text] of texts.entries()) {
      const from = now[i] as Yaml;
      if (text === null) continue;
      for (const { tag, target, place } of includesOf(text, from.place)) {
        const joined = joinInclude(from.path, target);
        if (!joined) continue;
        if (tag === 'include') next.push({ path: joined, place });
        else if (!listed.has(joined) && listed.size < HA_FOLDER_LISTINGS_MAX && listable(joined)) {
          listed.add(joined);
          inTime();
          for (const rel of await host.list(root, joined, 8)) next.push({ path: `${joined}/${rel}`, place });
        }
      }
    }
    wave = next;
  }

  inTime();
  const storage = (await host.list(root, '.storage', 1))
    .map((name) => `.storage/${name}`)
    .filter(haFolderStorageAllowed)
    .sort(storageOrder)
    .slice(0, Math.max(0, HA_FOLDER_FILES_MAX - files.size));
  await inTurns(storage, 4, fetch);

  for (const path of files.keys()) if (!haFolderFileAllowed(path)) files.delete(path);
  return { files, bytes, leftOut };
}

/**
 * The files as a zip, by their paths in the folder. Packed quickly (level 1, registries' JSON shrinks well even so),
 * a file at a time, so the Whombat's other sessions go on between files.
 */
export async function haFolderZip(files: ReadonlyMap<string, Uint8Array>): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let failed: Error | null = null;
  const zip = new Zip((err, chunk) => {
    if (err) failed = err;
    else parts.push(chunk);
  });
  for (const [path, data] of [...files].sort(([a], [b]) => a.localeCompare(b))) {
    const file = new ZipDeflate(path, { level: 1 });
    zip.add(file);
    file.push(data, true);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  zip.end();
  if (failed) throw failed;
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

/* Which server ---------------------------------------------------------------------------------------------------- */

/** An owner's SSH server and its entry. */
export interface HaFolderServer {
  entry: VaultEntryRow;
  server: VaultSshServerRow;
}

/** Whether the owner trusts the server's host key now: pinned, and no other key seen since. */
const trusted = (s: VaultSshServerRow) => pinOf(s) !== null && !s.seenHostKeyFingerprint;

/** The host in a Home Assistant address (`http://10.0.0.5:8123` → `10.0.0.5`), lower case, or null. */
function hostOf(url: string): string | null {
  try {
    const host = new URL(url).hostname
      .replace(/^\[|\]$/g, '')
      .replace(/\.$/, '')
      .toLowerCase();
    return host || null;
  } catch {
    return null;
  }
}

/** The most servers one Home Assistant is tried through. */
const SERVERS_TRIED = 3;
/** How long a name's addresses are waited for. */
const RESOLVE_MS = 2_000;

/** What `fn` gives within `ms`, else `fallback`. */
function within<T>(ms: number, fn: Promise<T>, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    fn,
    new Promise<T>((resolve) => {
      timer = setTimeout(() => resolve(fallback), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * The owner's own SSH servers at the Home Assistant's address (`url`), in their burrows, holding a key: trusted ones
 * first, then by name. Empty when there is none. Names are resolved side by side, each within `RESOLVE_MS`.
 */
export async function haFolderServers(
  services: Services,
  owner: { account: string; burrowIds: readonly string[] },
  url: string,
): Promise<HaFolderServer[]> {
  const host = hostOf(url);
  if (!host || owner.burrowIds.length === 0) return [];
  const rows = await services.db
    .select({ entry: vaultEntries, server: vaultSshServers })
    .from(vaultSshServers)
    .innerJoin(vaultEntries, eq(vaultEntries.id, vaultSshServers.entryId))
    .where(
      and(
        eq(vaultEntries.kind, 'ssh'),
        eq(vaultEntries.ownerAccountId, owner.account),
        inArray(vaultEntries.burrowId, [...owner.burrowIds]),
        isNotNull(vaultEntries.sealed),
      ),
    )
    .orderBy(vaultSshServers.name, vaultSshServers.id)
    .limit(200);
  if (rows.length === 0) return [];
  const ha = new Set(await within(RESOLVE_MS, resolveSshHost(services, host), [] as string[]));
  // Another name can be the same machine only by an address of the Home Assistant's: none, none to look up.
  const others =
    ha.size === 0 ? [] : [...new Set(rows.map((r) => r.server.host.toLowerCase()).filter((h) => h !== host))];
  const resolved = await Promise.all(
    others.map((h) => within(RESOLVE_MS, resolveSshHost(services, h), [] as string[])),
  );
  const addressesOf = new Map(others.map((h, i) => [h, resolved[i] ?? []]));
  const matches = rows.filter((row) => {
    const serverHost = row.server.host.toLowerCase();
    return serverHost === host || (addressesOf.get(serverHost) ?? []).some((a) => ha.has(a));
  });
  return matches.sort(
    (a, b) =>
      Number(trusted(b.server)) - Number(trusted(a.server)) ||
      a.server.name.localeCompare(b.server.name) ||
      a.server.id.localeCompare(b.server.id),
  );
}

/** A server's name as Home API says it. */
function serverName(server: VaultSshServerRow): string {
  return server.name.trim().slice(0, 80).trim() || `${server.username}@${server.host}`.slice(0, 80);
}

/** How a failed sign-in reads for the app. */
function problemOf(err: unknown): HaFilesProblem {
  if (!(err instanceof SshFailure)) return 'unreachable';
  if (err.reason === 'rejected') return 'refused';
  if (err.reason === 'host_key_changed' || err.reason === 'host_key_unconfirmed') return 'host_key';
  return 'unreachable';
}

/** One server signed in to, with Home Assistant's folder found on it. */
export interface HaFolderOpened {
  client: Client;
  host: HaFolderHost;
  root: string;
  forms: SshKeyForms;
  server: HaFolderServer;
}

export interface HaFolderOptions {
  /** The machine behind a connection (tests). */
  readonly hostOf?: (client: Client) => HaFolderHost;
  /** Connect and sign-in within this long (default the Vault's own deadline). */
  readonly deadlineMs?: number;
  /** How long one command on the server may take (default 20 s). */
  readonly execMs?: number;
  /** When all of it ends (a time in ms): sign-in, finding the folder and its commands never go past it. */
  readonly until?: number;
}

/** How long a sign-in waits for what Home Assistant says of itself before it looks without it. */
const HINT_WAIT_MS = 2_000;

/**
 * Signs in to one server with its own key (only to a trusted host key) and finds the folder there. `hint` may still be
 * coming (Home Assistant being asked at the same time): it is waited for a moment after the sign-in.
 */
export async function openHaFolder(
  services: Services,
  found: HaFolderServer,
  hint: HaHint | Promise<HaHint>,
  options: HaFolderOptions = {},
): Promise<{ ok: true; opened: HaFolderOpened } | { ok: false; problem: HaFilesProblem }> {
  const { entry, server } = found;
  if (options.until !== undefined && Date.now() >= options.until)
    return { ok: false, problem: 'unreachable' };
  const pinned = pinOf(server);
  if (!pinned || !trusted(server) || !entry.sealed) return { ok: false, problem: 'host_key' };
  let privateKey: string;
  try {
    privateKey = services.custody.open(vaultSecretAad(entry.id), entry.sealed);
  } catch {
    return { ok: false, problem: 'refused' };
  }
  const left = () => (options.until === undefined ? Infinity : Math.max(1, options.until - Date.now()));
  const deadlineMs = Math.min(options.deadlineMs ?? callDeadlineMs(services), left());
  let client: Client;
  try {
    client = (await openSsh(services, { ...targetOf(entry, server), pinned }, { privateKey, deadlineMs }))
      .client;
  } catch (err) {
    return { ok: false, problem: problemOf(err) };
  }
  try {
    const host = options.hostOf
      ? options.hostOf(client)
      : sshFolderHost(client, {
          ...(options.execMs ? { execMs: options.execMs } : {}),
          ...(options.until !== undefined ? { until: options.until } : {}),
        });
    const said = await within(Math.min(HINT_WAIT_MS, left()), Promise.resolve(hint), NO_HA_HINT);
    const root = await findHaFolder(host, said);
    if (!root) {
      client.end();
      return { ok: false, problem: 'no_folder' };
    }
    return {
      ok: true,
      opened: { client, host, root, forms: sshKeyForms(entry.id, privateKey), server: found },
    };
  } catch (err) {
    client.end();
    return { ok: false, problem: problemOf(err) };
  }
}

/** How long `ha.candidates` waits for a folder's answer, all servers together; past it the answer is `unreachable`. */
export const HA_FILES_PROBE_MS = 10_000;
/** How long one command may take while `ha.candidates` asks. */
const PROBE_EXEC_MS = 5_000;

/**
 * Whether the owner's Whombat reads this Home Assistant's folder (`HaCandidate.files`), tried now: null without a
 * server at its address; otherwise the first server that works, or why the first one tried didn't. All of it, finding
 * the servers included, within `budgetMs` (`HA_FILES_PROBE_MS`), so the list of Home Assistants never waits long for
 * it; undefined (nothing said) when even the servers weren't known by then.
 */
export async function haFilesOf(
  services: Services,
  owner: { account: string; burrowIds: readonly string[] },
  url: string,
  hint: HaHint | Promise<HaHint>,
  options: HaFolderOptions & { budgetMs?: number } = {},
): Promise<HaFiles | null | undefined> {
  const until = Date.now() + (options.budgetMs ?? HA_FILES_PROBE_MS);
  const checked = () => services.clock().toISOString();
  let servers: HaFolderServer[] | null = null;
  let first: { server: HaFolderServer; problem: HaFilesProblem } | null = null;
  let late = false;
  const tryAll = async (): Promise<HaFiles | null | undefined> => {
    servers = (await haFolderServers(services, owner, url)).slice(0, SERVERS_TRIED);
    if (servers.length === 0) return null;
    for (const found of servers) {
      if (late) break;
      const res = await openHaFolder(services, found, hint, { execMs: PROBE_EXEC_MS, ...options, until });
      if (res.ok) {
        res.opened.client.end();
        return { state: 'ready', server: serverName(found.server), checked: checked() };
      }
      first ??= { server: found, problem: res.problem };
    }
    return cantRead();
  };
  /** Why the first server tried couldn't, else the first that would be tried, unreachable; undefined without any. */
  const cantRead = (): HaFiles | undefined => {
    const failed = first ?? (servers?.[0] ? { server: servers[0], problem: 'unreachable' as const } : null);
    if (!failed) return undefined;
    return {
      state: 'cant_read',
      server: serverName(failed.server.server),
      checked: checked(),
      problem: failed.problem,
    };
  };
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    // Failing after the time is up (the servers' lookup), it is answered already: nothing to tell.
    tryAll().catch(() => undefined),
    new Promise<HaFiles | undefined>((resolve) => {
      timer = setTimeout(
        () => {
          late = true;
          resolve(cantRead());
        },
        Math.max(0, until - Date.now()),
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Why the folder couldn't be read, for the export's refusal. */
export class HaFolderProblem extends Error {
  constructor(readonly problem: HaFilesProblem | 'no_server' | 'slow') {
    super(`Home Assistant folder: ${problem}`);
    this.name = 'HaFolderProblem';
  }
}

/** How long reading one folder may take, all of it: asking Home Assistant, every server tried and the last file. */
export const HA_FOLDER_READ_MS = 120_000;

/**
 * Reads the folder through the first server that works and packs it: the zip, how many files and bytes went in and
 * how many were left out. All of it by `until` (default `readMs`, `HA_FOLDER_READ_MS`, from now); once that passes no
 * other server is tried, and the refusal is `slow`. Throws `HaFolderProblem`.
 */
export async function readHaFolder(
  services: Services,
  owner: { account: string; burrowIds: readonly string[] },
  url: string,
  hint: HaHint,
  options: HaFolderOptions & { readMs?: number; signal?: AbortSignal } = {},
): Promise<{ zip: Uint8Array; files: number; bytes: number; leftOut: number }> {
  const until = options.until ?? Date.now() + (options.readMs ?? HA_FOLDER_READ_MS);
  const servers = (await haFolderServers(services, owner, url)).slice(0, SERVERS_TRIED);
  if (servers.length === 0) throw new HaFolderProblem('no_server');
  const { signal } = options;
  const late = () => Date.now() >= until;
  let problem: HaFilesProblem | null = null;
  for (const found of servers) {
    if (signal?.aborted || late()) break;
    const res = await openHaFolder(services, found, hint, { ...options, until });
    if (!res.ok) {
      problem ??= res.problem;
      continue;
    }
    const { client, host, root, forms } = res.opened;
    // Past the time, or once the app stopped asking, a read under way gets no answer: the connection ends, and the
    // reader stops at its next step.
    const stop = () => client.end();
    const timer = setTimeout(stop, Math.max(0, until - Date.now()) + 1_000);
    signal?.addEventListener('abort', stop, { once: true });
    try {
      const read = await readHaFolderFiles(host, root, forms, { until, ...(signal ? { signal } : {}) });
      if (!read.files.has(HA_FOLDER_CONFIGURATION)) {
        problem ??= 'no_folder';
        continue;
      }
      const zip = await haFolderZip(read.files);
      return { zip, files: read.files.size, bytes: read.bytes, leftOut: read.leftOut };
    } catch (err) {
      problem ??= problemOf(err);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      client.end();
    }
  }
  throw new HaFolderProblem(late() ? 'slow' : (problem ?? 'unreachable'));
}
