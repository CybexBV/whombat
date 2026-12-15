/**
 * Frozen pre-optimization Path 11 baseline (exact behavior at commit `7d8e2472a3`, before
 * per-call compiled path-guard policies, single-handle `O_NOFOLLOW`/`O_NONBLOCK` bounded reads,
 * streaming batched directory search, sound ASCII literal prefiltering, and the warm
 * `GrepWorkerPool`).
 *
 * Used by `scripts/perf/paths/11-digger-walk-guard.ts` and
 * `scripts/perf/tests/11-digger-walk-guard.test.ts` so reproducible before/after benchmarks and
 * equivalence checks compare the actual integrated `@whombat/digger` implementation against the
 * original baseline.
 */
import { type Dirent, realpathSync, type Stats } from 'node:fs';
import { lstat, open, readdir, readFile, readlink, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, normalize, posix, relative, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { makeToolResult } from '@whombat/digger/tools/output';
import {
  compileGlob,
  expandHome,
  isBlockedDevicePath,
  isBlockedEnvFile,
  isNtNamespacePath,
  isSensitiveSystemPath,
  type PathCheckResult,
  type PathGuardConfig,
  PathGuardError,
  type ResolvedSymlinkPath,
  SKILLS_HUB_DIR,
  SKILLS_STATE_DIR,
} from '@whombat/digger/tools/paths';
import type { DiggerTool, ToolContext } from '@whombat/digger/tools/types';

const MAX_SYMLINK_HOPS = 40;
const MAX_GREP_FILE_BYTES = 5 * 1024 * 1024;
const BINARY_SNIFF_BYTES = 8192;
const DEFAULT_GLOB_LIMIT = 200;
const MAX_GLOB_LIMIT = 2000;
const DEFAULT_GREP_LIMIT = 100;
const MAX_GREP_LIMIT = 1000;
const MAX_GREP_CONTEXT = 10;
const DEFAULT_GREP_DEADLINE_MS = 30_000;
const DEFAULT_SKIP_DIRS = new Set(['.git', 'node_modules']);

const HOME_CREDENTIAL_FILES = [
  '.netrc',
  '_netrc',
  '.pgpass',
  '.npmrc',
  '.pypirc',
  '.git-credentials',
] as const;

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

const SIGN_IN_HOME_ENVS = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME'] as const;

function isInsideDirBaseline(candidate: string, root: string): boolean {
  const cleanRoot = root === '/' ? '/' : root.replace(/\/+$/, '');
  const cleanCandidate = candidate === '/' ? '/' : candidate.replace(/\/+$/, '');
  if (cleanCandidate === cleanRoot) return true;
  if (cleanRoot === '/') return cleanCandidate.startsWith('/');
  return cleanCandidate.startsWith(`${cleanRoot}/`);
}

function canonicalizeExistingPrefixSyncBaseline(absPath: string): string {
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

function isBlockedDevicePathBaseline(absPath: string): boolean {
  return isBlockedDevicePath(normalize(absPath));
}

export async function resolveWithSymlinksBaseline(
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

  if (isBlockedDevicePathBaseline(anchored)) {
    throw new PathGuardError('forbidden', `Access denied: '${rawPath}' is a blocked device or process file.`);
  }

  const queue = anchored.split('/').filter(Boolean);
  let stack: string[] = [];
  const hops: string[] = [];
  let symlinkCount = 0;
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
    if (isBlockedDevicePathBaseline(candidate)) {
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
      if (isBlockedDevicePathBaseline(nextTarget)) {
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
  if (isBlockedDevicePathBaseline(resolved)) {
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

function credentialGuardHomesBaseline(commandsHome?: string, envHome?: string): string[] {
  const raw = new Set<string>([homedir()]);
  if (commandsHome?.trim().startsWith('/')) raw.add(commandsHome.trim());
  if (envHome?.trim().startsWith('/')) raw.add(envHome.trim());
  const resolved: string[] = [];
  for (const h of raw) {
    resolved.push(canonicalizeExistingPrefixSyncBaseline(h));
  }
  return [...new Set(resolved)];
}

export async function checkToolPathBaseline(
  rawPath: string,
  mode: 'read' | 'write',
  config: PathGuardConfig,
): Promise<PathCheckResult> {
  const env = config.env ?? process.env;
  const commandsHome = config.commandsHome ?? env.WHOMBAT_COMMANDS_HOME?.trim() ?? undefined;
  const hermesHomeRaw = config.hermesHome ?? env.HERMES_HOME?.trim() ?? undefined;
  const cwdResolved = canonicalizeExistingPrefixSyncBaseline(config.cwd);

  const {
    resolved,
    hops,
    followedSymlink,
    stat: resolvedStat,
  } = await resolveWithSymlinksBaseline(rawPath, cwdResolved, commandsHome);

  let insideReadableSkills = false;
  if (hermesHomeRaw && isAbsolute(hermesHomeRaw)) {
    const hermesHome = canonicalizeExistingPrefixSyncBaseline(hermesHomeRaw);
    const isOutsiderProfile = hermesHome.endsWith('/profiles/_feedback');
    const enclosingOwner = isOutsiderProfile ? dirname(dirname(hermesHome)) : null;
    const skillsDir = join(hermesHome, 'skills');
    const skillsStateDir = join(skillsDir, SKILLS_STATE_DIR);
    const skillsHubDir = join(skillsDir, SKILLS_HUB_DIR);

    for (const candidate of [resolved, ...hops]) {
      if (isInsideDirBaseline(candidate, skillsStateDir) || isInsideDirBaseline(candidate, skillsHubDir)) {
        throw new PathGuardError(
          'forbidden',
          'That folder is Whombat’s own profile data and cannot be accessed with file tools.',
        );
      }
      if (isInsideDirBaseline(candidate, hermesHome)) {
        if (!isOutsiderProfile && mode === 'read' && isInsideDirBaseline(candidate, skillsDir)) {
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
      if (enclosingOwner && enclosingOwner !== '/' && isInsideDirBaseline(candidate, enclosingOwner)) {
        throw new PathGuardError(
          'forbidden',
          'That folder belongs to the owner’s profile and cannot be accessed from an outsider turn.',
        );
      }
    }
  }

  const rawForbidden: string[] = [...(config.forbiddenPaths ?? [])];
  for (const key of SIGN_IN_HOME_ENVS) {
    const val = env[key]?.trim();
    if (val && isAbsolute(val)) rawForbidden.push(val);
  }
  if (rawForbidden.length > 0) {
    const forbidden = rawForbidden
      .filter((p) => p && isAbsolute(p))
      .map((p) => canonicalizeExistingPrefixSyncBaseline(p));
    for (const candidate of [resolved, ...hops]) {
      if (forbidden.some((root) => isInsideDirBaseline(candidate, root))) {
        throw new PathGuardError(
          'forbidden',
          'That folder is private to Whombat’s sign-ins or runtime and cannot be accessed with file tools.',
        );
      }
    }
  }

  if (mode === 'write' && isSensitiveSystemPath(resolved)) {
    throw new PathGuardError('forbidden', `Refusing to write to sensitive system path: '${rawPath}'.`);
  }

  const homes = credentialGuardHomesBaseline(commandsHome, env.HOME);
  for (const home of homes) {
    for (const file of HOME_CREDENTIAL_FILES) {
      const deniedFile = canonicalizeExistingPrefixSyncBaseline(join(home, file));
      if (resolved === deniedFile) {
        throw new PathGuardError('forbidden', `Access denied: '${rawPath}' is a protected credential file.`);
      }
    }
    for (const dir of HOME_CREDENTIAL_DIRS) {
      const deniedDir = canonicalizeExistingPrefixSyncBaseline(join(home, dir));
      if (isInsideDirBaseline(resolved, deniedDir)) {
        throw new PathGuardError(
          'forbidden',
          `Access denied: '${rawPath}' is inside a protected credential directory.`,
        );
      }
    }
  }

  if (isBlockedEnvFile(resolved)) {
    throw new PathGuardError(
      'forbidden',
      `Access denied: '${rawPath}' is a secret-bearing environment file. Read .env.example if you need its shape.`,
    );
  }

  const writableRootsRaw =
    config.allowedRoots && config.allowedRoots.length > 0
      ? [...config.allowedRoots]
      : [cwdResolved, ...(commandsHome && isAbsolute(commandsHome) ? [commandsHome] : [])];
  const writableRoots = writableRootsRaw.map((r) => canonicalizeExistingPrefixSyncBaseline(r));
  const readOnlyRoots = (config.readOnlyRoots ?? []).map((r) => canonicalizeExistingPrefixSyncBaseline(r));

  if (mode === 'write') {
    if (!writableRoots.some((root) => isInsideDirBaseline(resolved, root))) {
      throw new PathGuardError(
        'outside',
        `Write denied: '${rawPath}' resolves outside the allowed folders for this turn.`,
      );
    }
  } else {
    const allowedForRead =
      insideReadableSkills ||
      writableRoots.some((root) => isInsideDirBaseline(resolved, root)) ||
      readOnlyRoots.some((root) => isInsideDirBaseline(resolved, root));
    if (!allowedForRead) {
      throw new PathGuardError(
        'outside',
        `Read denied: '${rawPath}' resolves outside the allowed folders for this turn.`,
      );
    }
  }

  const nixStoreReadOnly =
    mode === 'read' &&
    isInsideDirBaseline(resolved, '/nix/store') &&
    readOnlyRoots.some((root) => isInsideDirBaseline(resolved, root));
  if (!config.allowHardLinks && !nixStoreReadOnly && resolvedStat?.isFile() && resolvedStat.nlink > 1) {
    throw new PathGuardError(
      'forbidden',
      `Access denied: '${rawPath}' has multiple hard links and cannot be accessed with file tools.`,
    );
  }

  return { resolved, followedSymlink };
}

const BASELINE_WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const pattern = new RegExp(workerData.source, workerData.flags);
parentPort.on('message', (job) => {
  const text = job.text;
  const found = [];
  let start = 0;
  for (let index = 0; found.length < job.max; index += 1) {
    let end = text.indexOf('\\n', start);
    const last = end === -1;
    if (last) {
      if (start === text.length) break;
      end = text.length;
    }
    let line = text.slice(start, end);
    if (!last && line.endsWith('\\r')) line = line.slice(0, -1);
    if (pattern.test(line)) found.push(index);
    if (last) break;
    start = end + 1;
  }
  parentPort.postMessage({ id: job.id, found });
});
`;

class LineMatchStoppedBaseline extends Error {
  readonly reason: 'deadline' | 'cancelled' | 'failed';
  constructor(reason: 'deadline' | 'cancelled' | 'failed', message: string) {
    super(message);
    this.reason = reason;
  }
}

class LineMatcherBaseline {
  readonly #source: string;
  readonly #flags: string;
  readonly #signal: AbortSignal;
  #worker: Worker | null = null;
  #online: Promise<void> | null = null;
  #pending: {
    id: number;
    resolve: (f: number[]) => void;
    reject: (e: LineMatchStoppedBaseline) => void;
  } | null = null;
  #stopped: LineMatchStoppedBaseline | null = null;
  #budgetMs: number;
  #nextId = 0;
  readonly #onAbort = () => this.#stop(new LineMatchStoppedBaseline('cancelled', 'cancelled'));

  constructor(options: { source: string; flags: string; deadlineMs: number; signal: AbortSignal }) {
    this.#source = options.source;
    this.#flags = options.flags;
    this.#signal = options.signal;
    this.#budgetMs = options.deadlineMs;
    if (options.signal.aborted) this.#onAbort();
    else options.signal.addEventListener('abort', this.#onAbort, { once: true });
  }

  async matchingLines(text: string, max: number): Promise<number[]> {
    if (this.#stopped) throw this.#stopped;
    if (max <= 0) return [];
    const worker = this.#start();
    await this.#online;
    if (this.#stopped) throw this.#stopped;
    const id = ++this.#nextId;
    const startedAt = performance.now();
    return new Promise<number[]>((resolve, reject) => {
      const timer = setTimeout(
        () => this.#stop(new LineMatchStoppedBaseline('deadline', 'matching took too long')),
        Math.max(0, this.#budgetMs),
      );
      this.#pending = {
        id,
        resolve: (found) => {
          clearTimeout(timer);
          this.#budgetMs -= performance.now() - startedAt;
          resolve(found);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      worker.postMessage({ id, text, max });
    });
  }

  close(): void {
    this.#signal.removeEventListener('abort', this.#onAbort);
    this.#stop(new LineMatchStoppedBaseline('cancelled', 'finished'));
  }

  #start(): Worker {
    if (this.#worker) return this.#worker;
    const worker = new Worker(BASELINE_WORKER_SOURCE, {
      eval: true,
      workerData: { source: this.#source, flags: this.#flags },
      resourceLimits: { maxOldGenerationSizeMb: 64 },
    });
    this.#worker = worker;
    this.#online = new Promise<void>((resolve) => {
      worker.once('online', resolve);
      worker.once('exit', () => resolve());
    });
    worker.on('message', (reply: { id: number; found: number[] }) => {
      const pending = this.#pending;
      if (!pending || pending.id !== reply.id) return;
      this.#pending = null;
      pending.resolve(reply.found);
    });
    worker.once('error', (err: unknown) => {
      this.#stop(new LineMatchStoppedBaseline('failed', err instanceof Error ? err.message : String(err)));
    });
    worker.once('exit', () => {
      if (this.#worker === worker) {
        this.#stop(new LineMatchStoppedBaseline('failed', 'the matching stopped unexpectedly'));
      }
    });
    return worker;
  }

  #stop(reason: LineMatchStoppedBaseline): void {
    if (!this.#stopped) this.#stopped = reason;
    const pending = this.#pending;
    this.#pending = null;
    pending?.reject(this.#stopped);
    const worker = this.#worker;
    this.#worker = null;
    if (worker) void worker.terminate();
  }
}

type Obj = Record<string, unknown>;
const asObject = (v: unknown): Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : {};
const clampInt = (v: unknown, fb: number, min: number, max: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, Math.floor(v))) : fb;

function guardConfigFrom(ctx: ToolContext): PathGuardConfig {
  return {
    cwd: ctx.cwd,
    ...(ctx.allowedRoots ? { allowedRoots: ctx.allowedRoots } : {}),
    ...(ctx.readOnlyRoots ? { readOnlyRoots: ctx.readOnlyRoots } : {}),
    ...(ctx.forbiddenPaths ? { forbiddenPaths: ctx.forbiddenPaths } : {}),
    ...(ctx.hermesHome ? { hermesHome: ctx.hermesHome } : {}),
    ...(ctx.commandsHome ? { commandsHome: ctx.commandsHome } : {}),
    ...(ctx.env ? { env: ctx.env } : {}),
  };
}

async function isBinaryFileBaseline(absPath: string): Promise<boolean> {
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(absPath, 'r');
    const buf = Buffer.alloc(BINARY_SNIFF_BYTES);
    const { bytesRead } = await handle.read(buf, 0, BINARY_SNIFF_BYTES, 0);
    for (let i = 0; i < bytesRead; i += 1) {
      if (buf[i] === 0) return true;
    }
    return false;
  } finally {
    await handle?.close().catch(() => {});
  }
}

function splitLinesBaseline(content: string): string[] {
  if (content.length === 0) return [];
  const normalized = content.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (normalized.endsWith('\n')) lines.pop();
  return lines;
}

function failGuard(err: unknown) {
  if (err instanceof PathGuardError) {
    return makeToolResult({
      ok: false,
      output: err.message,
      error: err.code === 'invalid' ? 'error' : 'denied',
    });
  }
  return makeToolResult({
    ok: false,
    output: err instanceof Error ? err.message : String(err),
    error: 'error',
  });
}

function splitAbsoluteGlob(
  pattern: string,
  commandsHome?: string,
): { root: string; relativePattern: string } {
  const expanded = expandHome(pattern, commandsHome);
  const firstWildcard = expanded.search(/[*?[{]/);
  if (firstWildcard === -1) {
    return { root: dirname(expanded), relativePattern: basename(expanded) };
  }
  const fixed = expanded.slice(0, firstWildcard);
  const slash = fixed.lastIndexOf('/');
  return {
    root: slash <= 0 ? '/' : fixed.slice(0, slash),
    relativePattern: expanded.slice(slash + 1) || '**/*',
  };
}

async function walkSafeFilesBaseline(params: {
  baseDir: string;
  config: PathGuardConfig;
  signal: AbortSignal;
  includeHiddenDirs: ReadonlySet<string>;
  onFile: (absPath: string, relPosix: string) => Promise<boolean> | boolean;
}): Promise<void> {
  const visitedDirs = new Set<string>();
  const walk = async (currentDir: string, relPrefix: string): Promise<boolean> => {
    if (params.signal.aborted) return false;
    let dirStat: Stats;
    try {
      dirStat = await stat(currentDir);
    } catch {
      return true;
    }
    if (!dirStat.isDirectory()) return true;
    const dirKey = `${dirStat.dev}:${dirStat.ino}`;
    if (visitedDirs.has(dirKey)) return true;
    visitedDirs.add(dirKey);

    let entries: Dirent[];
    try {
      entries = await readdir(currentDir, { withFileTypes: true });
    } catch {
      return true;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    for (const entry of entries) {
      if (params.signal.aborted) return false;
      if (DEFAULT_SKIP_DIRS.has(entry.name) && !params.includeHiddenDirs.has(entry.name)) continue;
      const fullPath = join(currentDir, entry.name);
      const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      let checked: { resolved: string };
      try {
        checked = await checkToolPathBaseline(fullPath, 'read', params.config);
      } catch {
        continue;
      }
      let targetStat: Stats;
      try {
        targetStat = await stat(checked.resolved);
      } catch {
        continue;
      }
      if (targetStat.isDirectory()) {
        if (!(await walk(checked.resolved, relPosix))) return false;
      } else if (targetStat.isFile()) {
        if (!(await params.onFile(checked.resolved, relPosix))) return false;
      }
    }
    return true;
  };
  await walk(params.baseDir, '');
}

export function createGlobToolBaseline(): DiggerTool {
  return {
    name: 'Glob',
    description: 'List or find files matching a glob pattern (for example "**/*.ts") within allowed folders.',
    category: 'search',
    readOnly: true,
    parallelSafe: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(input, ctx) {
      if (ctx.signal.aborted) {
        return makeToolResult({ ok: false, output: 'Glob cancelled.', error: 'cancelled' });
      }
      const args = asObject(input);
      const rawPattern =
        typeof args.pattern === 'string' && args.pattern.trim() ? args.pattern.trim() : '**/*';
      const limit = clampInt(args.limit, DEFAULT_GLOB_LIMIT, 1, MAX_GLOB_LIMIT);
      if (rawPattern.includes('\0')) {
        return makeToolResult({
          ok: false,
          output: 'Glob pattern must not contain null bytes.',
          error: 'error',
        });
      }
      if (/(^|\/)\.\.(\/|$)/.test(rawPattern)) {
        return makeToolResult({
          ok: false,
          output: 'Glob pattern must not traverse parent directories with "..". Set path instead.',
          error: 'denied',
        });
      }
      const config = guardConfigFrom(ctx);
      let baseRaw = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : ctx.cwd;
      let matchPattern = rawPattern;
      if (isAbsolute(rawPattern) || rawPattern.startsWith('~')) {
        try {
          const split = splitAbsoluteGlob(rawPattern, ctx.commandsHome ?? ctx.env?.WHOMBAT_COMMANDS_HOME);
          baseRaw = split.root;
          matchPattern = split.relativePattern;
        } catch (err) {
          return failGuard(err);
        }
      }
      let baseDir: string;
      try {
        ({ resolved: baseDir } = await checkToolPathBaseline(baseRaw, 'read', config));
      } catch (err) {
        return failGuard(err);
      }
      let st: Stats;
      try {
        st = await stat(baseDir);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        return makeToolResult({
          ok: false,
          output:
            code === 'ENOENT'
              ? `Directory not found: ${baseRaw}`
              : `Cannot search ${baseRaw}: ${code ?? (err as Error).message}`,
          error: 'error',
          paths: [baseDir],
        });
      }
      if (!st.isDirectory()) {
        return makeToolResult({
          ok: false,
          output: `'${baseRaw}' is not a directory.`,
          error: 'error',
          paths: [baseDir],
        });
      }
      const matcher = compileGlob(matchPattern);
      const includeHidden = new Set<string>();
      if (matchPattern.includes('.git')) includeHidden.add('.git');
      if (matchPattern.includes('node_modules')) includeHidden.add('node_modules');
      const matches: string[] = [];
      let truncated = false;
      await walkSafeFilesBaseline({
        baseDir,
        config,
        signal: ctx.signal,
        includeHiddenDirs: includeHidden,
        onFile(_absPath, relPosix) {
          if (!matcher.test(relPosix)) return true;
          if (matches.length >= limit) {
            truncated = true;
            return false;
          }
          matches.push(relPosix);
          return true;
        },
      });
      if (ctx.signal.aborted) {
        return makeToolResult({ ok: false, output: 'Glob cancelled.', error: 'cancelled', paths: [baseDir] });
      }
      if (matches.length === 0) {
        return makeToolResult({ ok: true, output: '(no matching files)', paths: [baseDir] });
      }
      let output = matches.join('\n');
      if (truncated) output += `\n\n[Results capped at ${limit} files.]`;
      return makeToolResult({ ok: true, output, paths: [baseDir] });
    },
  };
}

function formatSeconds(ms: number): string {
  const seconds = ms / 1000;
  return seconds >= 1 ? `${Math.round(seconds)} s` : `${seconds.toFixed(1)} s`;
}

export function createGrepToolBaseline(options: { deadlineMs?: number } = {}): DiggerTool {
  const deadlineMs = options.deadlineMs ?? DEFAULT_GREP_DEADLINE_MS;
  return {
    name: 'Grep',
    description: 'Search file contents with a regular expression within allowed folders.',
    category: 'search',
    readOnly: true,
    parallelSafe: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(input, ctx) {
      if (ctx.signal.aborted) {
        return makeToolResult({ ok: false, output: 'Grep cancelled.', error: 'cancelled' });
      }
      const args = asObject(input);
      if (typeof args.pattern !== 'string' || args.pattern.length === 0) {
        return makeToolResult({ ok: false, output: 'Grep requires a non-empty pattern.', error: 'error' });
      }
      const caseInsensitive = args.case_insensitive === true;
      const flags = caseInsensitive ? 'i' : '';
      try {
        new RegExp(args.pattern, flags);
      } catch (err) {
        return makeToolResult({
          ok: false,
          output: `Invalid regular expression '${args.pattern}': ${err instanceof Error ? err.message : String(err)}`,
          error: 'error',
        });
      }
      const contextLines = clampInt(args.context, 0, 0, MAX_GREP_CONTEXT);
      const limit = clampInt(args.limit, DEFAULT_GREP_LIMIT, 1, MAX_GREP_LIMIT);
      const fileGlob = typeof args.glob === 'string' && args.glob.trim() ? args.glob.trim() : null;
      const fileMatcher = fileGlob ? compileGlob(fileGlob.includes('/') ? fileGlob : `**/${fileGlob}`) : null;
      const config = guardConfigFrom(ctx);
      const rawTarget = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : ctx.cwd;
      let targetResolved: string;
      try {
        ({ resolved: targetResolved } = await checkToolPathBaseline(rawTarget, 'read', config));
      } catch (err) {
        return failGuard(err);
      }
      let st: Stats;
      try {
        st = await stat(targetResolved);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        return makeToolResult({
          ok: false,
          output:
            code === 'ENOENT'
              ? `Path not found: ${rawTarget}`
              : `Cannot search ${rawTarget}: ${code ?? (err as Error).message}`,
          error: 'error',
          paths: [targetResolved],
        });
      }
      const hits: string[] = [];
      let matchCount = 0;
      let truncated = false;
      const pattern = args.pattern;
      const matcher = new LineMatcherBaseline({ source: pattern, flags, deadlineMs, signal: ctx.signal });
      const searchFile = async (absPath: string, displayPath: string): Promise<boolean> => {
        if (ctx.signal.aborted) return false;
        let fileStat: Stats;
        try {
          fileStat = await stat(absPath);
        } catch {
          return true;
        }
        if (!fileStat.isFile() || fileStat.size > MAX_GREP_FILE_BYTES) return true;
        if (await isBinaryFileBaseline(absPath)) return true;
        let text: string;
        try {
          text = await readFile(absPath, 'utf8');
        } catch {
          return true;
        }
        const found = await matcher.matchingLines(text, limit - matchCount + 1);
        if (found.length === 0) return true;
        const lines = splitLinesBaseline(text);
        const emitted = new Set<number>();
        for (const i of found) {
          if (matchCount >= limit) {
            truncated = true;
            return false;
          }
          matchCount += 1;
          const start = Math.max(0, i - contextLines);
          const end = Math.min(lines.length - 1, i + contextLines);
          for (let j = start; j <= end; j += 1) {
            if (emitted.has(j)) continue;
            emitted.add(j);
            const sep = j === i ? ':' : '-';
            hits.push(`${displayPath}${sep}${j + 1}${sep}${lines[j] ?? ''}`);
          }
        }
        return true;
      };
      try {
        if (st.isFile()) {
          const rel = relative(ctx.cwd, targetResolved);
          const display =
            rel && !rel.startsWith('..') ? rel.split('\\').join('/') : posix.basename(targetResolved);
          await searchFile(targetResolved, display);
        } else if (st.isDirectory()) {
          const includeHidden = new Set<string>();
          if (fileGlob?.includes('.git')) includeHidden.add('.git');
          if (fileGlob?.includes('node_modules')) includeHidden.add('node_modules');
          await walkSafeFilesBaseline({
            baseDir: targetResolved,
            config,
            signal: ctx.signal,
            includeHiddenDirs: includeHidden,
            async onFile(absPath, relPosix) {
              if (fileMatcher && !fileMatcher.test(relPosix)) return true;
              return searchFile(absPath, relPosix);
            },
          });
        }
      } catch (err) {
        if (ctx.signal.aborted || (err instanceof LineMatchStoppedBaseline && err.reason === 'cancelled')) {
          return makeToolResult({
            ok: false,
            output: 'Grep cancelled.',
            error: 'cancelled',
            paths: [targetResolved],
          });
        }
        if (!(err instanceof LineMatchStoppedBaseline)) throw err;
        return makeToolResult({
          ok: false,
          output:
            err.reason === 'deadline'
              ? `Grep stopped: the pattern '${pattern}' took longer than ${formatSeconds(deadlineMs)} to match. Try a simpler pattern or a narrower path.`
              : `Grep failed while matching '${pattern}': ${err.message}.`,
          error: 'error',
          paths: [targetResolved],
        });
      } finally {
        matcher.close();
      }
      if (ctx.signal.aborted) {
        return makeToolResult({
          ok: false,
          output: 'Grep cancelled.',
          error: 'cancelled',
          paths: [targetResolved],
        });
      }
      if (hits.length === 0) {
        return makeToolResult({ ok: true, output: '(no matches)', paths: [targetResolved] });
      }
      let output = hits.join('\n');
      if (truncated) output += `\n\n[Matches capped at ${limit}.]`;
      return makeToolResult({ ok: true, output, paths: [targetResolved] });
    },
  };
}
