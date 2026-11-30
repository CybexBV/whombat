/**
 * Prewarmed credential-free spare `claude` pool (at most one spare per pod/engine, never shared
 * between people or profiles).
 *
 * A spare starts after a clean Claude call finishes, keyed on every flag and environment input
 * fixed at spawn (`--model`, `--effort`, `--system-prompt-file`, `--settings`, `--mcp-config`,
 * `--session-id`, command, cwd, route identity, and non-credential env). While waiting idle it
 * holds zero login state: an empty 0700 staging `CLAUDE_CONFIG_DIR`, an unbound loopback
 * `AdmissionRelay`, and (on gateway routes) a placeholder auth token only. Credentials are bound
 * only at use (after any fail-closed extra-usage check succeeds).
 */
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AdmissionRelay } from './admission.js';
import type { ConnectProxyConfig } from './admission-transforms.js';
import { dropApiCredentials, VAULT_MCP_PREFIX } from './env.js';
import { StdoutEventQueue } from './process-io.js';
import {
  isPidAlive,
  killProcessTree,
  killProcessTreeSync,
  registerDrainingProcess,
  spawnProcessGroup,
  unregisterDrainingProcess,
} from './process-tree.js';
import { INERT_MCP_SCRIPT, type InertToolManifestEntry } from './request.js';

/** Environment switch to disable the prewarmed spare (`0`, `false`, `off`, `no`); enabled by default. */
export const CLAUDE_SPARE_ENV = 'WHOMBAT_DIGGER_CLAUDE_SPARE';

/**
 * Default idle timeout for a waiting spare (5 minutes).
 * Matches Anthropic's 5-minute ephemeral prompt-cache window so active back-and-forth conversations
 * keep their warm spare while an idle pod sheds the spare's memory well before the 15-minute pod stop.
 */
export const DEFAULT_SPARE_IDLE_MS = 5 * 60_000;

/** Placeholder bearer token placed in a waiting gateway spare's environment; never forwarded upstream. */
export const SPARE_PLACEHOLDER_TOKEN = 'digger-spare-unbound-placeholder';

const STDERR_TAIL_LIMIT = 40;
const RELAY_IDLE_MIN_TIMEOUT_MS = 180_000;
const FALSE_ENV_VALUES = new Set(['0', 'false', 'off', 'no']);

/** Returns whether prewarmed Claude spares are enabled, checking explicit option then `WHOMBAT_DIGGER_CLAUDE_SPARE`. */
export function isClaudeSpareEnabled(
  explicit: boolean | undefined,
  env?: Readonly<Record<string, string | undefined>>,
): boolean {
  if (explicit !== undefined) return explicit;
  const raw = env ? env[CLAUDE_SPARE_ENV] : process.env[CLAUDE_SPARE_ENV];
  if (raw === undefined) return true;
  return !FALSE_ENV_VALUES.has(raw.trim().toLowerCase());
}

/** Everything fixed when `claude -p` spawns; any difference invalidates the waiting spare. */
export interface SpareSpawnSpec {
  readonly mode: 'subscription' | 'gateway';
  readonly upstreamUrl: string;
  /** Resolved personal sign-in directory path on subscription routes (null on gateway routes). */
  readonly realConfigDir: string | null;
  /** Non-secret SHA-256 digest of subscription `.credentials.json` so an account change invalidates the spare. */
  readonly credentialDigest?: string | null;
  readonly telemetry: boolean;
  readonly proxy: ConnectProxyConfig | null | undefined;
  readonly ca: Buffer | undefined;
  readonly resolvedCmd: readonly string[];
  readonly cwd: string;
  readonly tmpRoot: string;
  readonly resolvedNativeModel: string;
  readonly effort: string | null;
  readonly sessionId: string;
  readonly systemPrompt: string;
  readonly extraBodyEncoded: string;
  readonly manifest: readonly InertToolManifestEntry[];
  /** Non-credential environment variables fixed at spawn. */
  readonly sanitizedEnv: Readonly<Record<string, string>>;
}

/** Read-only snapshot of an idle spare (for observability and tests; contains no credentials). */
export interface SpareSnapshot {
  readonly key: string;
  readonly pid: number;
  readonly mode: 'subscription' | 'gateway';
  readonly configDir: string;
  readonly relayUrl: string;
  readonly bound: boolean;
  readonly env: Readonly<Record<string, string>>;
  readonly createdAtMs: number;
}

export type SparePoolEvent =
  | { type: 'warmed'; key: string; pid: number; configDir: string; mode: 'subscription' | 'gateway' }
  | { type: 'taken'; key: string; pid: number }
  | { type: 'mismatch'; expectedKey: string; actualKey: string; pid: number }
  | { type: 'died'; key: string; pid: number | null; code: number | null; signal: NodeJS.Signals | null }
  | { type: 'expired'; key: string; pid: number }
  | { type: 'discarded'; key: string; pid: number; reason: string };

/** Ownership handle handed to a live call that matched and claimed the waiting spare. */
export interface ClaimedSpare {
  readonly key: string;
  readonly child: ChildProcessWithoutNullStreams;
  readonly relay: AdmissionRelay;
  readonly queue: StdoutEventQueue;
  readonly stderrLines: string[];
  readonly spawnErrorPromise: Promise<Error | null>;
  readonly stagingConfigDir: string;
  readonly cleanupReqDir: () => void;
  readonly cleanupStagingDir: () => void;
  /**
   * Links the person's sign-in files from `realConfigDir` into the spare's staging config directory
   * right at use (own-plan route only). Never copies credentials; cleanup unlinks symlinks only.
   */
  bindSubscriptionConfig(realConfigDir: string | null): void;
}

export interface ClaudeSparePoolOptions {
  /** Whether warming spares is enabled (default true). */
  enabled?: boolean;
  /** Milliseconds an idle spare may wait before being killed (default 5 minutes). */
  idleMs?: number;
  /** Optional clock override (default `Date.now`). */
  now?: () => number;
}

/** Writes per-request files into `reqDir` and returns the full `claude -p` argv after `resolvedCmd[0]`. */
export function prepareClaudeSpawnArgs(params: {
  reqDir: string;
  resolvedCmd: readonly string[];
  resolvedNativeModel: string;
  effort: string | null;
  sessionId: string;
  systemPrompt: string;
  extraBodyEncoded: string;
  manifest: readonly InertToolManifestEntry[];
}): string[] {
  const systemPath = join(params.reqDir, 'system.md');
  const settingsPath = join(params.reqDir, 'settings.json');
  writeFileSync(systemPath, params.systemPrompt, 'utf8');
  writeFileSync(
    settingsPath,
    JSON.stringify({ env: { CLAUDE_CODE_EXTRA_BODY: params.extraBodyEncoded } }),
    'utf8',
  );

  let mcpConfig: Record<string, unknown> = { mcpServers: {} };
  if (params.manifest.length > 0) {
    const toolsPath = join(params.reqDir, 'tools.json');
    const inertPath = join(params.reqDir, 'inert-mcp.mjs');
    writeFileSync(toolsPath, JSON.stringify(params.manifest), 'utf8');
    writeFileSync(inertPath, INERT_MCP_SCRIPT, 'utf8');
    mcpConfig = {
      mcpServers: {
        digger: { command: process.execPath, args: [inertPath, toolsPath] },
      },
    };
  }

  return [
    ...params.resolvedCmd.slice(1),
    '-p',
    '--model',
    params.resolvedNativeModel,
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--tools',
    '',
    '--system-prompt-file',
    systemPath,
    '--settings',
    settingsPath,
    '--setting-sources',
    '',
    '--strict-mcp-config',
    '--disable-slash-commands',
    '--max-turns',
    '1',
    '--permission-mode',
    'dontAsk',
    '--no-session-persistence',
    '--mcp-config',
    JSON.stringify(mcpConfig),
    ...(params.effort ? ['--effort', params.effort] : []),
    '--session-id',
    params.sessionId,
  ];
}

/** Strips all credentials and dynamic relay/config paths from `env` so an idle spare holds no login state. */
export function buildSanitizedEnvForSpare(env: Readonly<Record<string, string>>): Record<string, string> {
  const out: Record<string, string> = { ...env };
  dropApiCredentials(out);
  delete out.CLAUDE_CONFIG_DIR;
  delete out.ANTHROPIC_BASE_URL;
  delete out.CLAUDE_CODE_OAUTH_TOKEN;
  delete out.WHOMBAT_MCP_TOKEN;
  for (const key of Object.keys(out)) {
    if (key.toUpperCase().startsWith(VAULT_MCP_PREFIX)) delete out[key];
  }
  return out;
}

/**
 * Returns a non-secret SHA-256 digest of `<realConfigDir>/.credentials.json` (or `null` when absent).
 * Used only inside the spare key so re-authenticating or switching accounts in the same directory
 * invalidates any waiting spare without exposing credentials to the idle process.
 */
export function hashSubscriptionCredentials(realConfigDir: string | null): string | null {
  if (!realConfigDir) return null;
  try {
    const raw = readFileSync(join(realConfigDir, '.credentials.json'));
    return createHash('sha256').update(raw).digest('hex');
  } catch {
    return null;
  }
}

/** Deterministic SHA-256 key over every flag, route identity, and non-credential env input fixed at spawn. */
export function computeSpareKey(spec: SpareSpawnSpec): string {
  const sortedEnv = Object.entries(spec.sanitizedEnv).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const caDigest = spec.ca ? createHash('sha256').update(spec.ca).digest('hex') : null;
  const payload = JSON.stringify({
    mode: spec.mode,
    upstreamUrl: spec.upstreamUrl,
    realConfigDir: spec.realConfigDir,
    credentialDigest: spec.credentialDigest ?? null,
    telemetry: spec.telemetry,
    proxy: spec.proxy ?? null,
    caDigest,
    resolvedCmd: spec.resolvedCmd,
    cwd: spec.cwd,
    tmpRoot: spec.tmpRoot,
    resolvedNativeModel: spec.resolvedNativeModel,
    effort: spec.effort,
    sessionId: spec.sessionId,
    systemPrompt: spec.systemPrompt,
    extraBodyEncoded: spec.extraBodyEncoded,
    manifest: spec.manifest,
    env: sortedEnv,
  });
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

function unrefStream(stream: unknown): void {
  const handle = stream as { unref?: () => void } | null | undefined;
  handle?.unref?.();
}

function refStream(stream: unknown): void {
  const handle = stream as { ref?: () => void } | null | undefined;
  handle?.ref?.();
}

function unrefChild(child: ChildProcessWithoutNullStreams): void {
  child.unref();
  unrefStream(child.stdin);
  unrefStream(child.stdout);
  unrefStream(child.stderr);
}

function refChild(child: ChildProcessWithoutNullStreams): void {
  child.ref();
  refStream(child.stdin);
  refStream(child.stdout);
  refStream(child.stderr);
}

function safeRmDir(dirPath: string): void {
  try {
    rmSync(dirPath, { recursive: true, force: true });
  } catch {
    // ignore
  }
}

function linkSubscriptionEntries(realConfigDir: string | null, stagingConfigDir: string): void {
  if (!realConfigDir || !existsSync(realConfigDir)) return;
  let entries: string[];
  try {
    entries = readdirSync(realConfigDir);
  } catch {
    return;
  }
  for (const entry of entries) {
    const dest = join(stagingConfigDir, entry);
    // Always point `.credentials.json` at the real sign-in; keep non-credential warmup dirs intact.
    if (entry === '.credentials.json') {
      try {
        lstatSync(dest);
        rmSync(dest, { force: true });
      } catch {
        // Not present yet (normal case).
      }
    }
    if (!existsSync(dest)) {
      try {
        symlinkSync(join(realConfigDir, entry), dest);
      } catch {
        // Ignore race or unlinked entry.
      }
    }
  }
}

interface IdleSpare {
  readonly key: string;
  readonly mode: 'subscription' | 'gateway';
  readonly child: ChildProcessWithoutNullStreams;
  readonly relay: AdmissionRelay;
  readonly queue: StdoutEventQueue;
  readonly stderrLines: string[];
  readonly spawnErrorPromise: Promise<Error | null>;
  readonly stagingConfigDir: string;
  readonly env: Readonly<Record<string, string>>;
  readonly createdAtMs: number;
  readonly cleanupReqDir: () => void;
  readonly cleanupStagingDir: () => void;
  readonly onIdleExit: (code: number | null, signal: NodeJS.Signals | null) => void;
  readonly onIdleError: (err: Error) => void;
  readonly onIdleStdinError: () => void;
  idleTimer: ReturnType<typeof setTimeout> | null;
  exited: boolean;
  spawnError: Error | null;
}

/**
 * Manages at most one credential-free prewarmed `claude` process for a single pod or transport.
 * Never shared across people or profiles.
 */
export class ClaudeSparePool {
  readonly #enabled: boolean;
  readonly #idleMs: number;
  readonly #now: () => number;
  readonly #listeners = new Set<(event: SparePoolEvent) => void>();
  readonly #teardowns = new Set<Promise<void>>();
  readonly #warmingTasks = new Set<Promise<void>>();

  #spare: IdleSpare | null = null;
  #generation = 0;
  #warmingKey: string | null = null;
  #warmingPromise: Promise<void> | null = null;
  #closed = false;

  constructor(options: ClaudeSparePoolOptions = {}) {
    this.#enabled = options.enabled ?? true;
    const rawIdle = options.idleMs;
    this.#idleMs =
      typeof rawIdle === 'number' && Number.isFinite(rawIdle) && rawIdle > 0
        ? Math.floor(rawIdle)
        : DEFAULT_SPARE_IDLE_MS;
    this.#now = options.now ?? Date.now;
  }

  get enabled(): boolean {
    return this.#enabled;
  }

  get idleMs(): number {
    return this.#idleMs;
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** Subscribes to pool lifecycle events; returns an unsubscribe function. */
  onEvent(listener: (event: SparePoolEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /** Waits for the next lifecycle event matching `predicate` (rejects on timeout). */
  waitForEvent<E extends SparePoolEvent = SparePoolEvent>(
    predicate: (event: SparePoolEvent) => event is E,
    timeoutMs?: number,
  ): Promise<E>;
  waitForEvent(predicate: (event: SparePoolEvent) => boolean, timeoutMs?: number): Promise<SparePoolEvent>;
  waitForEvent(predicate: (event: SparePoolEvent) => boolean, timeoutMs = 10_000): Promise<SparePoolEvent> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`Timed out waiting for Claude spare pool event (${timeoutMs} ms)`));
      }, timeoutMs);
      timer.unref?.();
      const off = this.onEvent((ev) => {
        if (!predicate(ev)) return;
        clearTimeout(timer);
        off();
        resolve(ev);
      });
    });
  }

  /** Returns a read-only snapshot of the currently waiting idle spare, or `null` when none is ready. */
  inspect(): SpareSnapshot | null {
    const spare = this.#spare;
    if (!spare || !this.#isAlive(spare)) return null;
    return {
      key: spare.key,
      pid: spare.child.pid as number,
      mode: spare.mode,
      configDir: spare.stagingConfigDir,
      relayUrl: spare.relay.url,
      bound: spare.relay.bound,
      env: { ...spare.env },
      createdAtMs: spare.createdAtMs,
    };
  }

  #emit(event: SparePoolEvent): void {
    for (const listener of [...this.#listeners]) {
      try {
        listener(event);
      } catch {
        // Ignore observer errors so pool lifecycle never breaks.
      }
    }
  }

  #isAlive(spare: IdleSpare): boolean {
    const pid = spare.child.pid;
    return (
      !spare.exited &&
      spare.spawnError === null &&
      spare.child.exitCode === null &&
      spare.child.signalCode === null &&
      !spare.child.killed &&
      pid !== undefined &&
      isPidAlive(pid) &&
      !spare.child.stdin.destroyed &&
      spare.child.stdin.writable
    );
  }

  #detachIdleHooks(spare: IdleSpare): void {
    if (spare.idleTimer) {
      clearTimeout(spare.idleTimer);
      spare.idleTimer = null;
    }
    spare.child.off('exit', spare.onIdleExit);
    spare.child.off('error', spare.onIdleError);
    spare.child.stdin.off('error', spare.onIdleStdinError);
    unregisterDrainingProcess(spare.child);
  }

  #armIdleTimer(spare: IdleSpare): void {
    if (spare.idleTimer) clearTimeout(spare.idleTimer);
    spare.idleTimer = setTimeout(() => {
      if (this.#spare !== spare) return;
      this.#spare = null;
      this.#detachIdleHooks(spare);
      const pid = spare.child.pid ?? -1;
      const done = this.#teardown(spare).finally(() => {
        this.#emit({ type: 'expired', key: spare.key, pid });
      });
      this.#trackTeardown(done);
    }, this.#idleMs);
    spare.idleTimer.unref?.();
  }

  #trackTeardown(promise: Promise<void>): Promise<void> {
    this.#teardowns.add(promise);
    void promise.finally(() => this.#teardowns.delete(promise));
    return promise;
  }

  async #teardown(spare: IdleSpare): Promise<void> {
    spare.relay.abort();
    killProcessTreeSync(spare.child);
    await killProcessTree(spare.child, { graceMs: 0, hardWaitMs: 2000 });
    try {
      spare.child.stdin.on('error', () => {});
      spare.child.stdin.destroy();
      spare.child.stdout.destroy();
      spare.child.stderr.destroy();
    } catch {
      // ignore
    }
    try {
      await spare.relay.close();
    } catch {
      // ignore
    }
    spare.cleanupReqDir();
    spare.cleanupStagingDir();
  }

  /**
   * Starts at most one credential-free spare for `spec`. Replaces any waiting spare with a different
   * key; refreshes the idle timer if a live spare for the same key is already waiting.
   */
  async warm(spec: SpareSpawnSpec): Promise<void> {
    if (!this.#enabled || this.#closed) return;
    const key = computeSpareKey(spec);

    if (this.#spare && this.#spare.key === key && this.#isAlive(this.#spare)) {
      this.#armIdleTimer(this.#spare);
      return;
    }

    if (this.#warmingKey === key && this.#warmingPromise) {
      await this.#warmingPromise;
      return;
    }

    // Replace any existing or in-flight spare with a different key.
    const previous = this.#spare;
    this.#spare = null;
    if (previous) {
      this.#detachIdleHooks(previous);
      const prevPid = previous.child.pid ?? -1;
      this.#trackTeardown(this.#teardown(previous));
      this.#emit({ type: 'discarded', key: previous.key, pid: prevPid, reason: 'replaced' });
    }

    this.#generation += 1;
    const gen = this.#generation;

    const runWarm = (async () => {
      let reqDir: string | null = null;
      let stagingDir: string | null = null;
      let relay: AdmissionRelay | null = null;

      const cleanupReqDir = () => {
        if (!reqDir) return;
        const dir = reqDir;
        reqDir = null;
        safeRmDir(dir);
      };
      const cleanupStagingDir = () => {
        if (!stagingDir) return;
        const dir = stagingDir;
        stagingDir = null;
        safeRmDir(dir);
      };

      try {
        const baseTmp = spec.tmpRoot || tmpdir();
        reqDir = mkdtempSync(join(baseTmp, 'digger-claude-spare-req-'));
        stagingDir = mkdtempSync(join(baseTmp, 'digger-claude-spare-cfg-'));

        const spareEnv: Record<string, string> = buildSanitizedEnvForSpare(spec.sanitizedEnv);
        spareEnv.CLAUDE_CONFIG_DIR = stagingDir;
        if (spec.mode === 'gateway') {
          spareEnv.ANTHROPIC_AUTH_TOKEN = SPARE_PLACEHOLDER_TOKEN;
        }

        relay = await AdmissionRelay.start({
          upstreamUrl: spec.upstreamUrl,
          timeoutMs: Math.max(this.#idleMs, RELAY_IDLE_MIN_TIMEOUT_MS),
          proxy: spec.proxy,
          ca: spec.ca,
          env: spareEnv,
          unbound: true,
        });
        relay.unref();

        if (gen !== this.#generation || this.#closed) {
          await relay.close();
          cleanupReqDir();
          cleanupStagingDir();
          return;
        }

        spareEnv.ANTHROPIC_BASE_URL = relay.url;
        const cliArgs = prepareClaudeSpawnArgs({
          reqDir,
          resolvedCmd: spec.resolvedCmd,
          resolvedNativeModel: spec.resolvedNativeModel,
          effort: spec.effort,
          sessionId: spec.sessionId,
          systemPrompt: spec.systemPrompt,
          extraBodyEncoded: spec.extraBodyEncoded,
          manifest: spec.manifest,
        });

        const child = spawnProcessGroup(spec.resolvedCmd[0] as string, cliArgs, {
          cwd: spec.cwd,
          env: spareEnv,
        });
        const onIdleStdinError = () => {};
        child.stdin.on('error', onIdleStdinError);

        const stderrLines: string[] = [];
        child.stderr.setEncoding('utf8');
        let stderrBuf = '';
        child.stderr.on('data', (chunk: string) => {
          stderrBuf += chunk;
          let nl = stderrBuf.indexOf('\n');
          while (nl !== -1) {
            const line = stderrBuf.slice(0, nl);
            stderrBuf = stderrBuf.slice(nl + 1);
            stderrLines.push(line);
            if (stderrLines.length > STDERR_TAIL_LIMIT) stderrLines.shift();
            nl = stderrBuf.indexOf('\n');
          }
        });
        child.stderr.on('end', () => {
          if (stderrBuf) {
            stderrLines.push(stderrBuf);
            if (stderrLines.length > STDERR_TAIL_LIMIT) stderrLines.shift();
            stderrBuf = '';
          }
        });

        const queue = new StdoutEventQueue();
        queue.attach(child);

        let resolveSpawn!: (err: Error | null) => void;
        const spawnErrorPromise = new Promise<Error | null>((resolve) => {
          resolveSpawn = resolve;
        });
        child.once('spawn', () => resolveSpawn(null));
        child.once('error', (err) => resolveSpawn(err));

        const spare: IdleSpare = {
          key,
          mode: spec.mode,
          child,
          relay,
          queue,
          stderrLines,
          spawnErrorPromise,
          stagingConfigDir: stagingDir,
          env: Object.freeze({ ...spareEnv }),
          createdAtMs: this.#now(),
          cleanupReqDir,
          cleanupStagingDir,
          onIdleStdinError,
          idleTimer: null,
          exited: false,
          spawnError: null,
          onIdleExit: (code, signal) => {
            spare.exited = true;
            if (this.#spare !== spare) return;
            this.#spare = null;
            this.#detachIdleHooks(spare);
            const done = this.#teardown(spare).finally(() => {
              this.#emit({
                type: 'died',
                key: spare.key,
                pid: spare.child.pid ?? null,
                code,
                signal,
              });
            });
            this.#trackTeardown(done);
          },
          onIdleError: (err) => {
            spare.spawnError = err;
            spare.exited = true;
            if (this.#spare !== spare) return;
            this.#spare = null;
            this.#detachIdleHooks(spare);
            const done = this.#teardown(spare).finally(() => {
              this.#emit({
                type: 'died',
                key: spare.key,
                pid: spare.child.pid ?? null,
                code: null,
                signal: null,
              });
            });
            this.#trackTeardown(done);
          },
        };

        child.once('exit', spare.onIdleExit);
        child.once('error', spare.onIdleError);
        unrefChild(child);
        registerDrainingProcess(child);

        this.#spare = spare;
        this.#armIdleTimer(spare);

        const spawnErr = await spawnErrorPromise;
        if (spawnErr) {
          if (this.#spare === spare) {
            this.#spare = null;
            this.#detachIdleHooks(spare);
            await this.#teardown(spare);
            this.#emit({ type: 'died', key, pid: child.pid ?? null, code: null, signal: null });
          }
          return;
        }

        if (gen !== this.#generation || this.#closed || this.#spare !== spare) {
          if (this.#spare === spare) {
            this.#spare = null;
            this.#detachIdleHooks(spare);
            await this.#teardown(spare);
          }
          return;
        }

        if (!this.#isAlive(spare)) {
          this.#spare = null;
          this.#detachIdleHooks(spare);
          await this.#teardown(spare);
          this.#emit({
            type: 'died',
            key,
            pid: child.pid ?? null,
            code: child.exitCode,
            signal: child.signalCode,
          });
          return;
        }

        this.#emit({
          type: 'warmed',
          key,
          pid: child.pid as number,
          configDir: spare.stagingConfigDir,
          mode: spare.mode,
        });
      } catch {
        // Best-effort warming: any failure cleans up silently so the next turn just spawns fresh.
        if (relay) {
          await relay.close().catch(() => {});
        }
        cleanupReqDir();
        cleanupStagingDir();
      }
    })();

    this.#warmingKey = key;
    this.#warmingPromise = runWarm;
    this.#warmingTasks.add(runWarm);
    try {
      await runWarm;
    } finally {
      this.#warmingTasks.delete(runWarm);
      if (this.#warmingPromise === runWarm) {
        this.#warmingPromise = null;
        this.#warmingKey = null;
      }
    }
  }

  /**
   * Attempts to claim the waiting spare for `key`.
   * - Exact match + live process: transfers ownership to the caller (unbound; caller binds credentials).
   * - Key mismatch: kills the waiting spare immediately and returns `null` so the caller spawns fresh.
   * - Dead spare: cleans up and returns `null` so the caller falls back transparently.
   */
  async take(key: string, signal?: AbortSignal): Promise<ClaimedSpare | null> {
    if (!this.#enabled || this.#closed) return null;
    if (signal?.aborted) {
      await this.discard('cancelled');
      return null;
    }

    if (this.#warmingPromise) {
      if (this.#warmingKey === key) {
        const pending = this.#warmingPromise;
        if (signal) {
          await new Promise<void>((resolve) => {
            const done = () => {
              signal.removeEventListener('abort', onAbort);
              resolve();
            };
            const onAbort = () => done();
            signal.addEventListener('abort', onAbort, { once: true });
            void pending.finally(done);
          });
        } else {
          await pending;
        }
      } else {
        // Different key arriving while warming: cancel the in-flight warm immediately.
        this.#generation += 1;
      }
    }

    if (signal?.aborted) {
      await this.discard('cancelled');
      return null;
    }

    const spare = this.#spare;
    if (!spare) return null;

    if (spare.key !== key) {
      this.#spare = null;
      this.#detachIdleHooks(spare);
      const pid = spare.child.pid ?? -1;
      await this.#trackTeardown(this.#teardown(spare));
      this.#emit({ type: 'mismatch', expectedKey: key, actualKey: spare.key, pid });
      return null;
    }

    if (!this.#isAlive(spare)) {
      this.#spare = null;
      this.#detachIdleHooks(spare);
      const pid = spare.child.pid ?? null;
      const code = spare.child.exitCode;
      const sig = spare.child.signalCode;
      await this.#trackTeardown(this.#teardown(spare));
      this.#emit({ type: 'died', key: spare.key, pid, code, signal: sig });
      return null;
    }

    this.#spare = null;
    this.#detachIdleHooks(spare);
    refChild(spare.child);
    spare.relay.ref();
    const pid = spare.child.pid as number;
    this.#emit({ type: 'taken', key: spare.key, pid });

    return {
      key: spare.key,
      child: spare.child,
      relay: spare.relay,
      queue: spare.queue,
      stderrLines: spare.stderrLines,
      spawnErrorPromise: spare.spawnErrorPromise,
      stagingConfigDir: spare.stagingConfigDir,
      cleanupReqDir: spare.cleanupReqDir,
      cleanupStagingDir: spare.cleanupStagingDir,
      bindSubscriptionConfig: (realConfigDir) =>
        linkSubscriptionEntries(realConfigDir, spare.stagingConfigDir),
    };
  }

  /**
   * Synchronously signals any waiting spare's process tree with SIGKILL and awaits full reap,
   * relay shutdown, and temporary directory cleanup. Leaves the pool usable for future calls.
   */
  async discard(reason = 'discarded'): Promise<void> {
    this.#generation += 1;
    const spare = this.#spare;
    this.#spare = null;
    if (spare) {
      this.#detachIdleHooks(spare);
      spare.relay.abort();
      killProcessTreeSync(spare.child);
      const pid = spare.child.pid ?? -1;
      const done = this.#teardown(spare);
      this.#trackTeardown(done);
      await done;
      this.#emit({ type: 'discarded', key: spare.key, pid, reason });
    }
    if (this.#warmingTasks.size > 0) {
      await Promise.allSettled([...this.#warmingTasks]);
    }
    if (this.#teardowns.size > 0) {
      await Promise.allSettled([...this.#teardowns]);
    }
  }

  /** Permanently closes the pool on engine shutdown, killing any spare and refusing future warms. */
  async close(): Promise<void> {
    this.#closed = true;
    await this.discard('shutdown');
  }
}
