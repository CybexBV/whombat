/**
 * Built-in file tools for Digger: Read (with line ranges), Write, Edit (exact string replace),
 * Glob (list/glob files), and Grep (regex content search).
 *
 * Every tool enforces the turn's path guards (allowed folders, symlink-escape prevention, forbidden
 * profile and credential paths) and write tools refuse immediately in a `read-only` sandbox.
 */
import { randomBytes } from 'node:crypto';
import type { Dirent } from 'node:fs';
import { chmod, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, posix, relative } from 'node:path';
import { DEFAULT_GREP_DEADLINE_MS, LineMatcher, LineMatchStopped } from './grep-worker';
import { makeToolResult, TOOL_MODEL_OUTPUT_MAX } from './output';
import { checkToolPath, compileGlob, expandHome, type PathGuardConfig, PathGuardError } from './paths';
import type { DiggerTool, ToolContext, ToolResult } from './types';

const DEFAULT_READ_LIMIT = 500;
const MAX_READ_LIMIT = 5000;
const MAX_READ_FILE_BYTES = 10 * 1024 * 1024;
const MAX_GREP_FILE_BYTES = 5 * 1024 * 1024;
const BINARY_SNIFF_BYTES = 8192;
const DEFAULT_GLOB_LIMIT = 200;
const MAX_GLOB_LIMIT = 2000;
const DEFAULT_GREP_LIMIT = 100;
const MAX_GREP_LIMIT = 1000;
const MAX_GREP_CONTEXT = 10;
const DEFAULT_SKIP_DIRS = new Set(['.git', 'node_modules']);

const READ_ONLY_SANDBOX_ERROR = 'This turn runs in a read-only sandbox; files cannot be created or edited.';

type Obj = Record<string, unknown>;

function asObject(value: unknown): Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Obj) : {};
}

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

function pathField(args: Obj): string | null {
  const raw =
    typeof args.file_path === 'string' ? args.file_path : typeof args.path === 'string' ? args.path : null;
  return raw?.trim() ? raw.trim() : null;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

async function isBinaryFile(absPath: string): Promise<boolean> {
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

function splitLines(content: string): string[] {
  if (content.length === 0) return [];
  const normalized = content.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  if (normalized.endsWith('\n')) lines.pop();
  return lines;
}

async function writeFileAtomic(targetPath: string, content: string): Promise<void> {
  const dir = dirname(targetPath);
  await mkdir(dir, { recursive: true });
  const tempPath = join(dir, `.digger-tmp-${randomBytes(8).toString('hex')}`);
  // The new file replaces the old one, so it takes over the old one's permissions: an edited script stays runnable
  // and a private file stays private.
  const existingMode = await stat(targetPath).then(
    (st) => (st.isFile() ? st.mode & 0o7777 : undefined),
    () => undefined,
  );
  try {
    // Created no more open than the old file (the umask can only narrow it), then given its exact permissions.
    await writeFile(tempPath, content, {
      encoding: 'utf8',
      ...(existingMode !== undefined ? { mode: existingMode & 0o777 } : {}),
    });
    if (existingMode !== undefined) await chmod(tempPath, existingMode);
    await rename(tempPath, targetPath);
  } catch (err) {
    await rm(tempPath, { force: true }).catch(() => {});
    throw err;
  }
}

function failGuard(err: unknown): ToolResult {
  if (err instanceof PathGuardError) {
    return makeToolResult({
      ok: false,
      output: err.message,
      error: err.code === 'invalid' ? 'error' : 'denied',
    });
  }
  const msg = err instanceof Error ? err.message : String(err);
  return makeToolResult({ ok: false, output: msg, error: 'error' });
}

/** Walks `baseDir` safely, checking every file and directory against `checkToolPath` and skipping symlink cycles. */
async function walkSafeFiles(params: {
  baseDir: string;
  config: PathGuardConfig;
  signal: AbortSignal;
  includeHiddenDirs: ReadonlySet<string>;
  onFile: (absPath: string, relPosix: string) => Promise<boolean> | boolean;
}): Promise<void> {
  const visitedDirs = new Set<string>();

  const walk = async (currentDir: string, relPrefix: string): Promise<boolean> => {
    if (params.signal.aborted) return false;

    let dirStat: Awaited<ReturnType<typeof stat>>;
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
      if (DEFAULT_SKIP_DIRS.has(entry.name) && !params.includeHiddenDirs.has(entry.name)) {
        continue;
      }
      const fullPath = join(currentDir, entry.name);
      const relPosix = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;

      let checked: { resolved: string };
      try {
        checked = await checkToolPath(fullPath, 'read', params.config);
      } catch {
        // Symlink escape or forbidden path: silently skip so guarded files never leak in listings.
        continue;
      }

      let targetStat: Awaited<ReturnType<typeof stat>>;
      try {
        targetStat = await stat(checked.resolved);
      } catch {
        continue;
      }

      if (targetStat.isDirectory()) {
        const cont = await walk(checked.resolved, relPosix);
        if (!cont) return false;
      } else if (targetStat.isFile()) {
        const cont = await params.onFile(checked.resolved, relPosix);
        if (!cont) return false;
      }
    }
    return true;
  };

  await walk(params.baseDir, '');
}

export interface FileToolsOptions {
  /** Maximum characters returned by `Read` in one call (default 100,000). */
  maxReadChars?: number;
  /** Longest total time one `Grep` may spend matching lines before it is cut off (default 30 s). */
  grepDeadlineMs?: number;
}

/** Creates the `Read` tool: reads UTF-8 text files with 1-based line ranges and character budgeting. */
export function createReadTool(options: FileToolsOptions = {}): DiggerTool {
  const maxReadChars = options.maxReadChars ?? TOOL_MODEL_OUTPUT_MAX;

  return {
    name: 'Read',
    description:
      'Read a text file with 1-based line numbers. Supports optional offset and limit for line ranges.',
    category: 'read',
    readOnly: true,
    parallelSafe: true,
    inputSchema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Path to the file to read (absolute or relative to cwd).' },
        offset: { type: 'integer', description: '1-based starting line number (default 1).', minimum: 1 },
        limit: {
          type: 'integer',
          description: `Maximum lines to return (default ${DEFAULT_READ_LIMIT}, max ${MAX_READ_LIMIT}).`,
          minimum: 1,
          maximum: MAX_READ_LIMIT,
        },
      },
      required: ['file_path'],
      additionalProperties: false,
    },
    async run(input, ctx) {
      if (ctx.signal.aborted) {
        return makeToolResult({ ok: false, output: 'Read cancelled.', error: 'cancelled' });
      }
      const args = asObject(input);
      const rawPath = pathField(args);
      if (!rawPath) {
        return makeToolResult({ ok: false, output: 'Read requires a non-empty file_path.', error: 'error' });
      }
      let resolved: string;
      try {
        ({ resolved } = await checkToolPath(rawPath, 'read', guardConfigFrom(ctx)));
      } catch (err) {
        return failGuard(err);
      }

      let st: Awaited<ReturnType<typeof stat>>;
      try {
        st = await stat(resolved);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        return makeToolResult({
          ok: false,
          output:
            code === 'ENOENT'
              ? `File not found: ${rawPath}`
              : `Cannot read ${rawPath}: ${code ?? (err as Error).message}`,
          error: 'error',
          paths: [resolved],
        });
      }
      if (st.isDirectory()) {
        return makeToolResult({
          ok: false,
          output: `'${rawPath}' is a directory. Use Glob to list files in it.`,
          error: 'error',
          paths: [resolved],
        });
      }
      // Opening a named pipe waits for a writer that may never come, holding one of Node's few file threads with it.
      if (!st.isFile()) {
        return makeToolResult({
          ok: false,
          output: `'${rawPath}' is not a regular file and cannot be read as text.`,
          error: 'error',
          paths: [resolved],
        });
      }
      if (st.size > MAX_READ_FILE_BYTES) {
        return makeToolResult({
          ok: false,
          output: `File '${rawPath}' is too large to read directly (${st.size} bytes; limit ${MAX_READ_FILE_BYTES}).`,
          error: 'error',
          paths: [resolved],
        });
      }
      if (await isBinaryFile(resolved)) {
        return makeToolResult({
          ok: false,
          output: `File '${rawPath}' appears to be binary and cannot be read as text.`,
          error: 'error',
          paths: [resolved],
        });
      }

      const content = await readFile(resolved, 'utf8');
      const lines = splitLines(content);
      const totalLines = lines.length;
      if (totalLines === 0) {
        return makeToolResult({ ok: true, output: '(empty file)', paths: [resolved] });
      }

      const offset = clampInt(args.offset, 1, 1, Number.MAX_SAFE_INTEGER);
      const limit = clampInt(args.limit, DEFAULT_READ_LIMIT, 1, MAX_READ_LIMIT);
      if (offset > totalLines) {
        return makeToolResult({
          ok: false,
          output: `Offset ${offset} is past the end of '${rawPath}' (${totalLines} lines).`,
          error: 'error',
          paths: [resolved],
        });
      }

      const slice = lines.slice(offset - 1, offset - 1 + limit);
      const kept: string[] = [];
      let usedChars = 0;
      let budgetTruncated = false;

      for (let idx = 0; idx < slice.length; idx += 1) {
        const formatted = `${offset + idx}|${slice[idx] ?? ''}`;
        const add = formatted.length + (kept.length > 0 ? 1 : 0);
        if (usedChars + add > maxReadChars) {
          if (kept.length === 0) {
            kept.push(formatted.slice(0, maxReadChars));
          }
          budgetTruncated = true;
          break;
        }
        kept.push(formatted);
        usedChars += add;
      }

      const lastShown = offset + kept.length - 1;
      const hasMore = lastShown < totalLines;
      let output = kept.join('\n');
      if (hasMore || budgetTruncated) {
        output += `\n\n[Showing lines ${offset}-${lastShown} of ${totalLines}. Use offset=${lastShown + 1} to continue.]`;
      }
      return makeToolResult({
        ok: true,
        output,
        paths: [resolved],
        maxModelChars: maxReadChars + 256,
      });
    },
  };
}

/** Creates the `Write` tool: creates or overwrites a UTF-8 file atomically inside writable folders. */
export function createWriteTool(): DiggerTool {
  return {
    name: 'Write',
    description: 'Create or overwrite a UTF-8 text file inside the allowed workspace folders.',
    category: 'edit',
    readOnly: false,
    parallelSafe: false,
    requiresWorkspaceWrite: true,
    inputSchema: {
      type: 'object',
      properties: {
        file_path: {
          type: 'string',
          description: 'Path to the file to write (absolute or relative to cwd).',
        },
        content: { type: 'string', description: 'Full UTF-8 text content to write.' },
      },
      required: ['file_path', 'content'],
      additionalProperties: false,
    },
    async run(input, ctx) {
      if (ctx.signal.aborted) {
        return makeToolResult({ ok: false, output: 'Write cancelled.', error: 'cancelled' });
      }
      if (ctx.sandbox === 'read-only') {
        return makeToolResult({ ok: false, output: READ_ONLY_SANDBOX_ERROR, error: 'denied' });
      }
      const args = asObject(input);
      const rawPath = pathField(args);
      if (!rawPath) {
        return makeToolResult({ ok: false, output: 'Write requires a non-empty file_path.', error: 'error' });
      }
      if (typeof args.content !== 'string') {
        return makeToolResult({
          ok: false,
          output: 'Write requires content to be a string.',
          error: 'error',
        });
      }

      let resolved: string;
      try {
        ({ resolved } = await checkToolPath(rawPath, 'write', guardConfigFrom(ctx)));
      } catch (err) {
        return failGuard(err);
      }

      try {
        const existing = await stat(resolved).catch(() => null);
        if (existing?.isDirectory()) {
          return makeToolResult({
            ok: false,
            output: `Cannot write to '${rawPath}': target is a directory.`,
            error: 'error',
            paths: [resolved],
          });
        }
        await writeFileAtomic(resolved, args.content);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return makeToolResult({
          ok: false,
          output: `Write failed for ${rawPath}: ${msg}`,
          error: 'error',
          paths: [resolved],
        });
      }

      const bytes = Buffer.byteLength(args.content, 'utf8');
      const lineCount = splitLines(args.content).length;
      return makeToolResult({
        ok: true,
        output: `Wrote ${bytes} bytes (${lineCount} lines) to ${resolved}.`,
        paths: [resolved],
      });
    },
  };
}

/** Creates the `Edit` tool: exact string replacement inside an existing UTF-8 file. */
export function createEditTool(): DiggerTool {
  return {
    name: 'Edit',
    description:
      'Replace an exact string in an existing file. Fails when old_string is not found, or matches more than once unless replace_all is true.',
    category: 'edit',
    readOnly: false,
    parallelSafe: false,
    requiresWorkspaceWrite: true,
    inputSchema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Path to the file to edit.' },
        old_string: { type: 'string', description: 'Exact existing text to replace (must be non-empty).' },
        new_string: { type: 'string', description: 'Replacement text.' },
        replace_all: {
          type: 'boolean',
          description: 'Replace every occurrence of old_string instead of requiring a single match.',
          default: false,
        },
      },
      required: ['file_path', 'old_string', 'new_string'],
      additionalProperties: false,
    },
    async run(input, ctx) {
      if (ctx.signal.aborted) {
        return makeToolResult({ ok: false, output: 'Edit cancelled.', error: 'cancelled' });
      }
      if (ctx.sandbox === 'read-only') {
        return makeToolResult({ ok: false, output: READ_ONLY_SANDBOX_ERROR, error: 'denied' });
      }
      const args = asObject(input);
      const rawPath = pathField(args);
      if (!rawPath) {
        return makeToolResult({ ok: false, output: 'Edit requires a non-empty file_path.', error: 'error' });
      }
      if (typeof args.old_string !== 'string' || args.old_string.length === 0) {
        return makeToolResult({ ok: false, output: 'Edit requires a non-empty old_string.', error: 'error' });
      }
      if (typeof args.new_string !== 'string') {
        return makeToolResult({
          ok: false,
          output: 'Edit requires new_string to be a string.',
          error: 'error',
        });
      }
      if (args.old_string === args.new_string) {
        return makeToolResult({
          ok: false,
          output: 'Edit failed: old_string and new_string are identical.',
          error: 'error',
        });
      }
      const replaceAll = args.replace_all === true;

      let resolved: string;
      try {
        ({ resolved } = await checkToolPath(rawPath, 'write', guardConfigFrom(ctx)));
      } catch (err) {
        return failGuard(err);
      }

      let st: Awaited<ReturnType<typeof stat>>;
      try {
        st = await stat(resolved);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        return makeToolResult({
          ok: false,
          output:
            code === 'ENOENT'
              ? `File not found: ${rawPath}`
              : `Cannot edit ${rawPath}: ${code ?? (err as Error).message}`,
          error: 'error',
          paths: [resolved],
        });
      }
      if (st.isDirectory()) {
        return makeToolResult({
          ok: false,
          output: `Cannot edit '${rawPath}': target is a directory.`,
          error: 'error',
          paths: [resolved],
        });
      }
      if (!st.isFile()) {
        return makeToolResult({
          ok: false,
          output: `Cannot edit '${rawPath}': it is not a regular file.`,
          error: 'error',
          paths: [resolved],
        });
      }
      if (await isBinaryFile(resolved)) {
        return makeToolResult({
          ok: false,
          output: `Cannot edit '${rawPath}': file appears to be binary.`,
          error: 'error',
          paths: [resolved],
        });
      }

      const content = await readFile(resolved, 'utf8');
      let parts = content.split(args.old_string);
      let newString = args.new_string;
      // Read shows a Windows-style file's lines without their `\r`, so text copied from it across lines only matches
      // with the file's own line endings; the replacement then keeps them too.
      if (
        parts.length === 1 &&
        content.includes('\r\n') &&
        args.old_string.includes('\n') &&
        !args.old_string.includes('\r')
      ) {
        const crlfParts = content.split(args.old_string.replace(/\n/g, '\r\n'));
        if (crlfParts.length > 1) {
          parts = crlfParts;
          newString = newString.replace(/\r?\n/g, '\r\n');
        }
      }
      const matches = parts.length - 1;
      if (matches === 0) {
        return makeToolResult({
          ok: false,
          output: `Edit failed: old_string was not found in ${rawPath}.`,
          error: 'error',
          paths: [resolved],
        });
      }
      if (matches > 1 && !replaceAll) {
        return makeToolResult({
          ok: false,
          output: `Edit failed: old_string matched ${matches} times in ${rawPath}. Include more surrounding context or set replace_all to true.`,
          error: 'error',
          paths: [resolved],
        });
      }

      // Using split/join preserves `$&`, `$1`, etc. in `new_string` verbatim without regex replacement side effects.
      const updated = parts.join(newString);
      try {
        await writeFileAtomic(resolved, updated);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return makeToolResult({
          ok: false,
          output: `Edit failed while writing ${rawPath}: ${msg}`,
          error: 'error',
          paths: [resolved],
        });
      }

      return makeToolResult({
        ok: true,
        output: `Replaced ${matches} occurrence${matches === 1 ? '' : 's'} in ${resolved}.`,
        paths: [resolved],
      });
    },
  };
}

/** Splits an absolute or tilde-prefixed glob pattern into its fixed directory root and relative glob suffix. */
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
  const root = slash <= 0 ? '/' : fixed.slice(0, slash);
  const relativePattern = expanded.slice(slash + 1) || '**/*';
  return { root, relativePattern };
}

/** Creates the `Glob` tool: lists or globs files inside allowed folders while filtering guarded paths. */
export function createGlobTool(): DiggerTool {
  return {
    name: 'Glob',
    description: 'List or find files matching a glob pattern (for example "**/*.ts") within allowed folders.',
    category: 'search',
    readOnly: true,
    parallelSafe: true,
    inputSchema: {
      type: 'object',
      properties: {
        pattern: {
          type: 'string',
          description: 'Glob pattern relative to path (default "**/*" lists all files).',
          default: '**/*',
        },
        path: { type: 'string', description: 'Directory to search in (defaults to cwd).' },
        limit: {
          type: 'integer',
          description: `Maximum matching paths to return (default ${DEFAULT_GLOB_LIMIT}, max ${MAX_GLOB_LIMIT}).`,
          minimum: 1,
          maximum: MAX_GLOB_LIMIT,
        },
      },
      additionalProperties: false,
    },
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
        ({ resolved: baseDir } = await checkToolPath(baseRaw, 'read', config));
      } catch (err) {
        return failGuard(err);
      }

      let st: Awaited<ReturnType<typeof stat>>;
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

      await walkSafeFiles({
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
      if (truncated) {
        output += `\n\n[Results capped at ${limit} files.]`;
      }
      return makeToolResult({ ok: true, output, paths: [baseDir] });
    },
  };
}

export interface GrepToolOptions {
  /** Longest total time one search may spend matching lines before it is cut off (default 30 s). */
  deadlineMs?: number;
}

function formatSeconds(ms: number): string {
  const seconds = ms / 1000;
  return seconds >= 1 ? `${Math.round(seconds)} s` : `${seconds.toFixed(1)} s`;
}

/**
 * Creates the `Grep` tool: regex content search over files inside allowed folders. The pattern is matched in a worker
 * (`grep-worker.ts`), so a pattern that backtracks without end is cut off instead of freezing the engine.
 */
export function createGrepTool(options: GrepToolOptions = {}): DiggerTool {
  const deadlineMs = options.deadlineMs ?? DEFAULT_GREP_DEADLINE_MS;
  return {
    name: 'Grep',
    description: 'Search file contents with a regular expression within allowed folders.',
    category: 'search',
    readOnly: true,
    parallelSafe: true,
    inputSchema: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Regular expression pattern to search for.' },
        path: { type: 'string', description: 'File or directory to search in (defaults to cwd).' },
        glob: {
          type: 'string',
          description: 'Optional glob filter for file names or paths (for example "*.ts").',
        },
        case_insensitive: {
          type: 'boolean',
          description: 'Case-insensitive matching (default false).',
          default: false,
        },
        context: {
          type: 'integer',
          description: `Lines of context before and after each match (0-${MAX_GREP_CONTEXT}, default 0).`,
          minimum: 0,
          maximum: MAX_GREP_CONTEXT,
        },
        limit: {
          type: 'integer',
          description: `Maximum matching lines to return (default ${DEFAULT_GREP_LIMIT}, max ${MAX_GREP_LIMIT}).`,
          minimum: 1,
          maximum: MAX_GREP_LIMIT,
        },
      },
      required: ['pattern'],
      additionalProperties: false,
    },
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
        // Compiling only checks the pattern; matching, which can take forever, happens in the worker.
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
        ({ resolved: targetResolved } = await checkToolPath(rawTarget, 'read', config));
      } catch (err) {
        return failGuard(err);
      }

      let st: Awaited<ReturnType<typeof stat>>;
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
      const matcher = new LineMatcher({ source: pattern, flags, deadlineMs, signal: ctx.signal });

      const searchFile = async (absPath: string, displayPath: string): Promise<boolean> => {
        if (ctx.signal.aborted) return false;
        let fileStat: Awaited<ReturnType<typeof stat>>;
        try {
          fileStat = await stat(absPath);
        } catch {
          return true;
        }
        if (!fileStat.isFile() || fileStat.size > MAX_GREP_FILE_BYTES) return true;
        if (await isBinaryFile(absPath)) return true;

        let text: string;
        try {
          text = await readFile(absPath, 'utf8');
        } catch {
          return true;
        }
        // One match past the limit tells the search it was cut at the limit.
        const found = await matcher.matchingLines(text, limit - matchCount + 1);
        if (found.length === 0) return true;
        const lines = splitLines(text);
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

          await walkSafeFiles({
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
        if (ctx.signal.aborted || (err instanceof LineMatchStopped && err.reason === 'cancelled')) {
          return makeToolResult({
            ok: false,
            output: 'Grep cancelled.',
            error: 'cancelled',
            paths: [targetResolved],
          });
        }
        if (!(err instanceof LineMatchStopped)) throw err;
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
      if (truncated) {
        output += `\n\n[Matches capped at ${limit}.]`;
      }
      return makeToolResult({ ok: true, output, paths: [targetResolved] });
    },
  };
}

/** Returns Digger's built-in file tools in stable order. */
export function createFileTools(options: FileToolsOptions = {}): DiggerTool[] {
  return [
    createReadTool(options),
    createWriteTool(),
    createEditTool(),
    createGlobTool(),
    createGrepTool(options.grepDeadlineMs !== undefined ? { deadlineMs: options.grepDeadlineMs } : {}),
  ];
}
