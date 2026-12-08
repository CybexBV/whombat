/**
 * Child-process environment isolation, traffic/caller policy, gateway validation, refresh-lock
 * cleanup, and Claude Code executable resolution on Linux.
 */
import { execFile } from 'node:child_process';
import {
  accessSync,
  existsSync,
  constants as fsConstants,
  mkdtempSync,
  rmdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir, tmpdir, userInfo } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SIGN_IN_ENV = 'CLAUDE_CONFIG_DIR';
export const OAUTH_TOKEN_ENV = 'CLAUDE_CODE_OAUTH_TOKEN';
export const MCP_TOKEN_ENVS: ReadonlySet<string> = new Set(['WHOMBAT_MCP_TOKEN']);
export const VAULT_MCP_PREFIX = 'WHOMBAT_VAULT_MCP_';

const PROVIDER_PREFIXES = [
  'ANTHROPIC_',
  'OPENAI_',
  'AZURE_OPENAI_',
  'CODEX_',
  'CLAUDE_CODE_USE_',
  'CLAUDE_SUBSCRIPTION_DIRECTSDK_',
] as const;

const PROVIDER_NAMES: ReadonlySet<string> = new Set([
  SIGN_IN_ENV,
  'CODEX_HOME',
  OAUTH_TOKEN_ENV,
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
]);

const SECRET_NAME =
  /(^|_)(TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|CREDENTIALS?|COOKIE|BEARER|AUTH)(_|$)|(^|_)(API|ACCESS|PRIVATE|SECRET|CLIENT)_?KEY(_|$)/;

const CLI_NAMES: ReadonlySet<string> = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LANGUAGE',
  'TERM',
  'COLORTERM',
  'TZ',
  'NO_COLOR',
  'FORCE_COLOR',
  'TMPDIR',
  'TMP',
  'TEMP',
  'XDG_CONFIG_HOME',
  'XDG_CACHE_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
  'NODE_USE_ENV_PROXY',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'NODE_EXTRA_CA_CERTS',
  SIGN_IN_ENV,
  'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC',
  'CLAUDE_CODE_DISABLE_BACKGROUND_TASKS',
  'CLAUDE_CODE_SKIP_FAST_MODE_NETWORK_ERRORS',
  'BASH_MAX_OUTPUT_LENGTH',
  'API_TIMEOUT_MS',
  'GIT_AUTHOR_NAME',
  'GIT_AUTHOR_EMAIL',
  'GIT_COMMITTER_NAME',
  'GIT_COMMITTER_EMAIL',
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_TERMINAL_PROMPT',
  'GIT_CONFIG_COUNT',
  'GH_CONFIG_DIR',
  'GH_PROMPT_DISABLED',
  'GH_NO_UPDATE_NOTIFIER',
  'WHOMBAT_GH_SOCKET',
]);

const CLI_PATTERN = /^(LC_[A-Z]+|GIT_CONFIG_(KEY|VALUE)_\d+|DISABLE_[A-Z0-9_]+)$/;

/** API credentials stripped from subscription spawns so Claude Code never bills API usage. */
export const API_CREDENTIAL_ENV = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_FOUNDRY_API_KEY',
] as const;

export const BACKEND_SWITCHES = [
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
] as const;

const OFF_VALUES: ReadonlySet<string> = new Set(['', '0', 'false', 'no', 'off']);

/**
 * Flags always set on every Claude Code child: no self-updates, no feedback uploads, and no
 * background session-title requests that could race the single upstream admission.
 */
export const ALWAYS_QUIET: Readonly<Record<string, string>> = {
  DISABLE_AUTOUPDATER: '1',
  DISABLE_UPDATES: '1',
  DISABLE_FEEDBACK_COMMAND: '1',
  CLAUDE_CODE_DISABLE_TERMINAL_TITLE: '1',
};

/**
 * Quiet-traffic flags applied when reporting to Anthropic is disabled (gateway mode, or explicit opt-out).
 */
export const QUIET_TRAFFIC: Readonly<Record<string, string>> = {
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DISABLE_TELEMETRY: '1',
  DISABLE_ERROR_REPORTING: '1',
};

/** Flags that block Claude Code's `get_usage` and served-catalog fetches. */
export const FLAG_FETCH_BLOCKERS = ['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC', 'DISABLE_TELEMETRY'] as const;

/**
 * Caller settings applied to every spawn. `CLAUDE_CODE_ENTRYPOINT` is deliberately absent so Claude
 * Code keeps its own caller name (`sdk-cli` under `-p`) instead of drawing third-party extra-usage
 * refusals on Team and Enterprise plans.
 */
export const CALLER_IDENTITY: Readonly<Record<string, string>> = {
  CLAUDE_CODE_DISABLE_ARTIFACT: '1',
};

/** Whether `name` is a provider credential, endpoint override, or sign-in home variable. */
export function isProviderCredential(name: string): boolean {
  const upper = name.toUpperCase();
  return (
    PROVIDER_NAMES.has(upper) ||
    PROVIDER_PREFIXES.some((p) => upper.startsWith(p)) ||
    (upper.startsWith('CLAUDE_CODE_') && SECRET_NAME.test(upper))
  );
}

/** Whether `name` is any credential or secret that must not reach arbitrary child processes. */
export function isCredential(name: string): boolean {
  const upper = name.toUpperCase();
  return (
    isProviderCredential(name) ||
    MCP_TOKEN_ENVS.has(upper) ||
    upper.startsWith(VAULT_MCP_PREFIX) ||
    SECRET_NAME.test(upper)
  );
}

/** Whether Claude Code may inherit `name` from the parent environment. */
export function cliAllowed(name: string): boolean {
  if (name === SIGN_IN_ENV) return true;
  return (CLI_NAMES.has(name) || CLI_PATTERN.test(name)) && !isCredential(name);
}

/** Filters `baseEnv` to only the system, proxy, certificate, and Claude sign-in variables the CLI needs. */
export function cliEnv(baseEnv: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (typeof value === 'string' && cliAllowed(key)) {
      out[key] = value;
    }
  }
  return out;
}

/** Removes API-key credentials in place so a subscription spawn never bills API usage. */
export function dropApiCredentials(env: Record<string, string>): Record<string, string> {
  for (const key of API_CREDENTIAL_ENV) delete env[key];
  return env;
}

/** Ensures `USER` and `LOGNAME` are present; without `USER`, Claude Code reports logged out locally. */
export function withLoginIdentity(
  env: Record<string, string>,
  hostEnv: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  let name = env.USER || hostEnv.USER || '';
  if (!name) {
    try {
      name = userInfo().username;
    } catch {
      name = '';
    }
  }
  if (name) {
    env.USER ??= name;
    env.LOGNAME ??= name;
  }
  return env;
}

/**
 * Applies Whombat's traffic and caller policy in place.
 * Never strips a user-exported quiet flag, and ensures no inherited `CLAUDE_CODE_ENTRYPOINT` leaks in.
 */
export function applyTrafficPolicy(
  env: Record<string, string>,
  options: { telemetry: boolean },
): Record<string, string> {
  delete env.CLAUDE_CODE_ENTRYPOINT;
  Object.assign(env, ALWAYS_QUIET, CALLER_IDENTITY);
  if (!options.telemetry) {
    Object.assign(env, QUIET_TRAFFIC);
  }
  return env;
}

/** Returns conflicting backend switches or base URLs present in an own-plan environment. */
export function findOwnPlanConflicts(env: Readonly<Record<string, string>>, allowBaseUrl = false): string[] {
  const conflicts: string[] = [];
  if (!allowBaseUrl && env.ANTHROPIC_BASE_URL) conflicts.push('ANTHROPIC_BASE_URL');
  for (const key of BACKEND_SWITCHES) {
    const val = (env[key] ?? '').trim().toLowerCase();
    if (!OFF_VALUES.has(val)) conflicts.push(key);
  }
  return conflicts;
}

export function expandTilde(filePath: string, homeDir: string = homedir()): string {
  if (filePath === '~') return homeDir;
  if (filePath.startsWith('~/')) return join(homeDir, filePath.slice(2));
  return filePath;
}

/** Resolves Claude Code's effective config directory for `env`. */
export function configDirForEnv(env: Readonly<Record<string, string | undefined>>): string {
  const home = env.HOME || homedir();
  if (env.CLAUDE_CONFIG_DIR) return expandTilde(env.CLAUDE_CONFIG_DIR, home);
  return join(home, '.claude');
}

/** Applies an explicit `claudeConfigDir` to `env` unless it is already Claude Code's default `~/.claude`. */
export function applyConfigDir(env: Record<string, string>, explicitDir?: string): Record<string, string> {
  const chosen = explicitDir?.trim() || env.CLAUDE_CONFIG_DIR?.trim();
  if (!chosen) return env;
  const home = env.HOME || homedir();
  const expanded = expandTilde(chosen, home);
  const defaultDir = join(home, '.claude');
  if (resolve(expanded) === resolve(defaultDir)) {
    delete env.CLAUDE_CONFIG_DIR;
  } else {
    env.CLAUDE_CONFIG_DIR = expanded;
  }
  return env;
}

/**
 * Removes an empty `.oauth_refresh.lock` directory left behind by a Claude Code that died mid-refresh
 * (past Claude Code's 60-second stale window). `rmdirSync` safely refuses a non-empty directory.
 */
export const REFRESH_LOCK_STALE_MS = 60_000;

export function reapOrphanedRefreshLock(
  env: Readonly<Record<string, string | undefined>>,
  nowMs: number = Date.now(),
): boolean {
  const lockPath = join(configDirForEnv(env), '.oauth_refresh.lock');
  try {
    const info = statSync(lockPath);
    if (info.isDirectory() && nowMs - info.mtimeMs > REFRESH_LOCK_STALE_MS) {
      rmdirSync(lockPath);
      return true;
    }
  } catch {
    // Missing, in use, or non-empty.
  }
  return false;
}

export class GatewayConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GatewayConfigError';
  }
}

export interface GatewayValidationInput {
  gatewayBaseUrl: string;
  gatewayToken: string;
  claudeConfigDir?: string;
  /** Only for isolated offline tests that bind a loopback server on another path. */
  allowCustomPath?: boolean;
}

/**
 * Validates Whombat's AI gateway route configuration: loopback HTTP/HTTPS only, exact
 * `/ai-gateway/claude` path (unless overridden for tests), no embedded credentials or query,
 * a non-empty turn token, and never mixed with a personal `claudeConfigDir`.
 */
export function validateGatewayOptions(input: GatewayValidationInput): { baseUrl: string; token: string } {
  if (input.claudeConfigDir?.trim()) {
    throw new GatewayConfigError(
      'Claude Code’s AI gateway route requires Whombat’s relay configuration (cannot set a personal Claude config directory)',
    );
  }
  let target: URL;
  try {
    target = new URL(input.gatewayBaseUrl);
  } catch {
    throw new GatewayConfigError('Claude Code’s AI gateway route requires Whombat’s relay configuration');
  }
  const host = target.hostname;
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  const validPath = input.allowCustomPath ? true : target.pathname === '/ai-gateway/claude';
  if (
    (target.protocol !== 'http:' && target.protocol !== 'https:') ||
    !isLoopback ||
    !validPath ||
    target.username ||
    target.password ||
    target.search ||
    target.hash
  ) {
    throw new GatewayConfigError('Claude Code’s AI gateway route requires Whombat’s relay configuration');
  }
  const token = input.gatewayToken.trim();
  if (!token) {
    throw new GatewayConfigError('Claude Code’s AI gateway route has no active turn token');
  }
  return { baseUrl: input.gatewayBaseUrl.replace(/\/+$/, ''), token };
}

/** Creates an isolated, empty temporary `CLAUDE_CONFIG_DIR` (mode 0700) for gateway requests. */
export function createGatewayConfigDir(baseTmpDir: string = tmpdir()): { path: string; cleanup(): void } {
  const dir = mkdtempSync(join(baseTmpDir, 'digger-claude-gateway-'));
  return {
    path: dir,
    cleanup() {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    },
  };
}

const HOME_PREFIXES = [
  '.local/bin',
  '.claude/local',
  'bin',
  '.npm-global/bin',
  '.bun/bin',
  '.volta/bin',
] as const;
const SYSTEM_PREFIXES = ['/usr/local/bin'] as const;
const MIN_CLAUDE_VERSION: readonly [number, number, number] = [2, 1, 280];

type Version = readonly [number, number, number];

const versionCache = new Map<string, Version | null>();
/** Probes that failed (a timeout, a crash), by cache key: when they may be tried again. */
const failedProbes = new Map<string, number>();
/** Probes running now, so callers at the same moment share one `--version` run. */
const runningProbes = new Map<string, Promise<Version | null>>();
/** A failed probe isn't run again for this long: a hanging CLI would otherwise hold up every turn for its timeout. */
const FAILED_PROBE_TTL_MS = 30_000;

function isExecutable(filePath: string): boolean {
  try {
    accessSync(filePath, fsConstants.X_OK);
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function whichInPath(name: string, pathValue: string): string | null {
  for (const dir of pathValue.split(':')) {
    if (!dir) continue;
    const candidate = join(dir, name);
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

function compareVersions(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) {
    const diff = (a[i] as number) - (b[i] as number);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * Reads and caches `(major, minor, patch)` from `<exe> --version`, keyed by `(realpath, mtimeMs, size)`. Runs the CLI
 * without blocking the engine; a probe that failed is remembered for a short while.
 */
export async function claudeBinaryVersion(
  exe: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<Version | null> {
  let cacheKey: string;
  try {
    const real = await realpath(exe);
    const info = await stat(real);
    cacheKey = `${real}|${info.mtimeMs}|${info.size}`;
  } catch {
    return null;
  }
  if (versionCache.has(cacheKey)) return versionCache.get(cacheKey) ?? null;
  const retryAt = failedProbes.get(cacheKey);
  if (retryAt !== undefined && Date.now() < retryAt) return null;
  const running = runningProbes.get(cacheKey);
  if (running) return running;
  const probe = probeVersion(exe, env)
    .then((out) => {
      const match = /(\d+)\.(\d+)\.(\d+)/.exec(out);
      const parsed: Version | null = match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
      versionCache.set(cacheKey, parsed);
      failedProbes.delete(cacheKey);
      return parsed;
    })
    .catch(() => {
      failedProbes.set(cacheKey, Date.now() + FAILED_PROBE_TTL_MS);
      return null;
    })
    .finally(() => runningProbes.delete(cacheKey));
  runningProbes.set(cacheKey, probe);
  return probe;
}

/** `<exe> --version`'s output, within five seconds. */
function probeVersion(exe: string, env: Readonly<Record<string, string | undefined>>): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      exe,
      ['--version'],
      { encoding: 'utf8', timeout: 5000, env: env as NodeJS.ProcessEnv },
      (err, stdout) => (err ? reject(err) : resolve(stdout)),
    );
    child.stdin?.end();
  });
}

/** Clears cached CLI version probes (tests only). */
export function resetClaudeVersionCache(): void {
  versionCache.clear();
  failedProbes.clear();
}

/** Locates Whombat's bundled pinned Claude Code binary if installed in the workspace, or null. */
export function bundledClaudeBinary(): string | null {
  const key = `${process.platform}-${process.arch}`;
  if (key !== 'linux-x64' && key !== 'linux-arm64') return null;
  const spec = `@anthropic-ai/claude-code-${key}/claude`;
  // Try resolving from this package first, then from sibling `@whombat/agent-runtime` (which holds the optionalDep).
  const hereDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(hereDir, '..', '..', 'package.json'),
    join(hereDir, '..', '..', '..', 'agent-runtime', 'package.json'),
  ];
  for (const manifest of candidates) {
    if (!existsSync(manifest)) continue;
    try {
      const resolved = createRequire(manifest).resolve(spec);
      if (isExecutable(resolved)) return resolved;
    } catch {
      // Optional platform package not installed here.
    }
  }
  return null;
}

function installPrefixes(env: Readonly<Record<string, string | undefined>>): string[] {
  const home = env.HOME;
  const prefixes: string[] = [];
  if (home && isAbsolute(home)) {
    for (const rel of HOME_PREFIXES) prefixes.push(join(home, rel));
  }
  for (const sys of SYSTEM_PREFIXES) prefixes.push(sys);
  return prefixes;
}

export const INSTALL_HINT =
  'Claude Code is not installed (no `claude` on PATH or in the usual install directories). ' +
  'Install it or set WHOMBAT_CLAUDE_PATH to the executable.';

export const LOGGED_OUT_HINT =
  'Claude Code is installed but has no usable login in this environment. Sign in with `claude auth login` ' +
  'or point CLAUDE_CONFIG_DIR at a signed-in directory, then try again.';

/**
 * Resolves the Claude Code command argv to execute.
 * Explicit paths and command overrides are used as-is; the default bare `claude` prefers
 * `WHOMBAT_CLAUDE_PATH`, `CLAUDE_SUBSCRIPTION_DIRECTSDK_COMMAND`, Whombat's bundled binary,
 * then `PATH` (upgrading past an outdated `< 2.1.280` CLI via install prefixes).
 */
export async function resolveClaudeBinary(
  command: string | readonly string[] | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<string[] | null> {
  const explicit =
    command !== undefined ? (typeof command === 'string' ? [command] : [...command]) : undefined;

  if (explicit && explicit.length > 0) {
    const head = explicit[0] as string;
    const rest = explicit.slice(1);
    const exe = isAbsolute(head)
      ? isExecutable(head)
        ? head
        : null
      : whichInPath(head, env.PATH || '/usr/bin:/bin');
    if (exe) {
      // A `.mjs`/`.js` test stand-in runs under the current Node binary if not directly executable, or directly if chmod +x.
      return [exe, ...rest];
    }
    if (head === 'claude') {
      const fallback = whichInPath('claude', installPrefixes(env).join(':'));
      return fallback ? [fallback, ...rest] : null;
    }
    return null;
  }

  const envOverride =
    env.WHOMBAT_CLAUDE_PATH?.trim() || env.CLAUDE_SUBSCRIPTION_DIRECTSDK_COMMAND?.trim() || '';
  if (envOverride) {
    const exe = isAbsolute(envOverride)
      ? isExecutable(envOverride)
        ? envOverride
        : null
      : whichInPath(envOverride, env.PATH || '/usr/bin:/bin');
    return exe ? [exe] : null;
  }

  const bundled = bundledClaudeBinary();
  if (bundled) return [bundled];

  let exe = whichInPath('claude', env.PATH || '/usr/bin:/bin');
  if (exe) {
    const found = await claudeBinaryVersion(exe, env);
    if (found !== null && compareVersions(found, MIN_CLAUDE_VERSION) < 0) {
      for (const prefix of installPrefixes(env)) {
        const candidate = whichInPath('claude', prefix);
        if (candidate && candidate !== exe) {
          const ver = await claudeBinaryVersion(candidate, env);
          if (ver !== null && compareVersions(ver, MIN_CLAUDE_VERSION) >= 0) {
            exe = candidate;
            break;
          }
        }
      }
    }
    return [exe];
  }

  const fromPrefixes = whichInPath('claude', installPrefixes(env).join(':'));
  return fromPrefixes ? [fromPrefixes] : null;
}
