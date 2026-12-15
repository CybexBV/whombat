/**
 * High-speed Digger File Walk, Path Guard, and Grep prototypes (Variants 11a & 11b).
 *
 * 11a: Per-call compiled `PathGuardPolicy` (static deny-list realpaths compiled ONCE per call,
 * zero whole-call directory realpath caching), fresh `lstat` on every entry, full hop checks on
 * any symlink, and single-handle `open(checked.resolved, O_RDONLY | O_NOFOLLOW)` + `fstat` +
 * in-memory 8 KB NUL sniff on the same `FileHandle`.
 * 11b: Warm `GrepWorkerPool` (4 persistent workers, 64 MiB heap cap, `terminate()` + respawn on
 * deadline/abort, user regex never on main thread) + strictly sound pure-ASCII literal prefilter
 * + deterministic order & truncation caps.
 */

import { type Dirent, constants as fsConstants, type Stats } from 'node:fs';
import { open, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, posix, relative } from 'node:path';
import { Worker } from 'node:worker_threads';
import { DEFAULT_GREP_DEADLINE_MS, LineMatcher, LineMatchStopped } from '@whombat/digger/tools/grep-worker';
import { makeToolResult } from '@whombat/digger/tools/output';
import {
  canonicalizeExistingPrefixSync,
  compileGlob,
  expandHome,
  isBlockedDevicePath,
  isBlockedEnvFile,
  isInsideDir,
  isSensitiveSystemPath,
  type PathCheckResult,
  type PathGuardConfig,
  PathGuardError,
  resolveWithSymlinks,
  SKILLS_HUB_DIR,
  SKILLS_STATE_DIR,
} from '@whombat/digger/tools/paths';
import type { DiggerTool, ToolContext, ToolResult } from '@whombat/digger/tools/types';

const MAX_GREP_FILE_BYTES = 5 * 1024 * 1024;
const BINARY_SNIFF_BYTES = 8192;
const DEFAULT_GLOB_LIMIT = 200;
const MAX_GLOB_LIMIT = 2000;
const DEFAULT_GREP_LIMIT = 100;
const MAX_GREP_LIMIT = 1000;
const MAX_GREP_CONTEXT = 10;
const DEFAULT_SKIP_DIRS = new Set(['.git', 'node_modules']);
const HOME_CRED_FILES = ['.netrc', '_netrc', '.pgpass', '.npmrc', '.pypirc', '.git-credentials'] as const;
const HOME_CRED_DIRS = [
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

export interface CompiledPathGuardPolicy {
  readonly cwdResolved: string;
  readonly commandsHome: string | undefined;
  readonly hermesHome: string | null;
  readonly isOutsiderProfile: boolean;
  readonly enclosingOwner: string | null;
  readonly skillsDir: string | null;
  readonly skillsStateDir: string | null;
  readonly skillsHubDir: string | null;
  readonly forbiddenRoots: readonly string[];
  readonly deniedCredFiles: ReadonlySet<string>;
  readonly deniedCredDirs: readonly string[];
  readonly writableRoots: readonly string[];
  readonly readOnlyRoots: readonly string[];
  readonly allowHardLinks: boolean;
}

export function compilePathGuardPolicy(config: PathGuardConfig): CompiledPathGuardPolicy {
  const env = config.env ?? process.env;
  const commandsHome = config.commandsHome ?? env.WHOMBAT_COMMANDS_HOME?.trim() ?? undefined;
  const hermesHomeRaw = config.hermesHome ?? env.HERMES_HOME?.trim() ?? undefined;
  const cwdResolved = canonicalizeExistingPrefixSync(config.cwd);

  let hermesHome: string | null = null;
  let isOutsiderProfile = false;
  let enclosingOwner: string | null = null;
  let skillsDir: string | null = null;
  let skillsStateDir: string | null = null;
  let skillsHubDir: string | null = null;
  if (hermesHomeRaw && isAbsolute(hermesHomeRaw)) {
    hermesHome = canonicalizeExistingPrefixSync(hermesHomeRaw);
    isOutsiderProfile = hermesHome.endsWith('/profiles/_feedback');
    enclosingOwner = isOutsiderProfile ? dirname(dirname(hermesHome)) : null;
    skillsDir = join(hermesHome, 'skills');
    skillsStateDir = join(skillsDir, SKILLS_STATE_DIR);
    skillsHubDir = join(skillsDir, SKILLS_HUB_DIR);
  }

  const rawForbidden = [...(config.forbiddenPaths ?? [])];
  for (const key of SIGN_IN_HOME_ENVS) {
    const val = env[key]?.trim();
    if (val && isAbsolute(val)) rawForbidden.push(val);
  }
  const forbiddenRoots = rawForbidden.filter((p) => p && isAbsolute(p)).map(canonicalizeExistingPrefixSync);

  const rawHomes = new Set<string>([homedir()]);
  if (commandsHome?.trim().startsWith('/')) rawHomes.add(commandsHome.trim());
  if (env.HOME?.trim().startsWith('/')) rawHomes.add(env.HOME.trim());
  const homes = [...new Set([...rawHomes].map(canonicalizeExistingPrefixSync))];

  const deniedCredFiles = new Set<string>();
  const deniedCredDirs: string[] = [];
  for (const home of homes) {
    for (const file of HOME_CRED_FILES) deniedCredFiles.add(canonicalizeExistingPrefixSync(join(home, file)));
    for (const dir of HOME_CRED_DIRS) deniedCredDirs.push(canonicalizeExistingPrefixSync(join(home, dir)));
  }

  const writableRaw =
    config.allowedRoots && config.allowedRoots.length > 0
      ? [...config.allowedRoots]
      : [cwdResolved, ...(commandsHome && isAbsolute(commandsHome) ? [commandsHome] : [])];
  return {
    cwdResolved,
    commandsHome,
    hermesHome,
    isOutsiderProfile,
    enclosingOwner,
    skillsDir,
    skillsStateDir,
    skillsHubDir,
    forbiddenRoots,
    deniedCredFiles,
    deniedCredDirs,
    writableRoots: writableRaw.map(canonicalizeExistingPrefixSync),
    readOnlyRoots: (config.readOnlyRoots ?? []).map(canonicalizeExistingPrefixSync),
    allowHardLinks: Boolean(config.allowHardLinks),
  };
}

const isNixStoreReadOnly = (resolved: string, mode: 'read' | 'write', p: CompiledPathGuardPolicy): boolean =>
  mode === 'read' &&
  isInsideDir(resolved, '/nix/store') &&
  p.readOnlyRoots.some((r) => isInsideDir(resolved, r));

function evaluateCompiledPolicy(
  rawPath: string,
  resolved: string,
  hops: readonly string[],
  mode: 'read' | 'write',
  resolvedStat: Stats | null,
  policy: CompiledPathGuardPolicy,
): void {
  if (isBlockedDevicePath(resolved)) {
    throw new PathGuardError(
      'forbidden',
      `Access denied: '${rawPath}' resolves to a blocked device or process path.`,
    );
  }
  let insideReadableSkills = false;
  if (policy.hermesHome !== null) {
    const check = (c: string, isFinal: boolean) => {
      if (
        (policy.skillsStateDir !== null && isInsideDir(c, policy.skillsStateDir)) ||
        (policy.skillsHubDir !== null && isInsideDir(c, policy.skillsHubDir))
      ) {
        throw new PathGuardError(
          'forbidden',
          'That folder is Whombat’s own profile data and cannot be accessed with file tools.',
        );
      }
      if (isInsideDir(c, policy.hermesHome as string)) {
        if (
          !policy.isOutsiderProfile &&
          mode === 'read' &&
          policy.skillsDir &&
          isInsideDir(c, policy.skillsDir)
        ) {
          if (isFinal) insideReadableSkills = true;
        } else {
          throw new PathGuardError(
            'forbidden',
            mode === 'write'
              ? 'Files inside Whombat’s profile (including read-only skills) cannot be changed with file tools.'
              : 'That folder is Whombat’s own (your memory, sessions and sign-ins): use your memory and session tools instead.',
          );
        }
      }
      if (policy.enclosingOwner && policy.enclosingOwner !== '/' && isInsideDir(c, policy.enclosingOwner)) {
        throw new PathGuardError(
          'forbidden',
          'That folder belongs to the owner’s profile and cannot be accessed from an outsider turn.',
        );
      }
    };
    check(resolved, true);
    for (const hop of hops) check(hop, false);
  }
  if (policy.forbiddenRoots.length > 0) {
    for (const c of [resolved, ...hops]) {
      if (policy.forbiddenRoots.some((root) => isInsideDir(c, root))) {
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
  if (policy.deniedCredFiles.has(resolved)) {
    throw new PathGuardError('forbidden', `Access denied: '${rawPath}' is a protected credential file.`);
  }
  if (policy.deniedCredDirs.some((dir) => isInsideDir(resolved, dir))) {
    throw new PathGuardError(
      'forbidden',
      `Access denied: '${rawPath}' is inside a protected credential directory.`,
    );
  }
  if (isBlockedEnvFile(resolved)) {
    throw new PathGuardError(
      'forbidden',
      `Access denied: '${rawPath}' is a secret-bearing environment file. Read .env.example if you need its shape.`,
    );
  }
  const inWritable = policy.writableRoots.some((r) => isInsideDir(resolved, r));
  if (mode === 'write') {
    if (!inWritable) {
      throw new PathGuardError(
        'outside',
        `Write denied: '${rawPath}' resolves outside the allowed folders for this turn.`,
      );
    }
  } else if (
    !insideReadableSkills &&
    !inWritable &&
    !policy.readOnlyRoots.some((r) => isInsideDir(resolved, r))
  ) {
    throw new PathGuardError(
      'outside',
      `Read denied: '${rawPath}' resolves outside the allowed folders for this turn.`,
    );
  }
  if (
    !policy.allowHardLinks &&
    !isNixStoreReadOnly(resolved, mode, policy) &&
    resolvedStat?.isFile() &&
    resolvedStat.nlink > 1
  ) {
    throw new PathGuardError(
      'forbidden',
      `Access denied: '${rawPath}' has multiple hard links and cannot be accessed with file tools.`,
    );
  }
}

export interface CompiledPathCheckResult extends PathCheckResult {
  readonly stat: Stats | null;
}

export async function checkToolPathCompiled(
  rawPath: string,
  mode: 'read' | 'write',
  policy: CompiledPathGuardPolicy,
): Promise<CompiledPathCheckResult> {
  const {
    resolved,
    hops,
    followedSymlink,
    stat: resolvedStat,
  } = await resolveWithSymlinks(rawPath, policy.cwdResolved, policy.commandsHome);
  evaluateCompiledPolicy(rawPath, resolved, hops, mode, resolvedStat, policy);
  return { resolved, followedSymlink, stat: resolvedStat };
}

/* Safe Walk + Single-Handle O_NOFOLLOW Read ----------------------------------------------------- */

type Obj = Record<string, unknown>;
const asObject = (v: unknown): Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : {};
const clampInt = (v: unknown, fb: number, lo: number, hi: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, Math.floor(v))) : fb;
const errRes = (output: string, error: 'error' | 'denied' | 'cancelled', paths?: string[]): ToolResult =>
  makeToolResult({ ok: false, output, error, ...(paths ? { paths } : {}) });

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

function splitLines(content: string): string[] {
  if (content.length === 0) return [];
  const norm = content.includes('\r\n') ? content.replace(/\r\n/g, '\n') : content;
  const lines = norm.split('\n');
  if (norm.endsWith('\n')) lines.pop();
  return lines;
}

function failGuard(err: unknown): ToolResult {
  if (err instanceof PathGuardError) return errRes(err.message, err.code === 'invalid' ? 'error' : 'denied');
  return errRes(err instanceof Error ? err.message : String(err), 'error');
}

function splitAbsoluteGlob(
  pattern: string,
  commandsHome?: string,
): { root: string; relativePattern: string } {
  const expanded = expandHome(pattern, commandsHome);
  const wild = expanded.search(/[*?[{]/);
  if (wild === -1) return { root: dirname(expanded), relativePattern: basename(expanded) };
  const slash = expanded.slice(0, wild).lastIndexOf('/');
  return {
    root: slash <= 0 ? '/' : expanded.slice(0, slash),
    relativePattern: expanded.slice(slash + 1) || '**/*',
  };
}

async function walkSafeFilesCompiled(params: {
  baseDir: string;
  policy: CompiledPathGuardPolicy;
  signal: AbortSignal;
  includeHiddenDirs: ReadonlySet<string>;
  onFile: (resolvedPath: string, relPosix: string, fileStat: Stats) => Promise<boolean> | boolean;
}): Promise<void> {
  const visited = new Set<string>();
  const walk = async (dir: string, relPrefix: string): Promise<boolean> => {
    if (params.signal.aborted) return false;
    let dirStat: Stats;
    try {
      dirStat = await stat(dir);
    } catch {
      return true;
    }
    if (!dirStat.isDirectory()) return true;
    const key = `${dirStat.dev}:${dirStat.ino}`;
    if (visited.has(key)) return true;
    visited.add(key);

    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return true;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    for (const entry of entries) {
      if (params.signal.aborted) return false;
      if (DEFAULT_SKIP_DIRS.has(entry.name) && !params.includeHiddenDirs.has(entry.name)) continue;
      const fullPath = join(dir, entry.name);
      const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      let resolvedPath: string;
      let targetStat: Stats | null;
      // Verify full ancestor resolution on every entry (never trusting parent directory state
      // across async turns) while reusing the per-call compiled static deny-list policy.
      try {
        const checked = await checkToolPathCompiled(fullPath, 'read', params.policy);
        resolvedPath = checked.resolved;
        targetStat = checked.stat;
      } catch {
        continue;
      }
      if (targetStat === null) continue;
      if (targetStat.isDirectory()) {
        if (!(await walk(resolvedPath, relPosix))) return false;
      } else if (targetStat.isFile()) {
        if (!(await params.onFile(resolvedPath, relPosix, targetStat))) return false;
      }
    }
    return true;
  };
  await walk(params.baseDir, '');
}

const OPEN_NOFOLLOW_FLAGS = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);

async function readVerifiedGrepBuffer(
  resolvedPath: string,
  expectedStat: Stats,
  policy: CompiledPathGuardPolicy,
): Promise<Buffer | null> {
  if (!expectedStat.isFile() || expectedStat.size > MAX_GREP_FILE_BYTES) return null;
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(resolvedPath, OPEN_NOFOLLOW_FLAGS);
    const fst = await handle.stat();
    if (!fst.isFile() || fst.size > MAX_GREP_FILE_BYTES) return null;
    if (fst.dev !== expectedStat.dev || fst.ino !== expectedStat.ino) return null;
    if (!policy.allowHardLinks && !isNixStoreReadOnly(resolvedPath, 'read', policy) && fst.nlink > 1)
      return null;
    const buf = await handle.readFile();
    const sniffLen = Math.min(buf.length, BINARY_SNIFF_BYTES);
    return sniffLen > 0 && buf.subarray(0, sniffLen).includes(0) ? null : buf;
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

/* Strictly Sound Pure-ASCII Case-Sensitive Literal Extractor ------------------------------------ */

export function extractSoundAsciiLiteral(source: string, caseInsensitive: boolean): Buffer | null {
  if (caseInsensitive || source.length < 2) return null;
  let best = '';
  let cur = '';
  let depth = 0;
  let inClass = false;
  const flush = () => {
    if (cur.length >= 2 && cur.length > best.length) best = cur;
    cur = '';
  };

  for (let i = 0; i < source.length; i++) {
    const ch = source[i] as string;
    if (inClass) {
      if (ch === '\\') i++;
      else if (ch === ']') inClass = false;
    } else if (ch === '[') {
      flush();
      inClass = true;
    } else if (ch === '(') {
      flush();
      depth++;
    } else if (ch === ')') {
      flush();
      if (depth > 0) depth--;
    } else if (ch === '|') {
      if (depth === 0) return null;
    } else if (depth > 0) {
      if (ch === '\\') i++;
    } else if (ch === '^' || ch === '$' || ch === '.' || ch === '+') {
      flush();
    } else if (ch === '?' || ch === '*') {
      if (cur.length > 0) cur = cur.slice(0, -1);
      flush();
    } else if (ch === '{') {
      const close = source.indexOf('}', i + 1);
      const qm = close > i + 1 ? /^(\d+)(?:,(\d*))?$/.exec(source.slice(i + 1, close)) : null;
      if (qm) {
        if (Number.parseInt(qm[1] as string, 10) === 0 && cur.length > 0) cur = cur.slice(0, -1);
        flush();
        i = close;
      } else cur += '{';
    } else if (ch === '\\') {
      if (i + 1 >= source.length) return null;
      const next = source[++i] as string;
      // Multi-character escape sequences (\xHH, \uHHHH, \u{...}, \p{...}, \P{...}, \k<...>, \cX)
      // carry following characters that are NOT literal bytes; bail out safely to worker regex.
      if (
        next === 'x' ||
        next === 'u' ||
        next === 'p' ||
        next === 'P' ||
        next === 'k' ||
        next === 'c' ||
        (next >= '0' && next <= '9')
      ) {
        return null;
      }
      if (/^[\\^$.*+?()[\]{}|/\-_:=<>!@#%&~,'";`]$/.test(next)) cur += next;
      else flush();
    } else {
      const code = ch.charCodeAt(0);
      if (code >= 0x20 && code <= 0x7e) cur += ch;
      else flush();
    }
  }
  flush();
  return best.length >= 2 ? Buffer.from(best, 'ascii') : null;
}

/* Variant 11b: Warm GrepWorkerPool -------------------------------------------------------------- */

const POOL_WORKER_SOURCE = `
const { parentPort } = require('node:worker_threads');
let cachedKey = '';
let cachedRe = null;
parentPort.on('message', (job) => {
  const key = job.flags + '\\0' + job.source;
  if (key !== cachedKey) {
    cachedRe = new RegExp(job.source, job.flags);
    cachedKey = key;
  }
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
    if (cachedRe.test(line)) found.push(index);
    if (last) break;
    start = end + 1;
  }
  parentPort.postMessage({ id: job.id, found });
});
`;

interface PoolSlot {
  worker: Worker;
  ready: Promise<void>;
  busy: boolean;
  currentJob: {
    id: number;
    resolve: (found: number[]) => void;
    reject: (err: LineMatchStopped) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null;
}

interface QueuedSearchJob {
  readonly source: string;
  readonly flags: string;
  readonly text: string;
  readonly max: number;
  readonly deadlineAt: number;
  readonly signal: AbortSignal;
  readonly resolve: (found: number[]) => void;
  readonly reject: (err: LineMatchStopped) => void;
}

export class GrepWorkerPool {
  readonly #size: number;
  readonly #slots: PoolSlot[] = [];
  readonly #queue: QueuedSearchJob[] = [];
  #closed = false;
  #nextId = 0;

  constructor(size = 4) {
    this.#size = Math.max(1, size);
  }

  async warmup(): Promise<void> {
    if (this.#closed) return;
    while (this.#slots.length < this.#size) this.#slots.push(this.#spawnSlot());
    await Promise.all(this.#slots.map((s) => s.ready));
  }

  get size(): number {
    return this.#size;
  }

  matchLines(params: {
    source: string;
    flags: string;
    text: string;
    max: number;
    deadlineAt: number;
    signal: AbortSignal;
  }): Promise<number[]> {
    if (this.#closed) return Promise.reject(new LineMatchStopped('cancelled', 'pool closed'));
    if (params.signal.aborted) return Promise.reject(new LineMatchStopped('cancelled', 'cancelled'));
    if (params.max <= 0) return Promise.resolve([]);
    if (performance.now() >= params.deadlineAt) {
      return Promise.reject(new LineMatchStopped('deadline', 'matching took too long'));
    }
    return new Promise<number[]>((resolve, reject) => {
      this.#queue.push({ ...params, resolve, reject });
      this.#pump();
    });
  }

  async close(): Promise<void> {
    this.#closed = true;
    while (this.#queue.length > 0)
      this.#queue.shift()?.reject(new LineMatchStopped('cancelled', 'pool closed'));
    const terms: Promise<number>[] = [];
    for (const slot of this.#slots) {
      if (slot.currentJob) {
        clearTimeout(slot.currentJob.timer);
        slot.currentJob.reject(new LineMatchStopped('cancelled', 'pool closed'));
        slot.currentJob = null;
      }
      terms.push(slot.worker.terminate());
    }
    this.#slots.length = 0;
    await Promise.allSettled(terms);
  }

  #spawnSlot(): PoolSlot {
    const worker = new Worker(POOL_WORKER_SOURCE, {
      eval: true,
      resourceLimits: { maxOldGenerationSizeMb: 64 },
    });
    const ready = new Promise<void>((resolve) => {
      worker.once('online', resolve);
      worker.once('exit', () => resolve());
    });
    const slot: PoolSlot = { worker, ready, busy: false, currentJob: null };
    worker.on('message', (reply: { id: number; found: number[] }) => {
      const job = slot.currentJob;
      if (!job || job.id !== reply.id) return;
      clearTimeout(job.timer);
      slot.currentJob = null;
      slot.busy = false;
      job.resolve(reply.found);
      this.#pump();
    });
    const failSlot = (msg: string) => {
      const job = slot.currentJob;
      if (job) {
        clearTimeout(job.timer);
        slot.currentJob = null;
        job.reject(new LineMatchStopped('failed', msg));
      }
      if (!this.#closed && this.#slots.includes(slot)) this.#replaceSlot(slot);
    };
    worker.once('error', (err: unknown) => failSlot(err instanceof Error ? err.message : String(err)));
    worker.once('exit', () => failSlot('the matching stopped unexpectedly'));
    return slot;
  }

  #replaceSlot(oldSlot: PoolSlot): void {
    const idx = this.#slots.indexOf(oldSlot);
    if (idx === -1) return;
    void oldSlot.worker.terminate();
    if (this.#closed) {
      this.#slots.splice(idx, 1);
      return;
    }
    this.#slots[idx] = this.#spawnSlot();
    this.#pump();
  }

  #pump(): void {
    if (this.#closed || this.#queue.length === 0) return;
    while (this.#slots.length < this.#size && this.#queue.length > 0) this.#slots.push(this.#spawnSlot());
    for (const slot of this.#slots) {
      if (this.#queue.length === 0) break;
      if (slot.busy) continue;
      const job = this.#queue.shift() as QueuedSearchJob;
      if (job.signal.aborted) {
        job.reject(new LineMatchStopped('cancelled', 'cancelled'));
        continue;
      }
      if (job.deadlineAt - performance.now() <= 0) {
        job.reject(new LineMatchStopped('deadline', 'matching took too long'));
        continue;
      }
      slot.busy = true;
      void this.#dispatch(slot, job);
    }
  }

  async #dispatch(slot: PoolSlot, job: QueuedSearchJob): Promise<void> {
    await slot.ready;
    if (this.#closed) {
      job.reject(new LineMatchStopped('cancelled', 'pool closed'));
      return;
    }
    const remainingMs = job.deadlineAt - performance.now();
    if (job.signal.aborted || remainingMs <= 0) {
      slot.busy = false;
      job.reject(
        job.signal.aborted
          ? new LineMatchStopped('cancelled', 'cancelled')
          : new LineMatchStopped('deadline', 'matching took too long'),
      );
      this.#pump();
      return;
    }
    const id = ++this.#nextId;
    const abortJob = (err: LineMatchStopped) => {
      if (slot.currentJob?.id !== id) return;
      clearTimeout(slot.currentJob.timer);
      job.signal.removeEventListener('abort', onAbort);
      slot.currentJob = null;
      job.reject(err);
      this.#replaceSlot(slot);
    };
    const onAbort = () => abortJob(new LineMatchStopped('cancelled', 'cancelled'));
    job.signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(
      () => abortJob(new LineMatchStopped('deadline', 'matching took too long')),
      Math.max(0, remainingMs),
    );
    slot.currentJob = {
      id,
      timer,
      resolve: (found) => {
        job.signal.removeEventListener('abort', onAbort);
        job.resolve(found);
      },
      reject: (err) => {
        job.signal.removeEventListener('abort', onAbort);
        job.reject(err);
      },
    };
    slot.worker.postMessage({ id, source: job.source, flags: job.flags, text: job.text, max: job.max });
  }
}

/* Tool Factories -------------------------------------------------------------------------------- */

export function createGlobToolFast(): DiggerTool {
  return {
    name: 'Glob',
    description: 'List or find files matching a glob pattern within allowed folders.',
    category: 'search',
    readOnly: true,
    parallelSafe: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(input, ctx) {
      if (ctx.signal.aborted) return errRes('Glob cancelled.', 'cancelled');
      const args = asObject(input);
      const rawPattern =
        typeof args.pattern === 'string' && args.pattern.trim() ? args.pattern.trim() : '**/*';
      const limit = clampInt(args.limit, DEFAULT_GLOB_LIMIT, 1, MAX_GLOB_LIMIT);
      if (rawPattern.includes('\0')) return errRes('Glob pattern must not contain null bytes.', 'error');
      if (/(^|\/)\.\.(\/|$)/.test(rawPattern)) {
        return errRes(
          'Glob pattern must not traverse parent directories with "..". Set path instead.',
          'denied',
        );
      }
      const policy = compilePathGuardPolicy(guardConfigFrom(ctx));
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
      let baseStat: Stats | null;
      try {
        ({ resolved: baseDir, stat: baseStat } = await checkToolPathCompiled(baseRaw, 'read', policy));
      } catch (err) {
        return failGuard(err);
      }
      if (!baseStat) return errRes(`Directory not found: ${baseRaw}`, 'error', [baseDir]);
      if (!baseStat.isDirectory()) return errRes(`'${baseRaw}' is not a directory.`, 'error', [baseDir]);

      const matcher = compileGlob(matchPattern);
      const includeHidden = new Set<string>();
      if (matchPattern.includes('.git')) includeHidden.add('.git');
      if (matchPattern.includes('node_modules')) includeHidden.add('node_modules');
      const matches: string[] = [];
      let truncated = false;
      await walkSafeFilesCompiled({
        baseDir,
        policy,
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
      if (ctx.signal.aborted) return errRes('Glob cancelled.', 'cancelled', [baseDir]);
      if (matches.length === 0)
        return makeToolResult({ ok: true, output: '(no matching files)', paths: [baseDir] });
      const output = truncated
        ? `${matches.join('\n')}\n\n[Results capped at ${limit} files.]`
        : matches.join('\n');
      return makeToolResult({ ok: true, output, paths: [baseDir] });
    },
  };
}

const formatSeconds = (ms: number): string =>
  ms / 1000 >= 1 ? `${Math.round(ms / 1000)} s` : `${(ms / 1000).toFixed(1)} s`;

export interface FastGrepOptions {
  deadlineMs?: number;
  pool?: GrepWorkerPool;
}

export function createGrepToolFast(options: FastGrepOptions = {}): DiggerTool {
  const deadlineMs = options.deadlineMs ?? DEFAULT_GREP_DEADLINE_MS;
  const pool = options.pool;
  return {
    name: 'Grep',
    description: 'Search file contents with a regular expression within allowed folders.',
    category: 'search',
    readOnly: true,
    parallelSafe: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(input, ctx) {
      if (ctx.signal.aborted) return errRes('Grep cancelled.', 'cancelled');
      const args = asObject(input);
      if (typeof args.pattern !== 'string' || args.pattern.length === 0) {
        return errRes('Grep requires a non-empty pattern.', 'error');
      }
      const caseInsensitive = args.case_insensitive === true;
      const flags = caseInsensitive ? 'i' : '';
      try {
        new RegExp(args.pattern, flags);
      } catch (err) {
        return errRes(
          `Invalid regular expression '${args.pattern}': ${err instanceof Error ? err.message : String(err)}`,
          'error',
        );
      }
      const contextLines = clampInt(args.context, 0, 0, MAX_GREP_CONTEXT);
      const limit = clampInt(args.limit, DEFAULT_GREP_LIMIT, 1, MAX_GREP_LIMIT);
      const fileGlob = typeof args.glob === 'string' && args.glob.trim() ? args.glob.trim() : null;
      const fileMatcher = fileGlob ? compileGlob(fileGlob.includes('/') ? fileGlob : `**/${fileGlob}`) : null;
      const policy = compilePathGuardPolicy(guardConfigFrom(ctx));
      const rawTarget = typeof args.path === 'string' && args.path.trim() ? args.path.trim() : ctx.cwd;
      let targetResolved: string;
      let st: Stats | null;
      try {
        ({ resolved: targetResolved, stat: st } = await checkToolPathCompiled(rawTarget, 'read', policy));
      } catch (err) {
        return failGuard(err);
      }
      if (!st) return errRes(`Path not found: ${rawTarget}`, 'error', [targetResolved]);

      const hits: string[] = [];
      let matchCount = 0;
      let truncated = false;
      const pattern = args.pattern;
      const literalBuf = pool ? extractSoundAsciiLiteral(pattern, caseInsensitive) : null;
      const deadlineAt = performance.now() + deadlineMs;
      const singleMatcher = pool
        ? null
        : new LineMatcher({ source: pattern, flags, deadlineMs, signal: ctx.signal });

      const appendMatches = (text: string, displayPath: string, found: readonly number[]): boolean => {
        if (found.length === 0) return true;
        const lines = splitLines(text);
        const emitted = new Set<number>();
        for (const i of found) {
          if (matchCount >= limit) {
            truncated = true;
            return false;
          }
          matchCount += 1;
          for (
            let j = Math.max(0, i - contextLines);
            j <= Math.min(lines.length - 1, i + contextLines);
            j++
          ) {
            if (emitted.has(j)) continue;
            emitted.add(j);
            hits.push(`${displayPath}${j === i ? ':' : '-'}${j + 1}${j === i ? ':' : '-'}${lines[j] ?? ''}`);
          }
        }
        return true;
      };

      const searchFileSeq = async (
        resolvedPath: string,
        displayPath: string,
        fileStat: Stats,
      ): Promise<boolean> => {
        if (ctx.signal.aborted) return false;
        const buf = await readVerifiedGrepBuffer(resolvedPath, fileStat, policy);
        if (buf === null || (literalBuf !== null && buf.indexOf(literalBuf) === -1)) return true;
        const text = buf.toString('utf8');
        const maxNeeded = limit - matchCount + 1;
        const found = pool
          ? await pool.matchLines({
              source: pattern,
              flags,
              text,
              max: maxNeeded,
              deadlineAt,
              signal: ctx.signal,
            })
          : await (singleMatcher as LineMatcher).matchingLines(text, maxNeeded);
        return appendMatches(text, displayPath, found);
      };

      try {
        if (st.isFile()) {
          const rel = relative(ctx.cwd, targetResolved);
          const display =
            rel && !rel.startsWith('..') ? rel.split('\\').join('/') : posix.basename(targetResolved);
          await searchFileSeq(targetResolved, display, st);
        } else if (st.isDirectory()) {
          const includeHidden = new Set<string>();
          if (fileGlob?.includes('.git')) includeHidden.add('.git');
          if (fileGlob?.includes('node_modules')) includeHidden.add('node_modules');
          if (!pool) {
            await walkSafeFilesCompiled({
              baseDir: targetResolved,
              policy,
              signal: ctx.signal,
              includeHiddenDirs: includeHidden,
              async onFile(absPath, relPosix, fileStat) {
                return fileMatcher && !fileMatcher.test(relPosix)
                  ? true
                  : searchFileSeq(absPath, relPosix, fileStat);
              },
            });
          } else {
            const candidates: { resolvedPath: string; displayPath: string; fileStat: Stats }[] = [];
            await walkSafeFilesCompiled({
              baseDir: targetResolved,
              policy,
              signal: ctx.signal,
              includeHiddenDirs: includeHidden,
              onFile(absPath, relPosix, fileStat) {
                if (!fileMatcher || fileMatcher.test(relPosix)) {
                  candidates.push({ resolvedPath: absPath, displayPath: relPosix, fileStat });
                }
                return true;
              },
            });
            const searchAbort = new AbortController();
            const onOuterAbort = () => searchAbort.abort();
            ctx.signal.addEventListener('abort', onOuterAbort, { once: true });
            try {
              for (
                let idx = 0;
                idx < candidates.length && !truncated && !ctx.signal.aborted;
                idx += pool.size
              ) {
                const slice = candidates.slice(idx, idx + pool.size);
                const maxNeeded = limit - matchCount + 1;
                const results = await Promise.all(
                  slice.map(async (item) => {
                    const buf = await readVerifiedGrepBuffer(item.resolvedPath, item.fileStat, policy);
                    if (buf === null || (literalBuf !== null && buf.indexOf(literalBuf) === -1)) return null;
                    const text = buf.toString('utf8');
                    const found = await pool.matchLines({
                      source: pattern,
                      flags,
                      text,
                      max: maxNeeded,
                      deadlineAt,
                      signal: searchAbort.signal,
                    });
                    return { displayPath: item.displayPath, text, found };
                  }),
                );
                for (const res of results)
                  if (res && !appendMatches(res.text, res.displayPath, res.found)) break;
              }
            } catch (batchErr) {
              searchAbort.abort();
              throw batchErr;
            } finally {
              ctx.signal.removeEventListener('abort', onOuterAbort);
            }
          }
        }
      } catch (err) {
        if (ctx.signal.aborted || (err instanceof LineMatchStopped && err.reason === 'cancelled')) {
          return errRes('Grep cancelled.', 'cancelled', [targetResolved]);
        }
        if (!(err instanceof LineMatchStopped)) throw err;
        const msg =
          err.reason === 'deadline'
            ? `Grep stopped: the pattern '${pattern}' took longer than ${formatSeconds(deadlineMs)} to match. Try a simpler pattern or a narrower path.`
            : `Grep failed while matching '${pattern}': ${err.message}.`;
        return errRes(msg, 'error', [targetResolved]);
      } finally {
        singleMatcher?.close();
      }
      if (ctx.signal.aborted) return errRes('Grep cancelled.', 'cancelled', [targetResolved]);
      if (hits.length === 0)
        return makeToolResult({ ok: true, output: '(no matches)', paths: [targetResolved] });
      const output = truncated ? `${hits.join('\n')}\n\n[Matches capped at ${limit}.]` : hits.join('\n');
      return makeToolResult({ ok: true, output, paths: [targetResolved] });
    },
  };
}
