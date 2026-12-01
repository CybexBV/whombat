/**
 * Path canonicalization, symlink-escape prevention, forbidden-path guards and safe glob matching
 * for Digger's file tools. Matches the strictness of Hermes's guards under Whombat: every path
 * must stay inside the turn's allowed folders after resolving all symlinks (including dangling
 * leaf symlinks), never touch the profile except read-only skills (never `.whombat` or `.hub`),
 * and never touch credential stores, secret `.env` files, blocked devices or `/proc` entries.
 */
import { realpathSync, type Stats } from 'node:fs';
import { lstat, readlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, normalize, posix, resolve } from 'node:path';

/** Maximum symlink hops followed before failing as a symlink loop. */
const MAX_SYMLINK_HOPS = 40;

/** Whombat's bookkeeping folder inside `$HERMES_HOME/skills/`, never visible to agent file tools. */
export const SKILLS_STATE_DIR = '.whombat';
/** Skill hub cache folder inside `$HERMES_HOME/skills/`, never read directly. */
export const SKILLS_HUB_DIR = '.hub';

/** Device and fd paths whose reads can hang or behave nonsensically. */
const BLOCKED_DEVICE_PATHS = new Set([
  '/dev/zero',
  '/dev/random',
  '/dev/urandom',
  '/dev/full',
  '/dev/stdin',
  '/dev/tty',
  '/dev/console',
  '/dev/stdout',
  '/dev/stderr',
  '/dev/fd/0',
  '/dev/fd/1',
  '/dev/fd/2',
]);

/** `/proc/<pid>/...` suffixes that leak environment variables, argv, memory layout or stdio fds. */
const BLOCKED_PROC_SUFFIXES = [
  '/fd/0',
  '/fd/1',
  '/fd/2',
  '/environ',
  '/cmdline',
  '/maps',
  '/smaps',
  '/smaps_rollup',
  '/numa_maps',
  '/mem',
  '/auxv',
  '/pagemap',
] as const;

/** Project-local secret-bearing env basenames blocked anywhere on disk (`.env.example` stays allowed). */
const BLOCKED_PROJECT_ENV_BASENAMES = new Set([
  '.env',
  '.env.local',
  '.env.development',
  '.env.production',
  '.env.test',
  '.env.staging',
  '.envrc',
]);

/** Home-root credential files blocked from direct file-tool access. */
const HOME_CREDENTIAL_FILES = [
  '.netrc',
  '_netrc',
  '.pgpass',
  '.npmrc',
  '.pypirc',
  '.git-credentials',
] as const;

/** Home-relative credential directories blocked from direct file-tool access. */
const HOME_CREDENTIAL_DIRS = [
  '.ssh',
  '.aws',
  '.gnupg',
  '.kube',
  '.docker',
  '.azure',
  '.claude',
  '.codex',
  '.config/gh',
  '.config/gcloud',
] as const;

/** Environment variables pointing at private CLI sign-in homes that file tools must never access. */
const SIGN_IN_HOME_ENVS = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME'] as const;

/** Sensitive system prefixes blocked from writes (and reads outside allowed roots). */
const SENSITIVE_SYSTEM_PREFIXES = ['/etc/', '/boot/', '/usr/lib/systemd/'] as const;
const SENSITIVE_SYSTEM_EXACT = new Set([
  '/etc/sudoers',
  '/etc/passwd',
  '/etc/shadow',
  '/var/run/docker.sock',
  '/run/docker.sock',
]);

export class PathGuardError extends Error {
  readonly code: 'invalid' | 'forbidden' | 'outside' | 'symlink_loop';

  constructor(code: PathGuardError['code'], message: string) {
    super(message);
    this.name = 'PathGuardError';
    this.code = code;
  }
}

/** True for Windows NT/device-namespace prefixes that bypass normal path normalization. */
export function isNtNamespacePath(rawPath: string): boolean {
  const normalized = rawPath.replace(/\//g, '\\');
  if (normalized.startsWith('\\??\\')) return true;
  if (normalized.startsWith('\\\\.\\')) return true;
  if (normalized.startsWith('\\\\?\\')) {
    const rest = normalized.slice(4).toUpperCase();
    if (rest.startsWith('UNC\\') || rest.startsWith('GLOBALROOT\\')) return true;
  }
  return false;
}

/** True for a concrete device, fd or `/proc` path that hangs reads or leaks process state. */
export function isBlockedDevicePath(absPath: string): boolean {
  const norm = normalize(absPath);
  if (BLOCKED_DEVICE_PATHS.has(norm)) return true;
  return norm.startsWith('/proc/') && BLOCKED_PROC_SUFFIXES.some((suffix) => norm.endsWith(suffix));
}

/** True for secret-bearing project `.env` filenames (case-insensitive NFC). */
export function isBlockedEnvFile(absPath: string): boolean {
  const name = basename(absPath).normalize('NFC').toLowerCase();
  return BLOCKED_PROJECT_ENV_BASENAMES.has(name);
}

/** True for sensitive system paths that must never be written. */
export function isSensitiveSystemPath(absPath: string): boolean {
  const norm = normalize(absPath);
  if (SENSITIVE_SYSTEM_EXACT.has(norm)) return true;
  return SENSITIVE_SYSTEM_PREFIXES.some((prefix) => norm.startsWith(prefix) || norm === prefix.slice(0, -1));
}

/** True when `candidate` equals `root` or lies strictly underneath `root` on path boundaries. */
export function isInsideDir(candidate: string, root: string): boolean {
  const cleanRoot = root === '/' ? '/' : root.replace(/\/+$/, '');
  const cleanCandidate = candidate === '/' ? '/' : candidate.replace(/\/+$/, '');
  if (cleanCandidate === cleanRoot) return true;
  if (cleanRoot === '/') return cleanCandidate.startsWith('/');
  return cleanCandidate.startsWith(`${cleanRoot}/`);
}

/**
 * Expands `~` and `~/...` against `commandsHome` (when absolute) or `fallbackHome`.
 * Rejects `~user` forms so tools never resolve arbitrary system account homes.
 */
export function expandHome(rawPath: string, commandsHome?: string, fallbackHome?: string): string {
  if (!rawPath.startsWith('~')) return rawPath;
  if (rawPath !== '~' && !rawPath.startsWith('~/')) {
    throw new PathGuardError(
      'invalid',
      `Cannot resolve '${rawPath}': '~user' paths are not supported. Pass an absolute or relative path.`,
    );
  }
  const base = commandsHome?.trim().startsWith('/')
    ? commandsHome.trim().replace(/\/+$/, '') || '/'
    : (fallbackHome ?? homedir()).replace(/\/+$/, '') || '/';
  if (rawPath === '~') return base;
  return base === '/' ? rawPath.slice(1) : `${base}${rawPath.slice(1)}`;
}

/**
 * Synchronously resolves the longest existing ancestor of an absolute path via `realpathSync`,
 * appending any non-existent trailing segments. Used for canonicalizing configured roots and policy paths.
 */
export function canonicalizeExistingPrefixSync(absPath: string): string {
  const normalized = resolve(absPath);
  const tail: string[] = [];
  let cursor = normalized;
  for (;;) {
    try {
      const real = realpathSync(cursor);
      return tail.length ? join(real, ...tail.reverse()) : real;
    } catch {
      const parent = dirname(cursor);
      if (parent === cursor) return normalized;
      tail.push(basename(cursor));
      cursor = parent;
    }
  }
}

export interface ResolvedSymlinkPath {
  /** Final canonical target path with all symlinks followed, including dangling leaf symlinks. */
  resolved: string;
  /** Every intermediate symlink target encountered while walking the path. */
  hops: string[];
  /** Whether any component along the path was a symbolic link. */
  followedSymlink: boolean;
  /** Final `lstat` result when the resolved path exists on disk, else null. */
  stat: Stats | null;
}

/**
 * Canonicalizes `rawPath` relative to `cwd` while following every symlink component, including
 * dangling leaf symlinks that point to files not yet created. Fails closed on null bytes,
 * NT namespace prefixes, `~user` paths, or symlink loops.
 */
export async function resolveWithSymlinks(
  rawPath: string,
  cwd: string,
  commandsHome?: string,
): Promise<ResolvedSymlinkPath> {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new PathGuardError('invalid', 'Path must be a non-empty string.');
  }
  if (rawPath.includes('\0')) {
    throw new PathGuardError('invalid', 'Path must not contain null bytes.');
  }
  if (isNtNamespacePath(rawPath)) {
    throw new PathGuardError('forbidden', `Access denied: '${rawPath}' uses a forbidden namespace prefix.`);
  }
  const expanded = expandHome(rawPath.trim(), commandsHome);
  const anchored = isAbsolute(expanded) ? resolve(expanded) : resolve(cwd, expanded);

  if (isBlockedDevicePath(anchored)) {
    throw new PathGuardError('forbidden', `Access denied: '${rawPath}' is a blocked device or process file.`);
  }

  const queue = anchored.split('/').filter(Boolean);
  let stack: string[] = [];
  const hops: string[] = [];
  let symlinkCount = 0;
  // Number of trailing segments in `stack` whose parent or self does not yet exist on disk.
  // Tracking this instead of breaking out of the loop ensures `nonexistent/../symlink` still
  // inspects `symlink` with `lstat` once `..` unwinds back to an existing directory.
  let missingDepth = 0;
  let lastStat: Stats | null = null;

  while (queue.length > 0) {
    const seg = queue.shift() as string;
    if (seg === '.' || seg === '') continue;
    if (seg === '..') {
      if (stack.length > 0) stack.pop();
      if (missingDepth > 0) missingDepth -= 1;
      lastStat = null;
      continue;
    }
    const candidate = `/${[...stack, seg].join('/')}`;
    if (isBlockedDevicePath(candidate)) {
      throw new PathGuardError(
        'forbidden',
        `Access denied: '${rawPath}' traverses a blocked device or process path.`,
      );
    }
    if (missingDepth > 0) {
      stack.push(seg);
      missingDepth += 1;
      lastStat = null;
      continue;
    }
    let st: Stats | null = null;
    try {
      st = await lstat(candidate);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        stack.push(seg);
        missingDepth = 1;
        lastStat = null;
        continue;
      }
      throw new PathGuardError(
        'forbidden',
        `Cannot inspect path '${rawPath}': ${code ?? (err as Error).message}`,
      );
    }

    if (st.isSymbolicLink()) {
      symlinkCount += 1;
      if (symlinkCount > MAX_SYMLINK_HOPS) {
        throw new PathGuardError(
          'symlink_loop',
          `Too many levels of symbolic links while resolving '${rawPath}'.`,
        );
      }
      const target = await readlink(candidate);
      const nextTarget = isAbsolute(target) ? resolve(target) : resolve(`/${stack.join('/')}`, target);
      hops.push(nextTarget);
      if (isBlockedDevicePath(nextTarget)) {
        throw new PathGuardError(
          'forbidden',
          `Access denied: '${rawPath}' links to a blocked device or process path.`,
        );
      }
      const targetSegs = target.split('/').filter(Boolean);
      if (isAbsolute(target)) {
        stack = [];
      }
      missingDepth = 0;
      lastStat = null;
      queue.unshift(...targetSegs);
      continue;
    }

    stack.push(seg);
    lastStat = st;
  }

  const resolved = `/${stack.join('/')}`;
  if (isBlockedDevicePath(resolved)) {
    throw new PathGuardError(
      'forbidden',
      `Access denied: '${rawPath}' resolves to a blocked device or process path.`,
    );
  }
  if (missingDepth === 0 && lastStat === null) {
    lastStat = await lstat(resolved).catch(() => null);
  }
  return { resolved, hops, followedSymlink: symlinkCount > 0, stat: lastStat };
}

export interface PathGuardConfig {
  cwd: string;
  /** Writable roots allowed for both reads and writes (defaults to `[cwd]` plus `commandsHome` if set). */
  allowedRoots?: readonly string[];
  /** Extra roots allowed only for read-only tools. */
  readOnlyRoots?: readonly string[];
  /** Directories or files always forbidden (for example CLI sign-in homes). */
  forbiddenPaths?: readonly string[];
  /** Active profile root (`$HERMES_HOME`); closed to file tools except read-only `skills/`. */
  hermesHome?: string;
  /** Agent home used to expand `~` (`WHOMBAT_COMMANDS_HOME`). */
  commandsHome?: string;
  /** Environment used as fallback for `HERMES_HOME` / `WHOMBAT_COMMANDS_HOME`. */
  env?: NodeJS.ProcessEnv;
  /** Permit reading/writing files with `nlink > 1` (default false to prevent hard-link escapes). */
  allowHardLinks?: boolean;
}

export interface PathCheckResult {
  resolved: string;
  followedSymlink: boolean;
}

/** Collects home directories whose credential stores (`.ssh`, `.aws`, `.netrc`, ...) are always blocked. */
function credentialGuardHomes(commandsHome?: string, envHome?: string): string[] {
  const raw = new Set<string>([homedir()]);
  if (commandsHome?.trim().startsWith('/')) raw.add(commandsHome.trim());
  if (envHome?.trim().startsWith('/')) raw.add(envHome.trim());
  const resolved: string[] = [];
  for (const h of raw) {
    resolved.push(canonicalizeExistingPrefixSync(h));
  }
  return [...new Set(resolved)];
}

/**
 * Checks that `rawPath` is safe for `mode` (`read` or `write`) under the turn's path guards.
 * Throws `PathGuardError` on any violation; returns the canonical resolved path when allowed.
 */
export async function checkToolPath(
  rawPath: string,
  mode: 'read' | 'write',
  config: PathGuardConfig,
): Promise<PathCheckResult> {
  const env = config.env ?? process.env;
  const commandsHome = config.commandsHome ?? env.WHOMBAT_COMMANDS_HOME?.trim() ?? undefined;
  const hermesHomeRaw = config.hermesHome ?? env.HERMES_HOME?.trim() ?? undefined;
  const cwdResolved = canonicalizeExistingPrefixSync(config.cwd);

  const {
    resolved,
    hops,
    followedSymlink,
    stat: resolvedStat,
  } = await resolveWithSymlinks(rawPath, cwdResolved, commandsHome);

  // 1. Check profile boundaries (`$HERMES_HOME`): closed except read-only `skills/` (never `.whombat` or `.hub`),
  // and completely closed (including skills and the enclosing owner profile) for outsider `profiles/_feedback` turns.
  let insideReadableSkills = false;
  if (hermesHomeRaw && isAbsolute(hermesHomeRaw)) {
    const hermesHome = canonicalizeExistingPrefixSync(hermesHomeRaw);
    const isOutsiderProfile = hermesHome.endsWith('/profiles/_feedback');
    const enclosingOwner = isOutsiderProfile ? dirname(dirname(hermesHome)) : null;
    const skillsDir = join(hermesHome, 'skills');
    const skillsStateDir = join(skillsDir, SKILLS_STATE_DIR);
    const skillsHubDir = join(skillsDir, SKILLS_HUB_DIR);

    for (const candidate of [resolved, ...hops]) {
      if (isInsideDir(candidate, skillsStateDir) || isInsideDir(candidate, skillsHubDir)) {
        throw new PathGuardError(
          'forbidden',
          'That folder is Whombat’s own profile data and cannot be accessed with file tools.',
        );
      }
      if (isInsideDir(candidate, hermesHome)) {
        if (!isOutsiderProfile && mode === 'read' && isInsideDir(candidate, skillsDir)) {
          if (candidate === resolved) insideReadableSkills = true;
        } else {
          throw new PathGuardError(
            'forbidden',
            mode === 'write'
              ? 'Files inside Whombat’s profile (including read-only skills) cannot be changed with file tools.'
              : 'That folder is Whombat’s own (your memory, sessions and sign-ins): use your memory and session tools instead.',
          );
        }
      }
      if (enclosingOwner && enclosingOwner !== '/' && isInsideDir(candidate, enclosingOwner)) {
        throw new PathGuardError(
          'forbidden',
          'That folder belongs to the owner’s profile and cannot be accessed from an outsider turn.',
        );
      }
    }
  }

  // 2. Check explicit forbidden paths and private CLI sign-in homes (`$CLAUDE_CONFIG_DIR`, `$CODEX_HOME`).
  const rawForbidden: string[] = [...(config.forbiddenPaths ?? [])];
  for (const key of SIGN_IN_HOME_ENVS) {
    const val = env[key]?.trim();
    if (val && isAbsolute(val)) rawForbidden.push(val);
  }
  if (rawForbidden.length > 0) {
    const forbidden = rawForbidden
      .filter((p) => p && isAbsolute(p))
      .map((p) => canonicalizeExistingPrefixSync(p));
    for (const candidate of [resolved, ...hops]) {
      if (forbidden.some((root) => isInsideDir(candidate, root))) {
        throw new PathGuardError(
          'forbidden',
          'That folder is private to Whombat’s sign-ins or runtime and cannot be accessed with file tools.',
        );
      }
    }
  }

  // 3. Check sensitive system paths on write.
  if (mode === 'write' && isSensitiveSystemPath(resolved)) {
    throw new PathGuardError('forbidden', `Refusing to write to sensitive system path: '${rawPath}'.`);
  }

  // 4. Check home credential files and directories (`.ssh`, `.aws`, `.claude`, `.codex`, `.netrc`, ...).
  const homes = credentialGuardHomes(commandsHome, env.HOME);
  for (const home of homes) {
    for (const file of HOME_CREDENTIAL_FILES) {
      const deniedFile = canonicalizeExistingPrefixSync(join(home, file));
      if (resolved === deniedFile) {
        throw new PathGuardError('forbidden', `Access denied: '${rawPath}' is a protected credential file.`);
      }
    }
    for (const dir of HOME_CREDENTIAL_DIRS) {
      const deniedDir = canonicalizeExistingPrefixSync(join(home, dir));
      if (isInsideDir(resolved, deniedDir)) {
        throw new PathGuardError(
          'forbidden',
          `Access denied: '${rawPath}' is inside a protected credential directory.`,
        );
      }
    }
  }

  // 5. Block secret-bearing project `.env` files everywhere on disk (`.env.example` stays allowed).
  if (isBlockedEnvFile(resolved)) {
    throw new PathGuardError(
      'forbidden',
      `Access denied: '${rawPath}' is a secret-bearing environment file. Read .env.example if you need its shape.`,
    );
  }

  // 6. Containment inside allowed folders (no escapes via `..` or symlinks).
  const writableRootsRaw =
    config.allowedRoots && config.allowedRoots.length > 0
      ? [...config.allowedRoots]
      : [cwdResolved, ...(commandsHome && isAbsolute(commandsHome) ? [commandsHome] : [])];
  const writableRoots = writableRootsRaw.map((r) => canonicalizeExistingPrefixSync(r));
  const readOnlyRoots = (config.readOnlyRoots ?? []).map((r) => canonicalizeExistingPrefixSync(r));

  if (mode === 'write') {
    if (!writableRoots.some((root) => isInsideDir(resolved, root))) {
      throw new PathGuardError(
        'outside',
        `Write denied: '${rawPath}' resolves outside the allowed folders for this turn.`,
      );
    }
  } else {
    const allowedForRead =
      insideReadableSkills ||
      writableRoots.some((root) => isInsideDir(resolved, root)) ||
      readOnlyRoots.some((root) => isInsideDir(resolved, root));
    if (!allowedForRead) {
      throw new PathGuardError(
        'outside',
        `Read denied: '${rawPath}' resolves outside the allowed folders for this turn.`,
      );
    }
  }

  // 7. Block hard-linked regular files (`nlink > 1`) so an inode outside the allowed roots cannot be
  // read or edited through a link inside the workspace. Nix-store read-only roots may deduplicate files.
  const nixStoreReadOnly =
    mode === 'read' &&
    isInsideDir(resolved, '/nix/store') &&
    readOnlyRoots.some((root) => isInsideDir(resolved, root));
  if (!config.allowHardLinks && !nixStoreReadOnly && resolvedStat?.isFile() && resolvedStat.nlink > 1) {
    throw new PathGuardError(
      'forbidden',
      `Access denied: '${rawPath}' has multiple hard links and cannot be accessed with file tools.`,
    );
  }

  return { resolved, followedSymlink };
}

/** A compiled file glob: `test` says whether a POSIX relative path matches it. */
export interface GlobMatcher {
  test(path: string): boolean;
}

type CharTest = (ch: string) => boolean;

const anyChar: CharTest = () => true;
const notSlash: CharTest = (ch) => ch !== '/';
const isChar =
  (c: string): CharTest =>
  (ch) =>
    ch === c;

/** `[abc]`, `[a-z]`, `[!abc]` / `[^abc]`. A class never matches `/`, so it stays inside one path part. */
function classTest(rawBody: string): CharTest {
  const negate = rawBody.startsWith('!') || rawBody.startsWith('^');
  const body = negate ? rawBody.slice(1) : rawBody;
  const ranges: Array<[string, string]> = [];
  for (let j = 0; j < body.length; j += 1) {
    const from = body[j] as string;
    if (body[j + 1] === '-' && j + 2 < body.length) {
      ranges.push([from, body[j + 2] as string]);
      j += 2;
    } else {
      ranges.push([from, from]);
    }
  }
  return (ch) => ch !== '/' && ranges.some(([lo, hi]) => ch >= lo && ch <= hi) !== negate;
}

/**
 * Compiles a file glob pattern (`*`, `**`, `?`, `[abc]`, `[!abc]`, `{a,b}`) into a matcher for POSIX relative paths.
 * It follows every way the pattern can match at once instead of backtracking, so a pattern with many stars costs
 * at most the path's length times the pattern's: a backtracking regex took seconds to hours on one name, and while
 * it ran Digger couldn't even read a Stop.
 */
export function compileGlob(pattern: string): GlobMatcher {
  const clean = posix.normalize(pattern).replace(/^\.\//, '');
  // A small automaton: each state has character steps to other states and free steps that consume nothing.
  const steps: Array<Array<{ to: number; test: CharTest }>> = [[]];
  const free: number[][] = [[]];
  const state = (): number => {
    steps.push([]);
    free.push([]);
    return steps.length - 1;
  };
  let cur = 0;
  const step = (test: CharTest): void => {
    const next = state();
    steps[cur]?.push({ to: next, test });
    cur = next;
  };
  const repeat = (test: CharTest): void => {
    const next = state();
    free[cur]?.push(next);
    steps[next]?.push({ to: next, test });
    cur = next;
  };

  let i = 0;
  while (i < clean.length) {
    const ch = clean[i] as string;
    if (ch === '*') {
      if (clean[i + 1] === '*') {
        while (clean[i] === '*') i += 1;
        if (clean[i] === '/') {
          // `**/`: nothing, or any path ending in `/`.
          i += 1;
          const inner = state();
          const after = state();
          free[cur]?.push(after, inner);
          steps[inner]?.push({ to: inner, test: anyChar }, { to: after, test: isChar('/') });
          cur = after;
        } else {
          repeat(anyChar);
        }
      } else {
        i += 1;
        repeat(notSlash);
      }
      continue;
    }
    if (ch === '?') {
      i += 1;
      step(notSlash);
      continue;
    }
    if (ch === '[') {
      const end = clean.indexOf(']', i + 1);
      if (end === -1) {
        step(isChar('['));
        i += 1;
      } else {
        step(classTest(clean.slice(i + 1, end)));
        i = end + 1;
      }
      continue;
    }
    if (ch === '{') {
      const end = clean.indexOf('}', i + 1);
      if (end === -1) {
        step(isChar('{'));
        i += 1;
      } else {
        // Each alternative may use `*` and `?`; everything else in it is literal.
        const from = cur;
        const joined = state();
        for (const part of clean.slice(i + 1, end).split(',')) {
          cur = from;
          for (let j = 0; j < part.length; j += 1) {
            const c = part[j] as string;
            if (c === '*') repeat(notSlash);
            else if (c === '?') step(notSlash);
            else step(isChar(c));
          }
          free[cur]?.push(joined);
        }
        cur = joined;
        i = end + 1;
      }
      continue;
    }
    step(isChar(ch));
    i += 1;
  }

  const accept = cur;
  // Every state reachable from each state by free steps alone, itself included.
  const reach = free.map((_, origin) => {
    const seen = new Set<number>([origin]);
    const todo = [origin];
    while (todo.length > 0) {
      for (const next of free[todo.pop() as number] ?? []) {
        if (!seen.has(next)) {
          seen.add(next);
          todo.push(next);
        }
      }
    }
    return [...seen];
  });
  const start = reach[0] ?? [0];
  const mark = new Array<number>(steps.length).fill(0);
  let round = 0;

  return {
    test(path: string): boolean {
      let current = start;
      for (let k = 0; k < path.length; k += 1) {
        const ch = path[k] as string;
        round += 1;
        const next: number[] = [];
        for (const s of current) {
          for (const { to, test } of steps[s] ?? []) {
            if (!test(ch)) continue;
            for (const r of reach[to] ?? []) {
              if (mark[r] !== round) {
                mark[r] = round;
                next.push(r);
              }
            }
          }
        }
        if (next.length === 0) return false;
        current = next;
      }
      return current.includes(accept);
    },
  };
}
