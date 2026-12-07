/**
 * Readiness check for Digger, callable by the runner's provider registry.
 * Verifies four prerequisites without throwing:
 * 1. Digger's own engine files (and Whombat's built-in skills) are present.
 * 2. Node meets the minimum required version (Node 24+).
 * 3. The pinned `claude` binary is available for the Claude route (or via the registry's own availability hook).
 * 4. The person's profile folder is writable.
 */
import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { access, chmod, constants, mkdir, open, readFile, stat, unlink } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BUNDLED_WHOMBAT_SKILLS_DIR,
  defaultWhombatSkillsDir,
  WHOMBAT_OWN_SKILL_NAMES,
} from './skills/catalog.js';

export const DIGGER_MIN_NODE_MAJOR = 24;
const DEFAULT_PROBE_TIMEOUT_MS = 15_000;
const SEMVER_RE = /(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/;
const NODE_MAJOR_RE = /^v?(\d+)(?:\.(\d+)\.(\d+))?/;

export type DiggerReadinessProblem =
  | 'missing_files'
  | 'node_version'
  | 'claude_missing'
  | 'claude_version'
  | 'claude_broken'
  | 'storage';

export interface DiggerReadiness {
  ready: boolean;
  /** Plain English explanation when `ready` is false (`null` when ready). */
  reason: string | null;
  /** Machine-readable problem kind when `ready` is false (`null` when ready). */
  problem: DiggerReadinessProblem | null;
  /** Detected Node version string (without leading `v`), or `null` if unavailable. */
  nodeVersion: string | null;
  /** Detected Claude Code version string (when checked), or `null`. */
  claudeVersion: string | null;
}

export type ClaudeReadinessResult =
  | { ok: true; version?: string | null }
  | { ok: false; reason: string; problem?: 'claude_missing' | 'claude_version' | 'claude_broken' };

export interface DiggerReadinessOptions {
  /** Person's profile folder (e.g. `<root>/<profile>`), checked for write access. */
  profileDir: string;
  /** Explicit list of engine files that must exist. Defaults to Digger's entry files and Whombat's four skills. */
  engineFiles?: readonly string[];
  /** Directory containing Whombat's four built-in skills (used when `engineFiles` is omitted). */
  whombatSkillsDir?: string;
  /** Override Node version string for testing (defaults to `process.versions.node` when `nodeBin` is unset). */
  nodeVersion?: string;
  /** Optional Node executable path to probe via `--version` instead of reading `process.versions.node`. */
  nodeBin?: string;
  /** Minimum Node major version required (default `24`). */
  minNodeMajor?: number;
  /** Whether the Claude route must be available (default `true`). */
  requireClaude?: boolean;
  /** Registry-supplied Claude availability check (takes precedence over `claudeBin` probing). */
  claudeCheck?: () => Promise<ClaudeReadinessResult>;
  /** Pinned `claude` executable path or command (falls back to `env.WHOMBAT_CLAUDE_PATH` or `'claude'`). */
  claudeBin?: string;
  /** Expected pinned Claude Code semver (e.g. `'2.1.12'`). */
  expectedClaudeVersion?: string;
  /** Optional expected SHA-256 hex digest of the pinned `claude` binary file. */
  expectedClaudeSha256?: string;
  /** Environment used for subprocess probes (default `process.env`). */
  env?: NodeJS.ProcessEnv;
  /** Timeout for subprocess probes in milliseconds (default 15,000). */
  timeoutMs?: number;
}

function trimReason(text: string, max = 400): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= max) return collapsed;
  return `${collapsed.slice(0, max - 1)}…`;
}

function fail(
  problem: DiggerReadinessProblem,
  reason: string,
  extra: { nodeVersion?: string | null; claudeVersion?: string | null } = {},
): DiggerReadiness {
  return {
    ready: false,
    reason: trimReason(reason),
    problem,
    nodeVersion: extra.nodeVersion ?? null,
    claudeVersion: extra.claudeVersion ?? null,
  };
}

/** Default engine files required for Digger to run from this package. */
export function defaultDiggerEngineFiles(
  options: { whombatSkillsDir?: string; env?: NodeJS.ProcessEnv } = {},
): string[] {
  const selfPath = fileURLToPath(import.meta.url);
  const here = dirname(selfPath);
  const ext = extname(selfPath) || '.ts';
  const skillsDir = options.whombatSkillsDir ?? defaultWhombatSkillsDir(options.env);
  return [join(here, `index${ext}`), resolve(here, '../package.json'), ...whombatOwnSkillFiles(skillsDir)];
}

/** The `SKILL.md` of each of Whombat's four own skills in `skillsDir`. */
export function whombatOwnSkillFiles(skillsDir: string): string[] {
  return WHOMBAT_OWN_SKILL_NAMES.map((name) => join(skillsDir, name, 'SKILL.md'));
}

/** The files a release's bundled engine needs: the bundle and the copy of Whombat's own skills beside it. */
export function bundledDiggerEngineFiles(entry: string): string[] {
  return [entry, ...whombatOwnSkillFiles(join(dirname(entry), BUNDLED_WHOMBAT_SKILLS_DIR))];
}

async function isReadableFile(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return false;
    await access(filePath, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function runVersionProbe(
  bin: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<{ code: string | number | null; stdout: string; stderr: string }> {
  return new Promise((resolveProbe) => {
    execFile(
      bin,
      [...args],
      {
        env,
        timeout: timeoutMs,
        maxBuffer: 256 * 1024,
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolveProbe({ code: null, stdout: String(stdout), stderr: String(stderr) });
          return;
        }
        const errno = error as NodeJS.ErrnoException & { code?: string | number };
        resolveProbe({
          code: errno.code ?? 'failed',
          stdout: String(stdout),
          stderr: String(stderr),
        });
      },
    );
  });
}

function parseNodeVersion(raw: string): { version: string; major: number } | null {
  const cleaned = raw.trim();
  const match = NODE_MAJOR_RE.exec(cleaned);
  if (!match?.[1]) return null;
  const major = Number.parseInt(match[1], 10);
  if (!Number.isFinite(major)) return null;
  const normalized = cleaned.replace(/^v/, '').split(/\s+/)[0] ?? cleaned;
  return { version: normalized, major };
}

async function checkProfileWritable(profileDir: string): Promise<string | null> {
  const diggerDir = join(profileDir, 'digger');
  const probeName = `.digger-ready-${process.pid}-${randomBytes(6).toString('hex')}`;
  const probePath = join(diggerDir, probeName);
  try {
    await mkdir(profileDir, { recursive: true, mode: 0o700 });
    await mkdir(diggerDir, { recursive: true, mode: 0o700 });
    await chmod(diggerDir, 0o700).catch(() => {});
    const handle = await open(probePath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
    try {
      await handle.writeFile('ok\n', 'utf8');
    } finally {
      await handle.close();
    }
    await unlink(probePath);
    return null;
  } catch (err) {
    await unlink(probePath).catch(() => {});
    return `Profile folder ${profileDir} is not writable: ${(err as Error).message}`;
  }
}

async function checkPinnedClaude(options: {
  claudeBin: string;
  expectedVersion?: string;
  expectedSha256?: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
}): Promise<
  | { ok: true; version: string }
  | { ok: false; problem: DiggerReadinessProblem; reason: string; version: string | null }
> {
  const { claudeBin, expectedVersion, expectedSha256, env, timeoutMs } = options;
  const isPathLike = claudeBin.includes('/') || claudeBin.includes('\\');

  if (isPathLike) {
    try {
      await access(claudeBin, constants.X_OK);
    } catch {
      return {
        ok: false,
        problem: 'claude_missing',
        reason: `Pinned Claude binary is not installed or not executable at ${claudeBin}.`,
        version: null,
      };
    }
  }

  if (expectedSha256) {
    if (!isPathLike) {
      return {
        ok: false,
        problem: 'claude_broken',
        reason: `Cannot verify SHA-256 of '${claudeBin}' without an explicit binary path.`,
        version: null,
      };
    }
    try {
      const bytes = await readFile(claudeBin);
      const actual = createHash('sha256').update(bytes).digest('hex');
      if (actual.toLowerCase() !== expectedSha256.trim().toLowerCase()) {
        return {
          ok: false,
          problem: 'claude_version',
          reason: `Pinned Claude binary at ${claudeBin} did not match the expected SHA-256 digest.`,
          version: null,
        };
      }
    } catch (err) {
      return {
        ok: false,
        problem: 'claude_broken',
        reason: `Could not read Claude binary at ${claudeBin}: ${(err as Error).message}`,
        version: null,
      };
    }
  }

  const probeEnv: NodeJS.ProcessEnv = {
    PATH: env.PATH ?? '/usr/bin:/bin',
    HOME: env.HOME ?? '/tmp',
    LANG: 'C.UTF-8',
    DISABLE_AUTOUPDATER: '1',
  };
  const ran = await runVersionProbe(claudeBin, ['--version'], probeEnv, timeoutMs);
  if (ran.code === 'ENOENT' || ran.code === 'EACCES') {
    return {
      ok: false,
      problem: 'claude_missing',
      reason: `Pinned Claude binary isn't installed at ${claudeBin}.`,
      version: null,
    };
  }
  const combined = `${ran.stdout}\n${ran.stderr}`.trim();
  const semver = SEMVER_RE.exec(combined)?.[1] ?? null;
  if (ran.code !== null || !semver) {
    return {
      ok: false,
      problem: 'claude_broken',
      reason: `${claudeBin} --version failed: ${combined || String(ran.code)}`,
      version: semver,
    };
  }

  if (expectedVersion && semver !== expectedVersion.trim()) {
    return {
      ok: false,
      problem: 'claude_version',
      reason: `Claude Code ${semver} is installed; expected pinned version ${expectedVersion.trim()}.`,
      version: semver,
    };
  }

  return { ok: true, version: semver };
}

/**
 * Checks whether Digger can run turns on this host. Never throws; returns a plain result with reason.
 */
export async function checkDiggerReadiness(options: DiggerReadinessOptions): Promise<DiggerReadiness> {
  const env = options.env ?? process.env;
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const minNodeMajor = options.minNodeMajor ?? DIGGER_MIN_NODE_MAJOR;

  // 1. Digger's own files (and Whombat's four built-in skills).
  const requiredFiles =
    options.engineFiles ?? defaultDiggerEngineFiles({ whombatSkillsDir: options.whombatSkillsDir, env });
  const missing: string[] = [];
  for (const filePath of requiredFiles) {
    if (!(await isReadableFile(filePath))) missing.push(filePath);
  }
  if (missing.length > 0) {
    return fail(
      'missing_files',
      `Digger is missing required file${missing.length === 1 ? '' : 's'}: ${missing.join(', ')}.`,
    );
  }

  // 2. Node version (>= 24).
  let rawNodeVersion: string;
  if (options.nodeVersion !== undefined) {
    rawNodeVersion = options.nodeVersion;
  } else if (options.nodeBin) {
    const probed = await runVersionProbe(options.nodeBin, ['--version'], env, timeoutMs);
    if (probed.code !== null || !probed.stdout.trim()) {
      return fail(
        'node_version',
        `Node executable at ${options.nodeBin} did not answer --version: ${probed.stderr.trim() || String(probed.code)}`,
      );
    }
    rawNodeVersion = probed.stdout.trim();
  } else {
    rawNodeVersion = process.versions.node;
  }

  const parsedNode = parseNodeVersion(rawNodeVersion);
  if (!parsedNode) {
    return fail('node_version', `Could not parse Node version from '${rawNodeVersion}'.`);
  }
  if (parsedNode.major < minNodeMajor) {
    return fail(
      'node_version',
      `Digger requires Node ${minNodeMajor} or newer; found Node ${parsedNode.version}.`,
      { nodeVersion: parsedNode.version },
    );
  }

  // 3. Profile folder writable.
  if (!options.profileDir?.trim()) {
    return fail('storage', 'Profile directory path is empty.', { nodeVersion: parsedNode.version });
  }
  const storageErr = await checkProfileWritable(options.profileDir);
  if (storageErr) {
    return fail('storage', storageErr, { nodeVersion: parsedNode.version });
  }

  // 4. Pinned `claude` for the Claude route (when required).
  const requireClaude = options.requireClaude ?? true;
  let claudeVersion: string | null = null;
  if (requireClaude) {
    if (options.claudeCheck) {
      try {
        const res = await options.claudeCheck();
        if (!res.ok) {
          return fail(res.problem ?? 'claude_broken', res.reason, { nodeVersion: parsedNode.version });
        }
        claudeVersion = res.version ?? null;
      } catch (err) {
        return fail('claude_broken', `Claude readiness check failed: ${(err as Error).message}`, {
          nodeVersion: parsedNode.version,
        });
      }
    } else {
      const claudeBin = options.claudeBin ?? env.WHOMBAT_CLAUDE_PATH ?? 'claude';
      const checked = await checkPinnedClaude({
        claudeBin,
        expectedVersion: options.expectedClaudeVersion,
        expectedSha256: options.expectedClaudeSha256,
        env,
        timeoutMs,
      });
      if (!checked.ok) {
        return fail(checked.problem, checked.reason, {
          nodeVersion: parsedNode.version,
          claudeVersion: checked.version,
        });
      }
      claudeVersion = checked.version;
    }
  }

  return {
    ready: true,
    reason: null,
    problem: null,
    nodeVersion: parsedNode.version,
    claudeVersion,
  };
}
