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
 *   `configuration.yaml` beside a `.storage`. When Home Assistant says its instance id, the folder's `core.uuid` must be
 *   it, so a second Home Assistant on the same machine is never read for the first.
 * - **What**: only what Home's Bring in opens (`haFolderFileAllowed`): `configuration.yaml`, the YAML files it includes
 *   (`!include`, `!include_dir_*`), followed from file to file, and the `.storage` files Home API names. Never
 *   `secrets.yaml`, the login files, the database, SSH keys, anything in a dot folder but those `.storage` files, or a
 *   path that steps out of the folder; a file that holds the Vault key itself is left out. Each file up to its limit,
 *   all of them up to `HA_FOLDER_TOTAL_MAX_BYTES`.
 * - **How**: fixed POSIX shell commands without a PTY (`[ -f ]`, `find`, `head -c`), every path single-quoted, so it
 *   works where SFTP is off (Home Assistant's own SSH add-ons); nothing is written on the server. `docker ps` and
 *   `docker inspect` only list containers and read where their `/config` is.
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
import { zipSync } from 'fflate';
import type { Client, ClientChannel } from 'ssh2';
import { vaultEntries, vaultSshServers } from '../db/schema/index';
import type { Services } from '../services';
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
  /** The files under `dir` (absolute), at most `depth` folders deep, by path relative to `dir`; [] when none. */
  list(dir: string, depth: number): Promise<string[]>;
  /** A file's bytes; `too_big` past `max`, null when it isn't there or can't be read. */
  read(path: string, max: number): Promise<Uint8Array | 'too_big' | null>;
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

/** Runs one command on an exec channel without a PTY, collecting stdout; stderr is dropped. */
function execCollect(client: Client, command: string, max: number, timeoutMs: number): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => {
      if (done) return;
      done = true;
      client.end();
      reject(new SshFailure('timeout'));
    }, timeoutMs);
    client.exec(command, {}, (err, stream: ClientChannel) => {
      if (err) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(new SshFailure('unreachable'));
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
          over = true;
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
      stream.on('close', () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve({ code, out: Buffer.concat(parts), over });
      });
      stream.end();
    });
  });
}

/** The most bytes a listing or the folder search answers. */
const LIST_MAX_BYTES = 1024 * 1024;
/** How long one command may take. */
const EXEC_MS = 20_000;
/** A container's image that is Home Assistant's (`ghcr.io/home-assistant/home-assistant:stable`, `homeassistant/…`). */
const HA_IMAGE = /(?:^|[/:])home-?assistant(?:[/:@]|$)/i;

/** The machine behind an open SSH connection, through fixed shell commands. */
export function sshFolderHost(
  client: Client,
  options: { docker?: boolean; execMs?: number } = {},
): HaFolderHost {
  const execMs = options.execMs ?? EXEC_MS;
  const lines = (out: Buffer) =>
    out
      .toString('utf8')
      .split('\n')
      .filter((l) => l.length > 0);
  return {
    async findFolders(candidates) {
      const safe = [...new Set(candidates.map((c) => c.replace(/\/+$/, '')))].filter(safeAbsoluteFolder);
      if (safe.length === 0) return [];
      const command = `for d in ${safe.map(shellWord).join(' ')}; do if [ -f "$d/configuration.yaml" ] && [ -d "$d/.storage" ]; then printf '%s\\n' "$d"; fi; done`;
      const res = await execCollect(client, command, LIST_MAX_BYTES, execMs);
      const found = new Set(lines(res.out));
      // Only folders it was asked about: anything else a login script printed is not an answer.
      return safe.filter((d) => found.has(d));
    },
    async containerFolders() {
      if (options.docker === false) return [];
      const format = `{{.Config.Image}} {{range .Mounts}}{{if eq .Destination "/config"}}{{.Source}}{{end}}{{end}}`;
      const command = `if command -v docker >/dev/null 2>&1; then for c in $(docker ps -q 2>/dev/null); do docker inspect --format ${shellWord(format)} "$c" 2>/dev/null; done; fi`;
      const res = await execCollect(client, command, LIST_MAX_BYTES, execMs);
      const out: string[] = [];
      for (const line of lines(res.out)) {
        const [image, source] = line.split(' ');
        if (image && source && HA_IMAGE.test(image) && safeAbsoluteFolder(source)) out.push(source);
      }
      return out;
    },
    async list(dir, depth) {
      if (!safeAbsoluteFolder(dir)) return [];
      // The trailing slash follows a folder that is a link; `find` prints nothing for a folder that isn't there.
      const command = `find ${shellWord(`${dir}/`)} -maxdepth ${Math.max(1, Math.min(depth, 16))} -type f 2>/dev/null`;
      const res = await execCollect(client, command, LIST_MAX_BYTES, execMs);
      const prefix = `${dir}/`;
      const out: string[] = [];
      for (const line of lines(res.out)) {
        if (!line.startsWith(prefix)) continue;
        const rel = line.slice(prefix.length).replace(/^\/+/, '');
        if (haFolderPathSafe(rel)) out.push(rel);
      }
      return out.sort();
    },
    async read(path, max) {
      if (!path.startsWith('/') || !haFolderPathSafe(path.slice(1))) return null;
      const res = await execCollect(client, `head -c ${max + 1} -- ${shellWord(path)}`, max + 1, execMs);
      if (res.over || res.out.length > max) return 'too_big';
      if (res.code !== 0) return null;
      return new Uint8Array(res.out);
    },
  };
}

/* Which folder ---------------------------------------------------------------------------------------------------- */

/** What Home Assistant said of itself: its instance id and its folder, as far as it said. */
export interface HaHint {
  ha: string | null;
  configDir: string | null;
}

/** The instance id in a `.storage/core.uuid` file, or null. */
export function coreUuidOf(bytes: Uint8Array): string | null {
  try {
    const parsed = JSON.parse(new TextDecoder().decode(bytes)) as { data?: { uuid?: unknown } };
    const uuid = parsed?.data?.uuid;
    return typeof uuid === 'string' ? uuid.replace(/-/g, '').toLowerCase() : null;
  } catch {
    return null;
  }
}

/**
 * Home Assistant's own folder on the machine: the first of where it says it is, the usual places and its container's
 * `/config` that holds its settings, and whose `core.uuid` is its instance id when it says one; null when none is.
 */
export async function findHaFolder(host: HaFolderHost, hint: HaHint): Promise<string | null> {
  const pick = async (folders: readonly string[]): Promise<string | null> => {
    if (!hint.ha) return folders[0] ?? null;
    for (const folder of folders) {
      const bytes = await host.read(`${folder}/.storage/core.uuid`, 4096);
      if (bytes instanceof Uint8Array && coreUuidOf(bytes) === hint.ha) return folder;
    }
    return null;
  };
  const said = hint.configDir && safeAbsoluteFolder(hint.configDir) ? [hint.configDir] : [];
  const places = await host.findFolders([...said, ...HA_FOLDER_PLACES]);
  const inPlace = await pick(places);
  if (inPlace) return inPlace;
  // Not in a usual place (or one there is another Home Assistant's): a running container's own `/config`.
  const containers = (await host.containerFolders()).filter((c) => !places.includes(c));
  return containers.length > 0 ? pick(await host.findFolders(containers)) : null;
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

/** The `!include` tags of a YAML file's text, outside comment lines: the tag and what it names. */
export function includesOf(text: string): { tag: IncludeTag; target: string }[] {
  const out: { tag: IncludeTag; target: string }[] = [];
  for (const line of text.split('\n')) {
    if (line.trimStart().startsWith('#')) continue;
    for (const m of line.matchAll(INCLUDE_RE)) {
      const target = (m[2] ?? m[3] ?? m[4] ?? '').trim();
      if (target) out.push({ tag: m[1] as IncludeTag, target });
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

/**
 * Reads what Bring in opens of the folder at `root`: `configuration.yaml` and the YAML files it includes, file by file,
 * then the `.storage` files Home API names. `forms`: the Vault key's own forms, so a file that holds it is left out.
 */
export async function readHaFolderFiles(
  host: HaFolderHost,
  root: string,
  forms: SshKeyForms | null,
): Promise<HaFolderFiles> {
  const files = new Map<string, Uint8Array>();
  let bytes = 0;
  let leftOut = 0;
  const seen = new Set<string>();
  const decoder = new TextDecoder();

  const take = (path: string, got: Uint8Array | 'too_big' | null): string | null => {
    if (got === null) return null;
    if (
      got === 'too_big' ||
      files.size >= HA_FOLDER_FILES_MAX ||
      bytes + got.byteLength > HA_FOLDER_TOTAL_MAX_BYTES
    ) {
      leftOut++;
      return null;
    }
    const text = decoder.decode(got);
    if (forms && holdsSshKey(text, forms)) {
      leftOut++;
      return null;
    }
    files.set(path, got);
    bytes += got.byteLength;
    return text;
  };

  let wave = [HA_FOLDER_CONFIGURATION];
  while (wave.length > 0) {
    const now = wave.filter((p) => !seen.has(p) && haFolderYamlAllowed(p));
    for (const p of now) seen.add(p);
    const texts = await inTurns(now, 4, async (path) =>
      take(path, await host.read(`${root}/${path}`, haFolderMaxBytes(path))),
    );
    const next: string[] = [];
    for (const [i, text] of texts.entries()) {
      if (text === null) continue;
      const from = now[i] as string;
      for (const { tag, target } of includesOf(text)) {
        const joined = joinInclude(from, target);
        if (!joined) continue;
        if (tag === 'include') next.push(joined);
        else for (const rel of await host.list(`${root}/${joined}`, 8)) next.push(`${joined}/${rel}`);
      }
    }
    wave = next.filter((p) => !seen.has(p) && haFolderYamlAllowed(p));
    if (seen.size >= HA_FOLDER_FILES_MAX) break;
  }

  const storage = (await host.list(`${root}/.storage`, 1))
    .map((name) => `.storage/${name}`)
    .filter(haFolderStorageAllowed);
  const got = await inTurns(storage, 4, (path) => host.read(`${root}/${path}`, haFolderMaxBytes(path)));
  for (const [i, path] of storage.entries()) take(path, got[i] ?? null);

  for (const path of files.keys()) if (!haFolderFileAllowed(path)) files.delete(path);
  return { files, bytes, leftOut };
}

/** The files as a zip, by their paths in the folder. */
export function haFolderZip(files: ReadonlyMap<string, Uint8Array>): Uint8Array {
  const entries: Record<string, [Uint8Array, { level: 6 }]> = {};
  for (const [path, data] of [...files].sort(([a], [b]) => a.localeCompare(b)))
    entries[path] = [data, { level: 6 }];
  return zipSync(entries);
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
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return host || null;
  } catch {
    return null;
  }
}

/** The most servers one Home Assistant is tried through. */
const SERVERS_TRIED = 3;

/**
 * The owner's own SSH servers at the Home Assistant's address (`url`), in their burrows, holding a key: trusted ones
 * first, then by name. Empty when there is none.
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
    .limit(200);
  if (rows.length === 0) return [];
  const haAddresses = new Set(await resolveSshHost(services, host));
  const resolved = new Map<string, string[]>();
  const matches: HaFolderServer[] = [];
  for (const row of rows) {
    const serverHost = row.server.host.toLowerCase();
    let same = serverHost === host;
    if (!same) {
      let addresses = resolved.get(serverHost);
      if (!addresses) {
        addresses = await resolveSshHost(services, serverHost);
        resolved.set(serverHost, addresses);
      }
      same = addresses.some((a) => haAddresses.has(a));
    }
    if (same) matches.push(row);
  }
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
}

/** Signs in to one server with its own key (only to a trusted host key) and finds the folder there. */
export async function openHaFolder(
  services: Services,
  found: HaFolderServer,
  hint: HaHint,
  options: HaFolderOptions = {},
): Promise<{ ok: true; opened: HaFolderOpened } | { ok: false; problem: HaFilesProblem }> {
  const { entry, server } = found;
  const pinned = pinOf(server);
  if (!pinned || !trusted(server) || !entry.sealed) return { ok: false, problem: 'host_key' };
  let privateKey: string;
  try {
    privateKey = services.custody.open(vaultSecretAad(entry.id), entry.sealed);
  } catch {
    return { ok: false, problem: 'refused' };
  }
  let client: Client;
  try {
    client = (
      await openSsh(
        services,
        { ...targetOf(entry, server), pinned },
        { privateKey, ...(options.deadlineMs ? { deadlineMs: options.deadlineMs } : {}) },
      )
    ).client;
  } catch (err) {
    return { ok: false, problem: problemOf(err) };
  }
  try {
    const host = options.hostOf ? options.hostOf(client) : sshFolderHost(client);
    const root = await findHaFolder(host, hint);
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

/**
 * Whether the owner's Whombat reads this Home Assistant's folder (`HaCandidate.files`), tried now: null without a
 * server at its address; otherwise the first server that works, or why the first one tried didn't.
 */
export async function haFilesOf(
  services: Services,
  owner: { account: string; burrowIds: readonly string[] },
  url: string,
  hint: HaHint,
  options: HaFolderOptions = {},
): Promise<HaFiles | null> {
  const servers = (await haFolderServers(services, owner, url)).slice(0, SERVERS_TRIED);
  if (servers.length === 0) return null;
  let first: { server: HaFolderServer; problem: HaFilesProblem } | null = null;
  for (const found of servers) {
    const res = await openHaFolder(services, found, hint, options);
    if (res.ok) {
      res.opened.client.end();
      return { state: 'ready', server: serverName(found.server), checked: services.clock().toISOString() };
    }
    first ??= { server: found, problem: res.problem };
  }
  const failed = first ?? { server: servers[0] as HaFolderServer, problem: 'unreachable' as const };
  return {
    state: 'cant_read',
    server: serverName(failed.server.server),
    checked: services.clock().toISOString(),
    problem: failed.problem,
  };
}

/** Why the folder couldn't be read, for the export's refusal. */
export class HaFolderProblem extends Error {
  constructor(readonly problem: HaFilesProblem | 'no_server') {
    super(`Home Assistant folder: ${problem}`);
    this.name = 'HaFolderProblem';
  }
}

/**
 * Reads the folder through the first server that works and packs it: the zip, how many files and bytes went in and
 * how many were left out. Throws `HaFolderProblem`.
 */
export async function readHaFolder(
  services: Services,
  owner: { account: string; burrowIds: readonly string[] },
  url: string,
  hint: HaHint,
  options: HaFolderOptions = {},
): Promise<{ zip: Uint8Array; files: number; bytes: number; leftOut: number }> {
  const servers = (await haFolderServers(services, owner, url)).slice(0, SERVERS_TRIED);
  if (servers.length === 0) throw new HaFolderProblem('no_server');
  let problem: HaFilesProblem | null = null;
  for (const found of servers) {
    const res = await openHaFolder(services, found, hint, options);
    if (!res.ok) {
      problem ??= res.problem;
      continue;
    }
    const { client, host, root, forms } = res.opened;
    try {
      const read = await readHaFolderFiles(host, root, forms);
      if (!read.files.has(HA_FOLDER_CONFIGURATION)) {
        problem ??= 'no_folder';
        continue;
      }
      const zip = haFolderZip(read.files);
      return { zip, files: read.files.size, bytes: read.bytes, leftOut: read.leftOut };
    } catch (err) {
      problem ??= problemOf(err);
    } finally {
      client.end();
    }
  }
  throw new HaFolderProblem(problem ?? 'unreachable');
}
